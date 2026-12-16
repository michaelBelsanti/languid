//! Replies in markdown, drawn the way the web chat draws them: paragraphs and lists `--s-3`
//! apart, headings in Comfortaa, code in a Block, quotes behind a hairline, links you can click.

use crate::theme::*;
use crate::zoom::px;
use gpui::{
    App, ElementId, FontStyle, FontWeight, IntoElement, ParentElement, RenderOnce, ScrollHandle,
    StrikethroughStyle, Styled, StyledText, TextRun, UnderlineStyle, Window, div, font, };
use pulldown_cmark::{Alignment, CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use std::ops::Range;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Marks {
    strong: bool,
    em: bool,
    code: bool,
    strike: bool,
    link: bool,
}

/// A run of text with its marks, and the links in it.
#[derive(Default, Debug, Clone)]
pub struct Inline {
    pub text: String,
    spans: Vec<(Range<usize>, Marks)>,
    pub links: Vec<(Range<usize>, String)>,
}

impl Inline {
    fn push(&mut self, s: &str, m: Marks) {
        let start = self.text.len();
        self.text.push_str(s);
        self.spans.push((start..self.text.len(), m));
    }

    fn is_empty(&self) -> bool {
        self.text.trim().is_empty()
    }
}

#[derive(Debug, Clone)]
pub enum Block {
    Para(Inline),
    Heading(u8, Inline),
    Code { language: Option<String>, text: String },
    Quote(Vec<Block>),
    List { start: Option<u64>, items: Vec<Vec<Block>> },
    Rule,
    Table { align: Vec<Alignment>, rows: Vec<Vec<Inline>> },
}

/// As in web chat, label a fence only with a short language name, never the rest of its info string.
fn language(kind: CodeBlockKind<'_>) -> Option<String> {
    let CodeBlockKind::Fenced(info) = kind else { return None };
    let name = info.split_whitespace().next()?;
    (name.len() <= 24 && name.as_bytes()[0].is_ascii_alphanumeric()
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b".+#_-".contains(&b)))
        .then(|| name.to_owned())
}

/// Where the parser is: a stack of open containers, each collecting blocks.
enum Frame {
    Root(Vec<Block>),
    Quote(Vec<Block>),
    List { start: Option<u64>, items: Vec<Vec<Block>> },
    Item(Vec<Block>),
}

impl Frame {
    fn blocks(&mut self) -> &mut Vec<Block> {
        match self {
            Frame::Root(b) | Frame::Quote(b) | Frame::Item(b) => b,
            // Text straight in a list (no item yet) can't happen in CommonMark; give it a home anyway.
            Frame::List { items, .. } => {
                if items.is_empty() {
                    items.push(vec![]);
                }
                items.last_mut().unwrap()
            }
        }
    }
}

