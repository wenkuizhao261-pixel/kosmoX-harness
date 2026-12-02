"""Versioned Work management records. One SQLite transaction per compound change."""
from contextlib import closing
import hashlib
import json
from pathlib import Path
import re
import sqlite3

from . import core, evolution, research, service, workpoint
from .service import ServiceError, _text


OPS = frozenset({"work.state", "work.commit", "work.history"})
STATES = {
    "focus": {"current"},
    "decision": {"proposed", "accepted", "rejected", "superseded", "withdrawn"},
    "question": {"open", "investigating", "deferred", "resolved"},
    "action": {"suggested", "decided", "in_progress", "blocked", "completed", "cancelled"},
    "result": {"proposed", "adopted", "superseded", "withdrawn"},
}
START = {"focus": {"current"}, "decision": {"proposed", "accepted"}, "question": {"open"},
         "action": {"suggested", "decided"}, "result": {"proposed", "adopted"}}
MOVES = {
    "decision": {"proposed": {"accepted", "rejected", "withdrawn"}, "accepted": {"superseded", "withdrawn"}},
    "question": {"open": {"investigating", "deferred", "resolved"}, "investigating": {"open", "deferred", "resolved"},
                 "deferred": {"open", "investigating", "resolved"}, "resolved": {"open"}},
    "action": {"suggested": {"decided", "cancelled"}, "decided": {"in_progress", "blocked", "cancelled"},
               "in_progress": {"blocked", "completed", "cancelled"}, "blocked": {"decided", "in_progress", "cancelled"}},
    "result": {"proposed": {"adopted", "withdrawn"}, "adopted": {"superseded", "withdrawn"}},
}
TABLE = """
CREATE TABLE IF NOT EXISTS work_events(
    cursor INTEGER PRIMARY KEY, project TEXT NOT NULL, copy TEXT NOT NULL, work TEXT NOT NULL,
    revision INTEGER NOT NULL, actor TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL,
    receipt TEXT NOT NULL, hash TEXT NOT NULL, UNIQUE(project,copy,work,revision),
    UNIQUE(project,copy,work,actor,request)
);
CREATE TABLE IF NOT EXISTS work_snapshots(
    project TEXT NOT NULL, copy TEXT NOT NULL, work TEXT NOT NULL, revision INTEGER NOT NULL,
    cursor INTEGER NOT NULL, body TEXT NOT NULL, hash TEXT NOT NULL,
    PRIMARY KEY(project,copy,work)
);
"""
EMPTY_HASH = "0" * 64
MAX_CHANGES = 24
ROLES = {"input", "reference", "deliverable", "support", "limit", "challenge", "check"}


def _fail(message, code="INVALID_ARGUMENT"):
    raise ServiceError(code, message)


def _int(value, name):
    if type(value) is not int or value < 0 or value >= 2**63:
        _fail(f"{name} must be a non-negative integer")
    return value


def _keys(value, required, optional=()):
    if not isinstance(value, dict) or not set(required) <= value.keys() <= set(required) | set(optional):
        _fail("Missing or unknown fields")


def _key(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}", value):
        _fail("Invalid Work object identifier")
    return value


def _db(db, write):
    path = db / "work-state-v1.sqlite3"
    for file in (path, *(path.with_name(path.name + s) for s in ("-journal", "-wal", "-shm"))):
        if file.exists() or file.is_symlink():
            if workpoint._regular(file).st_nlink != 1:
                _fail("Invalid Work state store", "INTEGRITY")
    if not write and not path.exists():
        return None
    # Windows canonical paths returned by the desktop may use the verbatim prefix.
    name = str(path.absolute())
    if name.startswith("\\\\?\\UNC\\"):
        name = "\\\\" + name[8:]
    elif name.startswith("\\\\?\\"):
        name = name[4:]
    uri = Path(name).as_uri() + ("?mode=rwc" if write else "?mode=ro")
    conn = sqlite3.connect(uri, uri=True, timeout=20, isolation_level=None)
    conn.row_factory = sqlite3.Row
    try:
        if write:
            conn.executescript(TABLE)
        conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        return conn
    except BaseException:
        conn.close()
        raise


