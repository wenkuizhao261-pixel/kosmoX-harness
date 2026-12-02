//! Freeze the researcher's selection against one committed workspace page.
use super::canvas_store::CanvasStore;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    pub nodes: Vec<String>,
    pub edges: Vec<String>,
    #[serde(default)]
    pub anchors: Vec<Anchor>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Anchor {
    pub node_id: String,
    pub selector: Value,
    pub revision: Option<String>,
}

type Result<T> = std::result::Result<T, String>;
const MAX_ITEMS: usize = 100;
const MAX_BLOCK: usize = 256 * 1024;
fn invalid() -> String {
    "Invalid or unavailable canvas selection.".into()
}
fn id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
}
fn s<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str().ok_or_else(invalid)
}
fn offset(v: &Value, k: &str) -> Result<usize> {
    v[k].as_u64()
        .and_then(|n| n.try_into().ok())
        .ok_or_else(invalid)
}
fn db_err(e: rusqlite::Error) -> String {
    e.to_string()
}

#[derive(Default)]
struct Scene {
    nodes: BTreeMap<String, Value>,
    edges: BTreeMap<String, Value>,
}
impl Scene {
    // Only shared interaction fields are needed here. The rest of the raw archive
    // is preserved by CanvasStore and remains pinned by pageRevision.
    fn from_page(document: &Value, board: &str) -> Result<Self> {
        let collections = document["collections"].as_array().ok_or_else(invalid)?;
        let rows = |name: &str| -> Result<&Vec<Value>> {
            let mut c = collections.iter().filter(|c| c[0] == name);
            let r = c.next().and_then(|c| c[1].as_array()).ok_or_else(invalid)?;
            if c.next().is_some() {
                return Err(invalid());
            }
            Ok(r)
        };
        let mut scene = Self::default();
        let mut base = 0;
        for row in rows("snapshots")? {
            if row[0] != board {
                continue;
            }
            let snapshot = &row[1];
            base = snapshot["seq"].as_u64().ok_or_else(invalid)?;
            for (key, map) in [("nodes", &mut scene.nodes), ("edges", &mut scene.edges)] {
                for item in snapshot["content"][key].as_array().ok_or_else(invalid)? {
                    map.insert(s(item, "id")?.into(), item.clone());
                }
            }
        }
        let mut tail = Vec::new();
        for row in rows("oplog")? {
            if row[0][0] != board {
                continue;
            }
            let rec = &row[1];
            let seq = rec["seq"].as_u64().ok_or_else(invalid)?;
            if rec["boardId"] != board || row[0][1] != seq {
                return Err(invalid());
            }
            if seq > base {
                tail.push((rec["serverSeq"].as_u64().unwrap_or(u64::MAX), seq, rec))
            }
        }
        tail.sort_by_key(|(relay, seq, _)| (*relay, *seq));
        for (_, _, rec) in tail {
            for op in rec["batch"]["ops"].as_array().ok_or_else(invalid)? {
                let (map, key, action) = match s(op, "type")?.split_once('.') {
                    Some(("node", a)) => (&mut scene.nodes, "node", a),
                    Some(("edge", a)) => (&mut scene.edges, "edge", a),
                    Some(("group", "upsert" | "remove")) | Some(("frame", "reorder")) => continue,
                    _ => return Err("Unsupported canvas operation in the stored revision.".into()),
                };
                match action {
                    "add" => {
                        map.insert(s(&op[key], "id")?.into(), op[key].clone());
                    }
                    "remove" => {
                        map.remove(s(&op[key], "id")?);
                    }
                    "update" => {
                        if let Some(item) = map.get_mut(s(op, "id")?) {
                            let patch = op["patch"].as_object().ok_or_else(invalid)?;
                            item.as_object_mut()
                                .ok_or_else(invalid)?
                                .extend(patch.clone());
                        }
                    }
                    _ => return Err(invalid()),
                }
            }
        }
        Ok(scene)
    }
}

