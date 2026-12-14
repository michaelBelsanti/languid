// The message box: a text field that wraps and grows with its text to five lines, then scrolls.
// Adapted from GPUI's own examples/input.rs (Apache-2.0, Zed Industries), which is one line:
// colours come from the Foot and shell theme, Enter submits, Shift+Enter starts a new line, and
// the field draws no box of its own (its parent draws it).

mod editing;
use std::ops::Range;

use crate::zoom::px;
use gpui::{
    App, Bounds, ClipboardItem, Context, CursorStyle, ElementId, ElementInputHandler, Entity,
    EntityInputHandler, FocusHandle, Focusable, GlobalElementId, KeyBinding, LayoutId,
    MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, PaintQuad, Pixels, Point,
    SharedString, Style, TextRun, UTF16Selection, UnderlineStyle, Window, WrappedLine, actions,
    div, fill, point, prelude::*, relative, size,
};
use unicode_segmentation::*;

actions!(
    text_input,
    [
        Undo,
        Redo,
        WordLeft,
        WordRight,
        SelectWordLeft,
        SelectWordRight,
        DeleteWordLeft,
        DeleteWordRight,
        Backspace,
        Delete,
        Left,
        Right,
        SelectLeft,
        SelectRight,
        SelectAll,
        Home,
        End,
        ShowCharacterPalette,
        Paste,
        Cut,
        Copy,
        Submit,
        Newline,
        Up,
        Down,
        SelectUp,
        SelectDown,
    ]
);

pub struct TextInput {
    focus_handle: FocusHandle,
    content: SharedString,
    history: editing::History,
    placeholder: SharedString,
    selected_range: Range<usize>,
    selection_reversed: bool,
    marked_range: Option<Range<usize>>,
    last_layout: Option<Layout>,
    /// How far the text is scrolled up, past five lines.
    scroll_y: Pixels,
    last_bounds: Option<Bounds<Pixels>>,
    is_selecting: bool,
    /// One line only (the palette's search): Up, Down and Shift+Enter go to the parent.
    single_line: bool,
}

/// Enter in the field: the parent reads and clears it.
pub struct Submitted;
impl gpui::EventEmitter<Submitted> for TextInput {}

/// An image file as the service takes it (PNG, JPEG, GIF, WebP), read from disk.
pub fn image_file(path: &std::path::Path) -> Option<gpui::Image> {
    let format = match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => gpui::ImageFormat::Png,
        "jpg" | "jpeg" => gpui::ImageFormat::Jpeg,
        "gif" => gpui::ImageFormat::Gif,
        "webp" => gpui::ImageFormat::Webp,
        _ => return None,
    };
    Some(gpui::Image::from_bytes(format, std::fs::read(path).ok()?))
}

/// Images pasted into the field.
pub struct PastedImages(pub Vec<gpui::Image>);
impl gpui::EventEmitter<PastedImages> for TextInput {}

/// The text changed.
pub struct Changed;
impl gpui::EventEmitter<Changed> for TextInput {}

impl TextInput {
    pub fn new(placeholder: impl Into<SharedString>, cx: &mut Context<Self>) -> Self {
        Self {
            focus_handle: cx.focus_handle(),
            content: "".into(),
            history: Default::default(),
            placeholder: placeholder.into(),
            selected_range: 0..0,
            selection_reversed: false,
            marked_range: None,
            last_layout: None,
            last_bounds: None,
            scroll_y: px(0.),
            is_selecting: false,
            single_line: false,
        }
    }

    /// A one-line field whose Up and Down go to its parent (a list it filters).
    pub fn single_line(mut self) -> Self {
        self.single_line = true;
        self
    }

    pub fn set_placeholder(&mut self, p: String) {
        if self.placeholder.as_ref() != p {
            self.placeholder = p.into();
        }
    }

    /// Wipe the previous account's text without changing focus or subscribers.
    pub fn forget(&mut self, cx: &mut Context<Self>) {
        let focus = self.focus_handle.clone();
        *self = Self::new("Message", cx);
        self.focus_handle = focus;
        cx.notify();
    }

