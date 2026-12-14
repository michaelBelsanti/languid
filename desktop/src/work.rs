//! One work fold for the run stream and the saved thread.
use super::*;
use api::{RunEvent, Step};

impl Live {
    pub(super) fn apply(&mut self, e: RunEvent) {
        match e.kind.as_str() {
            "text" => self.calls.clear(), // Progress stays between folds, like web chat.
            "tool_call" | "approval" => {
                let waiting = e.kind == "approval";
                if let Some(c) = self.calls.iter_mut().find(|c| c.id == e.id) {
                    if waiting { c.status = "awaiting".into(); }
                    return;
                }
                let mut step = e.step.unwrap_or_else(|| {
                    // Older hosts send only the original arguments. Never use raw JSON as a title.
                    let args = e.arguments.as_deref().and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok());
                    let tool = e.tool.unwrap_or_default();
                    let field = |key: &str| args.as_ref()?.get(key)?.as_str();
                    let title = single_line(field("call_intention").unwrap_or_default(), 160);
                    let command = ["command", "path", "query", "url"].into_iter().find_map(field).unwrap_or_default();
                    let call = single_line(command, 120);
                    let what = if !title.is_empty() { title } else if !call.is_empty() { call.clone() } else { tool.clone() };
                    Step {
                        id: String::new(), status: "running".into(), output: None, call, what,
                        r#where: if let Some(pc) = e.computer { format!("{tool} on {pc}") } else { tool },
                    }
                });
                step.id = e.id;
                if waiting { step.status = "awaiting".into(); }
                self.calls.push(step);
            }
            "decision" | "tool_result" => {
                let Some(c) = self.calls.iter_mut().find(|c| c.id == e.id) else { return };
                if e.kind == "decision" {
                    if c.status == "awaiting" { c.status = "running".into(); }
                } else {
                    c.status = if e.is_error { "failed" } else { "done" }.into();
                    c.output = e.output.filter(|o| !o.is_empty()).map(|o| clipped(&o, 2000));
                }
            }
            _ => {}
        }
    }

    // On reattachment getItems may already include the start of this fold. Reuse its
    // position (and disclosure state), never replace a reply, a failure or an earlier fold.
    pub(super) fn fold_index(&self, turns: &[Turn]) -> usize {
        if let Some(Turn::Reply { calls, text, error: None, .. }) = turns.last()
            && text.is_empty() && !calls.is_empty() && calls.len() <= self.calls.len()
            && calls.iter().zip(&self.calls).all(|(a, b)| a.what == b.what && a.call == b.call)
        { return turns.len() - 1; }
        turns.len()
    }
}

fn single_line(s: &str, limit: usize) -> String {
    let line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().nth(limit).is_some() { clipped(&line, limit - 1) } else { line }
}

fn clipped(s: &str, limit: usize) -> String {
    match s.char_indices().nth(limit) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_owned(),
    }
}

// Same precedence as refreshWork in web-scripts.ts. Parallel results can arrive out of order.
fn heading(calls: &[Step], live: bool) -> (&str, bool) {
    fn title(c: &Step) -> &str { if c.what.is_empty() { &c.call } else { &c.what } }
    if live {
        if let Some(c) = calls.iter().rfind(|c| c.status == "running") { return (title(c), false); }
        if calls.iter().any(|c| c.status == "awaiting") { return ("Waiting for you", true); }
    }
    (calls.last().map_or("", title), false)
}

