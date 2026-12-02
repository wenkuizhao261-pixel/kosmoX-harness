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
fn reading_materials_and_pages_preserves_the_project_tree() {
    use std::{collections::BTreeMap, time::SystemTime};

    fn snapshot(root: &Path) -> BTreeMap<PathBuf, (SystemTime, Option<[u8; 32]>)> {
        let mut tree = BTreeMap::new();
        let mut pending = vec![root.to_path_buf()];
        while let Some(dir) = pending.pop() {
            for entry in fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                let meta = fs::symlink_metadata(&path).unwrap();
                let digest = if meta.is_dir() {
                    pending.push(path.clone());
                    None
                } else {
                    assert!(meta.is_file());
                    Some(Sha256::digest(fs::read(&path).unwrap()).into())
                };
                tree.insert(path.strip_prefix(root).unwrap().to_owned(), (meta.modified().unwrap(), digest));
            }
        }
        tree
    }

    let f = Project::new();
    let rel = "reading.csv";
    let bytes = b"sample,value\nleft,0.88\n";
    let digest = format!("{:x}", Sha256::digest(bytes));
    fs::write(f.root.join(rel), bytes).unwrap();
    let legacy = f.store();
    let legacy_page = json!({"schema":"kosmox.dim0.page/1", "projectId":legacy.project_id(),
        "copyId":legacy.copy_id(),"workId":WORK,"pageId":PAGE,"revision":3,"document":doc(1)});
    let old = f.root.join(".kosmox/works").join(WORK).join("dim0");
    fs::create_dir(&old).unwrap();
    fs::write(old.join(format!("page-{PAGE}.json")), legacy_page.to_string()).unwrap();

    let unopened = snapshot(&f.root);
    let project = CanvasStore::open_project(&f.env, &f.host).unwrap();
    for store in [&project, &legacy] {
        assert!(store.files().unwrap().iter().any(|name| name == rel));
        assert_eq!(store.read_workspace_material(rel).unwrap(), bytes);
        assert!(store.material_at(rel, &digest).is_err());
        assert!(store.changes(0, 10).unwrap().is_empty());
        assert_eq!(store.publications(PAGE, 0).unwrap()["frames"], json!([]));
    }
    assert!(project.pages().unwrap().is_empty());
    assert_eq!(project.page(PAGE, None).unwrap()["revision"], 0);
    assert_eq!(legacy.pages().unwrap(), [PAGE]);
    assert_eq!(legacy.page(PAGE, Some(3)).unwrap(), legacy_page);
    assert_eq!(snapshot(&f.root), unopened);

    for store in [&project, &legacy] {
        store.register_material(rel).unwrap();
    }
    fs::write(f.root.join(rel), b"sample,value\nleft,0.41\n").unwrap();
    let recorded = snapshot(&f.root);
    for store in [&project, &legacy] {
        assert_eq!(store.material_at(rel, &digest).unwrap(), bytes);
        assert!(store.material_at(rel, &"f".repeat(64)).is_err());
        assert!(store.read_workspace_material(rel).unwrap().ends_with(b"0.41\n"));
        assert_eq!(store.changes(0, 10).unwrap().len(), 1);
        assert_eq!(store.publications(PAGE, 0).unwrap()["frames"], json!([]));
    }
    assert_eq!(snapshot(&f.root), recorded);
}

