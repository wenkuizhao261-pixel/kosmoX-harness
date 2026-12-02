"""Offline Work-scoped capability and delivery operations. Invoked by the local host."""

import hashlib
import json
from pathlib import Path
import re
import sqlite3
import sys
from contextlib import closing

from kosmox import core, service, workpoint

TOTAL = 256 * 1024 * 1024
MAX_SOURCE = 8 * 1024 * 1024


def require(condition, message):
    if not condition:
        raise ValueError(message)


def encoded(value):
    return json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    ).encode()


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def text(value, limit=4096):
    require(
        isinstance(value, str) and 0 < len(value.strip()) <= limit, "Invalid text value"
    )
    return value


def logical(value):
    require(
        isinstance(value, str)
        and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}", value),
        "Invalid identifier",
    )
    return value


def fixed(value):
    require(
        isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value),
        "Invalid content revision",
    )
    return value


def checked_path(root, relative):
    parts = text(relative).replace("\\", "/").split("/")
    require(
        all(
            part
            and not part.startswith(".")
            and not part.endswith((" ", "."))
            and part.casefold() != "private"
            and not re.search(r'[\x00-\x1f<>:"|?*]', part)
            for part in parts
        ),
        "Invalid workspace-relative material",
    )
    value = root
    for index, part in enumerate(parts):
        value = value / part
        if index + 1 == len(parts):
            workpoint._regular(value)
        else:
            workpoint._directory(value)
    return value


def safe_db(file):
    if file.exists() or file.is_symlink():
        workpoint._regular(file)
    for suffix in ("-wal", "-journal", "-shm"):
        auxiliary = file.with_name(file.name + suffix)
        if auxiliary.exists() or auxiliary.is_symlink():
            workpoint._regular(auxiliary)


class Exchange:
    def __init__(self, scope):
        self.root = Path(scope["records"])
        self.work = scope["workId"]
        self.project = scope["projectId"]
        self.copy = scope["copyId"]
        self.ids = {"projectId": self.project, "copyId": self.copy, "workId": self.work}
        db = self.root / ".kosmox"
        require(
            workpoint._identity(db)
            == {"project_id": self.project, "copy_id": self.copy},
            "Project binding changed",
        )
        directory = workpoint._directory(
            workpoint._directory(db / "works") / core.checked_id(self.work, 32)
        )
        record = json.loads(workpoint._metadata(directory / "work.json"))
        require(
            record.get("work_id") == self.work
            and record.get("project_id") == self.project,
            "Work binding changed",
        )
        self.agreements = db / "step-agreements.sqlite3"
        file = directory / "exchange.sqlite3"
        safe_db(file)
        self.conn = sqlite3.connect(file, timeout=8)
        self.conn.executescript(
            """
        CREATE TABLE IF NOT EXISTS identity(slot INTEGER PRIMARY KEY CHECK(slot=1), scope BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS objects(hash TEXT PRIMARY KEY, raw BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS entries(kind TEXT, hash TEXT, PRIMARY KEY(kind,hash));
        CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, args TEXT NOT NULL, result BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS adoptions(capability TEXT PRIMARY KEY, release TEXT NOT NULL);
        """
        )
        self.conn.execute(
            "INSERT OR IGNORE INTO identity VALUES(1,?)", (encoded(self.ids),)
        )
        require(
            self.conn.execute("SELECT scope FROM identity").fetchone()[0]
            == encoded(self.ids),
            "Exchange belongs to another Work",
        )
        self.conn.commit()

    def put(self, raw):
        address = digest(raw)
        self.conn.execute("INSERT OR IGNORE INTO objects VALUES(?,?)", (address, raw))
        return address

    def blob(self, address):
        row = self.conn.execute(
            "SELECT raw FROM objects WHERE hash=?", (fixed(address),)
        ).fetchone()
        require(row and digest(row[0]) == address, "Content missing or altered")
        return row[0]

    def put_record(self, kind, value):
        address = self.put(encoded(value))
        self.conn.execute("INSERT OR IGNORE INTO entries VALUES(?,?)", (kind, address))
        return address

    def read(self, kind, address):
        row = self.conn.execute(
            "SELECT 1 FROM entries WHERE kind=? AND hash=?", (kind, fixed(address))
        ).fetchone()
        require(row, "Record unavailable in this Work")
        return json.loads(self.blob(address))

    def events(self, step):
        core.checked_id(step, 32)
        workpoint._regular(self.agreements)
        safe_db(self.agreements)
        from kosmox import step_agreement

        with closing(step_agreement._database(self.root / ".kosmox", False)) as source:
            rows = source.execute(
                "SELECT e.receipt FROM events e JOIN steps s ON s.id=e.step AND s.project=e.project "
                "WHERE e.project=? AND s.work=? AND e.step=? ORDER BY e.seq",
                (self.project, self.work, step),
            )
            receipts = [json.loads(row[0]) for row in rows]
        require(
            receipts
            and all(
                (r["project_id"], r["copy_id"], r["work_id"], r["step_id"])
                == (self.project, self.copy, self.work, step)
                for r in receipts
            ),
            "Step belongs to another Work",
        )
        return receipts

    def mutate(self, action, args, apply):
        key = logical(args["requestId"])
        intent = digest(encoded([action, args]))
        self.conn.execute("BEGIN IMMEDIATE")
        try:
            existing = self.conn.execute(
                "SELECT args,result FROM requests WHERE id=?", (key,)
            ).fetchone()
            if existing:
                require(
                    existing[0] == intent, "Request reused with different arguments"
                )
                self.conn.commit()
                return json.loads(existing[1])
            result = apply()
            if result.get("status") not in ("incomplete", "pending"):
                self.conn.execute(
                    "INSERT INTO requests VALUES(?,?,?)", (key, intent, encoded(result))
                )
            self.conn.commit()
            return result
        except BaseException:
            self.conn.rollback()
            raise


