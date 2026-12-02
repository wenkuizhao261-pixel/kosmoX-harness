use osd_core::{env::Env, project};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};

struct Fixture {
    root: PathBuf,
    env: Env,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "kosmox-native-{}",
            osd_core::runtime::random_hex(8)
        ));
        fs::create_dir_all(&root).unwrap();
        let env = Env::new(
            root.join("app"),
            root.join("resources"),
            Some(root.join("documents")),
            "test".into(),
        );
        Self { root, env }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
fn read(root: &Path, name: &str) -> Value {
    serde_json::from_slice(&fs::read(root.join(name)).unwrap()).unwrap()
}

#[test]
#[ignore = "requires KOSMOX_PYTHON pointing to an installed Core with work.state"]
fn work_state_opens_pinned_evidence_and_accepts_only_the_reviewed_revision() {
    use project::work_state::{accept, evidence, read as state, Acceptance};
    use serde_json::json;
    let python = std::env::var_os("KOSMOX_PYTHON").unwrap();
    let fixture = Fixture::new();
    let p = project::create_project(&fixture.env,"Working copy").unwrap();
    let program = r#"import sys
from pathlib import Path
from kosmox import service
repo=Path(sys.argv[1]); w=service.dispatch(repo,'work.create',{'title':'Comparison'})['work_id']
def call(op,**args): return service.dispatch(repo,op,dict(work_id=w,**args))
file=repo/'observation.txt'; file.write_text('Calibrated reference',encoding='utf-8')
m=call('material.attach',path=str(file))
call('work.commit',expected_revision=0,request_id='seed',changes=[
    dict(kind='decision',id='model',text='Use model V2.',status='proposed'),
    dict(kind='action',id='verify',text='Compare both models.',status='suggested'),
    dict(kind='result',id='table',text='Calibrated reference',status='proposed',evidence=[
        dict(kind='material',material_id=m['material_id'],revision=m['revision'],locator='line 1')])])
print(w)"#;
    let seed=std::process::Command::new(&python).args(["-I","-B","-c",program,&p.path]).output().unwrap();
    assert!(seed.status.success(),"{}",String::from_utf8_lossy(&seed.stderr));
    let work=String::from_utf8(seed.stdout).unwrap(); let work=work.trim();
    let env=&fixture.env;
    let request=|kind,id,rev,key|json!({"kind":kind,"itemId":id,"expectedRevision":rev,"requestId":key});
    let accept_at=|kind,id,rev,key,actor|accept(env,&p.id,work,serde_json::from_value(request(kind,id,rev,key)).unwrap(),actor);
    assert!(state(env,&p.id,work,Some(0)).unwrap()["items"].as_array().unwrap().is_empty());
    assert_eq!(evidence(env,&p.id,work,1,"result","table",0).unwrap()["text"],"Calibrated reference");
    assert!(evidence(env,&p.id,work,1,"decision","model",0).is_err());
    let mut forged=request("decision","model",1,"fake");
    forged["actor"]=json!("local-user");
    assert!(serde_json::from_value::<Acceptance>(forged).is_err());
    assert!(accept_at("decision","model",1,"fake","harness:codex").is_err());
    assert!(accept_at("decision","model",1,"accept-model","account:eva").is_ok());
    assert!(accept_at("action","verify",1,"stale","account:eva").is_err());
    assert!(accept_at("decision","model",1,"accept-model","account:eva").is_ok());
    assert!(accept_at("action","verify",2,"accept-next","local-user").is_ok());
    assert!(accept_at("result","table",3,"accept-result","local-user").is_ok());
    assert_eq!(state(env,&p.id,work,None).unwrap()["revision"],4);
    assert_eq!(state(env,&p.id,work,Some(1)).unwrap()["revision"],1);
}

