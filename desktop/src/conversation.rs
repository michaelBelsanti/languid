//! Navigation is local. The service owns the history, delivery and active run.
use super::*;

impl Languid {
    pub(super) fn address(&self) -> Option<Address> {
        self.agent.clone().map(|a| Address(a, self.thread.clone()))
    }

    fn destination(&self) -> Option<Address> {
        match self.view {
            View::Home => self.agent.clone().map(|a| Address(a, None)),
            View::Chat => self.address(),
            _ => None,
        }
    }

    pub(super) fn bind_draft(&mut self, window: &Window, cx: &mut Context<Self>) {
        let next = self.destination();
        if self.workspace.bound == next { return; }
        self.voice = voice::Voice::Idle;
        let old = Draft { text: self.composer.read(cx).text(), images: std::mem::take(&mut self.attachments) };
        let draft = self.workspace.switch(next, old);
        self.attachments = draft.images;
        self.composer.update(cx, |c, cx| c.set_text(&draft.text, window, cx));
    }

    pub(super) fn reset_chat(&mut self) {
        if let Some(key @ Address(_, Some(_))) = self.address() {
            self.workspace.positions.insert(key, self.scroll.clone());
        }
        self.scroll = ScrollHandle::new();
        self.find = None;
        self.history_seq += 1;
        self.fresh_gen += 1;
        self.fresh_from = 0;
        self.thread = None;
        self.turns.clear();
        self.live = None;
        self.reconnecting = false;
        self.slow = None;
        self.poller = None;
        self.loading = false;
        self.error = None;
        self.menu = None;
        self.voice = voice::Voice::Idle;
        self.opened_steps.clear();
        self.opened_output.clear();
        self.opened.clear();
    }

    pub(super) fn open_thread(&mut self, rkey: String, cx: &mut Context<Self>) {
        self.open_at(rkey, false, cx);
    }

    pub(super) fn open_at(&mut self, rkey: String, seeking: bool, cx: &mut Context<Self>) {
        let Some(agent) = self.agent.clone() else { return };
        if self.thread.as_ref() != Some(&rkey) {
            self.reset_chat();
            self.thread = Some(rkey.clone());
            self.workspace.last.insert(agent.clone(), rkey.clone());
            let key = Address(agent.clone(), Some(rkey.clone()));
            if let Some(position) = self.workspace.positions.remove(&key) { self.scroll = position; }
            if let Some(cached) = self.turn_cache.get(&(agent, rkey)) {
                self.turns = cached.clone();
                self.fresh_from = self.turns.len();
            } else {
                self.loading = true;
            }
            if !seeking && following(&self.scroll) { self.scroll.scroll_to_bottom(); }
        }
        self.read_history(true, cx);
        cx.notify();
    }

    pub(super) fn new_thread(&mut self, _: &NewThread, window: &mut Window, cx: &mut Context<Self>) {
        if self.client.is_none() { return; }
        self.clear_palette();
        self.view = View::Chat;
        self.reset_chat();
        self.bind_draft(window, cx);
        window.focus(&self.composer.focus_handle(cx), cx);
        cx.notify();
    }

    pub(super) fn reload_items(&mut self, cx: &mut Context<Self>) { self.read_history(false, cx); }

    fn read_history(&mut self, opening: bool, cx: &mut Context<Self>) {
        let (Some(client), Some(agent), Some(thread)) = (self.client.clone(), self.agent.clone(), self.thread.clone()) else { return };
        self.history_seq += 1;
        let seq = self.history_seq;
        let key = (agent.clone(), thread.clone());
        let task = cx.background_executor().spawn(async move { client.turns(&agent, &thread) });
        cx.spawn(async move |this, cx| {
            let r = task.await;
            let _ = this.update(cx, |this, cx| {
                // A → B → A must not let the first read replace the third.
                if this.history_seq != seq { return; }
                let first = opening || this.loading;
                this.loading = false;
                if !r.as_ref().is_err_and(api::is_offline) { this.reconnecting = false; }
                let h = match r { Ok(h) => h, Err(e) => return this.fail(e, cx) };
                this.offline = false;
                this.turn_cache.insert(key, h.items.clone());
                this.turns = h.items;
                this.slow = h.waiting;
                if first { this.fresh_from = this.turns.len(); }
                this.refresh_find(false, cx);
                if this.find.is_none() && following(&this.scroll) { this.scroll.scroll_to_bottom(); }
                if let Some(run) = h.run.filter(|r| !r.is_empty()) {
                    this.follow(run, 0, cx);
                }
                cx.notify();
            });
        }).detach();
    }

