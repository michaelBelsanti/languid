//! Languid's XRPC API (docs/site/developer-api.md) and the CLI's browser sign-in
//! (`/oauth/login/start` and `/oauth/login/poll`, as `languid login` uses them).
//! Blocking calls: the app runs them on GPUI's background executor.

use anyhow::{Result, anyhow};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;

pub const DEFAULT_SERVICE: &str = "https://languid.ai";
/// How long a send keeps trying the same message again before it shows a failure.
const SEND_PATIENCE: Duration = Duration::from_secs(45);

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .user_agent(concat!("languid-desktop/", env!("CARGO_PKG_VERSION")))
        .build()
}

/// A newer build of this app, as the service words it (src/desktop-release.ts).
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Update {
    pub version: String,
    /// A path on the service.
    pub url: String,
    pub label: String,
    pub detail: String,
}

/// What this build runs on, as the service names its downloads. Builds it publishes nothing for
/// (an Intel Mac, an Arm PC) say so, and the service offers them no update.
pub const PLATFORM: &str = if cfg!(target_os = "windows") && cfg!(target_arch = "x86_64") {
    "windows"
} else if cfg!(target_os = "macos") && cfg!(target_arch = "aarch64") {
    "macos"
} else if cfg!(target_os = "linux") && cfg!(target_arch = "x86_64") {
    "linux"
} else {
    "other"
};

/// Whether the service has a newer build of this app for this platform. Needs no sign-in.
pub fn desktop_update(service: &str) -> Result<Option<Update>> {
    let v: Value = agent()
        .get(&format!("{service}/desktop/release.json"))
        .query("platform", PLATFORM)
        .query("version", env!("CARGO_PKG_VERSION"))
        .call()
        .map_err(describe)?
        .into_json()?;
    Ok(serde_json::from_value(v["update"].clone()).ok())
}

/// An error body: `{ "error": "AgentNotFound", "message": "…" }`.
fn describe(e: ureq::Error) -> anyhow::Error {
    match e {
        ureq::Error::Status(code, res) => {
            let retry_after = res.header("retry-after").and_then(|v| v.trim().parse::<u64>().ok());
            let body: Value = res.into_json().unwrap_or(Value::Null);
            let msg = body["message"].as_str().unwrap_or("").to_string();
            let err = body["error"].as_str().unwrap_or("").to_string();
            if code == 404 && err == "RunNotFound" {
                return anyhow!(RunNotFound);
            }
            let mut e = anyhow!(Refused { status: code, error: err, message: msg, retry_after });
            if code == 401 {
                e = e.context(Unauthorized(None));
            }
            e
        }
        other => anyhow!("couldn't reach Languid: {other}").context(Offline),
    }
}

/// The service answered with an error: `{ "error", "message" }`, and Retry-After when it sent one.
#[derive(Debug)]
pub struct Refused {
    pub status: u16,
    pub error: String,
    pub message: String,
    pub retry_after: Option<u64>,
}
impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}: {}", self.status, self.error, self.message)
    }
}
impl std::error::Error for Refused {}

/// Whether sending the same message (same clientMessageId) again may go through: the service dedupes it, so a resend
/// never records it twice. Also how long to wait first.
fn resend_after(e: &anyhow::Error) -> Option<Duration> {
    if is_unauthorized(e) { return None; }
    if is_offline(e) { return Some(Duration::from_secs(2)); }
    let r = e.downcast_ref::<Refused>()?;
    let wait = |default: u64| Some(Duration::from_secs(r.retry_after.unwrap_or(default).clamp(1, 15)));
    match (r.status, r.error.as_str()) {
        // A PDS refusing writes says for how long; resend only when that's soon.
        (429, "PdsRateLimited") if r.retry_after.is_some_and(|s| s <= 10) => wait(5),
        (409, "ClientMessageConflict") if r.message.contains("is being sent") => wait(2),
        (502..=504, _) => wait(2),
        _ => None,
    }
}

/// A failed send as one short line: the service's own words when it gave them (thin client).
pub fn send_failure(e: &anyhow::Error) -> String {
    if is_unauthorized(e) { return "Sign in to Languid again.".into(); }
    if is_offline(e) { return "Couldn't reach Languid.".into(); }
    match e.downcast_ref::<Refused>() {
        Some(r) if r.status >= 500 => "Languid couldn't take your message.".into(),
        Some(r) if !r.message.is_empty() => sentence(&r.message),
        _ => "Languid couldn't take your message.".into(),
    }
}

