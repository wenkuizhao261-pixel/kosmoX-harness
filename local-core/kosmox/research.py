"""Everyday research in a trusted local project. All operations require work_id.

work.update compares expected_revision (starting at 1) before changing title,
focus or status and can record a reason and a researcher-selected basis_run_id
on that revision. step.record(title, objective, outcome?) and note.add(text)
accept an optional run_id owned by this Work. material.attach(path) is a local
file-picker/CLI operation only. It returns a material_id and a SHA-256 revision.
material.read(material_id, revision) reads at most PREVIEW_BYTES of that copy.
validation.record(run_id, criterion, observed, verdict, limitations?) pins a
scientific judgement to its actual receipt. research.state lists the latest
100 records of each kind, in chronological order. work.handoff returns up to
8 recent entries per kind, abbreviated text and the original record ids.
research.evolution returns the latest 40 recorded changes, steps, checks and
notes in chronological order. A Work with no such records has an empty timeline.
"""
import codecs
import hashlib
from heapq import nlargest
from itertools import chain
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from . import core


PREVIEW_BYTES = 16384
STATUSES = {"active", "paused", "completed", "archived"}
VERDICTS = {"passed", "failed", "undetermined"}
TEXT_LIMIT = {"title": 240, "focus": 2000, "text": 4000, "objective": 2000,
              "outcome": 4000, "criterion": 2000, "observed": 4000, "limitations": 2000, "reason": 2000}


class ResearchError(ValueError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


def _storage_path(path):
    return core.storage_path(path)


def _context(folder, args, required=(), optional=()):
    allowed = {"work_id", *required, *optional}
    if not isinstance(args, dict) or set(args) - allowed or not {"work_id", *required} <= set(args):
        raise ResearchError("invalid_arguments", "Supply the named arguments for this operation")
    db, project = core.open_project(folder)
    try:
        work = core.locate_work(db, project, args["work_id"])
    except ValueError as exc:
        raise ResearchError("reference_unavailable", "Work unavailable in this project") from exc
    return _storage_path(work), {"project_id": project["project_id"], "work_id": work.name}


def _text(args, key, allow_empty=False):
    value = args[key]
    if not isinstance(value, str) or (not allow_empty and not value.strip()):
        raise ResearchError("invalid_arguments", f"{key} requires text")
    if len(value) > TEXT_LIMIT.get(key, 64):
        raise ResearchError("invalid_arguments", f"{key} exceeds its length limit")
    return value.strip()


def _work_state(work, scope):
    work = _storage_path(work)
    directory = work / "research" / "revisions"
    versions = (int(p.name) for p in directory.glob("[0-9]*") if p.name.isdigit() and p.is_dir())
    latest = max(versions, default=1)
    if latest == 1:
        return {**scope, "title": core.read_record(work / "work.json")["title"],
                "focus": "", "status": "active", "work_revision": 1}
    return core.read_record(directory / str(latest) / "record.json")


def _publish(destination, record):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent, prefix=".stage-") as temp:
        stage = Path(temp) / "complete"
        stage.mkdir()
        core.write_record(stage / "record.json", record)
        return core.publish_dir(stage, destination)


def work_update(folder, args):
    work, scope = _context(folder, args, ("expected_revision",), ("title", "focus", "status", "reason", "basis_run_id"))
    current = _work_state(work, scope)
    expected = args["expected_revision"]
    if type(expected) is not int or expected < 1:
        raise ResearchError("invalid_arguments", "expected_revision must be a positive integer")
    changes = {key: _text(args, key, allow_empty=(key == "focus"))
               for key in ("title", "focus", "status") if key in args}
    if not changes or ("status" in changes and changes["status"] not in STATUSES):
        raise ResearchError("invalid_arguments", "Supply a title, focus or supported Work status")
    if current["work_revision"] != expected:
        raise ResearchError("revision_conflict", "Work changed; reopen the latest revision")
    record = {**current, **changes, "work_revision": expected + 1, "updated_at": core.now()}
    record.pop("reason", None)
    record.pop("basis_run_id", None)
    if "reason" in args:
        reason = _text(args, "reason", allow_empty=True)
        if reason:
            record["reason"] = reason
    if "basis_run_id" in args:
        run_id = core.checked_id(args["basis_run_id"], 32)
        run = core.show(folder, work.name, run_id)
        record["basis_run_id"] = run["run_id"]
    if not _publish(work / "research" / "revisions" / str(expected + 1), record):
        raise ResearchError("revision_conflict", "Another update won this Work revision")
    return record


def _entry(folder, args, kind, required, optional):
    work, scope = _context(folder, args, required, (*optional, "run_id"))
    record = {**scope, kind + "_id": uuid4().hex, "created_at": core.now()}
    for key in (*required, *optional):
        if key in args:
            record[key] = _text(args, key)
    if "run_id" in args:
        try:
            run = core.show(folder, work.name, core.checked_id(args["run_id"], 32))
        except ValueError as exc:
            raise ResearchError("reference_unavailable", "Run unavailable in this Work") from exc
        record["run_id"] = run["run_id"]
    if not _publish(work / "research" / (kind + "s") / record[kind + "_id"], record):
        raise ResearchError("revision_conflict", "Record identifier already exists")
    return record


