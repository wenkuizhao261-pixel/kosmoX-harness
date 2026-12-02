//! Select Works by recorded activity before applying the dashboard's display limit.
//! Older record-only projects remain readable; terminal receipts take precedence over mtimes.
use super::{directory, is_link, read_json};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, io, path::Path};

/// A disposable profile-local cache. Directory membership, project binding and immutable
/// revision identity are always checked against the source. Dropping the index rebuilds it.
pub(crate) struct RecordIndex {
    db: Connection,
    scope: String,
}
impl RecordIndex {
    pub fn open(path:&Path, scope:String) -> Option<Self> {
        let dir=path.join("research-index");
        fs::create_dir_all(&dir).ok()?;
        directory(&dir).ok()?;
        let file=dir.join("records-v1.sqlite");
        for name in ["records-v1.sqlite","records-v1.sqlite-journal","records-v1.sqlite-wal","records-v1.sqlite-shm"]{
            if let Ok(m)=fs::symlink_metadata(dir.join(name)){if !m.is_file()||is_link(&m){return None}}
        }
        let db=Connection::open(file).ok()?;
        db.busy_timeout(std::time::Duration::from_millis(500)).ok()?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS records(scope TEXT,path TEXT,length INTEGER,stamp TEXT,value BLOB,
           PRIMARY KEY(scope,path)); BEGIN DEFERRED").ok()?;
        Some(Self{db,scope})
    }
    fn read(&self,path:&Path)->io::Result<Value>{
        let m=fs::symlink_metadata(path)?;
        if !m.is_file()||is_link(&m)||m.len()>2*1024*1024{return Err(super::err("Invalid research record"))}
        let k=path.to_string_lossy();
        let stamp=m.modified()?.duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos().to_string();
        let q=rusqlite::params![self.scope,k,m.len(),stamp];
        if let Ok(bytes)=self.db.query_row("SELECT value FROM records WHERE scope=? AND path=? AND length=? AND stamp=?",q,|r|r.get::<_,Vec<u8>>(0)){
            if let Ok(v)=serde_json::from_slice::<Value>(&bytes){
                if v.get("work_revision").is_none() || v.get("title").is_some() {return Ok(v);}
            }
        }
        let value=read_json(path)?;
        // Only locally bound research metadata enters this index. Never store file contents or chat text.
        let mut projection=json!({});
        for field in ["project_id","copy_id","work_id","schema","work_revision","title","step_id","note_id","validation_id",
            "run_id","session_id","feedback_id","change_id","recorded_at","updated_at","created_at","finished_at","status","runtime","native_id","session_ref"]{
            if let Some(x)=value.get(field){projection[field]=x.clone();}
        }
        let _=self.db.execute("INSERT OR REPLACE INTO records VALUES(?,?,?,?,?)",
            rusqlite::params![self.scope,k,m.len(),stamp,serde_json::to_vec(&projection)?]);
        Ok(projection)
    }
}
impl Drop for RecordIndex{
    fn drop(&mut self){let _=self.db.execute_batch("COMMIT");}
}

fn scoped(v: &Value, project: &str, work: &str) -> bool {
    v["project_id"] == project && v["work_id"] == work
}

fn children(path: &Path) -> io::Result<Vec<String>> {
    match directory(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
        other => other?,
    }
    let mut ids = Vec::new();
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let meta = fs::symlink_metadata(entry.path())?;
        if meta.is_dir() && !is_link(&meta) {
            if let Some(name) = entry.file_name().to_str() { ids.push(name.to_owned()); }
        }
    }
    Ok(ids)
}

fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|v| matches!(v,b'0'..=b'9' | b'a'..=b'f'))
}

#[derive(Default)]
pub(crate) struct Recent {
    pub title:String,
    pub at: String,
    pub source: Value,
    pub bindings: Vec<Value>,
}

