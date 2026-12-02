// Tauri commands over `osd_core::project`.
use tauri::AppHandle;

use crate::env_of;

pub use osd_core::project::ProjectInfo;

#[tauri::command(async)]
pub fn create_project(app: AppHandle, name: String) -> Result<ProjectInfo, String> {
    osd_core::project::create_project(&env_of(&app), &name)
}

#[tauri::command(async)]
pub fn import_project(
    app: AppHandle,
    path: String,
    mode: Option<String>,
) -> Result<ProjectInfo, String> {
    osd_core::project::import_project(&env_of(&app), path, mode)
}

#[tauri::command(async)]
pub fn list_projects(app: AppHandle) -> Result<Vec<ProjectInfo>, String> {
    osd_core::project::list_projects(&env_of(&app))
}

#[tauri::command(async)]
pub fn project_scientific_job(app:AppHandle,project_id:String,work_id:String,action:String,args:Value)->Result<Value,String>{
    osd_core::project::owned_jobs::call(&env_of(&app),&project_id,&work_id,&action,args)
}

#[tauri::command(async)]
pub fn recent_research_works(app:AppHandle,cursor:Option<String>,limit:Option<usize>)->Result<Value,String>{
    osd_core::project::recent_works(&env_of(&app),cursor.as_deref(),limit.unwrap_or(30))
}

#[tauri::command(async)]
pub fn project_session_works(app:AppHandle,id:String,runtime:String,native_id:String)->Result<Vec<String>,String>{
    osd_core::project::session_works(&env_of(&app), &id, &runtime, &native_id)
}

#[tauri::command(async)]
pub fn project_research(app: AppHandle, id: String, graph_work_id: Option<String>) -> Result<serde_json::Value, String> {
    osd_core::project::project_research_for_work(&env_of(&app), &id, graph_work_id.as_deref())
}

use osd_core::project::spectra::{self, Error as SpectrumError, RunSelection};
use serde_json::Value;

#[tauri::command(async)]
pub fn project_work_routing(
    app: AppHandle,
    project_id: String,
    work_id: String,
    operation: String,
    input: Value,
) -> Result<Value, SpectrumError> {
    osd_core::project::routing::call(&env_of(&app), &project_id, &work_id, &operation, input)
}

#[tauri::command(async)]
pub fn project_work_routing_bind(
    app: AppHandle, project_id: String, work_id: String, runtime: String, native_id: String,
    conversation_id: Option<String>, request_id: String,
) -> Result<Value, SpectrumError> {
    osd_core::project::routing::bind_native(
        &env_of(&app), &project_id, &work_id, runtime, native_id, conversation_id, request_id,
    )
}

#[tauri::command(async)]
pub fn project_work_routing_claim_message(
    app: AppHandle, project_id: String, work_id: String, message_id: String, request_id: String,
) -> Result<Value, SpectrumError> {
    osd_core::project::routing::claim_message(&env_of(&app), &project_id, &work_id, message_id, request_id)
}

#[tauri::command(async)]
pub fn project_operation(app: AppHandle, project_id: String, work_id: String,
    request: osd_core::project::operations::OperationRequest) -> Result<Value, SpectrumError> {
    osd_core::project::operations::call(&env_of(&app), &project_id, &work_id, request, "local-user")
}

#[tauri::command(async)]
pub fn project_work_state(app: AppHandle, project_id: String, work_id: String, revision: Option<u64>) -> Result<Value, SpectrumError> {
    osd_core::project::work_state::read(&env_of(&app), &project_id, &work_id, revision)
}

#[tauri::command(async)]
pub fn project_accept_work_item(app: AppHandle, project_id: String, work_id: String, request: osd_core::project::work_state::Acceptance) -> Result<Value, SpectrumError> {
    osd_core::project::work_state::accept(&env_of(&app), &project_id, &work_id, request, "local-user")
}

#[tauri::command(async)]
pub fn project_work_state_evidence(app: AppHandle, project_id: String, work_id: String, revision: u64,
    kind: String, item_id: String, index: usize) -> Result<Value, SpectrumError> {
    osd_core::project::work_state::evidence(&env_of(&app), &project_id, &work_id, revision, &kind, &item_id, index)
}

