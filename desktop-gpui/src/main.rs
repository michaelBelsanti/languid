//! Languid for the desktop, on GPUI. Experimental.
//!
//! Sign in through the browser (the same flow as `languid login`), pick an agent, read its threads
//! and chat with it, the reply appearing as it's written. Styled after Foot and shell
//! (docs/design-system.md), light and dark following the system.

mod api;
mod input;
mod theme;

use api::{Client, LoginPoll, LoginStart, ThreadInfo, Turn};
use gpui::{
    Animation, AnimationExt, App, AssetSource, Bounds, Context, Entity, FocusHandle, Focusable,
    FontWeight, KeyBinding, QuitMode, ScrollHandle, SharedString, Task,
    Transformation, Window, WindowBounds, WindowOptions, actions, anchored, deferred, div,
    percentage, prelude::*, px, size, svg,
};
use gpui_platform::application;
use input::TextInput;
use std::borrow::Cow;
use std::time::Duration;
use theme::*;

actions!(languid, [Quit, NewThread]);

struct Assets;

impl AssetSource for Assets {
    fn load(&self, path: &str) -> gpui::Result<Option<Cow<'static, [u8]>>> {
        Ok(match path {
            "snail.svg" => Some(include_bytes!("../assets/snail.svg").as_slice().into()),
            "spiral.svg" => Some(include_bytes!("../assets/spiral.svg").as_slice().into()),
            "shell.svg" => Some(include_bytes!("../assets/shell.svg").as_slice().into()),
            _ => None,
        })
    }

    fn list(&self, _path: &str) -> gpui::Result<Vec<SharedString>> {
        Ok(vec![])
    }
}

/// The browser sign-in in progress.
#[derive(Default)]
struct SignIn {
    started: Option<LoginStart>,
    error: Option<String>,
}

/// The run the agent is working on in the open thread.
struct Live {
    run: String,
    since: u64,
    partial: String,
    steps: usize,
    /// An action waiting for the owner's OK (answer it in Languid's Inbox for now).
    waiting: Option<String>,
}

struct Languid {
    service: String,
    client: Option<Client>,
    sign_in: SignIn,
    handle: String,
    agents: Vec<String>,
    agent: Option<String>,
    menu_open: bool,
    threads: Vec<ThreadInfo>,
    thread: Option<String>,
    turns: Vec<Turn>,
    loading: bool,
    live: Option<Live>,
    error: Option<String>,
    composer: Entity<TextInput>,
    scroll: ScrollHandle,
    focus: FocusHandle,
    poller: Option<Task<()>>,
}

