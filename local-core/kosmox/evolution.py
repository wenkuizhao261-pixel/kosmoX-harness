"""Immutable, Work-scoped changes to a scientific question and its supporting evidence."""
import hashlib
import re
from datetime import UTC, date, datetime

from . import core, research, workpoint
from .service import ServiceError, _origin, _show, _text


REQUIRED = {"work_id", "request_id", "question", "statement", "kind", "evidence"}
OPTIONAL = {"scope", "open_question", "previous_change_id", "next_step_id", "source_at",
            "source_author", "adoption_quote"}
EVIDENCE = {"material": {"material_id", "revision"}, "step": {"step_id", "revision"}, "run": {"run_id"}}
STANDINGS = {"observation": "observed", "interpretation": "proposed", "challenge": "needs_review"}


def _invalid(message):
    raise ServiceError("INVALID_ARGUMENT", message)


def _date(value):
    value = _text(value, "source date", 50)
    try:
        if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            return date.fromisoformat(value).isoformat()
        stamp = datetime.fromisoformat(value)
        if stamp.tzinfo is not None:
            return stamp.astimezone(UTC).isoformat()
    except ValueError:
        pass
    _invalid("Supply the original date or a timestamp with its time zone")


def _read(path, scope, identity):
    workpoint._directory(path.parent)
    metadata = workpoint._regular(path)
    if metadata.st_nlink != 1:
        raise ServiceError("INTEGRITY", "Invalid research change record")
    record = core.read_record(path)
    if any(record.get(k) != v for k, v in {**scope, "change_id": identity}.items()):
        raise ServiceError("INTEGRITY", "Research change belongs to another Work")
    return record


def _directory(work, create=False):
    base = work / "research"
    changes = base / "changes"
    for part in (base, changes):
        if not create and not part.exists() and not part.is_symlink():
            return None
        workpoint._directory(part, create)
    return changes


def _lookup(work, scope, change_id):
    key = core.checked_id(change_id, 32)
    directory = _directory(work)
    if directory is not None:
        try:
            return _read(directory / key / "record.json", scope, key)
        except FileNotFoundError:
            pass
    raise ServiceError("NOT_FOUND", "Research change unavailable in this Work")


def get(folder, args):
    work, scope = research._context(folder, args, ("change_id",))
    return _lookup(work, scope, args["change_id"])


def _step(folder, work_id, step_id, revision=None):
    from . import step_agreement
    args = {"work_id": work_id, "step_id": step_id}
    if revision is not None:
        args["revision"] = revision
    return step_agreement.dispatch(folder, "step.read", args, "local-user")


def _basis(folder, work_id, ref):
    if not isinstance(ref, dict) or not isinstance(ref.get("kind"), str) or ref["kind"] not in EVIDENCE:
        _invalid("Evidence must refer to a material revision, working agreement revision, or Run")
    kind = ref["kind"]
    fields = EVIDENCE[kind]
    optional = {"kind", "locator", "check_id"} if kind == "step" else {"kind", "locator"}
    if not fields <= ref.keys() or set(ref) - fields - optional:
        _invalid("Supply the identifiers for this evidence type")
    evidence = {key: ref[key] for key in fields} | {"kind": kind}
    if kind == "material":
        item = research.material_read(folder, {"work_id": work_id, **{k: ref[k] for k in fields}})
        evidence["name"] = item["name"]
    elif kind == "step":
        if type(ref["revision"]) is not int or ref["revision"] < 1:
            _invalid("A step reference requires its fixed working agreement revision")
        item = _step(folder, work_id, ref["step_id"], ref["revision"])
        evidence["title"] = item["title"]
        if "check_id" in ref:
            check_id = core.checked_id(ref["check_id"], 32)
            # Step checks are paginated newest first; earlier agreement versions remain addressable.
            from . import step_agreement
            while not any(c["check_id"] == check_id and c["agreement_revision"] == ref["revision"]
                          for c in item["checks"]):
                cursor = item["next_checks_before"]
                if cursor is None:
                    raise ServiceError("NOT_FOUND", "Check unavailable at this working agreement revision")
                item = step_agreement.dispatch(folder, "step.read", {"work_id": work_id, "step_id": ref["step_id"],
                    "revision": ref["revision"], "checks_before": cursor}, "local-user")
            evidence["check_id"] = check_id
    else:
        _show(folder, work_id, core.checked_id(ref["run_id"], 32))
    if "locator" in ref:
        evidence["locator"] = _text(ref["locator"], "evidence location", 512)
    return evidence


