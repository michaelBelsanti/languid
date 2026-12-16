//! Languid for the desktop, on GPUI. Experimental.
//!
//! Sign in through the browser (the same flow as `languid login`), pick an agent, read its threads
//! and chat with it, the reply appearing as it's written. Styled after Foot and shell
//! (docs/design-system.md), light and dark following the system.
// A release build on Windows opens no console window beside the app.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod api;
mod accounts;
mod desktop;
use desktop::{AccountAction, Desktop};
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod releases;
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
mod updater;
mod input;
mod markdown;
mod theme;
mod workspace;
mod split;
mod quick;
#[cfg(feature = "mock-smoke")]
mod smoke;
mod conversation;
mod outgoing;
mod rex;
#[cfg(all(target_os = "macos", not(feature = "mock-smoke")))]
mod rex_mac;
mod work;
mod find;
mod voice;
mod zoom;
mod preferences;
mod sidebar;
mod bluesky;
use workspace::{Address, Delivery, Draft, Target, Workspace, following};

use api::{Approval, Client, LoginPoll, LoginStart, MemoryBlock, Routine, ThreadInfo, Turn};
use gpui::{
    Animation, AnimationExt, App, AssetSource, Bounds, Context, Entity, FocusHandle, Focusable,
    FontWeight, KeyBinding, QuitMode, ScrollHandle, SharedString, Task,
    Transformation, Window, WindowBounds, WindowOptions, actions, anchored, deferred, div,
    percentage, prelude::*, size, svg,
};
use zoom::px;
use gpui_platform::application;
use input::TextInput;
use std::borrow::Cow;
use std::time::Duration;
use theme::*;

actions!(languid, [Quit, NewThread, ToggleSplit, ToggleRailLabels, FocusPeer, FindInThread, FindNext, FindPrevious, Escape, Stop, CopySelection, GoHome, GoInbox, GoThreads, GoMemory, GoRoutines, OpenSettings, Palette, ClosePalette, Agent1, Agent2, Agent3, Agent4, Agent5, Agent6, Agent7, Agent8, Agent9, ZoomIn, ZoomOut, ResetZoom]);

/// Something the palette can do.
#[derive(Clone)]
enum PaletteItem {
    Page(View, &'static str),
    NewThread,
    Agent(String),
    Thread(String, String),
}

struct ComposerTip(SharedString);

impl Render for ComposerTip {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = theme(cx);
        div().px(px(S3)).py(px(S1)).rounded(px(R_BLOCK)).border_1().border_color(t.line)
            .bg(t.bg).text_color(t.fg).font_family(SANS).text_size(px(T_XS)).child(self.0.clone())
    }
}

struct Assets;

