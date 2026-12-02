use osd_core::project::{
    canvas_context::{self, Selection},
    canvas_store::CanvasStore,
};
use serde_json::Value;
use tauri::AppHandle;

#[tauri::command(async)]
pub fn canvas_context_create(
    app: AppHandle,
    project_id: String,
    work_id: String,
    page_id: String,
    page_revision: u64,
    request_id: String,
    selection: Selection,
) -> Result<Value, String> {
    let store = CanvasStore::open(&crate::env_of(&app), &project_id, &work_id)?;
    canvas_context::create(
        &store,
        &project_id,
        &work_id,
        &page_id,
        page_revision,
        &request_id,
        selection,
    )
}

#[tauri::command(async)]
pub fn canvas_context_read(
    app: AppHandle,
    project_id: String,
    work_id: String,
    block_id: String,
) -> Result<Value, String> {
    let store = CanvasStore::open(&crate::env_of(&app), &project_id, &work_id)?;
    canvas_context::read(&store, &block_id)
}