// CSV row indices refer to logical records (header=0). Quoted newlines and
// commas are part of a cell, matching the native board's Sheet importer.
fn csv_cell(bytes: &[u8], row: usize, col: usize, delimiter: u8) -> Result<String> {
    if col == 0 {
        return Err(invalid());
    }
    let data = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    let (mut r, mut c, mut i, mut quoted) = (0, 1, 0, false);
    let mut cell = Vec::new();
    while i < data.len() {
        let x = data[i];
        i += 1;
        if x == b'"' {
            if quoted && data.get(i) == Some(&b'"') {
                if r == row && c == col {
                    cell.push(x)
                }
                i += 1;
            } else {
                quoted = !quoted;
            }
        } else if !quoted && (x == delimiter || x == b'\n' || x == b'\r') {
            if r == row && c == col {
                return String::from_utf8(cell).map_err(|_| invalid());
            }
            if x == delimiter {
                c += 1;
            } else {
                if x == b'\r' && data.get(i) == Some(&b'\n') {
                    i += 1;
                }
                r += 1;
                c = 1;
            }
        } else if r == row && c == col {
            cell.push(x);
        }
    }
    if !quoted && !data.is_empty() && r == row && c == col {
        String::from_utf8(cell).map_err(|_| invalid())
    } else {
        Err(invalid())
    }
}

fn source_part(source: &Value, bytes: &[u8]) -> Result<Option<Value>> {
    let Some(encoded) = source["objectId"]
        .as_str()
        .and_then(|x| x.strip_prefix("kx-part:"))
    else {
        return Ok(None);
    };
    let parts: Vec<_> = encoded.split(':').collect();
    if parts.len() != 3 || !id(parts[2]) {
        return Err(invalid());
    }
    let position = parts[1].parse::<usize>().map_err(|_| invalid())?;
    if position == 0 {
        return Err(invalid());
    }
    let path = s(source, "path")?.to_ascii_lowercase();
    match parts[0] {
        "pdf" if path.ends_with(".pdf") => Ok(Some(json!({"kind":"pdf-page","page":position}))),
        "pptx" if path.ends_with(".pptx") => {
            Ok(Some(json!({"kind":"presentation-slide","slide":position})))
        }
        "ipynb" | "output" if path.ends_with(".ipynb") => {
            let nb: Value = serde_json::from_slice(bytes).map_err(|_| invalid())?;
            let cell = nb["cells"].get(position - 1).ok_or_else(invalid)?;
            let mut part = json!({"kind":"notebook-cell","position":position,"cellId":cell["id"],"cellType":cell["cell_type"]});
            if parts[0] == "output" {
                part["runId"] = json!(parts[2]);
            }
            Ok(Some(part))
        }
        _ => Err(invalid()),
    }
}