def step_record(folder, args):
    return _entry(folder, args, "step", ("title", "objective"), ("outcome",))


def note_add(folder, args):
    return _entry(folder, args, "note", ("text",), ())


def material_attach(folder, args):
    work, scope = _context(folder, args, ("path",))
    chosen = args["path"]
    if not isinstance(chosen, (str, os.PathLike)) or not str(chosen):
        raise ResearchError("invalid_arguments", "Select a regular file")
    source = Path(chosen).resolve()
    if not source.is_file():
        raise ResearchError("reference_unavailable", "Selected file unavailable")
    key = hashlib.sha256(core.encode([scope, os.path.normcase(str(source))])).hexdigest()[:32]
    directory = work / "research" / "materials" / key
    directory.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=directory, prefix=".stage-") as temp:
        stage = Path(temp) / "complete"
        stage.mkdir()
        copied = stage / "content"
        with source.open("rb") as original, copied.open("xb") as target:
            hasher = hashlib.sha256()
            while chunk := original.read(1024 * 1024):
                hasher.update(chunk)
                target.write(chunk)
        revision = hasher.hexdigest()
        with copied.open("rb") as stream:
            preview_hash = hashlib.sha256(stream.read(PREVIEW_BYTES)).hexdigest()
        record = {**scope, "material_id": key, "revision": revision, "name": source.name,
                  "bytes": copied.stat().st_size, "created_at": core.now(), "preview_sha256": preview_hash}
        core.write_record(stage / "record.json", record)
        core.publish_dir(stage, directory / revision)
    return core.read_record(directory / revision / "record.json")


def material_read(folder, args):
    work, scope = _context(folder, args, ("material_id", "revision"))
    try:
        key = core.checked_id(args["material_id"], 32)
        revision = core.checked_id(args["revision"], 64)
        base = work / "research" / "materials" / key / revision
        record = core.read_record(base / "record.json")
        if any(record.get(k) != v for k, v in {**scope, "material_id": key, "revision": revision}.items()):
            raise ValueError("Scope mismatch")
        with (base / "content").open("rb") as stream:
            size = os.fstat(stream.fileno()).st_size
            sample = stream.read(PREVIEW_BYTES)
    except (FileNotFoundError, ValueError) as exc:
        raise ResearchError("reference_unavailable", "Material revision unavailable in this Work") from exc
    if size != record["bytes"] or hashlib.sha256(sample).hexdigest() != record["preview_sha256"]:
        raise ResearchError("source_changed", "Stored material preview no longer matches its revision")
    truncated = size > len(sample)
    try:
        preview = codecs.getincrementaldecoder("utf-8-sig")().decode(sample, final=not truncated)
    except UnicodeDecodeError:
        preview = None
    if preview is not None and any(ord(c) < 32 and c not in "\t\r\n" for c in preview):
        preview = None
    return {**record, "preview": preview, "truncated": truncated}


def validation_record(folder, args):
    work, scope = _context(folder, args, ("run_id", "criterion", "observed", "verdict"), ("limitations",))
    verdict = _text(args, "verdict")
    if verdict not in VERDICTS:
        raise ResearchError("invalid_arguments", "verdict must be passed, failed or undetermined")
    run = core.show(folder, work.name, core.checked_id(args["run_id"], 32))
    record = {**scope, "validation_id": uuid4().hex, "created_at": core.now(),
              "run_id": run["run_id"], "run_status": run["status"],
              "input": run["input"], "output": run.get("output"), "method": run["method"],
              "criterion": _text(args, "criterion"), "observed": _text(args, "observed"),
              "verdict": verdict, "limitations": _text(args, "limitations", True) if "limitations" in args else ""}
    if not _publish(work / "research" / "validations" / record["validation_id"], record):
        raise ResearchError("revision_conflict", "Validation identifier already exists")
    return record


def _research_state(folder, args, limit):
    work, scope = _context(folder, args)
    state = _work_state(work, scope)
    state["truncated"] = {}
    for kind in ("steps", "notes", "materials", "validations"):
        directory = work / "research" / kind
        pattern = "*/*/record.json" if kind == "materials" else "*/record.json"
        entries = (core.read_record(p) for p in directory.glob(pattern)
                   if not any(part.startswith(".") for part in p.relative_to(directory).parts))
        latest = nlargest(limit + 1, entries, key=lambda r: (r["created_at"], r[kind[:-1] + "_id"]))
        if any(row.get(k) != v for row in latest for k,v in scope.items()):
            raise ResearchError("reference_unavailable", "Record belongs to another Work")
        state["truncated"][kind] = len(latest) > limit
        state[kind] = latest[:limit][::-1]
    return state


