"""Versioned working agreements, operations and receipts in a trusted local project."""
import base64
from contextlib import closing, nullcontext
import hashlib
import json
import os
from pathlib import Path
import sqlite3
from urllib.parse import quote
from uuid import uuid4

from . import assessment, core, workpoint
from .coord_lock import coordination_lock
from .service import ServiceError, _origin, _scope_work, _show, _text


FIELDS = {
    "step.begin": ({"title", "agreement", "request_id"}, {"assessment_required"}),
    "step.revise": ({"step_id", "expected_revision", "agreement", "reason", "request_id"}, set()),
    "step.end": ({"step_id", "expected_revision", "status", "outcome", "request_id"}, set()),
    "step.check": ({"step_id", "agreement_revision", "observed", "verdict", "request_id"}, {"limitations", "run_id", "attempt_id"}),
    "step.read": ({"step_id"}, {"revision", "checks_before"}),
    "step.list": (set(), {"limit", "cursor"}),
    **assessment.FIELDS,
}
OPS = frozenset(FIELDS)
AGREEMENT_FIELDS = frozenset({"objective", "requirements", "completion_standard", "reference_basis", "check_method"})
MAX_RECENT = 50
DB_NAME = "step-agreements.sqlite3"


def _positive(value, name):
    if type(value) is not int or not 1 <= value < 2**31:
        raise ServiceError("INVALID_ARGUMENT", f"{name} must be a positive integer")
    return value


def _arguments(op, args):
    required, optional = FIELDS[op]
    if set(args) - required - optional - {"work_id"} or not (required | {"work_id"}) <= args.keys():
        raise ServiceError("INVALID_ARGUMENT", "Supply only the documented research step arguments")
    data = dict(args)
    if op in assessment.FIELDS:
        assessment.validate(data)
    if "assessment_required" in data and type(data["assessment_required"]) is not bool:
        raise ServiceError("INVALID_ARGUMENT", "Expected a boolean assessment_required")
    if "agreement" in data:
        agreement = data["agreement"]
        if not isinstance(agreement, dict) or "objective" not in agreement or set(agreement) - AGREEMENT_FIELDS:
            raise ServiceError("INVALID_ARGUMENT", "Supply a working agreement including an objective")
        # Optional fields can be omitted or explicitly cleared when replacing an agreement.
        result = {"objective": _text(agreement["objective"], "objective", 2000)}
        for key in AGREEMENT_FIELDS - {"objective"}:
            if key in agreement and agreement[key] != "":
                result[key] = _text(agreement[key], key, 2000)
        data["agreement"] = result
    for key, limit in {"title": 240, "reason": 2000, "outcome": 4000, "observed": 4000,
                       "limitations": 2000, "request_id": 128, "cursor": 200}.items():
        if key in data:
            if op == "step.assess" and key == "limitations":
                continue
            if key == "limitations" and data[key] == "":
                del data[key]
            else:
                data[key] = _text(data[key], key, limit)
    for key in ("step_id", "work_id", "run_id"):
        if key in data:
            core.checked_id(data[key], 32)
    for key in ("revision", "expected_revision", "agreement_revision", "assessment_revision", "limit", "checks_before"):
        if key in data:
            _positive(data[key], key)
    if "limit" in data and data["limit"] > 100:
        raise ServiceError("INVALID_ARGUMENT", "Read at most 100 steps per page")
    if "verdict" in data and data["verdict"] not in ("passed", "failed", "undetermined"):
        raise ServiceError("INVALID_ARGUMENT", "Unknown check result")
    if "status" in data and data["status"] not in ("completed", "failed", "interrupted"):
        raise ServiceError("INVALID_ARGUMENT", "Unknown final step status")
    return data


