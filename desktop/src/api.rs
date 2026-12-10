//! Languid's XRPC API (docs/site/developer-api.md) and the CLI's browser sign-in
//! (`/oauth/login/start` and `/oauth/login/poll`, as `languid login` uses them).
//! Blocking calls: the app runs them on GPUI's background executor.

use anyhow::{Context as _, Result, anyhow};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;

pub const DEFAULT_SERVICE: &str = "https://languid.ai";
const KEYRING_SERVICE: &str = "ai.languid.desktop";

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .user_agent(concat!("languid-desktop/", env!("CARGO_PKG_VERSION")))
        .build()
}

/// An error body: `{ "error": "AgentNotFound", "message": "…" }`.
fn describe(e: ureq::Error) -> anyhow::Error {
    match e {
        ureq::Error::Status(code, res) => {
            let body: Value = res.into_json().unwrap_or(Value::Null);
            let msg = body["message"].as_str().unwrap_or("").to_string();
            let err = body["error"].as_str().unwrap_or("").to_string();
            let mut e = anyhow!("{code} {err}: {msg}");
            if code == 401 {
                e = e.context(Unauthorized);
            }
            e
        }
        other => anyhow!("couldn't reach Languid: {other}").context(Offline),
    }
}

/// The sign-in ran out or was ended (401): sign in again.
#[derive(Debug)]
pub struct Unauthorized;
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

#[derive(Clone, Debug, Deserialize, serde::Serialize)]
pub struct Login {
    pub url: String,
    pub token: String,
    pub handle: String,
    #[serde(default, rename = "expiresAt")]
    pub expires_at: String,
}

impl Login {
    /// The saved sign-in from the system keychain (Keychain on macOS, Secret Service on Linux,
    /// Credential Manager on Windows). `LANGUID_URL` and `LANGUID_API_KEY` win when both are set,
    /// so a developer API key works without a browser sign-in.
    pub fn saved() -> Option<Login> {
        if let (Ok(url), Ok(token)) = (std::env::var("LANGUID_URL"), std::env::var("LANGUID_API_KEY")) {
            return Some(Login { url, token, handle: String::new(), expires_at: String::new() });
        }
        let entry = keyring::Entry::new(KEYRING_SERVICE, "login").ok()?;
        serde_json::from_str(&entry.get_password().ok()?).ok()
    }

    /// Keep the sign-in in the system keychain. Without one it lasts until the app quits.
    pub fn save(&self) -> Result<()> {
        let entry = keyring::Entry::new(KEYRING_SERVICE, "login")?;
        entry.set_password(&serde_json::to_string(self)?).context("no system keychain to keep the sign-in in")
    }

    pub fn forget() {
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, "login") {
            let _ = entry.delete_credential();
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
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
                    token: v["token"].as_str().unwrap_or_default().to_string(),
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
    pub rkey: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, rename = "updatedAt")]
    pub updated_at: String,
}

/// One turn of a thread, as the chat draws it.
#[derive(Clone, Debug)]
pub enum Turn {
    User(String),
    /// What the agent said, and how many tool calls came before it in that message.
    Agent { text: String, steps: usize },
    /// A routine's run starting (not something the owner wrote): its name and goal.
    Routine { name: String, goal: String },
}

