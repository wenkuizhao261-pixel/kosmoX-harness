"""Render the material explicitly selected for a single attempt."""

import json
import re

from . import core, evolution, research, service, work_state
from .service import ServiceError


def _select(value, pointer):
    if pointer.startswith("$."):
        parts = pointer[2:].split(".")
        if not all(re.fullmatch(r"[A-Za-z0-9_-]+", part) for part in parts):
            raise ServiceError("INVALID_ARGUMENT", "Choose an exact JSON field")
    elif pointer.startswith("/"):
        encoded = pointer[1:].split("/")
        if any(re.search(r"~(?![01])", part) for part in encoded):
            raise ServiceError("INVALID_ARGUMENT", "Malformed JSON pointer")
        parts = [part.replace("~1", "/").replace("~0", "~") for part in encoded]
    else:
        raise ServiceError("INVALID_ARGUMENT", "Unsupported material selection")
    try:
        for part in parts:
            if isinstance(value, dict):
                value = value[part]
            elif isinstance(value, list) and re.fullmatch(r"0|[1-9][0-9]*", part):
                value = value[int(part)]
            else:
                raise KeyError
        return value
    except (KeyError, IndexError, ValueError):
        raise ServiceError("NOT_FOUND", "Selected JSON value is unavailable") from None


def select_text(text, locator):
    if not locator or locator == "$":
        return text
    line_range = re.fullmatch(r"lines ([1-9]\d*)(?:-([1-9]\d*))?", locator)
    if line_range:
        start = int(line_range[1])
        end = int(line_range[2] or start)
        lines = text.splitlines()
        if not start <= end <= len(lines):
            raise ServiceError("INVALID_ARGUMENT", "Selected lines are outside the material")
        return "\n".join(lines[start-1:end])
    if locator.startswith("JSON pointers: "):
        pointers = [s.strip() for s in locator[len("JSON pointers: "):].split(",")]
    else:
        pointers = [locator]
    try:
        value = json.loads(text)
    except ValueError:
        raise ServiceError("INVALID_ARGUMENT", "Selection requires JSON material") from None
    return {pointer: _select(value, pointer) for pointer in pointers}


def _basis_value(folder, scope, ref):
    work = scope["work_id"]
    if ref["kind"] == "assessment":
        return service.dispatch(folder,"assessment.get",{"work_id":work,"step_id":ref["step_id"],
                                                        "assessment_revision":ref["assessment_revision"]})
    if ref["kind"] == "material":
        data = research.material_read(folder, {"work_id":work,"material_id":ref["material_id"],"revision":ref["revision"]})
        if data.get("preview") is None or data["truncated"]:
            raise ServiceError("INVALID_ARGUMENT", "Attach a bounded text extract for this handoff")
        return select_text(data["preview"], ref.get("locator"))
    if ref["kind"] == "run":
        record = service._show(folder, work, ref["run_id"])
        # Return an explicitly selected value when the caller narrows the receipt.
        return select_text(json.dumps(record, ensure_ascii=False), ref["locator"]) if ref.get("locator") else {
            k: record[k] for k in ("run_id","status","input","result","output") if k in record}
    if ref["kind"] == "change":
        return service.dispatch(folder, "evolution.get", {"work_id":work,"change_id":ref["change_id"]})
    if ref["kind"] == "step":
        step = evolution._step(folder, work, ref["step_id"], ref["revision"])
        if ref.get("check_id"):
            from .step_agreement import dispatch
            while True:
                found = next((row for row in step["checks"] if row["check_id"] == ref["check_id"]
                              and row["agreement_revision"] == ref["revision"]), None)
                if found:
                    value = {k:found[k] for k in ("check_id","agreement_revision","observed","verdict",
                                                  "limitations","check_criterion","run_id") if k in found}
                    break
                if step["next_checks_before"] is None:
                    raise ServiceError("NOT_FOUND", "Check at this revision is unavailable")
                step = dispatch(folder, "step.read", {"work_id": work, "step_id": ref["step_id"],
                                "revision": ref["revision"], "checks_before": step["next_checks_before"]}, "service:routing")
        else:
            value = step["agreement"]
        return select_text(json.dumps(value, ensure_ascii=False), ref["locator"]) if ref.get("locator") else value
    raise ServiceError("INVALID_ARGUMENT","Unsupported evidence")


def render(folder, store, attempt):
    assignment = store.get("assignment", attempt["assignment_id"])
    source = store.get("message", assignment["message_id"])
    scope = store.scope
    agreement = evolution._step(folder, scope["work_id"], attempt["step_id"], attempt["agreement_revision"])
    work_state.dispatch(folder,"work.state",{"work_id":scope["work_id"],"revision":attempt["work_revision"]})
    def evidence_value(ref):
        if assignment.get("responsibility") == "executor" and ref["kind"] == "material" and ref.get("locator") in (None, "$"):
            # The installed solver reads the verified whole revision. The model sees its identity.
            material = research.material_read(folder, {"work_id":scope["work_id"],"material_id":ref["material_id"],"revision":ref["revision"]})
            return {k:material[k] for k in ("name","revision","bytes")}
        return _basis_value(folder, scope, ref)
    out = {"scope":scope, "source_message":{"message_id":source["message_id"],"text":source["text"]},
           "agreement":agreement["agreement"], "step_id":attempt["step_id"],
           "agreement_revision":attempt["agreement_revision"],"work_revision":attempt["work_revision"],
           "evidence":[{"reference":r, "value":evidence_value(r)} for r in attempt["evidence"]]}
    if assignment.get("plan_id"):
        from . import plans
        plan = plans.member_at(folder,scope["work_id"],assignment["plan_id"],assignment["plan_revision"],
                               attempt["step_id"],attempt["agreement_revision"])
        member = next(m for m in plan["members"] if m["step_id"] == attempt["step_id"])
        out["plan"] = {key: plan[key] for key in ("plan_id","revision","objective","completion_standard")}
        out["plan"]["dependencies"] = member["depends_on"]
    if len(core.encode(out)) > 96000:
        raise ServiceError("INVALID_ARGUMENT","Narrow the evidence selection before dispatching")
    return out