def research_state(folder, args):
    return _research_state(folder, args, 100)


def research_evolution(folder, args):
    from . import evolution
    work, scope = _context(folder, args)
    directory = work / "research"
    fields = ("work_revision", "title", "focus", "status")

    def bound_record(path):
        record = core.read_record(path)
        if any(record.get(key) != value for key, value in scope.items()):
            raise ResearchError("reference_unavailable", "Record belongs to another Work")
        return record

    def revisions():
        base = bound_record(work / "work.json")
        previous = {"work_revision": 1, "title": base["title"], "focus": "", "status": "active"}
        revision_dir = directory / "revisions"
        numbers = sorted(int(path.name) for path in revision_dir.glob("[0-9]*") if path.is_dir() and path.name.isdigit())
        for number in numbers:
            record = bound_record(revision_dir / str(number) / "record.json")
            if record["work_revision"] != number or previous["work_revision"] + 1 != number:
                raise ResearchError("integrity", "Work revision history is incomplete")
            current = {key: record[key] for key in fields}
            labels = {"title": "标题", "focus": "目标", "status": "状态"}
            changed = [label for key, label in labels.items() if current[key] != previous[key]]
            event = {"kind": "work_revision", "at": record["updated_at"], "title": "工作修订",
                     "detail": "、".join(changed) if changed else "保存工作设置",
                     "previous": previous, "current": current}
            if record.get("reason"):
                event["reason"] = record["reason"]
            if record.get("basis_run_id"):
                event["run_id"] = record["basis_run_id"]
            yield (event["at"], f"revision-{number:020d}", event)
            previous = current

    def entries():
        for kind in ("step", "validation", "note"):
            for path in (directory / (kind + "s")).glob("*/record.json"):
                if path.parent.name.startswith("."):
                    continue
                record = bound_record(path)
                if kind == "step":
                    title = record["title"]
                    detail = "目标：" + record["objective"]
                    if record.get("outcome"):
                        detail += "\n结果：" + record["outcome"]
                elif kind == "validation":
                    verdict_label = {"passed":"通过", "failed":"不通过", "undetermined":"未确定"}
                    title = "科研核验 · " + verdict_label[record["verdict"]]
                    detail = "判据：" + record["criterion"] + "\n观察：" + record["observed"]
                    if record.get("limitations"):
                        detail += "\n限制：" + record["limitations"]
                else:
                    title, detail = "工作笔记", record["text"]
                event = {"kind":kind, "at":record["created_at"], "title":title, "detail":detail}
                if record.get("run_id"):
                    event["run_id"] = record["run_id"]
                yield (event["at"], record[kind + "_id"], event)

    recent = nlargest(41, chain(revisions(), entries()), key=lambda row: (row[0], row[1]))
    return {**scope, "events":[row[2] for row in reversed(recent[:40])], "truncated":len(recent) > 40,
            **evolution.view(work, scope, _work_state(work, scope)["focus"])}


def evolution_get(folder, args):
    from . import evolution
    return evolution.get(folder, args)


def work_handoff(folder, args):
    from . import evolution
    from .step_agreement import dispatch as agreement_dispatch
    state = _research_state(folder, args, 8)
    work, scope = _context(folder, args)
    state.update(evolution.view(work, scope, state["focus"], limit=8))
    compact = {"steps": ("step_id","title","objective","outcome","run_id"),
               "notes": ("note_id","text","run_id"), "materials": ("material_id","revision","name","bytes"),
               "validations": ("validation_id","run_id","run_status","criterion","observed","verdict","limitations")}
    for kind, fields in compact.items():
        state[kind] = [{k: (r[k][:320] + "…" if isinstance(r[k],str) and len(r[k]) > 320 else r[k])
                        for k in fields if k in r} for r in state[kind]]
    db, _ = core.open_project(folder)
    def requested(run_id):
        run_request = work / "runs" / run_id / "request.json"
        if not run_request.is_file():
            run_request = db / "requests" / run_id / "request.json"
        return run_request.stat().st_mtime_ns, run_id
    ids = core.show(folder, work.name)["runs"]
    state["truncated"]["runs"] = len(ids) > 8
    state["runs"] = []
    for rid in nlargest(8, ids, key=requested):
        run = core.show(folder, work.name, rid)
        state["runs"].append({k:run.get(k) for k in ("run_id","status","requested_at","input","method","output")})
    agreements = agreement_dispatch(folder, "step.list", {"work_id": work.name, "limit": 8}, "local-user")
    state["agreements"] = agreements["steps"]
    state["truncated"]["agreements"] = agreements["truncated"]
    return state


OPS = {"work.update": work_update, "step.record": step_record, "note.add": note_add,
       "material.attach": material_attach, "material.read": material_read, "research.state": research_state,
       "validation.record": validation_record, "work.handoff": work_handoff, "research.evolution": research_evolution,
       "evolution.get": evolution_get}