/// A routine's wakeup as the service writes it (machineInput in src/machines.ts):
/// `Routine (not an owner message): "<name>". …` then `Goal:\n<goal>`.
pub fn routine_of(text: &str) -> Option<Turn> {
    let rest = text.strip_prefix("Routine (not an owner message)")?;
    let name = rest
        .strip_prefix(": \"")
        .and_then(|r| r.split_once("\"."))
        .map(|(n, _)| n.to_string())
        .unwrap_or_else(|| "Routine".into());
    let goal = text
        .split_once("Goal:\n")
        .map(|(_, g)| g.split("\n\n").next().unwrap_or("").trim().to_string())
        .unwrap_or_default();
    Some(Turn::Routine { name, goal })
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

impl Routine {
    /// When it runs, in words (as the Routines page says it).
    pub fn when(&self) -> String {
        let t = self.value.trigger.as_ref();
        match t.and_then(|t| t["type"].as_str()) {
            Some("threadSettled") => {
                let m = t.and_then(|t| t["quietMinutes"].as_u64()).unwrap_or(0);
                format!("After a conversation goes quiet for {}", minutes(m))
            }
            Some("schedule") => match t.and_then(|t| t["intervalSeconds"].as_u64()) {
                Some(s) => cadence(s),
                None => "Once".into(),
            },
            Some("jobEnd") => "When a background job ends".into(),
            Some("recordWritten") => format!("When a new {} record lands", t.and_then(|t| t["collection"].as_str()).unwrap_or("matching")),
            Some("webhook") => "When its link is called".into(),
            _ => "Never".into(),
        }
    }
}

fn minutes(m: u64) -> String {
    if m == 1 { "1 minute".into() } else { format!("{m} minutes") }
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

/// "Every day", "Every 2 hours" (cadence in src/schedules-page.ts).
pub fn cadence(seconds: u64) -> String {
    for (unit, size) in [("weeks", 604800), ("days", 86400), ("hours", 3600), ("minutes", 60), ("seconds", 1)] {
        if seconds % size == 0 {
            let k = seconds / size;
            return if k == 1 { format!("Every {}", &unit[..unit.len() - 1]) } else { format!("Every {k} {unit}") };
        }
    }
    format!("Every {seconds} seconds")
}

/// An action an agent waits on the owner's OK for (`ai.languid.approval.list`).
#[derive(Clone, Debug, Deserialize)]
pub struct Approval {
    pub uri: String,
    #[serde(default)]
    pub thread: Option<String>,
    #[serde(default)]
    pub tool: String,
    #[serde(default)]
    pub arguments: Value,
    #[serde(default)]
    pub intention: Option<String>,
    #[serde(default)]
    pub computer: Option<String>,
    /// The rule Always allow would save, when one fits.
    #[serde(default)]
    pub always: Option<Value>,
    /// Which agent asks (filled in by the client).
    #[serde(skip)]
    pub agent: String,
}

impl Approval {
    /// What Always allow would let run from now on, in words; None when it isn't offered.
    pub fn always_words(&self) -> Option<String> {
        let a = self.always.as_ref()?;
        let on = self.computer.as_deref().map(|c| format!(" on {c}")).unwrap_or_default();
        Some(if let Some(c) = a["command"].as_str() {
            format!("Always allow {c}{on}")
        } else if let Some(x) = a["xrpc"].as_str() {
            format!("Always allow {x}")
        } else if let Some(d) = a["domain"].as_str() {
            format!("Always allow {d}")
        } else {
            format!("Always allow {}{on}", self.tool)
        })
    }

    /// The call's details as lines to show: its arguments, one per line, without the intention
    /// (shown as the card's sentence). Long values are cut.
    pub fn details(&self) -> String {
        let args = match &self.arguments {
            Value::String(s) => serde_json::from_str::<Value>(s).unwrap_or(Value::String(s.clone())),
            v => v.clone(),
        };
        let cut = |s: &str| if s.chars().count() > 600 { format!("{}…", s.chars().take(600).collect::<String>()) } else { s.to_string() };
        match args {
            Value::Object(m) => m
                .iter()
                .filter(|(k, _)| k.as_str() != "call_intention")
                .map(|(k, v)| match v {
                    Value::String(s) if !s.contains('\n') => format!("{k}: {}", cut(s)),
                    Value::String(s) => format!("{k}:\n{}", cut(s)),
                    v => format!("{k}: {}", cut(&v.to_string())),
                })
                .collect::<Vec<_>>()
                .join("\n"),
            Value::Null => String::new(),
            Value::String(s) => cut(&s),
            v => cut(&v.to_string()),
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct Started {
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
    pub text: Option<String>,
    #[serde(default)]
    pub tool: Option<String>,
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
    #[serde(default)]
    pub error: Option<String>,
    /// Stopped by the owner (Stop), not failed.
    #[serde(default)]
    pub stopped: bool,
}

#[derive(Clone)]
pub struct Client {
    pub login: Login,
}

impl Client {
    pub fn new(login: Login) -> Self {
        Self { login }
    }

    fn get(&self, method: &str, query: &[(&str, &str)]) -> Result<Value> {
        let mut req = agent()
            .get(&format!("{}/xrpc/{method}", self.login.url))
            .set("Authorization", &format!("Bearer {}", self.login.token));
        for (k, v) in query {
            req = req.query(k, v);
        }
        Ok(req.call().map_err(describe)?.into_json()?)
    }

    fn post(&self, method: &str, body: Value) -> Result<Value> {
        Ok(agent()
            .post(&format!("{}/xrpc/{method}", self.login.url))
            .set("Authorization", &format!("Bearer {}", self.login.token))
            .send_json(body)
            .map_err(describe)?
            .into_json()?)
    }

    pub fn session(&self) -> Result<Session> {
        Ok(serde_json::from_value(self.get("ai.languid.session.get", &[])?)?)
    }

    /// The agent's threads, most recently active first.
    pub fn threads(&self, agent: &str) -> Result<Vec<ThreadInfo>> {
        let v = self.get("ai.languid.thread.list", &[("agent", agent)])?;
        Ok(serde_json::from_value(v["threads"].clone())?)
    }

    /// A thread's turns, from its transcript (`ai.languid.agent.getContext`).
    pub fn turns(&self, agent: &str, thread: &str) -> Result<Vec<Turn>> {
        let v = self.get("ai.languid.agent.getContext", &[("agent", agent), ("thread", thread)])?;
        Ok(parse_turns(&v["messages"]))
    }

    /// Send a message. No permissions mode: the service applies the agent's own setting.
    pub fn send(&self, agent: &str, thread: Option<&str>, prompt: &str) -> Result<Started> {
        let mut body = json!({
            "agent": agent,
            "prompt": prompt,
            "clientMessageId": uuid::Uuid::new_v4().to_string(),
            "via": "desktop",
        });
        if let Some(t) = thread {
            body["thread"] = json!(t);
        }
        Ok(serde_json::from_value(self.post("ai.languid.agent.run", body)?)?)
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

    /// Allow or deny one waiting action.
    /// Allow or deny one waiting action; `always` also saves the rule the request offers.
    pub fn answer(&self, agent: &str, request: &str, approved: bool, always: bool) -> Result<()> {
        let mut body = json!({ "agent": agent, "request": request, "approved": approved, "via": "desktop" });
        if always {
            body["always"] = json!(true);
        }
        self.post("ai.languid.approval.answer", body)?;
        Ok(())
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

fn text_of(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts
            .iter()
            .filter(|p| p["type"] == "text")
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n\n"),
        _ => String::new(),
    }
}

/// Transcript messages (pi-ai's shape: user, assistant with text and toolCall parts, toolResult)
/// as turns. An assistant message with only tool calls adds its steps to the next reply.
pub fn parse_turns(messages: &Value) -> Vec<Turn> {
    let mut turns = Vec::new();
    let mut steps = 0;
    for m in messages.as_array().into_iter().flatten() {
        match m["role"].as_str() {
            Some("user") => {
                let text = text_of(&m["content"]);
                if let Some(r) = routine_of(&text) {
                    turns.push(r);
                // System notes and wakes ride in user turns wrapped in tags; leave those out.
                } else if !text.trim().is_empty() && !text.trim_start().starts_with('<') {
                    turns.push(Turn::User(text));
                }
                steps = 0;
            }
            Some("assistant") => {
                let calls = m["content"].as_array().map(|p| p.iter().filter(|p| p["type"] == "toolCall").count()).unwrap_or(0);
                steps += calls;
                let text = text_of(&m["content"]);
                if !text.trim().is_empty() {
                    turns.push(Turn::Agent { text, steps });
                    steps = 0;
                }
            }
            _ => {}
        }
    }
    turns
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turns_fold_tool_calls_into_the_reply() {
        let v = json!([
            { "role": "user", "content": "hi" },
            { "role": "assistant", "content": [{ "type": "toolCall", "name": "bash" }] },
            { "role": "toolResult", "content": [{ "type": "text", "text": "ok" }] },
            { "role": "assistant", "content": [{ "type": "text", "text": "Done." }] },
            { "role": "user", "content": [{ "type": "text", "text": "<system-note>x</system-note>" }] },
        ]);
        let t = parse_turns(&v);
        assert_eq!(t.len(), 2);
        assert!(matches!(&t[1], Turn::Agent { text, steps: 1 } if text == "Done."));
    }

    #[test]
    fn times() {
        assert_eq!(unix("1970-01-02T00:00:00Z"), Some(86400));
        assert_eq!(unix("2026-12-09T21:00:00.000Z"), Some(1796850000));
    }

    #[test]
    fn routine_triggers_in_words() {
        assert_eq!(cadence(86400), "Every day");
        assert_eq!(cadence(7200), "Every 2 hours");
        let r: Routine = serde_json::from_value(json!({ "rkey": "a", "value": { "name": "Keeper", "trigger": { "type": "threadSettled", "quietMinutes": 30 } } })).unwrap();
        assert_eq!(r.when(), "After a conversation goes quiet for 30 minutes");
    }

    #[test]
    fn a_routine_is_a_marker() {
        let text = "Routine (not an owner message): \"Memory keeper\". Your owner set up this routine.\n\nGoal:\nKeep notes tidy.\n\n<conversation thread=\"x\">hi</conversation>";
        assert!(matches!(routine_of(text), Some(Turn::Routine { name, goal }) if name == "Memory keeper" && goal == "Keep notes tidy."));
        assert!(routine_of("hello").is_none());
    }

    #[test]
    fn approval_details_leave_out_the_intention() {
        let a: Approval = serde_json::from_value(json!({ "uri": "at://x", "tool": "bash", "arguments": "{\"call_intention\":\"Clean up\",\"command\":\"rm drafts/*.md\"}" })).unwrap();
        assert_eq!(a.details(), "command: rm drafts/*.md");
    }
}
