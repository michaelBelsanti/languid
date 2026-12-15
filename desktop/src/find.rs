//! Find only searches the messages already in this pane. No network or shared query.
use super::*;
use regex::{Regex, RegexBuilder};

pub(super) struct Find {
    pub field: Entity<TextInput>,
    pub pattern: Option<Regex>,
    pub hits: Vec<usize>,
    cursor: usize,
}

fn literal(query: &str) -> Option<Regex> {
    let query = query.trim();
    if query.is_empty() || query.chars().count() > 512 { return None; }
    RegexBuilder::new(&regex::escape(query)).case_insensitive(true).build().ok()
}

// The server can match words in different messages, or in the title and a reply.
// In that case locate a word the excerpt actually contains.
pub(super) fn in_excerpt(query: &str, excerpt: &str) -> Option<String> {
    let query = query.trim();
    std::iter::once(query).chain(query.split_whitespace())
        .find(|q| literal(q).is_some_and(|re| re.is_match(excerpt))).map(str::to_owned)
}

fn hits(pattern: &Regex, turns: &[Turn]) -> Vec<usize> {
    turns.iter().enumerate().filter_map(|(index, turn)| {
        let found = match turn {
            Turn::You { text, .. } => pattern.is_match(text),
            Turn::Reply { text, error, .. } => pattern.is_match(text) || error.as_ref().is_some_and(|e| pattern.is_match(e)),
            Turn::Task { title, outcome, reply } => pattern.is_match(title) || pattern.is_match(outcome) || pattern.is_match(reply),
            Turn::Routine { name, goal } => pattern.is_match(name) || pattern.is_match(goal),
        };
        found.then_some(index)
    }).collect()
}

impl Find {
    pub fn current(&self) -> Option<usize> { self.hits.get(self.cursor).copied() }
}

impl Languid {
    pub(super) fn start_find(&mut self, initial: Option<&str>, window: &mut Window, cx: &mut Context<Self>) {
        if self.view != View::Chat || self.client.is_none() || self.palette.is_some() { return; }
        self.rex.expanded = false;
        if self.find.is_none() {
            let field = cx.new(|cx| TextInput::new("Find in thread", cx).single_line());
            cx.subscribe(&field, |this, _, _: &input::Changed, cx| this.refresh_find(true, cx)).detach();
            cx.subscribe(&field, |this, _, _: &input::Submitted, cx| this.step_find(1, cx)).detach();
            self.find = Some(Find { field, pattern: None, hits: vec![], cursor: 0 });
        }
        let field = &self.find.as_ref().unwrap().field;
        if let Some(query) = initial {
            field.update(cx, |f, cx| f.set_text(query, window, cx));
        }
        window.focus(&field.focus_handle(cx), cx);
        field.update(cx, |f, cx| f.select_all(&input::SelectAll, window, cx));
        cx.notify();
    }

    pub(super) fn close_find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.find = None;
        window.focus(&self.composer.focus_handle(cx), cx);
        cx.notify();
    }

    pub(super) fn refresh_find(&mut self, edited: bool, cx: &mut Context<Self>) {
        let Some(find) = &mut self.find else { return };
        let before = find.current();
        if edited { find.pattern = literal(&find.field.read(cx).text()); }
        find.hits = find.pattern.as_ref().map(|re| hits(re, &self.turns)).unwrap_or_default();
        find.cursor = if edited { 0 } else { find.cursor.min(find.hits.len().saturating_sub(1)) };
        // A background refresh must not pull the reader back to the match.
        if edited || before != find.current() { self.reveal_match(); }
        cx.notify();
    }

    pub(super) fn step_find(&mut self, by: isize, cx: &mut Context<Self>) {
        let Some(find) = &mut self.find else { return };
        if find.hits.is_empty() { return; }
        find.cursor = (find.cursor as isize + by).rem_euclid(find.hits.len() as isize) as usize;
        self.reveal_match();
        cx.notify();
    }

    fn reveal_match(&mut self) {
        if let Some(index) = self.find.as_ref().and_then(Find::current) {
            if matches!(self.turns[index], Turn::Routine { .. }) { self.opened.insert(index); }
            self.scroll.scroll_to_top_of_item(index);
        }
    }

    pub(super) fn find_bar(&self, t: Theme, cx: &mut Context<Self>) -> Option<gpui::Div> {
        let find = self.find.as_ref()?;
        let text = find.field.read(cx).text();
        let count = if text.trim().is_empty() { String::new() }
            else if find.pattern.is_none() { "Too long".into() }
            else if self.loading { "Loading…".into() }
            else if find.hits.is_empty() { "No matches".into() }
            else { format!("{} of {}", find.cursor + 1, find.hits.len()) };
        let button = move |id: &'static str, label: &'static str, icon: &'static str| {
            div().id(id).role(gpui::Role::Button).aria_label(label)
                .size(px(CONTROL)).flex_none().flex().justify_center().items_center().rounded_full()
                .cursor_pointer().hover(move |s| s.bg(t.tint2)).child(icon)
        };
        Some(div().flex().items_center().justify_center().flex_none().px(px(S4)).pb(px(S1))
            .child(div().w_full().max_w(px(640.)).min_w_0().flex().items_center().gap(px(S2))
                .pl(px(S3)).pr(px(S1)).py(px(S1)).border_1().border_color(t.line).rounded(px(R_PANEL))
                .text_size(px(T_SM)).line_height(px(22.)).text_color(t.fg)
                .on_action(cx.listener(|this, _: &input::Up, _, cx| this.step_find(-1, cx)))
                .on_action(cx.listener(|this, _: &input::Down, _, cx| this.step_find(1, cx)))
                .on_action(cx.listener(|this, _: &input::Newline, _, cx| this.step_find(-1, cx)))
                .child(svg().path("search.svg").size(px(16.)).flex_none().text_color(t.muted))
                .child(div().flex_1().min_w_0().child(find.field.clone()))
                .child(div().text_size(px(T_XS)).text_color(t.muted).child(count))
                .child(button("find-prev", "Previous matching message", "↑").on_click(cx.listener(|this, _, _, cx| this.step_find(-1, cx))))
                .child(button("find-next", "Next matching message", "↓").on_click(cx.listener(|this, _, _, cx| this.step_find(1, cx))))
                .child(button("find-close", "Close find", "×").on_click(cx.listener(|this, _, window, cx| this.close_find(window, cx))))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_hit_per_message_and_no_regex_syntax() {
        let turns = [Turn::you("a.b a.b".into(), 0), Turn::you("axb".into(), 0),
            Turn::Task { title: "ok".into(), outcome: "done".into(), reply: "A.B".into() }];
        assert_eq!(hits(&literal(" a.b ").unwrap(), &turns), [0, 2]);
        assert!(literal("   ").is_none());
        assert!(literal(&"å".repeat(513)).is_none());
    }

    #[test]
    fn offsets_are_original_utf8_bytes_and_split_queries_follow_the_excerpt() {
        let text = "🐌 Écouter à Köln";
        let span = literal("ÉCOUTER").unwrap().find(text).unwrap().range();
        assert_eq!(&text[span], "Écouter");
        assert_eq!(in_excerpt("interview köln", text).as_deref(), Some("köln"));
        assert_eq!(in_excerpt("écouter à", text).as_deref(), Some("écouter à"));
        assert!(in_excerpt("nomatch", text).is_none());
    }
}
