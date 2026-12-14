//! Bluesky in the rail: the owner's own Following and Notifications, a post box, and Reply, Repost
//! and Like, as the web's /bluesky. The service reads, writes, caches and words everything
//! (`ai.languid.bluesky.getFeed` and `.act`); this only lays it out and sends what the owner does.

use crate::input::{self, TextInput};
use crate::theme::*;
use crate::zoom::px;
use crate::{Languid, display, primary_id, quiet_id, titlebar};
use gpui::{Context, Entity, Focusable as _, FontWeight, SharedString, div, prelude::*, svg};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Arc;
use unicode_segmentation::UnicodeSegmentation as _;

/// Bluesky's limit on a post, in graphemes.
pub const MAX: usize = 300;

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Author {
    pub handle: String,
    pub name: String,
    #[serde(default)]
    pub avatar: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Ref {
    pub uri: String,
    pub cid: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Picture {
    pub thumb: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct External {
    pub url: String,
    pub title: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub thumb: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Quote {
    pub name: String,
    pub handle: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    pub uri: String,
    pub cid: String,
    pub root: Ref,
    pub author: Author,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub time: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub replies: u64,
    #[serde(default)]
    pub reposts: u64,
    #[serde(default)]
    pub likes: u64,
    #[serde(default)]
    pub liked: Option<String>,
    #[serde(default)]
    pub reposted: Option<String>,
    #[serde(default)]
    pub context: Option<String>,
    #[serde(default)]
    pub reply_to: Option<String>,
    #[serde(default)]
    pub images: Vec<Picture>,
    #[serde(default)]
    pub external: Option<External>,
    #[serde(default)]
    pub quote: Option<Quote>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct NoticePost {
    pub uri: String,
    pub cid: String,
    pub root: Ref,
    #[serde(default)]
    pub text: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Notice {
    pub reason: String,
    pub author: Author,
    #[serde(default)]
    pub words: String,
    #[serde(default)]
    pub time: String,
    #[serde(default)]
    pub read: bool,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub post: Option<NoticePost>,
}

/// One answer of getFeed: a list, or why there is none.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Feed {
    #[serde(default)]
    pub posts: Vec<Post>,
    #[serde(default)]
    pub notices: Vec<Notice>,
    #[serde(default)]
    pub cursor: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    /// The web page that signs in again, when the sign-in lacks Bluesky.
    #[serde(default)]
    pub reconnect: Option<String>,
}

impl Feed {
    /// Add the next page under this one.
    pub fn extend(&mut self, more: Feed) {
        self.posts.extend(more.posts);
        self.notices.extend(more.notices);
        self.cursor = more.cursor;
        self.error = more.error;
        self.reconnect = more.reconnect;
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Tab {
    Following,
    Notifications,
}

impl Tab {
    pub fn name(self) -> &'static str {
        match self {
            Tab::Following => "following",
            Tab::Notifications => "notifications",
        }
    }
}

/// What the Bluesky page holds while the app runs.
pub struct Bluesky {
    pub tab: Tab,
    pub feed: Option<Feed>,
    pub more: bool,
    /// The post whose reply box is open, and what it answers.
    pub reply: Option<(String, Ref, Ref, String)>,
    pub composer: Entity<TextInput>,
    pub reply_box: Entity<TextInput>,
    /// What the last action said (Posted., or why not), and whether it's an error.
    pub said: Option<(String, bool)>,
    pub sending: bool,
    /// Pictures by URL, once fetched (None: fetching or failed).
    pub pictures: HashMap<String, Option<Arc<gpui::Image>>>,
    pub seq: u64,
}

impl Bluesky {
    pub fn new(cx: &mut Context<Languid>) -> Self {
        let composer = cx.new(|cx| TextInput::new("What’s up?", cx));
        let reply_box = cx.new(|cx| TextInput::new("Reply", cx));
        cx.subscribe(&composer, |this, _, _: &input::Submitted, cx| this.bluesky_post(false, cx)).detach();
        cx.subscribe(&reply_box, |this, _, _: &input::Submitted, cx| this.bluesky_post(true, cx)).detach();
        cx.subscribe(&composer, |_, _, _: &input::Changed, cx| cx.notify()).detach();
        cx.subscribe(&reply_box, |_, _, _: &input::Changed, cx| cx.notify()).detach();
        Self { tab: Tab::Following, feed: None, more: false, reply: None, composer, reply_box, said: None, sending: false, pictures: HashMap::new(), seq: 0 }
    }
}

/// How many graphemes are left of Bluesky's limit.
pub fn left(text: &str) -> i64 {
    MAX as i64 - text.trim().graphemes(true).count() as i64
}

/// A count as Bluesky shows it: nothing for none, 1.2k, 12k.
pub fn count(n: u64) -> String {
    match n {
        0 => String::new(),
        1..=999 => n.to_string(),
        1000..=9999 => {
            let s = format!("{:.1}", n as f64 / 1000.);
            format!("{}k", s.trim_end_matches(".0"))
        }
        _ => format!("{}k", (n as f64 / 1000.).round() as u64),
    }
}

/// Bluesky's CDN only: the service passes no other picture, and this fetches no other host.
fn picture(url: &str) -> Option<Arc<gpui::Image>> {
    if !url.starts_with("https://cdn.bsky.app/") {
        return None;
    }
    let res = ureq::get(url).timeout(std::time::Duration::from_secs(15)).call().ok()?;
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(&mut res.into_reader().take(4 << 20), &mut bytes).ok()?;
    let format = if url.ends_with("@png") {
        gpui::ImageFormat::Png
    } else if url.ends_with("@webp") {
        gpui::ImageFormat::Webp
    } else {
        gpui::ImageFormat::Jpeg
    };
    Some(Arc::new(gpui::Image::from_bytes(format, bytes)))
}

use std::io::Read as _;

/// The pictures a feed shows: avatars, image thumbnails and link cards.
fn picture_urls(f: &Feed) -> Vec<String> {
    let mut out = vec![];
    for p in &f.posts {
        out.extend(p.author.avatar.clone());
        out.extend(p.images.iter().map(|i| i.thumb.clone()));
        out.extend(p.external.as_ref().and_then(|e| e.thumb.clone()));
    }
    for n in &f.notices {
        out.extend(n.author.avatar.clone());
    }
    out
}

impl Languid {
    /// Open Bluesky on a tab, loading its first page.
    pub(crate) fn bluesky_open(&mut self, tab: Tab, cx: &mut Context<Self>) {
        self.bluesky.tab = tab;
        self.bluesky.feed = None;
        self.bluesky.reply = None;
        self.bluesky.said = None;
        self.bluesky_load(None, cx);
    }

    /// Load a page (`cursor`: the next one, under what's shown).
    pub(crate) fn bluesky_load(&mut self, cursor: Option<String>, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else { return };
        self.bluesky.seq += 1;
        let (seq, epoch, tab) = (self.bluesky.seq, self.session_epoch, self.bluesky.tab);
        self.bluesky.more = cursor.is_some();
        let paging = cursor.is_some();
        let task = cx.background_executor().spawn(async move {
            let v = client.bluesky_feed(tab.name(), cursor.as_deref())?;
            Ok::<Feed, anyhow::Error>(serde_json::from_value(v)?)
        });
        cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| {
                if this.session_epoch != epoch || this.bluesky.seq != seq {
                    return;
                }
                this.bluesky.more = false;
                match r {
                    Ok(f) => {
                        let more = paging && this.bluesky.feed.is_some();
                        let urls = picture_urls(&f);
                        match (&mut this.bluesky.feed, more) {
                            (Some(have), true) => have.extend(f),
                            _ => this.bluesky.feed = Some(f),
                        }
                        this.bluesky_pictures(urls, cx);
                    }
                    Err(e) => this.fail(e, cx),
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    /// Fetch the pictures not fetched yet, one after another, off the UI thread.
    fn bluesky_pictures(&mut self, urls: Vec<String>, cx: &mut Context<Self>) {
        let want: Vec<String> = urls.into_iter().filter(|u| !self.bluesky.pictures.contains_key(u)).collect::<std::collections::BTreeSet<_>>().into_iter().collect();
        if want.is_empty() {
            return;
        }
        for u in &want {
            self.bluesky.pictures.insert(u.clone(), None);
        }
        let epoch = self.session_epoch;
        cx.spawn(async move |this, cx| {
            for u in want {
                let url = u.clone();
                let got = cx.background_executor().spawn(async move { picture(&url) }).await;
                let alive = this.update(cx, |this, cx| {
                    if this.session_epoch != epoch {
                        return false;
                    }
                    if got.is_some() {
                        this.bluesky.pictures.insert(u, got);
                        cx.notify();
                    }
                    true
                });
                if !matches!(alive, Ok(true)) {
                    break;
                }
            }
        })
        .detach();
    }

    /// Send the post box, or the open reply box.
    pub(crate) fn bluesky_post(&mut self, reply: bool, cx: &mut Context<Self>) {
        let field = if reply { self.bluesky.reply_box.clone() } else { self.bluesky.composer.clone() };
        let text = field.read(cx).text();
        if self.bluesky.sending || text.trim().is_empty() || left(&text) < 0 {
            return;
        }
        let mut body = serde_json::json!({ "action": "post", "text": text });
        if reply {
            let Some((_, parent, root, _)) = self.bluesky.reply.clone() else { return };
            body["parent"] = serde_json::json!({ "uri": parent.uri, "cid": parent.cid });
            body["root"] = serde_json::json!({ "uri": root.uri, "cid": root.cid });
        }
        self.bluesky_act(body, Some(field), cx);
    }

    /// Like or unlike, repost or undo it: the service answers, then the page reloads what it shows.
    pub(crate) fn bluesky_toggle(&mut self, action: &str, uri: String, cid: String, cx: &mut Context<Self>) {
        let body = serde_json::json!({ "action": action, "uri": uri, "cid": cid });
        self.bluesky_act(body, None, cx);
    }

    fn bluesky_act(&mut self, body: serde_json::Value, clear: Option<Entity<TextInput>>, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else { return };
        let epoch = self.session_epoch;
        self.bluesky.sending = true;
        self.bluesky.said = None;
        cx.notify();
        let task = cx.background_executor().spawn(async move { client.bluesky_act(body) });
        cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| {
                if this.session_epoch != epoch {
                    return;
                }
                this.bluesky.sending = false;
                match r {
                    Ok(v) => {
                        if let Some(path) = v["reconnect"].as_str() {
                            this.bluesky.feed = Some(Feed { reconnect: Some(path.to_string()), ..Default::default() });
                        } else {
                            let error = v["error"].as_bool().unwrap_or(false);
                            if let Some(m) = v["message"].as_str() {
                                this.bluesky.said = Some((m.to_string(), error));
                            }
                            if !error {
                                if let Some(field) = &clear {
                                    field.update(cx, |f, cx| f.empty(cx));
                                    this.bluesky.reply = None;
                                }
                                // What's shown came from the cache the write just dropped: the first page again.
                                this.bluesky.seq += 1;
                                let keep = this.bluesky.said.clone();
                                this.bluesky_open(this.bluesky.tab, cx);
                                this.bluesky.said = keep;
                            }
                        }
                    }
                    Err(e) => this.fail(e, cx),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn bluesky_picture(&self, url: Option<&String>) -> Option<Arc<gpui::Image>> {
        url.and_then(|u| self.bluesky.pictures.get(u).cloned().flatten())
    }

    fn bluesky_avatar(&self, a: &Author, size: f32, t: Theme) -> gpui::Div {
        div()
            .size(px(size))
            .flex_none()
            .rounded_full()
            .overflow_hidden()
            .bg(t.tint2)
            .when_some(self.bluesky_picture(a.avatar.as_ref()), |d, i| d.child(gpui::img(i).size_full().object_fit(gpui::ObjectFit::Cover)))
    }

    /// The page: Following or Notifications, the post box over Following, Load more at the end.
    pub(crate) fn render_bluesky(&mut self, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let tab = self.bluesky.tab;
        let seg = |id: &'static str, label: &'static str, which: Tab| {
            let on = tab == which;
            div()
                .id(id)
                .occlude()
                .h_full()
                .px(px(S3))
                .flex()
                .items_center()
                .rounded_full()
                .text_size(px(T_SM))
                .cursor_pointer()
                .when(on, |d| d.bg(t.fg).text_color(t.bg))
                .when(!on, |d| d.text_color(t.muted).hover(move |s| s.bg(t.code).text_color(t.fg)))
                .child(label)
        };
        let tabs = div()
            .h(px(CONTROL))
            .p(px(3.))
            .flex()
            .gap(px(2.))
            .rounded_full()
            .border_1()
            .border_color(t.muted)
            .child(seg("bsky-following", "Following", Tab::Following).on_click(cx.listener(|this, _, _, cx| this.bluesky_open(Tab::Following, cx))))
            .child(seg("bsky-notifications", "Notifications", Tab::Notifications).on_click(cx.listener(|this, _, _, cx| this.bluesky_open(Tab::Notifications, cx))));
        let feed = self.bluesky.feed.clone();
        let reconnect = feed.as_ref().and_then(|f| f.reconnect.clone());
        let mut col = div().flex().flex_col();
        if let Some((text, error)) = &self.bluesky.said {
            col = col.child(div().pb(px(S3)).text_size(px(T_SM)).text_color(if *error { t.red } else { t.muted }).child(text.clone()));
        }
        match &feed {
            None => col = col.child(Self::loading_note(t)),
            Some(_) if reconnect.is_some() => {
                let path = reconnect.clone().unwrap_or_default();
                col = col.child(
                    div()
                        .pt(px(96.))
                        .flex()
                        .flex_col()
                        .items_center()
                        .gap(px(S3))
                        .child(div().size(px(56.)).rounded_full().bg(t.tint).flex().items_center().justify_center().child(svg().path("bluesky.svg").size(px(24.)).text_color(t.fg)))
                        .child(div().text_size(px(T_LG)).text_color(t.fg).child(format!("Reconnect {}", self.handle)))
                        .child(primary_id("bsky-reconnect".into(), "Reconnect", t).on_click(cx.listener(move |this, _, _, _| this.open_web(&path)))),
                );
            }
            Some(f) if f.error.is_some() && f.posts.is_empty() && f.notices.is_empty() => {
                col = col.child(div().text_size(px(T_SM)).text_color(t.red).child(f.error.clone().unwrap_or_default()));
            }
            Some(f) => {
                if tab == Tab::Following {
                    if self.bluesky.reply.is_none() {
                        col = col.child(self.bluesky_box(false, t, cx));
                    }
                    if f.posts.is_empty() {
                        col = col.child(div().py(px(S5)).border_t_1().border_color(t.hair).text_size(px(T_SM)).text_color(t.muted).child("No posts yet."));
                    }
                    let mut list = div().flex().flex_col().border_t_1().border_color(t.hair);
                    for (i, p) in f.posts.iter().enumerate() {
                        list = list.child(self.bluesky_row(i, p, t, cx));
                    }
                    col = col.child(list);
                } else {
                    if f.notices.is_empty() {
                        col = col.child(div().py(px(S5)).border_t_1().border_color(t.hair).text_size(px(T_SM)).text_color(t.muted).child("No notifications yet."));
                    }
                    let mut list = div().flex().flex_col().border_t_1().border_color(t.hair);
                    for (i, n) in f.notices.iter().enumerate() {
                        list = list.child(self.bluesky_notice(i, n, t, cx));
                    }
                    col = col.child(list);
                }
                if let Some(c) = f.cursor.clone() {
                    let more = if self.bluesky.more {
                        div().flex().justify_center().pt(px(S5)).child(Self::loading_note(t))
                    } else {
                        div().flex().justify_center().pt(px(S5)).child(crate::outline("bsky-more", "Load more", t).on_click(cx.listener(move |this, _, _, cx| this.bluesky_load(Some(c.clone()), cx))))
                    };
                    col = col.child(more);
                }
                if let Some(e) = &f.error {
                    col = col.child(div().pt(px(S3)).text_size(px(T_SM)).text_color(t.red).child(e.clone()));
                }
            }
        }
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .child(
                titlebar(div().id("bluesky-top"))
                    .h(px(64.))
                    .flex_none()
                    .px(px(S5))
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(display("Bluesky", D_SM).text_color(t.fg))
                    .when(reconnect.is_none(), |d| d.child(tabs)),
            )
            .child(
                div()
                    .id("bluesky")
                    .flex_1()
                    .overflow_y_scroll()
                    .child(div().w_full().flex().justify_center().px(px(S5)).child(div().w_full().max_w(px(640.)).py(px(S5)).child(col))),
            )
    }

    /// The post box, or (`reply`) the reply box under a post: the field, the count left, Cancel and the button.
    fn bluesky_box(&mut self, reply: bool, t: Theme, cx: &mut Context<Self>) -> gpui::Div {
        let field = if reply { self.bluesky.reply_box.clone() } else { self.bluesky.composer.clone() };
        let text = field.read(cx).text();
        let n = left(&text);
        let ready = !text.trim().is_empty() && n >= 0 && !self.bluesky.sending;
        let id: SharedString = if reply { "bsky-reply-send".into() } else { "bsky-post".into() };
        let label = if reply { "Reply" } else { "Post" };
        let send = primary_id(id, label, t).when(!ready, |d| d.cursor_default()).on_click(cx.listener(move |this, _, _, cx| this.bluesky_post(reply, cx)));
        div()
            .flex()
            .flex_col()
            .gap(px(S2))
            .pb(px(S4))
            .child(div().min_h(px(88.)).px(px(S4)).py(px(S3)).rounded(px(R_PANEL)).border_1().border_color(t.muted).text_size(px(T_MD)).child(field))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_end()
                    .gap(px(S3))
                    .child(div().text_size(px(T_XS)).text_color(if n < 0 { t.red } else { t.muted }).child(n.to_string()))
                    .when(reply, |d| d.child(quiet_id("bsky-reply-cancel".into(), "Cancel", t).on_click(cx.listener(|this, _, _, cx| {
                        this.bluesky.reply = None;
                        cx.notify();
                    }))))
                    .child(send),
            )
    }

    /// Reply, Repost and Like with their counts. `post`: (uri, cid, root) of the post they act on.
    fn bluesky_actions(&mut self, i: usize, p: &Post, t: Theme, cx: &mut Context<Self>) -> gpui::Div {
        let act = |id: String, icon: &'static str, n: u64, on: bool| {
            div()
                .id(SharedString::from(id))
                .h(px(28.))
                .px(px(S1))
                .flex()
                .items_center()
                .gap(px(S1))
                .rounded_full()
                .cursor_pointer()
                .text_size(px(T_XS))
                .text_color(if on { t.fg } else { t.muted })
                .hover(move |s| s.bg(t.tint2).text_color(t.fg))
                .child(svg().path(icon).size(px(16.)).text_color(if on { t.fg } else { t.muted }))
                .child(count(n))
        };
        let (uri, cid, root, handle) = (p.uri.clone(), p.cid.clone(), p.root.clone(), p.author.handle.clone());
        let reply = act(format!("bsky-reply-{i}"), "reply.svg", p.replies, false).on_click(cx.listener(move |this, _, window, cx| {
            this.bluesky.reply = Some((uri.clone(), Ref { uri: uri.clone(), cid: cid.clone() }, root.clone(), handle.clone()));
            let field = this.bluesky.reply_box.clone();
            field.update(cx, |f, _| f.set_placeholder(format!("Reply to {handle}")));
            window.focus(&field.focus_handle(cx), cx);
            cx.notify();
        }));
        let (uri, cid, mine) = (p.uri.clone(), p.cid.clone(), p.reposted.clone());
        let repost = act(format!("bsky-repost-{i}"), "repost.svg", p.reposts, mine.is_some()).on_click(cx.listener(move |this, _, _, cx| match &mine {
            Some(m) => this.bluesky_toggle("unrepost", m.clone(), String::new(), cx),
            None => this.bluesky_toggle("repost", uri.clone(), cid.clone(), cx),
        }));
        let (uri, cid, mine) = (p.uri.clone(), p.cid.clone(), p.liked.clone());
        let like = act(format!("bsky-like-{i}"), if mine.is_some() { "liked.svg" } else { "like.svg" }, p.likes, mine.is_some()).on_click(cx.listener(move |this, _, _, cx| match &mine {
            Some(m) => this.bluesky_toggle("unlike", m.clone(), String::new(), cx),
            None => this.bluesky_toggle("like", uri.clone(), cid.clone(), cx),
        }));
        div().flex().items_center().gap(px(S5)).ml(px(-4.)).child(reply).child(repost).child(like)
    }

    /// The name, the handle and the time, which opens the post on Bluesky.
    fn bluesky_byline(id: String, a: &Author, time: &str, url: Option<String>, t: Theme) -> gpui::Stateful<gpui::Div> {
        div()
            .id(SharedString::from(id))
            .flex()
            .items_baseline()
            .gap(px(S2))
            .min_w_0()
            .text_size(px(T_SM))
            .child(div().flex_none().font_weight(FontWeight::MEDIUM).text_color(t.fg).child(a.name.clone()))
            .child(div().min_w_0().truncate().text_color(t.muted).child(a.handle.clone()))
            .child(div().flex_none().text_color(t.muted).child(time.to_string()))
            .when_some(url, |d, u| d.cursor_pointer().on_click(move |_, _, _| { let _ = open::that_detached(&u); }))
    }

    fn bluesky_row(&mut self, i: usize, p: &Post, t: Theme, cx: &mut Context<Self>) -> gpui::Div {
        let mut body = div().flex_1().min_w_0().flex().flex_col().gap(px(S1));
        body = body.child(Self::bluesky_byline(format!("bsky-by-{i}"), &p.author, &p.time, p.url.clone(), t));
        if let Some(r) = &p.reply_to {
            body = body.child(div().text_size(px(T_XS)).text_color(t.muted).child(r.clone()));
        }
        if !p.text.is_empty() {
            body = body.child(div().text_size(px(T_MD)).text_color(t.fg).child(p.text.clone()));
        }
        if !p.images.is_empty() {
            let mut row = div().pt(px(S1)).flex().gap(px(S1));
            for im in p.images.iter().take(4) {
                row = row.child(
                    div()
                        .flex_1()
                        .h(px(if p.images.len() == 1 { 280. } else { 160. }))
                        .rounded(px(R_BLOCK))
                        .overflow_hidden()
                        .bg(t.tint2)
                        .when_some(self.bluesky_picture(Some(&im.thumb)), |d, i| d.child(gpui::img(i).size_full().object_fit(gpui::ObjectFit::Cover))),
                );
            }
            body = body.child(row);
        }
        if let Some(e) = &p.external {
            let url = e.url.clone();
            body = body.child(
                div()
                    .id(SharedString::from(format!("bsky-card-{i}")))
                    .mt(px(S1))
                    .p(px(S3))
                    .flex()
                    .gap(px(S3))
                    .rounded(px(R_BLOCK))
                    .border_1()
                    .border_color(t.line)
                    .cursor_pointer()
                    .hover(move |s| s.border_color(t.muted))
                    .when_some(self.bluesky_picture(e.thumb.as_ref()), |d, i| d.child(div().size(px(56.)).flex_none().rounded(px(8.)).overflow_hidden().child(gpui::img(i).size_full().object_fit(gpui::ObjectFit::Cover))))
                    .child(div().min_w_0().flex().flex_col().text_size(px(T_SM)).child(div().truncate().font_weight(FontWeight::MEDIUM).text_color(t.fg).child(e.title.clone())).child(div().truncate().text_color(t.muted).child(e.host.clone())))
                    .on_click(move |_, _, _| { let _ = open::that_detached(&url); }),
            );
        }
        if let Some(q) = &p.quote {
            let url = q.url.clone();
            body = body.child(
                div()
                    .id(SharedString::from(format!("bsky-quote-{i}")))
                    .mt(px(S1))
                    .p(px(S3))
                    .flex()
                    .flex_col()
                    .gap(px(S1))
                    .rounded(px(R_BLOCK))
                    .border_1()
                    .border_color(t.line)
                    .text_size(px(T_SM))
                    .child(div().flex().gap(px(S2)).child(div().font_weight(FontWeight::MEDIUM).text_color(t.fg).child(q.name.clone())).child(div().text_color(t.muted).child(q.handle.clone())))
                    .when(!q.text.is_empty(), |d| d.child(div().text_color(t.fg).child(q.text.clone())))
                    .when_some(url, |d, u| d.cursor_pointer().hover(move |s| s.border_color(t.muted)).on_click(move |_, _, _| { let _ = open::that_detached(&u); })),
            );
        }
        body = body.child(div().pt(px(S1)).child(self.bluesky_actions(i, p, t, cx)));
        if self.bluesky.reply.as_ref().is_some_and(|r| r.0 == p.uri) {
            body = body.child(div().pt(px(S3)).child(self.bluesky_box(true, t, cx)));
        }
        div()
            .flex()
            .flex_col()
            .py(px(S3))
            .px(px(S2))
            .border_b_1()
            .border_color(t.hair)
            .when_some(p.context.clone(), |d, c| {
                d.child(div().pl(px(48.)).pb(px(S1)).flex().items_center().gap(px(S1)).text_size(px(T_XS)).text_color(t.muted).child(svg().path("repost.svg").size(px(14.)).text_color(t.muted)).child(c))
            })
            .child(div().flex().gap(px(S3)).child(self.bluesky_avatar(&p.author, 36., t)).child(body))
    }

    fn bluesky_notice(&mut self, i: usize, n: &Notice, t: Theme, cx: &mut Context<Self>) -> gpui::Div {
        let icon = match n.reason.as_str() {
            "like" => "liked.svg",
            "repost" => "repost.svg",
            "follow" => "follow.svg",
            "reply" => "reply.svg",
            "mention" => "mention.svg",
            "quote" => "quote.svg",
            _ => "bluesky.svg",
        };
        let url = n.url.clone();
        let who = div()
            .id(SharedString::from(format!("bsky-n-{i}")))
            .flex()
            .items_center()
            .gap(px(S2))
            .min_w_0()
            .text_size(px(T_SM))
            .child(self.bluesky_avatar(&n.author, 24., t))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .text_color(if n.read { t.muted } else { t.fg })
                    .child(format!("{} {}", n.author.name, n.words).trim().to_string()),
            )
            .when(!n.read, |d| d.child(div().size(px(6.)).flex_none().rounded_full().bg(t.fg)))
            .child(div().flex_none().text_color(t.muted).child(n.time.clone()))
            .when_some(url, |d, u| d.cursor_pointer().on_click(move |_, _, _| { let _ = open::that_detached(&u); }));
        let mut body = div().flex_1().min_w_0().flex().flex_col().gap(px(S1)).child(who);
        if let Some(s) = &n.subject {
            body = body.child(div().truncate().text_size(px(T_SM)).text_color(t.muted).child(s.clone()));
        }
        if let Some(p) = &n.post {
            if !p.text.is_empty() {
                body = body.child(div().text_size(px(T_MD)).text_color(t.fg).child(p.text.clone()));
            }
            let (uri, cid, root, handle) = (p.uri.clone(), p.cid.clone(), p.root.clone(), n.author.handle.clone());
            let open = self.bluesky.reply.as_ref().is_some_and(|r| r.0 == p.uri);
            body = body.child(
                div().pt(px(S1)).ml(px(-4.)).child(
                    div()
                        .id(SharedString::from(format!("bsky-nreply-{i}")))
                        .size(px(28.))
                        .flex()
                        .items_center()
                        .justify_center()
                        .rounded_full()
                        .cursor_pointer()
                        .hover(move |s| s.bg(t.tint2))
                        .child(svg().path("reply.svg").size(px(16.)).text_color(t.muted))
                        .on_click(cx.listener(move |this, _, window, cx| {
                            this.bluesky.reply = Some((uri.clone(), Ref { uri: uri.clone(), cid: cid.clone() }, root.clone(), handle.clone()));
                            let field = this.bluesky.reply_box.clone();
                            field.update(cx, |f, _| f.set_placeholder(format!("Reply to {handle}")));
                            window.focus(&field.focus_handle(cx), cx);
                            cx.notify();
                        })),
                ),
            );
            if open {
                body = body.child(div().pt(px(S3)).child(self.bluesky_box(true, t, cx)));
            }
        }
        div()
            .flex()
            .gap(px(S3))
            .py(px(S3))
            .px(px(S2))
            .border_b_1()
            .border_color(t.hair)
            .child(div().size(px(24.)).flex_none().flex().items_center().justify_center().child(svg().path(icon).size(px(18.)).text_color(t.fg)))
            .child(body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_read_like_bluesky() {
        assert_eq!(count(0), "");
        assert_eq!(count(48), "48");
        assert_eq!(count(1234), "1.2k");
        assert_eq!(count(2000), "2k");
        assert_eq!(count(12_400), "12k");
    }

    #[test]
    fn graphemes_left_count_emoji_once() {
        assert_eq!(left(""), 300);
        assert_eq!(left("héllo"), 295);
        assert_eq!(left("👍🏽"), 299);
        assert_eq!(left(&"x".repeat(301)), -1);
    }

    #[test]
    fn feeds_parse_as_the_service_sends_them() {
        let v = serde_json::json!({
            "posts": [{ "uri": "at://did:plc:b/app.bsky.feed.post/1", "cid": "bafy1", "root": { "uri": "at://did:plc:b/app.bsky.feed.post/1", "cid": "bafy1" },
                "author": { "did": "did:plc:b", "handle": "bob.test", "name": "Bob" }, "text": "hi", "time": "1h", "replies": 2, "likes": 1234,
                "liked": "at://did:plc:me/app.bsky.feed.like/x", "context": "Reposted by Carol", "replyTo": "Reply to dan.test",
                "images": [{ "thumb": "https://cdn.bsky.app/a", "alt": "" }], "external": { "url": "https://x.example", "title": "X", "host": "x.example" } }],
            "cursor": "c2"
        });
        let f: Feed = serde_json::from_value(v).unwrap();
        assert_eq!(f.posts[0].reply_to.as_deref(), Some("Reply to dan.test"));
        assert_eq!(f.posts[0].likes, 1234);
        assert_eq!(f.cursor.as_deref(), Some("c2"));
        let r: Feed = serde_json::from_value(serde_json::json!({ "reconnect": "/bluesky" })).unwrap();
        assert_eq!(r.reconnect.as_deref(), Some("/bluesky"));
        let n: Feed = serde_json::from_value(serde_json::json!({ "notices": [{ "uri": "at://x/y/z", "reason": "follow", "author": { "did": "did:plc:c", "handle": "c.test", "name": "C" }, "words": "followed you", "time": "2h", "read": false }] })).unwrap();
        assert_eq!(n.notices[0].words, "followed you");
    }

    #[test]
    fn pictures_come_only_from_bluesky_cdn() {
        assert!(picture("https://evil.example/x.jpg").is_none());
    }

    #[test]
    fn a_next_page_goes_under_the_first() {
        let mut a = Feed { posts: vec![], cursor: Some("1".into()), ..Default::default() };
        a.extend(Feed { cursor: None, ..Default::default() });
        assert!(a.cursor.is_none());
    }
}