fn stamp(at: &str) -> &str { at.trim_end_matches('Z').trim_end_matches("+00:00") }

impl Recent {
    fn observe(&mut self, at: Option<&str>, source: Value) {
        if let Some(at) = at {
            let order = stamp(at).cmp(stamp(&self.at));
            if order.is_gt() || (order.is_eq() && source.to_string() > self.source.to_string()) {
                self.at = at.to_owned();
                self.source = source;
            }
        }
    }
}

fn session(v: &Value) -> Option<Value> {
    Some(json!({"runtime":v["runtime"].as_str()?, "nativeId":v["native_id"].as_str()?}))
}

fn scan_records(dir: &Path, project: &str, copy: &str, work: &str, result: &mut Recent, partial: &mut bool, index:Option<&RecordIndex>) -> io::Result<()> {
    let research=dir.join("research");
    let has_research=match directory(&research) {
        Ok(())=>true, Err(e) if e.kind()==io::ErrorKind::NotFound=>false, Err(e)=>return Err(e)
    };
    let mut title_revision=0;
    for (group,identity,time,kind) in [
        ("revisions","work_revision","updated_at","revision"),("steps","step_id","created_at","step"),
        ("notes","note_id","created_at","note"),("validations","validation_id","created_at","validation"),
        ("changes","change_id","recorded_at","change"),
        ("runs","run_id","finished_at","run"),("sessions","session_id","created_at","session"),
        ("feedback","feedback_id","created_at","feedback")
    ] {
        let under_work=matches!(group,"runs"|"sessions"|"feedback");
        if !under_work && !has_research {continue}
        let root=if under_work {dir.join(group)} else {research.join(group)};
        for id in children(&root)? {
            if group=="revisions" { if id.parse::<u64>().is_err(){continue} } else if !valid_id(&id){continue}
            let mut folder=root.join(&id);
            if group=="runs" {
                folder=folder.join("final");
                match directory(&folder) {Ok(())=>(), Err(e) if e.kind()==io::ErrorKind::NotFound=>continue, Err(_)=>{*partial=true;continue}}
            }
            let file=folder.join(if group=="runs" {"receipt.json"}else{"record.json"});
            let Ok(v)=index.map_or_else(||read_json(&file),|cache|cache.read(&file)) else {*partial=true;continue};
            let id_matches= if group=="revisions"{v[identity].as_u64()==id.parse().ok()}else{v[identity]==id};
            if !scoped(&v,project,work)||!id_matches { *partial=true;continue }
            if group=="revisions" {
                if let (Some(rev),Some(title))=(v["work_revision"].as_u64(),v["title"].as_str()){
                    if rev>title_revision {result.title=title.to_owned();title_revision=rev;}
                }
            }
            if group=="sessions"{ if let Some(s)=session(&v){result.bindings.push(s)} continue }
            if group=="runs" && (v["schema"]!="kosmox.run/1" || v["copy_id"]!=copy) { *partial=true;continue }
            let mut refval=json!({"kind":kind,"id":id,"workId":work});
            if group=="runs" {
                if let Some(s)=session(&v["session_ref"]){refval["session"]=s;}
                refval["status"]=v["status"].clone();
            }
            result.observe(v[time].as_str(),refval);
        }
    }
    Ok(())
}

pub(crate) fn bound_works(db:&Path, project:&str, runtime:&str, native:&str)->io::Result<Vec<String>> {
    let mut encoded=serde_json::to_vec_pretty(&[runtime,native])?;
    encoded.push(b'\n'); // Matches local-core's UTF-8 pretty JSON encoder.
    let identity=super::digest(&encoded)[..32].to_owned();
    let works=db.join("works");
    let mut matches=Vec::new();
    for id in children(&works)? {
        if !valid_id(&id){continue}
        let w=works.join(&id);
        let sessions=w.join("sessions");
        match directory(&sessions){Err(e) if e.kind()==io::ErrorKind::NotFound=>continue,r=>r?};
        let refdir=sessions.join(&identity);
        match directory(&refdir){Err(e) if e.kind()==io::ErrorKind::NotFound=>continue,r=>r?};
        let work=read_json(&w.join("work.json"))?;
        let reference=read_json(&refdir.join("record.json"))?;
        if work["schema"]!="kosmox.work/1" || !scoped(&work,project,&id) || !scoped(&reference,project,&id)
            || reference["session_id"]!=identity || reference["runtime"]!=runtime || reference["native_id"]!=native{
            return Err(super::err("Invalid session binding"))
        }
        matches.push(id);
    }
    matches.sort();
    Ok(matches)
}

