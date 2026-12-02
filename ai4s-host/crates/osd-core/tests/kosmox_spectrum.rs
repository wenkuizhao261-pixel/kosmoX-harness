//! Exercise the public project bridge, including the same HTTP routes used by the web client.
use osd_core::{env::Env, gateway, project::{self, spectra}};
use serde_json::{json, Value};
use std::{fs, io::{Read, Write}, net::TcpStream, path::{Path, PathBuf}};

const WORK: &str = "ae2f748ee8a54837b42fe6eda135cec1";

struct Project {
    tmp: PathBuf,
    env: Env,
    root: PathBuf,
    host: String,
}
impl Project {
    fn new() -> Self {
        let tmp = std::env::temp_dir().join(format!("kx-spectrum-{}", osd_core::runtime::random_hex(8)));
        fs::create_dir(&tmp).unwrap();
        let env = Env::new(tmp.join("app"), tmp.join("resources"), Some(tmp.join("documents")), "test".into());
        let host = project::create_project(&env, "Test spectra").unwrap();
        let root = PathBuf::from(host.path);
        let manifest: Value = serde_json::from_slice(&fs::read(root.join(".kosmox/project.json")).unwrap()).unwrap();
        let work = root.join(".kosmox/works").join(WORK);
        fs::create_dir_all(work.join("runs")).unwrap();
        fs::write(work.join("work.json"), json!({"schema":"kosmox.work/1","project_id":manifest["project_id"],
            "work_id":WORK,"title":"Fixture","created_at":"2026-11-29T00:00:00Z"}).to_string()).unwrap();
        Self { tmp, env, root, host:host.id }
    }
}
impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.tmp);
    }
}

#[test]
fn spectrum_scope_rechecks_registered_copy_and_work() {
    let p = Project::new();
    assert_eq!(spectra::list(&p.env, &p.host, &"a".repeat(32)).unwrap_err().code, "reference_unavailable");
    assert_eq!(spectra::register(&p.env, &p.host, WORK, "../other-project").unwrap_err().code, "invalid_arguments");
    assert_eq!(spectra::register(&p.env, &p.host, WORK, ".kosmox").unwrap_err().code, "invalid_arguments");
    let bridge = p.root.join(".openscience/kosmox.json");
    let mut metadata: Value = serde_json::from_slice(&fs::read(&bridge).unwrap()).unwrap();
    metadata["copy_id"] = json!("d".repeat(32));
    fs::write(bridge, metadata.to_string()).unwrap();
    assert_eq!(spectra::list(&p.env, &p.host, WORK).unwrap_err().code, "reference_unavailable");
}

