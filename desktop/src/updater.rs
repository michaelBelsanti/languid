//! The updater has no account credentials. Only the user's own installed bundle can be
//! exchanged, on normal quit. The signed archive stays in memory until then, never as a
//! writable staged executable to be trusted on the next launch.
use super::{Desktop, api, releases};
use anyhow::{Context as _, Result, ensure};
use gpui::{App, Context, Global};
use std::ffi::CString;
use std::fs::{self, File};
use std::io::{Cursor, Read};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const EXEC: &str = "Contents/MacOS/languid-desktop";
const PREF: &str = "Library/Application Support/Languid/automatic-updates";
const CACHE: &str = "Library/Caches/LanguidDesktop";

struct Pending {
    release: releases::Artifact,
    archive: Vec<u8>,
}

struct Updates {
    app: Installed,
    home: PathBuf,
    enabled: bool,
    generation: u64,
    pending: Option<Pending>,
}
impl Global for Updates {}

pub fn enabled(cx: &App) -> Option<bool> {
    cx.try_global::<Updates>().map(|state| state.enabled)
}

fn opted_in(home: &Path) -> bool {
    fs::read(home.join(PREF)).is_ok_and(|value| value == b"on\n")
}
fn save(home: &Path, enabled: bool) -> Result<()> {
    let path = home.join(PREF);
    let parent = path.parent().unwrap();
    fs::create_dir_all(parent)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    use std::io::Write;
    tmp.write_all(if enabled { b"on\n" } else { b"off\n" })?;
    tmp.persist(path)?;
    Ok(())
}

pub fn toggle(view: &mut Desktop, cx: &mut Context<Desktop>) {
    let state = cx.global_mut::<Updates>();
    if save(&state.home, !state.enabled).is_err() {
        view.notice = Some("Couldn’t save your update preference.");
    } else {
        state.enabled = !state.enabled;
        state.pending = None;
        view.app_update = None;
        check(cx);
    }
    view.active.update(cx, |_, cx| cx.notify());
    cx.notify();
}

pub fn start(view: &Desktop, cx: &mut Context<Desktop>) {
    if cfg!(feature = "mock-smoke") || view.service != api::DEFAULT_SERVICE || enabled(cx).is_some() { return; }
    let Some(home) = std::env::home_dir() else { return };
    let Ok(app) = Installed::here(&home) else { return };
    cx.set_global(Updates { app, enabled: opted_in(&home), home, generation: 0, pending: None });
    // App callback, not an entity callback: the last window may already be gone.
    gpui::App::on_app_quit(cx, |cx| {
        let state = cx.global_mut::<Updates>();
        if state.enabled && opted_in(&state.home) && let Some(p) = state.pending.take() {
            let result = p.release.verify_bytes(&p.archive).and_then(|()| {
                state.app.install(&state.home.join(CACHE), &p.archive, VERSION, &p.release.version)
            });
            if let Err(e) = result { eprintln!("Desktop update skipped: {e:#}"); }
        }
        std::future::ready(())
    }).detach();
    check(cx);
    cx.spawn(async move |this, cx| loop {
        cx.background_executor().timer(Duration::from_secs(6 * 3600)).await;
        if this.update(cx, |_, cx| check(cx)).is_err() { break; }
    }).detach();
}

fn check(cx: &mut Context<Desktop>) {
    let state = cx.global_mut::<Updates>();
    state.generation += 1;
    let generation = state.generation;
    let auto = state.enabled;
    cx.spawn(async move |this, cx| {
        let result = cx.background_executor().spawn(async move {
            let Some(release) = releases::latest(VERSION)? else { return Ok(None) };
            let version = release.version.clone();
            let (label, detail, url, pending) = if auto {
                let archive = release.download()?;
                (format!("{version} is ready"), "Installs when you quit. Learn more.".to_owned(),
                    "/docs/desktop#updates".to_owned(), Some(Pending { release, archive }))
            } else {
                (format!("Update to {version}"), "Download for Mac.".to_owned(),
                    format!("/desktop/files/languid-desktop-{version}-macos-arm64.zip"), None)
            };
            Ok::<_, anyhow::Error>(Some((api::Update { version, label, detail, url }, pending)))
        }).await;
        let _ = this.update(cx, |view, cx| {
            let state = cx.global_mut::<Updates>();
            if state.generation != generation { return; }
            state.pending = None;
            view.app_update = match result {
                Ok(Some((update, pending))) => { state.pending = pending; Some(update) }
                Ok(None) => None,
                Err(e) => { eprintln!("Desktop update unavailable: {e}"); None }
            };
            view.active.update(cx, |_, cx| cx.notify());
            cx.notify();
        });
    }).detach();
}

struct Installed {
    path: PathBuf,
    file: (u64, u64),
}
fn identity(path: &Path) -> Result<(u64, u64)> {
    let md = fs::symlink_metadata(path)?;
    ensure!(md.is_file() && md.uid() == unsafe { libc::geteuid() }, "not our executable");
    Ok((md.dev(), md.ino()))
}
impl Installed {
    fn here(home: &Path) -> Result<Self> {
        let exe = std::env::current_exe()?.canonicalize()?;
        let path = exe.ancestors().nth(3).context("not in an app")?.to_owned();
        let parent = path.parent().context("no Applications folder")?;
        ensure!(parent == home.join("Applications") || parent == Path::new("/Applications"));
        ensure!(matches!(path.file_name().and_then(|n| n.to_str()), Some("Languid Desktop.app" | "Languid.app")));
        ensure!(exe == path.join(EXEC) && fs::metadata(&path)?.uid() == unsafe { libc::geteuid() });
        Ok(Self { path, file: identity(&exe)? })
    }

