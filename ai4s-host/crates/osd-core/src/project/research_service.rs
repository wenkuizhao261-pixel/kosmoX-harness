//! Shared process bridge for project-scoped scientific operations.
use crate::{env::Env, kosmox_project, runtime};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    path::PathBuf,
    process::Stdio,
    thread,
    time::{Duration, Instant},
};
#[derive(Debug, Serialize)]
pub struct Error {
    pub code: &'static str,
    pub message: &'static str,
}
impl Error {
    pub fn invalid() -> Self {
        Self { code: "invalid_arguments", message: "Invalid research request." }
    }
    pub(super) fn unavailable() -> Self {
        Self { code: "reference_unavailable", message: "The requested research record is unavailable." }
    }
    fn service() -> Self {
        Self { code: "service_unavailable", message: "The KosmoX scientific service is unavailable." }
    }
    pub(super) fn invalid_input() -> Self {
        Self { code: "invalid_input", message: "The spectrum archive is incomplete or incompatible with the port reader." }
    }
    fn python(code: &str, step: bool) -> Self {
        if step {
            match code {
                "INVALID_INPUT" | "INVALID_ARGUMENT" | "INVALID_REQUEST" => return Self::invalid(),
                "INTEGRITY" => return Self { code: "source_changed", message: "The research step record could not be verified." },
                "CONFLICT" => return Self { code: "request_conflict", message: "The research step has changed or this request was used for another change. Review the current step." },
                _ => (),
            }
        }
        match code {
            "NOT_FOUND" | "reference_unavailable" => Self::unavailable(),
            "INVALID_INPUT" | "INVALID_ARGUMENT" | "INVALID_REQUEST" => Self::invalid_input(),
            "INTEGRITY" => Self { code: "source_changed", message: "The pinned input could not be verified." },
            "CONFLICT" | "revision_conflict" | "idempotency_conflict" | "request_conflict" | "step_closed" => Self { code: "request_conflict", message: "This request is already bound to another operation." },
            "RUN_FAILED" => Self { code: "run_failed", message: "The selected spectrum operation failed. Review the Run in its Work." },
            "invalid_arguments" => Self::invalid(),
            "capture_failed" | "capture_limit" | "capture_incomplete" => Self { code: "capture_failed", message: "The workspace snapshot could not be saved. Check the workspace and retry." },
            _ => Self::service(),
        }
    }
    pub fn http_status(&self) -> u16 {
        match self.code {
            "reference_unavailable" => 404,
            "request_conflict" | "source_changed" => 409,
            "service_unavailable" => 503,
            "execution_unknown" => 504,
            _ => 400,
        }
    }
}
pub(super) type Response = Result<Value, Error>;

pub struct Scope {
    pub workspace: PathBuf,
    pub records: PathBuf,
    pub project_id: String,
    pub copy_id: String,
}

impl Scope {
    pub fn open_project(env: &Env, project: &str) -> Result<Self, Error> {
        let (stub, workspace, records) = super::research_paths(env, project).map_err(|_| Error::unavailable())?;
        let (project_id, copy_id) = kosmox_project::registered_scope(&stub, &records, project)
            .map_err(|_| Error::unavailable())?;
        Ok(Self { workspace, records, project_id, copy_id })
    }
    pub fn bind_step_session(&self, work: &str, runtime: &str, native: &str, connection: &str) -> Result<(), Error> {
        self.invoke("session.bind", json!({"work_id":work,"runtime":runtime,"native_id":native,"connection_id":connection}), "local-user").map(|_| ())
    }

    pub fn open(env: &Env, project: &str, work: &str) -> Result<Self, Error> {
        let (stub, workspace, records) = super::research_paths(env, project).map_err(|_| Error::unavailable())?;
        let (project_id, copy_id) = kosmox_project::checked_work(&stub, &records, project, work)
            .map_err(|_| Error::unavailable())?;
        Ok(Self { workspace, records, project_id, copy_id })
    }

    pub(super) fn invoke(&self, op: &'static str, args: Value, actor: &str) -> Response {
        self.request(op, args, actor, false)
    }

    pub(super) fn step_request(&self, op: &'static str, args: Value, actor: &str) -> Response {
        self.request(op, args, actor, true)
    }

    fn request(&self, op: &'static str, args: Value, actor: &str, step: bool) -> Response {
        let python = std::env::var_os("KOSMOX_PYTHON").map(PathBuf::from)
            .filter(|p| p.is_absolute() && p.is_file()).ok_or_else(Error::service)?;
        let mut command = runtime::quiet_command(&python);
        command.args(["-I", "-B", "-m", "kosmox", "api"])
            .arg(&self.records).args(["--actor", actor]);
        if step {
            command.arg("--workspace").arg(&self.workspace);
        }
        let mut child = command
            .current_dir(&self.records)
            .env("PYTHONIOENCODING", "utf-8")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .spawn().map_err(|_| Error::service())?;
        let req = json!({"api":1, "id":1, "op":op, "args":args});
        let send = writeln!(child.stdin.take().expect("piped stdin"), "{req}");
        // Drain the pipe while the worker runs. An inspection can exceed a pipe buffer.
        const MAX: u64 = 4 * 1024 * 1024;
        let stdout = child.stdout.take().expect("piped stdout");
        let reader = thread::spawn(move || {
            let mut bytes = Vec::new();
            stdout.take(MAX + 1).read_to_end(&mut bytes).map(|_| bytes)
        });
        let start = Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) if send.is_ok() && start.elapsed() < Duration::from_secs(if matches!(op, "step.begin" | "step.end") { 120 } else { 25 }) => {
                    thread::sleep(Duration::from_millis(15));
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(Error { code: "execution_unknown", message: "The scientific service did not confirm the request. Retry with the same request ID." });
                }
            }
        };
        let output = reader.join().map_err(|_| Error::service())?.map_err(|_| Error::service())?;
        if !status?.success() || output.len() as u64 > MAX { return Err(Error::service()); }
        let reply: Value = serde_json::from_slice(&output).map_err(|_| Error::service())?;
        if reply["api"] != 1 || reply["id"] != 1 { return Err(Error::service()); }
        if reply["ok"] != true { return Err(Error::python(reply["error"]["code"].as_str().unwrap_or(""), step)); }
        reply.get("data").cloned().ok_or_else(Error::service)
    }
}