#[test]
fn material_limits_follow_the_canvas_that_opens_the_file() {
    const MIB: usize = 1024 * 1024;
    let f = Project::new();
    let project = CanvasStore::open_project(&f.env, &f.host).unwrap();
    let work = f.store();
    let external = tempfile::tempdir().unwrap();
    let source = external.path().join("instrument.csv");
    let file = fs::File::create(&source).unwrap();
    file.set_len((64 * MIB + 1) as u64).unwrap();
    assert!(project.import_selected_path(&source).is_err());
    assert!(!f.root.join("instrument.csv").exists());

    file.set_len((64 * MIB) as u64).unwrap();
    drop(file);
    let receipt = project.import_selected_path(&source).unwrap();
    assert_eq!(receipt["bytes"], 64 * MIB);
    assert!(project.files().unwrap().iter().any(|name| name == "instrument.csv"));
    assert_eq!(project.read_workspace_material("instrument.csv").unwrap().len(), 64 * MIB);
    assert_eq!(project.material_at("instrument.csv", receipt["revision"].as_str().unwrap()).unwrap().len(), 64 * MIB);
    assert!(work.read_workspace_material("instrument.csv").is_err());
    assert!(!work.files().unwrap().iter().any(|name| name == "instrument.csv"));

    let work_file = fs::File::create(f.root.join("legacy.csv")).unwrap();
    work_file.set_len((8 * MIB) as u64).unwrap();
    assert_eq!(work.read_workspace_material("legacy.csv").unwrap().len(), 8 * MIB);
    work_file.set_len((8 * MIB + 1) as u64).unwrap();
    assert!(work.read_workspace_material("legacy.csv").is_err());
    let oversized = fs::File::create(f.root.join("oversized.csv")).unwrap();
    oversized.set_len((64 * MIB + 1) as u64).unwrap();
    assert!(project.read_workspace_material("oversized.csv").is_err());
    assert!(!project.files().unwrap().iter().any(|name| name == "oversized.csv"));
}

#[test]
fn project_pages_own_their_geometry_and_files_before_any_work_exists() {
    let temp = tempfile::tempdir().unwrap();
    let env = environment(temp.path());
    let info = project::create_project(&env, "Unsorted measurements").unwrap();
    let root = PathBuf::from(info.path);
    let store = CanvasStore::open_project(&env, &info.id).unwrap();
    let db = root.join(".kosmox").join(format!("project-canvas-{}.sqlite",store.copy_id()));
    assert_eq!(store.page(PAGE, None).unwrap()["revision"], 0);
    assert!(store.pages().unwrap().is_empty());
    assert!(!db.exists());
    assert!(fs::read_dir(root.join(".kosmox/works")).unwrap().next().is_none());
    let original = b"voltage\n0.88\n";
    let import = store.import_material("reading.csv", original).unwrap();
    assert_eq!(store.import_material("reading.csv", original).unwrap(), import);
    assert!(store.import_material("reading.csv", b"different").is_err());
    assert_eq!(fs::read(root.join("reading.csv")).unwrap(), original);
    for name in ["../outside.csv","a/b.csv","a\\b.csv","CON.csv",".keys.csv","unknown.exe"] {
        assert!(store.import_material(name, original).is_err());
    }
    let mut doc = doc(1);
    assert!(store.save(PAGE, 0, &doc, Some("wrong-scope")).is_err());
    doc["workId"] = json!(store.board_key());
    assert_eq!(store.save(PAGE, 0, &doc, Some("placed")).unwrap(), 1);
    assert_eq!(store.save(PAGE, 0, &doc, Some("placed")).unwrap(), 1);
    assert!(store.save(PAGE, 0, &doc, Some("other-window")).is_err());
    fs::write(root.join("reading.csv"), b"voltage\n0.41\n").unwrap();
    let resumed=CanvasStore::open_project(&env,&info.id).unwrap();
    assert_eq!(resumed.page(PAGE, Some(1)).unwrap()["document"],doc);
    assert_eq!(resumed.material_at("reading.csv",import["revision"].as_str().unwrap()).unwrap(),original);
    assert_eq!(resumed.read_workspace_material("reading.csv").unwrap(),b"voltage\n0.41\n");
    assert!(fs::read_dir(root.join(".kosmox/works")).unwrap().next().is_none());
    let other = project::create_project(&env, "Other project").unwrap();
    let foreign = CanvasStore::open_project(&env,&other.id).unwrap();
    assert!(foreign.save(PAGE,0,&doc,None).is_err());
    assert!(foreign.material_at("reading.csv",import["revision"].as_str().unwrap()).is_err());
}