    /// Empty the field, keeping its placeholder, focus and kind (after a post is sent).
    pub fn empty(&mut self, cx: &mut Context<Self>) {
        let (focus, placeholder, single) = (self.focus_handle.clone(), self.placeholder.clone(), self.single_line);
        *self = Self::new(placeholder, cx);
        self.focus_handle = focus;
        self.single_line = single;
        cx.emit(Changed);
        cx.notify();
    }

    /// Text in, then the cursor after it.
    pub fn set_text(&mut self, text: &str, window: &Window, cx: &mut Context<Self>) {
        self.history = Default::default();
        self.content = text.to_string().into();
        self.selected_range = text.len()..text.len();
        self.selection_reversed = false;
        self.is_selecting = false;
        self.scroll_y = px(0.);
        self.last_layout = None;
        self.last_bounds = None;
        self.marked_range = None;
        window.notify_text_input_changed(&self.focus_handle);
        cx.emit(Changed);
        cx.notify();
    }

    fn newline(&mut self, _: &Newline, window: &mut Window, cx: &mut Context<Self>) {
        if self.single_line {
            return cx.propagate();
        }
        self.replace_text_in_range(None, "\n", window, cx);
    }

    /// The index a row above or below the cursor, at the same x.
    fn vertical(&self, rows: f32) -> Option<usize> {
        let layout = self.last_layout.as_ref()?;
        let p = layout.position_for(self.cursor_offset());
        let y = p.y + layout.line_height * rows + layout.line_height / 2.;
        if y < px(0.) {
            return Some(0);
        }
        if y > layout.height() {
            return Some(self.content.len());
        }
        Some(layout.index_at(point(p.x, y)))
    }

    fn up(&mut self, _: &Up, window: &mut Window, cx: &mut Context<Self>) {
        if self.single_line {
            return cx.propagate();
        }
        if let Some(i) = self.vertical(-1.) {
            self.move_to(i, window, cx);
        }
    }

    fn down(&mut self, _: &Down, window: &mut Window, cx: &mut Context<Self>) {
        if self.single_line {
            return cx.propagate();
        }
        if let Some(i) = self.vertical(1.) {
            self.move_to(i, window, cx);
        }
    }

    fn select_up(&mut self, _: &SelectUp, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(i) = self.vertical(-1.) {
            self.select_to(i, window, cx);
        }
    }

    fn select_down(&mut self, _: &SelectDown, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(i) = self.vertical(1.) {
            self.select_to(i, window, cx);
        }
    }

    /// A changed draft or a new selection must never be overwritten by a late transcript.
    pub(super) fn insert_dictation(&mut self, before: &str, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        let at = if self.content.as_ref() == before && self.marked_range.is_none() && self.selected_range.is_empty() {
            self.cursor_offset()
        } else { self.content.len() };
        let left = &self.content[..at];
        let right = &self.content[at..];
        let mut insert = String::new();
        if !left.is_empty() && !left.ends_with(char::is_whitespace) && !left.ends_with(['(', '[', '{'])
            && !text.starts_with([',', '.', '!', '?', ':', ';']) { insert.push(' '); }
        insert.push_str(text);
        if !right.is_empty() && !right.starts_with(char::is_whitespace) && !right.starts_with([',', '.', '!', '?', ':', ';', ')', ']', '}']) { insert.push(' '); }
        let range = self.range_to_utf16(&(at..at));
        self.history.boundary();
        self.replace_text_in_range(Some(range), &insert, window, cx);
        self.history.boundary();
    }

    pub fn has_text(&self) -> bool {
        !self.content.trim().is_empty()
    }

    pub fn text(&self) -> String {
        self.content.to_string()
    }

    pub fn clear(&mut self, window: &Window, cx: &mut Context<Self>) {
        self.reset(window, cx);
    }

    fn submit(&mut self, _: &Submit, _: &mut Window, cx: &mut Context<Self>) {
        cx.emit(Submitted);
    }

    fn left(&mut self, _: &Left, window: &mut Window, cx: &mut Context<Self>) {
        if self.selected_range.is_empty() {
            self.move_to(self.previous_boundary(self.cursor_offset()), window, cx);
        } else {
            self.move_to(self.selected_range.start, window, cx)
        }
    }

    fn right(&mut self, _: &Right, window: &mut Window, cx: &mut Context<Self>) {
        if self.selected_range.is_empty() {
            self.move_to(self.next_boundary(self.selected_range.end), window, cx);
        } else {
            self.move_to(self.selected_range.end, window, cx)
        }
    }

