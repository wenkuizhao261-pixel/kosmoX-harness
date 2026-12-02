"""App services scoped to the project directory chosen by the host."""
from __future__ import annotations

import hashlib
import json
from importlib import import_module
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
from zipfile import BadZipFile

from . import core

LIMIT = 100
MAX_MEMBER_BYTES = 64 * 1024 * 1024
CAPABILITY = {
    "id": "floquet.directionality", "name": "谐波方向性", "representation": core.REPRESENTATION,
    "polarizations": ["all", "TE", "TM"], "unit": "fraction of incident power",
    "selector": "harmonic", "scope": "均匀无损薄板，零衍射级，上侧 TE 载波入射",
}


class ServiceError(Exception):
    def __init__(self, code, message, run_id=None):
        self.code, self.message, self.run_id = code, message, run_id
        super().__init__(message)


def _text(value, label, limit):
    if not isinstance(value, str) or not 0 < len(value.strip()) <= limit or "\0" in value:
        raise ServiceError("INVALID_ARGUMENT", f"Invalid {label}")
    return value.strip()


def _scope_work(db, project, work_id):
    core.checked_id(work_id, 32)
    if not (db / "works" / work_id / "work.json").is_file():
        raise ServiceError("NOT_FOUND", "Work unavailable in this project")
    return core.locate_work(db, project, work_id)


def _scope_input(db, project, artifact_id, revision):
    core.checked_id(artifact_id, 64)
    core.checked_id(revision, 64)
    if not (db / "inputs" / artifact_id / revision / "input.json").is_file():
        raise ServiceError("NOT_FOUND", "Input revision unavailable in this project")
    return core.resolve_input(db, project, artifact_id, revision)


def _show(folder, work_id, run_id):
    try:
        return core.show(folder, work_id, run_id)
    except ValueError as exc:
        if str(exc) in ("Run unavailable in this Work", "Saved receipt does not belong to the requested Work"):
            raise ServiceError("NOT_FOUND", "Run unavailable in this Work") from exc
        raise


def _input_summary(record):
    return {key: record[key] for key in ("artifact_id", "revision", "representation", "source_directory")} | {
        "name": Path(record["source_directory"]).name
    }


def _registered_inputs(db, project):
    entries = sorted((db / "inputs").glob("*/*/input.json"),
                     key=lambda p: (p.stat().st_mtime_ns, str(p)), reverse=True)
    rows = []
    for entry in entries[:LIMIT]:
        record, _ = _scope_input(db, project, entry.parent.parent.name, entry.parent.name)
        rows.append(_input_summary(record))
    return rows, len(entries) > LIMIT


def _work_records(work, kind, project_id, work_id):
    rows = []
    for entry in (work / kind).glob("*/record.json"):
        row = core.read_record(entry)
        if row["work_id"] != work_id or row["project_id"] != project_id:
            raise ServiceError("INTEGRITY", "Saved record belongs to a different Work")
        rows.append(row)
    id_key = "session_id" if kind == "sessions" else "feedback_id"
    return sorted(rows, key=lambda x: (x["created_at"], x[id_key]), reverse=True)


def _state(folder, db, project, work_id=None):
    from .research import _work_state

    state = {"project": project, "works": core.list_works(folder)["works"][::-1], "work": None,
             "inputs": [], "runs": [], "sessions": [], "feedback": [], "capabilities": [CAPABILITY]}
    state["inputs"], more_inputs = _registered_inputs(db, project)
    if work_id is not None:
        work = _scope_work(db, project, work_id)
        state["work"] = core.read_record(work / "work.json") | _work_state(
            work, {"work_id": work_id, "project_id": project["project_id"]})
        state["sessions"] = _work_records(work, "sessions", project["project_id"], work_id)
        state["feedback"] = _work_records(work, "feedback", project["project_id"], work_id)
        indexed = []
        for run_id in core.show(folder, work_id)["runs"]:
            request = work / "runs" / run_id / "request.json"
            if not request.is_file():
                request = db / "requests" / run_id / "request.json"
            indexed.append((request.stat().st_mtime_ns, run_id))
        for _, run_id in sorted(indexed, reverse=True)[:LIMIT]:
            receipt = _show(folder, work_id, run_id)
            state["runs"].append({k: receipt.get(k) for k in (
                "run_id", "work_id", "actor", "session_ref", "status", "requested_at", "finished_at", "input", "result", "error")})
    else:
        indexed = []
    state["truncated"] = {"inputs": more_inputs}
    for key in ("works", "runs", "sessions", "feedback"):
        total = len(indexed) if key == "runs" else len(state[key])
        state["truncated"][key] = total > LIMIT
        state[key] = state[key][:LIMIT]
    for record in state["works"]:
        record.update(_work_state(db / "works" / record["work_id"], {
            "work_id": record["work_id"], "project_id": project["project_id"]}))
    return state


