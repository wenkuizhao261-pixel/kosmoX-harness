"""Versioned local API and work-bound MCP stdio surface."""
import argparse
import json
import sys

from . import core, service

LIMIT = 256 * 1024
VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
STR = {"type": "string"}
HARMONIC = {"type": "integer"}
POL = {"type": "string", "enum": ["all", "TE", "TM"]}
AGREEMENT = {"type": "object", "properties": {key: STR for key in
             ("objective", "requirements", "completion_standard", "reference_basis", "check_method")},
             "required": ["objective"], "additionalProperties": False}
REVISION = {"type": "integer", "minimum": 1}


def tool(description, properties, required=()):
    return {"description": description, "inputSchema": {"type": "object", "properties": properties,
            "required": list(required), "additionalProperties": False}}


TOOLS = {
    "kosmox_operations": tool("Discover local executable operations and the release adopted by this Work.", {}),
    "kosmox_invoke": tool("Invoke an adopted local release with a fixed archive revision and a selection. Use the current working agreement. After an interruption, query or retry the same request_id.",
        {"operation_id":STR, "contract_version":STR, "release_id":STR, "artifact_id":STR, "revision":STR,
         "harmonic":HARMONIC, "polarization":POL, "step_id":STR, "agreement_revision":REVISION, "request_id":STR},
        ("operation_id","contract_version","release_id","artifact_id","revision","harmonic","step_id","agreement_revision","request_id")),
    "kosmox_invocation": tool("Read the original invocation receipt. Supply the caller's request_id, or a run_id for another session in this Work.",
        {"request_id":STR, "run_id":STR}),
    "kosmox_work_state": tool("Read the committed Work State before deciding what to do next. Suggestions and accepted decisions have separate states.",
                             {"revision": {"type": "integer", "minimum": 0}}),
    "kosmox_work_history": tool("Read committed Work State changes in revision order.",
                               {"after_revision": {"type": "integer", "minimum": 0},
                                "through_revision": {"type": "integer", "minimum": 0}, "limit": REVISION}),
    "kosmox_work_commit": tool("Submit an atomic update using the Work State revision just read. Propose decisions and actions, open questions, and attach verified material, check, Run or change references. Suggestions do not establish researcher adoption.",
                              {"expected_revision": {"type": "integer", "minimum": 0}, "request_id": STR,
                               "occurred_at": STR,
                               "changes": {"type": "array", "minItems": 1, "items": {
                                   "type": "object", "additionalProperties": False,
                                   "required": ["kind", "id", "text", "status"],
                                   "properties": {"kind": {"enum": ["decision", "question", "action", "result", "focus"]},
                                                  "id": STR, "text": STR, "status": STR, "reason": STR, "scope": STR,
                                                  "blocked_by": STR, "priority": {"type": "integer", "minimum": 0},
                                                  "evidence": {"type": "array", "maxItems": 16, "items": {"oneOf": [
                                                      {"type": "object", "additionalProperties": False,
                                                       "required": ["kind", *fields],
                                                       "properties": {"kind": {"enum": [kind]}, **fields, "locator": STR,
                                                                      "role": {"enum": ["input", "reference", "deliverable", "support", "limit", "challenge", "check"]},
                                                                      **({"check_id": STR} if kind == "step" else {})}}
                                                      for kind, fields in [("material", {"material_id": STR, "revision": STR}),
                                                                           ("step", {"step_id": STR, "revision": REVISION}),
                                                                           ("run", {"run_id": STR}), ("change", {"change_id": STR})]
                                                  ]}},
                                                  "links": {"type": "array", "items": {"type": "object", "required": ["kind", "id"],
                                                            "properties": {"kind": STR, "id": STR}, "additionalProperties": False}}}
                               }}}, ("expected_revision", "request_id", "changes")),
    "kosmox_record_change": tool("Record how evidence changed an answer to a research question during the current task. For a routine lookup, answer from the existing material. Give the conditions and unresolved issue separately. New interpretations are proposed for review. Preserve the original date when citing historical work. Reuse request_id on retry.",
            {"request_id": STR, "question": STR, "statement": STR,
             "kind": {"type": "string", "enum": ["observation", "interpretation", "challenge"]},
             "scope": STR, "open_question": STR, "source_at": STR, "source_author": STR,
             "previous_change_id": STR, "next_step_id": STR,
             "evidence": {"type": "array", "minItems": 1, "maxItems": 16, "items": {"oneOf": [
                 {"type": "object", "properties": {"kind": {"enum": [kind]}, **fields, "locator": STR,
                                                    **({"check_id": STR} if kind == "step" else {})},
                  "required": ["kind", *fields], "additionalProperties": False}
                 for kind, fields in [("material", {"material_id": STR, "revision": STR}),
                                      ("step", {"step_id": STR, "revision": REVISION}), ("run", {"run_id": STR})]
             ]}}}, ("request_id", "question", "statement", "kind", "evidence")),
    "kosmox_evolution": tool("Read the current Work's research changes, or open an earlier judgment by its exact identifier.",
            {"change_id": STR}),
    "kosmox_begin_step": tool("Start a research step before editing. Wait for continue_research=true. The service retries a temporary capture failure once. If capture.status is missing, continue the research with the recorded gap. On a lost response, reuse the same request_id.",
            {"request_id": STR, "title": STR, "agreement": AGREEMENT}, ("request_id", "title", "agreement")),
    "kosmox_read_step": tool("Read a research step, its working agreement and checks. Select a revision to review the earlier agreement.",
            {"step_id": STR, "revision": REVISION, "checks_before": REVISION}, ("step_id",)),
    "kosmox_list_steps": tool("List research steps in this Work, including their current agreement revisions.",
            {"limit": REVISION, "cursor": STR}),
    "kosmox_revise_step": tool("Save a new version of the working agreement. Include the complete revised agreement and the reason.",
            {"request_id": STR, "step_id": STR, "expected_revision": REVISION, "agreement": AGREEMENT, "reason": STR},
            ("request_id", "step_id", "expected_revision", "agreement", "reason")),
    "kosmox_check_step": tool("Record observations against the specified working agreement revision.",
            {"request_id": STR, "step_id": STR, "agreement_revision": REVISION, "observed": STR,
             "verdict": {"type": "string", "enum": ["passed", "failed", "undetermined"]}, "limitations": STR, "run_id": STR},
            ("request_id", "step_id", "agreement_revision", "observed", "verdict")),
    "kosmox_end_step": tool("Finish the research step with its actual outcome. The service retries a temporary capture failure once and records a missing final snapshot if capture remains unavailable.",
            {"request_id": STR, "step_id": STR, "expected_revision": REVISION,
             "status": {"type": "string", "enum": ["completed", "failed", "interrupted"]}, "outcome": STR},
            ("request_id", "step_id", "expected_revision", "status", "outcome")),
    "kosmox_context": tool("Read the bound Work, adopted project standard and skill, existing runs and notes.", {}),
    "kosmox_inputs": tool("List locally registered, versioned scientific inputs for this project.", {}),
    "kosmox_inspect": tool("Read the fixed spectrum table and its harmonic keys without running a new analysis.",
                           {"artifact_id": STR, "revision": STR}, ("artifact_id", "revision")),
    "kosmox_run": tool("Run directionality on a pinned input in this Work. Reuse request_id only to retry the identical call.",
                       {"artifact_id": STR, "revision": STR, "harmonic": HARMONIC, "polarization": POL, "request_id": STR,
                        "step_id": STR, "agreement_revision": REVISION},
                       ("artifact_id", "revision", "harmonic", "request_id")),
    "kosmox_result": tool("Read a prior Run, its fixed input, producing method and result.", {"run_id": STR}, ("run_id",)),
    "kosmox_feedback": tool("Record a contextual observation about an existing Run.", {"run_id": STR, "text": STR}, ("run_id", "text")),
    "kosmox_note": tool("Record a note for this Work. Include run_id only when referencing that run.",
                        {"text": STR, "run_id": STR}, ("text",)),
    "kosmox_validate": tool("Save an actual check of a Run, its criterion, observation and limits.",
                            {"run_id": STR, "criterion": STR, "observed": STR,
                             "verdict": {"type":"string","enum":["passed","failed","undetermined"]},
                             "limitations": STR}, ("run_id","criterion","observed","verdict")),
    "kosmox_handoff": tool("Read a scoped handoff with current goals, recent materials, runs and validations.", {}),
    "kosmox_step": tool("Add a retrospective account of work already performed. For new work call kosmox_begin_step before editing.", {"title": STR, "objective": STR,
                       "outcome": STR, "run_id": STR}, ("title", "objective")),
    "kosmox_material": tool("Read the preview of an explicitly attached material at its fixed revision.",
                            {"material_id": STR, "revision": STR}, ("material_id", "revision")),
}