impl Languid {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let composer = cx.new(|cx| TextInput::new("Message", cx));
        cx.subscribe_in(&composer, window, |this, _, _: &input::Submitted, window, cx| this.send(window, cx))
            .detach();
        let service = std::env::var("LANGUID_URL").unwrap_or_else(|_| api::DEFAULT_SERVICE.to_string());
        let mut this = Self {
            service,
            client: None,
            sign_in: SignIn::default(),
            handle: String::new(),
            agents: vec![],
            agent: None,
            menu_open: false,
            threads: vec![],
            thread: None,
            turns: vec![],
            loading: false,
            live: None,
            error: None,
            composer,
            scroll: ScrollHandle::new(),
            focus: cx.focus_handle(),
            poller: None,
        };
        if let Some(login) = api::Login::saved() {
            this.service = login.url.clone();
            this.client = Some(Client::new(login));
            this.load_session(cx);
        }
        this
    }

    /// A failed call: a 401 sends the owner back to sign in; anything else shows under the header.
    fn fail(&mut self, e: anyhow::Error, cx: &mut Context<Self>) {
        if api::is_unauthorized(&e) && std::env::var("LANGUID_API_KEY").is_err() {
            api::Login::forget();
            self.client = None;
            self.live = None;
            self.sign_in = SignIn { error: Some("Your sign-in ran out. Sign in again.".into()), ..Default::default() };
        } else {
            self.error = Some(format!("{e:#}"));
        }
        cx.notify();
    }

    fn start_sign_in(&mut self, cx: &mut Context<Self>) {
        let service = self.service.clone();
        self.sign_in = SignIn::default();
        cx.notify();
        let started = cx.background_executor().spawn({
            let service = service.clone();
            async move { api::login_start(&service) }
        });
        self.poller = Some(cx.spawn(async move |this, cx| {
            let started = match started.await {
                Ok(s) => s,
                Err(e) => {
                    let _ = this.update(cx, |this, cx| {
                        this.sign_in.error = Some(format!("{e:#}"));
                        cx.notify();
                    });
                    return;
                }
            };
            let _ = open::that_detached(&started.url);
            let _ = this.update(cx, |this, cx| {
                this.sign_in.started = Some(started.clone());
                cx.notify();
            });
            let lifetime = Duration::from_secs_f64(started.expires_in.unwrap_or(600.));
            let until = std::time::Instant::now() + lifetime;
            while std::time::Instant::now() < until {
                cx.background_executor().timer(Duration::from_secs(2)).await;
                let poll = cx.background_executor().spawn({
                    let (service, started) = (service.clone(), started.clone());
                    async move { api::login_poll(&service, &started) }
                });
                let done = match poll.await {
                    Ok(LoginPoll::Pending) => continue,
                    Ok(LoginPoll::Expired) => break,
                    Ok(LoginPoll::Denied(msg)) => Err(msg),
                    Ok(LoginPoll::Done(login)) => Ok(login),
                    Err(e) => Err(format!("{e:#}")),
                };
                let _ = this.update(cx, |this, cx| match done {
                    Ok(login) => {
                        // Without a keychain the sign-in lasts until the app quits.
                        this.error = login.save().err().map(|e| format!("{e:#}. You'll sign in again next time."));
                        this.sign_in = SignIn::default();
                        this.client = Some(Client::new(login));
                        this.load_session(cx);
                    }
                    Err(msg) => {
                        this.sign_in = SignIn { error: Some(msg), ..Default::default() };
                        cx.notify();
                    }
                });
                return;
            }
            let _ = this.update(cx, |this, cx| {
                this.sign_in = SignIn { error: Some("That link timed out. Sign in again when you're ready.".into()), ..Default::default() };
                cx.notify();
            });
        }));
    }

    fn sign_out(&mut self, cx: &mut Context<Self>) {
        api::Login::forget();
        self.client = None;
        self.live = None;
        self.poller = None;
        self.agents.clear();
        self.threads.clear();
        self.turns.clear();
        self.thread = None;
        self.sign_in = SignIn::default();
        cx.notify();
    }

    fn load_session(&mut self, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else { return };
        self.loading = true;
        let task = cx.background_executor().spawn(async move { client.session() });
        cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| match r {
                Ok(s) => {
                    if !s.handle.is_empty() {
                        this.handle = s.handle;
                    }
                    let wanted = std::env::var("LANGUID_AGENT").ok();
                    this.agent = wanted.filter(|a| s.agents.contains(a)).or_else(|| s.agents.first().cloned());
                    this.agents = s.agents;
                    this.loading = false;
                    this.load_threads(true, cx);
                }
                Err(e) => {
                    this.loading = false;
                    this.fail(e, cx)
                }
            });
        })
        .detach();
    }

    fn load_threads(&mut self, open_first: bool, cx: &mut Context<Self>) {
        let (Some(client), Some(agent)) = (self.client.clone(), self.agent.clone()) else {
            cx.notify();
            return;
        };
        let task = cx.background_executor().spawn(async move { client.threads(&agent) });
        cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| match r {
                Ok(threads) => {
                    this.threads = threads;
                    if open_first {
                        if let Some(first) = this.threads.first().map(|t| t.rkey.clone()) {
                            this.open_thread(first, cx);
                        }
                    }
                    cx.notify();
                }
                Err(e) => this.fail(e, cx),
            });
        })
        .detach();
    }

    fn choose_agent(&mut self, agent: String, cx: &mut Context<Self>) {
        self.menu_open = false;
        if self.agent.as_ref() == Some(&agent) {
            cx.notify();
            return;
        }
        self.agent = Some(agent);
        self.thread = None;
        self.turns.clear();
        self.threads.clear();
        self.live = None;
        self.poller = None;
        self.load_threads(true, cx);
    }

    fn open_thread(&mut self, rkey: String, cx: &mut Context<Self>) {
        let (Some(client), Some(agent)) = (self.client.clone(), self.agent.clone()) else { return };
        if self.live.is_some() && self.thread.as_ref() != Some(&rkey) {
            // Leave the run going on the service; stop following it here.
            self.live = None;
            self.poller = None;
        }
        self.thread = Some(rkey.clone());
        self.turns.clear();
        self.loading = true;
        self.error = None;
        cx.notify();
        let task = cx.background_executor().spawn(async move { client.turns(&agent, &rkey) });
        cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| {
                this.loading = false;
                match r {
                    Ok(turns) => {
                        this.turns = turns;
                        this.scroll.scroll_to_bottom();
                        cx.notify();
                    }
                    Err(e) => this.fail(e, cx),
                }
            });
        })
        .detach();
    }

    fn new_thread(&mut self, _: &NewThread, window: &mut Window, cx: &mut Context<Self>) {
        self.thread = None;
        self.turns.clear();
        self.live = None;
        self.poller = None;
        self.error = None;
        window.focus(&self.composer.focus_handle(cx), cx);
        cx.notify();
    }

    fn send(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.composer.read(cx).text();
        let (Some(client), Some(agent)) = (self.client.clone(), self.agent.clone()) else { return };
        if text.trim().is_empty() || self.live.is_some() {
            return;
        }
        self.composer.update(cx, |c, cx| c.clear(window, cx));
        self.turns.push(Turn::User(text.clone()));
        self.error = None;
        self.live = Some(Live { run: String::new(), since: 0, partial: String::new(), steps: 0, waiting: None });
        self.scroll.scroll_to_bottom();
        cx.notify();
        let thread = self.thread.clone();
        let sent = cx.background_executor().spawn({
            let client = client.clone();
            async move { client.send(&agent, thread.as_deref(), &text) }
        });
        self.poller = Some(cx.spawn(async move |this, cx| {
            let started = match sent.await {
                Ok(s) => s,
                Err(e) => {
                    let _ = this.update(cx, |this, cx| {
                        this.live = None;
                        this.fail(e, cx)
                    });
                    return;
                }
            };
            let new_thread = this
                .update(cx, |this, cx| {
                    let new = this.thread.is_none();
                    this.thread = Some(started.thread.clone());
                    if let Some(live) = this.live.as_mut() {
                        live.run = started.run.clone();
                        live.since = started.since;
                    }
                    cx.notify();
                    new
                })
                .unwrap_or(false);
            if new_thread {
                let _ = this.update(cx, |this, cx| this.load_threads(false, cx));
            }
            if started.run.is_empty() {
                // A duplicate: the message is already in the thread.
                let _ = this.update(cx, |this, cx| {
                    this.live = None;
                    cx.notify()
                });
                return;
            }
            let mut since = started.since;
            loop {
                let poll = cx.background_executor().spawn({
                    let (client, run) = (client.clone(), started.run.clone());
                    async move { client.run(&run, since) }
                });
                let r = poll.await;
                let finished = this
                    .update(cx, |this, cx| {
                        let status = match r {
                            Ok(s) => s,
                            Err(e) => {
                                this.live = None;
                                this.fail(e, cx);
                                return true;
                            }
                        };
                        since = status.next;
                        let Some(live) = this.live.as_mut() else { return true };
                        for ev in status.events {
                            match ev.kind.as_str() {
                                "text" => {
                                    let text = ev.text.unwrap_or_default();
                                    if !text.trim().is_empty() {
                                        this.turns.push(Turn::Agent { text, steps: live.steps });
                                        live.steps = 0;
                                    }
                                    live.partial.clear();
                                }
                                "tool_call" => live.steps += 1,
                                "approval" => live.waiting = ev.tool.or(Some("an action".into())),
                                "tool_result" => live.waiting = None,
                                _ => {}
                            }
                        }
                        live.partial = status.partial.unwrap_or_default();
                        live.since = since;
                        this.scroll.scroll_to_bottom();
                        let done = status.status != "running";
                        if done {
                            this.live = None;
                            if status.status == "error" {
                                this.error = Some(status.error.unwrap_or_else(|| "The run failed.".into()));
                            }
                            this.load_threads(false, cx);
                        }
                        cx.notify();
                        done
                    })
                    .unwrap_or(true);
                if finished {
                    return;
                }
                cx.background_executor().timer(Duration::from_millis(400)).await;
            }
        }));
    }

    fn thread_name(&self) -> String {
        match &self.thread {
            None => "New thread".into(),
            Some(rkey) => self
                .threads
                .iter()
                .find(|t| &t.rkey == rkey)
                .map(|t| t.name.clone())
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| "Thread".into()),
        }
    }
}