def _save_work_record(work, kind, identity, value):
    parent = work / kind
    parent.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=work) as temporary:
        staged = Path(temporary) / "record"
        staged.mkdir()
        core.write_record(staged / "record.json", value)
        core.publish_dir(staged, parent / identity)
    saved = core.read_record(parent / identity / "record.json")
    if saved["project_id"] != value["project_id"] or saved["work_id"] != value["work_id"]:
        raise ServiceError("INTEGRITY", "Saved record scope conflict")
    return saved


def _origin(work, project_id, work_id, ref):
    if not isinstance(ref, dict) or set(ref) != {"runtime", "native_id", "session_id"}:
        raise ServiceError("INVALID_ARGUMENT", "Invalid session reference")
    sid = core.checked_id(ref["session_id"], 32)
    record_path = work / "sessions" / sid / "record.json"
    if not record_path.is_file():
        raise ServiceError("NOT_FOUND", "Session unavailable in this Work")
    record = core.read_record(record_path)
    if ((record.get("project_id"), record.get("work_id")) != (project_id, work_id)
            or any(record.get(key) != value for key, value in ref.items())):
        raise ServiceError("CONFLICT", "Session reference does not match the registered session")
    return {key: record[key] for key in ("runtime", "native_id", "session_id")}


def session_origin(project, work_id, connection_id, runtime):
    """Resolve an opaque host connection to a registered native session within this Work."""
    try:
        db, metadata = core.open_project(project)
        work = _scope_work(db, metadata, work_id)
        binding = work / "connections" / core.checked_id(connection_id, 32) / "record.json"
        if not binding.is_file():
            raise ServiceError("NOT_FOUND", "Connection unavailable in this Work")
        bound = core.read_record(binding)
        if (bound.get("project_id"), bound.get("work_id"), bound.get("connection_id"), bound.get("runtime")) != (
                metadata["project_id"], work_id, connection_id, runtime):
            raise ServiceError("CONFLICT", "Connection scope conflict")
        return _origin(work, metadata["project_id"], work_id, {
            key: bound[key] for key in ("runtime", "native_id", "session_id")})
    except (KeyError, json.JSONDecodeError) as exc:
        raise ServiceError("INTEGRITY", "Malformed connection record") from exc
    except ValueError as exc:
        raise ServiceError("INVALID_ARGUMENT", str(exc)) from exc


def _inspect(db, project, args):
    from . import floquet
    source, files = _scope_input(db, project, args["artifact_id"], args["revision"])
    for name, digest in source["members"].items():
        if core.digest(files / name) != digest:
            raise ServiceError("INTEGRITY", "Pinned input changed: " + name)
    try:
        summary, request, harmonics, frequencies, outgoing = floquet._load(files)
        if request["units"]["frequency"] != "omega*a/c":
            raise ValueError("Unsupported port spectrum frequency unit")
        powers = floquet._port_powers(summary, request, harmonics, frequencies, outgoing)
    except (KeyError, IndexError, TypeError, ValueError, OverflowError, BadZipFile, EOFError) as exc:
        raise ServiceError("INVALID_INPUT", f"Invalid archived spectrum: {exc}") from exc
    rows = []
    for harmonic, frequency in zip(harmonics.tolist(), frequencies.tolist(), strict=True):
        channels = powers[harmonic]
        upper = channels["upper", "TE"] + channels["upper", "TM"]
        lower = channels["lower", "TE"] + channels["lower", "TM"]
        row = {
            "harmonic": harmonic, "frequency": frequency, "upper": upper, "lower": lower,
            **{f"{side}_{pol}": value for (side, pol), value in channels.items()},
            "directionality": (upper - lower) / (upper + lower) if upper + lower else None,
        }
        for pol in ("TE", "TM"):
            up, down = channels["upper", pol], channels["lower", pol]
            row[f"directionality_{pol}"] = (up - down) / (up + down) if up + down else None
        rows.append(row)
    return _input_summary(source) | {
        "rows": rows, "unit": CAPABILITY["unit"], "polarization": "all",
        "frequency_unit": request["units"]["frequency"], "directionality_unit": "1",
        "selector_schema": "floquet.harmonic@1", "incident": floquet._INCIDENT.copy(),
    }


