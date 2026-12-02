//! Minimal host instructions for freshly created workspaces and safe retirement
//! of the published Evolve Agent scaffold from registered managed projects.
use std::{fs, io, path::Path};
use sha2::{Digest, Sha256};
use crate::env::Env;

const AGENTS: &str = include_str!("../../../runtime/harness/AGENTS.md");
const KNOWN_AGENTS: &[&str] = &[
    "a9c90114af389b51af48e838bc1e3c4a597dee4ab3e2cac8794dcd3b36cbdd25",
    "eebfc09db2fb6e41e4fb03e259acfbee4fe40f3513ffbaee99982959d39c5cc5",
    "b38f036ce89f21d294566a97e812c4b608663cf99a5f29d2262dd7b317622ebe",
];
const RETIRED: &[(&str, &str)] = &[
    ("README.md", "6aa566acaa7c02b716bc31ae15e09fd05f2221aa98224f1563f9ee89d4da47bc"),
    ("KNOWLEDGE.md", "792b5dc129b121f8515eb37b06c5dc57966a3457b3a4b8b27391eee5d3a0112e"),
    ("knowledge/current-state.md", "58371c3e2b37ec38582471f6488fa03fa22d5e512e3c7e479535fe0f75837e8a"),
    ("knowledge/system.md", "ba720eaabba40a2d41306c12313ad2c49b5617f4772f2d05aa53403636c9e82c"),
];

fn local_file(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else { return false; };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 { return false; }
    }
    meta.is_file() && !meta.is_symlink() && meta.len() < 32 * 1024
}

fn published_digest(path: &Path) -> Option<String> {
    if !local_file(path) { return None; }
    let text = fs::read_to_string(path).ok()?.replace("\r\n", "\n");
    Some(format!("{:x}", Sha256::digest(text.as_bytes())))
}

pub(crate) fn retire_legacy_scaffold(dir: &Path) -> io::Result<()> {
    let root = dir.canonicalize()?;
    for &(name, digest) in RETIRED {
        let path = dir.join(name);
        // An imported project can contain links, including a linked knowledge directory.
        if path.canonicalize().ok().is_some_and(|p| p == root.join(name))
            && published_digest(&path).as_deref() == Some(digest) {
            fs::remove_file(path)?;
        }
    }
    let agents = dir.join("AGENTS.md");
    if published_digest(&agents).is_some_and(|hash| KNOWN_AGENTS.contains(&hash.as_str())) {
        crate::runtime::write_atomic(&agents, AGENTS).map_err(io::Error::other)?;
    }
    Ok(())
}

pub fn seed_harness(_env: &Env, dir: &Path) {
    use io::Write;
    // A fixed allowlist keeps stale bundle resources from reintroducing the old
    // knowledge pages and diary on an installed desktop upgrade.
    for (name, contents) in [("AGENTS.md", AGENTS), (".gitignore", include_str!("../../../runtime/harness/.gitignore"))] {
        let result = fs::OpenOptions::new().create_new(true).write(true).open(dir.join(name))
            .and_then(|mut file| file.write_all(contents.as_bytes()));
        if let Err(err) = result {
            if err.kind() != io::ErrorKind::AlreadyExists { eprintln!("Could not seed {name}: {err}"); }
        }
    }
}
