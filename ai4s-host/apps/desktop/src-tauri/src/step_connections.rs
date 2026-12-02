//! Prepare a project-bound stdio connector for an external agent session.
use osd_core::project::research_service::Scope;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::AppHandle;

fn valid_runtime(runtime: &str) -> bool {
    !runtime.is_empty() && runtime.len() <= 72 &&
        runtime.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.~".contains(&c))
}

#[tauri::command(async)]
pub fn prepare_step_connection(app: AppHandle, project_id: String, work_id: String,
                               cwd: String, runtime: String, connection_id: Option<String>) -> Result<Value, String> {
    if !valid_runtime(&runtime) { return Err("Unknown research session runtime.".into()); }
    let scope = Scope::open(&crate::env_of(&app), &project_id, &work_id).map_err(|e| e.message.to_owned())?;
    let requested = Path::new(&cwd).canonicalize().map_err(|_| "Session folder unavailable.")?;
    if requested != scope.workspace.canonicalize().map_err(|_| "Project folder unavailable.")? {
        return Err("Session folder does not belong to the selected project.".into());
    }
    let python = std::env::var_os("KOSMOX_PYTHON").map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_file()).ok_or("Research service unavailable.")?;
    let connection = match connection_id {
        Some(id) if id.len() == 32 && id.bytes().all(|c| c.is_ascii_hexdigit()) => id,
        Some(_) => return Err("Invalid session binding.".into()),
        None => osd_core::runtime::random_hex(16),
    };
    Ok(json!({"connectionId":connection,"server":{"name":"kosmox-work","command":python,
        "args":["-I","-B","-m","kosmox","mcp",scope.records,work_id,"--workspace",scope.workspace,
        "--connection",connection,"--runtime",runtime],"env":[]}}))
}

#[tauri::command(async)]
pub fn bind_step_connection(app: AppHandle, project_id: String, work_id: String,
                            connection_id: String, runtime: String, native_id: String) -> Result<(), String> {
    if !valid_runtime(&runtime) || native_id.trim().is_empty() || native_id.len() > 500 ||
       connection_id.len() != 32 || !connection_id.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid session binding.".into());
    }
    let scope = Scope::open(&crate::env_of(&app), &project_id, &work_id).map_err(|e| e.message.to_owned())?;
    scope.bind_step_session(&work_id, &runtime, &native_id, &connection_id).map_err(|e| e.message.to_owned())
}