def _database(db, create):
    file = db / DB_NAME
    if file.is_symlink() or (file.exists() and (not file.is_file() or file.stat().st_nlink != 1)):
        raise ServiceError("INTEGRITY", "Invalid working agreement store")
    if not create and not file.exists():
        return None
    # Rust canonicalize() returns Windows verbatim paths. Put special characters
    # in the URI path, including the leading slashes of a network share.
    name = file.as_posix()
    if os.name == "nt":
        if name.startswith("//?/UNC/"):
            name = "//" + name[8:]
        elif name.startswith("//?/"):
            name = name[4:]
        name = "///" + name
    connection = sqlite3.connect("file:" + quote(name, safe="/:") + ("?mode=rwc" if create else "?mode=ro"),
                                 uri=True, timeout=20, isolation_level=None)
    connection.row_factory = sqlite3.Row
    if create:
        try:
            connection.executescript("""
            CREATE TABLE IF NOT EXISTS steps (
                project TEXT NOT NULL, work TEXT NOT NULL, id TEXT PRIMARY KEY,
                title TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL, updated TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS by_work ON steps (project,work,updated DESC,id DESC);
            CREATE TABLE IF NOT EXISTS events (
                seq INTEGER PRIMARY KEY, project TEXT NOT NULL, step TEXT NOT NULL, op TEXT NOT NULL,
                revision INTEGER NOT NULL, actor TEXT NOT NULL, request TEXT NOT NULL,
                fingerprint TEXT NOT NULL, receipt TEXT NOT NULL, UNIQUE(project,actor,request)
            );
            CREATE INDEX IF NOT EXISTS by_step ON events (step,op,revision,seq);
            """)
        except BaseException:
            connection.close()
            raise
    return connection


def lookup_step_request(folder, work_id, actor, request_id):
    """Read the original Harbor creation receipt for a suspended coordination intent."""
    db, metadata = core.open_project(folder)
    work = _scope_work(db, metadata, work_id)
    conn = _database(db, False)
    if conn is None:
        return None
    with closing(conn):
        row = conn.execute("""SELECT e.receipt FROM events e JOIN steps s ON s.id=e.step
            WHERE e.op='step.begin' AND e.project=? AND e.actor=? AND e.request=? AND s.work=?""",
            (metadata["project_id"], actor, request_id, work.name)).fetchone()
        if row is None:
            return None
        receipt = json.loads(row[0])
        if receipt["copy_id"] != metadata["copy_id"] or receipt["work_id"] != work.name:
            return None
        return receipt


def _lookup(conn, scope, step):
    row = conn.execute("SELECT * FROM steps WHERE project=? AND work=? AND id=?", (*scope, step)).fetchone()
    if row is None:
        raise ServiceError("NOT_FOUND", "Research step unavailable in this Work")
    return row


def _events(conn, step, ops, limit, revision=None):
    bindings = [step, *ops]
    query = "SELECT receipt FROM events WHERE step=? AND op IN (" + ",".join("?" for _ in ops) + ")"
    if revision is not None:
        query += " AND revision=?"
        bindings.append(revision)
    rows = conn.execute(query + " ORDER BY seq DESC LIMIT ?", (*bindings, limit + 1)).fetchall()
    return [json.loads(row[0]) for row in reversed(rows[:limit])], len(rows) > limit


def _agreement(conn, step, revision):
    records, _ = _events(conn, step, ("step.begin", "step.revise"), 1, revision)
    if not records:
        raise ServiceError("NOT_FOUND", "Working agreement revision unavailable in this step")
    return records[0]


def _ending(conn, step):
    row = conn.execute("""SELECT receipt FROM events WHERE step=? AND
        (op='step.end' OR (op='step.assess' AND json_extract(receipt,'$.closes_task')=1))
        ORDER BY seq DESC LIMIT 1""", (step,)).fetchone()
    return json.loads(row[0]) if row else None