impl Focusable for Languid {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

// ---- Pieces --------------------------------------------------------------------------------

fn display(text: impl Into<SharedString>, size: f32) -> gpui::Div {
    div().font_family(DISPLAY).text_size(px(size)).child(text.into())
}

/// The one filled pill in a place.
fn primary(id: &'static str, label: &'static str, t: Theme) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .h(px(CONTROL))
        .px(px(S4))
        .flex()
        .items_center()
        .rounded_full()
        .bg(t.fg)
        .text_color(t.bg)
        .text_size(px(T_SM))
        .font_weight(FontWeight::MEDIUM)
        .cursor_pointer()
        .hover(|s| s.opacity(0.86))
        .child(label)
}

/// A secondary action: an outlined pill, ink on hover.
fn outline(id: &'static str, label: &'static str, t: Theme) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .h(px(CONTROL))
        .px(px(S4))
        .flex()
        .items_center()
        .rounded_full()
        .border_1()
        .border_color(t.muted)
        .text_color(t.fg)
        .text_size(px(T_SM))
        .cursor_pointer()
        .hover(move |s| s.border_color(t.fg))
        .child(label)
}

fn label(text: &'static str, t: Theme) -> gpui::Div {
    div()
        .text_size(px(T_XS))
        .font_weight(FontWeight::MEDIUM)
        .text_color(t.muted)
        .child(text.to_uppercase())
}