def _hash(obj):
    return hashlib.sha256(core.encode(obj)).hexdigest()


def _scope_tuple(scope):
    return (scope["project_id"], scope["copy_id"], scope["work_id"])


def _snapshot(conn, scope):
    if conn is None:
        return None
    return conn.execute("SELECT * FROM work_snapshots WHERE project=? AND copy=? AND work=?",
                        _scope_tuple(scope)).fetchone()


def _last_event(conn, scope):
    if conn is None:
        return None
    return conn.execute("SELECT revision,cursor,hash FROM work_events WHERE project=? AND copy=? AND work=? "
                        "ORDER BY revision DESC LIMIT 1", _scope_tuple(scope)).fetchone()


def _decode(raw):
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        _fail("Invalid stored Work record", "INTEGRITY")


def _event(row, scope, previous_hash):
    receipt = _decode(row["receipt"])
    if (not isinstance(receipt, dict) or receipt.get("previous_hash") != previous_hash or
        receipt.get("revision") != row["revision"] or receipt.get("previous_revision") != row["revision"] - 1 or
        receipt.get("cursor") != row["cursor"] or any(receipt.get(k) != v for k, v in scope.items())
        or _hash(receipt) != row["hash"]):
        _fail(f"Invalid Work history at revision {row['revision']}", "INTEGRITY")
    return receipt


def _identity(ref):
    if not isinstance(ref, dict) or not isinstance(ref.get("kind"), str) or ref["kind"] not in STATES:
        _fail("Unknown Work object kind")
    return ref["kind"], _key(ref.get("id"))


def _refs(folder, work, scope, refs):
    if not isinstance(refs, list) or len(refs) > 16:
        _fail("Supply at most 16 evidence references")
    output = []
    for ref in refs:
        role = None
        if isinstance(ref, dict) and "role" in ref:
            role = _text(ref["role"], "evidence role", 32)
            if role not in ROLES:
                _fail("Unknown evidence role")
            ref = {k: v for k, v in ref.items() if k != "role"}
        if isinstance(ref, dict) and ref.get("kind") == "assessment":
            from . import step_agreement
            _keys(ref, {"kind", "step_id", "agreement_revision", "assessment_revision"})
            assessment = step_agreement.dispatch(folder, "assessment.get", {"work_id":work.name,
                "step_id":ref["step_id"], "assessment_revision":ref["assessment_revision"]}, "local-user")
            if type(ref["agreement_revision"]) is not int or assessment["agreement_revision"] != ref["agreement_revision"]:
                _fail("Assessment belongs to another agreement", "CONFLICT")
            fixed = dict(ref)
        elif isinstance(ref, dict) and ref.get("kind") == "change":
            _keys(ref, {"kind", "change_id"})
            row = evolution._lookup(work, {"project_id": scope["project_id"], "work_id": work.name}, ref["change_id"])
            fixed = {"kind": "change", "change_id": row["change_id"]}
        else:
            fixed = evolution._basis(folder, work.name, ref)
        if role:
            fixed["role"] = role
        if fixed not in output:
            output.append(fixed)
    return output


def _authority(kind, status, old, human, item):
    if human:
        return
    permitted = ((kind == "decision" and status == "proposed")
                 or (kind == "result" and status == "proposed")
                 or (kind == "action" and status == "suggested")
                 or (kind == "question"))
    if kind == "action" and old and status in {"in_progress", "blocked", "completed"}:
        # Implement an already authorized action without rewriting its agreed intent.
        permitted = (old["status"] in {"decided", "in_progress", "blocked"} and
                     all(item.get(k) == old.get(k) for k in ("text", "scope", "links", "priority")))
    if not permitted:
        _fail("This change needs the researcher's decision", "FORBIDDEN")