impl AssetSource for Assets {
    fn load(&self, path: &str) -> gpui::Result<Option<Cow<'static, [u8]>>> {
        Ok(match path {
            "snail.svg" => Some(include_bytes!("../assets/snail.svg").as_slice().into()),
            "spiral.svg" => Some(include_bytes!("../assets/spiral.svg").as_slice().into()),
            "shell.svg" => Some(include_bytes!("../assets/shell.svg").as_slice().into()),
            "logo.svg" => Some(include_bytes!("../assets/logo.svg").as_slice().into()),
            "home.svg" => Some(include_bytes!("../assets/home.svg").as_slice().into()),
            "show-labels.svg" => Some(include_bytes!("../assets/show-labels.svg").as_slice().into()),
            "hide-labels.svg" => Some(include_bytes!("../assets/hide-labels.svg").as_slice().into()),
            "account.svg" => Some(include_bytes!("../assets/account.svg").as_slice().into()),
            "inbox.svg" => Some(include_bytes!("../assets/inbox.svg").as_slice().into()),
            "threads.svg" => Some(include_bytes!("../assets/threads.svg").as_slice().into()),
            "memory.svg" => Some(include_bytes!("../assets/memory.svg").as_slice().into()),
            "routines.svg" => Some(include_bytes!("../assets/routines.svg").as_slice().into()),
            "settings.svg" => Some(include_bytes!("../assets/settings.svg").as_slice().into()),
            "copy.svg" => Some(include_bytes!("../assets/copy.svg").as_slice().into()),
            "copied.svg" => Some(include_bytes!("../assets/copied.svg").as_slice().into()),
            "shield.svg" => Some(include_bytes!("../assets/shield.svg").as_slice().into()),
            "search.svg" => Some(include_bytes!("../assets/search.svg").as_slice().into()),
            "plus.svg" => Some(include_bytes!("../assets/plus.svg").as_slice().into()),
            "jobs.svg" => Some(include_bytes!("../assets/jobs.svg").as_slice().into()),
            "mic.svg" => Some(include_bytes!("../assets/mic.svg").as_slice().into()),
            "image.svg" => Some(include_bytes!("../assets/image.svg").as_slice().into()),
            "x.svg" => Some(include_bytes!("../assets/x.svg").as_slice().into()),
            "chat.svg" => Some(include_bytes!("../assets/chat.svg").as_slice().into()),
            "shell-up.svg" => Some(include_bytes!("../assets/shell-up.svg").as_slice().into()),
            "bluesky.svg" => Some(include_bytes!("../assets/bluesky.svg").as_slice().into()),
            "reply.svg" => Some(include_bytes!("../assets/reply.svg").as_slice().into()),
            "repost.svg" => Some(include_bytes!("../assets/repost.svg").as_slice().into()),
            "like.svg" => Some(include_bytes!("../assets/like.svg").as_slice().into()),
            "liked.svg" => Some(include_bytes!("../assets/liked.svg").as_slice().into()),
            "follow.svg" => Some(include_bytes!("../assets/follow.svg").as_slice().into()),
            "mention.svg" => Some(include_bytes!("../assets/mention.svg").as_slice().into()),
            "quote.svg" => Some(include_bytes!("../assets/quote.svg").as_slice().into()),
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
    busy: bool,
    started: Option<LoginStart>,
    error: Option<String>,
}

/// What the main column shows: the chat, or one of the rail's pages.
#[derive(Clone, Copy, PartialEq)]
enum View {
    Home,
    Chat,
    Inbox,
    Memory,
    Routines,
    Bluesky,
}

/// The run the agent is working on in the open thread.
struct Live {
    run: String,
    since: u64,
    partial: String,
    calls: Vec<api::Step>,
}

#[derive(Clone, Copy, PartialEq)]
/// Agents opens from the header switcher, Plus from the composer's +; Model and Permissions go back to whichever opened them.
enum AgentMenu { Agents, Plus, Model, Permissions }

struct Languid {
    desktop: Option<gpui::WeakEntity<Desktop>>,
    verified: bool,
    parked: bool,
    owner: Option<gpui::WeakEntity<Self>>,
    side: Option<Entity<Self>>,
    split_open: bool,
    workspace: Workspace,
    session_epoch: u64,
    history_seq: u64,
    list_seq: u64,
    inbox_seq: u64,
    slow: Option<api::Waiting>,
    /// The command palette (Cmd+K): its search field and the row picked.
    palette: Option<Entity<TextInput>>,
    find: Option<find::Find>,
    search_note: Option<&'static str>,
    /// Images pasted into the message box, waiting to go with the next message.
    attachments: Vec<std::sync::Arc<gpui::Image>>,
    voice: voice::Voice,
    /// Agent settings live in the header menu, never alongside a draft.
    modes: std::collections::HashMap<String, String>,
    picker: Option<api::Picker>,
    menu: Option<AgentMenu>,
    /// The open menu came from the composer's + (it opens there), not the header.
    menu_at_plus: bool,
    /// Languid didn't answer the last call: say so quietly and keep trying.
    offline: bool,
    /// What we've seen, to show at once when you go back to it (then refreshed).
    turn_cache: std::collections::HashMap<(String, String), Vec<Turn>>,
    thread_cache: std::collections::HashMap<String, Vec<ThreadInfo>>,
    /// Turns from here on arrived while you watched: they rise into place.
    fresh_from: usize,
    fresh_gen: u64,
    /// Approvals already announced with a system notification (None until the first load, which
    /// announces nothing: those were waiting before the app opened).
    announced: Option<std::collections::HashSet<String>>,
    notification_scope: String,
    palette_ix: usize,
    palette_scroll: ScrollHandle,
    search: Option<Task<()>>,
    matches: Vec<ThreadInfo>,
    service: String,
    client: Option<Client>,
    sign_in: SignIn,
    handle: String,
    agents: Vec<String>,
    agent: Option<String>,
    /// The threads list beside the rail (the rail's Threads button).
    threads_open: bool,
    /// Only the primary pane owns the navigation preference, independent of the Threads list.
    rail_labels: bool,
    /// The Threads list shows every thread, not only the first nine.
    threads_all: bool,
    account_open: bool,
    agent_handles: std::collections::HashMap<String, String>,
    agent_labels: std::collections::HashMap<String, String>,
    threads: Vec<ThreadInfo>,
    thread: Option<String>,
    turns: Vec<Turn>,
    rex: rex::Rex,
    loading: bool,
    live: Option<Live>,
    /// The last run ID expired. The next thread refresh will pick up any new run.
    reconnecting: bool,
    error: Option<String>,
    composer: Entity<TextInput>,
    scroll: ScrollHandle,
    focus: FocusHandle,
    poller: Option<Task<()>>,
    view: View,
    /// Everything waiting on the owner, across agents (the Inbox).
    approvals: Vec<Approval>,
    /// Approvals being answered: their buttons wait.
    answering: std::collections::HashSet<String>,
    answer_errors: std::collections::HashMap<String, String>,
    approvals_poll: Option<Task<()>>,
    /// The open agent's memory blocks and routines, once loaded; Home's agents and their latest threads.
    memory: Option<Vec<MemoryBlock>>,
    routines: Option<Vec<Routine>>,
    home: Option<api::Home>,
    /// Each agent's state as the service says it (running, waiting, done, failed, idle).
    agent_states: std::collections::HashMap<String, String>,
    /// The Copy button just used, which says Copied for a moment.
    copied: Option<String>,
    copied_reset: Option<Task<()>>,
    /// Folds opened to show their steps (by turn), and steps opened to show their output.
    opened_steps: std::collections::HashSet<usize>,
    opened_output: std::collections::HashSet<(usize, usize)>,
    /// Routine markers opened to show the goal, by turn.
    opened: std::collections::HashSet<usize>,
    /// The owner's own Bluesky (the rail's Bluesky).
    bluesky: bluesky::Bluesky,
}

impl Languid {
    fn blank(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let composer = cx.new(|cx| TextInput::new("Message", cx));
        cx.subscribe_in(&composer, window, |this, _, _: &input::Submitted, window, cx| this.send(window, cx))
            .detach();
        cx.subscribe(&composer, |this, _, e: &input::PastedImages, cx| this.attach(e.0.clone(), cx)).detach();
        cx.subscribe(&composer, |_, _, _: &input::Changed, cx| cx.notify()).detach();
        let service = std::env::var("LANGUID_URL").unwrap_or_else(|_| api::DEFAULT_SERVICE.to_string());
        Self {
            desktop: None,
            verified: false,
            parked: false,
            owner: None,
            side: None,
            split_open: false,
            workspace: Workspace::default(),
            session_epoch: 0,
            history_seq: 0,
            list_seq: 0,
            inbox_seq: 0,
            slow: None,
            palette: None,
            find: None,
            search_note: None,
            attachments: vec![],
            modes: Default::default(),
            voice: voice::Voice::Idle,
            picker: None,
            menu: None,
            menu_at_plus: false,
            offline: false,
            turn_cache: Default::default(),
            thread_cache: Default::default(),
            fresh_from: 0,
            fresh_gen: 0,
            announced: None,
            notification_scope: format!("{}:", uuid::Uuid::new_v4()),
            palette_ix: 0,
            palette_scroll: ScrollHandle::new(),
            search: None,
            matches: Vec::new(),
            service,
            client: None,
            sign_in: SignIn::default(),
            handle: String::new(),
            agents: vec![],
            agent: None,
            threads_open: true,
            rail_labels: false,
            threads_all: false,
            account_open: false,
            agent_handles: Default::default(),
            agent_labels: Default::default(),
            threads: vec![],
            thread: None,
            turns: vec![],
            rex: Default::default(),
            loading: false,
            live: None,
            reconnecting: false,
            error: None,
            composer,
            scroll: ScrollHandle::new(),
            focus: cx.focus_handle(),
            poller: None,
            view: View::Chat,
            approvals: vec![],
            answering: Default::default(),
            answer_errors: Default::default(),
            approvals_poll: None,
            opened: Default::default(),
            opened_steps: Default::default(),
            opened_output: Default::default(),
            copied: None,
            memory: None,
            routines: None,
            home: None,
            agent_states: Default::default(),
            copied_reset: None,
            bluesky: bluesky::Bluesky::new(cx),
        }
    }

    /// A failed call: a 401 sends the owner back to sign in; anything else shows under the header.
    fn fail(&mut self, e: anyhow::Error, cx: &mut Context<Self>) {
        if api::is_offline(&e) {
            // Not an error to read: the header says Offline, and the next poll tries again.
            self.offline = true;
        } else if api::is_unauthorized(&e) && !self.desktop(cx).accounts.developer() {
            if self.client.as_ref().is_none_or(|client| !client.expired(&e)) { return; }
            self.sign_out(cx);
            self.sign_in = SignIn { error: Some("Your sign-in ran out. Sign in again.".into()), ..Default::default() };
        } else {
            self.error = Some(format!("{e:#}"));
        }
        cx.notify();
    }

    fn start_sign_in(&mut self, cx: &mut Context<Self>) {
        if self.sign_in.busy || self.client.is_some() { return; }
        let service = self.service.clone();
        self.sign_in = SignIn { busy: true, ..Default::default() };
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
                        this.sign_in = SignIn { error: Some(format!("{e:#}")), ..Default::default() };
                        cx.notify();
                    });
                    return;
                }
            };
            #[cfg(not(feature = "mock-smoke"))]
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
        self.voice = voice::Voice::Idle;
        self.approvals.clear();
        self.approvals_poll = None;
        if let Some(owner) = self.owner.clone() {
            cx.defer(move |cx| { let _ = owner.update(cx, |this, cx| this.sign_out(cx)); });
            return;
        }
        if let Some(client) = &self.client { cx.emit(AccountAction::Ended(client.login.clone())); }
        self.verified = false;
        self.side = None;
        self.split_open = false;
        self.session_epoch += 1;
        self.history_seq += 1;
        self.list_seq += 1;
        self.workspace = Workspace::default();
        self.attachments.clear();
        self.composer.update(cx, |c, cx| c.forget(cx));
        self.turn_cache.clear();
        self.thread_cache.clear();
        self.agent = None;
        self.agent_labels.clear();
        self.agent_handles.clear();
        self.agent_states.clear();
        self.handle.clear();
        self.home = None;
        self.routines = None;
        self.memory = None;
        self.bluesky.feed = None;
        self.bluesky.reply = None;
        self.bluesky.said = None;
        self.bluesky.pictures.clear(self.client.as_ref(), cx);
        self.bluesky.composer.update(cx, |c, cx| c.empty(cx));
        self.bluesky.reply_box.update(cx, |c, cx| c.empty(cx));
        self.slow = None;
        self.picker = None;
        self.modes.clear();
        self.clear_palette();
        self.account_open = false;
        self.menu = None;
        self.error = None;
        self.answering.clear();
        self.answer_errors.clear();
        self.dismiss_approvals(cx);
        if !self.parked { cx.global_mut::<markdown::Selection>().clear(); }
        self.view = View::Chat;
        self.client = None;
        self.live = None;
        self.reconnecting = false;
        self.poller = None;
        self.agents.clear();
        self.threads.clear();
        self.turns.clear();
        self.rex = Default::default();
        self.thread = None;
        self.sign_in = SignIn::default();
        self.find = None;
        self.offline = false;
        self.loading = false;
        self.scroll = ScrollHandle::new();
        self.opened_steps.clear();
        self.opened_output.clear();
        self.opened.clear();
        cx.notify();
    }

    fn load_session(&mut self, cx: &mut Context<Self>) {
        let epoch = self.session_epoch;
        let Some(client) = self.client.clone() else { return };
        self.loading = true;
        self.error = None;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let mut pause = 1;
            loop {
                let read = client.clone();
                let result = cx.background_executor().spawn(async move { read.session() }).await;
                let retry = result.as_ref().is_err_and(api::is_offline);
                let active = this.update(cx, |this, cx| {
                    if this.session_epoch != epoch { return false; }
                    match result {
                        Ok(s) => cx.emit(AccountAction::Verified(s)),
                        Err(e) => {
                            this.loading = retry;
                            this.fail(e, cx);
                        }
                    }
                    retry
                }).unwrap_or(false);
                if !active { break; }
                cx.background_executor().timer(Duration::from_secs(pause)).await;
                if !this.update(cx, |v, _| v.session_epoch == epoch && v.client.is_some()).unwrap_or(false) { break; }
                pause = (pause * 2).min(30);
            }
        }).detach();
    }

    fn load_threads(&mut self, open_first: bool, cx: &mut Context<Self>) {
        let (Some(client), Some(agent)) = (self.client.clone(), self.agent.clone()) else {
            cx.notify();
            return;
        };
        self.list_seq += 1;
        let seq = self.list_seq;
        let navigation = self.fresh_gen;
        if self.threads.is_empty() {
            if let Some(cached) = self.thread_cache.get(&agent) {
                self.threads = cached.clone();
            }
        }
        let task = cx.background_executor().spawn({
            let agent = agent.clone();
            async move { client.threads(&agent) }
        });
        cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| match r {
                _ if this.list_seq != seq || this.agent.as_ref() != Some(&agent) => return,
                Ok(threads) => {
                    this.offline = false;
                    this.thread_cache.insert(agent.clone(), threads.clone());
                    this.threads = threads;
                    if open_first && !this.voice.active() && this.fresh_gen == navigation && this.composer.read(cx).text().is_empty() && this.attachments.is_empty() {
                        let previous = this.workspace.last.get(&agent).filter(|id| this.threads.iter().any(|t| &t.rkey == *id));
                        if let Some(first) = previous.cloned().or_else(|| this.threads.first().map(|t| t.rkey.clone())) {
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
        self.menu = None;
        if self.agent.as_ref() == Some(&agent) {
            cx.notify();
            return;
        }
        self.clear_palette();
        self.reset_chat();
        self.agent = Some(agent);
        self.threads.clear();
        self.picker = None;
        self.home = None;
        self.load_threads(true, cx);
        self.load_picker(cx);
        cx.notify();
        // An agent's page follows the switch.
        if matches!(self.view, View::Home | View::Memory | View::Routines) {
            self.show(self.view, cx);
        }
    }

    /// Go to one of the rail's pages, loading what it shows.
    fn show(&mut self, view: View, cx: &mut Context<Self>) {
        // The app menu targets the focused view. Pages belong to the main
        // workspace; opening one in a rail-less pane strands the user there.
        if let Some(owner) = self.owner.clone() {
            cx.defer(move |cx| { let _ = owner.update(cx, |main, cx| main.show(view, cx)); });
            return;
        }
        self.clear_palette();
        let epoch = self.session_epoch;
        let requested = self.agent.clone();
        self.view = view;
        self.menu = None;
        self.rex.expanded = false;
        if view != View::Chat {
            self.find = None;
            if let Some(side) = &self.side { side.update(cx, |pane, _| { pane.voice = voice::Voice::Idle; pane.rex.expanded = false; }); }
        }
        self.account_open = false;
        let Some(client) = self.client.clone() else { return };
        let agent = self.agent.clone().unwrap_or_default();
        match view {
            View::Chat => {}
            View::Bluesky => self.bluesky_open(self.bluesky.tab, cx),
            View::Inbox => self.refresh_approvals(cx),
            View::Memory => {
                self.memory = None;
                let task = cx.background_executor().spawn(async move { client.memory(&agent) });
                cx.spawn(async move |this, cx| {
                    let r = task.await;
                    let _ = this.update(cx, |this, cx| match r {
                        _ if this.session_epoch != epoch || this.agent != requested || this.view != view => return,
                        Ok(b) => {
                            this.memory = Some(b);
                            cx.notify()
                        }
                        Err(e) => this.fail(e, cx),
                    });
                })
                .detach();
            }
            View::Routines => {
                self.routines = None;
                let task = cx.background_executor().spawn(async move { client.routines(&agent) });
                cx.spawn(async move |this, cx| {
                    let r = task.await;
                    let _ = this.update(cx, |this, cx| match r {
                        _ if this.session_epoch != epoch || this.agent != requested || this.view != view => return,
                        Ok(list) => {
                            this.routines = Some(list);
                            cx.notify()
                        }
                        Err(e) => this.fail(e, cx),
                    });
                })
                .detach();
            }
            View::Home => {
                let task = cx.background_executor().spawn(async move { client.home(&agent) });
                cx.spawn(async move |this, cx| {
                    let r = task.await;
                    let _ = this.update(cx, |this, cx| match r {
                        _ if this.session_epoch != epoch || this.agent != requested || this.view != view => return,
                        Ok(h) => {
                            this.home = Some(h);
                            cx.notify()
                        }
                        Err(e) => this.fail(e, cx),
                    });
                })
                .detach();
            }
        }
        cx.notify();
    }

    fn set_routine_enabled(&mut self, rkey: String, enabled: bool, cx: &mut Context<Self>) {
        let epoch = self.session_epoch;
        let (Some(client), Some(agent)) = (self.client.clone(), self.agent.clone()) else { return };
        if let Some(r) = self.routines.as_mut().and_then(|l| l.iter_mut().find(|r| r.rkey == rkey)) {
            r.value.enabled = enabled;
        }
        cx.notify();
        let task = cx.background_executor().spawn(async move { client.set_routine_enabled(&agent, &rkey, enabled) });
        cx.spawn(async move |this, cx| {
            if let Err(e) = task.await {
                let _ = this.update(cx, |this, cx| {
                    if this.session_epoch != epoch { return; }
                    this.fail(e, cx);
                    this.show(View::Routines, cx);
                });
            }
        })
        .detach();
    }

    /// Keep the Inbox current: now, then every 20 seconds while signed in.
    fn watch_approvals(&mut self, cx: &mut Context<Self>) {
        self.approvals_poll = Some(cx.spawn(async move |this, cx| loop {
            if this
                .update(cx, |this, cx| {
                    this.refresh_approvals(cx);
                    this.refresh_states(cx);
                    if this.split_open && this.view == View::Chat {
                        if let Some(side) = &this.side {
                            side.update(cx, |pane, cx| {
                                pane.load_threads(false, cx);
                                pane.refresh_visible_thread(cx);
                            });
                        }
                    }
                })
                .is_err()
            {
                return;
            }
            cx.background_executor().timer(Duration::from_secs(20)).await;
        }));
    }

    /// Every agent's state and the threads' (the shells), from the service.
    fn refresh_states(&mut self, cx: &mut Context<Self>) {
        let epoch = self.session_epoch;
        let seq = self.list_seq;
        let (Some(client), Some(agent)) = (self.client.clone(), self.agent.clone()) else { return };
        let task = cx.background_executor().spawn(async move { anyhow::Ok((client.home(&agent)?, client.threads(&agent)?, agent)) });
        cx.spawn(async move |this, cx| {
            if let Ok((home, threads, agent)) = task.await {
                let _ = this.update(cx, |this, cx| {
                    if this.session_epoch != epoch { return; }
                    this.agent_states = home.agents.iter().map(|a| (a.name.clone(), a.state.clone())).collect();
                    if this.list_seq == seq && this.agent.as_ref() == Some(&agent) {
                        this.thread_cache.insert(agent, threads.clone());
                        this.threads = threads;
                        this.refresh_visible_thread(cx);
                        if this.view == View::Home {
                            this.home = Some(home);
                        }
                    }
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn refresh_approvals(&mut self, cx: &mut Context<Self>) {
        if self.parked { return; }
        let epoch = self.session_epoch;
        if let Some(owner) = self.owner.clone() {
            cx.defer(move |cx| { let _ = owner.update(cx, |this, cx| this.refresh_approvals(cx)); });
            return;
        }
        let Some(client) = self.client.clone() else { return };
        self.inbox_seq += 1;
        let seq = self.inbox_seq;
        let agents = self.agents.clone();
        let task = cx.background_executor().spawn(async move {
            let mut all = vec![];
            for a in agents {
                all.extend(client.approvals(&a)?);
            }
            anyhow::Ok(all)
        });
        cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| match r {
                _ if this.session_epoch != epoch || this.inbox_seq != seq => return,
                Ok(all) => {
                    this.offline = false;
                    this.announce(&all, cx);
                    this.answer_errors.retain(|uri, _| all.iter().any(|a| &a.uri == uri));
                    this.approvals = all;
                    this.sync_inbox(cx);
                    cx.notify();
                }
                Err(e) if api::is_unauthorized(&e) => this.fail(e, cx),
                Err(e) if api::is_offline(&e) => {
                    this.offline = true;
                    cx.notify();
                }
                Err(e) => eprintln!("languid-desktop: approvals: {e:#}"),
            });
        })
        .detach();
    }

    fn dismiss_approvals(&mut self, cx: &mut Context<Self>) {
        for uri in self.announced.take().unwrap_or_default() {
            cx.dismiss_system_notification(&format!("{}{uri}", self.notification_scope)).detach();
        }
        self.notification_scope = format!("{}:", uuid::Uuid::new_v4());
    }

    /// A system notification for each approval that's new since the last look, with Allow and
    /// Deny on it; answered ones are taken down.
    fn announce(&mut self, all: &[Approval], cx: &mut Context<Self>) {
        let now: std::collections::HashSet<String> = all.iter().map(|a| a.uri.clone()).collect();
        if let Some(seen) = &self.announced {
            for a in all.iter().filter(|a| !seen.contains(&a.uri)) {
                cx.show_system_notification(gpui::SystemNotification {
                    tag: format!("{}{}", self.notification_scope, a.uri).into(),
                    title: a.question.clone().into(),
                    body: a.sub.clone().into(),
                    actions: {
                        let mut v = vec![
                            gpui::SystemNotificationAction { id: "allow".into(), label: "Allow".into() },
                            gpui::SystemNotificationAction { id: "deny".into(), label: "Deny".into() },
                        ];
                        if a.always_label.is_some() {
                            v.push(gpui::SystemNotificationAction { id: "always".into(), label: "Always allow".into() });
                        }
                        v
                    },
                });
            }
            for gone in seen.difference(&now) {
                cx.dismiss_system_notification(&format!("{}{gone}", self.notification_scope)).detach();
            }
        }
        self.announced = Some(now);
    }

    /// A press on an approval's notification: Allow, Deny, or (its body) open its thread.
    fn notification_response(&mut self, r: gpui::SystemNotificationResponse, window: &mut Window, cx: &mut Context<Self>) {
        let Some(uri) = r.tag.strip_prefix(self.notification_scope.as_str()) else { return };
        let Some(a) = self.approvals.iter().find(|a| a.uri == uri).cloned() else { return };
        match r.action_id.as_deref() {
            Some("allow") => self.answer(a, true, false, cx),
            Some("deny") => self.answer(a, false, false, cx),
            Some("always") => self.answer(a, true, true, cx),
            _ => {
                window.activate_window();
                self.open_approval_thread(&a, cx);
            }
        }
    }

    fn answer(&mut self, a: Approval, approved: bool, always: bool, cx: &mut Context<Self>) {
        let epoch = self.session_epoch;
        let Some(client) = self.client.clone() else { return };
        if let Some(owner) = self.owner.clone() {
            cx.defer(move |cx| { let _ = owner.update(cx, |this, cx| this.answer(a, approved, always, cx)); });
            return;
        }
        if !self.approvals.iter().any(|x| x.uri == a.uri) || !self.answering.insert(a.uri.clone()) {
            return;
        }
        self.answer_errors.remove(&a.uri);
        self.sync_inbox(cx);
        cx.notify();
        let task = cx.background_executor().spawn({
            let a = a.clone();
            async move { client.answer(&a.agent, &a.uri, approved, always) }
        });
        cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| {
                if this.session_epoch != epoch { return; }
                this.answering.remove(&a.uri);
                match r {
                    Ok(()) => {
                        this.approvals.retain(|x| x.uri != a.uri);
                        // The decision event settles just the matching step, including in the other pane.
                    }
                    Err(e) if api::is_unauthorized(&e) => this.fail(e, cx),
                    Err(e) => {
                        if api::is_offline(&e) { this.offline = true; }
                        if this.approvals.iter().any(|x| x.uri == a.uri) {
                            this.answer_errors.insert(a.uri, api::answer_failure(&e));
                        }
                    }
                }
                this.sync_inbox(cx);
                this.refresh_approvals(cx);
                cx.notify();
            });
        })
        .detach();
    }

    /// Open the thread an approval came from.
    fn open_approval_thread(&mut self, a: &Approval, cx: &mut Context<Self>) {
        self.view = View::Chat;
        if self.agent.as_deref() != Some(a.agent.as_str()) {
            // Switch agents without opening its latest thread: this one opens instead.
            self.reset_chat();
            self.agent = Some(a.agent.clone());
            self.threads.clear();
            self.picker = None;
            self.load_picker(cx);
            self.load_threads(false, cx);
        }
        if let Some(t) = a.thread.clone() {
            self.open_thread(t, cx);
        }
        cx.notify();
    }

    /// Copy buttons for this render: put the text on the clipboard and say Copied for 1.5s.
    fn copier(&self, cx: &mut Context<Self>) -> markdown::Copier {
        let this = cx.entity().downgrade();
        markdown::Copier {
            copied: self.copied.clone(),
            highlight: self.find.as_ref().and_then(|f| f.pattern.clone()),
            selection: markdown::Selection::shown(cx),
            focus: self.focus.clone(),
            copy: std::rc::Rc::new(move |key, text, cx: &mut App| {
                cx.write_to_clipboard(gpui::ClipboardItem::new_string(text));
                let _ = this.update(cx, |this, cx| {
                    this.copied = Some(key.clone());
                    this.copied_reset = Some(cx.spawn(async move |this, cx| {
                        cx.background_executor().timer(Duration::from_millis(1500)).await;
                        let _ = this.update(cx, |this, cx| {
                            if this.copied.as_ref() == Some(&key) {
                                this.copied = None;
                                cx.notify();
                            }
                        });
                    }));
                    cx.notify();
                });
            }),
        }
    }

    /// Images for the next message: PNG, JPEG, GIF and WebP, as the service takes, four at most.
    fn attach(&mut self, images: Vec<gpui::Image>, cx: &mut Context<Self>) {
        if self.workspace.bound.is_none() { return; }
        for i in images {
            if self.attachments.len() < 4 && matches!(i.format, gpui::ImageFormat::Png | gpui::ImageFormat::Jpeg | gpui::ImageFormat::Gif | gpui::ImageFormat::Webp) {
                self.attachments.push(std::sync::Arc::new(i));
            }
        }
        cx.notify();
    }

    /// The attach button: pick images from disk.
    fn pick_images(&mut self, cx: &mut Context<Self>) {
        let bound = self.workspace.bound.clone();
        let epoch = self.session_epoch;
        let rx = cx.prompt_for_paths(gpui::PathPromptOptions { files: true, directories: false, multiple: true, prompt: Some("Attach".into()) });
        cx.spawn(async move |this, cx| {
            if let Ok(Ok(Some(paths))) = rx.await {
                let images: Vec<gpui::Image> = paths.iter().filter_map(|p| input::image_file(p)).collect();
                let _ = this.update(cx, |this, cx| { if this.session_epoch == epoch && this.workspace.bound == bound { this.attach(images, cx); } });
            }
        })
        .detach();
    }

    /// Stop the run in this thread (Stop, or Escape).
    fn stop(&mut self, _: &Stop, window: &mut Window, cx: &mut Context<Self>) {
        let epoch = self.session_epoch;
        if self.palette.is_some() { return self.close_palette(&ClosePalette, window, cx); }
        if self.menu.is_some() || self.account_open {
            self.menu = None;
            self.account_open = false;
            cx.notify();
            return;
        }
        if self.voice.active() { return self.cancel_voice(cx); }
        if self.view != View::Chat { return; }
        let (Some(client), Some(live)) = (self.client.clone(), self.live.as_ref()) else { return };
        if live.run.is_empty() {
            return;
        }
        let run = live.run.clone();
        let task = cx.background_executor().spawn(async move { client.stop(&run) });
        cx.spawn(async move |this, cx| {
            if let Err(e) = task.await {
                let _ = this.update(cx, |this, cx| { if this.session_epoch == epoch { this.fail(e, cx); } });
            }
        })
        .detach();
    }

    fn open_palette(&mut self, _: &Palette, window: &mut Window, cx: &mut Context<Self>) {
        if self.client.is_none() {
            return;
        }
        if self.palette.is_some() {
            return self.close_palette(&ClosePalette, window, cx);
        }
        self.menu = None;
        self.rex.expanded = false;
        if self.voice.active() { self.cancel_voice(cx); }
        let field = cx.new(|cx| TextInput::new("Search threads and messages", cx).single_line());
        cx.subscribe_in(&field, window, |this, _, _: &input::Submitted, window, cx| this.palette_choose(window, cx)).detach();
        cx.subscribe(&field, |this, _, _: &input::Changed, cx| {
            this.palette_ix = 0;
            this.palette_scroll.scroll_to_item(0);
            this.search_messages(cx);
            cx.notify();
        })
        .detach();
        window.focus(&field.focus_handle(cx), cx);
        self.palette_scroll = ScrollHandle::new();
        self.palette = Some(field);
        self.palette_ix = 0;
        cx.notify();
    }

    fn clear_palette(&mut self) {
        self.palette = None;
        self.search = None;
        self.search_note = None;
        self.matches.clear();
    }

    // Drop a superseded search, even on agent switches and dismissal.
    fn search_messages(&mut self, cx: &mut Context<Self>) {
        self.search = None;
        self.search_note = None;
        self.matches.clear();
        let (Some(client), Some(agent), Some(field)) = (self.client.clone(), self.agent.clone(), self.palette.as_ref()) else { return };
        let query = field.read(cx).text().trim().to_owned();
        if query.is_empty() { return; }
        if query.chars().count() > 512 {
            self.search_note = Some("Search up to 512 characters.");
            return;
        }
        self.search = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(250)).await;
            let requested = agent.clone();
            let rows = cx.background_executor().spawn(async move { client.search_threads(&requested, &query) }).await;
            let _ = this.update(cx, |this, cx| {
                if this.agent.as_ref() != Some(&agent) || this.palette.is_none() { return; }
                // Servers predating search ignore q and return the unfiltered list.
                match rows {
                    Ok(rows) => this.matches = rows.into_iter().filter(|t| t.excerpt.is_some()).collect(),
                    Err(_) => this.search_note = Some("Couldn’t search messages. Showing thread names only."),
                }
                this.search = None;
                cx.notify();
            });
        }));
    }

    fn close_palette(&mut self, _: &ClosePalette, window: &mut Window, cx: &mut Context<Self>) {
        self.clear_palette();
        window.focus(&self.composer.focus_handle(cx), cx);
        cx.notify();
    }

    /// The palette's rows for what's typed: pages and agents, then the agent's threads; with
    /// nothing typed, the most recent threads.
    fn palette_items(&self, cx: &App) -> Vec<PaletteItem> {
        let q = self.palette.as_ref().map(|p| p.read(cx).text().to_lowercase()).unwrap_or_default();
        let q = q.trim();
        let hit = |s: &str| q.is_empty() || s.to_lowercase().contains(q);
        let mut out = vec![];
        let pages = [(View::Home, "Home"), (View::Inbox, "Inbox"), (View::Memory, "Memory"), (View::Routines, "Routines"), (View::Bluesky, "Bluesky")];
        if hit("New thread") {
            out.push(PaletteItem::NewThread);
        }
        for (v, name) in pages.into_iter().filter(|_| self.owner.is_none()) {
            if hit(name) {
                out.push(PaletteItem::Page(v, name));
            }
        }
        for a in &self.agents {
            if self.agent.as_ref() != Some(a) && (hit(&self.label(a)) || hit(a)) {
                out.push(PaletteItem::Agent(a.clone()));
            }
        }
        let mut seen = std::collections::HashSet::new();
        let threads = self.threads.iter().filter(|t| hit(&t.name)).chain(&self.matches)
            .filter(|t| seen.insert(&t.rkey)).take(if q.is_empty() { 6 } else { 60 });
        let mut results = threads.map(|t| PaletteItem::Thread(t.rkey.clone(), t.name.clone())).collect::<Vec<_>>();
        if q.is_empty() { results.append(&mut out); return results; }
        out.append(&mut results);
        out
    }

    fn palette_move(&mut self, by: isize, cx: &mut Context<Self>) {
        let n = self.palette_items(cx).len();
        if n > 0 {
            self.palette_ix = (self.palette_ix as isize + by).rem_euclid(n as isize) as usize;
            self.palette_scroll.scroll_to_item(self.palette_ix);
        }
        cx.notify();
    }

    fn palette_choose(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let items = self.palette_items(cx);
        let Some(item) = items.get(self.palette_ix).cloned() else { return };
        self.palette_run(item, window, cx);
    }

    fn palette_run(&mut self, item: PaletteItem, window: &mut Window, cx: &mut Context<Self>) {
        let seek = if let PaletteItem::Thread(id, _) = &item {
            self.matches.iter().find(|t| &t.rkey == id).and_then(|t| t.excerpt.as_deref())
                .and_then(|excerpt| find::in_excerpt(&self.palette.as_ref()?.read(cx).text(), excerpt))
        } else { None };
        self.close_palette(&ClosePalette, window, cx);
        match item {
            PaletteItem::Page(v, _) => self.show(v, cx),
            PaletteItem::NewThread => {
                self.view = View::Chat;
                self.new_thread(&NewThread, window, cx);
            }
            PaletteItem::Agent(a) => {
                self.choose_agent(a, cx);
                if !matches!(self.view, View::Memory | View::Routines) {
                    self.view = View::Chat;
                }
            }
            PaletteItem::Thread(rkey, _) => {
                self.view = View::Chat;
                self.open_at(rkey, seek.is_some(), cx);
                if let Some(query) = seek { self.start_find(Some(&query), window, cx); }
            }
        }
    }

    fn quick_ask(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.client.is_none() || self.agent.is_none() {
            cx.activate(true);
            window.activate_window();
            return;
        }
        let owner = cx.entity();
        cx.defer(move |cx| quick::open(owner, cx));
    }

    /// Cmd+1 … Cmd+9: the nth agent.
    fn agent_n(&mut self, n: usize, cx: &mut Context<Self>) {
        if let Some(a) = self.agents.get(n).cloned() {
            self.choose_agent(a, cx);
        }
    }

    fn render_palette(&mut self, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let field = self.palette.clone().unwrap();
        let items = self.palette_items(cx);
        let ix = self.palette_ix.min(items.len().saturating_sub(1));
        let mut list = div().id("palette-list").overflow_y_scroll().track_scroll(&self.palette_scroll).min_h_0().flex().flex_col().p(px(6.)).gap(px(2.));
        // Size to the result count rather than leaving an empty, full-height sheet.
        let cap = (items.len().max(1) as f32 * 54. + 72.).min(460.);
        if items.is_empty() && self.search_note.is_none() {
            list = list.child(div().px(px(S3)).py(px(S2)).text_size(px(T_SM)).text_color(t.muted).child(if self.search.is_some() { "Searching…" } else { "Nothing matches." }));
        }
        for (n, item) in items.into_iter().enumerate() {
            let (icon, text, hint): (&str, String, String) = match &item {
                PaletteItem::Page(_, name) => (
                    match *name {
                        "Home" => "home.svg",
                        "Inbox" => "inbox.svg",
                        "Memory" => "memory.svg",
                        _ => "routines.svg",
                    },
                    name.to_string(),
                    "Page".into(),
                ),
                PaletteItem::NewThread => ("threads.svg", "New thread".into(), shortcut("N")),
                PaletteItem::Agent(a) => (
                    "shell.svg",
                    format!("Switch to {}", self.label(a)),
                    self.agents.iter().position(|x| x == a).filter(|i| *i < 9).map(|i| shortcut(&(i + 1).to_string())).unwrap_or_default(),
                ),
                PaletteItem::Thread(_, name) => ("threads.svg", if name.is_empty() { "Untitled".into() } else { name.clone() }, "Thread".into()),
            };
            let on = n == ix;
            let excerpt = match &item {
                PaletteItem::Thread(id, _) => self.matches.iter().find(|row| &row.rkey == id)
                    .and_then(|row| row.excerpt.clone()).filter(|text| !text.is_empty()),
                _ => None,
            };
            list = list.child(
                div()
                    .id(SharedString::from(format!("pal-{n}"))).flex_none()
                    .flex()
                    .items_center()
                    .gap(px(S3))
                    .px(px(S3))
                    .py(px(S2))
                    .rounded(px(10.))
                    .when(on, |d| d.bg(t.tint2))
                    .hover(move |s| s.bg(t.tint2))
                    .cursor_pointer()
                    .child(svg().path(icon).size(px(16.)).flex_none().text_color(if on { t.fg } else { t.muted }))
                    .child(div().flex_1().min_w_0().flex().flex_col()
                        .child(div().overflow_hidden().whitespace_nowrap().text_ellipsis().text_size(px(T_SM)).text_color(t.fg).child(text))
                        .when_some(excerpt, |d, text| d.child(div().overflow_hidden().whitespace_nowrap().text_ellipsis().text_size(px(T_XS)).text_color(t.muted).child(text))))
                    .child(div().flex_none().text_size(px(T_XS)).text_color(t.muted).child(hint))
                    .on_click(cx.listener(move |this, _, window, cx| this.palette_run(item.clone(), window, cx))),
            );
        }
        deferred(
            div()
                .absolute()
                .top_0()
                .left_0()
                .size_full()
                .flex()
                .justify_center()
                .pt(px(96.))
                .child(
                    div()
                        .id("palette")
                        .occlude()
                        .key_context("Palette")
                        .on_action(cx.listener(|this, _: &input::Up, _, cx| this.palette_move(-1, cx)))
                        .on_action(cx.listener(|this, _: &input::Down, _, cx| this.palette_move(1, cx)))
                        .on_action(cx.listener(Self::close_palette))
                        .w(px(560.)).max_w_full()
                        .max_h(px(cap))
                        .flex()
                        .flex_col()
                        .bg(t.bg)
                        .border_1()
                        .border_color(t.line)
                        .rounded(px(R_PANEL))
                        .overflow_hidden()
                        .on_mouse_down_out(cx.listener(|this, _, window, cx| this.close_palette(&ClosePalette, window, cx)))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(S3))
                                .px(px(S4))
                                .py(px(S3))
                                .border_b_1()
                                .border_color(t.hair)
                                .text_size(px(T_MD))
                                .line_height(px(22.))
                                .child(svg().path("search.svg").size(px(18.)).flex_none().text_color(t.muted))
                                .child(div().flex_1().child(field)),
                        )
                        .child(list)
                        .when_some(self.search_note, |d, note| d.child(div().px(px(S4)).pb(px(S3)).text_size(px(T_SM)).text_color(t.muted).child(note))),
                ),
        )
        .with_priority(2)
    }

    /// The open agent's Permissions setting, as the service has it (the service
    /// applies it to each run, the app never sends it).
    fn mode(&self) -> String {
        self.agent.as_ref().and_then(|a| self.modes.get(a)).cloned().unwrap_or_else(|| "ask".into())
    }

    /// Every agent's saved permissions mode.
    fn load_modes(&mut self, cx: &mut Context<Self>) {
        let epoch = self.session_epoch;
        let Some(client) = self.client.clone() else { return };
        let agents = self.agents.clone();
        let task = cx.background_executor().spawn(async move {
            agents.into_iter().filter_map(|a| client.approval_mode(&a).ok().map(|m| (a, m))).collect::<Vec<_>>()
        });
        cx.spawn(async move |this, cx| {
            let modes = task.await;
            let _ = this.update(cx, |this, cx| {
                if this.session_epoch != epoch { return; }
                this.modes.extend(modes);
                cx.notify();
            });
        })
        .detach();
    }

    /// The model menu for the open agent.
    fn load_picker(&mut self, cx: &mut Context<Self>) {
        let epoch = self.session_epoch;
        let (Some(client), Some(agent)) = (self.client.clone(), self.agent.clone()) else { return };
        let task = cx.background_executor().spawn({
            let agent = agent.clone();
            async move { client.model_picker(&agent) }
        });
        cx.spawn(async move |this, cx| {
            if let Ok(p) = task.await {
                let _ = this.update(cx, |this, cx| {
                    if this.session_epoch != epoch { return; }
                    if this.agent.as_ref() == Some(&agent) {
                        this.picker = Some(p);
                        cx.notify();
                    }
                });
            }
        })
        .detach();
    }

    /// Put the open agent on a model, or change its reasoning; then read the menu again.
    fn set_model(&mut self, model: Option<(String, String)>, reasoning: Option<String>, cx: &mut Context<Self>) {
        let epoch = self.session_epoch;
        if model.is_some() { self.menu = None; }
        let (Some(client), Some(agent)) = (self.client.clone(), self.agent.clone()) else { return };
        let selected = agent.clone();
        let task = cx.background_executor().spawn(async move {
            client.set_model(&agent, model.as_ref().map(|(p, i)| (p.as_str(), i.as_str())), reasoning.as_deref())
        });
        cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| match r {
                _ if this.session_epoch != epoch => return,
                Ok(()) => {
                    if this.agent.as_ref() == Some(&selected) { this.load_picker(cx); }
                    if let Some(peer) = this.peer() {
                        let _ = peer.update(cx, |pane, cx| {
                            if pane.agent.as_ref() == Some(&selected) { pane.load_picker(cx); }
                        });
                    }
                }
                Err(e) => this.fail(e, cx),
            });
        })
        .detach();
        cx.notify();
    }

    fn model_options(&self, mut menu: gpui::Div, t: Theme, cx: &mut Context<Self>) -> gpui::Div {
        let Some(p) = self.picker.as_ref() else { return menu };
        let cur = &p.current;
        // The current model's reasoning, when it takes one.
        if !cur.levels.is_empty() {
            let now = cur.reasoning.clone().unwrap_or_default();
            let mut chips = div().flex().flex_wrap().gap(px(S1)).px(px(S2)).pb(px(S2));
            for (n, lv) in cur.levels.iter().enumerate() {
                let on = *lv == now;
                let level = lv.clone();
                chips = chips.child(
                    div()
                        .id(SharedString::from(format!("lvl-{n}")))
                        .h(px(26.))
                        .px(px(S2))
                        .flex()
                        .items_center()
                        .rounded_full()
                        .border_1()
                        .border_color(if on { t.fg } else { t.line })
                        .text_size(px(T_XS))
                        .text_color(if on { t.fg } else { t.muted })
                        .cursor_pointer()
                        .child(lv.clone())
                        .on_click(cx.listener(move |this, _, _, cx| this.set_model(None, Some(level.clone()), cx))),
                );
            }
            menu = menu.child(div().px(px(S2)).pt(px(S1)).pb(px(S1)).child(label("Reasoning", t))).child(chips);
        }
        for g in &p.groups {
            menu = menu.child(div().px(px(S2)).pt(px(S2)).pb(px(S1)).child(label(g.label.clone(), t)));
            for m in &g.models {
                let on = m.provider == cur.provider && m.id == cur.id;
                let pick = (m.provider.clone(), m.id.clone());
                menu = menu.child(
                    div()
                        .id(SharedString::from(format!("m-{}-{}-{}", g.label, m.provider, m.id)))
                        .flex()
                        .items_center()
                        .justify_between()
                        .px(px(S2))
                        .py(px(6.))
                        .rounded(px(10.))
                        .text_size(px(T_SM))
                        .text_color(t.fg)
                        .when(on, |d| d.bg(t.tint2))
                        .hover(move |s| s.bg(t.tint2))
                        .cursor_pointer()
                        .child(div().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(if m.name.is_empty() { m.id.clone() } else { m.name.clone() }))
                        .when(on, |d| d.child(svg().path("copied.svg").size(px(14.)).flex_none().text_color(t.fg)))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.set_model(Some(pick.clone()), None, cx)
                        })),
                );
            }
        }
        menu
    }

    /// Save a new permissions mode for the open agent, as the web chat's Permissions menu does.
    fn set_mode(&mut self, mode: &'static str, cx: &mut Context<Self>) {
        let epoch = self.session_epoch;
        self.menu = None;
        let (Some(client), Some(agent)) = (self.client.clone(), self.agent.clone()) else { return };
        let before = self.mode();
        self.modes.insert(agent.clone(), mode.into());
        cx.notify();
        let task = cx.background_executor().spawn({
            let agent = agent.clone();
            async move { client.set_approval_mode(&agent, mode) }
        });
        cx.spawn(async move |this, cx| {
            if let Err(e) = task.await {
                let _ = this.update(cx, |this, cx| {
                    if this.session_epoch != epoch { return; }
                    this.modes.insert(agent, before);
                    this.fail(e, cx)
                });
            } else {
                let _ = this.update(cx, |this, cx| {
                    if this.session_epoch != epoch { return; }
                    if let Some(peer) = this.peer() {
                        let _ = peer.update(cx, |pane, cx| { pane.modes.insert(agent, mode.into()); cx.notify(); });
                    }
                });
            }
        })
        .detach();
    }

    fn permission_options(&self, menu: gpui::Div, t: Theme, cx: &mut Context<Self>) -> gpui::Div {
        let mode = self.mode();
        let option = |id: &'static str, value: &'static str, name: &'static str, note: &'static str, on: bool| {
            div()
                .id(id)
                .flex()
                .flex_col()
                .px(px(S3))
                .py(px(S2))
                .rounded(px(10.))
                .when(on, |d| d.bg(t.tint2))
                .hover(move |s| s.bg(t.tint2))
                .cursor_pointer()
                .child(div().text_size(px(T_SM)).text_color(t.fg).child(name))
                .child(div().text_size(px(T_XS)).text_color(t.muted).child(note))
                .on_click(cx.listener(move |this, _, _, cx| this.set_mode(value, cx)))
        };
        menu.child(option("mode-ask", "ask", "Ask first", "asks every time", mode == "ask"))
            .child(option("mode-auto", "auto", "Auto", "asks before risky steps", mode == "auto"))
            .child(option("mode-allow", "allow", "Allow all", "never asks", mode == "allow"))
    }

    /// What to call an agent: its handle when it's your own account, else its display name or
    /// name, as the web says it. A self agent's name (cameron-stream) is a key, never shown.
    fn label(&self, agent: &str) -> String {
        self.agent_labels.get(agent).cloned().unwrap_or_else(|| agent.to_string())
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

/// The filled pill, with an id made at run time.
fn primary_id(id: SharedString, label: &'static str, t: Theme) -> gpui::Stateful<gpui::Div> {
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

/// A quiet text action beside the filled one.
fn quiet_id(id: SharedString, label: &'static str, t: Theme) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .h(px(CONTROL))
        .px(px(S3))
        .flex()
        .items_center()
        .text_size(px(T_SM))
        .text_color(t.muted)
        .cursor_pointer()
        .hover(move |s| s.text_color(t.fg))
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

fn label(text: impl Into<String>, t: Theme) -> gpui::Div {
    let text: String = text.into();
    div()
        .text_size(px(T_XS))
        .font_weight(FontWeight::MEDIUM)
        .text_color(t.muted)
        .child(text.to_uppercase())
}

/// The spiral, turning steadily about its centre: the agent is working.
fn running(t: Theme) -> impl IntoElement {
    running_in(t.fg)
}

/// The spiral in another ink, as the quiet Threads list draws it.
fn running_in(ink: gpui::Hsla) -> impl IntoElement {
    svg()
        .path("spiral.svg")
        .size(px(16.))
        .text_color(ink)
        .with_animation(
            "running",
            Animation::new(Duration::from_millis(1400)).repeat(),
            |s, delta| s.with_transformation(Transformation::rotate(percentage(delta))),
        )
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
            .child(display("Languid", 36.).text_color(t.fg));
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
        } else if self.sign_in.busy {
            body = body.child(running(t));
        } else {
            let rows = self.account_rows(t, cx);
            let adding = !rows.is_empty();
            if adding {
                body = body.child(div().id("saved-accounts").w(px(288.)).max_h(px(168.)).overflow_y_scroll().children(rows));
            }
            body = body.child(primary("sign-in", if adding { "Add an account" } else { "Sign in" }, t)
                .on_click(cx.listener(|this, _, _, cx| this.start_sign_in(cx))));
        }
        if self.sign_in.busy || self.can_return(cx) {
            body = body.child(quiet_id("cancel-login".into(), "Cancel", t)
                .on_click(cx.listener(|_, _, _, cx| cx.emit(AccountAction::Cancel))));
        }
        if let Some(e) = &self.sign_in.error {
            body = body.child(div().text_size(px(T_SM)).text_color(t.red).text_center().child(e.clone()));
        }
        body = body.child(div().text_size(px(T_XS)).text_color(t.muted).child(self.service.clone()));
        div().id("login-scroll").size_full().overflow_y_scroll().child(
            div().min_h_full().flex().items_center().justify_center().py(px(S5)).child(body))
    }

}

impl Desktop {
    /// Update checks belong to the window and survive account changes.
    fn check_update(&mut self, cx: &mut Context<Self>) {
        // The signed release channel replaces the service's download hint on installed Macs.
        #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
        if updater::enabled(cx).is_some() { return; }
        let service = self.service.clone();
        cx.spawn(async move |this, cx| {
            let found = cx.background_executor().spawn(async move { api::desktop_update(&service) }).await;
            if let Ok(update) = found {
                let _ = this.update(cx, |this, cx| {
                    this.app_update = update;
                    this.active.update(cx, |_, cx| cx.notify());
                    cx.notify();
                });
            }
        }).detach();
    }

}

impl Languid {
    /// Open one of Languid's web pages (the rail's buttons for what the app doesn't draw yet).
    fn open_web(&self, path: &str) {
        let _ = open::that_detached(format!("{}{}", self.service, path));
    }

    fn toggle_labels(&mut self, _: &ToggleRailLabels, window: &mut Window, cx: &mut Context<Self>) {
        // A shortcut in the second chat belongs to the window, never the rail-less pane.
        if let Some(owner) = &self.owner {
            let _ = owner.update(cx, |main, cx| main.toggle_labels(&ToggleRailLabels, window, cx));
            cx.stop_propagation();
            return;
        }
        if self.client.is_none() || !labels_fit(window.viewport_size().width) { return; }
        self.rail_labels = !self.rail_labels;
        preferences::set("railLabels", self.rail_labels.into());
        self.account_open = false;
        cx.notify();
    }

    /// Expand the hit targets towards the chat, keeping the icon column and the Mac window controls fixed.
    fn render_rail(&self, window: &Window, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let size = window.viewport_size();
        let labels = self.rail_labels && labels_fit(size.width);
        let width = if labels { LABELLED_RAIL_W } else { RAIL_W };
        let row_width = 40. + width - RAIL_W;
        let short = size.height < px(520.);
        let desktop = self.desktop(cx);
        let multiple = desktop.accounts.here().nth(1).is_some();
        let button = |id: &'static str, icon: &'static str, label: &'static str, on: bool| {
            let identity = multiple && id == "account" && !self.handle.is_empty();
            let name: SharedString = if identity { self.handle.clone().into() } else { label.into() };
            div()
                .id(id)
                .w(px(row_width)).h(px(40.))
                .flex_none()
                .flex()
                .items_center()
                .px(px(10.))
                .gap(px(S3))
                .rounded(px(R_BLOCK))
                .text_color(if on { t.fg } else { t.muted })
                .when(on, |d| d.bg(t.tint2))
                .when(!on, |d| d.hover(move |s| s.bg(t.tint).text_color(t.fg)))
                .cursor_pointer()
                .occlude()
                .when(identity, |d| d.child(desktop.face(&self.client.as_ref().unwrap().login, 20., t)))
                .when(!identity, |d| d.child(svg().path(icon).size(px(20.)).flex_none().text_color(if on { t.fg } else { t.muted })))
                .when(labels, |d| d.child(div().min_w_0().truncate().text_size(px(T_SM)).child(name.clone())))
                .when(!labels || identity, |d| d.tooltip(move |_, cx| cx.new(|_| ComposerTip(name.clone())).into()))
        };
        let web = |path: &'static str| cx.listener(move |this: &mut Self, _: &gpui::ClickEvent, _, _| this.open_web(path));
        let waiting = self.approvals.len();
        let update = desktop.app_update.clone();
        let developer = desktop.accounts.developer();
        let mut account = div().relative().flex_none().child(
            button("account", "account.svg", "Account", self.account_open)
                // A newer build waits: a dot on the account, and the first row of its menu.
                .when(update.is_some(), |d| {
                    d.relative().child(div().absolute().top(px(if labels { 16. } else { 6. })).right(px(if labels { 12. } else { 6. })).size(px(8.)).rounded_full().bg(t.fg))
                })
                .on_click(cx.listener(|this, _, _, cx| {
                    this.account_open = !this.account_open;
                    cx.notify();
                })),
        );
        if self.account_open {
            let row = |id: &'static str, text: &'static str| {
                div()
                    .id(id)
                    .px(px(S3))
                    .py(px(S2))
                    .rounded(px(10.))
                    .text_size(px(T_SM))
                    .text_color(t.fg)
                    .hover(move |s| s.bg(t.tint2))
                    .cursor_pointer()
                    .child(text)
            };
            #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
            let automatic = updater::enabled(cx).map(|on| {
                row("automatic-updates", if on { "Turn off automatic updates" } else { "Turn on automatic updates" })
                    .on_click(cx.listener(|_, _, _, cx| cx.emit(AccountAction::Updates)))
            });
            #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
            let automatic: Option<gpui::AnyElement> = None;
            account = account.child(deferred(
                anchored().anchor(gpui::Anchor::BottomLeft).snap_to_window().child(
                    div()
                        .id("account-menu")
                        .occlude()
                        .ml(px(row_width + S3))
                        .w(px(280.))
                        .max_h(size.height - px(S5))
                        .overflow_y_scroll()
                        .p(px(6.))
                        .bg(t.bg)
                        .border_1()
                        .border_color(t.line)
                        .rounded(px(R_PANEL))
                        .children(self.account_rows(t, cx))
                        .when(!developer, |d| d.child(row("add-account", "Add an account")
                            .on_click(cx.listener(|_, _, _, cx| cx.emit(AccountAction::Add)))))
                        .child(div().my(px(S1)).h(px(1.)).bg(t.hair))
                        .when_some(update, |d, u| {
                            let url = u.url.clone();
                            d.child(
                                div()
                                    .id("update")
                                    .px(px(S3))
                                    .py(px(S2))
                                    .rounded(px(10.))
                                    .hover(move |s| s.bg(t.tint2))
                                    .cursor_pointer()
                                    .flex()
                                    .flex_col()
                                    .child(div().text_size(px(T_SM)).text_color(t.fg).child(u.label))
                                    .child(div().text_size(px(T_XS)).text_color(t.muted).child(u.detail))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.account_open = false;
                                        this.open_web(&url);
                                        cx.notify();
                                    })),
                            )
                            .child(div().my(px(S1)).h(px(1.)).bg(t.hair))
                        })
                        .children(automatic)
                        .child(row("open-web", "Open Languid in the browser").on_click(web("/")))
                        .child(row("docs", "Docs").on_click(web("/docs")))
                        .child(div().my(px(S1)).h(px(1.)).bg(t.hair))
                        .child(row("sign-out", "Sign out").on_click(cx.listener(|this, _, _, cx| {
                            this.account_open = false;
                            this.sign_out(cx)
                        })))
                        .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                            this.account_open = false;
                            cx.notify();
                        })),
                ),
            ));
        }
        let toggle = if labels { ("hide-labels.svg", "Hide labels") } else { ("show-labels.svg", "Show labels") };
        let gap = if short { 2. } else { 6. };
        // The Mac window controls do not shrink with the content.
        let top = if cfg!(target_os = "macos") { px(RAIL_TOP_MAC).max(gpui::px(RAIL_TOP_MAC)) } else { px(18.) };
        titlebar(div().id("rail"))
            .w(px(width))
            .h_full()
            .flex_none()
            .flex()
            .flex_col()
            .items_center()
            .gap(px(gap))
            .pt(top)
            .pb(px(if short { S2 } else { S4 }))
            .border_r_1()
            .border_color(t.hair)
            .child(
                div()
                    .id("logo")
                    .occlude()
                    .flex_none().w(px(row_width)).h(px(24.))
                    .flex().items_center().gap(px(11.)).pl(px(if labels { 9. } else { 3. }))
                    .mb(px(if short { S2 } else { 14. }))
                    .cursor_pointer()
                    .child(svg().path("logo.svg").w(px(if labels { 22. } else { 34. })).h(px(if labels { 16. } else { 24. })).text_color(t.fg))
                    .when(labels, |d| d.child(display("Languid", D_SM)))
                    .on_click(web("/")),
            )
            // At high zoom every row stays reachable by scrolling, below the window controls.
            .child(div().id("rail-rows").w_full().flex_1().min_h_0().overflow_y_scroll()
            .flex().flex_col().items_center().gap(px(gap))
            .child(button("rail-home", "home.svg", "Home", self.view == View::Home).on_click(cx.listener(|this, _, _, cx| this.show(View::Home, cx))))
            .child(
                button("rail-inbox", "inbox.svg", "Inbox", self.view == View::Inbox)
                    .relative()
                    .on_click(cx.listener(|this, _, _, cx| {
                        let to = if this.view == View::Inbox { View::Chat } else { View::Inbox };
                        this.show(to, cx);
                    }))
                    // A count only while something waits on the owner.
                    .when(waiting > 0, |d| {
                        d.child(
                            div()
                                .absolute()
                                .top(px(if labels { 11. } else { 2. }))
                                .right(px(if labels { 10. } else { 0. }))
                                .min_w(px(18.))
                                .h(px(18.))
                                .px(px(5.))
                                .flex()
                                .items_center()
                                .justify_center()
                                .rounded_full()
                                .bg(t.fg)
                                .text_color(t.bg)
                                .text_size(px(11.))
                                .font_weight(FontWeight::MEDIUM)
                                .child(waiting.to_string()),
                        )
                    }),
            )
            .when(self.agent.is_some(), |d| {
                d.child(button("rail-threads", "threads.svg", "Threads", self.view == View::Chat)
                    .on_click(cx.listener(|this, _, window, cx| this.show_threads(true, window, cx))))
                .child(button("rail-memory", "memory.svg", "Memory", self.view == View::Memory).on_click(cx.listener(|this, _, _, cx| this.show(View::Memory, cx))))
                .child(button("rail-routines", "routines.svg", "Routines", self.view == View::Routines).on_click(cx.listener(|this, _, _, cx| this.show(View::Routines, cx))))
            })
            .child(button("rail-bluesky", "bluesky.svg", "Bluesky", self.view == View::Bluesky).on_click(cx.listener(|this, _, _, cx| this.show(View::Bluesky, cx))))
            .child(div().flex_1().min_h_0())
            .when(labels_fit(size.width), |d| d.child(button("rail-labels", toggle.0, toggle.1, false)
                .on_click(cx.listener(|this, _, window, cx| this.toggle_labels(&ToggleRailLabels, window, cx)))))
            .child(button("rail-settings", "settings.svg", "Settings", false).on_click(web("/settings")))
            .child(account))
    }

    /// The agent's threads, beside the rail. Quiet type: titles in the secondary ink, only the open
    /// thread in full ink; date group labels from the service; the first nine, then Show all.
    fn render_sidebar(&mut self, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let current = self.thread.clone();
        let whens: Vec<Option<&str>> = self.threads.iter().map(|th| th.when.as_deref()).collect();
        let (items, more) = sidebar::layout(&whens, self.threads_all);
        let items: Vec<gpui::AnyElement> = items
            .into_iter()
            .map(|item| match item {
                sidebar::Item::Group(label) => div()
                    .flex_none()
                    .px(px(10.))
                    .pt(px(14.))
                    .pb(px(6.))
                    .text_size(px(11.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(t.faint)
                    .child(label.to_string())
                    .into_any_element(),
                sidebar::Item::Row(i) => {
                    let th = &self.threads[i];
                    let on = current.as_ref() == Some(&th.rkey);
                    let rkey = th.rkey.clone();
                    let key = Address(self.agent.clone().unwrap_or_default(), Target::Thread(rkey.clone()));
                    let note = if let Some(q) = self.workspace.outbox.get(&key) {
                        (!on || q.failure.is_some()).then(|| q.status())
                    } else if self.workspace.drafts.contains_key(&key) { Some("Draft".into()) } else { None };
                    let name = if th.name.is_empty() { "Untitled".to_string() } else { th.name.clone() };
                    let ink = if on { t.fg } else { t.muted };
                    div()
                        .id(SharedString::from(format!("th-{}", th.rkey)))
                        // Rows keep their height: a long list scrolls instead of squashing them.
                        .flex_none()
                        .h(px(28.))
                        .px(px(10.))
                        .rounded(px(8.))
                        .text_size(px(13.))
                        .text_color(ink)
                        .when(on, |d| d.bg(t.tint2).font_weight(FontWeight::MEDIUM))
                        .hover(move |s| s.bg(t.tint2))
                        .cursor_pointer()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .child(div().flex_1().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(name))
                        .when_some(note, |d, text| d.child(div().text_size(px(T_XS)).text_color(t.muted).child(text)))
                        // The shell says its state: turning while it runs, the Inbox icon while it waits on you, X when it failed.
                        .when_some(th.state.clone(), |d, s| d.child(shell_state(&s, ink, t)))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.view = View::Chat;
                            this.open_thread(rkey.clone(), cx)
                        }))
                        .into_any_element()
                }
            })
            .collect();
        let all = self.threads_all;
        div()
            .w(px(256.))
            .h_full()
            .flex()
            .flex_col()
            .flex_none()
            .border_r_1()
            .border_color(t.hair)
            .child(
                titlebar(div().id("threads-top"))
                    .h(px(48.))
                    .flex_none()
                    .px(px(18.))
                    .pb(px(8.))
                    .flex()
                    .items_end()
                    .text_size(px(11.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(t.faint)
                    .child("Threads"),
            )
            .child(
                div()
                    .id("threads")
                    .flex_1()
                    .overflow_y_scroll()
                    .px(px(S2))
                    .pb(px(S3))
                    .flex()
                    .flex_col()
                    .gap(px(2.))
                    .children(items)
                    .when(more, |d| {
                        d.child(
                            div()
                                .id("threads-all")
                                .flex_none()
                                .self_start()
                                .mt(px(S2))
                                .px(px(10.))
                                .py(px(6.))
                                .rounded(px(8.))
                                .text_size(px(T_XS))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.muted)
                                .hover(move |s| s.text_color(t.fg))
                                .cursor_pointer()
                                .child(if all { "Show fewer" } else { "Show all" })
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.threads_all = !this.threads_all;
                                    cx.notify();
                                })),
                        )
                    }),
            )
    }

    /// One action waiting on the owner: the agent's reason as the sentence, the call's details as
    /// a Block, then Allow (the one filled pill) and Deny. In the Inbox it names the agent and links
    /// to its thread.
    fn approval_card(&self, a: &Approval, inbox: bool, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let busy = self.answering.contains(&a.uri);
        // The card's words are the service's (approval.list); the app only lays them out.
        let what = a.sub.clone();
        let sentence = a.question.clone();
        let details = a.details.clone();
        let id = |k: &str| SharedString::from(format!("{k}-{}", a.uri));
        let (yes, no, open) = (a.clone(), a.clone(), a.clone());
        div()
            .flex()
            .flex_col()
            .gap(px(S3))
            .p(px(S4))
            .rounded(px(R_PANEL))
            .border_1()
            .border_color(t.line)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(S2))
                    .text_size(px(T_SM))
                    .text_color(t.muted)
                    .child(svg().path("inbox.svg").size(px(16.)).text_color(t.fg))
                    .when(inbox, |d| d.child(div().font_family(DISPLAY).text_color(t.fg).child(self.label(&a.agent))).child("·"))
                    .child(what),
            )
            .child(div().text_color(t.fg).child(sentence))
            .when_some(self.answer_errors.get(&a.uri).cloned(), |d, msg| {
                d.child(div().text_size(px(T_SM)).text_color(t.muted).child(msg))
            })
            .when(!details.is_empty(), |d| {
                d.child(
                    div()
                        .bg(t.code)
                        .rounded(px(R_BLOCK))
                        .px(px(S4))
                        .py(px(S3))
                        .font_family(MONO)
                        .text_size(px(T_XS + 1.))
                        .text_color(t.fg)
                        .child(details),
                )
            })
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(S2))
                    .child(
                        div()
                            .id(id("allow"))
                            .h(px(CONTROL))
                            .px(px(S4))
                            .flex()
                            .items_center()
                            .rounded_full()
                            .bg(t.fg)
                            .text_color(t.bg)
                            .text_size(px(T_SM))
                            .font_weight(FontWeight::MEDIUM)
                            .when(busy, |d| d.opacity(0.4))
                            .when(!busy, |d| d.cursor_pointer().hover(|s| s.opacity(0.86)))
                            .child("Allow")
                            .on_click(cx.listener(move |this, _, _, cx| this.answer(yes.clone(), true, false, cx))),
                    )
                    .child(
                        div()
                            .id(id("deny"))
                            .h(px(CONTROL))
                            .px(px(S4))
                            .flex()
                            .items_center()
                            .rounded_full()
                            .border_1()
                            .border_color(t.muted)
                            .text_color(t.fg)
                            .text_size(px(T_SM))
                            .when(busy, |d| d.opacity(0.4))
                            .when(!busy, |d| d.cursor_pointer().hover(move |s| s.border_color(t.fg)))
                            .child("Deny")
                            .on_click(cx.listener(move |this, _, _, cx| this.answer(no.clone(), false, false, cx))),
                    )
                    // Always allow follows quietly: it also saves the rule the request offers.
                    .when_some(a.always_label.clone(), |d, words| {
                        let always = a.clone();
                        d.child(
                            div()
                                .id(id("always"))
                                .px(px(S2))
                                .text_size(px(T_SM))
                                .text_color(t.muted)
                                .overflow_hidden()
                                .whitespace_nowrap()
                                .text_ellipsis()
                                .when(!busy, |d| d.cursor_pointer().hover(move |s| s.text_color(t.fg)))
                                .child(words)
                                .on_click(cx.listener(move |this, _, _, cx| this.answer(always.clone(), true, true, cx))),
                        )
                    })
                    .when(inbox && a.thread.is_some(), |d| {
                        d.child(div().flex_1()).child(
                            div()
                                .id(id("open"))
                                .text_size(px(T_SM))
                                .text_color(t.muted)
                                .cursor_pointer()
                                .hover(move |s| s.text_color(t.fg))
                                .child("Open thread")
                                .on_click(cx.listener(move |this, _, _, cx| this.open_approval_thread(&open, cx))),
                        )
                    }),
            )
    }

    /// A page's scrolling column, 640px wide and centred, as the chat's.
    fn page_body(id: &'static str, body: gpui::Div) -> impl IntoElement {
        div()
            .id(id)
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .child(div().w_full().flex().justify_center().px(px(S5)).child(div().w_full().max_w(px(640.)).py(px(S5)).child(body)))
    }

    fn loading_note(t: Theme) -> gpui::Div {
        div().flex().items_center().gap(px(S2)).text_size(px(T_SM)).text_color(t.muted).child(running(t)).child("Loading")
    }

    /// Home (direction B): the greeting, approval requests with Allow and Deny on each, the day's
    /// ideas, and the message box, which starts a new thread. All of it from the service.
    fn render_home(&mut self, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let home = self.home.clone();
        let mut body = div().flex().flex_col().gap(px(S2));
        body = body.child(display(home.as_ref().map(|h| h.greeting.clone()).unwrap_or_default(), 36.).text_color(t.fg).mb(px(S5)));
        let needs = self.approvals.clone();
        if !needs.is_empty() {
            body = body.child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(label(format!("{} · {}", if needs.len() == 1 { "Approval request" } else { "Approval requests" }, needs.len()), t))
                    .child(outline("open-inbox", "Open Inbox", t).on_click(cx.listener(|this, _, _, cx| this.show(View::Inbox, cx)))),
            );
            for a in needs.iter().take(4) {
                let busy = self.answering.contains(&a.uri);
                let (yes, no, open) = (a.clone(), a.clone(), a.clone());
                let id = |k: &str| SharedString::from(format!("home-{k}-{}", a.uri));
                body = body.child(
                    div()
                        .flex()
                        .items_start()
                        .gap(px(S3))
                        .py(px(S3))
                        .border_b_1()
                        .border_color(t.hair)
                        .child(svg().path("inbox.svg").size(px(20.)).flex_none().text_color(t.fg))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .gap(px(S2))
                                .child(
                                    div()
                                        .id(id("q"))
                                        .text_color(t.fg)
                                        .cursor_pointer()
                                        .child(a.question.clone())
                                        .on_click(cx.listener(move |this, _, _, cx| this.open_approval_thread(&open, cx))),
                                )
                                .child(div().text_size(px(T_SM)).text_color(t.muted).child(a.sub.clone()))
                                .when_some(self.answer_errors.get(&a.uri).cloned(), |d, msg| {
                                    d.child(div().text_size(px(T_SM)).text_color(t.muted).child(msg))
                                })
                                .child(
                                    div()
                                        .flex()
                                        .gap(px(S2))
                                        .child(primary_id(id("allow"), "Allow", t).when(busy, |d| d.opacity(0.4)).on_click(cx.listener(move |this, _, _, cx| this.answer(yes.clone(), true, false, cx))))
                                        .child(quiet_id(id("deny"), "Deny", t).on_click(cx.listener(move |this, _, _, cx| this.answer(no.clone(), false, false, cx)))),
                                ),
                        ),
                );
            }
        }
        match &home {
            None => body = body.child(Self::loading_note(t)),
            Some(h) if !h.ideas.is_empty() => {
                body = body.child(div().mt(px(S5)).child(label("Ideas", t)));
                for (n, idea) in h.ideas.iter().enumerate() {
                    let idea = idea.clone();
                    body = body.child(
                        div()
                            .id(SharedString::from(format!("idea-{n}")))
                            .flex()
                            .items_start()
                            .gap(px(S3))
                            .py(px(S3))
                            .border_b_1()
                            .border_color(t.hair)
                            .cursor_pointer()
                            .hover(move |s| s.bg(t.tint))
                            .child(svg().path("chat.svg").size(px(16.)).mt(px(3.)).flex_none().text_color(t.muted))
                            .child(
                                div()
                                    .flex()
                                    .flex_col()
                                    .child(div().text_color(t.ink2).child(idea.text.clone()))
                                    .when(!idea.sub.is_empty(), |d| d.child(div().text_size(px(T_SM)).text_color(t.muted).child(idea.sub.clone()))),
                            )
                            .on_click(cx.listener(move |this, _, window, cx| this.use_idea(&idea, window, cx))),
                    );
                }
            }
            Some(_) => {}
        }
        let to = self.agent.as_deref().map(|a| self.label(a)).unwrap_or_default();
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .child(titlebar(div().id("home-top")).h(px(64.)).flex_none().px(px(S5)).flex().items_center().child(display("Home", D_SM).text_color(t.fg)))
            .child(Self::page_body("home", body))
            .child(self.composer_box(&format!("Message {to}"), t, cx))
    }

    /// An idea: a thread to pick up opens; words go in the message box, ready to send.
    fn use_idea(&mut self, idea: &api::Idea, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(t) = idea.thread.clone() {
            self.view = View::Chat;
            self.open_thread(t, cx);
            return;
        }
        let draft = self.composer.read(cx).text();
        let text = if draft.is_empty() { idea.text.clone() } else { format!("{draft}\n{}", idea.text) };
        self.composer.update(cx, |c, cx| c.set_text(&text, window, cx));
        window.focus(&self.composer.focus_handle(cx), cx);
    }

    /// Memory: the agent's blocks, each with its size against its limit.
    fn render_memory(&mut self, t: Theme, _cx: &mut Context<Self>) -> impl IntoElement {
        let mut body = div().flex().flex_col().gap(px(S6));
        match &self.memory {
            None => body = body.child(Self::loading_note(t)),
            Some(blocks) if blocks.is_empty() => body = body.child(div().text_color(t.muted).child("No memory yet.")),
            Some(blocks) => {
                let mut blocks = blocks.clone();
                // Pinned first, as the agent sees them.
                blocks.sort_by_key(|b| !b.pinned);
                for b in blocks {
                    let size = b.value.chars().count();
                    let mut meta = vec![if b.limit > 0 { format!("{} / {}", group(size), group(b.limit)) } else { group(size) }];
                    if b.pinned {
                        meta.push("Pinned".into());
                    }
                    if b.read_only {
                        meta.push("Read-only".into());
                    }
                    body = body.child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(S2))
                            .child(
                                div()
                                    .flex()
                                    .items_baseline()
                                    .justify_between()
                                    .gap(px(S3))
                                    .child(display(b.label.clone(), D_SM).text_color(t.fg))
                                    .child(div().text_size(px(T_XS)).text_color(t.muted).child(meta.join(" · "))),
                            )
                            .when(!b.description.is_empty(), |d| d.child(div().text_size(px(T_SM)).text_color(t.muted).child(b.description.clone())))
                            .child(div().pt(px(S1)).text_color(t.ink2).child(if b.value.trim().is_empty() { "Empty.".to_string() } else { b.value.clone() })),
                    );
                }
            }
        }
        Self::page_body("memory", body)
    }

    /// Routines: what runs on its own, when, whether it's on, and its last run.
    fn render_routines(&mut self, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let mut body = div().flex().flex_col();
        match &self.routines {
            None => body = body.child(Self::loading_note(t)),
            Some(list) if list.is_empty() => body = body.child(div().text_color(t.muted).child("No routines yet. Ask your agent to set one up, or add one on the web.")),
            Some(list) => {
                for r in list.clone() {
                    let (rkey, on) = (r.rkey.clone(), r.value.enabled);
                    let last = r.last_run.clone();
                    let mut meta = div().flex().items_center().gap(px(S2)).text_size(px(T_SM)).text_color(t.muted).child(r.when.clone());
                    if let Some(l) = &last {
                        let thread = l.thread.clone();
                        meta = meta.child("·").child(
                            div()
                                .id(SharedString::from(format!("last-{rkey}")))
                                .cursor_pointer()
                                .hover(move |s| s.text_color(t.fg))
                                .underline()
                                .child(format!("Last ran {}", api::ago(&l.created_at)))
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.view = View::Chat;
                                    this.open_thread(thread.clone(), cx);
                                })),
                        );
                        if l.status == "waiting" {
                            meta = meta.child("·").child(div().text_color(t.fg).child("Waiting for you"));
                        }
                    }
                    body = body.child(
                        div()
                            .flex()
                            .items_start()
                            .justify_between()
                            .gap(px(S4))
                            .py(px(S4))
                            .border_b_1()
                            .border_color(t.hair)
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .flex()
                                    .flex_col()
                                    .gap(px(S1))
                                    .child(div().font_family(DISPLAY).text_size(px(T_LG)).text_color(t.fg).child(if r.value.name.is_empty() { "Routine".to_string() } else { r.value.name.clone() }))
                                    .child(meta)
                                    .child(div().pt(px(S1)).text_size(px(T_SM)).text_color(t.ink2).child(first_line(&r.value.goal))),
                            )
                            .child(switch(SharedString::from(format!("on-{rkey}")), on, t).on_click(cx.listener(move |this, _, _, cx| this.set_routine_enabled(rkey.clone(), !on, cx)))),
                    );
                }
            }
        }
        Self::page_body("routines", body)
    }

    /// The Inbox: everything waiting on the owner, from every agent.
    fn render_inbox(&mut self, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let list: Vec<Approval> = self.approvals.clone();
        let mut col = div().flex().flex_col().gap(px(S4)).py(px(S5));
        if list.is_empty() {
            col = col.child(
                div()
                    .pt(px(96.))
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap(px(S3))
                    .child(svg().path("shell.svg").size(px(24.)).text_color(t.faint))
                    .child(div().text_color(t.muted).child("Nothing waits for you.")),
            );
        }
        for a in &list {
            col = col.child(self.approval_card(a, true, t, cx));
        }
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .child(
                titlebar(div().id("inbox-top"))
                    .h(px(64.))
                    .flex_none()
                    .px(px(S5))
                    .flex()
                    .items_center()
                    .child(display("Inbox", D_SM).text_color(t.fg)),
            )
            .child(
                div()
                    .id("inbox")
                    .flex_1()
                    .overflow_y_scroll()
                    .child(div().w_full().flex().justify_center().px(px(S5)).child(div().w_full().max_w(px(640.)).child(col))),
            )
    }

    /// The agent menu's rows, from the header (the agents, then the model and permissions) or from the composer's +
    /// (Attach images, then the model and permissions).
    fn menu_content(&self, section: AgentMenu, t: Theme, cx: &mut Context<Self>) -> gpui::Div {
        let choice = |id: &'static str, title: &'static str, target: AgentMenu| {
            div().id(id).h(px(CONTROL)).flex_none().px(px(S3)).rounded(px(R_BLOCK))
                .flex().items_center().gap(px(S2)).cursor_pointer().hover(move |s| s.bg(t.tint2))
                .text_size(px(T_SM)).text_color(t.fg).child(title)
                .on_click(cx.listener(move |this, _, _, cx| { this.menu = Some(target); cx.notify(); }))
        };
        let settings = |d: gpui::Div| d
            .when(self.agent.is_some(), |d| d.child(div().my(px(S1)).h(px(1.)).bg(t.hair)))
            .when_some(self.picker.as_ref(), |d, picker| {
                let m = &picker.current;
                let name = if m.name.is_empty() { &m.id } else { &m.name };
                d.child(choice("model", "Model", AgentMenu::Model).justify_between()
                    .child(div().min_w_0().truncate().text_color(t.muted).child(name.clone())))
            })
            .when(self.agent.as_ref().is_some_and(|a| self.modes.contains_key(a)), |d| {
                let mode = match self.mode().as_str() { "auto" => "Auto", "allow" => "Allow all", _ => "Ask first" };
                d.child(choice("permissions", "Permissions", AgentMenu::Permissions).justify_between()
                    .child(div().text_color(t.muted).child(mode)))
            });
        let back = if self.menu_at_plus { AgentMenu::Plus } else { AgentMenu::Agents };
        let content = div().flex().flex_col().flex_none();
        match section {
            AgentMenu::Agents => {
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
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap(px(S3))
                        .child(self.label(a))
                        // In a list of agents, the one waiting shows its shell with the head up.
                        .when_some(self.agent_states.get(a).cloned(), |d, s| {
                            d.child(if s == "waiting" { svg().path("shell-up.svg").w(px(26.)).h(px(19.)).flex_none().text_color(t.fg).into_any_element() } else { shell_state(&s, t.fg, t) })
                        })
                        .on_click(cx.listener(move |this, _, _, cx| this.choose_agent(name.clone(), cx)))
                });
                settings(content.children(items))
            }
            AgentMenu::Plus => settings(content.child(
                div().id("attach-images").h(px(CONTROL)).flex_none().px(px(S3)).rounded(px(R_BLOCK))
                    .flex().items_center().gap(px(S2)).cursor_pointer().hover(move |s| s.bg(t.tint2))
                    .text_size(px(T_SM)).text_color(t.fg).child("Attach images")
                    .on_click(cx.listener(|this, _, _, cx| { this.menu = None; this.pick_images(cx); })),
            )),
            AgentMenu::Model => self.model_options(content.child(choice("back-model", "‹  Model", back)), t, cx),
            AgentMenu::Permissions => self.permission_options(content.child(choice("back-permissions", "‹  Permissions", back)), t, cx),
        }
    }

    /// The header: the agent switcher, a slash, then the thread (or the agent page's name).
    fn render_header(&mut self, page: Option<&'static str>, window: &Window, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let agent = self.agent.as_deref().map(|a| self.label(a)).unwrap_or_else(|| "No agent".into());
        let mut switcher = div()
            .relative().min_w_0()
            .child(
                div()
                    .id("switcher")
                    .occlude()
                    .flex()
                    .items_center()
                    .gap(px(S1))
                    .cursor_pointer()
                    .text_color(t.fg)
                    .child(display(agent, D_SM).min_w_0().truncate())
                    .child(div().text_size(px(T_SM)).text_color(t.muted).child("▾"))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.menu = (this.menu.is_none() || this.menu_at_plus).then_some(AgentMenu::Agents);
                        this.menu_at_plus = false;
                        cx.notify();
                    })),
            );
        if let Some(section) = self.menu.filter(|_| !self.menu_at_plus) {
            let content = self.menu_content(section, t, cx);
            switcher = switcher.child(deferred(anchored().snap_to_window().child(
                div().id("agent-menu").occlude().mt(px(36.)).w(px(288.)).max_h(px(360.)).overflow_y_scroll()
                    .p(px(S1)).bg(t.bg).border_1().border_color(t.line).rounded(px(R_PANEL))
                    .child(content)
                    .on_mouse_down_out(cx.listener(|this, _, _, cx| { this.menu = None; cx.notify(); })),
            )));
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
                    .min_w_0().mr(px(S2))
                    .child(switcher)
                    .child(div().text_color(t.faint).child("/"))
                    .child(
                        div()
                            .text_size(px(T_MD))
                            .text_color(t.ink2)
                            .overflow_hidden()
                            .whitespace_nowrap()
                            .text_ellipsis()
                            .child(page.map(String::from).unwrap_or_else(|| self.thread_name())),
                    ),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(S3)).flex_none()
                    .when(self.offline, |d| {
                        d.child(
                            div()
                                .h(px(22.))
                                .px(px(S2))
                                .flex()
                                .items_center()
                                .rounded_full()
                                .border_1()
                                .border_color(t.line)
                                .text_size(px(T_XS))
                                .text_color(t.muted)
                                .child("Offline · trying again"),
                        )
                    })
                    .when(page.is_none(), |d| d
                        .children(self.rex_control(window, t, cx))
                        .child(self.split_control(t, cx))
                        .child(outline("new-thread", "New thread", t).occlude().on_click(cx.listener(|this, _, window, cx| this.new_thread(&NewThread, window, cx))))),
            )
    }

    fn render_chat(&mut self, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        // Keep each turn a direct child of the scroll handle. The selected turn
        // can be revealed at its measured position, even with long code and tables.
        let line = || div().w_full().min_w_0().max_w(px(640.)).flex_none();
        let mut log = div().id("log").flex_1().min_h_0().flex().flex_col().items_center()
            .gap(px(S4)).py(px(S5)).px(px(S5)).overflow_y_scroll().track_scroll(&self.scroll)
            .on_scroll(cx.listener(|_, _, _, cx| cx.notify()));
        let selected = self.find.as_ref().and_then(find::Find::current);
        let copier = self.copier(cx);
        let thread_key = format!("{:?}.{}", cx.entity_id(), self.fresh_gen);
        let pending = self.pending_rows(&thread_key, t, &copier, cx);
        if self.turns.is_empty() && self.loading {
            log = log.child(div().pt(px(S5)).child(Self::loading_note(t)));
        } else if pending.is_empty() && self.turns.is_empty() && self.live.is_none() && self.error.is_none() && !self.offline && !self.reconnecting {
            log = log.child(
                div()
                    .pt(px(96.))
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap(px(S3))
                    .child(svg().path("shell.svg").size(px(24.)).text_color(t.faint))
                    .child(div().text_color(t.muted).text_size(px(T_MD)).child(match &self.agent {
                        Some(a) => format!("Write to {} to start a thread.", self.label(a)),
                        None => "You have no agents yet. Make one on languid.ai.".into(),
                    })),
            );
        }
        if self.thread.is_none() && self.workspace.local == 0 { log = log.children(self.local_threads(t, cx)); }
        let mut last_user = false;
        let fresh_from = self.fresh_from;
        let live_slot = self.live.as_ref().map(|l| l.fold_index(&self.turns));
        for (n, turn) in self.turns.iter().enumerate() {
            if live_slot == Some(n) { break; }
            let fresh = n >= fresh_from;
            let mut row = line().when(selected == Some(n), |d| d.border_l_2().border_color(t.fg).pl(px(S3)));
            match turn {
                Turn::You { text, images, .. } => {
                    let token = turn.message_id().map(|id| format!("{thread_key}.send.{id}"))
                        .unwrap_or_else(|| format!("{thread_key}.u{n}"));
                    let bubble = outgoing::bubble(token.clone(), text, *images, t, &copier);
                    row = row.child(arrive(token, fresh, 120, bubble.when(!last_user, |d| d.mt(px(S2)))));
                    last_user = true;
                }
                Turn::Routine { name, goal } => {
                    let open = self.opened.contains(&n);
                    let mut marker = div().flex().flex_col().gap(px(S2)).when(last_user, |d| d.mt(px(S2))).child(
                        div()
                            .id(SharedString::from(format!("routine-{n}")))
                            .flex()
                            .items_center()
                            .gap(px(S2))
                            .text_size(px(T_SM))
                            .text_color(t.muted)
                            .cursor_pointer()
                            .hover(move |s| s.text_color(t.fg))
                            .child(svg().path("routines.svg").size(px(16.)).text_color(t.muted))
                            .child(format!("Routine · {name}"))
                            .child(div().text_color(t.faint).child(if open { "▴" } else { "▾" }))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if !this.opened.remove(&n) {
                                    this.opened.insert(n);
                                }
                                cx.notify();
                            })),
                    );
                    if open && !goal.is_empty() {
                        marker = marker.child(
                            div()
                                .pl(px(S4))
                                .border_l_1()
                                .border_color(t.hair)
                                .text_size(px(T_SM))
                                .text_color(t.ink2)
                                .child(markdown::render(&markdown::parse(goal), t, &format!("{thread_key}.g{n}"), &copier)),
                        );
                    }
                    row = row.child(marker);
                    last_user = false;
                }
                Turn::Task { title, outcome, reply } => {
                    row = row.child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(S2))
                            .child(div().text_size(px(T_SM)).text_color(t.muted).child(format!("Task · {title} · {outcome}")))
                            .child(markdown::render(&markdown::parse(reply), t, &format!("{thread_key}.k{n}"), &copier).text_color(t.fg)),
                    );
                    last_user = false;
                }
                Turn::Reply { text, steps, calls, error, error_tone } => {
                    let mut reply = div().flex().flex_col().gap(px(S2)).when(last_user, |d| d.mt(px(S2)));
                    if *steps > 0 {
                        reply = reply.child(self.work_fold(n, *steps, calls, false, t, cx));
                    }
                    // The reply: full ink, and the only thing with Copy.
                    if !text.is_empty() {
                        reply = reply
                            .child(markdown::render(&markdown::parse(text), t, &format!("{thread_key}.t{n}"), &copier).text_color(t.fg))
                            .child(div().flex().ml(px(-S2)).child(copier.button(format!("reply-{n}"), text.clone(), t)));
                    }
                    if let Some(e) = error {
                        let ink = if error_tone.as_deref() == Some("action") { t.red } else { t.ink2 };
                        reply = reply.child(div().flex().items_center().gap(px(S2)).text_size(px(T_SM)).text_color(ink)
                            .child(svg().path("x.svg").size(px(14.)).flex_none().text_color(ink))
                            .child(e.clone()));
                    }
                    row = row.child(arrive(format!("{thread_key}.{n}"), fresh, 200, reply));
                    last_user = false;
                }
            }
            log = log.child(row);
        }
        if let Some(live) = &self.live {
            let mut block = div().flex().flex_col().gap(px(S2));
            if live.calls.is_empty() {
                block = block.child(div().flex().items_center().gap(px(S2)).text_size(px(T_SM)).text_color(t.muted)
                    .child(running(t)).child(if live.partial.is_empty() { "Thinking" } else { "Writing" }));
            } else {
                block = block.child(self.work_fold(live_slot.unwrap(), live.calls.len(), &live.calls, true, t, cx));
            }
            if !live.partial.is_empty() {
                block = block.child(markdown::render(&markdown::parse(&live.partial), t, &format!("{thread_key}.live"), &copier).text_color(t.fg));
            }
            log = log.child(line().child(block));
        } else if self.reconnecting && !self.offline {
            log = log.child(line().flex().items_center().gap(px(S2)).text_size(px(T_SM)).text_color(t.muted)
                .child(running(t)).child("Reconnecting…"));
        }
        if let Some(waiting) = &self.slow {
            log = log.child(line().text_color(t.muted).text_size(px(T_SM)).child(format!("{} · {}", waiting.tag, waiting.label)));
        }
        let here: Vec<Approval> = self
            .approvals
            .iter()
            .filter(|a| Some(&a.agent) == self.agent.as_ref() && a.thread.is_some() && a.thread == self.thread)
            .cloned()
            .collect();
        for a in here {
            log = log.child(line().child(self.approval_card(&a, false, t, cx)));
        }
        if let Some(e) = &self.error {
            log = log.child(line().text_size(px(T_SM)).text_color(t.red).child(e.clone()));
        }

        let to = self.agent.as_deref().map(|a| self.label(a)).unwrap_or_default();
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .when_some(self.find_bar(t, cx), |d, bar| d.child(bar))
            .child(log.children(pending))
            .when(!following(&self.scroll), |d| d.child(div().flex().justify_center().child(
                outline("latest", "Jump to latest", t).on_click(cx.listener(|this, _, _, cx| {
                    this.scroll.scroll_to_bottom();
                    cx.notify();
                })))))
            .child(self.composer_box(&format!("Message {to}"), t, cx))
    }

    /// Home and both chat panes share the same field and draft actions.
    fn composer_box(&mut self, placeholder: &str, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let placeholder = placeholder.to_string();
        self.composer.update(cx, |c, _| c.set_placeholder(placeholder));
        let has_text = self.composer.read(cx).has_text();
        let running = self.live.is_some() && self.view == View::Chat;
        let busy = self.voice.active();
        let ready = self.agent.is_some();
        let symbol = |id: &'static str, icon: &'static str, tip: &'static str| {
            div().id(id).size(px(CONTROL)).flex_none().flex().items_center().justify_center()
                .tooltip(move |_, cx| cx.new(|_| ComposerTip(tip.into())).into())
                .rounded_full().cursor_pointer().hover(move |s| s.bg(t.tint2))
                .child(svg().path(icon).size(px(20.)).text_color(t.ink2))
        };
        // + opens Attach images, the model and permissions, above the box (the header's agent menu has them too).
        let mut plus = div().relative().flex_none().child(symbol("attach", "plus.svg", "Attach images and more").on_click(cx.listener(|this, _, _, cx| {
            let open = this.menu_at_plus && this.menu.is_some();
            this.menu = (!open).then_some(AgentMenu::Plus);
            this.menu_at_plus = !open;
            cx.notify();
        })));
        if let Some(section) = self.menu.filter(|_| self.menu_at_plus) {
            let content = self.menu_content(section, t, cx);
            plus = plus.child(deferred(anchored().anchor(gpui::Anchor::BottomLeft).snap_to_window().child(
                div().id("plus-menu").occlude().mb(px(S2)).w(px(288.)).max_h(px(360.)).overflow_y_scroll()
                    .p(px(S1)).bg(t.bg).border_1().border_color(t.line).rounded(px(R_PANEL))
                    .child(content)
                    .on_mouse_down_out(cx.listener(|this, _, _, cx| { this.menu = None; cx.notify(); })),
            )));
        }
        let thumbs = self.attachments.clone();
        div().w_full().flex().flex_col().items_center().px(px(S5)).pt(px(S3)).pb(px(S5)).gap(px(S2))
            .when_some(self.voice_note(t, cx), |d, row| d.child(row))
            .when(!thumbs.is_empty(), |d| {
            let mut row = div().w_full().max_w(px(640.)).flex().gap(px(S2));
            for (k, i) in thumbs.into_iter().enumerate() {
                row = row.child(
                    div()
                        .relative()
                        .size(px(56.))
                        .rounded(px(R_BLOCK))
                        .overflow_hidden()
                        .border_1()
                        .border_color(t.line)
                        .child(gpui::img(i).size_full().object_fit(gpui::ObjectFit::Cover))
                        .child(
                            div()
                                .id(SharedString::from(format!("unattach-{k}")))
                                .absolute()
                                .top(px(2.))
                                .right(px(2.))
                                .size(px(18.))
                                .flex()
                                .items_center()
                                .justify_center()
                                .rounded_full()
                                .bg(t.bg)
                                .border_1()
                                .border_color(t.line)
                                .cursor_pointer()
                                .child(svg().path("x.svg").size(px(8.)).text_color(t.fg))
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    if k < this.attachments.len() {
                                        this.attachments.remove(k);
                                    }
                                    cx.notify();
                                })),
                        ),
                );
            }
            d.child(row)
        }).child(
            div().w_full().max_w(px(640.)).p(px(S2)).gap(px(S2)).flex().items_end()
                .rounded(px(CONTROL / 2. + S2)).bg(t.tint2)
                .text_size(px(T_MD)).text_color(t.fg).line_height(px(22.))
                .child(plus)
                .child(div().flex_1().min_w_0().py(px(5.)).child(self.composer.clone()))
                .when(!busy && self.agent.is_some(), |d| d.child(symbol("dictate", "mic.svg", "Dictate a draft · Uses Languid credit")
                    .on_click(cx.listener(|this, _, window, cx| this.dictate(window, cx)))))
                .when(self.voice.listening(), |d| d.child(primary("finish-voice", "Done", t)
                    .on_click(cx.listener(|this, _, _, _| this.finish_voice()))))
                .when(!busy && running && !has_text, |d| d.child(outline("stop", "Stop", t)
                    .on_click(cx.listener(|this, _, window, cx| this.stop(&Stop, window, cx)))))
                .when(!busy && has_text && ready, |d| d.child(primary("send", "Send", t)
                    .on_click(cx.listener(|this, _, window, cx| this.send(window, cx)))))
        )
    }
}

