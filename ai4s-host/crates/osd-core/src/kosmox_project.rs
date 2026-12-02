//! Bootstrap the local-core project format at explicit AI4S project lifecycle boundaries.
use crate::runtime::random_hex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

pub(crate) mod research_overview;
pub(crate) mod recent;
pub(crate) use research_overview::changes::read as read_change;
pub(crate) use research_overview::changes::read_reference;

pub(crate) fn registered_scope(stub:&Path, records:&Path, host:&str)->io::Result<(String,String)>{
    directory(stub)?; directory(records)?;
    let owner=stub.join(".openscience"); let db=records.join(".kosmox");
    directory(&owner)?; directory(&db)?;
    let binding=read_json(&owner.join("kosmox.json"))?;
    let meta=read_json(&db.join("project.json"))?;
    let id=identity(&meta,"project_id")?; let copy=identity(&meta,"copy_id")?;
    if meta["schema"]!="kosmox.project/1" || binding["schema"]!="kosmox.ai4s-bridge/1" ||
        binding["ai4s_project_id"]!=host || binding["project_id"]!=id || binding["copy_id"]!=copy {
        return Err(err("Project binding mismatch"))
    }
    Ok((id,copy))
}

const GUIDES: [(&str, &str); 2] = [
    (
        "STANDARD.md",
        include_str!("../resources/kosmox/STANDARD.md"),
    ),
    ("SKILL.md", include_str!("../resources/kosmox/SKILL.md")),
];
const INTRO: &str = "# KosmoX project\n\nOpen [.kosmox/guides/STANDARD.md](.kosmox/guides/STANDARD.md) for this project's conventions and [.kosmox/guides/SKILL.md](.kosmox/guides/SKILL.md) for Agent guidance. Research records live in [.kosmox/works/](.kosmox/works/).\n";

fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
fn stable_id(kind: &str, host_id: &str) -> String {
    digest(format!("kosmox.ai4s/v1\0{kind}\0{host_id}").as_bytes())[..32].to_string()
}
fn err(msg: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, msg)
}
fn directory(path: &Path) -> io::Result<()> {
    let m = fs::symlink_metadata(path)?;
    if !m.is_dir() || is_link(&m) {
        return Err(err("Expected a local directory for project metadata"));
    }
    Ok(())
}
pub(crate) fn is_link(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    m.is_symlink()
}
fn regular(path: &Path) -> io::Result<Vec<u8>> {
    let m = fs::symlink_metadata(path)?;
    if !m.is_file() || is_link(&m) || m.len() > 2 * 1024 * 1024 {
        return Err(err("Invalid project metadata file"));
    }
    fs::read(path)
}
fn json_bytes(value: &Value) -> Vec<u8> {
    let mut bytes = serde_json::to_vec_pretty(value).expect("JSON value serialization");
    bytes.push(b'\n');
    bytes
}
fn read_json(path: &Path) -> io::Result<Value> {
    Ok(serde_json::from_slice(&regular(path)?)?)
}
fn identity(doc: &Value, key: &str) -> io::Result<String> {
    doc.get(key)
        .and_then(Value::as_str)
        .filter(|id| {
            id.len() == 32
                && id
                    .bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        })
        .map(str::to_owned)
        .ok_or_else(|| err("Invalid KosmoX identity"))
}

/// Recheck the registration without running initialization or rewriting metadata.
pub(crate) fn checked_work(stub: &Path, records: &Path, host: &str, work: &str) -> io::Result<(String, String)> {
    if work.len() != 32 || !work.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f')) {
        return Err(err("Invalid Work"));
    }
    directory(stub)?;
    let owner = stub.join(".openscience");
    directory(&owner)?;
    let bridge = read_json(&owner.join("kosmox.json"))?;
    let db = records.join(".kosmox");
    directory(records)?;
    directory(&db)?;
    let project = read_json(&db.join("project.json"))?;
    let pid = identity(&project, "project_id")?;
    let copy = identity(&project, "copy_id")?;
    if project["schema"] != "kosmox.project/1" || bridge["schema"] != "kosmox.ai4s-bridge/1"
        || bridge["ai4s_project_id"] != host || bridge["project_id"] != pid || bridge["copy_id"] != copy {
        return Err(err("Project binding mismatch"));
    }
    directory(&db.join("works"))?;
    let work_dir = db.join("works").join(work);
    directory(&work_dir)?;
    let record = read_json(&work_dir.join("work.json"))?;
    if record["schema"] != "kosmox.work/1" || record["work_id"] != work || record["project_id"] != pid {
        return Err(err("Work binding mismatch"));
    }
    Ok((pid, copy))
}