/// The spiral, turning steadily about its centre: the agent is working.
fn running(t: Theme) -> impl IntoElement {
    svg()
        .path("spiral.svg")
        .size(px(16.))
        .text_color(t.fg)
        .with_animation(
            "running",
            Animation::new(Duration::from_millis(1400)).repeat(),
            |s, delta| s.with_transformation(Transformation::rotate(percentage(delta))),
        )
}

/// A reply's text: paragraphs, with fenced code as a Block.
fn rich(text: &str, t: Theme) -> gpui::Div {
    let mut out = div().flex().flex_col().gap(px(S3));
    let mut in_code = false;
    let mut code = String::new();
    let mut para = String::new();
    let flush = |out: gpui::Div, para: &mut String| {
        if para.trim().is_empty() {
            para.clear();
            return out;
        }
        let p = std::mem::take(para);
        out.child(div().child(p.trim_end().to_string()))
    };
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            if in_code {
                out = out.child(
                    div()
                        .bg(t.code)
                        .rounded(px(R_BLOCK))
                        .px(px(S4))
                        .py(px(S3))
                        .font_family(MONO)
                        .text_size(px(T_SM))
                        .child(std::mem::take(&mut code).trim_end().to_string()),
                );
            } else {
                out = flush(out, &mut para);
            }
            in_code = !in_code;
            continue;
        }
        if in_code {
            code.push_str(line);
            code.push('\n');
        } else if line.trim().is_empty() {
            out = flush(out, &mut para);
        } else {
            para.push_str(line);
            para.push('\n');
        }
    }
    if in_code && !code.is_empty() {
        para.push_str(&code);
    }
    flush(out, &mut para)
}

// ---- Screens -------------------------------------------------------------------------------

