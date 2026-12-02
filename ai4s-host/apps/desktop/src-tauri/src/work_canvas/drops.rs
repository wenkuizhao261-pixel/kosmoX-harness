use std::{collections::HashMap, path::{Path, PathBuf}, sync::Mutex, time::{Duration, Instant}};

/// Only a genuine OS drop on the requesting window can grant an external read.
#[derive(Default)]
pub(crate) struct CanvasDrops(Mutex<HashMap<String, (Instant, Vec<PathBuf>)>>);

pub(crate) fn observe_drop(state: &CanvasDrops, window: &str, paths: &[PathBuf]) {
    if let Ok(mut drops) = state.0.lock() {
        drops.retain(|_, (time, _)| time.elapsed() < Duration::from_secs(90));
        drops.insert(window.into(), (Instant::now(), paths.iter().take(32).cloned().collect()));
    }
}

pub(crate) fn take_drop(drops: &CanvasDrops, window: &str, path: &Path) -> Result<(), String> {
    let mut all = drops.0.lock().map_err(|_| "Drop unavailable.")?;
    let (_, paths) = all.get_mut(window)
        .filter(|(at, _)| at.elapsed() < Duration::from_secs(90))
        .ok_or("Drop the file on this project canvas first.")?;
    let at = paths.iter().position(|p| p == path).ok_or("File not included in the drop.")?;
    paths.swap_remove(at);
    Ok(())
}

#[cfg(test)]
mod drop_tests {
    use super::*;

    #[test]
    fn only_the_drop_target_can_consume_each_recent_path_once() {
        let state = CanvasDrops::default();
        let selected = PathBuf::from("example.csv");
        observe_drop(&state, "main", std::slice::from_ref(&selected));
        assert!(take_drop(&state, "other", &selected).is_err());
        assert!(take_drop(&state, "main", Path::new("different.csv")).is_err());
        take_drop(&state, "main", &selected).unwrap();
        assert!(take_drop(&state, "main", &selected).is_err());
        state.0.lock().unwrap().insert("main".into(),
            (Instant::now() - Duration::from_secs(100), vec![selected.clone()]));
        assert!(take_drop(&state, "main", &selected).is_err());
    }
}

