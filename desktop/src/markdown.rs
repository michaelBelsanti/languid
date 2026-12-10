//! Replies in markdown, drawn the way the web chat draws them: paragraphs and lists `--s-3`
//! apart, headings in Comfortaa, code in a Block, quotes behind a hairline, links you can click.

use crate::theme::*;
use gpui::{
    App, ElementId, FontStyle, FontWeight, ParentElement,
    StrikethroughStyle, Styled, StyledText, TextRun, UnderlineStyle, div, font, px,
};
use pulldown_cmark::{Event, HeadingLevel, Options, Parser, Tag, TagEnd};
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
    Code(String),
    Quote(Vec<Block>),
    List { start: Option<u64>, items: Vec<Vec<Block>> },
    Rule,
    Table(Vec<Vec<Inline>>),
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
    let mut code: Option<String> = None;
    let mut marks = Marks::default();
    let mut link_start: Vec<(usize, String)> = vec![];
    let mut table: Option<Vec<Vec<Inline>>> = None;

    // Flush loose inline text (a tight list item's text has no paragraph) as a paragraph.
    fn flush(stack: &mut [Frame], inline: &mut Option<Inline>, heading: &mut Option<u8>) {
        if let Some(i) = inline.take() {
            if !i.is_empty() {
                let b = match heading.take() {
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
                Tag::CodeBlock(_) => {
                    flush(&mut stack, &mut inline, &mut heading);
                    code = Some(String::new());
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
                Tag::Emphasis => marks.em = true,
                Tag::Strong => marks.strong = true,
                Tag::Strikethrough => marks.strike = true,
                Tag::Link { dest_url, .. } => {
                    marks.link = true;
                    let at = inline.as_ref().map(|i| i.text.len()).unwrap_or(0);
                    link_start.push((at, dest_url.to_string()));
                }
                Tag::Table(_) => {
                    flush(&mut stack, &mut inline, &mut heading);
                    table = Some(vec![]);
                }
                Tag::TableHead | Tag::TableRow => {
                    if let Some(t) = table.as_mut() {
                        t.push(vec![]);
                    }
                }
                Tag::TableCell => inline = Some(Inline::default()),
                _ => {}
            },
            Event::End(tag) => match tag {
                TagEnd::Paragraph | TagEnd::Heading(_) => flush(&mut stack, &mut inline, &mut heading),
                TagEnd::CodeBlock => {
                    if let Some(c) = code.take() {
                        stack.last_mut().unwrap().blocks().push(Block::Code(c.trim_end_matches('\n').to_string()));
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
                TagEnd::Emphasis => marks.em = false,
                TagEnd::Strong => marks.strong = false,
                TagEnd::Strikethrough => marks.strike = false,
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
                    if let (Some(i), Some(row)) = (inline.take(), table.as_mut().and_then(|t| t.last_mut())) {
                        row.push(i);
                    }
                }
                TagEnd::Table => {
                    if let Some(t) = table.take() {
                        stack.last_mut().unwrap().blocks().push(Block::Table(t));
                    }
                }
                _ => {}
            },
            Event::Text(s) => {
                if let Some(c) = code.as_mut() {
                    c.push_str(&s);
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

/// What a Copy button does, and which one was just used (it says Copied for a moment).
#[derive(Clone)]
pub struct Copier {
    pub copied: Option<String>,
    /// The mouse selection now (which text, what range), to draw it.
    pub selection: Option<(String, Range<usize>)>,
    /// Where focus goes on a selection, so Cmd+C copies it.
    pub focus: gpui::FocusHandle,
    pub copy: std::rc::Rc<dyn Fn(String, String, &mut App)>,
}

impl Copier {
    /// A Copy button: the copy icon and "Copy", then the check and "Copied" (Foot and shell's Block).
    pub fn button(&self, key: String, text: String, t: Theme) -> gpui::Stateful<gpui::Div> {
        let done = self.copied.as_deref() == Some(key.as_str());
        let copy = self.copy.clone();
        div()
            .id(ElementId::Name(format!("copy:{key}").into()))
            .flex()
            .items_center()
            .gap(px(S1))
            .px(px(S2))
            .h(px(24.))
            .rounded_full()
            .text_size(px(T_XS))
            .text_color(t.muted)
            .cursor_pointer()
            .hover(move |s| s.text_color(t.fg))
            .child(gpui::svg().path(if done { "copied.svg" } else { "copy.svg" }).size(px(14.)).text_color(t.muted))
            .child(if done { "Copied" } else { "Copy" })
            .on_click(move |_, _, cx| copy(key.clone(), text.clone(), cx))
    }
}

fn runs(i: &Inline, t: Theme, base_family: &'static str) -> Vec<TextRun> {
    let mut out = Vec::new();
    let mut at = 0;
    for (range, m) in &i.spans {
        if range.start > at {
            out.push(plain(range.start - at, t, base_family));
        }
        let m = *m;
        let mut f = font(if m.code { MONO } else { base_family });
        if m.strong {
            f.weight = FontWeight::MEDIUM;
        }
        if m.em {
            f.style = FontStyle::Italic;
        }
        out.push(TextRun {
            len: range.len(),
            font: f,
            color: t.fg,
            background_color: m.code.then_some(t.code),
            underline: m.link.then_some(UnderlineStyle { thickness: px(1.), color: Some(t.muted), wavy: false }),
            strikethrough: m.strike.then_some(StrikethroughStyle { thickness: px(1.), color: Some(t.fg) }),
        });
        at = range.end;
    }
    if i.text.len() > at {
        out.push(plain(i.text.len() - at, t, base_family));
    }
    out
}

fn plain(len: usize, t: Theme, family: &'static str) -> TextRun {
    TextRun { len, font: font(family), color: t.fg, background_color: None, underline: None, strikethrough: None }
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
fn inline_el(id: String, i: &Inline, t: Theme, family: &'static str, copier: &Copier) -> gpui::Stateful<gpui::Div> {
    let mut runs = runs(i, t, family);
    if let Some((key, range)) = &copier.selection {
        if *key == id {
            runs = with_selection(runs, range.clone(), t.selection);
        }
    }
    let styled = StyledText::new(i.text.clone()).with_runs(runs);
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
    inline_el(id, &i, t, SANS, copier)
}

/// Draw blocks; `key` keeps element ids unique within the window.
pub fn render(blocks: &[Block], t: Theme, key: &str, copier: &Copier) -> gpui::Div {
    let mut out = div().flex().flex_col().gap(px(S3)).min_w_0();
    for (n, b) in blocks.iter().enumerate() {
        let id = format!("{key}.{n}");
        out = out.child(match b {
            Block::Para(i) => div().child(inline_el(id, i, t, SANS, copier)),
            Block::Heading(level, i) => div()
                .when(n > 0, |d| d.pt(px(S2)))
                .text_size(px(match level {
                    1 => D_MD,
                    2 => D_SM,
                    _ => T_LG,
                }))
                .child(inline_el(id, i, t, DISPLAY, copier)),
            Block::Code(c) => div()
                .relative()
                .bg(t.code)
                .rounded(px(R_BLOCK))
                .px(px(S4))
                .py(px(S3))
                .pr(px(80.))
                .font_family(MONO)
                .text_size(px(T_SM))
                .child(c.clone())
                .child(div().absolute().top(px(6.)).right(px(6.)).font_family(SANS).child(copier.button(id.clone(), c.clone(), t))),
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
            Block::Table(rows) => {
                let mut table = div().flex().flex_col().text_size(px(T_SM));
                for (r, row) in rows.iter().enumerate() {
                    let mut line = div().flex().border_b_1().border_color(t.hair);
                    for (c, cell) in row.iter().enumerate() {
                        line = line.child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .px(px(S2))
                                .py(px(S2))
                                .when(r == 0, |d| d.font_weight(FontWeight::MEDIUM))
                                .child(inline_el(format!("{id}.{r}.{c}"), cell, t, SANS, copier)),
                        );
                    }
                    table = table.child(line);
                }
                table
            }
        });
    }
    out
}

use gpui::prelude::{FluentBuilder as _, InteractiveElement as _, StatefulInteractiveElement as _};

#[cfg(test)]
mod tests {
    use super::*;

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
        assert!(matches!(&b[3], Block::Code(c) if c == "ls"));
    }

    #[test]
    fn numbered_and_nested() {
        let b = parse("1. one\n   - a\n2. two");
        let Block::List { start: Some(1), items } = &b[0] else { panic!("{b:?}") };
        assert_eq!(items.len(), 2);
        assert!(matches!(&items[0][1], Block::List { start: None, .. }));
    }
}
