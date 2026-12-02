"""Versioned Harbor assessments stored in the Task event log."""
import hashlib
import json
import os
from uuid import uuid4

from . import core, research, routing_store, work_state, workpoint
from .service import ServiceError, _text

FIELDS = {
    "step.assess": ({"step_id", "agreement_revision", "expected_assessment_revision", "body", "scope",
                     "limitations", "evidence", "request_id"}, {"status", "attempt_id"}),
    "assessment.get": ({"step_id"}, {"assessment_revision"}),
    "assessment.outbox": (set(), {"after", "limit"}),
}


def validate(data):
    for field in ("after", "expected_assessment_revision"):
        if field in data and (type(data[field]) is not int or not 0 <= data[field] < 2**63 - 1):
            raise ServiceError("INVALID_ARGUMENT", f"Invalid {field}")
    if "attempt_id" in data:
        core.checked_id(data["attempt_id"], 32)
    if "body" in data:
        data["body"] = _text(data["body"], "assessment", 16000)
        data["scope"] = _text(data["scope"], "assessment scope", 2000)
        if data["limitations"] != "":
            data["limitations"] = _text(data["limitations"], "limitations", 4000)
        if not data["evidence"] and not data["limitations"]:
            raise ServiceError("INVALID_ARGUMENT", "Explain what limits a finding without evidence")


def get(conn, scope, step, revision=None, *, required=True):
    query = "SELECT receipt FROM events WHERE project=? AND step=? AND op='step.assess'"
    args = [scope[0], step]
    if revision is not None:
        query += " AND revision=?"
        args.append(revision)
    item = conn.execute(query + " ORDER BY seq DESC LIMIT 1", args).fetchone() if conn else None
    if item:
        result = json.loads(item[0])
        if result["work_id"] == scope[1] and result["copy_id"] == scope[2]:
            return result
    if required:
        raise ServiceError("NOT_FOUND", "Assessment unavailable at this revision in this Work")
    return None


def outbox(conn, scope, after=0, limit=50):
    # The append-only assessment itself is the transactional outbox.
    rows = conn.execute("""SELECT e.seq, e.receipt FROM events e JOIN steps s ON s.id=e.step
        WHERE s.project=? AND s.work=? AND e.op='step.assess' AND e.seq>?
          AND json_extract(e.receipt,'$.copy_id')=? ORDER BY e.seq LIMIT ?""",
        (*scope[:2], after, scope[2], limit + 1)).fetchall() if conn else []
    events = []
    for cursor, body in rows[:limit]:
        row = json.loads(body)
        events.append({**{k: row[k] for k in ("project_id", "copy_id", "work_id", "step_id", "event_id",
                      "agreement_revision", "assessment_revision")}, "cursor": cursor})
    return {"events": events, "next_cursor": events[-1]["cursor"] if events else after, "truncated": len(rows) > limit}


def _human(actor):
    return actor == "local-user" or actor.startswith("account:") and bool(actor[8:].strip())


def _owns(binding, origin):
    return origin and (binding.get("source_session_id"), binding["runtime"], binding["native_id"]) == (
        origin["session_id"], origin["runtime"], origin["native_id"])


def authorize_revision(db, scope, data, origin, actor, old_agreement):
    if _human(actor):
        return
    with routing_store.transaction(db, scope, write=False) as store:
        responsible = [p for p in store.rows("plan") if p.get("authorization")
                       and any(m["step_id"] == data["step_id"] for m in p["members"])]
        if not responsible or any(p["status"] != "active" or not _owns(
                store.get("binding", p["authorization"]["coordinator_binding_id"]), origin) for p in responsible):
            raise ServiceError("FORBIDDEN", "Only the responsible coordinator can revise this Task")
    for field in ("objective", "requirements", "completion_standard", "reference_basis"):
        if old_agreement.get(field) != data["agreement"].get(field):
            raise ServiceError("FORBIDDEN", "Changing the authorized Task scope or acceptance conditions needs a researcher")