#[test]
fn recent_pages_continue_across_project_boundaries_and_rebuild_identically() {
    let f=Fixture::new();
    for title in ["Instrument A","Instrument B"] {
        let host=project::create_project(&f.env,title).unwrap();
        let root=Path::new(&host.path);
        let project_id=read(root,".kosmox/project.json")["project_id"].clone();
        for n in 0..54u8{
            let id=format!("{n:032x}");
            let work=root.join(".kosmox/works").join(&id);
            fs::create_dir(&work).unwrap();
            fs::write(work.join("work.json"),serde_json::json!({"schema":"kosmox.work/1","project_id":project_id,
                "work_id":id,"title":format!("Scan {n}"),"created_at":format!("2026-10-12T12:00:{n:02}Z")} ).to_string()).unwrap();
            if n==53 && title=="Instrument A" {
                let revision=work.join("research/revisions/2");
                fs::create_dir_all(&revision).unwrap();
                fs::write(revision.join("record.json"),serde_json::json!({"project_id":project_id,"work_id":id,"work_revision":2,
                    "updated_at":"2026-10-13T12:00:00Z","title":"Renamed work","status":"active","focus":""}).to_string()).unwrap();
                let note_id="a".repeat(32);
                let note=work.join("research/notes").join(&note_id);
                fs::create_dir_all(&note).unwrap();
                fs::write(note.join("record.json"),serde_json::json!({"project_id":project_id,"work_id":id,"note_id":note_id,"created_at":"2026-10-14T12:00:00Z","text":"New evidence"}).to_string()).unwrap();
            }
        }
    }
    let first=project::recent_works(&f.env,None,37).unwrap();
    assert!(first["unavailableOrPartial"].as_array().unwrap().is_empty());
    assert_eq!(first["entries"][0]["workTitle"],"Renamed work");
    assert_eq!(first["entries"][0]["source"]["kind"],"note");
    let mut ids=std::collections::HashSet::new();
    let mut page=first.clone();let mut prior=String::new();
    loop {
        for item in page["entries"].as_array().unwrap(){
            let at=item["at"].as_str().unwrap();
            assert!(prior.is_empty() || prior.as_str()>=at);
            prior=at.to_owned();
            assert!(ids.insert(format!("{}:{}",item["hostProjectId"],item["workId"])));
        }
        let Some(cursor)=page["nextCursor"].as_str()else{break};
        page=project::recent_works(&f.env,Some(cursor),37).unwrap();
    }
    assert_eq!(ids.len(),108);
    fs::remove_file(f.env.data_dir().join("research-index/records-v1.sqlite")).unwrap();
    assert_eq!(project::recent_works(&f.env,None,37).unwrap(),first);
    assert!(project::recent_works(&f.env,Some("invalid"),37).is_err());
}
#[test]
fn create_copy_and_reopen_preserve_research_references() {
    let f = Fixture::new();
    let host = project::create_project(&f.env, "Spectra").unwrap();
    let dir = Path::new(&host.path);
    let manifest = read(dir, ".kosmox/project.json");
    let original = read(dir, ".openscience/kosmox.json");
    assert_eq!(original["ai4s_project_id"], host.id);
    assert_eq!(original["copy_id"], original["host_copy_id"]);
    assert_eq!(manifest["project_id"], original["project_id"]);
    for guide in ["STANDARD.md", "SKILL.md"] {
        let raw = fs::read(dir.join(".kosmox/guides").join(guide)).unwrap();
        assert_eq!(
            manifest["guides"][guide],
            format!("{:x}", Sha256::digest(raw))
        );
    }
    assert_eq!(
        project::initialize_research(&f.env, &host.id).unwrap(),
        original
    );
    let ext = f.root.join("original-archive");
    project_copy_fixture(dir, &ext);
    let old_run = ".kosmox/works/original/runs/run/final/receipt.json";
    fs::create_dir_all(ext.join(old_run).parent().unwrap()).unwrap();
    fs::write(
        ext.join(old_run),
        serde_json::to_vec(&serde_json::json!({"copy_id":manifest["copy_id"]})).unwrap(),
    )
    .unwrap();
    fs::write(ext.join("KOSMOX.md"), "Researcher's original notes").unwrap();
    let copied = project::import_project(
        &f.env,
        ext.to_string_lossy().into_owned(),
        Some("copy".into()),
    )
    .unwrap();
    let copy = Path::new(&copied.path);
    assert_ne!(copied.id, host.id);
    let copied_manifest = read(copy, ".kosmox/project.json");
    assert_eq!(copied_manifest["project_id"], manifest["project_id"]);
    assert_eq!(read(copy, old_run)["copy_id"], manifest["copy_id"]);
    assert_eq!(read(&ext, ".kosmox/project.json"), manifest);
    let bridge = read(copy, ".openscience/kosmox.json");
    assert_eq!(bridge["ai4s_project_id"], copied.id);
    assert_ne!(original["host_copy_id"], bridge["host_copy_id"]);
    assert_eq!(bridge["copy_id"], copied_manifest["copy_id"]);
    assert_eq!(bridge["source_copy_id"], manifest["copy_id"]);
    assert_ne!(copied_manifest["copy_id"], manifest["copy_id"]);
    assert_eq!(
        project::initialize_research(&f.env, &copied.id).unwrap(),
        bridge
    );
    assert_eq!(
        fs::read_to_string(copy.join("KOSMOX.md")).unwrap(),
        "Researcher's original notes"
    );
    assert!(!ext.join(".openscience/kosmox.json").exists());
}
fn project_copy_fixture(src: &Path, dst: &Path) {
    for dir in [".kosmox/guides", ".kosmox/works", ".kosmox/inputs"] {
        fs::create_dir_all(dst.join(dir)).unwrap();
    }
    for file in [
        ".kosmox/project.json",
        ".kosmox/guides/STANDARD.md",
        ".kosmox/guides/SKILL.md",
    ] {
        fs::copy(src.join(file), dst.join(file)).unwrap();
    }
}
#[test]
fn in_place_import_pins_guides_and_keeps_research_private_without_touching_source() {
    let f = Fixture::new();
    let source = f.root.join("public-study");
    fs::create_dir(&source).unwrap();
    fs::write(source.join("AGENTS.md"), "lab conventions").unwrap();
    let imported = project::import_project(&f.env, source.to_string_lossy().into_owned(), Some("in-place".into())).unwrap();
    let again = project::import_project(&f.env, source.to_string_lossy().into_owned(), Some("in-place".into())).unwrap();
    assert_eq!(again.id, imported.id);
    let bridge = project::initialize_research(&f.env, &imported.id).unwrap();
    let canonical = osd_core::artifact_file::native_path(&source.canonicalize().unwrap());
    #[cfg(windows)]
    let canonical = canonical.to_ascii_lowercase();
    let key = format!("{:x}", Sha256::digest(canonical.as_bytes()));
    let index = f.root.join("app/runtime/kosmox-in-place");
    let filename = format!("{key}.json");
    let binding = read(&index, &filename);
    assert_eq!(binding["record_store"], "host");
    assert_eq!(binding["project_id"], bridge["project_id"]);
    assert_eq!(binding["workspace_key"], key);
    assert_eq!(project::project_research(&f.env, &imported.id).unwrap()["availability"], "available");
    let records = index.join("records").join(key);
    let manifest = read(&records, ".kosmox/project.json");
    fs::write(records.join(".kosmox/guides/STANDARD.md"), "unregistered edit").unwrap();
    assert!(project::initialize_research(&f.env, &imported.id).unwrap_err().contains("digest"));
    project::delete_project(&f.env, &imported.id).unwrap();
    assert!(!index.join(filename).exists());
    assert_eq!(read(&records, ".kosmox/project.json"), manifest);
    assert_eq!(fs::read_to_string(source.join("AGENTS.md")).unwrap(), "lab conventions");
    assert!(!source.join(".kosmox").exists());
    assert!(!source.join("KOSMOX.md").exists());
}

