//! Foot and shell (docs/design-system.md) as GPUI colours and sizes. Ink and paper: no colour,
//! no shadows, no tinted cards; space separates things and hairlines divide rows.

use gpui::{App, Global, Hsla, Rgba, WindowAppearance, rgb, rgba};

#[derive(Clone, Copy)]
pub struct Theme {
    /// Paper: the page.
    pub bg: Hsla,
    /// Ink: text, the agent's replies, glyphs, the one filled button.
    pub fg: Hsla,
    /// Body copy and descriptions.
    pub ink2: Hsla,
    /// Meta, times, labels, control outlines.
    pub muted: Hsla,
    /// The idle shell, placeholders.
    pub faint: Hsla,
    /// Control and field edges.
    pub line: Hsla,
    /// Hairlines between rows.
    pub hair: Hsla,
    /// The fill under code, only.
    pub code: Hsla,
    /// The owner's own messages.
    pub tint: Hsla,
    /// The current item in a list or the rail; hover.
    pub tint2: Hsla,
    /// Errors only.
    pub red: Hsla,
    pub selection: Hsla,
}

fn c(x: Rgba) -> Hsla {
    x.into()
}

impl Theme {
    pub fn light() -> Self {
        Self {
            bg: c(rgb(0xfaf9f6)),
            fg: c(rgb(0x1c1a17)),
            ink2: c(rgb(0x2f2c28)),
            muted: c(rgb(0x59544d)),
            faint: c(rgb(0x7a746b)),
            line: c(rgb(0xd6d0c5)),
            hair: c(rgb(0xe9e5de)),
            code: c(rgb(0xf1eee8)),
            tint: c(rgba(0x1c1a170a)),
            tint2: c(rgba(0x1c1a1712)),
            red: c(rgb(0x8f2d1f)),
            selection: c(rgba(0x1c1a1726)),
        }
    }

    pub fn dark() -> Self {
        Self {
            bg: c(rgb(0x131210)),
            fg: c(rgb(0xece8e1)),
            ink2: c(rgb(0xece8e1)),
            muted: c(rgb(0xaba59b)),
            faint: c(rgb(0x706b64)),
            line: c(rgb(0x3a3631)),
            hair: c(rgb(0x2a2724)),
            code: c(rgb(0x1d1b18)),
            tint: c(rgba(0xece8e10d)),
            tint2: c(rgba(0xece8e117)),
            red: c(rgb(0xd98b7a)),
            selection: c(rgba(0xece8e133)),
        }
    }

    pub fn for_appearance(a: WindowAppearance) -> Self {
        match a {
            WindowAppearance::Dark | WindowAppearance::VibrantDark => Self::dark(),
            _ => Self::light(),
        }
    }
}

impl Global for Theme {}

pub fn theme(cx: &App) -> Theme {
    *cx.global::<Theme>()
}

/// Comfortaa: headings, agent names, the wordmark.
pub const DISPLAY: &str = "Comfortaa";
/// Libre Franklin: everything else.
pub const SANS: &str = "Libre Franklin";

/// The system's monospace, for code.
pub const MONO: &str = if cfg!(target_os = "macos") {
    "Menlo"
} else if cfg!(target_os = "windows") {
    "Consolas"
} else {
    "DejaVu Sans Mono"
};

// Type scale (px).
pub const T_XS: f32 = 12.;
pub const T_SM: f32 = 14.;
pub const T_MD: f32 = 16.;
pub const T_LG: f32 = 18.;
pub const D_SM: f32 = 20.;
pub const D_MD: f32 = 24.;

// Spacing steps (px): 4 · 8 · 12 · 16 · 24 · 32 · 48.
pub const S1: f32 = 4.;
pub const S2: f32 = 8.;
pub const S3: f32 = 12.;
pub const S4: f32 = 16.;
pub const S5: f32 = 24.;
pub const S6: f32 = 32.;

pub const CONTROL: f32 = 32.;
pub const R_PANEL: f32 = 18.;
pub const R_BLOCK: f32 = 12.;

/// The fonts Languid's web app serves (src/fonts), embedded.
pub fn load_fonts(cx: &App) {
    let fonts: Vec<std::borrow::Cow<'static, [u8]>> = vec![
        include_bytes!("../../src/fonts/comfortaa-400.ttf").as_slice().into(),
        include_bytes!("../../src/fonts/libre-franklin-400.ttf").as_slice().into(),
        include_bytes!("../../src/fonts/libre-franklin-500.ttf").as_slice().into(),
        include_bytes!("../assets/fonts/libre-franklin-italic-400.ttf").as_slice().into(),
        include_bytes!("../assets/fonts/libre-franklin-italic-500.ttf").as_slice().into(),
    ];
    if let Err(e) = cx.text_system().add_fonts(fonts) {
        eprintln!("languid-desktop: couldn't load fonts: {e:#}");
    }
}

/// A shortcut with the primary modifier: Cmd on macOS, Ctrl elsewhere.
#[macro_export]
macro_rules! primary_key {
    ($k:literal) => {
        if cfg!(target_os = "macos") { concat!("cmd-", $k) } else { concat!("ctrl-", $k) }
    };
}