#[test]
fn project_board_and_old_work_board_are_independent() {
    let f=Project::new();
    let work=f.store();
    let project=CanvasStore::open_project(&f.env,&f.host).unwrap();
    let first=doc(1);
    let mut second=doc(2); second["workId"]=json!(project.board_key());
    work.save(PAGE,0,&first,None).unwrap();
    project.save(PAGE,0,&second,None).unwrap();
    assert_eq!(work.page(PAGE,None).unwrap()["document"],first);
    assert_eq!(project.page(PAGE,None).unwrap()["document"],second);
    assert!(work.save(PAGE,1,&second,None).is_err());
    assert!(project.save(PAGE,1,&first,None).is_err());
}

#[test]
fn in_place_board_uses_shadow_records_and_imports_only_explicit_material() {
    let temp=tempfile::tempdir().unwrap();
    let env=environment(temp.path());
    let outside=tempfile::tempdir().unwrap();
    fs::write(outside.path().join("paper.txt"),b"prior bytes").unwrap();
    let info=project::import_project(&env,outside.path().to_str().unwrap().into(),Some("in-place".into())).unwrap();
    let board=CanvasStore::open_project(&env,&info.id).unwrap();
    let mut data=doc(3);data["workId"]=json!(board.board_key());
    board.save(PAGE,0,&data,None).unwrap();
    board.import_material("data.csv",b"a,b").unwrap();
    assert_eq!(fs::read(outside.path().join("paper.txt")).unwrap(),b"prior bytes");
    assert_eq!(fs::read(outside.path().join("data.csv")).unwrap(),b"a,b");
    assert!(!outside.path().join(".kosmox").exists());
    assert_eq!(CanvasStore::open_project(&env,&info.id).unwrap().page(PAGE,None).unwrap()["document"],data);
}

#[test]
fn imported_copy_gets_its_own_board_under_the_original_project_identity() {
    let original = Project::new();
    let original_board = CanvasStore::open_project(&original.env, &original.host).unwrap();
    let mut initial = doc(1);
    initial["workId"] = json!(original_board.board_key());
    original_board.save(PAGE, 0, &initial, None).unwrap();
    let copy_profile = tempfile::tempdir().unwrap();
    let recipient = environment(copy_profile.path());
    let copy = project::import_project(&recipient, original.root.to_str().unwrap().into(), Some("copy".into())).unwrap();
    let board = CanvasStore::open_project(&recipient, &copy.id).unwrap();
    assert_eq!(board.project_id(), original_board.project_id());
    assert_ne!(board.copy_id(), original_board.copy_id());
    assert_eq!(board.page(PAGE,None).unwrap()["revision"],0);
    assert!(board.save(PAGE,0,&initial,None).is_err());
    let mut distinct=doc(7);
    distinct["workId"]=json!(board.board_key());
    board.save(PAGE,0,&distinct,None).unwrap();
    assert_eq!(original_board.page(PAGE,None).unwrap()["document"],initial);
    assert_eq!(board.page(PAGE,None).unwrap()["document"],distinct);
}

#[test]
#[ignore = "requires the bundled local research Python"]
fn explicit_work_creation_preserves_an_existing_project_page() {
    let temp = tempfile::tempdir().unwrap();
    let env = environment(temp.path());
    let info = project::create_project(&env, "Compare measurements").unwrap();
    let base = PathBuf::from(&info.path).join(".kosmox/works");
    let board = CanvasStore::open_project(&env, &info.id).unwrap();
    let mut scene = doc(5);
    scene["workId"] = json!(board.board_key());
    board.save(PAGE, 0, &scene, None).unwrap();
    assert!(project::create_canvas_work(&env, &info.id, "   ").is_err());
    assert_eq!(fs::read_dir(&base).unwrap().count(), 0);
    let receipt = project::create_canvas_work(&env, &info.id, "Compare the peaks").unwrap();
    let work = receipt["work_id"].as_str().unwrap();
    assert_eq!(receipt["title"], "Compare the peaks");
    assert!(base.join(work).join("work.json").is_file());
    assert_eq!(fs::read_dir(base).unwrap().count(), 1);
    assert!(CanvasStore::open(&env, &info.id, work).unwrap().pages().unwrap().is_empty());
    assert_eq!(board.page(PAGE, None).unwrap()["document"], scene);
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
