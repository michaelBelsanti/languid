//! Reveal an already-open local job after an owner click. Never start a server,
//! dial another computer, execute a shell, read a terminal or send it input.
use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
use serde_json::Value;
use std::{
    os::unix::fs::MetadataExt,
    path::PathBuf,
    process::{Command, Stdio},
};

fn cli() -> Option<PathBuf> {
    // Use the managed server CLI, not the case-insensitive Rex.app GUI path
    // or a shell wrapper on PATH. Older installations bundle the helper.
    let home = dirs::home_dir()?;
    [home.join("Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"),
     PathBuf::from("/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex")]
        .into_iter().find(|file| file.metadata().is_ok_and(|m| {
            m.is_file() && m.mode() & 0o002 == 0 && m.mode() & 0o111 != 0
                && (m.uid() == 0 || home.metadata().is_ok_and(|h| h.uid() == m.uid()))
        }))
}

fn run(exe: &std::path::Path, args: &[&str]) -> Option<Vec<u8>> {
    let mut command = Command::new(exe);
    command.env_clear().env("PATH", "/usr/bin:/bin");
    for name in ["HOME", "USER", "TMPDIR"] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    let out = command
        .args(["--autostart=false", "--timeout=1s"])
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    out.status.success().then_some(out.stdout)
}

fn hex(s: &str, prefix: &str, n: usize) -> bool {
    s.strip_prefix(prefix)
        .is_some_and(|suffix| suffix.len() == n && suffix.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn full(v: &Value, prefix: &str) -> Option<String> {
    let id = v.as_str()?;
    let uuid = id.strip_prefix(prefix)?;
    (uuid.len() == 36 && uuid::Uuid::parse_str(uuid).ok()?.to_string() == uuid).then(|| id.into())
}

#[derive(Debug, PartialEq)]
pub(super) struct Target {
    client: String,
    session: String,
    window: String,
    pid: i32,
}

// The runner already focused the bound block. Only follow that exact active
// window. A renamed tab, ambiguous app or change of focus gets manual directions.
fn resolve(label: &str, job: &str, layout: &Value, clients: &Value) -> Option<Target> {
    if layout["label"] != label {
        return None;
    }
    let active = full(&layout["active_window_id"], "window:")?;
    let mut windows = layout["windows"]
        .as_array()?
        .iter()
        .filter(|w| w["label"] == job);
    if windows.next()?["window_id"] != active || windows.next().is_some() {
        return None;
    }
    let mut apps = clients["clients"].as_array()?.iter().filter(|c| {
        c["info"]["platform"] == "macos"
            && c["info"]["kind"] == "app"
            && c["info"]["name"] == "Rex"
            && c["principal"]["kind"] == "peer"
            && c["principal"]["transport"] == "unix"
            && c["connection_state"] == "connected"
    });
    let app = apps.next()?;
    if apps.next().is_some() {
        return None;
    }
    Some(Target {
        client: full(&app["client_id"], "client:")?,
        session: full(&layout["session_id"], "session:")?,
        window: active,
        pid: i32::try_from(app["principal"]["pid"].as_u64()?)
            .ok()
            .filter(|p| *p > 0)?,
    })
}

pub(super) fn prepare(label: &str, job: &str) -> Option<Target> {
    if !hex(label, "languid-", 12) || !hex(job, "job_", 10) {
        return None;
    }
    let exe = cli()?;
    let layout =
        serde_json::from_slice(&run(&exe, &["session", "inspect", label, "--json"])?).ok()?;
    let clients = serde_json::from_slice(&run(&exe, &["client", "ls", "--json"])?).ok()?;
    resolve(label, job, &layout, &clients)
}

impl Target {
    fn with_app(&self, action: impl FnOnce(&NSRunningApplication) -> bool) -> bool {
        NSRunningApplication::runningApplicationWithProcessIdentifier(self.pid).is_some_and(|app| {
            app.bundleIdentifier()
                .is_some_and(|id| id.to_string() == "com.superlogical.rex")
                && NSRunningApplication::currentApplication().isActive()
                && action(&app)
        })
    }

    pub(super) fn ready(&self) -> bool {
        self.with_app(|_| true)
    }

    pub(super) fn select(self) -> Option<Self> {
        run(
            &cli()?,
            &[
                "-C",
                &self.client,
                "do",
                "session.select",
                &format!("session_id={}", self.session),
                &format!("window_id={}", self.window),
            ],
        )?;
        Some(self)
    }

    pub(super) fn activate(&self) -> bool {
        self.with_app(|app| app.activateWithOptions(NSApplicationActivationOptions::empty()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_the_unique_active_job_and_one_local_app() {
        let label = "languid-aaaa0000bbbb";
        let job = "job_123456789a";
        let id = "window:01a27763-19c4-74de-adf3-a803a770460f";
        let layout = json!({"label":label,"session_id":"session:01a27763-19ad-7ba0-ab06-94319ea71d70",
            "active_window_id":id,"windows":[{"label":job,"window_id":id}]});
        let app = json!({"info":{"kind":"app","name":"Rex","platform":"macos"},"connection_state":"connected",
            "principal":{"kind":"peer","transport":"unix","pid":123},"client_id":"client:01a2679d-93bc-7850-81b7-a818511804e7"});
        let clients = json!({"clients":[app,{"info":{"kind":"cli"}}]});
        let target = resolve(label, job, &layout, &clients).unwrap();
        assert_eq!((target.pid, target.window.as_str()), (123, id));
        assert!(resolve("languid-aaaa0000cccc", job, &layout, &clients).is_none());
        assert!(resolve(label, "job_9999999999", &layout, &clients).is_none());
        assert!(resolve(label, job, &layout, &json!({"clients":[app,app]})).is_none());
        for (ptr, value) in [
            ("/clients/0/principal/transport", "tcp"),
            ("/clients/0/client_id", "client:x"),
            ("/clients/0/connection_state", "disconnected"),
        ] {
            let mut bad = clients.clone();
            *bad.pointer_mut(ptr).unwrap() = json!(value);
            assert!(resolve(label, job, &layout, &bad).is_none());
        }
        for (ptr, value) in [
            ("/session_id", "session:other"),
            ("/windows/0/window_id", "window:other"),
        ] {
            let mut bad = layout.clone();
            *bad.pointer_mut(ptr).unwrap() = json!(value);
            assert!(resolve(label, job, &bad, &clients).is_none());
        }
        assert!(prepare("--help", job).is_none());
        assert!(prepare(label, "--help").is_none());
    }
}
