use osd_core::{
    env::Env,
    project::{self, canvas_store::CanvasStore},
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

const WORK: &str = "ab200000000000000000000000000010";
const PAGE: &str = "page-1";
struct Project {
    temp: PathBuf,
    env: Env,
    root: PathBuf,
    host: String,
}
fn environment(root: &Path) -> Env {
    Env::new(
        root.join("state"),
        root.join("resources"),
        Some(root.join("docs")),
        "test".into(),
    )
}
impl Project {
    fn new() -> Self {
        let temp = std::env::temp_dir().join(format!(
            "kosmox-work-storage-{}",
            osd_core::runtime::random_hex(12)
        ));
        fs::create_dir(&temp).unwrap();
        let env = environment(&temp);
        let project = project::create_project(&env, "Canvas storage test").unwrap();
        let root = PathBuf::from(project.path);
        let project_meta: Value =
            serde_json::from_slice(&fs::read(root.join(".kosmox/project.json")).unwrap()).unwrap();
        let dir = root.join(".kosmox/works").join(WORK);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("work.json"),json!({"schema":"kosmox.work/1","work_id":WORK,"project_id":project_meta["project_id"]}).to_string()).unwrap();
        Self {
            temp,
            env,
            root,
            host: project.id,
        }
    }
    fn store(&self) -> CanvasStore {
        CanvasStore::open(&self.env, &self.host, WORK).unwrap()
    }
}
impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.temp);
    }
}
fn doc(v: i32) -> Value {
    json!({"schema":"kosmox.dim0.archive/1","workId":WORK,"pageId":PAGE,
    "custom-header":{"a":true},"collections":[["vendor-custom",[[["b",2],v]]],["oplog",[["a",{"text":"keep me"}]]],["boards",[]]]})
}

#[test]
fn pinned_bytes_survive_source_changes_and_each_path_keeps_its_own_history() {
    let f = Project::new();
    let store = f.store();
    let bytes = b"wavelength,value\n580,0.49\n";
    fs::write(f.root.join("data.csv"), bytes).unwrap();
    fs::write(f.root.join("replicate.csv"), bytes).unwrap();
    fs::create_dir(f.root.join("PRIVATE")).unwrap();
    fs::write(f.root.join("PRIVATE/hidden.csv"), b"test").unwrap();
    let digest = format!("{:x}", Sha256::digest(bytes));
    assert_eq!(store.material("data.csv").unwrap(), bytes);
    assert!(store.material_at("replicate.csv", &digest).is_err());
    assert!(store.material("../data.csv").is_err());
    assert!(store.material("PRIVATE/hidden.csv").is_err());
    assert!(!store.files().unwrap().iter().any(|p| p.contains("PRIVATE")));
    fs::write(f.root.join("data.csv"), b"new").unwrap();
    store.material("data.csv").unwrap();
    store.material("data.csv").unwrap();
    fs::remove_file(f.root.join("data.csv")).unwrap();
    assert_eq!(f.store().material_at("data.csv", &digest).unwrap(), bytes);
    assert!(store
        .pin_matching("replicate.csv", &"f".repeat(64))
        .is_err());
    assert_eq!(store.pin_matching("replicate.csv", &digest).unwrap(), bytes);
    assert_eq!(store.changes(0, 100).unwrap().len(), 3);
    store
        .connection()
        .unwrap()
        .execute(
            "UPDATE canvas_objects SET bytes=? WHERE hash=?",
            rusqlite::params![b"bad".as_slice(), digest],
        )
        .unwrap();
    assert!(store
        .material_at("data.csv", &digest)
        .unwrap_err()
        .contains("verification"));
}

