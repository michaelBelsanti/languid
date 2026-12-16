// Shared HTML/CSS assets, SVG icons, layout tokens, headers, and agent navigation helpers.

import crypto from 'node:crypto'
import fs from 'node:fs'
import { CHANGE_CARD_CSS } from './change-card.ts'
import { MACHINE_CARD_CSS } from './machine-card.ts'
import { INBOX_PATH, THREAD_PATH } from './nav-paths.ts'
import { RECORD_CARD_CSS } from './record-card.ts'

export interface Page {
  status: number
  headers: Record<string, string | string[]>
  body: string
}

/**
 * The snail: one line from tail to head, a spiral shell, two stalks. Drawn for languid, 64x64. The
 * stalks end in their round caps; dots on the tips, wider than the stroke, left a step on each.
 */
export const SNAIL_ATTRS = 'viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"'
/**
 * The header's viewBox: SNAIL_ATTRS's cropped to the ink (strokes included), which sits low and to
 * the right in the 64x64 box. Centering the cropped box beside the text centers the drawing itself.
 */
export const SNAIL_INK_VIEWBOX = '6.5 18.5 53.5 38.5'
export const SNAIL = '<path d="M24.12 32.05 L23.90 32.08 L23.68 32.12 L23.46 32.18 L23.24 32.26 L23.02 32.35 L22.80 32.46 L22.59 32.59 L22.38 32.73 L22.17 32.89 L21.98 33.06 L21.78 33.25 L21.60 33.45 L21.43 33.67 L21.27 33.90 L21.12 34.15 L20.98 34.41 L20.86 34.68 L20.76 34.96 L20.67 35.26 L20.59 35.56 L20.54 35.88 L20.50 36.20 L20.48 36.53 L20.48 36.86 L20.50 37.20 L20.54 37.54 L20.61 37.89 L20.69 38.23 L20.80 38.57 L20.93 38.92 L21.08 39.25 L21.25 39.59 L21.45 39.91 L21.67 40.23 L21.90 40.54 L22.16 40.84 L22.44 41.13 L22.75 41.40 L23.07 41.66 L23.40 41.90 L23.76 42.13 L24.14 42.34 L24.53 42.52 L24.93 42.69 L25.35 42.83 L25.78 42.95 L26.22 43.05 L26.68 43.12 L27.14 43.17 L27.61 43.19 L28.08 43.18 L28.56 43.14 L29.04 43.08 L29.52 42.99 L30.00 42.87 L30.48 42.72 L30.95 42.54 L31.42 42.33 L31.88 42.10 L32.33 41.83 L32.77 41.54 L33.19 41.22 L33.60 40.87 L34.00 40.49 L34.37 40.09 L34.72 39.67 L35.06 39.22 L35.37 38.75 L35.65 38.25 L35.91 37.74 L36.14 37.21 L36.34 36.66 L36.52 36.09 L36.66 35.52 L36.77 34.92 L36.84 34.32 L36.88 33.71 L36.89 33.10 L36.86 32.47 L36.80 31.85 L36.70 31.22 L36.56 30.60 L36.39 29.98 L36.18 29.37 L35.94 28.76 L35.66 28.16 L35.34 27.58 L34.99 27.01 L34.60 26.46 L34.18 25.92 L33.73 25.41 L33.24 24.92 L32.72 24.45 L32.18 24.01 L31.60 23.60 L31.00 23.22 L30.37 22.87 L29.72 22.55 L29.05 22.27 L28.36 22.03 L27.65 21.82 L26.92 21.65 L26.19 21.52 L25.44 21.44 L24.68 21.39 L23.91 21.39 L23.14 21.43 L22.37 21.52 L21.60 21.65 L20.83 21.82 L20.07 22.04 L19.32 22.30 L18.57 22.61 L17.85 22.96 L17.13 23.35 L16.44 23.78 L15.77 24.26 L15.12 24.78 L14.49 25.33 L13.90 25.93 L13.34 26.55 L12.80 27.22 L12.31 27.92 L11.85 28.65 L11.43 29.40 L11.05 30.19 L10.71 31.00 L10.42 31.83 L10.17 32.68 L9.97 33.55 L9.82 34.44 L9.72 35.34 L9.66 36.25 L9.66 37.16 L9.71 38.08 L9.81 39.00 L9.97 39.92 L10.17 40.83 L10.43 41.74 L10.74 42.63 L11.10 43.51 L11.51 44.38 L11.98 45.22 L12.49 46.04 L13.05 46.84 L13.65 47.61 L14.31 48.34 L15.00 49.04 L15.74 49.71 L16.52 50.34 L17.34 50.92 L18.19 51.47 L19.08 51.96 L19.99 52.41 L20.94 52.81 L21.91 53.16 L22.91 53.45 L23.92 53.69 L24.95 53.87 L26.00 54.00"/><path d="M26 54 H44 Q53 54 53 45 C53 39 50 35 49 30"/><path d="M53 45 C53 39 56 35 57 31"/>'
/** The mark's paths, for drawings outside a page (the docs link cards). */
export const SNAIL_MARK = SNAIL

/** The tab icon: the snail, dark on light tab bars and light on dark ones. */
export const FAVICON =
  `<svg xmlns="http://www.w3.org/2000/svg" ${SNAIL_ATTRS.replace('0 0 64 64', '6.5 11 53.5 53.5')}><style>svg{color:#111}@media (prefers-color-scheme:dark){svg{color:#f2f2f2}}</style>${SNAIL}</svg>`

/** Add to Home Screen: the snail in ink on paper, and the manifest that names the app and its colours. */
export const APP_ICON = fs.readFileSync(new URL('./icons/app-icon.png', import.meta.url))
// Chrome on Android paints an installed app's system bars from the manifest's theme_color alone, and white without one
// (a white strip under the composer in dark mode, Cameron, 2026-11-26). A manifest can't follow the colour scheme, so the
// server picks it per request from the Sec-CH-Prefers-Color-Scheme hint that pages ask for (COLOR_SCHEME_HINT).
export const appManifest = (dark: boolean) => {
  const color = dark ? '#131210' : '#faf9f6'
  return JSON.stringify({
    name: 'Languid', short_name: 'Languid', start_url: '/', scope: '/', display: 'standalone',
    theme_color: color, background_color: color,
    icons: [{ src: '/icon.png', sizes: '512x512', type: 'image/png', purpose: 'any' }],
  })
}
/** The client hint that tells the server the phone's light or dark theme when Chrome fetches the manifest. */
export const COLOR_SCHEME_HINT = 'Sec-CH-Prefers-Color-Scheme'

/** The favicon's address carries a hash of it, so browsers that cached an older icon fetch this one. */
export const FAVICON_HREF = `/favicon.svg?v=${crypto.createHash('sha256').update(FAVICON).digest('hex').slice(0, 10)}`

/** The 404 from the first languid.ai. */
export const ART_404 = `____________/\\\\\\________/\\\\\\\\\\\\\\_______________/\\\\\\____        
 __________/\\\\\\\\\\______/\\\\\\/////\\\\\\___________/\\\\\\\\\\____       
  ________/\\\\\\/\\\\\\_____/\\\\\\____\\//\\\\\\________/\\\\\\/\\\\\\____      
   ______/\\\\\\/\\/\\\\\\____\\/\\\\\\_____\\/\\\\\\______/\\\\\\/\\/\\\\\\____     
    ____/\\\\\\/__\\/\\\\\\____\\/\\\\\\_____\\/\\\\\\____/\\\\\\/__\\/\\\\\\____    
     __/\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\_\\/\\\\\\_____\\/\\\\\\__/\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\_   
      _\\///////////\\\\\\//__\\//\\\\\\____/\\\\\\__\\///////////\\\\\\//__  
       ___________\\/\\\\\\_____\\///\\\\\\\\\\\\\\/_____________\\/\\\\\\____ 
        ___________\\///________\\///////_______________\\///_____`

/** A message that may start lowercase (errors are written for the CLI), capitalized for a page. */
export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)

/** Inter (OFL, src/fonts/inter-license.txt): Fontsource's Latin subset, one variable-weight file. */
export const INTER = fs.readFileSync(new URL('./fonts/inter-latin-wght-normal.woff2', import.meta.url))
export const INTER_HREF = `/fonts/inter.woff2?v=${crypto.createHash('sha256').update(INTER).digest('hex').slice(0, 10)}`

/** Fonts the service serves from /fonts, by path, with their content types. A missing file is left out. */
export const FONT_FILES: Record<string, { data: Buffer; type: string }> = { '/fonts/inter.woff2': { data: INTER, type: 'font/woff2' } }
function fontHref(route: string, file: string, type: string): string | undefined {
  try {
    const data = fs.readFileSync(new URL(`./fonts/${file}`, import.meta.url))
    FONT_FILES[route] = { data, type }
    return `${route}?v=${crypto.createHash('sha256').update(data).digest('hex').slice(0, 10)}`
  } catch {
    return undefined
  }
}
/** Titles and agent names: Comfortaa, round like the mark. */
const DISPLAY_HREF = fontHref('/fonts/comfortaa.woff2', 'comfortaa.woff2', 'font/woff2')
/** Everything else, when the file is there; Inter otherwise. */
const FRANKLIN_HREF = fontHref('/fonts/libre-franklin.woff2', 'libre-franklin.woff2', 'font/woff2')
// The TrueType files the stylesheet named before WOFF2 (about 2.5 times the size), still served for stylesheets cached before the change.
fontHref('/fonts/comfortaa.ttf', 'comfortaa.ttf', 'font/ttf')
fontHref('/fonts/libre-franklin.ttf', 'libre-franklin.ttf', 'font/ttf')

export const SANS = '"Libre Franklin",Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif'
export const DISPLAY = 'Comfortaa,"Libre Franklin",system-ui,sans-serif'
export const MONO = 'ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace'

/**
 * The Foot and shell scale. Every size on every page comes from these: four text sizes and three
 * display sizes, three weights, a 4px spacing step, three radii, two control heights, and two line
 * weights (hairlines for dividers, the mark's 1.5px for icons). Documented on the Foot and shell page.
 */
const SCALE =
  '--t-xs:.75rem;--t-sm:.875rem;--t-md:1rem;--t-lg:1.125rem;' +
  '--d-sm:1.25rem;--d-md:1.5rem;--d-lg:2.5rem;--d-xl:clamp(2.25rem,4.5vw,3.25rem);' +
  '--w-regular:400;--w-medium:500;--w-strong:600;' +
  '--s-1:.25rem;--s-2:.5rem;--s-3:.75rem;--s-4:1rem;--s-5:1.5rem;--s-6:2rem;--s-7:3rem;' +
  '--r-pill:999px;--r-block:12px;--r-panel:18px;' +
  '--control:2rem;--control-sm:1.75rem;--hairline:1px;--stroke:1.5px;--fast:120ms'

export const TOKENS_LIGHT =
  '--bg:#faf9f6;--fg:#1c1a17;--ink2:#2f2c28;--muted:#59544d;--faint:#7a746b;--line:#d6d0c5;--hr:#e9e5de;--hair:#e9e5de;--box:#f1eee8;--code:#f1eee8;' +
  '--tint:rgb(28 26 23/.04);--tint2:rgb(28 26 23/.07);--glass:#faf9f6;--hi:transparent;--shadow:none;' +
  '--green:#1c1a17;--green-rgb:28 26 23;--amber:#1c1a17;--amber-rgb:28 26 23;--red:#8f2d1f;--red-rgb:143 45 31;--on-green:#faf9f6;' +
  // Code in the docs: flags and keywords lilac, strings clay (both over 4.5:1 on --code).
  '--syn-k:#72567e;--syn-s:#7a6248'
export const TOKENS_DARK =
  '--bg:#131210;--fg:#ece8e1;--ink2:#ece8e1;--muted:#aba59b;--faint:#706b64;--line:#3a3631;--hr:#2a2724;--hair:#2a2724;--box:#1d1b18;--code:#1d1b18;' +
  '--tint:rgb(236 232 225/.05);--tint2:rgb(236 232 225/.09);--glass:#131210;--hi:transparent;--shadow:none;' +
  '--green:#ece8e1;--green-rgb:236 232 225;--amber:#ece8e1;--amber-rgb:236 232 225;--red:#d98b7a;--red-rgb:217 139 122;--on-green:#131210;--syn-k:#c4aacf;--syn-s:#d4b48a'

/**
 * Foot and shell, over the older rules: Comfortaa for titles and names, pill controls, no glass,
 * no colour for state (the shell glyphs carry it), and every transition fast.
 */
// The notice glyphs: the icon set's check and X, as masks so they take the text colour.
const NOTICE_CHECK = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m5 12.5 4.5 4.5L19 7.5'/%3E%3C/svg%3E")`
const NOTICE_CROSS = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M7 7l10 10M17 7 7 17'/%3E%3C/svg%3E")`