#[test]
fn existing_external_records_are_adopted_in_place_and_managed_scaffolds_are_retired_selectively() {
    let f = Fixture::new();
    let old = project::create_project(&f.env, "old-style").unwrap();
    let olddir = Path::new(&old.path);
    for file in ["KNOWLEDGE.md", "README.md", "notes", "knowledge"] { assert!(!olddir.join(file).exists()); }
    assert!(fs::read_to_string(olddir.join("AGENTS.md")).unwrap().contains("KosmoX"));
    fs::write(olddir.join("AGENTS.md"), "edited project rules").unwrap();
    fs::create_dir(olddir.join("knowledge")).unwrap();
    fs::write(olddir.join("knowledge/system.md"), "our own research").unwrap();
    fs::write(olddir.join("KNOWLEDGE.md"), "# Knowledge Index\r\n\r\n- `knowledge/system.md`: `evolve-agent` model, duties, workspace, and memory structure.\r\n- `knowledge/current-state.md`: current goal, stage, and task status.\r\n").unwrap();
    project::initialize_research(&f.env, &old.id).unwrap();
    assert_eq!(fs::read_to_string(olddir.join("AGENTS.md")).unwrap(),"edited project rules");
    assert_eq!(fs::read_to_string(olddir.join("knowledge/system.md")).unwrap(),"our own research");
    assert!(!olddir.join("KNOWLEDGE.md").exists());
    let ext = f.root.join("original");
    project_copy_fixture(olddir,&ext);
    let manifest = read(&ext, ".kosmox/project.json");
    let imported = project::import_project(&f.env,ext.to_string_lossy().into_owned(),Some("in-place".into())).unwrap();
    assert_eq!(project::initialize_research(&f.env,&imported.id).unwrap()["project_id"],manifest["project_id"]);
    assert_eq!(read(&ext,".kosmox/project.json"), manifest);
    assert!(!ext.join("KOSMOX.md").exists());
}
#[test]
fn a_detached_project_retains_its_kosmox_identity_on_readoption() {
    let f = Fixture::new();
    let host = project::create_project(&f.env, "Reattach").unwrap();
    let root = Path::new(&host.path);
    let old = read(root, ".kosmox/project.json");
    project::delete_project(&f.env, &host.id).unwrap();
    let new_host = project::import_project(&f.env, host.path, None).unwrap();
    assert_ne!(new_host.id, host.id);
    assert_eq!(read(Path::new(&new_host.path), ".kosmox/project.json"), old);
}