pub fn parse(src: &str) -> Vec<Block> {
    let mut stack = vec![Frame::Root(vec![])];
    let mut inline: Option<Inline> = None;
    let mut heading: Option<u8> = None;
    let mut code = None;
    let mut marks = Marks::default();
    let mut outer_marks = vec![];
    let mut link_start: Vec<(usize, String)> = vec![];
    let mut table: Option<(Vec<Alignment>, Vec<Vec<Inline>>)> = None;

    // Flush loose inline text (a tight list item's text has no paragraph) as a paragraph.
    fn flush(stack: &mut [Frame], inline: &mut Option<Inline>, heading: &mut Option<u8>) {
        let level = heading.take();
        if let Some(i) = inline.take() {
            if !i.is_empty() {
                let b = match level {
                    Some(l) => Block::Heading(l, i),
                    None => Block::Para(i),
                };
                stack.last_mut().unwrap().blocks().push(b);
            }
        }
    }

    let opts = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH;
    for ev in Parser::new_ext(src, opts) {
        match ev {
            Event::Start(tag) => match tag {
                Tag::Paragraph => {
                    flush(&mut stack, &mut inline, &mut heading);
                    inline = Some(Inline::default());
                }
                Tag::Heading { level, .. } => {
                    flush(&mut stack, &mut inline, &mut heading);
                    heading = Some(match level {
                        HeadingLevel::H1 => 1,
                        HeadingLevel::H2 => 2,
                        _ => 3,
                    });
                    inline = Some(Inline::default());
                }
                Tag::CodeBlock(kind) => {
                    flush(&mut stack, &mut inline, &mut heading);
                    code = Some((language(kind), String::new()));
                }
                Tag::BlockQuote(_) => {
                    flush(&mut stack, &mut inline, &mut heading);
                    stack.push(Frame::Quote(vec![]));
                }
                Tag::List(start) => {
                    flush(&mut stack, &mut inline, &mut heading);
                    stack.push(Frame::List { start, items: vec![] });
                }
                Tag::Item => {
                    flush(&mut stack, &mut inline, &mut heading);
                    stack.push(Frame::Item(vec![]));
                }
                Tag::Emphasis | Tag::Strong | Tag::Strikethrough => {
                    outer_marks.push(marks);
                    match tag {
                        Tag::Emphasis => marks.em = true,
                        Tag::Strong => marks.strong = true,
                        _ => marks.strike = true,
                    }
                }
                Tag::Link { dest_url, .. } => {
                    marks.link = true;
                    let at = inline.as_ref().map(|i| i.text.len()).unwrap_or(0);
                    link_start.push((at, dest_url.to_string()));
                }
                Tag::Table(align) => {
                    flush(&mut stack, &mut inline, &mut heading);
                    table = Some((align, vec![]));
                }
                Tag::TableHead | Tag::TableRow => {
                    if let Some((_, rows)) = table.as_mut() {
                        rows.push(vec![]);
                    }
                }
                Tag::TableCell => inline = Some(Inline::default()),
                _ => {}
            },
            Event::End(tag) => match tag {
                TagEnd::Paragraph | TagEnd::Heading(_) => flush(&mut stack, &mut inline, &mut heading),
                TagEnd::CodeBlock => {
                    if let Some((language, mut text)) = code.take() {
                        // Drop just the line ending before the fence. Any blank lines are code.
                        if text.ends_with('\n') {
                            text.pop();
                        }
                        stack.last_mut().unwrap().blocks().push(Block::Code { language, text });
                    }
                }
                TagEnd::BlockQuote(_) => {
                    flush(&mut stack, &mut inline, &mut heading);
                    if let Some(Frame::Quote(b)) = stack.pop() {
                        stack.last_mut().unwrap().blocks().push(Block::Quote(b));
                    }
                }
                TagEnd::Item => {
                    flush(&mut stack, &mut inline, &mut heading);
                    if let Some(Frame::Item(b)) = stack.pop() {
                        if let Some(Frame::List { items, .. }) = stack.last_mut() {
                            items.push(b);
                        }
                    }
                }
                TagEnd::List(_) => {
                    flush(&mut stack, &mut inline, &mut heading);
                    if let Some(Frame::List { start, items }) = stack.pop() {
                        stack.last_mut().unwrap().blocks().push(Block::List { start, items });
                    }
                }
                TagEnd::Emphasis | TagEnd::Strong | TagEnd::Strikethrough => {
                    marks = outer_marks.pop().unwrap_or_default();
                }
                TagEnd::Link => {
                    marks.link = false;
                    if let (Some((start, url)), Some(i)) = (link_start.pop(), inline.as_mut()) {
                        let end = i.text.len();
                        if end > start {
                            i.links.push((start..end, url));
                        }
                    }
                }
                TagEnd::TableCell => {
                    if let (Some(i), Some(row)) = (inline.take(), table.as_mut().and_then(|(_, rows)| rows.last_mut())) {
                        row.push(i);
                    }
                }
                TagEnd::Table => {
                    if let Some((align, rows)) = table.take() {
                        stack.last_mut().unwrap().blocks().push(Block::Table { align, rows });
                    }
                }
                _ => {}
            },
            Event::Text(s) => {
                if let Some((_, text)) = code.as_mut() {
                    text.push_str(&s);
                } else {
                    inline.get_or_insert_with(Inline::default).push(&s, marks);
                }
            }
            Event::Code(s) => inline.get_or_insert_with(Inline::default).push(&s, Marks { code: true, ..marks }),
            Event::SoftBreak => inline.get_or_insert_with(Inline::default).push(" ", marks),
            Event::HardBreak => inline.get_or_insert_with(Inline::default).push("\n", marks),
            Event::Rule => {
                flush(&mut stack, &mut inline, &mut heading);
                stack.last_mut().unwrap().blocks().push(Block::Rule);
            }
            Event::Html(s) | Event::InlineHtml(s) => inline.get_or_insert_with(Inline::default).push(&s, marks),
            _ => {}
        }
    }
    flush(&mut stack, &mut inline, &mut heading);
    while stack.len() > 1 {
        let f = stack.pop().unwrap();
        let parent = stack.last_mut().unwrap().blocks();
        match f {
            Frame::Quote(b) => parent.push(Block::Quote(b)),
            Frame::Item(b) => parent.extend(b),
            Frame::List { start, items } => parent.push(Block::List { start, items }),
            Frame::Root(b) => parent.extend(b),
        }
    }
    match stack.pop() {
        Some(Frame::Root(b)) => b,
        _ => vec![],
    }
}

