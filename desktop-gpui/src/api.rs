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
        other => anyhow!("couldn't reach Languid: {other}"),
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
}

#[derive(Clone, Debug, Deserialize)]
pub struct ThreadInfo {
    pub rkey: String,
    #[serde(default)]
    pub name: String,
}

/// One turn of a thread, as the chat draws it.
#[derive(Clone, Debug)]
pub enum Turn {
    User(String),
    /// What the agent said, and how many tool calls came before it in that message.
    Agent { text: String, steps: usize },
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

    pub fn send(&self, agent: &str, thread: Option<&str>, prompt: &str) -> Result<Started> {
        let mut body = json!({
            "agent": agent,
            "prompt": prompt,
            "clientMessageId": uuid::Uuid::new_v4().to_string(),
            "approval": "ask",
            "via": "desktop",
        });
        if let Some(t) = thread {
            body["thread"] = json!(t);
        }
        Ok(serde_json::from_value(self.post("ai.languid.agent.run", body)?)?)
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
                // System notes and wakes ride in user turns wrapped in tags; leave those out.
                if !text.trim().is_empty() && !text.trim_start().starts_with('<') {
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
}