    pub(super) fn send(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.voice.active() { return; }
        let Some(key) = self.destination() else { return };
        if self.client.is_none() || self.workspace.bound.as_ref() != Some(&key) || self.workspace.outbox.contains_key(&key) { return; }
        let text = self.composer.read(cx).text();
        if text.trim().is_empty() && self.attachments.is_empty() { return; }
        if self.view == View::Home { self.new_thread(&NewThread, window, cx); }
        let draft = Draft { text, images: std::mem::take(&mut self.attachments) };
        let Some(delivery) = self.workspace.submit(key.clone(), draft) else { return };
        self.find = None;
        self.composer.update(cx, |c, cx| c.clear(window, cx));
        self.deliver(key, delivery, cx);
    }

    pub(super) fn deliver(&mut self, key: Address, delivery: Delivery, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else { return };
        self.error = None;
        self.scroll.scroll_to_bottom();
        cx.notify();
        let request = key.clone();
        let id = delivery.id.clone();
        let task = cx.background_executor().spawn(async move {
            use base64::Engine as _;
            let images: Vec<_> = delivery.draft.images.iter().map(|i| {
                (base64::engine::general_purpose::STANDARD.encode(&i.bytes), image_mime(i.format).to_string())
            }).collect();
            client.send(&request.0, request.1.as_deref(), &delivery.draft.text, &images, &delivery.id)
        });
        // Navigation cancels a follower, never an outstanding delivery.
        cx.spawn(async move |this, cx| {
            let result = task.await;
            let _ = this.update(cx, |this, cx| {
                let Some(pending) = this.workspace.outbox.get_mut(&key).filter(|d| d.id == id) else { return };
                let started = match result {
                    Err(e) => {
                        pending.failure = Some(format!("{e:#}"));
                        if api::is_unauthorized(&e) { this.fail(e, cx); }
                        cx.notify();
                        return;
                    }
                    Ok(s) => s,
                };
                let delivery = this.workspace.outbox.remove(&key).unwrap();
                if this.address().as_ref() == Some(&key) {
                    if key.1.is_none() {
                        this.thread = Some(started.thread.clone());
                        this.workspace.last.insert(key.0.clone(), started.thread.clone());
                        // Text typed after pressing Send belongs to the new thread.
                        if this.workspace.bound.as_ref() == Some(&key) && this.view == View::Chat {
                            this.workspace.bound = this.address();
                        }
                    }
                    if started.accepted != "duplicate" {
                        this.turns.push(Turn::you(delivery.draft.text, delivery.draft.images.len()));
                    }
                    if !started.run.is_empty() { this.follow(started.run, started.since, cx); }
                    this.reload_items(cx);
                }
                if this.agent.as_ref() == Some(&key.0) { this.load_threads(false, cx); }
                cx.notify();
            });
        }).detach();
    }

