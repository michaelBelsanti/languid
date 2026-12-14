//! Pending messages live in the scrolling conversation, never in the composer.
use super::*;

pub(super) fn bubble(id: String, text: &str, pics: usize, t: Theme, copier: &markdown::Copier) -> gpui::Div {
    div().flex().justify_end().child(
        div().max_w(relative_85()).px(px(S4)).py(px(S3)).bg(t.tint)
            .rounded_tl(px(14.)).rounded_tr(px(14.)).rounded_bl(px(14.)).rounded_br(px(4.))
            .text_color(t.fg).flex().flex_col().gap(px(S1))
            .when(pics > 0, |d| d.child(
                div().flex().items_center().gap(px(S1)).text_size(px(T_XS)).text_color(t.muted)
                    .child(svg().path("image.svg").size(px(14.)).text_color(t.muted))
                    .child(if pics == 1 { "1 image".to_string() } else { format!("{pics} images") }),
            ))
            .when(!text.trim().is_empty(), |d| d.child(markdown::selectable(id, text, t, copier))),
    )
}

impl Languid {
    pub(super) fn pending_rows(&self, thread_key: &str, t: Theme, copier: &markdown::Copier, cx: &mut Context<Self>) -> Vec<gpui::AnyElement> {
        let Some(key) = self.address() else { return vec![] };
        let Some(q) = self.workspace.outbox.get(&key) else { return vec![] };
        let mut rows = vec![];
        for (n, message) in std::iter::once(&q.head).chain(&q.waiting).enumerate() {
            let token = format!("{thread_key}.send.{}", message.id);
            let draft = &message.draft;
            let mut row = div().w_full().max_w(px(640.)).min_w_0().flex_none().flex().flex_col().gap(px(S1))
                .child(bubble(token.clone(), &draft.text, draft.images.len(), t, copier));
            let mut meta = div().flex().items_center().justify_end().gap(px(S2)).text_size(px(T_XS)).text_color(t.muted);
            if n != 0 {
                let (key, id) = (key.clone(), message.id.clone());
                let label = if q.failure.is_some() { "Waiting for retry" } else { "Queued" };
                meta = meta.child(label).child(quiet_id(format!("cancel-{id}").into(), "Cancel", t)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.workspace.cancel(&key, &id);
                        cx.notify();
                    })));
            } else if let Some(error) = &q.failure {
                row = row.child(div().flex().justify_end().child(
                    div().max_w(relative_85()).text_size(px(T_SM)).text_color(t.red).child(error.clone())
                ));
                if q.waiting.is_empty() && self.can_restore(cx) {
                    let (key, id) = (key.clone(), message.id.clone());
                    meta = meta.child(quiet_id("edit-failed".into(), "Edit", t).on_click(cx.listener(move |this, _, window, cx| {
                        if this.workspace.bound.as_ref() != Some(&key) || !this.can_restore(cx) { return; }
                        let Some(draft) = this.workspace.edit_failed(&key, &id) else { return };
                        this.composer.update(cx, |c, cx| c.set_text(&draft.text, window, cx));
                        this.attachments = draft.images;
                        window.focus(&this.composer.focus_handle(cx), cx);
                        cx.notify();
                    })));
                }
                let (key, id) = (key.clone(), message.id.clone());
                meta = meta.child(outline("retry", "Retry", t).on_click(cx.listener(move |this, _, _, cx| {
                    if let Some(delivery) = this.workspace.retry(&key, &id) {
                        this.deliver(key.clone(), delivery, cx);
                        cx.notify();
                    }
                })));
            } else {
                meta = meta.child("Sending…");
            }
            rows.push(arrive(token, true, 120, row.child(meta)));
        }
        rows
    }

    fn can_restore(&self, cx: &App) -> bool {
        !self.voice.active() && self.composer.read(cx).text().is_empty() && self.attachments.is_empty()
    }

    // Before a first receipt there's no server thread to click. New thread
    // must still offer a way back, including in split panes with no sidebar.
    pub(super) fn local_threads(&self, t: Theme, cx: &mut Context<Self>) -> Vec<gpui::Div> {
        let mut pending = vec![];
        for (key, q) in &self.workspace.outbox {
            if key.0 == self.agent.as_deref().unwrap_or_default() && let Target::New(local) = key.1 {
                pending.push((local, &q.head.draft, q.status()));
            }
        }
        for (key, draft) in &self.workspace.drafts {
            if key.0 == self.agent.as_deref().unwrap_or_default() && let Target::New(local) = key.1
                && local != 0 && !self.workspace.outbox.contains_key(key) {
                pending.push((local, draft, "Draft".into()));
            }
        }
        pending.sort_by_key(|(local, ..)| std::cmp::Reverse(*local));
        pending.into_iter().map(|(local, draft, status)| {
            let title = if draft.text.trim().is_empty() { "Image".into() } else { first_line(&draft.text) };
            div().w_full().max_w(px(640.)).flex_none().child(
                div().id(SharedString::from(format!("pending-{local}"))).flex().items_center().gap(px(S2))
                    .h(px(CONTROL)).px(px(S3)).rounded_full().text_size(px(T_SM)).cursor_pointer().hover(move |s| s.bg(t.tint))
                    .child(div().flex_1().min_w_0().overflow_hidden().whitespace_nowrap().text_ellipsis().child(title))
                    .child(div().flex_none().text_color(t.muted).child(status))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let Some(agent) = this.agent.clone() else { return };
                        let key = Address(agent, Target::New(local));
                        if this.workspace.outbox.contains_key(&key) || this.workspace.drafts.contains_key(&key) {
                            this.open_local(local, cx);
                        }
                    })),
            )
        }).collect()
    }
}