def _read(conn, row, revision, checks_before=None):
    step = row["id"]
    chosen = _agreement(conn, step, revision)
    beginning = _agreement(conn, step, 1)
    ending = _ending(conn, step)
    latest, more_versions = _events(conn, step, ("step.begin", "step.revise"), MAX_RECENT)
    rows = conn.execute(
        "SELECT seq,receipt FROM events WHERE step=? AND op='step.check' AND seq<? ORDER BY seq DESC LIMIT ?",
        (step, checks_before if checks_before is not None else 2**63 - 1, MAX_RECENT + 1)
    ).fetchall()
    checks = [json.loads(entry["receipt"]) for entry in reversed(rows[:MAX_RECENT])]
    more_checks = len(rows) > MAX_RECENT
    return {
        "project_id": row["project"], "work_id": row["work"], "step_id": step,
        "title": row["title"], "agreement": chosen["agreement"], "revision": revision,
        "current_revision": row["revision"], "status": row["status"], "updated_at": row["updated"],
        "revisions": latest, "checks": checks, "truncated": {"revisions": more_versions, "checks": more_checks},
        "next_checks_before": rows[MAX_RECENT-1]["seq"] if more_checks else None,
        "before": beginning["checkpoint"], "after": ending["checkpoint"] if ending else None,
        "begin": beginning, "end": ending,
    }


def _list(conn, scope, limit, cursor):
    where = "project=? AND work=?"
    values = list(scope)
    if cursor:
        try:
            updated, key = json.loads(base64.b64decode(cursor, altchars=b"-_", validate=True))
            core.checked_id(key, 32)
            _text(updated, "cursor time", 50)
        except (ValueError, TypeError, ServiceError):
            raise ServiceError("INVALID_ARGUMENT", "Invalid step page cursor") from None
        where += " AND (updated,id)<(?,?)"
        values.extend((updated, key))
    rows = conn.execute("SELECT id AS step_id,title,revision,status,updated AS updated_at FROM steps WHERE "
                        + where + " ORDER BY updated DESC,id DESC LIMIT ?", (*values, limit + 1)).fetchall() if conn else []
    steps = [dict(r) for r in rows[:limit]]
    next_page = None
    if len(rows) > limit:
        last = steps[-1]
        next_page = base64.urlsafe_b64encode(json.dumps([last["updated_at"], last["step_id"]]).encode()).decode()
    return {"steps": steps, "next_cursor": next_page, "truncated": next_page is not None}


def _write_projection(work, kind, identity, record):
    from .research import _storage_path
    directory = work
    for part in ("research", kind, identity):
        directory = _storage_path(directory / part)
        directory.mkdir(exist_ok=True)
        if not directory.is_dir() or directory.is_symlink() or directory.is_junction():
            raise ServiceError("INTEGRITY", "Invalid research record directory")
    dest = directory / "record.json"
    if dest.is_symlink() or (dest.exists() and (not dest.is_file() or dest.stat().st_nlink != 1)):
        raise ServiceError("INTEGRITY", "Invalid research record destination")
    if dest.is_file() and core.read_record(dest) == record:
        return
    temp = directory / (".step-" + uuid4().hex + ".tmp")
    try:
        with temp.open("xb") as stream:
            stream.write(core.encode(record))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, dest)
    finally:
        temp.unlink(missing_ok=True)


def _project_step(conn, work, result):
    # The graph consumes the existing record shapes. Regenerate them from committed events on retry.
    step = result["step_id"]
    row = conn.execute("SELECT * FROM steps WHERE id=?", (step,)).fetchone()
    begin = _agreement(conn, step, 1)
    agreement = _agreement(conn, step, row["revision"])["agreement"]
    record = {"project_id": row["project"], "work_id": row["work"], "step_id": step,
              "created_at": begin["at"], "title": row["title"], "objective": agreement["objective"],
              "agreement_revision": row["revision"], "status": row["status"]}
    if row["status"] != "active":
        end = _ending(conn, step)
        record["outcome"] = end["outcome"]
        if end.get("closes_task"):
            record["closing_assessment_revision"] = end["assessment_revision"]
    _write_projection(work, "steps", step, record)
    if result["op"] == "step.check" and "run_id" in result:
        agreed = _agreement(conn, step, result["agreement_revision"])["agreement"]
        check = {**result, "validation_id": result["check_id"], "created_at": result["at"],
                 "criterion": result.get("check_criterion") or agreed.get("completion_standard") or agreed.get("check_method") or agreed["objective"]}
        _write_projection(work, "validations", check["validation_id"], check)