// ---- Drawing -------------------------------------------------------------------------------

/// What a Copy button does, and which one was just used (it shows a check for a moment).
#[derive(Clone)]
pub struct Copier {
    pub highlight: Option<regex::Regex>,
    pub copied: Option<String>,
    /// The mouse selection now (which text, what range), to draw it.
    pub selection: Option<(String, Range<usize>)>,
    /// Where focus goes on a selection, so Cmd+C copies it.
    pub focus: gpui::FocusHandle,
    pub copy: std::rc::Rc<dyn Fn(String, String, &mut App)>,
}

fn block_button(id: ElementId, label: &'static str, t: Theme) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .role(gpui::Role::Button)
        .aria_label(label)
        .focusable()
        .tab_stop(true)
        .flex()
        .flex_none()
        .items_center()
        .gap(px(S1))
        .px(px(S2))
        .h(px(28.))
        .rounded_full()
        .border_1()
        .border_color(gpui::transparent_black())
        .font_family(SANS)
        .text_size(px(T_SM))
        .whitespace_nowrap()
        .text_color(t.muted)
        .cursor_pointer()
        .hover(move |s| s.text_color(t.fg).border_color(t.fg))
        .focus_visible(move |s| s.text_color(t.fg).border_color(t.fg))
}

impl Copier {
    /// A Copy button: the copy icon alone, then the check for a moment (Cameron, 2026-12-16: no word, "People know
    /// what it means by now"). Its name is its label and tooltip. Square, so it keeps its width when it turns.
    pub fn button(&self, key: String, text: String, t: Theme) -> gpui::Stateful<gpui::Div> {
        let done = self.copied.as_deref() == Some(key.as_str());
        let copy = self.copy.clone();
        let label = if done { "Copied" } else { "Copy" };
        block_button(ElementId::Name(format!("copy:{key}").into()), label, t)
            .w(px(28.))
            .px(px(0.))
            .justify_center()
            .tooltip(move |_, cx| cx.new(|_| crate::ComposerTip(label)).into())
            .child(gpui::svg().path(if done { "copied.svg" } else { "copy.svg" }).size(px(16.)).text_color(t.muted))
            .on_click(move |_, _, cx| copy(key.clone(), text.clone(), cx))
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Face {
    Body,
    Heading,
    TableHead,
    Code,
}

fn styled(i: &Inline, t: Theme, face: Face) -> (String, Vec<TextRun>) {
    let mut display = i.text.clone();
    let mut out = Vec::with_capacity(i.spans.len());
    for (range, m) in &i.spans {
        // Keep the source for Cmd+C. ASCII case changes preserve every byte offset for links
        // and hit testing, including when a header also contains Unicode or inline code.
        if face == Face::TableHead && !m.code {
            display[range.clone()].make_ascii_uppercase();
        }
        let mut f = font(match face {
            Face::Code => MONO,
            _ if m.code => MONO,
            Face::Heading => DISPLAY,
            _ => SANS,
        });
        if m.strong || face == Face::TableHead {
            f.weight = FontWeight::MEDIUM;
        }
        if m.em {
            f.style = FontStyle::Italic;
        }
        out.push(TextRun {
            len: range.len(),
            font: f,
            color: if face == Face::TableHead { t.muted } else { t.fg },
            background_color: m.code.then_some(t.code),
            underline: m.link.then_some(UnderlineStyle { thickness: px(1.), color: Some(t.muted), wavy: false }),
            strikethrough: m.strike.then_some(StrikethroughStyle { thickness: px(1.), color: Some(t.fg) }),
        });
    }
    (display, out)
}

/// Text selected with the mouse in a reply: which run of text, and from where to where. One
/// paragraph (or cell, or heading) at a time. Cmd+C copies it.
#[derive(Default)]
pub struct Selection {
    pub key: Option<String>,
    anchor: usize,
    head: usize,
    dragging: bool,
    text: String,
}

impl gpui::Global for Selection {}

impl Selection {
    fn range(&self) -> Range<usize> {
        self.anchor.min(self.head)..self.anchor.max(self.head)
    }

    /// The selected text, if any.
    pub fn selected(&self) -> Option<String> {
        let r = self.range();
        (self.key.is_some() && !r.is_empty()).then(|| self.text.get(r).unwrap_or("").to_string())
    }

    /// What to draw: the selected text's key and range.
    pub fn shown(cx: &App) -> Option<(String, Range<usize>)> {
        let s = cx.global::<Selection>();
        s.key.clone().map(|k| (k, s.range()))
    }

    pub fn clear(&mut self) {
        self.key = None;
        self.dragging = false;
    }
}

/// The word around an index.
fn word_at(text: &str, i: usize) -> Range<usize> {
    use unicode_segmentation::UnicodeSegmentation;
    for (start, w) in text.split_word_bound_indices() {
        if i >= start && i < start + w.len() {
            return start..start + w.len();
        }
    }
    i..i
}

/// Paint the selection's background over the runs.
fn with_selection(runs: Vec<TextRun>, sel: Range<usize>, color: gpui::Hsla) -> Vec<TextRun> {
    if sel.is_empty() {
        return runs;
    }
    let mut out = vec![];
    let mut at = 0;
    for r in runs {
        let (start, end) = (at, at + r.len);
        at = end;
        // Split this run at the selection's edges.
        let cuts = [start, sel.start.clamp(start, end), sel.end.clamp(start, end), end];
        for w in cuts.windows(2) {
            if w[1] > w[0] {
                let inside = w[0] >= sel.start && w[1] <= sel.end;
                out.push(TextRun { len: w[1] - w[0], background_color: if inside { Some(color) } else { r.background_color }, ..r.clone() });
            }
        }
    }
    out
}

/// A run of text you can select with the mouse (drag; double-click for a word, three for all),
/// with its links clickable.
fn inline_el(id: String, i: &Inline, t: Theme, face: Face, copier: &Copier) -> gpui::Stateful<gpui::Div> {
    let (display, mut runs) = styled(i, t, face);
    // Use original byte offsets, including when the case fold changes byte length.
    if let Some(m) = copier.highlight.as_ref().and_then(|re| re.find(&display)) {
        runs = with_selection(runs, m.range(), t.selection);
    }
    if let Some((key, range)) = &copier.selection {
        // A streaming reply can reparse under the same key. Never split a new UTF-8 character.
        if *key == id && display.get(range.clone()).is_some() {
            runs = with_selection(runs, range.clone(), t.selection);
        }
    }
    let styled = StyledText::new(display).with_runs(runs);
    let layout = styled.layout().clone();
    let (l1, l2, l3) = (layout.clone(), layout.clone(), layout);
    let (k1, k2) = (id.clone(), id.clone());
    let text = i.text.clone();
    let links = i.links.clone();
    let focus = copier.focus.clone();
    let index = |l: &gpui::TextLayout, p| match l.index_for_position(p) {
        Ok(i) | Err(i) => i,
    };
    div()
        .id(ElementId::Name(id.into()))
        .cursor(gpui::CursorStyle::IBeam)
        .child(styled)
        .on_mouse_down(gpui::MouseButton::Left, move |e, window, cx| {
            let i = index(&l1, e.position);
            let (a, h) = match e.click_count {
                1 => (i, i),
                2 => {
                    let w = word_at(&text, i);
                    (w.start, w.end)
                }
                _ => (0, text.len()),
            };
            *cx.global_mut::<Selection>() = Selection { key: Some(k1.clone()), anchor: a, head: h, dragging: e.click_count == 1, text: text.clone() };
            // Cmd+C copies the selection, not the message box.
            window.focus(&focus, cx);
            window.refresh();
        })
        .on_mouse_move(move |e, window, cx| {
            let sel = cx.global::<Selection>();
            if sel.dragging && sel.key.as_deref() == Some(k2.as_str()) && e.pressed_button == Some(gpui::MouseButton::Left) {
                let i = index(&l2, e.position);
                cx.global_mut::<Selection>().head = i;
                window.refresh();
            }
        })
        .on_mouse_up(gpui::MouseButton::Left, move |e, _, cx| {
            let sel = cx.global_mut::<Selection>();
            sel.dragging = false;
            if sel.range().is_empty() {
                let i = index(&l3, e.position);
                if let Some((_, url)) = links.iter().find(|(r, _)| r.contains(&i)) {
                    if url.starts_with("https://") || url.starts_with("http://") {
                        let _ = open::that_detached(url);
                    }
                }
            }
        })
}

/// Plain text you can select, such as your own messages.
pub fn selectable(id: String, text: &str, t: Theme, copier: &Copier) -> gpui::Stateful<gpui::Div> {
    let mut i = Inline::default();
    i.push(text, Marks::default());
    inline_el(id, &i, t, Face::Body, copier)
}

/// Only the contents scroll. The language and buttons stay above the first line, even
/// when scrolled all the way to the right. GPUI keeps this state for the visible block.
#[derive(Default)]
struct BlockState {
    scroll: ScrollHandle,
    wrapped: bool,
}

struct CodeTools {
    language: Option<String>,
    copy: gpui::Stateful<gpui::Div>,
}

#[derive(IntoElement)]
struct WideBlock {
    id: String,
    t: Theme,
    body: gpui::Div,
    code: Option<CodeTools>,
}

impl RenderOnce for WideBlock {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let Self { id, t, body, code } = self;
        let key = ElementId::Name(format!("block:{id}").into());
        let state = window.use_keyed_state(key.clone(), cx, |_, _| BlockState::default());
        let scroll = state.read(cx).scroll.clone();
        let wide = scroll.max_offset().x > px(0.);
        let mut block = div().id(key).min_w_0();
        let mut pane = div().flex().min_w_0();
        let mut body = body.flex_none();
        if let Some(CodeTools { language, copy }) = code {
            let wrapped = state.read(cx).wrapped;
            let mut toolbar = div()
                .flex()
                .items_center()
                .gap(px(S1))
                .py(px(S1))
                .pl(px(S4))
                .pr(px(S2))
                .border_b_1()
                .border_color(t.line)
                .child(div().flex_1().min_w_0().truncate().text_size(px(T_XS)).text_color(t.muted)
                    .font_family(MONO).child(language.unwrap_or_default()));
            if wide || wrapped {
                let label = if wrapped { "Unwrap" } else { "Wrap" };
                toolbar = toolbar.child(block_button("wrap".into(), label, t).child(label).on_click(move |_, _, cx| {
                    state.update(cx, |s, cx| {
                        s.wrapped = !s.wrapped;
                        cx.notify();
                    });
                }));
            }
            block = block.bg(t.code).rounded(px(R_BLOCK)).child(toolbar.child(copy));
            pane = pane.px(px(S4)).py(px(S3)).text_size(px(T_SM)).line_height(px(22.));
            // Wrapping only changes layout. The selection, Copy and the parser share the same text.
            body = if wrapped { body.w_full().whitespace_normal() } else { body.whitespace_nowrap() };
        }
        let measured = scroll.clone();
        block.child(pane
            .on_children_prepainted(move |_, window, _| {
                // Recheck after layout on first draw, resize and each chunk of a streaming reply.
                if wide != (measured.max_offset().x > px(0.)) {
                    window.request_animation_frame();
                }
            })
            .id("contents")
            .overflow_x_scroll()
            .restrict_scroll_to_axis()
            .track_scroll(&scroll)
            .border_1()
            .border_color(gpui::transparent_black())
            .when(wide, |d| d.focusable().tab_stop(true).focus_visible(move |s| s.border_color(t.fg))
                .on_key_down(move |e, window, cx| {
                    let mut offset = scroll.offset();
                    match e.keystroke.key.as_str() {
                        "left" => offset.x += px(S6),
                        "right" => offset.x -= px(S6),
                        _ => return,
                    }
                    scroll.set_offset(offset);
                    window.refresh();
                    cx.stop_propagation();
                }))
            .child(body))
    }
}

/// Draw blocks; `key` keeps element ids unique within the window.
pub fn render(blocks: &[Block], t: Theme, key: &str, copier: &Copier) -> gpui::Div {
    let mut out = div().flex().flex_col().gap(px(S3)).min_w_0();
    for (n, b) in blocks.iter().enumerate() {
        let id = format!("{key}.{n}");
        out = out.child(match b {
            Block::Para(i) => match tile_page(&i.text) {
                Some(page) => tile_card(id, page, t),
                None => div().child(inline_el(id, i, t, Face::Body, copier)),
            },
            Block::Heading(level, i) => div()
                .when(n > 0, |d| d.pt(px(S2)))
                .text_size(px(match level {
                    1 => D_MD,
                    2 => D_SM,
                    _ => T_LG,
                }))
                .child(inline_el(id, i, t, Face::Heading, copier)),
            Block::Code { language, text } => {
                let mut i = Inline::default();
                i.push(text, Marks::default());
                let body = div().child(inline_el(id.clone(), &i, t, Face::Code, copier));
                let copy = copier.button(id.clone(), i.text, t);
                div().min_w_0().child(WideBlock {
                    id, t, body, code: Some(CodeTools { language: language.clone(), copy }),
                })
            }
            Block::Quote(inner) => div()
                .pl(px(S4))
                .border_l_2()
                .border_color(t.line)
                .text_color(t.ink2)
                .child(render(inner, t, &id, copier)),
            Block::List { start, items } => {
                let mut list = div().flex().flex_col().gap(px(S1));
                for (k, item) in items.iter().enumerate() {
                    let marker = match start {
                        Some(s) => format!("{}.", s + k as u64),
                        None => "•".into(),
                    };
                    list = list.child(
                        div()
                            .flex()
                            .gap(px(S2))
                            .child(div().flex_none().min_w(px(16.)).text_color(t.muted).child(marker))
                            .child(div().flex_1().min_w_0().child(render(item, t, &format!("{id}.{k}"), copier).gap(px(S2)))),
                    );
                }
                list
            }
            Block::Rule => div().h(px(1.)).bg(t.hair),
            Block::Table { align, rows } => {
                let mut table = div().flex().flex_col().w_full().min_w(px(80. * align.len() as f32)).text_size(px(T_SM));
                for (r, row) in rows.iter().enumerate() {
                    let face = if r == 0 { Face::TableHead } else { Face::Body };
                    let mut line = div().flex()
                        .when(r == 0, |d| d.text_size(px(T_XS)))
                        .when(r + 1 < rows.len(), |d| d.border_b_1().border_color(if r == 0 { t.line } else { t.hair }));
                    for (c, cell) in row.iter().enumerate() {
                        // Position the selectable element itself: GPUI's text-align affects paint
                        // but not index_for_position, so it would shift links away from their targets.
                        let slot = div().flex_1().min_w_0().flex().flex_col().py(px(S2))
                            .when(c + 1 < row.len(), |d| d.pr(px(S4)));
                        let slot = match align.get(c) {
                            Some(Alignment::Right) => slot.items_end(),
                            Some(Alignment::Center) => slot.items_center(),
                            _ => slot.items_start(),
                        };
                        line = line.child(slot.child(inline_el(format!("{id}.{r}.{c}"), cell, t, face, copier).max_w_full()));
                    }
                    table = table.child(line);
                }
                div().min_w_0().child(WideBlock { id, t, body: table, code: None })
            }
        });
    }
    out
}

use gpui::prelude::{FluentBuilder as _, InteractiveElement as _, StatefulInteractiveElement as _};

/// A Web Tile's page, when a paragraph is only a tile's `at://<did>/ing.dasl.masl/<rkey>` URI.
/// Web chat runs the tile in place; this app has no web view, so it offers the tile's page
/// (the address src/tiles.ts tilePageUrl gives) to open in the browser instead.
fn tile_page(text: &str) -> Option<String> {
    let rest = text.trim().strip_prefix("at://")?;
    let (did, rkey) = rest.split_once("/ing.dasl.masl/")?;
    let did_ok = did.starts_with("did:") && did.len() <= 204
        && did.bytes().all(|b| b.is_ascii_alphanumeric() || b".:_%-".contains(&b));
    let rkey_ok = !rkey.is_empty() && rkey.len() <= 512
        && rkey.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:~-".contains(&b));
    (did_ok && rkey_ok).then(|| format!("https://appmosphe.re/@{did}/{rkey}"))
}

fn tile_card(id: String, page: String, t: Theme) -> gpui::Div {
    div().child(
        div()
            .id(ElementId::Name(format!("{id}.tile").into()))
            .flex()
            .items_center()
            .justify_between()
            .gap(px(S3))
            .px(px(S4))
            .py(px(S3))
            .rounded(px(R_BLOCK))
            .border_1()
            .border_color(t.line)
            .cursor_pointer()
            .hover(move |s| s.bg(t.tint))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .min_w_0()
                    .child(div().text_size(px(T_SM)).text_color(t.fg).child("Web Tile"))
                    .child(div().text_size(px(T_XS)).text_color(t.muted).child("Runs in your browser")),
            )
            .child(div().flex_none().text_size(px(T_SM)).text_color(t.fg).child("Open"))
            .on_click(move |_, _, _| {
                let _ = open::that_detached(&page);
            }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tile_uri_alone_opens_its_page() {
        assert_eq!(
            tile_page(" at://did:plc:abc123/ing.dasl.masl/3lxyz \n").as_deref(),
            Some("https://appmosphe.re/@did:plc:abc123/3lxyz")
        );
        assert_eq!(tile_page("see at://did:plc:abc/ing.dasl.masl/x"), None);
        assert_eq!(tile_page("at://did:plc:abc/app.bsky.feed.post/x"), None);
        assert_eq!(tile_page("at://did:plc:abc/ing.dasl.masl/"), None);
        assert_eq!(tile_page("at://did:plc:abc/ing.dasl.masl/a b"), None);
    }

    #[test]
    fn lists_bold_and_code() {
        let b = parse("Split it:\n\n- **ops** — `just deploy`\n- **colibri**\n\nDone.");
        assert_eq!(b.len(), 3);
        let Block::List { start: None, items } = &b[1] else { panic!("{b:?}") };
        assert_eq!(items.len(), 2);
        let Block::Para(i) = &items[0][0] else { panic!() };
        assert_eq!(i.text, "ops — just deploy");
        assert_eq!(i.spans[0].1.strong, true);
        assert!(i.spans.iter().any(|(r, m)| m.code && &i.text[r.clone()] == "just deploy"));
    }

    #[test]
    fn links_headings_quotes_fences() {
        let b = parse("## Plan\n\nSee [the docs](https://languid.ai/docs).\n\n> quoted\n\n```sh\nls\n```");
        assert!(matches!(&b[0], Block::Heading(2, i) if i.text == "Plan"));
        let Block::Para(p) = &b[1] else { panic!() };
        assert_eq!(p.links, vec![(4..12, "https://languid.ai/docs".to_string())]);
        assert!(matches!(&b[2], Block::Quote(q) if q.len() == 1));
        assert!(matches!(&b[3], Block::Code { language: Some(lang), text } if lang == "sh" && text == "ls"));
    }

    #[test]
    fn fence_preserves_copy_text_and_only_labels_the_language() {
        let body = format!("  print(\"🐌\")  \n\t{}\n\n", "x".repeat(400));
        let b = parse(&format!("~~~c++ title=example.cpp\n{body}\n~~~"));
        let [Block::Code { language, text }] = b.as_slice() else { panic!("{b:?}") };
        assert_eq!(language.as_deref(), Some("c++"));
        assert_eq!(text, &body);
        let mut i = Inline::default();
        i.push(text, Marks::default());
        let (display, runs) = styled(&i, Theme::light(), Face::Code);
        assert_eq!(display, body);
        assert_eq!(runs[0].font.family.as_ref(), MONO);
        let selection = Selection { key: Some("code".into()), anchor: body.len(), head: 2, text: i.text, ..Default::default() };
        assert_eq!(selection.selected().as_deref(), Some(&body[2..]));
    }

    #[test]
    fn incomplete_and_unlabelled_code() {
        let b = parse("```rust\r\nlet x = 1;\r\nlet y =");
        assert!(matches!(&b[0], Block::Code { language: Some(lang), text } if lang == "rust" && text == "let x = 1;\nlet y ="));
        for src in ["    hi", "```\nhi\n```", "```<tag>\nhi\n```", "~~~abcdefghijklmnopqrstuvwxyz\nhi\n~~~"] {
            let b = parse(src);
            assert!(matches!(&b[0], Block::Code { language: None, text } if text == "hi"), "{b:?}");
        }
    }

    #[test]
    fn table_alignment_and_header_case_preserve_links_code_and_selection() {
        let b = parse("| 🐌 [file](https://example.org) `aB` | status | count |\n| :-- | :-: | --: |\n| a\\|b | **ok** | 12 |\n| c | | |");
        let [Block::Table { align, rows }] = b.as_slice() else { panic!("{b:?}") };
        assert_eq!(align, &[Alignment::Left, Alignment::Center, Alignment::Right]);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1][0].text, "a|b");
        assert!(rows[1][1].spans[0].1.strong);
        assert!(rows[2][2].is_empty());
        let head = &rows[0][0];
        let (display, runs) = styled(head, Theme::dark(), Face::TableHead);
        assert_eq!(display, "🐌 FILE aB");
        assert_eq!(head.text, "🐌 file aB");
        let link = head.links[0].0.clone();
        assert_eq!(&head.text[link.clone()], "file");
        assert_eq!(&display[link.clone()], "FILE");
        let selected = with_selection(runs, link, Theme::dark().selection);
        assert!(selected.iter().any(|r| r.underline.is_some() && r.background_color == Some(Theme::dark().selection)));
        StyledText::new(display).with_runs(selected);
    }

    #[test]
    fn empty_heading_and_nested_emphasis_do_not_leak() {
        let b = parse("##\n\n**one __two__ three** four");
        let [Block::Para(p)] = b.as_slice() else { panic!("{b:?}") };
        assert!(p.spans.iter().any(|(r, m)| m.strong && p.text[r.clone()].contains("three")));
        assert!(!p.spans.last().unwrap().1.strong);
    }

    #[test]
    fn numbered_and_nested() {
        let b = parse("1. one\n   - a\n2. two");
        let Block::List { start: Some(1), items } = &b[0] else { panic!("{b:?}") };
        assert_eq!(items.len(), 2);
        assert!(matches!(&items[0][1], Block::List { start: None, .. }));
    }
}