    fn select_left(&mut self, _: &SelectLeft, window: &mut Window, cx: &mut Context<Self>) {
        self.select_to(self.previous_boundary(self.cursor_offset()), window, cx);
    }

    fn select_right(&mut self, _: &SelectRight, window: &mut Window, cx: &mut Context<Self>) {
        self.select_to(self.next_boundary(self.cursor_offset()), window, cx);
    }

    pub(super) fn select_all(&mut self, _: &SelectAll, window: &mut Window, cx: &mut Context<Self>) {
        self.move_to(0, window, cx);
        self.select_to(self.content.len(), window, cx)
    }

    fn home(&mut self, _: &Home, window: &mut Window, cx: &mut Context<Self>) {
        self.move_to(0, window, cx);
    }

    fn end(&mut self, _: &End, window: &mut Window, cx: &mut Context<Self>) {
        self.move_to(self.content.len(), window, cx);
    }

    fn on_mouse_down(
        &mut self,
        event: &MouseDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.is_selecting = true;
        window.request_virtual_keyboard();

        if event.click_count >= 3 {
            self.select_all(&SelectAll, window, cx);
        } else if event.click_count == 2 {
            self.select_word(self.index_for_mouse_position(event.position), window, cx);
        } else if event.modifiers.shift {
            self.select_to(self.index_for_mouse_position(event.position), window, cx);
        } else {
            self.move_to(self.index_for_mouse_position(event.position), window, cx)
        }
    }

    fn on_mouse_up(&mut self, _: &MouseUpEvent, _window: &mut Window, _: &mut Context<Self>) {
        self.is_selecting = false;
    }

    fn on_mouse_move(
        &mut self,
        event: &MouseMoveEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.is_selecting {
            self.select_to(self.index_for_mouse_position(event.position), window, cx);
        }
    }

    fn show_character_palette(
        &mut self,
        _: &ShowCharacterPalette,
        window: &mut Window,
        _: &mut Context<Self>,
    ) {
        window.show_character_palette();
    }

    fn paste(&mut self, _: &Paste, window: &mut Window, cx: &mut Context<Self>) {
        let Some(item) = cx.read_from_clipboard() else { return };
        // Images go to the parent, which attaches them to the message.
        let images: Vec<gpui::Image> = item
            .entries()
            .iter()
            .flat_map(|e| match e {
                gpui::ClipboardEntry::Image(i) => vec![i.clone()],
                // Files copied in Finder or a file manager: the images among them.
                gpui::ClipboardEntry::ExternalPaths(p) => p.paths().iter().filter_map(|p| image_file(p)).collect(),
                _ => vec![],
            })
            .collect();
        if !images.is_empty() && !self.single_line {
            cx.emit(PastedImages(images));
            return;
        }
        if let Some(text) = item.text() {
            let text = if self.single_line { text.replace("\n", " ") } else { text };
            self.replace_text_in_range(None, &text, window, cx);
        }
    }

    fn copy(&mut self, _: &Copy, _: &mut Window, cx: &mut Context<Self>) {
        if !self.selected_range.is_empty() {
            cx.write_to_clipboard(ClipboardItem::new_string(
                self.content[self.selected_range.clone()].to_string(),
            ));
        }
    }
    fn cut(&mut self, _: &Cut, window: &mut Window, cx: &mut Context<Self>) {
        if !self.selected_range.is_empty() {
            cx.write_to_clipboard(ClipboardItem::new_string(
                self.content[self.selected_range.clone()].to_string(),
            ));
            self.replace_text_in_range(None, "", window, cx)
        }
    }

    fn move_to(&mut self, offset: usize, window: &Window, cx: &mut Context<Self>) {
        self.history.boundary();
        self.selected_range = offset..offset;
        self.selection_reversed = false;
        window.notify_text_selection_changed(&self.focus_handle);
        cx.notify()
    }

    fn cursor_offset(&self) -> usize {
        if self.selection_reversed {
            self.selected_range.start
        } else {
            self.selected_range.end
        }
    }

