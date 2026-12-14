//! Zoom: Cmd/Ctrl + and - scale the whole UI, Cmd/Ctrl 0 goes back to 100%, as in a browser.
//! Every size in the app goes through `px` below, which multiplies by the zoom level; the window's
//! own geometry (its bounds, minimum size, the Mac's traffic lights) uses `gpui::px` and stays put.
//! The level is kept in `desktop.json` in the platform's config folder and read before the first
//! window opens.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

/// 50% to 200%, in 10% steps.
const STEPS: [f32; 16] = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2.0];

/// Cmd on a Mac, Ctrl elsewhere: = and + zoom in ("+" is Shift+= on US keyboards, and some
/// layouts send it as its own key), - zooms out, 0 is 100%.
pub const KEYS: [(&str, i32); 5] = [
    (crate::primary_key!("="), 1),
    (crate::primary_key!("+"), 1),
    (crate::primary_key!("shift-="), 1),
    (crate::primary_key!("-"), -1),
    (crate::primary_key!("0"), 0),
];

static LEVEL: AtomicU32 = AtomicU32::new(0x3f80_0000); // 1.0f32

/// The zoom level, 1.0 at 100%.
pub fn level() -> f32 {
    f32::from_bits(LEVEL.load(Ordering::Relaxed))
}

fn set_level(z: f32) {
    LEVEL.store(clamp(z).to_bits(), Ordering::Relaxed);
}

fn clamp(z: f32) -> f32 {
    if z.is_finite() { z.clamp(STEPS[0], STEPS[STEPS.len() - 1]) } else { 1.0 }
}

/// A length in the app's design pixels, scaled by the zoom level.
pub fn px(v: f32) -> gpui::Pixels {
    gpui::px(v * level())
}

/// The next step up (`by` > 0) or down from `z`; a level between steps snaps to the next one.
fn step_from(z: f32, by: i32) -> f32 {
    let ix = STEPS.iter().position(|s| (s - z).abs() < 0.001);
    let next = match (ix, by > 0) {
        (Some(i), true) => STEPS.get(i + 1).copied(),
        (Some(i), false) => i.checked_sub(1).map(|i| STEPS[i]),
        (None, true) => STEPS.iter().copied().find(|s| *s > z),
        (None, false) => STEPS.iter().rev().copied().find(|s| *s < z),
    };
    next.unwrap_or(z)
}

/// Zoom in (`by` = 1), out (-1) or back to 100% (0), save it, and redraw every window.
pub fn change(by: i32, cx: &mut gpui::App) {
    let z = if by == 0 { 1.0 } else { step_from(level(), by) };
    if (z - level()).abs() < 0.001 {
        return;
    }
    set_level(z);
    save(z);
    cx.refresh_windows();
}

/// The text size GPUI's `rems` and default text resolve against, kept in step with the zoom.
pub fn rem() -> gpui::Pixels {
    px(16.)
}

fn file() -> Option<PathBuf> {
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

fn read() -> serde_json::Map<String, serde_json::Value> {
    file()
        .and_then(|f| std::fs::read(f).ok())
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/// Reads the saved zoom level; call before the first window opens.
pub fn load() {
    if cfg!(feature = "mock-smoke") {
        return;
    }
    if let Some(z) = read().get("zoom").and_then(|v| v.as_f64()) {
        set_level(z as f32);
    }
}

fn save(z: f32) {
    if cfg!(feature = "mock-smoke") {
        return;
    }
    let Some(path) = file() else { return };
    let mut prefs = read();
    prefs.insert("zoom".into(), serde_json::json!((z * 100.).round() / 100.));
    let write = || -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(&prefs).unwrap_or_default())?;
        std::fs::rename(&tmp, &path)
    };
    if let Err(e) = write() {
        eprintln!("languid: couldn't save the zoom level to {}: {e}", path.display());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_and_clamps() {
        assert_eq!(step_from(1.0, 1), 1.1);
        assert_eq!(step_from(1.0, -1), 0.9);
        assert_eq!(step_from(2.0, 1), 2.0);
        assert_eq!(step_from(0.5, -1), 0.5);
        assert_eq!(step_from(1.05, 1), 1.1);
        assert_eq!(step_from(1.05, -1), 1.0);
        assert_eq!(clamp(3.0), 2.0);
        assert_eq!(clamp(0.1), 0.5);
        assert_eq!(clamp(f32::NAN), 1.0);
    }

    #[test]
    fn keys_parse() {
        for (k, _) in KEYS {
            let ks = gpui::Keystroke::parse(k).unwrap_or_else(|e| panic!("{k}: {e:?}"));
            assert!(if cfg!(target_os = "macos") { ks.modifiers.platform } else { ks.modifiers.control }, "{k}");
        }
        assert_eq!(gpui::Keystroke::parse(KEYS[3].0).unwrap().key, "-");
    }
}