#[test]
fn local_core_can_create_and_reopen_work_when_supplied() {
    let Some(python) = std::env::var_os("KOSMOX_TEST_PYTHON") else {
        return;
    };
    let f = Fixture::new();
    let host = project::create_project(&f.env, "Scientific work").unwrap();
    let expected = read(Path::new(&host.path), ".openscience/kosmox.json");
    let root = std::env::var_os("KOSMOX_TEST_CORE")
        .expect("Set KOSMOX_TEST_CORE to the local-core source directory");
    let command = |args: &[&str]| {
        let output = std::process::Command::new(&python)
            .args(["-B", "-m", "kosmox"])
            .args(args)
            .env("PYTHONPATH", &root)
            .env("PYTHONUTF8", "1")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice::<Value>(&output.stdout).unwrap()
    };
    let guide = command(&["guide", &host.path]);
    assert_eq!(guide["project_id"], expected["project_id"]);
    assert!(!guide["skill"].as_str().unwrap().is_empty());
    let work = command(&["work", &host.path, "Check the upper channel"]);
    let reopened = command(&["show", &host.path, work["work_id"].as_str().unwrap()]);
    assert_eq!(reopened["project_id"], expected["project_id"]);
    assert_eq!(reopened["work_id"], work["work_id"]);
    assert_eq!(reopened["runs"], serde_json::json!([]));
}