/// Register the quick-ask shortcut with the system. Kept alive by its caller; None where the
/// system won't take one (Wayland, or another app has it).
fn quick_ask_hotkey() -> Option<global_hotkey::GlobalHotKeyManager> {
    use global_hotkey::hotkey::{Code, HotKey, Modifiers};
    let manager = global_hotkey::GlobalHotKeyManager::new().map_err(|e| eprintln!("languid-desktop: no global shortcut: {e}")).ok()?;
    let mods = if cfg!(target_os = "macos") { Modifiers::META | Modifiers::SHIFT } else { Modifiers::CONTROL | Modifiers::SHIFT };
    manager.register(HotKey::new(Some(mods), Code::Space)).map_err(|e| eprintln!("languid-desktop: quick ask shortcut taken: {e}")).ok()?;
    Some(manager)
}

/// The menu bar (macOS): the app, File, Edit, View and Window.
fn menus() -> Vec<gpui::Menu> {
    use gpui::{Menu, MenuItem, OsAction};
    vec![
        Menu::new("Languid").items([
            MenuItem::action("Settings…", OpenSettings),
            MenuItem::separator(),
            MenuItem::action("Quit Languid", Quit),
        ]),
        Menu::new("File").items([MenuItem::action("New Thread", NewThread), MenuItem::action("Go to…", Palette)]),
        Menu::new("Edit").items([
            MenuItem::os_action("Undo", input::Undo, OsAction::Undo),
            MenuItem::os_action("Redo", input::Redo, OsAction::Redo),
            MenuItem::separator(),
            MenuItem::os_action("Cut", input::Cut, OsAction::Cut),
            MenuItem::os_action("Copy", input::Copy, OsAction::Copy),
            MenuItem::os_action("Paste", input::Paste, OsAction::Paste),
            MenuItem::os_action("Select All", input::SelectAll, OsAction::SelectAll),
            MenuItem::separator(),
            MenuItem::action("Find in Thread…", FindInThread),
            MenuItem::action("Find Next", FindNext),
            MenuItem::action("Find Previous", FindPrevious),
        ]),
        Menu::new("View").items([
            MenuItem::action("Toggle Sidebar Labels", ToggleRailLabels),
            MenuItem::action("Toggle Split", ToggleSplit),
            MenuItem::action("Focus Other Chat", FocusPeer),
            MenuItem::action("Home", GoHome),
            MenuItem::action("Inbox", GoInbox),
            MenuItem::action("Threads", GoThreads),
            MenuItem::action("Memory", GoMemory),
            MenuItem::action("Routines", GoRoutines),
            MenuItem::separator(),
            MenuItem::action("Zoom In", ZoomIn),
            MenuItem::action("Zoom Out", ZoomOut),
            MenuItem::action("Actual Size", ResetZoom),
        ]),
        Menu::new("Agent").items([MenuItem::action("Stop", Stop)]),
    ]
}