# Values are required and optional argument names for the public dispatcher.
_ARGUMENTS = {
    "project.open": ((), ()), "workspace.state": ((), ("work_id",)),
    "work.create": (("title",), ()), "project.guide": ((), ()), "capability.list": ((), ()),
    "input.register": (("archive",), ()), "input.list": ((), ()), "input.inspect": (("artifact_id", "revision"), ()),
    "run.submit": (("work_id", "artifact_id", "revision", "harmonic", "request_id"), ("polarization","step_id","agreement_revision")),
    "run.get": (("work_id", "run_id"), ()),
    "session.bind": (("work_id", "runtime", "native_id"), ("title", "connection_id")),
    "feedback.add": (("work_id", "run_id", "text"), ()),
}


def run_agreement(folder, args, actor):
    if not {"step_id", "agreement_revision"}.intersection(args):
        return None
    if not {"step_id", "agreement_revision"} <= args.keys():
        raise ServiceError("INVALID_ARGUMENT", "Supply both the step and its agreement revision")
    from . import step_agreement
    selected = step_agreement.dispatch(folder, "step.read", {
        "work_id": args["work_id"], "step_id": args["step_id"], "revision": args["agreement_revision"]
    }, actor)
    return {"step_id": selected["step_id"], "revision": selected["revision"],
            "agreement_sha256": hashlib.sha256(core.encode(selected["agreement"])).hexdigest()}


def dispatch(project, op, args, *, actor="local-user", session_origin_ref=None,
             workspace_root=None, turn_ref=None, user_expression=None, loaded_skill_sha256=None):
    try:
        actor = _text(actor, "caller", 160)
        if not isinstance(op, str) or not isinstance(args, dict):
            raise ServiceError("INVALID_ARGUMENT", "An operation name and argument object are required")
        if op.startswith("coordination."):
            from . import continuation
            return continuation.dispatch(Path(project), op, args, actor, session_origin_ref,
                                         workspace_root=workspace_root, turn_ref=turn_ref)
        if op.startswith("routing."):
            from . import routing
            if op in routing.OPS:
                return routing.dispatch(Path(project), op, args, actor, session_origin_ref)
        if op.startswith("plan."):
            from . import plans
            if op in plans.OPS:
                return plans.dispatch(Path(project), op, args, actor, session_origin_ref, turn_ref=turn_ref)
        if op.startswith("operation."):
            from . import operations
            if op in operations.OPS:
                return operations.dispatch(Path(project), op, args, actor, session_origin_ref, turn_ref, loaded_skill_sha256)
        if op in ("work.state", "work.history", "work.commit"):
            from . import work_state, research
            try:
                return work_state.dispatch(Path(project), op, args, actor, session_origin_ref, turn_ref=turn_ref)
            except research.ResearchError as exc:
                raise ServiceError(exc.code, str(exc)) from exc
        if op in ("evolution.record", "evolution.adopt"):
            from . import evolution, research
            try:
                if op == "evolution.adopt":
                    return evolution.adopt(Path(project), args, actor)
                return evolution.record(Path(project), args, actor, session_origin_ref, turn_ref,
                                        user_expression=user_expression)
            except research.ResearchError as exc:
                raise ServiceError(exc.code, str(exc)) from exc
        if op.startswith(("step.", "assessment.")) and op != "step.record":
            from . import step_agreement
            if op in step_agreement.OPS:
                return step_agreement.dispatch(Path(project), op, args, actor, session_origin_ref,
                                               workspace_root=workspace_root, turn_ref=turn_ref)
        if op not in _ARGUMENTS:
            try:
                research = import_module(".research", __package__)
            except ModuleNotFoundError as exc:
                if exc.name != __package__ + ".research":
                    raise
                research = None
            if research is None or op not in research.OPS:
                raise ServiceError("UNKNOWN_OPERATION", "Unknown operation")
            try:
                return research.OPS[op](Path(project), args)
            except research.ResearchError as exc:
                raise ServiceError(exc.code, str(exc)) from exc
        required, optional = _ARGUMENTS[op]
        if not set(required) <= args.keys() <= set(required + optional):
            raise ServiceError("INVALID_ARGUMENT", "Missing or unexpected operation argument")
        return _dispatch(Path(project), op, args, actor, session_origin_ref)
    except ServiceError:
        raise
    except core.RequestConflict as exc:
        raise ServiceError("CONFLICT", str(exc)) from exc
    except core.RunFailed as exc:
        raise ServiceError("RUN_FAILED", str(exc), exc.run_id) from exc
    except FileNotFoundError as exc:
        raise ServiceError("NOT_FOUND", "Local file unavailable") from exc
    except (json.JSONDecodeError, KeyError) as exc:
        raise ServiceError("INTEGRITY", "Malformed saved record") from exc
    except ValueError as exc:
        code = "INTEGRITY" if any(k in str(exc).lower() for k in ("digest", "pinned", "scope conflict", "no longer matches")) else "INVALID_ARGUMENT"
        raise ServiceError(code, str(exc)) from exc
    except (TypeError, OSError) as exc:
        raise ServiceError("INVALID_ARGUMENT" if isinstance(exc, TypeError) else "IO_ERROR", str(exc)) from exc