fn selector(range: &Value, node: &Value, source: &Value, bytes: Option<&[u8]>) -> Result<Value> {
    match s(range, "kind")? {
        "table-cell" if node["type"] == "sheet" => {
            let (r, c) = (offset(range, "row")?, offset(range, "column")?);
            let ext = s(source, "path")?.to_ascii_lowercase();
            if !ext.ends_with(".csv") && !ext.ends_with(".tsv") {
                return Err(invalid());
            }
            let text = csv_cell(
                bytes.ok_or_else(invalid)?,
                r,
                c,
                if ext.ends_with(".tsv") { b'\t' } else { b',' },
            )?;
            if text.len() > 16000 {
                return Err("Selected cell is too large.".into());
            }
            Ok(json!({"kind":"table-cell","row":r,"column":c,"text":text}))
        }
        "table-range" | "xlsx-range" if node["type"] == "sheet" => {
            let path = s(source, "path")?.to_ascii_lowercase();
            let (r0, r1) = (offset(range, "firstRow")?, offset(range, "lastRow")?);
            let (c0, c1) = (offset(range, "firstColumn")?, offset(range, "lastColumn")?);
            if r1 < r0 || c1 < c0 || c0 == 0 {
                return Err(invalid());
            }
            let raw = bytes.ok_or_else(invalid)?;
            if range["kind"] == "xlsx-range" {
                let sheet = s(range, "sheet")?;
                if !path.ends_with(".xlsx")
                    || !raw.starts_with(b"PK")
                    || r0 == 0
                    || r1 > 1_048_576
                    || c1 > 16_384
                    || sheet.is_empty()
                    || sheet.chars().count() > 31
                    || sheet.chars().any(char::is_control)
                {
                    return Err(invalid());
                }
                return Ok(
                    json!({"kind":"xlsx-range","sheet":sheet,"firstRow":r0,"lastRow":r1,"firstColumn":c0,"lastColumn":c1,"scope":"pinned-workbook-coordinates"}),
                );
            }
            let delimiter = if path.ends_with(".tsv") {
                b'\t'
            } else if path.ends_with(".csv") {
                b','
            } else {
                return Err(invalid());
            };
            // Store logical coordinates in the source version. Bound extraction to keep a large range inexpensive.
            let first = csv_cell(raw, r0, c0, delimiter)?;
            let last = csv_cell(raw, r1, c1, delimiter)?;
            Ok(
                json!({"kind":"table-range","firstRow":r0,"lastRow":r1,"firstColumn":c0,"lastColumn":c1,"rowBase":0,"columnBase":1,"firstValue":first.chars().take(2000).collect::<String>(),"lastValue":last.chars().take(2000).collect::<String>()}),
            )
        }
        "trace-range" if node["type"] == "sheet" => {
            let trace = &node["data"]["properties"]["kosmoxTrace"];
            let rows = trace["rows"].as_array().ok_or_else(invalid)?;
            let (start, end) = (offset(range, "start")?, offset(range, "end")?);
            let selected = rows
                .get(start..=end)
                .filter(|part| !part.is_empty())
                .ok_or_else(invalid)?;
            Ok(
                json!({"kind":"trace-range","sessionId":s(trace,"sessionId")?,"runtime":s(trace,"runtime")?,"start":start,"end":end,"rows":selected,"scope":"canvas-session-snapshot"}),
            )
        }
        "code-range" if node["type"] == "code-sandbox" || node["type"] == "sheet" => {
            let bytes = bytes.ok_or_else(invalid)?;
            let mut notebook_source = String::new();
            let text = if let Some(part) = source_part(source, bytes)? {
                if part["kind"] != "notebook-cell" || !part["runId"].is_null() {
                    return Err("Select the complete output to reference an execution.".into());
                }
                let nb: Value = serde_json::from_slice(bytes).map_err(|_| invalid())?;
                let cell = &nb["cells"][offset(&part, "position")? - 1]["source"];
                if let Some(s) = cell.as_str() {
                    notebook_source.push_str(s)
                } else {
                    for line in cell.as_array().ok_or_else(invalid)? {
                        notebook_source.push_str(line.as_str().ok_or_else(invalid)?);
                    }
                }
                notebook_source.as_str()
            } else {
                std::str::from_utf8(bytes).map_err(|_| invalid())?
            };
            let text = text
                .trim_start_matches('\u{feff}')
                .replace("\r\n", "\n")
                .replace('\r', "\n");
            let (start, end) = (offset(range, "start")?, offset(range, "end")?);
            if end <= start || end - start > 16000 {
                return Err(invalid());
            }
            let utf16: Vec<_> = text.encode_utf16().collect();
            let slice = utf16.get(start..end).ok_or_else(invalid)?;
            let excerpt = String::from_utf16(slice).map_err(|_| invalid())?;
            // The surface can contain unsaved edits. Never attach those offsets to a different file.
            if s(range, "text")? != excerpt {
                return Err("Code selection differs from the pinned file revision.".into());
            }
            Ok(
                json!({"kind":"code-range","offsetUnit":"utf16","start":start,"end":end,
                "startLine":1+utf16[..start].iter().filter(|n|**n==10).count(),
                "endLine":1+utf16[..end].iter().filter(|n|**n==10).count(),"text":excerpt}),
            )
        }
        "image-roi" if node["type"] == "image" => {
            let (x, y, w, h) = (
                offset(range, "x")?,
                offset(range, "y")?,
                offset(range, "width")?,
                offset(range, "height")?,
            );
            let (iw, ih) = (offset(source, "width")?, offset(source, "height")?);
            if offset(range, "imageWidth")? != iw
                || offset(range, "imageHeight")? != ih
                || w == 0
                || h == 0
                || x.checked_add(w).is_none_or(|n| n > iw)
                || y.checked_add(h).is_none_or(|n| n > ih)
            {
                return Err(invalid());
            }
            Ok(
                json!({"kind":"image-roi","unit":"px","x":x,"y":y,"width":w,"height":h,"imageWidth":iw,"imageHeight":ih}),
            )
        }
        "text-selection" => {
            let body = node["content"].as_str().unwrap_or("");
            let selected = s(range, "text")?;
            if selected.is_empty() || selected.len() > 16000 || !body.contains(selected) {
                return Err(invalid());
            }
            Ok(json!({"kind":"text-selection","text":selected,"scope":"canvas-text"}))
        }
        _ => Err(invalid()),
    }
}