/// What arrives in a chat while you watch rises 4px into place and fades in (200ms, 120ms for your
/// own message, ease-out); history on load stays still (Foot and shell, rule 4).
fn arrive(key: String, fresh: bool, ms: u64, el: gpui::Div) -> gpui::AnyElement {
    if !fresh {
        return el.into_any_element();
    }
    el.relative()
        .with_animation(
            SharedString::from(format!("arrive-{key}")),
            Animation::new(Duration::from_millis(ms)).with_easing(gpui::ease_out_quint()),
            |el, d| el.top(px(4. * (1. - d))).opacity(d),
        )
        .into_any_element()
}

/// A state's glyph (Foot and shell rules 1 and 2): the spiral turning while it runs, the Inbox
/// icon while it waits on you, an X when it failed; nothing when idle or done.
fn shell_state(state: &str, ink: gpui::Hsla, t: Theme) -> gpui::AnyElement {
    match state {
        "running" => running_in(ink).into_any_element(),
        "waiting" => svg().path("inbox.svg").size(px(16.)).flex_none().text_color(ink).into_any_element(),
        "failed" => svg().path("x.svg").size(px(12.)).flex_none().text_color(t.muted).into_any_element(),
        _ => div().into_any_element(),
    }
}

/// An image's type as the service takes it.
fn image_mime(f: gpui::ImageFormat) -> &'static str {
    match f {
        gpui::ImageFormat::Jpeg => "image/jpeg",
        gpui::ImageFormat::Gif => "image/gif",
        gpui::ImageFormat::Webp => "image/webp",
        _ => "image/png",
    }
}