def authorize(db, scope, data, origin, actor):
    if _human(actor):
        if "attempt_id" in data:
            raise ServiceError("INVALID_ARGUMENT", "An attempt identifies the executing session")
        return
    if not origin or not data.get("attempt_id"):
        raise ServiceError("FORBIDDEN", "Assessment needs a researcher or a bound executor")
    with routing_store.transaction(db, scope, write=False) as store:
        attempt = store.get("attempt", data["attempt_id"])
        assignment = store.get("assignment", attempt["assignment_id"])
        if (not attempt.get("claim_id") or not attempt.get("target_binding_id")
                or attempt.get("last_confirmed_state") not in ("accepted", "running")
                or attempt.get("cancel_requested_at") or assignment.get("responsibility") != "executor"
                or (assignment["step_id"], assignment["agreement_revision"]) !=
                   (data["step_id"], data["agreement_revision"])):
            raise ServiceError("FORBIDDEN", "This attempt has no authority to assess the Task")
        binding = store.get("binding", attempt["target_binding_id"])
        if not _owns(binding, origin):
            raise ServiceError("FORBIDDEN", "This executor session does not own the attempt")


def write(conn, folder, db, work, scope, row, receipt, data, origin, actor):
    from .step_agreement import _agreement
    key = (scope[0], scope[1], receipt["copy_id"])
    latest = get(conn, key, row["id"], required=False)
    previous = latest["assessment_revision"] if latest else 0
    if data["expected_assessment_revision"] != previous or data["agreement_revision"] != row["revision"]:
        raise ServiceError("CONFLICT", "Read the current agreement and assessment before revising")
    if row["status"] != "active" and "status" in data:
        raise ServiceError("CONFLICT", "Task closure is immutable; submit an assessment revision without a status")
    scope_record = {"project_id": scope[0], "work_id": scope[1], "copy_id": key[2]}
    authorize(db, scope_record, data, origin, actor)
    evidence = _evidence(folder, work, scope_record, data["evidence"])
    digest = hashlib.sha256(data["body"].encode("utf-8")).hexdigest()
    revision = previous + 1
    receipt.update(assessment_revision=revision, agreement_revision=row["revision"], body=data["body"],
                   scope=data["scope"], limitations=data["limitations"], evidence=evidence, body_sha256=digest,
                   objective=_agreement(conn, row["id"], row["revision"])["agreement"]["objective"],
                   event_id=hashlib.sha256(core.encode([*key, row["id"], revision])).hexdigest(),
                   status=data.get("status", row["status"]), closes_task="status" in data)
    if "attempt_id" in data:
        receipt["attempt_id"] = data["attempt_id"]


def _evidence(folder, work, scope, refs):
    if not isinstance(refs, list) or len(refs) > 16:
        raise ServiceError("INVALID_ARGUMENT", "Select up to 16 fixed evidence references")
    result = []
    for ref in refs:
        if isinstance(ref, dict) and ref.get("kind") == "review":
            work_state._keys(ref, {"kind", "result_id"})
            identity = core.checked_id(ref["result_id"], 32)
            db, _ = core.open_project(folder)
            with routing_store.transaction(db, scope, write=False) as store:
                item = store.get("result", identity)
                assignment = store.get("assignment", item["assignment_id"])
                if assignment.get("responsibility", "reviewer") != "reviewer":
                    raise ServiceError("INVALID_ARGUMENT", "This result is not an independent review")
            fixed = {"kind": "review", "result_id": identity}
        else:
            try:
                fixed, = work_state._refs(folder, work, scope, [ref])
            except research.ResearchError as exc:
                raise ServiceError(exc.code, str(exc)) from exc
        if fixed not in result:
            result.append(fixed)
    return result


def project(conn, work, scope, step):
    latest = get(conn, scope, step)
    directory = core.storage_path(work)
    for part in ("research", "steps", step):
        directory = workpoint._directory(directory / part, create=True)
    dest = directory / "assessment.md"
    if dest.exists() or dest.is_symlink():
        info = workpoint._regular(dest)
        if info.st_nlink != 1:
            raise ServiceError("INTEGRITY", "Assessment projection has multiple links")
        if info.st_size > 64000:
            return "local_edits"
        with workpoint._open(dest, workpoint._signature(info)) as stream:
            digest = hashlib.sha256(stream.read(64001)).hexdigest()
        if digest == latest["body_sha256"]:
            return "saved"
        known = conn.execute("""SELECT 1 FROM events WHERE project=? AND step=? AND op='step.assess'
                AND json_extract(receipt,'$.copy_id')=? AND json_extract(receipt,'$.body_sha256')=? LIMIT 1""",
                (scope[0], step, scope[2], digest)).fetchone()
        if not known:
            return "local_edits"
    temp = directory / (".assessment-" + uuid4().hex + ".tmp")
    try:
        with temp.open("xb") as stream:
            stream.write(latest["body"].encode("utf-8"))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, dest)
    finally:
        temp.unlink(missing_ok=True)
    return "saved"