fn freeze(
    scene: &Scene,
    selection: &Selection,
    mut pin: impl FnMut(&str, &str) -> Result<Vec<u8>>,
) -> Result<(Vec<Value>, Vec<Value>)> {
    let mut members: BTreeSet<String> = selection.nodes.iter().cloned().collect();
    let mut edge_ids: BTreeSet<String> = selection.edges.iter().cloned().collect();
    for (eid, edge) in &scene.edges {
        if ["source", "target"].iter().all(|k| {
            edge[*k]["nodeId"]
                .as_str()
                .is_some_and(|id| members.contains(id))
        }) {
            edge_ids.insert(eid.clone());
        }
    }
    let mut edges = Vec::new();
    for eid in &edge_ids {
        let e = scene.edges.get(eid).ok_or_else(invalid)?;
        for end in ["source", "target"] {
            if let Some(id) = e[end]["nodeId"].as_str() {
                members.insert(id.into());
            }
        }
        let mut edge = json!({"id":eid,"source":e["source"],"target":e["target"],"label":e["content"]});
        if let Some(link)=e["data"].get("kosmoxRelation") {
            let endpoint = |side:&str| e[side]["nodeId"].as_str().and_then(|id|scene.nodes.get(id))
                .and_then(|node|node["data"]["properties"].get("kosmoxDomain"));
            if matches!(link["kind"].as_str(),Some("links"|"evidence"|"next"|"revises"))
                && endpoint("source")==Some(&link["source"]) && endpoint("target")==Some(&link["target"]) {
                edge["domainRelation"] = link.clone();
            }
        }
        edges.push(edge);
    }
    if members.len() > MAX_ITEMS
        || edges.len() > MAX_ITEMS
        || selection
            .anchors
            .iter()
            .any(|a| !members.contains(&a.node_id))
    {
        return Err(invalid());
    }
    let mut refs = Vec::new();
    for id in members {
        let n = scene.nodes.get(&id).ok_or_else(invalid)?;
        let binding = &n["data"]["properties"]["kosmoxSource"];
        let mut item =
            json!({"nodeId":id,"nodeType":n["type"],"label":n["data"]["label"]["markdown"]});
        if let Some(domain)=n["data"]["properties"].get("kosmoxDomain") {
            item["domainRef"]=domain.clone();
        }
        let trace = &n["data"]["properties"]["kosmoxTrace"];
        if let Some(rows) = trace["rows"].as_array() {
            item["sessionTrace"] = json!({"runtime":s(trace,"runtime")?,"sessionId":s(trace,"sessionId")?,"rowCount":rows.len(),"scope":"canvas-session-snapshot"});
        }
        let bytes = if !binding.is_null() {
            let path = s(binding, "path")?;
            let revision = s(binding, "revision")?;
            let b = pin(path, revision)?;
            item["material"] =
                json!({"path":path,"revision":revision,"mime":binding["mime"],"bytes":b.len()});
            if let Some(part) = source_part(binding, &b)? {
                item["part"] = part;
            }
            Some(b)
        } else {
            None
        };
        let anchors = selection
            .anchors
            .iter()
            .filter(|a| a.node_id == id)
            .map(|a| {
                if let Some(revision) = &a.revision {
                    if binding["revision"].as_str() != Some(revision.as_str()) {
                        return Err("A selected material changed. Select its range again.".into());
                    }
                }
                selector(&a.selector, n, binding, bytes.as_deref())
            })
            .collect::<Result<Vec<_>>>()?;
        if anchors.is_empty() {
            if let Some(content) = n["content"].as_str() {
                item["text"] = json!(content.chars().take(4000).collect::<String>());
            }
        } else {
            item["anchors"] = json!(anchors);
        }
        item["geometry"] = json!({"x":n["x"],"y":n["y"],"w":n["w"],"h":n["h"],"angle":n["angle"]});
        if n["type"] == "ink" {
            item["ink"] = n["data"]["ink"].clone();
        }
        refs.push(item);
    }
    Ok((refs, edges))
}