/// A shortcut as the system writes it: ⌘N on a Mac, Ctrl+N elsewhere.
fn shortcut(key: &str) -> String {
    if cfg!(target_os = "macos") { format!("⌘{key}") } else { format!("Ctrl+{key}") }
}

/// A switch: a thin pill with a round knob (Foot and shell).
fn switch(id: SharedString, on: bool, t: Theme) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .flex_none()
        .mt(px(4.))
        .w(px(36.))
        .h(px(20.))
        .p(px(2.))
        .rounded_full()
        .border_1()
        .border_color(if on { t.fg } else { t.muted })
        .when(on, |d| d.bg(t.fg))
        .flex()
        .when(on, |d| d.justify_end())
        .cursor_pointer()
        .child(div().size(px(14.)).rounded_full().bg(if on { t.bg } else { t.muted }))
}

/// 19894 → "19,894".
fn group(n: usize) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// A goal's first line, cut to a sentence or two.
fn first_line(s: &str) -> String {
    let line = s.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
    if line.chars().count() > 160 { format!("{}…", line.chars().take(160).collect::<String>()) } else { line.to_string() }
}

/// The system's light or dark, unless LANGUID_THEME says which.
fn pick(a: gpui::WindowAppearance) -> Theme {
    match std::env::var("LANGUID_THEME").as_deref() {
        Ok("dark") => Theme::dark(),
        Ok("light") => Theme::light(),
        _ => Theme::for_appearance(a),
    }
}

