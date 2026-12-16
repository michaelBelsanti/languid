//! Navigation is local. The service owns the history, delivery and active run.
use super::*;

impl Languid {
    pub(super) fn address(&self) -> Option<Address> {
        self.agent.clone().map(|a| Address(a, self.thread.clone().map(Target::Thread).unwrap_or(Target::New(self.workspace.local))))
    }

    fn destination(&self) -> Option<Address> {
        match self.view {
            View::Home => self.agent.clone().map(|a| Address(a, Target::New(0))),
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
        if let Some(key @ Address(_, Target::Thread(_))) = self.address() {
            self.workspace.positions.insert(key, self.scroll.clone());
        }
        self.scroll = ScrollHandle::new();
        self.find = None;
        self.history_seq += 1;
        self.fresh_gen += 1;
        self.fresh_from = 0;
        self.thread = None;
        self.workspace.local = 0;
        self.turns.clear();
        self.rex = Default::default();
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
            let key = Address(agent.clone(), Target::Thread(rkey.clone()));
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

    pub(super) fn refresh_visible_thread(&mut self, cx: &mut Context<Self>) {
        // getRun follows the reply, but only getItems reports a job finishing or a
        // computer going offline while that reply is still in progress.
        if self.view == View::Chat && self.thread.is_some() && !self.loading
            && (self.live.is_none() || !self.rex.jobs.is_empty())
        {
            self.reload_items(cx);
        }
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
                let saved = Address(key.0.clone(), Target::Thread(key.1.clone()));
                this.turn_cache.insert(key, h.items.clone());
                this.turns = h.items;
                this.rex.update(h.rex_jobs);
                // A refresh may beat the POST, or be the only receipt we get.
                // Never match by text: two identical messages are legitimate.
                let confirmed: Vec<_> = this.workspace.outbox.iter().filter(|(k, q)| {
                    k.0 == saved.0 && (**k == saved || matches!(k.1, Target::New(_)))
                        && this.turns.iter().any(|t| t.message_id() == Some(q.head.id.as_str()))
                }).map(|(k, q)| (k.clone(), q.head.id.clone())).collect();
                for (key, id) in confirmed {
                    if let Some((_, Some(next))) = this.workspace.confirm(&key, &id, &saved) {
                        this.deliver(saved.clone(), next, cx);
                    }
                }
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
        if self.client.is_none() || self.workspace.bound.as_ref() != Some(&key) { return; }
        let text = self.composer.read(cx).text();
        if text.trim().is_empty() && self.attachments.is_empty() { return; }
        if self.view == View::Home { self.new_thread(&NewThread, window, cx); }
        let key = self.workspace.begin(key);
        let draft = Draft { text, images: std::mem::take(&mut self.attachments) };
        self.find = None;
        self.error = None;
        self.composer.update(cx, |c, cx| c.clear(window, cx));
        self.scroll.scroll_to_bottom();
        if let Some(delivery) = self.workspace.submit(key.clone(), draft) {
            self.deliver(key, delivery, cx);
        }
        cx.notify();
    }

    pub(super) fn deliver(&mut self, key: Address, delivery: Delivery, cx: &mut Context<Self>) {
        let Some(client) = self.client.clone() else { return };
        let request = key.clone();
        let id = delivery.id.clone();
        let task = cx.background_executor().spawn(async move {
            use base64::Engine as _;
            let images: Vec<_> = delivery.draft.images.iter().map(|i| {
                (base64::engine::general_purpose::STANDARD.encode(&i.bytes), image_mime(i.format).to_string())
            }).collect();
            client.send(&request.0, request.1.thread(), &delivery.draft.text, &images, &delivery.id)
        });
        // Navigation cancels a follower, never an outstanding delivery.
        cx.spawn(async move |this, cx| {
            let result = task.await;
            let _ = this.update(cx, |this, cx| {
                let started = match result {
                    Err(e) => {
                        let Some(pending) = this.workspace.outbox.get_mut(&key).filter(|q| q.head.id == id) else { return };
                        pending.failure = Some(api::send_failure(&e));
                        if api::is_unauthorized(&e) { this.fail(e, cx); }
                        else if this.address().as_ref() == Some(&key) && key.1.thread().is_some() {
                            // Check the saved thread once, without replaying the write.
                            this.reload_items(cx);
                        }
                        cx.notify();
                        return;
                    }
                    Ok(s) => s,
                };
                let saved = Address(key.0.clone(), Target::Thread(started.thread.clone()));
                let Some((delivery, next)) = this.workspace.confirm(&key, &id, &saved) else { return };
                if this.address().as_ref() == Some(&key) && matches!(key.1, Target::New(_)) {
                    this.workspace.local = 0;
                    this.thread = Some(started.thread.clone());
                    this.workspace.last.insert(key.0.clone(), started.thread);
                }
                if this.address().as_ref() == Some(&saved) {
                    if started.accepted != "duplicate" && !this.turns.iter().any(|t| t.message_id() == Some(&id)) {
                        this.turns.push(Turn::You { text: delivery.draft.text, images: delivery.draft.images.len(),
                            client_message_id: Some(id), from: None });
                    }
                    if !started.run.is_empty() { this.follow(started.run, started.since, cx); }
                    this.reload_items(cx);
                }
                if let Some(next) = next { this.deliver(saved, next, cx); }
                if this.agent.as_ref() == Some(&key.0) { this.load_threads(false, cx); }
                cx.notify();
            });
        }).detach();
    }

    pub(super) fn open_local(&mut self, local: u64, cx: &mut Context<Self>) {
        self.reset_chat();
        self.view = View::Chat;
        self.workspace.local = local;
        self.scroll.scroll_to_bottom();
        cx.notify();
    }

    fn follow(&mut self, run: String, mut since: u64, cx: &mut Context<Self>) {
        if self.parked || self.live.as_ref().is_some_and(|l| l.run == run) { return; }
        let Some(client) = self.client.clone() else { return };
        self.reconnecting = false;
        self.live = Some(Live { run: run.clone(), since, partial: String::new(), calls: Vec::new() });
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
                        let refresh = status.events.iter().any(|e| e.kind == "approval");
                        // Background jobs can become available before the agent replies.
                        // Only getItems, never a step's output, can supply the action.
                        let reread = status.events.iter().any(|e| {
                            e.kind == "text" || (e.kind == "tool_result"
                                && matches!(e.tool.as_deref(), Some("rex_run" | "bash" | "job_stop")))
                        });
                        for ev in status.events { live.apply(ev); }
                        live.partial = status.partial.unwrap_or_default();
                        live.since = since;
                        if refresh {
                            this.refresh_approvals(cx);
                        }
                        if reread && status.status == "running" {
                            this.reload_items(cx);
                        }
                        if this.find.is_none() && following(&this.scroll) { this.scroll.scroll_to_bottom(); }
                        let done = status.status != "running";
                        if done {
                            this.live = None;
                            // getItems puts the outcome beside its steps, including on a later visit.
                            this.reload_items(cx);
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
