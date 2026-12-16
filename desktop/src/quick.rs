//! Quick Ask keeps its own composer per agent. Closing the panel drops only the
//! native window: a retry (even after Escape during a send) keeps the same ID.
use super::{Languid, api, display, input::{self, TextInput}, primary, theme::*};
use crate::zoom::px;
use gpui::{
    AnyWindowHandle, App, Context, Entity, Focusable, Global, KeyBinding, Task, WeakEntity, Window,
    WindowBounds, WindowControlArea, WindowKind, WindowOptions, div, prelude::*, size, svg,
};
use std::collections::HashMap;

#[derive(Clone, Eq, PartialEq, Hash)]
struct Target {
    owner: WeakEntity<Languid>,
    epoch: u64,
    agent: String,
}

#[derive(Default)]
struct Panels(HashMap<Target, Entity<QuickAsk>>);
impl Global for Panels {}

gpui::actions!(quick_ask, [Dismiss]);

pub(super) fn open(owner: Entity<Languid>, cx: &mut App) {
    let workspace = owner.read(cx);
    if workspace.parked { return; }
    let (Some(_), Some(agent)) = (&workspace.client, &workspace.agent) else {
        cx.activate(true);
        return;
    };
    let target = Target { owner: owner.downgrade(), epoch: workspace.session_epoch, agent: agent.clone() };
    let label = workspace.label(agent);
    if !cx.has_global::<Panels>() {
        cx.set_global(Panels::default());
        cx.bind_keys([
            KeyBinding::new("escape", Dismiss, Some("QuickAsk")),
            KeyBinding::new(crate::primary_key!("w"), Dismiss, Some("QuickAsk")),
        ]);
    }
    let panel = match cx.global::<Panels>().0.get(&target).cloned() {
        Some(panel) => panel,
        None => {
            let panel = cx.new(|cx| QuickAsk::new(target.clone(), &owner, cx));
            cx.global_mut::<Panels>().0.insert(target, panel.clone());
            panel
        }
    };
    panel.update(cx, |this, cx| this.show(label, cx));
}

#[derive(Default)]
enum Delivery {
    #[default]
    Ready,
    Sending,
    Failed { text: String, id: String, reason: &'static str },
}

impl Delivery {
    fn begin(&mut self, text: &str) -> Option<String> {
        if text.trim().is_empty() || matches!(self, Self::Sending) {
            return None;
        }
        let id = match std::mem::replace(self, Self::Sending) {
            Self::Failed { text: previous, id, .. } if previous == text => id,
            _ => uuid::Uuid::new_v4().to_string(),
        };
        Some(id)
    }

    // An edit made while the request was in flight belongs to the next ask.
    fn finish(&mut self, text: String, id: String, error: Option<&'static str>, current: &str) -> bool {
        if let Some(reason) = error {
            *self = Self::Failed { text, id, reason };
            false
        } else {
            *self = Self::Ready;
            text == current
        }
    }
}

struct QuickAsk {
    target: Target,
    label: String,
    input: Entity<TextInput>,
    delivery: Delivery,
    opening: Option<Task<()>>,
    window: Option<AnyWindowHandle>,
}

impl QuickAsk {
    fn new(target: Target, owner: &Entity<Languid>, cx: &mut Context<Self>) -> Self {
        let input = cx.new(|cx| TextInput::new("Message", cx));
        cx.subscribe(&input, |this, _, _: &input::Submitted, cx| this.send(cx)).detach();
        cx.subscribe(&input, |_, _, _: &input::Changed, cx| cx.notify()).detach();
        cx.observe_global::<Theme>(|_, cx| cx.notify()).detach();
        cx.observe(owner, |this, owner, cx| {
            let workspace = owner.read(cx);
            if workspace.session_epoch != this.target.epoch || workspace.client.is_none() {
                this.discard(cx);
            } else if workspace.parked || workspace.agent.as_ref() != Some(&this.target.agent) {
                this.dismiss(cx);
            }
        }).detach();
        Self { target, label: String::new(), input, delivery: Delivery::Ready, opening: None, window: None }
    }

    fn dismiss(&mut self, cx: &mut App) {
        self.opening = None;
        if let Some(handle) = self.window.take() {
            let _ = handle.update(cx, |_, window, _| window.remove_window());
        }
    }

