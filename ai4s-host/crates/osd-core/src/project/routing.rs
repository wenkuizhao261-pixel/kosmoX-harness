//! Desktop access to the researcher-facing Work routing commands.
use super::research_service::{Error, Response, Scope};
use crate::env::Env;
use serde_json::{Value, json};

pub fn call(env: &Env, project: &str, work: &str, op: &str, mut args: Value) -> Response {
    let op = match op {
        "material.read" => "material.read",
        "routing.get" => "routing.get",
        "routing.send" => "routing.send",
        "routing.cancel" => "routing.cancel",
        "routing.query" => "routing.query",
        "routing.handoff" => "routing.handoff",
        "routing.assign" => "routing.assign",
        "routing.attempt" => "routing.attempt",
        "plan.list" => "plan.list",
        "plan.get" => "plan.get",
        "plan.revise" => "plan.revise",
        _ => return Err(Error::invalid()),
    };
    let scope = Scope::open(env, project, work)?;
    let input = args.as_object_mut().ok_or_else(Error::invalid)?;
    if ["work_id", "project_id", "copy_id", "actor"].iter().any(|key| input.contains_key(*key)) {
        return Err(Error::invalid());
    }
    input.insert("work_id".into(), json!(work));
    scope.step_request(op, args, "local-user")
}

pub fn bind_native(
    env: &Env, project: &str, work: &str, runtime: String, native: String,
    conversation: Option<String>, request: String,
) -> Response {
    let scope = Scope::open(env, project, work)?;
    if !super::session_works(env, project, &runtime, &native)
        .map_err(|_| Error::unavailable())?.iter().any(|bound| bound == work) {
        return Err(Error::unavailable());
    }
    let registered = scope.invoke("session.bind", json!({
        "work_id": work, "runtime": runtime, "native_id": native
    }), "local-user")?;
    let session_id = registered["session_id"].as_str().ok_or_else(Error::unavailable)?;
    let (adapter, account) = runtime.split_once('~').unwrap_or((&runtime, "default"));
    let mut args = json!({
        "work_id": work, "runtime": runtime, "adapter_id": adapter, "account_id": account,
        "native_id": native, "source_session_id": session_id, "request_id": request
    });
    if let Some(conversation) = conversation {
        args["conversation_id"] = json!(conversation);
    }
    scope.step_request("routing.bind", args, "service:routing")
}

pub fn claim_message(env: &Env, project: &str, work: &str, message: String, request: String) -> Response {
    Scope::open(env, project, work)?.step_request("routing.send_claim", json!({
        "work_id": work, "message_id": message, "request_id": request
    }), "service:routing")
}
