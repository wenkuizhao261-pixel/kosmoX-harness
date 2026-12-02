//! Install the release's skill catalog into the app-private OpenCode profile.
use super::{random_hex, runtime_root, skill_name_from_markdown};
use crate::env::Env;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

const PACKS: &[(&str, &[&str])] = &[
    ("skills-kosmox", &[
        "kx-figure-architecture", "kx-figure-production", "kx-literature-search",
        "kx-literature-synthesis", "kx-manuscript-writing", "kx-research-design",
        "kx-research-execution", "kx-research-exploration", "kx-research-positioning",
        "kx-research-review", "kx-results-interpretation", "kx-scientific-argument",
        "kx-study-reading", "kx-host-controls", "kx-data-inspection", "kx-compute-backends",
        "kx-outline-render",
    ]),
    ("skills-office", &["docx", "pdf", "pptx", "xlsx"]),
    ("skills-agent-browser", &["open-science-browser"]),
];

// Only these direct children of the private profile belonged to the old release.
// A user install under skills/user or a project-local skill is never migrated.
const RETIRED: &[&str] = &[
    "ai4s-agent", "research-explorer", "experiment-suite", "literature-survey",
    "paper-writer", "integrity-auditor", "mindmap-render", "computer-use",
    "domain-check", "large-file", "modal-run", "osd-agents", "publication-figures",
    "remote-compute", "stats-integrity", "traceability-review",
];

/// Called both on sidecar start and by `osd provision-skills`. Keep old and
/// locally edited entries recoverable outside every OpenCode discovery path.
pub fn deploy_bundled_skills(env: &Env) -> Result<PathBuf, String> {
    install(env.resource_dir(), &runtime_root(env)?)
        .map_err(|e| format!("Could not install the bundled skills: {e}"))
}

/// A source/headless development run can intentionally ship no skills at all.
/// Once any current or retired pack is present, require the complete release.
pub(super) fn deploy_on_start(env: &Env) -> Result<(), String> {
    for pack in PACKS.iter().map(|(pack, _)| *pack).chain(["skills", "skills-core"]) {
        if metadata(&env.resource_dir().join(pack)).map_err(|e| e.to_string())?.is_some() {
            return deploy_bundled_skills(env).map(|_| ());
        }
    }
    Ok(())
}

fn install(resources: &Path, root: &Path) -> io::Result<PathBuf> {
    plain_dir(root)?;
    let lock_path = root.join("skill-install.lock");
    if metadata(&lock_path)?.is_some_and(|m| is_link(&m) || !m.is_file()) {
        return Err(invalid(&lock_path));
    }
    let lock = fs::File::options().create(true).truncate(false).read(true).write(true).open(lock_path)?;
    lock.lock()?;

    let cfg = root.join("xdg-config");
    let profile = cfg.join("opencode");
    let active = profile.join("skills");
    for p in [&cfg, &profile, &active] {
        plain_dir(p)?;
    }

    let mut changed = Vec::new();
    for &(pack, names) in PACKS {
        for &name in names {
            // The dev resource-pack root may be a junction into this checkout.
            // Entries within it must be regular files and directories.
            let src = resources.join(pack).join(name);
            let skill_file = src.join("SKILL.md");
            if !ordinary(&src)?.is_dir() || !ordinary(&skill_file)?.is_file() {
                return Err(invalid(&skill_file));
            }
            if skill_name_from_markdown(&fs::read_to_string(&skill_file)?).as_deref() != Some(name) {
                return Err(invalid(&skill_file));
            }
            if !matches_tree(&src, &active.join(name), true)? {
                changed.push((name, src));
            }
        }
    }

    // Stage all changes outside the scanner's tree before retiring anything.
    // Archive by rename so nested links and local edits survive byte-for-byte.
    let batch = random_hex(12);
    let stage = root.join(format!("skill-stage-{batch}"));
    let backup_root = root.join("skill-backups");
    let backup = backup_root.join(batch);
    let archive = |path: &Path, name: &str| -> io::Result<()> {
        plain_dir(&backup_root)?;
        plain_dir(&backup)?;
        fs::rename(path, backup.join(name))
    };
    if !changed.is_empty() {
        fs::create_dir(&stage)?;
        let result = (|| -> io::Result<()> {
            for (name, src) in &changed {
                copy_tree(src, &stage.join(name), true)?;
            }
            for (name, _) in &changed {
                let target = active.join(name);
                let had_target = metadata(&target)?.is_some();
                if had_target {
                    archive(&target, name)?;
                }
                if let Err(e) = fs::rename(stage.join(name), &target) {
                    if had_target {
                        fs::rename(backup.join(name), &target)?;
                    }
                    return Err(e);
                }
            }
            Ok(())
        })();
        // Only copies of packaged files ever enter this private staging path.
        let cleaned = fs::remove_dir_all(&stage);
        result?;
        cleaned?;
    }
    for &name in RETIRED {
        let old = active.join(name);
        if let Some(m) = metadata(&old)? {
            if is_link(&m) || (m.is_dir() && metadata(&old.join("SKILL.md"))?.is_some()) {
                archive(&old, name)?;
            }
        }
    }
    Ok(active)
}

