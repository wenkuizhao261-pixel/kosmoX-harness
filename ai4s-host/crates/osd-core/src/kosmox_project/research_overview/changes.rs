use super::*;
use std::collections::{HashMap, HashSet};

fn evidence(row: &Value) -> bool {
    let id = |key| row.get(key).and_then(Value::as_str).is_some_and(exact_id);
    if !row["locator"].is_null() && !row["locator"].is_string() { return false; }
    match row["kind"].as_str() {
        Some("material") => id("material_id")
            && row["revision"].as_str().is_some_and(digest_id)
            && row["name"].as_str().is_some_and(|s| !s.is_empty() && !s.contains(['/', '\\'])),
        Some("run") => id("run_id"),
        Some("step") => id("step_id") && row["title"].is_string() && row["revision"].as_u64().is_some_and(|v| v > 0),
        _ => false,
    }
}

fn valid(row: &Value, id: &str) -> bool {
    ["source_at", "recorded_at", "question", "statement", "actor"]
        .iter().all(|key| row[key].as_str().is_some_and(|s| !s.trim().is_empty()))
        && ["source_author","scope","open_question","adoption_quote"].iter()
            .all(|key| row[key].is_null() || row[key].is_string())
        && ["previous_change_id","next_step_id"].iter()
            .all(|key| row[key].is_null() || row[key].as_str().is_some_and(exact_id))
        && row["change_id"] == id
        && matches!((row["kind"].as_str(),row["standing"].as_str()),
            (Some("observation"),Some("observed")) |
            (Some("interpretation"),Some("proposed" | "adopted")) |
            (Some("challenge"),Some("needs_review")))
        && row["evidence"].as_array().is_some_and(|refs| !refs.is_empty() && refs.iter().all(evidence))
}

pub(super) fn project(scan: &mut Scan, research: &Path, project: &str, work_id: &str, work: &mut Value, detail: bool) {
    let dir = research.join("changes");
    let mut rows = Vec::new();
    let mut complete = true;
    // Suppress the headline when even one change could hide a revision or an unresolved objection.
    match optional_dir(&dir) {
        Ok(false) => return,
        Ok(true) => {},
        Err(_) => { scan.truncated = true; return; }
    }
    let result: io::Result<()> = (|| {
        for (seen,item) in fs::read_dir(&dir)?.enumerate() {
            if seen >= COLLECTION_LIMIT { complete = false; break; }
            let item = item?;
            let name = item.file_name();
            let name = name.to_str().ok_or_else(|| err("Invalid change identifier"))?;
            if name.starts_with('.') { continue; }
            if rows.len() >= COLLECTION_LIMIT || scan.reads >= READ_BUDGET {
                complete = false;
                break;
            }
            if !exact_id(name) { complete = false; continue; }
            let row = directory(&item.path()).and_then(|()| scan.record(&item.path().join("record.json")));
            match row {
                Ok(row) if belongs(&row, project, work_id).is_ok() && valid(&row, name) => rows.push(row),
                _ => complete = false,
            }
        }
        Ok(())
    })();
    complete &= result.is_ok();
    rows.sort_by(|a,b| ["source_at","recorded_at","change_id"].into_iter()
        .map(|key| text_key(b,key).cmp(text_key(a,key))).find(|o| !o.is_eq()).unwrap_or(std::cmp::Ordering::Equal));
    if complete {
        let by_id: HashMap<_,_> = rows.iter().map(|row| (text_key(row,"change_id"),row)).collect();
        let mut superseded = HashSet::new();
        for row in rows.iter().filter(|row| row["standing"] != "proposed") {
            let mut next = row["previous_change_id"].as_str();
            while let Some(id) = next {
                if !superseded.insert(id) { break; }
                next = by_id.get(id).and_then(|prior| prior["previous_change_id"].as_str());
            }
        }
        let mut eligible = rows.iter().filter(|row| row["standing"] != "proposed" && !superseded.contains(text_key(row,"change_id")));
        let focus = work["focus"].as_str().unwrap_or("").trim();
        let headline = eligible.clone().find(|row| !focus.is_empty() && row["question"].as_str().unwrap_or("").trim() == focus)
            .or_else(|| eligible.next());
        if let Some(found) = headline { work["headline"] = found.clone(); }
    } else {
        scan.truncated = true;
    }
    if detail {
        work["changesTruncated"] = json!(!complete || rows.len() > 40);
        rows.truncate(40);
        work["changes"] = Value::Array(rows);
    }
}

pub(crate) fn read(scope: &crate::project::research_service::Scope, work: &str, change: &str,
    index: Option<usize>) -> io::Result<(Value, Option<Value>)> {
    if !exact_id(change) { return Err(err("Invalid change identifier")); }
    let work_dir = scope.records.join(".kosmox/works").join(work);
    let research = work_dir.join("research");
    let changes = research.join("changes");
    let revision = changes.join(change);
    for path in [&research,&changes,&revision] { directory(path)?; }
    let mut scan = Scan::default();
    let row = scan.record(&revision.join("record.json"))?;
    belongs(&row,&scope.project_id,work)?;
    if !valid(&row,change) { return Err(err("Invalid research change")); }
    let Some(index) = index else { return Ok((row,None)); };
    let reference = row["evidence"].get(index).ok_or_else(||err("Unknown evidence"))?;
    read_reference(scope, work, reference)
}

pub(crate) fn read_reference(scope: &crate::project::research_service::Scope, work: &str, reference: &Value)
    -> io::Result<(Value, Option<Value>)> {
    if !evidence(reference) { return Err(err("Invalid evidence reference")); }
    let work_dir = scope.records.join(".kosmox/works").join(work);
    let research = work_dir.join("research");
    let mut scan = Scan::default();
    let data = match text(reference,"kind")? {
        "material" => {
            directory(&research)?;
            let materials = research.join("materials");
            let object = materials.join(text(reference,"material_id")?);
            let hash = text(reference,"revision")?;
            let folder = object.join(hash);
            for path in [&materials,&object,&folder] { directory(path)?; }
            let content = folder.join("content");
            let metadata = fs::symlink_metadata(&content)?;
            if is_link(&metadata) || !metadata.is_file() || metadata.len() > 8*1024*1024 {
                return Err(err("Material cannot be previewed"));
            }
            use std::io::Read;
            let mut bytes = Vec::new();
            fs::File::open(content)?.take(8*1024*1024+1).read_to_end(&mut bytes)?;
            if bytes.len() > 8*1024*1024 || super::super::digest(&bytes) != hash { return Err(err("Material changed")); }
            if let Ok(s) = std::str::from_utf8(&bytes) {
                if !s.contains('\0') { return Ok((json!({"text":s}),None)); }
            }
            use base64::{engine::general_purpose::STANDARD,Engine};
            json!({"base64":STANDARD.encode(bytes)})
        }
        "run" => {
            let runs = work_dir.join("runs");
            directory(&runs)?;
            let run = run_record(&mut scan,&runs,&scope.project_id,work,text(reference,"run_id")?,false)?;
            let body = runs.join(text(reference,"run_id")?).join("final").join("output.json");
            let output = run["outputRevision"].as_str().and_then(|rev| {
                if !verified_small_file(&mut scan, &body,rev) { return None; }
                // Recheck the exact bytes being returned.
                let bytes=super::super::regular(&body).ok()?;
                if super::super::digest(&bytes)!=rev {return None;}
                serde_json::from_slice::<Value>(&bytes).ok()
            });
            json!({"run":run,"output":output})
        }
        "step" => return Ok((Value::Null,Some(reference.clone()))),
        _ => return Err(err("Invalid evidence type")),
    };
    Ok((data,None))
}
