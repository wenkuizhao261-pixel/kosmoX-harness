use super::*;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Publication {
    pub page_id: String,
    pub object_id: String,
    pub sequence: u32,
    pub path: String,
    pub revision: Option<String>,
    pub session_id: String,
}

const FRAMES: &str = "CREATE TABLE IF NOT EXISTS agent_canvas_outputs (
  id INTEGER PRIMARY KEY, page TEXT NOT NULL, object_id TEXT NOT NULL, sequence INTEGER NOT NULL,
  path TEXT NOT NULL, hash TEXT NOT NULL, mime TEXT NOT NULL, session TEXT NOT NULL,
  UNIQUE(object_id,sequence)
); CREATE INDEX IF NOT EXISTS agent_canvas_by_page ON agent_canvas_outputs(page,id);";

impl CanvasStore {
    /// Publish independently of a renderer. Pin bytes and issue the source receipt
    /// in one transaction, so subscribers cannot see an unreadable revision.
    pub fn publish(&self, input: Publication) -> Result<Value> {
        let Publication {
            page_id,
            object_id,
            sequence,
            path,
            revision,
            session_id,
        } = input;
        if !valid_page(&page_id)
            || !valid_page(&object_id)
            || sequence == 0
            || session_id.is_empty()
            || session_id.len() > 256
        {
            return Err("Invalid canvas destination or session.".into());
        }
        let rel = public_path(&path)?;
        // The host sets the native session at tool execution. CLI callers must
        // supply an actual binding from this Work; a prompt-supplied string alone
        // cannot establish the publication's session reference.
        let encoded = format!(
            "{}\n",
            serde_json::to_string_pretty(&["opencode", &session_id]).map_err(err)?
        );
        let sid = sha(encoded.as_bytes());
        let sessions = self.work_root().join("sessions");
        let bound = sessions.join(&sid[..32]);
        for dir in [&sessions, &bound] {
            if !optional_meta(dir)?.is_some_and(|m| m.is_dir()) {
                return Err("Session is not bound to this Work.".into());
            }
        }
        let receipt: Value =
            serde_json::from_slice(&ordinary_bytes(&bound.join("record.json"), 64 * 1024)?)
                .map_err(err)?;
        if receipt["project_id"] != self.scope.project_id
            || receipt["work_id"] != self.work
            || receipt["session_id"] != sid[..32]
            || receipt["runtime"] != "opencode"
            || receipt["native_id"] != session_id
        {
            return Err("Session binding does not match this Work.".into());
        }
        if ["pdf", "pptx", "ipynb"].contains(
            &rel.rsplit('.')
                .next()
                .unwrap_or("")
                .to_ascii_lowercase()
                .as_str(),
        ) {
            return Err("Present document and Notebook excerpts from the workstation.".into());
        }
        let fixed_file = if let Some(expected) = revision.as_deref() {
            check_revision(expected)?;
            if let Some(pinned) = self.pinned(&rel, expected)? {
                pinned
            } else {
                let b = self.read_path(&rel)?;
                if sha(&b) != expected {
                    return Err("Source revision changed.".into());
                }
                b
            }
        } else {
            self.read_path(&rel)?
        };
        let hash = sha(&fixed_file);
        let material = self.material_descriptor(&rel, &hash, fixed_file.len());
        let mime = material["mime"].as_str().ok_or("Missing material type.")?;
        let mut conn = self.connection()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        tx.execute_batch(FRAMES).map_err(err)?;
        let previous:Option<(String,u32,String,String,String,String,i64)>=tx.query_row(
            "SELECT page,sequence,path,hash,mime,session,id FROM agent_canvas_outputs WHERE object_id=? ORDER BY sequence DESC LIMIT 1",
            [&object_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?))).optional().map_err(err)?;
        let first = previous.is_none();
        if let Some((p, prior, source, prior_hash, prior_mime, author, cursor)) = previous {
            if p != page_id || author != session_id || prior_mime != mime {
                return Err("Candidate belongs to a different page, session or media type.".into());
            }
            if sequence == prior && source == rel && prior_hash == hash {
                return Ok(
                    json!({"pageId":page_id,"objectId":object_id,"sequence":sequence,"material":material,"cursor":cursor,"replayed":true}),
                );
            }
            if prior.checked_add(1) != Some(sequence) {
                return Err("Conflicting or out-of-order canvas stage.".into());
            }
        } else if sequence != 1 {
            return Err("Canvas stages start at one.".into());
        }
        if is_archived(&tx, &page_id)? {
            return Err("Restore the archived page before publishing.".into());
        }
        let base = self.import_base(&tx, &page_id)?;
        if base.is_none() {
            let doc = json!({"schema":"kosmox.dim0.archive/1","workId":self.work,"pageId":page_id,"collections":[]});
            store_frame(&tx, &page_id, None, 1, &doc)?;
            event(&tx, "page.opened", &page_id, "1")?;
        }
        object(&tx, &hash, &fixed_file)?;
        tx.execute(
            "INSERT OR IGNORE INTO canvas_materials VALUES(?,?)",
            params![rel, hash],
        )
        .map_err(err)?;
        tx.execute("INSERT INTO agent_canvas_outputs(page,object_id,sequence,path,hash,mime,session) VALUES(?,?,?,?,?,?,?)",
            params![page_id,object_id,sequence,rel,hash,mime,session_id]).map_err(err)?;
        let cursor = tx.last_insert_rowid();
        event(
            &tx,
            if first {
                "candidate.created"
            } else {
                "candidate.updated"
            },
            &object_id,
            &hash,
        )?;
        tx.commit().map_err(err)?;
        Ok(
            json!({"pageId":page_id,"objectId":object_id,"sequence":sequence,"material":material,"cursor":cursor,"replayed":false}),
        )
    }
    /// Only each candidate's latest stage should be reapplied after a UI restart.
    /// Historical stages and their fixed bytes still have their own durable receipts.
    pub fn publications(&self, page: &str, after: u64) -> Result<Value> {
        if !valid_page(page) {
            return Err("Invalid page.".into());
        }
        let Some(conn) = self.read_connection()? else {
            return Ok(json!({"pages":[],"frames":[]}));
        };
        let exists:bool=conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_canvas_outputs')",[],|r|r.get(0)).map_err(err)?;
        if !exists {
            return Ok(json!({"pages":[],"frames":[]}));
        }
        let mut stmt = conn
            .prepare("SELECT DISTINCT page FROM agent_canvas_outputs ORDER BY page")
            .map_err(err)?;
        let mut pages = vec![];
        for row in stmt.query_map([], |r| r.get::<_, String>(0)).map_err(err)? {
            let name = row.map_err(err)?;
            if !is_archived(&conn, &name)? {
                pages.push(name);
            }
        }
        let mut stmt=conn.prepare("SELECT id,object_id,sequence,path,hash,mime,session FROM agent_canvas_outputs o
            WHERE page=? AND id>? AND NOT EXISTS(SELECT 1 FROM agent_canvas_outputs n WHERE n.object_id=o.object_id AND n.sequence>o.sequence)
            ORDER BY id LIMIT 128").map_err(err)?;
        let frames=stmt.query_map(params![page,after],|r|Ok(json!({"cursor":r.get::<_,i64>(0)?,"objectId":r.get::<_,String>(1)?,
            "sequence":r.get::<_,u32>(2)?,"material":{"path":r.get::<_,String>(3)?,"revision":r.get::<_,String>(4)?,"mime":r.get::<_,String>(5)?},
            "sessionId":r.get::<_,String>(6)?}))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
        Ok(json!({"pages":pages,"frames":frames}))
    }
}