def _change(folder, work, scope, patch, old, actor, revision):
    _keys(patch, {"kind", "id", "text", "status"},
          {"evidence", "links", "reason", "scope", "blocked_by", "priority"})
    kind, key = _identity(patch)
    status = _text(patch["status"], "status", 40)
    if status not in STATES[kind] or (kind == "focus" and key != "current"):
        _fail("Unsupported status or focus identifier")
    if old is None:
        if status not in START[kind]:
            _fail("Invalid initial status")
    elif status != old["status"] and status not in MOVES.get(kind, {}).get(old["status"], set()):
        _fail("Invalid lifecycle transition", "CONFLICT")
    # Omitted optional fields are retained. Lists can explicitly replace or clear earlier references.
    item = dict(old or {})
    item.update(kind=kind, id=key, status=status, text=_text(patch["text"], "text", 4000))
    for field in ("reason", "scope", "blocked_by"):
        if field in patch:
            item[field] = _text(patch[field], field, 2000)
    if "blocked_by" in patch and (kind, status) != ("action", "blocked"):
        _fail("Only a blocked action can carry a blocker")
    if (kind, status) != ("action", "blocked"):
        item.pop("blocked_by", None)
    if "evidence" in patch:
        item["evidence"] = _refs(folder, work, scope, patch["evidence"])
    if "priority" in patch:
        if kind != "action":
            _fail("Only an action has a work priority")
        item["priority"] = _int(patch["priority"], "action priority")
    if "links" in patch:
        links = patch["links"]
        if not isinstance(links, list) or len(links) > 24:
            _fail("Supply at most 24 links")
        item["links"] = []
        for ref in links:
            _keys(ref, {"kind", "id"})
            if _identity(ref) == (kind, key):
                _fail("An item cannot link to itself")
            if ref not in item["links"]:
                item["links"].append(ref)
    _authority(kind, status, old, actor == "local-user" or actor.startswith("account:") and actor[8:].strip(), item)
    if kind == "result" and not item.get("evidence"):
        _fail("A result requires fixed evidence")
    if kind == "action" and status == "blocked" and not item.get("blocked_by"):
        _fail("Specify what blocks the action")
    refs = item.get("evidence", [])
    if kind == "action" and status == "completed" and not any(
        r["kind"] in ("material", "run", "change") or "check_id" in r for r in refs
    ):
        _fail("Completion requires a check, run or deliverable reference")
    if old and old["status"] != status and status in {"superseded", "withdrawn", "rejected", "cancelled"} and "reason" not in patch:
        _fail("Explain this disposition")
    if old and old["status"] == "resolved" and status == "open" and "reason" not in patch:
        _fail("Explain why the question reopened")
    item["revision"] = revision
    return item


def _relations(items, changed):
    for item in changed:
        linked = []
        for ref in item.get("links", []):
            target = items.get(_identity(ref))
            if target is None:
                _fail("Linked item unavailable in this Work", "NOT_FOUND")
            linked.append(target)
        if item["kind"] == "question" and item["status"] == "resolved" and not (
            item.get("evidence") or any((r["kind"], r["status"]) in {("decision", "accepted"), ("result", "adopted")} for r in linked)
        ):
            _fail("A resolved question requires evidence or a decision or result that resolves it")


def _index(rows):
    return {(r["kind"], r["id"]): r for r in rows}


def _items(index):
    return [index[k] for k in sorted(index)]


def _replay(conn, scope, until):
    index = {}
    revision, cursor, digest = 0, 0, EMPTY_HASH
    if conn is not None:
        rows = conn.execute("SELECT revision,cursor,receipt,hash FROM work_events "
                            "WHERE project=? AND copy=? AND work=? AND revision<=? ORDER BY revision",
                            (*_scope_tuple(scope), until))
        for row in rows:
            if row["revision"] != revision + 1:
                _fail(f"Work history incomplete after revision {revision}", "INTEGRITY")
            event = _event(row, scope, digest)
            index.update(_index(event["changes"]))
            revision, cursor, digest = event["revision"], event["cursor"], row["hash"]
    if revision != until:
        _fail(f"Work history incomplete after revision {revision}", "INTEGRITY")
    return index, cursor, digest


