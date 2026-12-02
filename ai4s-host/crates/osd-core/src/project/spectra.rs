//! Work-scoped calls to the installed spectrum reader and executor.
use crate::{artifact_file, env::Env, kosmox_project};
use serde::Deserialize;
use serde_json::json;
use std::path::{Component, Path};

pub use super::research_service::Error;
use super::research_service::{Response, Scope};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunSelection {
    pub harmonic: i32,
    pub polarization: String,
    pub request_id: String,
    pub step_id: Option<String>,
    pub agreement_revision: Option<u64>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RegisterArchive {
    pub path: String,
}


fn revision_ref(artifact: &str, revision: &str) -> Result<(), Error> {
    let digest = |s: &str| s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if digest(artifact) && digest(revision) { Ok(()) } else { Err(Error::unavailable()) }
}

pub fn list(env: &Env, project: &str, work: &str) -> Response {
    Scope::open(env, project, work)?.invoke("input.list", json!({}), "local-user")
}

pub fn inspect(env: &Env, project: &str, work: &str, artifact: &str, revision: &str) -> Response {
    revision_ref(artifact, revision)?;
    let scope = Scope::open(env, project, work)?;
    let mut data = scope.invoke("input.inspect", json!({"artifact_id":artifact,"revision":revision}), "local-user")?;
    if data["artifact_id"] != artifact || data["revision"] != revision || !data["rows"].is_array() {
        return Err(Error::unavailable());
    }
    if let Some(row) = data.as_object_mut() { row.remove("source_directory"); }
    data["project_id"] = json!(scope.project_id);
    data["copy_id"] = json!(scope.copy_id);
    Ok(data)
}

pub fn run(env: &Env, project: &str, work: &str, artifact: &str, revision: &str,
           selection: RunSelection, actor: &str) -> Response {
    revision_ref(artifact, revision)?;
    if !(-16..=16).contains(&selection.harmonic) || !matches!(selection.polarization.as_str(), "all"|"TE"|"TM")
        || selection.request_id.trim().is_empty() || selection.request_id.len() > 128 {
        return Err(Error::invalid());
    }
    let scope = Scope::open(env, project, work)?;
    let mut args=json!({"work_id":work,"artifact_id":artifact,"revision":revision,
        "harmonic":selection.harmonic,"polarization":selection.polarization,"request_id":selection.request_id});
    match (selection.step_id,selection.agreement_revision) {
        (Some(id), Some(v)) if v>0 => { args["step_id"]=json!(id); args["agreement_revision"]=json!(v); },
        (None,None)=>(),
        _=>return Err(Error::invalid()),
    }
    let data = scope.invoke("run.submit", args, actor)?;
    if data["project_id"] != scope.project_id || data["copy_id"] != scope.copy_id || data["work_id"] != work
        || data["input"]["artifact_id"] != artifact || data["input"]["revision"] != revision {
        return Err(Error::unavailable());
    }
    Ok(data)
}

pub fn register(env: &Env, project: &str, work: &str, rel: &str) -> Response {
    let scope = Scope::open(env, project, work)?;
    let path = Path::new(rel);
    if rel.is_empty() || rel.len() > 2048 || path.components().any(|c| {
        !matches!(c, Component::Normal(name) if !name.to_string_lossy().starts_with('.'))
    }) { return Err(Error::invalid()); }
    let archive = artifact_file::resolve_under(&scope.workspace, rel).map_err(|_| Error::invalid_input())?;
    for name in ["arrays.npz", "material.npz", "request.json", "result.json"] {
        let member = archive.join(name);
        let canonical = member.canonicalize().map_err(|_| Error::invalid_input())?;
        let meta = std::fs::symlink_metadata(&member).map_err(|_| Error::invalid_input())?;
        if !canonical.starts_with(&archive) || !meta.is_file() || kosmox_project::is_link(&meta) {
            return Err(Error::invalid_input());
        }
    }
    let data = scope.invoke("input.register", json!({"archive":artifact_file::native_path(&archive)}), "local-user")?;
    if data["project_id"] != scope.project_id { return Err(Error::unavailable()); }
    let label = archive.file_name().and_then(|s| s.to_str()).unwrap_or("Spectrum");
    Ok(json!({"artifact_id":data["artifact_id"],"revision":data["revision"],
              "representation":data["representation"],"name":label}))
}