def capability(message, store, action, args):
    if action == "resources":
        skills = []
        folder = message.get("skillDir")
        if folder:
            for path in sorted(Path(folder).iterdir(), key=lambda p: p.name):
                if path.name.startswith(".") or path.is_symlink():
                    continue
                definition = path / "SKILL.md"
                if definition.is_file() and not definition.is_symlink():
                    skills.append(
                        {
                            "kind": "skill",
                            "id": path.name,
                            "revision": digest(workpoint._metadata(definition)),
                        }
                    )
        machines = []
        if message.get("computeFile"):
            saved = Path(message["computeFile"])
            if saved.exists():
                workpoint._directory(saved.parent)
                for entry in json.loads(workpoint._metadata(saved)).get("machines", []):
                    host = entry.get("host")
                    if not isinstance(host, str) or not host.strip():
                        continue
                    caps = entry.get("caps") or {}
                    machines.append(
                        {
                            "kind": "compute",
                            "id": host,
                            "label": entry.get("label"),
                            "provider": "slurm" if caps.get("slurm") else "ssh",
                            "observed": "saved",
                            "reachable": "unknown",
                        }
                    )
        current = [
            {"capability": k, "release": v}
            for k, v in store.conn.execute(
                "SELECT capability,release FROM adoptions ORDER BY capability"
            )
        ]
        return {
            "resources": skills
            + machines
            + message["specialists"]
            + [
                {"kind": "capability", **item}
                for item in service.dispatch(store.root, "capability.list", {})[
                    "capabilities"
                ]
            ],
            "adoptions": current,
        }
    if action == "candidate":
        source = checked_path(Path(message["workspace"]), args["path"])
        require(
            source.stat().st_size <= MAX_SOURCE, "Implementation exceeds size limit"
        )
        raw = workpoint._metadata(source)
        candidate = {
            "kind": "candidate",
            "scope": store.ids,
            "id": logical(args["capability"]),
            "purpose": text(args["purpose"]),
            "path": args["path"],
            "implementation": store.put(raw),
        }
        if args.get("runId"):
            receipt = service.dispatch(
                store.root, "run.get", {"work_id": store.work, "run_id": args["runId"]}
            )
            candidate["sourceRun"] = {
                "id": receipt["run_id"],
                "status": receipt["status"],
            }
        return {
            "status": "candidate",
            "candidate": store.put_record("candidate", candidate),
        }
    if action == "qualify":
        candidate = store.read("candidate", args["candidate"])
        references = args["checks"]
        require(
            isinstance(references, list) and 0 < len(references) <= 100,
            "Choose recorded checks",
        )
        checks = []
        kinds = set()
        for ref in references:
            category = ref["case"]
            require(
                category in ("independent", "negative"),
                "Use an independent or negative case",
            )
            records = store.events(ref["stepId"])
            check = next(
                (
                    r
                    for r in records
                    if r["op"] == "step.check" and r["check_id"] == ref["checkId"]
                ),
                None,
            )
            require(
                check and check["verdict"] == "passed",
                "Qualification requires a passing recorded check",
            )
            require(
                all(
                    item["receipt"]["check_id"] != check["check_id"] for item in checks
                ),
                "Use independent check identities",
            )
            # The reviewer's attestation binds this specific implementation to the checked example.
            checks.append({"case": category, "receipt": check})
            kinds.add(category)
        require(
            kinds == {"independent", "negative"},
            "Both independent and negative cases are required",
        )
        proof = {
            "kind": "qualification",
            "candidate": args["candidate"],
            "implementation": candidate["implementation"],
            "checks": checks,
            "applicability": text(args["applicability"]),
            "limitations": text(args["limitations"]),
            "actor": "local-user",
        }
        return {
            "status": "qualified",
            "qualification": store.put_record("qualification", proof),
        }
    if action == "release":
        q = store.read("qualification", args["qualification"])
        c = store.read("candidate", q["candidate"])
        value = {
            "kind": "release",
            "scope": store.ids,
            "id": c["id"],
            "candidate": q["candidate"],
            "qualification": args["qualification"],
            "implementation": c["implementation"],
            "version": text(args["version"], 120),
        }
        return {"status": "released", "release": store.put_record("release", value)}
    if action == "adopt":
        source = source_exchange(store, args)
        try:
            release = source.read("release", args["release"])
            q = source.read("qualification", release["qualification"])
            c = source.read("candidate", release["candidate"])
            require(
                q["candidate"] == release["candidate"]
                and q["implementation"]
                == c["implementation"]
                == release["implementation"],
                "Invalid release",
            )
            for kind, address in [
                ("candidate", release["candidate"]),
                ("qualification", release["qualification"]),
                ("release", args["release"]),
            ]:
                require(
                    store.put_record(kind, source.read(kind, address)) == address,
                    "Invalid release object",
                )
            store.put(source.blob(c["implementation"]))
        finally:
            source.conn.close()
        store.conn.execute(
            "INSERT INTO adoptions VALUES(?,?) ON CONFLICT(capability) DO UPDATE SET release=excluded.release",
            (release["id"], args["release"]),
        )
        adoption = store.put_record(
            "adoption",
            {
                "source": release["scope"],
                "destination": store.ids,
                "capability": release["id"],
                "release": args["release"],
                "requestId": args["requestId"],
            },
        )
        return {
            "status": "adopted",
            "adoption": adoption,
            "capability": release["id"],
            "release": args["release"],
            "implementation": c["implementation"],
        }
    if action == "history":
        return {
            "entries": [
                {"kind": row[0], "revision": row[1]}
                for row in store.conn.execute(
                    "SELECT kind,hash FROM entries ORDER BY rowid"
                )
            ]
        }
    if action == "read":
        return store.read(logical(args["kind"]), args["revision"])
    if action == "implementation":
        release = store.read("release", args["release"])
        raw = store.blob(release["implementation"])
        import base64

        return {
            "release": args["release"],
            "revision": release["implementation"],
            "encoding": "base64",
            "data": base64.b64encode(raw).decode("ascii"),
        }
    if action == "batch-member":
        import base64

        batch = store.read("batch", args["batch"])
        member = fixed(args["member"])
        require(member in batch["objects"], "Member not included in batch")
        raw = store.blob(member)
        offset = args.get("offset", 0)
        require(type(offset) is int and 0 <= offset <= len(raw), "Invalid byte offset")
        end = min(offset + 1024 * 1024, len(raw))
        return {
            "member": member,
            "offset": offset,
            "end": end,
            "bytes": len(raw),
            "encoding": "base64",
            "data": base64.b64encode(raw[offset:end]).decode("ascii"),
        }
    raise ValueError("Unknown capability operation")