def _state(conn, scope, last_event, cutoff, rebuild=False):
    rev = last_event["revision"] if last_event else 0
    if cutoff > rev:
        _fail(f"Current revision is {rev}", "NOT_FOUND")
    head = None if rebuild else _snapshot(conn, scope)
    if head is not None and cutoff == rev:
        body = _decode(head["body"])
        if (not isinstance(body, dict) or not last_event or head["revision"] != rev or
            body.get("revision") != rev or body.get("cursor") != last_event["cursor"]
            or body.get("last_event_hash") != last_event["hash"] or any(body.get(k) != v for k, v in scope.items())
            or _hash(body) != head["hash"]):
            _fail("Work state snapshot failed integrity verification", "INTEGRITY")
        count = conn.execute("SELECT COUNT(*) FROM work_events WHERE project=? AND copy=? AND work=?",
                             _scope_tuple(scope)).fetchone()[0]
        if count != rev:
            _fail("Work history is incomplete", "INTEGRITY")
        return body
    index, cursor, last = _replay(conn, scope, cutoff)
    return {**scope, "revision": cutoff, "cursor": cursor, "items": _items(index), "last_event_hash": last}


def _commit(folder, work, conn, scope, data, actor, origin, turn):
    expected = _int(data["expected_revision"], "expected revision")
    request = _text(data["request_id"], "request id", 128)
    changes = data["changes"]
    if not isinstance(changes, list) or not 1 <= len(changes) <= MAX_CHANGES:
        _fail("Supply one to 24 changes")
    repeated = conn.execute("SELECT receipt,fingerprint FROM work_events WHERE project=? AND copy=? AND work=? AND actor=? AND request=?",
                            (*_scope_tuple(scope), actor, request)).fetchone()
    fingerprint = _hash([data, origin, turn])
    if repeated:
        if repeated["fingerprint"] != fingerprint:
            _fail("Request already records a different Work change", "CONFLICT")
        return json.loads(repeated["receipt"])
    head = _last_event(conn, scope)
    rev = head["revision"] if head else 0
    if rev != expected:
        _fail(f"Expected Work revision {expected}, current revision is {rev}", "CONFLICT")
    current = _state(conn, scope, head, rev)
    index = _index(current["items"])
    changed = []
    seen = set()
    for patch in changes:
        identity = _identity(patch)
        if identity in seen:
            _fail("Supply one transition per object in a commit")
        seen.add(identity)
        item = _change(folder, work, scope, patch, index.get(identity), actor, rev + 1)
        changed.append(item)
        index[identity] = item
    _relations(index, changed)
    now = core.now()
    at = evolution._date(data["occurred_at"]) if "occurred_at" in data else now
    cursor = conn.execute("SELECT COALESCE(MAX(cursor),0)+1 FROM work_events").fetchone()[0]
    event = {**scope, "cursor": cursor, "revision": rev + 1, "previous_revision": rev,
             "previous_hash": current["last_event_hash"], "actor": actor, "request_id": request,
             "recorded_at": now, "occurred_at": at, "changes": changed}
    if origin:
        event["session_ref"] = origin
    if turn:
        event["turn_ref"] = turn
    digest = _hash(event)
    conn.execute("INSERT INTO work_events VALUES(?,?,?,?,?,?,?,?,?,?)", (
        cursor, *_scope_tuple(scope), rev + 1, actor, request, fingerprint, json.dumps(event, ensure_ascii=False), digest))
    state = {**scope, "revision": rev + 1, "cursor": cursor, "items": _items(index), "last_event_hash": digest}
    conn.execute("INSERT OR REPLACE INTO work_snapshots VALUES(?,?,?,?,?,?,?)",
                 (*_scope_tuple(scope), rev + 1, cursor, json.dumps(state, ensure_ascii=False), _hash(state)))
    conn.commit()
    return event