/// On a Mac the window buttons sit at the top of the rail, over the snail.
const RAIL_TOP_MAC: f32 = 44.;

/// The rail's width: 64px, as on the web; on a Mac a little wider, so the window's three buttons
/// (about 58px across) sit inside it rather than across its edge into the Threads list.
const RAIL_W: f32 = if cfg!(target_os = "macos") { 76. } else { 64. };
const LABELLED_RAIL_W: f32 = 192.;

// Zoom can shrink the logical viewport below the window minimum. Keep the saved choice for when it fits again.
fn labels_fit(width: gpui::Pixels) -> bool {
    width >= px(LABELLED_RAIL_W + 368.)
}

/// Split and Threads thresholds already include the compact rail. Charge only the additional width.
fn workspace_width(width: gpui::Pixels, labels: bool) -> gpui::Pixels {
    if labels && labels_fit(width) { width - px(LABELLED_RAIL_W - RAIL_W) } else { width }
}

/// The paper runs under a transparent title bar, so a top row of the app stands in for it:
/// drag the window by it, and double-click to zoom, as the system's own would.
///
/// Every control inside one (and every menu that can open over one) must call `.occlude()`.
/// GPUI reports a drag area whenever any hitbox under the pointer is one, ancestors included,
/// and on Windows that answers WM_NCHITTEST with HTCAPTION: the system takes the press as a
/// window move and the button never gets its click. Occluding stops the hit test at the control.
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
        window.set_rem_size(zoom::rem());
        let t = theme(cx);
        if self.owner.is_none() && !self.verified {
            let root = div().size_full().track_focus(&self.focus).bg(t.bg).text_color(t.fg).font_family(SANS)
                .on_action(cx.listener(|this, _: &Escape, _, cx| {
                    if this.sign_in.busy || this.can_return(cx) { cx.emit(AccountAction::Cancel); }
                }));
            if self.client.is_none() { return root.child(self.render_sign_in(t, cx)).into_any_element(); }
            let mut status = div().flex().flex_col().items_center().gap(px(S3));
            if self.loading {
                status = status.child(running(t)).child(if self.offline { "Can’t reach Languid. Trying again…" } else { "Connecting to Languid…" });
            } else {
                status = status.child(self.error.clone().unwrap_or_default())
                    .child(outline("session-retry", "Try again", t).on_click(cx.listener(|this, _, _, cx| this.load_session(cx))));
            }
            if self.can_return(cx) {
                status = status.child(quiet_id("cancel-connect".into(), "Cancel", t)
                    .on_click(cx.listener(|_, _, _, cx| cx.emit(AccountAction::Cancel))));
            } else if self.offline || self.error.is_some() {
                status = status.child(div().id("other-accounts").w(px(288.)).max_h(px(128.)).overflow_y_scroll().children(self.account_rows(t, cx)));
            }
            return root.flex().items_center().justify_center().child(status.child(quiet_id("session-out".into(), "Sign out", t)
                .on_click(cx.listener(|this, _, _, cx| this.sign_out(cx))))).into_any_element();
        }
        let root = div()
            .key_context("Languid")
            .track_focus(&self.focus)
            .on_action(cx.listener(Self::new_thread))
            .on_action(cx.listener(Self::toggle_split))
            .on_action(cx.listener(Self::toggle_labels))
            .on_action(cx.listener(Self::focus_peer))
            .on_action(cx.listener(|this, _: &FindInThread, window, cx| this.start_find(None, window, cx)))
            .on_action(cx.listener(|this, _: &FindNext, _, cx| this.step_find(1, cx)))
            .on_action(cx.listener(|this, _: &FindPrevious, _, cx| this.step_find(-1, cx)))
            .on_action(cx.listener(|this, _: &Escape, window, cx| {
                if this.rex.expanded { this.rex.expanded = false; cx.notify(); }
                else if this.voice.active() { this.cancel_voice(cx); }
                else if this.find.is_some() && this.palette.is_none() { this.close_find(window, cx); }
                else { this.stop(&Stop, window, cx); }
            }))
            .on_action(cx.listener(Self::stop))
            .on_action(cx.listener(Self::open_palette))
            // Image files dropped on the window go with the next message.
            .on_drop(cx.listener(|this, paths: &gpui::ExternalPaths, _, cx| {
                let images: Vec<gpui::Image> = paths.paths().iter().filter_map(|p| input::image_file(p)).collect();
                this.attach(images, cx);
                cx.stop_propagation();
            }))
            .on_action(cx.listener(|this, _: &GoHome, _, cx| this.show(View::Home, cx)))
            .on_action(cx.listener(|this, _: &GoInbox, _, cx| this.show(View::Inbox, cx)))
            .on_action(cx.listener(|this, _: &GoThreads, window, cx| this.show_threads(false, window, cx)))
            .on_action(cx.listener(|this, _: &GoMemory, _, cx| this.show(View::Memory, cx)))
            .on_action(cx.listener(|this, _: &GoRoutines, _, cx| this.show(View::Routines, cx)))
            .on_action(cx.listener(|this, _: &OpenSettings, _, _| this.open_web("/settings")))
            // The Edit menu's Copy when no field has focus: the text selected in a reply.
            .on_action(cx.listener(|_, _: &input::Copy, _, cx| {
                if let Some(text) = cx.global::<markdown::Selection>().selected() {
                    cx.write_to_clipboard(gpui::ClipboardItem::new_string(text));
                }
            }))
            .on_action(cx.listener(|_, _: &CopySelection, _, cx| {
                if let Some(text) = cx.global::<markdown::Selection>().selected() {
                    cx.write_to_clipboard(gpui::ClipboardItem::new_string(text));
                }
            }))
            // A press anywhere drops the selection; a press on text then starts a new one.
            .capture_any_mouse_down(|_, _, cx| cx.global_mut::<markdown::Selection>().clear())
            .on_action(cx.listener(|this, _: &Agent1, _, cx| this.agent_n(0, cx)))
            .on_action(cx.listener(|this, _: &Agent2, _, cx| this.agent_n(1, cx)))
            .on_action(cx.listener(|this, _: &Agent3, _, cx| this.agent_n(2, cx)))
            .on_action(cx.listener(|this, _: &Agent4, _, cx| this.agent_n(3, cx)))
            .on_action(cx.listener(|this, _: &Agent5, _, cx| this.agent_n(4, cx)))
            .on_action(cx.listener(|this, _: &Agent6, _, cx| this.agent_n(5, cx)))
            .on_action(cx.listener(|this, _: &Agent7, _, cx| this.agent_n(6, cx)))
            .on_action(cx.listener(|this, _: &Agent8, _, cx| this.agent_n(7, cx)))
            .on_action(cx.listener(|this, _: &Agent9, _, cx| this.agent_n(8, cx)))
            .size_full()
            .bg(t.bg)
            .text_color(t.fg)
            .font_family(SANS)
            .text_size(px(T_MD));
        self.bind_draft(window, cx);
        let split = self.split_open && self.view == View::Chat;
        let width = workspace_width(window.viewport_size().width, self.rail_labels);
        let stacked = split && width < px(920.);
        let threads = self.owner.is_none() && self.threads_open && self.agent.is_some() && self.view == View::Chat && split::show_sidebar(width, split);
        let palette = self.palette.is_some();
        root.flex()
            .relative()
            .when(self.owner.is_none(), |d| d.child(self.render_rail(window, t, cx)))
            .when(threads, |d| d.child(self.render_sidebar(t, cx)))
            .child(div().flex_1().min_w_0().min_h_0().flex().when(stacked, |d| d.flex_col())
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .min_h_0()
                    .flex()
                    .flex_col()
                    .when(self.view == View::Chat, |d| d.child(self.render_header(None, window, t, cx)).child(self.render_chat(t, cx)))
                    .when(self.view == View::Inbox, |d| d.child(self.render_inbox(t, cx)))
                    .when(self.view == View::Home, |d| d.child(self.render_home(t, cx)))
                    .when(self.view == View::Memory, |d| d.child(self.render_header(Some("Memory"), window, t, cx)).child(self.render_memory(t, cx)))
                    .when(self.view == View::Routines, |d| d.child(self.render_header(Some("Routines"), window, t, cx)).child(self.render_routines(t, cx)))
                    .when(self.view == View::Bluesky, |d| d.child(self.render_bluesky(t, cx))),
            )
            .when_some(self.side.clone().filter(|_| split), |d, side| d.child(
                div().id("side-pane").min_w_0().min_h_0().flex_1().border_color(t.hair)
                    .when(stacked, |d| d.border_t_1()).when(!stacked, |d| d.border_l_1()).child(side))))
            .when(palette, |d| d.child(self.render_palette(t, cx)))
            .into_any_element()
    }
}

