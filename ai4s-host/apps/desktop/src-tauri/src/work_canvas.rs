//! Native transport for the shared Work collaboration service.
use osd_core::project::canvas_store::CanvasStore;
use serde_json::Value;
use tauri::AppHandle;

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