def _read(conn, scope, op, data):
    head = _last_event(conn, scope)
    rev = head["revision"] if head else 0
    if op == "work.state":
        if type(data.get("rebuild", False)) is not bool:
            _fail("rebuild must be boolean")
        return _state(conn, scope, head, _int(data.get("revision", rev), "revision"), data.get("rebuild", False))
    after = _int(data.get("after_revision", 0), "history cursor")
    until = _int(data.get("through_revision", rev), "history cutoff")
    limit = _int(data.get("limit", 20), "history page size")
    if not 1 <= limit <= 100 or not after <= until <= rev:
        _fail("Invalid Work history range")
    events = []
    if conn is not None:
        previous_hash = EMPTY_HASH
        if after:
            previous = conn.execute("SELECT hash FROM work_events WHERE project=? AND copy=? AND work=? AND revision=?",
                                    (*_scope_tuple(scope), after)).fetchone()
            if not previous:
                _fail("Work history is incomplete", "INTEGRITY")
            previous_hash = previous["hash"]
        for row in conn.execute("SELECT revision,cursor,receipt,hash FROM work_events "
                                "WHERE project=? AND copy=? AND work=? AND revision>? AND revision<=? "
                                "ORDER BY revision LIMIT ?", (*_scope_tuple(scope), after, until, limit)):
            if row["revision"] != after + len(events) + 1:
                _fail("Work history is incomplete", "INTEGRITY")
            events.append(_event(row, scope, previous_hash))
            previous_hash = row["hash"]
    if [e["revision"] for e in events] != list(range(after + 1, min(after + limit, until) + 1)):
        _fail("Work history is incomplete", "INTEGRITY")
    more = bool(events and events[-1]["revision"] < until)
    return {**scope, "revision": until, "events": events, "next_after": events[-1]["revision"] if more else None}


def dispatch(folder, op, args, actor="local-user", session_origin_ref=None, *, turn_ref=None):
    required, optional = {
        "work.state": ({"work_id"}, {"revision", "rebuild"}), "work.history": ({"work_id"}, {"after_revision", "through_revision", "limit"}),
        "work.commit": ({"work_id", "expected_revision", "request_id", "changes"}, {"occurred_at"}),
    }[op]
    _keys(args, required, optional)
    db, project = core.open_project(folder)
    work = research._storage_path(service._scope_work(db, project, args["work_id"]))
    scope = {"project_id": project["project_id"], "copy_id": project["copy_id"], "work_id": work.name}
    actor = _text(actor, "actor", 160)
    origin = None
    if session_origin_ref is not None:
        origin = service._origin(work, project["project_id"], work.name, session_origin_ref)
        if actor != "harness:" + origin["runtime"]:
            _fail("Caller does not own the session", "FORBIDDEN")
    if turn_ref is not None:
        if origin is None:
            _fail("Native turn requires a bound session")
        turn_ref = _text(turn_ref, "native turn reference", 512)
    try:
        conn = _db(db, op == "work.commit")
        if conn is None:
            result = _read(None, scope, op, args)
        else:
            with closing(conn):
                if op == "work.commit":
                    return _commit(folder, work, conn, scope, args, actor, origin, turn_ref)
                result = _read(conn, scope, op, args)
        if op == "work.state" and "revision" not in args:
            # Legacy revisions have their own clock. Never present a current legacy
            # title/focus as a historical property of a pinned Work State revision.
            meta = research._work_state(work, {"work_id": work.name, "project_id": scope["project_id"]})
            result["legacy_current"] = {k: meta[k] for k in ("title", "focus", "status", "work_revision")}
        return result
    except research.ResearchError as exc:
        raise ServiceError(exc.code, str(exc)) from exc
    except sqlite3.Error as exc:
        raise ServiceError("STORE_UNAVAILABLE", "Work state unavailable. Retry with the same request id") from exc