def _dispatch(folder, op, args, actor, session_origin_ref):
    if op == "project.open":
        return core.init_project(folder)
    db, project = core.open_project(folder)
    if op == "workspace.state":
        return _state(folder, db, project, args.get("work_id"))
    if op == "work.create":
        return core.create_work(folder, _text(args["title"], "title", 240))
    if op == "project.guide":
        return core.guide(folder)
    if op == "capability.list":
        return {"capabilities": [dict(CAPABILITY)]}
    if op == "input.list":
        inputs, truncated = _registered_inputs(db, project)
        return {"inputs": [{key: row[key] for key in ("artifact_id", "revision", "representation", "name")}
                           for row in inputs], "truncated": truncated}
    if op == "input.register":
        archive = Path(_text(args["archive"], "archive", 32767))
        if not archive.is_absolute():
            raise ServiceError("INVALID_ARGUMENT", "Archive must be an absolute directory selected by the host")
        archive = core.storage_path(archive)
        for name in core.MEMBERS:
            member = archive / name
            if not member.is_file() or member.is_symlink() or member.stat().st_size > MAX_MEMBER_BYTES:
                raise ServiceError("INVALID_ARGUMENT", "Archive member missing, nonregular, or too large: " + name)
        record = core.register(folder, archive)
        return record | {"name": Path(record["source_directory"]).name}
    if op == "input.inspect":
        return _inspect(db, project, args)
    work_id = args["work_id"]
    work = _scope_work(db, project, work_id)
    if op == "run.submit":
        request_id = _text(args["request_id"], "request_id", 128)
        harmonic, pol = args["harmonic"], args.get("polarization", "all")
        if type(harmonic) is not int or not -16 <= harmonic <= 16 or pol not in ("all", "TE", "TM"):
            raise ServiceError("INVALID_ARGUMENT", "Expected integer harmonic within [-16,16] and polarization all/TE/TM")
        _scope_input(db, project, args["artifact_id"], args["revision"])
        ref = None
        if session_origin_ref is not None:
            ref = _origin(work, project["project_id"], work_id, session_origin_ref)
            if actor != "harness:" + ref["runtime"]:
                raise ServiceError("CONFLICT", "Caller does not match the registered session runtime")
        return core.run(folder, work_id, args["artifact_id"], args["revision"], harmonic, pol,
                        request_id=request_id, actor=actor, session_ref=ref,
                        agreement_ref=run_agreement(folder, args, actor))
    if op == "run.get":
        return _show(folder, work_id, args["run_id"])
    shared = {"project_id": project["project_id"], "work_id": work_id, "created_at": core.now(), "actor": actor}
    if op == "session.bind":
        runtime = _text(args["runtime"], "runtime", 80)
        native = _text(args["native_id"], "native_id", 500)
        identity = hashlib.sha256(core.encode([runtime, native])).hexdigest()[:32]
        title = _text(args["title"], "title", 240) if args.get("title") else native
        connection_id = core.checked_id(args["connection_id"], 32) if "connection_id" in args else None
        ref = {"session_id": identity, "runtime": runtime, "native_id": native}
        if connection_id is not None:
            bound = _save_work_record(work, "connections", connection_id, shared | ref | {"connection_id": connection_id})
            if any(bound.get(key) != value for key, value in ref.items()):
                raise ServiceError("CONFLICT", "Connection already belongs to another session")
        return _save_work_record(work, "sessions", identity, shared | ref | {"title": title})
    if op == "feedback.add":
        text = _text(args["text"], "feedback", 2000)
        receipt = _show(folder, work_id, args["run_id"])
        identity = uuid4().hex
        return _save_work_record(work, "feedback", identity, shared | {
            "feedback_id": identity, "run_id": receipt["run_id"], "text": text,
            "output": receipt.get("output"), "input": receipt["input"]})