def record(folder, args, actor, origin=None, turn_ref=None, *, user_expression=None):
    work, scope = research._context(folder, args, REQUIRED - {"work_id"}, OPTIONAL)
    if origin is not None:
        origin = _origin(work, scope["project_id"], work.name, origin)
        if actor != "harness:" + origin["runtime"]:
            raise ServiceError("CONFLICT", "Caller does not own this session")
    if turn_ref is not None:
        if origin is None:
            _invalid("A native message reference requires a bound session")
        turn_ref = _text(turn_ref, "native message reference", 512)
    request = _text(args["request_id"], "request identifier", 128)
    key = hashlib.sha256(core.encode([scope, actor, request])).hexdigest()[:32]
    # A retry returns the original even if its pinned source has since gone offline.
    fingerprint = hashlib.sha256(core.encode([args, origin, turn_ref])).hexdigest()

    def replay():
        saved = _lookup(work, scope, key)
        if saved["request_sha256"] != fingerprint:
            raise ServiceError("CONFLICT", "Request already recorded a different research change")
        return saved

    directory = _directory(work)
    if directory and (directory / key).exists():
        return replay()
    kind = _text(args["kind"], "kind of research change", 30)
    if kind not in STANDINGS:
        _invalid("Choose observation, interpretation, or challenge")
    refs = args["evidence"]
    if not isinstance(refs, list) or not 1 <= len(refs) <= 16:
        _invalid("Supply 1 to 16 references in this Work")
    evidence = []
    for ref in refs:
        item = _basis(folder, work.name, ref)
        if item not in evidence:
            evidence.append(item)
    if kind != "interpretation" and not any(e["kind"] != "step" or "check_id" in e for e in evidence):
        _invalid("A working agreement names the task; cite an actual check, run, or material for the observation")
    at = core.now()
    result = {**scope, "change_id": key, "request_id": request, "request_sha256": fingerprint,
              "kind": kind, "standing": STANDINGS[kind], "question": _text(args["question"], "question", 2000),
              "statement": _text(args["statement"], "statement", 4000), "evidence": evidence,
              "actor": actor, "source_at": _date(args["source_at"]) if "source_at" in args else at, "recorded_at": at}
    if origin:
        result["session_ref"] = origin
    if turn_ref:
        result["turn_ref"] = turn_ref
    for label, limit in (("scope", 2000), ("open_question", 2000), ("source_author", 250)):
        if label in args:
            result[label] = _text(args[label], label, limit)
    if kind == "challenge" and "previous_change_id" not in args:
        _invalid("Identify the earlier judgment this evidence calls into question")
    if "previous_change_id" in args:
        previous = _lookup(work, scope, args["previous_change_id"])
        result["previous_change_id"] = previous["change_id"]
    if "next_step_id" in args:
        result["next_step_id"] = _step(folder, work.name, args["next_step_id"])["step_id"]
    if "adoption_quote" in args:
        quote = _text(args["adoption_quote"], "researcher's expression", 2000)
        if kind != "interpretation":
            _invalid("Adoption applies to an interpretation")
        if actor != "local-user" and not (origin and turn_ref and isinstance(user_expression, str)
                                           and quote in user_expression and result["statement"] in quote):
            _invalid("An adopted interpretation needs a researcher action or the host-bound user message")
        result.update(standing="adopted", adoption_quote=quote)
    directory = _directory(work, create=True)
    if not research._publish(directory / key, result):
        return replay()
    return result


