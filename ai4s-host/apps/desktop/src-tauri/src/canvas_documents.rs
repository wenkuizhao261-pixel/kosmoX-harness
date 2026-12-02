//! Local PDF renderer. Preview the exact pinned version in a fresh scratch directory.
use osd_core::{project::canvas_store::CanvasStore, runtime};
use std::{
    fs,
    path::PathBuf,
    process::Stdio,
    time::{Duration, Instant},
};
use tauri::AppHandle;

fn tool(name: &str) -> Result<PathBuf, String> {
    let file = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    };
    let paths = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs = Vec::new();
    if let Some(p) = std::env::var_os("KOSMOX_POPPLER_DIR") {
        dirs.push(PathBuf::from(p));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dirs.push(parent.join("poppler"));
        }
    }
    dirs.extend(std::env::split_paths(&paths));
    dirs.into_iter()
        .filter(|d| d.is_absolute())
        .map(|d| d.join(&file))
        .find(|p| p.is_file())
        .ok_or_else(|| "PDF previews require Poppler (pdfinfo and pdftoppm).".into())
}
fn render(bytes: &[u8], page: u32) -> Result<Vec<u8>, String> {
    if !(1..=100000).contains(&page) {
        return Err("Invalid PDF page number.".into());
    }
    let binary = tool("pdftoppm")?;
    let dir = std::env::temp_dir().join(format!("kx-pdf-{}", runtime::random_hex(16)));
    fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let result = (|| {
        fs::write(dir.join("input.pdf"), bytes).map_err(|e| e.to_string())?;
        let page = page.to_string();
        let mut child = runtime::quiet_command(binary)
            .current_dir(&dir)
            .args([
                "-f",
                &page,
                "-l",
                &page,
                "-scale-to",
                "1200",
                "-singlefile",
                "-png",
                "input.pdf",
                "preview",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let start = Instant::now();
        loop {
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                if !status.success() {
                    return Err("The selected PDF page could not be rendered.".into());
                }
                break;
            }
            if start.elapsed() > Duration::from_secs(20) {
                let _ = child.kill();
                let _ = child.wait();
                return Err("PDF rendering timed out.".into());
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        fs::read(dir.join("preview.png")).map_err(|_| "PDF page is unavailable.".into())
    })();
    let _ = fs::remove_dir_all(dir);
    result
}
#[tauri::command(async)]
pub fn canvas_pdf_render(
    app: AppHandle,
    project_id: String,
    work_id: String,
    path: String,
    revision: String,
    page: u32,
) -> Result<tauri::ipc::Response, String> {
    if !path.to_ascii_lowercase().ends_with(".pdf") {
        return Err("Choose a PDF file.".into());
    }
    let store = CanvasStore::open(&crate::env_of(&app), &project_id, &work_id)?;
    let bytes = store.material_at(&path, &revision)?;
    Ok(tauri::ipc::Response::new(render(&bytes, page)?))
}