    fn discard(&mut self, cx: &mut App) {
        self.dismiss(cx);
        cx.global_mut::<Panels>().0.remove(&self.target);
    }

    fn show(&mut self, label: String, cx: &mut Context<Self>) {
        self.label = label;
        let focus = self.input.focus_handle(cx);
        // GPUI's macOS PopUp is a nonactivating NSPanel that can join the
        // current Space without bringing the main workspace to the front.
        if !cfg!(target_os = "macos") && !cfg!(feature = "mock-smoke") {
            cx.activate(true);
        }
        if let Some(handle) = self.window
            && handle.update(cx, |_, window, cx| {
                window.activate_window();
                window.focus(&focus, cx);
            }).is_ok()
        {
            cx.notify();
            return;
        }
        if self.opening.as_ref().is_some_and(|t| !t.is_ready()) {
            return;
        }
        let display_id = cx.active_display().map(|d| d.id());
        let options = WindowOptions {
            focus: !cfg!(feature = "mock-smoke"),
            show: !cfg!(feature = "mock-smoke"),
            kind: if cfg!(target_os = "macos") { WindowKind::PopUp } else { WindowKind::Floating },
            window_bounds: Some(WindowBounds::centered(display_id, size(gpui::px(560.), gpui::px(118.)), cx)),
            display_id,
            titlebar: None,
            is_resizable: false,
            is_minimizable: false,
            app_id: Some("ai.languid.desktop".into()),
            ..Default::default()
        };
        let panel = cx.entity();
        let opening = cx.open_window(options, move |window, cx| {
            window.set_window_title("Languid · Quick Ask");
            window.focus(&focus, cx);
            panel.update(cx, |this, cx| {
                this.window = Some(window.window_handle());
                cx.observe_window_activation(window, |_, window, _| {
                    if !window.is_window_active() {
                        window.remove_window();
                    }
                }).detach();
            });
            panel
        });
        self.opening = Some(cx.spawn(async move |_, _| {
            if let Err(e) = opening.await {
                eprintln!("languid-desktop: couldn't open Quick Ask: {e}");
            }
        }));
    }

