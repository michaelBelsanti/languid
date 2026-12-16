//! Real GPUI layout and navigation against dev/mock_languid.py. No keychain,
//! global shortcut, visible window or real account. Run with dev/smoke.py.
use super::*;
use gpui::{AsyncApp, EntityInputHandler, WindowHandle};

pub fn check_environment() {
    let url = std::env::var("LANGUID_URL").unwrap();
    assert!(url.strip_prefix("http://127.0.0.1:").is_some_and(|p| p.parse::<u16>().is_ok()));
    assert_eq!(std::env::var("LANGUID_API_KEY").as_deref(), Ok("mock-token"));
    assert_eq!(std::env::var("LANGUID_AGENT").as_deref(), Ok("scout"));
}

#[derive(Clone, Copy)]
struct Pane(WindowHandle<Desktop>);

impl From<Pane> for gpui::AnyWindowHandle {
    fn from(p: Pane) -> Self { p.0.into() }
}

impl Pane {
    fn update<R>(self, cx: &mut AsyncApp, f: impl FnOnce(&mut Languid, &mut Window, &mut Context<Languid>) -> R) -> gpui::Result<R> {
        cx.update_window(self.into(), |root, window, cx| {
            let pane = root.downcast::<Desktop>().unwrap().read(cx).active.clone();
            pane.update(cx, |v, cx| f(v, window, cx))
        })
    }
}

fn draw(handle: Pane, cx: &mut AsyncApp) {
    cx.update_window(handle.into(), |_, window, cx| window.draw(cx).clear(cx)).unwrap();
}

async fn until(handle: Pane, cx: &mut AsyncApp, label: &str, ready: impl Fn(&Languid) -> bool) {
    for _ in 0..150 {
        cx.background_executor().timer(Duration::from_millis(50)).await;
        if handle.update(cx, |view, _, _| ready(view)).unwrap() {
            draw(handle, cx);
            eprintln!("ok: {label}");
            return;
        }
    }
    panic!("timed out: {label}");
}