    fn index_for_mouse_position(&self, position: Point<Pixels>) -> usize {
        if self.content.is_empty() {
            return 0;
        }

        let (Some(bounds), Some(layout)) = (self.last_bounds.as_ref(), self.last_layout.as_ref())
        else {
            return 0;
        };
        let local = point(position.x - bounds.left(), position.y - bounds.top() + self.scroll_y);
        if local.y < px(0.) {
            return 0;
        }
        if local.y > layout.height() {
            return self.content.len();
        }
        layout.index_at(local)
    }

    fn select_to(&mut self, offset: usize, window: &Window, cx: &mut Context<Self>) {
        self.history.boundary();
        if self.selection_reversed {
            self.selected_range.start = offset
        } else {
            self.selected_range.end = offset
        };
        if self.selected_range.end < self.selected_range.start {
            self.selection_reversed = !self.selection_reversed;
            self.selected_range = self.selected_range.end..self.selected_range.start;
        }
        window.notify_text_selection_changed(&self.focus_handle);
        cx.notify()
    }

    fn offset_from_utf16(&self, offset: usize) -> usize {
        let mut utf8_offset = 0;
        let mut utf16_count = 0;

        for ch in self.content.chars() {
            if utf16_count >= offset {
                break;
            }
            utf16_count += ch.len_utf16();
            utf8_offset += ch.len_utf8();
        }

        utf8_offset
    }

    fn offset_to_utf16(&self, offset: usize) -> usize {
        let mut utf16_offset = 0;
        let mut utf8_count = 0;

        for ch in self.content.chars() {
            if utf8_count >= offset {
                break;
            }
            utf8_count += ch.len_utf8();
            utf16_offset += ch.len_utf16();
        }

        utf16_offset
    }

    fn range_to_utf16(&self, range: &Range<usize>) -> Range<usize> {
        self.offset_to_utf16(range.start)..self.offset_to_utf16(range.end)
    }

    fn range_from_utf16(&self, range_utf16: &Range<usize>) -> Range<usize> {
        self.offset_from_utf16(range_utf16.start)..self.offset_from_utf16(range_utf16.end)
    }

    fn previous_boundary(&self, offset: usize) -> usize {
        self.content
            .grapheme_indices(true)
            .rev()
            .find_map(|(idx, _)| (idx < offset).then_some(idx))
            .unwrap_or(0)
    }

    fn next_boundary(&self, offset: usize) -> usize {
        self.content
            .grapheme_indices(true)
            .find_map(|(idx, _)| (idx > offset).then_some(idx))
            .unwrap_or(self.content.len())
    }

    fn reset(&mut self, window: &Window, cx: &mut Context<Self>) {
        self.set_text("", window, cx);
    }
}