    fn send(&mut self, cx: &mut Context<Self>) {
        let Some(owner) = self.target.owner.upgrade() else { return };
        let workspace = owner.read(cx);
        if workspace.parked || workspace.session_epoch != self.target.epoch || workspace.agent.as_ref() != Some(&self.target.agent) {
            return;
        }
        let Some(client) = workspace.client.clone() else { return };
        let text = self.input.read(cx).text();
        let Some(message_id) = self.delivery.begin(&text) else { return };
        cx.notify();
        let agent = self.target.agent.clone();
        let sent = cx.background_executor().spawn(async move {
            let result = client.send(&agent, None, &text, &[], &message_id);
            (text, message_id, result)
        });
        cx.spawn(async move |this, cx| {
            let (text, id, result) = sent.await;
            let _ = this.update(cx, |this, cx| {
                let Some(owner) = this.target.owner.upgrade() else { return };
                let workspace = owner.read(cx);
                if workspace.session_epoch != this.target.epoch || workspace.client.is_none() {
                    return this.discard(cx);
                }
                let error = match result {
                    Ok(_) => {
                        if workspace.agent.as_ref() == Some(&this.target.agent) {
                            owner.update(cx, |owner, cx| owner.load_threads(false, cx));
                        }
                        None
                    }
                    Err(e) if api::is_offline(&e) => Some("Can’t reach Languid. Check your connection."),
                    Err(e) if api::is_unauthorized(&e) => Some("Sign in to Languid again."),
                    Err(_) => Some("Languid couldn’t confirm your message. Try again."),
                };
                if this.delivery.finish(text, id, error, &this.input.read(cx).text()) {
                    this.discard(cx);
                }
                cx.notify();
            });
        }).detach();
    }
}

impl Render for QuickAsk {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        window.set_rem_size(crate::zoom::rem());
        let t = theme(cx);
        let text = self.input.read(cx).text();
        let (action, error) = match &self.delivery {
            Delivery::Sending => ("Sending…", None),
            Delivery::Failed { text: sent, reason, .. } if *sent == text => ("Retry", Some(*reason)),
            _ => ("Send", None),
        };
        let enabled = !text.trim().is_empty() && !matches!(self.delivery, Delivery::Sending);
        let header = div().flex().items_center().gap(px(S2))
            .child(div().id("quick-drag").window_control_area(WindowControlArea::Drag)
                .h(px(CONTROL)).flex_1().min_w_0().flex().items_center().gap(px(S2))
                .child(display(self.label.clone(), D_SM).min_w_0().truncate())
                .child(div().flex_none().text_color(t.faint).child("/"))
                .child(div().flex_none().text_size(px(T_SM)).text_color(t.muted).child("New thread")))
            .child(div().id("quick-close").h(px(CONTROL)).flex_none().px(px(S2)).rounded_full()
                .flex().items_center().gap(px(S2)).text_size(px(T_XS)).text_color(t.muted)
                .cursor_pointer().hover(move |s| s.bg(t.tint).text_color(t.fg))
                .child("Esc").child(svg().path("x.svg").size(px(16.)))
                .on_click(|_, window, _| window.remove_window()));
        let field = div().w_full().flex().items_end().gap(px(S2)).p(px(S1)).pl(px(S4))
            .border_1().border_color(t.fg).rounded(px(R_PANEL))
            .child(div().flex_1().min_w_0().py(px(5.)).line_height(px(22.)).child(self.input.clone()))
            .when(!text.trim().is_empty(), |d| d.child(primary("quick-send", action, t).flex_none()
                .when(!enabled, |d| d.opacity(0.4).cursor_default())
                .when(enabled, |d| d.on_click(cx.listener(|this, _, _, cx| this.send(cx))))));
        // Follow TextInput's native wrapping (through five lines) and any error.
        div().size_full().bg(t.bg).font_family(SANS).text_size(px(T_MD)).text_color(t.fg)
            .key_context("QuickAsk").on_action(|_: &Dismiss, window, _| window.remove_window())
            .on_children_prepainted(|children, window, cx| {
                if let [body] = children.as_slice() {
                    let mut size = window.viewport_size();
                    if size.height != body.size.height.ceil() {
                        size.height = body.size.height.ceil();
                        window.defer(cx, move |window, _| window.resize(size));
                    }
                }
            })
            .child(div().w_full().flex_none().flex().flex_col().p(px(S4)).gap(px(S3))
                .child(header).child(field)
                .when_some(error, |d, reason| d.child(div().flex().items_center().gap(px(S2))
                    .text_color(t.red).text_size(px(T_SM))
                    .child(svg().path("x.svg").size(px(16.)).text_color(t.red)).child(reason))))
    }
}

#[cfg(feature = "mock-smoke")]
pub(super) fn smoke_send(cx: &mut App) -> bool {
    let panel = cx.global::<Panels>().0.values().next().unwrap().clone();
    let Some(handle) = panel.read(cx).window else { return false };
    handle.update(cx, |_, window, cx| {
        window.draw(cx).clear(cx);
        panel.update(cx, |this, cx| {
            this.input.update(cx, |input, cx| input.set_text("separate question", window, cx));
            this.send(cx);
        });
    }).unwrap();
    true
}

#[cfg(test)]
mod tests {
    use super::Delivery;

    #[test]
    fn only_retry_the_exact_message_and_never_send_twice_in_flight() {
        let mut d = Delivery::default();
        assert!(d.begin("  \n").is_none());
        let id = d.begin("ask").unwrap();
        assert!(d.begin("ask").is_none());
        assert!(d.begin("changed").is_none());
        assert!(!d.finish("ask".into(), id.clone(), Some("offline"), "ask"));
        assert_eq!(d.begin("ask").unwrap(), id);
        assert!(!d.finish("ask".into(), id.clone(), Some("offline"), "ask"));
        assert_ne!(d.begin("changed").unwrap(), id);
    }

    #[test]
    fn acknowledgment_only_closes_an_unchanged_draft() {
        let mut d = Delivery::default();
        let id = d.begin("first").unwrap();
        assert!(!d.finish("first".into(), id, None, "new text"));
        let id = d.begin("new text").unwrap();
        assert!(d.finish("new text".into(), id, None, "new text"));
    }
}