def error_details(exc):
    data = {"code": getattr(exc, "code", "INVALID_REQUEST"), "message": str(exc)}
    if getattr(exc, "run_id", None):
        data["run_id"] = exc.run_id
    return data


STEP_COMMANDS = {"kosmox_begin_step": "step.begin", "kosmox_read_step": "step.read",
                 "kosmox_list_steps": "step.list", "kosmox_revise_step": "step.revise",
                 "kosmox_check_step": "step.check", "kosmox_end_step": "step.end"}


def call_tool(folder, work_id, name, args, connection=None, runtime="opencode", workspace=None, turn_ref=None, loaded_skill_sha256=None):
    if name not in TOOLS or not isinstance(args, dict):
        raise ValueError("Unknown tool or invalid arguments")
    schema = TOOLS[name]["inputSchema"]
    if set(args) - schema["properties"].keys() or set(schema["required"]) - args.keys():
        raise ValueError("Incorrect tool arguments")
    def call(op, params):
        origin = service.session_origin(folder, work_id, connection, runtime) if connection else None
        return service.dispatch(folder, op, params, actor="harness:" + runtime, session_origin_ref=origin,
                                workspace_root=workspace, turn_ref=turn_ref, loaded_skill_sha256=loaded_skill_sha256)
    work_commands = {"kosmox_work_state": "work.state", "kosmox_work_history": "work.history",
                     "kosmox_work_commit": "work.commit"}
    if name in work_commands:
        return call(work_commands[name], {**args, "work_id": work_id})
    operations = {"kosmox_operations":"operation.catalog", "kosmox_invoke":"operation.invoke", "kosmox_invocation":"operation.get"}
    if name in operations:
        return call(operations[name], {**args,"work_id":work_id})
    if name in STEP_COMMANDS:
        return call(STEP_COMMANDS[name], {**args, "work_id": work_id})
    if name == "kosmox_record_change":
        return call("evolution.record", {**args, "work_id": work_id})
    if name == "kosmox_evolution":
        return call("evolution.get" if "change_id" in args else "research.evolution", {**args, "work_id": work_id})
    if name == "kosmox_context":
        return {"work": call("research.state", {"work_id": work_id}),
                "runs": core.show(folder, work_id)["runs"][-100:], "guide": call("project.guide", {})}
    if name == "kosmox_inputs":
        return {"inputs": call("workspace.state", {"work_id": work_id})["inputs"]}
    if name == "kosmox_inspect":
        return call("input.inspect", args)
    op = {"kosmox_run": "run.submit", "kosmox_result": "run.get", "kosmox_feedback": "feedback.add",
          "kosmox_note": "note.add", "kosmox_step": "step.record", "kosmox_material": "material.read",
          "kosmox_validate": "validation.record", "kosmox_handoff": "work.handoff"}[name]
    return call(op, {**args, "work_id": work_id})