#[test]
fn imports_legacy_preserves_unknown_rows_order_and_old_revisions_with_idempotent_writes() {
    let f = Project::new();
    let store = f.store();
    let original = doc(1);
    let shell = json!({"schema":"kosmox.dim0.page/1","copyId":store.copy_id(),"projectId":store.project_id(),"workId":WORK,"pageId":PAGE,"revision":219,"document":original});
    let dir = f.root.join(".kosmox/works").join(WORK).join("dim0");
    fs::create_dir(&dir).unwrap();
    let source = dir.join("page-page-1.json");
    let old_bytes = shell.to_string();
    fs::write(&source, &old_bytes).unwrap();
    assert_eq!(store.page(PAGE, None).unwrap(), shell);
    let mut next = doc(2);
    next["collections"].as_array_mut().unwrap().reverse();
    next["collections"][0][1] = json!([["row1",{"opaque":true}],["row2","x"]]);
    assert_eq!(store.save(PAGE, 219, &next, Some("first")).unwrap(), 220);
    let mut last = doc(3);
    last["collections"] = json!([["boards",[["row2","x"],["row1",{"opaque":true}]]]]);
    assert_eq!(store.save(PAGE, 220, &last, Some("second")).unwrap(), 221);
    assert_eq!(store.save(PAGE, 219, &next, Some("first")).unwrap(), 220);
    assert!(store.save(PAGE, 219, &last, Some("first")).is_err());
    assert!(store.save(PAGE, 218, &last, None).is_err());
    assert!(store.page(PAGE, Some(218)).is_err());
    let reopened = f.store();
    assert_eq!(reopened.page(PAGE, Some(219)).unwrap(), shell);
    assert_eq!(reopened.page(PAGE, Some(220)).unwrap()["document"], next);
    assert_eq!(reopened.page(PAGE, None).unwrap()["document"], last);
    assert_eq!(reopened.pages().unwrap(), [PAGE]);
    assert_eq!(fs::read_to_string(source).unwrap(), old_bytes);
    let changes = reopened.changes(0, 100).unwrap();
    assert_eq!(changes.len(), 2);
    assert_eq!(
        reopened
            .changes(changes[0]["seq"].as_u64().unwrap(), 100)
            .unwrap(),
        changes[1..]
    );
}

#[test]
fn process_writer() {
    let (Some(base), Ok(host), Ok(token)) = (
        std::env::var_os("KOSMOX_CANVAS_TEST_TEMP"),
        std::env::var("KOSMOX_CANVAS_TEST_HOST"),
        std::env::var("KOSMOX_CANVAS_TEST_WRITER"),
    ) else {
        return;
    };
    let root = PathBuf::from(base);
    let store = CanvasStore::open(&environment(&root), &host, WORK).unwrap();
    fs::write(root.join(format!("ready-{token}")), []).unwrap();
    let start = std::time::Instant::now();
    while !root.join("start").exists() && start.elapsed().as_secs() < 10 {
        std::thread::sleep(std::time::Duration::from_millis(8))
    }
    let result = store.save(PAGE, 0, &doc(token.parse().unwrap()), Some(&token));
    fs::write(
        root.join(format!("result-{token}")),
        match result {
            Ok(1) => "saved",
            Err(e) if e.contains("changed in another") => "conflict",
            other => panic!("Unexpected save result {other:?}"),
        },
    )
    .unwrap();
}