/// Only shown on a request that still needs an answer. Never expose a raw socket or proxy error.
pub fn answer_failure(e: &anyhow::Error) -> String {
    match e.downcast_ref::<Refused>() {
        Some(r) if r.status < 500 && !r.message.is_empty() => sentence(&r.message),
        _ => "Couldn’t confirm your answer. Try again.".into(),
    }
}

/// "the thread is busy" → "The thread is busy."
fn sentence(s: &str) -> String {
    let s = s.trim();
    let mut out: String = s.chars().take(1).flat_map(char::to_uppercase).chain(s.chars().skip(1)).collect();
    if !out.ends_with(['.', '!', '?']) { out.push('.'); }
    out
}

/// Run IDs can expire during a service restart. The thread still has its history.
#[derive(Debug)]
pub struct RunNotFound;
impl std::fmt::Display for RunNotFound {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("This run is no longer available.")
    }
}

/// The sign-in ran out or was ended (401): sign in again.
#[derive(Debug)]
pub struct Unauthorized(Option<uuid::Uuid>);
impl std::fmt::Display for Unauthorized {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("your sign-in has run out or was ended")
    }
}

/// Languid didn't answer (no network, or it's restarting): try again soon.
#[derive(Debug)]
pub struct Offline;
impl std::fmt::Display for Offline {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Languid isn't reachable")
    }
}

pub fn is_offline(e: &anyhow::Error) -> bool {
    e.downcast_ref::<Offline>().is_some()
}

pub fn is_unauthorized(e: &anyhow::Error) -> bool {
    e.downcast_ref::<Unauthorized>().is_some()
}

#[derive(Clone, PartialEq, Deserialize, serde::Serialize)]
pub struct Login {
    pub url: String,
    #[serde(default)] // Desktop up through 0.0.13 saved a handle only.
    pub did: String,
    pub token: String,
    pub handle: String,
    #[serde(default, rename = "expiresAt")]
    pub expires_at: String,
}

#[derive(Clone, Deserialize)]
pub struct LoginStart {
    pub login: String,
    pub secret: String,
    pub code: String,
    pub url: String,
    #[serde(default, rename = "expiresIn")]
    pub expires_in: Option<f64>,
}

pub enum LoginPoll {
    Pending,
    Expired,
    Denied(String),
    Done(Login),
}

pub fn login_start(service: &str) -> Result<LoginStart> {
    let res = agent()
        .post(&format!("{service}/oauth/login/start"))
        .send_json(json!({}))
        .map_err(describe)?;
    let started: LoginStart = res.into_json()?;
    // Only open a sign-in page on the service itself.
    if !started.url.starts_with(&format!("{service}/")) {
        return Err(anyhow!("the sign-in link isn't on {service}"));
    }
    Ok(started)
}