impl Languid {
    fn render_sign_in(&mut self, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let mut body = div()
            .flex()
            .flex_col()
            .items_center()
            .gap(px(S5))
            .max_w(px(420.))
            .child(svg().path("snail.svg").size(px(48.)).text_color(t.fg))
            .child(display("Languid", 36.).text_color(t.fg))
            .child(
                div()
                    .text_size(px(T_MD))
                    .text_color(t.ink2)
                    .text_center()
                    .child("Sign in through your browser, as you do in the terminal."),
            );
        if let Some(started) = &self.sign_in.started {
            body = body
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .items_center()
                        .gap(px(S2))
                        .child(label("Code", t))
                        .child(display(started.code.clone(), D_MD).text_color(t.fg)),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(S2))
                        .text_size(px(T_SM))
                        .text_color(t.muted)
                        .child(running(t))
                        .child("Approve in your browser when the codes match."),
                )
                .child(outline("reopen", "Open the page again", t).on_click({
                    let url = started.url.clone();
                    move |_, _, _| {
                        let _ = open::that_detached(&url);
                    }
                }));
        } else {
            body = body.child(primary("sign-in", "Sign in", t).on_click(cx.listener(|this, _, _, cx| this.start_sign_in(cx))));
        }
        if let Some(e) = &self.sign_in.error {
            body = body.child(div().text_size(px(T_SM)).text_color(t.red).text_center().child(e.clone()));
        }
        body = body.child(div().text_size(px(T_XS)).text_color(t.muted).child(self.service.clone()));
        div().size_full().flex().items_center().justify_center().child(body)
    }

    fn render_sidebar(&mut self, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let current = self.thread.clone();
        let rows = self.threads.iter().map(|th| {
            let on = current.as_ref() == Some(&th.rkey);
            let rkey = th.rkey.clone();
            let name = if th.name.is_empty() { "Untitled".to_string() } else { th.name.clone() };
            div()
                .id(SharedString::from(format!("th-{}", th.rkey)))
                // Rows keep their height: a long list scrolls instead of squashing them.
                .flex_none()
                .px(px(S3))
                .py(px(S2))
                .rounded(px(10.))
                .text_size(px(T_SM))
                .text_color(if on { t.fg } else { t.ink2 })
                .when(on, |d| d.bg(t.tint2))
                .hover(move |s| s.bg(t.tint2))
                .cursor_pointer()
                .overflow_hidden()
                .whitespace_nowrap()
                .text_ellipsis()
                .child(name)
                .on_click(cx.listener(move |this, _, _, cx| this.open_thread(rkey.clone(), cx)))
        });
        div()
            .w(px(264.))
            .h_full()
            .flex()
            .flex_col()
            .flex_none()
            .border_r_1()
            .border_color(t.hair)
            .child(
                // Lockup: the snail, then the wordmark. On a Mac the window buttons sit at its left.
                titlebar(div().id("titlebar-left"))
                    .h(px(64.))
                    .px(px(S4))
                    .when(cfg!(target_os = "macos"), |d| d.pl(px(TRAFFIC_LIGHTS)))
                    .flex()
                    .items_center()
                    .gap(px(S2))
                    .child(svg().path("snail.svg").size(px(18.)).text_color(t.fg))
                    .child(display("Languid", D_SM).text_color(t.fg)),
            )
            .child(div().px(px(S4)).pb(px(S2)).child(label("Threads", t)))
            .child(
                div()
                    .id("threads")
                    .flex_1()
                    .overflow_y_scroll()
                    .px(px(S2))
                    .flex()
                    .flex_col()
                    .gap(px(2.))
                    .children(rows),
            )
            .child(
                div()
                    .px(px(S4))
                    .py(px(S3))
                    .border_t_1()
                    .border_color(t.hair)
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .text_size(px(T_XS))
                            .text_color(t.muted)
                            .overflow_hidden()
                            .text_ellipsis()
                            .child(self.handle.clone()),
                    )
                    .child(
                        div()
                            .id("sign-out")
                            .text_size(px(T_XS))
                            .text_color(t.muted)
                            .cursor_pointer()
                            .hover(move |s| s.text_color(t.fg))
                            .child("Sign out")
                            .on_click(cx.listener(|this, _, _, cx| this.sign_out(cx))),
                    ),
            )
    }

    fn render_header(&mut self, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let agent = self.agent.clone().unwrap_or_else(|| "No agent".into());
        let mut switcher = div()
            .relative()
            .child(
                div()
                    .id("switcher")
                    .flex()
                    .items_center()
                    .gap(px(S1))
                    .cursor_pointer()
                    .text_color(t.fg)
                    .child(display(agent, D_SM))
                    .child(div().text_size(px(T_SM)).text_color(t.muted).child("▾"))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.menu_open = !this.menu_open;
                        cx.notify();
                    })),
            );
        if self.menu_open {
            let items = self.agents.iter().map(|a| {
                let on = self.agent.as_ref() == Some(a);
                let name = a.clone();
                div()
                    .id(SharedString::from(format!("agent-{a}")))
                    .px(px(S3))
                    .py(px(S2))
                    .rounded(px(10.))
                    .font_family(DISPLAY)
                    .text_size(px(T_MD))
                    .text_color(t.fg)
                    .when(on, |d| d.bg(t.tint2))
                    .hover(move |s| s.bg(t.tint2))
                    .cursor_pointer()
                    .child(a.clone())
                    .on_click(cx.listener(move |this, _, _, cx| this.choose_agent(name.clone(), cx)))
            });
            switcher = switcher.child(deferred(
                anchored().child(
                    div()
                        .id("agent-menu")
                        .mt(px(36.))
                        .min_w(px(200.))
                        .p(px(S1))
                        .bg(t.bg)
                        .border_1()
                        .border_color(t.line)
                        .rounded(px(R_PANEL))
                        .flex()
                        .flex_col()
                        .children(items)
                        .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                            this.menu_open = false;
                            cx.notify();
                        })),
                ),
            ));
        }
        titlebar(div().id("titlebar"))
            .h(px(64.))
            .flex_none()
            .px(px(S5))
            .flex()
            .items_center()
            .justify_between()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(S3))
                    .min_w_0()
                    .child(switcher)
                    .child(div().text_color(t.faint).child("/"))
                    .child(
                        div()
                            .text_size(px(T_MD))
                            .text_color(t.ink2)
                            .overflow_hidden()
                            .whitespace_nowrap()
                            .text_ellipsis()
                            .child(self.thread_name()),
                    ),
            )
            .child(outline("new-thread", "New thread", t).on_click(cx.listener(|this, _, window, cx| this.new_thread(&NewThread, window, cx))))
    }

    fn render_chat(&mut self, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let mut log = div().flex().flex_col().gap(px(S4)).py(px(S5));
        if self.turns.is_empty() && !self.loading && self.live.is_none() {
            log = log.child(
                div()
                    .pt(px(96.))
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap(px(S3))
                    .child(svg().path("shell.svg").size(px(24.)).text_color(t.faint))
                    .child(div().text_color(t.muted).text_size(px(T_MD)).child(match &self.agent {
                        Some(a) => format!("Write to {a} to start a thread."),
                        None => "You have no agents yet. Make one on languid.ai.".into(),
                    })),
            );
        }
        let mut last_user = false;
        for turn in &self.turns {
            match turn {
                Turn::User(text) => {
                    log = log.child(
                        div().flex().justify_end().when(!last_user, |d| d.mt(px(S2))).child(
                            div()
                                .max_w(relative_85())
                                .px(px(S4))
                                .py(px(S3))
                                .bg(t.tint)
                                .rounded_tl(px(14.))
                                .rounded_tr(px(14.))
                                .rounded_bl(px(14.))
                                .rounded_br(px(4.))
                                .text_color(t.fg)
                                .child(text.clone()),
                        ),
                    );
                    last_user = true;
                }
                Turn::Agent { text, steps } => {
                    let mut reply = div().flex().flex_col().gap(px(S2)).when(last_user, |d| d.mt(px(S2)));
                    if *steps > 0 {
                        reply = reply.child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(S2))
                                .text_size(px(T_SM))
                                .text_color(t.muted)
                                .child("✓")
                                .child(format!("Done · {steps} step{}", if *steps == 1 { "" } else { "s" })),
                        );
                    }
                    log = log.child(reply.child(rich(text, t).text_color(t.fg)));
                    last_user = false;
                }
            }
        }
        if let Some(live) = &self.live {
            let doing = match (&live.waiting, live.steps) {
                (Some(tool), _) => format!("Waiting for you: {tool}. Answer in Languid's Inbox."),
                (None, 0) if live.partial.is_empty() => "Thinking".into(),
                (None, 0) => "Writing".into(),
                (None, n) => format!("Working · {n} step{}", if n == 1 { "" } else { "s" }),
            };
            let mut block = div().flex().flex_col().gap(px(S2)).child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(S2))
                    .text_size(px(T_SM))
                    .text_color(t.muted)
                    .child(running(t))
                    .child(doing),
            );
            if !live.partial.is_empty() {
                block = block.child(rich(&live.partial, t).text_color(t.fg));
            }
            log = log.child(block);
        }
        if let Some(e) = &self.error {
            log = log.child(div().text_size(px(T_SM)).text_color(t.red).child(e.clone()));
        }

        let can_send = self.live.is_none() && self.agent.is_some();
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .child(
                div()
                    .id("log")
                    .flex_1()
                    .overflow_y_scroll()
                    .track_scroll(&self.scroll)
                    .child(div().w_full().flex().justify_center().px(px(S5)).child(div().w_full().max_w(px(640.)).child(log))),
            )
            .child(
                div().w_full().flex().justify_center().px(px(S5)).pt(px(S3)).pb(px(S5)).child(
                    div()
                        .w_full()
                        .max_w(px(640.))
                        .p(px(S1))
                        .pl(px(S4))
                        .flex()
                        .items_center()
                        .gap(px(S2))
                        .rounded(px(R_PANEL))
                        .border_1()
                        .border_color(t.muted)
                        .text_size(px(T_MD))
                        .text_color(t.fg)
                        .line_height(px(22.))
                        .child(div().flex_1().child(self.composer.clone()))
                        .child(
                            primary("send", "Send", t)
                                .when(!can_send, |d| d.opacity(0.4).cursor_default())
                                .on_click(cx.listener(|this, _, window, cx| this.send(window, cx))),
                        ),
                ),
            )
    }
}