impl EntityInputHandler for TextInput {
    fn text_for_range(
        &mut self,
        range_utf16: Range<usize>,
        actual_range: &mut Option<Range<usize>>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<String> {
        let range = self.range_from_utf16(&range_utf16);
        actual_range.replace(self.range_to_utf16(&range));
        Some(self.content[range].to_string())
    }

    fn selected_text_range(
        &mut self,
        _ignore_disabled_input: bool,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        Some(UTF16Selection {
            range: self.range_to_utf16(&self.selected_range),
            reversed: self.selection_reversed,
        })
    }

    fn set_selected_text_range(
        &mut self,
        range_utf16: Range<usize>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.history.boundary();
        self.selected_range = self.range_from_utf16(&range_utf16);
        self.selection_reversed = false;
        window.notify_text_selection_changed(&self.focus_handle);
        cx.notify();
    }

    fn text_length_utf16(
        &mut self,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<usize> {
        Some(self.content.encode_utf16().count())
    }

    fn marked_text_range(
        &self,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<Range<usize>> {
        self.marked_range
            .as_ref()
            .map(|range| self.range_to_utf16(range))
    }

    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.marked_range = None;
        window.notify_text_input_changed(&self.focus_handle);
        cx.emit(Changed);
        cx.notify();
    }

    fn replace_text_in_range(
        &mut self,
        range_utf16: Option<Range<usize>>,
        new_text: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let range = range_utf16
            .as_ref()
            .map(|range_utf16| self.range_from_utf16(range_utf16))
            .or(self.marked_range.clone())
            .unwrap_or(self.selected_range.clone());

        self.remember(&range, new_text, false);
        self.content =
            (self.content[0..range.start].to_owned() + new_text + &self.content[range.end..])
                .into();
        self.selected_range = range.start + new_text.len()..range.start + new_text.len();
        self.selection_reversed = false;
        self.marked_range.take();
        window.notify_text_input_changed(&self.focus_handle);
        cx.emit(Changed);
        cx.notify();
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range_utf16: Option<Range<usize>>,
        new_text: &str,
        new_selected_range_utf16: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let range = range_utf16
            .as_ref()
            .map(|range_utf16| self.range_from_utf16(range_utf16))
            .or(self.marked_range.clone())
            .unwrap_or(self.selected_range.clone());

        self.remember(&range, new_text, true);
        self.content =
            (self.content[0..range.start].to_owned() + new_text + &self.content[range.end..])
                .into();
        if !new_text.is_empty() {
            self.marked_range = Some(range.start..range.start + new_text.len());
        } else {
            self.marked_range = None;
        }
        let insertion_start_utf16 = self.offset_to_utf16(range.start);
        let inserted_length_utf16 = new_text.encode_utf16().count();
        self.selected_range = new_selected_range_utf16
            .map(|selected| {
                self.range_from_utf16(
                    &(insertion_start_utf16 + selected.start.min(inserted_length_utf16)
                        ..insertion_start_utf16 + selected.end.min(inserted_length_utf16)),
                )
            })
            .unwrap_or_else(|| range.start + new_text.len()..range.start + new_text.len());
        self.selection_reversed = false;

        window.notify_text_input_changed(&self.focus_handle);
        cx.emit(Changed);
        cx.notify();
    }

    fn bounds_for_range(
        &mut self,
        range_utf16: Range<usize>,
        bounds: Bounds<Pixels>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        let layout = self.last_layout.as_ref()?;
        if layout.text != self.content {
            return None;
        }
        let range = self.range_from_utf16(&range_utf16);
        let a = layout.position_for(range.start);
        let b = layout.position_for(range.end);
        let top = bounds.top() - self.scroll_y;
        Some(Bounds::from_corners(
            point(bounds.left() + a.x, top + a.y),
            point(bounds.left() + if b.y == a.y { b.x } else { a.x }, top + a.y + layout.line_height),
        ))
    }

    fn selection_bounds_for_range(
        &mut self,
        range_utf16: Range<usize>,
        bounds: Bounds<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Vec<Bounds<Pixels>> {
        self.bounds_for_range(range_utf16, bounds, window, cx)
            .into_iter()
            .collect()
    }

    fn character_index_for_point(
        &mut self,
        point: gpui::Point<Pixels>,
        _window: &mut Window,
        _cx: &mut Context<Self>,
    ) -> Option<usize> {
        let local = self.last_bounds?.localize(&point)?;
        let layout = self.last_layout.as_ref()?;

        if layout.text != self.content {
            return None;
        }
        let utf8_index = layout.index_at(gpui::point(local.x, local.y + self.scroll_y));
        Some(self.offset_to_utf16(utf8_index))
    }
}

/// The text laid out: its lines (split at newlines), each wrapped to the field's width.
pub struct Layout {
    text: SharedString,
    /// Each line and the byte where it starts.
    lines: Vec<(usize, WrappedLine)>,
    line_height: Pixels,
}

impl Layout {
    fn shape(text: SharedString, runs: &[TextRun], font_size: Pixels, line_height: Pixels, width: Pixels, window: &Window) -> Self {
        let shaped = window.text_system().shape_text(text.clone(), font_size, runs, Some(width), None).unwrap_or_default();
        let mut lines = vec![];
        let mut start = 0;
        for l in shaped {
            let len = l.len();
            lines.push((start, l));
            start += len + 1;
        }
        Layout { text, lines, line_height }
    }

    fn rows(&self) -> usize {
        self.lines.iter().map(|(_, l)| l.wrap_boundaries().len() + 1).sum::<usize>().max(1)
    }

    fn height(&self) -> Pixels {
        self.line_height * self.rows() as f32
    }

    /// Where an index is, from the top left of the text.
    fn position_for(&self, index: usize) -> Point<Pixels> {
        let mut top = px(0.);
        for (i, (start, l)) in self.lines.iter().enumerate() {
            let end = start + l.len();
            if index <= end || i + 1 == self.lines.len() {
                let p = l.position_for_index(index.saturating_sub(*start).min(l.len()), self.line_height).unwrap_or_default();
                return point(p.x, top + p.y);
            }
            top += self.line_height * (l.wrap_boundaries().len() + 1) as f32;
        }
        point(px(0.), px(0.))
    }

    /// The index nearest a point, from the top left of the text.
    fn index_at(&self, p: Point<Pixels>) -> usize {
        let mut top = px(0.);
        for (i, (start, l)) in self.lines.iter().enumerate() {
            let h = self.line_height * (l.wrap_boundaries().len() + 1) as f32;
            if p.y < top + h || i + 1 == self.lines.len() {
                let local = point(p.x, (p.y - top).max(px(0.)).min(h - px(1.)));
                let i = match l.closest_index_for_position(local, self.line_height) {
                    Ok(i) | Err(i) => i,
                };
                return start + i.min(l.len());
            }
            top += h;
        }
        0
    }

    /// The rectangles a selection covers, row by row.
    fn selection_rects(&self, range: &Range<usize>, width: Pixels) -> Vec<Bounds<Pixels>> {
        let a = self.position_for(range.start);
        let b = self.position_for(range.end);
        let lh = self.line_height;
        if a.y == b.y {
            return vec![Bounds::from_corners(a, point(b.x, b.y + lh))];
        }
        let mut out = vec![Bounds::from_corners(a, point(width, a.y + lh))];
        let mut y = a.y + lh;
        while y < b.y {
            out.push(Bounds::from_corners(point(px(0.), y), point(width, y + lh)));
            y += lh;
        }
        out.push(Bounds::from_corners(point(px(0.), b.y), point(b.x, b.y + lh)));
        out
    }
}

/// Five lines, then it scrolls.
const MAX_ROWS: usize = 5;

struct TextElement {
    input: Entity<TextInput>,
}

struct PrepaintState {
    layout: Option<Layout>,
    cursor: Option<PaintQuad>,
    selection: Vec<PaintQuad>,
    scroll_y: Pixels,
}

impl TextElement {
    fn runs(&self, window: &Window, cx: &App) -> (SharedString, Vec<TextRun>) {
        let input = self.input.read(cx);
        let content = input.content.clone();
        let style = window.text_style();
        let (display_text, text_color) = if content.is_empty() {
            (input.placeholder.clone(), cx.global::<crate::theme::Theme>().faint)
        } else {
            (content, style.color)
        };
        let run = TextRun {
            len: display_text.len(),
            font: style.font(),
            color: text_color,
            background_color: None,
            underline: None,
            strikethrough: None,
        };
        let runs = if let Some(marked_range) = input.marked_range.as_ref() {
            vec![
                TextRun { len: marked_range.start, ..run.clone() },
                TextRun {
                    len: marked_range.end - marked_range.start,
                    underline: Some(UnderlineStyle { color: Some(run.color), thickness: px(1.0), wavy: false }),
                    ..run.clone()
                },
                TextRun { len: display_text.len() - marked_range.end, ..run },
            ]
            .into_iter()
            .filter(|run| run.len > 0)
            .collect()
        } else {
            vec![run]
        };
        (display_text, runs)
    }
}

impl Element for TextElement {
    type RequestLayoutState = ();
    type PrepaintState = PrepaintState;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&gpui::InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Self::RequestLayoutState) {
        // As tall as its rows, up to five, at the width it had last frame.
        let line_height = window.line_height();
        let rows = match self.input.read(cx).last_bounds {
            Some(b) => {
                let (text, runs) = self.runs(window, cx);
                let font_size = window.text_style().font_size.to_pixels(window.rem_size());
                Layout::shape(text, &runs, font_size, line_height, b.size.width, window).rows()
            }
            None => 1,
        };
        let mut style = Style::default();
        style.size.width = relative(1.).into();
        style.size.height = (line_height * rows.min(MAX_ROWS) as f32).into();
        (window.request_layout(style, [], cx), ())
    }

    fn prepaint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&gpui::InspectorElementId>,
        bounds: Bounds<Pixels>,
        _request_layout: &mut Self::RequestLayoutState,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::PrepaintState {
        let (text, runs) = self.runs(window, cx);
        let input = self.input.read(cx);
        let selected_range = input.selected_range.clone();
        let cursor = input.cursor_offset();
        let font_size = window.text_style().font_size.to_pixels(window.rem_size());
        let line_height = window.line_height();
        let layout = Layout::shape(text, &runs, font_size, line_height, bounds.size.width, window);
        let theme = *cx.global::<crate::theme::Theme>();

        // Keep the cursor's row in view.
        let cursor_pos = if input.content.is_empty() { point(px(0.), px(0.)) } else { layout.position_for(cursor) };
        let mut scroll_y = input.scroll_y;
        if cursor_pos.y < scroll_y {
            scroll_y = cursor_pos.y;
        }
        if cursor_pos.y + line_height > scroll_y + bounds.size.height {
            scroll_y = cursor_pos.y + line_height - bounds.size.height;
        }
        scroll_y = scroll_y.max(px(0.)).min((layout.height() - bounds.size.height).max(px(0.)));
        let origin = point(bounds.left(), bounds.top() - scroll_y);

        let (selection, cursor) = if selected_range.is_empty() {
            (
                vec![],
                Some(fill(
                    Bounds::new(point(origin.x + cursor_pos.x, origin.y + cursor_pos.y), size(px(2.), line_height)),
                    theme.fg,
                )),
            )
        } else {
            let rects = layout
                .selection_rects(&selected_range, bounds.size.width)
                .into_iter()
                .map(|r| fill(Bounds::new(point(origin.x + r.origin.x, origin.y + r.origin.y), r.size), theme.selection))
                .collect();
            (rects, None)
        };
        PrepaintState { layout: Some(layout), cursor, selection, scroll_y }
    }

    fn paint(
        &mut self,
        _id: Option<&GlobalElementId>,
        _inspector_id: Option<&gpui::InspectorElementId>,
        bounds: Bounds<Pixels>,
        _request_layout: &mut Self::RequestLayoutState,
        prepaint: &mut Self::PrepaintState,
        window: &mut Window,
        cx: &mut App,
    ) {
        let focus_handle = self.input.read(cx).focus_handle.clone();
        window.handle_input(&focus_handle, ElementInputHandler::new(bounds, self.input.clone()), cx);
        let layout = prepaint.layout.take().unwrap();
        let scroll_y = prepaint.scroll_y;
        window.with_content_mask(Some(gpui::ContentMask { bounds }), |window| {
            for q in prepaint.selection.drain(..) {
                window.paint_quad(q);
            }
            let mut y = bounds.top() - scroll_y;
            for (_, line) in &layout.lines {
                let _ = line.paint(point(bounds.left(), y), layout.line_height, gpui::TextAlign::Left, Some(bounds), window, cx);
                y += layout.line_height * (line.wrap_boundaries().len() + 1) as f32;
            }
            if focus_handle.is_focused(window)
                && let Some(cursor) = prepaint.cursor.take()
            {
                window.paint_quad(cursor);
            }
        });
        let rows_changed = self.input.read(cx).last_layout.as_ref().map(|l| l.rows()) != Some(layout.rows());
        self.input.update(cx, |input, cx| {
            input.last_layout = Some(layout);
            input.last_bounds = Some(bounds);
            input.scroll_y = scroll_y;
            // The height follows the rows: lay out again when they change.
            if rows_changed {
                cx.notify();
            }
        });
    }
}

impl Render for TextInput {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .flex()
            .key_context("TextInput")
            .track_focus(&self.focus_handle(cx))
            .cursor(CursorStyle::IBeam)
            .on_action(cx.listener(|this, _: &Undo, w, cx| this.restore_edit(false, w, cx)))
            .on_action(cx.listener(|this, _: &Redo, w, cx| this.restore_edit(true, w, cx)))
            .on_action(cx.listener(|this, _: &WordLeft, w, cx| this.word(false, false, w, cx)))
            .on_action(cx.listener(|this, _: &WordRight, w, cx| this.word(true, false, w, cx)))
            .on_action(cx.listener(|this, _: &SelectWordLeft, w, cx| this.word(false, true, w, cx)))
            .on_action(cx.listener(|this, _: &SelectWordRight, w, cx| this.word(true, true, w, cx)))
            .on_action(cx.listener(|this, _: &DeleteWordLeft, w, cx| this.erase(false, true, w, cx)))
            .on_action(cx.listener(|this, _: &DeleteWordRight, w, cx| this.erase(true, true, w, cx)))
            .on_action(cx.listener(|this, _: &Backspace, w, cx| this.erase(false, false, w, cx)))
            .on_action(cx.listener(|this, _: &Delete, w, cx| this.erase(true, false, w, cx)))
            .on_action(cx.listener(Self::left))
            .on_action(cx.listener(Self::right))
            .on_action(cx.listener(Self::select_left))
            .on_action(cx.listener(Self::select_right))
            .on_action(cx.listener(Self::select_all))
            .on_action(cx.listener(Self::home))
            .on_action(cx.listener(Self::end))
            .on_action(cx.listener(Self::show_character_palette))
            .on_action(cx.listener(Self::paste))
            .on_action(cx.listener(Self::cut))
            .on_action(cx.listener(Self::copy))
            .on_action(cx.listener(Self::submit))
            .on_action(cx.listener(Self::newline))
            .on_action(cx.listener(Self::up))
            .on_action(cx.listener(Self::down))
            .on_action(cx.listener(Self::select_up))
            .on_action(cx.listener(Self::select_down))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::on_mouse_down))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::on_mouse_up))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::on_mouse_up))
            .on_mouse_move(cx.listener(Self::on_mouse_move))
            .w_full()
            .child(TextElement { input: cx.entity() })
    }
}