fn seed_new(root: &Path, db: &Path, host: &str) -> io::Result<()> {
    let staged = root.join(format!(".kosmox-init-{}", random_hex(10)));
    fs::create_dir(&staged)?;
    let outcome = (|| {
        for dir in ["works", "inputs", "guides"] {
            fs::create_dir(staged.join(dir))?;
        }
        let mut revisions = serde_json::Map::new();
        for (name, guide) in GUIDES {
            fs::write(staged.join("guides").join(name), guide)?;
            revisions.insert(name.into(), json!(digest(guide.as_bytes())));
        }
        let record = json!({"schema":"kosmox.project/1","project_id":stable_id("project",host),
            "copy_id":stable_id("copy",host),"created_at":crate::audit::now(),"guides":revisions});
        fs::write(staged.join("project.json"), json_bytes(&record))?;
        match fs::rename(&staged, db) {
            Ok(()) => Ok(()),
            Err(_) if db.join("project.json").is_file() => Ok(()),
            Err(e) => Err(e),
        }
    })();
    if staged.exists() {
        let _ = fs::remove_dir_all(&staged);
    }
    outcome
}

/// Keep an existing research identity when bringing an existing project into AI4S.
/// The bridge belongs to the AI4S stub for an explicit in-place initialization.
pub(super) fn bind(stub: &Path, root: &Path, host: &str) -> Result<Value, String> {
    do_bind(stub, root, host, false, false)
        .map_err(|e| format!("Could not initialize KosmoX research records: {e}"))
}
pub(super) fn bind_imported_copy(root: &Path, host: &str) -> Result<Value, String> {
    do_bind(root, root, host, true, false)
        .map_err(|e| format!("Could not initialize the imported research copy: {e}"))
}
fn do_bind(stub: &Path, root: &Path, host: &str, copied: bool, external_existing: bool) -> io::Result<Value> {
    let owner = stub.join(".openscience");
    directory(&owner)?;
    let intro = root.join("KOSMOX.md");
    match fs::symlink_metadata(&intro) {
        Ok(meta) if is_link(&meta) || !meta.is_file() => {
            return Err(err("Invalid KosmoX project entry"))
        }
        Ok(_) => (),
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(e) => return Err(e),
    }
    // Serialize concurrent initialization by locking stable, host-owned metadata.
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(owner.join("kosmox-init.lock"))?;
    lock.lock()?;
    let db = root.join(".kosmox");
    let bridge_file = owner.join("kosmox.json");
    let previous = match read_json(&bridge_file) {
        Ok(v) => Some(v),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    match directory(&db) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound && previous.is_none() && !external_existing => {
            seed_new(root, &db, host)?
        }
        Err(e) => return Err(e),
    }
    directory(&db)?;
    let mut record = read_json(&db.join("project.json"))?;
    if record["schema"] != "kosmox.project/1" {
        return Err(err("Unsupported KosmoX project format"));
    }
    let project_id = identity(&record, "project_id")?;
    let mut copy_id = identity(&record, "copy_id")?;
    for dir in ["works", "inputs", "guides"] {
        directory(&db.join(dir))?;
    }
    for (name, _) in GUIDES {
        let raw = regular(&db.join("guides").join(name))?;
        if record["guides"][name].as_str() != Some(digest(&raw).as_str()) {
            return Err(err(
                "Pinned project guide content does not match its recorded digest",
            ));
        }
    }
    let host_copy_id = stable_id("copy", host);
    let mut source_copy = previous
        .as_ref()
        .and_then(|v| v.get("source_copy_id"))
        .cloned();
    if copied && previous.is_none() && copy_id != host_copy_id {
        // Only change the destination's current copy. Existing Run receipts retain their source copy.
        source_copy = Some(json!(copy_id));
        copy_id.clone_from(&host_copy_id);
        record["copy_id"] = json!(copy_id);
        replace_json(&db.join("project.json"), &record)?;
    }
    let mut bridge = json!({"schema":"kosmox.ai4s-bridge/1","ai4s_project_id":host,
        "project_id":project_id,"copy_id":copy_id,"host_copy_id":host_copy_id});
    if let Some(source) = source_copy {
        bridge["source_copy_id"] = source;
    }
    if previous.as_ref().is_some_and(|v| v != &bridge) {
        return Err(err(
            "Existing KosmoX bridge conflicts with this host project",
        ));
    }
    if previous.is_none() {
        replace_json(&bridge_file, &bridge)?;
    }
    if external_existing { return Ok(bridge); }
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&intro)
    {
        Ok(mut file) => file.write_all(INTRO.as_bytes())?,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            if is_link(&fs::symlink_metadata(intro)?) {
                return Err(err("The KosmoX project entry is a link"));
            }
        }
        Err(e) => return Err(e),
    }
    Ok(bridge)
}