impl Languid {
    pub(super) fn work_fold(&self, n: usize, steps: usize, calls: &[Step], live: bool, t: Theme, cx: &mut Context<Self>) -> gpui::Div {
        let open = self.opened_steps.contains(&n);
        let (what, waiting) = heading(calls, live);
        let header = div().id(SharedString::from(format!("fold-{n}")))
            .flex().items_center().min_w_0().gap(px(S2)).text_size(px(T_SM)).text_color(t.muted)
            .when(waiting, |d| d.child(svg().path("inbox.svg").size(px(18.)).flex_none().text_color(t.fg)))
            .when(live && !waiting, |d| d.child(div().flex_none().child(running(t))))
            .when(!what.is_empty(), |d| d.child(div().min_w_0().whitespace_nowrap().overflow_hidden().text_ellipsis()
                .text_color(t.ink2).child(what.to_owned())))
            .child(div().flex_none().child(api::step_count(steps, calls)))
            .when(!calls.is_empty(), |d| d.cursor_pointer().hover(move |s| s.text_color(t.fg))
                .child(div().flex_none().text_color(t.faint).child(if open { "▴" } else { "▾" }))
                .on_click(cx.listener(move |this, _, _, cx| {
                    if !this.opened_steps.remove(&n) { this.opened_steps.insert(n); }
                    cx.notify();
                })));
        let fold = div().flex().flex_col().min_w_0().gap(px(S2)).child(header);
        if !open { return fold; }
        let mut list = div().ml(px(5.)).pl(px(S4)).border_l_1().border_color(t.hair).flex().flex_col().gap(px(S2));
        for (k, c) in calls.iter().enumerate() {
            let key = (n, k);
            let command = !c.call.is_empty() && c.call != c.what;
            let detail = command || c.output.is_some();
            let state = match c.status.as_str() {
                "failed" => "Failed", "running" => "Running", "awaiting" => "Waiting for you", _ => "",
            };
            let caption = [c.r#where.as_str(), state].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
            let mut body = div().min_w_0().flex_1().flex().flex_col().gap(px(2.)).text_size(px(T_SM)).text_color(t.muted)
                .child(if c.what.is_empty() { c.call.clone() } else { c.what.clone() })
                .when(!caption.is_empty(), |d| d.child(div().text_size(px(T_XS)).text_color(t.faint).child(caption)));
            if detail && self.opened_output.contains(&key) {
                body = body.child(div().mt(px(S1)).bg(t.code).rounded(px(R_BLOCK)).px(px(S3)).py(px(S2))
                    .flex().flex_col().gap(px(S2)).overflow_hidden().font_family(MONO).text_size(px(T_XS)).text_color(t.fg)
                    .when(command, |d| d.child(c.call.clone())).children(c.output.clone()));
            }
            list = list.child(div().id(SharedString::from(format!("step-{n}-{k}"))).flex().items_start().gap(px(S2))
                .child(div().mt(px(8.)).size(px(4.)).flex_none().rounded_full().bg(t.muted)).child(body)
                .when(detail, |d| d.cursor_pointer().on_click(cx.listener(move |this, _, _, cx| {
                    if !this.opened_output.remove(&key) { this.opened_output.insert(key); }
                    cx.notify();
                }))));
        }
        fold.child(list)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, from_value};

    fn run() -> Live {
        Live { run: "id".into(), since: 0, calls: vec![], partial: String::new() }
    }
    fn call(id: &str) -> RunEvent {
        from_value(json!({"type":"tool_call", "id":id, "tool":"read", "step":{
            "what":format!("Read {id}"), "call":format!("{id}.md"), "where":"read on Mac", "status":"running"
        }})).unwrap()
    }
    fn event(kind: &str, id: &str) -> RunEvent {
        from_value(json!({"type":kind,"id":id})).unwrap()
    }

    #[test]
    fn six_steps_name_the_running_call_then_the_latest_even_between_polls() {
        let mut l = run();
        for i in 1..=6 { l.apply(call(&i.to_string())); }
        assert_eq!(heading(&l.calls, true), ("Read 6", false));
        assert_eq!(api::step_count(l.calls.len(), &l.calls), "6 steps");
        for i in (2..=6).rev() { l.apply(event("tool_result", &i.to_string())); }
        assert_eq!(heading(&l.calls, true), ("Read 1", false));
        l.apply(from_value(json!({"type":"tool_result","id":"1","isError":true,"output":"missing"})).unwrap());
        assert_eq!(l.calls[0].status, "failed");
        assert_eq!(l.calls[0].output.as_deref(), Some("missing"));
        assert_eq!(heading(&l.calls, true), ("Read 6", false));
        assert_eq!(heading(&l.calls, false), ("Read 6", false));
        l.apply(event("text", ""));
        assert!(l.calls.is_empty());
    }

    #[test]
    fn a_result_cannot_clear_another_calls_approval() {
        let mut l = run();
        l.apply(call("one"));
        l.apply(call("two"));
        l.apply(event("approval", "two"));
        assert_eq!(heading(&l.calls, true), ("Read one", false));
        l.apply(event("tool_result", "one"));
        assert_eq!(heading(&l.calls, true), ("Waiting for you", true));
        l.apply(event("decision", "two"));
        assert_eq!(heading(&l.calls, true), ("Read two", false));
        assert_eq!(l.calls.len(), 2);
    }

    #[test]
    fn old_hosts_prefer_the_intention_then_a_summary_or_tool() {
        let mut l = run();
        for (id, args, label) in [("a", r#"{"call_intention":"  Check\n files ","command":"private"}"#, "Check files"),
                                  ("b", "broken", "bash"), ("c", r#"{"call_intention":" "}"#, "bash"),
                                  ("d", r#"{"call_intention":" ","command":"pwd"}"#, "pwd")] {
            l.apply(from_value(json!({"type":"tool_call", "id":id, "tool":"bash", "arguments":args})).unwrap());
            assert_eq!(heading(&l.calls, true).0, label);
        }
        assert_eq!(l.calls[0].call, "private");
        assert_eq!(single_line(&"🐌".repeat(161), 160), format!("{}…", "🐌".repeat(159)));
        assert_eq!(heading(&[], false).0, "");
    }

    #[test]
    fn rejoining_reuses_the_saved_tool_only_tail_but_never_hides_a_reply() {
        let mut l = run();
        l.apply(call("one"));
        let tail = |text: &str| from_value(json!({"kind":"reply", "text":text, "steps":1,
            "calls":[{"what":"Read one","call":"one.md"}]})).unwrap();
        l.apply(call("two"));
        assert_eq!(l.fold_index(&[tail("")]), 0);
        assert_eq!(l.fold_index(&[tail("Progress")]), 1);
        l.apply(event("text", ""));
        assert_eq!(l.fold_index(&[tail("")]), 1);
    }
}