#[tauri::command(async)]
pub fn project_change_source(app: AppHandle, project_id: String, work_id: String, change_id: String, index: Option<usize>) -> Result<Value, SpectrumError> {
    osd_core::project::steps::change_source(&env_of(&app), &project_id, &work_id, &change_id, index)
}
#[tauri::command(async)]
pub fn project_adopt_change(app: AppHandle, project_id: String, work_id: String, change_id: String, request_id: String, composer: Option<osd_core::project::steps::ComposerAdoption>) -> Result<Value, SpectrumError> {
    osd_core::project::steps::adopt_change(&env_of(&app), &project_id, &work_id, &change_id, &request_id, "local-user", composer)
}

#[tauri::command(async)]
pub fn project_step_list(app: AppHandle, project_id: String, work_id: String, cursor: Option<String>)
    -> Result<Value, SpectrumError> {
    osd_core::project::steps::list(&env_of(&app), &project_id, &work_id, cursor.as_deref())
}

#[tauri::command(async)]
pub fn project_step_read(app: AppHandle, project_id: String, work_id: String, step_id: String, revision: Option<u64>, checks_before: Option<u64>)
    -> Result<Value, SpectrumError> {
    osd_core::project::steps::read(&env_of(&app), &project_id, &work_id, &step_id, revision, checks_before)
}

#[tauri::command(async)]
pub fn project_step_write(app: AppHandle, project_id: String, work_id: String, step_id: Option<String>,
    change: osd_core::project::steps::Change) -> Result<Value, SpectrumError> {
    osd_core::project::steps::write(&env_of(&app), &project_id, &work_id, step_id.as_deref(), change, "local-user")
}

#[tauri::command(async)]
pub fn project_spectra(app: AppHandle, project_id: String, work_id: String) -> Result<Value, SpectrumError> {
    spectra::list(&env_of(&app), &project_id, &work_id)
}

#[tauri::command(async)]
pub fn project_spectrum(app: AppHandle, project_id: String, work_id: String,
                        artifact_id: String, revision: String) -> Result<Value, SpectrumError> {
    spectra::inspect(&env_of(&app), &project_id, &work_id, &artifact_id, &revision)
}

#[tauri::command(async)]
pub fn register_project_spectrum(app: AppHandle, project_id: String, work_id: String, path: String)
    -> Result<Value, SpectrumError> {
    spectra::register(&env_of(&app), &project_id, &work_id, &path)
}

#[tauri::command(async)]
pub fn run_project_spectrum(app: AppHandle, project_id: String, work_id: String, artifact_id: String,
                            revision: String, harmonic: i32, polarization: String, request_id: String,
                            step_id: Option<String>, agreement_revision: Option<u64>)
    -> Result<Value, SpectrumError> {
    spectra::run(&env_of(&app), &project_id, &work_id, &artifact_id, &revision,
                 RunSelection { harmonic, polarization, request_id, step_id, agreement_revision }, "local-user")
}

#[tauri::command(async)]
pub fn rename_project(app: AppHandle, id: String, name: String) -> Result<(), String> {
    osd_core::project::rename_project(&env_of(&app), &id, &name)
}

/// Drop a folder from a project's index. The folder itself is left alone.
#[tauri::command(async)]
pub fn unlink_project_folder(app: AppHandle, id: String, path: String) -> Result<(), String> {
    osd_core::project::unlink_folder(&env_of(&app), &id, &path)
}

#[tauri::command(async)]
pub fn set_project_pinned(app: AppHandle, id: String, pinned: bool) -> Result<(), String> {
    osd_core::project::set_project_pinned(&env_of(&app), &id, pinned)
}

#[tauri::command(async)]
pub fn delete_project(app: AppHandle, id: String) -> Result<(), String> {
    osd_core::project::delete_project(&env_of(&app), &id)
}

/// Open a project's workspace folder in the OS file manager. The folder is
/// resolved from the project's own metadata, so the frontend passes only the id
/// — never a raw path (no arbitrary-path open).
#[tauri::command(async)]
pub fn open_project_folder(app: AppHandle, id: String) -> Result<(), String> {
    let target = osd_core::project::project_folder(&env_of(&app), &id)?;
    crate::artifact_file::os_open(&target)
}
