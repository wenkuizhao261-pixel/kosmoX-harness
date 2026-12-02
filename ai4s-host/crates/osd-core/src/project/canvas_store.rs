//! Work-bound page history and content-addressed materials. Readers reconstruct each
//! archive from its original header, collection order and versioned rows, including
//! unknown renderer extensions. Repeated image bytes and unchanged oplog rows are
//! shared across revisions.
use super::research_service::Scope;
mod packed_rows;
mod publications;
use crate::{env::Env, kosmox_project::is_link};
pub use publications::Publication;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

const DOCUMENT_LIMIT: usize = 32 * 1024 * 1024;
const WORK_MATERIAL_LIMIT: usize = 8 * 1024 * 1024;
pub(crate) const PROJECT_MATERIAL_LIMIT: usize = 64 * 1024 * 1024;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn sha(b: &[u8]) -> String {
    format!("{:x}", Sha256::digest(b))
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS canvas_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1), project TEXT NOT NULL, copy TEXT NOT NULL, work TEXT NOT NULL, version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS canvas_objects(hash TEXT PRIMARY KEY, bytes BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS canvas_frames(page TEXT NOT NULL, rev INTEGER NOT NULL, metadata TEXT NOT NULL, names TEXT NOT NULL, PRIMARY KEY(page,rev));
CREATE TABLE IF NOT EXISTS canvas_rows(page TEXT NOT NULL, collection TEXT NOT NULL, source_key TEXT NOT NULL, rev INTEGER NOT NULL, position INTEGER NOT NULL, hash TEXT, PRIMARY KEY(page,collection,source_key,rev));
CREATE TABLE IF NOT EXISTS canvas_requests(id TEXT PRIMARY KEY, page TEXT NOT NULL, base INTEGER NOT NULL, hash TEXT NOT NULL, result INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS canvas_materials(path TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(path,hash));
CREATE TABLE IF NOT EXISTS canvas_material_heads(path TEXT PRIMARY KEY, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS canvas_events(seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, object TEXT NOT NULL, revision TEXT NOT NULL, at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')));
";

// All commands obtain this binding from Scope::open before inspecting either root.
pub struct CanvasStore {
    scope: Scope,
    project_board: bool,
    // The renderer uses the archive field workId as its board namespace.
    // A project board has a distinct namespace outside the set of Work IDs.
    work: String,
}

fn optional_meta(path: &Path) -> Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(m) if is_link(&m) => Err("Linked paths cannot be used in this Work.".into()),
        Ok(m) => Ok(Some(m)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(err(e)),
    }
}
fn ordinary_bytes(path: &Path, limit: usize) -> Result<Vec<u8>> {
    let info = optional_meta(path)?.ok_or("File unavailable.")?;
    if !info.is_file() || info.len() > limit as u64 {
        return Err("File type or size is unsupported.".into());
    }
    let mut bytes = Vec::with_capacity(info.len() as usize);
    fs::File::open(path)
        .map_err(err)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() > limit {
        return Err("File exceeds the supported size.".into());
    }
    Ok(bytes)
}
fn valid_page(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
fn valid_segment(s: &str) -> bool {
    let base = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    !s.is_empty()
        && !s.starts_with('.')
        && !s.ends_with([' ', '.'])
        && !s.eq_ignore_ascii_case("private")
        && !matches!(
            base.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        && !(base.len() == 4
            && (base.starts_with("COM") || base.starts_with("LPT"))
            && base.as_bytes()[3].is_ascii_digit())
        && !s.chars().any(|c| c.is_control() || "<>:\"|?*".contains(c))
}
fn public_path(input: &str) -> Result<String> {
    let rel = input.replace('\\', "/");
    if rel.len() > 2048 || !rel.split('/').all(valid_segment) || !supported(Path::new(&rel)) {
        return Err("Unsupported workspace path.".into());
    }
    Ok(rel)
}
fn supported(p: &Path) -> bool {
    matches!(
        p.extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "svg"
            | "csv"
            | "tsv"
            | "xlsx"
            | "py"
            | "js"
            | "ts"
            | "tsx"
            | "jsx"
            | "rs"
            | "c"
            | "cpp"
            | "r"
            | "jl"
            | "m"
            | "json"
            | "md"
            | "txt"
            | "yaml"
            | "yml"
            | "toml"
            | "css"
            | "tex"
            | "sh"
            | "ipynb"
            | "pdf"
            | "pptx"
    )
}
fn check_revision(s: &str) -> Result<()> {
    if s.len() != 64
        || !s
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("Invalid file revision.".into());
    }
    Ok(())
}
fn object(conn: &Connection, digest: &str, bytes: &[u8]) -> Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO canvas_objects(hash,bytes) VALUES(?1,?2)",
        params![digest, bytes],
    )
    .map_err(err)?;
    Ok(())
}
fn read_object(conn: &Connection, digest: &str) -> Result<Vec<u8>> {
    let bytes: Vec<u8> = conn
        .query_row(
            "SELECT bytes FROM canvas_objects WHERE hash=?",
            [digest],
            |r| r.get(0),
        )
        .map_err(err)?;
    if sha(&bytes) != digest {
        return Err("Stored content failed revision verification.".into());
    }
    Ok(bytes)
}

impl CanvasStore {
    pub fn open(env: &Env, project: &str, work: &str) -> Result<Self> {
        Ok(Self {
            scope: Scope::open(env, project, work).map_err(|e| e.message.to_owned())?,
            project_board: false,
            work: work.into(),
        })
    }
    pub fn open_project(env: &Env, project: &str) -> Result<Self> {
        let scope = Scope::open_project(env, project).map_err(|e| e.message.to_owned())?;
        let work = format!("project-{}", scope.copy_id);
        Ok(Self {
            scope,
            project_board: true,
            work,
        })
    }
    fn material_limit(&self) -> usize {
        if self.project_board { PROJECT_MATERIAL_LIMIT } else { WORK_MATERIAL_LIMIT }
    }
    pub fn board_key(&self) -> &str {
        &self.work
    }
    pub fn project_id(&self) -> &str {
        &self.scope.project_id
    }
    pub fn copy_id(&self) -> &str {
        &self.scope.copy_id
    }
    fn work_root(&self) -> PathBuf {
        if self.project_board {
            self.scope.records.join(".kosmox")
        } else {
            self.scope.records.join(".kosmox/works").join(&self.work)
        }
    }
    fn database_path(&self) -> Result<PathBuf> {
        let dir = self.work_root();
        let name = if self.project_board {
            format!("project-canvas-{}.sqlite", self.copy_id())
        } else {
            "collaboration.sqlite".into()
        };
        for suffix in ["", "-journal", "-wal", "-shm"] {
            if optional_meta(&dir.join(format!("{name}{suffix}")))?.is_some_and(|m| !m.is_file()) {
                return Err("Invalid canvas storage file.".into());
            }
        }
        Ok(dir.join(name))
    }
    fn verify_binding(&self, conn: &Connection) -> Result<()> {
        let valid:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM canvas_identity WHERE singleton=1 AND project=? AND copy=? AND work=? AND version=1)",params![self.scope.project_id,self.scope.copy_id,self.work],|r|r.get(0)).map_err(err)?;
        if !valid {
            return Err("Collaboration store binding or schema mismatch.".into());
        }
        Ok(())
    }
    fn read_connection(&self) -> Result<Option<Connection>> {
        // A read of an unopened board, including a legacy Work, must not initialize a database.
        let path = self.database_path()?;
        if optional_meta(&path)?.is_none() { return Ok(None); }
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
        conn.busy_timeout(Duration::from_secs(5)).map_err(err)?;
        self.verify_binding(&conn)?;
        Ok(Some(conn))
    }
    pub fn connection(&self) -> Result<Connection> {
        let mut conn = Connection::open(self.database_path()?).map_err(err)?;
        conn.busy_timeout(Duration::from_secs(5)).map_err(err)?;
        // Open initialized databases without an exclusive write transaction.
        let initialized:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='canvas_identity')",[],|r|r.get(0)).map_err(err)?;
        if !initialized {
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(err)?;
            tx.execute_batch(SCHEMA).map_err(err)?;
            tx.execute(
                "INSERT OR IGNORE INTO canvas_identity VALUES(1,?,?,?,1)",
                params![self.scope.project_id, self.scope.copy_id, self.work],
            )
            .map_err(err)?;
            tx.commit().map_err(err)?;
        }
        self.verify_binding(&conn)?;
        Ok(conn)
    }
    fn is_doc(&self, v: &Value, page: &str) -> bool {
        v["schema"] == "kosmox.dim0.archive/1"
            && v["workId"] == self.work
            && v["pageId"] == page
            && v["collections"].is_array()
    }
    fn envelope(&self, page: &str, rev: u64, document: Value) -> Value {
        json!({"schema":"kosmox.dim0.page/1","projectId":self.scope.project_id,"copyId":self.scope.copy_id,"workId":self.work,"pageId":page,"revision":rev,"document":document})
    }
    fn legacy(&self, page: &str) -> Result<Option<Value>> {
        if self.project_board { return Ok(None); }
        if !valid_page(page) {
            return Err("Invalid page.".into());
        }
        let dir = self.work_root().join("dim0");
        if optional_meta(&dir)?.is_none() {
            return Ok(None);
        }
        let path = dir.join(format!("page-{page}.json"));
        if optional_meta(&path)?.is_none() {
            return Ok(None);
        }
        let v: Value =
            serde_json::from_slice(&ordinary_bytes(&path, DOCUMENT_LIMIT)?).map_err(err)?;
        if v["schema"] != "kosmox.dim0.page/1"
            || v["projectId"] != self.scope.project_id
            || v["copyId"] != self.scope.copy_id
            || v["workId"] != self.work
            || v["pageId"] != page
            || !v["revision"].is_u64()
            || !self.is_doc(&v["document"], page)
        {
            return Err("Mismatched legacy canvas document.".into());
        }
        Ok(Some(v))
    }
    pub fn page(&self, page: &str, revision: Option<u64>) -> Result<Value> {
        if !valid_page(page) {
            return Err("Invalid page.".into());
        }
        let connection = self.read_connection()?;
        let current = connection.as_ref().map(|conn| head_revision(conn, page)).transpose()?.flatten();
        let (Some(conn), Some(head)) = (connection, current) else {
            let v = self
                .legacy(page)?
                .unwrap_or_else(|| self.envelope(page, 0, Value::Null));
            if revision.is_some_and(|r| v["revision"].as_u64() != Some(r)) {
                return Err("Page revision unavailable.".into());
            }
            return Ok(v);
        };
        let rev = revision.unwrap_or(head);
        let (meta, names): (String, String) = conn
            .query_row(
                "SELECT metadata,names FROM canvas_frames WHERE page=? AND rev=?",
                params![page, rev],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(err)?
            .ok_or("Page revision unavailable.")?;
        let mut doc: Value = serde_json::from_str(&meta).map_err(err)?;
        let ordered: Vec<String> = serde_json::from_str(&names).map_err(err)?;
        let mut by_name = BTreeMap::<String, Vec<(i64, Value)>>::new();
        for ((name, key), (position, digest)) in current_rows(&conn, page, rev)? {
            let key: Value = serde_json::from_str(&key).map_err(err)?;
            let val = packed_rows::unpack(&conn, &read_object(&conn, &digest)?)?;
            by_name
                .entry(name)
                .or_default()
                .push((position, json!([key, val])));
        }
        let mut collections = Vec::new();
        for name in ordered {
            let mut rows = by_name.remove(&name).unwrap_or_default();
            rows.sort_unstable_by_key(|(i, _)| *i);
            collections.push(json!([
                name,
                rows.into_iter().map(|(_, r)| r).collect::<Vec<_>>()
            ]));
        }
        doc["collections"] = Value::Array(collections);
        let mut record = self.envelope(page, rev, doc);
        let lifecycle:Option<String>=conn.query_row("SELECT kind FROM canvas_events WHERE object=? AND kind IN ('page.archived','page.restored') AND CAST(revision AS INTEGER)<=? ORDER BY seq DESC LIMIT 1",params![page,rev],|row|row.get(0)).optional().map_err(err)?;
        if lifecycle.as_deref() == Some("page.archived") {
            record["archived"] = Value::Bool(true);
        }
        Ok(record)
    }
    pub fn pages(&self) -> Result<Vec<String>> {
        let mut pages = BTreeSet::<String>::new();
        let connection = self.read_connection()?;
        if let Some(conn) = &connection {
            let mut stmt = conn.prepare("SELECT DISTINCT page FROM canvas_frames").map_err(err)?;
            let rows = stmt.query_map([], |r| r.get(0)).map_err(err)?;
            for row in rows {
                pages.insert(row.map_err(err)?);
            }
        }
        let dir = self.work_root().join("dim0");
        if !self.project_board && optional_meta(&dir)?.is_some() {
            for item in fs::read_dir(dir).map_err(err)? {
                let entry = item.map_err(err)?;
                let name = entry.file_name();
                if let Some(id) = name
                    .to_str()
                    .and_then(|n| n.strip_prefix("page-"))
                    .and_then(|n| n.strip_suffix(".json"))
                {
                    if valid_page(id) && optional_meta(&entry.path())?.is_some_and(|m| m.is_file())
                    {
                        pages.insert(id.to_owned());
                    }
                }
            }
        }
        if let Some(conn) = &connection {
            for page in tx_catalogue_archives(conn)? {
                pages.remove(&page);
            }
        }
        Ok(pages.into_iter().collect())
    }
    /// Each lifecycle revision keeps the original page document. This allows
    /// references to an archived page to resolve through its pinned revision.
    pub fn set_archived(
        &self,
        page: &str,
        expected: u64,
        request: &str,
        archived: bool,
    ) -> Result<u64> {
        if !valid_page(page)
            || request.is_empty()
            || request.len() > 200
            || request.chars().any(char::is_control)
            || expected >= i64::MAX as u64
        {
            return Err("Invalid canvas lifecycle command.".into());
        }
        let action = if archived {
            "page.archived"
        } else {
            "page.restored"
        };
        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        if let Some(revision) = request_receipt(&tx, request, page, expected, action)? {
            return Ok(revision);
        }
        let current = self.import_base(&tx, page)?.ok_or("Page unavailable.")?;
        if current != expected {
            return Err("The canvas was changed in another window. Reopen the page.".into());
        }
        if archived == is_archived(&tx, page)? {
            return Err("Page is already in the requested lifecycle state.".into());
        }
        let next = expected + 1;
        tx.execute("INSERT INTO canvas_frames(page,rev,metadata,names) SELECT page,?,metadata,names FROM canvas_frames WHERE page=? AND rev=?",
            params![next,page,expected]).map_err(err)?;
        tx.execute(
            "INSERT INTO canvas_requests VALUES(?,?,?,?,?)",
            params![request, page, expected, action, next],
        )
        .map_err(err)?;
        event(&tx, action, page, &next.to_string())?;
        tx.commit().map_err(err)?;
        Ok(next)
    }
    fn import_base(&self, tx: &Transaction, page: &str) -> Result<Option<u64>> {
        if let Some(head) = head_revision(tx, page)? {
            return Ok(Some(head));
        }
        if let Some(old) = self.legacy(page)? {
            let rev = old["revision"].as_u64().ok_or("Invalid legacy revision.")?;
            store_frame(tx, page, None, rev, &old["document"])?;
            return Ok(Some(rev));
        }
        Ok(None)
    }

    /// Import at the archived revision. Leave the legacy bytes in place for recovery.
    pub fn migrate_pages(&self) -> Result<Value> {
        let mut processed = Vec::new();
        for page in self.pages()? {
            let mut conn = self.connection()?;
            let tx = conn
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(err)?;
            let in_store = head_revision(&tx, &page)?.is_some();
            let revision = self
                .import_base(&tx, &page)?
                .ok_or("Page unavailable during migration.")?;
            let old = self.legacy(&page)?;
            tx.commit().map_err(err)?;
            if let Some(base) = old {
                let baseline = base["revision"]
                    .as_u64()
                    .ok_or("Legacy revision unavailable.")?;
                let historical = self.page(&page, Some(baseline))?;
                if historical["document"] != base["document"] {
                    return Err("The legacy page has diverged from its imported baseline.".into());
                }
            }
            processed.push(json!({"pageId":page,"revision":revision,"existing":in_store}));
        }
        Ok(json!({"schema":"kosmox.canvas.migration/1","workId":self.work,"pages":processed}))
    }

    /// Emit the legacy shape to an unused local folder. Retain all canonical revisions in the database.
    pub fn export_legacy_pages(&self, destination: &Path) -> Result<Value> {
        if !destination.is_absolute() {
            return Err("Provide an absolute output directory.".into());
        }
        let parent = destination
            .parent()
            .ok_or("Choose an output folder.")?
            .canonicalize()
            .map_err(err)?;
        let name = destination.file_name().ok_or("Choose an output folder.")?;
        let dest = parent.join(name);
        if dest.starts_with(self.work_root()) || fs::symlink_metadata(&dest).is_ok() {
            return Err("Choose a new recovery directory outside this Work's records.".into());
        }
        let staging = parent.join(format!(
            ".kosmox-recovery-{}",
            crate::runtime::random_hex(12)
        ));
        fs::create_dir(&staging).map_err(err)?;
        let mut files = Vec::new();
        for page in self.pages()? {
            let doc = self.page(&page, None)?;
            let legacy = json!({"schema":"kosmox.dim0.page/1","workId":self.work,"projectId":self.scope.project_id,
                 "copyId":self.scope.copy_id,"pageId":page,"revision":doc["revision"],"document":doc["document"]});
            let bytes = serde_json::to_vec(&legacy).map_err(err)?;
            let filename = format!("page-{page}.json");
            fs::write(staging.join(&filename), &bytes).map_err(err)?;
            files.push(json!({"file":filename,"sha256":sha(&bytes),"revision":doc["revision"]}));
        }
        let receipt = json!({"schema":"kosmox.canvas.recovery/1","projectId":self.scope.project_id,"copyId":self.scope.copy_id,"workId":self.work,"files":files});
        fs::write(
            staging.join("recovery.json"),
            serde_json::to_vec(&receipt).map_err(err)?,
        )
        .map_err(err)?;
        fs::rename(&staging, &dest).map_err(err)?;
        Ok(receipt)
    }
    pub fn save(
        &self,
        page: &str,
        expected: u64,
        doc: &Value,
        request: Option<&str>,
    ) -> Result<u64> {
        if !valid_page(page) || !self.is_doc(doc, page) {
            return Err("Invalid canvas page or document.".into());
        }
        if expected >= i64::MAX as u64 {
            return Err("Invalid page revision.".into());
        }
        let serialized = serde_json::to_vec(doc).map_err(err)?;
        if serialized.len() > DOCUMENT_LIMIT {
            return Err("Canvas exceeds the page size limit.".into());
        }
        let digest = sha(&serialized);
        let default_id = format!("save:{page}:{expected}:{digest}");
        let request = request.unwrap_or(&default_id);
        if request.is_empty() || request.len() > 200 || request.chars().any(char::is_control) {
            return Err("Invalid request ID.".into());
        }
        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        if let Some(rev) = request_receipt(&tx, request, page, expected, &digest)? {
            return Ok(rev);
        }
        let base = self.import_base(&tx, page)?;
        if is_archived(&tx, page)? {
            return Err("Restore the archived page before editing.".into());
        }
        if base.unwrap_or(0) != expected {
            return Err("The canvas was changed in another window. Reopen the page.".into());
        }
        let next = expected + 1;
        store_frame(&tx, page, base, next, doc)?;
        tx.execute(
            "INSERT INTO canvas_requests VALUES(?,?,?,?,?)",
            params![request, page, expected, digest, next],
        )
        .map_err(err)?;
        event(&tx, "page.saved", page, &next.to_string())?;
        tx.commit().map_err(err)?;
        Ok(next)
    }
    pub fn material_path(&self, path: &str) -> Result<PathBuf> {
        let rel = public_path(path)?;
        let mut file = self.scope.workspace.clone();
        for part in rel.split('/') {
            file.push(part);
            optional_meta(&file)?.ok_or("Workspace file unavailable.")?;
        }
        if !optional_meta(&file)?.is_some_and(|m| m.is_file() && m.len() <= self.material_limit() as u64) {
            return Err("File type or size is unsupported.".into());
        }
        Ok(file)
    }
    fn read_path(&self, rel: &str) -> Result<Vec<u8>> {
        ordinary_bytes(&self.material_path(rel)?, self.material_limit())
    }
    pub fn read_workspace_material(&self, path: &str) -> Result<Vec<u8>> {
        self.read_path(&public_path(path)?)
    }
    /// Store an explicitly supplied file at the project root. Publishing complete
    /// bytes without clobbering makes an identical import safe to replay.
    pub fn import_material(&self, name: &str, bytes: &[u8]) -> Result<Value> {
        if !self.project_board || name.contains(['/', '\\']) || name.len() > 240 || bytes.len() > self.material_limit() {
            return Err("Unsupported project file name or size.".into());
        }
        let rel = public_path(name)?;
        let digest = sha(bytes);
        let destination = self.scope.workspace.join(&rel);
        let same_file = || -> Result<()> {
            if self.read_path(&rel)? != bytes { return Err("A different file already has this name in the project.".into()); }
            Ok(())
        };
        if optional_meta(&destination)?.is_some() {
            same_file()?;
        } else {
            let mut staged = tempfile::Builder::new().prefix(".canvas-import-")
                .tempfile_in(&self.scope.workspace).map_err(err)?;
            staged.write_all(bytes).map_err(err)?;
            staged.as_file().sync_all().map_err(err)?;
            match staged.persist_noclobber(&destination) {
                Ok(_) => (),
                Err(e) if e.error.kind() == ErrorKind::AlreadyExists => same_file()?,
                Err(e) => return Err(err(e.error)),
            }
        }
        self.pin(&rel, bytes, &digest)?;
        Ok(json!({"path":rel,"revision":digest,"bytes":bytes.len()}))
    }
    /// Caller must hold authorization for this particular native dropped file.
    pub fn import_selected_path(&self, path: &Path) -> Result<Value> {
        if !path.is_absolute() { return Err("Invalid selected file.".into()); }
        let name = path.file_name().and_then(|v| v.to_str()).ok_or("Invalid file name.")?;
        public_path(name)?;
        let bytes = ordinary_bytes(path, self.material_limit())?;
        self.import_material(name, &bytes)
    }
    fn pin(&self, rel: &str, bytes: &[u8], digest: &str) -> Result<()> {
        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        object(&tx, digest, bytes)?;
        tx.execute(
            "INSERT OR IGNORE INTO canvas_materials VALUES(?,?)",
            params![rel, digest],
        )
        .map_err(err)?;
        let changed=tx.execute("INSERT INTO canvas_material_heads VALUES(?,?) ON CONFLICT(path) DO UPDATE SET hash=excluded.hash WHERE hash<>excluded.hash",params![rel,digest]).map_err(err)?;
        if changed != 0 {
            event(&tx, "material.observed", rel, digest)?;
        }
        tx.commit().map_err(err)
    }
    pub fn material(&self, path: &str) -> Result<Vec<u8>> {
        let rel = public_path(path)?;
        let bytes = self.read_path(&rel)?;
        self.pin(&rel, &bytes, &sha(&bytes))?;
        Ok(bytes)
    }
    pub fn register_material(&self, path: &str) -> Result<Value> {
        let rel = public_path(path)?;
        let bytes = self.material(&rel)?;
        Ok(self.material_descriptor(&rel, &sha(&bytes), bytes.len()))
    }
    pub fn describe_material(&self, path: &str, revision: &str) -> Result<Value> {
        let rel = public_path(path)?;
        let bytes = self.material_at(&rel, revision)?;
        Ok(self.material_descriptor(&rel, revision, bytes.len()))
    }
    fn material_descriptor(&self, path: &str, revision: &str, bytes: usize) -> Value {
        let identity = serde_json::to_vec(&(
            &self.scope.project_id,
            &self.scope.copy_id,
            &self.work,
            path,
        ))
        .expect("text tuple");
        let ext = Path::new(path)
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let (representation, mime) = match ext.as_str() {
            "csv" => ("table", "text/csv"),
            "tsv" => ("table", "text/tab-separated-values"),
            "xlsx" => ("table", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
            "png" => ("image", "image/png"),
            "jpg" | "jpeg" => ("image", "image/jpeg"),
            "gif" => ("image", "image/gif"),
            "webp" => ("image", "image/webp"),
            "svg" => ("image", "image/svg+xml"),
            "ipynb" => ("notebook", "application/x-ipynb+json"),
            "pdf" => ("document", "application/pdf"),
            "pptx" => (
                "presentation",
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            ),
            "json" => ("text", "application/json"),
            "md" => ("text", "text/markdown"),
            _ => ("text", "text/plain"),
        };
        json!({"schema":"kosmox.canvas.material/1","projectId":self.scope.project_id,"copyId":self.scope.copy_id,"workId":self.work,
            "materialId":sha(&identity),"path":path,"revision":{"kind":"sha256","value":revision},
            "representation":representation,"mime":mime,"bytes":bytes})
    }
    fn pinned(&self, rel: &str, digest: &str) -> Result<Option<Vec<u8>>> {
        let Some(conn) = self.read_connection()? else { return Ok(None); };
        let found: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM canvas_materials WHERE path=? AND hash=?)",
                params![rel, digest],
                |r| r.get(0),
            )
            .map_err(err)?;
        if found {
            Ok(Some(read_object(&conn, digest)?))
        } else {
            Ok(None)
        }
    }
    pub fn material_at(&self, path: &str, revision: &str) -> Result<Vec<u8>> {
        let rel = public_path(path)?;
        check_revision(revision)?;
        self.pinned(&rel, revision)?
            .ok_or_else(|| "Material revision unavailable in this Work.".into())
    }
    pub fn pin_matching(&self, path: &str, revision: &str) -> Result<Vec<u8>> {
        let rel = public_path(path)?;
        check_revision(revision)?;
        if let Some(bytes) = self.pinned(&rel, revision)? {
            return Ok(bytes);
        }
        let bytes = self.read_path(&rel)?;
        if sha(&bytes) != revision {
            return Err("The original material revision is unavailable.".into());
        }
        self.pin(&rel, &bytes, revision)?;
        Ok(bytes)
    }
    pub fn files(&self) -> Result<Vec<String>> {
        let mut dirs = std::collections::VecDeque::from([(self.scope.workspace.clone(), 0)]);
        let mut out = Vec::new();
        let mut visited = 0;
        while let Some((dir, depth)) = dirs.pop_front() {
            for entry in fs::read_dir(dir).map_err(err)?.flatten() {
                visited += 1;
                if visited > 4000 || out.len() >= 400 {
                    out.sort();
                    return Ok(out);
                }
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if !valid_segment(&name)
                    || matches!(name.as_ref(), "node_modules" | "target" | "__pycache__")
                {
                    continue;
                }
                let path = entry.path();
                let Ok(Some(info)) = optional_meta(&path) else {
                    continue;
                };
                if info.is_dir() && depth < 5 {
                    dirs.push_back((path, depth + 1));
                } else if info.is_file() && info.len() <= self.material_limit() as u64 && supported(&path)
                {
                    if let Ok(rel) = path.strip_prefix(&self.scope.workspace) {
                        out.push(rel.to_string_lossy().replace('\\', "/"));
                    }
                }
            }
        }
        out.sort();
        Ok(out)
    }
    pub fn changes(&self, after: u64, limit: usize) -> Result<Vec<Value>> {
        let Some(conn) = self.read_connection()? else { return Ok(Vec::new()); };
        let mut stmt=conn.prepare("SELECT seq,kind,object,revision,at FROM canvas_events WHERE seq>? ORDER BY seq LIMIT ?").map_err(err)?;
        let rows=stmt.query_map(params![after,limit.clamp(1,200)],|r|Ok(json!({"seq":r.get::<_,i64>(0)?,"kind":r.get::<_,String>(1)?,"object":r.get::<_,String>(2)?,"revision":r.get::<_,String>(3)?,"at":r.get::<_,String>(4)?}))).map_err(err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(err)
    }
}
fn request_receipt(
    conn: &Connection,
    id: &str,
    page: &str,
    base: u64,
    fingerprint: &str,
) -> Result<Option<u64>> {
    let row: Option<(String, u64, String, u64)> = conn
        .query_row(
            "SELECT page,base,hash,result FROM canvas_requests WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(err)?;
    match row {
        None => Ok(None),
        Some((p, b, h, result)) if p == page && base == b && h == fingerprint => Ok(Some(result)),
        _ => Err("Request ID was used with different arguments.".into()),
    }
}
fn is_archived(conn: &Connection, page: &str) -> Result<bool> {
    conn.query_row("SELECT coalesce((SELECT kind='page.archived' FROM canvas_events WHERE object=? AND kind IN ('page.archived','page.restored') ORDER BY seq DESC LIMIT 1),0)",[page],|r|r.get(0)).map_err(err)
}
fn tx_catalogue_archives(conn: &Connection) -> Result<Vec<String>> {
    let mut stmt=conn.prepare("SELECT object FROM (SELECT object,kind,row_number() OVER(PARTITION BY object ORDER BY seq DESC) n FROM canvas_events WHERE kind IN ('page.archived','page.restored')) WHERE n=1 AND kind='page.archived'").map_err(err)?;
    let rows = stmt.query_map([], |r| r.get(0)).map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
fn event(tx: &Transaction, kind: &str, object: &str, revision: &str) -> Result<()> {
    tx.execute(
        "INSERT INTO canvas_events(kind,object,revision) VALUES(?,?,?)",
        params![kind, object, revision],
    )
    .map_err(err)?;
    Ok(())
}
fn head_revision(conn: &Connection, page: &str) -> Result<Option<u64>> {
    conn.query_row(
        "SELECT max(rev) FROM canvas_frames WHERE page=?",
        [page],
        |r| r.get(0),
    )
    .map_err(err)
}
type Rows = BTreeMap<(String, String), (i64, String)>;
fn current_rows(conn: &Connection, page: &str, rev: u64) -> Result<Rows> {
    let mut stmt=conn.prepare("SELECT collection,source_key,position,hash FROM
      (SELECT collection,source_key,position,hash,row_number() OVER (PARTITION BY collection,source_key ORDER BY rev DESC) AS n
       FROM canvas_rows WHERE page=? AND rev<=?) WHERE n=1 AND hash IS NOT NULL").map_err(err)?;
    let it = stmt
        .query_map(params![page, rev], |r| {
            Ok(((r.get(0)?, r.get(1)?), (r.get(2)?, r.get(3)?)))
        })
        .map_err(err)?;
    it.collect::<rusqlite::Result<Rows>>().map_err(err)
}
fn store_frame(
    tx: &Transaction,
    page: &str,
    base: Option<u64>,
    revision: u64,
    doc: &Value,
) -> Result<()> {
    let mut old = match base {
        Some(b) => current_rows(tx, page, b)?,
        None => Rows::new(),
    };
    let mut names = vec![];
    let mut used = BTreeSet::new();
    for collection in doc["collections"]
        .as_array()
        .ok_or("Invalid archive collections.")?
    {
        let pair = collection
            .as_array()
            .filter(|a| a.len() == 2)
            .ok_or("Invalid collection entry.")?;
        let name = pair[0].as_str().ok_or("Invalid collection name.")?;
        if !used.insert(name) {
            return Err("Duplicate archive collection.".into());
        }
        names.push(name);
        let mut keys = BTreeSet::new();
        for (pos, row) in pair[1]
            .as_array()
            .ok_or("Invalid collection rows.")?
            .iter()
            .enumerate()
        {
            let entry = row
                .as_array()
                .filter(|a| a.len() == 2)
                .ok_or("Invalid archive row.")?;
            let key = serde_json::to_string(&entry[0]).map_err(err)?;
            if !keys.insert(key.clone()) {
                return Err("Duplicate archive key.".into());
            }
            let bytes = packed_rows::pack(tx, &entry[1])?;
            let hash = sha(&bytes);
            if old.remove(&(name.to_owned(), key.clone())) == Some((pos as i64, hash.clone())) {
                continue;
            }
            object(tx, &hash, &bytes)?;
            tx.execute(
                "INSERT INTO canvas_rows VALUES(?,?,?,?,?,?)",
                params![page, name, key, revision, pos as i64, hash],
            )
            .map_err(err)?;
        }
    }
    for ((name, key), _) in old {
        tx.execute(
            "INSERT INTO canvas_rows VALUES(?,?,?,?,-1,NULL)",
            params![page, name, key, revision],
        )
        .map_err(err)?;
    }
    let mut meta = doc.as_object().ok_or("Invalid archive header.")?.clone();
    meta.remove("collections");
    tx.execute(
        "INSERT INTO canvas_frames VALUES(?,?,?,?)",
        params![
            page,
            revision,
            serde_json::to_string(&meta).map_err(err)?,
            serde_json::to_string(&names).map_err(err)?
        ],
    )
    .map_err(err)?;
    Ok(())
}
