//! Project-bound research step reads and writes for the native and web workbenches.
use super::research_service::{Error, Response, Scope};
use crate::env::Env;
use serde::Deserialize;
use serde_json::{json, Map, Value};

pub fn list(env: &Env, project: &str, work: &str, cursor: Option<&str>) -> Response {
    let scope = Scope::open(env, project, work)?;
    let mut args = json!({"work_id":work,"limit":40});
    if let Some(cursor) = cursor { args["cursor"] = json!(cursor); }
    scope.step_request("step.list", args, "local-user")
}

pub fn read(env: &Env, project: &str, work: &str, id: &str, revision: Option<u64>, checks_before: Option<u64>) -> Response {
    require_id(id)?;
    let scope = Scope::open(env, project, work)?;
    let mut args = json!({"work_id":work,"step_id":id});
    if let Some(revision) = revision { args["revision"] = json!(revision); }
    if let Some(before) = checks_before { args["checks_before"] = json!(before); }
    scope.step_request("step.read", args, "local-user")
}

pub fn change_source(env: &Env, project: &str, work: &str, id: &str, index: Option<usize>) -> Response {
    let scope = Scope::open(env, project, work)?;
    let (data, step) = crate::kosmox_project::read_change(&scope,work,id,index).map_err(|_|Error::unavailable())?;
    if let Some(step) = step {
        return read(env,project,work,step["step_id"].as_str().ok_or_else(Error::unavailable)?,step["revision"].as_u64(),None);
    }
    Ok(data)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ComposerAdoption {
    expression: String,
    runtime: String,
    native_session: String,
}

pub fn adopt_change(env: &Env, project: &str, work: &str, id: &str, request: &str, actor: &str, composer: Option<ComposerAdoption>) -> Response {
    require_id(id)?;
    let scope = Scope::open(env, project, work)?;
    let mut args = json!({"work_id": work, "change_id": id, "request_id": request});
    if let Some(message) = composer {
        args["expression"] = message.expression.into();
        args["runtime"] = message.runtime.into();
        args["native_session"] = message.native_session.into();
    }
    scope.step_request("evolution.adopt", args, actor)
}

fn require_id(id: &str) -> Result<(), Error> {
    if id.len() != 32 || !id.bytes().all(|b| matches!(b,b'a'..=b'f'|b'0'..=b'9')) {
        return Err(Error::unavailable());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Agreement {
    objective: String,
    requirements: Option<String>,
    completion_standard: Option<String>,
    reference_basis: Option<String>,
    check_method: Option<String>,
}
impl Agreement {
    fn fields(self) -> Value {
        let mut data = Map::new();
        data.insert("objective".into(), self.objective.into());
        for (name, value) in [("requirements",self.requirements),("completion_standard",self.completion_standard),
                              ("reference_basis",self.reference_basis),("check_method",self.check_method)] {
            if let Some(value) = value { data.insert(name.into(),value.into()); }
        }
        Value::Object(data)
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum Change {
    Begin { title: String, agreement: Agreement, request_id: String },
    Revise { expected_revision: u64, agreement: Agreement, reason: String, request_id: String },
    Check { agreement_revision: u64, observed: String, verdict: String, run_id: Option<String>,
            limitations: Option<String>, request_id: String },
    End { expected_revision: u64, status: String, outcome: String, request_id: String },
}

pub fn write(env: &Env, project: &str, work: &str, id: Option<&str>, change: Change, actor: &str) -> Response {
    if let Some(id) = id { require_id(id)?; }
    let (op, mut args) = match change {
        Change::Begin { title, agreement, request_id } if id.is_none() =>
            ("step.begin", json!({"title":title,"agreement":agreement.fields(),"request_id":request_id})),
        Change::Revise { expected_revision,agreement,reason,request_id } if id.is_some() =>
            ("step.revise",json!({"expected_revision":expected_revision, "agreement":agreement.fields(),"reason":reason,"request_id":request_id})),
        Change::Check { agreement_revision,observed,verdict,run_id,limitations,request_id } if id.is_some() => {
            let mut a=json!({"agreement_revision":agreement_revision,"observed":observed,"verdict":verdict,"request_id":request_id});
            if let Some(run) = run_id { require_id(&run)?; a["run_id"]=json!(run); }
            if let Some(text) = limitations { a["limitations"]=json!(text); }
            ("step.check",a)
        }
        Change::End { expected_revision,status,outcome,request_id } if id.is_some() =>
            ("step.end",json!({"expected_revision":expected_revision,"status":status,"outcome":outcome,"request_id":request_id})),
        _ => return Err(Error::invalid()),
    };
    args["work_id"] = json!(work);
    if let Some(id) = id { args["step_id"] = json!(id); }
    Scope::open(env,project,work)?.step_request(op,args,actor)
}
