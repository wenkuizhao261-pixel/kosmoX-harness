//! Small, read-only projection of the project's adopted local-core research format.
use super::{directory, err, identity, is_link, read_json};
use serde_json::{json, Value};
use std::{fs, io, path::Path};

pub(super) mod changes;

const WORK_LIMIT: usize = 32;
const COLLECTION_LIMIT: usize = 160;
const EVENT_LIMIT: usize = 24;
const READ_BUDGET: usize = 512;
const MAX_RECORD_BYTES: u64 = 64 * 1024;

#[derive(Default)]
struct Scan {
    truncated: bool,
    reads: usize,
    content_bytes: u64,
}

impl Scan {
    fn record(&mut self, file: &Path) -> io::Result<Value> {
        self.reads += 1;
        if self.reads > READ_BUDGET || fs::symlink_metadata(file)?.len() > MAX_RECORD_BYTES {
            return Err(err("Research read limit reached"));
        }
        read_json(file)
    }

    fn names(&mut self, folder: &Path, limit: usize) -> io::Result<Vec<String>> {
        directory(folder)?;
        let mut names = Vec::new();
        for (i, item) in fs::read_dir(folder)?.enumerate() {
            if i >= limit {
                self.truncated = true;
                break;
            }
            let item = item?;
            let name = item.file_name();
            let Some(name) = name.to_str() else { continue };
            if name.starts_with('.') {
                continue;
            }
            let meta = fs::symlink_metadata(item.path())?;
            if is_link(&meta) || !meta.is_dir() {
                self.truncated = true;
                continue;
            }
            names.push(name.to_owned());
        }
        Ok(names)
    }
}

fn text<'a>(v: &'a Value, key: &str) -> io::Result<&'a str> {
    v[key]
        .as_str()
        .ok_or_else(|| err("Missing research record field"))
}

fn belongs(v: &Value, project: &str, work: &str) -> io::Result<()> {
    if v["project_id"] != project || v["work_id"] != work {
        return Err(err("Record belongs to a different project or Work"));
    }
    Ok(())
}

