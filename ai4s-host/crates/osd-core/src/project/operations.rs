use super::research_service::{Error, Response, Scope};
use crate::env::Env;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum OperationRequest {
    Catalog,
    Adopt { release_id: String, expected_revision: u64, request_id: String },
    Invoke {
        operation_id: String,
        contract_version: String,
        release_id: String,
        artifact_id: String,
        revision: String,
        harmonic: i32,
        polarization: String,
        step_id: String,
        agreement_revision: u64,
        request_id: String,
    },
    Get { request_id: String },
}

pub fn call(env: &Env, project: &str, work: &str, request: OperationRequest, actor: &str) -> Response {
    let scope = Scope::open(env, project, work)?;
    let (name, mut args) = match request {
        OperationRequest::Catalog => ("operation.catalog", json!({})),
        OperationRequest::Adopt { release_id, expected_revision, request_id } => (
            "operation.adopt", json!({"release_id": release_id, "expected_revision": expected_revision, "request_id": request_id})
        ),
        OperationRequest::Invoke { operation_id, contract_version, release_id, artifact_id, revision, harmonic,
            polarization, step_id, agreement_revision, request_id } => ("operation.invoke", json!({
                "operation_id": operation_id, "contract_version": contract_version, "release_id": release_id,
                "artifact_id": artifact_id, "revision": revision, "harmonic": harmonic, "polarization": polarization,
                "step_id": step_id, "agreement_revision": agreement_revision, "request_id": request_id,
            })),
        OperationRequest::Get { request_id } => ("operation.get", json!({"request_id": request_id})),
    };
    args["work_id"] = Value::String(work.to_owned());
    let result = scope.step_request(name, args, actor)?;
    for (key, value) in [("project_id", scope.project_id.as_str()), ("copy_id", scope.copy_id.as_str()), ("work_id", work)] {
        if result.get(key).is_some_and(|returned| returned != value) {
            return Err(Error::unavailable());
        }
    }
    Ok(result)
}