fn replace_json(file: &Path, data: &Value) -> io::Result<()> {
    let temp = file.with_file_name(format!(".kosmox-{}.tmp", random_hex(12)));
    let result = (|| {
        let mut out = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)?;
        out.write_all(&json_bytes(data))?;
        drop(out);
        fs::rename(&temp, file)
    })();
    let _ = fs::remove_file(temp);
    result
}

pub(super) fn bindings_dir(env: &crate::env::Env) -> Result<PathBuf, String> {
    Ok(crate::runtime::runtime_root(env)?.join("kosmox-in-place"))
}

fn workspace_key(canonical: &Path) -> String {
    let name = crate::artifact_file::native_path(canonical);
    #[cfg(windows)]
    let name = name.to_ascii_lowercase();
    digest(name.as_bytes())
}

/// Read research records beside an external source only when it already carries
/// a KosmoX project. Otherwise keep them in a private directory keyed by its
/// canonical location. Survives removal/re-registration of the lightweight stub.
pub(super) fn external_records_root(env: &crate::env::Env, source: &Path) -> Result<PathBuf, String> {
    let key = workspace_key(source);
    let shadow = bindings_dir(env)?.join("records").join(key);
    let has_data = |root: &Path| -> Result<bool, String> {
        match fs::symlink_metadata(root.join(".kosmox")) {
            Ok(_) => Ok(true),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e.to_string()),
        }
    };
    if !has_data(&shadow)? && has_data(source)? { Ok(source.to_path_buf()) } else { Ok(shadow) }
}

pub(super) fn bind_external(env: &crate::env::Env, stub: &Path, source: &Path, host: &str) -> Result<Value, String> {
    let root = external_records_root(env, source)?;
    let shadow = root != source;
    if shadow {
        for dir in [bindings_dir(env)?, bindings_dir(env)?.join("records"), root.clone()] {
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            directory(&dir).map_err(|e| e.to_string())?;
        }
    }
    let bridge = do_bind(stub, &root, host, false, !shadow).map_err(|e| e.to_string())?;
    index_external(env, source, host, Some(&bridge), shadow)?;
    Ok(bridge)
}

/// Each external workspace has a host-issued identity binding. An optional
/// flag chooses the private records directory, derived from the key, never an
/// arbitrary path supplied by a project.

pub(super) fn index_external(
    env: &crate::env::Env,
    canonical: &Path,
    host: &str,
    binding: Option<&Value>,
    shadow: bool,
) -> Result<(), String> {
    let parent = bindings_dir(env)?;
    let key = workspace_key(canonical);
    let update = || -> io::Result<()> {
        if binding.is_none() && !parent.exists() {
            return Ok(());
        }
        fs::create_dir_all(&parent)?;
        directory(&parent)?;
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(parent.join(".lock"))?;
        lock.lock()?;
        let file = parent.join(format!("{key}.json"));
        let previous = match read_json(&file) {
            Ok(value) => Some(value),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };
        if let Some(bridge) = binding {
            let mut expected = json!({"schema":"kosmox.ai4s-in-place/1", "workspace_key":key, "ai4s_project_id":host,
                "project_id":bridge["project_id"], "copy_id":bridge["copy_id"], "host_copy_id":bridge["host_copy_id"]});
            if shadow { expected["record_store"] = json!("host"); }
            match previous {
                None => replace_json(&file, &expected)?,
                Some(found) if found == expected => (),
                Some(_) => {
                    return Err(err(
                        "This external workspace already has a different host binding",
                    ))
                }
            }
        } else if previous
            .is_some_and(|row| row["ai4s_project_id"] == host && row["workspace_key"] == key)
        {
            fs::remove_file(file)?;
        }
        Ok(())
    };
    update().map_err(|e| format!("Could not update the in-place project binding: {e}"))
}