def source_exchange(store, args):
    scope = args["from"]
    require(
        scope["workId"] != store.work
        or scope["copyId"] != store.copy
        or scope["projectId"] != store.project,
        "Select a different source Work",
    )
    return Exchange(scope)


def run_materials(store, run_id, checks, include):
    """Return verified original receipt, scientific input files and output bytes."""
    core.checked_id(run_id, 32)
    db = store.root / ".kosmox"
    run_dir = db / "works" / store.work / "runs" / run_id

    def member(directory, parts, limit=MAX_SOURCE):
        for name in parts[:-1]:
            directory = workpoint._directory(directory / name)
        file = directory / parts[-1]
        metadata = workpoint._regular(file)
        require(metadata.st_size <= limit, "Oversized Run material")
        with file.open("rb") as stream:
            raw = stream.read(limit + 1)
        require(len(raw) == metadata.st_size, "Run material changed")
        return raw

    workpoint._directory(run_dir.parent)
    workpoint._directory(run_dir)
    raw_receipt = member(run_dir, ["final", "receipt.json"])
    receipt = json.loads(raw_receipt)
    require(
        (
            receipt["schema"],
            receipt["project_id"],
            receipt["copy_id"],
            receipt["work_id"],
            receipt["run_id"],
        )
        == ("kosmox.run/1", store.project, store.copy, store.work, run_id),
        "Run scope mismatch",
    )
    require(receipt["status"] in ("succeeded", "failed"), "Missing final Run state")
    expected_fields = {
        "run_status": "status",
        "input": "input",
        "method": "method",
        "output": "output",
    }
    for check in checks:
        require(
            all(check.get(k) == receipt.get(v) for k, v in expected_fields.items()),
            "Run differs from its recorded check",
        )
    input_ref = receipt["input"]
    artifact_id = fixed(input_ref["artifact_id"])
    revision = fixed(input_ref["revision"])
    src_dir = workpoint._directory(
        workpoint._directory(workpoint._directory(db / "inputs") / artifact_id)
        / revision
    )
    raw_input = member(src_dir, ["input.json"])
    source = json.loads(raw_input)
    require(
        (
            source["schema"],
            source["project_id"],
            source["artifact_id"],
            source["revision"],
            source["representation"],
        )
        == (
            "kosmox.input/1",
            store.project,
            artifact_id,
            revision,
            input_ref["representation"],
        ),
        "Run input scope mismatch",
    )
    hashes = source["members"]
    require(
        set(hashes) == set(core.MEMBERS) and core.revision_of(hashes) == revision,
        "Run input membership changed",
    )
    for name, expected in hashes.items():
        require(
            include(member(src_dir, ["files", name], TOTAL)) == fixed(expected),
            "Run input file is damaged",
        )
    run = {
        "receipt": include(raw_receipt),
        "status": receipt["status"],
        "input": {
            "record": include(raw_input),
            "revision": revision,
            "members": hashes,
        },
    }
    if receipt["status"] == "succeeded":
        output = receipt["output"]
        require(output["file"] == "final/output.json", "Invalid Run output locator")
        raw_output = member(run_dir, ["final", "output.json"], TOTAL)
        require(
            include(raw_output) == fixed(output["revision"]),
            "Run output differs from fixed revision",
        )
        run["output"] = {
            "revision": output["revision"],
            "artifactId": output["artifact_id"],
        }
    return run


