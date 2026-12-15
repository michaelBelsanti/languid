//! Small per-install UI choices. Never touch real settings during mock smoke tests.
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

fn file() -> Option<PathBuf> {
    if cfg!(feature = "mock-smoke") {
        return None;
    }
    let env = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let dir = if cfg!(target_os = "macos") {
        env("HOME")?.join("Library/Application Support/Languid")
    } else if cfg!(target_os = "windows") {
        env("APPDATA")?.join("Languid")
    } else {
        env("XDG_CONFIG_HOME").or_else(|| env("HOME").map(|h| h.join(".config")))?.join("languid")
    };
    Some(dir.join("desktop.json"))
}

fn read(path: &Path) -> std::io::Result<Map<String, Value>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Map::new()),
        Err(e) => Err(e),
    }
}

pub fn get(key: &str) -> Option<Value> {
    read(&file()?).ok()?.remove(key)
}

fn write(path: &Path, key: &str, value: Value) -> std::io::Result<()> {
    let mut prefs = read(path)?;
    prefs.insert(key.into(), value);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(&prefs)?)?;
    std::fs::rename(tmp, path)
}

pub fn set(key: &str, value: Value) {
    let Some(path) = file() else { return };
    if let Err(e) = write(&path, key, value) {
        eprintln!("languid: couldn't save {key} to {}: {e}", path.display());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn labels_and_zoom_preserve_each_other_and_unreadable_preferences() {
        let dir = std::env::temp_dir().join(format!("languid-prefs-{}", uuid::Uuid::new_v4()));
        let path = dir.join("desktop.json");
        assert!(read(&path).unwrap().is_empty());
        write(&path, "zoom", json!(1.25)).unwrap();
        write(&path, "railLabels", json!(true)).unwrap();
        assert_eq!(read(&path).unwrap()["zoom"], 1.25);
        write(&path, "zoom", json!(0.8)).unwrap();
        assert_eq!(read(&path).unwrap()["railLabels"], true);
        std::fs::write(&path, b"{").unwrap();
        assert!(write(&path, "railLabels", json!(false)).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"{");
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