    fn install(&self, cache: &Path, bytes: &[u8], from: &str, to: &str) -> Result<PathBuf> {
        fs::create_dir_all(cache)?;
        let stage = tempfile::Builder::new().prefix(&format!("previous-{from}-")).tempdir_in(cache)?;
        let other = stage.path().join("Languid Desktop.app");
        unpack(bytes, &other)?;
        validate_bundle(&other, to)?;
        let lock = File::open(&self.path)?;
        lock.try_lock()?;
        ensure!(self.path.canonicalize()? == self.path && identity(&self.path.join(EXEC))? == self.file,
                "installed app changed since launch");
        validate_bundle(&self.path, from)?;
        // Never follow a replaced bundle, remove the working version, elevate privileges,
        // or fall back to a copy on a different filesystem. A swap leaves the old app intact.
        let src = CString::new(other.as_os_str().as_encoded_bytes())?;
        let dst = CString::new(self.path.as_os_str().as_encoded_bytes())?;
        if unsafe { libc::renamex_np(src.as_ptr(), dst.as_ptr(), libc::RENAME_SWAP) } != 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let _ = stage.keep();
        Ok(other)
    }
}

// Only four fixed files. Archive names, path components, permissions, links and AppleDouble
// metadata are never used as instructions. A layout change requires an updater change first.
fn unpack(bytes: &[u8], destination: &Path) -> Result<()> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes))?;
    ensure!(zip.len() <= 48);
    fs::create_dir(destination)?;
    for (name, limit) in [("Contents/Info.plist", 64 * 1024), ("Contents/Resources/Languid.icns", 4 << 20),
                          ("Contents/_CodeSignature/CodeResources", 1 << 20), (EXEC, 128 << 20)] {
        let entry = zip.by_name(&format!("Languid.app/{name}"))?;
        let size = entry.size();
        ensure!(entry.is_file() && !entry.is_symlink() && size > 0 && size <= limit);
        let path = destination.join(name);
        fs::create_dir_all(path.parent().unwrap())?;
        let mut out = File::create_new(path)?;
        ensure!(std::io::copy(&mut entry.take(size + 1), &mut out)? == size);
        out.set_permissions(fs::Permissions::from_mode(if name == EXEC { 0o755 } else { 0o644 }))?;
        out.sync_all()?;
    }
    Ok(())
}
fn validate_bundle(app: &Path, version: &str) -> Result<()> {
    for (key, expected) in [("CFBundleIdentifier", "ai.languid.desktop"), ("CFBundleExecutable", "languid-desktop"),
                            ("CFBundleVersion", version), ("CFBundleShortVersionString", version), ("LSMinimumSystemVersion", "12.0")] {
        let out = Command::new("/usr/bin/plutil").args(["-extract", key, "raw", "-o", "-"])
            .arg(app.join("Contents/Info.plist")).output()?;
        ensure!(out.status.success() && std::str::from_utf8(&out.stdout)?.trim_end() == expected, "unexpected {key}");
    }
    let mut header = [0; 8];
    File::open(app.join(EXEC))?.read_exact(&mut header)?;
    ensure!(header == [0xcf, 0xfa, 0xed, 0xfe, 12, 0, 0, 1], "expected a thin arm64 executable");
    ensure!(Command::new("/usr/bin/codesign").args(["--verify", "--strict", "--deep"]).arg(app).status()?.success(),
            "invalid app seal");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requires_consent_and_tolerates_missing_preferences() {
        let home = tempfile::tempdir().unwrap();
        assert!(!opted_in(home.path()));
        save(home.path(), true).unwrap();
        assert!(opted_in(home.path()));
        save(home.path(), false).unwrap();
        assert!(!opted_in(home.path()));
    }
    #[test]
    fn broken_archive_never_touches_the_installed_app() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Languid.app");
        fs::create_dir(&path).unwrap();
        fs::write(path.join("keep"), b"intact").unwrap();
        let installed = Installed { path, file: (0,0) };
        assert!(installed.install(dir.path(), b"PK", "0.0.8", "0.0.9").is_err());
        assert_eq!(fs::read(installed.path.join("keep")).unwrap(), b"intact");
    }
    #[test]
    #[ignore = "set DESKTOP_OLD_ZIP, DESKTOP_OLD_VERSION and DESKTOP_NEW_ZIP for a release rehearsal"]
    fn rehearse_swap() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let old = fs::read(std::env::var("DESKTOP_OLD_ZIP")?)?;
        let new = fs::read(std::env::var("DESKTOP_NEW_ZIP")?)?;
        let from = std::env::var("DESKTOP_OLD_VERSION")?;
        let path = tmp.path().join("Languid.app");
        unpack(&old, &path)?;
        validate_bundle(&path, &from)?;
        let installed = Installed { file: identity(&path.join(EXEC))?, path: path.canonicalize()? };
        assert!(installed.install(tmp.path(), &new, &from, "99.99.99").is_err());
        validate_bundle(&installed.path, &from)?;
        let backup = installed.install(tmp.path(), &new, &from, VERSION)?;
        validate_bundle(&installed.path, VERSION)?;
        validate_bundle(&backup, &from)?;
        assert_eq!(identity(&backup.join(EXEC))?, installed.file);
        assert!(installed.install(tmp.path(), &new, &from, VERSION).is_err());
        validate_bundle(&installed.path, VERSION)?;
        Ok(())
    }
}