impl Focusable for TextInput {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus_handle.clone()
    }
}


/// Key bindings for every TextInput. The primary modifier is Cmd on macOS and Ctrl elsewhere.
pub fn bind_keys(cx: &mut App) {
    let word = |mac, other| if cfg!(target_os = "macos") { mac } else { other };
    cx.bind_keys([
        KeyBinding::new(crate::primary_key!("z"), Undo, Some("TextInput")),
        KeyBinding::new(crate::primary_key!("shift-z"), Redo, Some("TextInput")),
        KeyBinding::new(word("alt-left", "ctrl-left"), WordLeft, Some("TextInput")),
        KeyBinding::new(word("alt-right", "ctrl-right"), WordRight, Some("TextInput")),
        KeyBinding::new(word("alt-shift-left", "ctrl-shift-left"), SelectWordLeft, Some("TextInput")),
        KeyBinding::new(word("alt-shift-right", "ctrl-shift-right"), SelectWordRight, Some("TextInput")),
        KeyBinding::new(word("alt-backspace", "ctrl-backspace"), DeleteWordLeft, Some("TextInput")),
        KeyBinding::new(word("alt-delete", "ctrl-delete"), DeleteWordRight, Some("TextInput")),
        KeyBinding::new("backspace", Backspace, Some("TextInput")),
        KeyBinding::new("delete", Delete, Some("TextInput")),
        KeyBinding::new("left", Left, Some("TextInput")),
        KeyBinding::new("right", Right, Some("TextInput")),
        KeyBinding::new("shift-left", SelectLeft, Some("TextInput")),
        KeyBinding::new("shift-right", SelectRight, Some("TextInput")),
        KeyBinding::new(crate::primary_key!("a"), SelectAll, Some("TextInput")),
        KeyBinding::new(crate::primary_key!("v"), Paste, Some("TextInput")),
        KeyBinding::new(crate::primary_key!("c"), Copy, Some("TextInput")),
        KeyBinding::new(crate::primary_key!("x"), Cut, Some("TextInput")),
        KeyBinding::new("home", Home, Some("TextInput")),
        KeyBinding::new("end", End, Some("TextInput")),
        KeyBinding::new("enter", Submit, Some("TextInput")),
        KeyBinding::new("shift-enter", Newline, Some("TextInput")),
        KeyBinding::new("up", Up, Some("TextInput")),
        KeyBinding::new("down", Down, Some("TextInput")),
        KeyBinding::new("shift-up", SelectUp, Some("TextInput")),
        KeyBinding::new("shift-down", SelectDown, Some("TextInput")),
        KeyBinding::new("ctrl-cmd-space", ShowCharacterPalette, Some("TextInput")),
    ]);
}