def _mutate(conn, folder, db, work, scope, copy_id, op, data, actor, origin, turn, check_criterion=None, checkpoint=None):
    project_id, work_id = scope
    fields = [op, data, copy_id, origin]
    if check_criterion is not None:
        fields.append(check_criterion)
    fingerprint = hashlib.sha256(core.encode(fields)).hexdigest()
    replay = conn.execute("SELECT fingerprint,receipt FROM events WHERE project=? AND actor=? AND request=?",
                          (project_id, actor, data["request_id"])).fetchone()
    if replay:
        if replay["fingerprint"] != fingerprint:
            raise ServiceError("CONFLICT", "This request already records a different change")
        return json.loads(replay["receipt"])
    step = data.get("step_id") or uuid4().hex
    row = _lookup(conn, scope, step) if op != "step.begin" else None
    if row and row["status"] != "active" and check_criterion is None and op != "step.assess":
        raise ServiceError("CONFLICT", "This research step already ended")
    if row and data.get("expected_revision", row["revision"]) != row["revision"]:
        raise ServiceError("CONFLICT", "The working agreement changed; read its current revision")
    revision = row["revision"] if row else 1
    receipt = {"project_id": project_id, "copy_id": copy_id, "work_id": work_id, "step_id": step,
               "op": op, "request_id": data["request_id"], "status": "active", "actor": actor}
    if origin:
        receipt["session_ref"] = origin
    if turn:
        receipt["turn_ref"] = turn
    if op == "step.begin":
        receipt.update(title=data["title"], agreement=data["agreement"], continue_research=True,
                       **checkpoint)
        if data.get("assessment_required"):
            receipt["assessment_required"] = True
    elif op == "step.revise":
        if _agreement(conn, step, 1).get("assessment_required"):
            assessment.authorize_revision(db, {"project_id":project_id, "copy_id":copy_id, "work_id":work_id},
                                          data, origin, actor, _agreement(conn, step, revision)["agreement"])
        revision += 1
        receipt.update(agreement=data["agreement"], reason=data["reason"])
    elif op == "step.check":
        if check_criterion is None and (_agreement(conn, step, 1).get("assessment_required") or "attempt_id" in data):
            assessment.authorize(db, {"project_id":project_id, "copy_id":copy_id, "work_id":work_id}, data, origin, actor)
        if "attempt_id" in data:
            receipt["attempt_id"] = core.checked_id(data["attempt_id"], 32)
        version = _agreement(conn, step, data["agreement_revision"])
        receipt.update(check_id=uuid4().hex, agreement_revision=version["revision"],
                       observed=data["observed"], verdict=data["verdict"])
        if check_criterion is not None:
            receipt.update(check_criterion=check_criterion, status=row["status"])
        if "limitations" in data:
            receipt["limitations"] = data["limitations"]
        if "run_id" in data:
            run = _show(folder, work_id, data["run_id"])
            receipt.update(run_id=run["run_id"], run_status=run["status"], input=run["input"],
                           method=run["method"], output=run.get("output"))
    elif op == "step.assess":
        assessment.write(conn, folder, db, work, scope, row, receipt, data, origin, actor)
        if "status" in data:
            receipt.update(outcome=data["body"][:4000], **checkpoint)
    elif op == "step.end":
        if _agreement(conn, step, 1).get("assessment_required"):
            raise ServiceError("CONFLICT", "Close this Task together with its assessment")
        receipt.update(status=data["status"], outcome=data["outcome"], **checkpoint)
    receipt.update(revision=revision, at=core.now())
    if row:
        conn.execute("UPDATE steps SET revision=?,status=?,updated=? WHERE id=?",
                     (revision, receipt["status"], receipt["at"], step))
    else:
        conn.execute("INSERT INTO steps VALUES(?,?,?,?,?,?,?)",
                     (*scope, step, data["title"], revision, receipt["status"], receipt["at"]))
    conn.execute("INSERT INTO events(project,step,op,revision,actor,request,fingerprint,receipt) VALUES(?,?,?,?,?,?,?,?)",
                 (project_id, step, op, receipt.get("assessment_revision", revision), actor, data["request_id"], fingerprint,
                  json.dumps(receipt, ensure_ascii=False, allow_nan=False)))
    return receipt


