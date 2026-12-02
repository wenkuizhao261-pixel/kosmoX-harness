use serde::Serialize;
use serde_json::json;
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};
use tauri::AppHandle;

const OWNER: &str = "routing-review";
static STOP: AtomicBool = AtomicBool::new(false);

#[derive(Serialize)]
pub struct ReviewStatus {
    enabled: bool,
    available: bool,
    runtime: &'static str,
    adapter_id: &'static str,
    account_id: &'static str,
}

fn paths(env: &osd_core::Env) -> Option<(PathBuf, PathBuf, PathBuf, PathBuf)> {
    let path = osd_core::runtime::enriched_path();
    let node = osd_core::which::find_on_path("node", Some(&path))?;
    let bridge = env.resource("acp-server/codex-acp-2.12.1.mjs")?;
    // The bridge bundles a different CLI. Always select the installed Codex explicitly.
    let codex = std::env::var_os("CODEX_PATH").or_else(|| std::env::var_os("CODEX_APP_RUNTIME_CLI_PATH"))
        .map(PathBuf::from)
        .or_else(|| osd_core::which::find_on_path("codex", Some(&path)))?;
    if !codex.is_absolute() || !codex.is_file() { return None; }
    let worker = env.resource("acp-server/routing-review-host.mjs")?;
    if !worker.is_file() || !node.is_absolute() || !bridge.is_file() || !bridge.is_absolute() {
        return None;
    }
    // Node's Windows CLI cannot open an ESM entry given a verbatim drive path.
    let native = |path: &Path| PathBuf::from(osd_core::artifact_file::native_path(path));
    Some((native(&node), native(&bridge), native(&codex), native(&worker)))
}

fn root(env: &osd_core::Env) -> PathBuf {
    env.data_dir().join(OWNER)
}

fn enabled(path: &Path) -> bool {
    fs::symlink_metadata(path.join("enabled"))
        .map(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
        .unwrap_or(false)
}

fn status(env: &osd_core::Env) -> ReviewStatus {
    ReviewStatus {
        enabled: enabled(&root(env)),
        available: paths(env).is_some(),
        runtime: "cli-codex",
        adapter_id: "codex-acp",
        account_id: "default",
    }
}

#[tauri::command]
pub fn routing_review_status(app: AppHandle) -> ReviewStatus {
    status(&crate::env_of(&app))
}

#[tauri::command]
pub fn routing_review_set_enabled(app: AppHandle, enabled: bool) -> Result<ReviewStatus, String> {
    let env = crate::env_of(&app);
    let root = root(&env);
    let marker = root.join("enabled");
    if enabled {
        if paths(&env).is_none() {
            return Err("The supported Codex review bridge is unavailable on this desktop.".into());
        }
        fs::create_dir_all(&root).map_err(|_| "Could not prepare the desktop review profile.")?;
        File::options().write(true).create_new(true).open(&marker).or_else(|error| {
            if error.kind() == std::io::ErrorKind::AlreadyExists && self::enabled(&root) {
                File::open(&marker)
            } else {
                Err(error)
            }
        }).map_err(|_| "Could not enable the desktop review profile.")?;
    } else if self::enabled(&root) {
        fs::remove_file(&marker).map_err(|_| "Could not disable the desktop review profile.")?;
    }
    Ok(status(&env))
}

fn stop_child(child: &mut Child) {
    drop(child.stdin.take());
    let limit = Instant::now() + Duration::from_secs(8);
    while Instant::now() < limit {
        if child.try_wait().ok().flatten().is_some() {
            return;
        }
        thread::sleep(Duration::from_millis(80));
    }
    let _ = child.kill();
    let _ = child.wait();
}

pub fn start(env: osd_core::Env) -> std::io::Result<thread::JoinHandle<()>> {
    STOP.store(false, Ordering::Release);
    thread::Builder::new().name(OWNER.into()).spawn(move || {
        let mut live: Option<Child> = None;
        let root = root(&env);
        let mut last_health = String::new();
        let mut report = |health: String| {
            if last_health != health {
                osd_core::debug_log::append(&env, &format!("Review worker: {health}"));
                last_health = health;
            }
        };
        while !STOP.load(Ordering::Acquire) {
            thread::sleep(Duration::from_secs(2));
            if STOP.load(Ordering::Acquire) { break; }
            let configured = enabled(&root);
            let Some(python) = std::env::var_os("KOSMOX_PYTHON").map(PathBuf::from)
                .filter(|path| path.is_absolute() && path.is_file()) else {
                    if configured { report("Core interpreter unavailable".into()); }
                    continue;
                };
            let Some((node, bridge, codex, worker)) = paths(&env) else {
                if configured { report("Codex, Node, or packaged review resources unavailable".into()); }
                continue;
            };
            if live.as_mut().is_some_and(|child| child.try_wait().ok().flatten().is_some()) {
                live.take();
            }
            if live.is_none() && configured {
                let mut command = osd_core::runtime::quiet_command(&node);
                command.arg(worker).env("PATH", osd_core::runtime::enriched_path())
                    .stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null());
                for (key, value) in osd_core::runtime::sidecar_proxy_env(&env) {
                    command.env(key, value);
                }
                match command.spawn() {
                    Ok(child) => { live = Some(child); }
                    Err(error) => {
                        report(format!("could not launch Node ({:?})", error.kind()));
                        continue;
                    }
                }
            }
            if let Some(child) = live.as_mut() {
                let scopes = if configured { osd_core::project::routing_work_scopes(&env) } else { Vec::new() };
                report(format!("{} project Work scope(s), enabled={configured}", scopes.len()));
                let message = json!({
                    "enabled": configured,
                    "python": osd_core::artifact_file::native_path(&python),
                    "profile": osd_core::artifact_file::native_path(&root.join("codex")),
                    "codex": codex,
                    "bridge": bridge,
                    "scopes": scopes,
                });
                if child.stdin.as_mut().is_some_and(|input| writeln!(input, "{message}").is_err()) {
                    stop_child(child);
                    live.take();
                }
            }
        }
        if let Some(mut child) = live {
            stop_child(&mut child);
        }
    })
}

#[derive(Default)]
pub struct RoutingHost(std::sync::Mutex<Option<thread::JoinHandle<()>>>);

impl RoutingHost {
    pub fn setup(&self, env: osd_core::Env) {
        if let Ok(mut worker) = self.0.lock() {
            *worker = start(env).ok();
        }
    }

    pub fn shutdown(&self) {
        STOP.store(true, Ordering::Release);
        if let Ok(mut worker) = self.0.lock() {
            if let Some(worker) = worker.take() {
                let _ = worker.join();
            }
        }
    }
}