def adopt(folder, args, actor):
    if actor != "local-user" and not (actor.startswith("account:") and actor[8:].strip()):
        raise ServiceError("FORBIDDEN", "The researcher can adopt a proposed interpretation")
    work, scope = research._context(folder, args, ("change_id", "request_id"),
                                    ("expression", "native_session", "runtime"))
    _text(args["request_id"], "request identifier", 128)
    source = _lookup(work, scope, args["change_id"])
    if source["kind"] != "interpretation" or source["standing"] != "proposed":
        _invalid("Select a proposed interpretation")
    expression = args.get("expression")
    attribution = {}
    if {"expression", "native_session", "runtime"} & args.keys():
        if not {"expression", "native_session", "runtime"} <= args.keys():
            _invalid("Supply the submitted expression and its bound session")
        expression = _text(expression, "adoption expression", 4096)
        statement = source["statement"]
        if not _adopts(expression, statement):
            _invalid("Explicitly adopt the full proposed statement")
        runtime = _text(args["runtime"], "runtime", 80)
        native = _text(args["native_session"], "native session", 500)
        sid = hashlib.sha256(core.encode([runtime, native])).hexdigest()[:32]
        origin = _origin(work, scope["project_id"], work.name,
                         {"session_id": sid, "runtime": runtime, "native_id": native})
        attribution = {"adoption_quote": expression, "session_ref": origin}
    # One explicit adoption per proposal, including a double click or a later retry.
    key = hashlib.sha256(core.encode(["adopt", scope, actor, source["change_id"]])).hexdigest()[:32]
    dest = _directory(work) / key
    if dest.exists():
        return _lookup(work, scope, key)
    if attribution:
        candidates = _rows(_directory(work), scope)
        referenced = {r.get("previous_change_id") for r in candidates if r["standing"] != "proposed"}
        matches = [r["change_id"] for r in candidates if r["standing"] == "proposed"
                   and r["statement"] == source["statement"] and r["change_id"] not in referenced]
        if matches != [source["change_id"]]:
            raise ServiceError("CONFLICT", "Choose the exact proposal in this Work")
    now = core.now()
    result = {k: source[k] for k in ("kind", "question", "statement", "scope", "open_question", "evidence",
                                      "source_author", "next_step_id") if k in source}
    result.update(**scope, change_id=key, source_at=source["source_at"], recorded_at=now, adopted_at=now,
                  previous_change_id=source["change_id"], actor=actor, standing="adopted",
                  adoption_action="composer" if attribution else "adopt", request_id=args["request_id"], **attribution)
    if not research._publish(dest, result):
        return _lookup(work, scope, key)
    return result


def _adopts(expression, statement):
    # Match the whole standalone instruction. Text surrounding a quote can reverse its meaning.
    if any(c in statement for c in '\r\n“”「」"'):
        return False
    for left, right in (("“", "”"), ("「", "」"), ('"', '"')):
        quoted = re.escape(left + statement + right)
        if re.fullmatch(r"(?:(?:我(?:确认)?|请)?(?:采纳|采用)(?:这个判断|此判断|该判断)?[：:\s]*|"
                        r"(?:I adopt|Please adopt|Adopt)(?: this conclusion)?[:\s]+)" +
                        quoted + r"[。.!！]?", expression, re.IGNORECASE):
            return True
    return False


def _rows(directory, scope):
    rows = []
    if directory is not None:
        for path in directory.iterdir():
            if re.fullmatch(r"[0-9a-f]{32}", path.name):
                rows.append(_read(path / "record.json", scope, path.name))
    return rows


def view(work, scope, focus="", limit=40):
    rows = _rows(_directory(work), scope)
    rows.sort(key=lambda entry: (entry["source_at"], entry["recorded_at"], entry["change_id"]), reverse=True)
    parents = {r["change_id"]: r["previous_change_id"] for r in rows if "previous_change_id" in r}
    superseded = set()
    for row in rows:
        if row["standing"] != "proposed":
            previous = parents.get(row["change_id"])
            while previous and previous not in superseded:
                superseded.add(previous)
                previous = parents.get(previous)
    eligible = [r for r in rows if r["standing"] != "proposed" and r["change_id"] not in superseded]
    headline = next((r for r in eligible if r["question"] == focus.strip()), eligible[0] if eligible else None)
    return {"changes": rows[:limit], "headline": headline, "changes_truncated": len(rows) > limit}