def _capture(workspace, db):
    for attempt in (1, 2):
        try:
            checkpoint = workpoint.capture(workspace, db)
        except workpoint.CaptureUnavailable as exc:
            if attempt == 2:
                return {"checkpoint": None, "capture": {"status": "missing", "attempts": attempt,
                                                        "reason": exc.reason}}
        except ValueError as exc:
            raise ServiceError("capture_failed", "The working copy or checkpoint store could not be verified") from exc
        else:
            return {"checkpoint": checkpoint, "capture": {"status": "captured", "attempts": attempt}}


def dispatch(folder, op, args, actor, session_origin_ref=None, *, workspace_root=None, turn_ref=None, check_criterion=None):
    data = _arguments(op, args)
    if check_criterion is not None:
        if op != "step.check" or not actor.startswith("service:") or "run_id" not in data:
            raise ServiceError("FORBIDDEN", "A released operation checks the output of its own Run")
        check_criterion = _text(check_criterion, "operation output criterion", 2000)
        run = _show(folder, data["work_id"], data["run_id"])
        agreement = run.get("agreement_ref") or {}
        operation = run.get("operation_ref") or {}
        if (agreement.get("step_id") != data["step_id"] or agreement.get("revision") != data["agreement_revision"]
            or operation.get("output_check") != check_criterion or actor != "service:" + str(operation.get("operation_id"))):
            raise ServiceError("CONFLICT", "The output check does not belong to this invocation and agreement")
    db, project = core.open_project(folder)
    work = _scope_work(db, project, data["work_id"])
    scope = (project["project_id"], work.name)
    origin = None
    if session_origin_ref is not None:
        origin = _origin(work, *scope, session_origin_ref)
        if actor != "harness:" + origin["runtime"]:
            raise ServiceError("CONFLICT", "Caller does not own this session reference")
    if turn_ref is not None:
        if origin is None:
            raise ServiceError("INVALID_ARGUMENT", "A native turn requires a bound session")
        turn_ref = _text(turn_ref, "native message location", 512)
    write = op not in {"step.list", "step.read", "assessment.get", "assessment.outbox"}
    key = (*scope, project["copy_id"])
    try:
        conn = _database(db, write)
        if conn is None:
            if op == "assessment.outbox":
                return assessment.outbox(None, key, data.get("after", 0), data.get("limit", 50))
            if op == "step.list":
                return _list(None, scope, data.get("limit", 50), data.get("cursor"))
            raise ServiceError("NOT_FOUND", "Research step unavailable in this Work")
        with closing(conn):
            if not write:
                conn.execute("BEGIN")
            if op == "assessment.get":
                return assessment.get(conn, key, data["step_id"], data.get("assessment_revision"))
            if op == "assessment.outbox":
                return assessment.outbox(conn, key, data.get("after", 0), data.get("limit", 50))
            if op == "step.list":
                return _list(conn, scope, data.get("limit", 50), data.get("cursor"))
            if op == "step.read":
                row = _lookup(conn, scope, data["step_id"])
                return _read(conn, row, data.get("revision", row["revision"]), data.get("checks_before"))
            checkpoint = None
            if op in ("step.begin", "step.end") or op == "step.assess" and "status" in data:
                replay = conn.execute("SELECT 1 FROM events WHERE project=? AND actor=? AND request=?",
                                      (scope[0], actor, data["request_id"])).fetchone()
                if not replay:
                    checkpoint = _capture(Path(workspace_root) if workspace_root else Path(folder), db)
            with coordination_lock(db) if op != "step.check" else nullcontext():
                conn.execute("BEGIN IMMEDIATE")
                result = _mutate(conn, folder, db, work, scope, project["copy_id"], op, data,
                                 actor, origin, turn_ref, check_criterion, checkpoint)
                conn.commit()
            # Serialize updates to the optional graph projection against newer writers.
            conn.execute("BEGIN IMMEDIATE")
            _project_step(conn, work, result)
            if op == "step.assess":
                result = {**result, "projection": assessment.project(conn, work, key, result["step_id"])}
            conn.commit()
            return result
    except sqlite3.Error as exc:
        raise ServiceError("STORE_UNAVAILABLE", "Could not access the working agreement records; retry with the same request") from exc