    pub(super) fn delivery_note(&self, t: Theme, cx: &mut Context<Self>) -> Option<gpui::Div> {
        let key = self.destination()?;
        let d = self.workspace.outbox.get(&key)?;
        let mut row = div().flex().items_center().gap(px(S2)).text_size(px(T_SM)).text_color(t.muted);
        if let Some(error) = &d.failure {
            let retry = key.clone();
            row = row.child(div().flex_1().min_w_0().text_color(t.red).child(error.clone()))
                .child(outline("retry", "Retry", t).on_click(cx.listener(move |this, _, _, cx| {
                    if let Some(delivery) = this.workspace.retry(&retry) { this.deliver(retry.clone(), delivery, cx); }
                })))
                .child(quiet_id("edit-failed".into(), "Edit", t).on_click(cx.listener(move |this, _, window, cx| {
                    if this.workspace.bound.as_ref() != Some(&key) { return; }
                    let Some(d) = this.workspace.outbox.get(&key) else { return };
                    if d.failure.is_none() || !this.composer.read(cx).text().is_empty() || !this.attachments.is_empty() { return; }
                    let draft = this.workspace.outbox.remove(&key).unwrap().draft;
                    this.composer.update(cx, |c, cx| c.set_text(&draft.text, window, cx));
                    this.attachments = draft.images;
                    window.focus(&this.composer.focus_handle(cx), cx);
                    cx.notify();
                })).when(!self.composer.read(cx).text().is_empty() || !self.attachments.is_empty(), |b| b.opacity(0.4).cursor_default()));
        } else {
            row = row.child("Sending…");
        }
        let mut summary = first_line(&d.draft.text);
        if !d.draft.images.is_empty() { summary.push_str(&format!("  ·  Images: {}", d.draft.images.len())); }
        Some(div().w_full().max_w(px(640.)).flex().flex_col().gap(px(S1)).child(div().text_size(px(T_SM)).whitespace_nowrap().overflow_hidden().text_ellipsis().child(summary)).child(row))
    }

    fn follow(&mut self, run: String, mut since: u64, cx: &mut Context<Self>) {
        if self.live.as_ref().is_some_and(|l| l.run == run) { return; }
        let Some(client) = self.client.clone() else { return };
        self.reconnecting = false;
        self.live = Some(Live { run: run.clone(), since, partial: String::new(), steps: 0, waiting: None });
        self.poller = Some(cx.spawn(async move |this, cx| {
            loop {
                let poll = cx.background_executor().spawn({
                    let (client, run) = (client.clone(), run.clone());
                    async move { client.run(&run, since) }
                });
                let r = poll.await;
                let offline = r.as_ref().is_err_and(api::is_offline);
                let finished = this
                    .update(cx, |this, cx| {
                        if this.live.as_ref().map(|l| &l.run) != Some(&run) { return true; }
                        let status = match r {
                            Ok(s) => s,
                            // The network dropped or Languid restarted: the run goes on there; keep asking.
                            Err(e) if api::is_offline(&e) => {
                                this.offline = true;
                                cx.notify();
                                return false;
                            }
                            // The host may resume this thread under a new ID. Let the usual
                            // thread refresh reattach; never retry the old ID or resend here.
                            Err(e) if e.is::<api::RunNotFound>() => {
                                this.live = None;
                                this.reconnecting = true;
                                cx.notify();
                                return true;
                            }
                            Err(e) => {
                                this.live = None;
                                this.fail(e, cx);
                                return true;
                            }
                        };
                        this.offline = false;
                        since = status.next;
                        let Some(live) = this.live.as_mut() else { return true };
                        let mut refresh = false;
                        // Something new said: read the thread again as the service lays it out.
                        let said = status.events.iter().any(|e| e.kind == "text");
                        for ev in status.events {
                            match ev.kind.as_str() {
                                "text" => {
                                    live.steps = 0;
                                    live.partial.clear();
                                }
                                "tool_call" => live.steps += 1,
                                "approval" => {
                                    live.waiting = ev.tool.or(Some("an action".into()));
                                    refresh = true;
                                }
                                "tool_result" => live.waiting = None,
                                _ => {}
                            }
                        }
                        live.partial = status.partial.unwrap_or_default();
                        live.since = since;
                        if refresh {
                            this.refresh_approvals(cx);
                        }
                        if said && status.status == "running" {
                            this.reload_items(cx);
                        }
                        if this.find.is_none() && following(&this.scroll) { this.scroll.scroll_to_bottom(); }
                        let done = status.status != "running";
                        if done {
                            this.live = None;
                            this.reload_items(cx);
                            if status.status == "error" && !status.stopped && status.error.as_deref() != Some("stopped") {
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
                cx.background_executor().timer(Duration::from_millis(if offline { 3000 } else { 400 })).await;
            }
        }));
    }

}