fn main() {
    #[cfg(feature = "mock-smoke")]
    smoke::check_environment();
    application()
        .with_assets(Assets)
        .with_quit_mode(QuitMode::LastWindowClosed)
        .run(|cx: &mut App| {
            // Who posts notifications (macOS delivers them only from an app bundle).
            cx.set_app_identity("ai.languid.desktop", "Languid");
            load_fonts(cx);
            input::bind_keys(cx);
            cx.set_global(markdown::Selection::default());
            cx.bind_keys([
                KeyBinding::new(crate::primary_key!("q"), Quit, None),
                KeyBinding::new(crate::primary_key!("n"), NewThread, None),
                KeyBinding::new(crate::primary_key!("d"), ToggleSplit, Some("Languid")),
                KeyBinding::new(crate::primary_key!("b"), ToggleRailLabels, Some("Languid")),
                KeyBinding::new("ctrl-tab", FocusPeer, Some("Languid")),
                KeyBinding::new(crate::primary_key!("f"), FindInThread, Some("Languid")),
                KeyBinding::new(crate::primary_key!("g"), FindNext, Some("Languid")),
                KeyBinding::new(crate::primary_key!("shift-g"), FindPrevious, Some("Languid")),
                KeyBinding::new("escape", Escape, None),
                KeyBinding::new(crate::primary_key!("k"), Palette, None),
                KeyBinding::new(crate::primary_key!("c"), CopySelection, None),
                KeyBinding::new("escape", ClosePalette, Some("Palette")),
                KeyBinding::new(crate::primary_key!("1"), Agent1, None),
                KeyBinding::new(crate::primary_key!("2"), Agent2, None),
                KeyBinding::new(crate::primary_key!("3"), Agent3, None),
                KeyBinding::new(crate::primary_key!("4"), Agent4, None),
                KeyBinding::new(crate::primary_key!("5"), Agent5, None),
                KeyBinding::new(crate::primary_key!("6"), Agent6, None),
                KeyBinding::new(crate::primary_key!("7"), Agent7, None),
                KeyBinding::new(crate::primary_key!("8"), Agent8, None),
                KeyBinding::new(crate::primary_key!("9"), Agent9, None),
            ]);
            cx.on_action(|_: &Quit, cx| cx.quit());
            zoom::load();
            cx.bind_keys(zoom::KEYS.iter().map(|&(k, by)| match by {
                1 => KeyBinding::new(k, ZoomIn, None),
                -1 => KeyBinding::new(k, ZoomOut, None),
                _ => KeyBinding::new(k, ResetZoom, None),
            }));
            cx.on_action(|_: &ZoomIn, cx| zoom::change(1, cx));
            cx.on_action(|_: &ZoomOut, cx| zoom::change(-1, cx));
            cx.on_action(|_: &ResetZoom, cx| zoom::change(0, cx));
            cx.set_menus(menus());
            cx.set_global(pick(cx.window_appearance()));
            let bounds = Bounds::centered(None, size(gpui::px(1100.), gpui::px(760.)), cx);
            let opening = cx.open_window(
                WindowOptions {
                    window_bounds: Some(WindowBounds::Windowed(bounds)),
                    focus: !cfg!(feature = "mock-smoke"),
                    show: !cfg!(feature = "mock-smoke"),
                    window_min_size: Some(size(gpui::px(580.), gpui::px(480.))),
                    app_id: Some("ai.languid.desktop".into()),
                    // The paper runs to the top of the window; the Mac's buttons sit in the 64px header row.
                    titlebar: Some(gpui::TitlebarOptions {
                        title: Some("Languid".into()),
                        appears_transparent: cfg!(target_os = "macos"),
                        traffic_light_position: Some(gpui::point(gpui::px(9.), gpui::px(16.))),
                    }),
                    ..Default::default()
                },
                move |window, cx| {
                    let view = cx.new(|cx| Desktop::new(window, cx));
                    let handle = window.window_handle();
                    cx.on_system_notification_response({
                        let view = view.clone();
                        move |r, cx| {
                            let _ = handle.update(cx, |_, window, cx| {
                                let active = view.read(cx).active.clone();
                                active.update(cx, |this, cx| this.notification_response(r, window, cx));
                            });
                        }
                    });
                    window
                        .observe_window_appearance(move |window, cx| {
                            cx.set_global(pick(window.appearance()));
                            window.refresh();
                        })
                        .detach();
                    view
                },
            );
            cx.spawn(async move |cx| {
                let Ok(window) = opening.await else { return };
                #[cfg(feature = "mock-smoke")]
                if cfg!(feature = "mock-smoke") { return smoke::run(window, cx).await; }
                cx.update(|cx| cx.activate(true));
                // Quick ask: a shortcut that works from any app (Cmd+Shift+Space, Ctrl+Shift+Space elsewhere).
                let Some(hotkeys) = quick_ask_hotkey() else { return };
                let rx = global_hotkey::GlobalHotKeyEvent::receiver();
                loop {
                    cx.background_executor().timer(Duration::from_millis(80)).await;
                    while let Ok(e) = rx.try_recv() {
                        if e.state == global_hotkey::HotKeyState::Pressed {
                            let _ = window.update(cx, |view, window, cx| view.active.update(cx, |v, cx| v.quick_ask(window, cx)));
                        }
                    }
                    let _ = &hotkeys;
                }
            })
            .detach();
        });
}
