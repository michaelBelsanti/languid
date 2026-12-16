//! A second chat uses the same renderer and controller, but shares the main
//! pane's sign-in and Inbox. Only the main pane runs the account-wide timer.
use super::*;

pub(super) fn show_sidebar(width: gpui::Pixels, split: bool) -> bool {
    width >= px(if split { 1220. } else { 760. })
}

impl Languid {
    pub(super) fn show_threads(&mut self, toggle: bool, window: &mut Window, cx: &mut Context<Self>) {
        let was_open = self.threads_open && self.view == View::Chat;
        self.view = View::Chat;
        let width = workspace_width(window.viewport_size().width, self.rail_labels);
        if self.owner.is_some() || !show_sidebar(width, self.split_open) {
            self.open_palette(&Palette, window, cx);
        } else {
            self.threads_open = !toggle || !was_open;
        }
        cx.notify();
    }

    pub(super) fn focus_peer(&mut self, _: &FocusPeer, window: &mut Window, cx: &mut Context<Self>) {
        if self.view != View::Chat || (self.owner.is_none() && !self.split_open) { return; }
        let Some(peer) = self.peer().and_then(|weak| weak.upgrade()) else { return };
        self.clear_palette();
        self.rex.expanded = false;
        let pane = peer.read(cx);
        let field = pane.palette.as_ref().unwrap_or(&pane.composer);
        window.focus(&field.focus_handle(cx), cx);
        cx.notify();
    }

    pub(super) fn toggle_split(&mut self, _: &ToggleSplit, window: &mut Window, cx: &mut Context<Self>) {
        self.rex.expanded = false;
        if let Some(owner) = &self.owner {
            self.voice = voice::Voice::Idle;
            let _ = owner.update(cx, |this, cx| this.hide_split(window, cx));
            return;
        }
        if self.client.is_none() || self.agent.is_none() { return; }
        self.view = View::Chat;
        self.clear_palette();
        if self.split_open {
            if let Some(side) = &self.side { side.update(cx, |pane, _| { pane.voice = voice::Voice::Idle; pane.rex.expanded = false; }); }
            return self.hide_split(window, cx);
        }
        if self.side.is_none() {
            let parent = cx.weak_entity();
            self.side = Some(cx.new(|cx| {
                let mut pane = Self::blank(window, cx);
                pane.owner = Some(parent);
                pane.desktop = self.desktop.clone();
                pane.verified = self.verified;
                pane.client = self.client.clone();
                pane.service = self.service.clone();
                pane.session_epoch = self.session_epoch;
                pane.agents = self.agents.clone();
                pane.agent_handles = self.agent_handles.clone();
                pane.agent_labels = self.agent_labels.clone();
                pane.agent = self.agent.clone();
                pane.threads = self.threads.clone();
                pane.threads_open = false;
                pane.modes = self.modes.clone();
                pane.picker = self.picker.clone();
                if let Some(other) = pane.threads.iter().find(|t| Some(&t.rkey) != self.thread.as_ref()) {
                    pane.open_thread(other.rkey.clone(), cx);
                }
                pane
            }));
        } else if let Some(side) = &self.side {
            side.update(cx, |pane, cx| {
                pane.load_threads(false, cx);
                pane.reload_items(cx);
                pane.load_picker(cx);
                pane.modes = self.modes.clone();
                cx.notify();
            });
        }
        self.split_open = true;
        self.sync_inbox(cx);
        if let Some(side) = &self.side { window.focus(&side.read(cx).composer.focus_handle(cx), cx); }
        cx.notify();
    }

    fn hide_split(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.split_open = false;
        window.focus(&self.composer.focus_handle(cx), cx);
        cx.notify();
    }

    pub(super) fn sync_inbox(&self, cx: &mut Context<Self>) {
        if let Some(side) = &self.side {
            side.update(cx, |pane, cx| {
                pane.approvals = self.approvals.clone();
                pane.answering = self.answering.clone();
                pane.answer_errors = self.answer_errors.clone();
                pane.agent_states = self.agent_states.clone();
                cx.notify();
            });
        }
    }

    pub(super) fn peer(&self) -> Option<gpui::WeakEntity<Self>> {
        self.owner.clone().or_else(|| self.side.as_ref().map(|s| s.downgrade()))
    }

    pub(super) fn split_control(&self, t: Theme, cx: &mut Context<Self>) -> impl IntoElement {
        let label = if self.owner.is_some() { "Threads" } else if self.split_open { "Hide split" } else { "Split" };
        quiet_id("split".into(), label, t).occlude().on_click(cx.listener(|this, _, window, cx| {
            if this.owner.is_some() { this.open_palette(&Palette, window, cx); }
            else { this.toggle_split(&ToggleSplit, window, cx); }
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn narrow_panes_keep_the_reading_column() {
        assert!(!show_sidebar(px(700.), false));
        assert!(show_sidebar(px(1100.), false));
        assert!(!show_sidebar(px(1100.), true));
        assert!(show_sidebar(px(1300.), true));
        assert!(show_sidebar(workspace_width(px(800.), false), false));
        assert!(!show_sidebar(workspace_width(px(800.), true), false));
        assert!(!show_sidebar(workspace_width(px(1300.), true), true));
        assert!(show_sidebar(workspace_width(px(1400.), true), true));
        assert!(workspace_width(px(1000.), true) < px(920.));
        assert!(labels_fit(px(580.)));
        assert_eq!(workspace_width(px(500.), true), px(500.));
    }
}