def package(store, args):
    steps = args["steps"]
    threshold = args["threshold"]
    require(
        isinstance(steps, list)
        and len(steps) <= 256
        and len(set(steps)) == len(steps)
        and type(threshold) is int
        and 1 <= threshold <= 256,
        "Invalid step batch",
    )
    if len(steps) < threshold:
        return {"status": "pending", "count": len(steps), "threshold": threshold}
    linked = {}
    events = {}
    gaps = []
    points = []
    run_refs = {}
    for step in sorted(steps):
        records = store.events(step)
        require(
            records[0]["op"] == "step.begin" and records[-1]["op"] == "step.end",
            "A submitted step has not ended",
        )
        events[step] = records
        for record in records:
            if record.get("run_id"):
                run_refs.setdefault(record["run_id"], []).append(record)
            ref = record.get("session_ref")
            if ref:
                key = (ref["runtime"], ref["native_id"])
                turns = linked.setdefault(key, set())
                if record.get("turn_ref"):
                    turns.add(record["turn_ref"])
        for boundary in [records[0], records[-1]]:
            point = boundary.get("checkpoint")
            if not point:
                gaps.append(
                    {
                        "step": step,
                        "boundary": boundary["op"],
                        "reason": boundary.get("capture", {}).get("reason", "missing"),
                    }
                )
            else:
                points.append(point)
    exports = {}
    for item in args.get("exports", []):
        key = (item["runtime"], item["nativeId"])
        if key in linked:
            require(key not in exports, "Duplicate session export")
            exports[key] = item
    sessions = []
    data = {}
    used = 0

    def include(raw):
        nonlocal used
        h = digest(raw)
        if h not in data:
            used += len(raw)
            require(used <= TOTAL, "Offline block exceeds its byte budget")
            data[h] = len(raw)
            store.put(raw)
        return h

    for key, turns in sorted(linked.items()):
        item = exports.get(key)
        if not item or item.get("complete") is not True:
            gaps.append(
                {
                    "runtime": key[0],
                    "nativeId": key[1],
                    "reason": "incomplete_native_export",
                }
            )
            continue
        messages = item.get("turns")
        require(
            isinstance(messages, list)
            and all(
                isinstance(m, dict) and isinstance(m.get("id"), str) for m in messages
            ),
            "Invalid session turns",
        )
        names = [m["id"] for m in messages]
        if (
            not names
            or any(not name.strip() for name in names)
            or len(names) != len(set(names))
            or not turns.issubset(set(names))
        ):
            gaps.append(
                {
                    "runtime": key[0],
                    "nativeId": key[1],
                    "reason": "missing_or_duplicate_turn",
                }
            )
            continue
        sessions.append(
            {
                "runtime": key[0],
                "nativeId": key[1],
                "observedTurns": sorted(turns),
                "export": include(encoded(item)),
            }
        )
    runs = {}
    for run_id, checks in sorted(run_refs.items()):
        try:
            runs[run_id] = run_materials(store, run_id, checks, include)
        except (OSError, ValueError, KeyError, TypeError):
            gaps.append({"run": run_id, "reason": "missing_or_unverified_run_material"})
    if gaps:
        return {"status": "incomplete", "gaps": gaps}
    checkroot = store.root / ".kosmox"
    for point in points:
        h = fixed(point["manifest_sha256"])
        env_hash = fixed(point["environment_sha256"])
        manifest = workpoint.verify(checkroot, h)
        require(
            manifest["environment_sha256"] == env_hash,
            "Mismatched checkpoint environment",
        )
        for group, address in [("manifests", h), ("environments", env_hash)] + [
            ("blobs", f["sha256"]) for f in manifest["files"]
        ]:
            fixed(address)
            if address in data:
                continue
            path = checkroot / "workpoints" / group / address
            size = workpoint._regular(path).st_size
            require(size + used <= TOTAL, "Offline block exceeds its byte budget")
            require(include(path.read_bytes()) == address, "Workpoint content changed")
    manifest = {
        "schema": "kosmox.work-delivery/1",
        "scope": store.ids,
        "steps": events,
        "sessions": sessions,
        "runs": runs,
        "objects": data,
    }
    return {
        "status": "sealed",
        "batch": store.put_record("batch", manifest),
        "steps": len(steps),
        "sessions": len(sessions),
        "objects": len(data),
        "bytes": used,
    }


