//! Undo belongs to one field, never the system clipboard or another thread.
use super::*;
use std::{collections::VecDeque, time::{Duration, Instant}};

const LIMIT: usize = 100;
const BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone)]
struct Snapshot {
    text: SharedString,
    selection: Range<usize>,
    reversed: bool,
}

#[derive(Default)]
struct Stack(VecDeque<Snapshot>);

impl Stack {
    fn push(&mut self, snapshot: Snapshot) {
        let mut bytes = self.0.iter().map(|s| s.text.len()).sum::<usize>() + snapshot.text.len();
        while self.0.len() >= LIMIT || bytes > BYTES {
            let Some(first) = self.0.pop_front() else { return };
            bytes -= first.text.len();
        }
        self.0.push_back(snapshot);
    }
}

#[derive(Default)]
pub(super) struct History {
    undo: Stack,
    redo: Stack,
    typing: Option<(usize, Instant)>,
}

impl History {
    pub(super) fn boundary(&mut self) { self.typing = None; }

    fn record(&mut self, before: Snapshot, typed: Option<usize>, now: Instant) {
        self.redo.0.clear();
        let merge = typed.is_some() && self.typing.is_some_and(|(end, time)| {
            before.selection == (end..end) && now.duration_since(time) < Duration::from_millis(750)
        });
        self.typing = typed.map(|end| (end, now));
        if !merge { self.undo.push(before); }
    }

    fn restore(&mut self, current: Snapshot, redo: bool) -> Option<Snapshot> {
        self.boundary();
        let (src, dst) = if redo { (&mut self.redo, &mut self.undo) } else { (&mut self.undo, &mut self.redo) };
        let previous = src.0.pop_back()?;
        dst.push(current);
        Some(previous)
    }
}

fn word_edge(text: &str, at: usize, right: bool) -> usize {
    if right {
        text[at..].unicode_word_indices().next().map_or(text.len(), |(i, word)| at + i + word.len())
    } else {
        text[..at].unicode_word_indices().next_back().map_or(0, |(i, _)| i)
    }
}

fn word_at(text: &str, at: usize) -> Range<usize> {
    text.split_word_bound_indices().find_map(|(i, part)| {
        (at < i + part.len()).then_some(i..i + part.len())
    }).unwrap_or(at..at)
}

impl TextInput {
    fn snapshot(&self) -> Snapshot {
        Snapshot { text: self.content.clone(), selection: self.selected_range.clone(), reversed: self.selection_reversed }
    }

    pub(super) fn remember(&mut self, range: &Range<usize>, text: &str, composing: bool) {
        // An IME replaces its marked text repeatedly. Only save the pre-composition state.
        if self.marked_range.is_some() { return; }
        if !composing && self.content.get(range.clone()) == Some(text) { return; }
        let typing = !composing && range.is_empty() && *range == self.selected_range
            && text.chars().count() == 1 && !text.starts_with(char::is_whitespace);
        self.history.record(self.snapshot(), typing.then_some(range.start + text.len()), Instant::now());
    }

    pub(crate) fn restore_edit(&mut self, redo: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(snapshot) = self.history.restore(self.snapshot(), redo) else { return };
        self.content = snapshot.text;
        self.selected_range = snapshot.selection;
        self.selection_reversed = snapshot.reversed;
        self.marked_range = None;
        self.last_layout = None;
        self.is_selecting = false;
        window.notify_text_input_changed(&self.focus_handle);
        cx.emit(Changed);
        cx.notify();
    }

    pub(super) fn select_word(&mut self, index: usize, window: &Window, cx: &mut Context<Self>) {
        let range = word_at(&self.content, index);
        self.move_to(range.start, window, cx);
        self.select_to(range.end, window, cx);
    }

    pub(super) fn word(&mut self, right: bool, extend: bool, window: &Window, cx: &mut Context<Self>) {
        let end = word_edge(&self.content, self.cursor_offset(), right);
        if extend { self.select_to(end, window, cx); } else { self.move_to(end, window, cx); }
    }

    pub(crate) fn erase(&mut self, right: bool, by_word: bool, window: &mut Window, cx: &mut Context<Self>) {
        let mut range = self.selected_range.clone();
        if range.is_empty() {
            let at = range.start;
            let end = if by_word { word_edge(&self.content, at, right) }
                else if right { self.next_boundary(at) } else { self.previous_boundary(at) };
            if at == end { return; }
            range = at.min(end)..at.max(end);
        }
        // Keep the original caret in the snapshot, not an artificial selection.
        self.replace_text_in_range(Some(self.range_to_utf16(&range)), "", window, cx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn snap(s: &str) -> Snapshot { Snapshot { text: s.to_owned().into(), selection: s.len()..s.len(), reversed: false } }

    #[test]
    fn consecutive_typing_groups_until_a_pause_and_an_edit_cancels_redo() {
        let mut h = History::default();
        let at = Instant::now();
        h.record(snap(""), Some(1), at);
        h.record(snap("a"), Some(2), at + Duration::from_millis(50));
        h.record(snap("ab"), Some(3), at + Duration::from_secs(2));
        assert_eq!(h.restore(snap("abc"), false).unwrap().text.as_ref(), "ab");
        assert_eq!(h.restore(snap("ab"), false).unwrap().text.as_ref(), "");
        assert_eq!(h.restore(snap(""), true).unwrap().text.as_ref(), "ab");
        h.record(snap("ab"), None, at);
        assert!(h.restore(snap("ab!"), true).is_none());
    }

    #[test]
    fn undo_stack_has_count_and_size_limits() {
        let mut s = Stack::default();
        for _ in 0..150 { s.push(snap("x")); }
        assert_eq!(s.0.len(), LIMIT);
        s.push(snap(&"x".repeat(BYTES)));
        assert_eq!(s.0.len(), 1);
        s.push(snap(&"x".repeat(BYTES + 1)));
        assert!(s.0.is_empty());
    }

    #[test]
    fn word_navigation_uses_byte_boundaries_and_keeps_combining_marks() {
        let s = "cafe\u{301}  🐌 Köln";
        assert_eq!(&s[word_at(s, 3)], "cafe\u{301}");
        assert_eq!(&s[word_edge(s, s.len(), false)..], "Köln");
        assert_eq!(word_edge(s, 6, true), s.len());
        assert_eq!(word_edge(s, 0, false), 0);
        assert_eq!(&s[word_at(s, 8)], "🐌");
    }
}