fn exact_id(name: &str) -> bool {
    name.len() == 32
        && name
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn field(source: &Value, key: &str, dest: &mut Value, label: &str) {
    if let Some(value) = source[key].as_str().filter(|s| !s.is_empty()) {
        dest[label] = json!(value);
    }
}

fn entry(
    scan: &mut Scan,
    project: &str,
    work: &str,
    dir: &Path,
    kind: &str,
    id: &str,
) -> io::Result<Value> {
    if !exact_id(id) {
        return Err(err("Invalid research record identifier"));
    }
    let v = scan.record(&dir.join(id).join("record.json"))?;
    belongs(&v, project, work)?;
    if v[format!("{kind}_id")] != id {
        return Err(err("Mismatched research record identifier"));
    }
    let (title, detail) = match kind {
        "step" => (text(&v, "title")?, text(&v, "objective")?),
        "validation" => (text(&v, "criterion")?, text(&v, "observed")?),
        "note" => ("", text(&v, "text")?),
        _ => return Err(err("Unrecognized research record")),
    };
    let mut event =
        json!({"kind":kind,"id":id,"at":text(&v,"created_at")?,"title":title,"detail":detail});
    for (key, label) in [
        ("run_id", "runId"),
        ("outcome", "outcome"),
        ("verdict", "verdict"),
        ("limitations", "limitations"),
    ] {
        field(&v, key, &mut event, label);
    }
    Ok(event)
}

fn optional_dir(path: &Path) -> io::Result<bool> {
    match directory(path) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

fn revisions(
    scan: &mut Scan,
    dir: &Path,
    project: &str,
    id: &str,
    work: &mut Value,
    events: &mut Vec<Value>,
) -> io::Result<()> {
    if !optional_dir(dir)? {
        return Ok(());
    }
    // Do not report an earlier version as current if revision enumeration exceeded its limit.
    let mut numbers = Vec::new();
    for (i, entry) in fs::read_dir(dir)?.enumerate() {
        if i >= COLLECTION_LIMIT {
            return Err(err("Work revision limit reached"));
        }
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|s| !s.starts_with('.')) else {
            continue;
        };
        let rev = name.parse::<usize>().map_err(|_| err("Invalid revision"))?;
        if rev < 2 || name != rev.to_string() {
            return Err(err("Invalid revision"));
        }
        directory(&entry.path())?;
        numbers.push(rev);
    }
    numbers.sort_unstable();
    // Only the final window is materialized. Its first before-state is read from the preceding revision.
    if numbers.iter().enumerate().any(|(i, n)| *n != i + 2) {
        return Err(err("Incomplete revision chain"));
    }
    let start = numbers.len().saturating_sub(EVENT_LIMIT + 1);
    if start > 0 {
        scan.truncated = true;
    }
    for (offset, n) in numbers[start..].iter().enumerate() {
        let v = scan.record(&dir.join(n.to_string()).join("record.json"))?;
        belongs(&v, project, id)?;
        let status = text(&v, "status")?;
        if v["work_revision"].as_u64() != Some(*n as u64)
            || !matches!(status, "active" | "paused" | "completed" | "archived")
        {
            return Err(err("Invalid Work revision"));
        }
        let focus = text(&v, "focus")?;
        let mut event = json!({"kind":"revision","id":n.to_string(),"at":text(&v,"updated_at")?,
            "title":text(&v,"title")?, "detail":focus,"previousFocus":work["focus"],"focus":focus});
        field(&v, "reason", &mut event, "reason");
        field(&v, "basis_run_id", &mut event, "runId");
        work["title"] = event["title"].clone();
        work["status"] = json!(status);
        work["focus"] = json!(focus);
        work["updatedAt"] = event["at"].clone();
        if start == 0 || offset > 0 {
            events.push(event);
        }
    }
    Ok(())
}

fn digest_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

fn run_record(
    scan: &mut Scan,
    base: &Path,
    project: &str,
    work: &str,
    id: &str,
    local: bool,
) -> io::Result<Value> {
    if !exact_id(id) {
        return Err(err("Invalid run identifier"));
    }
    let run = base.join(id);
    directory(&run)?;
    let final_dir = run.join("final");
    let finished = optional_dir(&final_dir)?;
    let file = if finished {
        final_dir.join("receipt.json")
    } else {
        run.join("request.json")
    };
    let receipt = scan.record(&file)?;
    belongs(&receipt, project, work)?;
    if receipt["run_id"] != id || receipt["schema"] != "kosmox.run/1" {
        return Err(err("Mismatched run receipt"));
    }
    let status = text(&receipt, "status")?;
    let mut item = json!({"id":id, "status":status, "at":text(&receipt, "requested_at")?});
    field(&receipt["method"], "id", &mut item, "method");
    field(&receipt["method"], "revision", &mut item, "methodRevision");
    field(&receipt["input"], "artifact_id", &mut item, "inputId");
    field(&receipt["input"], "revision", &mut item, "inputRevision");
    field(&receipt, "error", &mut item, "error");
    if receipt["session_ref"]["runtime"] == "opencode" {
        field(&receipt["session_ref"], "native_id", &mut item, "sessionId");
    }
    if !receipt["output"].is_null() {
        let output = &receipt["output"];
        let artifact = text(output, "artifact_id")?;
        let revision = text(output, "revision")?;
        if !finished
            || !exact_id(artifact)
            || !digest_id(revision)
            || output["file"] != "final/output.json"
        {
            return Err(err("Invalid result reference"));
        }
        item["outputId"] = json!(artifact);
        item["outputRevision"] = json!(revision);
        let output_file = final_dir.join("output.json");
        // Only offer an openable result when its bytes still match the pinned revision.
        if local && verified_small_file(scan, &output_file, revision) {
            item["outputPath"] = json!(format!(".kosmox/works/{work}/runs/{id}/final/output.json"));
        }
    }
    Ok(item)
}

fn verified_small_file(scan: &mut Scan, path: &Path, revision: &str) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    // Binary previews may be larger than a JSON record. Bound total content reads per snapshot.
    if !meta.is_file()
        || is_link(&meta)
        || meta.len() > 8 * 1024 * 1024
        || scan.content_bytes + meta.len() > 24 * 1024 * 1024
    {
        return false;
    }
    scan.content_bytes += meta.len();
    fs::read(path).is_ok_and(|bytes| super::digest(&bytes) == revision)
}