/// The system's light or dark, unless LANGUID_THEME says which.
fn pick(a: gpui::WindowAppearance) -> Theme {
    match std::env::var("LANGUID_THEME").as_deref() {
        Ok("dark") => Theme::dark(),
        Ok("light") => Theme::light(),
        _ => Theme::for_appearance(a),
    }
}

/// Room at the left of the sidebar's top row for the Mac's window buttons.
const TRAFFIC_LIGHTS: f32 = 84.;

/// The paper runs under a transparent title bar, so a top row of the app stands in for it:
/// drag the window by it, and double-click to zoom, as the system's own would.
fn titlebar(d: gpui::Stateful<gpui::Div>) -> gpui::Stateful<gpui::Div> {
    d.window_control_area(gpui::WindowControlArea::Drag).on_click(|e, window, _| {
        if e.click_count() == 2 {
            window.titlebar_double_click();
        }
    })
}

fn relative_85() -> gpui::DefiniteLength {
    gpui::relative(0.85)
}

impl Render for Languid {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = theme(cx);
        let root = div()
            .key_context("Languid")
            .track_focus(&self.focus)
            .on_action(cx.listener(Self::new_thread))
            .size_full()
            .bg(t.bg)
            .text_color(t.fg)
            .font_family(SANS)
            .text_size(px(T_MD));
        let _ = window;
        if self.client.is_none() {
            return root.child(self.render_sign_in(t, cx)).into_any_element();
        }
        root.flex()
            .child(self.render_sidebar(t, cx))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .flex()
                    .flex_col()
                    .child(self.render_header(t, cx))
                    .child(self.render_chat(t, cx)),
            )
            .into_any_element()
    }
}