pub async fn run(window: WindowHandle<Desktop>, cx: &mut AsyncApp) {
    let handle = Pane(window);
    until(handle, cx, "recovering from startup 503", |v| v.offline && v.loading && v.agent.is_none()).await;
    until(handle, cx, "signed in", |v| !v.offline && !v.loading && v.thread.is_some()).await;
    until(handle, cx, "mock approval", |v| v.approvals.iter().any(|a| a.uri.ends_with("/3maaa"))).await;
    let card = handle.update(cx, |v, _, _| v.approvals.iter().find(|a| a.uri.ends_with("/3maaa")).unwrap().clone()).unwrap();
    handle.update(cx, |v, _, cx| v.answer(card.clone(), false, false, cx)).unwrap();
    until(handle, cx, "lost answer remains on its own card", |v| {
        v.error.is_none() && v.answer_errors.get(&card.uri).is_some_and(|s| s == "Couldn’t confirm your answer. Try again.")
    }).await;
    handle.update(cx, |v, _, cx| v.answer(card.clone(), false, false, cx)).unwrap();
    until(handle, cx, "lost receipt clears only the answered card", |v| {
        v.error.is_none() && v.answer_errors.is_empty() && v.answering.is_empty()
            && !v.approvals.iter().any(|a| a.uri == card.uri) && v.approvals.iter().any(|a| a.uri.ends_with("/3mbbb"))
    }).await;
    handle.update(cx, |v, window, cx| {
        assert!(v.rex_control(window, theme(cx), cx).is_none());
        v.open_thread("3mbuild".into(), cx);
    }).unwrap();
    until(handle, cx, "two available Rex jobs", |v| v.rex.jobs.len() == 2 && !v.rex.expanded).await;
    handle.update(cx, |v, window, cx| {
        assert_eq!(v.rex.jobs[0].job, "job_debug");
        assert!(v.rex_control(window, theme(cx), cx).is_some());
        window.focus(&v.composer.focus_handle(cx), cx);
        v.open_rex("job_tests", cx); // Dismissed menu cannot open a job.
        v.rex.expanded = true;
    }).unwrap();
    draw(handle, cx);
    cx.update_window(handle.into(), |_, w, cx| w.dispatch_action(Box::new(Escape), cx)).unwrap();
    handle.update(cx, |v, _, cx| {
        assert!(!v.rex.expanded);
        v.rex.expanded = true;
        v.open_rex("unknown", cx);
        v.open_rex("job_debug", cx);
        v.open_rex("job_debug", cx);
        v.reload_items(cx);
    }).unwrap();
    draw(handle, cx);
    until(handle, cx, "Rex directions survive a history refresh", |v| {
        v.rex.expanded && v.rex.detail("job_tests").is_none()
            && v.rex.detail("job_debug").is_some_and(|n| n.as_deref() == Ok("languid-123456789abc"))
    }).await;
    handle.update(cx, |v, _, cx| v.open_rex("job_tests", cx)).unwrap();
    until(handle, cx, "Rex shows the service error", |v| {
        v.error.is_none() && v.rex.detail("job_debug").is_none()
            && matches!(v.rex.detail("job_tests"), Some(Err(e)) if e == "Reconnect lab to open this log.")
    }).await;
    handle.update(cx, |v, _, cx| v.open_rex("job_debug", cx)).unwrap();
    until(handle, cx, "Rex hides proxy details and never retries", |v| {
        matches!(v.rex.detail("job_debug"), Some(Err(e)) if e == "Couldn’t confirm the job opened. Check Rex.")
    }).await;
    handle.update(cx, |v, window, cx| {
        v.open_rex("job_debug", cx);
        v.open_thread("3mkeep".into(), cx);
        assert!(v.rex_control(window, theme(cx), cx).is_none());
        v.open_thread("3mbuild".into(), cx);
    }).unwrap();
    until(handle, cx, "Rex jobs reloaded from the service", |v| v.rex.jobs.len() == 2).await;
    cx.background_executor().timer(Duration::from_millis(350)).await;
    handle.update(cx, |v, window, cx| {
        assert!(v.rex.detail("job_debug").is_none() && !v.rex.expanded);
        window.focus(&v.composer.focus_handle(cx), cx);
        v.composer.update(cx, |field, cx| {
            field.replace_text_in_range(None, "Köln 🐌", window, cx);
            field.erase(false, false, window, cx);
            assert_eq!(field.text(), "Köln ");
        });
    }).unwrap();
    draw(handle, cx);
    cx.update_window(handle.into(), |_, w, cx| w.dispatch_action(Box::new(input::Undo), cx)).unwrap();
    handle.update(cx, |v, _, cx| assert_eq!(v.composer.read(cx).text(), "Köln 🐌")).unwrap();
    cx.update_window(handle.into(), |_, w, cx| w.dispatch_action(Box::new(input::Redo), cx)).unwrap();
    handle.update(cx, |v, window, cx| {
        v.composer.update(cx, |field, cx| {
            assert_eq!(field.text(), "Köln ");
            field.replace_and_mark_text_in_range(None, "ka", Some(2..2), window, cx);
            field.replace_and_mark_text_in_range(None, "か", Some(1..1), window, cx);
            field.replace_text_in_range(None, "蚊", window, cx);
            assert_eq!(field.text(), "Köln 蚊");
            field.restore_edit(false, window, cx);
            assert_eq!(field.text(), "Köln ");
            field.clear(window, cx);
            field.restore_edit(false, window, cx);
            assert!(field.text().is_empty());
        });
    }).unwrap();
    eprintln!("ok: native undo, redo, emoji and composition");
    until(handle, cx, "agent settings ready", |v| v.picker.is_some() && v.modes.contains_key("scout")).await;
    for page in [AgentMenu::Agents, AgentMenu::Model, AgentMenu::Permissions] {
        handle.update(cx, |v, _, _| v.menu = Some(page)).unwrap();
        draw(handle, cx);
    }
    // The composer's + opens the same model and permissions, under Attach images.
    for page in [AgentMenu::Plus, AgentMenu::Model, AgentMenu::Permissions] {
        handle.update(cx, |v, _, _| { v.menu = Some(page); v.menu_at_plus = true; }).unwrap();
        draw(handle, cx);
    }
    handle.update(cx, |v, window, cx| {
        v.stop(&Stop, window, cx);
        assert!(v.menu.is_none());
        v.composer.update(cx, |field, cx| {
            field.set_text("   ", window, cx);
            assert!(!field.has_text());
        });
    }).unwrap();
    draw(handle, cx);
    handle.update(cx, |v, window, cx| {
        v.composer.update(cx, |field, cx| field.set_text("A note 🐌", window, cx));
        v.dictate(window, cx);
    }).unwrap();
    until(handle, cx, "synthetic mic active", |v| v.voice.listening()).await;
    handle.update(cx, |v, window, cx| {
        v.send(window, cx);
        assert!(v.workspace.outbox.is_empty());
        v.stop(&Stop, window, cx);
        assert!(!v.voice.active());
        assert_eq!(v.composer.read(cx).text(), "A note 🐌");
        v.dictate(window, cx);
    }).unwrap();
    until(handle, cx, "ready to dictate", |v| v.voice.listening()).await;
    handle.update(cx, |v, _, _| v.finish_voice()).unwrap();
    until(handle, cx, "speech returned", |v| !v.voice.active()).await;
    handle.update(cx, |v, window, cx| {
        assert!(v.workspace.outbox.is_empty());
        v.composer.update(cx, |field, cx| {
            assert_eq!(field.text(), "A note 🐌 a spoken draft");
            assert!(field.has_text());
            field.restore_edit(false, window, cx);
            assert_eq!(field.text(), "A note 🐌");
            field.select_all(&input::SelectAll, window, cx);
            field.insert_dictation("A note", "kept", window, cx);
            assert_eq!(field.text(), "A note 🐌 kept");
            field.clear(window, cx);
        });
        v.dictate(window, cx);
    }).unwrap();
    until(handle, cx, "recording before switching", |v| v.voice.listening()).await;
    handle.update(cx, |v, _, _| v.finish_voice()).unwrap();
    until(handle, cx, "transcribing", |v| matches!(v.voice, voice::Voice::Transcribing { .. })).await;
    handle.update(cx, |v, window, cx| v.new_thread(&NewThread, window, cx)).unwrap();
    cx.background_executor().timer(Duration::from_millis(380)).await;
    handle.update(cx, |view, window, cx| {
        assert!(view.composer.read(cx).text().is_empty() && !view.voice.active());
        view.open_palette(&Palette, window, cx);
        view.palette.as_ref().unwrap().update(cx, |field, cx| field.set_text("Escargot", window, cx));
    }).unwrap();
    until(handle, cx, "found a thread by reply text", |v| v.matches.iter().any(|t| t.rkey == "3mnames")).await;
    handle.update(cx, |view, window, cx| {
        view.palette_choose(window, cx);
    }).unwrap();
    until(handle, cx, "search opened the matching reply", |v| {
        v.thread.as_deref() == Some("3mnames") && v.find.as_ref().and_then(find::Find::current) == Some(1)
    }).await;
    handle.update(cx, |view, window, cx| {
        view.close_find(window, cx);
        view.open_thread("3mlong".into(), cx);
    }).unwrap();
    until(handle, cx, "long thread", |v| !v.loading && v.turns.len() > 8).await;
    handle.update(cx, |view, window, cx| {
        assert!(view.scroll.max_offset().y > px(150.));
        view.composer.update(cx, |input, cx| input.set_text("field notes", window, cx));
        view.start_find(Some("crossfade"), window, cx);
    }).unwrap();
    until(handle, cx, "eight matching replies", |v| v.find.as_ref().is_some_and(|f| f.hits.len() == 8)).await;
    handle.update(cx, |v, _, cx| {
        assert_eq!(v.scroll.top_item(), 5);
        v.step_find(-1, cx);
        assert_eq!(v.find.as_ref().unwrap().current(), Some(33));
        v.step_find(1, cx);
        v.step_find(1, cx);
    }).unwrap();
    draw(handle, cx);
    handle.update(cx, |view, window, cx| {
        assert_eq!(view.scroll.top_item(), 9);
        view.close_find(window, cx);
        assert_eq!(view.composer.read(cx).text(), "field notes");
        view.scroll.set_offset(gpui::point(px(0.), px(-120.)));
        view.composer.update(cx, |field, cx| {
            field.replace_text_in_range(None, "!", window, cx);
            field.erase(false, false, window, cx);
        });
        view.open_thread("3mweek".into(), cx);
    }).unwrap();
    until(handle, cx, "switched", |v| !v.loading).await;
    handle.update(cx, |view, window, cx| {
        view.composer.update(cx, |field, cx| field.restore_edit(false, window, cx));
        assert!(view.composer.read(cx).text().is_empty());
        view.composer.update(cx, |input, cx| input.set_text("one delivery", window, cx));
        view.send(window, cx);
        view.open_thread("3mlong".into(), cx);
    }).unwrap();
    until(handle, cx, "lost receipt retained", |v| v.workspace.outbox.values().any(|d| d.failure.is_some())).await;
    handle.update(cx, |view, _, cx| {
        assert_eq!(view.composer.read(cx).text(), "field notes");
        assert_eq!(view.scroll.offset().y, px(-120.));
        view.open_thread("3mweek".into(), cx);
    }).unwrap();
    until(handle, cx, "quiet reconnect after RunNotFound", |v| v.reconnecting).await;
    handle.update(cx, |view, window, cx| {
        assert!(view.error.is_none() && view.live.is_none());
        view.composer.update(cx, |field, cx| field.set_text("still typing", window, cx));
        view.refresh_states(cx); // The same tick as the regular background refresh.
    }).unwrap();
    until(handle, cx, "reattached", |v| v.live.is_some() && !v.reconnecting).await;
    handle.update(cx, |view, _, cx| {
        assert!(view.error.is_none());
        assert_eq!(view.composer.read(cx).text(), "still typing");
    }).unwrap();
    handle.update(cx, |view, window, cx| {
        let key = view.address().unwrap();
        let id = view.workspace.outbox[&key].head.id.clone();
        let delivery = view.workspace.retry(&key, &id).unwrap();
        view.deliver(key, delivery, cx);
        assert!(!view.rail_labels);
        view.toggle_labels(&ToggleRailLabels, window, cx);
        assert!(view.rail_labels);
        view.toggle_split(&ToggleSplit, window, cx);
    }).unwrap();
    until(handle, cx, "retry acknowledged", |v| v.workspace.outbox.is_empty()).await;
    handle.update(cx, |view, window, cx| {
        view.show_threads(true, window, cx);
        assert!(view.palette.is_some());
        view.close_palette(&ClosePalette, window, cx);
        view.focus_peer(&FocusPeer, window, cx);
        assert!(view.side.as_ref().unwrap().read(cx).composer.focus_handle(cx).is_focused(window));
        view.side.as_ref().unwrap().update(cx, |side, cx| {
            side.choose_agent("void".into(), cx);
            side.new_thread(&NewThread, window, cx);
            side.composer.update(cx, |input, cx| input.set_text("other pane", window, cx));
            side.send(window, cx);
        });
    }).unwrap();
    for _ in 0..60 {
        cx.background_executor().timer(Duration::from_millis(50)).await;
        if handle.update(cx, |v, _, cx| v.side.as_ref().unwrap().read(cx).live.as_ref()
            .is_some_and(|l| !l.calls.is_empty())).unwrap() { break; }
    }
    draw(handle, cx);
    handle.update(cx, |view, _, cx| {
        let side = view.side.as_ref().unwrap().read(cx);
        assert_eq!(side.agent.as_deref(), Some("void"));
        let side_calls = &side.live.as_ref().unwrap().calls;
        assert_eq!(side_calls.last().unwrap().what, "Read the project notes");
        assert_eq!(side_calls.last().unwrap().output.as_deref(), Some("Project notes"));
        let main_calls = &view.live.as_ref().unwrap().calls;
        assert_eq!(main_calls.len(), 1);
        assert_eq!(main_calls[0].status, "awaiting");
        assert_eq!(main_calls[0].what, "Check the calendar for next week");
        assert_eq!(view.thread.as_deref(), Some("3mweek"));
        assert_eq!(view.turns.iter().filter(|t| matches!(t, Turn::You { text, .. } if text == "one delivery")).count(), 1);
    }).unwrap();
    let side = handle.update(cx, |view, _, _| view.side.clone().unwrap()).unwrap();
    // The focused pane owns its composer, but the two panes share one navigation bar.
    for (second, expanded) in [(true, false), (false, true)] {
        handle.update(cx, |view, window, cx| {
            let field = if second { &side.read(cx).composer } else { &view.composer };
            window.focus(&field.focus_handle(cx), cx);
        }).unwrap();
        draw(handle, cx);
        cx.update_window(handle.into(), |_, window, cx| window.dispatch_action(Box::new(ToggleRailLabels), cx)).unwrap();
        handle.update(cx, |view, window, cx| {
            assert_eq!(view.rail_labels, expanded);
            assert!(!side.read(cx).rail_labels);
            let field = if second { &side.read(cx).composer } else { &view.composer };
            assert!(field.focus_handle(cx).is_focused(window));
        }).unwrap();
    }
    eprintln!("ok: sidebar labels and focus from both chats");
    cx.update_window(handle.into(), |_, window, cx| side.update(cx, |s, cx| s.dictate(window, cx))).unwrap();
    handle.update(cx, |view, window, cx| {
        view.dictate(window, cx);
        assert!(matches!(view.voice, voice::Voice::Error(_)));
        view.toggle_split(&ToggleSplit, window, cx);
        assert!(!view.split_open && !side.read(cx).voice.active());
        assert!(view.rail_labels);
        view.toggle_labels(&ToggleRailLabels, window, cx);
        assert!(!view.rail_labels);
        view.open_thread("3mlong".into(), cx);
    }).unwrap();
    draw(handle, cx);
    handle.update(cx, |view, window, cx| view.quick_ask(window, cx)).unwrap();
    for _ in 0..40 {
        cx.background_executor().timer(Duration::from_millis(50)).await;
        if cx.update(quick::smoke_send) { break; }
    }
    until(handle, cx, "floating Quick Ask delivered independently", |v| v.threads.iter().any(|t| t.name.contains("separate question"))).await;
    handle.update(cx, |view, _, cx| {
        assert_eq!(view.thread.as_deref(), Some("3mlong"));
        assert_eq!(view.composer.read(cx).text(), "field notes");
        view.open_thread("3mlimit".into(), cx);
    }).unwrap();
    until(handle, cx, "terminal error beside its steps", |v| {
        v.live.is_none() && matches!(v.turns.last(), Some(Turn::Reply { error: Some(e), .. }) if e == "Reached the 40-step limit")
    }).await;
    handle.update(cx, |view, _, _| {
        assert!(view.error.is_none());
        assert_eq!(view.turns.len(), 2);
        view.opened_steps.insert(1);
        view.opened_output.insert((1, 0));
    }).unwrap();
    draw(handle, cx);
    handle.update(cx, |view, window, cx| {
        view.new_thread(&NewThread, window, cx);
        for text in ["Queue check", "skip me", "two", "two"] {
            view.composer.update(cx, |field, cx| field.set_text(text, window, cx));
            view.send(window, cx);
            assert!(view.composer.read(cx).text().is_empty());
        }
        let key = view.address().unwrap();
        let q = &view.workspace.outbox[&key];
        assert_eq!(q.waiting.len(), 3);
        let cancel = q.waiting[0].id.clone();
        assert_eq!(view.workspace.cancel(&key, &cancel).unwrap().text, "skip me");
        view.composer.update(cx, |field, cx| field.set_text("unfinished", window, cx));
    }).unwrap();
    draw(handle, cx);
    handle.update(cx, |v, window, cx| v.new_thread(&NewThread, window, cx)).unwrap();
    draw(handle, cx);
    until(handle, cx, "background queue delivered", |v| v.workspace.outbox.is_empty()
        && v.threads.iter().any(|t| t.name == "Queue check")).await;
    handle.update(cx, |v, _, cx| {
        assert!(v.thread.is_none() && v.composer.read(cx).text().is_empty());
        let key = v.threads.iter().find(|t| t.name == "Queue check").unwrap().rkey.clone();
        v.open_thread(key, cx);
    }).unwrap();
    until(handle, cx, "same words, distinct sends in order", |v| !v.loading && v.turns.iter().filter_map(|t| {
        if let Turn::You { text, .. } = t { Some(text.as_str()) } else { None }
    }).eq(["Queue check", "two", "two"])).await;
    handle.update(cx, |v, window, cx| {
        assert_eq!(v.composer.read(cx).text(), "unfinished");
        for text in ["lost receipt", "after receipt"] {
            v.composer.update(cx, |field, cx| field.set_text(text, window, cx));
            v.send(window, cx);
        }
    }).unwrap();
    until(handle, cx, "history confirmed lost receipt, queue resumed", |v| v.workspace.outbox.is_empty()
        && v.turns.iter().filter_map(Turn::message_id).count() == 5).await;
    handle.update(cx, |view, _, cx| view.show(View::Bluesky, cx)).unwrap();
    until(handle, cx, "Bluesky's Following", |v| v.bluesky.feed.as_ref().is_some_and(|f| f.posts.len() == 1 && f.cursor.is_some())).await;
    handle.update(cx, |view, _, cx| view.bluesky_load(Some("c2".into()), cx)).unwrap();
    until(handle, cx, "Bluesky's Load more", |v| v.bluesky.feed.as_ref().is_some_and(|f| f.posts.len() == 2 && f.cursor.is_none())).await;
    handle.update(cx, |view, _, cx| view.bluesky_toggle("like", "at://did:plc:bob/app.bsky.feed.post/1".into(), "bafy1".into(), cx)).unwrap();
    until(handle, cx, "a like, then the page again", |v| v.bluesky.feed.as_ref().is_some_and(|f| f.posts.len() == 1 && f.posts[0].liked.is_some())).await;
    handle.update(cx, |view, _, cx| view.bluesky_open(bluesky::Tab::Notifications, cx)).unwrap();
    until(handle, cx, "Bluesky's Notifications", |v| v.bluesky.feed.as_ref().is_some_and(|f| f.notices.len() == 2)).await;
    // No browser, keychain or real identities. Both accounts have an agent called scout
    // and identical server thread keys. Only the bearer token tells them apart.
    window.update(cx, |desktop, _, _| desktop.accounts.mock_browser()).unwrap();
    let first = handle.update(cx, |v, w, cx| {
        v.new_thread(&NewThread, w, cx);
        v.composer.update(cx, |input, cx| input.set_text("private draft", w, cx));
        v.account_open = true;
        cx.entity()
    }).unwrap();
    draw(handle, cx);
    handle.update(cx, |_, _, cx| cx.emit(AccountAction::Add)).unwrap();
    until(handle, cx, "add without signing out", |v| v.sign_in.started.is_some()).await;
    cx.update_window(handle.into(), |_, w, cx| w.dispatch_action(Box::new(Escape), cx)).unwrap();
    until(handle, cx, "escape returned to original account", |v| v.verified && v.handle == "cameron.example").await;
    handle.update(cx, |v, _, cx| {
        assert_eq!(v.composer.read(cx).text(), "private draft");
        cx.emit(AccountAction::Add);
    }).unwrap();
    until(handle, cx, "second browser account", |v| v.verified && v.handle == "rowan.example" && v.thread.is_some()).await;
    handle.update(cx, |v, w, cx| {
        assert!(v.side.is_none() && v.approvals.is_empty() && v.bluesky.feed.is_none());
        assert!(v.workspace.drafts.is_empty() && v.composer.read(cx).text().is_empty());
        assert!(first.read(cx).parked && first.read(cx).approvals_poll.is_none());
        assert_eq!(v.account_rows(theme(cx), cx).len(), 2);
        v.new_thread(&NewThread, w, cx);
        for text in ["rowan first", "rowan second"] {
            v.composer.update(cx, |input, cx| input.set_text(text, w, cx));
            v.send(w, cx);
        }
        v.composer.update(cx, |input, cx| input.set_text("second draft", w, cx));
        v.account_open = true;
    }).unwrap();
    draw(handle, cx);
    handle.update(cx, |_, _, cx| cx.emit(AccountAction::Switch("did:plc:mock".into()))).unwrap();
    until(handle, cx, "switched during queued delivery", |v| v.handle == "cameron.example").await;
    handle.update(cx, |v, _, cx| {
        assert!(cx.entity() == first && v.side.is_some() && v.bluesky.feed.is_some());
        assert_eq!(v.composer.read(cx).text(), "private draft");
        assert!(v.workspace.outbox.is_empty());
        v.account_open = true;
    }).unwrap();
    draw(handle, cx);
    cx.background_executor().timer(Duration::from_millis(650)).await;
    handle.update(cx, |_, _, cx| cx.emit(AccountAction::Switch("did:plc:rowan".into()))).unwrap();
    until(handle, cx, "original credentials delivered both messages", |v| v.handle == "rowan.example" && v.workspace.outbox.is_empty()).await;
    handle.update(cx, |v, _, cx| {
        assert_eq!(v.composer.read(cx).text(), "second draft");
        v.sign_out(cx);
    }).unwrap();
    draw(handle, cx);
    handle.update(cx, |v, _, cx| {
        assert!(v.client.is_none() && v.account_rows(theme(cx), cx).len() == 1);
        cx.emit(AccountAction::Switch("did:plc:mock".into()));
    }).unwrap();
    until(handle, cx, "sign-out kept the other account", |v| v.handle == "cameron.example").await;
    window.update(cx, |d, _, _| {
        let expired = api::Login { url: d.service.clone(), did: "did:plc:expired".into(), handle: "gone.example".into(),
            token: "mock-expired".into(), expires_at: String::new() };
        d.accounts.select(&expired);
    }).unwrap();
    handle.update(cx, |_, _, cx| cx.emit(AccountAction::Switch("did:plc:expired".into()))).unwrap();
    until(handle, cx, "expired saved login removed", |v| v.sign_in.error.is_some() && v.client.is_none()).await;
    handle.update(cx, |v, _, cx| {
        assert_eq!(v.account_rows(theme(cx), cx).len(), 1);
        cx.emit(AccountAction::Switch("did:plc:mock".into()));
    }).unwrap();
    until(handle, cx, "returned after 401", |v| v.verified && v.handle == "cameron.example").await;
    handle.update(cx, |view, _, cx| {
        assert_eq!(view.composer.read(cx).text(), "private draft");
        view.show(View::Memory, cx);
        view.refresh_approvals(cx);
        view.sign_out(cx);
        assert!(view.side.is_none() && view.workspace.drafts.is_empty() && view.composer.read(cx).text().is_empty());
    }).unwrap();
    draw(handle, cx);
    cx.background_executor().timer(Duration::from_millis(300)).await;
    handle.update(cx, |v, _, _| assert!(v.approvals.is_empty() && v.memory.is_none() && v.client.is_none())).unwrap();
    eprintln!("ok: simultaneous runs, deduplication, sign-out");
    cx.update(|cx| cx.quit());
}