pub fn login_poll(service: &str, started: &LoginStart) -> Result<LoginPoll> {
    match agent()
        .post(&format!("{service}/oauth/login/poll"))
        .send_json(json!({ "login": started.login, "secret": started.secret }))
    {
        Ok(res) => {
            let v: Value = res.into_json()?;
            Ok(match v["status"].as_str() {
                Some("done") => LoginPoll::Done(Login {
                    url: service.to_string(),
                    did: v["did"].as_str().unwrap_or_default().to_string(),
                    token: v["token"].as_str().filter(|v| !v.is_empty()).ok_or_else(|| anyhow!("Sign in again."))?.to_string(),
                    handle: v["handle"].as_str().unwrap_or_default().to_string(),
                    expires_at: v["expiresAt"].as_str().unwrap_or_default().to_string(),
                }),
                Some("denied") => LoginPoll::Denied(v["message"].as_str().unwrap_or("the sign-in was denied").to_string()),
                _ => LoginPoll::Pending,
            })
        }
        Err(ureq::Error::Status(404 | 410, _)) => Ok(LoginPoll::Expired),
        // The service is restarting (a deploy) or the network dropped: keep waiting.
        Err(ureq::Error::Status(code, _)) if code >= 500 || code == 429 => Ok(LoginPoll::Pending),
        Err(ureq::Error::Transport(_)) => Ok(LoginPoll::Pending),
        Err(e) => Err(describe(e)),
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct Session {
    pub did: String,
    #[serde(default)]
    pub handle: String,
    #[serde(default)]
    pub agents: Vec<String>,
    /// Each agent's handle by name, for its pages' addresses.
    #[serde(default, rename = "agentHandles")]
    pub agent_handles: std::collections::HashMap<String, String>,
    /// What to call each agent (the web's switcher label). Older services leave it out.
    #[serde(default, rename = "agentLabels")]
    pub agent_labels: std::collections::HashMap<String, String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ThreadInfo {
    pub excerpt: Option<String>,
    pub rkey: String,
    #[serde(default)]
    pub name: String,
    /// running, waiting or failed, as the service says (none when idle).
    #[serde(default)]
    pub state: Option<String>,
    /// The date group the service puts it under in this computer's time zone (Today, Yesterday,
    /// This week, Earlier). Older services leave it out.
    #[serde(default)]
    pub when: Option<String>,
}

/// Home, as the service lays it out (`ai.languid.home.get`).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Home {
    #[serde(default)]
    pub greeting: String,
    #[serde(default)]
    pub ideas: Vec<Idea>,
    #[serde(default)]
    pub agents: Vec<AgentState>,
}

/// The model menu, as the service groups it (`ai.languid.model.picker`).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Picker {
    pub current: PickerModel,
    #[serde(default)]
    pub groups: Vec<PickerGroup>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct PickerModel {
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// The current model's reasoning level.
    #[serde(default)]
    pub reasoning: Option<String>,
    /// The reasoning levels this model takes.
    #[serde(default)]
    pub levels: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct PickerGroup {
    pub label: String,
    pub models: Vec<PickerModel>,
}

/// One of Home's ideas: words for the message box, or a thread to pick up.
#[derive(Clone, Debug, Deserialize)]
pub struct Idea {
    pub text: String,
    #[serde(default)]
    pub sub: String,
    #[serde(default)]
    pub thread: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct AgentState {
    pub name: String,
    #[serde(default)]
    pub state: String,
}

/// One entry of a thread, as the service gives it (`ai.languid.thread.getItems`): the app only
/// draws these.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Turn {
    /// Something you wrote (`from`: someone else, through a chat app), and how many images came with it.
    You {
        text: String,
        #[serde(default, rename = "clientMessageId")]
        client_message_id: Option<String>,
        #[serde(default)]
        from: Option<String>,
        #[serde(default)]
        images: usize,
    },
    /// What the agent said, and how many steps it took since it last said something.
    Reply {
        #[serde(default)]
        text: String,
        #[serde(default)]
        steps: usize,
        /// Those steps, as the service words them.
        #[serde(default)]
        calls: Vec<Step>,
        #[serde(default)]
        error: Option<String>,
        #[serde(default, rename = "errorTone")]
        error_tone: Option<String>,
    },
    /// A routine's run starting: its name and goal.
    Routine { name: String, goal: String },
    /// A task's result coming back.
    Task { title: String, outcome: String, reply: String },
}

/// One step of a turn, as the chat's fold says it (the service's words).
#[derive(Clone, Debug, Deserialize)]
pub struct Step {
    /// Results and approvals refer to a live call by ID, not position.
    #[serde(skip)]
    pub id: String,
    #[serde(default)]
    pub what: String,
    #[serde(default)]
    pub call: String,
    #[serde(default)]
    pub r#where: String,
    /// done, failed or running.
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub output: Option<String>,
}

pub fn step_count(steps: usize) -> String {
    format!("{steps} step{}", if steps == 1 { "" } else { "s" })
}

impl Turn {
    pub fn message_id(&self) -> Option<&str> {
        match self {
            Turn::You { client_message_id, from: None, .. } => client_message_id.as_deref(),
            _ => None,
        }
    }

    #[cfg(test)]
    pub fn you(text: String, images: usize) -> Self {
        Turn::You { text, from: None, images, client_message_id: None }
    }
}

/// A memory block (`ai.languid.agent.describe`).
#[derive(Clone, Debug, Deserialize)]
pub struct MemoryBlock {
    pub label: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub limit: usize,
    #[serde(default, rename = "readOnly")]
    pub read_only: bool,
    #[serde(default)]
    pub pinned: bool,
}

/// A routine (`ai.languid.routines.list`): a Machine record and its last run.
#[derive(Clone, Debug, Deserialize)]
pub struct Routine {
    pub rkey: String,
    /// When it runs, in words, from the service.
    #[serde(default)]
    pub when: String,
    pub value: RoutineValue,
    #[serde(default, rename = "lastRun")]
    pub last_run: Option<LastRun>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct RoutineValue {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub goal: String,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub trigger: Option<Value>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct LastRun {
    #[serde(default)]
    pub thread: String,
    #[serde(default, rename = "createdAt")]
    pub created_at: String,
    #[serde(default)]
    pub status: String,
}

/// Seconds since 1970 for an ISO time like 2026-12-09T21:00:00.000Z (UTC).
fn unix(iso: &str) -> Option<i64> {
    let n = |r: std::ops::Range<usize>| iso.get(r)?.parse::<i64>().ok();
    let (y, m, d, hh, mm, ss) = (n(0..4)?, n(5..7)?, n(8..10)?, n(11..13)?, n(14..16)?, n(17..19).unwrap_or(0));
    // Days from civil (Howard Hinnant's algorithm).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some((era * 146097 + doe - 719468) * 86400 + hh * 3600 + mm * 60 + ss)
}

/// How long ago, in a few words: "just now", "5 min ago", "3 h ago", "2 days ago".
pub fn ago(iso: &str) -> String {
    let Some(t) = unix(iso) else { return String::new() };
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(t);
    match (now - t).max(0) {
        s if s < 60 => "just now".into(),
        s if s < 3600 => format!("{} min ago", s / 60),
        s if s < 86400 => format!("{} h ago", s / 3600),
        s if s < 2 * 86400 => "yesterday".into(),
        s => format!("{} days ago", s / 86400),
    }
}

/// An action an agent waits on the owner's OK for (`ai.languid.approval.list`), with its card in
/// the service's words.
#[derive(Clone, Debug, Deserialize)]
pub struct Approval {
    pub uri: String,
    #[serde(default)]
    pub thread: Option<String>,
    /// "Scout would like to delete the old drafts".
    #[serde(default)]
    pub question: String,
    /// "bash on clipper".
    #[serde(default)]
    pub sub: String,
    /// The call's arguments, one per line.
    #[serde(default)]
    pub details: String,
    /// Always allow's label, when the request offers a rule to save.
    #[serde(default, rename = "alwaysLabel")]
    pub always_label: Option<String>,
    /// Which agent asks (filled in by the client).
    #[serde(skip)]
    pub agent: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct History {
    pub items: Vec<Turn>,
    pub run: Option<String>,
    pub waiting: Option<Waiting>,
    #[serde(default, rename = "rexJobs")]
    pub rex_jobs: Vec<RexJob>,
}

fn valid_rex_session(session: &str) -> bool {
    session.strip_prefix("languid-").is_some_and(|name| {
        (4..=64).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

/// The service supplies only jobs the owner can open, newest first.
#[derive(Clone, Debug, Deserialize)]
pub struct RexJob {
    pub job: String,
    pub computer: String,
    pub label: String,
    pub interactive: bool,
    pub running: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Waiting {
    pub label: String,
    pub tag: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Started {
    #[serde(default)]
    pub accepted: String,
    pub run: String,
    pub thread: String,
    #[serde(default)]
    pub since: u64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct RunEvent {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub id: String,
    pub step: Option<Step>,
    pub tool: Option<String>,
    pub arguments: Option<String>,
    pub computer: Option<String>,
    pub output: Option<String>,
    #[serde(default, rename = "isError")]
    pub is_error: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct RunStatus {
    pub status: String,
    #[serde(default)]
    pub events: Vec<RunEvent>,
    #[serde(default)]
    pub next: u64,
    #[serde(default)]
    pub partial: Option<String>,
}

#[derive(Clone)]
pub struct Client {
    // Clones share this session's pool, including the two panes and the run poller.
    http: ureq::Agent,
    instance: uuid::Uuid,
    pub login: Login,
}

impl Client {
    pub fn new(login: Login) -> Self {
        Self { login, http: agent(), instance: uuid::Uuid::new_v4() }
    }

    // A previous sign-in can return a late 401 after the same account reconnects.
    fn error(&self, raw: ureq::Error) -> anyhow::Error {
        let mut e = describe(raw);
        if let Some(auth) = e.downcast_mut::<Unauthorized>() { auth.0 = Some(self.instance); }
        e
    }

    pub fn expired(&self, e: &anyhow::Error) -> bool {
        e.downcast_ref::<Unauthorized>().is_some_and(|auth| auth.0 == Some(self.instance))
    }

    fn get(&self, method: &str, query: &[(&str, &str)]) -> Result<Value> {
        let mut req = self.http
            .get(&format!("{}/xrpc/{method}", self.login.url))
            .set("Authorization", &format!("Bearer {}", self.login.token));
        for (k, v) in query {
            req = req.query(k, v);
        }
        let response = req.call().map_err(|e| {
            // A host rollout can briefly return a gateway error even when the
            // network works. Reads may resume; never replay a write here.
            let retryable = matches!(&e, ureq::Error::Status(502..=504, _));
            let error = self.error(e);
            if retryable { error.context(Offline) } else { error }
        })?;
        Ok(response.into_json()?)
    }

    fn post(&self, method: &str, body: Value) -> Result<Value> {
        Ok(self.http
            .post(&format!("{}/xrpc/{method}", self.login.url))
            .set("Authorization", &format!("Bearer {}", self.login.token))
            .send_json(body)
            .map_err(|e| self.error(e))?
            .into_json()?)
    }

    /// The owner's own Bluesky, as the service lays it out (`ai.languid.bluesky.getFeed`).
    pub fn bluesky_feed(&self, view: &str, cursor: Option<&str>) -> Result<Value> {
        let mut q = vec![("view", view)];
        if let Some(c) = cursor {
            q.push(("cursor", c));
        }
        self.get("ai.languid.bluesky.getFeed", &q)
    }

    /// Post, reply, like, repost or undo one (`ai.languid.bluesky.act`). Never retried: a post must not go twice.
    pub fn bluesky_act(&self, body: Value) -> Result<Value> {
        self.post("ai.languid.bluesky.act", body)
    }

    pub fn session(&self) -> Result<Session> {
        let session: Session = serde_json::from_value(self.get("ai.languid.session.get", &[])?)?;
        anyhow::ensure!(!session.did.is_empty() && (self.login.did.is_empty() || self.login.did == session.did),
            "The account didn’t match. Sign in again.");
        Ok(session)
    }

    /// The agent's threads, most recently active first.
    pub fn threads(&self, agent: &str) -> Result<Vec<ThreadInfo>> {
        let zone = iana_time_zone::get_timezone().unwrap_or_else(|_| "UTC".into());
        let v = self.get("ai.languid.thread.list", &[("agent", agent), ("zone", &zone)])?;
        Ok(serde_json::from_value(v["threads"].clone())?)
    }

    pub fn search_threads(&self, agent: &str, q: &str) -> Result<Vec<ThreadInfo>> {
        let v = self.get("ai.languid.thread.list", &[("agent", agent), ("q", q)])?;
        Ok(serde_json::from_value(v["threads"].clone())?)
    }

    /// A thread as the service lays it out for apps (`ai.languid.thread.getItems`).
    pub fn turns(&self, agent: &str, thread: &str) -> Result<History> {
        let v = self.get("ai.languid.thread.getItems", &[("agent", agent), ("thread", thread)])?;
        Ok(serde_json::from_value(v)?)
    }

    /// One owner action. Use the structured session name, never a command, URL or
    /// terminal address from the server. The computer must match the selected row.
    pub fn open_rex(&self, agent: &str, thread: &str, job: &RexJob) -> Result<String> {
        let reply = self.post(
            "ai.languid.thread.openRex",
            json!({ "agent": agent, "thread": thread, "job": job.job }),
        )?;
        let session = reply["session"].as_str().unwrap_or_default();
        anyhow::ensure!(
            reply["computer"] == job.computer && valid_rex_session(session),
            "Missing or mismatched Rex directions"
        );
        Ok(session.to_owned())
    }

    /// Dictation only returns a draft. Never retry this billed request automatically.
    pub fn transcribe(&self, agent: &str, wav: &[u8], seconds: u32) -> Result<String> {
        use base64::Engine as _;
        let body = json!({ "agent": agent, "audio": base64::engine::general_purpose::STANDARD.encode(wav),
            "mimeType": "audio/wav", "seconds": seconds });
        let response = self.post("ai.languid.voice.transcribe", body)?;
        let text = response["text"].as_str().unwrap_or_default().trim();
        anyhow::ensure!(!text.is_empty(), "No speech came through. Try again.");
        Ok(text.to_owned())
    }

    /// Send a message. No permissions mode: the service applies the agent's own setting.
    pub fn send(&self, agent: &str, thread: Option<&str>, prompt: &str, images: &[(String, String)], message_id: &str) -> Result<Started> {
        let mut body = json!({
            "agent": agent,
            "prompt": prompt,
            "clientMessageId": message_id,
            "via": "desktop",
        });
        if let Some(t) = thread {
            body["thread"] = json!(t);
        }
        // Images: base64 data and type, as the web chat sends them.
        if !images.is_empty() {
            body["images"] = json!(images.iter().map(|(data, mime)| json!({ "data": data, "mimeType": mime })).collect::<Vec<_>>());
        }
        // A resend carries the same clientMessageId, so the service records it once: a timeout or a busy PDS is tried
        // again here for a while before the person sees anything.
        let deadline = std::time::Instant::now() + SEND_PATIENCE;
        loop {
            match self.post("ai.languid.agent.run", body.clone()) {
                Ok(v) => return Ok(serde_json::from_value(v)?),
                Err(e) => match resend_after(&e) {
                    Some(wait) if std::time::Instant::now() + wait < deadline => std::thread::sleep(wait),
                    _ => return Err(e),
                },
            }
        }
    }

    /// Home for this agent, in this computer's time zone.
    pub fn home(&self, agent: &str) -> Result<Home> {
        let zone = iana_time_zone::get_timezone().unwrap_or_else(|_| "UTC".into());
        Ok(serde_json::from_value(self.get("ai.languid.home.get", &[("agent", agent), ("zone", &zone)])?)?)
    }

    /// The model menu for this agent.
    pub fn model_picker(&self, agent: &str) -> Result<Picker> {
        Ok(serde_json::from_value(self.get("ai.languid.model.picker", &[("agent", agent)])?)?)
    }

    /// Put the agent on a model, or (no model) change only its reasoning.
    pub fn set_model(&self, agent: &str, model: Option<(&str, &str)>, reasoning: Option<&str>) -> Result<()> {
        let mut body = json!({ "agent": agent });
        if let Some((p, id)) = model {
            body["provider"] = json!(p);
            body["model"] = json!(id);
        }
        if let Some(r) = reasoning {
            body["reasoning"] = json!(r);
        }
        self.post("ai.languid.agent.setModel", body)?;
        Ok(())
    }

    /// The agent's memory blocks.
    pub fn memory(&self, agent: &str) -> Result<Vec<MemoryBlock>> {
        let v = self.get("ai.languid.agent.describe", &[("agent", agent)])?;
        Ok(serde_json::from_value(v["blocks"].clone())?)
    }

    /// The agent's routines.
    pub fn routines(&self, agent: &str) -> Result<Vec<Routine>> {
        let v = self.get("ai.languid.routines.list", &[("agent", agent)])?;
        let list: Vec<Value> = serde_json::from_value(v["machines"].clone()).unwrap_or_default();
        // Old templates have no trigger: the Routines page doesn't list them.
        Ok(list.into_iter().filter_map(|m| serde_json::from_value::<Routine>(m).ok()).filter(|r| r.value.trigger.is_some()).collect())
    }

    /// Turn a routine on or off.
    pub fn set_routine_enabled(&self, agent: &str, rkey: &str, enabled: bool) -> Result<()> {
        self.post("ai.languid.routines.update", json!({ "agent": agent, "rkey": rkey, "enabled": enabled }))?;
        Ok(())
    }

    /// What the agent waits on the owner for, all threads.
    pub fn approvals(&self, agent: &str) -> Result<Vec<Approval>> {
        let v = self.get("ai.languid.approval.list", &[("agent", agent)])?;
        let mut list: Vec<Approval> = serde_json::from_value(v["approvals"].clone())?;
        for a in &mut list {
            a.agent = agent.to_string();
        }
        Ok(list)
    }

    /// Allow or deny once. A lost receipt isn't a reason to POST again: check whether
    /// the card is still open. A closed card makes no claim about which answer won.
    pub fn answer(&self, agent: &str, request: &str, approved: bool, always: bool) -> Result<()> {
        let mut body = json!({ "agent": agent, "request": request, "approved": approved, "via": "desktop" });
        if always {
            body["always"] = json!(true);
        }
        match self.post("ai.languid.approval.answer", body) {
            Ok(_) => Ok(()),
            Err(e) => {
                if let Some(r) = e.downcast_ref::<Refused>() {
                    if r.status == 409 && r.error == "NotWaiting" { return Ok(()); }
                    if r.status < 500 { return Err(e); }
                }
                let open = self.approvals(agent)?;
                if open.iter().any(|a| a.uri == request) { Err(e) } else { Ok(()) }
            }
        }
    }

    /// The agent's saved permissions mode: ask, auto or allow.
    pub fn approval_mode(&self, agent: &str) -> Result<String> {
        let v = self.get("ai.languid.agent.describe", &[("agent", agent)])?;
        Ok(v["approval"].as_str().unwrap_or("ask").to_string())
    }

    /// Save the agent's permissions mode.
    pub fn set_approval_mode(&self, agent: &str, mode: &str) -> Result<()> {
        self.post("ai.languid.agent.setApproval", json!({ "agent": agent, "approval": mode }))?;
        Ok(())
    }

    /// Stop a run, as Stop does in the chat.
    pub fn stop(&self, run: &str) -> Result<()> {
        self.post("ai.languid.agent.stopRun", json!({ "run": run }))?;
        Ok(())
    }

    pub fn run(&self, run: &str, since: u64) -> Result<RunStatus> {
        let since = since.to_string();
        Ok(serde_json::from_value(self.get("ai.languid.agent.getRun", &[("run", run), ("since", &since)])?)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_request_only_ends_its_own_login() {
        let login = Login { url: DEFAULT_SERVICE.into(), token: "mock".into(), did: "did:plc:a".into(),
            handle: "example.test".into(), expires_at: String::new() };
        let old = Client::new(login.clone());
        let response = ureq::Response::new(401, "Unauthorized", "{}").unwrap();
        let error = old.error(ureq::Error::Status(401, response));
        assert!(is_unauthorized(&error) && old.clone().expired(&error));
        assert!(!Client::new(login).expired(&error));
    }

    #[test]
    fn only_a_missing_run_signals_reconnection() {
        let error = |code, name| {
            let body = json!({"error": name, "message": "no run private-id"}).to_string();
            describe(ureq::Error::Status(code, ureq::Response::new(code, "Error", &body).unwrap()))
        };
        let missing = error(404, "RunNotFound");
        assert!(missing.is::<RunNotFound>());
        assert!(!format!("{missing:#}").contains("private-id"));
        assert!(!error(404, "ThreadNotFound").is::<RunNotFound>());
        assert!(!error(500, "RunNotFound").is::<RunNotFound>());
        assert!(is_unauthorized(&error(401, "RunNotFound")));
    }

    #[test]
    fn a_failed_send_reads_as_one_line_and_resends_only_when_safe() {
        let error = |code, name, retry: Option<&str>| {
            let body = json!({"error": name, "message": "Your PDS (pds.example) is limiting writes. Try again in 12 minutes."}).to_string();
            let mut raw = format!("HTTP/1.1 {code} Error\r\ncontent-type: application/json\r\n");
            if let Some(r) = retry { raw.push_str(&format!("retry-after: {r}\r\n")); }
            raw.push_str("\r\n");
            raw.push_str(&body);
            describe(ureq::Error::Status(code, raw.parse::<ureq::Response>().unwrap()))
        };
        let limited = error(429, "PdsRateLimited", Some("720"));
        assert_eq!(send_failure(&limited), "Your PDS (pds.example) is limiting writes. Try again in 12 minutes.");
        assert_eq!(resend_after(&limited), None, "minutes away: show it, don't wait");
        assert_eq!(resend_after(&error(429, "PdsRateLimited", Some("4"))), Some(Duration::from_secs(4)));
        assert_eq!(resend_after(&error(400, "InvalidRequest", None)), None);
        assert_eq!(resend_after(&error(401, "AuthRequired", None)), None);
        let offline = anyhow!("couldn't reach Languid: Network Error: timed out reading response").context(Offline);
        assert_eq!(send_failure(&offline), "Couldn't reach Languid.");
        assert!(resend_after(&offline).is_some());
        assert_eq!(send_failure(&error(500, "InternalServerError", None)), "Languid couldn't take your message.");
    }

    #[test]
    fn items_from_the_service() {
        let t: Vec<Turn> = serde_json::from_value(json!([
            { "kind": "routine", "name": "Memory keeper", "goal": "Keep notes", "at": "x" },
            { "kind": "you", "text": "hi", "at": "x" },
            { "kind": "reply", "text": "Done.", "steps": 2, "at": "x" },
        ]))
        .unwrap();
        assert!(matches!(&t[0], Turn::Routine { name, .. } if name == "Memory keeper"));
        assert!(matches!(&t[2], Turn::Reply { steps: 2, .. }));
    }

    #[test]
    fn only_plain_rex_session_names_are_copyable() {
        assert!(valid_rex_session("languid-0abebc309adb"));
        for name in ["", "--help", "languid-", "languid-1234\n", "rex://server", "languid-ab cd", "languid-../foo"] {
            assert!(!valid_rex_session(name));
        }
    }

    #[test]
    fn only_top_level_rex_jobs_enable_the_action() {
        let mut data = json!({"items":[{"kind":"reply", "text":"job_123", "calls":[
            {"what":"Run tests", "output":"job_123", "rexJobs":[{"job":"job_123"}]}
        ]}]});
        let old: History = serde_json::from_value(data.clone()).unwrap();
        assert!(old.rex_jobs.is_empty());
        data["rexJobs"] = json!([
            {"job":"job_2", "label":"Debug", "interactive":true, "computer":"lab", "running":true},
            {"job":"job_1", "label":"Run tests", "interactive":false, "computer":"mac", "running":false}
        ]);
        let h: History = serde_json::from_value(data).unwrap();
        let [latest, older] = h.rex_jobs.as_slice() else { panic!() };
        assert_eq!(latest.job, "job_2");
        assert_eq!(latest.label, "Debug");
        assert!(latest.interactive && latest.running);
        assert_eq!(older.computer, "mac");
        assert!(!older.interactive && !older.running);
    }

    #[test]
    fn a_step_count_never_claims_the_reply_succeeded() {
        let h: History = serde_json::from_value(json!({"run":"next", "items":[
            {"kind":"reply", "text":"", "steps":34, "calls":[{"status":"failed", "output":"log"}],
             "error":"Reached the 40-step limit", "errorTone":"quiet"},
            {"kind":"you", "text":"Next"},
            {"kind":"reply", "text":"Checking.", "steps":1, "calls":[{"status":"running"}]}
        ]})).unwrap();
        let Turn::Reply { steps, calls, error, error_tone, .. } = &h.items[0] else { panic!() };
        assert_eq!(step_count(*steps), "34 steps");
        assert_eq!(calls[0].output.as_deref(), Some("log"));
        assert_eq!(error.as_deref(), Some("Reached the 40-step limit"));
        assert_eq!(error_tone.as_deref(), Some("quiet"));
        let Turn::Reply { steps, calls, error, .. } = &h.items[2] else { panic!() };
        assert_eq!(step_count(*steps), "1 step");
        assert_eq!(calls[0].status, "running");
        assert!(error.is_none());
    }

    #[test]
    fn opening_a_thread_keeps_the_service_state() {
        let h: History = serde_json::from_value(json!({"items": [], "run": "abc"})).unwrap();
        assert_eq!(h.run.as_deref(), Some("abc"));
        let h: History = serde_json::from_value(json!({"items": [], "waiting": {"label":"Waiting", "tag":"Slow"}})).unwrap();
        assert!(h.run.is_none());
        assert_eq!(h.waiting.unwrap().tag, "Slow");
        assert!(serde_json::from_value::<History>(json!({"items":[]})).unwrap().waiting.is_none());
    }

    #[test]
    fn times() {
        assert_eq!(unix("1970-01-02T00:00:00Z"), Some(86400));
        assert_eq!(unix("2026-12-09T21:00:00.000Z"), Some(1796850000));
    }

}