fn existing(db: &rusqlite::Connection, request: &str, fingerprint: &str) -> Result<Option<Value>> {
    let value: Option<(String, String)> = db
        .query_row(
            "SELECT fingerprint,body FROM context_blocks WHERE request=?1",
            [request],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(db_err)?;
    match value {
        Some((f, _)) if f != fingerprint => {
            Err("Canvas request ID was already used for another selection.".into())
        }
        Some((_, body)) => Ok(Some(serde_json::from_str(&body).map_err(|_| invalid())?)),
        None => Ok(None),
    }
}

pub fn create(
    store: &CanvasStore,
    project: &str,
    work: &str,
    page: &str,
    revision: u64,
    request: &str,
    selection: Selection,
) -> Result<Value> {
    if revision == 0
        || !id(request)
        || selection.nodes.len() + selection.edges.len() == 0
        || selection.nodes.len() + selection.edges.len() > MAX_ITEMS
        || selection.anchors.len() > MAX_ITEMS
        || selection
            .nodes
            .iter()
            .chain(&selection.edges)
            .any(|v| !id(v))
    {
        return Err(invalid());
    }
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(
            serde_json::to_vec(&(project, work, page, revision, &selection))
                .map_err(|_| invalid())?
        )
    );
    let mut db = store.connection()?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS context_blocks(block_id TEXT PRIMARY KEY, request TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, body TEXT NOT NULL)").map_err(db_err)?;
    if let Some(body) = existing(&db, request, &fingerprint)? {
        return Ok(body);
    }
    let envelope = store.page(page, Some(revision))?;
    let scene = Scene::from_page(&envelope["document"], &format!("kx-{work}.{page}"))?;
    let (mut refs, edges) = freeze(&scene, &selection, |p, r| store.pin_matching(p, r))?;
    for item in &mut refs {
        if let Some(domain)=item.get("domainRef") {
            let valid_revision=domain["revision"].as_u64().is_some() ||
                domain["revision"].as_str().is_some_and(id);
            if domain["schema"]!="kosmox.domain-ref/1" || domain["workId"]!=work ||
                domain["projectId"]!=store.project_id() || domain["copyId"]!=store.copy_id() ||
                !domain["id"].as_str().is_some_and(id) || !valid_revision ||
                !matches!(domain["kind"].as_str(),Some("focus"|"decision"|"action"|"question"|"result"|"step"|"run"|"change"|"material")) {
                return Err("Research object reference does not match the Work or working copy.".into());
            }
        }
        if let Some(run) = item["part"]["runId"].as_str() {
            let source = &item["material"];
            let result:Option<String>=db.query_row("SELECT result FROM canvas_cell_runs WHERE id=?1 AND work=?2 AND path=?3 AND revision=?4 AND position=?5",
                params![run,work,s(source,"path")?,s(source,"revision")?,offset(&item["part"],"position")?],|r|r.get(0)).map_err(db_err)?;
            item["execution"] =
                serde_json::from_str(&result.ok_or_else(invalid)?).map_err(|_| invalid())?;
            item.as_object_mut().unwrap().remove("text");
        }
    }
    let mut body = json!({"schema":"kosmox.context-block/1","hostProjectId":project,"projectId":envelope["projectId"],
        "copyId":envelope["copyId"],"workId":work,"pageId":page,"pageRevision":revision,"refs":refs,"edges":edges});
    let canonical = body.to_string();
    if canonical.len() > MAX_BLOCK {
        return Err("The canvas selection is too large. Select a smaller group.".into());
    }
    let block = format!(
        "{:x}",
        Sha256::digest([canonical.as_bytes(), b"\0", request.as_bytes()].concat())
    );
    body["blockId"] = json!(block);
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(db_err)?;
    if let Some(body) = existing(&tx, request, &fingerprint)? {
        return Ok(body);
    }
    tx.execute(
        "INSERT INTO context_blocks(block_id,request,fingerprint,body) VALUES (?1,?2,?3,?4)",
        params![block, request, fingerprint, body.to_string()],
    )
    .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    Ok(body)
}

pub fn read(store: &CanvasStore, block: &str) -> Result<Value> {
    if block.len() != 64 || !block.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(invalid());
    }
    let db = store.connection()?;
    let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='context_blocks')",[],|r|r.get(0)).map_err(db_err)?;
    if !exists {
        return Err(invalid());
    }
    let body: Option<String> = db
        .query_row(
            "SELECT body FROM context_blocks WHERE block_id=?1",
            [block],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_err)?;
    serde_json::from_str(&body.ok_or_else(invalid)?).map_err(|_| invalid())
}