fn graph_records(
    scan: &mut Scan,
    work: &mut Value,
    dir: &Path,
    project: &str,
    id: &str,
    local: bool,
) {
    // A separate bounded pass keeps the research overview responsive even with numerous attachments.
    let runs_dir = dir.join("runs");
    let mut runs = Vec::new();
    match scan.names(&runs_dir, EVENT_LIMIT) {
        Ok(ids) => {
            for rid in ids {
                match run_record(scan, &runs_dir, project, id, &rid, local) {
                    Ok(row) => runs.push(row),
                    Err(_) => scan.truncated = true,
                }
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(_) => scan.truncated = true,
    }
    work["runs"] = Value::Array(runs);
    let materials_dir = dir.join("research").join("materials");
    let mut materials = Vec::new();
    if optional_dir(&dir.join("research")).unwrap_or(false) {
        match scan.names(&materials_dir, EVENT_LIMIT) {
            Ok(names) => {
                for key in names {
                    if !exact_id(&key) {
                        scan.truncated = true;
                        continue;
                    }
                    let revisions = match scan.names(&materials_dir.join(&key), EVENT_LIMIT) {
                        Ok(names) => names,
                        Err(_) => {
                            scan.truncated = true;
                            continue;
                        }
                    };
                    for revision in revisions {
                        if materials.len() >= EVENT_LIMIT {
                            scan.truncated = true;
                            break;
                        }
                        if !digest_id(&revision) {
                            scan.truncated = true;
                            continue;
                        }
                        let folder = materials_dir.join(&key).join(&revision);
                        let row = scan.record(&folder.join("record.json")).and_then(|v| {
                        belongs(&v, project, id)?;
                        let name = text(&v, "name")?;
                        if v["material_id"] != key || v["revision"] != revision
                            || name.is_empty() || name.contains(['/', '\\']) {
                            return Err(err("Invalid material revision"));
                        }
                        let bytes = v["bytes"].as_u64().ok_or_else(|| err("Invalid material size"))?;
                        let mut item = json!({"id":key, "revision":revision, "name":name, "bytes":bytes, "at":text(&v,"created_at")?});
                        if local && verified_small_file(scan, &folder.join("content"), &revision) {
                            item["path"] = json!(format!(".kosmox/works/{id}/research/materials/{key}/{revision}/content"));
                        }
                        Ok(item)
                    });
                        match row {
                            Ok(item) => materials.push(item),
                            Err(_) => scan.truncated = true,
                        }
                    }
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(_) => scan.truncated = true,
        }
    }
    work["materials"] = Value::Array(materials);
}

fn read_work(
    scan: &mut Scan,
    dir: &Path,
    project: &str,
    id: &str,
    graph: Option<bool>,
) -> io::Result<Value> {
    let base = scan.record(&dir.join("work.json"))?;
    belongs(&base, project, id)?;
    if base["schema"] != "kosmox.work/1" {
        return Err(err("Unknown Work format"));
    }
    let mut work = json!({"id":id,"title":text(&base,"title")?,"focus":"","status":"active",
        "updatedAt":text(&base,"created_at")?, "events":[]});
    if let Some(local) = graph { graph_records(scan, &mut work, dir, project, id, local); }
    let research = dir.join("research");
    if !optional_dir(&research)? {
        return Ok(work);
    }
    let mut events = Vec::new();
    revisions(
        scan,
        &research.join("revisions"),
        project,
        id,
        &mut work,
        &mut events,
    )?;
    for kind in ["validation", "step", "note"] {
        let collection = research.join(format!("{kind}s"));
        let names = match scan.names(&collection, COLLECTION_LIMIT) {
            Ok(names) => names,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => {
                scan.truncated = true;
                continue;
            }
        };
        for key in names {
            match entry(scan, project, id, &collection, kind, &key) {
                Ok(value) => events.push(value),
                Err(_) => scan.truncated = true,
            }
        }
    }
    // local-core persists UTC ISO 8601 timestamps. Normalize the suffix to keep
    // equal-second timestamps with and without subsecond precision in order.
    events.sort_by(|a, b| {
        text_key(b, "at")
            .cmp(text_key(a, "at"))
            .then_with(|| text_key(b, "id").cmp(text_key(a, "id")))
    });
    if events.len() > EVENT_LIMIT {
        events.truncate(EVENT_LIMIT);
        scan.truncated = true;
    }
    if let Some(event) = events.first() {
        if text_key(event, "at") > text_key(&work, "updatedAt") {
            work["updatedAt"] = event["at"].clone();
        }
    }
    work["events"] = Value::Array(events);
    changes::project(scan, &research, project, id, &mut work, graph.is_some());
    Ok(work)
}

fn text_key<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key]
        .as_str()
        .unwrap_or("")
        .trim_end_matches('Z')
        .trim_end_matches("+00:00")
}

fn try_snapshot(stub: &Path, workspace: &Path, id: &str, graph_work_id: Option<&str>, local: bool, profile:Option<&Path>) -> io::Result<Value> {
    directory(stub)?;
    directory(workspace)?;
    let owner = stub.join(".openscience");
    directory(&owner)?;
    let bridge = match read_json(&owner.join("kosmox.json")) {
        Ok(v) => v,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(
                json!({"projectId":id,"availability":"unmanaged","truncated":false,"works":[]}),
            );
        }
        Err(e) => return Err(e),
    };
    let db = workspace.join(".kosmox");
    directory(&db)?;
    let project = read_json(&db.join("project.json"))?;
    let pid = identity(&project, "project_id")?;
    let copy = identity(&project, "copy_id")?;
    if project["schema"] != "kosmox.project/1"
        || bridge["schema"] != "kosmox.ai4s-bridge/1"
        || bridge["ai4s_project_id"] != id
        || bridge["project_id"] != pid
        || bridge["copy_id"] != copy
    {
        return Err(err("Mismatched project binding"));
    }
    let mut scan = Scan::default();
    let mut works = Vec::new();
    let folder = db.join("works");
    let index=profile.and_then(|path|super::recent::RecordIndex::open(path,format!("{id}:{pid}:{copy}")));
    let (ranked, incomplete) = super::recent::ranked(&db, &pid, &copy,index.as_ref())?;
    scan.truncated |= incomplete || ranked.len() > WORK_LIMIT;
    let selected = ranked.into_iter().enumerate().filter(|(i,(name,_))|
        *i < WORK_LIMIT || graph_work_id == Some(name.as_str()));
    for (_, (name, recent)) in selected {
        match read_work(
            &mut scan,
            &folder.join(&name),
            &pid,
            &name,
            graph_work_id.filter(|work| *work == name).map(|_| local),
        ) {
            Ok(mut w) => {
                if !recent.at.is_empty() {
                    w["updatedAt"] = json!(recent.at);
                    w["latestActivity"] = recent.source;
                }
                w["sessionRefs"] = json!(recent.bindings);
                works.push(w);
            }
            Err(_) => scan.truncated = true,
        }
    }
    works.sort_by(|a, b| {
        text_key(b, "updatedAt")
            .cmp(text_key(a, "updatedAt"))
            .then_with(|| text_key(a, "id").cmp(text_key(b, "id")))
    });
    Ok(json!({"projectId":id,"researchProjectId":pid,"copyId":copy,"availability":"available","truncated":scan.truncated,"works":works}))
}

#[cfg(test)]
fn snapshot(stub: &Path, workspace: &Path, id: &str, graph_work_id: Option<&str>, local: bool) -> Value {
    cached_snapshot(stub,workspace,id,graph_work_id,local,None)
}

pub(crate) fn cached_snapshot(stub: &Path, workspace: &Path, id: &str, graph_work_id: Option<&str>, local: bool,profile:Option<&Path>) -> Value {
    try_snapshot(stub, workspace, id, graph_work_id, local,profile).unwrap_or_else(
        |_| json!({"projectId":id,"availability":"unavailable","truncated":false,"works":[]}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct Fixture {
        path: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "kx-research-read-{}",
                crate::runtime::random_hex(12)
            ));
            fs::create_dir_all(path.join("stub/.openscience")).unwrap();
            fs::create_dir_all(path.join("external/.kosmox/works")).unwrap();
            Self { path }
        }
        fn read(&self) -> Value {
            snapshot(
                &self.path.join("stub"),
                &self.path.join("external"),
                "host-project",
                None,
                false,
            )
        }
        fn put(&self, name: &str, v: Value) {
            let file = self.path.join(name);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, v.to_string()).unwrap();
        }
        fn bind(&self) {
            self.put("stub/.openscience/kosmox.json", json!({"schema":"kosmox.ai4s-bridge/1","ai4s_project_id":"host-project","project_id":P,"copy_id":C}));
            self.put(
                "external/.kosmox/project.json",
                json!({"schema":"kosmox.project/1","project_id":P,"copy_id":C}),
            );
        }
        fn record(&self, rel: &str, v: Value) {
            self.put(&format!("external/.kosmox/works/{W}/{rel}"), v);
        }
        fn work(&self) {
            self.record("work.json",json!({"schema":"kosmox.work/1","project_id":P,"work_id":W,"title":"Replicate calibration","created_at":"2026-11-01T01:02:03+00:00"}));
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
    const P: &str = "00000000000000000000000000000001";
    const C: &str = "00000000000000000000000000000002";
    const W: &str = "00000000000000000000000000000003";
    const E: &str = "00000000000000000000000000000004";

    #[test]
    fn in_place_project_reads_observed_changes_and_bound_events() {
        let fixture = Fixture::new();
        assert_eq!(fixture.read()["availability"], "unmanaged");
        fixture.bind();
        assert_eq!(
            fixture.read(),
            json!({"projectId":"host-project","researchProjectId":P,"copyId":C,"availability":"available","truncated":false,"works":[]})
        );
        fixture.work();
        fixture.record("research/revisions/2/record.json",json!({"project_id":P,"work_id":W,"work_revision":2,"title":"Replicate calibration","focus":"Check zero drift","status":"paused","updated_at":"2026-11-02T01:02:03+00:00","reason":"A new calibration is due","basis_run_id":E}));
        fixture.record(&format!("research/steps/{E}/record.json"),json!({"project_id":P,"work_id":W,"step_id":E,"title":"Measure drift","objective":"Check the control","outcome":"The zero shifted","created_at":"2026-11-02T01:02:03.500000+00:00"}));
        let snapshot = fixture.read();
        assert_eq!(snapshot["truncated"], false);
        let work = &snapshot["works"][0];
        assert_eq!(work["status"], "paused");
        assert_eq!(work["focus"], "Check zero drift");
        assert_eq!(work["updatedAt"], "2026-11-02T01:02:03.500000+00:00");
        assert_eq!(work["events"][0]["outcome"], "The zero shifted");
        assert_eq!(work["events"][1]["reason"], "A new calibration is due");
        assert_eq!(work["events"][1]["runId"], E);
    }
    #[test]
    fn scoped_receipt_projects_only_real_verified_output_and_rejects_foreign_runs() {
        let f = Fixture::new();
        f.bind();
        f.work();
        let base = f.path.join(format!("external/.kosmox/works/{W}"));
        let output_file = format!("runs/{E}/final/output.json");
        f.record(&output_file, json!({"value":1.5}));
        let revision = super::super::digest(&fs::read(base.join(&output_file)).unwrap());
        let receipt_file = format!("runs/{E}/final/receipt.json");
        let mut receipt = json!({"schema":"kosmox.run/1", "project_id":P,"work_id":W,"run_id":E,
          "status":"succeeded","requested_at":"2026-11-22T10:00Z", "output":{"artifact_id":C,"revision":revision,"file":"final/output.json"}});
        f.record(&receipt_file, receipt.clone());
        let project_work = || read_work(&mut Scan::default(), &base, P, W, Some(true)).unwrap();
        let summary = read_work(&mut Scan::default(), &base, P, W, None).unwrap();
        assert!(summary.get("runs").is_none());
        assert_eq!(
            project_work()["runs"][0]["outputPath"],
            format!(".kosmox/works/{W}/{output_file}")
        );
        let shadow = read_work(&mut Scan::default(), &base, P, W, Some(false)).unwrap();
        assert!(shadow["runs"][0]["outputPath"].is_null());
        f.record(&output_file, json!({"value":2.1}));
        assert!(project_work()["runs"][0]["outputPath"].is_null());
        receipt["work_id"] = json!(C);
        f.record(&receipt_file, receipt);
        assert_eq!(project_work()["runs"], json!([]));
    }

    #[test]
    fn recent_work_rank_uses_committed_step_time_before_applying_visible_limit() {
        let f=Fixture::new();
        f.bind();
        f.work();
        for i in 10..50u32 {
            let id=format!("{i:032x}");
            f.put(&format!("external/.kosmox/works/{id}/work.json"),json!({"schema":"kosmox.work/1","project_id":P,"work_id":id,"title":"Unrelated","created_at":"2026-11-15T00:00:00Z"}));
        }
        let meta=f.path.join("external/.kosmox");
        let conn=rusqlite::Connection::open(meta.join("step-agreements.sqlite3")).unwrap();
        conn.execute_batch("CREATE TABLE steps(project TEXT,work TEXT,id TEXT,title TEXT); CREATE TABLE events(seq INTEGER PRIMARY KEY,project TEXT,step TEXT,op TEXT,receipt TEXT);").unwrap();
        conn.execute("INSERT INTO steps VALUES (?,?,?,?)",(P,W,E,"A completed check")).unwrap();
        let receipt=json!({"project_id":P,"copy_id":C,"work_id":W,"step_id":E,"op":"step.end","status":"completed","at":"2026-11-28T10:15:00Z","outcome":"A new observation","session_ref":{"runtime":"codex","native_id":"s01"}});
        conn.execute("INSERT INTO events VALUES (1,?,?,?,?)",(P,E,"step.end",receipt.to_string())).unwrap();
        let summary=f.read();let lead=&summary["works"][0];
        assert_eq!(summary["works"].as_array().unwrap().len(),32);
        assert_eq!(lead["id"],W);assert_eq!(lead["updatedAt"],receipt["at"]);
        assert_eq!(lead["latestActivity"]["session"]["nativeId"],"s01");
        let native = "s01";
        let hash=super::super::digest(format!("[\n  \"codex\",\n  \"{native}\"\n]\n").as_bytes())[..32].to_string();
        for id in [W,"0000000000000000000000000000000a"]{
            f.put(&format!("external/.kosmox/works/{id}/sessions/{hash}/record.json"),json!({"project_id":P,"work_id":id,"session_id":hash,"runtime":"codex","native_id":native}));
        }
        assert_eq!(super::super::recent::bound_works(&meta,P,"codex",native).unwrap().len(),2);
        assert!(super::super::recent::bound_works(&meta,P,"opencode",native).unwrap().is_empty());
    }

    #[test]
    fn history_uses_source_date_and_follows_revisions_to_verified_material() {
        let fixture = Fixture::new();
        fixture.bind();
        fixture.work();
        let raw = br#"{"threshold":0.799021}"#;
        let digest = super::super::digest(raw);
        let base = fixture.path.join(format!("external/.kosmox/works/{W}"));
        let file = base.join(format!("research/materials/{E}/{digest}/content"));
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file,raw).unwrap();
        let mut record = json!({"project_id":P,"work_id":W,"change_id":E,"source_at":"2026-11-22","recorded_at":"2026-11-29T02:00:00Z",
            "question":"Where is onset?","statement":"Threshold measured","actor":"local-user","kind":"observation","standing":"observed",
            "evidence":[{"kind":"material","material_id":E,"revision":digest,"name":"threshold.json","locator":"$.threshold"}]});
        fixture.record(&format!("research/changes/{E}/record.json"),record.clone());
        record["change_id"]=json!(C); record["kind"]=json!("interpretation");record["standing"]=json!("proposed");
        record["previous_change_id"]=json!(E); record["source_at"]=json!("2026-11-25");
        fixture.record(&format!("research/changes/{C}/record.json"),record.clone());
        assert_eq!(fixture.read()["works"][0]["headline"]["change_id"], E);
        record["change_id"]=json!(P); record["kind"]=json!("interpretation");record["standing"]=json!("adopted");
        record["previous_change_id"]=json!(C);
        fixture.record(&format!("research/changes/{P}/record.json"),record);
        assert_eq!(fixture.read()["works"][0]["headline"]["change_id"],P);
        let scope=crate::project::research_service::Scope{records:fixture.path.join("external"),workspace:fixture.path.join("stub"),project_id:P.into(),copy_id:C.into()};
        assert_eq!(changes::read(&scope,W,P,Some(0)).unwrap().0["text"],std::str::from_utf8(raw).unwrap());
        fs::write(file,b"changed").unwrap();
        assert!(changes::read(&scope,W,P,Some(0)).is_err());
        assert!(changes::read(&scope,W,P,Some(1)).is_err());
    }

    #[test]
    fn foreign_events_and_invalid_revisions_cannot_become_scientific_progress() {
        let fixture = Fixture::new();
        fixture.bind();
        fixture.work();
        fixture.record(&format!("research/notes/{E}/record.json"),json!({"project_id":C,"work_id":W,"note_id":E,"text":"UNRELATED","created_at":"2026-11-02T01:02:03+00:00"}));
        let partial = fixture.read();
        assert_eq!(partial["truncated"], true);
        assert_eq!(partial["works"][0]["events"], json!([]));
        assert!(!partial.to_string().contains("UNRELATED"));
        fixture.record(
            "research/revisions/9/record.json",
            json!({"work_revision":9}),
        );
        assert_eq!(fixture.read()["works"], json!([]));
        fixture.put(
            "external/.kosmox/project.json",
            json!({"schema":"kosmox.project/1","project_id":C,"copy_id":C}),
        );
        assert_eq!(fixture.read()["availability"], "unavailable");
    }
}