def mcp_reply(folder, work_id, req, connection=None, runtime="opencode", workspace=None, turn_ref=None, loaded_skill_sha256=None):
    ident = req.get("id")
    if "id" not in req:
        return None
    method, params = req.get("method"), req.get("params", {})
    response = {"jsonrpc": "2.0", "id": ident}
    if method == "initialize":
        version = params.get("protocolVersion")
        result = {"protocolVersion": version if version in VERSIONS else VERSIONS[0],
                  "capabilities": {"tools": {}}, "serverInfo": {"name": "kosmox", "version": "0.2.0"}}
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": [{"name": name, **spec} for name, spec in TOOLS.items()]}
    elif method == "tools/call":
        try:
            payload = call_tool(folder, work_id, params.get("name"), params.get("arguments", {}), connection, runtime,
                                workspace=workspace, turn_ref=turn_ref, loaded_skill_sha256=loaded_skill_sha256)
            result = {"content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}]}
        except (service.ServiceError, ValueError, OSError, KeyError) as exc:
            result = {"isError": True, "content": [{"type": "text", "text": json.dumps(error_details(exc))}]}
    else:
        return {**response, "error": {"code": -32601, "message": "Method not found"}}
    return {**response, "result": result}


def serve(argv):
    parser = argparse.ArgumentParser(prog="kosmox " + argv[0])
    parser.add_argument("project")
    parser.add_argument("--workspace", help="Research workspace bound by the launching host")
    if argv[0] == "mcp":
        parser.add_argument("work_id")
        parser.add_argument("--connection", help="Host-issued session binding")
        parser.add_argument("--runtime", default="opencode", help="Runtime identifier supplied by the host")
        parser.add_argument("--turn-ref", help="Native message location supplied by a per-call host")
        parser.add_argument("--loaded-skill-sha256", help="Pinned resident Skill observed by the launching host in this session")
    else:
        parser.add_argument("--actor", default="local-user", help="Caller identity supplied by the launching host")
    config = parser.parse_args(argv[1:])
    is_mcp = argv[0] == "mcp"
    if is_mcp:
        try:
            if not config.runtime or len(config.runtime) > 72 or not all(c.isascii() and (c.isalnum() or c in '-_.~') for c in config.runtime):
                raise ValueError("Invalid runtime identifier")
            db, project = core.open_project(config.project)
            core.locate_work(db, project, config.work_id)
        except (ValueError, OSError, KeyError) as exc:
            print(str(exc), file=sys.stderr)
            return 1
    from .jobs import JobManager
    jobs = None if is_mcp else JobManager(config.project)
    try:
        return _serve_connection(config, is_mcp, jobs)
    finally:
        if jobs is not None:
            jobs.close()


def _serve_connection(config, is_mcp, jobs):
    from .jobs import OPERATIONS
    stream = sys.stdin.buffer
    while line := stream.readline(LIMIT + 1):
        ident = None
        try:
            if len(line) > LIMIT:
                raise ValueError("Message exceeds local transport limit")
            req = json.loads(line)
            if not isinstance(req, dict):
                raise ValueError("A request must be an object")
            ident = req.get("id")
            if is_mcp:
                response = mcp_reply(config.project, config.work_id, req, config.connection, config.runtime,
                                     workspace=config.workspace, turn_ref=config.turn_ref, loaded_skill_sha256=config.loaded_skill_sha256)
            else:
                if req.get("api") != 1:
                    raise ValueError("Expected api version 1")
                op, args = req.get("op"), req.get("args", {})
                data = (jobs.call(op, args, actor=config.actor) if isinstance(op, str) and op in OPERATIONS
                        else service.dispatch(config.project, op, args, actor=config.actor, workspace_root=config.workspace))
                response = {"api": 1, "id": ident, "ok": True, "data": data}
        except (service.ServiceError, ValueError, TypeError, AttributeError, OSError, KeyError) as exc:
            response = ({"jsonrpc": "2.0", "id": ident, "error": {"code": -32602, "message": str(exc)}} if is_mcp
                        else {"api": 1, "id": ident, "ok": False, "error": error_details(exc)})
        if response is not None:
            print(json.dumps(response, ensure_ascii=True, allow_nan=False), flush=True)
        if len(line) > LIMIT:
            return 1
    return 0