#[test]
fn lifecycle_changes_keep_frozen_documents_and_distinguish_distinct_experiments() {
    let p = Project::new();
    let store = p.store();
    let doc = doc(6);
    store.save(PAGE, 0, &doc, Some("start")).unwrap();
    assert_eq!(store.set_archived(PAGE, 1, "archive", true).unwrap(), 2);
    assert!(store.pages().unwrap().is_empty());
    assert!(store.page(PAGE, Some(1)).unwrap().get("archived").is_none());
    assert_eq!(store.page(PAGE, None).unwrap()["archived"], true);
    assert!(store.save(PAGE, 2, &doc, Some("edit-hidden")).is_err());
    assert_eq!(store.set_archived(PAGE, 2, "bring-back", false).unwrap(), 3);
    assert_eq!(store.set_archived(PAGE, 1, "archive", true).unwrap(), 2);
    assert_eq!(store.pages().unwrap(), [PAGE]);
    assert_eq!(store.page(PAGE, Some(2)).unwrap()["document"], doc);
    assert_eq!(store.page(PAGE, Some(2)).unwrap()["archived"], true);
    assert!(store.page(PAGE, None).unwrap().get("archived").is_none());
    fs::write(p.root.join("first.svg"), b"<svg/>").unwrap();
    fs::write(p.root.join("second.svg"), b"<svg/>").unwrap();
    let a = store.register_material("first.svg").unwrap();
    let b = store.register_material("second.svg").unwrap();
    assert_eq!(a["revision"], b["revision"]);
    assert_ne!(a["materialId"], b["materialId"]);
    assert_eq!(a["mime"], "image/svg+xml");
    assert_eq!(
        store
            .describe_material("first.svg", a["revision"]["value"].as_str().unwrap())
            .unwrap(),
        a
    );
}
#[test]
fn independent_writers_cannot_both_commit_at_one_revision() {
    let f = Project::new();
    let mut children: Vec<_> = (1..=2)
        .map(|i| {
            Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "process_writer"])
                .env("KOSMOX_CANVAS_TEST_TEMP", &f.temp)
                .env("KOSMOX_CANVAS_TEST_HOST", &f.host)
                .env("KOSMOX_CANVAS_TEST_WRITER", i.to_string())
                .spawn()
                .unwrap()
        })
        .collect();
    for i in 1..=2 {
        let start = std::time::Instant::now();
        while !f.temp.join(format!("ready-{i}")).exists() {
            assert!(start.elapsed().as_secs() < 15);
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
    fs::write(f.temp.join("start"), []).unwrap();
    for c in &mut children {
        assert!(c.wait().unwrap().success())
    }
    let mut results: Vec<_> = (1..=2)
        .map(|i| fs::read_to_string(f.temp.join(format!("result-{i}"))).unwrap())
        .collect();
    results.sort();
    assert_eq!(results, ["conflict", "saved"]);
    assert_eq!(f.store().changes(0, 8).unwrap().len(), 1);
}

/// Set KOSMOX_LEGACY_CANVAS_DIR to a recorded demo Work's dim0 directory.
/// The input is only read: scope IDs are rebound deliberately inside a disposable project.
#[test]
#[ignore = "requires the native trial's three actual page archives"]
fn native_trial_archives_round_trip() {
    let sample = PathBuf::from(
        std::env::var_os("KOSMOX_LEGACY_CANVAS_DIR").expect("KOSMOX_LEGACY_CANVAS_DIR"),
    );
    let f = Project::new();
    let store = f.store();
    let dest = f.root.join(".kosmox/works").join(WORK).join("dim0");
    fs::create_dir(&dest).unwrap();
    for i in 1..=3 {
        let page = format!("page-{i}");
        let name = format!("page-{page}.json");
        let mut source: Value =
            serde_json::from_slice(&fs::read(sample.join(&name)).unwrap()).unwrap();
        source["projectId"] = json!(store.project_id());
        source["copyId"] = json!(store.copy_id());
        source["workId"] = json!(WORK);
        source["document"]["workId"] = json!(WORK);
        fs::write(dest.join(&name), source.to_string()).unwrap();
        let revision = source["revision"].as_u64().unwrap();
        store.migrate_pages().unwrap();
        store.migrate_pages().unwrap();
        assert_eq!(store.page(&page,None).unwrap(),source);
        let mut extended = source["document"].clone();
        extended["migrationCheck"] = json!(true);
        assert_eq!(
            store
                .save(&page, revision, &extended, Some(&format!("import-{i}")))
                .unwrap(),
            revision + 1
        );
        assert_eq!(store.page(&page, Some(revision)).unwrap(), source);
        assert_eq!(store.page(&page, None).unwrap()["document"], extended);
    }
    let exported=f.temp.join("recover-edits");
    let report=store.export_legacy_pages(&exported).unwrap();
    assert_eq!(report["files"].as_array().unwrap().len(),3);
    assert!(store.export_legacy_pages(&exported).is_err());
    for i in 1..=3 {
        let page=format!("page-{i}");
        let rel=format!("page-{page}.json");
        let saved:Value=serde_json::from_slice(&fs::read(exported.join(&rel)).unwrap()).unwrap();
        let initial:Value=serde_json::from_slice(&fs::read(dest.join(&rel)).unwrap()).unwrap();
        assert_eq!(saved["document"],store.page(&page,None).unwrap()["document"]);
        assert_eq!(saved["document"]["migrationCheck"],true);
        assert!(initial["document"].get("migrationCheck").is_none());
    }
}
