//! Large inline renderer strings (most notably image data URLs) recur inside
//! otherwise distinct node mutations. Externalize the exact UTF-8 bytes and
//! retain their original locations so that opaque renderer records round-trip.
use super::{err, object, read_object, sha, Connection, Result, Transaction, Value};
use serde::{Deserialize, Serialize};

// Existing rows are always valid UTF-8 JSON and can never start with 0xff.
const FORMAT: &[u8] = b"\xffKXR1";
const MIN_INLINE_BYTES: usize = 32 * 1024;

#[derive(Serialize, Deserialize)]
struct Packed {
    skeleton: Value,
    strings: Vec<(String, String)>,
}

pub(super) fn pack(tx: &Transaction, row: &Value) -> Result<Vec<u8>> {
    let mut strings = Vec::new();
    let mut skeleton = row.clone();
    extract(&mut skeleton, "", tx, &mut strings)?;
    if strings.is_empty() {
        return serde_json::to_vec(row).map_err(err);
    }
    let mut bytes = FORMAT.to_vec();
    serde_json::to_writer(&mut bytes, &Packed { skeleton, strings }).map_err(err)?;
    Ok(bytes)
}

fn extract(
    value: &mut Value,
    pointer: &str,
    tx: &Transaction,
    strings: &mut Vec<(String, String)>,
) -> Result<()> {
    match value {
        Value::String(s) if s.len() >= MIN_INLINE_BYTES => {
            let hash = sha(s.as_bytes());
            object(tx, &hash, s.as_bytes())?;
            strings.push((pointer.to_owned(), hash));
            *value = Value::Null;
        }
        Value::Array(items) => {
            for (index, item) in items.iter_mut().enumerate() {
                extract(item, &format!("{pointer}/{index}"), tx, strings)?;
            }
        }
        Value::Object(fields) => {
            for (name, item) in fields {
                let escaped = name.replace('~', "~0").replace('/', "~1");
                extract(item, &format!("{pointer}/{escaped}"), tx, strings)?;
            }
        }
        _ => (),
    }
    Ok(())
}

pub(super) fn unpack(conn: &Connection, bytes: &[u8]) -> Result<Value> {
    let Some(payload) = bytes.strip_prefix(FORMAT) else {
        return serde_json::from_slice(bytes).map_err(err);
    };
    let Packed {
        mut skeleton,
        strings,
    } = serde_json::from_slice(payload).map_err(err)?;
    for (pointer, hash) in strings {
        let slot = skeleton
            .pointer_mut(&pointer)
            .ok_or("Damaged canvas row reference.")?;
        if !slot.is_null() {
            return Err("Damaged canvas row reference.".into());
        }
        *slot = Value::String(String::from_utf8(read_object(conn, &hash)?).map_err(err)?);
    }
    Ok(skeleton)
}
