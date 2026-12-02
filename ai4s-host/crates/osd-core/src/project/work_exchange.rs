//! Local, authenticated-by-scope CLI application service for capability adoption and offline exchange.
use super::research_service::Scope;
use crate::{env::Env, runtime};
use serde_json::{json, Value};
use std::{io::Write, path::PathBuf, process::Stdio};

pub fn call(
    env: &Env,
    project: &str,
    work: &str,
    action: &str,
    mut args: Value,
) -> Result<Value, String> {
    let scope = Scope::open(env, project, work).map_err(|e| e.message.to_owned())?;
    let object = args.as_object_mut().ok_or("Expected an argument object.")?;
    if action == "receive" || action == "adopt" {
        let from = object
            .remove("from")
            .ok_or("Provide the source project and Work identifiers.")?;
        let source_project = from["projectId"]
            .as_str()
            .ok_or("Invalid source project.")?;
        let source_work = from["workId"].as_str().ok_or("Invalid source Work.")?;
        let source =
            Scope::open(env, source_project, source_work).map_err(|e| e.message.to_owned())?;
        object.insert(
            "from".into(),
            json!({"records":source.records,"workId":source_work,
            "projectId":source.project_id,"copyId":source.copy_id}),
        );
    } else if object.contains_key("from") {
        return Err("Unexpected source scope.".into());
    }
    let specialists = if action == "resources" {
        crate::specialists::list(env)?
            .into_iter()
            .map(|s| json!({"id":s.id,"kind":"specialist","description":s.description}))
            .collect::<Vec<_>>()
    } else {
        vec![]
    };
    let python = std::env::var_os("KOSMOX_PYTHON")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_file())
        .ok_or("Set KOSMOX_PYTHON to the installed KosmoX Python interpreter.")?;
    let mut child = runtime::quiet_command(&python)
        .args(["-I", "-B", "-c", include_str!("work_exchange.py")])
        .current_dir(&scope.records)
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let compute = if action == "resources" {
        Some(
            runtime::base_workspace_dir(env)?
                .join(".openscience")
                .join("compute.json"),
        )
    } else {
        None
    };
    let message = json!({"records":scope.records,"workspace":scope.workspace,"projectId":scope.project_id,"copyId":scope.copy_id,"computeFile":compute,
        "workId":work,"skillDir":env.resource("skills-kosmox"),"specialists":specialists,"action":action,"args":args});
    writeln!(
        child.stdin.take().ok_or("No scientific service input.")?,
        "{message}"
    )
    .map_err(|e| e.to_string())?;
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let reply: Value = serde_json::from_slice(&out.stdout)
        .map_err(|_| "Local Work exchange service unavailable.")?;
    if reply.get("error").is_some() {
        return Err(reply["error"]
            .as_str()
            .unwrap_or("Work exchange failed.")
            .into());
    }
    if !out.status.success() {
        return Err("Work exchange failed.".into());
    }
    Ok(reply["result"].clone())
}