fn step_activity(db: &Path, project:&str, copy:&str, all:&mut HashMap<String,Recent>) -> Result<(),String> {
    let file=db.join("step-agreements.sqlite3");
    match fs::symlink_metadata(&file) {
        Err(e) if e.kind()==io::ErrorKind::NotFound => return Ok(()),
        Ok(m) if m.is_file()&&!is_link(&m) => (),
        _ =>return Err("Invalid step store".into()),
    }
    let conn=Connection::open_with_flags(file,OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e|e.to_string())?;
    let mut stmt=conn.prepare("SELECT s.work,s.id,s.title,e.op,e.receipt FROM steps s JOIN events e ON e.project=s.project AND e.step=s.id WHERE s.project=?1 AND e.seq=(SELECT MAX(t.seq) FROM events t WHERE t.project=s.project AND t.step=s.id)").map_err(|e|e.to_string())?;
    let mut rows=stmt.query([project]).map_err(|e|e.to_string())?;
    while let Some(row)=rows.next().map_err(|e|e.to_string())?{
        let field=|i|row.get::<_,String>(i).map_err(|e|e.to_string());
        let work=field(0)?;let id=field(1)?;let op=field(3)?;
        let Some(entry)=all.get_mut(&work)else{continue};
        let v:Value=serde_json::from_str(&field(4)?).map_err(|e|e.to_string())?;
        if !scoped(&v,project,&work)|| v["copy_id"]!=copy || v["step_id"]!=id || v["op"]!=op {return Err("Step origin mismatch".into())}
        let mut src=json!({"kind":op,"id":id,"title":field(2)?,"workId":work,"status":v["status"],"revision":v["revision"]});
        if let Some(s)=session(&v["session_ref"]){src["session"]=s}
        for key in ["observed","outcome","verdict","reason"]{if let Some(value)=v[key].as_str(){src[key]=json!(value);}}
        entry.observe(v["at"].as_str(),src);
    }
    Ok(())
}

pub(crate) fn ranked(db:&Path,project:&str,copy:&str,index:Option<&RecordIndex>)->io::Result<(Vec<(String,Recent)>,bool)> {
    let dir=db.join("works");directory(&dir)?;
    let mut all=HashMap::new();let mut partial=false;
    for id in children(&dir)? {
        if !valid_id(&id){partial=true;continue}
        let w=dir.join(&id);
        let Ok(v)=read_json(&w.join("work.json")) else{partial=true;continue};
        if !scoped(&v,project,&id)||v["schema"]!="kosmox.work/1"{partial=true;continue}
        let mut item=Recent::default();
        item.title=v["title"].as_str().unwrap_or("").to_owned();
        item.observe(v["created_at"].as_str(),json!({"kind":"work","id":id,"workId":id}));
        if scan_records(&w,project,copy,&id,&mut item,&mut partial,index).is_err(){partial=true}
        all.insert(id,item);
    }
    if step_activity(db,project,copy,&mut all).is_err(){partial=true}
    let mut rows:Vec<_>=all.into_iter().collect();
    rows.sort_by(|(a,x),(b,y)|stamp(&y.at).cmp(stamp(&x.at)).then_with(||a.cmp(b)));
    Ok((rows,partial))
}