fn call(port:u16, method:&str, path:&str, body:Value) -> (u16, Value) {
    let mut socket = TcpStream::connect(("127.0.0.1",port)).unwrap();
    let body = if method=="GET" { String::new() } else { body.to_string() };
    write!(socket,"{method} {path} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer fixture\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
    let mut reply=String::new(); socket.read_to_string(&mut reply).unwrap();
    let (head,data)=reply.split_once("\r\n\r\n").unwrap();
    (head.split_whitespace().nth(1).unwrap().parse().unwrap(),serde_json::from_str(data).unwrap())
}

#[test]
#[ignore = "needs KOSMOX_PYTHON with research steps"]
fn step_gateway_retains_original_agreement_after_revision() {
    let p = Project::new();
    fs::write(p.root.join("sample.csv"), "sample,value\nA,0.03\n").unwrap();
    let state = gateway::GatewayState::default();
    let mut settings = gateway::read_persisted(&p.env);
    settings.lan = false;
    settings.token = "fixture".into();
    settings.mode = "full".into();
    let port = gateway::start_at(&p.env, &state, &settings, Some(0)).unwrap();
    let route = format!("/v1/projects/{}/works/{WORK}/steps", p.host);
    let begin = json!({"request_id":"start-one","title":"Fit windows",
        "agreement":{"objective":"Compare peak positions","completion_standard":"Difference below 5%"}});
    let mut forged = begin.clone();
    forged["workspace_root"] = json!(p.tmp);
    assert_eq!(call(port, "POST", &route, forged).0, 400);
    assert_eq!(call(port, "GET", &route.replace(WORK,&"b".repeat(32)), Value::Null).0, 404);
    let (code, started) = call(port, "POST", &route, begin.clone());
    assert_eq!(code, 200, "{started}");
    assert_eq!(call(port, "POST", &route, begin).1, started);
    let step = format!("{route}/{}", started["step_id"].as_str().unwrap());
    assert_eq!(call(port,"GET",&route, Value::Null).1["steps"][0]["step_id"], started["step_id"]);
    let check = json!({"request_id":"check-one","agreement_revision":1,"observed":"Difference 3%","verdict":"passed"});
    assert_eq!(call(port,"POST",&format!("{step}/check"),check).0,200);
    let revise = json!({"request_id":"update-one","expected_revision":1,"reason":"Refine agreement",
        "agreement":{"objective":"Compare peak positions","completion_standard":"Difference below 1%"}});
    let (code, updated) = call(port,"POST",&format!("{step}/revise"),revise.clone());
    assert_eq!(code,200,"{updated}");
    let mut stale = revise.clone();
    stale["request_id"] = json!("stale-update");
    assert_eq!(call(port,"POST",&format!("{step}/revise"),stale).0,409);
    let (code, old) = call(port,"GET",&format!("{step}?revision=1"),Value::Null);
    assert_eq!(code,200,"{old}");
    assert_eq!(old["agreement"]["completion_standard"],"Difference below 5%");
    assert_eq!(old["checks"][0]["agreement_revision"],1);
    assert_eq!(old["checks"][0]["observed"],"Difference 3%");
    let (code, early) = call(port,"GET",&format!("{step}?revision=1&checksBefore=1"),Value::Null);
    assert_eq!(code,200,"{early}");
    assert!(early["checks"].as_array().unwrap().is_empty());
    assert_eq!(early["agreement"], old["agreement"]);
    assert_eq!(call(port,"GET",&format!("{step}?checksBefore=bad"),Value::Null).0,400);
    let end = json!({"request_id":"close-one","expected_revision":2,"status":"completed","outcome":"Original check retained"});
    let (code,closed) = call(port,"POST",&format!("{step}/end"),end);
    assert_eq!(code,200,"{closed}");
    let current = call(port,"GET",&step,Value::Null).1;
    assert_eq!(current["status"],"completed");
    assert!(!current["before"].is_null() && !current["after"].is_null());
    gateway::stop(&p.env,&state);
    settings.mode="read-only".into();
    let port = gateway::start_at(&p.env,&state,&settings,Some(0)).unwrap();
    assert_eq!(call(port,"GET",&step,Value::Null).0,200);
    assert_eq!(call(port,"POST",&route,json!({})).0,403);
    gateway::stop(&p.env,&state);
}

#[test]
#[ignore = "needs KOSMOX_PYTHON with the bundled wheel and KOSMOX_TEST_SPECTRUM fixture directory"]
fn owned_job_survives_call_return_and_binds_the_agreement() {
    let archive=PathBuf::from(std::env::var_os("KOSMOX_TEST_SPECTRUM").unwrap());
    let p=Project::new();
    let folder=p.root.join("inputs");
    fs::create_dir(&folder).unwrap();
    for file in ["arrays.npz","material.npz","request.json","result.json"] {fs::copy(archive.join(file),folder.join(file)).unwrap();}
    let input=spectra::register(&p.env,&p.host,WORK,"inputs").unwrap();
    let change:project::steps::Change=serde_json::from_value(json!({"action":"begin","request_id":"start","title":"Compare","agreement":{"objective":"Observe"}})).unwrap();
    let step=project::steps::write(&p.env,&p.host,WORK,None,change,"local-user").unwrap();
    let args=json!({"step_id":step["step_id"],"agreement_revision":1,"artifact_id":input["artifact_id"],"revision":input["revision"],"harmonic":1,"request_id":"job-1"});
    let call=|action:&str,value:Value|project::owned_jobs::call(&p.env,&p.host,WORK,action,value).unwrap();
    let job=call("submit",args.clone());
    let deadline=std::time::Instant::now()+std::time::Duration::from_secs(30);
    loop {
        let report=call("read",json!({"job_id":job["job_id"]}));
        if report["status"]=="succeeded" {
            assert_eq!(report["run"]["agreement_ref"]["step_id"],step["step_id"]);
            assert_eq!(report["run"]["agreement_ref"]["revision"],1);
            break;
        }
        assert!(std::time::Instant::now()<deadline,"{report}");
        std::thread::sleep(std::time::Duration::from_millis(60));
    }
    project::owned_jobs::shutdown();
    assert_eq!(call("submit",args)["job_id"],job["job_id"]);
    project::owned_jobs::shutdown();
}

#[test]
#[ignore = "needs KOSMOX_PYTHON with the bundled wheel and KOSMOX_TEST_SPECTRUM fixture directory"]
fn spectrum_gateway_register_inspect_run_retry_and_read_only() {
    assert!(std::env::var_os("KOSMOX_PYTHON").is_some());
    let archive = PathBuf::from(std::env::var_os("KOSMOX_TEST_SPECTRUM").expect("real uniform_tensor fixture"));
    let p = Project::new();
    let folder=p.root.join("inputs");
    fs::create_dir(&folder).unwrap();
    for file in ["arrays.npz","material.npz","request.json","result.json"] {
        fs::copy(archive.join(file),folder.join(file)).unwrap();
    }
    let state=gateway::GatewayState::default();
    let mut settings=gateway::read_persisted(&p.env);
    settings.lan=false; settings.token="fixture".into(); settings.mode="full".into();
    let port=gateway::start_at(&p.env,&state,&settings,Some(0)).unwrap();
    let route=format!("/v1/projects/{}/works/{WORK}/spectra",p.host);
    let (s, registered)=call(port,"POST",&route,json!({"path":"inputs"}));
    assert_eq!(s,200,"{registered}");
    let id=registered["artifact_id"].as_str().unwrap();
    let rev=registered["revision"].as_str().unwrap();
    let input=format!("{route}/{id}/{rev}");
    let (s,listed)=call(port,"GET",&route,Value::Null);
    assert_eq!(s,200,"{listed}");
    assert_eq!(listed["inputs"][0], registered);
    let (s,inspected)=call(port,"GET",&input,Value::Null);
    assert_eq!(s,200,"{inspected}");
    assert!(inspected.get("source_directory").is_none());
    let row=inspected["rows"].as_array().unwrap().iter().find(|r|r["harmonic"]==1).unwrap();
    assert!(row["frequency"].is_number() && row["upper_TM"].is_number());
    assert_eq!(fs::read_dir(p.root.join(".kosmox/works").join(WORK).join("runs")).unwrap().count(),0);
    let runs=format!("{input}/runs");
    let mut sel=json!({"harmonic":1,"polarization":"all","requestId":"ui-pinned-selection"});
    let (s,receipt)=call(port,"POST",&runs,sel.clone());
    assert_eq!(s,200,"{receipt}");
    assert_eq!(receipt["input"]["revision"],rev);
    assert!((receipt["result"]["directionality"].as_f64().unwrap()+0.0396767529953359).abs()<1e-12);
    assert_eq!(call(port,"POST",&runs,sel.clone()).1, receipt);
    sel["harmonic"]=json!(0);
    assert_eq!(call(port,"POST",&runs,sel).0,409);
    assert_eq!(call(port,"GET",&input.replace(WORK,&"a".repeat(32)),Value::Null).0,404);
    assert_eq!(call(port,"POST",&route,json!({"path": Path::new(&archive)})).0,400);
    gateway::stop(&p.env,&state);
    settings.mode="read-only".into();
    let port=gateway::start_at(&p.env,&state,&settings,Some(0)).unwrap();
    assert_eq!(call(port,"GET",&input,Value::Null).0,200);
    assert_eq!(call(port,"POST",&runs,json!({})).0,403);
    gateway::stop(&p.env,&state);
}
