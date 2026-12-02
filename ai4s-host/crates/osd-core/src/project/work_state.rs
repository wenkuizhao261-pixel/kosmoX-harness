use super::research_service::{Error, Response, Scope};
use crate::env::Env;
use serde::Deserialize;
use serde_json::json;

fn snapshot(scope: &Scope, work: &str, revision: Option<u64>) -> Response {
    let mut args = json!({"work_id": work});
    if let Some(number) = revision {
        args["revision"] = number.into();
    }
    let state = scope.step_request("work.state", args, "local-user")?;
    let actual_revision = state["revision"].as_u64().ok_or_else(Error::unavailable)?;
    if state["project_id"] != scope.project_id || state["copy_id"] != scope.copy_id
        || state["work_id"] != work || !state["items"].is_array()
        || revision.is_some_and(|expected| expected != actual_revision)
    {
        return Err(Error::unavailable());
    }
    Ok(state)
}

pub fn read(env: &Env, project: &str, work: &str, revision: Option<u64>) -> Response {
    let scope = Scope::open(env, project, work)?;
    snapshot(&scope, work, revision)
}

#[derive(Deserialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct Acceptance {
    expected_revision: u64,
    request_id: String,
    kind: String,
    item_id: String,
}

pub fn accept(env: &Env, project: &str, work: &str, request: Acceptance, actor: &str) -> Response {
    let scope = Scope::open(env,project,work)?;
    // Use the exact version the person reviewed. Core compares it to the current version in its write transaction.
    let state = snapshot(&scope,work,Some(request.expected_revision))?;
    let item = state["items"].as_array().and_then(|rows| rows.iter().find(|row|
        row["kind"] == request.kind && row["id"] == request.item_id)).ok_or_else(Error::unavailable)?;
    let status = match (request.kind.as_str(), item["status"].as_str()) {
        ("decision",Some("proposed")) => "accepted",
        ("result",Some("proposed")) => "adopted",
        ("action",Some("suggested")) => "decided",
        _ => return Err(Error::invalid()),
    };
    scope.step_request("work.commit",json!({"work_id":work,"expected_revision":request.expected_revision,
        "request_id":request.request_id,"changes":[{"kind":request.kind,"id":request.item_id,"text":item["text"],"status":status}]}),actor)
}

/// Reopen the source selected in a particular state revision, including after the Work changes.
pub fn evidence(env: &Env, project: &str, work: &str, revision: u64, kind: &str, item: &str, index: usize) -> Response {
    let scope = Scope::open(env, project, work)?;
    let state = snapshot(&scope, work, Some(revision))?;
    let reference = state["items"].as_array().and_then(|rows| {
        rows.iter().find(|row| row["kind"] == kind && row["id"] == item)
    }).and_then(|row| row["evidence"].get(index)).ok_or_else(Error::unavailable)?;
    if reference["kind"] == "change" {
        let id = reference["change_id"].as_str().ok_or_else(Error::unavailable)?;
        let (change, _) = crate::kosmox_project::read_change(&scope, work, id, None).map_err(|_| Error::unavailable())?;
        return Ok(change);
    }
    let (data, step) = crate::kosmox_project::read_reference(&scope, work, reference).map_err(|_| Error::unavailable())?;
    if let Some(step) = step {
        let args = json!({"work_id": work, "step_id": step["step_id"], "revision": step["revision"]});
        return scope.step_request("step.read", args, "local-user");
    }
    Ok(data)
}