const FOOT_AND_SHELL = [
  `h1,.empty h2,.thread-bar h1,article.docs h1,article.docs h2,.box-title,.mark b,.app-body>main h2,.thread-panel .agent-card b{font-family:${DISPLAY};font-weight:400}`,
  'h1{letter-spacing:0}',
  '.app-body>main h1{font-size:clamp(2.2rem,4.5vw,3.2rem);line-height:1.05;margin:.75rem 0 .75rem}',
  '.app-body>main h2{font-size:1.4rem;line-height:1.2;margin:2.75rem 0 .75rem;letter-spacing:0}',
  '.mark b{font-size:1.15rem;letter-spacing:0}.mark:hover{color:var(--fg)}',
  'a{text-decoration-color:color-mix(in srgb,currentColor 35%,transparent);text-underline-offset:.2em;text-decoration-thickness:1px}a:hover{color:var(--fg);text-decoration-color:currentColor}',
  // Controls: pills. One filled pill per place for the main action; outlines and text for the rest.
  'button{padding:.42rem 1rem;border:1px solid var(--muted);border-radius:999px;background:transparent;color:var(--fg);font-size:.9rem;line-height:1.3}',
  'button:hover{background:var(--tint2);color:var(--fg);border-color:var(--fg)}',
  'button:disabled{background:transparent;color:var(--fg)}',
  ':is(form.signin,form.signup)>button,form.signup button,.approval .buttons .yes{background:var(--fg);color:var(--bg);border-color:var(--fg)}',
  ':is(form.signin,form.signup)>button:hover,form.signup button:hover,.approval .buttons .yes:hover{background:var(--fg);color:var(--bg);opacity:.86}',
  'input{border:1px solid var(--muted);border-radius:999px;padding:.5rem 1rem;background:transparent}input:focus{outline:none;border-color:var(--fg)}',
  ':focus-visible{outline:1.5px solid var(--fg);outline-offset:3px}body.wide :focus-visible,body.docs :focus-visible{outline:1.5px solid var(--fg)}',
  'pre{border-radius:12px}',
  // The landing and sign-in boxes: a title over the form, no frame.
  '.box{border:0;padding:0;margin:2.5rem 0 1.5rem}.box-title{position:static;background:none;padding:0;margin:0 0 1rem;font-size:2.4rem;line-height:1.1}',
  // The sidebar.
  `.app-nav a.agent .name{font-family:${DISPLAY};font-size:1rem;overflow:hidden;text-overflow:ellipsis}`,
  '.app-top{border-bottom:0;background:var(--bg)}',
  // The shell: idle, running, done, needs you, failed.
  '.shell{height:15px;width:auto;flex:none;overflow:visible;color:var(--fg)}.shell path{vector-effect:non-scaling-stroke;stroke-width:1.5px}',
  // Running turns the whole spiral about its centre, which is the centre of its square box, so nothing is cut short and it never rewinds.
  '.shell.running{animation:turn 2s linear infinite}@keyframes turn{to{transform:rotate(1turn)}}',

  // A submitted form's button (forms.js): the running spiral and what it's doing, at the same size, until the next page.
  "button[aria-busy=true]{cursor:progress}button[aria-busy=true] .shell{height:1em}",
  // Idle is the same spiral as the rest, faint and still, so every agent wears one mark.
  '.shell.idle{color:var(--faint)}',
  '.run-dot{display:inline-block;width:6px;height:6px;flex:none;border-radius:50%;background:currentColor}',
  // Bold is for a word or two, and in the dark it glares: semibold on paper, medium on ink.
  'b,strong{font-weight:600}@media (prefers-color-scheme:dark){b,strong{font-weight:500;color:var(--fg)}}',
  // Form controls on every page: pills on a 1px line, sized to their content, with a drawn chevron.
  'body select{appearance:none;-webkit-appearance:none;font:inherit;font-size:.92rem;line-height:1.3;color:var(--fg);width:auto;max-width:min(100%,22rem);min-width:9rem;text-overflow:ellipsis;' +
    'padding:.45rem 2.4rem .45rem .95rem;border:1px solid var(--muted);border-radius:999px;cursor:pointer;' +
    'background:linear-gradient(45deg,transparent calc(50% - .75px),currentColor calc(50% - .75px),currentColor calc(50% + .75px),transparent calc(50% + .75px)),linear-gradient(-45deg,transparent calc(50% - .75px),currentColor calc(50% - .75px),currentColor calc(50% + .75px),transparent calc(50% + .75px));background-size:6px 6px,6px 6px;background-position:calc(100% - 1.3rem) 52%,calc(100% - .95rem) 52%;background-repeat:no-repeat;background-color:transparent}',
  'body select:hover{border-color:var(--fg)}body select:focus-visible{outline:1.5px solid var(--fg);outline-offset:3px}body select option{background:var(--bg);color:var(--fg)}',
  'body input:is([type=text],[type=number],[type=url],[type=password],[type=search],[type=email],[type=tel],[type=date],[type=time],[type=datetime-local],:not([type])){font:inherit;font-size:.92rem;line-height:1.3;color:var(--fg);padding:.45rem .95rem;border:1px solid var(--muted);border-radius:999px;background:transparent}',
  'body input[type=number]{width:6.5rem;flex:none;font-variant-numeric:tabular-nums}',
  'body input:is([type=text],[type=number],[type=url],[type=password],[type=search],[type=email],[type=tel],[type=date],[type=time],[type=datetime-local],:not([type])):hover{border-color:var(--fg)}',
  'body input:is([type=checkbox],[type=radio]){accent-color:var(--fg);width:1rem;height:1rem}',
  // Multi-line fields: the same outline as the pills, on the page's own background (no browser fill), with rounded corners.
  'body textarea{font:inherit;font-size:.9rem;line-height:1.5;color:var(--fg);padding:.7rem .95rem;border:1px solid var(--muted);background:transparent;resize:vertical}',
  'body textarea:hover{border-color:var(--fg)}body textarea:focus{outline:none;border-color:var(--fg)}',
  '.app-body>main label{margin-right:var(--s-2)}',
  '.app-body>main .field{gap:.6rem 1rem}.app-body>main .field label{min-width:9rem;font-size:.92rem;color:var(--ink2)}',
  '.app-body>main :is(p,small,label,li,td){overflow-wrap:anywhere}.app-body>main p{max-width:46rem}',
  '.app-body>main .field+p.muted,.app-body>main .field+.muted{margin:.1rem 0 1.4rem;font-size:.88rem;max-width:40rem}',
  // The settings, computers, Discord and admin pages: sections on space, not in frames.
  '.app-body>main .card{border:0;border-radius:0;padding:0;margin:2.75rem 0}.app-body>main .computer{border:0;border-radius:0;padding:0;margin:2.25rem 0}',
  // List rows on every page: no hanging dash indent (it leaks into inline badges), and controls centred on the row.
  '.app-body>main :is(.rows,.checks) li{text-indent:0;padding-left:0}.app-body>main .rows li{align-items:center}.app-body>main .tag{text-indent:0;margin-left:.5rem;border-radius:999px;border-color:var(--line)}',
  '.app-body>main .fail{color:var(--red)}',
  // A dashed list's hanging indent belongs to its own text only, never to badges, buttons or blocks inside it.
  'li *{text-indent:0}',
  '.app-body>main .card h2{margin:0 0 .4rem;font-size:1.35rem}',
  'body select{border:1px solid var(--muted);border-radius:999px;padding:.35rem 2.2rem .35rem .8rem}',
  // What connecting a computer exposes (riskNotice): set apart, ahead of the commands that connect one.
  '.risk{border-left:2px solid var(--fg);padding:.1rem 0 .1rem 1rem;margin:1rem 0;max-width:40rem}.risk h3{margin:0 0 .35rem;font-size:1rem}.risk p{margin:0}',
  '.app-body>main .rows li{border-bottom-color:var(--hair)}',
  // Home.
  '.lede{font-size:1.1rem;color:var(--ink2);max-width:40rem}',
  '.needs{display:grid;gap:.6rem;margin:1rem 0 0}.needs a{display:flex;align-items:center;gap:.7rem;width:fit-content;text-decoration:none}.needs a:hover .t{text-decoration:underline}',
  '.needs .shell{height:17px}',
  '.agents{display:grid;margin:.5rem 0 0;max-width:46rem}',
  '.agents .a{display:grid;grid-template-columns:1.6rem minmax(0,1fr) auto;align-items:center;gap:.1rem .9rem;padding:.7rem 0}',
  '.agents .a .shell{grid-row:span 2;height:18px;width:auto;max-width:1.6rem}',
  `.agents .a .nm{font-family:${DISPLAY};font-size:1.3rem;line-height:1.2;text-decoration:none}`,
  '.agents .a .sub{grid-column:2;font-size:.85rem;color:var(--muted)}.agents .a .sub a{color:inherit}',
  '.agents .a .st{grid-row:span 2;grid-column:3;font-size:.8rem;color:var(--muted)}.agents .a.waiting .st{color:var(--fg);font-weight:500}',
  '.money{margin:var(--s-2) 0 0;font-size:var(--t-sm);color:var(--muted)}.money b{color:var(--fg);font-weight:var(--w-medium);font-variant-numeric:tabular-nums}.money a{color:inherit}',
  '.cards-ag{display:grid;grid-template-columns:repeat(auto-fill,minmax(17rem,1fr));gap:var(--s-4);margin:var(--s-3) 0 0;max-width:60rem}',
  '.ag{display:flex;flex-direction:column;gap:var(--s-1);min-width:0;padding:var(--s-4) var(--s-4) var(--s-3);border:1px solid var(--hair);border-radius:var(--r-block)}',
  '.ag .top{display:flex;align-items:center;gap:var(--s-2);min-width:0}.ag .shell{height:16px;width:auto;max-width:1.6rem}',
  `.ag .nm{font-family:${DISPLAY};font-size:var(--d-sm);line-height:1.2;text-decoration:none;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
  '.ag .st{margin-left:auto;font-size:var(--t-xs);color:var(--muted)}.ag.waiting .st{color:var(--fg);font-weight:var(--w-medium)}',
  '.ag p{margin:0}.ag .meta{font-size:var(--t-xs);color:var(--muted)}',
  '.ag .last{display:flex;flex-direction:column;margin:var(--s-2) 0 0;font-size:var(--t-sm);text-decoration:none;min-width:0}.ag .last.none{color:var(--faint)}',
  '.ag .last .tn,.ag .last .tp{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ag .last .tp{color:var(--muted);font-size:var(--t-xs)}.ag a.last:hover .tn{text-decoration:underline}',
  '.ag .acts{display:flex;align-items:center;gap:var(--s-3);margin-top:auto;padding-top:var(--s-3)}',
  '.ag .btn{display:inline-flex;align-items:center;height:var(--control-sm);padding:0 var(--s-4);border-radius:var(--r-pill);background:var(--fg);color:var(--bg);font-size:var(--t-sm);text-decoration:none}.ag .btn:hover{color:var(--bg);opacity:.86}',
  '.ag .set{font-size:var(--t-xs);color:var(--muted);text-decoration:none}.ag .set:hover{color:var(--fg)}',
  '.ag.new{border-style:dashed;justify-content:center}.ag.new label{font-family:inherit;font-size:var(--t-sm);color:var(--muted);margin:0}',
  '.ag.new .row{display:flex;gap:var(--s-2);margin-top:var(--s-1)}.ag.new input{flex:1 1 auto;min-width:0;height:var(--control-sm);padding:0 var(--s-3);font-size:var(--t-sm)}.ag.new button{height:var(--control-sm);padding:0 var(--s-3);font-size:var(--t-sm)}',
  '.cards-ag:has(>.ag.new:only-child) .ag.new button{background:var(--fg);color:var(--bg);border-color:var(--fg)}.cards-ag:has(>.ag.new:only-child) .ag.new button:hover{opacity:.86}',
  '.ag.new .error{margin:var(--s-2) 0 0;font-size:var(--t-xs)}',
  // About you: Home's onboarding step, and its page.
  // Home's greeting is the page's heading, so the top bar doesn't say Home too.
  '.app-crumb.is-home{visibility:hidden}',
  '.app-body>main .about{margin:var(--s-5) 0 0;padding:var(--s-4);border:1px solid var(--hair);border-radius:var(--r-block);max-width:40rem}',
  '.app-body>main .about h2{margin:0;padding:0;font-size:var(--d-sm)}.app-body>main .about p{margin:var(--s-1) 0 0;font-size:var(--t-sm);color:var(--muted)}.app-body>main .about p.error{color:var(--fg)}',
  '.app-body>main .about .choices{display:flex;flex-wrap:wrap;gap:var(--s-2);margin:var(--s-3) 0 0}.app-body>main .about button{margin:0}',
  '.app-body>main .about .choices button{height:var(--control-sm);padding:0 var(--s-4);font-size:var(--t-sm)}.app-body>main .about .choices button:hover{border-color:var(--fg)}',
  '.app-body>main .about .choices button.on{background:var(--fg);border-color:var(--fg);color:var(--bg)}',
  '.app-body>main .about .other{display:flex;gap:var(--s-2);margin:var(--s-2) 0 0;max-width:24rem}',
  '.app-body>main .about .other input{flex:1 1 auto;min-width:0;height:var(--control-sm);padding:0 var(--s-3);font-size:var(--t-sm)}.app-body>main .about .other button{height:var(--control-sm);padding:0 var(--s-3);font-size:var(--t-sm)}',
  '.app-body>main .about .foot{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-3);margin:var(--s-3) 0 0}',
  '.app-body>main .about .foot :is(a,button){height:auto;padding:0;border:0;background:none;color:var(--muted);font-size:var(--t-xs);text-decoration:none}.app-body>main .about .foot :is(a,button):hover{color:var(--fg)}',
  'details.term{margin:var(--s-6) 0 0}details.term>summary{cursor:pointer;width:fit-content;font-size:var(--t-sm);color:var(--muted)}details.term>summary:hover{color:var(--fg)}',
  // Chat.
  '.thread-bar h1{font-size:var(--t-md);letter-spacing:0}',
  '.threads a{border-radius:999px}',
  '.empty h2{letter-spacing:0;font-size:2.4rem}',
  '.msg.user{border-radius:18px;background:var(--box)}',
  // A check drawn with borders: the page's CSP allows no data: images, so no masks.
  ':is(details.tool,details.calls,details.work).ok>summary .dot{background:none;box-shadow:none;width:12px;height:12px;top:.4em;left:-3px}',
  ':is(details.tool,details.calls,details.work).ok>summary .dot::before{content:"";position:absolute;left:4px;top:1px;width:4px;height:8px;border:solid var(--fg);border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}',
  ':is(details.tool,details.calls,details.work).err>summary .dot{background:none;box-shadow:none;width:11px;height:11px;top:.45em;left:-2px}',
  ':is(details.tool,details.calls,details.work).err>summary .dot::before,:is(details.tool,details.calls,details.work).err>summary .dot::after{content:"";position:absolute;left:-1px;right:-1px;top:50%;height:1.5px;margin-top:-.75px;border-radius:1px;background:var(--fg);transform:rotate(45deg)}',
  ':is(details.tool,details.calls,details.work).err>summary .dot::after{transform:rotate(-45deg)}',
  'details.calls>summary .fails{color:var(--fg)}',
  '.md code,.md pre,.md .code-block{background:var(--code)}',
  // A diff without colour: removed lines fade and strike, added lines keep the ink.
  '.dl.add,.dl.del{background:none}.dl.add .dg{color:var(--fg)}.dl.del .dg{color:var(--muted)}.dl.del .dt{color:var(--muted)}',
  '.dl.add mark{background:var(--tint2)}.dl.del mark{background:none;text-decoration:line-through}.diff-n .a,.diff-n .r{color:inherit}',
  // The question before a call: no card, the shell with its head up, small pill buttons, ⌘↵ and esc.
  '.approval{border:0;border-radius:0;padding:0;background:none;backdrop-filter:none;-webkit-backdrop-filter:none;box-shadow:none}',
  '.approval .need{display:flex;align-items:center;gap:.45rem;margin:0 0 .45rem;font-size:.85rem}.approval .need svg{width:22px;height:22px;flex:none;margin:-2px -2px -2px -4px}',
  '.needs svg{width:24px;height:24px;flex:none;margin-left:-4px}',
  // The external-link glyph after Docs: small and quiet, at the icons' line weight for its size; at the row's end in the sidebar.
  'svg.ext{width:11px;height:11px;flex:none;margin-left:.3rem;stroke-width:2.3;opacity:.6;vertical-align:-1px}.app-nav a.item>svg.ext:not(.shell){display:block;width:12px;height:12px;margin-left:auto;color:inherit}',
  '.approval:has(.answer) .need{display:none}',
  // "Allowed 4 times" (src/always-suggest.ts): a badge after the head, as KIT_CSS .k-tag, for pages without the kit.
  '.approval .need .k-tag{display:inline-flex;align-items:center;height:1.375rem;padding:0 var(--s-2);border:var(--hairline) solid var(--line);border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--muted);white-space:nowrap;letter-spacing:0;text-transform:none;font-weight:var(--w-regular)}',
  '.approval .q{font-weight:400;color:var(--ink2)}',
  '.approval pre,.approval .diff{border-radius:10px}',
  '.approval .buttons{flex-wrap:wrap}.approval .buttons button{height:1.9rem;padding:0 .85rem;border-radius:999px;border:1px solid var(--muted);background:transparent;font-size:.82rem}',
  '.approval .buttons button:hover{border-color:var(--fg);background:transparent}',
  '.approval .buttons .yes::after{content:"⌘↵";margin-left:.45rem;font-size:.72em;opacity:.6}',
  '.approval .buttons [data-approve=no]{border-color:transparent;color:var(--muted)}.approval .buttons [data-approve=no]::after{content:"esc";margin-left:.4rem;font-size:.72em;opacity:.6}',
  // The composer.
  'form.composer .card{border-radius:18px;box-shadow:none}form.composer .card:has(textarea:focus-visible){outline:0;border-color:var(--fg)}form.composer textarea{caret-color:var(--fg)}',
  'form.composer .pill{border-radius:999px}form.composer .pill:hover,form.composer .pill[aria-expanded=true]{background:var(--tint2);border-color:transparent}',
  'form.composer #approval[data-value=allow],form.composer #approval[data-value=allow] svg{color:var(--fg)}',
  'form.composer .send:hover{background:var(--fg);color:var(--bg);opacity:.86}',
  ':is(form.composer,form.ask) .menu{backdrop-filter:none;-webkit-backdrop-filter:none;background:var(--bg);box-shadow:none;animation:none}',
  // It opens out of its pill: from the pill's corner, quickly.
  ':is(form.composer,form.ask) .menu[data-side=above]{transform-origin:bottom left;animation:grow .12s ease-out}:is(form.composer,form.ask) .menu[data-side=below]{transform-origin:top left;animation:grow .12s ease-out}',
  '@keyframes grow{from{opacity:0;transform:scale(.94)}}',
  '@media(prefers-reduced-motion:reduce){:is(form.composer,form.ask) .menu[data-side]{animation:none}}',
  ':is(form.composer,form.ask) .opt svg{color:var(--fg)}:is(form.composer,form.ask) .model-favorite[aria-pressed=true]{color:var(--fg)}',
  // Pasted or dropped images wait above the text as thumbnails; hovering one shows its ×.
  ':is(form.composer,form.ask) .tray{display:flex;flex-wrap:wrap;gap:.5rem;margin:0 0 .85rem}:is(form.composer,form.ask) .tray[hidden]{display:none}',
  ':is(form.composer,form.ask) .thumb{position:relative;width:64px;height:64px;flex:none;border:1px solid var(--hair);border-radius:12px;overflow:hidden;background:var(--tint)}',
  ':is(form.composer,form.ask) .thumb img{display:block;width:100%;height:100%;object-fit:cover}:is(form.composer,form.ask) .thumb.loading img{opacity:.35}',
  ':is(form.composer,form.ask) .thumb .x{position:absolute;top:4px;right:4px;width:20px;height:20px;padding:0;border:0;border-radius:50%;display:none;align-items:center;justify-content:center;background:var(--fg);color:var(--bg);cursor:pointer}',
  ':is(form.composer,form.ask) .thumb .x svg{width:11px;height:11px}:is(form.composer,form.ask) .thumb:is(:hover,:focus-within) .x{display:inline-flex}:is(form.composer,form.ask) .thumb .x:hover{background:var(--fg);color:var(--bg)}',
  '@media (hover:none){:is(form.composer,form.ask) .thumb .x{display:inline-flex}}',
  ':is(form.composer,form.ask) .tray-note{flex-basis:100%;margin:.15rem 0 0;font-size:.78rem;color:var(--muted)}',
  ':is(form.composer,form.ask) .tray-note button{padding:0;border:0;border-radius:0;background:none;color:var(--fg);font:inherit;text-decoration:underline;text-decoration-color:color-mix(in srgb,currentColor 35%,transparent);text-underline-offset:.2em;cursor:pointer}',
  ':is(form.composer,form.ask) .tray-note button:hover{background:none;text-decoration-color:currentColor}',
  'form.composer.dropping .card{border-color:var(--fg)}',
  // Images sent with a message sit over its bubble.
  '#log>.pics{align-self:flex-end;display:flex;flex-wrap:wrap;justify-content:flex-end;gap:.4rem;max-width:85%;margin-top:.75rem}#log>.pics+.msg.user{margin-top:.4rem}',
  '#log>.pics img{display:block;width:96px;height:96px;object-fit:cover;border:1px solid var(--hair);border-radius:12px;background:var(--tint)}',
  'article.docs .note{border-color:var(--hair)}.cmd .copy.done{color:var(--fg)}',
  // Fast: no settling, fades or slow colour changes, and hovers are instant and never change size.
  'a,button,.app-nav a.item,.app-nav .gear,form.composer .pill,form.composer .send,:is(form.composer,form.ask) .opt,.feedback,.feedback>button,.threads .rename,.threads .archive,.tile{transition:none!important}',
  'button:hover,button:active{border-width:1px}',
  '#log>*,details[open].tool .io,details[open].calls>.list{animation:none}',
  // The one fade (Cameron, 2026-12-05): what arrives in a chat while you watch rises 4px into place; your own message
  // is quicker. Never history on load, never with reduced motion (chat.js adds .arrive, then takes it off).
  '#chat .arrive{animation:arrive .2s ease-out both}#chat .msg.user.arrive,#chat>#log>.pics.arrive{animation-duration:.12s}',
  '@keyframes arrive{from{opacity:0;transform:translateY(4px)}}',
  // The thread shows once chat.js has rendered it and put it at its end, so the first paint is never the top of the
  // thread or its raw markdown. Without the script it shows anyway, after 2s.
  '#chat:not([data-ready])>#log{visibility:hidden;animation:ready 0s 2s forwards}@keyframes ready{to{visibility:visible}}',
  '@media (prefers-reduced-motion:reduce){#chat .arrive{animation:none}}',
  // Jump to latest: a round Control over the middle of the box, while the end of the thread is out of view.
  'form.composer>.latest{position:absolute;bottom:100%;left:50%;z-index:1;width:var(--control);height:var(--control);margin:0 0 var(--s-2) calc(var(--control) / -2);padding:0;display:inline-grid;place-items:center;border:1px solid var(--muted);border-radius:50%;background:var(--bg);color:var(--fg);cursor:pointer}',
  'form.composer>.latest:hover{border-color:var(--fg)}form.composer>.latest:focus-visible{outline:1.5px solid var(--fg);outline-offset:2px}form.composer>.latest[hidden]{display:none}form.composer>.latest svg{width:20px;height:20px}',
  ':is(details.tool,details.calls,details.work)>summary .dot,.approval{transition-duration:.12s}',
  '@media (prefers-reduced-motion:reduce){.shell.running{animation:none}}',
].join('')

/** The step trail: a short drop with one loop under each step's number, as a mask so it takes --line. */
const STEP_LOOP = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 30' fill='none' stroke='black' stroke-width='1.3' stroke-linecap='round'%3E%3Cpath d='M12 2c0 6-1 9 2.5 11.5c3 2-1 5.5-3.5 3.5c-2-1.8 1-4.5 1.5-1.5C13 20 12 24 12 30'/%3E%3C/svg%3E")`

/**
 * The docs (src/docs.ts docsPage), "Classic" (Cameron, 2026-12-05): one bar across the top with the mark
 * over the sidebar, the tab's pages down the left, the page in a centred column, and its sections down
 * the right with the one in view marked. On a phone the pages are a sheet behind the menu button, the
 * sections a row under the bar, and nothing sticks.
 */
const DOCS_CSS = [
  'body.docs{--side:16.5rem;--bar:4rem;max-width:none;padding:0;background:var(--bg)}',
  'body.docs :focus-visible{outline:1.5px solid var(--fg);outline-offset:3px}',
  'body.docs>main{display:block;margin:0;padding:0;max-width:none}',
  'body.docs>footer{margin:0 0 0 var(--side);padding:2rem 2rem 3rem;font-size:var(--t-sm);color:var(--muted)}',
  // The bar.
  'body.docs .docs-top{position:sticky;top:0;z-index:5;box-sizing:border-box;display:flex;align-items:center;height:var(--bar);padding:0 1.25rem 0 0;background:var(--bg);border-bottom:1px solid var(--hair)}',
  'body.docs .docs-menu{display:none}',
  `body.docs .docs-brand{flex:none;box-sizing:border-box;width:var(--side);height:100%;display:flex;flex-wrap:wrap;align-content:center;align-items:baseline;gap:0 .5em;padding:0 1.5rem 0 1.75rem;border-right:1px solid var(--hair);color:var(--fg);text-decoration:none;font-family:${DISPLAY};font-size:18px;line-height:1}`,
  'body.docs .docs-brand .logo{width:auto;height:.78em;top:0;flex:none}body.docs .docs-brand .sep{color:var(--faint);margin:0 -.12em}body.docs .docs-brand .path{color:var(--faint)}',
  'body.docs .docs-acts{flex:none;display:flex;align-items:center;gap:8px;margin-left:auto}',
  'body.docs .docs-search{display:inline-flex;align-items:center;gap:8px;box-sizing:border-box;width:220px;height:30px;padding:0 10px 0 12px;border:1px solid var(--line);border-radius:var(--r-pill);background:transparent;color:var(--muted);font:inherit;font-size:13px;line-height:1;cursor:pointer}',
  'body.docs .docs-search:hover{border-color:var(--fg);background:transparent;color:var(--fg)}body.docs .docs-search svg{flex:none}',
  `body.docs .docs-search kbd{margin-left:auto;padding:0;border:0;background:none;font-family:${MONO};font-size:11px;color:inherit}`,
  ':is(body.docs .docs-md,body.docs .docs-nav a,body.docs .docs-panel-foot a){display:inline-flex;align-items:center;height:30px;padding:0 12px;border-radius:var(--r-pill);color:var(--muted);font-size:13px;text-decoration:none;white-space:nowrap}',
  ':is(body.docs .docs-md,body.docs .docs-nav a,body.docs .docs-panel-foot a):hover{background:var(--tint2);color:var(--fg)}',
  'body.docs .docs-nav{display:flex;align-items:center;gap:4px}',
  // The way into the app is the bar's one filled pill.
  ':is(body.docs .docs-nav,body.docs .docs-panel-foot) a:last-child{padding:0 14px;background:var(--fg);color:var(--bg);font-weight:var(--w-medium)}',
  ':is(body.docs .docs-nav,body.docs .docs-panel-foot) a:last-child:hover{background:var(--fg);color:var(--bg);opacity:.86}',
  // The pages.
  'body.docs .docs-panel{position:fixed;top:var(--bar);left:0;bottom:0;z-index:4;box-sizing:border-box;width:var(--side);padding:0 12px 1.5rem 16px;overflow-y:auto;overscroll-behavior:contain;border-right:1px solid var(--hair);background:var(--bg)}',
  'body.docs .docs-label{margin:18px 12px 6px;font-size:11px;font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}',
  // The products, above the current one's pages.
  'body.docs .docs-prods{display:flex;flex-direction:column;gap:2px;margin:14px 0 4px;padding-bottom:12px;border-bottom:1px solid var(--hair)}',
  `body.docs .docs-prods a{display:block;padding:7px 12px;border-radius:var(--r-pill);font-family:${DISPLAY};font-size:15px;line-height:20px;color:var(--muted);text-decoration:none}`,
  'body.docs .docs-prods a:is(:hover,[aria-current]){background:var(--tint2);color:var(--fg)}body.docs .docs-prods a:focus-visible{outline-offset:-1.5px}',
  '@media(pointer:coarse){body.docs .docs-prods a{display:flex;align-items:center;min-height:40px;box-sizing:border-box}}',
  'body.docs .docs-tree{display:flex;flex-direction:column;gap:1px}body.docs .docs-tree>.docs-label:first-child{margin-top:14px}',
  'body.docs .docs-tree a{display:block;padding:4px 12px;border-radius:14px;font-size:13.5px;line-height:20px;color:var(--ink2);text-decoration:none}',
  'body.docs .docs-tree a[aria-current]{background:var(--tint2);color:var(--fg)}body.docs .docs-tree a:not([aria-current]):hover{background:var(--tint);color:var(--fg)}',
  'body.docs .docs-tree a:focus-visible{outline-offset:-1.5px}',
  'body.docs :is(.docs-panel-foot,.docs-scrim,.docs-otp){display:none}',
  // The section, small above the title: the one place the page says where it sits.
  'body.docs .docs-kicker{margin:0 0 10px;font-size:11px;font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}',
  // The page, and its sections at the right.
  'body.docs .docs-wrap{display:flex;justify-content:center;gap:2.5rem;margin-left:var(--side);padding:18px 2rem 0}',
  'article.docs{flex:0 1 41.25rem;min-width:0;margin:0;padding:0 0 1rem;font-size:15.5px;line-height:1.6}',
  'article.docs :is(p,ul,ol,.code-block,.cmd,.tbl,.note){max-width:none}',
  `article.docs h1{margin:0;max-width:none;font-family:${DISPLAY};font-size:34px;font-weight:var(--w-regular);line-height:1.15;letter-spacing:-.01em}`,
  'article.docs h1+p{margin:14px 0 0}',
  `article.docs h2{margin:40px 0 18px;padding:0;border:0;font-family:${DISPLAY};font-size:22px;font-weight:var(--w-regular);line-height:1.2;letter-spacing:0}`,
  'article.docs h3{margin:28px 0 10px;font-size:1rem;font-weight:var(--w-strong);line-height:1.35}',
  'article.docs :is(h2,h3)[id]{scroll-margin-top:calc(var(--bar) + 1.25rem)}',
  'article.docs li{margin:.3rem 0}',
  'article.docs a{color:var(--fg);text-decoration-color:var(--faint);text-underline-offset:3px}',
  'article.docs a:is(:hover,:focus-visible){text-decoration-color:currentColor;text-decoration-thickness:var(--stroke)}',
  'body.docs .docs-rail{flex:0 0 210px;position:sticky;top:calc(var(--bar) + 8px);align-self:flex-start;box-sizing:border-box;max-height:calc(100vh - var(--bar) - 16px);overflow-y:auto;padding:8px 8px 1rem 0;font-size:13px;line-height:1.35}',
  'body.docs .docs-rail .docs-label{margin:0 0 12px}body.docs .docs-rail nav{display:flex;flex-direction:column;gap:9px}',
  'body.docs .docs-rail a{display:flex;align-items:flex-start;gap:8px;color:var(--muted);text-decoration:none}body.docs .docs-rail a:hover{color:var(--fg)}',
  'body.docs .docs-rail a.on{color:var(--fg)}body.docs .docs-rail a.on::before{content:"";flex:none;width:5px;height:5px;margin-top:.45em;border-radius:50%;background:var(--fg)}',
  '@media(max-width:74.99rem){body.docs .docs-rail{display:none}}',
  '@media(max-width:62rem){body.docs .docs-search{width:auto}body.docs .docs-search kbd{display:none}}',
  // Steps: each number in a hairline ring, then the trail to the next one: a drop with one loop, and a line.
  'article.docs>ol,article.docs .note ol{list-style:none;counter-reset:step;padding-left:0;margin:18px 0}',
  'article.docs>ol>li,article.docs .note ol>li{counter-increment:step;position:relative;margin:0;padding:0 0 22px 46px;text-indent:0}',
  'article.docs>ol>li:not(:last-child),article.docs .note ol>li:not(:last-child){min-height:3rem}',
  'article.docs>ol>li:last-child,article.docs .note ol>li:last-child{padding-bottom:4px}',
  `article.docs>ol>li::before,article.docs .note ol>li::before{content:counter(step);position:absolute;left:0;top:0;width:28px;height:28px;display:grid;place-items:center;box-sizing:border-box;border:1px solid var(--fg);border-radius:50%;font-family:${DISPLAY};font-size:13px;line-height:1;color:var(--fg);background:var(--bg)}`,
  `article.docs>ol>li:not(:last-child)::after,article.docs .note ol>li:not(:last-child)::after{content:"";position:absolute;left:2px;top:30px;bottom:2px;width:24px;background:var(--line);` +
    `-webkit-mask:${STEP_LOOP} center top/24px 30px no-repeat,linear-gradient(#000 0 0) center 30px/1px 100% no-repeat;mask:${STEP_LOOP} center top/24px 30px no-repeat,linear-gradient(#000 0 0) center 30px/1px 100% no-repeat}`,
  'article.docs ol>li>p:first-child{margin:2px 0 10px;line-height:1.5}article.docs ol>li>p:last-child{margin-bottom:0}article.docs ol>li :is(.cmd,.code-block,pre){margin:10px 0 0}',
  // Code: mono on the code fill, Copy in the corner. A shell command shows a faint prompt Copy leaves out.
  `article.docs :not(pre)>code{padding:.08em .35em;border-radius:6px;background:var(--code);font-family:${MONO};font-size:.86em}`,
  `article.docs :is(.code-block,.cmd){position:relative;margin:10px 0 16px;border:0;border-radius:14px;background:var(--code)}`,
  `article.docs :is(.code-block,.cmd) pre{margin:0;padding:13px 16px;border:0;border-radius:0;background:none;font-family:${MONO};font-size:13.5px;line-height:1.55;overflow-x:auto}`,
  'article.docs .code-block pre{white-space:pre}article.docs .cmd pre{white-space:pre-wrap;overflow-wrap:anywhere}',
  `article.docs>pre{margin:10px 0 16px;padding:13px 16px;border:0;border-radius:14px;background:var(--code);font-family:${MONO};font-size:13.5px;overflow-x:auto}`,
  'article.docs .cmd.sh code::before{content:"$ ";color:var(--faint);font-weight:var(--w-regular)}',
  'article.docs :is(.code-block,.cmd) .copy{all:unset;flex:none;display:inline-flex;align-items:center;justify-content:center;gap:0;box-sizing:border-box;width:28px;height:28px;padding:0;border-radius:var(--r-pill);background:var(--code);font-size:12.5px;line-height:1;color:var(--muted);cursor:pointer;white-space:nowrap}',
  'article.docs .code-block .copy{position:absolute;top:8px;right:8px}article.docs .cmd .copy{margin-right:8px}',
  'article.docs :is(.code-block,.cmd) .copy:hover{color:var(--fg);box-shadow:inset 0 0 0 1px var(--line)}article.docs :is(.code-block,.cmd) .copy:focus-visible{outline:1.5px solid var(--fg);outline-offset:2px}article.docs :is(.code-block,.cmd) .copy.done{color:var(--fg)}',
  'article.docs :is(.code-block,.cmd) .copy svg{width:15px;height:15px}',
  'article.docs :is(.code-block,.cmd) code{color:var(--ink2)}',
  // Highlighting (src/highlight.ts): the command in ink, flags and keywords lilac, strings clay, comments quietest.
  // The chat's code blocks (.md, chat.js) get the same.
  ':is(article.docs,.md) .tk-x{color:var(--fg);font-weight:var(--w-medium)}:is(article.docs,.md) :is(.tk-k,.tk-f){color:var(--syn-k)}:is(article.docs,.md) .tk-s{color:var(--syn-s)}',
  ':is(article.docs,.md) .tk-p{color:var(--fg)}:is(article.docs,.md) :is(.tk-n,.tk-v){color:var(--muted)}:is(article.docs,.md) .tk-c{color:var(--faint);font-style:italic}',
  'article.docs .note{margin:16px 0;padding:.7rem 1.1rem;border:1px solid var(--hair);border-radius:14px;font-size:.92em;color:var(--muted)}',
  'article.docs .note>:first-child{margin-top:0}article.docs .note>:last-child{margin-bottom:0}',
  // Tables: no frame, a small caps head, hairlines between rows.
  'article.docs .tbl{margin:16px 0;border:0;border-radius:0}article.docs .tbl table{font-size:14px}',
  'article.docs .tbl :is(th,td){padding:11px 16px 11px 0!important;border-top:0;border-bottom:1px solid var(--hair)}article.docs .tbl :is(th,td):last-child{padding-right:0!important}',
  'article.docs .tbl th{padding-top:10px!important;padding-bottom:10px!important;font-size:11px;font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}',
  'article.docs .tbl th:first-child{white-space:nowrap}article.docs .tbl td+td{color:var(--ink2)}article.docs .tbl code{padding:0;background:none}',
  'article.docs .tbl td:first-child{width:1%;white-space:nowrap;color:var(--fg)}article.docs .tbl td:first-child code{font-size:.92em}article.docs .tbl.ref td:nth-child(3){white-space:nowrap;font-size:13px}article.docs .tbl.wrap1 td:first-child{white-space:normal;width:30%}',
  // Previous and next.
  'body.docs .docs-foot{display:flex;justify-content:space-between;align-items:center;gap:1rem;margin:56px 0 0;padding-top:16px;border-top:1px solid var(--hair);font-size:var(--t-sm)}',
  'body.docs .docs-foot a{display:inline-flex;align-items:center;min-height:36px;text-decoration:none}body.docs .docs-foot .prev{color:var(--muted)}body.docs .docs-foot .next{margin-left:auto;color:var(--fg);text-align:right}',
  'body.docs .docs-foot a:hover{color:var(--fg);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:3px}',
  // Search (⌘K): a palette over a dim, grouped results; on a phone it takes the screen.
  'body.docs .docs-find{box-sizing:border-box;width:min(600px,calc(100% - 2rem));max-height:min(34rem,calc(100% - 8rem));margin:12vh auto auto;padding:0;border:1px solid var(--line);border-radius:20px;background:var(--bg);color:var(--fg);overflow:hidden;flex-direction:column}',
  'body.docs .docs-find[open]{display:flex}body.docs .docs-find::backdrop{background:rgb(28 26 23/.28)}',
  'body.docs .docs-find .q{display:flex;align-items:center;gap:10px;margin:0;padding:8px 8px 8px 18px;border-bottom:1px solid var(--hair)}body.docs .docs-find .q svg{flex:none;color:var(--muted)}',
  'body.docs .docs-find .q input{flex:1;min-width:0;height:40px;padding:0;border:0;border-radius:0;outline:0;box-shadow:none;background:none;font:inherit;font-size:1rem;color:var(--fg)}',
  'body.docs .docs-find .q input::-webkit-search-cancel-button{display:none}',
  'body.docs .docs-find .x{flex:none;height:28px;padding:0 10px;border:0;border-radius:var(--r-pill);background:none;color:var(--muted);font-size:12px}body.docs .docs-find .x:hover{background:var(--tint2);color:var(--fg)}body.docs .docs-find .x .c{display:none}',
  '@media(hover:none){body.docs .docs-find .x .k{display:none}body.docs .docs-find .x .c{display:inline}}',
  'body.docs .docs-find .list{flex:1;min-height:0;overflow-y:auto;list-style:none;margin:0;padding:6px 8px 10px}body.docs .docs-find .list li{margin:0;text-indent:0}body.docs .docs-find .list li::before{content:none}',
  'body.docs .docs-find .g{padding:12px 12px 4px;font-size:11px;font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}',
  'body.docs .docs-find [role=option]{display:flex;align-items:baseline;gap:12px;padding:8px 12px;border-radius:12px;font-size:14px;cursor:pointer}',
  'body.docs .docs-find [role=option] .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--fg)}',
  `body.docs .docs-find [role=option] code.t{padding:0;background:none;font-family:${MONO};font-size:13px}`,
  'body.docs .docs-find [role=option] .m{flex:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--muted)}',
  'body.docs .docs-find [aria-selected=true]{background:var(--tint2)}body.docs .docs-find .none{padding:12px;font-size:14px;color:var(--muted)}',
  '@media(prefers-color-scheme:dark){body.docs .docs-find::backdrop{background:rgb(0 0 0/.55)}}',
  // A phone: a 56px bar with the menu, the mark and search; the sections in a row under it; nothing sticks.
  '@media(max-width:47.99rem){' +
    'body.docs{--bar:56px}' +
    'body.docs .docs-top{position:static;flex-wrap:wrap;gap:0 2px;height:auto;padding:0}' +
    'body.docs .docs-menu{display:inline-grid;place-items:center;flex:none;width:44px;height:44px;margin:6px 0 6px 8px;border-radius:var(--r-pill);color:var(--fg);cursor:pointer}body.docs .docs-menu:hover{background:var(--tint2)}' +
    'body.docs .docs-brand{flex:1;min-width:0;width:auto;height:44px;margin:6px 0;padding:0 4px;border:0;font-size:17px}' +
    'body.docs .docs-top .docs-acts{margin:6px 6px 6px auto}' +
    'body.docs .docs-top :is(.docs-md,.docs-nav){display:none}' +
    'body.docs .docs-search{width:44px;height:44px;padding:0;border:0;justify-content:center}body.docs .docs-search:hover{background:var(--tint2)}body.docs .docs-search :is(.l,kbd){display:none}body.docs .docs-search svg{width:19px;height:19px}' +
    // The pages: a sheet from the left over a dim.
    'body.docs .docs-panel{top:0;z-index:40;width:min(19rem,86vw);padding:max(16px,env(safe-area-inset-top)) 12px max(1rem,env(safe-area-inset-bottom)) 12px;transform:translateX(-100%);visibility:hidden;transition:transform var(--fast) ease-out,visibility var(--fast)}' +
    'body:has(#docs-nav:checked){overflow:hidden}body:has(#docs-nav:checked) .docs-panel{transform:none;visibility:visible}' +
    'body:has(#docs-nav:checked) .docs-scrim{display:block;position:fixed;inset:0;z-index:39;background:rgb(28 26 23/.28);cursor:pointer}' +
    'body.docs .docs-tree a{padding:10px 12px;border-radius:20px;font-size:15px}body.docs .docs-prods{margin-top:0}body.docs .docs-prods a{padding:10px 12px;font-size:16px}' +
    'body.docs .docs-panel-foot{display:flex;flex-wrap:wrap;gap:8px;margin:20px 8px 0;padding-top:12px;border-top:1px solid var(--hair)}body.docs .docs-panel-foot a{height:40px;padding:0 14px;font-size:14px}' +
    // The sections: one row, the one in view named, the list under it when opened.
    'body.docs .docs-otp{display:block;margin:0 16px;border-bottom:1px solid var(--hair)}' +
    'body.docs .docs-otp>summary{display:flex;align-items:center;gap:8px;height:44px;padding:0 4px;list-style:none;font-size:13.5px;color:var(--muted);cursor:pointer}body.docs .docs-otp>summary::-webkit-details-marker{display:none}' +
    'body.docs .docs-otp .l{flex:none}body.docs .docs-otp .cur{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--fg)}body.docs .docs-otp>summary svg{flex:none}body.docs .docs-otp[open]>summary svg{transform:rotate(180deg)}' +
    'body.docs .docs-otp nav{display:flex;flex-direction:column;padding:0 0 8px}body.docs .docs-otp nav a{display:flex;align-items:center;min-height:40px;padding:0 4px;font-size:14px;color:var(--muted);text-decoration:none}body.docs .docs-otp nav a.on{color:var(--fg)}' +
    'body.docs .docs-wrap{display:block;margin:0;padding:14px 20px 0}' +
    'article.docs{font-size:15px}article.docs h1{font-size:28px}article.docs h1+p{margin-top:10px}article.docs h2{margin:30px 0 16px;font-size:20px}article.docs :is(h2,h3)[id]{scroll-margin-top:1rem}' +
    'article.docs>ol>li,article.docs .note ol>li{padding-left:40px}article.docs>ol>li::before,article.docs .note ol>li::before{width:26px;height:26px;font-size:12px}article.docs>ol>li:not(:last-child)::after,article.docs .note ol>li:not(:last-child)::after{left:1px;top:28px}' +
    // Copy is an icon button there.
    'article.docs :is(.code-block,.cmd) pre{padding:12px 14px;font-size:13px}' +
    'article.docs :is(.code-block,.cmd) .copy{width:36px;height:36px;padding:0;justify-content:center;font-size:0;gap:0}article.docs :is(.code-block,.cmd) .copy svg{width:15px;height:15px}' +
    'article.docs .code-block .copy{top:4px;right:4px}article.docs .code-block pre{padding-right:44px}article.docs .cmd .copy{margin-right:4px}' +
    'body.docs .docs-foot{margin-top:40px;padding-top:12px}body.docs .docs-foot a{min-height:44px;padding:0 12px}body.docs .docs-foot .prev{margin-left:-12px}' +
    'body.docs .docs-foot .next{padding:0 16px;border:1px solid var(--line);border-radius:var(--r-pill)}body.docs .docs-foot .next:hover{text-decoration:none;border-color:var(--fg)}' +
    'body.docs>footer{margin:0;padding:2rem 20px 3rem}' +
    'body.docs .docs-find{width:100%;max-width:none;height:100%;max-height:none;margin:0;border:0;border-radius:0;padding-top:env(safe-area-inset-top,0px)}body.docs .docs-find [role=option]{min-height:44px;align-items:center;box-sizing:border-box}' +
    '}',
  '@media(prefers-color-scheme:dark) and (max-width:47.99rem){body:has(#docs-nav:checked) .docs-scrim{background:rgb(0 0 0/.55)}}',
  // A phone folds each table row (the rules after .tbl above); here only its cells' padding and lines.
  '@media(max-width:540px){body.docs article.docs .tbl :is(th,td){padding:0!important;border:0}body.docs article.docs .tbl td:first-child{width:auto}}',
  '@media(prefers-reduced-motion:reduce){body.docs .docs-panel{transition:none}}',
].join('')

/**
 * The chat's three kinds of thing, each with its own look: the agent's words are bare prose; its
 * calls are quiet tinted rows; a question for you is an outlined card that stands out. Streamed
 * words fade in. And the composer is one compact row: text, then its controls and Send.
 */
const CHAT = [
  // A folded call is one muted line (check, command, tool and computer); only its opened output is a Block.
  '#log>:is(details.tool,details.calls){padding:0;border-radius:0;background:none;font-size:var(--t-sm)}',
  '#log :is(details.tool,details.calls)>summary{display:flex;align-items:baseline;gap:var(--s-1);min-width:0}#log :is(details.tool,details.calls)>summary .latest{display:flex;align-items:baseline;gap:var(--s-2);min-width:0}',
  '#log :is(details.tool,details.calls)>summary .what{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#log :is(details.tool,details.calls)>summary .what code{font-size:var(--t-xs);color:var(--muted)}',
  '#log :is(details.tool,details.calls)>summary .tool-name{flex:none;margin:0}#log details.calls>summary .count{flex:none;margin:0;color:var(--faint)}',
  '#log>:is(details.tool,details.calls,details.work)>summary .dot{left:0}',
  '#log>details.tool .io{margin-left:17px}',
  // A turn's work folds into one row (Cameron, 2026-12-05, "Rail + Trail": sequential calls always collapse into one row, never
  // a list): a wrench, what the work was in plain words, a faint count, a chevron. While it runs a small arc turns in the
  // wrench's place and the row says the latest step. Open, a quiet list: a faint dot per step, a hollow ring for one that
  // failed, no line down the side. No clock. The working line before a turn's first call wears the same row.
  '#log>details.work,#log>.msg.working{font-size:13.5px;line-height:inherit;color:var(--muted);white-space:normal}',
  '#log details.work>summary,#log>.msg.working{list-style:none;cursor:pointer;position:relative;display:inline-flex;align-items:center;gap:var(--s-2);max-width:100%;min-height:32px;margin-left:-10px;padding:0 12px 0 10px;border-radius:var(--r-pill);min-width:0;box-sizing:border-box}',
  '#log details.work>summary:hover,#log details.work[open]>summary{background:var(--tint)}',
  '#log details.work>summary::-webkit-details-marker{display:none}',
  '#log details.work>summary .what,#log>.msg.working .what{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink2)}',
  '#log details.work>summary .count{flex:none;font-size:inherit;color:var(--faint);white-space:nowrap}',
  '#log details.work>summary .count .fails{color:inherit}',
  '#log details.work>summary>.dot{position:static;flex:none;display:inline-grid;place-items:center;width:16px;height:16px;background:none!important;box-shadow:none!important;border-radius:0;color:var(--muted)}',
  '#log details.work>summary>.dot::before,#log details.work>summary>.dot::after{content:none!important}',
  '#log details.work>summary>.dot svg,#log>.msg.working>svg{width:16px;height:16px;grid-area:1/1}',
  '#log details.work>summary .spin,#log>.msg.working .spin{color:var(--fg);animation:rtbreathe 4s ease-in-out infinite}',
  '#log details.work:not(.live)>summary .spin,#log details.work.live>summary .wrench{display:none}',
  // A failed reply's row (runEndHtml): the work row's size, icon and left edge, muted, no box. Red only when the owner acts.
  '#log>.run-end{display:flex;flex-wrap:wrap;align-items:center;gap:0 var(--s-2);min-height:32px;margin:0;padding:0;font-size:13.5px;line-height:inherit;color:var(--muted)}',
  '#log>.run-end>svg{flex:none;width:16px;height:16px}#log>.run-end .what{color:var(--muted)}',
  '#log>.run-end.action,#log>.run-end.action .what{color:var(--red)}',
  '#log>.run-end .speed-tag{display:inline-flex;align-items:center;height:20px;padding:0 8px;border:1px solid var(--hair);border-radius:999px;font-size:12px;color:var(--muted)}',
  '#log>.run-end>a{color:var(--fg);text-decoration:underline;text-decoration-color:var(--hair);text-underline-offset:.2em}#log>.run-end>a:hover{text-decoration-color:currentColor}',
  '#log>.run-end>button{height:auto;min-height:0;margin:0;padding:0;border:0;border-radius:0;background:none;box-shadow:none;color:var(--fg);font-size:inherit;text-decoration:underline;text-decoration-color:var(--hair);text-underline-offset:.2em}',
  '#log>.run-end>button:hover{background:none;text-decoration-color:currentColor}#log>.run-end>button:disabled{color:var(--muted)}',
  '#log details.work>summary .chev{flex:none;width:12px;height:12px;color:var(--muted);transition:transform var(--fast) ease-out}',
  '#log details.work[open]>summary .chev{transform:rotate(90deg)}',
  '#log>.msg.working{cursor:default}#log>.msg.working .shell{display:none}',
  '@keyframes rtbreathe{0%,100%{opacity:.55}50%{opacity:.95}}',
  '#log details.work>.trail{display:flex;flex-direction:column;gap:2px;margin:var(--s-2) 0 0;padding:0;border:0}',
  '#log details.work .msg.assistant.note{margin:var(--s-1) 0 var(--s-1) 18px;font-size:13.5px;line-height:1.55;color:var(--ink2)}',
  // A step: a 4px faint dot (a 7px hollow ring when it failed) beside its words, which wrap; under them, the tool and computer in faint small text.
  '#log details.work .trail :is(details.tool,details.calls)>summary{display:grid;grid-template-columns:8px auto 1fr;column-gap:10px;row-gap:1px;align-items:start;padding:3px 0}',
  '#log details.work .trail details.calls>summary .latest{display:contents}#log details.work .trail details.calls[open]>summary .latest{display:none}',
  '#log details.work .trail :is(details.tool,details.calls)>summary .dot{position:static;grid-row:1;grid-column:1;flex:none;width:4px;height:4px;margin:calc(.5lh - 2px) 2px 0;border-radius:50%;background:var(--faint);box-shadow:none;animation:none}',
  '#log details.work .trail :is(details.tool,details.calls)>summary .dot::before,#log details.work .trail :is(details.tool,details.calls)>summary .dot::after{content:none}',
  '#log details.work .trail :is(details.tool,details.calls).err>summary .dot{width:7px;height:7px;margin:calc(.5lh - 3.5px) .5px 0;background:none;box-shadow:inset 0 0 0 1.5px var(--fg)}',
  '#log details.work .trail :is(details.tool,details.calls).live>summary .dot{background:var(--fg)}',
  '#log details.work .trail :is(details.tool,details.calls)>summary .what{grid-row:1;grid-column:2/-1;color:var(--muted);white-space:normal;overflow:visible;text-overflow:clip}',
  '#log details.work .trail :is(details.tool,details.calls)>summary .tool-name{grid-row:2;grid-column:2;color:var(--faint);font-size:var(--t-xs);line-height:1.35;white-space:normal}',
  '#log details.work .trail :is(details.tool,details.calls)>summary .tool-name code{font-family:inherit;font-size:inherit;background:none;padding:0}',
  '#log details.work .trail details.calls>summary .count{grid-row:2;grid-column:3;margin-left:calc(.3em - 10px);line-height:1.35}#log details.work .trail details.calls[open]>summary .count{grid-row:1;grid-column:1/-1;margin-left:0}',
'#log details.work .trail details.tool .io{margin:var(--s-2) 0 var(--s-2) 18px}',
  '#log details.work .trail details.calls>.list{margin:2px 0 0 18px;padding:0;border:0;gap:2px}',
  '#log details.tool .tool-name .why{color:var(--muted)}',
  // Questions: an outlined card in full ink, with its label up top.
  // An approval is no card (Foot and shell): space and hairlines above and below.
  '.approval{padding:var(--s-4) 0 var(--s-3);border:0;border-top:1px solid var(--hair);border-bottom:1px solid var(--hair);border-radius:0;background:none}',
  '.approval .need{font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase}',
  '.approval .q{color:var(--fg)}',
  '.approval:has(.answer){border-color:var(--line);box-shadow:none}.approval:has(.answer) .q{color:var(--ink2)}',
  '.approval .buttons [data-approve=all]{border-color:var(--muted)}',
  // The composer: one row, + at the left, the text, then the mic and Send or Stop (the body.rt layer below sizes it).
  'form.composer .wrap{margin:0 auto;container:composer/inline-size}',
  'form.composer .card{display:flex;flex-wrap:wrap;align-items:flex-end;gap:0 var(--s-1);padding:var(--s-1);border-radius:var(--r-pill)}',
  'form.composer .tray{flex-basis:100%;margin:var(--s-1) var(--s-1) var(--s-2)}',
  'form.composer .plus{position:relative;flex:none;width:var(--control);height:var(--control);padding:0;margin:0;border:0;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;background:transparent;color:var(--muted);cursor:pointer}',
  'form.composer .plus:hover,form.composer .plus[aria-expanded=true]{background:var(--tint2);color:var(--fg)}form.composer .plus svg{width:16px;height:16px}',
  // Allow all is out of sight in the + menu, so a dot on + says it is on.
  'form.composer .plus.allow::after{content:"";position:absolute;top:0;right:0;width:8px;height:8px;border-radius:50%;background:var(--amber);box-shadow:0 0 0 2px var(--bg)}',
  // The + menu: Add image, then a row each for the model, the computer and permissions, which open their own menus.
  'form.composer .plus-menu{left:0;width:min(19rem,calc(100% - 1rem))}:is(form.composer,form.ask) .plus-menu hr{margin:.3rem .5rem;border:0;border-top:1px solid var(--hair)}',
  ':is(form.composer,form.ask) .row{display:flex;align-items:center;gap:.6rem;width:100%;margin:0;padding:.55rem .65rem;border:0;border-radius:12px;background:transparent;color:var(--fg);font:inherit;font-size:.9rem;text-align:left;cursor:pointer}',
  ':is(form.composer,form.ask) .row:hover,:is(form.composer,form.ask) .row:focus-visible{background:var(--tint);outline:0}:is(form.composer,form.ask) .row:disabled{opacity:.5;cursor:default}',
  ':is(form.composer,form.ask) .row svg{width:16px;height:16px;flex:none;color:var(--muted)}:is(form.composer,form.ask) .row>svg:last-child:not(:first-child){width:14px;height:14px;margin-left:.1rem}',
  ':is(form.composer,form.ask) .row b{flex:none;font-weight:400}',
  ':is(form.composer,form.ask) .row span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:.82rem}:is(form.composer,form.ask) .row span:first-of-type{margin-left:auto}',
  ':is(form.composer,form.ask) .row .pill-note{flex:none}:is(form.composer,form.ask) .row .pill-note::before{content:"· "}',
  'form.composer #approval[data-value=allow] span{color:var(--amber)}',
  'form.composer textarea{flex:1 1 8rem;width:auto;min-width:0;margin:0;padding:var(--s-1) var(--s-1) var(--s-1) var(--s-2);height:var(--control);font-size:var(--t-md);box-sizing:border-box}',
  'form.composer textarea::placeholder{text-indent:0}',
  'form.composer .bar{flex:none;margin:0 0 0 auto;gap:.15rem}',
  // One round button at the end: Mic while there's nothing to send, Send once there is, Stop while a run goes.
  'form.composer :is(.send,.mic){width:var(--control);height:var(--control);margin:0}',
  // + and Mic are bare icons, a soft round tint on hover; Send is the only round shape that shows (Cameron, 2026-11-27, D).
  'form.composer .mic{border:0}',
  ].join('')

/**
 * The components, on the scale above, over whatever each page's older rules said. One control
 * height and text size for buttons, inputs and selects; one badge; one list row; one table; one
 * label style; three radii. Pages keep their own layout; their controls and rows look the same.
 */
/**
 * The segmented control (`.k-seg`, the kit's `segmented`): one pill with one even outline, 3px inside it, and the chosen
 * segment a filled ink pill, so the inner and outer curves stay concentric. No per-segment borders, no dividers (Cameron,
 * 2026-12-10: Training's "History | File" looked like two buttons glued together). Segments are labels around a radio,
 * links (aria-current) or buttons (aria-pressed). `.sm` is the small control height; `.fill` spreads it across its row.
 * A page tunes a segment's side padding and text size with --seg-px and --seg-fs on the `.k-seg`.
 * Solid colours only: hover is --box, never a tint.
 */
export const SEG_CSS = (() => {
  // Labels and links lift over `.app-body>main label`; buttons over the shared bare-button rule (its three :not()s).
  const i = 'body .k-seg.k-seg>:is(label,a)'
  const b = 'body .k-seg.k-seg>button:not([data-control]):not([data-control]):not([data-control])'
  return (
    '.k-seg{--seg-px:var(--s-3);--seg-fs:var(--t-sm);display:inline-flex;flex:none;align-items:stretch;gap:2px;height:var(--control);margin:0;padding:3px;border:var(--hairline) solid var(--muted);border-radius:var(--r-pill);background:var(--bg);box-sizing:border-box;vertical-align:middle;max-width:100%}' +
    '.k-seg.sm{--seg-px:var(--s-2);--seg-fs:var(--t-xs);height:var(--control-sm);padding:2px}.k-seg.fill{display:flex;width:100%}.k-seg.fill>*{flex:1 1 0}' +
    `${i},${b}{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:var(--s-2);height:auto;min-width:0;margin:0;padding:0 var(--seg-px);border:0;border-radius:var(--r-pill);background:var(--bg);color:var(--muted);font:inherit;font-size:var(--seg-fs);line-height:1;white-space:nowrap;text-decoration:none;cursor:pointer;transition:background var(--fast),color var(--fast)}` +
    `${i}:hover,${b}:hover{background:var(--box);color:var(--fg)}` +
    `${i}:has(input:checked),${i}[aria-current],${i}.on,${b}[aria-pressed=true],${b}.on{background:var(--fg);color:var(--bg)}` +
    `${i}>:is(input[type=radio],input[type=checkbox]){position:absolute;width:1px;height:1px;margin:0;padding:0;border:0;clip-path:inset(50%);pointer-events:none}` +
    `${i}:has(input:focus-visible),${i}:focus-visible,${b}:focus-visible{outline:var(--stroke) solid var(--fg);outline-offset:2px}` +
    '.k-seg svg{flex:none;width:1rem;height:1rem}.k-seg>*>span{overflow:hidden;text-overflow:ellipsis}'
  )
})()

const SYSTEM = [
  // Type: display sizes for headings and names, four text sizes for the rest, no 550s.
  // Page titles: one size everywhere.
  `.app-body>main h1{font-size:var(--d-lg);line-height:1.1;margin:var(--s-3) 0 var(--s-3)}`,
  `.app-body>main h2,.app-body>main .card h2{font-family:${DISPLAY};font-weight:var(--w-regular);font-size:var(--d-md);line-height:1.2;margin:var(--s-7) 0 var(--s-3)}`,
  `.app-body>main .card h2{margin-top:0}`,
  `.app-body>main h3{font-size:var(--t-md);font-weight:var(--w-strong);margin:var(--s-5) 0 var(--s-2)}`,
  '.app-top b,.tile b,.thread-bar h1,.thread-panel .agent-card b{font-weight:var(--w-regular)}.app-top b{font-weight:var(--w-medium);font-size:var(--t-sm)}',
  '.lede{font-size:var(--t-lg)}',
  '.app-body>main :is(small,.muted small,.hint,.help){font-size:var(--t-sm)}',
  // Labels: one style for section labels, table heads and eyebrows.
  '.app-nav h2,.owners th,.tbl th,table.sum th,.label,.eyebrow{font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}',
  // Controls: one height, one text size, pills.
  'body :is(button:not([class]):not([data-verdict]):not([data-copy]):not([data-correct]),button.small,button.k-primary,button.k-danger-go,button.yes,button[data-approve],form.signin>button,form.signup button,.feedback .row button){display:inline-flex;align-items:center;gap:var(--s-2);height:var(--control);padding:0 var(--s-4);font-size:var(--t-sm);line-height:1;border-radius:var(--r-pill)}',
  // The small pills, approvals' Allow and Deny among them, at the small control height. The repeated :not only lifts this rule
  // over the one above, whose bare-button selector carries three pseudo-classes.
  'body :is(button.small,.approval .buttons button,.feedback .row button):not([data-control]):not([data-control]){height:var(--control-sm);padding:0 var(--s-3)}',
  // Remove and delete: quiet text everywhere; the last step of a delete is the one red button (as in KIT_CSS, for pages without it).
  '.app-body>main button.k-quiet{border:0;padding:0;height:auto;background:none;color:var(--muted);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}.app-body>main button.k-quiet:hover{background:none;color:var(--red)}',
  '.app-body>main button.k-danger-go{background:var(--red);border-color:var(--red);color:var(--bg)}.app-body>main button.k-danger-go:hover{background:var(--red);color:var(--bg);opacity:.86}',
  SEG_CSS,
  // A small pill beside a field takes the field's height, so the row lines up.
  'body :has(>:is(input:not([type=hidden]):not([type=checkbox]):not([type=radio]),select))>button.small:not([data-control]):not([data-control]):not([data-control]){height:var(--control);padding:0 var(--s-4)}',
  'body .approval .buttons button:not([data-control]):not([data-control]){padding:0 var(--s-4);font-size:var(--t-sm);border-radius:var(--r-pill)}',
  // Allow and Deny lead on the first line; Always allow and Allow all follow quietly on a line of their own.
  'body .approval .buttons{flex-wrap:wrap}body .approval .buttons:has([data-approve=always],[data-approve=all],input[value=always])::before{content:"";order:2;flex-basis:100%;height:0}',
  'body .approval .buttons>:is([data-approve=always],[data-approve=all],form:has(input[value=always])){order:3}',
  'body .approval .buttons :is([data-approve=always],[data-approve=all],form:has(input[value=always]) button):not([data-control]):not([data-control]):not([data-control]){height:auto;padding:var(--s-1) var(--s-2) var(--s-1) 0;border:0;background:none;font-size:var(--t-xs);color:var(--muted)}',
  'body .approval .buttons :is([data-approve=always],[data-approve=all],form:has(input[value=always]) button):hover{color:var(--fg);background:none}',
  'body :is(select,input:is([type=text],[type=number],[type=url],[type=password],[type=search],[type=email],[type=tel],[type=date],[type=time],[type=datetime-local],:not([type]))){height:var(--control);padding-top:0;padding-bottom:0;font-size:var(--t-sm)}',
  'body textarea{border-radius:var(--r-panel);font-size:var(--t-sm)}',
  'form.composer .pill{height:var(--control-sm);font-size:var(--t-xs);border-radius:var(--r-pill)}',
  // Badges.
  '.app-body>main :is(.tag,.badge,.status-tag),.tag,.badge,.status-tag{display:inline-flex;align-items:center;height:1.375rem;padding:0 var(--s-2);font-size:var(--t-xs);font-weight:var(--w-regular);line-height:1;border:var(--hairline) solid var(--line);border-radius:var(--r-pill);color:var(--muted);white-space:nowrap}',
  // Rows: lists and tables share padding, a hairline and text sizes.
  '.app-body>main .rows li{padding:var(--s-3) 0;border-bottom:var(--hairline) solid var(--hair);font-size:var(--t-md)}.app-body>main .rows li:last-child{border-bottom:0}',
  '.app-body>main :is(.owners,.tbl table,table.sum){font-size:var(--t-sm);border-collapse:collapse}',
  '.app-body>main :is(.owners,.tbl,table.sum) :is(th,td){padding:var(--s-3) var(--s-3) var(--s-3) 0;border-top:0;border-bottom:var(--hairline) solid var(--hair);vertical-align:top}',
  '.app-body>main .owners th{border-bottom-color:var(--line)}',
  '.tbl{border:var(--hairline) solid var(--hair);border-radius:var(--r-block)}.tbl :is(th,td){padding-left:var(--s-4)!important}',
  // Radii: pills for controls and nav, blocks for code, panels for floating and typed-into surfaces.
  ':is(pre,.md pre,.md .code-block,.cmd,details.tool .io,.approval pre,.approval .diff,article.docs>pre){border-radius:var(--r-block)}',
  ':is(.msg.user,form.composer .card,:is(form.composer,form.ask) .menu){border-radius:var(--r-panel)}',
  ':is(.app-nav a.item,.threads a,.thread-panel .threads a,:is(form.composer,form.ask) .opt,.md .code-copy,button.copy){border-radius:var(--r-pill)}',
  ':not(pre)>code,.md code,article.docs :not(pre)>code{border-radius:6px}',
  // A long URL or identifier in running text breaks rather than widening a phone's page.
  ':is(p,li,dd,blockquote)>code{overflow-wrap:break-word}',
  // Nav and meta text.
  ':is(.thread-panel .threads time,.tb-sub,.chat-meta,details.tool .tool-name,details.calls>summary .count,.thread-panel .more,.empty .facts){font-size:var(--t-xs)}',
  // The Memory page on the same scale.
  '.app-body>main :is(.mem .why,.desc,.none,.tally){font-size:var(--t-sm)}.app-body>main .meta{font-size:var(--t-xs)}.app-body>main .blocks .text{font-size:var(--t-md)}',
  '.app-body>main .bh h3{font-size:var(--d-sm)}.app-body>main .blocks summary{font-size:var(--t-sm)}',
  // The lockup, as Foot and shell specifies: Comfortaa at 20px, the snail at three quarters of that on the baseline, half its height apart.
  '.mark{align-items:baseline;gap:.47rem}.mark b{font-size:var(--d-sm);font-weight:var(--w-regular)}.logo{width:auto;height:.9375rem;top:0}',
  // The palette (⌘K, and the rail's Threads): a 640px panel over the page's own colour dimmed, 18px corners and a line;
  // a 56px search row, 28px group labels, 40px rows (a 16px icon, the title, its time or key at the right), a 40px foot.
  // On a phone it takes the screen.
  '.find-dlg{width:min(640px,calc(100% - 2rem));max-height:min(34rem,calc(100% - 8rem));margin:120px auto auto;padding:0;border:1px solid var(--line);border-radius:var(--r-panel);background:var(--bg);color:var(--fg);overflow:hidden;flex-direction:column}',
  '.find-dlg[open]{display:flex}.find-dlg::backdrop{background:color-mix(in srgb,var(--bg) 72%,transparent)}',
  '.find-q{display:flex;align-items:center;gap:12px;height:56px;margin:0;padding:0 var(--s-3) 0 20px;border-bottom:1px solid var(--hair);box-sizing:border-box}.find-q svg{flex:none;width:18px;height:18px;color:var(--muted)}',
  '.find-dlg .find-q input{flex:1;min-width:0;height:var(--control)!important;padding:0!important;border:0!important;border-radius:0!important;outline:0!important;box-shadow:none!important;background:none!important;font:inherit;font-size:var(--t-md);color:var(--fg)}',
  '.find-dlg .find-q input::-webkit-search-cancel-button{display:none}',
  '.find-dlg .find-x{flex:none;height:var(--control-sm)!important;padding:0 var(--s-2)!important;border:0!important;background:none!important;color:var(--faint);font-size:var(--t-xs)}.find-dlg .find-x:hover{color:var(--fg)}.find-x .c{display:none}',
  '.find-none{margin:0;padding:var(--s-3) 20px 0;color:var(--muted);font-size:var(--t-sm)}',
  '.find-list{flex:1;min-height:0;overflow-y:auto;list-style:none;margin:0;padding:8px}.find-list li{margin:0;padding:0;text-indent:0}.find-list li::before{content:none}',
  '.find-list .find-group{display:flex;align-items:center;height:28px;padding:0 12px;font-size:11px;font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}.find-list .find-group:not(:first-child){margin-top:8px}',
  '.find-list a{display:flex;align-items:center;gap:12px;height:40px;padding:0 12px;border-radius:10px;color:var(--fg);text-decoration:none;font-size:14.5px;box-sizing:border-box}',
  '.find-list a:hover,.find-list [aria-selected=true] a{background:var(--tint2);color:var(--fg)}',
  '.find-list .pi{flex:none;width:16px;height:16px;color:var(--muted)}',
  '.find-list .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  `.find-list .m{flex:none;display:flex;align-items:baseline;gap:var(--s-2);margin-left:auto;font-size:12.5px;color:var(--muted);white-space:nowrap;font-variant-numeric:tabular-nums}.find-list kbd.m{padding:0;border:0;background:none;font-family:${MONO};font-size:11px}`,
  '.find-list .tag{color:var(--muted)}',
  // Archive on a thread row: a line icon at the right, in its time's place, on the row hovered or picked.
  '.find-list li{position:relative}',
  '.find-list .find-archive,.th-list .th-archive{position:absolute;right:8px;top:50%;transform:translateY(-50%);display:none;place-items:center;width:28px;height:28px;margin:0;padding:0;border:0;border-radius:var(--r-pill);background:transparent;color:var(--muted);cursor:pointer}',
  '.find-list .find-archive:hover,.th-list .th-archive:hover{background:var(--tint2);color:var(--fg)}',
  ':is(.find-archive,.th-archive) svg{width:16px;height:16px}',
  '.find-list li:is(:hover,[aria-selected=true]) .find-archive,.th-list li:is(:hover,:focus-within) .th-archive{display:grid}',
  '.find-list li:is(:hover,[aria-selected=true]):has(.find-archive) .m,.th-list li:is(:hover,:focus-within):has(.th-archive) .k-meta{visibility:hidden}',
  '@media(hover:none){.find-list .find-archive,.th-list .th-archive{display:grid}.find-list li:has(.find-archive) .m,.th-list li:has(.th-archive) .k-meta{visibility:hidden}}',
  // What's left of an archived row: what happened, and Undo until it's used or the page changes.
  '.undo-line{display:flex;align-items:center;gap:12px;min-height:40px;padding:0 12px;color:var(--muted);font-size:var(--t-sm)}',
  '.undo-line span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.undo-line .undo{flex:none;height:var(--control-sm);padding:0 var(--s-3);border:1px solid var(--line);border-radius:var(--r-pill);background:transparent;color:var(--fg);font-size:var(--t-xs)}',
  '.undo-line .undo:hover{background:var(--tint2);border-color:var(--muted)}',
  '.undo-err{display:block;padding:0 12px 6px;font-size:var(--t-xs);color:var(--fg)}',
  '.th-list li{position:relative}',
  '.find-foot{display:flex;align-items:center;gap:20px;height:40px;margin:0;padding:0 20px;border-top:1px solid var(--hair);font-size:12px;color:var(--muted);box-sizing:border-box}',
  '@media(hover:none){.find-foot{display:none}.find-x .k{display:none}.find-x .c{display:inline}}',
  '@media(max-width:47.99rem){.find-dlg{width:100%;max-width:none;height:100%;max-height:none;margin:0;border:0;border-radius:0;padding-top:env(safe-area-inset-top,0px)}.find-dlg .find-x{font-size:var(--t-sm)}.find-list a{height:44px}.find-list kbd.m{display:none}}',
  // The account Settings page: a sub-nav in groups at the left, the section at the right; on phones the sub-nav scrolls sideways above it.
  '.settings-shell{display:grid;grid-template-columns:11rem minmax(0,1fr);gap:var(--s-6);align-items:start}',
  // A Settings page: its sub-nav in a column at the left, the section beside it; on a phone, a row over it.
  '.set-nav{position:sticky;top:calc(3.5rem + var(--s-4));display:flex;flex-direction:column;gap:1px;font-size:var(--t-sm)}',
  '.app-body>main .set-nav h2{margin:var(--s-4) 0 var(--s-1) .6rem;font-family:inherit;font-size:var(--t-xs);font-weight:var(--w-medium);line-height:1.4;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}',
  '.app-body>main .set-nav h2:first-child{margin-top:0}',
  '.set-nav a{display:flex;align-items:center;gap:.4rem;padding:.3rem .6rem;border-radius:var(--r-pill);color:var(--ink2);text-decoration:none;white-space:nowrap}',
  '.set-nav a:hover{background:var(--tint);color:var(--fg)}.set-nav a[aria-current]{background:var(--tint2);color:var(--fg)}',
  '.set-nav a .dot{width:6px;height:6px;border-radius:50%;background:var(--fg);margin-left:auto}.set-nav a svg.ext{margin-left:.2rem}',
  // The next setup step, while setup isn't done: a row like the others, marked with the same dot as What's new.
  '.set-nav a.finish{margin:0 0 var(--s-1);color:var(--fg);white-space:normal}.set-nav a.finish::after{content:"";width:6px;height:6px;border-radius:50%;background:var(--fg);margin-left:auto}',
  '.set-pane{min-width:0}.app-body>main .set-pane>h1:first-child{margin-top:0;font-size:var(--d-lg)}',
  // Page titles on a phone: about 32px, so a title doesn't take a sixth of the screen.
  '@media(max-width:47.99rem){.app-body>main h1{font-size:2rem}}',
  // One title per page: on a computer the heading, with the top bar's name hidden; on a phone the top bar's name, with the heading kept for screen readers.
  '@media(min-width:48rem){.app-top.titled .app-crumb{visibility:hidden}.app-top.titled .crumb-sep{display:none}}',
  '@media(max-width:47.99rem){.app-body>main h1.dup{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}.app-body>main h1.dup+:is(p,.lede){margin-top:0}}',
  // On a phone the groups' names are hidden, so agents' names would read as Settings pages: their Settings are in the header's switcher there.
  '@media(max-width:47.99rem){.settings-shell{display:block}.set-nav{position:static;flex-direction:row;align-items:center;gap:2px;margin:0 calc(var(--s-4) * -1) var(--s-4);padding:0 var(--s-4) var(--s-2);overflow-x:auto;scrollbar-width:none;border-bottom:1px solid var(--hair)}.set-nav::-webkit-scrollbar{display:none}.app-body>main .set-nav h2{display:none}.set-nav a{flex:none}.set-nav a.finish{margin:0}.set-nav a.finish::after{margin-left:.1rem}.app-body>main .set-pane>h1:first-child{font-size:var(--d-md)}}',
  // An agent's page: its name and handle, then the tab rail over its six pages (Foot and shell tabs: Comfortaa over a hairline, the current one underlined in ink).
  '.agent-head{margin:0 0 var(--s-3)}.app-body>main .agent-head h1{margin:0;font-size:var(--d-md);line-height:1.2}',
  '.agent-head .meta{margin:var(--s-1) 0 0;font-size:var(--t-xs);color:var(--muted)}',
  '.tab-rail{display:flex;gap:var(--s-5);margin:0 0 var(--s-5);border-bottom:1px solid var(--hair);overflow-x:auto;scrollbar-width:none}.tab-rail::-webkit-scrollbar{display:none}',
  `.tab-rail a{flex:none;padding:0 0 var(--s-2);margin-bottom:-1px;border-bottom:2px solid transparent;font-family:${DISPLAY};font-size:var(--t-md);color:var(--muted);text-decoration:none;white-space:nowrap}`,
  // A rail that scrolls sideways fades at the edge that has more (NAV_JS sets data-more).
  ':is(.tab-rail,nav.tabs,.set-nav)[data-more=r]{-webkit-mask-image:linear-gradient(90deg,#000 calc(100% - 2.5rem),transparent);mask-image:linear-gradient(90deg,#000 calc(100% - 2.5rem),transparent)}',
  ':is(.tab-rail,nav.tabs,.set-nav)[data-more=l]{-webkit-mask-image:linear-gradient(90deg,transparent,#000 2.5rem);mask-image:linear-gradient(90deg,transparent,#000 2.5rem)}',
  ':is(.tab-rail,nav.tabs,.set-nav)[data-more=lr]{-webkit-mask-image:linear-gradient(90deg,transparent,#000 2.5rem,#000 calc(100% - 2.5rem),transparent);mask-image:linear-gradient(90deg,transparent,#000 2.5rem,#000 calc(100% - 2.5rem),transparent)}',
  '.tab-rail a:hover{color:var(--fg)}.tab-rail a[aria-current]{color:var(--fg);border-bottom-color:var(--fg)}.tab-rail a:focus-visible{outline:1.5px solid var(--fg);outline-offset:2px}',
  // When the agent is the owner's own account, the card already says who: the foot says Account, with no second avatar and handle.
  `.app-nav a.agent-card.new svg{width:16px;height:16px;color:var(--ink2)}.app-nav a.agent-card.new .name{font-family:${DISPLAY};font-size:1rem}`,
  `.app-nav .agent-name .name{flex:0 1 auto;min-width:0;font-family:${DISPLAY};font-size:1rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
  // The agent card is a split button: the name opens the agent's page, and the switch button, behind a divider, opens the
  // switcher. Each target lights up on its own, so the switcher's arrows never look like they belong to the name.
  `.app-nav .switch .name{flex:0 1 auto;min-width:0;font-family:${DISPLAY};font-size:1rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
  // A section after the wordmark, like /docs, is part of the lockup: same face and size, quieter.
  `.mark .path{font-family:${DISPLAY};font-size:var(--d-sm);font-weight:var(--w-regular);color:var(--faint);margin-left:.35rem}`,
  // Notices: one shape everywhere (Cameron, 2026-12-03, "kinda ugly" left border). A hairline chip that hugs its sentence,
  // a check in front; an error gets a cross, red text and a red edge. A section.notice (a new key to copy) is the same box without the glyph.
  ':is(p.notice,p.error,p.k-notice,section.notice){position:relative;box-sizing:border-box;width:fit-content;max-width:min(100%,46rem);margin:var(--s-4) 0;' +
    'padding:calc(var(--s-2) - 1px) var(--s-4) calc(var(--s-2) - 1px) calc(var(--s-3) + 1.125rem + var(--s-2));border:var(--hairline) solid var(--line);border-radius:var(--r-panel);font-size:var(--t-sm);line-height:1.5;color:var(--fg);overflow-wrap:anywhere}',
  `:is(p.notice,p.error,p.k-notice)::before{content:"";position:absolute;left:var(--s-3);top:calc(var(--s-2) + .1rem);width:1.125rem;height:1.125rem;background:currentColor;-webkit-mask:${NOTICE_CHECK} center/contain no-repeat;mask:${NOTICE_CHECK} center/contain no-repeat}`,
  `:is(p.error,p.notice.error,p.k-notice.error){color:var(--red);border-color:currentColor}:is(p.error,p.notice.error,p.k-notice.error)::before{-webkit-mask-image:${NOTICE_CROSS};mask-image:${NOTICE_CROSS}}`,
  'section.notice{width:auto;padding:var(--s-4) var(--s-5);border-radius:var(--r-block)}section.notice>:first-child{margin-top:0}section.notice>:last-child{margin-bottom:0}',
  // Toasts (Cameron, 2026-12-09): an action's result floats in the bottom right corner, bottom centre on a phone, above a
  // docked composer (forms.js sets --toast-lift), instead of pushing the page down. The same chip, on paper, with a close
  // button. It rises 4px in 120ms; with reduced motion it just appears. No countdown bar: no time pressure.
  '.toasts{position:fixed;z-index:60;right:var(--s-5);bottom:calc(var(--s-5) + var(--toast-lift,0px) + env(safe-area-inset-bottom,0px));display:flex;flex-direction:column;align-items:flex-end;gap:var(--s-2);width:min(26rem,calc(100vw - 2 * var(--s-5)));pointer-events:none}',
  'p.notice.toast{margin:0;max-width:100%;padding-right:calc(var(--s-2) + 1.75rem);background:var(--bg);pointer-events:auto;animation:toast-in .12s ease-out}',
  // Without scripts the toast still sits in the corner, alone.
  'body>p.notice.toast,main p.notice.toast{position:fixed;z-index:60;right:var(--s-5);bottom:var(--s-5);max-width:min(26rem,calc(100vw - 2 * var(--s-5)))}.toasts p.notice.toast{position:relative;right:auto;bottom:auto}',
  'p.notice.toast.out{opacity:0;transform:translateY(4px);transition:opacity .12s ease-out,transform .12s ease-out}',
  '.toast-x{position:absolute;top:calc(var(--s-2) - 1px - .2rem);right:var(--s-1);display:grid;place-items:center;width:1.75rem;height:1.75rem;padding:0;border:0;border-radius:var(--r-pill,999px);background:none;color:var(--muted);cursor:pointer}',
  '.toast-x:hover{background:var(--tint2);color:var(--fg)}.toast-x:focus-visible{outline:1.5px solid currentColor;outline-offset:1px}.toast-x svg{width:1rem;height:1rem}',
  '@keyframes toast-in{from{opacity:0;transform:translateY(4px)}}',
  '@media(max-width:47.99rem){.toasts{right:50%;transform:translateX(50%);align-items:center;width:calc(100vw - 2 * var(--s-4))}body>p.notice.toast,main p.notice.toast{right:var(--s-4);left:var(--s-4);margin:0 auto}}',
  '@media(prefers-reduced-motion:reduce){p.notice.toast{animation:none}p.notice.toast.out{transition:none}}',
].join('')

/**
 * The result of an action, shown as a toast (the ?done=, ?error= and ?deleted= notices a redirect carries). forms.js
 * stacks it in the corner with a close button and lets a success go after a few seconds; an error, or one with a button
 * in it, stays until closed. `extra` is HTML after the text (an Undo form).
 */
export const toast = (n?: { text: string; error?: boolean }, extra = '') =>
  n ? `<p class="notice toast${n.error ? ' error' : ''}" role="${n.error ? 'alert' : 'status'}" data-toast>${esc(n.text)}${extra}</p>` : ''

const STYLE = [
  // Ink and paper (the Foot and shell design): the same tokens on every page, the chat's included.
  `:root,:is(body.wide,body.docs){color-scheme:light dark;${SCALE};${TOKENS_LIGHT}}`,
  `@media (prefers-color-scheme:dark){:root,:is(body.wide,body.docs){${TOKENS_DARK}}}`,
  // Touch screens: controls are 44px (40px small) so every button, field and pill takes a finger; the look is the same (2026-11-30).
  '@media(pointer:coarse){:root,:is(body.wide,body.docs){--control:2.75rem;--control-sm:2.5rem}}',
  `@font-face{font-family:Inter;src:url(${INTER_HREF}) format("woff2");font-weight:100 900;font-display:swap}`,
  DISPLAY_HREF ? `@font-face{font-family:Comfortaa;src:url(${DISPLAY_HREF}) format("woff2");font-weight:300 700;font-display:swap}` : '',
  FRANKLIN_HREF ? `@font-face{font-family:"Libre Franklin";src:url(${FRANKLIN_HREF}) format("woff2");font-weight:100 900;font-display:swap}` : '',
  '*{box-sizing:border-box}',
  `body{font:16px/1.6 ${SANS};color:var(--fg);background:var(--bg);max-width:36rem;margin:0 auto;padding:1.25rem 1rem 3rem}`,
  'header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.25rem 1rem}',
  '.mark{display:inline-flex;align-items:center;gap:.6rem;color:var(--fg);text-decoration:none}',
  '.mark:hover{color:var(--green)}',
  // Lifted to the caps' middle: centering in the flex row aligns it with the line box, whose middle
  // sits a little lower, to leave room for descenders. Measured for Inter at 16px.
  '.logo{width:1.67rem;height:1.2rem;flex:none;position:relative;top:-.05rem}',
  '.path{color:var(--muted)}',
  'hr{border:0;border-top:1px solid var(--hr);margin:.6rem 0 1.5rem}',
  'h1{font-size:1.5rem;line-height:1.3;margin:1.75rem 0 .75rem}',
  'h2{font-size:1.05rem;margin:2.25rem 0 .5rem}',
  'p{margin:.6rem 0}',
  'a{color:inherit}',
  'a:hover{color:var(--green)}',
  'ul{list-style:none;padding:0;margin:.6rem 0}',
  // Give unordered lists a hanging dash; ordered lists keep their native numbers.
  'ul > li{padding-left:1em;text-indent:-1em}',
  'ul > li::before{content:"-";display:inline-block;width:1em;text-indent:0;color:var(--muted)}',
  '.muted,.did{color:var(--muted)}',
  `.did{font-family:${MONO};font-size:.85rem;word-break:break-all}`,
  '.box{position:relative;border:2px solid var(--line);border-radius:12px;padding:1.4rem 1rem 1rem;margin:2.5rem 0 1.5rem}',
  '.box-title{position:absolute;top:-.85rem;left:.75rem;background:var(--bg);padding:0 .5rem;font-weight:600}',
  'form.signin{display:flex;gap:.5rem;flex-wrap:wrap}',
  // The stepped card (flowPage): a rail of steps beside one pane, a footer bar with Back and the one filled button.
  '.flow{display:grid;grid-template-columns:12.5rem minmax(0,1fr);max-width:46rem;margin:clamp(1.5rem,7vw,4.5rem) auto 0;border:1px solid var(--line);border-radius:var(--r-panel);background:var(--bg)}',
  '.flow .steps{list-style:none;margin:0;padding:var(--s-5) var(--s-3);display:grid;align-content:start;gap:var(--s-1);border-right:var(--hairline) solid var(--hair)}',
  '.flow .steps li{display:flex;align-items:center;gap:var(--s-2);min-height:var(--control);padding:0 var(--s-3);border-radius:var(--r-pill);font-size:var(--t-sm);color:var(--muted);text-indent:0}.flow .steps li::before{content:none}',
  '.flow .steps li[aria-current=step]{background:var(--tint2);color:var(--fg);font-weight:var(--w-medium)}',
  '.flow .steps .n{display:grid;place-items:center;flex:none;width:1.25rem;height:1.25rem;border:1px solid currentColor;border-radius:50%;font-size:var(--t-xs);line-height:1}',
  '.flow .steps .done .n{border-color:var(--fg);background:var(--fg);color:var(--bg)}.flow .steps .n svg{width:.8rem;height:.8rem}',
  '.flow .pane{display:flex;flex-direction:column;gap:var(--s-4);min-width:0;padding:var(--s-6) var(--s-6) 0}',
  `.flow .pane h1{margin:0;font-family:${DISPLAY};font-weight:var(--w-regular);font-size:var(--d-md);line-height:1.2}`,
  '.flow .pane>p{margin:0;color:var(--ink2);font-size:var(--t-md)}',
  '.flow .pane .error{margin:0}',
  '.flow .field{display:grid;gap:var(--s-1);font-size:var(--t-sm);color:var(--ink2)}',
  '.flow .field .opt{color:var(--muted)}.flow .affix>span{flex:none}',
  '.flow .affix{position:relative;display:flex;align-items:center;height:var(--control);border:1px solid var(--muted);border-radius:var(--r-pill);padding:0 var(--s-3);gap:.15em;color:var(--muted);font-size:var(--t-sm)}',
  '.flow .affix:focus-within{border-color:var(--fg)}',
  '.flow .affix input,.flow form .affix input{flex:1;min-width:0;width:0;height:100%;border:0;padding:0;margin:0;background:none;border-radius:0;outline:none;font-size:var(--t-sm);color:var(--fg)}',
  '.flow .affix .suggest{top:calc(100% + var(--s-1))}',
  '.flow .flow-foot{display:flex;align-items:center;justify-content:space-between;gap:var(--s-3);margin:var(--s-2) calc(-1 * var(--s-6)) 0;padding:var(--s-4) var(--s-6);border-top:var(--hairline) solid var(--hair)}',
  '.flow .flow-foot a{color:var(--muted);font-size:var(--t-sm);text-decoration:none}.flow .flow-foot a:hover{color:var(--fg)}',
  '.flow .flow-foot button{background:var(--fg);color:var(--bg);border-color:var(--fg)}.flow .flow-foot button:hover{opacity:.86}',
  '.flow .flow-foot kbd{font:inherit;opacity:.6;margin-left:var(--s-1)}',
  '@media(max-width:40rem){.flow{grid-template-columns:1fr;margin-top:var(--s-4)}.flow .steps{display:flex;justify-content:space-between;padding:var(--s-2);border-right:0;border-bottom:var(--hairline) solid var(--hair)}.flow .steps li{flex:none;padding:0 var(--s-2);font-size:var(--t-xs)}.flow .pane{padding:var(--s-5) var(--s-4) 0}.flow .flow-foot{margin-inline:calc(-1 * var(--s-4));padding-inline:var(--s-4)}}',
  '@media(hover:none){.flow .flow-foot kbd{display:none}}',
  '.flow.single{grid-template-columns:minmax(0,1fr);max-width:30rem}',
  // The handle field: an @ inside its left edge, and the account suggestions under it (signInForm).
  '.handle-box{position:relative;display:flex;flex:1 1 14rem;min-width:0}',
  '.handle-box .at{position:absolute;left:var(--s-3);top:50%;transform:translateY(-52%);color:var(--muted);font-size:var(--t-sm);pointer-events:none}',
  'form.signin .handle-box input{flex:1;min-width:0;padding-left:calc(var(--s-3) + 1.1em)}',
  '.suggest{position:absolute;z-index:5;top:calc(100% + var(--s-1));left:0;right:0;margin:0;padding:var(--s-1);list-style:none;background:var(--bg);border:1px solid var(--line);border-radius:var(--r-block)}',
  '.suggest li::before{content:none}',
  '.suggest li{text-indent:0;display:flex;align-items:center;gap:var(--s-3);padding:var(--s-2);border-radius:calc(var(--r-block) - var(--s-1));cursor:pointer;min-width:0}',
  '.suggest li[aria-selected=true]{background:var(--tint2)}@media(hover:hover){.suggest li:hover{background:var(--tint)}}',
  '.suggest .av{width:28px;height:28px;flex:none;border-radius:50%;background:var(--box);object-fit:cover}',
  '.suggest .who{display:grid;min-width:0;line-height:1.25}',
  '.suggest .who b{font-weight:var(--w-medium);font-size:var(--t-sm);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.suggest .who span{color:var(--muted);font-size:var(--t-xs);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  'form.signup{display:grid;gap:.9rem}form.signup label{display:block}form.signup input{display:block;width:100%;margin-top:.3rem}form.signup .handle{display:flex;align-items:center;gap:.5rem;margin-top:.3rem}form.signup .handle input{margin:0}form.signup button{justify-self:start}form.signup .notice{margin:0}',
  'input{font:inherit;flex:1 1 14rem;min-width:0;padding:.5rem .75rem;border:2px solid var(--fg);border-radius:12px;background:var(--bg);color:var(--fg)}',
  // The first languid.ai's bevelled buttons: lighter on the top and left, darker on the bottom and right.
  'button{font:inherit;padding:.5rem 1rem;border:2px solid;border-radius:12px;background:transparent;color:var(--fg);cursor:pointer;' +
    'border-color:color-mix(in srgb,var(--fg) 50%,transparent) color-mix(in srgb,var(--fg) 75%,transparent) color-mix(in srgb,var(--fg) 75%,transparent) color-mix(in srgb,var(--fg) 50%,transparent)}',
  'button:hover{background:var(--green);color:#000;border-color:color-mix(in srgb,var(--fg) 75%,transparent) color-mix(in srgb,var(--fg) 50%,transparent) color-mix(in srgb,var(--fg) 50%,transparent) color-mix(in srgb,var(--fg) 75%,transparent)}',
  'button+button{margin-left:.5rem}',
  'button:disabled{opacity:.45;cursor:default;background:transparent;color:var(--fg)}',
  '.error{margin:0 0 1rem}',
  // The full stack, not a bare "monospace": that one makes browsers rescale font sizes.
  `pre,code{font-family:${MONO}}`,
  // Monospace looks larger than Inter at the same size.
  ':not(pre)>code{font-size:.92em}',
  'pre{font-size:.85rem;background:var(--box);padding:.75rem 1rem;border-radius:12px;overflow-x:auto}',
  // About 66 columns: sized to fit a phone, centered as one block so the staircase stays aligned.
  'pre.art{background:none;padding:0;margin:0 auto;width:max-content;max-width:100%;font-size:min(11px,1.95vw);line-height:1.15;overflow:hidden}',
  'p code.big{font-size:1.5rem;letter-spacing:.1em}',
  '.center{text-align:center}',
  'footer{margin-top:3rem;font-size:.85rem;color:var(--muted);text-align:center}',
  // The signed-in pages are an application: a sidebar of the owner's agents and the places to manage
  // them, fixed down the left, and the page itself in the wide space beside it.
  'body.app{max-width:none;margin:0;padding:0;display:grid;grid-template-columns:16rem minmax(0,1fr);min-height:100vh;min-height:100dvh}',
  // Open, a clear layer over the page closes it on a click anywhere outside: it's part of the summary, so no script.
  ".app-nav .who[open] summary::before{content:'';position:fixed;inset:0;z-index:4;cursor:default}",
  '.app-top{position:sticky;top:0;z-index:2;height:3.5rem;display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:0 2.5rem;border-bottom:1px solid var(--hr);background:var(--bg);font-size:.85rem;color:var(--muted)}',
  '.app-top b{color:var(--fg);font-weight:550}.app-top nav a{color:var(--muted);text-decoration:none}.app-top nav a:hover{color:var(--fg)}',
  '.app-body>main{padding:2rem 2.5rem 4rem;max-width:72rem}',
  '.app-body>main h1{margin-top:.25rem}',
  // The home page: the agents as tiles, then the rest as cards.
  '.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:1rem;margin:1rem 0 2rem}',
  '.tile{display:flex;flex-direction:column;gap:.15rem;padding:1rem 1.1rem;border:1px solid var(--hr);border-radius:12px;text-decoration:none;color:var(--fg);transition:background var(--fast)}',
  '.tile:hover{background:var(--tint);color:var(--fg)}.tile b{font-weight:550}.tile span{font-size:.85rem;color:var(--muted)}',
  '.tile .links{margin-top:.6rem;font-size:.85rem}.tile .links a{color:var(--muted)}',
  '.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(18rem,1fr));gap:1rem;margin:1rem 0 2rem}',
  '.cards section{padding:1rem 1.1rem;border:1px solid var(--hr);border-radius:12px}.cards h2{margin:0 0 .35rem;font-size:.95rem}.cards p{margin:.3rem 0;font-size:.92rem}',
  // Mobile navigation controls stay hidden on desktop; the MOBILE block at the end of STYLE reveals them below 48rem.
  '.nav-state,.nav-toggle,.nav-close,.nav-scrim,.app-top .app-mark,.app-top .m-inbox,.thread-bar .m-inbox{display:none}' +
  '.app-top .app-crumb{color:var(--fg);font-weight:500;font-size:var(--t-sm)}',
  // An agent page's gear to its Settings, at the right of the header (agentGear).
  '.app-top .top-gear{display:inline-grid;place-items:center;flex:none;margin-left:auto;width:2.25rem;height:2.25rem;border-radius:var(--r-pill);color:var(--fg);text-decoration:none}' +
  '.app-top .top-gear:hover,.app-top .top-gear[aria-current]{background:var(--tint2);color:var(--fg)}.app-top .top-gear svg{width:20px;height:20px}.app-top .top-gear~.m-inbox{margin-left:0}',
  // Chat is correspondence, not a dashboard: quiet surfaces, generous rhythm, and green
  // reserved for actions and actual activity. Computer and model details stay close to the composer.
  // The chat fills the window and ends at the composer: the log takes the spare height, so the composer
  // sits at the bottom whether the thread is short or long, and nothing follows it.
  'body.wide{max-width:43rem;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;padding:var(--s-6) var(--s-5) 0}',
  // Top bars and the composer never move with the page: no rubber-band bounce at either end, which
  // would pull them off the window's edge and snap them back (desktop Chrome and Safari, iOS).
  'html,body{overscroll-behavior:none}',
  'body.wide>header{font-size:.82rem}body.wide>header .path{display:none}body.wide>header nav a{text-decoration:none;color:var(--muted)}',
  'body.wide>hr{border-top:1px solid var(--hair);margin:1.25rem 0 0}',
  // A new, empty thread has no title bar, so no rule either: the empty state stands alone.
  'body.wide:has(.thread-bar[hidden])>hr{border-top-color:transparent}',
  'body.wide :focus-visible{outline:2px solid var(--green);outline-offset:4px}',
  'body.wide>main,#chat{flex:1;display:flex;flex-direction:column}',
  '#chat>#log{flex:1}',
  ':is(body.wide,body.docs){background:var(--bg)}',
  // The open thread's name and who it's with, in a slim bar that stays at the top while the chat scrolls.
  'body.wide{--bar-h:3.5rem}',
  'body.wide:has(.thread-bar:not([hidden]))>hr{display:none}',
  '.thread-bar{position:sticky;top:0;z-index:3;display:flex;align-items:center;gap:var(--s-4);min-height:var(--bar-h);margin:0 calc(var(--s-5) * -1);padding:var(--s-2) var(--s-5);background:var(--bg);border-bottom:var(--hairline) solid var(--hair)}',
  '.tb-main{flex:1;min-width:0;display:flex;align-items:baseline;gap:var(--s-2)}',
  '.thread-bar h1{margin:0 0 0 -.4rem;min-width:0;font-size:.95rem;font-weight:550;line-height:1.4;letter-spacing:0}',
  '.thread-bar .title-edit{all:unset;box-sizing:border-box;display:block;max-width:100%;padding:.15rem .4rem;border-radius:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:text}',
  '.thread-bar .title-edit:hover{background:var(--tint)}.thread-bar .title-edit:focus-visible{outline:2px solid var(--green);outline-offset:2px}',
  '.thread-bar .title-input{width:100%;padding:.15rem .4rem;font:inherit;border:1px solid var(--green);border-radius:6px;background:var(--bg);color:var(--fg);outline:none}',
  '.tb-sub{flex:none;font-size:.78rem;color:var(--muted);white-space:nowrap}',
  // Send feedback: a square ghost button at the bar's right end.
  '.thread-bar .tb-feedback{flex:none;display:grid;place-items:center;width:2rem;height:2rem;margin-left:auto;border-radius:8px;color:var(--muted);text-decoration:none}',
  '.thread-bar .tb-feedback:hover,.thread-bar .tb-feedback[aria-expanded=true]{background:var(--tint);color:var(--fg)}.thread-bar .tb-feedback svg{width:18px;height:18px}',
  // The feedback box the megaphone opens (NAV_JS): a small panel by the button; a sheet at the bottom on phones.
  '.fb-pop{position:fixed;z-index:40;width:min(20rem,calc(100vw - 1rem));padding:.4rem;background:var(--bg);border:1px solid var(--fg);border-radius:14px;color:var(--fg);font-size:var(--t-sm)}',
  '.fb-pop form{display:grid;gap:.35rem;margin:0}',
  'body .fb-pop.fb-pop textarea{display:block;width:100%;min-height:5.5rem;margin:0;padding:.45rem .55rem;border:0;border-radius:10px;background:transparent;color:var(--fg);font:inherit;font-size:var(--t-sm);line-height:1.5;resize:none;outline:0}',
  'body .fb-pop.fb-pop textarea:is(:focus,:focus-visible,:hover){outline:0;border:0}',
  '.fb-pop .fb-note{margin:0 .55rem;font-size:var(--t-xs);line-height:1.4;color:var(--muted)}',
  '.fb-pop .fb-row{display:flex;align-items:center;gap:.5rem;padding:0 0 0 .55rem}.fb-pop .fb-msg{flex:1;min-width:0;font-size:var(--t-xs);color:var(--muted)}.fb-pop .fb-msg.err{color:var(--red)}',
  '.fb-pop .fb-send{flex:none;height:var(--control-sm);margin:0;padding:0 .9rem;border:0;border-radius:var(--r-pill);background:var(--fg);color:var(--bg);font:inherit;font-size:var(--t-xs);font-weight:var(--w-medium);cursor:pointer}',
  '.fb-pop .fb-send:hover{background:var(--fg);color:var(--bg);opacity:.86}.fb-pop .fb-send:disabled{opacity:.5;cursor:default}.fb-pop .fb-send:focus-visible{outline:1.5px solid var(--fg);outline-offset:2px}',
  '.fb-pop .fb-done{margin:0;padding:.55rem;font-size:var(--t-sm)}',
  '@media(max-width:47.99rem){.fb-pop.sheet{left:0;right:0;top:auto;bottom:0;width:auto;border-width:1px 0 0;border-radius:18px 18px 0 0;padding:.6rem max(.75rem,env(safe-area-inset-right)) calc(.6rem + env(safe-area-inset-bottom)) max(.75rem,env(safe-area-inset-left))}}',
  '.chat-meta{position:relative;flex:none;color:var(--muted);font-size:.78rem}.chat-meta summary{cursor:pointer;list-style:none}.chat-meta summary::-webkit-details-marker{display:none}.chat-meta summary:hover{color:var(--fg)}',
  '.chat-meta p{position:absolute;right:0;top:calc(100% + .6rem);width:18rem;margin:0;padding:.75rem .9rem;background:var(--glass);border:1px solid var(--hair);border-radius:12px;box-shadow:var(--shadow);line-height:1.55}',
  // With the sidebar showing, it has the agent's pages and Docs, so the bar keeps to the thread.
  '@media(min-width:48rem){.chat-meta{display:none}}',
  // In the mobile column, the heading no longer shrinks along the flex axis. Bound it so the title button can ellipsize.
  '@media(max-width:540px){.thread-bar~.thread-nav{padding-top:.75rem}}',
  '.thread-nav{border-bottom:1px solid var(--hair);padding-bottom:1rem;margin-bottom:.5rem;font-size:.82rem;color:var(--muted)}',
  '.thread-nav>summary{cursor:pointer;width:fit-content}.threads{margin:.75rem 0 0;display:grid;gap:.25rem}',
  '.thread-nav .threads{grid-template-columns:minmax(0,1fr)}',
  '.threads li{padding:0;text-indent:0;position:relative}.threads li::before{content:none}.threads a{display:block;padding:.4rem 2.1rem .4rem .65rem;border-radius:6px;text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.threads a:hover{background:var(--tint);color:var(--fg)}.threads li.on a{color:var(--fg);background:var(--tint)}',
  '.threads :is(.rename,.archive){position:absolute;right:.2rem;top:50%;transform:translateY(-50%);width:1.75rem;height:1.75rem;display:grid;place-items:center;padding:0;border:0;border-radius:6px;background:none;color:var(--muted);cursor:pointer;opacity:0;transition:opacity .12s}',
  '.threads li:hover :is(.rename,.archive),.threads :is(.rename,.archive):focus-visible{opacity:1}.threads :is(.rename,.archive):hover{background:var(--hair);color:var(--fg)}.threads :is(.rename,.archive) svg{width:.95rem;height:.95rem}',
  '.threads .rename{right:2rem}.threads li:has(.rename-input) .archive{display:none}',
  '.threads .rename-input{width:100%;font:inherit;padding:.4rem .65rem;border:1px solid var(--green);border-radius:6px;background:var(--bg);color:var(--fg);outline:none}',
  '@media(hover:none){.threads :is(.rename,.archive){opacity:.6}}',
  // On a wide window the threads sit in a panel down the left, and the chat centers in what's left.
  // Narrower, they fold back into the list above the chat.
  '@media(min-width:48rem){' +
    'body.wide{margin-left:calc(16rem + max(0rem,(100% - 16rem - 43rem)/2));padding-top:0}' +
    'body.wide>header{height:var(--bar-h)}body.wide>hr{margin:0}' +
    'body.wide:has(.thread-bar:not([hidden]))>header{display:none}' +
    '.thread-bar{min-height:calc(var(--bar-h) + 1px)}' +
    'body.wide .thread-nav{display:none}' +
    '.thread-panel{display:flex;flex-direction:column;position:fixed;top:0;left:0;bottom:0;width:16rem;z-index:4;padding:0 .75rem 1rem;' +
    'border-right:1px solid var(--hair);background:var(--bg);font-size:.85rem;color:var(--muted)}' +
    // The mark moves up into the panel, which stays put while the chat scrolls. The page's header
    // keeps its place with the mark and Docs hidden (the sidebar has both), so the rules under each line up.
    'body.wide>header .mark{visibility:hidden}body.wide>header nav{visibility:hidden}' +
    // Whose threads these are, and which of its computers are up.
    '.thread-panel .agent-card:not(.agent-row){display:flex;flex-direction:column;padding:0 .65rem;margin:0 0 1.5rem}' +
    '.thread-panel .agent-card b{font-size:.95rem;font-weight:550;color:var(--fg);letter-spacing:0}' +
    '.thread-panel .agent-card .handle{font-size:.76rem;color:var(--faint)}' +
    '.thread-panel .agent-card a.settings{font-size:.76rem;color:var(--muted);text-decoration:none;margin-top:.15rem}.thread-panel .agent-card a.settings:hover{color:var(--fg)}' +
    '.thread-panel .agent-card .agent-links{font-size:.76rem;color:var(--muted)}' +
    '.thread-panel .agent-card .computers{margin-top:.5rem;font-size:.76rem;color:var(--muted);text-decoration:none;width:fit-content}.thread-panel .agent-card .computers:hover{color:var(--fg)}' +
    '.thread-panel .agent-card .dot{display:inline-block;width:6px;height:6px;margin-right:.4rem;border-radius:50%;vertical-align:.1em;background:var(--faint)}' +
    '.thread-panel .agent-card .on .dot{background:var(--green)}.thread-panel .agent-card .on.dot{background:var(--green)}' +
    '.thread-panel .threads li.group{padding:1rem .65rem .3rem;font-size:.72rem;font-weight:500;color:var(--faint)}' +
    '.thread-panel .threads li.group:first-child{padding-top:.2rem}' +
    '.thread-panel .panel-head{display:flex;align-items:center;justify-content:space-between;gap:.5rem;padding:0 .4rem 0 .65rem;min-height:1.85rem}' +
    '.thread-panel .panel-head h2{margin:0;font-size:.82rem;font-weight:500;color:var(--muted)}' +
    '.thread-panel .new{display:inline-flex;align-items:center;gap:.35rem;padding:.3rem .6rem;border-radius:6px;border:1px solid var(--hair);text-decoration:none;color:var(--fg);font-size:.8rem}' +
    '.thread-panel .new:hover{background:var(--tint);color:var(--fg)}.thread-panel .new.on{background:var(--tint)}' +
    '.thread-panel .new svg{width:13px;height:13px}' +
    '.thread-panel .threads{flex:1;overflow-y:auto;margin:.75rem -.25rem 0;padding:0 .25rem;align-content:start;grid-template-columns:minmax(0,1fr);gap:.1rem}' +
    '.thread-panel .threads a{display:flex;align-items:baseline;gap:.5rem;padding-right:.65rem;color:var(--fg)}' +
    '.thread-panel .threads li.on a{background:var(--hair);font-weight:500}' +
    '.thread-panel .threads .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}' +
    '.thread-panel .threads time{flex:none;font-size:.74rem;color:var(--faint);font-variant-numeric:tabular-nums}' +
    // The pencil takes the time's place while the pointer is over a thread; on touch it keeps its own room.
    '.thread-panel .threads li:hover time,.thread-panel .threads li:focus-within time{visibility:hidden}' +
    '@media(hover:none){.thread-panel .threads a{padding-right:2.1rem}}' +
    '.thread-panel .more{margin:.5rem .65rem 0;font-size:.76rem;color:var(--faint)}' +
    '}',
  '#log{margin:var(--s-6) 0 var(--s-5);display:flex;flex-direction:column;gap:var(--s-4)}',
  // A new thread is a greeting with the box right under it, together a little above the middle of the page.
  // The first message removes the greeting, and the box settles at the bottom like any conversation.
  '#chat:has(>#log>.empty:only-child){justify-content:center;padding-bottom:10vh}',
  // Auto side margins keep the greeting on the composer's centre line (Cameron, 2026-12-09: a bare 0 pinned it left).
  '#chat>#log:has(>.empty:only-child){flex:none;margin:0 auto 1.5rem}',
  '.empty{text-align:center}',
  '.empty h2{font-size:2.25rem;font-weight:500;letter-spacing:-.04em;line-height:1.1;margin:0}',
  '.empty .handle{margin:.4rem 0 0;font-size:.85rem;color:var(--muted)}',
  '.empty .lede{margin:1.1rem auto 0;max-width:26rem;font-size:1rem;line-height:1.6;color:var(--muted)}',
  '.empty .facts{display:flex;flex-wrap:wrap;justify-content:center;gap:.45rem 1.5rem;margin:1.35rem 0 0;padding:0;list-style:none;font-size:.78rem;color:var(--faint)}',
  '.empty .facts li{padding:0;text-indent:0}.empty .facts li::before{content:none}',
  '.empty .facts a{color:inherit}.empty .facts code{padding:0;background:none;font-size:.95em;color:var(--muted)}',
  '.empty .facts .dot{display:inline-block;width:6px;height:6px;margin:0 .45rem .1em 0;border-radius:50%;vertical-align:middle;background:var(--faint)}.empty .facts .on .dot{background:var(--green)}',
  '@media(max-width:540px){body.wide:not(:has(.app-nav a.item)){padding:1rem 1rem 0}.empty h2{font-size:1.9rem}}',
  '#log>*{margin:0}',
  // An agent's words and its calls read as one turn; the gap opens where the speaker changes.
  '#log>.msg.user,#log>.msg.user+*{margin-top:var(--s-2)}',
  '@keyframes settle{from{opacity:0;transform:translateY(6px)}}',
  '.msg{white-space:pre-wrap;overflow-wrap:anywhere}',
  '.msg.user{align-self:flex-end;max-width:85%;padding:var(--s-3) var(--s-4);border-radius:14px 14px 4px 14px;background:var(--tint)}',
  '.msg.user .who{display:none}',
  // A task's result (taskResultHtml): a call-like line with its thread, opening to its reply.
  'details.task-result>summary .task-open{margin-left:.35rem;font-size:.85rem;color:var(--muted)}details.task-result>summary .task-open:hover{color:var(--fg)}',
  'details.task-result .why{margin:0;font-size:.9rem;color:var(--muted)}details.task-result .msg.assistant{font-size:.95rem}',
  '.task-link{margin:.5rem 0 0;font-size:.85rem}',
  '.msg.assistant{font-size:var(--t-md);line-height:1.6}',
  // A message sent on Discord or Telegram (sentHtml): a reply, with one muted line over it saying where it went.
  '.sent-msg{display:flex;flex-direction:column;gap:var(--s-1)}.sent-to{margin:0;display:flex;align-items:center;gap:var(--s-1);font-size:var(--t-xs);color:var(--muted)}.sent-to svg{width:16px;height:16px;flex:none}',
  // A turn from a chat app (channelPostHtml): where it came from, then the post in a hairline frame, on the sender's side.
  '.ch-post{align-self:flex-end;display:flex;flex-direction:column;gap:var(--s-1);width:min(460px,85%)}',
  '.ch-card{box-sizing:border-box;padding:var(--s-3) var(--s-4);border:1px solid var(--line);border-radius:var(--r-panel)}',
  '.ch-by{margin:0;display:flex;align-items:baseline;gap:var(--s-2);min-width:0;font-size:var(--t-sm);line-height:1.4}',
  '.ch-by .ch-name{flex:0 0 auto;max-width:65%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.ch-name{font-weight:var(--w-medium);color:var(--fg)}',
  '.ch-handle{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}',
  '.ch-time{flex:none;margin-left:auto;font-size:var(--t-xs);color:var(--muted);text-decoration:none}a.ch-time:hover{color:var(--fg);text-decoration:underline}',
  '.ch-text{margin:var(--s-1) 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:15.5px;line-height:1.5;color:var(--fg)}',
  '.ch-earlier{margin:0 0 var(--s-3);padding-bottom:var(--s-3);border-bottom:1px solid var(--hair)}',
  '.ch-earlier>summary{width:max-content;cursor:pointer;list-style:none;font-size:var(--t-xs);color:var(--muted)}.ch-earlier>summary::-webkit-details-marker{display:none}.ch-earlier>summary:hover{color:var(--fg)}',
  '.ch-row{margin:var(--s-2) 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:var(--t-sm);line-height:1.45;color:var(--ink2)}.ch-row .ch-name{margin-right:var(--s-2)}',
  // A bsky.app post link alone on its line in a reply (embedPosts in the chat script): the post, framed like a channel post.
  '.bsky-embed{max-width:460px}.md>.bsky-embed{margin:var(--s-3) 0}.bsky-embed .ch-by{margin:0}.bsky-embed .ch-text{margin:var(--s-1) 0 0}.bsky-embed .bsky-counts{margin:var(--s-2) 0 0}',
  // A Web Tile's URI alone on its line in a reply (embedTiles in the chat script): the tile, running, and its name.
  '.md>.tile-embed{margin:var(--s-3) 0}.tile-embed iframe{display:block;width:100%;border:1px solid var(--hair);border-radius:var(--r-block);background:var(--box)}',
  '.tile-cap{margin:var(--s-1) 0 0;font-size:var(--t-xs);color:var(--muted)}.tile-cap a{color:inherit;text-decoration:none}.tile-cap a:hover{color:var(--fg);text-decoration:underline}',
  '.bsky-pics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s-1);margin-top:var(--s-3)}.bsky-pics[data-n="1"]{grid-template-columns:minmax(0,1fr)}',
  '.bsky-pics img{display:block;width:100%;aspect-ratio:1;object-fit:cover;border-radius:var(--r-block);background:var(--box)}.bsky-pics[data-n="1"] img{aspect-ratio:auto;max-height:360px}',
  '.bsky-counts{margin:var(--s-2) 0 0;font-size:var(--t-xs);color:var(--muted)}',
  // While a run works, one quiet line holds the place the reply will land: a breathing dot and what the agent is doing. Never partial tokens.
  // Working: the running shell and one muted line, close under what was just said and close over the box.
  '.msg.working .pip{width:7px;height:7px;border-radius:50%;background:var(--green)}',
  '#log>.feedback{margin:calc(var(--s-2) * -1) 0 0 -.375rem;display:flex;flex-wrap:wrap;gap:var(--s-1);align-items:center}',
  '.feedback>button{width:var(--control-sm);height:var(--control-sm);display:inline-grid;place-items:center;border:0;border-radius:var(--r-pill);background:none;color:var(--muted);cursor:pointer;padding:0}',
  '.feedback>button:hover,.feedback>button:focus-visible{background:var(--tint);color:var(--fg)}',
  '.feedback>button[aria-pressed=true]{color:var(--fg);background:var(--tint)}',
  '.feedback svg{width:1rem;height:1rem;color:inherit;fill:none;stroke:currentColor}',
  '.feedback form{flex-basis:100%;display:flex;flex-direction:column;gap:.5rem;margin-top:.35rem;padding:.75rem;border:1px solid var(--hair);border-radius:10px}',
  '.feedback textarea{min-height:4.5rem;resize:vertical}body .feedback textarea:focus-visible{outline:none}',
  '.feedback .row button.primary{background:var(--fg);color:var(--bg);border-color:var(--fg)}.feedback .row button.primary:hover{background:var(--fg);color:var(--bg);opacity:.86}',
  '.feedback .row{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center;font-size:.85rem;color:var(--muted)}',
  '.feedback>button+button{margin-left:0}',
  '.feedback .row button{padding:.3rem .85rem;font-size:.85rem}',
  '.feedback .row button:first-of-type{margin-left:auto}',
  '.feedback form .error{margin:0;font-size:.85rem}',
  '.feedback .said{margin-left:.375rem;font-size:var(--t-sm);color:var(--muted)}.feedback .said a{color:inherit}',
  '.feedback .said button.link{border:0;padding:0;height:auto;background:none;font:inherit;color:inherit;cursor:pointer;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}.feedback .said button.link:hover{color:var(--fg)}',
  '.feedback form label{margin:0;font-size:var(--t-sm);color:var(--fg)}',
  // Assistant text after chat.js renders its markdown.
  '.msg.md{white-space:normal}',
  '.md>:first-child{margin-top:0}.md>:last-child{margin-bottom:0}',
  '.md p{margin:var(--s-3) 0}',
  '.md h3,.md h4,.md h5{font-size:1em;margin:var(--s-5) 0 var(--s-2)}',
  '.md ul,.md ol{padding-left:2.5ch;margin:var(--s-3) 0}.md ul{list-style:disc}.md ol{list-style:decimal}',
  '.md li{padding-left:0;text-indent:0;margin:var(--s-1) 0}.md li::before{content:none}.md li>ul,.md li>ol{margin:var(--s-1) 0}',
  '.md code{background:var(--code);border-radius:6px;padding:.08em .35em;font-size:.88em}.md pre code{background:none;padding:0;font-size:inherit}',
  '.md pre{white-space:pre;margin:.75rem 0;background:var(--code);border:1px solid var(--hair);border-radius:14px}',
  '.md .code-block{margin:var(--s-3) 0;border-radius:var(--r-block);overflow:hidden;background:var(--code)}',
  // The controls never cover the first line, even at the far end of a horizontal scroll.
  '.md .code-toolbar{display:flex;align-items:center;justify-content:flex-end;gap:var(--s-1);padding:var(--s-1) var(--s-2) var(--s-1) var(--s-4);border-bottom:var(--hairline) solid var(--line)}',
  `.md .code-lang{min-width:0;margin-right:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font:var(--t-xs) ${MONO}}`,
  '.md .code-block pre{margin:0;border:0;border-radius:0;padding:var(--s-3) var(--s-4);line-height:1.55;tab-size:4}',
  '.md .code-block pre.wrapped{white-space:pre-wrap;overflow-wrap:anywhere}.md .code-block .code-wrap[hidden]{display:none}',
  '.md :is(.table,pre):focus-visible{outline:var(--stroke) solid var(--fg);outline-offset:-2px}',
  '.md .sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}',
  '.md blockquote{margin:.6rem 0;padding-left:1rem;border-left:2px solid var(--hair);color:var(--muted)}',
  '.md .table{overflow-x:auto;margin:var(--s-3) 0}.md table{width:100%;border-collapse:collapse;font-size:var(--t-sm);line-height:1.5;font-variant-numeric:tabular-nums}',
  '.md :is(th,td){padding:var(--s-2) var(--s-4) var(--s-2) 0;text-align:left;vertical-align:top;overflow-wrap:anywhere;min-width:5rem;border-bottom:var(--hairline) solid var(--hair)}',
  '.md :is(th,td):last-child{padding-right:0}.md tbody tr:last-child td{border-bottom:0}',
  '.md th{color:var(--muted);font-size:var(--t-xs);font-weight:var(--w-medium);text-transform:uppercase;letter-spacing:.08em;border-color:var(--line)}',
  '.md th code{text-transform:none;letter-spacing:normal}.md .align-right{text-align:right}.md .align-center{text-align:center}',
  '.md hr{margin:1rem 0;border-top:1px solid var(--hair)}',
  // Tool calls: quiet lines. A dot fades in when one is done (red if it failed); a faint ring while it runs.
  'details.tool,details.calls{font-size:.9rem;color:var(--muted)}',
  'details.tool>summary,details.calls>summary{list-style:none;cursor:pointer;position:relative;padding-left:17px;overflow-wrap:anywhere}',
  'details.tool>summary::-webkit-details-marker,details.calls>summary::-webkit-details-marker{display:none}',
  ':is(details.tool,details.calls,details.work)>summary .dot{position:absolute;left:0;top:.55em;width:7px;height:7px;border-radius:50%;box-shadow:inset 0 0 0 1.5px var(--faint)}',
  ':is(details.tool,details.calls):not(.live)>summary .call-running{display:none}',
  ':is(details.tool,details.calls,details.work).ok>summary .dot{background:var(--muted);box-shadow:none;animation:none}',
  ':is(details.tool,details.calls,details.work).err>summary .dot{background:var(--red);box-shadow:none;animation:none}',
  // Two lines: what the call is for, then the tool and where it ran, quieter and all in one face.
  'details.tool .what,details.calls .what{display:block;color:var(--fg)}',
  'details.tool .tool-name,details.calls .tool-name{font-size:var(--t-xs);line-height:1.35;color:var(--faint);white-space:nowrap}',
  ':is(details.tool,details.calls) .tool-name code{font-family:inherit;font-size:inherit}',
  ':is(details.tool,details.calls) .what code{font-size:var(--t-sm)}',
  // A run of calls in a row folds into one line: the latest call, and how many there were. Open, the
  // line gives way to the count, and every call is listed under it, each still opening on its own.
  'details.calls>summary .count{font-size:.76rem;color:var(--faint);white-space:nowrap;margin-left:.15rem}',
  'details.calls>summary .count::before{content:"· "}details.calls[open]>summary .count::before{content:none}',
  'details.calls>summary .fails{color:var(--red)}',
  'details.calls>summary .count::after{content:"";display:inline-block;width:.38em;height:.38em;margin-left:.45em;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:translateY(-.2em) rotate(45deg);transition:transform var(--fast)}',
  'details.calls[open]>summary .latest{display:none}',
  'details.calls[open]>summary{padding-left:0}',
  'details.calls[open]>summary .count{margin-left:0}',
  'details.calls[open]>summary .count::after{transform:translateY(0) rotate(-135deg)}',
  'details.calls>.list{display:flex;flex-direction:column;gap:.7rem;margin:.7rem 0 0 3px;padding-left:14px;border-left:1px solid var(--hair)}',
  'details[open].calls>.list{animation:settle .5s cubic-bezier(.2,.7,.2,1)}',
  'details.tool .io{margin:.5rem 0 0 17px;border-radius:var(--r-block);background:var(--code);border:1px solid var(--hair);overflow:hidden}',
  'details[open].tool .io{animation:settle .5s cubic-bezier(.2,.7,.2,1)}',
  'details.tool pre{margin:0;padding:.6rem .8rem;background:none;border-radius:0;font-size:var(--t-xs);white-space:pre-wrap;overflow-wrap:anywhere;max-height:24rem;overflow-y:auto}',
  'details.tool pre.args{color:var(--fg);border-bottom:1px solid var(--hair)}',
  'details.tool pre.out:empty{display:none}',
  'details.tool pre.args:has(+pre.out:empty){border-bottom:0}',
  // The question before a call that changes things: a glass card with the agent's own words, then the command.
  '.approval{position:relative;border-radius:22px;padding:1rem 1rem .9rem;background:var(--glass);backdrop-filter:blur(20px) saturate(140%);-webkit-backdrop-filter:blur(20px) saturate(140%);' +
    'border:1px solid rgb(var(--amber-rgb)/.35);box-shadow:inset 0 1px 0 var(--hi),0 0 40px rgb(var(--amber-rgb)/.08);transition:border-color var(--fast)}',
  '.approval .q{margin:0;font-weight:550}',
  '.approval .sub{margin:.1rem 0 0;font-size:var(--t-sm);color:var(--muted)}',
  '.approval .scopes{margin-top:.5rem;overflow-wrap:anywhere}.approval .scopes code{font-size:var(--t-xs)}',
  '.approval details.raw{margin-top:var(--s-2)}.approval details.raw summary{font-size:var(--t-xs);color:var(--muted);cursor:pointer}',
  '.approval .said{margin:.6rem 0 0;padding-left:.75rem;border-left:1px solid var(--line);white-space:pre-wrap;overflow-wrap:anywhere}',
  // An access request's card (scope-change.ts accessCard): what it lets the agent do, then what happens after Allow.
  '.approval .what{margin:.5rem 0 0;padding:0;list-style:none;font-size:var(--t-sm)}.approval .what>li{margin:.15rem 0;padding:0;text-indent:0;overflow-wrap:anywhere}.approval .what>li::before{content:none}',
  '.approval .next{margin:.4rem 0 0;font-size:var(--t-sm);color:var(--muted)}',
  '.approval pre{margin:.75rem 0 0;padding:.6rem .8rem;border-radius:var(--r-block);background:var(--code);font-size:var(--t-xs);white-space:pre-wrap;overflow-wrap:anywhere}',
  '.approval .buttons{display:flex;gap:.5rem;margin-top:.85rem}',
  // A diff of what a call changes in a file: the file and counts, then lines on green or red.
  `.diff{font-family:${MONO};font-size:.78rem;line-height:1.5;color:var(--fg);max-height:24rem;overflow:auto}`,
  '.approval .diff{margin-top:.75rem;border-radius:12px;background:var(--code);border:1px solid var(--hair)}',
  'details.tool .diff{border-bottom:1px solid var(--hair)}details.tool .diff:has(+pre.out:empty){border-bottom:0}',
  '.diff-head{position:sticky;top:0;z-index:1;display:flex;gap:.75rem;justify-content:space-between;padding:.45rem .7rem;border-bottom:1px solid var(--hair);' +
    'background:color-mix(in srgb,var(--bg) 94%,var(--fg))}',
  '.diff-path{min-width:0;overflow-wrap:anywhere;font-weight:600}.diff-path .dir{font-weight:400;color:var(--muted)}',
  '.diff-n{flex-shrink:0;font-size:.95em}.diff-n .a{color:var(--green)}.diff-n .r{color:var(--red)}',
  '.diff-hunk{padding:.3rem 0}.diff-hunk+.diff-hunk{border-top:1px dashed var(--hair)}',
  '.dl{display:grid;grid-template-columns:1.6em minmax(0,1fr)}',
  '.dg{text-align:center;color:var(--faint);user-select:none;-webkit-user-select:none}',
  '.dt{min-height:1.5em;padding-right:.7rem;white-space:pre-wrap;overflow-wrap:anywhere}',
  '.dl.add{background:rgb(var(--green-rgb)/.12)}.dl.add .dg{color:var(--green)}',
  '.dl.del{background:rgb(var(--red-rgb)/.11)}.dl.del .dg{color:var(--red)}',
  '.dl mark{color:inherit;border-radius:3px;padding:.05em 0}.dl.add mark{background:rgb(var(--green-rgb)/.32)}.dl.del mark{background:rgb(var(--red-rgb)/.3)}',
  `.dl.fold .dt{font-family:${SANS};font-size:.9em;color:var(--faint);padding:.1rem 0}`,
  '.approval .buttons button{height:2.25rem;margin:0;padding:0 1rem;border-radius:12px;border:1px solid var(--hair);background:var(--tint);color:var(--fg);font-size:.9rem;transition:background var(--fast)}',
  '.approval .buttons button:hover{background:var(--hair);color:var(--fg);border-color:var(--hair)}',
  '.approval .buttons .yes,.approval .buttons .yes:hover{background:var(--fg);color:var(--bg);border-color:transparent}',
  '.approval .answer{margin-top:.6rem;font-size:.85rem;color:var(--muted)}',
  // A restart cut the last run off: one quiet line, and a text button only when the pick-up didn't happen on its own.
  '.resume{display:flex;flex-wrap:wrap;align-items:baseline;gap:.25rem .6rem;margin:.75rem 0;font-size:.85rem;color:var(--muted)}.resume p{margin:0}',
  '.resume button{height:auto;min-height:0;margin:0;padding:0;border:0;border-radius:0;background:none;box-shadow:none;color:var(--fg);font-size:inherit;text-decoration:underline;text-decoration-color:var(--hair);text-underline-offset:.2em}',
  '.resume button:hover{background:none;color:var(--fg);text-decoration-color:currentColor}.resume button:disabled{color:var(--muted)}',
  '.approval:has(.answer){border-color:var(--hair);box-shadow:inset 0 1px 0 var(--hi)}',
  // A paper-like composer, with space for local notices only when needed.
  'form.composer{position:sticky;bottom:0;z-index:2;margin:0 calc(var(--s-4) * -1);padding:var(--s-3) var(--s-4) var(--s-5);background:var(--bg)}',
  'form.composer .activity{margin:0 .4rem .6rem;font-size:.85rem;color:var(--muted);overflow-wrap:anywhere}',
  'form.composer .activity:has(#status:empty){display:none}',
  'form.composer .activity .mark-status{display:block}',
  'form.composer .activity button{padding:0;border:0;background:none;color:var(--fg);font:inherit;text-decoration:underline;cursor:pointer}',
  'form.composer .wrap{position:relative}',

  'form.composer .card{position:relative;overflow:hidden;border-radius:16px;padding:1.1rem .8rem .75rem 1.1rem;background:var(--glass);cursor:text;' +
    'border:1px solid var(--muted);box-shadow:var(--shadow);transition:border-color .12s ease-out}',
  'form.composer .card:focus-within{border-color:var(--fg)}',
  // The card is the text box, so typing rings the card, not the textarea inside it.
  'form.composer .card:has(textarea:focus-visible){outline:2px solid var(--green);outline-offset:-1px}',
  'body.wide form.composer textarea:focus-visible{outline:0}',

  'form.composer textarea{display:block;width:100%;font:inherit;font-size:1.03rem;line-height:1.5;height:1.5em;max-height:14rem;overflow-y:hidden;resize:none;padding:0 .4rem 0 0;border:0;outline:0;background:transparent;color:var(--fg);caret-color:var(--green)}',
  // The caret sits at the start of the line; the placeholder starts a hair after it, so the two never overlap.
  'form.composer textarea{padding-left:2px}form.composer textarea::placeholder{color:var(--muted);text-indent:3px}',
  'form.composer .bar{display:flex;align-items:center;gap:.4rem;margin-top:.75rem;min-width:0}',
  // Pills open menus; the global bevelled-button look doesn't apply here.
  'form.composer .pill{display:inline-flex;align-items:center;gap:.45rem;height:2rem;flex:0 1 auto;min-width:0;margin:0;padding:0 .8rem;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--muted);font:inherit;font-size:.78rem;cursor:pointer;transition:background .2s ease,opacity .2s ease}',
  'form.composer .pill:hover,form.composer .pill[aria-expanded=true]{background:var(--hair);color:var(--fg);border-color:var(--hair)}',
  'form.composer .pill:disabled{opacity:.5;cursor:default}',
  // Allow all stays in sight: the pill and its icon turn amber, like a run waiting on you.
  'form.composer #approval[data-value=allow],form.composer #approval[data-value=allow] svg{color:var(--amber)}',
  'form.composer .pill svg{width:13px;height:13px;flex:none;color:var(--muted)}',
  'form.composer .pill span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;max-width:14rem}',
  'form.composer .send{margin:0 0 0 auto;flex:none;width:2.4rem;height:2.4rem;padding:0;border:0;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;' +
    'background:var(--fg);color:var(--bg);transition:background var(--fast) ease-out,color var(--fast) ease-out}',
  'form.composer .send:hover{background:var(--green);color:var(--on-green);border:0}',
  'form.composer .send:disabled{opacity:1;cursor:default;background:var(--tint);color:var(--faint);box-shadow:none}',
  'form.composer .send.stop,form.composer .send.stop:hover{background:var(--fg);color:var(--bg);box-shadow:none}',
  'form.composer .send svg{width:18px;height:18px}',
  // The mic takes Send's place while the box is empty. While it listens it shows the square that stops it.
  'form.composer .mic{margin:0 0 0 auto;flex:none;width:2.4rem;height:2.4rem;padding:0;border:0;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;background:transparent;color:var(--muted)}',
  'form.composer .mic[hidden]{display:none}',
  'form.composer .mic:hover{background:var(--tint);color:var(--fg)}form.composer .mic:disabled{cursor:default;color:var(--faint);background:transparent}',
  'form.composer .mic svg{width:18px;height:18px}form.composer .mic>svg+svg,form.composer .mic[aria-pressed=true]>svg:first-child{display:none}form.composer .mic[aria-pressed=true]>svg+svg{display:block}',
  'form.composer .mic[aria-pressed=true],form.composer .mic[aria-pressed=true]:hover{background:var(--fg);color:var(--bg)}',
  // While the agent works, Stop shows the shell turning; pointing at it (or focusing it) shows the square it does.
  'form.composer .send.stop .shell{width:auto;height:17px;color:inherit}form.composer .send.stop>svg:not(.shell),form.composer .send.stop:is(:hover,:focus-visible)>.shell{display:none}form.composer .send.stop:is(:hover,:focus-visible)>svg:not(.shell){display:block}',
  // Sending while the agent works: Send beside Stop, and the message waits under the chat, dashed, until the next step takes it.
  'form.composer .send+.stop{margin-left:var(--s-2)}',
  '#queued{display:flex;flex-direction:column;align-items:flex-end;gap:var(--s-2);margin:-.5rem 0 1.5rem}#queued[hidden]{display:none}',
  '#queued>.msg.user{background:transparent;border:1px dashed var(--line);display:flex;flex-direction:column;gap:var(--s-2);min-width:min(16rem,85%)}',
  '#queued .q-pics{font-size:var(--t-sm);color:var(--muted)}',
  '#queued .q-bar{display:flex;align-items:center;gap:var(--s-3);font-size:var(--t-xs);color:var(--faint);white-space:normal}',
  '#queued .q-bar .q-label{margin-right:auto;letter-spacing:.06em;text-transform:uppercase}',
  '#queued .q-bar button{padding:0;border:0;border-radius:0;background:none;color:var(--muted);font-size:var(--t-xs);cursor:pointer}#queued .q-bar button:hover{background:none;color:var(--fg);text-decoration:underline;text-underline-offset:.2em}',
  '#queued textarea{width:100%;min-height:3.2rem;resize:vertical;border:0;padding:0;background:transparent;color:var(--fg);font:inherit;line-height:inherit;outline:0}',
  // The menus a pill opens, above the card.
  ':is(form.composer,form.ask) .menu{position:absolute;left:.5rem;bottom:calc(100% + .6rem);z-index:3;width:min(23rem,calc(100% - 1rem));max-height:min(26rem,55vh);overflow-y:auto;padding:.4rem;' +
    'background:var(--glass);backdrop-filter:blur(24px) saturate(150%);-webkit-backdrop-filter:blur(24px) saturate(150%);border:1px solid var(--hair);border-radius:20px;' +
    'box-shadow:inset 0 1px 0 var(--hi),var(--shadow);cursor:default;animation:settle .45s cubic-bezier(.2,.7,.2,1)}',
  ':is(form.composer,form.ask) .menu-head{display:flex;justify-content:space-between;align-items:baseline;gap:1rem;padding:.45rem .65rem .25rem;font-size:.78rem;color:var(--muted)}',
  ':is(form.composer,form.ask) .menu-head b{font-weight:600;color:var(--fg)}',
  ':is(form.composer,form.ask) .menu-label{padding:.55rem .65rem .2rem;font-size:.74rem;color:var(--muted)}',
  ':is(form.composer,form.ask) .house{border-bottom:1px solid var(--line);margin-bottom:.25rem;padding-bottom:.25rem}:is(form.composer,form.ask) .house .menu-label{color:var(--fg);font-weight:500}:is(form.composer,form.ask) .menu-note{margin:0;padding:0 .65rem .3rem;font-size:.74rem;color:var(--muted)}',
  ':is(form.composer,form.ask) .menu-search{display:block;box-sizing:border-box;width:calc(100% - 1.3rem);margin:.4rem .65rem;padding:.55rem .65rem;font:inherit}',
  // Speed and Reasoning: one row each, the same height, the label (Speed with what to expect under it) at the left and
  // the shared segmented control (ui-kit.ts .k-seg) at the right, centred.
  ':is(form.composer,form.ask) :is(.menu-speed,.menu-reasoning){display:flex;flex-wrap:wrap;align-items:center;gap:.35rem .6rem;min-height:2.5rem;padding:.15rem .65rem;font-size:.78rem;color:var(--muted)}',
  // One label column for both rows, and both controls flush right.
  ':is(form.composer,form.ask) :is(.menu-speed,.menu-reasoning)>:first-child{flex:0 0 7.5rem;min-width:0}',
  ':is(form.composer,form.ask) :is(.menu-speed,.menu-reasoning)>.k-seg{margin-left:auto}',
  // The model menu: its header stays, its list scrolls, and the whole fits the room the picker gives it.
  ':is(form.composer,form.ask) #model-menu:not([hidden]){display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box}',
  ':is(form.composer,form.ask) #model-menu>.menu-list{flex:1 1 auto;min-height:0;overflow-y:auto;margin-top:.35rem;padding-top:.15rem;border-top:1px solid var(--hair)}',
  ':is(form.composer,form.ask) #model-menu .model-row .opt-note{min-width:6.75rem;text-align:right}',
  // The header's parts keep their own height: only the list grows and scrolls (iOS Safari stretched the search box).
  ':is(form.composer,form.ask) #model-menu>:not(.menu-list){flex:none}',
  ':is(form.composer,form.ask) #model-menu .menu-search{height:44px;min-height:0;max-height:44px;padding:0 .75rem;font-size:16px;line-height:1.25;-webkit-appearance:none;appearance:none;flex:none}',
  // On a phone each row's label sits above a full-width control, its options sharing the width.
  '@media (max-width:47.99rem){:is(form.composer,form.ask) :is(.menu-speed,.menu-reasoning){flex-wrap:wrap;row-gap:.35rem;padding-block:.3rem}:is(form.composer,form.ask) :is(.menu-speed,.menu-reasoning)>:first-child{flex:1 1 100%}:is(form.composer,form.ask) :is(.menu-speed,.menu-reasoning)>.k-seg{display:flex;width:100%;margin-left:0}:is(form.composer,form.ask) :is(.menu-speed,.menu-reasoning)>.k-seg>*{flex:1 1 0}}',
  ':is(form.composer,form.ask) .menu-reasoning[hidden]{display:none}',
  ':is(form.composer,form.ask) .k-seg>[hidden]{display:none!important}',
  ':is(form.composer,form.ask) .menu-speed .lab{display:flex;flex-direction:column;gap:1px;min-width:0}',
  ':is(form.composer,form.ask) .menu-speed .speed-expect{font-size:13px;line-height:1.3;color:var(--muted);opacity:.8}',
  ':is(form.composer,form.ask) .model-row[hidden]{display:none}',
  ':is(form.composer,form.ask) .level{margin:0;padding:.2rem .55rem;border:1px solid var(--hair);border-radius:999px;background:transparent;color:var(--muted);font:inherit;font-size:.78rem;cursor:pointer}',
  ':is(form.composer,form.ask) .level:hover,:is(form.composer,form.ask) .level:focus-visible{color:var(--fg);border-color:var(--fg);outline:0}',
  ':is(form.composer,form.ask) .level[aria-pressed=true]{background:var(--fg);border-color:var(--fg);color:var(--bg)}',
  'form.composer .pill .pill-note{color:var(--muted)}',
  ':is(form.composer,form.ask) .menu-more{display:block;width:100%;margin:0;padding:.45rem .65rem;border:0;border-radius:12px;background:transparent;color:var(--muted);font:inherit;font-size:.82rem;text-align:left;cursor:pointer}',
  ':is(form.composer,form.ask) .menu-more:hover,:is(form.composer,form.ask) .menu-more:focus-visible{background:var(--tint);color:var(--fg);outline:0}',
  ':is(form.composer,form.ask) .menu-connect{display:block;margin:.3rem 0 0;padding:.5rem .65rem;border-top:1px solid var(--hair);color:var(--muted);font-size:.82rem;text-decoration:none}:is(form.composer,form.ask) .menu-connect:hover,:is(form.composer,form.ask) .menu-connect:focus-visible{color:var(--fg);background:var(--tint);outline:0}',
  ':is(form.composer,form.ask) .menu-empty{padding:.6rem .65rem;color:var(--muted);font-size:.9rem}',
  ':is(form.composer,form.ask) .menu [hidden]{display:none}',
  ':is(form.composer,form.ask) .model-row{display:flex;align-items:center}',
  ':is(form.composer,form.ask) .model-row .opt{flex:1;min-width:0;width:auto}',
  ':is(form.composer,form.ask) .model-favorite{flex:none;margin:0;padding:.45rem;border:0;border-radius:8px;background:transparent;color:var(--muted);font-size:1.2rem;cursor:pointer}',
  ':is(form.composer,form.ask) .model-favorite:hover,:is(form.composer,form.ask) .model-favorite:focus-visible{background:var(--tint);color:var(--fg)}',
  ':is(form.composer,form.ask) .model-favorite[aria-pressed=true]{color:var(--green)}',
  // Saved "always allow" rules under the permissions choices, each with a button to ask again.
  'form.composer .rule{display:flex;align-items:center;gap:.65rem;padding:.2rem .2rem .2rem .65rem;font-size:.88rem}',
  'form.composer .rule span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  'form.composer .rule-remove{flex:none;margin:0;padding:.3rem .55rem;border:0;border-radius:8px;background:transparent;color:var(--muted);font:inherit;font-size:.8rem;cursor:pointer}',
  'form.composer .rule-remove:hover,form.composer .rule-remove:focus-visible{background:var(--tint);color:var(--fg)}',
  ':is(form.composer,form.ask) .opt{display:flex;align-items:center;gap:.65rem;width:100%;margin:0;padding:.6rem .65rem;border:0;border-radius:12px;background:transparent;color:var(--fg);font:inherit;font-size:.92rem;text-align:left;cursor:pointer}',
  ':is(form.composer,form.ask) .opt:hover,:is(form.composer,form.ask) .opt:focus-visible{background:var(--tint);color:var(--fg);border:0;outline:0}',
  ':is(form.composer,form.ask) .opt-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  ':is(form.composer,form.ask) .opt-note{color:var(--muted);font-size:.8rem;white-space:nowrap;font-variant-numeric:tabular-nums}',
  ':is(form.composer,form.ask) .opt svg{width:16px;height:16px;flex:none;color:var(--green);visibility:hidden}',
  ':is(form.composer,form.ask) .opt[aria-selected=true] svg{visibility:visible}',
  'form.composer .mdot{width:7px;height:7px;border-radius:50%;flex:none;background:var(--faint)}',
  'form.composer .mdot.on{background:var(--green)}',
  // Motion is ambient, never needed: with reduced motion the states are the same, just still.
  '@media (prefers-reduced-motion:reduce){#log>*,details[open].tool .io,details[open].calls>.list,:is(form.composer,form.ask) .menu,:is(details.tool,details.calls,details.work).live>summary .dot,details.calls>summary .count::after,.msg.working .pip{animation:none}form.composer *{transition:none}}',
  'article.docs :not(pre)>code{padding:.08em .35em;border-radius:5px;background:var(--code);font-size:.88em}',
  'article.docs .note{max-width:44rem;margin:1rem 0;padding:.7rem 1.1rem;border:1px solid rgb(var(--amber-rgb)/.35);border-radius:14px;font-size:.9rem;color:var(--muted)}',
  'article.docs .note>:first-child{margin-top:0}article.docs .note>:last-child{margin-bottom:0}',
  // A command: one line of mono on a quiet surface, and a copy button docs.js reveals.
  '.cmd{display:flex;align-items:center;gap:.5rem;max-width:44rem;margin:.75rem 0;border-radius:12px;background:var(--code)}',
  '.cmd pre{flex:1;min-width:0;margin:0;padding:.75rem 1rem;background:none;border-radius:0;font-size:.88rem;white-space:pre-wrap;overflow-wrap:anywhere}',
  // The copy button (COPY_INNER): a quiet round icon button, outlined on hover, a check for a moment once it has copied.
  ':is(button.copy,.md .code-copy,.md .code-wrap){all:unset;flex:none;display:inline-flex;align-items:center;height:var(--control-sm,1.75rem);padding:0 .65rem;border-radius:999px;font-size:.8125rem;line-height:1;color:var(--muted);cursor:pointer;white-space:nowrap}',
  ':is(button.copy,.md .code-copy){box-sizing:border-box;width:var(--control-sm,1.75rem);padding:0;justify-content:center}.cmd .copy{margin-right:.5rem}',
  ':is(button.copy,.md .code-copy,.md .code-wrap):hover{color:var(--fg);box-shadow:inset 0 0 0 1px var(--fg)}:is(button.copy,.md .code-copy,.md .code-wrap):focus-visible{outline:var(--stroke) solid var(--fg);outline-offset:2px}',
  ':is(button.copy,.md .code-copy).done{color:var(--fg)}',
  ':is(.c-idle,.c-done){display:inline-flex;align-items:center;gap:.375rem}.c-done{display:none}.done>.c-idle{display:none}.done>.c-done{display:inline-flex}',
  ':is(.c-idle,.c-done)>svg{width:1rem;height:1rem;flex:none}',
  // Tables: a quiet frame, scrolling sideways on a narrow screen rather than squeezing.
  '.tbl{overflow-x:auto;margin:1rem 0;border:1px solid var(--hair);border-radius:14px}',
  '.tbl table{width:100%;border-collapse:collapse;font-size:.9rem}',
  '.tbl :is(th,td){padding:.6rem 1rem;text-align:left;vertical-align:baseline;border-top:1px solid var(--hair)}',
  '.tbl th{border-top:0;font-size:.78rem;font-weight:500;color:var(--faint)}',
  '.tbl td:first-child{white-space:nowrap}.tbl td+td{color:var(--muted)}',
  'article.docs .tbl code{padding:0;background:none}',
  // In the docs a table keeps to the text column: options in ink mono, the first column as narrow as it can be.
  'article.docs .tbl{max-width:44rem}article.docs .tbl th:first-child{white-space:nowrap}',
  `article.docs .tbl td:first-child{width:1%;color:var(--fg)}article.docs .tbl td:first-child code{font-size:.86rem}article.docs .tbl.ref td:nth-child(3){white-space:nowrap;font-size:.84rem}article.docs .tbl.wrap1 td:first-child{white-space:normal;width:30%}`,
  'article.docs a{text-decoration-color:color-mix(in srgb,currentColor 40%,transparent);text-underline-offset:.15em}',
  'article.docs a:is(:hover,:focus-visible){color:var(--fg);text-decoration-color:currentColor;text-decoration-thickness:var(--stroke)}',
  '@media(max-width:540px){.tbl thead{display:none}.tbl td{display:block;white-space:normal!important;overflow-wrap:anywhere}.tbl td+td{padding-top:0;border-top:0}' +
    // A docs table row on a phone: two lines. The first column and (in three) the last on top, the middle under them.
    'article.docs .tbl tbody tr{display:grid;grid-template-columns:minmax(0,1fr);row-gap:.15rem;padding:11px 0;border-bottom:1px solid var(--hair)}' +
    'article.docs .tbl td,article.docs .tbl td:first-child{padding:0!important;border:0;width:auto;min-width:0}' +
    'article.docs .tbl.ref tbody tr{grid-template-columns:minmax(0,1fr) auto;column-gap:1rem}article.docs .tbl.kv tbody tr{grid-template-columns:minmax(5rem,32%) minmax(0,1fr);column-gap:1rem}' +
    'article.docs .tbl.ref td:nth-child(2){grid-column:1/-1;grid-row:2}article.docs .tbl.ref td:nth-child(3){grid-column:2;grid-row:1;text-align:right}}',
  FOOT_AND_SHELL,
  SYSTEM,
  CHAT,
  MACHINE_CARD_CSS,
  RECORD_CARD_CSS,
  CHANGE_CARD_CSS,
  DOCS_CSS,
  // Wide, the conversation sits in the middle of the space right of the sidebar, so the gutters either side match at every width.
  // The top bar has no line under it: its background alone keeps messages from showing through (Cameron, 2026-11-24).
  '@media(min-width:48rem){body.wide{margin-left:calc(16rem + max(0rem,(100% - 16rem - 43rem)/2))}'+
    'html:has(body.wide){overflow-x:clip}.thread-bar{border-bottom:0}}',
  '[hidden]{display:none!important}',
  // Mobile app view (<=48rem): unified slide-over drawer (works with pure CSS via #nav-open, enhanced by /nav.js),
  // single-row sticky header on Home/app pages and Chat, touch-sized controls, safe-area insets and visualViewport alignment.
  '@media(max-width:47.99rem){body.app{display:block}' +
    'body:has(#nav-open:checked){overflow:hidden}' +
    '.nav-scrim{position:fixed;inset:0;z-index:39;background:rgb(28 26 23/.28);cursor:pointer}' +
    'body:has(#nav-open:checked) .nav-scrim{display:block}' +
    ':is(body.app,body.wide) .app-nav{position:fixed;top:0;left:0;bottom:0;z-index:40;width:min(19rem,86vw);height:100vh;height:100dvh;display:flex;flex-direction:column;overflow-y:auto;' +
      'padding:env(safe-area-inset-top) .75rem max(1rem,env(safe-area-inset-bottom));border-right:1px solid var(--hair);background:var(--bg);' +
      'transform:translateX(-100%);visibility:hidden;transition:transform var(--fast) ease-out,visibility var(--fast)}' +
    'body:has(#nav-open:checked) :is(body.app,body.wide) .app-nav,body:has(#nav-open:checked) .app-nav{transform:translateX(0);visibility:visible}' +
    '.app-nav .nav-close{display:inline-grid;place-items:center;position:absolute;top:calc(.55rem + env(safe-area-inset-top));right:.5rem;z-index:2;width:2.5rem;height:2.5rem;margin:0;padding:0;border:0;border-radius:var(--r-pill);background:transparent;color:var(--muted);cursor:pointer}' +
    '.app-nav .nav-close:hover{background:var(--tint2);color:var(--fg)}.app-nav .nav-close svg{width:18px;height:18px}' +
    '.app-nav .who .menu{max-height:min(24rem,60dvh)}' +
    '.nav-toggle{display:inline-grid;place-items:center;position:relative;flex:none;width:2.5rem;height:2.5rem;margin:0;padding:0;border:0;border-radius:var(--r-pill);background:transparent;color:var(--fg);cursor:pointer}' +
    '.nav-toggle:hover{background:var(--tint2);color:var(--fg)}.nav-toggle svg{width:20px;height:20px}' +
    'body.wide:has(.app-nav a[href="/inbox"] .state.count) .thread-bar .nav-toggle::after{content:"";position:absolute;top:6px;right:5px;width:6px;height:6px;border-radius:50%;background:var(--fg);box-shadow:0 0 0 2px var(--bg)}' +
    '.app-top .m-inbox{display:inline-flex;align-items:center;gap:.25rem;flex:none;margin-left:auto;height:2rem;padding:0 .65rem;border:1px solid var(--fg);border-radius:var(--r-pill);font-size:var(--t-xs);font-weight:var(--w-medium);color:var(--fg);text-decoration:none;white-space:nowrap}' +
    '.app-top .m-inbox:hover{background:var(--tint2)}.app-top .m-inbox svg{width:17px;height:17px;flex:none}' +
    '.app-top{position:sticky;top:0;z-index:20;height:auto;min-height:calc(3.25rem + env(safe-area-inset-top));display:flex;align-items:center;justify-content:flex-start;gap:var(--s-2);' +
      'padding:env(safe-area-inset-top) max(var(--s-3),env(safe-area-inset-right)) 0 max(var(--s-2),env(safe-area-inset-left));border-bottom:1px solid var(--hair);background:var(--bg)}' +
    '.app-top nav{display:none}' +
    '.app-top:has(.app-crumb.is-home) .app-mark{display:inline-flex}.app-top:has(.app-crumb.is-home) .app-crumb{display:none}' +
    `.app-top .app-crumb{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:${DISPLAY};font-size:var(--d-sm);font-weight:var(--w-regular);color:var(--fg)}` +
    '.app-body>main{padding:var(--s-4) max(var(--s-4),env(safe-area-inset-right)) calc(var(--s-6) + env(safe-area-inset-bottom)) max(var(--s-4),env(safe-area-inset-left))}' +
    // Mobile chat: one sticky row for the drawer, thread title and agent settings.
    'body.wide:has(.app-nav a.item){padding:0 max(var(--s-4),env(safe-area-inset-right)) 0 max(var(--s-4),env(safe-area-inset-left))}' +
    'body.wide:has(.app-nav a.item)>header,body.wide:has(.app-nav a.item)>hr,body.wide:has(.app-nav a.item) .thread-nav{display:none}' +
    'body.wide:has(.app-nav a.item) .thread-bar[hidden]{display:flex!important}' +
    '.thread-bar{z-index:20;min-height:calc(3.25rem + env(safe-area-inset-top));margin:0 calc(max(var(--s-4),env(safe-area-inset-left)) * -1);' +
      'padding:env(safe-area-inset-top) max(var(--s-2),env(safe-area-inset-right)) 0 max(var(--s-2),env(safe-area-inset-left));gap:var(--s-2)}' +
    '.thread-bar .tb-main{flex-direction:column;align-items:flex-start;gap:0;padding:.25rem 0}' +
    '.thread-bar h1{max-width:100%;margin:0;font-size:1rem;line-height:1.25}' +
    '.thread-bar .title-edit{padding:0}.thread-bar .tb-sub{font-size:var(--t-xs);line-height:1.2}' +
    '.thread-bar .m-inbox{margin-left:0}' +
    '.thread-bar .nav-toggle,.chat-meta summary{display:inline-grid;place-items:center;width:calc(var(--control) + var(--s-3));height:calc(var(--control) + var(--s-3))}' +
    'body.wide:not(:has(.app-nav a.item)) .thread-bar .nav-toggle{display:none}' +
    '.chat-meta summary{padding:0;border-radius:var(--r-pill);color:var(--fg)}.chat-meta summary:hover,.chat-meta[open] summary{background:var(--tint)}' +
    '.chat-meta summary svg{width:20px;height:20px}' +
    '.chat-meta p{top:calc(100% + var(--s-1));background:var(--bg);border:var(--hairline) solid var(--fg);border-radius:var(--r-panel);box-shadow:none;width:min(19rem,calc(100vw - 2 * var(--s-4)))}' +
    '.chat-meta p a{display:inline-flex;align-items:center;min-height:var(--control)}' +
    // Mobile reading, composer and touch ergonomics (including Android PWA visualViewport sizing).
    'body.wide{min-height:var(--vvh,100dvh)}' +
    '#log{margin:var(--s-4) 0 var(--s-4);gap:var(--s-3);padding-bottom:var(--s-3)}' +
    'form.composer{margin:0 calc(max(var(--s-4),env(safe-area-inset-left)) * -1);padding:.5rem max(var(--s-3),env(safe-area-inset-right)) calc(.75rem + env(safe-area-inset-bottom)) max(var(--s-3),env(safe-area-inset-left));background:var(--bg)}' +
    'form.composer .plus,form.composer :is(.send,.mic){width:2.5rem;height:2.5rem}' +
    'form.composer textarea{min-height:2.5rem;height:2.5rem;padding:.5rem .25rem .5rem .35rem;font-size:1rem}' +
    ':is(form.composer,form.ask) .menu,form.composer .plus-menu{left:0;right:0;width:auto;max-height:min(26rem,55dvh)}' +
    ':is(form.composer,form.ask) :is(.row,.opt){min-height:2.75rem}' +
    ':is(form.composer,form.ask) .menu-search{font-size:1rem;height:2.5rem}' +
    'body .approval .buttons{gap:var(--s-2)}body .approval .buttons button:not([data-control]):not([data-control]){height:var(--control);padding:0 var(--s-4);font-size:var(--t-sm)}' +
    '.approval .buttons .yes::after,.approval .buttons [data-approve=no]::after{display:none}' +
    '.feedback>button{width:max(2.25rem,var(--control-sm));height:max(2.25rem,var(--control-sm))}' +
    'body :is(input:is([type=text],[type=number],[type=url],[type=password],[type=search],[type=email],[type=tel],[type=date],[type=time],[type=datetime-local],:not([type])),select,textarea){font-size:1rem}' +
    '}',
  '@media(prefers-color-scheme:dark) and (max-width:47.99rem){.nav-scrim{background:rgb(0 0 0/.55)}}',
  '@media(prefers-reduced-motion:reduce){:is(body.app,body.wide) .app-nav{transition:none}}',
  // Taps: no grey flash from the browser, and every control answers the instant it's pressed (opacity, so the size never changes).
  // The page's own colour on the root too, so what iOS paints behind the keyboard and past the edges matches the theme.
  'html{-webkit-tap-highlight-color:transparent;background:var(--bg)}' +
    ':is(button,summary,[role=button],input[type=submit]):active:not(:disabled){opacity:.7;transition:none}' +
    ':is(.app-nav a,.threads a):active{background:var(--tint2);transition:none}' +
    // A form that was sent waits visibly, so nobody taps twice (nav.js sets aria-busy).
    'form[aria-busy=true] :is(button,input[type=submit]):not([aria-busy]){opacity:.55;cursor:progress}',
  // Moving between pages: a 120ms cross-fade, with the sidebar held still, in browsers that do it.
  '@view-transition{navigation:auto}::view-transition-old(root),::view-transition-new(root){animation-duration:120ms;animation-timing-function:ease-out}' +
    '@media(min-width:48rem){.app-nav{view-transition-name:sidebar}}' +
    '@media(prefers-reduced-motion:reduce){@view-transition{navigation:none}}',
  // Touch screens: iOS zooms the page into any field under 16px, so fields are at least that; header links get a finger-sized height.
  '@media(pointer:coarse){input:not([type=checkbox],[type=radio],[type=range],[type=file],[type=hidden]),select,textarea{font-size:max(1rem,1em)!important}' +
    'body.landing header nav a{display:inline-flex;align-items:center;min-height:2.75rem}' +
    // At 44px the top bar's buttons need no extra ring of space.
    'body .thread-bar .nav-toggle,body .chat-meta summary{width:var(--control);height:var(--control)}}',
  '@media(hover:none){.approval .buttons .yes::after,.approval .buttons [data-approve=no]::after{display:none}}',
  // ---- Rail + Trail (Cameron, 2026-12-05): the chat page. A 64px or 192px rail, a 64px header, a 680px column of messages over a
  // 720px composer, and thread details in a 300px column at the right. Scoped to body.rt; last, so it wins over the older rules.
  'body:is(.rt,.app){--rail-width:64px}',
  'body.rt{max-width:none;margin:0;padding:0 0 0 var(--rail-width);min-height:100vh;min-height:var(--vvh,100dvh);display:flex;flex-direction:column;background:var(--bg)}',
  'body.rt>main{flex:1;display:flex;flex-direction:column;min-width:0}',
  // The rail.
  'body:is(.rt,.app) .app-nav.rail{position:fixed;top:0;left:0;bottom:0;z-index:30;width:var(--rail-width);display:flex;flex-direction:column;align-items:center;gap:6px;margin:0;padding:18px 0;box-sizing:border-box;border:0;background:var(--bg);color:var(--muted);font-size:var(--t-sm)}',
  'body:is(.rt,.app) .rail .rl{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}',
  'body:is(.rt,.app) .rail-logo{display:flex;margin-bottom:14px;color:var(--fg);text-decoration:none}body:is(.rt,.app) .rail-logo .logo{width:34px;height:24px;position:static}',
  // The agent switcher, in the header: the name in Comfortaa and a caret, a pill on hover or while open.
  'body:is(.rt,.app) .agent-switch{position:relative;flex:none;min-width:0}body:is(.rt,.app) .agent-switch>summary::-webkit-details-marker{display:none}',
  `body:is(.rt,.app) .agent-switch>summary{list-style:none;display:flex;align-items:center;gap:6px;height:36px;max-width:16rem;padding:0 10px 0 12px;border-radius:var(--r-pill);color:var(--fg);font-family:${DISPLAY};font-size:15px;font-weight:var(--w-regular);cursor:pointer}`,
  'body:is(.rt,.app) .agent-switch>summary:hover,body:is(.rt,.app) .agent-switch[open]>summary{background:var(--tint)}body:is(.rt,.app) .agent-switch>summary:focus-visible{outline:1.5px solid var(--fg);outline-offset:2px}',
  'body:is(.rt,.app) .agent-switch>summary .name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}body:is(.rt,.app) .agent-switch>summary .caret{flex:none;width:14px;height:14px;color:var(--muted)}',
  'body:is(.rt,.app) .crumb-sep{flex:none;color:var(--faint)}',
  'body.app .top-crumb{flex:1;min-width:0;display:flex;align-items:center;gap:8px}body.app .top-crumb:has(.agent-switch){margin-left:-12px}body.app .top-crumb:has(.is-home) .crumb-sep{display:none}',
  `body:is(.rt,.app) .rail-av{display:flex;align-items:center;justify-content:center;width:40px;height:40px;padding:0;border-radius:var(--r-pill);background:var(--fg);color:var(--bg);font:500 16px/1 ${DISPLAY};cursor:pointer;text-decoration:none}`,
  'body:is(.rt,.app) .rail-av.new{background:var(--tint2);color:var(--fg)}body:is(.rt,.app) .rail-av.new svg{width:18px;height:18px}',
  'body:is(.rt,.app) .rail-items,body:is(.rt,.app) .rail-foot{display:flex;flex-direction:column;align-items:center;gap:6px}body:is(.rt,.app) .rail-foot{margin-top:auto;gap:10px}',
  'body:is(.rt,.app) .rail .rb{position:relative;display:flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:12px;color:var(--muted);text-decoration:none}',
  'body:is(.rt,.app) .rail .rb:hover{background:var(--tint);color:var(--fg)}body:is(.rt,.app) .rail .rb[aria-current]{background:var(--tint2);color:var(--fg)}',
  'body:is(.rt,.app) .rail .rb svg{width:20px;height:20px;flex:none}',
  // A count badge: a 16px pill off the icon's top-right corner, just outside where the 6px dot sits, cut out of the icon by a
  // ring of the page colour. Longhands: `font:600 10px/16px inherit` is invalid, so the badge took the rail's 14px text.
  'body:is(.rt,.app) .rail .rb .state.count{position:absolute;top:1px;right:1px;min-width:16px;height:16px;padding:0 4px;box-sizing:border-box;border-radius:var(--r-pill);background:var(--fg);color:var(--bg);box-shadow:0 0 0 2px var(--bg);font-size:10px;font-weight:600;line-height:16px;font-variant-numeric:tabular-nums;letter-spacing:0;text-align:center}',
  'body:is(.rt,.app) .rail .rb .dot{position:absolute;top:8px;right:8px;width:6px;height:6px;border-radius:50%;background:var(--fg)}',
  // Keep the icons on the same axis in both widths. Only the destinations scroll in short windows.
  'body:is(.rt,.app) .rail-logo span,body:is(.rt,.app) .rail .rail-labels{display:none}',
  '@media(min-width:48rem){' +
    'body:is(.rt,.app) .rail .rail-labels{display:flex;border:0;padding:0;background:transparent;font:inherit;cursor:pointer}' +
    'body:is(.rt,.app) .rail .rail-labels[aria-expanded=true] .arrow{transform-origin:15px 12px;transform:scaleX(-1)}' +
    'body:is(.rt,.app) .rail-items{width:100%;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none}' +
    'body:is(.rt,.app) .rail-items[data-more]{mask-image:linear-gradient(to bottom,transparent,#000 var(--above,0px),#000 calc(100% - var(--below,0px)),transparent)}' +
    'body:is(.rt,.app) .rail-items[data-more*=t]{--above:var(--s-5)}body:is(.rt,.app) .rail-items[data-more*=b]{--below:var(--s-5)}' +
    'body:is(.rt,.app) .rail :is(.rb,.rail-av,.rail-logo,.rail-foot){flex:none}' +
    'body:is(.rt,.app) .rail .rb:focus-visible{outline-offset:-2px}' +
    'body:is(.rt,.app)[data-rail-labels]{--rail-width:192px}' +
    'body[data-rail-labels] .app-nav.rail{align-items:stretch;padding-inline:var(--s-3)}' +
    'body[data-rail-labels] .rail :is(.rail-items,.rail-foot){align-items:stretch}' +
    'body[data-rail-labels] .rail .rail-logo{align-self:flex-start;align-items:center;gap:11px;margin-left:9px;height:24px}' +
    'body[data-rail-labels] .rail .rail-logo .logo{width:22px;height:16px}' +
    `body[data-rail-labels] .rail .rail-logo span{display:block;font:var(--w-regular) var(--d-sm)/1 ${DISPLAY}}` +
    'body[data-rail-labels] .rail :is(.rb,.rail-av.new){width:auto;justify-content:flex-start;gap:var(--s-3);padding:0 10px;font:inherit;border-radius:var(--r-block)}' +
    'body[data-rail-labels] .rail .rail-av.new svg{flex:none;width:20px;height:20px}' +
    'body[data-rail-labels] .rail .rl{position:static;width:auto;height:auto;clip-path:none;text-overflow:ellipsis}' +
    'body[data-rail-labels] .rail .rb :is(.state.count,.dot){position:static;flex:none;margin-left:auto;box-shadow:none}' +
    'body[data-rail-labels] .rail .rail-who>.menu{left:calc(100% + var(--s-3))}' +
  '}',
  // At very low heights let the whole stack scroll. Keep the account popover outside the scroll clip.
  '@media(min-width:48rem) and (max-height:24rem){body:is(.rt,.app) .app-nav.rail{overflow-y:auto;scrollbar-width:none}body:is(.rt,.app) .rail-items{flex:none;overflow:visible}body:is(.rt,.app) .rail .rail-who>.menu{position:fixed;left:var(--rail-width);bottom:var(--s-4)}}',
  // Recent threads (Cameron, 2026-12-13): only in the phone drawer.
  'body:is(.rt,.app) .rail-recent{display:none}',
  'body:is(.rt,.app) .rail-who{position:relative}body:is(.rt,.app) .rail-who>summary{list-style:none;cursor:pointer}body:is(.rt,.app) .rail-who>summary::-webkit-details-marker{display:none}',
  'body:is(.rt,.app) .rail .rail-who[open]>summary.rb{background:var(--tint2);color:var(--fg)}',
  // The rail's menus open to its right.
  'body:is(.rt,.app) :is(.rail-who,.agent-switch)>.menu{position:absolute;left:52px;top:0;z-index:31;width:16rem;max-height:calc(100dvh - 2rem);overflow-y:auto;display:flex;flex-direction:column;padding:6px;border:1px solid var(--line);border-radius:var(--r-panel);background:var(--bg);color:var(--fg);box-shadow:none}',
  'body:is(.rt,.app) .rail .rail-who>.menu{top:auto;bottom:0}body:is(.rt,.app) .agent-switch>.menu{left:0;top:calc(100% + 4px);z-index:25}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu :is(a,button).act,body:is(.rt,.app) :is(.rail,.agent-switch) .menu .acct{display:flex;align-items:center;gap:10px;min-height:36px;padding:0 10px;border:0;border-radius:10px;background:none;color:var(--fg);font:inherit;font-size:var(--t-sm);text-align:left;text-decoration:none;cursor:pointer;width:100%;box-sizing:border-box}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu :is(a,button):hover{background:var(--tint2)}body:is(.rt,.app) :is(.rail,.agent-switch) .menu svg{width:16px;height:16px;flex:none;color:var(--muted)}body:is(.rt,.app) :is(.rail,.agent-switch) .menu .acct svg{margin-left:auto}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu .acct .name,body:is(.rt,.app) :is(.rail,.agent-switch) .menu .acct .handle{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu .acct .avatar{width:20px;height:20px;border-radius:50%;flex:none;display:inline-flex;align-items:center;justify-content:center;font-size:10px;background:var(--tint2)}',
  'body:is(.rt,.app) .rail-who .avatar{position:relative;overflow:hidden}body:is(.rt,.app) .rail-who .avatar>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit}',
  // Switching: a plain arc takes the avatar's place, same box, so the row doesn't move (Cameron, 2026-12-15).
  'body:is(.rt,.app) .rail-who .acct[aria-busy=true] .avatar{background:none;color:transparent}body:is(.rt,.app) .rail-who .acct[aria-busy=true] .avatar>img{visibility:hidden}',
  'body:is(.rt,.app) .rail-who .acct[aria-busy=true] .avatar::after{content:"";position:absolute;inset:2px;border-radius:50%;border:1.5px solid var(--fg);border-left-color:transparent;animation:turn 1s linear infinite}',
  '@media(prefers-reduced-motion:reduce){body:is(.rt,.app) .rail-who .acct[aria-busy=true] .avatar::after{animation:none}}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu .acct .state{flex:none;font-size:var(--t-xs);color:var(--fg)}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu .bal-row .bal{margin-left:auto;color:var(--muted);font-variant-numeric:tabular-nums}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu hr{margin:6px 4px;border:0;border-top:1px solid var(--hair)}body:is(.rt,.app) :is(.rail,.agent-switch) .menu form{margin:0}',
  // The header.
  'body.rt .rt-head{position:sticky;top:0;z-index:20;height:64px;flex:none;display:flex;flex-wrap:nowrap;align-items:center;justify-content:space-between;gap:var(--s-3);padding:0 20px 0 12px;background:var(--bg);box-sizing:border-box}',
  'body.rt .rt-head .nav-toggle{display:none}',
  'body.rt .crumb{position:relative;flex:0 1 auto;min-width:0;display:flex;align-items:center;gap:4px}',
  // The agent switcher and the caret keep their size; only the thread title gives way (with the Messenger column on, the header is narrower).
  'body.rt .crumb>.crumb-sep,body.rt .crumb-btn .caret{flex:none}',
  'body.rt .crumb-btn{display:flex;align-items:center;gap:10px;max-width:100%;height:36px;margin:0;padding:0 14px 0 12px;border:0;border-radius:var(--r-pill);background:transparent;color:var(--muted);font:inherit;font-size:var(--t-sm);cursor:pointer;min-width:0}',
  'body.rt .crumb-btn:hover,body.rt .crumb-btn[aria-expanded=true]{background:var(--tint);border:0;color:var(--muted)}',
  'body.rt .crumb-btn .title-edit{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--fg)}',
  'body.rt .crumb-btn .caret{flex:none;width:14px;height:14px}',
  'body.rt .crumb .title-input{width:min(32rem,60vw);height:36px;padding:0 14px;border:1px solid var(--fg);border-radius:var(--r-pill);background:var(--bg);color:var(--fg);font:inherit;font-size:var(--t-sm);outline:none}',
  'body.rt .thread-menu{position:absolute;top:calc(100% + 4px);left:0;z-index:25;min-width:13rem;display:flex;flex-direction:column;padding:6px;border:1px solid var(--line);border-radius:var(--r-panel);background:var(--bg)}',
  'body.rt .thread-menu:has(.tp-row){width:min(21rem,calc(100vw - 2rem));overflow-y:auto;max-height:calc(100dvh - 5rem - env(safe-area-inset-top));overscroll-behavior:contain}',
  'body.rt .thread-menu .tp-label,body.rt .thread-menu .tp-rule{flex:none;border-top:1px solid var(--line);margin:5px 0}',
  'body.rt .thread-menu:not(:has(.tp-row:not([hidden]))) .tp-label{display:none}',
  'body.rt .thread-menu .tp-label{padding:10px 10px 0;color:var(--muted);font-size:var(--t-xs)}',
  'body.rt .thread-menu .tp-row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}',
  'body.rt .thread-menu .tp-row small{color:var(--muted);flex:none}',
  'body.rt .thread-menu .act.tp-row:not([aria-current]){padding-left:36px}body.rt .thread-menu .act.tp-row[aria-current]{background:var(--tint2);font-weight:600}',
  'body.rt .thread-menu .act{display:flex;align-items:center;gap:10px;min-height:36px;padding:0 10px;border:0;border-radius:10px;background:none;color:var(--fg);font:inherit;font-size:var(--t-sm);text-align:left;text-decoration:none;cursor:pointer}',
  // Its buttons sit in a column: no button+button gap (Archive stood 8px right of Rename).
  'body.rt .thread-menu .act{margin:0}',
  'body.rt .thread-menu .act:disabled{color:var(--muted);cursor:default;opacity:1}',
  'body.rt .thread-menu .act:not(:disabled):hover,body.rt .thread-menu .act:focus-visible{background:var(--tint2)}body.rt .thread-menu svg{width:16px;height:16px;flex:none;color:var(--muted)}',
  'body.rt .head-acts{flex:none;display:flex;align-items:center;gap:8px;color:var(--muted)}',
  // Send feedback is the header's megaphone on a computer (Cameron, 2026-12-09: "next to the magnifying glass"), the thread menu's on a phone.
  '@media(min-width:48rem){body.rt .thread-menu .fb-menu{display:none}}',
  // Search threads (⌘K): a magnifying glass in the details toggle's box (Cameron, 2026-12-08).
  'body.rt .k-chip{display:flex;align-items:center;justify-content:center;width:32px;height:28px;padding:0;border:1px solid var(--line);border-radius:var(--r-pill);color:var(--fg);text-decoration:none;box-sizing:border-box}body.rt .k-chip svg{width:16px;height:16px}',
  `body.rt .k-chip:hover{background:var(--tint);color:var(--fg)}`,
  'body.rt .details-toggle{display:flex;align-items:center;justify-content:center;width:32px;height:28px;margin:0;padding:0;border:1px solid var(--line);border-radius:var(--r-pill);background:transparent;color:var(--fg);box-sizing:border-box}',
  'body.rt .details-toggle:hover{background:var(--tint);border-color:var(--line)}body.rt .details-toggle[aria-pressed=true]{background:var(--tint2);border-color:transparent}body.rt .details-toggle svg{width:16px;height:16px}',
  'body.rt .new-pill{display:inline-flex;align-items:center;height:28px;padding:0 12px;border-radius:var(--r-pill);background:var(--fg);color:var(--bg);font-size:12px;font-weight:var(--w-medium);text-decoration:none;box-sizing:border-box}',
  'body.rt .new-pill:hover{color:var(--bg);opacity:.86}body.rt .new-pill svg{display:none}',
  // The columns: the chat in the middle, details at the right.
  'body.rt .rt-cols{flex:1;display:flex;min-height:0}',
  'body.rt #chat{flex:1;min-width:0;display:flex;flex-direction:column;padding:0 var(--s-5)}',
  'body.rt:has(#details:not([hidden])) #chat{margin-right:300px}',
  'body.rt #log{width:100%;max-width:680px;margin:20px auto var(--s-5);gap:26px}',
  'body.rt #queued{width:100%;max-width:680px;margin:0 auto}',
  // Messages: the owner's in a tinted bubble at the right; the agent's bare, no avatar.
  'body.rt #log .msg.user{max-width:460px;padding:11px 18px;border-radius:20px 20px 6px 20px;background:var(--tint2);font-size:15.5px;line-height:1.5}',
  'body.rt #log>.msg.assistant:not(.working){font-size:var(--t-md);line-height:1.65;color:var(--fg)}',
  'body.rt #log .feedback{display:flex;gap:2px;margin:-14px 0 0 -6px;color:var(--muted)}',
  'body.rt #log .feedback>button{display:flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border:0;border-radius:var(--r-pill);background:transparent;color:var(--muted)}',
  'body.rt #log .feedback>button:hover{background:var(--tint);color:var(--fg)}body.rt #log .feedback>button svg{width:16px;height:16px}',
  '@media(min-width:48rem){body.rt #log .feedback>button{opacity:1}}',
  // Messenger keeps words between runs of tools in the transcript. Only a closed, successful fold
  // trades its latest action for the step count; opening it restores the full trail.
  'body.rt:has(.msgr) #log>.msg.assistant:not(.working){max-width:72ch}',
  'body.rt:has(.msgr) #log>details.work.ok:not([open]):not(:has(.fails,.awaiting,.live))>summary :is(.what,.dot){display:none}',
  'body.rt:has(.msgr) #log>details.work>summary .count{color:var(--muted)}body.rt:has(.msgr) #log>details.work>summary .fails{color:var(--fg)}',
  'body.rt:has(.msgr) #log>details.work+.msg.assistant,body.rt:has(.msgr) #log>details.work+.grade-at+.msg.assistant,body.rt:has(.msgr) #log>.msg.assistant+details.work{margin-top:-10px}',
  // Keep the row in flow and tabbable. Grades, submitted feedback and correction forms stay visible.
  '@media(hover:hover) and (pointer:fine){body.rt:has(.msgr) #log>.msg.assistant:not(:hover,:focus-within)+.feedback:not(:hover,:focus-within,:has(form,.said,[aria-pressed=true]))>button:is([data-verdict],[data-copy],[data-correct]){opacity:0}}',
  // A reply's grade against the agent's evals (src/grading.ts), in the right margin beside its feedback row on a wide
  // screen, its bottom on the row; a small score tag in the row otherwise. Ink only: a check or an X per eval.
  'body.rt #log .feedback{position:relative}',
  // Its box sits just before the reply (chat-page.ts gradeMarginHtml), taking no room: its top is the reply's first line.
  'body.rt #log .grade-at{display:none}body.rt #log .grade-at>.grades{position:absolute;top:0;left:calc(680px + var(--s-6));width:13rem;color:var(--muted);font-size:var(--t-xs);line-height:1.4}',
  'body.rt #log .grades .g-head{display:flex;align-items:center;gap:var(--s-2);margin:0 0 var(--s-1)}',
  'body.rt #log .grades .g-label{font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase}',
  'body.rt #log .grades .g-score{margin-left:auto;color:var(--fg);font-weight:var(--w-medium);font-variant-numeric:tabular-nums}',
  'body.rt #log .grades ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px}',
  'body.rt #log .grades li{display:flex;align-items:flex-start;gap:6px;margin:0;padding:0;text-indent:0}body.rt #log .grades li::before{content:none}body.rt #log .grades li.fail{color:var(--fg)}',
  'body.rt #log .grades .g-mark{flex:none;display:flex;width:14px;height:17px;align-items:center}body.rt #log .grades svg{width:14px;height:14px}',
  // Each eval and item on one line (Cameron, 2026-12-14: evals should feel simple); the whole text on hover.
  'body.rt #log .grades .g-name,body.rt #log .grades li.g-group{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  // An eval graded item by item: its name, then its items under it, indented by a mark's width.
  'body.rt #log .grades li.g-group{display:block;margin-top:var(--s-1);color:var(--fg);font-weight:var(--w-medium)}body.rt #log .grades li.g-group:first-child{margin-top:0}',
  'body.rt #log .grades li.g-item{padding-left:var(--s-2)}',
  'body.rt #log .grades .g-head svg{width:14px;height:14px;margin-left:auto;color:var(--fg)}',
  // Graders not applicable to the turn: a count that opens to them (Cameron, 2026-12-14).
  'body.rt #log .grades details.g-na{margin-top:var(--s-1)}body.rt #log .grades details.g-na>summary{display:inline-flex;align-items:center;height:20px;padding:0 6px;border:1px solid var(--line);border-radius:var(--r-pill);color:var(--muted);font-size:var(--t-xs);cursor:pointer;list-style:none}',
  'body.rt #log .grades details.g-na>summary::-webkit-details-marker{display:none}body.rt #log .grades details.g-na>summary:hover{color:var(--fg)}body.rt #log .grades details.g-na ul{margin-top:var(--s-1)}body.rt #log .grades details.g-na li{padding-left:20px}',
  'body.rt #log .grades a.g-name{color:inherit;text-decoration:none}body.rt #log .grades a.g-name:hover{color:var(--fg);text-decoration:underline;text-underline-offset:.2em}',
  // The row's tag: the share of graders passed, a button that opens the list (2026-12-14: "show a number when it's collapsed, %").
  'body.rt #log .grade-pop{position:relative;display:inline-flex;align-items:center}',
  'body.rt #log .feedback .grade-tag{display:inline-flex;align-items:center;gap:4px;width:auto;height:22px;margin-left:var(--s-2);padding:0 8px;border:1px solid var(--line);border-radius:var(--r-pill);background:var(--bg);font:inherit;font-size:var(--t-xs);color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer}',
  'body.rt #log .feedback .grade-tag:hover,body.rt #log .feedback .grade-tag[aria-expanded=true]{border-color:var(--fg);color:var(--fg)}body.rt #log .feedback .grade-tag:focus-visible{outline:var(--stroke) solid var(--fg);outline-offset:2px}',
  'body.rt #log .grades .g-skip{margin:0}body.rt #log .grades .g-skip a{color:inherit}body.rt #log .grade-tag.skipped{cursor:default}',
  // "Turn on N graders" (2026-12-16): a pill that opens to the off graders, each ticked, and the one filled button.
  'body.rt #log .grades details.g-on>summary{display:inline-flex;align-items:center;height:24px;padding:0 var(--s-3);border:1px solid var(--muted);border-radius:var(--r-pill);color:var(--fg);font-size:var(--t-xs);cursor:pointer;list-style:none;white-space:nowrap}',
  'body.rt #log .grades details.g-on>summary::-webkit-details-marker{display:none}body.rt #log .grades details.g-on>summary:hover,body.rt #log .grades details.g-on[open]>summary{border-color:var(--fg)}body.rt #log .grades details.g-on>summary:focus-visible{outline:var(--stroke) solid var(--fg);outline-offset:2px}',
  'body.rt #log .grades .g-enable{margin:var(--s-2) 0 0}body.rt #log .grades .g-enable li label{display:flex;align-items:center;gap:6px;min-width:0;cursor:pointer}body.rt #log .grades .g-enable input[type=checkbox]{flex:none;width:14px;height:14px;margin:0;accent-color:var(--fg)}',
  'body.rt #log .grades .g-enable button{width:auto;align-self:flex-start;margin-top:var(--s-2);height:var(--control-sm);padding:0 var(--s-3);border:1px solid var(--fg);background:var(--fg);color:var(--bg);font-size:var(--t-xs)}body.rt #log .grades .g-enable button:hover{opacity:.86}body.rt #log a.grade-tag.skipped{cursor:pointer;text-decoration:none}',
  'body.rt #log .grade-tag.pending{cursor:default}body.rt #log .grade-tag.some-failed{color:var(--fg)}body.rt #log .grade-tag svg{width:12px;height:12px}',
  // Its list: a popover under the tag, solid, one line a grader.
  'body.rt #log .grade-panel{position:absolute;z-index:30;top:calc(100% + 6px);left:var(--s-2);display:flex;flex-direction:column;gap:var(--s-2);width:18rem;max-width:calc(100vw - 2rem);max-height:22rem;overflow:auto;padding:var(--s-3) var(--s-4);border:1px solid var(--line);border-radius:var(--r-block);background:var(--bg);color:var(--fg);font-size:var(--t-sm);line-height:1.4;box-sizing:border-box;text-align:left}',
  'body.rt #log .grade-panel[hidden]{display:none}body.rt #log .grade-panel:focus{outline:none}',
  'body.rt #log .gp-head{display:flex;align-items:center;gap:var(--s-2)}body.rt #log .gp-head .g-label{font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}body.rt #log .gp-score{margin-left:auto;color:var(--muted);font-size:var(--t-xs);font-variant-numeric:tabular-nums}',
  'body.rt #log .feedback .grade-panel .gp-x{display:grid;place-items:center;width:24px;height:24px;padding:0;border:0;border-radius:var(--r-pill);background:transparent;color:var(--muted)}body.rt #log .feedback .grade-panel .gp-x:hover{background:var(--box);color:var(--fg)}body.rt #log .grade-panel .gp-x svg{width:14px;height:14px}',
  'body.rt #log .grade-panel .grades.gp-list{display:block;position:static;width:auto;font-size:var(--t-sm);color:var(--muted)}body.rt #log .grade-panel .grades.gp-list li.fail{color:var(--fg)}',
  // On a phone, a sheet from the bottom of the screen; no scrim, a tap outside closes it.
  '@media(max-width:47.99rem){body.rt #log .grade-panel{position:fixed;top:auto;left:0;right:0;bottom:0;width:auto;max-width:none;max-height:70vh;padding:var(--s-4) var(--s-4) calc(var(--s-5) + env(safe-area-inset-bottom));border-width:1px 0 0;border-radius:var(--r-panel) var(--r-panel) 0 0}}',
  // Room for the margin: 680px of reading, 13rem and a gap each side, the rail; not with the details panel open.
  ...[':not([data-rail-labels])', '[data-rail-labels]'].map((rail, i) => {
    const log = `body.rt${rail}:not(:has(#details:not([hidden]))) #log`
    return `@media(min-width:${i ? 90 : 82}rem){${log} .grade-at{display:block;position:relative;height:0;margin-bottom:-26px}${log} .grade-pop{display:none}}`
  }),
  // Approvals, in the turn: a 1px box with 18px corners, the question and its tool on one line, items on hairlines, Allow / Always allow / Deny.
  'body.rt #log .approval{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:baseline;gap:12px var(--s-3);padding:16px 18px;border:1px solid var(--line);border-radius:var(--r-panel);background:none;box-shadow:none}',
  'body.rt #log .approval>*{grid-column:1/-1}body.rt #log .approval>.q{grid-column:1}body.rt #log .approval>.sub{grid-column:2;grid-row:1}',
  'body.rt #log .approval .need{display:none}',
  'body.rt #log .approval .q{margin:0;font-size:15px;font-weight:var(--w-medium);line-height:1.35;color:var(--fg)}',
  `body.rt #log .approval .sub{margin:0;justify-self:end;max-width:14rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 6px;border-radius:6px;background:var(--box);font-family:${MONO};font-size:12px;color:var(--muted)}`,
  'body.rt #log .approval pre{margin:0;font-size:13px}',
  'body.rt #log .approval :is(.what,.next,details.raw){margin:0}body.rt #log .approval .scopes{margin:var(--s-2) 0 0}',
  'body.rt #log .approval .buttons{display:flex;flex-wrap:wrap;gap:8px;margin:0}',
  'body.rt #log .approval .buttons button{height:32px;padding:0 16px;border-radius:var(--r-pill);font-size:13px}',
  'body.rt #log .approval .buttons [data-approve=always]{border:1px solid var(--muted);background:transparent;color:var(--fg)}',
  'body.rt #log .approval .buttons [data-approve=no]{padding:0 12px;border:0;background:transparent;color:var(--muted)}body.rt #log .approval .buttons [data-approve=no]:hover{color:var(--fg);background:var(--tint)}',
  'body.rt #log .approval .buttons :is(.yes,[data-approve=no])::after{display:none}',
  // The composer, as the desktop app's (Cameron, 2026-12-14: "clone that over to the web client"): images waiting above,
  // then one row in a tinted box with no border: + at the left, the text growing to five lines, the mic, and a Send pill
  // once there is something to send, or an outlined Stop while a run goes. The model, computer and permissions are in +.
  'body.rt form.composer{position:sticky;bottom:0;z-index:2;width:100%;max-width:680px;margin:0 auto;padding:12px 0 24px;box-sizing:border-box;background:var(--bg)}',
  'body.rt form.composer .wrap{display:flex;flex-direction:column;gap:8px}',
  'body.rt form.composer .card{display:flex;flex-direction:row;flex-wrap:nowrap;align-items:flex-end;gap:8px;padding:8px;border:0;border-radius:24px;background:var(--tint2);box-shadow:none;overflow:visible;font-size:16px;line-height:22px;color:var(--fg)}',
  'body.rt form.composer .card:focus-within,body.rt form.composer .card:has(textarea:focus-visible){border:0;outline:0}',
  'body.rt form.composer.dropping .card{box-shadow:inset 0 0 0 1px var(--fg)}',
  'body.rt form.composer textarea{order:0;flex:1;min-width:0;width:auto;height:32px;min-height:32px;max-height:120px;margin:0;padding:5px 0;box-sizing:border-box;border:0;background:transparent;font-size:16px;line-height:22px}',
  // The box grows to five lines, then scrolls; once scrolled, the top line fades to say there is more above (Cameron, 2026-12-08).
  'body.rt form.composer textarea.above{-webkit-mask-image:linear-gradient(to bottom,transparent,#000 22px);mask-image:linear-gradient(to bottom,transparent,#000 22px)}',
  'body.rt form.composer textarea::placeholder{color:var(--muted)}',
  'body.rt form.composer .tray{order:0;margin:0;gap:8px}',
  'body.rt form.composer .thumb{width:56px;height:56px;border:1px solid var(--line);border-radius:12px}',
  'body.rt form.composer .thumb .x,body.rt form.composer .thumb .x:hover{display:inline-flex;top:2px;right:2px;width:18px;height:18px;border:1px solid var(--line);background:var(--bg);color:var(--fg)}body.rt form.composer .thumb .x svg{width:8px;height:8px}',
  'body.rt form.composer :is(.plus,.mic){flex:none;display:inline-grid;place-items:center;width:32px;height:32px;margin:0;padding:0;border:0;border-radius:50%;background:transparent;color:var(--ink2)}',
  'body.rt form.composer :is(.plus,.mic):hover,body.rt form.composer .plus[aria-expanded=true]{background:var(--tint2);color:var(--fg)}',
  'body.rt form.composer :is(.plus,.mic) svg{width:20px;height:20px}',
  'body.rt form.composer .send{flex:none;display:inline-flex;align-items:center;justify-content:center;width:auto;height:32px;margin:0;padding:0 16px;border:0;border-radius:var(--r-pill);background:var(--fg);color:var(--bg);font:inherit;font-size:14px;font-weight:var(--w-medium);line-height:1;opacity:1;cursor:pointer}',
  'body.rt form.composer .send:hover{background:var(--fg);color:var(--bg);opacity:1}',
  'body.rt form.composer .send.stop{border:1px solid var(--muted);background:transparent;color:var(--fg)}body.rt form.composer .send.stop:hover{border-color:var(--fg);background:transparent;color:var(--fg)}',
  'body.rt form.composer :is(.plus,.mic,.send)[hidden]{display:none}',
  'body.rt form.composer .activity{max-width:720px;margin:0 auto 8px}',
  // A new thread: who it's with, in the middle.
  'body.rt #chat:has(>#log>.empty:only-child){justify-content:center;padding-bottom:14vh}',
  // Keep the box still when a draft hides the ideas. Reclaim that room for a phone keyboard.
  'body.rt #chat:has(>#log>.empty):has(>.starters){justify-content:safe center;padding-bottom:0}',
  'body.rt #chat:has(>.starters)>#log:has(>.empty){margin-bottom:16px}',
  'body.rt .starters{flex:none;width:100%;max-width:390px;margin:0 auto}body.rt .starters p{margin:4px 0 8px;text-align:center;color:var(--muted);font-size:14px}',
  'body.rt .starters[inert]{visibility:hidden}@media(max-height:499px){body.rt .starters[inert]{display:none}}',
  'body.rt .starters button{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:48px;height:auto;margin:0;padding:10px 12px;border:0;border-radius:var(--r-block);background:none;color:var(--fg);font:inherit;font-size:15px;font-weight:400;line-height:1.4;text-align:left;white-space:normal}',
  'body.rt .starters button svg{flex:none;color:var(--muted)}body.rt .starters button:is(:hover,:focus-visible){background:var(--tint)}body.rt .starters button:is(:hover,:focus-visible) svg{color:var(--fg)}',
  '@media(max-width:540px){body.rt #chat:has(>.starters) h2{font-size:clamp(22px,7vw,30px)}body.rt .starters button{padding-inline:4px;text-wrap:pretty}}',
  // Thread details.
  'body.rt .rt-details{position:fixed;top:64px;right:0;bottom:0;z-index:10;width:300px;box-sizing:border-box;padding:8px 24px 24px;border-left:1px solid var(--hair);background:var(--bg);overflow-y:auto;display:flex;flex-direction:column;gap:26px;font-size:13.5px}',
  'body.rt .rt-details section{display:flex;flex-direction:column}',
  'body.rt .rt-lab{margin:0;padding-bottom:6px;font-family:inherit;font-size:11px;font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}',
  'body.rt .rt-details dl{margin:0}body.rt .rt-details .kv{display:flex;justify-content:space-between;gap:var(--s-3);padding:9px 0;border-bottom:1px solid var(--hair)}body.rt .rt-details .kv:last-child{border-bottom:0}',
  'body.rt .rt-details dt{color:var(--muted)}body.rt .rt-details dd{margin:0;min-width:0;text-align:right;overflow-wrap:anywhere}',
  'body.rt .rt-details .rows{list-style:none;margin:0;padding:0}body.rt .rt-details .rows li{display:flex;justify-content:space-between;align-items:center;gap:var(--s-2);margin:0;padding:9px 0;border-bottom:1px solid var(--hair);text-indent:0}body.rt .rt-details .rows li::before{content:none}body.rt .rt-details .rows li:last-child{border-bottom:0}',
  'body.rt .rt-details .badge{flex:none;display:flex;align-items:center;height:22px;padding:0 9px;border:1px solid var(--line);border-radius:var(--r-pill);font-size:12px}',
  'body.rt .rt-details form{margin:10px 0 0}body.rt .rt-details .sign-in{width:100%;height:32px;border:0;border-radius:var(--r-pill);background:var(--fg);color:var(--bg);font-size:13px;font-weight:var(--w-medium)}body.rt .rt-details .sign-in:hover{background:var(--fg);color:var(--bg);opacity:.86}',
  // Every other app page: its content right of the rail, under a 64px header (the page's name and its actions) like the chat's.
  'body.app{display:block;padding-left:var(--rail-width)}',
  'body.app .app-top{position:sticky;top:0;z-index:20;height:64px;padding:0 20px 0 24px;border:0;background:var(--bg)}',
  `body.app .app-top .app-crumb{font-family:${DISPLAY};font-size:15px;font-weight:var(--w-regular);color:var(--fg)}`,
  // --page-max: the app page's column, left-aligned beside the rail. A full-page empty state (ui-kit emptyState fill) lifts it to centre in the whole space.
  'body.app{--page-max:72rem}body.app .app-body>main{max-width:var(--page-max);padding:var(--s-6) 2.5rem 4rem}',
  // A header with nothing to say (its name is the page's own heading, or Home) and no actions isn't drawn on a computer, so
  // the page starts under the top edge rather than under a blank band. On a phone it stays: it holds the menu.
  '@media(min-width:48rem){body.app .app-top:is(.titled,:has(.app-crumb.is-home)):not(:has(nav)):not(:has(.agent-switch)){display:none}}',
  // Narrow computers: the details panel goes over the chat rather than squeezing it.
  '@media(max-width:68rem){body.rt:has(#details:not([hidden])) #chat{margin-right:0}}',
  // The labelled rail takes another 8rem out of the space for Details and the grading margin.
  '@media(max-width:76rem){body.rt[data-rail-labels]:has(#details:not([hidden])) #chat{margin-right:0}}',
  // Phone: no rail (the menu button opens it as a sheet, each button named), a header of menu, title over agent, and +;
  // 44px targets, and the composer keeps only the model pill.
  '@media(max-width:47.99rem){' +
    'body.rt,body.app{padding:0}' +
    'body.app .app-top{height:auto;padding:env(safe-area-inset-top) max(var(--s-2),env(safe-area-inset-right)) 0 4px;border-bottom:1px solid var(--hair)}' +
    'body.app .app-top .nav-toggle{width:44px;height:44px}' +
    `body.app .app-top .app-crumb{font-size:var(--d-sm)}` +
    'body.app .app-body>main{padding:var(--s-4) max(var(--s-4),env(safe-area-inset-right)) calc(var(--s-6) + env(safe-area-inset-bottom)) max(var(--s-4),env(safe-area-inset-left))}' +
    'body:is(.rt,.app) .app-nav.rail{width:min(19rem,86vw);align-items:stretch;gap:2px;padding:max(12px,env(safe-area-inset-top)) 12px max(12px,env(safe-area-inset-bottom));border-right:1px solid var(--hair);overflow-y:auto;transform:translateX(-100%);visibility:hidden;transition:transform var(--fast) ease-out,visibility var(--fast);z-index:40}' +
    'body:is(.rt,.app):has(#nav-open:checked) .app-nav.rail{transform:translateX(0);visibility:visible}' +
    'body:is(.rt,.app) .rail .rl{position:static;width:auto;height:auto;overflow:hidden;clip-path:none;text-overflow:ellipsis}' +
    'body:is(.rt,.app) .rail-logo{margin:4px 8px 12px}' +
    'body:is(.rt,.app) .rail-av.new{width:auto;height:44px;justify-content:flex-start;gap:12px;padding:0 10px;border-radius:12px;background:var(--tint2);color:var(--fg);font:inherit;font-size:var(--t-sm)}' +
    'body:is(.rt,.app) .rail-items,body:is(.rt,.app) .rail-foot{align-items:stretch;gap:2px}' +
    'body:is(.rt,.app) .rail .rb{width:auto;height:44px;justify-content:flex-start;gap:12px;padding:0 10px}' +
    'body:is(.rt,.app) .rail .rb .state.count{position:static;margin-left:auto}body:is(.rt,.app) .rail .rb .dot{position:static;margin-left:auto}' +
    // Recent threads: under the pages, scrolling on their own so Settings and the account stay at the foot.
    'body:is(.rt,.app) .rail-recent{display:flex;flex-direction:column;gap:2px;flex:0 1 auto;min-height:0;overflow-y:auto;margin-top:var(--s-4);overscroll-behavior:contain}' +
    'body:is(.rt,.app) .rail-recent h2{margin:0 10px var(--s-1);font-family:inherit;font-size:var(--t-xs);font-weight:var(--w-medium);line-height:1.4;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
    'body:is(.rt,.app) .rail-recent a{flex:none;display:flex;align-items:center;height:44px;padding:0 10px;border-radius:12px;color:var(--muted);font-size:var(--t-sm);text-decoration:none}' +
    'body:is(.rt,.app) .rail-recent a span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    'body:is(.rt,.app) .rail-recent a:hover{background:var(--tint);color:var(--fg)}body:is(.rt,.app) .rail-recent a[aria-current]{background:var(--tint2);color:var(--fg)}' +
    'body:is(.rt,.app) .rail-recent a:focus-visible{outline:1.5px solid var(--fg);outline-offset:-1.5px}' +
    'body:is(.rt,.app) .rail-recent+.rail-foot{padding-top:var(--s-2)}' +
    // In the drawer's flow, but above the open menu's click-away cover (.who[open] summary::before, z-index 4), which otherwise
    // takes every tap in it: switching accounts just closed the menu (Cameron, 2026-12-09).
    'body:is(.rt,.app) .rail .rail-who>.menu{position:relative;inset:auto;z-index:5;width:auto;max-height:none;margin:4px 0}' +
    // The switcher on a phone: under the thread's title in the chat, before the page's name elsewhere; its menu drops below, inside the screen.
    'body:is(.rt,.app) .agent-switch>summary{height:44px;max-width:60vw}body:is(.rt,.app) .agent-switch>.menu{position:fixed;left:max(8px,env(safe-area-inset-left));right:max(8px,env(safe-area-inset-right));top:calc(env(safe-area-inset-top) + 56px);width:auto}' +
    'body:is(.rt,.app) .agent-switch .menu .acct{min-height:44px}' +
    'body:is(.rt,.app) .rail .nav-close{display:inline-grid;position:absolute;top:calc(8px + env(safe-area-inset-top));right:8px}' +
    'body.rt .rt-head{height:auto;min-height:calc(56px + env(safe-area-inset-top));padding:env(safe-area-inset-top) 4px 0;gap:2px;border-bottom:1px solid var(--hair)}' +
    'body.rt .rt-head .nav-toggle{display:inline-grid;place-items:center;width:44px;height:44px}' +
    'body.rt:has(.rail a[href="/inbox"] .state.count) .rt-head .nav-toggle::after{content:"";position:absolute;top:10px;right:10px;width:6px;height:6px;border-radius:50%;background:var(--fg);box-shadow:0 0 0 2px var(--bg)}' +
    'body.rt .crumb{flex:1;flex-direction:column-reverse;justify-content:center;gap:0}body.rt .crumb>.crumb-sep{display:none}' +
    `body.rt .crumb .agent-switch>summary{height:22px;padding:0 6px 0 8px;font:12px/1.2 ${DISPLAY};color:var(--muted)}` +
    'body.rt .crumb-btn{height:auto;min-height:34px;padding:2px 10px;justify-content:center}' +
    'body.rt .crumb-btn .caret{display:none}' +
    'body.rt .crumb-btn .title-edit{max-width:60vw;font-size:14.5px;font-weight:var(--w-medium);line-height:1.3}' +
    'body.rt .thread-menu{left:50%;transform:translateX(-50%)}body.rt .thread-menu .act{min-height:44px}' +
    'body.rt .k-chip,body.rt .details-toggle{display:none}' +
    'body.rt .new-pill{width:44px;height:44px;padding:0;justify-content:center;background:transparent;color:var(--fg)}body.rt .new-pill span{display:none}body.rt .new-pill svg{display:block;width:20px;height:20px}' +
    'body.rt #chat{padding:0 20px}body.rt #log{margin-top:12px;gap:20px}' +
    'body.rt #log .msg.user{max-width:85%;border-radius:18px 18px 6px 18px;font-size:15px}' +
    'body.rt #log .approval .buttons button{height:44px}' +
    'body.rt form.composer{margin:0 -8px;width:auto;padding:8px 0 calc(12px + env(safe-area-inset-bottom))}' +
    'body.rt form.composer .card{padding:4px;border-radius:26px;gap:4px}' +
    'body.rt form.composer :is(.plus,.mic){width:44px;height:44px}body.rt form.composer textarea{height:44px;min-height:44px;max-height:132px;padding:11px 0}' +
    'body.rt form.composer .send{height:40px;margin:2px 2px 2px 0}' +
    'body.rt .rt-details{top:0;width:min(20rem,90vw);z-index:35;padding-top:calc(16px + env(safe-area-inset-top))}' +
    '}',
  // The Messenger column (web.ts messengerColumn): fixed beside the rail on a computer, the page moved over by its width; none on a phone.
  '.msgr{display:none}',
  '@media(min-width:48rem){' +
    'body:is(.rt,.app):has(.msgr){--list-width:17rem}' +
    'body.rt:has(.msgr),body.app:has(.msgr){padding-left:calc(var(--rail-width) + var(--list-width))}' +
    '.msgr{position:fixed;top:0;bottom:0;left:var(--rail-width);z-index:25;width:var(--list-width);box-sizing:border-box;display:flex;flex-direction:column;border-right:1px solid var(--hair);background:color-mix(in srgb,var(--fg) 2%,var(--bg))}' +
    '.msgr .m-head{display:flex;align-items:center;gap:var(--s-2);padding:18px var(--s-4) var(--s-2) 18px}' +
    `.msgr .m-head h2{flex:1;margin:0;font-family:${DISPLAY};font-size:var(--d-sm);font-weight:var(--w-regular);line-height:32px;color:var(--fg)}` +
    '.msgr .m-new{width:32px;height:32px;display:grid;place-items:center;border:1px solid var(--line);border-radius:var(--r-pill);color:var(--fg);transition:background var(--fast)}' +
    '.msgr .m-new:hover{background:var(--tint)}.msgr .m-new svg{width:18px;height:18px}' +
    '.msgr .m-find{display:flex;align-items:center;gap:var(--s-2);height:32px;margin:2px var(--s-4) var(--s-2);padding:0 var(--s-3);border:1px solid var(--line);border-radius:var(--r-pill);color:var(--muted)}' +
    '.msgr .m-find:focus-within{border-color:var(--muted)}.msgr .m-find svg{flex:none;width:15px;height:15px}' +
    '.msgr .m-find input{flex:1;min-width:0;height:100%;margin:0;padding:0;border:0;background:none;color:var(--fg);font:inherit;font-size:var(--t-sm);outline:none;box-shadow:none}' +
    '.msgr .m-find input::-webkit-search-cancel-button{display:none}' +
    '.msgr .m-rows{flex:1;overflow-y:auto;padding:0 var(--s-2) var(--s-2);scrollbar-width:thin}' +
    '.msgr .m-row{display:grid;grid-template-columns:36px minmax(0,1fr) auto;gap:2px 10px;align-items:center;padding:5px var(--s-2);border-radius:14px;color:var(--fg);text-decoration:none;transition:background var(--fast)}' +
    '.msgr .m-item:hover .m-row{background:var(--tint)}.msgr .m-item .m-row[aria-current]{background:color-mix(in srgb,var(--fg) 11%,transparent);box-shadow:inset 0 0 0 1px var(--line)}.msgr .m-item[hidden]{display:none}' +
    // Reserve the gear's width on the name line only. The preview spans both columns.
    '.msgr .m-item{position:relative}.msgr .m-set{position:absolute;right:var(--s-2);top:2px;width:24px;height:24px;display:grid;place-items:center;border-radius:var(--r-pill);color:var(--fg);visibility:hidden}' +
    '.msgr .m-set svg{width:16px;height:16px}.msgr .m-set:hover{background:var(--tint2)}.msgr .m-set:focus-visible{outline:1.5px solid var(--fg)}' +
    '.msgr .m-item:is(:hover,:focus-within) .m-set{visibility:visible}.msgr .m-item:is(:hover,:focus-within) .m-t{visibility:hidden}' +
    `.msgr .m-av{grid-row:span 2;width:36px;height:36px;box-sizing:border-box;display:grid;place-items:center;box-shadow:inset 0 0 0 1px var(--line);border-radius:var(--r-pill);font-family:${DISPLAY};font-size:1rem;line-height:1;position:relative}` +
    // The picture covers the ring and the initial; with none (a transparent image) or a failed load, they show through.
    '.msgr .m-av img{position:absolute;inset:0;width:100%;height:100%;max-width:none;border-radius:var(--r-pill);object-fit:cover}' +
    '.msgr .m-nm{font-size:.9375rem;font-weight:var(--w-medium);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.msgr .m-t{min-width:24px;justify-content:flex-end;display:flex;align-items:center;font-size:var(--t-xs);color:var(--muted);white-space:nowrap}.msgr .m-t svg{width:14px;height:14px;margin-right:4px}' +
    '.msgr .unread :is(.m-nm,.m-pv){font-weight:700;color:var(--fg)}.msgr .m-dot{display:inline-block;width:6px;height:6px;background:currentColor;border-radius:50%;margin:0 6px 2px 0}' +
    '.msgr .m-ring{position:absolute;inset:-4px;width:44px;height:44px;opacity:.7}' +
    '.msgr .m-pv{grid-column:2/4;font-size:.8125rem;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.msgr .m-row.wait .m-pv{color:var(--fg)}' +
    '}',
  '@media(prefers-reduced-motion:reduce){body:is(.rt,.app) .app-nav.rail{transition:none}#log details.work>summary .spin,#log>.msg.working .spin{animation:none}}',
].join('')

/**
 * A page's headers. `formAction` widens where forms on the page may go: Chrome checks a form's
 * redirects against it too, so the sign-in form, whose POST redirects to the owner's PDS, needs more
 * than 'self'.
 */
export function headers(formAction = "'self'", script: boolean | 'only' | 'signin' = false, microphone = false): Record<string, string> {
  // The chat page loads /chat.js and talks to the service with fetch; the docs load /docs.js. App pages load /nav.js ('only'),
  // which fetches from this service too (the feedback box, the thread switcher, sidebar clicks for owners who share usage).
  // The sign-in pages also ask the service for handle suggestions, which show Bluesky CDN avatars ('signin').
  // The chat runs Web Tiles in frames on the tile loader's own host (src/tiles.ts).
  // Every page may run this service's own scripts: a public page has only the view ping (src/site-traffic.ts).
  const scripts = script === 'only' ? "; script-src 'self'; connect-src 'self'" : script ? "; script-src 'self'; connect-src 'self'; frame-src https://load.webtil.es" : "; script-src 'self'"
  // The chat's and Home's composers preview pasted images from blob: URLs before they're sent.
  // App pages (script true or 'only') show profile pictures from /avatar/ ('self'); the chat's Bluesky embeds show CDN thumbnails.
  // data: carries the notice check and cross (NOTICE_CHECK, masks count as images): without it every notice lost its glyph.
  const images = script === true ? "'self' data: blob: https://cdn.bsky.app" : script === 'signin' || script === 'only' ? "'self' data: https://cdn.bsky.app" : "'self' data:"
  return {
    'content-type': 'text/html; charset=utf-8',
    // no-transform: Cloudflare leaves the page as sent (it would add its Web Analytics script, which the CSP blocks).
    'cache-control': 'no-store, no-transform',
    'content-security-policy': `default-src 'none'; style-src 'self' 'unsafe-inline'; img-src ${images}; font-src 'self'; manifest-src 'self'; form-action ${formAction}; base-uri 'none'; frame-ancestors 'none'${scripts}`,
    // Not no-referrer: that makes browsers send "Origin: null" on forms, and the service checks Origin.
    'referrer-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
    'permissions-policy': microphone ? 'microphone=(self)' : 'microphone=()',
    // So the manifest's colours can match the phone's theme (appManifest).
    'accept-ch': COLOR_SCHEME_HINT,
  }
}

export const DESCRIPTION = 'AI at a human pace. Every conversation and memory in one place, on any model.'

/**
 * The stylesheet every page shares, served as its own file (/static/app.<hash>.css, src/server.ts) so a browser
 * fetches it once and keeps it: inlined, it was ~109 KB of every page. Its address carries a hash of its
 * contents, so a change gets a new address and nobody keeps an old copy. A page's own CSS stays inline after it.
 */
export const STYLE_CSS = STYLE
/** A stylesheet's address: a hash of its contents, so different CSS is never served from an address a browser cached. */
export const styleHref = (css: string) => `/static/app.${crypto.createHash('sha256').update(css).digest('hex').slice(0, 10)}.css`
export const STYLE_HREF = styleHref(STYLE)
/** In the head, before any page's own <style>, so the cascade is as it was when they were one sheet. Render-blocking, so no flash. */
export const STYLE_LINK = `<link rel="stylesheet" href="${STYLE_HREF}">`

export const PRELOAD =
  (FRANKLIN_HREF ? `<link rel="preload" href="${FRANKLIN_HREF}" as="font" type="font/woff2" crossorigin>` : `<link rel="preload" href="${INTER_HREF}" as="font" type="font/woff2" crossorigin>`) +
  (DISPLAY_HREF ? `<link rel="preload" href="${DISPLAY_HREF}" as="font" type="font/woff2" crossorigin>` : '')

/** The snail as the header draws it, beside "Languid"; the chat's thread panel uses it too. */
export const LOGO = `<svg class="logo" ${SNAIL_ATTRS.replace('0 0 64 64', SNAIL_INK_VIEWBOX)} aria-hidden="true">${SNAIL}</svg>`

/** Where the server puts the signed-in owner's rail (see appRail) as it sends an app page or the chat. */
export const APP_RAIL = '<!--languid:app-rail-->'

/** Where the server puts the Messenger column (see messengerColumn) beside the rail, for an owner who turned it on; else nothing. */
export const APP_LIST = '<!--languid:app-list-->'

/** A steady ring: a running agent in the Messenger column. */
export const MSGR_RING = '<svg class="m-ring" viewBox="0 0 44 44" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" role="img" aria-label="Running"><circle cx="22" cy="22" r="20"/></svg>'

/** Where the server puts the agent switcher (see agentSwitch) in an agent page's header, or nothing on other pages. */
export const APP_AGENT = '<!--languid:app-agent-->'
/** Where the server puts the agent page header's gear (agentGear): to the agent's Settings, on its own pages. */
export const APP_GEAR = '<!--languid:app-gear-->'


/** Languid's icons: a 24px grid and the mark's round line (see the Foot and shell design). */
export const ICON_NAV = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
/** Two people: a group (Atmosphere groups the agent is in). */
export const ICON_GROUP = ICON_NAV('<circle cx="9" cy="9" r="3"/><circle cx="16.5" cy="10" r="2.3"/><path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5M15 14.6c2.6-.2 4.6 1.2 5.2 4"/>')
/**
/** The copy glyph: a sheet in front, and the corner of the one behind it. Copy buttons everywhere draw it. */
export const ICON_COPY = ICON_NAV('<rect x="9" y="8" width="11" height="13" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>')
/** The check a copy button turns into once it has copied. */
export const ICON_COPIED = ICON_NAV('<path d="M4.5 12.5l5 5L19.5 7"/>')
/**
 * Inside every copy button: the copy glyph, and the check a button with the class done shows instead. No words
 * (Cameron, 2026-12-16: "People know what it means by now"); the button's aria-label and title name it.
 */
export const COPY_INNER = `<span class="c-idle">${ICON_COPY}</span><span class="c-done">${ICON_COPIED}</span>`
export const NAV_HOME = ICON_NAV('<path d="M8 19.5H6.5a2 2 0 0 1-2-2V11L12 4l7.5 7v6.5a2 2 0 0 1-2 2H15c-3.4 0-5.8-1.9-5.8-4.5a2.8 2.8 0 1 1 5.6 0c0 1-.5 1.5-1.1 1.8"/>')
/** The Inbox: the rail's button, and the head of every approval card (Cameron, 2026-12-10: no question mark on approvals). */
export const ICON_INBOX = ICON_NAV(`<path d="${INBOX_PATH}"/>`)
export const NAV_BELL = ICON_NAV('<path d="M6.5 16v-5a5.5 5.5 0 0 1 11 0v5l1.5 2h-14z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>')
export const NAV_DOCS = ICON_NAV('<path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 7 20z"/><path d="M14 3.5v4h4M9.5 12h6M9.5 15.5h4"/>')
/** Send feedback: a megaphone, its grip under it and a sound line at its mouth. */
export const ICON_FEEDBACK = ICON_NAV('<path d="M4.5 10a1 1 0 0 1 1-1h2.5l9.5-4.5v15L8 15H5.5a1 1 0 0 1-1-1z"/><path d="M8 15l1.5 4.5h2.5L11 15.8"/><path d="M20 10.5v3"/>')
/** The address of the feedback page, remembering the page someone came from. */
export const feedbackHref = (from: string) => `/feedback?from=${encodeURIComponent(from.split(/[?#]/)[0])}`
export const NAV_GEAR = ICON_NAV('<path d="M8.4 5.76Q10.07 5.27 10.25 3.78Q10.35 2.64 12 2.5Q13.65 2.64 13.75 3.78Q13.93 5.27 15.6 5.76Q16.86 6.96 18.24 6.38Q19.28 5.89 20.23 7.25Q20.93 8.75 19.99 9.4Q18.79 10.31 19.2 12Q18.79 13.69 19.99 14.6Q20.93 15.25 20.23 16.75Q19.28 18.11 18.24 17.62Q16.86 17.04 15.6 18.24Q13.93 18.73 13.75 20.22Q13.65 21.36 12 21.5Q10.35 21.36 10.25 20.22Q10.07 18.73 8.4 18.24Q7.14 17.04 5.76 17.62Q4.72 18.11 3.77 16.75Q3.07 15.25 4.01 14.6Q5.21 13.69 4.8 12Q5.21 10.31 4.01 9.4Q3.07 8.75 3.77 7.25Q4.72 5.89 5.76 6.38Q7.14 6.96 8.4 5.76ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z"/>')
export const NAV_ACCOUNT = ICON_NAV('<path d="M15.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM5 19.5c.5-3.3 3.4-5.1 7-5.1s6.5 1.8 7 5.1"/>')
/** Threads in the rail and search: a single thread loops into a speech bubble. */
export const RAIL_THREADS = ICON_NAV(`<path d="${THREAD_PATH}"/>`)
/** Memory: a page of notes (never the shell). */
export const RAIL_MEMORY = ICON_NAV('<path d="M13 20H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v7c0 3.6-2.7 7-6 7-3.1 0-3.1-5.8 1.1-5.8H16M9 8.2h6M9 11.5h3"/>')
export const RAIL_ROUTINES = ICON_NAV('<path d="M4 8.5a8.2 8.2 0 1 1-.1 6M4 4v4.6h4.6M12 7.8V12l3 2"/>')
/** Bluesky (/bluesky, src/bluesky-client-page.ts): a butterfly, in the rail's own hand. */
export const RAIL_BLUESKY = ICON_NAV(
  '<path d="M12 11c-1.4-2.8-4.9-6.3-7.2-6.3-1.5 0-1.6 2.5-1.2 4.6.4 2.3 2.3 3.2 4.4 3-2.5.6-3.5 2.6-1.9 4.3 1.8 2 4.5.3 5.9-3.1 1.4 3.4 4.1 5.1 5.9 3.1 1.6-1.7.6-3.7-1.9-4.3 2.1.2 4-.7 4.4-3 .4-2.1.3-4.6-1.2-4.6-2.3 0-5.8 3.5-7.2 6.3Z"/>',
)
/** Apps (an agent's apps, src/account-apps-page.ts): four tiles. */
export const RAIL_APPS = ICON_NAV('<rect x="4.5" y="4.5" width="6" height="6" rx="1.5"/><rect x="13.5" y="4.5" width="6" height="6" rx="1.5"/><rect x="4.5" y="13.5" width="6" height="6" rx="1.5"/><rect x="13.5" y="13.5" width="6" height="6" rx="1.5"/>')
/** Evals (src/eval-page.ts): a tick in a circle. */
export const RAIL_EVALS = ICON_NAV('<path d="M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0Z"/><path d="m8.5 12.3 2.4 2.4 4.6-5"/>')
/** Analytics (src/analytics.ts pages): three bars rising. */
export const RAIL_ANALYTICS = ICON_NAV('<path d="M6 19.5v-5M12 19.5v-9M18 19.5V5"/>')
/** Training (src/training.ts): a curve settling, over a baseline. */
export const RAIL_TRAINING = ICON_NAV('<path d="M4 5c1.5 7 3.5 10 7 10.5S17 14 20 14"/><path d="M4 19.5h16"/>')
/** Tool calls: a wrench. While they run, a quarter arc turning on a faint ring takes its place. */
export const ICON_WRENCH = ICON_NAV('<path d="M14.5 6.5a3.5 3.5 0 0 0 4.6 4.6l-7.6 7.6a1.8 1.8 0 0 1-2.6-2.6l7.6-7.6"/><path d="M14.5 6.5l2-2a3.5 3.5 0 0 1 2.6 6.6"/>').replace('<svg ', '<svg class="wrench" ')
export const ICON_SPIN = '<svg class="spin" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="6"/></svg>'
/** The thread details toggle: a window with a column at its right. */
export const ICON_PANEL = ICON_NAV('<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M14.5 5v14"/>')
export const ICON_CARET = ICON_NAV('<path d="M7 10l5 5 5-5"/>')
/** Leaving the app: an arrow out of a box, after a link that opens in a new tab. Drawn heavier since it sits smaller. */
export const ICON_EXTERNAL = ICON_NAV('<path d="M13.5 5.5h5v5M18.5 5.5 11 13"/><path d="M16.5 13.5V18a.5.5 0 0 1-.5.5H6a.5.5 0 0 1-.5-.5V8a.5.5 0 0 1 .5-.5h4.5"/>').replace('<svg ', '<svg class="ext" ')
/** Docs opens in its own tab, so the app stays where it was. */
export const NEW_TAB = ' target="_blank" rel="noopener"'
export const NAV = `<a href="/docs"${NEW_TAB}>Docs${ICON_EXTERNAL}</a>`

/** What an agent is doing, as the sidebar and Home show it with the shell. */
export type AgentState = 'idle' | 'running' | 'done' | 'waiting' | 'failed'

/**
 * An agent's state from its active runs (with each one's open approvals) and its latest run. Only an open approval is
 * waiting (Needs you); a reply that asks the owner something (wait_for_owner) isn't, since there is nothing to decide in
 * the Inbox (Cameron, 2026-12-03). A run that ended in the past hour shows done or failed.
 */
export function agentState(active: { thread: string; approvals: number }[], last?: { status: string; stopped?: boolean; finishedAt?: string }, now = Date.now()): { state: AgentState; thread?: string } {
  const asking = active.find((c) => c.approvals > 0)
  if (asking) return { state: 'waiting', thread: asking.thread }
  if (active.length) return { state: 'running', thread: active[0].thread }
  const ended = last?.finishedAt ? Date.parse(last.finishedAt) : NaN
  const state: AgentState = !last || !(ended > now - 3600_000) ? 'idle' : last.status === 'error' && !last.stopped ? 'failed' : last.status === 'done' ? 'done' : 'idle'
  return { state }
}
const STATE_LABEL: Record<AgentState, string> = { idle: 'Idle', running: 'Running', done: 'Done', waiting: 'Waiting for approval', failed: 'Failed' }
export const SPIRAL_D = SNAIL.match(/d="([^"]+)"/)![1]

/**
 * The glyph for a state: the spiral (faint when idle, turning while running), the shell with its head up when it needs you, and an X when it failed.
 * The spiral is r = 3.5 + 1.75θ about (26, 35) out to r = 19, so running gets the square box on that centre and the svg itself can turn.
 */
export function shellGlyph(state: AgentState): string {
  const svg = (box: string, inner: string) =>
    `<svg class="shell ${state}" viewBox="${box}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="${STATE_LABEL[state]}">${inner}</svg>`
  const spiral = `<path d="${SPIRAL_D}"/>`
  if (state === 'failed') return svg('8 19 31 37', '<path d="M13 27 L34 48 M34 27 L13 48"/>')
  if (state === 'waiting') return svg('8 19 50 37', `${spiral}<path d="M26 54 H44 Q53 54 53 45 C53 39 50 35 49 30"/><path d="M53 45 C53 39 56 35 57 31"/>`)
  if (state === 'running') return svg('7 16 38 38', spiral)
  return svg('8 19 31 37', spiral)
}


/**
 * A list row's state, quiet: a small solid dot while it runs, the Inbox icon when it needs you, an X when it failed, and
 * nothing when it is idle or done. The shell is the brand mark once per page, never a glyph on every row (Cameron, 2026-12-15).
 */
export function rowMark(state: AgentState): string {
  if (state === 'running') return `<span class="run-dot" role="img" aria-label="${STATE_LABEL.running}"></span>`
  if (state === 'waiting') return ICON_INBOX.replace('<svg ', '<svg class="asking" ').replace('aria-hidden="true"', `role="img" aria-label="${STATE_LABEL.waiting}"`)
  if (state === 'failed') return shellGlyph('failed')
  return ''
}

/** The cookie that remembers which agent the sidebar shows (the last one opened). */
export const AGENT_COOKIE = 'languid_agent'

/** How a page finds an agent's full handle by its name; the service sets it (setAgentHandles). */
let agentHandle: (name: string) => string | undefined = () => undefined
export function setAgentHandles(of: (name: string) => string | undefined) {
  agentHandle = of
}
/** Where an agent's pages start: /agents/<its full handle>, e.g. /agents/scout.languid.ai. Its name when the handle isn't known. */
export const agentBase = (name: string) => `/agents/${encodeURIComponent(agentHandle(name) ?? name)}`

/** The account's Settings pages: one page with a sub-nav (settingsNav), each under its own address. */
export const SETTINGS_PATHS = ['/settings', '/profile', '/computers', '/discord', '/telegram', '/usage', '/billing', '/plans', '/whats-new']
export const isSettingsPath = (path: string) => SETTINGS_PATHS.some((p) => path === p || path.startsWith(p + '/'))

/** An agent's pages, the tabs of its page (agentHead), in order; the first is where its name leads. */
export const AGENT_TABS = [
  ['memory', 'Memory'],
  ['apps', 'Apps'],
  ['routines', 'Routines'],
  ['activity', 'Activity'],
  ['evals', 'Evals'],
  ['records', 'Records'],
  ['settings', 'Settings'],
] as const
export type AgentTab = (typeof AGENT_TABS)[number][0]

/** Which of an agent's pages a path is, if any. */
export function agentTabOf(path: string, agent: string): AgentTab | undefined {
  const base = agentBase(agent)
  if (!path.startsWith(base + '/')) return undefined
  const seg = path.slice(base.length + 1).split('/')[0]
  return AGENT_TABS.find(([k]) => k === seg)?.[0]
}

/** An agent that runs as the signed-in owner's own account: its DID is theirs (not another account they own). */
export const isOwnAccountAgent = (agentDid: string | undefined, ownerDid: string | undefined) => !!agentDid && agentDid === ownerDid

/** What the app calls an agent: "You" for the owner's own account, else its display name or name. */
export const agentSelfLabel = (a: { name: string; displayName?: string; you?: boolean }) => (a.you ? 'You' : (a.displayName ?? a.name))

/** Who an approval asks as ("… would like to"): the handle for the owner's own account, else its display name or name. */
export const agentAskLabel = (a: { name: string; displayName?: string; handle: string; you?: boolean }) => (a.you ? a.handle : (a.displayName ?? a.name))

/** The status line while an agent works: just "Working" when it's the owner's own account. */
export const workingLabel = (name: string, you?: boolean) => (you ? 'Working' : `${name} is working`)

/** What the rail shows: the signed-in owner, their agents, the page it's on, and what waits for them. */
export interface RailView {
  handle: string
  /** The owner's profile picture (this service's /avatar/<did> address, src/avatars.ts), for the account menu. */
  avatar?: string
  agents: { name: string; displayName?: string; handle: string; state?: AgentState; /** Runs as the signed-in owner's own account. */ you?: boolean; avatar?: string }[]
  path: string
  /** The agent last opened, when the page isn't one of an agent's. */
  agent?: string
  creditUsd?: number
  accounts?: { did: string; handle: string; avatar?: string }[]
  inbox?: number
  notices?: number
  groups?: { label: string; href: string; waiting?: number }[]
  /** Show Training (only LANGUID_TRAINING_HANDLES, src/training.ts). */
  training?: boolean
  /** Show Analytics: the owner has a Languid Analytics project. */
  analytics?: boolean
  /** The current agent's most recently active threads, for the phone drawer's Recent list; the open one is current. */
  recent?: { title: string; href: string; current?: boolean }[]
}

/** The first letter or digit of a name, as the rail's circles show it. */
export const initialOf = (s: string) => s.match(/[\p{L}\p{N}]/u)?.[0] ?? '?'


/** Where the server puts the Settings sub-nav (settingsNav) as it sends a Settings page. */
export const SETTINGS_NAV = '<!--languid:settings-nav-->'
/** Where the server puts an agent page's head (agentHead): the page writes it with its tab after the colon. */
export const AGENT_HEAD = (tab: AgentTab) => `<!--languid:agent-head:${tab}-->`


/** Routines: a clock, as on the agent's Routines page. */
export const NAV_SOURCE = ICON_NAV('<path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4M13.5 5.5l-3 13"/>')
export const NAV_CHECK = ICON_NAV('<path d="m5.5 12.5 4 4 9-9"/>')
export const NAV_PLUS = ICON_NAV('<path d="M12 5.5v13M5.5 12h13"/>')
export const NAV_MENU = ICON_NAV('<path d="M4.5 7.5h15M4.5 12h15M4.5 16.5h15"/>')
export const NAV_LABELS = ICON_NAV('<path d="M5.5 4h13A2.5 2.5 0 0 1 21 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11A2.5 2.5 0 0 1 5.5 4ZM9 4v16"/><path class="arrow" d="m14 9 3 3-3 3"/>')
export const NAV_CLOSE = ICON_NAV('<path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5"/>')
export const NAV_OUT = ICON_NAV('<path d="M14 4.5H6a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h8M10.5 12h9M16.5 8.5 20 12l-3.5 3.5"/>')


/** Where the source is published, linked from the landing page. */
export const SOURCE_URL: string | undefined = 'https://tangled.org/cameron.stream/languid'


/** Tools whose result is a note to the agent only (wait_for_owner's "Marked: …"): the chat shows the call, not that note, unless it failed. chat.js has the same. */
export const AGENT_ONLY_OUTPUT: ReadonlySet<string> = new Set(['wait_for_owner', 'dismiss'])

/** Tools whose names mean nothing to a person, in plain words; any other tool shows its own name. chat.js has the same. */
export const TOOL_LABEL: Record<string, string> = {
  xrpc: 'ATProto', web_fetch: 'Web page', web_search: 'Web search', send_message: 'Message', notify: 'Notification', task: 'Task',
  memory: 'Memory', memory_search: 'Memory', memory_query: 'Memory', block_read: 'Memory', block_append: 'Memory', block_replace: 'Memory', block_rewrite: 'Memory', block_create: 'Memory', block_pin: 'Memory',
  account_apps: 'Apps', account_records: 'Apps', account_record: 'Apps', account_write: 'Apps', account_undo: 'Apps', tile_publish: 'Tile',
}

/** A small circle with a mark: the icon on a failed reply's row. */
export const ICON_RUN_END = ICON_NAV('<circle cx="12" cy="12" r="8"/><path d="M12 8v4.5M12 15.75v.25"/>')


export const THUMB_UP = 'M7 11v9H4v-9zM7 11l4-8a2 2 0 0 1 3 2l-1 5h6a2 2 0 0 1 2 2.3l-1.3 6A2 2 0 0 1 17.7 20H7'
export const THUMB_DOWN = 'M7 13V4H4v9zM7 13l4 8a2 2 0 0 0 3-2l-1-5h6a2 2 0 0 0 2-2.3l-1.3-6A2 2 0 0 0 17.7 4H7'


/** Sent: a paper plane, over a message the agent sent somewhere else. */
export const ICON_SENT = ICON_NAV('<path d="M19.5 4.5 10 14"/><path d="M19.5 4.5 14 19.5l-4-5.5-5.5-4z"/>')


/** Received: an arrow into a tray, over a post that came from a chat app. */
export const ICON_RECEIVED = ICON_NAV('<path d="M12 4.5v9M8 10l4 4 4-4"/><path d="M4.5 13.5v4.5a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-4.5"/>')


/** Inside a work fold's dot: the wrench, and the spinner that takes its place while the work runs (CSS shows one). chat.js uses the same. */
export const WORK_ICON = ICON_WRENCH + ICON_SPIN
/** After a work fold's count: the chevron that turns as it opens. */
export const WORK_CHEVRON = ICON_NAV('<path d="M9 6l6 6-6 6"/>').replace('<svg ', '<svg class="chev" ')


/** Small stroked icons for the composer, drawn in the text color. */
const icon = ICON_NAV
export const ICON_SEND = icon('<path d="M12 19V5.5M6.5 11 12 5.5l5.5 5.5"/>')
/** Send's arrow turned down: the chat's "Jump to latest". */
export const ICON_LATEST = icon('<path d="M12 5v13.5M6.5 13l5.5 5.5 5.5-5.5"/>')
export const ICON_MIC = icon('<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M6 11.5a6 6 0 0 0 12 0M12 17.5v3"/>')
export const ICON_STOP = icon('<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/>')
export const ICON_MODEL = icon('<path d="M12 4.5c.6 3.6 2.4 5.4 6 6-3.6.6-5.4 2.4-6 6-.6-3.6-2.4-5.4-6-6 3.6-.6 5.4-2.4 6-6z"/><path d="M18 16.5c.2 1.1.8 1.7 1.9 1.9-1.1.2-1.7.8-1.9 1.9-.2-1.1-.8-1.7-1.9-1.9 1.1-.2 1.7-.8 1.9-1.9z"/>')
/** What a saved always-allow rule lets run, in the Permissions menu's words. */
export const RULE_WORDS: Record<string, string> = { bash: 'Commands', edit: 'File edits', write: 'New files' }
export const ICON_SHIELD = icon('<path d="M12 3.8l6.5 2.6v5.1c0 4-2.8 7-6.5 8.7-3.7-1.7-6.5-4.7-6.5-8.7V6.4z"/><path d="M12 9v3.5"/><circle cx="12" cy="15.4" r=".8" fill="currentColor" stroke="none"/>')
export const ICON_COMPUTER = icon('<rect x="4.5" y="5.5" width="15" height="10" rx="1.5"/><path d="M2.5 19h19"/>')
/** A reply's grade against an eval (chat-page.ts gradeHtml): passed, failed, and the arc while it's graded. */
export const GRADE_PASS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
export const GRADE_FAIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>'
export const GRADE_ARC = ICON_SPIN
export const ICON_CHECK = icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>')
export const ICON_RENAME = icon('<path d="M5 19h3.5L18 9.5a2.1 2.1 0 0 0-3-3L5.5 16z"/><path d="M13.5 8l2.5 2.5"/>')
export const ICON_SEARCH = icon('<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4 4"/>')
export const ICON_PLUS = icon('<path d="M12 5.5v13M5.5 12h13"/>')
/** Archive: a box with its lid. */
export const ICON_ARCHIVE = icon('<rect x="4" y="5" width="16" height="4" rx="1"/><path d="M5.5 9v9a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9M10 13h4"/>')
export const ICON_IMAGE = icon('<rect x="4" y="5" width="16" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.5"/><path d="M19.5 15.5 15 11l-8 8"/>')
export const ICON_CHEVRON = icon('<path d="M10 7l5 5-5 5"/>')
export const ICON_UP = icon(`<path d="${THUMB_UP}"/>`)
export const ICON_DOWN = icon(`<path d="${THUMB_DOWN}"/>`)
/** A test's mark wherever a page lists one: thumbs up or down for the owner's feedback, a pencil for one the agent wrote. No emoji (Cameron, 2026-12-03). */
export const VERDICT_ICONS = { good: ICON_UP, bad: ICON_DOWN, agent: ICON_RENAME }
/** A saved case's name less the 👍/👎 it was stored with: pages draw the mark themselves. */