fn main() {
    application()
        .with_assets(Assets)
        .with_quit_mode(QuitMode::LastWindowClosed)
        .run(|cx: &mut App| {
            load_fonts(cx);
            input::bind_keys(cx);
            cx.bind_keys([
                KeyBinding::new(crate::primary_key!("q"), Quit, None),
                KeyBinding::new(crate::primary_key!("n"), NewThread, None),
            ]);
            cx.on_action(|_: &Quit, cx| cx.quit());
            cx.set_global(pick(cx.window_appearance()));
            let bounds = Bounds::centered(None, size(px(1100.), px(760.)), cx);
            let opening = cx.open_window(
                WindowOptions {
                    window_bounds: Some(WindowBounds::Windowed(bounds)),
                    app_id: Some("ai.languid.desktop".into()),
                    // The paper runs to the top of the window; the Mac's buttons sit in the 64px header row.
                    titlebar: Some(gpui::TitlebarOptions {
                        title: Some("Languid".into()),
                        appears_transparent: cfg!(target_os = "macos"),
                        traffic_light_position: Some(gpui::point(px(20.), px(25.))),
                    }),
                    ..Default::default()
                },
                move |window, cx| {
                    let view = cx.new(|cx| Languid::new(window, cx));
                    window
                        .observe_window_appearance(move |window, cx| {
                            cx.set_global(pick(window.appearance()));
                            window.refresh();
                        })
                        .detach();
                    let focus = view.read(cx).composer.focus_handle(cx);
                    window.focus(&focus, cx);
                    view
                },
            );
            cx.spawn(async move |cx| {
                let _ = opening.await;
                cx.update(|cx| cx.activate(true));
            })
            .detach();
        });
}