def receive(store, args):
    source = source_exchange(store, args)
    try:
        address = fixed(args["batch"])
        batch = source.read("batch", address)
        require(
            batch["schema"] == "kosmox.work-delivery/1"
            and batch["scope"] == source.ids,
            "Invalid delivery scope",
        )
        spec = batch["objects"]
        require(
            all(type(size) is int and size >= 0 for size in spec.values()),
            "Invalid delivery index",
        )
        require(
            sum(spec.values()) <= TOTAL,
            "Offline delivery exceeds its byte budget",
        )
        for key, size in batch["objects"].items():
            raw = source.blob(key)
            require(
                len(raw) == size and store.put(raw) == key, "Invalid delivery content"
            )
        associated = {}
        needed_runs = set()
        for records in batch["steps"].values():
            for record in records:
                if record.get("run_id"):
                    needed_runs.add(record["run_id"])
                ref = record.get("session_ref")
                if ref:
                    turns = associated.setdefault(
                        (ref["runtime"], ref["native_id"]), set()
                    )
                    if record.get("turn_ref"):
                        turns.add(record["turn_ref"])
        manifests = batch.get("runs", {})
        require(
            set(manifests) == needed_runs, "Delivery is missing referenced Run evidence"
        )
        for run in manifests.values():
            required = [
                run["receipt"],
                run["input"]["record"],
                *run["input"]["members"].values(),
            ]
            if run["status"] == "succeeded":
                required.append(run["output"]["revision"])
            require(
                all(address in spec for address in required),
                "Delivery is missing referenced Run content",
            )
        delivered = set()
        for session in batch["sessions"]:
            identity = (session["runtime"], session["nativeId"])
            require(
                identity in associated and identity not in delivered,
                "Unrelated or duplicate native session export",
            )
            require(session["export"] in spec, "Missing native session export")
            export = json.loads(store.blob(session["export"]))
            names = [t["id"] for t in export["turns"]]
            require(
                export["complete"] is True
                and (export["runtime"], export["nativeId"]) == identity
                and names
                and all(isinstance(n, str) and n.strip() for n in names)
                and len(set(names)) == len(names)
                and associated[identity].issubset(names),
                "Incomplete native session export",
            )
            delivered.add(identity)
        require(
            delivered == set(associated),
            "Delivery is missing an associated native session",
        )
        require(
            store.put_record("batch", batch) == address, "Invalid delivered manifest"
        )
        receipt = {
            "schema": "kosmox.work-delivery-receipt/1",
            "source": source.ids,
            "destination": store.ids,
            "batch": address,
            "objects": len(batch["objects"]),
            "bytes": sum(batch["objects"].values()),
        }
        return {
            "status": "received",
            "receipt": store.put_record("receipt", receipt),
            "batch": address,
        }
    finally:
        source.conn.close()


def main(message):
    store = Exchange(message)
    try:
        action = message["action"]
        args = message["args"]
        if action in ("resources", "read", "history", "implementation", "batch-member"):
            return capability(message, store, action, args)

        def apply():
            if action == "seal":
                return package(store, args)
            if action == "receive":
                return receive(store, args)
            return capability(message, store, action, args)

        return store.mutate(action, args, apply)
    finally:
        store.conn.close()


if __name__ == "__main__":
    try:
        print(json.dumps({"result": main(json.load(sys.stdin))}, ensure_ascii=True))
    except (ValueError, OSError, KeyError, TypeError, sqlite3.Error) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=True))
        sys.exit(1)
