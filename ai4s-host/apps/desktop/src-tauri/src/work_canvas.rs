//! Native transport for the shared Work collaboration service.
use osd_core::project::canvas_store::CanvasStore;
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

mod drops;
pub(crate) use drops::CanvasDrops;

pub(crate) fn observe_drop(app: &AppHandle, window: &str, paths: &[PathBuf]) {
    drops::observe_drop(&app.state::<CanvasDrops>(), window, paths)
}

fn project_store(app: &AppHandle, project: &str) -> Result<CanvasStore, String> {
    CanvasStore::open_project(&crate::env_of(app), project)
}

#[tauri::command(async)]
pub fn canvas_project_identity(app: AppHandle, project_id: String) -> Result<Value, String> {
    let store = project_store(&app, &project_id)?;
    Ok(json!({"projectId":store.project_id(),"copyId":store.copy_id(),"boardKey":store.board_key()}))
}
#[tauri::command(async)]
pub fn project_canvas_create_work(app: AppHandle, project_id: String, title: String) -> Result<Value, String> {
    osd_core::project::create_canvas_work(&crate::env_of(&app), &project_id, &title)
}
#[tauri::command(async)]
pub fn canvas_project_page_load(app: AppHandle, project_id: String, page_id: String, revision: Option<u64>) -> Result<Value, String> {
    project_store(&app, &project_id)?.page(&page_id, revision)
}
#[tauri::command(async)]
pub fn canvas_project_page_list(app: AppHandle, project_id: String) -> Result<Vec<String>, String> {
    project_store(&app, &project_id)?.pages()
}
#[tauri::command(async)]
pub fn canvas_project_page_save(app: AppHandle, project_id: String, page_id: String, expected_revision: u64,
    document: Value, request_id: Option<String>) -> Result<u64, String> {
    project_store(&app, &project_id)?.save(&page_id, expected_revision, &document, request_id.as_deref())
}
#[tauri::command(async)]
pub fn canvas_project_material_list(app: AppHandle, project_id: String) -> Result<Vec<String>, String> {
    project_store(&app, &project_id)?.files()
}
#[tauri::command(async)]
pub fn canvas_project_material_read(app: AppHandle, project_id: String, path: String) -> Result<tauri::ipc::Response, String> {
    project_store(&app, &project_id)?.material(&path).map(tauri::ipc::Response::new)
}
#[tauri::command(async)]
pub fn canvas_project_material_revision_read(app: AppHandle, project_id: String, path: String,
    revision: String) -> Result<tauri::ipc::Response, String> {
    project_store(&app, &project_id)?.material_at(&path, &revision).map(tauri::ipc::Response::new)
}
#[tauri::command(async)]
pub fn canvas_project_material_import(app: AppHandle, project_id: String, name: String, bytes: Vec<u8>) -> Result<Value, String> {
    project_store(&app, &project_id)?.import_material(&name, &bytes)
}
// The file picker sends binary IPC. Its UTF-8 filename travels as an encoded header.
#[tauri::command(async)]
pub fn canvas_project_material_upload(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<Value, String> {
    let header = |key| request.headers().get(key).and_then(|v| v.to_str().ok()).ok_or("Missing material metadata.");
    let project = header("x-kosmox-project")?;
    let name = crate::preview_server::percent_decode(header("x-kosmox-name")?);
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected binary material.".into());
    };
    project_store(&app, project)?.import_material(&name, bytes)
}
#[tauri::command(async)]
pub fn canvas_project_material_register(app: AppHandle, project_id: String, path: String) -> Result<Value, String> {
    project_store(&app, &project_id)?.register_material(&path)
}
#[tauri::command(async)]
pub fn canvas_project_material_import_dropped(window: tauri::WebviewWindow, project_id: String, source_path: PathBuf) -> Result<Value, String> {
    let app = window.app_handle();
    drops::take_drop(&app.state::<CanvasDrops>(), window.label(), &source_path)?;
    project_store(app, &project_id)?.import_selected_path(&source_path)
}

fn store(app: &AppHandle, project: &str, work: &str) -> Result<CanvasStore, String> {
    CanvasStore::open(&crate::env_of(app), project, work)
}
#[tauri::command(async)]
pub fn canvas_publications(
    app: AppHandle,
    project_id: String,
    work_id: String,
    page_id: String,
    after: u64,
) -> Result<Value, String> {
    store(&app, &project_id, &work_id)?.publications(&page_id, after)
}
#[tauri::command(async)]
pub fn canvas_page_load(
    app: AppHandle,
    project_id: String,
    work_id: String,
    page_id: String,
    revision: Option<u64>,
) -> Result<Value, String> {
    store(&app, &project_id, &work_id)?.page(&page_id, revision)
}
#[tauri::command(async)]
pub fn canvas_page_list(
    app: AppHandle,
    project_id: String,
    work_id: String,
) -> Result<Vec<String>, String> {
    store(&app, &project_id, &work_id)?.pages()
}
#[tauri::command(async)]
pub fn canvas_page_save(
    app: AppHandle,
    project_id: String,
    work_id: String,
    page_id: String,
    expected_revision: u64,
    document: Value,
    request_id: Option<String>,
) -> Result<u64, String> {
    store(&app, &project_id, &work_id)?.save(
        &page_id,
        expected_revision,
        &document,
        request_id.as_deref(),
    )
}
#[tauri::command(async)]
pub fn canvas_material_read(
    app: AppHandle,
    project_id: String,
    work_id: String,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    store(&app, &project_id, &work_id)?
        .material(&path)
        .map(tauri::ipc::Response::new)
}
#[tauri::command(async)]
pub fn canvas_material_revision_read(
    app: AppHandle,
    project_id: String,
    work_id: String,
    path: String,
    revision: String,
) -> Result<tauri::ipc::Response, String> {
    store(&app, &project_id, &work_id)?
        .material_at(&path, &revision)
        .map(tauri::ipc::Response::new)
}
#[tauri::command(async)]
pub fn canvas_material_list(
    app: AppHandle,
    project_id: String,
    work_id: String,
) -> Result<Vec<String>, String> {
    store(&app, &project_id, &work_id)?.files()
}
#[tauri::command(async)]
pub fn canvas_changes(
    app: AppHandle,
    project_id: String,
    work_id: String,
    after: u64,
    limit: usize,
) -> Result<Vec<Value>, String> {
    store(&app, &project_id, &work_id)?.changes(after, limit)
}

#[tauri::command(async)]
pub fn canvas_page_set_archived(
    app: AppHandle,
    project_id: String,
    work_id: String,
    page_id: String,
    expected_revision: u64,
    request_id: String,
    archived: bool,
) -> Result<u64, String> {
    store(&app, &project_id, &work_id)?.set_archived(
        &page_id,
        expected_revision,
        &request_id,
        archived,
    )
}
#[tauri::command(async)]
pub fn canvas_material_register(
    app: AppHandle,
    project_id: String,
    work_id: String,
    path: String,
) -> Result<Value, String> {
    store(&app, &project_id, &work_id)?.register_material(&path)
}
#[tauri::command(async)]
pub fn canvas_material_describe(
    app: AppHandle,
    project_id: String,
    work_id: String,
    path: String,
    revision: String,
) -> Result<Value, String> {
    store(&app, &project_id, &work_id)?.describe_material(&path, &revision)
}