fn invalid(path: &Path) -> io::Error {
    io::Error::new(ErrorKind::InvalidData, format!("unexpected skill entry {}", path.display()))
}

fn metadata(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(m) => Ok(Some(m)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn is_link(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        m.file_attributes() & 0x400 != 0 // FILE_ATTRIBUTE_REPARSE_POINT includes junctions
    }
    #[cfg(not(windows))]
    m.file_type().is_symlink()
}

fn ordinary(path: &Path) -> io::Result<fs::Metadata> {
    let m = fs::symlink_metadata(path)
        .map_err(|e| io::Error::new(e.kind(), format!("{}: {e}", path.display())))?;
    if is_link(&m) || (!m.is_dir() && !m.is_file()) {
        return Err(invalid(path));
    }
    Ok(m)
}

fn plain_dir(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;
    if !ordinary(path)?.is_dir() {
        return Err(invalid(path));
    }
    Ok(())
}

/// OpenCode discovers SKILL.md recursively. References and scripts can be
/// nested, but a release entry cannot silently publish additional skills.
fn payload_children(src: &Path, top_level: bool) -> io::Result<impl Iterator<Item = io::Result<fs::DirEntry>>> {
    Ok(fs::read_dir(src)?.map(move |entry| {
        let entry = entry?;
        if !top_level && entry.file_name().eq_ignore_ascii_case("SKILL.md") {
            return Err(invalid(&entry.path()));
        }
        Ok(entry)
    }))
}

fn matches_tree(src: &Path, dst: &Path, top_level: bool) -> io::Result<bool> {
    let a = ordinary(src)?;
    let Some(b) = metadata(dst)? else { return Ok(false) };
    if is_link(&b) || a.is_dir() != b.is_dir() {
        return Ok(false);
    }
    if a.is_file() {
        return Ok(b.is_file() && a.len() == b.len() && fs::read(src)? == fs::read(dst)?);
    }
    let mut count = 0;
    for entry in payload_children(src, top_level)? {
        let entry = entry?;
        count += 1;
        if !matches_tree(&entry.path(), &dst.join(entry.file_name()), false)? {
            return Ok(false);
        }
    }
    let actual = fs::read_dir(dst)?.try_fold(0, |n, e| e.map(|_| n + 1))?;
    Ok(count == actual)
}

fn copy_tree(src: &Path, dest: &Path, top_level: bool) -> io::Result<()> {
    if ordinary(src)?.is_dir() {
        fs::create_dir(dest)?;
        for entry in payload_children(src, top_level)? {
            let entry = entry?;
            copy_tree(&entry.path(), &dest.join(entry.file_name()), false)?;
        }
    } else {
        fs::copy(src, dest)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let tmp = Self(std::env::temp_dir().join(format!("kosmox-skills-{}", random_hex(12))));
            for &(pack, names) in PACKS {
                for &name in names {
                    write(&tmp.0.join(pack).join(name).join("SKILL.md"), &format!("---\nname: {name}\n---\nv2"));
                }
            }
            tmp
        }

        fn root(&self) -> PathBuf { self.0.join("profile") }
        fn active(&self) -> PathBuf { self.root().join("xdg-config/opencode/skills") }
        fn install(&self) -> io::Result<PathBuf> { install(&self.0, &self.root()) }
    }

    impl Drop for Fixture {
        fn drop(&mut self) { fs::remove_dir_all(&self.0).unwrap(); }
    }

    fn write(p: &Path, text: &str) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
    }

    #[test]
    fn concurrent_migration_archives_only_replaced_entries_and_keeps_edits() {
        let f = Fixture::new();
        let active = f.active();
        for &name in RETIRED {
            write(&active.join(name).join("SKILL.md"), "old");
        }
        write(&active.join("remote-compute/custom.md"), "my edits");
        write(&active.join("pdf/references/extra.md"), "my guide");
        write(&f.0.join("skills-office/pdf/references/workflow.md"), "guide");
        for path in ["unknown/SKILL.md", "user/paper-writer/SKILL.md"] {
            write(&active.join(path), "own");
        }
        write(&f.0.join("workspace/.opencode/skills/ai4s-agent/SKILL.md"), "project");
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|s| {
            for _ in 0..2 {
                s.spawn(|| {
                    barrier.wait();
                    f.install().unwrap();
                });
            }
        });
        f.install().unwrap();
        let backups: Vec<_> = fs::read_dir(f.root().join("skill-backups")).unwrap().collect::<Result<_, _>>().unwrap();
        assert_eq!(backups.len(), 1, "repeated starts create no duplicate backups");
        let backup = backups[0].path();
        for &name in RETIRED {
            assert!(!active.join(name).exists());
            assert!(backup.join(name).join("SKILL.md").is_file());
        }
        assert_eq!(fs::read_to_string(backup.join("remote-compute/custom.md")).unwrap(), "my edits");
        assert_eq!(fs::read_to_string(backup.join("pdf/references/extra.md")).unwrap(), "my guide");
        assert!(!active.join("pdf/references/extra.md").exists());
        assert_eq!(fs::read_to_string(active.join("pdf/references/workflow.md")).unwrap(), "guide");
        assert!(active.join("unknown/SKILL.md").exists() && active.join("user/paper-writer/SKILL.md").exists());
        assert!(f.0.join("workspace/.opencode/skills/ai4s-agent/SKILL.md").exists());
        assert!(!backup.starts_with(&active));
    }

    #[test]
    fn incomplete_or_misnamed_release_leaves_old_skills_active() {
        let f = Fixture::new();
        write(&f.active().join("remote-compute/SKILL.md"), "keep");
        let skill = f.0.join("skills-agent-browser/open-science-browser/SKILL.md");
        fs::remove_file(&skill).unwrap();
        assert!(f.install().is_err());
        write(&skill, "---\nname: duplicate\n---");
        assert!(f.install().is_err());
        write(&skill, "---\nname: open-science-browser\n---");
        write(&f.0.join("skills-office/pdf/examples/bad/SKILL.md"), "---\nname: nested\n---");
        assert!(f.install().is_err());
        assert_eq!(fs::read_dir(f.active()).unwrap().count(), 1);
        assert_eq!(fs::read_to_string(f.active().join("remote-compute/SKILL.md")).unwrap(), "keep");
        assert!(!f.root().join("skill-backups").exists());
    }

    #[test]
    fn resource_free_development_start_is_optional_but_legacy_bundles_cannot_silently_start() {
        let f = Fixture::new();
        let resources = f.0.join("empty-resources");
        fs::create_dir(&resources).unwrap();
        let env = Env::new(f.0.join("app-data"), resources.clone(), None, "test".into());
        deploy_on_start(&env).unwrap();
        assert!(!env.data_dir().exists());
        fs::create_dir(resources.join("skills-core")).unwrap();
        assert!(deploy_on_start(&env).is_err());
    }

    #[test]
    fn linked_skill_is_archived_without_touching_the_target() {
        let f = Fixture::new();
        let outside = f.0.join("user-content");
        write(&outside.join("custom.md"), "keep");
        fs::create_dir_all(f.active()).unwrap();
        let link = f.active().join("pdf");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        #[cfg(windows)]
        {
            let result = crate::runtime::quiet_command("powershell")
                .args(["-NoProfile", "-NonInteractive", "-Command",
                    "New-Item -ItemType Junction -Path $env:TEST_SKILL_LINK -Target $env:TEST_SKILL_TARGET -ErrorAction Stop | Out-Null"])
                .env("TEST_SKILL_LINK", &link)
                .env("TEST_SKILL_TARGET", &outside)
                .output().unwrap();
            assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
        }
        f.install().unwrap();
        let backup = fs::read_dir(f.root().join("skill-backups")).unwrap().next().unwrap().unwrap().path();
        assert!(is_link(&fs::symlink_metadata(backup.join("pdf")).unwrap()));
        assert!(!is_link(&fs::symlink_metadata(&link).unwrap()));
        assert_eq!(fs::read_to_string(outside.join("custom.md")).unwrap(), "keep");
        assert!(!outside.join("SKILL.md").exists());
    }
}
