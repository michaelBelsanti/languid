// The service's HTML: the landing page at `/`, the signed-in page, the chat page, the 404, and the
// shell the sign-in pages in src/oauth.ts share. Server-rendered, no external assets. Only the chat
// and docs pages (and the landing, for its copy button) run scripts, their own (/chat.js, /docs.js), and nothing inline.
//
// The look follows the first languid.ai (2024): lowercase, `# headings`, dashed rules, green on
// hover, and the snail. The text is Inter, served from src/fonts; code stays monospace.

import { HOME_JS_HREF, homeMain, type HomeView } from './home-page.ts'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { publishedClientRelease, renderClientInstaller } from './client-release.ts'
import { diffLines, diffWordsWithSpace } from 'diff'
import { DEFAULT_SERVICE } from './state.ts'
import { groupsEnabled } from './groups.ts'
import { RISK_DOCS, RISK_LINES, RISK_TITLE } from './computer-risk.ts'
import { CONNECTION_SHOWN, CONNECTIONS, type Connection, HOUSE_LABEL, makerOf, RECENT_SHOWN } from './model-groups.ts'
import { errorHead } from './tool-failures.ts'
import { ABOUT_FOLLOW, ABOUT_GOALS, ABOUT_LIMITS, ABOUT_PACE, ABOUT_TECH, type AboutGoal, type AboutPace, type AboutTech } from './records.ts'
import { CHANGE_CARD_CSS, changeCardHtml } from './change-card.ts'
import { MACHINE_CARD_CSS, machineCardHtml, machineLineHtml, toHtml, type CardNode, type MachineCardContext, type MachineLine } from './machine-card.ts'
import { RECORD_CARD_CSS } from './record-card.ts'
import type { ChannelPost } from './channel-post.ts'
import { XRPC_CALL, xrpcCallView, xrpcCallWhere, type XrpcCallView } from './xrpc-view.ts'
import { REQUEST_SCOPES, scopeChangeView, scopeQuestion } from './scope-change.ts'
import { LANGS_JSON, RULES_JS, SCAN_JS } from './highlight.ts'
import { LANDING_VIGNETTES } from './landing-vignettes.ts'
import { LANDING_GARDEN_STYLE, landingGarden } from './landing-garden.ts'

export interface Page {
  status: number
  headers: Record<string, string | string[]>
  body: string
}

/**
 * The snail: one line from tail to head, a spiral shell, two stalks. Drawn for languid, 64x64. The
 * stalks end in their round caps; dots on the tips, wider than the stroke, left a step on each.
 */
const SNAIL_ATTRS = 'viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"'
/**
 * The header's viewBox: SNAIL_ATTRS's cropped to the ink (strokes included), which sits low and to
 * the right in the 64x64 box. Centering the cropped box beside the text centers the drawing itself.
 */
const SNAIL_INK_VIEWBOX = '6.5 18.5 53.5 38.5'
const SNAIL = '<path d="M24.12 32.05 L23.90 32.08 L23.68 32.12 L23.46 32.18 L23.24 32.26 L23.02 32.35 L22.80 32.46 L22.59 32.59 L22.38 32.73 L22.17 32.89 L21.98 33.06 L21.78 33.25 L21.60 33.45 L21.43 33.67 L21.27 33.90 L21.12 34.15 L20.98 34.41 L20.86 34.68 L20.76 34.96 L20.67 35.26 L20.59 35.56 L20.54 35.88 L20.50 36.20 L20.48 36.53 L20.48 36.86 L20.50 37.20 L20.54 37.54 L20.61 37.89 L20.69 38.23 L20.80 38.57 L20.93 38.92 L21.08 39.25 L21.25 39.59 L21.45 39.91 L21.67 40.23 L21.90 40.54 L22.16 40.84 L22.44 41.13 L22.75 41.40 L23.07 41.66 L23.40 41.90 L23.76 42.13 L24.14 42.34 L24.53 42.52 L24.93 42.69 L25.35 42.83 L25.78 42.95 L26.22 43.05 L26.68 43.12 L27.14 43.17 L27.61 43.19 L28.08 43.18 L28.56 43.14 L29.04 43.08 L29.52 42.99 L30.00 42.87 L30.48 42.72 L30.95 42.54 L31.42 42.33 L31.88 42.10 L32.33 41.83 L32.77 41.54 L33.19 41.22 L33.60 40.87 L34.00 40.49 L34.37 40.09 L34.72 39.67 L35.06 39.22 L35.37 38.75 L35.65 38.25 L35.91 37.74 L36.14 37.21 L36.34 36.66 L36.52 36.09 L36.66 35.52 L36.77 34.92 L36.84 34.32 L36.88 33.71 L36.89 33.10 L36.86 32.47 L36.80 31.85 L36.70 31.22 L36.56 30.60 L36.39 29.98 L36.18 29.37 L35.94 28.76 L35.66 28.16 L35.34 27.58 L34.99 27.01 L34.60 26.46 L34.18 25.92 L33.73 25.41 L33.24 24.92 L32.72 24.45 L32.18 24.01 L31.60 23.60 L31.00 23.22 L30.37 22.87 L29.72 22.55 L29.05 22.27 L28.36 22.03 L27.65 21.82 L26.92 21.65 L26.19 21.52 L25.44 21.44 L24.68 21.39 L23.91 21.39 L23.14 21.43 L22.37 21.52 L21.60 21.65 L20.83 21.82 L20.07 22.04 L19.32 22.30 L18.57 22.61 L17.85 22.96 L17.13 23.35 L16.44 23.78 L15.77 24.26 L15.12 24.78 L14.49 25.33 L13.90 25.93 L13.34 26.55 L12.80 27.22 L12.31 27.92 L11.85 28.65 L11.43 29.40 L11.05 30.19 L10.71 31.00 L10.42 31.83 L10.17 32.68 L9.97 33.55 L9.82 34.44 L9.72 35.34 L9.66 36.25 L9.66 37.16 L9.71 38.08 L9.81 39.00 L9.97 39.92 L10.17 40.83 L10.43 41.74 L10.74 42.63 L11.10 43.51 L11.51 44.38 L11.98 45.22 L12.49 46.04 L13.05 46.84 L13.65 47.61 L14.31 48.34 L15.00 49.04 L15.74 49.71 L16.52 50.34 L17.34 50.92 L18.19 51.47 L19.08 51.96 L19.99 52.41 L20.94 52.81 L21.91 53.16 L22.91 53.45 L23.92 53.69 L24.95 53.87 L26.00 54.00"/><path d="M26 54 H44 Q53 54 53 45 C53 39 50 35 49 30"/><path d="M53 45 C53 39 56 35 57 31"/>'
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
const FAVICON_HREF = `/favicon.svg?v=${crypto.createHash('sha256').update(FAVICON).digest('hex').slice(0, 10)}`

/** The 404 from the first languid.ai. */
const ART_404 = `____________/\\\\\\________/\\\\\\\\\\\\\\_______________/\\\\\\____        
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

const SANS = '"Libre Franklin",Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif'
const DISPLAY = 'Comfortaa,"Libre Franklin",system-ui,sans-serif'
const MONO = 'ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace'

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

const TOKENS_LIGHT =
  '--bg:#faf9f6;--fg:#1c1a17;--ink2:#2f2c28;--muted:#59544d;--faint:#7a746b;--line:#d6d0c5;--hr:#e9e5de;--hair:#e9e5de;--box:#f1eee8;--code:#f1eee8;' +
  '--tint:rgb(28 26 23/.04);--tint2:rgb(28 26 23/.07);--glass:#faf9f6;--hi:transparent;--shadow:none;' +
  '--green:#1c1a17;--green-rgb:28 26 23;--amber:#1c1a17;--amber-rgb:28 26 23;--red:#8f2d1f;--red-rgb:143 45 31;--on-green:#faf9f6;' +
  // Code in the docs: flags and keywords lilac, strings clay (both over 4.5:1 on --code).
  '--syn-k:#72567e;--syn-s:#7a6248'
const TOKENS_DARK =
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
  'form.composer .menu{backdrop-filter:none;-webkit-backdrop-filter:none;background:var(--bg);box-shadow:none;animation:none}',
  // It opens out of its pill: from the pill's corner, quickly.
  'form.composer .menu[data-side=above]{transform-origin:bottom left;animation:grow .12s ease-out}form.composer .menu[data-side=below]{transform-origin:top left;animation:grow .12s ease-out}',
  '@keyframes grow{from{opacity:0;transform:scale(.94)}}',
  '@media(prefers-reduced-motion:reduce){form.composer .menu[data-side]{animation:none}}',
  'form.composer .opt svg{color:var(--fg)}form.composer .model-favorite[aria-pressed=true]{color:var(--fg)}',
  // Pasted or dropped images wait above the text as thumbnails; hovering one shows its ×.
  'form.composer .tray{display:flex;flex-wrap:wrap;gap:.5rem;margin:0 0 .85rem}form.composer .tray[hidden]{display:none}',
  'form.composer .thumb{position:relative;width:64px;height:64px;flex:none;border:1px solid var(--hair);border-radius:12px;overflow:hidden;background:var(--tint)}',
  'form.composer .thumb img{display:block;width:100%;height:100%;object-fit:cover}form.composer .thumb.loading img{opacity:.35}',
  'form.composer .thumb .x{position:absolute;top:4px;right:4px;width:20px;height:20px;padding:0;border:0;border-radius:50%;display:none;align-items:center;justify-content:center;background:var(--fg);color:var(--bg);cursor:pointer}',
  'form.composer .thumb .x svg{width:11px;height:11px}form.composer .thumb:is(:hover,:focus-within) .x{display:inline-flex}form.composer .thumb .x:hover{background:var(--fg);color:var(--bg)}',
  '@media (hover:none){form.composer .thumb .x{display:inline-flex}}',
  'form.composer .tray-note{flex-basis:100%;margin:.15rem 0 0;font-size:.78rem;color:var(--muted)}',
  'form.composer .tray-note button{padding:0;border:0;border-radius:0;background:none;color:var(--fg);font:inherit;text-decoration:underline;text-decoration-color:color-mix(in srgb,currentColor 35%,transparent);text-underline-offset:.2em;cursor:pointer}',
  'form.composer .tray-note button:hover{background:none;text-decoration-color:currentColor}',
  'form.composer.dropping .card{border-color:var(--fg)}',
  // Images sent with a message sit over its bubble.
  '#log>.pics{align-self:flex-end;display:flex;flex-wrap:wrap;justify-content:flex-end;gap:.4rem;max-width:85%;margin-top:.75rem}#log>.pics+.msg.user{margin-top:.4rem}',
  '#log>.pics img{display:block;width:96px;height:96px;object-fit:cover;border:1px solid var(--hair);border-radius:12px;background:var(--tint)}',
  'article.docs .note{border-color:var(--hair)}.cmd .copy.done{color:var(--fg)}',
  // Fast: no settling, fades or slow colour changes, and hovers are instant and never change size.
  'a,button,.app-nav a.item,.app-nav .gear,form.composer .pill,form.composer .send,form.composer .opt,.feedback,.feedback>button,.threads .rename,.threads .archive,.tile{transition:none!important}',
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
  'body.docs .docs-top{position:sticky;top:0;z-index:5;display:flex;align-items:center;height:var(--bar);padding:0 1.25rem 0 0;background:var(--bg)}',
  'body.docs .docs-menu{display:none}',
  `body.docs .docs-brand{flex:none;box-sizing:border-box;width:var(--side);height:100%;display:flex;align-items:center;gap:10px;padding:0 1.5rem 0 1.75rem;border-right:1px solid var(--hair);color:var(--fg);text-decoration:none;font-family:${DISPLAY};font-size:1rem;line-height:1}`,
  'body.docs .docs-brand .logo{width:24px;height:17px;top:0;flex:none}body.docs .docs-brand .path{margin-left:6px;color:var(--faint)}',
  'body.docs .docs-crumb{flex:1;min-width:0;display:flex;align-items:center;gap:10px;margin:0;padding:0 1rem 0 1.75rem;font-size:var(--t-sm);color:var(--muted);white-space:nowrap;overflow:hidden}',
  'body.docs .docs-crumb b{min-width:0;overflow:hidden;text-overflow:ellipsis;font-weight:var(--w-regular);color:var(--fg)}body.docs .docs-crumb .sl{color:var(--faint)}',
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
  'body.docs .docs-tree{display:flex;flex-direction:column;gap:1px}body.docs .docs-tree>.docs-label:first-child{margin-top:6px}',
  'body.docs .docs-tree a{display:block;padding:4px 12px;border-radius:14px;font-size:13.5px;line-height:20px;color:var(--ink2);text-decoration:none}',
  'body.docs .docs-tree a[aria-current]{background:var(--tint2);color:var(--fg)}body.docs .docs-tree a:not([aria-current]):hover{background:var(--tint);color:var(--fg)}',
  'body.docs .docs-tree a:focus-visible{outline-offset:-1.5px}',
  'body.docs :is(.docs-panel-foot,.docs-scrim,.docs-otp,.docs-kicker){display:none}',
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
  '@media(max-width:62rem){body.docs .docs-crumb{visibility:hidden}body.docs .docs-search{width:auto}body.docs .docs-search kbd{display:none}}',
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
  'article.docs :is(.code-block,.cmd) .copy{all:unset;flex:none;display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;height:26px;padding:0 10px;border-radius:var(--r-pill);background:var(--code);font-size:12.5px;line-height:1;color:var(--muted);cursor:pointer;white-space:nowrap}',
  'article.docs .code-block .copy{position:absolute;top:8px;right:8px}article.docs .cmd .copy{margin-right:8px}',
  'article.docs :is(.code-block,.cmd) .copy:hover{color:var(--fg);box-shadow:inset 0 0 0 1px var(--line)}article.docs :is(.code-block,.cmd) .copy:focus-visible{outline:1.5px solid var(--fg);outline-offset:2px}article.docs :is(.code-block,.cmd) .copy.done{color:var(--fg)}',
  'article.docs :is(.code-block,.cmd) .copy svg{width:13px;height:13px}',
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
    'body.docs .docs-top{position:static;gap:2px;height:56px;padding:0 6px 0 8px}' +
    'body.docs .docs-menu{display:inline-grid;place-items:center;flex:none;width:44px;height:44px;border-radius:var(--r-pill);color:var(--fg);cursor:pointer}body.docs .docs-menu:hover{background:var(--tint2)}' +
    'body.docs .docs-brand{flex:1;min-width:0;width:auto;height:44px;gap:8px;padding:0 4px;border:0;font-size:15px}body.docs .docs-brand .logo{width:22px;height:16px}' +
    'body.docs .docs-top :is(.docs-crumb,.docs-md,.docs-nav){display:none}' +
    'body.docs .docs-search{width:44px;height:44px;padding:0;border:0;justify-content:center}body.docs .docs-search:hover{background:var(--tint2)}body.docs .docs-search :is(.l,kbd){display:none}body.docs .docs-search svg{width:19px;height:19px}' +
    // The pages: a sheet from the left over a dim.
    'body.docs .docs-panel{top:0;z-index:40;width:min(19rem,86vw);padding:max(16px,env(safe-area-inset-top)) 12px max(1rem,env(safe-area-inset-bottom)) 12px;transform:translateX(-100%);visibility:hidden;transition:transform var(--fast) ease-out,visibility var(--fast)}' +
    'body:has(#docs-nav:checked){overflow:hidden}body:has(#docs-nav:checked) .docs-panel{transform:none;visibility:visible}' +
    'body:has(#docs-nav:checked) .docs-scrim{display:block;position:fixed;inset:0;z-index:39;background:rgb(28 26 23/.28);cursor:pointer}' +
    'body.docs .docs-tree a{padding:10px 12px;border-radius:20px;font-size:15px}' +
    'body.docs .docs-panel-foot{display:flex;flex-wrap:wrap;gap:8px;margin:20px 8px 0;padding-top:12px;border-top:1px solid var(--hair)}body.docs .docs-panel-foot a{height:40px;padding:0 14px;font-size:14px}' +
    // The sections: one row, the one in view named, the list under it when opened.
    'body.docs .docs-otp{display:block;margin:0 16px;border-top:1px solid var(--hair);border-bottom:1px solid var(--hair)}' +
    'body.docs .docs-otp>summary{display:flex;align-items:center;gap:8px;height:44px;padding:0 4px;list-style:none;font-size:13.5px;color:var(--muted);cursor:pointer}body.docs .docs-otp>summary::-webkit-details-marker{display:none}' +
    'body.docs .docs-otp .l{flex:none}body.docs .docs-otp .cur{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--fg)}body.docs .docs-otp>summary svg{flex:none}body.docs .docs-otp[open]>summary svg{transform:rotate(180deg)}' +
    'body.docs .docs-otp nav{display:flex;flex-direction:column;padding:0 0 8px}body.docs .docs-otp nav a{display:flex;align-items:center;min-height:40px;padding:0 4px;font-size:14px;color:var(--muted);text-decoration:none}body.docs .docs-otp nav a.on{color:var(--fg)}' +
    'body.docs .docs-wrap{display:block;margin:0;padding:14px 20px 0}' +
    'body.docs .docs-kicker{display:block;margin:0 0 8px;font-size:13px;line-height:1.4;color:var(--muted)}' +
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
  '#log details.work>summary .spin,#log>.msg.working .spin{color:var(--fg);animation:rtspin 1s linear infinite}',
  '#log details.work:not(.live)>summary .spin,#log details.work.live>summary .wrench{display:none}',
  '#log details.work>summary .chev{flex:none;width:12px;height:12px;color:var(--muted);transition:transform var(--fast) ease-out}',
  '#log details.work[open]>summary .chev{transform:rotate(90deg)}',
  '#log>.msg.working{cursor:default}#log>.msg.working .shell{display:none}',
  '@keyframes rtspin{to{transform:rotate(360deg)}}',
  '#log details.work>.trail{display:flex;flex-direction:column;gap:2px;margin:var(--s-2) 0 0;padding:0;border:0}',
  '#log details.work .msg.assistant.note{margin:var(--s-1) 0 var(--s-1) 18px;font-size:13.5px;line-height:1.55;color:var(--ink2)}',
  // A step: a 4px faint dot (a 7px hollow ring when it failed), its words, and the tool as a mono tag.
  '#log details.work .trail details.tool>summary{display:flex;align-items:center;gap:10px;min-height:26px;padding-left:0}',
  '#log details.work .trail :is(details.tool,details.calls)>summary .dot{position:static;flex:none;width:4px;height:4px;margin:0 2px;border-radius:50%;background:var(--faint);box-shadow:none;animation:none}',
  '#log details.work .trail :is(details.tool,details.calls)>summary .dot::before,#log details.work .trail :is(details.tool,details.calls)>summary .dot::after{content:none}',
  '#log details.work .trail :is(details.tool,details.calls).err>summary .dot{width:7px;height:7px;margin:0 .5px;background:none;box-shadow:inset 0 0 0 1.5px var(--fg)}',
  '#log details.work .trail :is(details.tool,details.calls).live>summary .dot{background:var(--fg)}',
  '#log details.work .trail :is(details.tool,details.calls)>summary .what{color:var(--muted)}',
  '#log details.work .trail :is(details.tool,details.calls)>summary .tool-name{flex:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;padding:1px 6px;border-radius:6px;background:var(--box);color:var(--fg);font-family:' + MONO + ';font-size:.78rem}',
  '#log details.work .trail :is(details.tool,details.calls)>summary .tool-name code{font-family:inherit;font-size:inherit;background:none;padding:0}',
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
  // The composer: a narrow pill, a round button at each end (+ and Mic, Send or Stop) and the text between.
  // It stays a pill on one line, and squares up to a panel once it is taller than that (chat.js marks it
  // .tall): text over several lines, images waiting, or the controls wrapped under the text.
  'form.composer .wrap{margin:0 auto;container:composer/inline-size}',
  'form.composer .card{display:flex;flex-wrap:wrap;align-items:flex-end;gap:0 var(--s-1);padding:var(--s-1);border-radius:var(--r-pill)}',
  'form.composer .card.tall{border-radius:var(--r-panel)}',
  // Text past one line takes the whole width, over the buttons (chat.js marks it .multi).
  'form.composer .card.multi textarea{order:-1;flex-basis:100%;padding-left:var(--s-2)}form.composer .card.multi .tray{order:-2}',
  'form.composer .tray{flex-basis:100%;margin:var(--s-1) var(--s-1) var(--s-2)}',
  'form.composer .plus{position:relative;flex:none;width:var(--control);height:var(--control);padding:0;margin:0;border:0;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;background:transparent;color:var(--muted);cursor:pointer}',
  'form.composer .plus:hover,form.composer .plus[aria-expanded=true]{background:var(--tint2);color:var(--fg)}form.composer .plus svg{width:16px;height:16px}',
  // Allow all is out of sight in the + menu, so a dot on + says it is on.
  'form.composer .plus.allow::after{content:"";position:absolute;top:0;right:0;width:8px;height:8px;border-radius:50%;background:var(--amber);box-shadow:0 0 0 2px var(--bg)}',
  // The + menu: Add image, then a row each for the model, the computer and permissions, which open their own menus.
  'form.composer .plus-menu{left:0;width:min(19rem,calc(100% - 1rem))}form.composer .plus-menu hr{margin:.3rem .5rem;border:0;border-top:1px solid var(--hair)}',
  'form.composer .row{display:flex;align-items:center;gap:.6rem;width:100%;margin:0;padding:.55rem .65rem;border:0;border-radius:12px;background:transparent;color:var(--fg);font:inherit;font-size:.9rem;text-align:left;cursor:pointer}',
  'form.composer .row:hover,form.composer .row:focus-visible{background:var(--tint);outline:0}form.composer .row:disabled{opacity:.5;cursor:default}',
  'form.composer .row svg{width:16px;height:16px;flex:none;color:var(--muted)}form.composer .row>svg:last-child:not(:first-child){width:14px;height:14px;margin-left:.1rem}',
  'form.composer .row b{flex:none;font-weight:400}',
  'form.composer .row span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted);font-size:.82rem}form.composer .row span:first-of-type{margin-left:auto}',
  'form.composer .row .pill-note{flex:none}form.composer .row .pill-note::before{content:"· "}',
  'form.composer #approval[data-value=allow] span{color:var(--amber)}',
  'form.composer textarea{flex:1 1 8rem;width:auto;min-width:0;margin:0;padding:var(--s-1) var(--s-1) var(--s-1) var(--s-2);height:var(--control);font-size:var(--t-md);box-sizing:border-box}',
  'form.composer textarea::placeholder{text-indent:0}',
  'form.composer .bar{flex:none;margin:0 0 0 auto;gap:.15rem}',
  // One round button at the end: Mic while there's nothing to send, Send once there is, Stop while a run goes.
  'form.composer :is(.send,.mic){width:var(--control);height:var(--control);margin:0}',
  // + and Mic are bare icons, a soft round tint on hover; Send is the only round shape that shows (Cameron, 2026-11-27, D).
  'form.composer .mic{border:0}',
  // The line under the box: the model and the computer as quiet text buttons, each opening its menu.
  'form.composer .ctx{display:flex;align-items:center;gap:var(--s-1);min-width:0;margin:var(--s-1) 0 0}form.composer .ctx:empty{display:none}',
  'form.composer .ctx-btn{display:inline-flex;align-items:center;gap:var(--s-1);min-width:0;height:24px;margin:0;padding:0 var(--s-2);border:0;border-radius:var(--r-pill);background:transparent;color:var(--muted);font:inherit;font-size:var(--t-xs);white-space:nowrap;cursor:pointer}',
  'form.composer .ctx-btn:hover,form.composer .ctx-btn[aria-expanded=true]{background:var(--tint2);color:var(--fg)}form.composer .ctx-btn:disabled{opacity:.5;cursor:default}',
  'form.composer .ctx-btn svg{width:14px;height:14px;flex:none}form.composer .ctx-btn>svg:last-child{width:10px;height:10px;transform:rotate(90deg)}',
  'form.composer .ctx-btn span{min-width:0;overflow:hidden;text-overflow:ellipsis}form.composer .ctx-btn .pill-note{flex:none}form.composer .ctx-btn .pill-note::before{content:"· "}',
  ].join('')

/**
 * The components, on the scale above, over whatever each page's older rules said. One control
 * height and text size for buttons, inputs and selects; one badge; one list row; one table; one
 * label style; three radii. Pages keep their own layout; their controls and rows look the same.
 */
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
  'body :is(button:not([class]):not([data-verdict]):not([data-copy]),button.small,button.k-primary,button.k-danger-go,button.yes,button[data-approve],form.signin>button,form.signup button,.feedback .row button){display:inline-flex;align-items:center;gap:var(--s-2);height:var(--control);padding:0 var(--s-4);font-size:var(--t-sm);line-height:1;border-radius:var(--r-pill)}',
  // The small pills, approvals' Allow and Deny among them, at the small control height. The repeated :not only lifts this rule
  // over the one above, whose bare-button selector carries three pseudo-classes.
  'body :is(button.small,.approval .buttons button,.feedback .row button):not([data-control]):not([data-control]){height:var(--control-sm);padding:0 var(--s-3)}',
  // Remove and delete: quiet text everywhere; the last step of a delete is the one red button (as in KIT_CSS, for pages without it).
  '.app-body>main button.k-quiet{border:0;padding:0;height:auto;background:none;color:var(--muted);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}.app-body>main button.k-quiet:hover{background:none;color:var(--red)}',
  '.app-body>main button.k-danger-go{background:var(--red);border-color:var(--red);color:var(--bg)}.app-body>main button.k-danger-go:hover{background:var(--red);color:var(--bg);opacity:.86}',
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
  ':is(.msg.user,form.composer .card,form.composer .menu){border-radius:var(--r-panel)}',
  ':is(.app-nav a.item,.threads a,.thread-panel .threads a,form.composer .opt,.md .code-copy,.cmd .copy){border-radius:var(--r-pill)}',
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
  // Finish setup, while setup isn't done: a row like the others, marked with the same dot as What's new.
  '.set-nav a.finish{margin:0 0 var(--s-1);color:var(--fg)}.set-nav a.finish::after{content:"";width:6px;height:6px;border-radius:50%;background:var(--fg);margin-left:auto}',
  '.set-pane{min-width:0}.app-body>main .set-pane>h1:first-child{margin-top:0;font-size:var(--d-lg)}',
  // Page titles on a phone: about 32px, so a title doesn't take a sixth of the screen.
  '@media(max-width:47.99rem){.app-body>main h1{font-size:2rem}}',
  // One title per page: on a computer the heading, with the top bar's name hidden; on a phone the top bar's name, with the heading kept for screen readers.
  '@media(min-width:48rem){.app-top.titled .app-crumb{visibility:hidden}.app-top.titled .crumb-sep{display:none}}',
  '@media(max-width:47.99rem){.app-body>main h1.dup{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}.app-body>main h1.dup+:is(p,.lede){margin-top:0}}',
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
].join('')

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
  '.tile{display:flex;flex-direction:column;gap:.15rem;padding:1rem 1.1rem;border:1px solid var(--hr);border-radius:12px;text-decoration:none;color:var(--fg);transition:background .15s}',
  '.tile:hover{background:var(--tint);color:var(--fg)}.tile b{font-weight:550}.tile span{font-size:.85rem;color:var(--muted)}',
  '.tile .links{margin-top:.6rem;font-size:.85rem}.tile .links a{color:var(--muted)}',
  '.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(18rem,1fr));gap:1rem;margin:1rem 0 2rem}',
  '.cards section{padding:1rem 1.1rem;border:1px solid var(--hr);border-radius:12px}.cards h2{margin:0 0 .35rem;font-size:.95rem}.cards p{margin:.3rem 0;font-size:.92rem}',
  // Mobile navigation controls stay hidden on desktop; the MOBILE block at the end of STYLE reveals them below 48rem.
  '.nav-state,.nav-toggle,.nav-close,.nav-scrim,.app-top .app-mark,.app-top .m-inbox,.thread-bar .m-inbox{display:none}' +
  '.app-top .app-crumb{color:var(--fg);font-weight:500;font-size:var(--t-sm)}',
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
  '.md .code-block{margin:.75rem 0;border:1px solid var(--hair);border-radius:14px;overflow:hidden;background:var(--code)}',
  // Copy sits in the block's top-right corner, over the code, on the block's own fill. Its fill reaches the corner's
  // edges, so a long first line stops cleanly at it instead of showing round Copy.
  '.md .code-block{position:relative}.md .code-block .code-toolbar{position:absolute;top:0;right:0;z-index:1;display:flex;padding:.4rem .4rem .4rem .5rem;background:var(--code)}',
  '.md .code-block pre{margin:0;border:0;border-radius:0}',
  '.md .sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}',
  '.md blockquote{margin:.6rem 0;padding-left:1rem;border-left:2px solid var(--hair);color:var(--muted)}',
  '.md .table{overflow-x:auto;margin:.75rem 0}.md table{border-collapse:collapse;font-size:.9rem}',
  '.md th,.md td{border:1px solid var(--hair);padding:.3rem .65rem;text-align:left;vertical-align:top;overflow-wrap:normal;min-width:6rem}',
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
  'details.calls>summary .count::after{content:"";display:inline-block;width:.38em;height:.38em;margin-left:.45em;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:translateY(-.2em) rotate(45deg);transition:transform .2s ease}',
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
    'border:1px solid rgb(var(--amber-rgb)/.35);box-shadow:inset 0 1px 0 var(--hi),0 0 40px rgb(var(--amber-rgb)/.08);transition:border-color .6s ease}',
  '.approval .q{margin:0;font-weight:550}',
  '.approval .sub{margin:.1rem 0 0;font-size:var(--t-sm);color:var(--muted)}',
  '.approval .scopes{margin-top:.5rem;overflow-wrap:anywhere}.approval .scopes code{font-size:var(--t-xs)}',
  '.approval details.raw{margin-top:var(--s-2)}.approval details.raw summary{font-size:var(--t-xs);color:var(--muted);cursor:pointer}',
  '.approval .said{margin:.6rem 0 0;padding-left:.75rem;border-left:1px solid var(--line);white-space:pre-wrap;overflow-wrap:anywhere}',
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
  '.approval .buttons button{height:2.25rem;margin:0;padding:0 1rem;border-radius:12px;border:1px solid var(--hair);background:var(--tint);color:var(--fg);font-size:.9rem;transition:background .3s ease}',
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
    'background:var(--fg);color:var(--bg);transition:background .2s ease,color .2s ease}',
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
  'form.composer .menu{position:absolute;left:.5rem;bottom:calc(100% + .6rem);z-index:3;width:min(23rem,calc(100% - 1rem));max-height:min(26rem,55vh);overflow-y:auto;padding:.4rem;' +
    'background:var(--glass);backdrop-filter:blur(24px) saturate(150%);-webkit-backdrop-filter:blur(24px) saturate(150%);border:1px solid var(--hair);border-radius:20px;' +
    'box-shadow:inset 0 1px 0 var(--hi),var(--shadow);cursor:default;animation:settle .45s cubic-bezier(.2,.7,.2,1)}',
  'form.composer .menu-head{display:flex;justify-content:space-between;align-items:baseline;gap:1rem;padding:.45rem .65rem .25rem;font-size:.78rem;color:var(--muted)}',
  'form.composer .menu-head b{font-weight:600;color:var(--fg)}',
  'form.composer .menu-label{padding:.55rem .65rem .2rem;font-size:.74rem;color:var(--muted)}',
  'form.composer .house{border-bottom:1px solid var(--line);margin-bottom:.25rem;padding-bottom:.25rem}form.composer .house .menu-label{color:var(--fg);font-weight:500}form.composer .menu-note{margin:0;padding:0 .65rem .3rem;font-size:.74rem;color:var(--muted)}',
  'form.composer .menu-search{display:block;box-sizing:border-box;width:calc(100% - 1.3rem);margin:.4rem .65rem;padding:.55rem .65rem;font:inherit}',
  'form.composer .menu-reasoning{display:flex;align-items:center;gap:.6rem;padding:0 .65rem .45rem;font-size:.78rem;color:var(--muted)}',
  'form.composer .menu-reasoning[hidden]{display:none}',
  'form.composer .menu-reasoning .levels{display:flex;flex-wrap:wrap;gap:.25rem;margin-left:auto}',
  'form.composer .level{margin:0;padding:.2rem .55rem;border:1px solid var(--hair);border-radius:999px;background:transparent;color:var(--muted);font:inherit;font-size:.78rem;cursor:pointer}',
  'form.composer .level:hover,form.composer .level:focus-visible{color:var(--fg);border-color:var(--fg);outline:0}',
  'form.composer .level[aria-pressed=true]{background:var(--fg);border-color:var(--fg);color:var(--bg)}',
  'form.composer .pill .pill-note{color:var(--muted)}',
  'form.composer .menu-more{display:block;width:100%;margin:0;padding:.45rem .65rem;border:0;border-radius:12px;background:transparent;color:var(--muted);font:inherit;font-size:.82rem;text-align:left;cursor:pointer}',
  'form.composer .menu-more:hover,form.composer .menu-more:focus-visible{background:var(--tint);color:var(--fg);outline:0}',
  'form.composer .menu-connect{display:block;margin:.3rem 0 0;padding:.5rem .65rem;border-top:1px solid var(--hair);color:var(--muted);font-size:.82rem;text-decoration:none}form.composer .menu-connect:hover,form.composer .menu-connect:focus-visible{color:var(--fg);background:var(--tint);outline:0}',
  'form.composer .menu-empty{padding:.6rem .65rem;color:var(--muted);font-size:.9rem}',
  'form.composer .menu [hidden]{display:none}',
  'form.composer .model-row{display:flex;align-items:center}',
  'form.composer .model-row .opt{flex:1;min-width:0;width:auto}',
  'form.composer .model-favorite{flex:none;margin:0;padding:.45rem;border:0;border-radius:8px;background:transparent;color:var(--muted);font-size:1.2rem;cursor:pointer}',
  'form.composer .model-favorite:hover,form.composer .model-favorite:focus-visible{background:var(--tint);color:var(--fg)}',
  'form.composer .model-favorite[aria-pressed=true]{color:var(--green)}',
  // Saved "always allow" rules under the permissions choices, each with a button to ask again.
  'form.composer .rule{display:flex;align-items:center;gap:.65rem;padding:.2rem .2rem .2rem .65rem;font-size:.88rem}',
  'form.composer .rule span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  'form.composer .rule-remove{flex:none;margin:0;padding:.3rem .55rem;border:0;border-radius:8px;background:transparent;color:var(--muted);font:inherit;font-size:.8rem;cursor:pointer}',
  'form.composer .rule-remove:hover,form.composer .rule-remove:focus-visible{background:var(--tint);color:var(--fg)}',
  'form.composer .opt{display:flex;align-items:center;gap:.65rem;width:100%;margin:0;padding:.6rem .65rem;border:0;border-radius:12px;background:transparent;color:var(--fg);font:inherit;font-size:.92rem;text-align:left;cursor:pointer}',
  'form.composer .opt:hover,form.composer .opt:focus-visible{background:var(--tint);color:var(--fg);border:0;outline:0}',
  'form.composer .opt-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  'form.composer .opt-note{color:var(--muted);font-size:.8rem;white-space:nowrap;font-variant-numeric:tabular-nums}',
  'form.composer .opt svg{width:16px;height:16px;flex:none;color:var(--green);visibility:hidden}',
  'form.composer .opt[aria-selected=true] svg{visibility:visible}',
  'form.composer .mdot{width:7px;height:7px;border-radius:50%;flex:none;background:var(--faint)}',
  'form.composer .mdot.on{background:var(--green)}',
  // Motion is ambient, never needed: with reduced motion the states are the same, just still.
  '@media (prefers-reduced-motion:reduce){#log>*,details[open].tool .io,details[open].calls>.list,form.composer .menu,:is(details.tool,details.calls,details.work).live>summary .dot,details.calls>summary .count::after,.msg.working .pip{animation:none}form.composer *{transition:none}}',
  'article.docs :not(pre)>code{padding:.08em .35em;border-radius:5px;background:var(--code);font-size:.88em}',
  'article.docs .note{max-width:44rem;margin:1rem 0;padding:.7rem 1.1rem;border:1px solid rgb(var(--amber-rgb)/.35);border-radius:14px;font-size:.9rem;color:var(--muted)}',
  'article.docs .note>:first-child{margin-top:0}article.docs .note>:last-child{margin-bottom:0}',
  // A command: one line of mono on a quiet surface, and a copy button docs.js reveals.
  '.cmd{display:flex;align-items:center;gap:.5rem;max-width:44rem;margin:.75rem 0;border-radius:12px;background:var(--code)}',
  '.cmd pre{flex:1;min-width:0;margin:0;padding:.75rem 1rem;background:none;border-radius:0;font-size:.88rem;white-space:pre-wrap;overflow-wrap:anywhere}',
  // The copy button (COPY_INNER): a quiet pill, outlined on hover, "Copied" with a check once it has.
  ':is(.cmd .copy,.md .code-copy){all:unset;flex:none;display:inline-flex;align-items:center;height:var(--control-sm,1.75rem);padding:0 .65rem;border-radius:999px;font-size:.8125rem;line-height:1;color:var(--muted);cursor:pointer;white-space:nowrap}',
  '.cmd .copy{margin-right:.5rem}',
  ':is(.cmd .copy,.md .code-copy):hover{color:var(--fg);box-shadow:inset 0 0 0 1px var(--fg)}:is(.cmd .copy,.md .code-copy):focus-visible{outline:1.5px solid var(--fg);outline-offset:2px}',
  ':is(.cmd .copy,.md .code-copy).done{color:var(--fg)}',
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
    'form.composer .menu,form.composer .plus-menu{left:0;right:0;width:auto;max-height:min(26rem,55dvh)}' +
    'form.composer :is(.row,.opt){min-height:2.75rem}' +
    'form.composer .menu-search{font-size:1rem;height:2.5rem}' +
    'body .approval .buttons{gap:var(--s-2)}body .approval .buttons button:not([data-control]):not([data-control]){height:2.25rem;padding:0 var(--s-4);font-size:var(--t-sm)}' +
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
    // The composer's model and computer pills look the same but take a finger-sized tap (text buttons and switches: KIT_CSS).
    'form.composer .ctx-btn{position:relative}form.composer .ctx-btn::after{content:"";position:absolute;inset:-.5rem 0 -.6rem}' +
    // At 44px the top bar's buttons need no extra ring of space.
    'body .thread-bar .nav-toggle,body .chat-meta summary{width:var(--control);height:var(--control)}}',
  '@media(hover:none){.approval .buttons .yes::after,.approval .buttons [data-approve=no]::after{display:none}}',
  // ---- Rail + Trail (Cameron, 2026-12-05): the chat page. A 64px rail, a 64px header, a 680px column of messages over a
  // 720px composer, and thread details in a 300px column at the right. Scoped to body.rt; last, so it wins over the older rules.
  'body.rt{max-width:none;margin:0;padding:0 0 0 64px;min-height:100vh;min-height:var(--vvh,100dvh);display:flex;flex-direction:column;background:var(--bg)}',
  'body.rt>main{flex:1;display:flex;flex-direction:column;min-width:0}',
  // The rail.
  'body:is(.rt,.app) .app-nav.rail{position:fixed;top:0;left:0;bottom:0;z-index:30;width:64px;display:flex;flex-direction:column;align-items:center;gap:6px;margin:0;padding:18px 0;box-sizing:border-box;border:0;background:var(--bg);color:var(--muted);font-size:var(--t-sm)}',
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
  'body:is(.rt,.app) .rail-who{position:relative}body:is(.rt,.app) .rail-who>summary{list-style:none;display:flex;align-items:center;justify-content:center;width:40px;height:40px;cursor:pointer}body:is(.rt,.app) .rail-who>summary::-webkit-details-marker{display:none}',
  `body:is(.rt,.app) .rail-who>summary .avatar{display:flex;align-items:center;justify-content:center;width:30px;height:30px;box-sizing:border-box;border-radius:var(--r-pill);border:1px solid var(--line);background:none;color:var(--fg);font:500 12px/1 ${DISPLAY};object-fit:cover}`,
  // The rail's menus open to its right.
  'body:is(.rt,.app) :is(.rail-who,.agent-switch)>.menu{position:absolute;left:52px;top:0;z-index:31;width:16rem;max-height:calc(100dvh - 2rem);overflow-y:auto;display:flex;flex-direction:column;padding:6px;border:1px solid var(--line);border-radius:var(--r-panel);background:var(--bg);color:var(--fg);box-shadow:none}',
  'body:is(.rt,.app) .rail .rail-who>.menu{top:auto;bottom:0}body:is(.rt,.app) .agent-switch>.menu{left:0;top:calc(100% + 4px);z-index:25}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu :is(a,button).act,body:is(.rt,.app) :is(.rail,.agent-switch) .menu .acct{display:flex;align-items:center;gap:10px;min-height:36px;padding:0 10px;border:0;border-radius:10px;background:none;color:var(--fg);font:inherit;font-size:var(--t-sm);text-align:left;text-decoration:none;cursor:pointer;width:100%;box-sizing:border-box}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu :is(a,button):hover{background:var(--tint2)}body:is(.rt,.app) :is(.rail,.agent-switch) .menu svg{width:16px;height:16px;flex:none;color:var(--muted)}body:is(.rt,.app) :is(.rail,.agent-switch) .menu .acct svg{margin-left:auto}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu .acct .name,body:is(.rt,.app) :is(.rail,.agent-switch) .menu .acct .handle{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu .acct .avatar{width:20px;height:20px;border-radius:50%;flex:none;display:inline-flex;align-items:center;justify-content:center;font-size:10px;background:var(--tint2)}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu .acct .state{flex:none;font-size:var(--t-xs);color:var(--fg)}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu .bal-row .bal{margin-left:auto;color:var(--muted);font-variant-numeric:tabular-nums}',
  'body:is(.rt,.app) :is(.rail,.agent-switch) .menu hr{margin:6px 4px;border:0;border-top:1px solid var(--hair)}body:is(.rt,.app) :is(.rail,.agent-switch) .menu form{margin:0}',
  // The header.
  'body.rt .rt-head{position:sticky;top:0;z-index:20;height:64px;flex:none;display:flex;align-items:center;justify-content:space-between;gap:var(--s-3);padding:0 20px 0 12px;background:var(--bg);box-sizing:border-box}',
  'body.rt .rt-head .nav-toggle{display:none}',
  'body.rt .crumb{position:relative;min-width:0;display:flex;align-items:center;gap:4px}',
  'body.rt .crumb-btn{display:flex;align-items:center;gap:10px;max-width:100%;height:36px;margin:0;padding:0 14px 0 12px;border:0;border-radius:var(--r-pill);background:transparent;color:var(--muted);font:inherit;font-size:var(--t-sm);cursor:pointer;min-width:0}',
  'body.rt .crumb-btn:hover,body.rt .crumb-btn[aria-expanded=true]{background:var(--tint);border:0;color:var(--muted)}',
  'body.rt .crumb-btn .title-edit{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--fg)}',
  'body.rt .crumb-btn .caret{flex:none;width:14px;height:14px}',
  'body.rt .crumb .title-input{width:min(32rem,60vw);height:36px;padding:0 14px;border:1px solid var(--fg);border-radius:var(--r-pill);background:var(--bg);color:var(--fg);font:inherit;font-size:var(--t-sm);outline:none}',
  'body.rt .thread-menu{position:absolute;top:calc(100% + 4px);left:0;z-index:25;min-width:13rem;display:flex;flex-direction:column;padding:6px;border:1px solid var(--line);border-radius:var(--r-panel);background:var(--bg)}',
  'body.rt .thread-menu .act{display:flex;align-items:center;gap:10px;min-height:36px;padding:0 10px;border:0;border-radius:10px;background:none;color:var(--fg);font:inherit;font-size:var(--t-sm);text-align:left;text-decoration:none;cursor:pointer}',
  // Its buttons sit in a column: no button+button gap (Archive stood 8px right of Rename).
  'body.rt .thread-menu .act{margin:0}',
  'body.rt .thread-menu .act:hover,body.rt .thread-menu .act:focus-visible{background:var(--tint2)}body.rt .thread-menu svg{width:16px;height:16px;flex:none;color:var(--muted)}',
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
  // Approvals, in the turn: a 1px box with 18px corners, the question and its tool on one line, items on hairlines, Allow / Always allow / Deny.
  'body.rt #log .approval{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:baseline;gap:12px var(--s-3);padding:16px 18px;border:1px solid var(--line);border-radius:var(--r-panel);background:none;box-shadow:none}',
  'body.rt #log .approval>*{grid-column:1/-1}body.rt #log .approval>.q{grid-column:1}body.rt #log .approval>.sub{grid-column:2;grid-row:1}',
  'body.rt #log .approval .need{display:none}',
  'body.rt #log .approval .q{margin:0;font-size:15px;font-weight:var(--w-medium);line-height:1.35;color:var(--fg)}',
  `body.rt #log .approval .sub{margin:0;justify-self:end;max-width:14rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:1px 6px;border-radius:6px;background:var(--box);font-family:${MONO};font-size:12px;color:var(--muted)}`,
  'body.rt #log .approval pre{margin:0;font-size:13px}',
  'body.rt #log .approval .buttons{display:flex;flex-wrap:wrap;gap:8px;margin:0}',
  'body.rt #log .approval .buttons button{height:32px;padding:0 16px;border-radius:var(--r-pill);font-size:13px}',
  'body.rt #log .approval .buttons [data-approve=always]{border:1px solid var(--muted);background:transparent;color:var(--fg)}',
  'body.rt #log .approval .buttons [data-approve=no]{padding:0 12px;border:0;background:transparent;color:var(--muted)}body.rt #log .approval .buttons [data-approve=no]:hover{color:var(--fg);background:var(--tint)}',
  'body.rt #log .approval .buttons :is(.yes,[data-approve=no])::after{display:none}',
  // The composer: one 720px box, the text on top, then +, the model and computer pills, the mic and Send.
  'body.rt form.composer{position:sticky;bottom:0;z-index:2;width:100%;max-width:720px;margin:0 auto;padding:8px 0 26px;box-sizing:border-box;background:var(--bg)}',
  'body.rt form.composer .card{display:flex;flex-direction:column;align-items:stretch;gap:10px;padding:14px 14px 10px 20px;border:1px solid var(--line);border-radius:26px;background:var(--bg);overflow:visible}',
  'body.rt form.composer .card:focus-within,body.rt form.composer .card:has(textarea:focus-visible){border-color:var(--muted);outline:0}',
  'body.rt form.composer .card.tall{border-radius:26px}body.rt form.composer .card.multi textarea{padding-left:2px;flex-basis:auto}',
  'body.rt form.composer textarea{order:0;flex:none;width:100%;min-height:1.5em;height:1.5em;max-height:7.5em;padding:0 0 0 2px;font-size:var(--t-md);line-height:1.5}',
  // The box grows to five lines, then scrolls; once scrolled, the top line fades to say there is more above (Cameron, 2026-12-08).
  'body.rt form.composer textarea.above{-webkit-mask-image:linear-gradient(to bottom,transparent,#000 1.5em);mask-image:linear-gradient(to bottom,transparent,#000 1.5em)}',
  'body.rt form.composer textarea::placeholder{color:var(--muted)}',
  'body.rt form.composer .tray{order:-1}',
  'body.rt form.composer .bar{display:flex;align-items:center;gap:6px;width:100%;margin:0;font-size:12.5px;color:var(--muted)}',
  'body.rt form.composer .plus{width:30px;height:30px;margin-left:-8px}body.rt form.composer .plus svg{width:16px;height:16px}',
  'body.rt form.composer .ctx{display:flex;align-items:center;gap:6px;min-width:0;margin:0 auto 0 0}',
  'body.rt form.composer .ctx-btn{height:28px;padding:0 10px;border-radius:var(--r-pill);background:var(--tint);color:var(--muted);font-size:12.5px}',
  'body.rt form.composer .ctx-btn:hover,body.rt form.composer .ctx-btn[aria-expanded=true]{background:var(--tint2);color:var(--fg)}',
  'body.rt form.composer .ctx-btn>svg:first-child{display:none}body.rt form.composer .ctx-btn>svg:last-child{width:10px;height:10px}',
  'body.rt form.composer .mic{width:30px;height:30px;margin:0}body.rt form.composer .mic svg{width:16px;height:16px}',
  'body.rt form.composer .send{width:32px;height:32px;margin:0;border-radius:var(--r-pill)}body.rt form.composer .send svg{width:16px;height:16px}',
  'body.rt form.composer .send.stop,body.rt form.composer .send.stop:hover{border:1px solid var(--fg);background:transparent;color:var(--fg)}',
  'body.rt form.composer .send.stop svg{width:12px;height:12px}',
  // Stop always shows its square: the shell drawn at 12px read as an empty ring until hover (Cameron, 2026-12-08).
  'body.rt form.composer .send.stop>.shell{display:none}body.rt form.composer .send.stop>svg:not(.shell){display:block}',
  'body.rt form.composer .activity{max-width:720px;margin:0 auto 8px}',
  // A new thread: who it's with, in the middle.
  'body.rt #chat:has(>#log>.empty:only-child){justify-content:center;padding-bottom:14vh}',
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
  'body.app{display:block;padding-left:64px}',
  'body.app .app-top{position:sticky;top:0;z-index:20;height:64px;padding:0 20px 0 24px;border:0;background:var(--bg)}',
  `body.app .app-top .app-crumb{font-family:${DISPLAY};font-size:15px;font-weight:var(--w-regular);color:var(--fg)}`,
  'body.app .app-body>main{max-width:72rem;padding:var(--s-6) 2.5rem 4rem}',
  // A header with nothing to say (its name is the page's own heading, or Home) and no actions isn't drawn on a computer, so
  // the page starts under the top edge rather than under a blank band. On a phone it stays: it holds the menu.
  '@media(min-width:48rem){body.app .app-top:is(.titled,:has(.app-crumb.is-home)):not(:has(nav)):not(:has(.agent-switch)){display:none}}',
  // Narrow computers: the details panel goes over the chat rather than squeezing it.
  '@media(max-width:68rem){body.rt:has(#details:not([hidden])) #chat{margin-right:0}}',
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
    'body:is(.rt,.app) .rail-who>summary{width:auto;height:44px;justify-content:flex-start;gap:12px;padding:0 6px}' +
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
    'body.rt form.composer .card{padding:10px 8px 6px 16px;border-radius:24px;gap:4px}' +
    'body.rt form.composer .card.tall{border-radius:24px}' +
    'body.rt form.composer #computer{display:none}' +
    'body.rt form.composer :is(.plus,.mic){width:44px;height:44px}body.rt form.composer .plus{margin-left:-12px}body.rt form.composer .send{width:40px;height:40px}' +
    'body.rt .rt-details{top:0;width:min(20rem,90vw);z-index:35;padding-top:calc(16px + env(safe-area-inset-top))}' +
    '}',
  '@media(prefers-reduced-motion:reduce){body:is(.rt,.app) .app-nav.rail{transition:none}#log details.work>summary .spin,#log>.msg.working .spin{animation:none}}',
].join('')

/**
 * A page's headers. `formAction` widens where forms on the page may go: Chrome checks a form's
 * redirects against it too, so the sign-in form, whose POST redirects to the owner's PDS, needs more
 * than 'self'.
 */
function headers(formAction = "'self'", script: boolean | 'only' | 'signin' = false, microphone = false): Record<string, string> {
  // The chat page loads /chat.js and talks to the service with fetch; the docs load /docs.js. App pages load /nav.js ('only'),
  // which fetches from this service too (the feedback box, the thread switcher, sidebar clicks for owners who share usage).
  // The sign-in pages also ask the service for handle suggestions, which show Bluesky CDN avatars ('signin').
  const scripts = script === 'only' ? "; script-src 'self'; connect-src 'self'" : script ? "; script-src 'self'; connect-src 'self'" : ''
  // The chat composer previews pasted images from blob: URLs before they're sent.
  // App pages (script true or 'only') show Bluesky avatars in the sidebar.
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

const DESCRIPTION = 'Your agent for the Atmosphere. Every conversation is yours.'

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
const STYLE_LINK = `<link rel="stylesheet" href="${STYLE_HREF}">`

const PRELOAD =
  (FRANKLIN_HREF ? `<link rel="preload" href="${FRANKLIN_HREF}" as="font" type="font/woff2" crossorigin>` : `<link rel="preload" href="${INTER_HREF}" as="font" type="font/woff2" crossorigin>`) +
  (DISPLAY_HREF ? `<link rel="preload" href="${DISPLAY_HREF}" as="font" type="font/woff2" crossorigin>` : '')

/** The snail as the header draws it, beside "Languid"; the chat's thread panel uses it too. */
export const LOGO = `<svg class="logo" ${SNAIL_ATTRS.replace('0 0 64 64', SNAIL_INK_VIEWBOX)} aria-hidden="true">${SNAIL}</svg>`

/** Where the server puts the signed-in owner's rail (see appRail) as it sends an app page or the chat. */
export const APP_RAIL = '<!--languid:app-rail-->'

/** Where the server puts the agent switcher (see agentSwitch) in an agent page's header, or nothing on other pages. */
export const APP_AGENT = '<!--languid:app-agent-->'

/**
 * The sidebar's one script: the agent switcher closes on a click anywhere else, or on Escape. Without scripts it still opens and
 * closes from its own row (a details element).
 */
export const NAV_JS = String.raw`(() => {
  const sw = document.getElementById('agent-switch')
  const navOpen = () => document.getElementById('nav-open')
  const toggles = () => [...document.querySelectorAll('.nav-toggle')]
  const syncAria = () => {
    const open = !!navOpen()?.checked
    for (const b of toggles()) b.setAttribute('aria-expanded', open ? 'true' : 'false')
  }
  const setOpen = (open) => {
    const box = navOpen()
    if (!box) return
    box.checked = open
    syncAria()
    if (open) document.querySelector('.app-nav .nav-close')?.focus()
  }
  const syncInbox = () => {
    const count = document.querySelector('.app-nav a[href="/inbox"] .state.count')
    const onInbox = location.pathname === '/inbox'
    for (const b of toggles()) b.classList.toggle('has-needs', !!count)
    for (const link of document.querySelectorAll('.m-inbox')) {
      if (!count || onInbox) { link.hidden = true; continue }
      link.textContent = count.textContent.trim() + ' waiting'
      link.setAttribute('aria-label', count.title || 'Inbox')
      link.hidden = false
    }
  }
  // On a phone, the Settings sub-nav and an agent's tab rail scroll sideways: bring the current one into view.
  const showCurrent = () => {
    for (const rail of document.querySelectorAll('.set-nav,.tab-rail')) {
      const on = rail.querySelector('[aria-current]')
      if (on && rail.scrollWidth > rail.clientWidth) rail.scrollLeft = Math.max(0, on.getBoundingClientRect().left - rail.getBoundingClientRect().left + rail.scrollLeft - (rail.clientWidth - on.offsetWidth) / 2)
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { syncInbox(); syncAria(); showCurrent() }, { once: true })
  else { syncInbox(); syncAria(); showCurrent() }
  document.addEventListener('change', (e) => { if (e.target === navOpen()) syncAria() })
  // A plain form post: mark it busy and ignore a second tap until the next page loads. Script-driven forms (the chat) cancel the submit and are left alone.
  // A menu that saves as it changes (Colibri's channel levels).
  document.addEventListener('change', (e) => { const s = e.target.closest?.('select[data-submit]'); if (s?.form) s.form.requestSubmit() })
  document.addEventListener('submit', (e) => {
    const form = e.target
    if (e.defaultPrevented || form.target === '_blank') return
    if (form.getAttribute('aria-busy') === 'true') { e.preventDefault(); return }
    form.setAttribute('aria-busy', 'true')
    setTimeout(() => form.removeAttribute('aria-busy'), 8000)
  })
  window.addEventListener('pageshow', () => { for (const f of document.querySelectorAll('form[aria-busy]')) f.removeAttribute('aria-busy') })
  // Which sidebar control was used (its data-nav name) and the kind of page it was on, for owners who share usage
  // (the server marks the sidebar data-usage): no agent names, threads or anything typed.
  document.addEventListener('click', (e) => {
    const n = e.target.closest?.(':is(.app-nav,.agent-switch)[data-usage] [data-nav]')
    if (!n || e.button > 0) return
    try { fetch('/nav-click', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ item: n.dataset.nav, from: location.pathname }) }).catch(() => {}) } catch {}
  }, true)
  document.addEventListener('click', (e) => {
    const t = e.target
    if (navOpen()?.checked && t.closest?.('.app-nav a[href]')) setOpen(false)
    if (sw && sw.open && !sw.contains(t)) sw.open = false
  })
  // Send feedback: a small box by the megaphone (or the sidebar row), sent without leaving the page.
  // /feedback is the page for browsers without script; sending shares that agent's feedback, as the page says.
  let fb = null
  const closeFb = (focus) => {
    if (!fb) return
    const { el, link } = fb
    fb = null
    el.remove()
    link.setAttribute('aria-expanded', 'false')
    if (focus) link.focus()
  }
  // A link in a menu that closed as it was clicked (the chat's thread menu) has no box: the box goes by the menu's button.
  const anchorOf = (link) => {
    if (link.getClientRects().length) return link
    const menu = link.closest('[role=menu]')
    const btn = menu?.id && document.querySelector('[aria-controls="' + menu.id + '"]')
    return btn && btn.getClientRects().length ? btn : null
  }
  const placeFb = (el, link) => {
    if (matchMedia('(max-width:47.99rem)').matches) { el.classList.add('sheet'); return }
    const at = anchorOf(link) || link
    const r = at.getBoundingClientRect()
    const w = el.offsetWidth, h = el.offsetHeight
    let left = link.closest('.app-nav') || at !== link ? r.left : r.right - w
    left = Math.max(8, Math.min(left, innerWidth - w - 8))
    el.style.left = left + 'px'
    // Below the button; above it when there's no room, growing upward as the line under the box appears.
    if (r.bottom + 6 + h > innerHeight - 8 && r.top - h - 6 >= 8) { el.style.top = 'auto'; el.style.bottom = (innerHeight - r.top + 6) + 'px' }
    else { el.style.bottom = 'auto'; el.style.top = (r.bottom + 6) + 'px' }
  }
  const node = (tag, cls, text) => {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text) n.textContent = text
    return n
  }
  const openFb = (link) => {
    closeFb(false)
    const from = location.pathname
    const el = node('div', 'fb-pop')
    el.setAttribute('role', 'dialog')
    el.setAttribute('aria-label', 'Send feedback')
    const form = node('form')
    const box = node('textarea')
    box.name = 'text'
    box.maxLength = 4000
    box.placeholder = 'What should we know?'
    box.setAttribute('aria-label', 'What should we know?')
    const note = node('p', 'fb-note')
    note.hidden = true
    const row = node('div', 'fb-row')
    const msg = node('span', 'fb-msg')
    msg.setAttribute('role', 'status')
    const send = node('button', 'fb-send', 'Send')
    send.type = 'submit'
    row.append(msg, send)
    form.append(box, note, row)
    el.append(form)
    document.body.append(el)
    placeFb(el, link)
    // From the account menu: the box stays where the row was, and the menu closes.
    link.closest('details[open]')?.removeAttribute('open')
    link.setAttribute('aria-expanded', 'true')
    fb = { el, link }
    box.focus()
    fetch('/feedback?from=' + encodeURIComponent(from), { headers: { accept: 'application/json' }, credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j || fb?.el !== el) return
        if (!j.agent) { form.replaceWith(node('p', 'fb-done', 'Make an agent first, then send feedback here.')); return }
        if (!j.shared) { note.textContent = 'Sending also shares ' + j.name + '’s feedback with Languid.'; note.hidden = false }
      })
      .catch(() => undefined)
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit() }
    })
    form.addEventListener('submit', async (e) => {
      e.preventDefault()
      if (!box.value.trim()) { box.focus(); return }
      send.disabled = true
      msg.textContent = ''
      msg.classList.remove('err')
      try {
        const r = await fetch('/feedback', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ text: box.value, from }) })
        const j = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(j.message || 'That didn’t send. Try again.')
        form.replaceWith(node('p', 'fb-done', 'Sent, thanks.'))
        setTimeout(() => { if (fb?.el === el) closeFb(false) }, 1500)
      } catch (err) {
        msg.textContent = err.message || 'That didn’t send. Try again.'
        msg.classList.add('err')
        send.disabled = false
      }
    })
  }
  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a[data-feedback]')
    if (link && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
      e.preventDefault()
      if (fb?.link === link) closeFb(false)
      else openFb(link)
      return
    }
    if (fb && !fb.el.contains(e.target)) closeFb(false)
  })
  addEventListener('resize', () => { if (fb && anchorOf(fb.link)) placeFb(fb.el, fb.link) })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && fb) { closeFb(true); return }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('label.nav-toggle,label.nav-close')) {
      e.preventDefault()
      setOpen(!navOpen()?.checked)
      return
    }
    if (e.key !== 'Escape') return
    if (sw && sw.open) { sw.open = false; sw.querySelector('summary')?.focus(); return }
    if (navOpen()?.checked) { setOpen(false); toggles()[0]?.focus() }
  })
  // Shortcuts: / goes to the message box, ⌘⇧O (Ctrl+Shift+O) starts a new thread.
  const typing = (t) => t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.defaultPrevented) return
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e.target)) {
      const box = [...document.querySelectorAll('textarea[name=text]')].find((b) => b.getClientRects().length && !b.disabled)
      if (!box) return
      e.preventDefault()
      box.focus()
      box.setSelectionRange(box.value.length, box.value.length)
    } else if ((e.key === 'o' || e.key === 'O') && e.shiftKey && (e.metaKey || e.ctrlKey) && !e.altKey) {
      const fresh = document.querySelector('.app-nav a.item.new, a.new-pill')
      if (!fresh) return
      e.preventDefault()
      fresh.click()
    }
  })
  // Rails that scroll sideways: the current item in view, and a fade at each edge with more past it.
  // This script runs from the sidebar, before the page's main part is parsed.
  const rails = () => { for (const rail of document.querySelectorAll('.tab-rail, nav.tabs, .set-nav')) {
    const more = () => {
      const l = rail.scrollLeft > 2
      const r = rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 2
      const v = (l ? 'l' : '') + (r ? 'r' : '')
      if (v) rail.dataset.more = v
      else delete rail.dataset.more
    }
    const cur = rail.querySelector('[aria-current]')
    if (cur && rail.scrollWidth > rail.clientWidth) {
      const a = cur.getBoundingClientRect()
      const b = rail.getBoundingClientRect()
      if (a.right > b.right || a.left < b.left) rail.scrollLeft += a.left - b.left - (b.width - a.width) / 2
    }
    more()
    rail.addEventListener('scroll', more, { passive: true })
    addEventListener('resize', more)
  } }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', rails)
  else rails()
  // How long ago, as the palette shows it (ago in web.ts).
  const ago = (iso) => {
    const t = Date.parse(iso)
    if (!t) return null
    const s = Math.max(0, (Date.now() - t) / 1000)
    if (s < 60) return 'now'
    if (s < 3600) return Math.floor(s / 60) + 'm'
    if (s < 86400) return Math.floor(s / 3600) + 'h'
    if (s < 7 * 86400) return Math.floor(s / 86400) + 'd'
    const d = new Date(t)
    return d.toLocaleDateString('en-US', d.getFullYear() === new Date().getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
  }
  // The agent's threads: the palette (⌘K) that searches them all.
  const nestBase = () => document.querySelector('.app-nav a[data-base]')?.dataset.base || ''
  const call = async (path, body) => {
    const r = await fetch(nestBase() + path, body
      ? { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) }
      : { credentials: 'same-origin', headers: { accept: 'application/json' } })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(j.message ? j.message.charAt(0).toUpperCase() + j.message.slice(1) : 'That didn’t work. Try again.')
    return j
  }
  // The switcher: thread names and what was said in them, newest first. Nothing typed lists recent threads.
  // Built from text nodes only (node(), above): names and excerpts never go in as markup.
  // Plain text: no bold on what matched (Cameron, 2026-12-05).
  const marked = (cls, text) => node('span', cls, text)
  // The palette's icons, built as elements: a 16px column at each row's start.
  const svgIcon = (paths, circle) => {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'pi' })) svg.setAttribute(k, v)
    if (circle) { const c = svg.appendChild(document.createElementNS(ns, 'circle')); for (const [k, v] of Object.entries(circle)) c.setAttribute(k, v) }
    for (const d of paths) svg.appendChild(document.createElementNS(ns, 'path')).setAttribute('d', d)
    return svg
  }
  const ICONS = {
    thread: () => svgIcon(['M5 6h14M5 12h14M5 18h9']),
    plus: () => svgIcon(['M12 5v14M5 12h14']),
    inbox: () => svgIcon(['M4 13l2.5-7h11L20 13v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z', 'M4 13h5l1 2h4l1-2h5']),
    agent: () => svgIcon(['M5 20c1-3.5 3.8-5.5 7-5.5s6 2 7 5.5'], { cx: '12', cy: '9', r: '3.5' }),
    archive: () => svgIcon(['M5 5h14a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', 'M5.5 9v9a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9M10 13h4']),
  }
  // Archive with Undo, wherever a thread is listed (the palette, the Threads page): the row gives way to a line with Undo,
  // which stays until it's used or the page changes. No timer (Cameron: no time pressure).
  const undoLine = (text, onUndo) => {
    const el = node('div', 'undo-line')
    el.setAttribute('role', 'status')
    const msg = el.appendChild(node('span', '', text))
    const b = el.appendChild(node('button', 'undo', 'Undo'))
    b.type = 'button'
    b.addEventListener('click', async (e) => {
      e.preventDefault()
      e.stopPropagation()
      b.disabled = true
      // In the palette, typing carries on in its search box.
      const box = b.closest('dialog')
      try { await onUndo(); box?.querySelector('input')?.focus() } catch (err) { msg.textContent = err.message; b.disabled = false }
    })
    return el
  }
  const archiveRow = async (li, thread, name) => {
    const kept = [...li.childNodes]
    const role = li.getAttribute('role')
    try {
      await call('/threads/archive', { thread, archived: true })
    } catch (err) {
      li.querySelector('.undo-err')?.remove()
      li.append(node('span', 'undo-err', err.message))
      return false
    }
    li.classList.add('archived')
    if (role) li.setAttribute('role', 'none')
    li.removeAttribute('aria-selected')
    li.replaceChildren(undoLine('Archived “' + name + '”', async () => {
      await call('/threads/archive', { thread, archived: false })
      li.classList.remove('archived')
      if (role) li.setAttribute('role', role)
      li.replaceChildren(...kept)
    }))
    return true
  }
  // Go to: what the palette can do besides open a thread, each with its key (while the palette is open).
  const GOTO = [
    { label: 'New thread', key: '⌘N', k: 'n', icon: 'plus', href: (base) => base + '?new' },
    { label: 'Inbox', key: '⌘I', k: 'i', icon: 'inbox', href: () => '/inbox' },
    { label: 'Switch agent', key: '⌘J', k: 'j', icon: 'agent', switch: true },
  ]
  let dlg = null
  let picked = 0
  let seq = 0
  let timer = 0
  const options = () => [...dlg.querySelectorAll('[role=option]')]
  const pick = (i) => {
    const all = options()
    if (!all.length) return
    picked = (i + all.length) % all.length
    all.forEach((o, n) => o.setAttribute('aria-selected', n === picked ? 'true' : 'false'))
    all[picked].scrollIntoView({ block: 'nearest' })
    dlg.querySelector('input').setAttribute('aria-activedescendant', all[picked].id)
  }
  const render = (threads, q) => {
    const base = dlg.dataset.base
    const list = dlg.querySelector('.find-list')
    const none = dlg.querySelector('.find-none')
    list.replaceChildren()
    const label = (text) => {
      const li = list.appendChild(node('li', 'find-group', text))
      li.setAttribute('role', 'presentation')
    }
    const add = (href, icon, title, meta, more) => {
      const li = list.appendChild(node('li'))
      li.setAttribute('role', 'option')
      li.id = 'find-' + list.children.length
      const a = li.appendChild(node('a'))
      a.href = href
      a.tabIndex = -1
      a.append(ICONS[icon](), marked('t', title), meta)
      if (more) Object.assign(li.dataset, more)
    }
    if (threads.length) label('Threads')
    for (const t of threads) {
      const meta = node('span', 'm')
      if (t.archived) meta.append(node('span', 'tag', 'Archived'))
      const time = meta.appendChild(node('time', '', ago(t.updatedAt) || ''))
      time.dateTime = t.updatedAt
      add(base + '?thread=' + encodeURIComponent(t.thread), 'thread', t.name, meta, { thread: t.thread, name: t.name })
      if (!t.archived) {
        const b = list.lastElementChild.appendChild(node('button', 'find-archive'))
        b.type = 'button'
        b.tabIndex = -1
        b.title = 'Archive (⌘⌫)'
        b.setAttribute('aria-label', 'Archive thread: ' + t.name)
        b.append(ICONS.archive())
      }
    }
    if (!threads.length && q.trim()) {
      label('Threads')
      add(base + '?new&text=' + encodeURIComponent(q.trim()), 'plus', 'New thread: “' + q.trim() + '”', node('span', 'm'))
    }
    none.hidden = !!threads.length || !!q.trim()
    none.textContent = 'No threads yet.'
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const goto = GOTO.filter((g) => g.label !== 'Switch agent' || document.getElementById('agent-switch')).filter((g) => words.every((w) => g.label.toLowerCase().includes(w)))
    if (goto.length) label('Go to')
    for (const g of goto) add(g.switch ? '#' : g.href(base), g.icon, g.label, node('kbd', 'm', g.key), g.switch ? { switch: '' } : { key: g.k })
    picked = 0
    pick(0)
  }
  const search = (q) => {
    const n = ++seq
    call('/threads/search?q=' + encodeURIComponent(q))
      .then((j) => { if (n === seq && dlg.open) render(j.threads || [], q) })
      .catch((err) => { if (n === seq && dlg.open) { const none = dlg.querySelector('.find-none'); none.textContent = err.message; none.hidden = false } })
  }
  const switchAgent = () => {
    dlg.close()
    const sw = document.getElementById('agent-switch')
    if (sw) { sw.open = true; sw.querySelector('summary')?.focus() }
  }
  const go = (newTab) => {
    const o = options()[picked]
    if (o && 'switch' in o.dataset) return switchAgent()
    const a = o?.querySelector('a')
    if (!a) return
    if (newTab) window.open(a.href, '_blank', 'noopener')
    else location.href = a.href
  }
  const buildFind = () => {
    const d = node('dialog', 'find-dlg')
    d.setAttribute('aria-label', 'Threads')
    const form = d.appendChild(node('form', 'find-q'))
    form.method = 'dialog'
    const ns = 'http://www.w3.org/2000/svg'
    const svg = form.appendChild(document.createElementNS(ns, 'svg'))
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v)
    const lens = svg.appendChild(document.createElementNS(ns, 'circle'))
    for (const [k, v] of Object.entries({ cx: '11', cy: '11', r: '6' })) lens.setAttribute(k, v)
    svg.appendChild(document.createElementNS(ns, 'path')).setAttribute('d', 'm15.5 15.5 4 4')
    const field = form.appendChild(node('input'))
    for (const [k, v] of Object.entries({ type: 'search', name: 'q', placeholder: 'Search threads', 'aria-label': 'Search threads', role: 'combobox', 'aria-controls': 'find-list', 'aria-expanded': 'true', 'aria-autocomplete': 'list', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'go' })) field.setAttribute(k, v)
    const close = form.appendChild(node('button', 'find-x'))
    close.type = 'submit'
    close.value = 'close'
    close.append(node('span', 'k', 'Esc'), node('span', 'c', 'Cancel'))
    const none = d.appendChild(node('p', 'find-none'))
    none.hidden = true
    const list = d.appendChild(node('ul', 'find-list'))
    list.id = 'find-list'
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', 'Threads and places')
    const foot = d.appendChild(node('p', 'find-foot'))
    foot.append(node('span', '', '↑↓ Move'), node('span', '', '↵ Open'), node('span', '', '⌘⌫ Archive'), node('span', '', 'esc Close'))
    document.body.appendChild(d)
    const input = d.querySelector('input')
    input.addEventListener('input', () => {
      clearTimeout(timer)
      timer = setTimeout(() => search(input.value), 120)
    })
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); pick(picked + (e.key === 'ArrowDown' ? 1 : -1)) }
      else if (e.key === 'Enter') { e.preventDefault(); go(e.metaKey || e.ctrlKey) }
      else if (e.key === 'Backspace' && (e.metaKey || e.ctrlKey)) {
        // ⌘⌫ archives the thread picked, if it is one that isn't archived.
        const o = options()[picked]
        if (!o?.querySelector('button.find-archive')) return
        e.preventDefault()
        archiveRow(o, o.dataset.thread, o.dataset.name).then((done) => { if (done) pick(picked) })
      }
      else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        const g = GOTO.find((x) => x.k === e.key.toLowerCase())
        if (!g) return
        e.preventDefault()
        if (g.switch) switchAgent()
        else location.href = g.href(d.dataset.base)
      }
    })
    // A click on Switch agent opens the switcher in place of following the link.
    list.addEventListener('click', (e) => {
      const ab = e.target.closest('button.find-archive')
      if (ab) {
        e.preventDefault()
        const row = ab.closest('li')
        archiveRow(row, row.dataset.thread, row.dataset.name).then((done) => { if (done) pick(Math.min(picked, options().length - 1)) })
        d.querySelector('input').focus()
        return
      }
      const li = e.target.closest('li[role=option]')
      if (li && 'switch' in li.dataset) { e.preventDefault(); switchAgent() }
    })
    // A click on the dim around it closes it.
    d.addEventListener('click', (e) => { if (e.target === d) d.close() })
    // Opened with a click, the button it hands focus back to on close shows no focus ring (Escape would otherwise draw one).
    d.addEventListener('close', () => {
      const a = document.activeElement
      if (!d.dataset.pointer || !a || a === document.body) return
      a.blur()
      a.focus({ focusVisible: false })
    })
    return d
  }
  const openFind = (pointer = false) => {
    const base = nestBase()
    if (!base) return false
    if (!dlg) dlg = buildFind()
    if (dlg.open) { dlg.querySelector('input').select(); return true }
    dlg.dataset.base = base
    if (pointer) dlg.dataset.pointer = '1'
    else delete dlg.dataset.pointer
    const input = dlg.querySelector('input')
    input.value = ''
    dlg.querySelector('.find-list').replaceChildren()
    dlg.querySelector('.find-none').hidden = true
    if (navOpen()?.checked) setOpen(false)
    dlg.showModal()
    input.focus()
    search('')
    return true
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('.th-list button.th-archive')
    if (!b) return
    e.preventDefault()
    void archiveRow(b.closest('li'), b.dataset.thread, b.dataset.name)
  })
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[data-find]')
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
    if (openFind(e.detail > 0)) e.preventDefault()
  })
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && !e.isComposing) {
      if (openFind()) e.preventDefault()
    }
  })
  // A link to ?find (the sidebar row without this script, or a bookmark) opens the switcher here.
  const here = new URL(location.href)
  if (here.searchParams.has('find')) {
    here.searchParams.delete('find')
    history.replaceState(history.state, '', here.pathname + (here.searchParams.toString() ? '?' + here.searchParams : '') + here.hash)
    openFind()
  }
})()`
export const NAV_JS_HREF = `/nav.js?v=${crypto.createHash('sha256').update(NAV_JS).digest('hex').slice(0, 10)}`


/** Languid's icons: a 24px grid and the mark's round line (see the Foot and shell design). */
const ICON_NAV = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
/** Two people: a group (Atmosphere groups the agent is in). */
export const ICON_GROUP = ICON_NAV('<circle cx="9" cy="9" r="3"/><circle cx="16.5" cy="10" r="2.3"/><path d="M3.5 19c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5M15 14.6c2.6-.2 4.6 1.2 5.2 4"/>')
/** The asking icon: a question mark that starts as a curl of shell. The alert for anything waiting on its owner. */
export const ICON_NEEDS_YOU = ICON_NAV('<path d="M12.2 9.3c-.7 0-1-.9-.4-1.3.9-.6 2.3-.1 2.4 1.1.1 1.6-1.6 2-3.1 1.6C9.4 10.2 8.6 8.3 9.4 6.6 10.3 4.9 12.5 4.3 14.4 5 16.6 5.8 17.4 8.4 16.3 10.4c-.8 1.4-2.3 1.9-3.4 2.7-.6.5-.8 1.1-.8 1.9"/><circle cx="12.1" cy="18.6" r=".9" fill="currentColor" stroke="none"/>')
/**
 * Inside every copy button: the copy glyph and "Copy", and the check and "Copied", which a button
 * with the class done shows instead. Docs, the landing and chat code blocks all use it.
 */
/** The copy glyph: a sheet in front, and the corner of the one behind it. Copy buttons everywhere draw it. */
const ICON_COPY = ICON_NAV('<rect x="9" y="8" width="11" height="13" rx="2"/><path d="M15 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>')
/** The check a copy button turns into once it has copied. */
const ICON_COPIED = ICON_NAV('<path d="M4.5 12.5l5 5L19.5 7"/>')
export const COPY_INNER =
  `<span class="c-idle">${ICON_COPY}Copy</span>` +
  `<span class="c-done">${ICON_COPIED}Copied</span>`
const NAV_HOME = ICON_NAV('<path d="M4.5 10.5 12 4.5l7.5 6V19a.5.5 0 0 1-.5.5h-4.5v-5h-5v5H5a.5.5 0 0 1-.5-.5z"/>')
const NAV_INBOX = ICON_NAV('<path d="M4.5 13.5 7 5.5h10l2.5 8V18a.5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5z"/><path d="M4.5 13.5H9l1 2h4l1-2h4.5"/>')
const NAV_BELL = ICON_NAV('<path d="M6.5 16v-5a5.5 5.5 0 0 1 11 0v5l1.5 2h-14z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>')
const NAV_DOCS = ICON_NAV('<path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 7 20z"/><path d="M14 3.5v4h4M9.5 12h6M9.5 15.5h4"/>')
/** Send feedback: a megaphone, its grip under it and a sound line at its mouth. */
export const ICON_FEEDBACK = ICON_NAV('<path d="M4.5 10a1 1 0 0 1 1-1h2.5l9.5-4.5v15L8 15H5.5a1 1 0 0 1-1-1z"/><path d="M8 15l1.5 4.5h2.5L11 15.8"/><path d="M20 10.5v3"/>')
/** The address of the feedback page, remembering the page someone came from. */
export const feedbackHref = (from: string) => `/feedback?from=${encodeURIComponent(from.split(/[?#]/)[0])}`
const NAV_GEAR = ICON_NAV('<path d="M4.5 8h9M17.5 8h2M4.5 16h2M10.5 16h9"/><circle cx="15.5" cy="8" r="2"/><circle cx="8.5" cy="16" r="2"/>')
/** The rail's Threads: three lines, the last one short. Its Memory: a page of notes (never the shell). */
const RAIL_THREADS = ICON_NAV('<path d="M5 6h14M5 12h14M5 18h9"/>')
const RAIL_MEMORY = ICON_NAV('<rect x="5" y="4" width="14" height="16" rx="2"/><path d="M9 9h6M9 13h6M9 17h3"/>')
const RAIL_ROUTINES = ICON_NAV('<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>')
/** Training (src/training.ts): a curve settling, over a baseline. */
const RAIL_TRAINING = ICON_NAV('<path d="M4 5c1.5 7 3.5 10 7 10.5S17 14 20 14"/><path d="M4 19.5h16"/>')
/** Tool calls: a wrench. While they run, a quarter arc turning on a faint ring takes its place. */
export const ICON_WRENCH = ICON_NAV('<path d="M14.5 6.5a3.5 3.5 0 0 0 4.6 4.6l-7.6 7.6a1.8 1.8 0 0 1-2.6-2.6l7.6-7.6"/><path d="M14.5 6.5l2-2a3.5 3.5 0 0 1 2.6 6.6"/>').replace('<svg ', '<svg class="wrench" ')
export const ICON_SPIN = '<svg class="spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8" stroke-opacity=".2"/><path d="M12 4a8 8 0 0 1 8 8"/></svg>'
/** The thread details toggle: a window with a column at its right. */
const ICON_PANEL = ICON_NAV('<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M14.5 5v14"/>')
const ICON_CARET = ICON_NAV('<path d="M7 10l5 5 5-5"/>')
/** Leaving the app: an arrow out of a box, after a link that opens in a new tab. Drawn heavier since it sits smaller. */
const ICON_EXTERNAL = ICON_NAV('<path d="M13.5 5.5h5v5M18.5 5.5 11 13"/><path d="M16.5 13.5V18a.5.5 0 0 1-.5.5H6a.5.5 0 0 1-.5-.5V8a.5.5 0 0 1 .5-.5h4.5"/>').replace('<svg ', '<svg class="ext" ')
/** Docs opens in its own tab, so the app stays where it was. */
const NEW_TAB = ' target="_blank" rel="noopener"'
const NAV = `<a href="/docs"${NEW_TAB}>Docs${ICON_EXTERNAL}</a>`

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
const STATE_LABEL: Record<AgentState, string> = { idle: 'Idle', running: 'Running', done: 'Done', waiting: 'Needs you', failed: 'Failed' }
const SPIRAL_D = SNAIL.match(/d="([^"]+)"/)![1]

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
 * Every app page: a plain form's button shows it's working the moment it's pressed (the running
 * spiral and "Adding…", at least as wide as before), and a second press doesn't send it again.
 * Forms a script handles itself (it prevents the default) and forms with data-no-busy are left alone.
 * Coming back with the back button puts the buttons back.
 */
export const FORMS_JS = String.raw`(() => {
  const SPIRAL = ${JSON.stringify(shellGlyph('running').replace(/ role="img" aria-label="[^"]*"/, ' aria-hidden="true"'))}
  const VERBS = { add: 'Adding', save: 'Saving', remove: 'Removing', delete: 'Deleting', unlink: 'Unlinking', link: 'Linking', connect: 'Connecting', disconnect: 'Disconnecting', send: 'Sending', open: 'Opening', create: 'Creating', update: 'Updating', buy: 'Opening checkout', subscribe: 'Opening checkout', pay: 'Opening checkout', cancel: 'Cancelling', invite: 'Inviting', allow: 'Allowing', deny: 'Denying', start: 'Starting', stop: 'Stopping', restore: 'Restoring', rename: 'Renaming', test: 'Testing', check: 'Checking', import: 'Importing', upload: 'Uploading', reply: 'Sending', approve: 'Approving', revoke: 'Revoking', turn: 'Saving', change: 'Saving', set: 'Saving', sign: 'Signing in', continue: 'Continuing', join: 'Joining', make: 'Making', mark: 'Saving', retry: 'Retrying', run: 'Starting', reset: 'Resetting', clear: 'Clearing', archive: 'Archiving' }
  const reset = (form) => {
    delete form.dataset.busy
    for (const b of form.querySelectorAll('button[aria-busy=true]')) {
      if (b.dataset.label !== undefined) b.innerHTML = b.dataset.label
      delete b.dataset.label
      b.removeAttribute('aria-busy')
      b.style.minWidth = ''
    }
  }
  // A copy-and-open link (a[data-copy-open], a plan's device code): the code goes on the clipboard as the provider's page opens.
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[data-copy-open]') : null
    if (a && navigator.clipboard) navigator.clipboard.writeText(a.dataset.copyOpen || '').catch(() => {})
  })
  // A Copy button (button[data-copy-text], a routine's link) puts its text on the clipboard and says so for a moment.
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('button[data-copy-text]') : null
    if (!b || !navigator.clipboard) return
    navigator.clipboard.writeText(b.dataset.copyText || '').then(() => {
      const was = b.textContent
      b.textContent = 'Copied'
      setTimeout(() => { b.textContent = was }, 1500)
    }, () => {})
  })
  // A form that saves as you go (form[data-autosave], an agent's Settings): a select saves when picked, a field or box when you
  // leave it changed, Enter saves too. Its section's [data-saved] says Saving…, Saved or what went wrong. A change made while
  // one is saving goes after it. When the save moves the page (a new handle), it follows.
  const autosave = (form) => {
    if (form.dataset.saving) { form.dataset.again = '1'; return }
    // The nearest section that holds a status: the card's own, else its group's (a group named like its only card).
    let box = form.closest('section')
    while (box && !box.querySelector('[data-saved]')) box = box.parentElement && box.parentElement.closest('section')
    const status = box && box.querySelector('[data-saved]')
    const say = (text, err) => { if (status) { status.textContent = text; status.classList.toggle('err', !!err) } }
    form.dataset.saving = '1'
    say('Saving…')
    const body = new URLSearchParams(new FormData(form))
    fetch(form.getAttribute('action') || location.pathname, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body, credentials: 'same-origin', keepalive: body.toString().length < 60000 })
      .then((r) => r.json().catch(() => ({})).then((j) => {
        if (!r.ok || !j.ok) throw new Error(j.text || 'That didn’t save. Try again.')
        say('Saved')
        if (j.at && j.at !== location.pathname) location.replace(j.at + location.search + location.hash)
      }))
      .catch((x) => say(x && x.message && x.message !== 'Failed to fetch' ? x.message : 'That didn’t save. Try again.', true))
      .finally(() => {
        delete form.dataset.saving
        if (form.dataset.again) { delete form.dataset.again; autosave(form) }
      })
  }
  document.addEventListener('change', (e) => {
    const form = e.target && e.target.form
    if (form instanceof HTMLFormElement && form.hasAttribute('data-autosave') && window.fetch) autosave(form)
  })
  document.addEventListener('submit', (e) => {
    const form = e.target
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-autosave') || !window.fetch) return
    e.preventDefault()
    autosave(form)
  })
  // An index of a page's groups (nav[data-spy], an agent's Settings): the group in view is marked, and a phone's menu names it
  // and closes on a pick. ?tab= (an old link to a tab) starts at that group.
  const spies = document.querySelectorAll('nav[data-spy]')
  if (spies.length && 'IntersectionObserver' in window) {
    const groups = [...document.querySelectorAll('section.grp[id]')]
    const mark = (id) => {
      for (const nav of spies) for (const a of nav.querySelectorAll('a')) a.toggleAttribute('aria-current', a.getAttribute('href') === '#' + id)
      const pick = document.querySelector('[data-spy-pick]')
      const a = pick && pick.querySelector('a[href="#' + id + '"]')
      if (a) {
        pick.querySelector('summary span').textContent = a.textContent
        pick.querySelector('summary').setAttribute('aria-label', 'Settings section: ' + a.textContent)
      }
    }
    const seen = new Set()
    const io = new IntersectionObserver((es) => {
      for (const e of es) e.isIntersecting ? seen.add(e.target.id) : seen.delete(e.target.id)
      const first = groups.find((g) => seen.has(g.id))
      if (first) mark(first.id)
    }, { rootMargin: '-80px 0px -55% 0px' })
    for (const g of groups) io.observe(g)
    document.addEventListener('click', (e) => {
      const a = e.target.closest && e.target.closest('[data-spy-pick] a')
      if (a) a.closest('details').open = false
    })
    const start = document.querySelector('[data-start]')
    if (start && !location.hash) document.getElementById(start.dataset.start)?.scrollIntoView()
  }
  // A switch (form[data-switch], a routine's on/off) flips at once and saves in the background; the page
  // doesn't reload. The reply says what the row shows now; a failure flips it back and says so beside it.
  document.addEventListener('submit', (e) => {
    const form = e.target
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-switch') || !window.fetch) return
    e.preventDefault()
    const btn = form.querySelector('[role=switch]')
    const input = form.querySelector('input[name=action]')
    if (!btn || !input || form.dataset.saving) return
    const row = form.closest('.m-row')
    const was = btn.getAttribute('aria-checked') === 'true'
    const apply = (on, meta) => {
      btn.setAttribute('aria-checked', String(on))
      input.value = on ? 'off' : 'on'
      if (btn.hasAttribute('title')) {
        const what = (on ? 'Turn off ' : 'Turn on ') + (form.dataset.name || '')
        btn.title = what
        btn.setAttribute('aria-label', what)
      }
      const lbl = btn.querySelector('.lbl')
      if (lbl) lbl.textContent = on ? 'On' : 'Off'
      if (row) {
        row.classList.toggle('m-off', !on)
        if (on && meta) row.dataset.on = meta
        const m = row.querySelector('.k-meta')
        if (m) m.textContent = on ? row.dataset.on || '' : 'Off'
      }
    }
    const err = form.parentElement && form.parentElement.querySelector('.m-sw-err')
    if (err) err.remove()
    const body = new URLSearchParams({ action: was ? 'off' : 'on' })
    apply(!was)
    form.dataset.saving = '1'
    btn.setAttribute('aria-busy', 'true')
    // getAttribute: the form's own action field (name=action) hides form.action.
    fetch(form.getAttribute('action') || location.pathname, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body, credentials: 'same-origin' })
      .then((r) => r.json().catch(() => ({})).then((j) => {
        if (!r.ok || typeof j.enabled !== 'boolean') throw new Error(j.error || 'That didn’t save. Try again.')
        apply(j.enabled, j.meta)
      }))
      .catch((x) => {
        apply(was)
        const note = document.createElement('span')
        note.className = 'm-sw-err'
        note.setAttribute('role', 'alert')
        note.textContent = x && x.message && x.message !== 'Failed to fetch' ? x.message : 'That didn’t save. Try again.'
        form.insertAdjacentElement('beforebegin', note)
        setTimeout(() => note.remove(), 6000)
      })
      .finally(() => {
        delete form.dataset.saving
        btn.removeAttribute('aria-busy')
      })
  })
  document.addEventListener('submit', (e) => {
    const form = e.target
    if (!(form instanceof HTMLFormElement) || e.defaultPrevented || form.target === '_blank' || form.hasAttribute('data-no-busy')) return
    if (form.dataset.busy) return e.preventDefault()
    form.dataset.busy = '1'
    const b = e.submitter instanceof HTMLButtonElement ? e.submitter : form.querySelector('button:not([type=button]):not([type=reset])')
    if (b) {
      const label = b.textContent.trim()
      const verb = VERBS[(label.split(/\s+/)[0] || '').toLowerCase()]
      b.style.minWidth = b.offsetWidth + 'px'
      b.setAttribute('aria-busy', 'true')
      // Only buttons with words change; an icon button or a switch keeps its look and just says it's busy.
      if (label && b.getAttribute('role') !== 'switch') {
        b.dataset.label = b.innerHTML
        b.innerHTML = SPIRAL + (verb ? verb + '…' : b.innerHTML)
      }
    }
    // A download or a response that doesn't leave the page: give the button back after a while.
    setTimeout(() => reset(form), 20000)
  })
  // A row's Delete asks first, in the row itself: the question and Cancel, then the real button (KIT_CSS .k-ask).
  document.addEventListener('click', (e) => {
    const ask = e.target.closest?.('[data-ask]')
    const cancel = e.target.closest?.('[data-cancel]')
    const row = (ask || cancel)?.closest('.k-row')
    if (!row) return
    row.classList.toggle('asking', !!ask)
    row.querySelector(ask ? '.k-do.k-ask button:not([data-cancel])' : '[data-ask]')?.focus()
  })
  document.addEventListener('keydown', (e) => {
    const row = e.key === 'Escape' && e.target.closest?.('.k-row.asking')
    if (!row) return
    row.classList.remove('asking')
    row.querySelector('[data-ask]')?.focus()
  })
  addEventListener('pageshow', (e) => { if (e.persisted) for (const f of document.querySelectorAll('form[data-busy]')) reset(f) })
  // A link that finishes elsewhere in a new tab (data-reload-on-return, Link Telegram): this page reloads,
  // without its one-time notice, once the owner comes back to it, so it shows what changed.
  let away = false
  document.addEventListener('click', (e) => { if (e.target.closest?.('[data-reload-on-return]')) away = true })
  document.addEventListener('visibilitychange', () => { if (away && document.visibilityState === 'visible') location.replace(location.pathname) })
  // The browser's time zone: remembered for pages that show times, and the start for a time zone
  // field the server had no saved zone for (an unsaved start moves to the next hour there).
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch { return '' } })()
  if (tz && !/(?:^|;\s*)languid_tz=/.test(document.cookie)) document.cookie = 'languid_tz=' + encodeURIComponent(tz) + '; Path=/; Max-Age=31536000; SameSite=Lax'
  for (const sel of document.querySelectorAll('select[data-zone-guess]')) {
    if (!tz || ![...sel.options].some((o) => o.value === tz)) continue
    sel.value = tz
    const at = sel.form && sel.form.querySelector('input[data-next-hour]')
    if (at) {
      const d = new Date(Date.now() + 3600000)
      d.setMinutes(0, 0, 0)
      const p = (n) => String(n).padStart(2, '0')
      const day = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
      const time = at.type === 'date' && sel.form.querySelector('input[name=time]')
      if (time) {
        at.value = day
        time.value = p(d.getHours()) + ':00'
      } else at.value = day + 'T' + p(d.getHours()) + ':00'
    }
  }
})()`
export const FORMS_JS_HREF = `/forms.js?v=${crypto.createHash('sha256').update(FORMS_JS).digest('hex').slice(0, 10)}`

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
export const SETTINGS_PATHS = ['/settings', '/profile', '/computers', '/discord', '/telegram', '/usage', '/billing', '/whats-new']
export const isSettingsPath = (path: string) => SETTINGS_PATHS.some((p) => path === p || path.startsWith(p + '/'))

/** An agent's pages, the tabs of its page (agentHead), in order; the first is where its name leads. */
export const AGENT_TABS = [
  ['memory', 'Memory'],
  ['routines', 'Routines'],
  ['activity', 'Activity'],
  ['standards', 'Standards'],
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
  /** The owner's Bluesky avatar (a cdn.bsky.app URL), for the account circle. */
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
  /** Show Training (only TRAINING_HANDLES, src/training.ts). */
  training?: boolean
}

/** The first letter or digit of a name, as the rail's circles show it. */
const initialOf = (s: string) => s.match(/[\p{L}\p{N}]/u)?.[0] ?? '?'

/**
 * The rail (Cameron, 2026-12-05, "Rail + Trail"; on every app page since 2026-12-07): a 64px column of icon buttons. The snail at the top
 * (the only one on the screen), New agent while there is none (the agent switcher is in the header since 2026-12-08), then Home,
 * Inbox (a count only while something waits on the owner), Threads (the agent's threads page; ⌘K and the header's search stay the palette), Memory and Routines; at the foot Settings
 * and the account. On a phone it's the sheet the menu button opens, each button with its name beside it.
 */
export function appRail(v: RailView): string {
  const cur = currentOf(v)
  const base = cur ? agentBase(cur.name) : ''
  const waiting = v.inbox ?? 0
  const on = (yes: boolean) => (yes ? ' aria-current="page"' : '')
  const btn = (href: string, icon: string, label: string, current: boolean, extra = '', nav = label.toLowerCase()) =>
    `<a class="rb" href="${esc(href)}" title="${esc(label)}" data-nav="${nav}"${on(current)}${extra}>${icon}<span class="rl">${esc(label)}</span>`
  const tab = cur ? agentTabOf(v.path, cur.name) : undefined
  // The agent is named once, in the header (agentSwitch); the rail has a circle only to make the first one.
  const agent = cur ? '' : `<a class="rail-av new" href="/agents/new" title="New agent">${NAV_PLUS}<span class="rl">New agent</span></a>`
  return (
    `<label for="nav-open" class="nav-close" role="button" tabindex="0" aria-label="Close menu">${NAV_CLOSE}</label>` +
    `<a class="rail-logo" href="/" aria-label="Languid" title="Languid">${LOGO}</a>` +
    agent +
    `<nav class="rail-items" aria-label="App">` +
    btn('/', NAV_HOME, 'Home', v.path === '/') + `</a>` +
    btn('/inbox', NAV_INBOX, 'Inbox', v.path === '/inbox') + (waiting ? `<span class="state count" title="${waiting} waiting on you">${waiting}</span>` : '') + `</a>` +
    (cur
      ? btn(`${base}/threads`, RAIL_THREADS, 'Threads', v.path === base || v.path === `${base}/threads`, ` data-base="${esc(base)}"`) + `</a>` +
        btn(`${base}/memory`, RAIL_MEMORY, 'Memory', tab === 'memory') + `</a>` +
        btn(`${base}/routines`, RAIL_ROUTINES, 'Routines', tab === 'routines') + `</a>`
      : '') +
    (v.training ? btn('/training', RAIL_TRAINING, 'Training', v.path === '/training' || v.path.startsWith('/training/')) + `</a>` : '') +
    (v.groups ?? []).map((g) => btn(g.href, ICON_GROUP, g.label, v.path === g.href, '', 'group') + (g.waiting ? `<span class="state count" title="${g.waiting} waiting on someone">${g.waiting}</span>` : '') + `</a>`).join('') +
    `</nav>` +
    `<div class="rail-foot">` +
    (v.notices ? btn('/notifications', NAV_BELL, 'Notifications', v.path === '/notifications') + `<span class="state count" title="${v.notices} unread">${v.notices}</span></a>` : '') +
    btn('/settings', NAV_GEAR, 'Settings', isSettingsPath(v.path)) + `</a>` +
    accountMenu(v.handle, v.accounts ?? [], { creditUsd: v.creditUsd, avatar: v.avatar, path: v.path }) +
    `</div>` +
    `<script src="${NAV_JS_HREF}"></script>`
  )
}

/** Which agent a page is about: the one whose page it is, else the one the rail's links go to. */
const currentOf = (v: RailView) => v.agents.find((a) => v.path === agentBase(a.name) || v.path.startsWith(`${agentBase(a.name)}/`)) ?? v.agents.find((a) => a.name === v.agent) ?? v.agents[0]

/**
 * The agent switcher, in an agent page's header (Cameron, 2026-12-08: "let's put the switcher in the header, but let's drop the
 * like FV like little avatar image"): the agent's name and a caret, then a slash before the page's own name. It opens the
 * owner's agents, Needs you on one that waits, then New agent. No script: a details element (NAV_JS closes it on a click elsewhere).
 */
export function agentSwitch(v: RailView): string {
  const cur = currentOf(v)
  if (!cur) return ''
  const shown = (a: { name: string; displayName?: string; handle: string; you?: boolean }) => (a.you ? a.handle : agentSelfLabel(a))
  return (
    `<details class="switch agent-switch" id="agent-switch"><summary title="Switch agent" data-nav="switch-agent"><span class="name">${esc(shown(cur))}</span>${ICON_CARET.replace('<svg ', '<svg class="caret" ')}</summary>` +
    `<div class="menu">` +
    v.agents.map((a) => `<a class="acct agent ${a.state ?? 'idle'}" href="${agentBase(a.name)}" title="${esc(a.handle)}"${a === cur ? ' aria-current="true"' : ''}><span class="name">${esc(shown(a))}</span>${a.state === 'waiting' ? '<span class="state">Needs you</span>' : ''}${a === cur ? NAV_CHECK : ''}</a>`).join('') +
    `<hr><a class="act" href="${agentBase(cur.name)}/settings" data-nav="agent-settings">${NAV_GEAR}Settings</a><a class="act" href="/agents/new">${NAV_PLUS}New agent</a></div></details>` +
    `<span class="crumb-sep" aria-hidden="true">/</span>`
  )
}

/** A Settings page in the nav: its address, its label, what follows the label (What's new's dot), and whether it opens in a new tab (Docs). */
type SettingsLink = { href: string; label: string; extra?: string; ext?: boolean }

/** The account Settings pages, in groups. Admin only for admins; What's new with its dot. */
function settingsGroups(o: { admin?: boolean; news?: boolean }): [string, SettingsLink[]][] {
  const l = (href: string, label: string, more: Partial<SettingsLink> = {}): SettingsLink => ({ href, label, ...more })
  return [
    ['Account', [l('/profile', 'About you'), l('/settings/notifications', 'Notifications')]],
    ['Connections', [...(groupsEnabled().on ? [l('/settings/groups', 'Groups')] : []), l('/settings/models', 'Models'), l('/computers', 'Computers'), l('/settings/apps', 'Apps'), l('/settings/api-keys', 'API keys'), l('/analytics', 'Languid Analytics')]],
    ['Money', [l('/usage', 'Usage'), l('/billing', 'Billing')]],
    ['Languid', [l('/whats-new', 'What’s new', { extra: o.news ? '<span class="dot" title="Something new since you last looked"></span>' : '' }), l('/docs', 'Docs', { ext: true }), ...(o.admin ? [l('/admin', 'Admin')] : [])]],
  ]
}

/** The Settings groups as links, the page this is marked; cls is each link's class. */
function settingsLinks(path: string, o: { admin?: boolean; news?: boolean }, cls = ''): string {
  const c = cls ? ` class="${cls}"` : ''
  const link = (k: SettingsLink) =>
    k.ext
      ? `<a${c} href="${k.href}"${NEW_TAB}>${k.label}${ICON_EXTERNAL}</a>`
      : `<a${c} href="${k.href}"${path === k.href || path.startsWith(k.href + '/') ? ' aria-current="page"' : ''}>${k.label}${k.extra ?? ''}</a>`
  return settingsGroups(o).map(([g, links]) => `<h2>${g}</h2>${links.map(link).join('')}`).join('')
}

/** The account Settings sub-nav, in groups; the page this is marked. Finish setup while setup isn't done. A column left of the page on a computer, a row over it on a phone. */
export function settingsNav(path: string, o: { admin?: boolean; news?: boolean; setup?: boolean } = {}): string {
  return `<nav class="set-nav" aria-label="Settings">${o.setup ? `<a class="finish" href="/?setup=show">Finish setup</a>` : ''}${settingsLinks(path, o)}</nav>`
}

/**
 * New agent, on its own page (the switcher's last row): the welcome page's question and cards (accountChoices), so a
 * second agent is made the way the first was. A new account on Languid is picked; out of free agents, it's left out.
 */
export function newAgentPage(v: {
  error?: string
  /** Their own handle, when sign-in can run it as an agent and it doesn't already. */
  selfHandle?: string
  /** Why Languid won't make another account for them, if it won't. */
  refused?: { error: string; message: string }
  linkOffer?: boolean
  name?: string
  handle?: string
  suggestions?: string[]
  domain?: string
  where?: AgentHome
  account?: string
  /** What a new Familiar costs them, when it isn't free. */
  familiarPrice?: string
  /** A status line, like their Familiar plan having just started. */
  notice?: string
}): Page {
  const title = 'New agent · Languid'
  const error = v.error ? `<p class="notice error" role="alert">${esc(v.error)}</p>` : v.notice ? `<p class="notice" role="status">${esc(v.notice)}</p>` : ''
  // At the cap: say so, with no form.
  if (v.refused?.error === 'AgentLimit') return page(200, title, `<h1>New agent</h1><p class="notice">${esc(sentence(v.refused.message).replace(/([^.])$/, '$1.'))}</p>`, { app: true })
  const hosted = !v.refused
  const refusal = v.refused ? `<p class="notice">${esc(v.refused.message)}</p>` : ''
  if (!hosted && !v.selfHandle && !v.linkOffer) return page(200, title, `<h1>New agent</h1>${error}${refusal}`, { app: true })
  // Their own account is the default whenever it's on offer (Cameron, 2026-12-03: push people to their own agent).
  const where: AgentHome =
    v.where === 'existing' && v.linkOffer ? 'existing' : v.where === 'new' && hosted ? 'new' : v.selfHandle ? 'self' : hosted ? 'new' : 'existing'
  const name = (v.name ?? '').trim() || v.suggestions?.[0] || ''
  const one = hosted && !v.selfHandle && !v.linkOffer
  const choices = accountChoices({
    name, handle: v.handle ?? handleFromName(name), where, base: '/agents/new', labelledBy: 'na-ask', hosted,
    ...(v.suggestions ? { suggestions: v.suggestions } : {}), ...(v.domain !== undefined ? { domain: v.domain } : {}), ...(v.account ? { account: v.account } : {}),
    ...(v.selfHandle ? { selfHandle: v.selfHandle } : {}), ...(v.linkOffer ? { linkOffer: true } : {}),
    ...(v.familiarPrice ? { familiarPrice: v.familiarPrice } : {}),
  })
  return page(
    200,
    title,
    `<style>${ACCOUNT_CHOICE_STYLE}.na-form{max-width:32rem}.na-form .wl-accts{margin-top:var(--s-5)}.na-foot{margin:var(--s-5) 0 0}</style>` +
      `<h1 id="na-ask">${one ? 'Name your agent.' : 'Where does your agent live?'}</h1>${error}${refusal}` +
      `<form class="wl-name na-form" id="new-agent" method="post" action="/agents/new">${choices}<p class="na-foot"><button class="k-primary">Make agent</button></p></form>` +
      `<script src="${WELCOME_JS_HREF}" defer></script>`,
    // Make agent may go on to Stripe Checkout (a Familiar) or the account's own host (Your account).
    { app: true, script: true, formAction: "'self' https:" },
  )
}

/** Where the server puts the Settings sub-nav (settingsNav) as it sends a Settings page. */
export const SETTINGS_NAV = '<!--languid:settings-nav-->'
/** Where the server puts an agent page's head (agentHead): the page writes it with its tab after the colon. */
export const AGENT_HEAD = (tab: AgentTab) => `<!--languid:agent-head:${tab}-->`

/** The head of an agent's page: its name in Comfortaa, its handle and computers, and the tab rail over its six pages. */
export function agentHead(agent: string, tab: AgentTab, o: { displayName?: string; handle?: string; computers?: { name: string; online: boolean }[] } = {}): string {
  const base = agentBase(agent)
  const computers = o.computers?.length ? `Works on ${o.computers.map((c) => esc(c.name)).join(', ')}` : ''
  // A name that is the handle isn't said twice.
  const meta = [o.handle && o.handle !== (o.displayName ?? agent) ? esc(o.handle) : '', computers].filter(Boolean).join(' · ')
  return (
    `<div class="agent-head"><h1>${esc(o.displayName ?? agent)}</h1>${meta ? `<p class="meta">${meta}</p>` : ''}</div>` +
    `<nav class="tab-rail" aria-label="Agent pages">` +
    AGENT_TABS.map(([k, label]) => `<a href="${base}/${k}"${k === tab ? ' aria-current="page"' : ''}>${label}</a>`).join('') +
    `</nav>`
  )
}

/** Routines: a clock, as on the agent's Routines page. */
const NAV_SOURCE = ICON_NAV('<path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4M13.5 5.5l-3 13"/>')
const NAV_CHECK = ICON_NAV('<path d="m5.5 12.5 4 4 9-9"/>')
const NAV_PLUS = ICON_NAV('<path d="M12 5.5v13M5.5 12h13"/>')
const NAV_MENU = ICON_NAV('<path d="M4.5 7.5h15M4.5 12h15M4.5 16.5h15"/>')
const NAV_CLOSE = ICON_NAV('<path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5"/>')
const NAV_OUT = ICON_NAV('<path d="M14 4.5H6a.5.5 0 0 0-.5.5v14a.5.5 0 0 0 .5.5h8M10.5 12h9M16.5 8.5 20 12l-3.5 3.5"/>')

/**
 * Who's signed in, at the foot of the rail: a circle with their initial (or avatar) that opens a menu: their credit,
 * Notifications, Send feedback, Docs and Source, then the browser's signed-in accounts (one click switches), adding
 * another, and signing out of the one in use. No script: a details element.
 */
function accountMenu(handle: string, others: { did: string; handle: string; avatar?: string }[], more: { creditUsd?: number; /** The signed-in account's Bluesky avatar. */ avatar?: string; /** The page it's on, for Send feedback. */ path?: string } = {}): string {
  const initial = (h: string) => `<span class="avatar" aria-hidden="true">${esc(initialOf(h).toUpperCase())}</span>`
  const pic = (h: string, avatar?: string) => (avatar ? `<img class="avatar" src="${esc(avatar)}" alt="" width="22" height="22" referrerpolicy="no-referrer">` : initial(h))
  const mine = pic(handle, more.avatar)
  // No credit left: a quiet Add credit to Billing (Cameron, 2026-12-01: no alarm), else the balance.
  const out = more.creditUsd !== undefined && more.creditUsd <= 0
  const balance = more.creditUsd === undefined ? '' : out ? `<a class="act bal-row" href="/billing">Add credit</a>` : `<a class="act bal-row" href="/billing"><span>Credit</span><span class="bal">$${more.creditUsd.toFixed(2)}</span></a>`
  return (
    `<details class="who rail-who"><summary title="${esc(handle)}" aria-label="Account: ${esc(handle)}" data-nav="account">${mine}<span class="rl">${esc(handle)}</span></summary>` +
    `<div class="menu">${balance}${balance ? '<hr>' : ''}` +
    `<a class="act" href="/notifications" data-nav="notifications">${NAV_BELL}Notifications</a>` +
    `<a class="act" href="${esc(feedbackHref(more.path ?? '/'))}" data-nav="feedback" data-feedback aria-haspopup="dialog" aria-expanded="false"${more.path === '/feedback' ? ' aria-current="page"' : ''}>${ICON_FEEDBACK}Send feedback</a>` +
    `<a class="act" href="/docs" data-nav="docs"${NEW_TAB}>${NAV_DOCS}Docs</a>` +
    (SOURCE_URL ? `<a class="act" href="${esc(SOURCE_URL)}" data-nav="source"${NEW_TAB}>${NAV_SOURCE}Source</a>` : '') +
    `<hr><div class="acct current" aria-current="true">${mine}<span class="handle">${esc(handle)}</span>${NAV_CHECK}</div>` +
    others.map((o) => `<form method="post" action="/oauth/web/switch"><input type="hidden" name="did" value="${esc(o.did)}"><button class="acct" title="Switch to ${esc(o.handle)}">${pic(o.handle, o.avatar)}<span class="handle">${esc(o.handle)}</span></button></form>`).join('') +
    `<hr><a class="act" href="/?add">${NAV_PLUS}Add another account</a>` +
    `<form method="post" action="/oauth/web/logout"><button class="act">${NAV_OUT}Sign out</button></form>` +
    `</div></details>`
  )
}

/** What a link to a page shows where it's shared. `image` and `url` are absolute. */
export interface Share {
  title: string
  description: string
  url: string
  image: string
  imageAlt: string
}

/** The description and link-preview tags. Pages without their own card share Languid's. */
function shareMeta(s: Share | undefined): string {
  if (!s) return `<meta name="description" content="${esc(DESCRIPTION)}"><meta property="og:title" content="Languid"><meta property="og:description" content="${esc(DESCRIPTION)}">`
  return (
    `<meta name="description" content="${esc(s.description)}">` +
    `<meta property="og:type" content="article"><meta property="og:site_name" content="Languid">` +
    `<meta property="og:title" content="${esc(s.title)}"><meta property="og:description" content="${esc(s.description)}"><meta property="og:url" content="${esc(s.url)}">` +
    `<meta property="og:image" content="${esc(s.image)}"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${esc(s.imageAlt)}">` +
    `<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(s.title)}"><meta name="twitter:description" content="${esc(s.description)}"><meta name="twitter:image" content="${esc(s.image)}"><meta name="twitter:image:alt" content="${esc(s.imageAlt)}">`
  )
}

export function page(
  status: number,
  title: string,
  main: string,
  opts: { headers?: Record<string, string | string[]>; formAction?: string; path?: string; nav?: string; script?: boolean | 'only' | 'signin'; microphone?: boolean; wide?: boolean; bodyClass?: string; footer?: boolean; app?: boolean; style?: string; settings?: boolean; share?: Share; /** The page's own top bar, in place of the mark and nav (the docs). */ header?: string } = {},
): Page {
  const head =
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">` +
    `<meta name="theme-color" content="#faf9f6" media="(prefers-color-scheme:light)"><meta name="theme-color" content="#131210" media="(prefers-color-scheme:dark)">` +
    `<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">` +
    `<title>${esc(title)}</title>${shareMeta(opts.share)}` +
    `<link rel="icon" href="${FAVICON_HREF}" type="image/svg+xml"><link rel="apple-touch-icon" href="/icon.png"><link rel="manifest" href="/manifest.webmanifest">` +
    `${PRELOAD}${STYLE_LINK}`
  if (opts.app) {
    // The rail's agents and account are the signed-in owner's: the server fills APP_RAIL in as it sends the page.
    const crumb = title.replace(/ · Languid$/, '') || 'Home'
    const isHome = crumb === 'Languid' || crumb === 'Home'
    // The page names itself once: a heading that says what the top bar says is the title on a computer, and the top bar's
    // name is the title on a phone (STYLE, .titled and h1.dup).
    const first = /<h1(\s[^>]*)?>([^]*?)<\/h1>/.exec(main)
    const dup = !!first && !first[1]?.includes('class=') && first[2].replace(/<[^>]*>/g, '').trim().toLowerCase() === crumb.trim().toLowerCase()
    if (dup && first) main = main.slice(0, first.index) + `<h1 class="dup"${first[1] ?? ''}>${first[2]}</h1>` + main.slice(first.index + first[0].length)
    return {
      status,
      headers: { ...headers(opts.formAction, opts.script ?? 'only', opts.microphone), ...opts.headers },
      body:
        head +
        `<body class="app"><input type="checkbox" id="nav-open" class="nav-state" aria-hidden="true">` +
        `<aside class="app-nav rail" aria-label="Languid">${APP_RAIL}</aside>` +
        `<label for="nav-open" class="nav-scrim" aria-hidden="true"></label>` +
        `<div class="app-body"><header class="app-top${dup ? ' titled' : ''}"><label for="nav-open" class="nav-toggle" role="button" tabindex="0" aria-label="Menu" aria-expanded="false">${NAV_MENU}</label>` +
        `<div class="top-crumb">${APP_AGENT}<b class="app-crumb${isHome ? ' is-home' : ''}">${esc(isHome ? 'Home' : crumb)}</b></div>` +
        `<a class="m-inbox" href="/inbox" hidden aria-label="Waiting on you"></a>${opts.nav ? `<nav>${opts.nav}</nav>` : ''}</header>` +
        // An account Settings page sits in the Settings shell: its sub-nav (the server fills SETTINGS_NAV in) and the section.
        `<main>${opts.settings ? `<div class="settings-shell">${SETTINGS_NAV}<div class="set-pane">${main}</div></div>` : main}</main></div><script src="${FORMS_JS_HREF}" defer></script></html>`,
    }
  }
  return {
    status,
    headers: { ...headers(opts.formAction, opts.script, opts.microphone), ...opts.headers },
    body:
      `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">` +
      `<meta name="theme-color" content="#faf9f6" media="(prefers-color-scheme:light)"><meta name="theme-color" content="#131210" media="(prefers-color-scheme:dark)">` +
      `<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">` +
      `<title>${esc(title)}</title>${shareMeta(opts.share)}` +
      `<link rel="icon" href="${FAVICON_HREF}" type="image/svg+xml"><link rel="apple-touch-icon" href="/icon.png"><link rel="manifest" href="/manifest.webmanifest">` +
      `${PRELOAD}${STYLE_LINK}${opts.style ? `<style>${opts.style}</style>` : ''}${opts.wide || opts.bodyClass ? `<body class="${opts.wide ? 'wide' : esc(opts.bodyClass!)}">` : ''}` +
      (opts.header ??
        `<header><a class="mark" href="/">${LOGO}` +
        `<span><b>Languid</b><span class="path">${esc(opts.path ?? '/')}</span></span></a><nav>${opts.nav ?? NAV}</nav></header><hr>`) +
      `<main>${main}</main>${opts.footer === false ? '' : '<footer>Languid · <a href="/">Home</a> · <a href="/docs">Docs</a></footer>'}</html>`,
  }
}

/** A page with the title as its heading: the sign-in steps and errors. */
export function simplePage(status: number, title: string, body: string, extra: Record<string, string | string[]> = {}, opts: { formAction?: string } = {}): Page {
  return page(status, 'Languid', `<h2>${esc(title)}</h2>${body}`, { headers: extra, ...(opts.formAction ? { formAction: opts.formAction } : {}) })
}

let handleExample = '.languid.ai'
/** The sign-in forms' example handle: you + this service's own handle domain (".test" on a dev PDS). */
export function setHandleExample(domain: string) {
  handleExample = domain.startsWith('.') ? domain : `.${domain}`
}

/** The two paths in: signing in with an account, or making one here first. Both end on the agent. */
const SIGN_IN_STEPS = ['Sign in', 'Allow Languid', 'Your agent']
const CREATE_STEPS = ['Create account', 'Sign in', 'Your agent']

/**
 * A stepped card: the steps in a rail (done ones checked, the current one marked), and a pane that is
 * one form, ending in a footer bar with Back and the one filled button (Enter submits it).
 */
export function flowPage(o: { title: string; steps: string[]; current: number; body: string; action: string; submit: string; back?: string; status?: number; formAction?: string; script?: 'signin'; method?: 'get' | 'post'; headers?: Record<string, string> }): Page {
  const rail = o.steps
    .map((name, i) => `<li${i < o.current ? ' class="done"' : ''}${i === o.current ? ' aria-current="step"' : ''}><span class="n" aria-hidden="true">${i < o.current ? ICON_CHECK : i + 1}</span>${esc(name)}</li>`)
    .join('')
  return page(
    o.status ?? 200,
    `${o.title} · Languid`,
    (o.steps.length ? `<div class="flow"><ol class="steps" aria-label="Steps">${rail}</ol>` : '<div class="flow single">') +
      `<form class="pane" method="${o.method ?? 'post'}" action="${esc(o.action)}">${o.body}` +
      `<div class="flow-foot"><a href="${esc(o.back ?? '/')}">Back</a><button>${esc(o.submit)}<kbd aria-hidden="true">↵</kbd></button></div></form></div>` +
      (o.script ? `<script src="${DOCS_JS_HREF}" defer></script>` : ''),
    { formAction: o.formAction, nav: '', path: '', footer: false, ...(o.script ? { script: o.script } : {}), ...(o.headers ? { headers: o.headers } : {}) },
  )
}

/** The handle field inside a stepped card: a label, an @, and the suggestions as you type. */
function flowHandleField(handle: string): string {
  return (
    `<label class="field" for="handle">Handle<span class="affix handle-box"><span aria-hidden="true">@</span>` +
    `<input name="handle" id="handle" placeholder="you.example.com" value="${esc(handle)}" ` +
    `role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="handle-list" ` +
    `autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required>` +
    `<ul class="suggest" id="handle-list" role="listbox" aria-label="Accounts" hidden></ul></span></label>`
  )
}

/**
 * The handle field: an @ before it, and suggestions from /oauth/typeahead as you type (docs.js), each
 * with its avatar, name and handle. A combobox: arrows move through them, Enter or a click signs in as
 * that account, Escape closes them. Without scripts it's a plain field.
 */
function signInForm(handle: string, next?: string): string {
  return (
    `<form class="signin" method="post" action="/oauth/web/start">` +
    (next ? `<input type="hidden" name="next" value="${esc(next)}">` : '') +
    `<div class="handle-box"><span class="at" aria-hidden="true">@</span>` +
    `<input name="handle" id="handle" aria-label="Your handle" placeholder="you.example.com" value="${esc(handle)}" ` +
    `role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="handle-list" ` +
    `autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required>` +
    `<ul class="suggest" id="handle-list" role="listbox" aria-label="Accounts" hidden></ul></div>` +
    `<button>Sign in</button></form>`
  )
}

/**
 * A new account for someone who has none: one quiet button to /signup, which makes it on this
 * service's own server and then signs in. (POST /oauth/web/create makes one at another host; no UI.)
 */
function createAccountForm(): string {
  return `<form class="create" method="get" action="/signup"><button>Create an account</button></form>`
}

/**
 * The landing page. `signIn` is the service's origin when sign-in is on, or why it is off.
 * `error` and `handle` come back from a failed attempt so the form can be fixed and resent.
 */
export function landingPage(
  signIn: { origin: string } | { reason: string } | { elsewhere: string },
  attempt: { error?: string; handle?: string; status?: number; add?: boolean; note?: string; notInvited?: boolean; /** A path on this site to go to once signed in (/plans). */ next?: string } = {},
): Page {
  let form: string
  let formAction: string | undefined
  if ('elsewhere' in signIn) {
    // Reached under another name (a tailnet address, say): sign-in only works on the service's origin.
    form = `<p>Sign in at <a href="${esc(signIn.elsewhere)}/">${esc(new URL(signIn.elsewhere).host)}</a>.</p>`
  } else if ('origin' in signIn) {
    // The form posts here, then the service redirects to the owner's PDS, which can be any HTTPS
    // origin (or http on a loopback dev stack).
    formAction = signIn.origin.startsWith('http:') ? "'self' https: http:" : "'self' https:"
    // One column (Cameron, 2026-12-08: "everything's just kind of weirdly aligned"): field, Sign in, Create an account, one width.
    form =
      `<div class="auth">` +
      (attempt.error ? `<p class="error" role="alert">${esc(sentence(attempt.error))}${attempt.notInvited && !INVITES_FROM ? ' Ask whoever runs this service for an invite.' : ''}</p>` : '') +
      (attempt.note ? `<p class="notice" role="status">${esc(attempt.note)}</p>` : '') +
      signInForm(attempt.handle ?? '', attempt.next) +
      // Open sign-in: anyone with an atproto account comes in, so a new person can make one on the way.
      (process.env.LANGUID_OPEN_SIGNIN === '1' ? createAccountForm() : '') +
      // The password is typed on the account's own sign-in page; accounts on this service's server reset it here.
      `<p class="forgot"><a href="/forgot-password">Forgot password?</a></p></div>`
  } else {
    form = `<p class="muted">Sign-in isn't available on this service: ${esc(signIn.reason)}.</p>`
  }
  if (attempt.add && 'origin' in signIn)
    return flowPage({
      title: 'Add another account',
      steps: SIGN_IN_STEPS,
      current: 0,
      status: attempt.status,
      action: '/oauth/web/start',
      submit: 'Sign in',
      formAction,
      script: 'signin',
      body: `<h1>Add another account</h1>` + (attempt.error ? `<p class="error" role="alert">${esc(sentence(attempt.error))}</p>` : '') + flowHandleField(attempt.handle ?? ''),
    })
  if (attempt.add) return page(attempt.status ?? 200, 'Languid', form, { nav: '', path: '', footer: false })
  const origin = 'origin' in signIn ? signIn.origin : DEFAULT_SERVICE
  const install = installCommand(origin)
  const nav = `<a href="/docs">Docs</a>` + (SOURCE_URL ? `<a href="${esc(SOURCE_URL)}">Source</a>` : '')
  return page(
    attempt.status ?? 200,
    'Languid',
    `<section class="hero" id="sign-in">${LANDING_GARDEN}<p class="lede">Your agent, everywhere.</p>` +
      `<h1>Your agent for the Atmosphere</h1>${form}` +
      // Without open sign-in (a self-hosted install), a new person gets in with an invite link (src/server.ts signupRequest).
      (process.env.LANGUID_OPEN_SIGNIN !== '1' && 'origin' in signIn
        ? `<p class="invite">New here? This Languid is invite-only. ${INVITES_FROM ? `Ask ${bluesky(INVITES_FROM)} for an invite link.` : 'Ask whoever runs it for an invite link.'}</p>`
        : '') +
      `</section>` +
      `<ul class="units" aria-label="What you get">${LANDING_UNITS.map((u, i) => `<li>${LANDING_VIGNETTES[i] ?? ''}${esc(u)}</li>`).join('')}</ul>` +
      `<figure class="scene" aria-hidden="true">${LANDING_SCENE}</figure>` +
      `<section class="points" aria-label="What Languid is">${LANDING_POINTS.map(
        ([icon, title, text]) => `<div class="point">${ICON_NAV(icon)}<h2>${esc(title)}</h2><p>${text}</p></div>`,
      ).join('')}</section>` +
      (install
        ? `<section class="start"><h2>Prefer the terminal?</h2><div class="cmd"><pre><code>${esc(install)}</code></pre><button type="button" class="copy" aria-label="Copy command" hidden>${COPY_INNER}</button></div>` +
          `<p>Optional: install the <code>languid</code> command to chat from a terminal and let your agent work on your computer. Everything else works in the browser.</p></section>`
        : '') +
      `<footer class="foot">${officialService() ? '' : `<p>A self-hosted install at ${esc(new URL(origin).host)}.</p>`}` +
      `<p class="links"><a href="/docs">Docs</a><a href="/llms.txt">llms.txt</a>` +
      (SOURCE_URL ? `<span><a href="${esc(SOURCE_URL)}">Source code</a> · AGPL</span>` : '') +
      `</p></footer><script src="${DOCS_JS_HREF}" defer></script>`,
    { formAction, nav, path: '', footer: false, bodyClass: 'landing', style: LANDING_STYLE + LANDING_GARDEN_STYLE, script: 'signin' },
  )
}

/** Three short units under the hero (Cameron, 2026-12-07). */
const LANDING_UNITS = ['Every conversation is yours.', 'Memory you can program.', 'At home in every app.']

/** What Languid does beyond the three units, one line each (Cameron, 2026-12-07). Icons on the Foot and shell grid. */
const LANDING_POINTS: [icon: string, title: string, text: string][] = [
  [
    '<circle cx="8.5" cy="15.5" r="3.5"/><path d="M11 13l7.5-7.5M15.5 8.5 17.5 10.5"/>',
    'Permissions for every app',
    'Choose Always, Ask or Never for what your agent reads, posts and runs in each app, down to a single kind of data.',
  ],
  [
    '<path d="M12 4.5 19.5 8.5 12 12.5 4.5 8.5z"/><path d="M4.5 12.5 12 16.5l7.5-4M4.5 16 12 20l7.5-4"/>',
    'Your history, ready to train on',
    'Download any conversation as a trajectory to study or fine-tune your own models.',
  ],
  [
    '<path d="M12 4.5c.6 3.6 2.4 5.4 6 6-3.6.6-5.4 2.4-6 6-.6-3.6-2.4-5.4-6-6 3.6-.6 5.4-2.4 6-6z"/><path d="M18 16.5c.2 1.1.8 1.7 1.9 1.9-1.1.2-1.7.8-1.9 1.9-.2-1.1-.8-1.7-1.9-1.9 1.1-.2 1.7-.8 1.9-1.9z"/>',
    'Use the model you like',
    'Start on Inkling 2 Small with Languid credit, or bring your ChatGPT or Grok plan, Anthropic key or OpenRouter account.',
  ],
  [
    '<rect x="4.5" y="5.5" width="15" height="10" rx="1.5"/><path d="M2.5 19h19"/>',
    'Works on your computers',
    'Connect a computer with one command. Your agent runs commands there and can hand coding work to Claude Code.',
  ],
  [
    '<circle cx="12" cy="12" r="7.5"/><path d="M12 8v4l2.5 2.5"/>',
    'Your agent works on a schedule',
    'Routines wake your agent at a time you pick, when something changes or from a link, and tell you when the work is done.',
  ],
  [
    '<path d="M5 7h9M5 12h9M5 17h5"/><path d="m14.5 16.5 2 2 3.5-4"/>',
    'Tasks that finish',
    'Your agent runs long jobs as background tasks that keep going until done and report back to your conversation.',
  ],
  [
    '<path d="M9 7 4 12l5 5M15 7l5 5-5 5"/>',
    'An open API',
    'Everything the web app does, your own code can do through the same API.',
  ],
  [
    '<path d="M4.5 11 12 4.5l7.5 6.5"/><path d="M6.5 9.5v10h11v-10"/>',
    'Host Languid yourself',
    'Languid is open source under the AGPL. Run the whole service on your own hardware.',
  ],
]

/**
 * The landing's drawing, in the vaguepost style: the tailless snail on the ground, a butterfly (a nod
 * to atproto's home, not its logo) away along a dotted trail, and a flower ahead. Pen-weight lines.
 */
const LANDING_SCENE =
  `<svg viewBox="0 0 720 160" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path class="thin" d="M16 152H704M60 152Q57 147 51 144M60 152Q60 146 60 141M60 152Q63 147 69 144M668 152Q665 147 659 144M668 152Q668 146 668 141M668 152Q671 147 677 144"/><g transform="translate(120 65.6) scale(1.6)"><path d="M24.12 32.05 L23.90 32.08 L23.68 32.12 L23.46 32.18 L23.24 32.26 L23.02 32.35 L22.80 32.46 L22.59 32.59 L22.38 32.73 L22.17 32.89 L21.98 33.06 L21.78 33.25 L21.60 33.45 L21.43 33.67 L21.27 33.90 L21.12 34.15 L20.98 34.41 L20.86 34.68 L20.76 34.96 L20.67 35.26 L20.59 35.56 L20.54 35.88 L20.50 36.20 L20.48 36.53 L20.48 36.86 L20.50 37.20 L20.54 37.54 L20.61 37.89 L20.69 38.23 L20.80 38.57 L20.93 38.92 L21.08 39.25 L21.25 39.59 L21.45 39.91 L21.67 40.23 L21.90 40.54 L22.16 40.84 L22.44 41.13 L22.75 41.40 L23.07 41.66 L23.40 41.90 L23.76 42.13 L24.14 42.34 L24.53 42.52 L24.93 42.69 L25.35 42.83 L25.78 42.95 L26.22 43.05 L26.68 43.12 L27.14 43.17 L27.61 43.19 L28.08 43.18 L28.56 43.14 L29.04 43.08 L29.52 42.99 L30.00 42.87 L30.48 42.72 L30.95 42.54 L31.42 42.33 L31.88 42.10 L32.33 41.83 L32.77 41.54 L33.19 41.22 L33.60 40.87 L34.00 40.49 L34.37 40.09 L34.72 39.67 L35.06 39.22 L35.37 38.75 L35.65 38.25 L35.91 37.74 L36.14 37.21 L36.34 36.66 L36.52 36.09 L36.66 35.52 L36.77 34.92 L36.84 34.32 L36.88 33.71 L36.89 33.10 L36.86 32.47 L36.80 31.85 L36.70 31.22 L36.56 30.60 L36.39 29.98 L36.18 29.37 L35.94 28.76 L35.66 28.16 L35.34 27.58 L34.99 27.01 L34.60 26.46 L34.18 25.92 L33.73 25.41 L33.24 24.92 L32.72 24.45 L32.18 24.01 L31.60 23.60 L31.00 23.22 L30.37 22.87 L29.72 22.55 L29.05 22.27 L28.36 22.03 L27.65 21.82 L26.92 21.65 L26.19 21.52 L25.44 21.44 L24.68 21.39 L23.91 21.39 L23.14 21.43 L22.37 21.52 L21.60 21.65 L20.83 21.82 L20.07 22.04 L19.32 22.30 L18.57 22.61 L17.85 22.96 L17.13 23.35 L16.44 23.78 L15.77 24.26 L15.12 24.78 L14.49 25.33 L13.90 25.93 L13.34 26.55 L12.80 27.22 L12.31 27.92 L11.85 28.65 L11.43 29.40 L11.05 30.19 L10.71 31.00 L10.42 31.83 L10.17 32.68 L9.97 33.55 L9.82 34.44 L9.72 35.34 L9.66 36.25 L9.66 37.16 L9.71 38.08 L9.81 39.00 L9.97 39.92 L10.17 40.83 L10.43 41.74 L10.74 42.63 L11.10 43.51 L11.51 44.38 L11.98 45.22 L12.49 46.04 L13.05 46.84 L13.65 47.61 L14.31 48.34 L15.00 49.04 L15.74 49.71 L16.52 50.34 L17.34 50.92 L18.19 51.47 L19.08 51.96 L19.99 52.41 L20.94 52.81 L21.91 53.16 L22.91 53.45 L23.92 53.69 L24.95 53.87 L26.00 54.00"/><path d="M26 54 H44 Q53 54 53 45 C53 39 50 35 49 30"/><path d="M53 45 C53 39 56 35 57 31"/></g><path class="dots" d="M221.2 105.2C250 70 300 118 340 84C372 56 360 34 392 30C412 28 428 38 446 36"/><g transform="rotate(-12 470 34)"><path d="M470 34C466.8 18 454 10 447.6 14.8C442.8 19.6 450.8 30.8 470 34"/><path d="M470 34C454 34 450.8 43.6 455.6 48.4C460.4 53.2 468.4 46.8 470 34"/><path d="M470 34C473.2 18 486 10 492.4 14.8C497.2 19.6 489.2 30.8 470 34"/><path d="M470 34C486 34 489.2 43.6 484.4 48.4C479.6 53.2 471.6 46.8 470 34"/></g><g transform="translate(590 152) scale(1.15) translate(-128 -144)"><path d="M128 144 C128 89 132 34 111 36 C105 37 100 42 97 48"/><path d="M128.5 114 C134 104 144 104 148 108 C142 116 134 116 128.5 114"/><path d="M102.00 55.12 C110.49 49.34 115.35 64.32 105.08 64.63 C113.21 70.91 100.47 80.17 97.00 70.50 C93.53 80.17 80.79 70.91 88.92 64.63 C78.65 64.32 83.51 49.34 92.00 55.12 C89.12 45.26 104.88 45.26 102.00 55.12 Z"/><circle cx="97" cy="62" r="1.8" fill="currentColor" stroke="none"/></g></svg>`

/** The garden behind the hero (src/landing-garden.ts): its ground line stands where the units' hairline was. */
const LANDING_GARDEN = landingGarden(SNAIL)

const LANDING_STYLE = [
  'body.landing{max-width:68rem;padding:1.5rem 1.5rem 2.5rem}',
  'body.landing>hr{display:none}',
  'body.landing header nav{display:flex;gap:var(--s-5);font-size:var(--t-sm)}',
  'body.landing header nav a{color:var(--muted);text-decoration:none}body.landing header nav a:hover{color:var(--fg)}',
  'body.landing a{transition:none}',
  // Centered (Cameron, 2026-12-09: "could we center this stuff"): kicker, heading and the sign-in column on the page's axis.
  '.hero{display:grid;justify-items:center;text-align:center;gap:var(--s-5);margin:clamp(3rem,10vw,7rem) 0 0}',
  '.hero .lede{margin:0 0 calc(var(--s-3) - var(--s-5));font-size:var(--t-lg);color:var(--ink2)}',
  `.hero h1{margin:0;font-family:${DISPLAY};font-weight:var(--w-regular);font-size:clamp(2.5rem,7vw,5.25rem);line-height:1.04;letter-spacing:-.01em;max-width:15ch;text-wrap:balance}`,
  // The sign-in block is one column: the field, Sign in (the one filled pill), Create an account (outline), all one width,
  // --s-2 apart; Forgot password? centered under them. A form's error or note sits at the top of the column.
  '.hero .auth{display:grid;gap:var(--s-2);width:100%;max-width:22rem;margin-top:var(--s-4);text-align:left}',
  '.hero .auth form{margin:0}.hero .auth form.signin{display:grid;gap:var(--s-2)}',
  '.hero .auth form.signin input{height:var(--control);font-size:var(--t-sm)}',
  '.hero .auth button{width:100%;justify-content:center}',
  '.hero form.create button{border-color:var(--line)}.hero form.create button:hover{background:var(--tint)}',
  '.hero .auth :is(.error,.notice){margin:0 0 var(--s-2);justify-self:center}',
  '.hero .forgot{margin:var(--s-2) 0 0;text-align:center;font-size:var(--t-sm)}.hero .forgot a{color:var(--muted);text-decoration:none}.hero .forgot a:hover{color:var(--fg)}',
  '.hero .invite{margin:0;font-size:var(--t-sm);color:var(--muted)}',
  '.units{list-style:none;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--s-6);margin:clamp(2.5rem,6vw,4rem) 0 0;padding:0}',
  `.units li{margin:0;font-family:${DISPLAY};font-weight:var(--w-regular);font-size:var(--d-sm);line-height:1.2;color:var(--fg)}`,
  // Each unit's drawing stands in for the list dash.
  '.units>li{padding-left:0;text-indent:0}.units>li::before{content:none}',
  '.units li{text-align:center}.units li svg{display:block;width:128px;height:128px;margin:0 auto var(--s-3);color:var(--fg)}',
  '@media (max-width:47.99rem){.units{grid-template-columns:1fr;gap:var(--s-6)}.units li svg{width:104px;height:104px}}',
  '.scene{margin:clamp(2rem,6vw,4rem) 0 0;color:var(--fg)}',
  '.scene svg{display:block;width:100%;height:auto}',
  '.scene :is(path,circle){stroke-width:1.5px;vector-effect:non-scaling-stroke}',
  '.scene .thin{stroke-width:1px}.scene .dots{stroke-width:1.75px;stroke-dasharray:0 6}',
  '.points{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--s-7) var(--s-6);margin:var(--s-7) 0 0;padding-top:var(--s-7);border-top:var(--hairline) solid var(--hair)}',
  '.point svg{width:28px;height:28px;color:var(--fg)}',
  `.point h2{margin:var(--s-3) 0 var(--s-2);font-family:${DISPLAY};font-weight:var(--w-regular);font-size:var(--d-sm);line-height:1.2}`,
  '.point p{margin:0;color:var(--ink2);font-size:var(--t-md);max-width:34ch}',
  '.landing :not(pre)>code{font-family:' + MONO + ';font-size:.86em;background:var(--code);padding:.1em .4em;border-radius:6px}',
  '.start{margin:clamp(4rem,10vw,6rem) auto 0;max-width:36rem;text-align:center}.start .cmd pre{text-align:left}',
  `.start h2{margin:0 0 var(--s-4);font-family:${DISPLAY};font-weight:var(--w-regular);font-size:var(--d-md)}`,
  '.start .cmd{margin:0}.start pre{padding:var(--s-3) var(--s-4);font-size:var(--t-sm);white-space:pre;overflow-x:auto}',
  '.start p{margin:var(--s-3) 0 0;color:var(--muted);font-size:var(--t-sm)}',
  '.foot{margin:clamp(4rem,10vw,6rem) 0 0;padding-top:var(--s-5);border-top:var(--hairline) solid var(--hair);display:flex;flex-wrap:wrap;justify-content:space-between;gap:var(--s-3) var(--s-6);font-size:var(--t-sm);color:var(--muted);text-align:left}',
  '.foot p{margin:0}.foot .links{display:flex;flex-wrap:wrap;gap:var(--s-5)}',
  '.foot a{color:var(--muted)}.foot a:hover{color:var(--fg)}',
  // Eight points: four across on a wide screen, two on a tablet, one on a phone, so no row is left half empty.
  '@media (min-width:56rem){.points{grid-template-columns:repeat(4,minmax(0,1fr))}}',
  '@media (max-width:40rem){body.landing{padding:1rem 1rem 2rem}.points{gap:var(--s-6);grid-template-columns:1fr}}',
].join('')

/** What connecting a computer exposes, shown before every command or button that connects one. */
export const riskNotice = () =>
  `<aside class="risk" aria-label="${esc(RISK_TITLE)}"><h3>${esc(RISK_TITLE)}</h3><p>${RISK_LINES.map(esc).join(' ')} <a href="${RISK_DOCS}">More</a></p></aside>`

/** How a terminal signs in to this service: plain `languid login` for the hosted one. */
export const loginCommand = (origin: string) => (origin === DEFAULT_SERVICE ? 'languid login' : `languid login --url ${origin}`)

/** Base for an owner's default first-agent name (`<base>-agent`, `<base>-agent-2` up to 31 chars). */
export function suggestedAgentBase(handle: string): string {
  const label = handle.split('.')[0].toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-')
  return (/^[a-z]/.test(label) ? label : `a${label}`).slice(0, 23).replace(/-+$/, '')
}

export const suggestedAgentName = (handle: string) => `${suggestedAgentBase(handle)}-agent`

/** The page a signed-in owner sees at `/`: what needs them, then each agent with its shell. */
export function accountPage(who: {
  handle: string
  did: string
  /** The owner's agents, most recently active first. */
  agents: string[]
  /** Display names, where an agent has one. */
  displayNames?: Record<string, string>
  /** One line on what just happened, such as an agent deleted from its settings. */
  notice?: string
  /** An error a form sent back here. */
  error?: string
  /** Home's next actions (src/home-page.ts). */
  home: HomeView
  /** The agent Home is about: the one the sidebar shows. */
  homeAgent?: string
  /** Show the setup card even though they hid it (`/?setup=show`). */
  showSetup?: boolean
  /** Why Home's composer didn't start a thread. */
  sendError?: string
  /** A suggestion to fill Home's box with (`/?draft=`). */
  draft?: string
}): Page {
  const nameOf = (a: string) => who.displayNames?.[a] ?? a
  const agent = who.homeAgent && who.agents.includes(who.homeAgent) ? who.homeAgent : who.agents[0]
  return page(
    200,
    'Home · Languid',
    homeMain(who.home, { agent, name: nameOf(agent), notice: who.notice, error: who.error, sendError: who.sendError, showSetup: who.showSetup, ...(who.draft ? { draft: who.draft } : {}) }) +
      `<script src="${DOCS_JS_HREF}" defer></script><script src="${HOME_JS_HREF}" defer></script>`,
    { app: true, script: 'only' },
  )
}

/** Forms that go on to the owner's PDS, which can be any HTTPS origin (or http on a loopback dev stack). */
export const toPds = (origin: string) => (origin.startsWith('http:') ? "'self' https: http:" : "'self' https:")

/** Getting to know you (/about): the answers so far, carried from screen to screen in the form (no script needed). */
export interface AboutState {
  goal?: AboutGoal
  picks: string[]
  text?: string
  tech?: AboutTech
  pace?: AboutPace
  more?: string
}
export const ABOUT_STEPS = ['goal', 'follow', 'tech', 'pace', 'more', 'review'] as const
export type AboutStep = (typeof ABOUT_STEPS)[number]

/** The answers in a form or a query: only known values, picks only from the goal's own question. */
export function aboutStateFrom(q: URLSearchParams): AboutState {
  const goal = q.get('goal')
  const g = goal && Object.hasOwn(ABOUT_GOALS, goal) ? (goal as AboutGoal) : undefined
  const allowed = g ? ABOUT_FOLLOW[g].picks : []
  const picks = [...new Set(q.getAll('pick').filter((x) => allowed.includes(x)))]
  const one = (k: string, n: number) => (q.get(k) ?? '').replace(/\s+/g, ' ').trim().slice(0, n) || undefined
  const tech = q.get('tech')
  const pace = q.get('pace')
  const text = g && ABOUT_FOLLOW[g].text ? one('text', ABOUT_LIMITS.text) : undefined
  const more = (q.get('more') ?? '').trim().slice(0, ABOUT_LIMITS.more) || undefined
  return {
    ...(g ? { goal: g } : {}),
    picks: g && !ABOUT_FOLLOW[g].multi ? picks.slice(0, 1) : picks,
    ...(text ? { text } : {}),
    ...(tech && Object.hasOwn(ABOUT_TECH, tech) ? { tech: tech as AboutTech } : {}),
    ...(pace && Object.hasOwn(ABOUT_PACE, pace) ? { pace: pace as AboutPace } : {}),
    ...(more ? { more } : {}),
  }
}

/** The answers as query or form fields, leaving out `except`. */
export function aboutQuery(st: AboutState, except: string[] = []): [string, string][] {
  const out: [string, string][] = []
  const add = (k: string, v: string | undefined) => v && !except.includes(k) && out.push([k, v])
  add('goal', st.goal)
  if (!except.includes('pick')) for (const p of st.picks) out.push(['pick', p])
  add('text', st.text)
  add('tech', st.tech)
  add('pace', st.pace)
  add('more', st.more)
  return out
}

/** What each goal's follow-up answer is called in About you and on the review screen. */
const FOLLOW_LABEL: Record<AboutGoal, string> = { job: 'Your work', biz: 'Stage', home: 'Help with', learn: 'Learning', look: 'Interested in' }

/**
 * The answers as facts, one per question, in the owner's own terms: a label, the answer (undefined when not given) and the
 * question that changes it. The agent-voice text agents read is ownerProfileMemory; this is what the owner sees.
 */
export function aboutFacts(st: AboutState): { label: string; value?: string; step: AboutStep }[] {
  const picks = st.picks.filter((x) => x !== 'Something else')
  const rows: { label: string; value?: string; step: AboutStep }[] = [{ label: 'Help first with', value: st.goal && ABOUT_GOALS[st.goal][0], step: 'goal' }]
  if (st.goal) {
    // A business's line of text is what it is; every other goal's text adds to its picks.
    const biz = st.goal === 'biz'
    const follow = [...picks, ...(st.text && !biz ? [st.text] : [])].join(', ')
    rows.push({ label: FOLLOW_LABEL[st.goal], value: follow || undefined, step: 'follow' })
    if (biz) rows.push({ label: 'Project', value: st.text, step: 'follow' })
  }
  rows.push(
    { label: 'How technical', value: st.tech && ABOUT_TECH[st.tech][0], step: 'tech' },
    { label: 'When to ask', value: st.pace && ABOUT_PACE[st.pace][0], step: 'pace' },
    { label: 'Anything else', value: st.more, step: 'more' },
  )
  return rows
}

const ABOUT_STYLE = [
  '.ab{flex:1;display:flex;flex-direction:column;justify-content:center;width:100%;max-width:36rem;margin:0 auto;padding:1rem max(1.5rem,env(safe-area-inset-right)) 12vh max(1.5rem,env(safe-area-inset-left))}',
  '@media (max-width:47.99rem){.ab{justify-content:flex-start;padding-top:1.5rem}}',
  `.ab h1{font-family:${DISPLAY};font-weight:400;font-size:clamp(1.7rem,3.6vw,2.2rem);line-height:1.2;margin:0;text-wrap:balance}`,
  '.ab .sub{margin:.6rem 0 0;color:var(--muted)}',
  '.ab form{margin:1.6rem 0 0}',
  // Single-choice screens: a row per answer that sends on tap.
  '.ab .opts{display:grid;gap:.5rem}',
  'body .ab .opts button:not([data-control]):not([data-control]):not([data-control]){display:flex;flex-direction:column;align-items:flex-start;gap:.1rem;width:100%;height:auto;padding:.75rem 1rem;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--fg);text-align:left;font-size:var(--t-md);line-height:1.35;margin:0}',
  'body .ab .opts button:hover{border-color:var(--fg);background:var(--tint)}.ab .opts button.on{border-color:var(--fg)}',
  '.ab .opts button b{font-weight:500}.ab .opts button span{color:var(--muted);font-size:var(--t-sm)}',
  // Chips: checkboxes or radios that look like pills.
  '.ab .chips{display:flex;flex-wrap:wrap;gap:.5rem}',
  '.ab .chips label{position:relative;display:inline-flex;align-items:center;height:2.25rem;padding:0 1rem;border:1px solid var(--line);border-radius:var(--r-pill);font-size:var(--t-sm);cursor:pointer;user-select:none}',
  '.ab .chips label:hover{border-color:var(--fg)}.ab .chips input{position:absolute;opacity:0;pointer-events:none}',
  '.ab .chips label:has(input:checked){background:var(--fg);border-color:var(--fg);color:var(--bg)}.ab .chips label:has(input:focus-visible){outline:1.5px solid var(--fg);outline-offset:2px}',
  '.ab input[type=text],.ab textarea{display:block;width:100%;margin:1rem 0 0;font-size:1rem}.ab textarea{min-height:6rem;padding:.75rem 1rem;resize:vertical}',
  '.ab .row{display:flex;align-items:center;justify-content:space-between;gap:1rem;margin:1.6rem 0 0}',
  '.ab .row a{color:var(--muted);text-decoration:none;font-size:var(--t-sm)}.ab .row a:hover{color:var(--fg)}',
  'body .ab .row button:not([data-control]):not([data-control]){height:2.5rem;padding:0 1.5rem;border-radius:var(--r-pill);background:var(--fg);color:var(--bg);border-color:var(--fg);font-size:var(--t-md)}.ab .row button:hover{opacity:.86}',
  '.ab .facts{margin:1.4rem 0 0;border-top:1px solid var(--line)}.ab .facts>div{display:grid;grid-template-columns:9rem minmax(0,1fr);gap:.2rem 1rem;padding:.7rem 0;border-bottom:1px solid var(--line)}',
  '.ab .facts dt{color:var(--muted);font-size:var(--t-sm)}.ab .facts dd{margin:0;min-width:0;overflow-wrap:anywhere;white-space:pre-wrap}',
  '@media (max-width:30rem){.ab .facts>div{grid-template-columns:1fr}}',
  '.ab .empty{margin:1.4rem 0 0;color:var(--muted)}',
  '.ab .error{margin:1rem 0 0;color:var(--fg)}',
  '.ab .ab-note{font-size:var(--t-sm);margin:1rem 0 0}',
  '.ab .row a.ab-next{color:var(--fg)}',
  '.wl-top .ab-skip{margin:0}body .wl-top .ab-skip button:not([data-control]):not([data-control]){height:auto;padding:.3rem 0;border:0;background:none;color:var(--muted);font-size:.9rem}.wl-top .ab-skip button:hover{color:var(--fg)}',
  '.wl-steps.ab-dots i{width:.4rem;height:.4rem;border-radius:50%}',
].join('')

/**
 * Getting to know you (/about): one question per screen, full page with no sidebar, each screen a plain form (GET for the
 * questions, POST to save or skip), the answers so far carried in hidden fields. `agent` is the owner's agent's name, or
 * "your agent" before they have one. The last screen shows exactly what their agents will know.
 */
export function aboutFlowPage(v: { step: AboutStep; state: AboutState; agent: string; next: string; error?: string }): Page {
  const st = v.state
  let step: AboutStep = v.step
  // Every question is optional: with no goal there's no follow-up to ask.
  if (step === 'follow' && !st.goal) step = 'tech'
  const at = ABOUT_STEPS.indexOf(step)
  const hidden = (fields: [string, string][]) => fields.map(([k, val]) => `<input type="hidden" name="${esc(k)}" value="${esc(val)}">`).join('')
  const nextField: [string, string][] = v.next !== '/' ? [['next', v.next]] : []
  const back = (to: AboutStep) => `/about?${new URLSearchParams([['s', to], ...aboutQuery(st), ...nextField])}`
  const prev = at > 0 ? (ABOUT_STEPS[at - 1] === 'follow' && !st.goal ? 'goal' : ABOUT_STEPS[at - 1]) : undefined
  const backLink = prev ? `<a href="${esc(back(prev))}">Back</a>` : '<span></span>'
  const dots = `<span class="wl-steps ab-dots" aria-label="Question ${at + 1} of ${ABOUT_STEPS.length}">${ABOUT_STEPS.map((_, i) => `<i${i <= at ? ' class="on"' : ''}></i>`).join('')}</span>`
  const top =
    `<header class="wl-top"><a class="mark" href="/">${LOGO}<b>Languid</b></a>${dots}` +
    `<form class="ab-skip" method="post" action="/about"><input type="hidden" name="action" value="skip">${hidden(nextField)}<button>Skip</button></form></header>`
  const err = v.error ? `<p class="error" role="alert">${esc(v.error)}</p>` : ''
  // A tap on an answer sends it; Next goes on without one (every question is optional).
  const opts = (key: string, list: Record<string, readonly [string, string]>, current: string | undefined, to: AboutStep, except: string[], foot = '') =>
    `<form method="get" action="/about">${hidden([['s', to], ...aboutQuery(st, [key, ...except]), ...nextField])}<div class="opts">` +
    Object.entries(list)
      .map(([k, [label, line]]) => `<button name="${key}" value="${k}"${k === current ? ' class="on"' : ''}><b>${esc(label)}</b><span>${esc(line)}</span></button>`)
      .join('') +
    `</div>${foot}<div class="row">${backLink}<a class="ab-next" href="${esc(`/about?${new URLSearchParams([['s', to], ...aboutQuery(st), ...nextField])}`)}">Next</a></div></form>`
  let body: string
  if (step === 'goal') {
    body =
      `<h1>What do you want help with first?</h1>${err}` +
      opts('goal', ABOUT_GOALS, st.goal, 'follow', ['pick', 'text'])
  } else if (step === 'follow') {
    const f = ABOUT_FOLLOW[st.goal!]
    body =
      `<h1>${esc(f.q)}</h1>${f.multi ? '<p class="sub">Pick any that fit.</p>' : ''}${err}` +
      `<form method="get" action="/about">${hidden([['s', 'tech'], ...aboutQuery(st, ['pick', 'text']), ...nextField])}<div class="chips">` +
      f.picks.map((p) => `<label><input type="${f.multi ? 'checkbox' : 'radio'}" name="pick" value="${esc(p)}"${st.picks.includes(p) ? ' checked' : ''}>${esc(p)}</label>`).join('') +
      `</div>` +
      (f.text ? `<input type="text" name="text" aria-label="${esc(f.text)}" placeholder="${esc(f.text)}" maxlength="${ABOUT_LIMITS.text}" value="${esc(st.text ?? '')}" autocomplete="off">` : '') +
      `<div class="row">${backLink}<button>Next</button></div></form>`
  } else if (step === 'tech') {
    body = `<h1>How technical should ${esc(v.agent)} be with you?</h1>${err}` + opts('tech', ABOUT_TECH, st.tech, 'pace', [])
  } else if (step === 'pace') {
    body =
      `<h1>When should ${esc(v.agent)} ask first?</h1>${err}` +
      opts('pace', ABOUT_PACE, st.pace, 'more', [])
  } else if (step === 'more') {
    body =
      `<h1>Anything else ${esc(v.agent)} should know?</h1>${err}` +
      `<form method="get" action="/about">${hidden([['s', 'review'], ...aboutQuery(st, ['more']), ...nextField])}` +
      `<textarea name="more" aria-label="Anything else" placeholder="Your name, your time zone, a project, how you like to work" maxlength="${ABOUT_LIMITS.more}">${esc(st.more ?? '')}</textarea>` +
      `<div class="row">${backLink}<button>Next</button></div></form>`
  } else {
    const facts = aboutFacts(st).filter((f) => f.value)
    body =
      `<h1>Here’s what ${esc(v.agent)} will know.</h1>${err}` +
      (facts.length ? `<dl class="facts">${facts.map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(f.value!)}</dd></div>`).join('')}</dl>` : '<p class="empty">Nothing yet.</p>') +
      `<form method="post" action="/about">${hidden([['action', 'save'], ...aboutQuery(st), ...nextField])}` +
      `<div class="row"><a href="${esc(back('goal'))}">Change answers</a><button>Looks right</button></div></form>`
  }
  const head =
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
    `<title>Getting to know you · Languid</title><meta name="description" content="${esc(DESCRIPTION)}">` +
    `<link rel="icon" href="${FAVICON_HREF}" type="image/svg+xml">${PRELOAD}${STYLE_LINK}<style>${WELCOME_STYLE}${ABOUT_STYLE}</style><body class="welcome">`
  return { status: v.error ? 400 : 200, headers: headers(), body: head + top + `<main class="ab">${body}</main></html>` }
}

/** A handle label from a name: "Basil Bot" → "basil-bot". The welcome page's script does the same. */
export function handleFromName(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return (/^[a-z]/.test(s) || !s ? s : `a-${s}`).slice(0, 31).replace(/-+$/, '')
}
/** Whether a handle label is one an agent can have here (the shape only; whether it's free is the server's call). */
export const handleShapeOk = (h: string) => /^[a-z][a-z0-9-]{2,30}$/.test(h) && !h.endsWith('-') && !h.includes('--')

/**
 * The welcome page's script: a card picks its choice when tapped or typed in, Another name fills in the next free
 * name, the handle follows the name until edited on its own, and a quiet check says whether the handle is free.
 */
export const WELCOME_JS = String.raw`(() => {
  // A copy-and-open link (a[data-copy-open], a plan's device code): the code goes on the clipboard as the provider's page opens.
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[data-copy-open]') : null
    if (a && navigator.clipboard) navigator.clipboard.writeText(a.dataset.copyOpen || '').catch(() => {})
  })
  const form = document.querySelector('form.wl-name')
  if (!form) return
  // A card is its choice: a tap anywhere on it, or typing in its field, picks it.
  for (const card of form.querySelectorAll('.wl-acct')) {
    const radio = card.querySelector('input[name=where][type=radio]')
    if (!radio) continue
    const pick = () => { if (!radio.checked) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })) } }
    card.addEventListener('focusin', (e) => { if (e.target !== radio) pick() })
    card.addEventListener('click', (e) => {
      if (e.target.closest('input,a,label')) return
      pick()
      const f = card.querySelector('.wl-res input')
      if (f) f.focus()
    })
    radio.addEventListener('change', () => { const f = radio.value === 'existing' && card.querySelector('#agent-account'); if (f) f.focus() })
  }
  const name = form.querySelector('#agent-name'), handle = form.querySelector('#agent-handle'), status = form.querySelector('.wl-handle-status')
  if (!name || !handle) return
  let manual = handle.value !== '' && handle.value !== slug(name.value)
  function slug(v) {
    let s = v.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    if (s && !/^[a-z]/.test(s)) s = 'a-' + s
    return s.slice(0, 31).replace(/-+$/, '')
  }
  const say = (text, state) => { status.textContent = text; status.dataset.state = state || '' }
  let timer = 0, asked = ''
  function check() {
    const h = handle.value
    clearTimeout(timer)
    if (!h) return say('', '')
    if (!/^[a-z][a-z0-9-]{2,30}$/.test(h) || h.endsWith('-') || h.includes('--')) return say('Use at least 3 lowercase letters, numbers and single dashes, starting with a letter.', 'bad')
    say('Checking…', 'wait')
    timer = setTimeout(async () => {
      asked = h
      try {
        const r = await fetch('/agents/available?handle=' + encodeURIComponent(h), { credentials: 'same-origin' })
        const j = await r.json()
        if (asked !== handle.value) return
        if (j.available) say('Available', 'ok')
        else say(j.suggestion ? 'Taken. Try ' + j.suggestion + '.' : 'Taken.', 'bad')
      } catch { if (asked === handle.value) say('', '') }
    }, 300)
  }
  function syncName() {
    if (!manual) { handle.value = slug(name.value.trim()); fit(); check() }
  }
  // The handle input is as wide as its text, so the domain sits right after it (CSS field-sizing where it's supported).
  const pen = document.createElement('canvas').getContext('2d')
  function fit() {
    if (window.CSS && CSS.supports('field-sizing', 'content')) return
    const cs = getComputedStyle(handle)
    pen.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily
    handle.style.width = Math.ceil(pen.measureText(handle.value || handle.placeholder).width) + 2 + 'px'
  }
  if (document.fonts) document.fonts.ready.then(fit)
  name.addEventListener('input', syncName)
  handle.addEventListener('input', () => {
    const v = handle.value.toLowerCase().replace(/[^a-z0-9-]/g, '-')
    if (v !== handle.value) handle.value = v
    manual = handle.value !== '' && handle.value !== slug(name.value)
    if (!handle.value) { manual = false; handle.value = slug(name.value) }
    fit(); check()
  })
  // Another name: the next free suggestion, round and round.
  const shuffle = form.querySelector('.wl-shuffle[data-names]')
  if (shuffle) {
    const names = shuffle.dataset.names.split(',').filter(Boolean)
    shuffle.addEventListener('click', (e) => {
      if (!names.length) return
      e.preventDefault()
      const at = names.indexOf(name.value.trim())
      name.value = names[(at + 1) % names.length]
      manual = false
      syncName()
    })
  }
  fit()
  if (handle.value) check()
})()`
export const WELCOME_JS_HREF = `/welcome.js?v=${crypto.createHash('sha256').update(WELCOME_JS).digest('hex').slice(0, 10)}`

/**
 * First messages for a new owner's first agent, sent for them so the chat opens with the reply already
 * arriving. The welcome page sends `hello` (no job to pick since 2026-11-30, no First message step since 2026-12-03);
 * the others still work from older `/?job=` links.
 */
export const FIRST_JOBS = {
  day: {
    title: 'Start my day',
    line: "A short note each morning with what's ahead.",
    icon: '<path d="M3.5 17.5h17M7.5 17.5a4.5 4.5 0 0 1 9 0"/><path d="M12 6v2.5M5.8 10.3l1.7 1.7M18.2 10.3l-1.7 1.7M6.5 20.5h11"/>',
    prompt: "Send me a short note every morning with what's on my plate and anything I asked you to remember. Ask me when I usually start my day and what a normal day looks like, then set it up.",
  },
  plan: {
    title: 'Plan my week',
    line: 'Lay out the week, then plan the next one together each Sunday.',
    icon: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4M7.5 13.5h3M7.5 16.5h6"/>',
    prompt: "Help me plan my week. Ask me what's coming up, lay out a simple plan, then check in every Sunday evening to plan the next one.",
  },
  remind: {
    title: 'Remind me',
    line: 'Say it once and get a nudge at the right time.',
    icon: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    prompt: 'Help me remember things. Ask me what I need to remember and when, then message me at the right time.',
  },
  habit: {
    title: 'Build a habit',
    line: 'Daily check-ins and a short weekly summary.',
    icon: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.2l2.4 2.4 4.6-4.9"/>',
    prompt: 'Help me keep up a habit. Ask me what it is and when to check in, then check in with me each day and send me a short summary every week.',
  },
  learn: {
    title: 'Learn something',
    line: 'Short lessons that build on what you already know.',
    icon: '<path d="M3.5 6.5c3-1.5 5.5-1.5 8.5.5v12c-3-2-5.5-2-8.5-.5zM20.5 6.5c-3-1.5-5.5-1.5-8.5.5v12c3-2 5.5-2 8.5-.5z"/>',
    prompt: "Teach me something new, a little at a time. Ask me what I'm curious about and what I already know, start the first lesson, then send me a short review every few days.",
  },
  computer: {
    title: 'Work on my computer',
    line: "Sort files, free up space, fix what's broken.",
    icon: '<rect x="3.5" y="4.5" width="17" height="11.5" rx="2"/><path d="M9 20h6M12 16v4"/>',
    prompt: "Help me with my computer. Walk me through connecting it, then ask what needs doing, like tidying files, freeing up space or fixing something that's broken.",
  },
  // For developers. The agent can't see their files until a computer is connected, so the prompt says so.
  code: {
    title: 'Work on my repo',
    line: 'Connect your computer, then read, change and test code together.',
    icon: '<path d="M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5M13.5 5l-3 14"/>',
    prompt: "Help me work on a code repository. You can't see my files until I connect my computer, so first give me the exact steps to connect it. Then ask which repo and what I'd like done. If I'd rather not connect yet, I can paste code here and we start with that.",
  },
  // Web research: needs only web search and fetch, so it works before any computer is connected.
  research: {
    title: 'Compare options for me',
    line: 'Search the web, compare the top few and pick one.',
    icon: '<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4 4"/>',
    prompt: "Help me choose between options, like libraries, tools, services or hosting. Ask me what I'm deciding and what matters to me, then search the web, compare the top three in a short table and tell me which you'd pick and why, with links.",
  },
  // A routine that reads public pages each morning: no computer needed.
  watch: {
    title: 'Watch a project for me',
    line: 'A short note each morning on what changed.',
    icon: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.5"/>',
    prompt: "Keep an eye on a project for me. Ask me which project, like a GitHub repo, a changelog or a status page, then set up a routine for each morning: read it and send me a short note on new releases, issues or changes worth knowing about. Read it once now so I can see what the note will look like. Tell me the first morning run asks me once in my Inbox, where Always allow lets every later run read that site without asking.",
  },
  // For someone just looking around: no schedule to set up, just a first conversation.
  hello: {
    title: 'Just say hello',
    line: 'Meet your agent and see what they can do.',
    icon: '<path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-8l-4.5 3.5v-3.5H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5z"/>',
    prompt: "Hi! In two or three sentences, tell me who you are and what you can do for me right now with what's connected. Then look at what you can see about me, like my profile and recent posts, and suggest three specific things we could do today. Ask me which one to start with, or what's on my mind instead.",
  },
} as const
export type FirstJob = keyof typeof FIRST_JOBS | 'other'

/** The longest "something else" a new owner can type as their first job. */
export const FIRST_TASK_MAX = 500

/** What the agent's first message says for a job (and, for "something else", what they typed). */
export function firstJobPrompt(job: FirstJob, task?: string): string | undefined {
  if (job === 'other') return task?.trim() ? task.trim().slice(0, FIRST_TASK_MAX) : undefined
  return FIRST_JOBS[job]?.prompt
}
/**
 * What a first message's text means: empty is a hello, a job's title is that job, and anything else is sent as typed.
 */
export function firstJobFromText(text: string | null | undefined): { job: FirstJob; task?: string } {
  const typed = (text ?? '').replace(/[ \t]+/g, ' ').trim().slice(0, FIRST_TASK_MAX)
  if (!typed) return { job: 'hello' }
  const said = typed.toLowerCase().replace(/[.!]+$/, '')
  const named = (Object.keys(FIRST_JOBS) as (keyof typeof FIRST_JOBS)[]).find((k) => FIRST_JOBS[k].title.toLowerCase() === said)
  return named ? { job: named } : { job: 'other', task: typed }
}

export const isFirstJob = (v: unknown): v is FirstJob => v === 'other' || (typeof v === 'string' && Object.hasOwn(FIRST_JOBS, v))

/**
 * Where an agent lives, as one card per account it can live on, each showing the agent it makes (name and handle):
 * the welcome page's one step and New agent share it (`accountChoices`, `/welcome.js`).
 */
const ACCOUNT_CHOICE_STYLE = [
  '.wl-accts{display:flex;flex-direction:column;gap:.75rem;margin:1.75rem 0 0}',
  '.wl-acct{display:flex;flex-direction:column;gap:.6rem;padding:1rem 1.1rem;border:1px solid var(--hair);border-radius:var(--r-block);cursor:pointer;transition:border-color var(--fast)}',
  '.wl-acct:hover{border-color:var(--line)}.wl-acct:has(input[name=where]:checked){border-color:var(--fg)}',
  '.wl-acct:has(input[name=where]:focus-visible){outline:1.5px solid var(--fg);outline-offset:2px}',
  '.wl-pick{display:flex;align-items:flex-start;gap:.6rem;min-height:1.375rem;line-height:1.375rem;cursor:pointer}',
  '.wl-pick input{position:absolute;opacity:0;pointer-events:none}',
  '.wl-pick .ring{flex:none;width:1rem;height:1rem;margin-top:.1875rem;border:1.5px solid var(--faint);border-radius:50%}',
  '.wl-pick input:checked+.ring{border-color:var(--fg);box-shadow:inset 0 0 0 3px var(--bg);background:var(--fg)}',
  '.wl-pick b{font-weight:500}.wl-pick .k-tag{margin-left:auto}',
  '.k-tag{display:inline-flex;align-items:center;height:1.375rem;padding:0 var(--s-2);border:var(--hairline) solid var(--line);border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--muted);white-space:nowrap;letter-spacing:0}',
  // The agent each choice makes: its name over its handle, set in from the ring.
  '.wl-res{display:flex;flex-direction:column;gap:.15rem;min-width:0;padding-left:1.6rem}',
  '.wl-who{display:flex;align-items:baseline;justify-content:space-between;gap:1rem;min-height:1.75rem;font-size:var(--t-lg);line-height:1.5}',
  `.wl-hd{display:flex;align-items:baseline;flex-wrap:wrap;margin:0;font-family:${MONO};font-size:var(--t-sm);line-height:1.5;color:var(--muted);overflow-wrap:anywhere}`,
  // Fields that look like the text they make: a dashed underline on hover, solid while typing.
  'body .wl-accts .wl-res input{font:inherit;color:var(--fg);background:none;border:0;border-bottom:1px dashed transparent;border-radius:0;height:auto;line-height:inherit;padding:0;margin:0;box-shadow:none}',
  'body .wl-accts .wl-res input:hover{border-bottom-color:var(--line)}body .wl-accts .wl-res input:focus{outline:none;border-bottom:1px solid var(--fg)}body .wl-accts .wl-res input::placeholder{color:var(--faint);opacity:1}',
  'body .wl-accts .wl-acct:has(input[name=where]:checked) .wl-res input:not(:focus){border-bottom-color:var(--line)}',
  'body .wl-accts .wl-who input{flex:1;min-width:0;width:100%}',
  'body .wl-accts .wl-hd input{min-width:4ch;max-width:100%;flex:none;field-sizing:content}body .wl-accts .wl-hd input.wide{flex:1;width:100%}',
  '.wl-shuffle{flex:none;color:var(--muted);font-size:var(--t-sm);text-decoration:none;white-space:nowrap}.wl-shuffle:hover,.wl-shuffle:focus-visible{color:var(--fg)}',
  '.wl-handle-status{margin:.2rem 0 0;font-size:.82rem;color:var(--faint)}.wl-handle-status:empty{display:none}.wl-handle-status[data-state=ok]{color:var(--ink2)}.wl-handle-status[data-state=bad]{color:var(--red)}',
  // A lone choice isn't a choice: no card, and the name is big.
  '.wl-accts.one .wl-acct{padding:0;border:0;cursor:auto}.wl-accts.one .wl-res{padding:0}',
  `.wl-accts.one .wl-who{font-family:${DISPLAY};font-size:2rem;line-height:1.4}.wl-accts.one .wl-hd{font-size:var(--t-md)}.wl-accts.one .wl-shuffle{font-family:${SANS}}`,
  'body .wl-accts.one .wl-who input{border-bottom:1.5px solid var(--fg)}body .wl-accts.one .wl-who input:focus{border-bottom-style:dashed}',
].join('')

const WELCOME_STYLE = [
  'body.welcome{max-width:none;margin:0;padding:0;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column}',
  '.wl-top{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:1.4rem max(1.5rem,env(safe-area-inset-right)) 1rem max(1.5rem,env(safe-area-inset-left))}',
  `.wl-top .mark b{font-family:${DISPLAY};font-weight:400;font-size:1.15rem}`,
  '.wl-steps{display:flex;gap:.4rem}.wl-steps i{width:1.6rem;height:2px;border-radius:2px;background:var(--line)}.wl-steps i.on{background:var(--fg)}',
  '.wl-top form{margin:0}.wl-top button{border:0;padding:.3rem 0;color:var(--muted);font-size:.9rem;background:none}.wl-top button:hover{color:var(--fg);background:none}',
  '.wl{flex:1;display:flex;flex-direction:column;justify-content:center;width:100%;max-width:58rem;margin:0 auto;padding:1rem max(1.5rem,env(safe-area-inset-right)) 8vh max(1.5rem,env(safe-area-inset-left))}',
  `.wl h1{font-family:${DISPLAY};font-weight:400;font-size:clamp(1.8rem,3.6vw,2.5rem);line-height:1.15;letter-spacing:0;margin:0;text-wrap:balance}`,
  '.wl .error{margin:1rem 0 0;color:var(--red)}',
  '.wl .notice{margin:1rem 0 0;color:var(--muted)}',
  // One framed panel: the steps on the left, the question on the right, Start at its foot.
  '.wl-panel{display:grid;grid-template-columns:13rem minmax(0,1fr);border:1px solid var(--line);border-radius:var(--r-panel);min-height:30rem}',
  '.wl-rail{list-style:none;margin:0;padding:1.75rem 1.25rem;display:flex;flex-direction:column;gap:.35rem;border-right:1px solid var(--hair)}',
  '.wl-rail li{display:flex;align-items:center;gap:.65rem;padding:.5rem .6rem;border-radius:10px;color:var(--muted);font-size:.95rem}.wl-rail li::before{content:none}',
  '.wl-rail .dot{flex:none;display:grid;place-items:center;width:1.25rem;height:1.25rem;border:1.5px solid var(--line);border-radius:50%}.wl-rail .dot svg{width:.8rem;height:.8rem}',
  '.wl-rail .done .dot{background:var(--fg);border-color:var(--fg);color:var(--bg)}.wl-rail .now{background:var(--tint);color:var(--fg)}.wl-rail .now .dot{border-color:var(--fg)}',
  '.wl-body{display:flex;flex-direction:column;min-width:0}',
  '.wl-q{flex:1;display:flex;flex-direction:column;justify-content:center;width:100%;max-width:30rem;margin:0 auto;padding:2.5rem 1.5rem 1.5rem}',
  '.wl-foot{display:flex;align-items:center;justify-content:flex-end;gap:1rem;padding:1rem 1.5rem;border-top:1px solid var(--hair)}',
  'body .wl-foot button:not([data-control]):not([data-control]){display:inline-flex;align-items:center;gap:.5rem;height:2.5rem;padding:0 1.25rem;border-radius:var(--r-pill);background:var(--fg);color:var(--bg);border-color:var(--fg);font-size:var(--t-md)}.wl-foot button:hover{opacity:.86}',
  '.wl-foot button kbd{font:inherit;font-size:.85em;opacity:.7}',
  // The credit step's two choices as links: Buy credit filled, Connect a model an outline, at Start's size.
  '.wl-foot .wl-btn{display:inline-flex;align-items:center;justify-content:center;height:2.5rem;padding:0 1.25rem;border:1px solid var(--muted);border-radius:var(--r-pill);color:var(--fg);font-size:var(--t-md);text-decoration:none}.wl-foot .wl-btn:hover{border-color:var(--fg)}',
  '.wl-foot .wl-btn.go{background:var(--fg);border-color:var(--fg);color:var(--bg)}.wl-foot .wl-btn.go:hover{color:var(--bg);opacity:.86}',
  // The credit step's connections: one button per provider, its mark beside its name, two to a row.
  '.wl-provs{list-style:none;margin:1.75rem 0 0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.6rem}.wl-provs>li{margin:0;padding:0;text-indent:0}.wl-provs li::before{content:none}.wl-provs form{margin:0}',
  'body .wl-provs .wl-prov{display:flex;align-items:center;gap:.75rem;width:100%;height:auto;min-height:3.75rem;margin:0;padding:.7rem 1rem;border:1px solid var(--hair);border-radius:var(--r-block);background:none;color:var(--fg);font:inherit;font-size:var(--t-md);text-align:left;text-decoration:none;cursor:pointer;transition:border-color var(--fast)}',
  'body .wl-provs .wl-prov:hover{border-color:var(--fg);background:none;color:var(--fg)}body .wl-provs .wl-prov:focus-visible{outline:1.5px solid var(--fg);outline-offset:2px}',
  '.wl-provs>li.wide{grid-column:1/-1;position:relative}.wl-provs>li.wide>.wl-prov{padding-right:3.25rem}',
  // The Languid tile's info bubble: an (i) at its right edge, the note below it on hover or tap.
  '.wl-info{position:absolute;top:0;right:0;bottom:0;display:flex;align-items:center;padding:0 .9rem}.wl-info>summary{list-style:none;display:grid;place-items:center;width:1.75rem;height:1.75rem;border-radius:50%;color:var(--muted);cursor:pointer}.wl-info>summary::-webkit-details-marker{display:none}',
  '.wl-info>summary:hover,.wl-info[open]>summary{color:var(--fg)}.wl-info>summary:focus-visible{outline:1.5px solid var(--fg);outline-offset:1px}.wl-info svg{width:1.1rem;height:1.1rem}',
  '.wl-info>p{position:absolute;z-index:2;top:calc(100% + .4rem);right:0;width:min(18rem,calc(100vw - 3rem));margin:0;padding:.7rem .9rem;border:1px solid var(--line);border-radius:var(--r-block);background:var(--bg);color:var(--fg);font-size:var(--t-sm);line-height:1.45;box-shadow:0 6px 20px rgb(0 0 0/.12)}',
  '.wl-info:not([open])>p{display:none}@media (hover:hover){.wl-info:hover>p{display:block}}',
  // A connection in progress: its mark beside the title, then a code, a key field or nothing.
  '.wl-conn{display:flex;align-items:center;gap:.9rem}.wl-conn svg{flex:none;width:2rem;height:2rem}',
  `.wl-code{margin:1.75rem 0 0}.wl-code dt{color:var(--muted);font-size:var(--t-sm)}.wl-code dd{margin:.3rem 0 0}.wl-code code{font-family:${MONO};font-size:2rem;letter-spacing:.08em;user-select:all;background:none;padding:0;border:0}`,
  '.wl-wait{margin:1rem 0 0;color:var(--muted);font-size:var(--t-sm)}.wl-wait::after{content:"…"}',
  '.wl-key{display:grid;gap:.5rem;margin:1.75rem 0 0}.wl-key label{font-size:var(--t-sm);color:var(--muted)}body .wl-key input:not([data-control]){width:100%;height:2.75rem;padding:0 1rem;font-size:var(--t-md)}.wl-key a{justify-self:start;font-size:var(--t-sm);color:var(--muted)}.wl-key a:hover{color:var(--fg)}',
  'body .wl-foot form{margin:0}body .wl-foot form button.wl-btn:not([data-control]){background:none;color:var(--fg);border:1px solid var(--muted)}body .wl-foot form button.wl-btn:hover{border-color:var(--fg);opacity:1}',
  '.wl-prov svg{flex:none;width:1.4rem;height:1.4rem}.wl-prov span{display:flex;flex-direction:column;min-width:0}.wl-prov b{font-weight:500;line-height:1.3}.wl-prov small{color:var(--muted);font-size:var(--t-sm);line-height:1.3}',
  ACCOUNT_CHOICE_STYLE,
  // Phones: no panel and no rail, just the question.
  '@media (max-width:47.99rem){.wl{justify-content:flex-start;padding-top:.5rem}.wl-panel{display:block;border:0;min-height:0}.wl-rail{display:none}.wl-q{padding:0;max-width:none}.wl-foot{padding:1.5rem 0 0;border:0}.wl-foot button{width:100%;justify-content:center}.wl-foot:has(.wl-btn){flex-direction:column-reverse;align-items:stretch;gap:.75rem}.wl-provs{grid-template-columns:minmax(0,1fr)}.wl-acct{padding:.9rem 1rem}.wl-accts.one .wl-who{font-size:1.8rem}}',
  // While the agent is made (a few seconds): the snail, winding, and its name.
  '.wl-wake{align-items:center;text-align:center}.wl-wake h1{font-size:clamp(1.8rem,4vw,2.4rem);margin-top:1.75rem;overflow-wrap:anywhere}',
  '.wl-snail{width:5.5rem;height:auto;color:var(--fg)}.wl-snail path{vector-effect:non-scaling-stroke;stroke-width:2.5px}',
  '.wl-snail .spiral{stroke-dasharray:100;animation:wind 1.6s ease-in-out infinite alternate}@keyframes wind{from{stroke-dashoffset:64}to{stroke-dashoffset:0}}',
  '@media (prefers-reduced-motion:reduce){.wl-snail .spiral{animation:none}}',
].join('')

/** Where a new owner's first agent lives: a new account Languid hosts, an account they already have, or their own. */
export type AgentHome = 'new' | 'existing' | 'self'
export const isAgentHome = (v: unknown): v is AgentHome => v === 'new' || v === 'existing' || v === 'self'

const ICON_INFO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><circle cx="12" cy="7.75" r=".9" fill="currentColor" stroke="none"/></svg>'
const ICON_TICK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 12.5 4 4 9-9"/></svg>'

/**
 * What an owner with no agents sees at `/`: one step in a framed panel, with no sidebar (Cameron, 2026-12-01, after
 * Colibri's onboarding). The question is which account the agent lives on, and each choice shows the agent it makes: a new
 * account on Languid (picked, with a free name filled in), their own account (shown as "You"), or another account they
 * own. Start makes the agent, sends a hello for them and opens the chat with the agent's answer arriving (Cameron,
 * 2026-12-03: no First message step). It's a plain form, so Enter gets a new owner to a chat with no script.
 */
export function welcomePage(v: {
  /** The name they typed (or tapped), if any; else the first suggestion. */
  name: string
  /** The handle label, from the name unless they edited it. */
  handle?: string
  /** Free names to shuffle through. */
  suggestions?: string[]
  /** The handle domain, such as `.languid.ai`. */
  domain?: string
  /** Where the agent's account lives, and for `existing` the account's handle. */
  where?: AgentHome
  account?: string
  /** The first message sent for them: a hello unless an older link named a job. */
  job?: FirstJob
  /** An older "Something else" link's text, sent as the first message. */
  task?: string
  error?: string
  /** A status line, like the last agent having just been deleted. */
  notice?: string
  /** Their own handle, offered as the agent itself (Your account), when sign-in can do that. */
  selfHandle?: string
  /** Whether an account they already have can be their agent (needs sign-in with Spaces). */
  linkOffer?: boolean
  /** What a new Familiar costs them, when it isn't free. */
  familiarPrice?: string
  /** Nothing pays for their agent's runs yet (open sign-in, no credit, no model connection): this step comes first. */
  creditStep?: boolean
  /** The Credit step offers OpenRouter's sign-in (the service has a public URL for it to return to). */
  openrouter?: boolean
  /** A connection the Credit step is making, shown in the card. */
  connecting?: CreditConnecting
}): Page {
  if (v.creditStep) return creditStepPage(v.error, { openrouter: v.openrouter, connecting: v.connecting })
  const job: FirstJob = v.job && (v.job !== 'other' || v.task?.trim()) ? v.job : 'hello'
  // Their own account is the default whenever it's on offer (Cameron, 2026-12-03: push people to their own agent).
  const where: AgentHome = v.where === 'existing' && v.linkOffer ? 'existing' : v.where === 'new' ? 'new' : v.selfHandle ? 'self' : 'new'
  const top =
    `<header class="wl-top"><a class="mark" href="/">${LOGO}<b>Languid</b></a>` +
    `<form method="post" action="/oauth/web/logout"><button>Sign out</button></form></header>`
  const error = (v.notice ? `<p class="notice" role="status">${esc(v.notice)}</p>` : '') + (v.error ? `<p class="error" role="alert">${esc(v.error)}</p>` : '')
  const display = v.name.trim() || v.suggestions?.[0] || ''
  const handle = v.handle ?? handleFromName(display)
  const account = (v.account ?? '').trim()
  const rail =
    `<ol class="wl-rail" aria-label="Steps"><li class="done"><span class="dot">${ICON_TICK}</span>Sign in</li>` +
    `<li class="now" aria-current="step"><span class="dot"></span>Agent</li></ol>`
  const one = !v.selfHandle && !v.linkOffer
  const choices = accountChoices({ ...v, where, name: display, handle, account, base: '/', labelledBy: 'wl-ask' })
  const hidden = [['job', job], ['task', job === 'other' ? (v.task ?? '') : '']].filter(([, val]) => val).map(([k, val]) => `<input type="hidden" name="${k}" value="${esc(val)}">`).join('')
  const body =
    `<form method="post" action="/agents/new" class="wl-body wl-name">${hidden}` +
    `<div class="wl-q"><h1 id="wl-ask">${one ? 'Name your agent.' : 'Where does your agent live?'}</h1>${choices}${error}</div>` +
    `<div class="wl-foot"><button>Start <kbd aria-hidden="true">↵</kbd></button></div></form>`
  const main = `<main class="wl"><div class="wl-panel">${rail}${body}</div></main>`
  // Start may go on to Stripe Checkout (a Familiar) or the account's own host (Your account).
  return { status: v.error ? 400 : 200, headers: headers("'self' https:", true), body: welcomeHead() + top + main + `<script src="${WELCOME_JS_HREF}" defer></script>` + '</html>' }
}

/**
 * Provider marks for the Credit step's buttons, one colour (currentColor) like every other icon here: OpenAI, Claude and
 * OpenRouter from Simple Icons (CC0), Grok from Lobe Icons (MIT). Each names the provider whose account it connects.
 */
const MARK_OPENAI = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"/></svg>'
const MARK_CLAUDE = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"/></svg>'
const MARK_OPENROUTER = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.778 1.844v1.919q-.569-.026-1.138-.032-.708-.008-1.415.037c-1.93.126-4.023.728-6.149 2.237-2.911 2.066-2.731 1.95-4.14 2.75-.396.223-1.342.574-2.185.798-.841.225-1.753.333-1.751.333v4.229s.768.108 1.61.333c.842.224 1.789.575 2.185.799 1.41.798 1.228.683 4.14 2.75 2.126 1.509 4.22 2.11 6.148 2.236.88.058 1.716.041 2.555.005v1.918l7.222-4.168-7.222-4.17v2.176c-.86.038-1.611.065-2.278.021-1.364-.09-2.417-.357-3.979-1.465-2.244-1.593-2.866-2.027-3.68-2.508.889-.518 1.449-.906 3.822-2.59 1.56-1.109 2.614-1.377 3.978-1.466.667-.044 1.418-.017 2.278.02v2.176L24 6.014Z"/></svg>'
const MARK_GROK = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"/></svg>'

/** A connection the Credit step is part way through, in the card itself (Cameron, 2026-12-08: "if I'm in the sign-in page, we should be in the sign-in page"). */
export type CreditConnecting =
  | { provider: 'chatgpt' | 'grok'; status: 'disconnected' | 'pending' | 'connected' | 'expired' | 'error'; code?: string; url?: string }
  | { provider: 'claude' | 'openrouter' }

/**
 * The welcome page's first step for an owner from open sign-in, who starts with no credit (Cameron, 2026-12-07): buy
 * credit or connect a model before the first agent. One tile per way, each with its mark (Cameron, 2026-12-08): Languid's
 * credit (Billing, then back here; an info bubble says it covers few models), and each connection Model connections offers. A connection
 * happens in this card, never on Model connections: ChatGPT and Grok start their device sign-in and show the code here
 * (the page looks again every 3 seconds), Claude asks for its key here, OpenRouter goes to its own sign-in from here.
 * Once one connects, `/` is the Agent step. Forms post to /settings/models with from=welcome, which answers back here.
 * OpenRouter only when this service has a public URL for it to return to.
 */
function creditStepPage(error?: string, o: { openrouter?: boolean; connecting?: CreditConnecting } = {}): Page {
  const top =
    `<header class="wl-top"><a class="mark" href="/">${LOGO}<b>Languid</b></a>` +
    `<form method="post" action="/oauth/web/logout"><button>Sign out</button></form></header>`
  const rail =
    `<ol class="wl-rail" aria-label="Steps"><li class="done"><span class="dot">${ICON_TICK}</span>Sign in</li>` +
    `<li class="now" aria-current="step"><span class="dot"></span>Credit</li><li><span class="dot"></span>Agent</li></ol>`
  const alert = error ? `<p class="error" role="alert">${esc(error)}</p>` : ''
  const hidden = (action: string) => `<input type="hidden" name="action" value="${action}"><input type="hidden" name="from" value="welcome"><input type="hidden" name="next" value="/">`
  // https: for OpenRouter's sign-in, which the post redirects to; welcome.js for the device code's copy-and-open.
  const page = (body: string, status = 200): Page => ({ status, headers: headers("'self' https:", 'only'), body: welcomeHead() + top + `<main class="wl"><div class="wl-panel">${rail}${body}</div></main><script src="${WELCOME_JS_HREF}" defer></script></html>` })
  const c = o.connecting
  if (c) {
    const names = { chatgpt: ['ChatGPT', MARK_OPENAI], grok: ['Grok', MARK_GROK], claude: ['Claude', MARK_CLAUDE], openrouter: ['OpenRouter', MARK_OPENROUTER] } as const
    const [name, mark] = names[c.provider]
    const head = `<div class="wl-conn">${mark}<h1>Connecting ${name}</h1></div>`
    const back = `<a class="wl-btn" href="/">Back</a>`
    if (c.provider === 'claude') {
      return page(
        `<form method="post" action="/settings/models" class="wl-body">${hidden('claude-save')}<div class="wl-q">${head}` +
          `<div class="wl-key"><label for="claude-key">Anthropic API key</label><input id="claude-key" type="password" name="key" autocomplete="off" spellcheck="false" placeholder="sk-ant-…" required autofocus>` +
          `<a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer">Get a key</a></div>${alert}</div>` +
          `<div class="wl-foot">${back}<button>Connect</button></div></form>`,
        error ? 400 : 200,
      )
    }
    if (c.provider === 'openrouter') {
      return page(
        `<form method="post" action="/settings/models" class="wl-body">${hidden('openrouter-connect')}<div class="wl-q">${head}${alert}</div>` +
          `<div class="wl-foot">${back}<button>Sign in to OpenRouter</button></div></form>`,
      )
    }
    const d = c as Extract<CreditConnecting, { status: string }>
    const plan = d.provider === 'grok' ? { start: 'grok-connect', stop: 'grok-disconnect', site: 'xAI' } : { start: 'connect', stop: 'disconnect', site: 'OpenAI' }
    const cancel = `<form method="post" action="/settings/models">${hidden(plan.stop)}<button class="wl-btn">Back</button></form>`
    if (d.status === 'pending') {
      const code = d.code && d.url
        ? `<dl class="wl-code"><dt>Code</dt><dd><code>${esc(d.code)}</code></dd></dl><p class="wl-wait" role="status">Waiting for ${plan.site}</p>`
        : `<p class="wl-wait" role="status">Getting a code</p>`
      // One step: the code goes on the clipboard as the provider's page opens (welcome.js); this page looks again every 3 seconds.
      const open = d.code && d.url ? `<a class="wl-btn go" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer" data-copy-open="${esc(d.code)}">Copy code and open ${plan.site}</a>` : ''
      const p = page(`<div class="wl-body"><div class="wl-q">${head}${code}${alert}</div><div class="wl-foot">${cancel}${open}</div></div>`)
      p.headers = { ...p.headers, refresh: `3; url=/?connect=${d.provider}` }
      return p
    }
    const failed = d.status === 'expired' || d.status === 'error' ? `<p class="error" role="alert">${plan.site} didn’t connect. The code may have expired.</p>` : ''
    return page(
      `<form method="post" action="/settings/models" class="wl-body">${hidden(plan.start)}<div class="wl-q">${head}${failed || alert}</div>` +
        `<div class="wl-foot">${back}<button>${failed ? 'Try again' : 'Get a code'}</button></div></form>`,
    )
  }
  const face = (mark: string, name: string, sub: string) => `${mark}<span><b>${name}</b><small>${sub}</small></span>`
  const post = (action: string, mark: string, name: string, sub: string) =>
    `<li><form method="post" action="/settings/models">${hidden(action)}<button class="wl-prov">${face(mark, name, sub)}</button></form></li>`
  const link = (href: string, mark: string, name: string, sub: string, cls = '') => `<li${cls ? ` class="${cls}"` : ''}><a class="wl-prov" href="${href}">${face(mark, name, sub)}</a></li>`
  const tiles =
    `<ul class="wl-provs" aria-label="Add credit or connect a model">` +
    // Languid's credit covers few models (Cameron, 2026-12-08): said in an info bubble, a <details> so a tap opens it on phones too.
    `<li class="wide"><a class="wl-prov" href="/billing?next=/">${face(LOGO, 'Languid credit', 'Buy credit')}</a>` +
    `<details class="wl-info"><summary aria-label="About Languid credit">${ICON_INFO}</summary><p role="note">Languid credit covers a small set of models to keep it affordable. For other models, connect a provider.</p></details></li>` +
    post('connect', MARK_OPENAI, 'ChatGPT', 'Your plan') +
    post('grok-connect', MARK_GROK, 'Grok', 'Your plan') +
    link('/?connect=claude', MARK_CLAUDE, 'Claude', 'API key') +
    (o.openrouter ? link('/?connect=openrouter', MARK_OPENROUTER, 'OpenRouter', 'Your account') : '') +
    `</ul>`
  return page(
    `<div class="wl-body"><div class="wl-q"><h1>Add credit or connect a model.</h1>${tiles}${alert}</div>` +
      `<div class="wl-foot"><a class="wl-btn" href="/settings/models?next=/">More options</a></div></div>`,
    error ? 400 : 200,
  )
}

/**
 * The account choices (ACCOUNT_CHOICE_STYLE): their own account as You (first and recommended when on offer:
 * Cameron, 2026-12-03, "we should push people towards ... their own self agent"), a new account on Languid with
 * its name and handle, another account by handle.
 */
export function accountChoices(v: {
  name: string
  handle: string
  suggestions?: string[]
  domain?: string
  where: AgentHome
  account?: string
  selfHandle?: string
  linkOffer?: boolean
  /** Whether a new account on Languid is on offer (not when they're out of free agents). */
  hosted?: boolean
  /** What a new Familiar costs them, when it isn't free (a tag on its card, such as "$10 a month"). */
  familiarPrice?: string
  /** The page Another name links to. */
  base: string
  /** The question the choices answer, by id. */
  labelledBy: string
}): string {
  const hostedOn = v.hosted !== false
  const names = v.suggestions ?? []
  const nextName = names.length ? names[(names.indexOf(v.name) + 1) % names.length] : undefined
  const shuffle = nextName ? `<a class="wl-shuffle" href="${esc(`${v.base}?name=${encodeURIComponent(nextName)}`)}" data-names="${esc(names.join(','))}">Another name</a>` : ''
  const one = hostedOn && !v.selfHandle && !v.linkOffer
  // A card: the choice (a ring, its label, a tag) over the agent it makes.
  const card = (value: AgentHome, label: string, result: string, extra = '') =>
    `<div class="wl-acct" data-where="${value}">` +
    (one
      ? `<input type="hidden" name="where" value="${value}">`
      : `<label class="wl-pick"><input type="radio" name="where" value="${value}"${value === v.where ? ' checked' : ''}><span class="ring" aria-hidden="true"></span><b>${esc(label)}</b>${extra}</label>`) +
    `<div class="wl-res">${result}</div></div>`
  const hosted = hostedOn
    ? card(
        'new',
        'New account',
        `<div class="wl-who"><input id="agent-name" name="name" aria-label="Your agent's name" placeholder="Name" value="${esc(v.name)}" maxlength="64" autocomplete="off" spellcheck="false">${shuffle}</div>` +
          `<p class="wl-hd"><input id="agent-handle" name="handle" aria-label="Handle" placeholder="handle" value="${esc(v.handle)}" maxlength="31" autocomplete="off" autocapitalize="none" spellcheck="false"><span>${esc(v.domain ?? '')}</span></p>` +
          `<p class="wl-handle-status" aria-live="polite"></p>`,
        (v.familiarPrice ? `<span class="k-tag">${esc(v.familiarPrice)}</span>` : '') + (v.selfHandle ? '' : `<span class="k-tag">Recommended</span>`),
      )
    : ''
  const self = v.selfHandle ? card('self', 'Your account', `<div class="wl-who">You</div><p class="wl-hd">${esc(v.selfHandle)}</p>`, `<span class="k-tag">Recommended</span>`) : ''
  const other = v.linkOffer
    ? card('existing', 'Another account', `<p class="wl-hd"><input class="wide" id="agent-account" name="account" aria-label="The account's handle" placeholder="handle.example.com" value="${esc(v.account ?? '')}" autocomplete="off" autocapitalize="none" spellcheck="false"></p>`)
    : ''
  return one ? `<div class="wl-accts one">${hosted}</div>` : `<div class="wl-accts" role="radiogroup" aria-labelledby="${esc(v.labelledBy)}">${self}${hosted}${other}</div>`
}

const welcomeHead = () =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
  `<title>Welcome · Languid</title><meta name="description" content="${esc(DESCRIPTION)}">` +
  `<link rel="icon" href="${FAVICON_HREF}" type="image/svg+xml">${PRELOAD}${STYLE_LINK}<style>${WELCOME_STYLE}</style><body class="welcome">`

/**
 * The welcome page while the first agent is made: the service sends this at once, makes the agent,
 * then ends the page with `wakingEnd`, which moves the browser on. No script needed.
 */
export const wakingStart = (name: string) =>
  welcomeHead() +
  `<header class="wl-top"><a class="mark" href="/">${LOGO}<b>Languid</b></a></header>` +
  `<main class="wl wl-wake"><svg class="wl-snail" viewBox="6.5 18.5 53.5 38.5" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
  `<path class="spiral" pathLength="100" d="${SPIRAL_D}"/><path d="M26 54 H44 Q53 54 53 45 C53 39 50 35 49 30"/><path d="M53 45 C53 39 56 35 57 31"/></svg>` +
  `<h1>${esc(name)} is waking up</h1>`
/** The waking page's headers, sent before the page itself. */
export const wakingHeaders = () => headers()
/** Where to go once the agent is made (its chat) or wasn't (back to the form, with the reason). */
export const wakingEnd = (location: string) =>
  `<meta http-equiv="refresh" content="0;url=${esc(location)}"><p class="wl-fine"><a href="${esc(location)}">Continue</a></p></main></html>`

// The terminal's sign-in (`languid login`): one calm card. The code is the hero, under the same label the
// terminal prints it with ("Terminal code"), so whether they match is a glance rather than a sentence.
const TERMINAL_STYLE = [
  'body.tl-page{max-width:30rem}body.tl-page>hr{display:none}',
  '.tl{display:flex;flex-direction:column;gap:var(--s-5);margin:clamp(1.5rem,9vh,5rem) auto 0;padding:var(--s-6);border:1px solid var(--line);border-radius:var(--r-panel);text-align:center}',
  `.tl h1{margin:0;font-family:${DISPLAY};font-weight:var(--w-regular);font-size:var(--d-md);line-height:1.2}`,
  '.tl p{margin:0}.tl .tl-sub{margin-top:calc(-1 * var(--s-3));color:var(--muted);font-size:var(--t-sm)}',
  '.tl-label{display:block;margin:0 0 var(--s-2);font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}',
  // The code: large monospace on the one filled surface, letter-spaced, selected whole with one click.
  `.tl-code code{display:block;padding:var(--s-5) var(--s-3);border-radius:var(--r-block);background:var(--code);font-family:${MONO};font-size:clamp(1.75rem,8.5vw,2.25rem);font-weight:var(--w-medium);line-height:1;letter-spacing:.16em;text-indent:.16em;color:var(--fg);white-space:nowrap;user-select:all;-webkit-user-select:all}`,
  '.tl-who{display:inline-flex;align-items:center;gap:var(--s-2);max-width:100%;font-size:var(--t-md);font-weight:var(--w-medium)}',
  '.tl-who .h{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.tl-av{display:grid;place-items:center;flex:none;width:1.75rem;height:1.75rem;border:1px solid var(--line);border-radius:50%;font-size:var(--t-xs);font-weight:var(--w-medium);color:var(--ink2)}',
  '.tl-act{display:grid;gap:var(--s-2)}',
  '.tl button{display:inline-flex;align-items:center;justify-content:center;height:var(--control);padding:0 var(--s-4);border-radius:var(--r-pill);font-size:var(--t-sm);line-height:1}',
  '.tl-act button{width:100%}.tl-act button+button{margin-left:0}',
  '.tl button.go{background:var(--fg);color:var(--bg);border-color:var(--fg)}.tl button.go:hover{background:var(--fg);color:var(--bg);border-color:var(--fg);opacity:.86}',
  '.tl button.quiet{border-color:transparent;color:var(--muted)}.tl button.quiet:hover{background:var(--tint);border-color:transparent;color:var(--fg)}',
  // Another account: a quiet link with a chevron that turns when the field opens under it.
  '.tl-other>summary{display:inline-flex;align-items:center;gap:var(--s-1);list-style:none;cursor:pointer;font-size:var(--t-sm);color:var(--muted)}',
  '.tl-other>summary::-webkit-details-marker{display:none}.tl-other>summary:hover{color:var(--fg)}',
  '.tl-other>summary svg{width:.9rem;height:.9rem;transition:transform .12s ease-out}.tl-other[open]>summary svg{transform:rotate(180deg)}',
  '.tl-other .tl-form{margin-top:var(--s-3)}',
  '.tl-form{display:flex;gap:var(--s-2);text-align:left}',
  '.tl-form input{flex:1;min-width:0;width:auto;height:var(--control);padding:0 var(--s-3);font-size:var(--t-sm);color:var(--fg)}',
  '.tl-err{color:var(--red);font-size:var(--t-sm)}',
  // Done or denied: the glyph in a hairline ring, the title, one muted line.
  '.tl-mark{display:grid;place-items:center;width:2.75rem;height:2.75rem;margin:0 auto;border:1px solid var(--line);border-radius:50%}.tl-mark svg{width:1.25rem;height:1.25rem}',
  '@media(max-width:47.99rem){.tl{margin-top:var(--s-4);padding:var(--s-5) var(--s-4)}.tl-form{flex-direction:column}.tl-form button{width:100%}}',
].join('')

const TL_CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>'
const TL_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5"/></svg>'

/** A terminal sign-in page: the card alone under the mark, with no footer. */
function terminalPage(status: number, card: string, opts: { headers?: Record<string, string>; formAction?: string; title?: string; style?: string } = {}): Page {
  return page(status, opts.title ?? 'Sign in your terminal · Languid', `<section class="tl">${card}</section>`, {
    path: '',
    footer: false,
    bodyClass: 'tl-page',
    style: TERMINAL_STYLE + (opts.style ?? ''),
    ...(opts.headers ? { headers: opts.headers } : {}),
    ...(opts.formAction ? { formAction: opts.formAction } : {}),
  })
}

/** The handle form for a terminal's sign-in, posting to `/oauth/login/handle`. */
function terminalHandleForm(flow: string, handle = '', label = 'Continue', main = true) {
  return (
    `<form class="tl-form" method="post" action="/oauth/login/handle"><input type="hidden" name="flow" value="${esc(flow)}">` +
    `<input name="handle" aria-label="Your atproto handle" placeholder="you${esc(handleExample)}" value="${esc(handle)}" ` +
    `autocomplete="username" autocapitalize="none" spellcheck="false" required>` +
    `<button${main ? ' class="go"' : ''}>${esc(label)}</button></form>`
  )
}

/** `languid login` without a handle, opened in a browser that isn't signed in here: which account? */
export function terminalHandlePage(
  v: { flow: string; origin: string; error?: string; handle?: string; status?: number },
  headers: Record<string, string> = {},
): Page {
  return terminalPage(
    v.status ?? 200,
    `<h1>Sign in your terminal</h1>` +
      (v.error ? `<p class="tl-err" role="alert">${esc(sentence(v.error))}</p>` : '') +
      `<div><span class="tl-label">Your handle</span>${terminalHandleForm(v.flow, v.handle)}</div>`,
    { headers, formAction: toPds(v.origin) },
  )
}

/**
 * Approve a terminal's sign-in: the code it should be showing, and the account it signs in as. Reached
 * from a browser already signed in here, it also offers another account.
 */
export function terminalConfirmPage(
  v: { flow: string; handle: string; did: string; code: string; origin: string; otherAccount: boolean },
  headers: Record<string, string> = {},
): Page {
  const initial = (v.handle.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase()
  return terminalPage(
    200,
    `<h1>Sign in your terminal</h1>` +
      `<p class="tl-sub">Approve only if you just ran <code>languid login</code> and your terminal shows this code. The terminal gets full access to your account. If someone sent you this link, deny it.</p>` +
      `<div class="tl-code"><span class="tl-label" id="tl-code">Terminal code</span><code aria-labelledby="tl-code">${esc(v.code)}</code></div>` +
      `<div><span class="tl-label">Account</span><span class="tl-who" title="${esc(v.did)}"><span class="tl-av" aria-hidden="true">${esc(initial)}</span><span class="h">${esc(v.handle)}</span></span></div>` +
      `<form class="tl-act" method="post" action="/oauth/login/decide"><input type="hidden" name="flow" value="${esc(v.flow)}">` +
      `<button class="go" name="decision" value="approve">Approve</button><button class="quiet" name="decision" value="deny">Deny</button></form>` +
      (v.otherAccount
        ? `<details class="tl-other"><summary>Use another account${TL_CHEVRON}</summary>${terminalHandleForm(v.flow, '', 'Sign in', false)}</details>`
        : ''),
    { headers, formAction: v.otherAccount ? toPds(v.origin) : undefined },
  )
}

/** After the owner's decision: approved (the terminal is signed in) or denied. */
export function terminalDonePage(approved: boolean, headers: Record<string, string> = {}): Page {
  return terminalPage(
    200,
    `<span class="tl-mark">${approved ? ICON_CHECK : TL_X}</span>` +
      (approved ? `<h1>Your terminal is signed in</h1><p class="tl-sub">Close this tab.</p>` : `<h1>Sign-in denied</h1><p class="tl-sub">Nothing was shared.</p>`),
    { headers, title: `${approved ? 'Signed in' : 'Sign-in denied'} · Languid` },
  )
}

/**
 * An agent's request to join a Space (src/space-access.ts), at /space-requests/<agent DID>/<rkey>: who asks, which
 * Space, what access and why, and Approve or Deny, each signing in as the Space's owner first. Once decided, the answer.
 */
export function spaceRequestPage(
  v: {
    agent: string
    /** Who keeps the Space's members (space-access.ts spaceHostOf): its owner, Colibri's moderators, or a group's admins. */
    host?: 'members' | 'colibri' | 'group'
    space: { key: string; type: string; owner: string }
    access: 'read' | 'write'
    reason: string
    action: string
    origin: string
    decided?: { approved: boolean }
    error?: string
    /** What was typed in the handle field, shown again with an error. */
    handle?: string
    status?: number
  },
  headers: Record<string, string> = {},
): Page {
  const initial = (v.agent.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase()
  const access = v.host === 'colibri' ? 'Member' : v.host === 'group' ? 'Member' : v.access === 'write' ? 'Read and write' : 'Read'
  const where = v.host === 'colibri' ? `Colibri · ${v.space.owner}` : v.host === 'group' ? `Atmosphere group · ${v.space.owner}` : `${v.space.type} · ${v.space.owner}`
  const signIn = v.host === 'colibri' ? 'Sign in as a moderator of this Space' : "Sign in as the Space's owner"
  const prefill = v.handle ?? (v.host === 'colibri' || v.space.owner.startsWith('did:') ? '' : v.space.owner)
  const decide =
    v.host === 'group'
      ? `<p class="tl-sub">The group's admins answer in the group's own app.</p>`
      : `<form class="tl-decide" method="post" action="${esc(v.action)}">` +
        `<label class="tl-label" for="sr-handle">${esc(signIn)}</label>` +
        `<input id="sr-handle" name="handle" placeholder="you${esc(handleExample)}" value="${esc(prefill)}" autocomplete="username" autocapitalize="none" spellcheck="false" required>` +
        `<div class="tl-act"><button class="go" name="decision" value="approve">Approve</button><button class="quiet" name="decision" value="deny">Deny</button></div></form>`
  if (v.decided) {
    return terminalPage(
      v.status ?? 200,
      `<span class="tl-mark">${v.decided.approved ? ICON_CHECK : TL_X}</span>` +
        (v.decided.approved
          ? `<h1>${esc(v.agent)} joined ${esc(v.host === 'colibri' || v.host === 'group' ? v.space.owner : v.space.key)}</h1><p class="tl-sub">${esc(access)}</p>`
          : `<h1>Request denied</h1><p class="tl-sub">${esc(v.agent)} didn't join ${esc(v.host === 'colibri' || v.host === 'group' ? v.space.owner : v.space.key)}.</p>`),
      { headers, title: `${v.decided.approved ? 'Approved' : 'Denied'} · Languid` },
    )
  }
  return terminalPage(
    v.status ?? 200,
    `<h1>Join a Space</h1>` +
      (v.error ? `<p class="tl-err" role="alert">${esc(sentence(v.error))}</p>` : '') +
      `<div><span class="tl-label">Agent</span><span class="tl-who"><span class="tl-av" aria-hidden="true">${esc(initial)}</span><span class="h">${esc(v.agent)}</span></span></div>` +
      `<div><span class="tl-label">Space</span><p class="tl-space">${esc(v.host === 'colibri' || v.host === 'group' ? v.space.owner : v.space.key)}</p><p class="tl-sub tl-meta">${esc(where)}</p></div>` +
      `<div><span class="tl-label">Access</span><p>${esc(access)}</p></div>` +
      `<div><span class="tl-label">Why</span><p class="tl-why">${esc(v.reason)}</p></div>` +
      decide,
    { headers, formAction: toPds(v.origin), title: 'Join a Space · Languid', style: SPACE_REQUEST_STYLE },
  )
}

const SPACE_REQUEST_STYLE = [
  '.tl-space{font-size:var(--t-md);font-weight:var(--w-medium);overflow-wrap:anywhere}',
  '.tl .tl-meta{margin-top:var(--s-1);overflow-wrap:anywhere}',
  '.tl-why{overflow-wrap:anywhere;white-space:pre-line}',
  '.tl-decide{display:grid;gap:var(--s-2);text-align:left}.tl-decide .tl-label{text-align:center}',
  '.tl-decide input{width:100%;height:var(--control);padding:0 var(--s-3);font-size:var(--t-sm);color:var(--fg)}',
  '.tl-decide .tl-act{margin-top:var(--s-2)}',
].join('')

/** The sign-up form an owner invite links to. POST /signup redirects straight to the PDS to sign in, so form-action must allow it. */
export function signupPage(code: string, domain: string, origin: string, attempt: { error?: string; handle?: string; status?: number; test?: boolean; password?: string; email?: string; emailOn?: boolean; open?: boolean } = {}): Page {
  // Without an invite (Create an account on the landing): the stepped card, three fields, nothing else.
  if (attempt.open)
    return flowPage({
      title: 'Create an account',
      steps: CREATE_STEPS,
      current: 0,
      status: attempt.status,
      action: '/signup',
      submit: 'Create account',
      formAction: toPds(origin),
      body:
        `<h1>Create an account</h1>` +
        (attempt.error ? `<p class="error" role="alert">${esc(attempt.error)}</p>` : '') +
        `<label class="field" for="handle">Handle<span class="affix"><span aria-hidden="true">@</span><input name="handle" id="handle" placeholder="you" value="${esc(attempt.handle ?? '')}" ` +
        `autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" minlength="3" maxlength="20" required><span>${esc(domain)}</span></span></label>` +
        (attempt.emailOn
          ? `<label class="field" for="email"><span>Email <span class="opt">(optional)</span></span><span class="affix"><input type="email" name="email" id="email" autocomplete="email" maxlength="254" value="${esc(attempt.email ?? '')}"></span></label>`
          : '') +
        `<label class="field" for="password">Password<span class="affix"><input type="password" name="password" id="password" autocomplete="new-password" minlength="10" required></span></label>`,
    })
  return page(
    attempt.status ?? 200,
    'Languid',
    `<h2>You're invited</h2>` +
      (attempt.test ? `<p class="notice" role="status">Test account. Copy the password.</p>` : '') +
      `<section class="box"><div class="box-title">Sign up</div>` +
      (attempt.error ? `<p class="error" role="alert">${esc(attempt.error)}</p>` : '') +
      `<form class="signup" method="post" action="/signup">` +
      `<input type="hidden" name="code" value="${esc(code)}">` +
      `<label>Handle<span class="handle"><input name="handle" aria-label="Handle" placeholder="you" value="${esc(attempt.handle ?? '')}" ` +
      `autocomplete="username" autocapitalize="none" spellcheck="false" minlength="3" required>` +
      `<span class="muted">${esc(domain)}</span></span></label>` +
      `<label>Password<input type="${attempt.test ? 'text' : 'password'}" name="password" aria-label="Password" autocomplete="new-password" minlength="10"${attempt.password ? ` value="${esc(attempt.password)}"` : ''} required></label>` +
      (attempt.emailOn
        ? `<label>Email <span class="muted">(optional)</span><input type="email" name="email" aria-label="Email" autocomplete="email" maxlength="254" placeholder="you@example.com" value="${esc(attempt.email ?? '')}"></label>`
        : '') +
      `<button>Make my account</button></form>` +
      `</section>`,
    { formAction: toPds(origin), path: '/signup' },
  )
}

/** After sign-up: the new account, and the way in. */
export function signupDonePage(handle: string, origin: string): Page {
  return page(
    201,
    'Languid',
    `<h2>Welcome</h2>` +
      `<p>Your account is <b>${esc(handle)}</b>. Sign in with your new password.</p>` +
      `<section class="box"><div class="box-title">Sign in</div>` +
      `<form class="signin" method="post" action="/oauth/web/start">` +
      `<input name="handle" aria-label="Your atproto handle" value="${esc(handle)}" autocomplete="username" readonly>` +
      `<button>Sign in</button></form></section>` +
      `<p>Then make your first agent and talk with them here in your browser. There's nothing to install.</p>`,
    { formAction: toPds(origin), path: '/signup' },
  )
}

/** An invite link that was used, expired, or never existed. */
export function signupGonePage(): Page {
  return page(
    410,
    'Languid',
    `<h2>Invite used up</h2><p>This link was used, expired or never existed. Ask for a new one.</p><p><a href="/">Home</a></p>`,
    { path: '/signup' },
  )
}

/** Where the source is published, linked from the landing page (the AGPL asks a network service to offer it). */
export const SOURCE_URL: string | undefined = 'https://tangled.org/cameron.stream/languid'

/**
 * Who hands out invites, by Bluesky handle: the landing page and the not-invited page point there.
 * A service run by someone else changes it, or sets it to undefined to leave the line out.
 */
export const INVITES_FROM: string | undefined = process.env.LANGUID_INVITES_FROM?.trim() || undefined

/**
 * Whether this is languid.ai itself (or a dev checkout) rather than someone's self-hosted install,
 * whose pages shouldn't name Cameron. selfhost/ sets LANGUID_SELFHOST=1; otherwise a public URL other
 * than languid.ai's counts as self-hosted.
 */
function officialService(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.LANGUID_SELFHOST === '1') return false
  try {
    const host = new URL(env.LANGUID_URL?.trim() || 'https://languid.ai').hostname
    return host === 'languid.ai' || host === '127.0.0.1' || host === 'localhost'
  } catch {
    return true
  }
}

const bluesky = (handle: string) => `<a href="https://bsky.app/profile/${esc(handle)}">${esc(handle)}</a>`

/** Installers fetch the published, checksummed commit archive, never a moving branch. */
const SOURCE_TARBALL = publishedClientRelease()?.tarball

/** How to install the CLI: this service's own install script, when there's code to fetch. */
export const installCommand = (origin: string): string | undefined => (SOURCE_TARBALL ? `curl -fsSL ${origin}/install | sh` : undefined)

/**
 * The install script (scripts/install.sh), filled in with this service and where the code is.
 * Undefined when there's no code to point it at, or the values wouldn't be safe in a shell string.
 */
export function installScript(origin: string, kind: 'sh' | 'ps1' = 'sh'): string | undefined {
  const release = publishedClientRelease()
  if (!release) return undefined
  const template = (installTemplates[kind] ??= fs.readFileSync(new URL(`../scripts/install.${kind}`, import.meta.url), 'utf8'))
  try { return renderClientInstaller(template, origin, release) } catch { return undefined }
}
const installTemplates: { sh?: string; ps1?: string } = {}

/** How to install the CLI on Windows, in PowerShell: scripts/install.ps1. */
export const installCommandWindows = (origin: string): string | undefined => (SOURCE_TARBALL ? `irm ${origin}/install.ps1 | iex` : undefined)

/** The docs pages' script: copy buttons on the commands, the phone's page sheet, the section in view, and search (⌘K). */
export const DOCS_JS = String.raw`(() => {
  'use strict'
  for (const button of document.querySelectorAll('.cmd .copy, .code-block .copy')) {
    button.hidden = false
    let timer
    button.addEventListener('click', async () => {
      const code = button.closest('.cmd, .code-block').querySelector('code')
      try {
        await navigator.clipboard.writeText(code.textContent)
        button.classList.add('done')
      } catch {
        const range = document.createRange()
        range.selectNodeContents(code)
        const sel = getSelection()
        sel.removeAllRanges()
        sel.addRange(range)
      }
      clearTimeout(timer)
      timer = setTimeout(() => {
        button.classList.remove('done')
      }, 1600)
    })
  }
  // Quick start used to be /docs: send its old anchors (/docs#2-install) on to /docs/quickstart.
  if (location.pathname === '/docs' && location.hash.length > 1 && !document.getElementById(decodeURIComponent(location.hash.slice(1)))) location.replace('/docs/quickstart' + location.hash)
  // "A turn, step by step": the steps under the map become a stepper, and each lights up its parts of the map.
  const map = document.querySelector('.turn-map')
  if (map) {
    const parts = JSON.parse(map.dataset.steps || '{}')
    const looping = JSON.parse(map.dataset.loop || '[]')
    const steps = []
    let el = map.nextElementSibling
    while (el && el.tagName !== 'H2' && !el.classList.contains('note')) {
      const after = el.nextElementSibling
      if (el.tagName === 'H3') {
        const step = document.createElement('div')
        step.className = 'turn-step'
        step.dataset.id = el.id
        el.before(step)
        steps.push(step)
      }
      if (steps.length) steps[steps.length - 1].appendChild(el)
      el = after
    }
    if (steps.length) {
      const box = document.createElement('div')
      box.className = 'turn-stepper'
      steps[0].before(box)
      for (const s of steps) box.appendChild(s)
      const controls = document.createElement('div')
      controls.className = 'turn-controls'
      const count = document.createElement('span')
      count.className = 'count'
      const dots = document.createElement('div')
      dots.className = 'turn-dots'
      dots.setAttribute('role', 'group')
      dots.setAttribute('aria-label', 'Steps')
      const btns = document.createElement('div')
      btns.className = 'turn-btns'
      const back = document.createElement('button')
      back.type = 'button'
      back.textContent = 'Back'
      const next = document.createElement('button')
      next.type = 'button'
      next.className = 'next'
      btns.append(back, next)
      controls.append(count, dots, btns)
      box.appendChild(controls)
      let at = 0
      const show = (n) => {
        at = Math.max(0, Math.min(steps.length - 1, n))
        const id = steps[at].dataset.id
        const p = parts[id] || { nodes: [], edges: [] }
        steps.forEach((s, k) => (s.hidden = k !== at))
        map.classList.add('stepping')
        for (const g of map.querySelectorAll('[data-node]')) g.classList.toggle('on', p.nodes.includes(g.dataset.node))
        for (const e of map.querySelectorAll('[data-edge]')) e.classList.toggle('on', p.edges.includes(e.dataset.edge))
        dots.querySelectorAll('button').forEach((d, k) => (k === at ? d.setAttribute('aria-current', 'step') : d.removeAttribute('aria-current')))
        count.textContent = 'Step ' + (at + 1) + ' of ' + steps.length
        back.disabled = at === 0
        next.textContent = at === steps.length - 1 ? 'Start over' : 'Next'
      }
      steps.forEach((s, k) => {
        const d = document.createElement('button')
        d.type = 'button'
        d.textContent = String(k + 1)
        d.className = looping.includes(s.dataset.id) ? 'dot loop' : 'dot'
        d.setAttribute('aria-label', 'Step ' + (k + 1) + ': ' + s.querySelector('h3').textContent)
        d.addEventListener('click', () => show(k))
        dots.appendChild(d)
      })
      back.addEventListener('click', () => show(at - 1))
      next.addEventListener('click', () => show(at === steps.length - 1 ? 0 : at + 1))
      box.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') show(at + 1)
        else if (e.key === 'ArrowLeft') show(at - 1)
      })
      const linked = steps.findIndex((s) => '#' + s.dataset.id === location.hash)
      show(linked < 0 ? 0 : linked)
    }
  }
  // The sign-in field's account suggestions (signInForm): asked for as you type, shown with avatars.
  // Arrows move, Enter or a click signs in as that account, Escape closes. Plain field without this.
  {
    const input = document.getElementById('handle')
    const list = document.getElementById('handle-list')
    if (input && list) {
      let items = [], active = -1, timer, seq = 0
      const close = () => { list.hidden = true; list.textContent = ''; items = []; active = -1; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant') }
      const mark = (i) => {
        active = i
        items.forEach((li, j) => li.setAttribute('aria-selected', j === i ? 'true' : 'false'))
        if (i >= 0) input.setAttribute('aria-activedescendant', items[i].id)
        else input.removeAttribute('aria-activedescendant')
      }
      const choose = (handle) => { input.value = handle; close(); input.form.requestSubmit() }
      const show = (actors) => {
        list.textContent = ''
        items = actors.map((a, i) => {
          const li = document.createElement('li')
          li.id = 'handle-opt-' + i
          li.setAttribute('role', 'option')
          li.setAttribute('aria-selected', 'false')
          const av = document.createElement(a.avatar ? 'img' : 'span')
          av.className = 'av'
          if (a.avatar) { av.src = a.avatar; av.alt = ''; av.loading = 'lazy'; av.referrerPolicy = 'no-referrer' }
          const who = document.createElement('span')
          who.className = 'who'
          const name = document.createElement('b')
          name.textContent = a.displayName || a.handle
          const handle = document.createElement('span')
          handle.textContent = '@' + a.handle
          who.append(name, handle)
          li.append(av, who)
          li.addEventListener('mousedown', (e) => { e.preventDefault(); choose(a.handle) })
          list.append(li)
          return li
        })
        active = -1
        list.hidden = !items.length
        input.setAttribute('aria-expanded', items.length ? 'true' : 'false')
      }
      input.addEventListener('input', () => {
        clearTimeout(timer)
        const q = input.value.trim().replace(/^@/, '')
        if (q.length < 2 || q.includes('://') || q.startsWith('did:')) { seq++; close(); return }
        timer = setTimeout(async () => {
          const mine = ++seq
          try {
            const r = await fetch('/oauth/typeahead?q=' + encodeURIComponent(q), { headers: { accept: 'application/json' } })
            const body = r.ok ? await r.json() : { actors: [] }
            if (mine === seq && document.activeElement === input) show(body.actors || [])
          } catch { if (mine === seq) close() }
        }, 150)
      })
      input.addEventListener('keydown', (e) => {
        if (list.hidden || !items.length) return
        if (e.key === 'ArrowDown') { e.preventDefault(); mark((active + 1) % items.length) }
        else if (e.key === 'ArrowUp') { e.preventDefault(); mark(active <= 0 ? items.length - 1 : active - 1) }
        else if (e.key === 'Escape') { e.preventDefault(); close() }
        else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(items[active].querySelector('.who span').textContent.slice(1)) }
      })
      input.addEventListener('blur', () => setTimeout(close, 0))
    }
  }
  // The docs' page sheet on a phone (a checkbox, so it opens without this too): Enter and Space on the
  // menu button, Escape and any link close it, and aria-expanded follows.
  const navBox = document.getElementById('docs-nav')
  const menu = document.querySelector('.docs-menu')
  if (navBox && menu) {
    const sync = () => menu.setAttribute('aria-expanded', navBox.checked ? 'true' : 'false')
    navBox.addEventListener('change', sync)
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navBox.checked = !navBox.checked; sync() }
    })
    addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && navBox.checked) { navBox.checked = false; sync(); menu.focus() }
    })
    for (const a of document.querySelectorAll('.docs-panel a')) a.addEventListener('click', () => { navBox.checked = false; sync() })
  }
  // On this page: the section in view is marked at the right (and named in the phone's row).
  const tocLinks = [...document.querySelectorAll('a[data-toc]')]
  const tocSections = [...new Set(tocLinks.map((a) => a.hash))].map((h) => document.getElementById(decodeURIComponent(h.slice(1)))).filter(Boolean)
  const otp = document.querySelector('.docs-otp')
  const otpCur = otp && otp.querySelector('.cur')
  if (tocSections.length) {
    let shown = ''
    const markToc = () => {
      let current = tocSections[0]
      for (const s of tocSections) if (s.getBoundingClientRect().top < innerHeight * 0.3) current = s
      if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) current = tocSections[tocSections.length - 1]
      if (current.id === shown) return
      shown = current.id
      for (const a of tocLinks) {
        const on = a.hash === '#' + current.id
        a.classList.toggle('on', on)
        if (on) a.setAttribute('aria-current', 'location')
        else a.removeAttribute('aria-current')
      }
      if (otpCur) otpCur.textContent = current.textContent
    }
    let queued = false
    const queue = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; markToc() }) } }
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(queue, { rootMargin: '0px 0px -70% 0px' })
      for (const s of tocSections) io.observe(s)
    }
    addEventListener('scroll', queue, { passive: true })
    markToc()
  }
  if (otp) for (const a of otp.querySelectorAll('a')) a.addEventListener('click', () => { otp.open = false })
  // Search (⌘K, Ctrl+K or /): pages, their headings, and the languid commands in them, from
  // /docs/search.json on first open. Enter opens a page or heading, or copies a command.
  const find = document.querySelector('dialog.docs-find')
  const findButton = document.querySelector('.docs-search')
  if (find && findButton && typeof find.showModal === 'function') {
    findButton.hidden = false
    if (!/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) { const k = findButton.querySelector('kbd'); if (k) k.textContent = 'Ctrl K' }
    const q = find.querySelector('input')
    const list = find.querySelector('.list')
    let index, loading, items = [], active = -1, opener = null
    const load = () => loading || (loading = fetch('/docs/search.json', { headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
      .then((j) => { index = j; render() })
      .catch(() => { loading = undefined; list.textContent = ''; const li = document.createElement('li'); li.className = 'none'; li.textContent = 'Search didn’t load. Try again.'; list.append(li) }))
    const score = (text, terms) => {
      const t = text.toLowerCase()
      let total = 0
      for (const term of terms) {
        const at = t.indexOf(term)
        if (at < 0) return 0
        total += at === 0 ? 3 : /[^a-z0-9]/.test(t[at - 1]) ? 2 : 1
      }
      return total
    }
    const top = (rows, key, terms, n) => rows
      .map((r, i) => ({ r, s: terms.length ? score(r[key], terms) : 1, i }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .slice(0, n)
      .map((x) => x.r)
    const mark = (i) => {
      active = i
      items.forEach((li, j) => li.setAttribute('aria-selected', j === i ? 'true' : 'false'))
      if (i >= 0) { q.setAttribute('aria-activedescendant', items[i].id); items[i].scrollIntoView({ block: 'nearest' }) }
      else q.removeAttribute('aria-activedescendant')
    }
    const close = () => { if (find.open) find.close() }
    const choose = async (li) => {
      if (li.dataset.copy) {
        try { await navigator.clipboard.writeText(li.dataset.copy); li.querySelector('.m').textContent = 'Copied' } catch { li.querySelector('.m').textContent = 'Select and copy it' }
        return
      }
      close()
      location.assign(li.dataset.href)
    }
    const render = () => {
      list.textContent = ''
      items = []
      if (!index) { const li = document.createElement('li'); li.className = 'none'; li.textContent = 'Loading…'; list.append(li); return }
      const terms = q.value.toLowerCase().split(/\s+/).filter(Boolean)
      const groups = [
        ['Pages', top(index.pages, 'title', terms, terms.length ? 6 : 8).map((p) => ({ t: p.title, m: p.section, href: p.href }))],
        ['Sections', terms.length ? top(index.sections, 'title', terms, 8).map((s) => ({ t: s.title, m: s.page, href: s.href })) : []],
        ['Commands', terms.length ? top(index.commands, 'command', terms, 5).map((c) => ({ t: c.command, m: 'Copy', copy: c.command, code: true })) : []],
      ]
      for (const [name, rows] of groups) {
        if (!rows.length) continue
        const head = document.createElement('li')
        head.className = 'g'
        head.setAttribute('role', 'presentation')
        head.textContent = name
        list.append(head)
        for (const row of rows) {
          const li = document.createElement('li')
          li.id = 'docs-find-' + items.length
          li.setAttribute('role', 'option')
          li.setAttribute('aria-selected', 'false')
          if (row.copy) li.dataset.copy = row.copy
          else li.dataset.href = row.href
          const t = document.createElement(row.code ? 'code' : 'span')
          t.className = 't'
          t.textContent = row.t
          const m = document.createElement('span')
          m.className = 'm'
          m.textContent = row.m
          li.append(t, m)
          li.addEventListener('mousedown', (e) => e.preventDefault())
          li.addEventListener('click', () => choose(li))
          li.addEventListener('mousemove', () => { if (active !== items.indexOf(li)) mark(items.indexOf(li)) })
          list.append(li)
          items.push(li)
        }
      }
      if (!items.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = 'Nothing matches “' + q.value.trim() + '”'; list.append(li) }
      mark(items.length ? 0 : -1)
    }
    const open = () => {
      if (find.open) return
      opener = document.activeElement
      if (navBox && navBox.checked) { navBox.checked = false; menu && menu.setAttribute('aria-expanded', 'false') }
      find.showModal()
      q.select()
      render()
      load()
    }
    find.addEventListener('close', () => { if (opener && opener.focus) opener.focus() })
    find.addEventListener('click', (e) => { if (e.target === find) close() })
    findButton.addEventListener('click', open)
    q.addEventListener('input', render)
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); mark((active + 1) % items.length) }
      else if (e.key === 'ArrowUp' && items.length) { e.preventDefault(); mark(active <= 0 ? items.length - 1 : active - 1) }
      else if (e.key === 'Enter') { e.preventDefault(); if (active >= 0) choose(items[active]) }
      // A search field clears itself on Escape; here Escape closes, as everywhere else.
      else if (e.key === 'Escape') { e.preventDefault(); close() }
    })
    addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); find.open ? close() : open(); return }
      const el = document.activeElement
      const typing = el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
      if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); open() }
    })
  }
})()
`
export const DOCS_JS_HREF = `/docs.js?v=${crypto.createHash('sha256').update(DOCS_JS).digest('hex').slice(0, 10)}`

/** A web sign-in by someone who isn't on this service's invite list. */
export function notInvitedPage(who: { handle: string; did: string }, extra: Record<string, string | string[]> = {}): Page {
  return page(
    403,
    'Languid',
    `<h2>Not invited</h2>` +
      `<p><b>${esc(who.handle)}</b> doesn't have a Languid account yet. Languid is invite-only for now.</p>` +
      (INVITES_FROM
        ? `<p>Ask ${bluesky(INVITES_FROM)} on Bluesky for an invite, and send this account ID:</p>`
        : `<p>Send this account ID to whoever runs the service:</p>`) +
      `<pre><code>${esc(who.did)}</code></pre>` +
      `<p><a href="/">Back</a></p>`,
    { headers: extra },
  )
}

/** An agent's own account tried to sign in as an owner: it can't, so say whose agent it is and who to sign in as. */
export function agentAccountPage(who: { handle: string; owner: string }, extra: Record<string, string | string[]> = {}): Page {
  return page(
    403,
    'Languid',
    `<h2>${esc(who.handle)} is an agent</h2>` +
      `<p>Sign in as <b>${esc(who.owner)}</b> to talk to ${esc(who.handle)}.</p>` +
      `<p><a href="/">Sign in</a></p>`,
    { headers: extra },
  )
}

/** Where an account is hosted, as a person would say it: Bluesky's own hosts are "Bluesky", others their host name. */
export function accountHost(pds: string | undefined): string | undefined {
  if (!pds) return undefined
  try {
    const host = new URL(pds).hostname
    return host === 'bsky.social' || host.endsWith('.host.bsky.network') ? 'Bluesky' : host
  } catch {
    return undefined
  }
}

/** A web sign-in from an account whose host doesn't support Spaces yet: signed in, and nothing Languid can do for it. */
export function noSpacesPage(who: { handle: string; did: string; pds?: string }, extra: Record<string, string | string[]> = {}): Page {
  const host = accountHost(who.pds)
  return page(
    200,
    'Languid',
    `<h2>Your account can’t use Languid yet</h2>` +
      `<p>You signed in as <b>${esc(who.handle)}</b>${host ? `, which is hosted by <b>${esc(host)}</b>` : ''}. That host doesn’t support atproto Spaces yet. Languid keeps an agent’s memory and conversations private in Spaces, so there’s nothing it can do for this account until the host turns them on.</p>` +
      `<p>The standard atproto server has Spaces from release 0.4.600 (December 2026), and Bluesky’s own hosts have them. Once your host runs a release with Spaces, sign in again. If you run your own server, update it.</p>` +
      `<p>Languid kept nothing from this sign-in.</p>` +
      `<p><a href="/">Back</a></p>`,
    { headers: extra },
  )
}

/** A browser asked for a page that doesn't exist. */
export function notFoundPage(path: string): Page {
  return page(
    404,
    'Languid',
    `<section class="box"><div class="box-title">404</div><pre class="art" aria-label="404">${esc(ART_404)}</pre></section>` +
      `<p class="center">Nothing at ${esc(path)}. <a href="/">Go home</a>.</p>`,
    { path },
  )
}

// ---- chat ------------------------------------------------------------------

/** One tool call in a chat transcript, with its result once there is one. */
export interface ChatCall {
  id: string
  tool: string
  arguments: string
  computer?: string
  output?: string
  isError?: boolean
  activity?: 'running' | 'awaiting'
}

/** A thread as the chat page shows it: user turns, and assistant turns with their tool calls. */
export type ChatItem =
  | {
      role: 'user'
      text: string
      at: string
      from?: string
      /** URLs of the images sent with it. */
      images?: string[]
      /** A task's result, woken into the thread that started it (docs/agents.md). */
      task?: { thread: string; title: string; outcome: 'finished' | 'stopped' | 'failed'; reply: string; why?: string }
      /** It came from a chat app: the post, drawn as that app's post. */
      channel?: ChannelPost
    }
  | { role: 'assistant'; text: string; at: string; error?: string; calls: ChatCall[]; rkey?: string }

export interface ChatView {
  agent: string
  /** The signed-in account's DID the page was made for: its calls send it back, so a switch in another tab is caught. */
  viewer?: string
  /** It runs as the signed-in owner's own account (isOwnAccountAgent). */
  you?: boolean
  /** What it's called: its display name, or (unset) its name. */
  displayName?: string
  handle: string
  model: string
  /** Models the service can call, for the picker. */
  models: { provider: string; id: string; name: string; cost?: { input: number; output: number }; connection?: Connection; /** It takes images. */ image?: boolean; /** Reasoning levels it supports, for models that reason. */ levels?: string[] }[]
  /** How hard the shown model reasons in this thread (pi's thinking level). */
  reasoning?: string
  /** This owner's favorites, shared across agents and browsers. Values are provider/model IDs. */
  favoriteModels?: string[]
  /** The models Languid picks (LANGUID_HOUSE_MODELS), first in the picker. */
  houseModels?: string[]
  /** The service can transcribe speech, so the composer shows its mic. */
  voice?: boolean
  /** Auto approvals (src/auto-approve.ts): on, or off because the owner is out of credit. */
  autoApproval?: 'on' | 'no_credit'
  /** Someone outside Languid writes in this thread (src/thread-origin.ts): its runs never go on Allow all (Auto instead). */
  outside?: boolean
  /** Models this owner picked lately, newest first. Values are provider/model IDs. */
  recentModels?: string[]
  /** Tools that run on a computer without asking: its ai.languid.computer.permissions records. */
  alwaysAllowed?: { computer: string; tool: string }[]
  /** The agent's permissions mode (its config's approval); absent, ask. */
  approval?: 'ask' | 'allow' | 'auto'
  computers: { name: string; online: boolean }[]
  threads: { rkey: string; title: string; name: string; preview: string; updatedAt: string; awaiting?: boolean }[]
  /** The thread shown, or undefined for a new one. */
  thread?: string
  items: ChatItem[]
  /** Items left out from the start of a long thread. */
  hidden: number
  /** The thread's last run was cut off by a restart, with calls that never finished: chat.js can pick it up. 'pending': the service is about to resume it on its own. */
  interrupted?: boolean | 'pending'
  /** Tasks started in this thread whose results haven't come back yet: the page waits for them. */
  tasks?: number
  /** A run still going on this thread: render its calls and approvals, then poll from `since`. */
  run?: { id: string; since: number; calls?: ChatCall[]; approvals: { id: string; tool: string; arguments: string; computer?: string; always?: { command?: string; service?: string; domain?: string; mcp?: boolean }; mcp?: { server: string; tool: string; where: string; local?: boolean } }[] }
  /** Another run of this agent's, on another thread. */
  budget?: { budgetUsd: number; spentUsd: number }
  /** How Machine cards and lines show times, models and cost (src/machine-card.ts). */
  machineCard?: MachineCardContext
  /** Machines set up from this thread, each shown after the call it came from. */
  machineLines?: MachineLine[]
  /** What this thread's runs have cost in credit, for the details panel. */
  spentUsd?: number
  /** The agent's MCP servers, for the details panel: its name, and whether the owner needs to sign in to it. */
  tools?: { slug: string; name: string; signedOut?: boolean }[]
}

/** pi's thinking levels, as the model picker names them. */
const REASONING_LABEL: Record<string, string> = { off: 'Off', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-high', max: 'Max' }

/** Tool output shown in a transcript is cut to this many characters. */
const OUTPUT_SHOWN = 4000

/** Longest intention a call's label shows. */
const INTENTION_SHOWN = 160

const parseArgs = (args: string): Record<string, unknown> | undefined => {
  try {
    const a = JSON.parse(args)
    return a && typeof a === 'object' && !Array.isArray(a) ? a : undefined
  } catch {
    return undefined
  }
}

/**
 * The call_intention a call states (see tools.ts), on one line and cut to length; undefined for
 * calls without one, such as those recorded before tools had it. It's the agent's own words: shown
 * as a label, never in place of what the call does.
 */
export function callIntention(args: string): string | undefined {
  const v = parseArgs(args)?.call_intention
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  if (!t) return undefined
  return t.length > INTENTION_SHOWN ? `${t.slice(0, INTENTION_SHOWN - 1)}…` : t
}

/**
 * The methods an xrpc script calls, by NSID, in order and each once: `tools.app_bsky_actor_getProfile(`
 * reads as app.bsky.actor.getProfile, and a general call names its method in `nsid`. chat.js has the same.
 */
export function scriptMethods(code: string): string[] {
  const out: string[] = []
  for (const m of code.matchAll(/tools\.([a-z][a-z0-9-]*(?:_[a-zA-Z0-9-]+){2,})\s*\(|\bnsid\s*:\s*['"`]([a-zA-Z0-9.-]+)['"`]/g)) {
    const nsid = m[1] ? m[1].replace(/_/g, '.') : m[2]
    if (nsid === 'ai.languid.xrpc.call' || out.includes(nsid)) continue
    out.push(nsid)
  }
  return out
}

/** A tool call's arguments in one line: the command for bash, the path for file tools, else the JSON. */
export function callSummary(tool: string, args: string): string {
  let shown = args
  const a = parseArgs(args)
  if (a) {
    const { call_intention: _i, ...rest } = a
    if (tool === 'bash' && typeof a.command === 'string') shown = a.command
    else if (tool === 'send_message' && typeof a.text === 'string') shown = a.text
    else if (tool === 'feedback' && typeof a.text === 'string') shown = a.text
    else if (tool === 'feedback_share') shown = 'Share error reports and feedback with the Languid maintainer'
    else if (typeof a.path === 'string') shown = a.path
    else if (typeof a.label === 'string') shown = a.label
    else if (typeof a.query === 'string') shown = a.query
    else if (typeof a.url === 'string') shown = a.url
    else if ((tool === 'task' || tool === 'notify') && typeof a.title === 'string') shown = a.title
    else if (tool === 'xrpc' && typeof a.code === 'string') shown = scriptMethods(a.code).join(', ') || a.code
    else shown = JSON.stringify(rest)
  }
  shown = shown.replace(/\s+/g, ' ').trim()
  return shown.length > 120 ? `${shown.slice(0, 119)}…` : shown
}

/** What a call does, in full: the whole command for bash, else its arguments but the intention, indented. */
export function callDetail(tool: string, args: string): string {
  const a = parseArgs(args)
  if (!a) return args
  if (tool === 'bash' && typeof a.command === 'string') return a.command
  if (tool === 'send_message' && typeof a.text === 'string') return a.text
  if (tool === 'feedback' && typeof a.text === 'string') return a.text
  if (tool === 'xrpc' && typeof a.code === 'string') return a.code
  const sc = tool === REQUEST_SCOPES ? scopeChangeView(args) : undefined
  if (sc) return `${sc.lines.join('\n')}${sc.reason ? `\n\nWhy: ${sc.reason}` : ''}\n\n${sc.scopes.join('\n')}`
  const x = tool === XRPC_CALL ? xrpcCallView(args) : undefined
  if (x) return `${x.nsid} · ${xrpcCallWhere(x)}${x.lines ? `\n${x.lines}` : ''}`
  if (tool === 'feedback_share') return 'Lets the Languid maintainer read this agent\'s error reports and feedback. Memory and messages stay private. Stop sharing any time in the agent\'s settings.'
  const { call_intention: _i, ...rest } = a
  // A Machine question's card fields are for the chat's card; elsewhere it reads as words.
  if (rest.kind === 'machine') {
    delete rest.kind
    delete rest.fields
  }
  // Plain values read as themselves: one alone (a URL), or one "name: value" per line. Anything nested stays JSON.
  const keys = Object.keys(rest)
  if (keys.length && keys.every((k) => ['string', 'number', 'boolean'].includes(typeof rest[k]))) {
    return keys.length === 1 ? String(rest[keys[0]]) : keys.map((k) => `${k}: ${rest[k]}`).join('\n')
  }
  return JSON.stringify(rest, null, 2)
}

const clip = (s: string) => (s.length > OUTPUT_SHOWN ? `${s.slice(0, OUTPUT_SHOWN)}\n… (${s.length - OUTPUT_SHOWN} more characters)` : s)

// ---- diffs -----------------------------------------------------------------

/**
 * One line of a diff: unchanged (' '), added ('+') or removed ('-'), as spans of text with the
 * changed words marked; or a fold ('…') standing for that many unchanged lines.
 */
export type DiffLine = [' ' | '+' | '-', [text: string, changed: boolean][]] | ['…', number]

/** What a call would do to a file, as a diff: one hunk per replacement. */
export interface FileChange {
  path: string
  hunks: DiffLine[][]
  added: number
  removed: number
}

/** Unchanged lines kept next to a change; longer runs fold. */
const DIFF_CONTEXT = 3
/** Lines longer than this aren't compared word by word. */
const WORD_DIFF_MAX = 2000

/** A removed line and the added line in its place, with the changed words marked, if enough stayed the same to be worth it. */
function wordPair(del: string, add: string): [DiffLine, DiffLine] {
  const plain: [DiffLine, DiffLine] = [['-', [[del, false]]], ['+', [[add, false]]]]
  if (del.length > WORD_DIFF_MAX || add.length > WORD_DIFF_MAX) return plain
  const parts = diffWordsWithSpace(del, add)
  const same = parts.reduce((n, p) => (p.added || p.removed ? n : n + p.value.length), 0)
  if (same < 0.4 * Math.max(del.length, add.length)) return plain
  return [
    ['-', parts.filter((p) => !p.added).map((p) => [p.value, !!p.removed])],
    ['+', parts.filter((p) => !p.removed).map((p) => [p.value, !!p.added])],
  ]
}

/** Long runs of unchanged lines fold, keeping DIFF_CONTEXT lines next to each change. */
function fold(lines: DiffLine[]): DiffLine[] {
  const out: DiffLine[] = []
  for (let i = 0; i < lines.length; ) {
    if (lines[i][0] !== ' ') {
      out.push(lines[i++])
      continue
    }
    let j = i
    while (j < lines.length && lines[j][0] === ' ') j++
    const head = i > 0 ? DIFF_CONTEXT : 0
    const tail = j < lines.length ? DIFF_CONTEXT : 0
    const hidden = j - i - head - tail
    if (hidden >= 2) out.push(...lines.slice(i, i + head), ['…', hidden], ...lines.slice(j - tail, j))
    else out.push(...lines.slice(i, j))
    i = j
  }
  return out
}

/** The lines of a text, without a split-off empty last line. */
const linesOf = (s: string) => s.replace(/\n$/, '').split('\n')

/** A line diff of two texts, removed lines before added ones, changed words marked where lines pair up. */
export function diffText(before: string, after: string): DiffLine[] {
  // Both end in a newline, so a last line without one still compares equal to itself.
  const parts = diffLines(`${before}\n`, `${after}\n`, { timeout: 200 }) ?? [
    { value: `${before}\n`, removed: true, added: false, count: 0 },
    { value: `${after}\n`, added: true, removed: false, count: 0 },
  ]
  const out: DiffLine[] = []
  let dels: string[] = []
  let adds: string[] = []
  const flush = () => {
    const pairs = dels.map((d, i) => (i < adds.length ? wordPair(d, adds[i]) : undefined))
    for (let i = 0; i < dels.length; i++) out.push(pairs[i]?.[0] ?? ['-', [[dels[i], false]]])
    for (let i = 0; i < adds.length; i++) out.push(pairs[i]?.[1] ?? ['+', [[adds[i], false]]])
    dels = []
    adds = []
  }
  for (const p of parts) {
    const lines = linesOf(p.value)
    if (p.removed) dels.push(...lines)
    else if (p.added) adds.push(...lines)
    else {
      flush()
      for (const l of lines) out.push([' ', [[l, false]]])
    }
  }
  flush()
  return fold(out)
}

/** An edit call's replacements, read as leniently as pi's edit tool reads them (a JSON string, a lone object, or legacy oldText/newText). */
function replacements(a: Record<string, unknown>): { oldText: string; newText: string }[] {
  let e: unknown = a.edits
  if (typeof e === 'string') {
    try {
      e = JSON.parse(e)
    } catch {
      e = undefined
    }
  }
  const list = (Array.isArray(e) ? e : e && typeof e === 'object' ? [e] : []).filter(
    (x): x is { oldText: string; newText: string } => !!x && typeof x.oldText === 'string' && typeof x.newText === 'string',
  )
  if (typeof a.oldText === 'string' && typeof a.newText === 'string') list.push({ oldText: a.oldText, newText: a.newText })
  return list
}

/**
 * What a file-changing call would do, as a diff: edit (and block_replace) as each replacement's
 * before and after, write as its whole content added. Undefined for other calls, and for
 * arguments that don't parse.
 */
export function callChange(tool: string, args: string): FileChange | undefined {
  const a = parseArgs(args)
  if (!a) return undefined
  let path: unknown
  let hunks: DiffLine[][]
  if (tool === 'write' && typeof a.content === 'string') {
    path = a.path
    hunks = [linesOf(a.content).map((l): DiffLine => ['+', [[l, false]]])]
  } else if (tool === 'edit' || tool === 'block_replace') {
    path = tool === 'edit' ? a.path : typeof a.label === 'string' ? `block ${a.label}` : undefined
    hunks = replacements(a).map((r) => diffText(r.oldText, r.newText))
  } else return undefined
  if (typeof path !== 'string' || !hunks.length) return undefined
  const count = (k: string) => hunks.reduce((n, h) => n + h.filter((l) => l[0] === k).length, 0)
  return { path, hunks, added: count('+'), removed: count('-') }
}

const DIFF_KIND = { ' ': 'ctx', '+': 'add', '-': 'del' } as const

/** A change as markup: the file and its counts, then each hunk's lines. chat.js builds the same in changeNode. */
export function changeHtml(c: FileChange): string {
  const cut = c.path.lastIndexOf('/') + 1
  const line = (l: DiffLine) =>
    l[0] === '…'
      ? `<div class="dl fold"><span class="dg"></span><span class="dt">${l[1]} unchanged lines</span></div>`
      : `<div class="dl ${DIFF_KIND[l[0]]}"><span class="dg">${l[0]}</span><span class="dt">${l[1].map(([t, ch]) => (ch ? `<mark>${esc(t)}</mark>` : esc(t))).join('')}</span></div>`
  return (
    `<div class="diff"><div class="diff-head"><span class="diff-path"><span class="dir">${esc(c.path.slice(0, cut))}</span>${esc(c.path.slice(cut))}</span>` +
    `<span class="diff-n"><span class="a">+${c.added}</span> <span class="r">−${c.removed}</span></span></div>` +
    c.hunks.map((h) => `<div class="diff-hunk">${h.map(line).join('')}</div>`).join('') +
    `</div>`
  )
}

/**
 * A call's one-line label: its intention, then the tool and computer; a call without an intention
 * shows the tool and its arguments instead. chat.js builds the same markup.
 */
/** "List the files" as it reads after "scout would like to": a leading capital lowered, unless it starts an acronym. */
export const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s)

/**
 * A call's one-line label: its intention, then the tool and computer; a call without an intention
 * shows its arguments instead. A dot before it shows its state. chat.js builds the same markup.
 */
function callLabel(tool: string, args: string, computer?: string, state = 'running', why?: string): string {
  const intention = callIntention(args)
  const shown = intention ? '' : callSummary(tool, args)
  const where = computer ? ` · ${esc(computer)}` : ''
  return (
    `<span class="dot" role="img" aria-label="${state}"></span>` +
    (intention ? `<span class="what">${esc(intention)}</span>` : `<span class="what">${shown ? `<code>${esc(shown)}</code>` : ''}</span>`) +
    ` <span class="tool-name">${toolLabel(tool)}${where}${why ? ` · <span class="why">${esc(why)}</span>` : ''}${(state === 'running' || state === 'needs approval') ? '<span class="call-running" aria-hidden="true"> · Running</span>' : ''}</span>`
  )
}

/** Tools whose result is a note to the agent only (wait_for_owner's "Marked: …"): the chat shows the call, not that note, unless it failed. chat.js has the same. */
export const AGENT_ONLY_OUTPUT: ReadonlySet<string> = new Set(['wait_for_owner', 'dismiss'])
const shownOutput = (tool: string, output: string | undefined, isError?: boolean) => (output === undefined || (AGENT_ONLY_OUTPUT.has(tool) && !isError) ? '' : output)

/** Tools whose names mean nothing to a person, in plain words; any other tool shows its own name. chat.js has the same. */
export const TOOL_LABEL: Record<string, string> = {
  xrpc: 'ATProto', web_fetch: 'Web page', web_search: 'Web search', send_message: 'Message', notify: 'Notification', task: 'Task',
  block_read: 'Memory', block_append: 'Memory', block_replace: 'Memory', block_rewrite: 'Memory', block_create: 'Memory', block_pin: 'Memory',
}
const toolLabel = (tool: string) => (TOOL_LABEL[tool] ? esc(TOOL_LABEL[tool]) : `<code>${esc(tool)}</code>`)

/** Why a call failed, in one short line, for its folded line. chat.js has the same. */
export function failReason(output?: string): string {
  const t = errorHead(output ?? '').split('\n')[0].replace(/^Error:\s*/i, '').trim()
  return t.length > 60 ? `${t.slice(0, 59)}…` : t
}

/** Web addresses in a question, without the scheme and cut short: the full address is in the detail under it. chat.js has the same. */
export const clipUrls = (s: string) => s.replace(/https?:\/\/(\S+)/g, (_, rest: string) => (rest.length > 48 ? `${rest.slice(0, 47)}…` : rest))

/** What a call does: a diff for calls that change a file, else its detail. */
export function argsHtml(tool: string, args: string, cls?: string): string {
  const change = callChange(tool, args)
  return change ? changeHtml(change) : `<pre${cls ? ` class="${cls}"` : ''}>${esc(callDetail(tool, args))}</pre>`
}

const callState = (c: ChatCall) => (c.activity === 'awaiting' ? ' awaiting' : c.activity === 'running' ? ' live' : c.output === undefined ? '' : c.isError ? ' err' : ' ok')
const callStateLabel = (c: ChatCall) => (c.activity === 'awaiting' ? 'needs approval' : c.activity === 'running' ? 'running' : c.output === undefined ? 'no result' : c.isError ? 'failed' : 'done')

/** A `task` call's thread, from its result (docs/agents.md; "Helper thread" before v210). chat.js finds it the same way. */
export const taskThread = (tool: string, output?: string) => (tool === 'task' ? /(?:^|\n)(?:Task|Helper) thread: ([a-z0-9]+)\s*$/.exec(output ?? '')?.[1] : undefined)

function callHtml(c: ChatCall): string {
  const task = taskThread(c.tool, c.output)
  return (
    `<details class="tool${callState(c)}" data-id="${esc(c.id)}"><summary>${callLabel(c.tool, c.arguments, c.computer, callStateLabel(c), c.isError && c.output !== undefined && !c.activity ? failReason(c.output) : undefined)}</summary>` +
    `<div class="io">${argsHtml(c.tool, c.arguments, 'args')}<pre class="out">${esc(clip(shownOutput(c.tool, c.output, c.isError)))}</pre>` +
    (task ? `<p class="task-link"><a href="?thread=${esc(task)}">Open thread</a></p>` : '') +
    `</div></details>`
  )
}

/** Calls in a row of one tool that failed with the same error, as runs (each run one or more calls). */
export function repeatedFailures(calls: ChatCall[]): ChatCall[][] {
  const runs: ChatCall[][] = []
  const key = (c: ChatCall) => (c.isError && c.output !== undefined && !c.activity ? `${c.tool}\n${errorHead(c.output)}` : undefined)
  for (const c of calls) {
    const prev = runs[runs.length - 1]
    const k = key(c)
    if (prev && k && key(prev[0]) === k) prev.push(c)
    else runs.push([c])
  }
  return runs
}

/** A run of calls that failed the same way: one line, "failed N times", that opens to each call. */
function repeatHtml(run: ChatCall[]): string {
  if (run.length === 1) return callHtml(run[0])
  const last = run[run.length - 1]
  return (
    `<details class="calls err repeat"><summary><span class="latest">${callLabel(last.tool, last.arguments, last.computer, 'failed', failReason(last.output))}</span>` +
    `<span class="count"><span class="fails">failed ${run.length} times</span></span></summary><div class="list">${run.map(callHtml).join('')}</div></details>`
  )
}

/** The question about one call: the agent's intention in its own words, where it runs, and the exact command. chat.js renders the same markup. */
/** "Always allow": this call, and from now on the rule it offers (a bash command, tool on a computer, or ATProto service). */
const serviceDisplay = (s: string) => (s === 'pds' ? 'your agent’s own account' : s.startsWith('did:web:') ? s.slice('did:web:'.length) : s)
const alwaysButton = (agent: string, tool: string, computer: string | undefined, always: { command?: string; service?: string; xrpc?: string; domain?: string; mcp?: boolean }) => {
  if (always.xrpc) return `<button type="button" data-approve="always" title="${esc(`Allow, and from now on let ${agent} call ${always.xrpc} without asking`)}">Always allow <code>${esc(always.xrpc)}</code></button>`
  if (always.mcp) return `<button type="button" data-approve="always" title="${esc(`Allow, and from now on let ${agent} run ${tool} without asking`)}">Always allow</button>`
  if (always.service) {
    const label = serviceDisplay(always.service)
    return `<button type="button" data-approve="always" title="${esc(`Allow, and from now on let ${agent} make authenticated XRPC calls to ${label} without asking`)}">Always allow <code>${esc(label)}</code></button>`
  }
  if (always.domain) return `<button type="button" data-approve="always" title="${esc(`Allow, and from now on let ${agent} read ${always.domain} without asking`)}">Always allow <code>${esc(always.domain)}</code></button>`
  const command = always.command
  return `<button type="button" data-approve="always" title="${esc(`Allow, and from now on let ${agent} run ${command ? `“${command}”` : tool} on ${computer} without asking`)}">${command ? `Always allow <code>${esc(command)}</code>` : 'Always allow'}</button>`
}

/** More access for an agent on its owner's account (scope-change.ts): each request in words, the reason, then the scopes themselves. The Inbox shows the same. */
export function scopeQuestionHtml(who: string, args: string): string | undefined {
  const v = scopeChangeView(args)
  if (!v) return undefined
  const { q, sub } = scopeQuestion(who, v.ask)
  return (
    `<p class="q">${esc(q)}</p>` +
    `<p class="sub">${esc(sub)}</p>` +
    (v.reason ? `<p class="said">${esc(v.reason)}</p>` : '') +
    `<pre>${esc(v.lines.join('\n'))}</pre>` +
    `<details class="raw"><summary>Details</summary><p class="sub scopes">${v.scopes.map((x) => `<code>${esc(x.replace(/%23/g, '#'))}</code>`).join('<br>')}</p></details>`
  )
}

/** An XRPC call's question: "cameron.stream would like to call app.bsky.feed.getActorLikes", where, the agent's reason, then its parameters. The Inbox shows the same. */
export function xrpcQuestionHtml(who: string, x: XrpcCallView): string {
  const said = x.intention && x.intention.length > INTENTION_SHOWN ? `${x.intention.slice(0, INTENTION_SHOWN - 1)}…` : x.intention
  return (
    `<p class="q">${esc(who)} would like to call <code>${esc(x.nsid)}</code></p>` +
    `<p class="sub">${esc(xrpcCallWhere(x))}</p>` +
    (said ? `<p class="said">${esc(said)}</p>` : '') +
    (x.lines ? `<pre>${esc(x.lines)}</pre>` : '')
  )
}

/** What an MCP call's card says under the question: the server, the tool, and who it acts as. */
export const mcpSub = (m: { server: string; tool: string; where: string; local?: boolean }) =>
  m.local ? `${esc(m.tool)} · MCP server ${esc(m.where)}` : `${esc(m.server)} · ${esc(m.tool)} · acts as you on ${esc(m.where)}`

export function approvalHtml(run: string, agent: string, a: { id: string; tool: string; arguments: string; record?: CardNode; computer?: string; always?: { command?: string; service?: string; xrpc?: string; domain?: string; mcp?: boolean }; mcp?: { server: string; tool: string; where: string; local?: boolean } }, machine?: MachineCardContext, base?: string): string {
  // An agent's Machine create or update is a Machine card (src/machine-card.ts).
  const card = machine && machineCardHtml(run, a, machine)
  if (card) return card
  // An eval-verified change proposal is a Change card with service-verified proof (src/change-card.ts).
  const change = changeCardHtml(run, base ?? agentBase(agent), a)
  if (change) return change
  const intention = callIntention(a.arguments)
  // An XRPC call: the method it calls, where, the agent's reason, and its parameters (xrpcQuestionHtml).
  const xrpc = a.tool === XRPC_CALL ? xrpcCallView(a.arguments) : undefined
  const scopes = a.record ? toHtml(a.record) : a.tool === REQUEST_SCOPES ? scopeQuestionHtml(agent, a.arguments) : undefined
  return (
    `<div class="approval" data-id="${esc(a.id)}" data-run="${esc(run)}"><p class="need">${ICON_NEEDS_YOU}Needs you</p>` +
    (scopes ??
      (xrpc
      ? xrpcQuestionHtml(agent, xrpc)
      : `<p class="q">${esc(agent)} would like to ${intention ? esc(clipUrls(lowerFirst(intention))) : `run ${esc(a.tool)}`}</p>` +
        `<p class="sub">${a.mcp ? mcpSub(a.mcp) : `${esc(TOOL_LABEL[a.tool] ?? a.tool)}${a.computer ? ` on ${esc(a.computer)}` : ''}`}</p>` +
        argsHtml(a.tool, a.arguments))) +
    `<div class="buttons"><button type="button" class="yes" data-approve="yes">Allow</button>` +
    (a.always && (a.computer || a.always.service || a.always.xrpc || a.always.domain || a.always.mcp) ? alwaysButton(agent, a.tool, a.computer, a.always) : '') +
    `<button type="button" data-approve="no">Deny</button></div></div>`
  )
}

/**
 * A thread a restart cut off. The service resumes such runs on its own after a restart ('pending'),
 * and chat.js asks for it straight away (POST resume) so the page follows along; otherwise a quiet
 * Continue does it. chat.js makes the same.
 */
const resumeHtml = (agent: string, pending: boolean) =>
  pending
    ? `<div class="resume" data-pending><p>Languid restarted. ${esc(agent)} is picking up from there.</p></div>`
    : `<div class="resume"><p>${esc(agent)} stopped when Languid restarted.</p><button type="button" data-resume>Continue</button></div>`

const THUMB_UP = 'M7 11v9H4v-9zM7 11l4-8a2 2 0 0 1 3 2l-1 5h6a2 2 0 0 1 2 2.3l-1.3 6A2 2 0 0 1 17.7 20H7'
const THUMB_DOWN = 'M7 13V4H4v9zM7 13l4 8a2 2 0 0 0 3-2l-1-5h6a2 2 0 0 0 2-2.3l-1.3-6A2 2 0 0 0 17.7 4H7'

/** 👍/👎 under a reply: either one saves this moment as a standard, an eval case (docs/evals.md). Then copy, for the reply's text. chat.js makes the same for live replies. */
export function feedbackHtml(rkey: string): string {
  return (
    `<div class="feedback" data-message="${esc(rkey)}">` +
    `<button type="button" data-verdict="good" aria-label="Good reply" title="Good reply">${ICON_UP}</button>` +
    `<button type="button" data-verdict="bad" aria-label="Bad reply" title="Bad reply">${ICON_DOWN}</button>` +
    `<button type="button" data-copy aria-label="Copy reply" title="Copy">${ICON_COPY}</button></div>`
  )
}

/**
 * A task's result as it woke this thread: one line saying how it ended, with its thread, opening to
 * its reply. The agent answers it in its next message. chat.js shows nothing of its own: the page
 * reloads when a result comes in.
 */
export function taskResultHtml(t: { thread: string; title: string; outcome: 'finished' | 'stopped' | 'failed'; reply: string; why?: string }): string {
  const state = t.outcome === 'finished' ? 'ok' : 'err'
  const said = t.outcome === 'finished' ? 'Task finished' : t.outcome === 'stopped' ? 'Task stopped' : 'Task failed'
  const label = t.outcome === 'finished' ? 'done' : 'failed'
  return (
    `<details class="tool task-result ${state}" data-task="${esc(t.thread)}"><summary><span class="dot" role="img" aria-label="${label}"></span>` +
    `<span class="what">${said}: ${esc(t.title)}</span> <a class="task-open" href="?thread=${esc(t.thread)}">Open thread</a></summary>` +
    `<div class="io">${t.why ? `<p class="why">${esc(t.why)}</p>` : ''}${t.reply ? `<div class="msg assistant">${esc(t.reply)}</div>` : '<p class="why">No reply.</p>'}</div></details>`
  )
}

/** Sent: a paper plane, over a message the agent sent somewhere else. */
const ICON_SENT = ICON_NAV('<path d="M19.5 4.5 10 14"/><path d="M19.5 4.5 14 19.5l-4-5.5-5.5-4z"/>')

/**
 * Where send_message says a message went, for the line over it: "Discord · #general", "Telegram · your
 * direct messages", or just "Sent" (a result from before results said where). chat.js has the same.
 */
export function sentPlace(output: string): string {
  const t = output.trim()
  const m = /^Sent on (Discord|Telegram)(?: in (.+?))?\.$/.exec(t)
  if (m) return m[2] ? `${m[1]} · ${m[2]}` : m[1]
  const old = /^sent to (.+)$/.exec(t)
  if (!old) return 'Sent'
  if (old[1] === 'your owner on Telegram') return 'Telegram · your direct messages'
  return old[1].startsWith('#') || old[1] === 'your DMs' ? `Discord · ${old[1]}` : old[1]
}

/** Received: an arrow into a tray, over a post that came from a chat app. */
const ICON_RECEIVED = ICON_NAV('<path d="M12 4.5v9M8 10l4 4 4-4"/><path d="M4.5 13.5v4.5a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-4.5"/>')

const CHANNEL_APPS: Record<string, string> = { bluesky: 'Bluesky', discord: 'Discord', telegram: 'Telegram', colibri: 'Colibri' }

/** A post's time, in UTC until the page puts it in the viewer's zone. */
const postTime = (iso: string) => `<time datetime="${esc(iso)}">${esc(iso.slice(0, 16).replace('T', ' '))} UTC</time>`

/** A turn that came from a chat app, drawn as that app's post: where it came from, who wrote it, when, and what came before it. */
export function channelPostHtml(p: ChannelPost): string {
  const name = (a: ChannelPost['author']) => `<span class="ch-name">${esc(a.name)}</span>`
  const earlier = p.earlier.length
    ? `<details class="ch-earlier"><summary>${p.earlier.length} earlier</summary>${p.earlier.map((e) => `<p class="ch-row">${name(e.author)}${esc(e.text)}</p>`).join('')}</details>`
    : ''
  const handle = p.author.handle && p.author.handle !== p.author.name ? `<span class="ch-handle">@${esc(p.author.handle)}</span>` : ''
  const time = p.at ? (p.url ? `<a class="ch-time" href="${esc(p.url)}" target="_blank" rel="noopener">${postTime(p.at)}</a>` : `<span class="ch-time">${postTime(p.at)}</span>`) : ''
  return (
    `<div class="ch-post"><p class="sent-to">${ICON_RECEIVED}<span>${esc(CHANNEL_APPS[p.app] ?? p.app)}</span></p>` +
    `<div class="ch-card">${earlier}<p class="ch-by">${name(p.author)}${handle}${time}</p><p class="ch-text">${esc(p.text)}</p></div></div>`
  )
}

/** A message the agent sent on Discord or Telegram, shown as a reply with where it went over it. chat.js builds the same. */
export function sentHtml(c: ChatCall): string {
  if (c.tool !== 'send_message' || c.output === undefined || c.isError) return ''
  const text = parseArgs(c.arguments)?.text
  if (typeof text !== 'string' || !text.trim()) return ''
  return `<div class="sent-msg" data-id="${esc(c.id)}"><p class="sent-to">${ICON_SENT}<span>${esc(sentPlace(c.output))}</span></p><div class="msg assistant">${esc(text)}</div></div>`
}

/** Inside a work fold's dot: the wrench, and the spinner that takes its place while the work runs (CSS shows one). chat.js uses the same. */
const WORK_ICON = ICON_WRENCH + ICON_SPIN
/** After a work fold's count: the chevron that turns as it opens. */
const WORK_CHEVRON = ICON_NAV('<path d="M9 6l6 6-6 6"/>').replace('<svg ', '<svg class="chev" ')

/** A step in a turn's work: something the agent said on the way, or calls made in a row. */
type WorkStep = { text: string } | { calls: ChatCall[] }

/** What a call is for, in its folded line's words. */
const callWhat = (c: ChatCall) => callIntention(c.arguments) ?? callSummary(c.tool, c.arguments)

/**
 * A turn's work, folded into one line: while it runs, the step running now, else the latest one (Working
 * before the first); after, "Done" and how
 * many steps. Open, what it said on the way and every call hang off a hairline. chat.js keeps it current
 * (refreshWork). No clock: Languid never adds time pressure.
 */
function workHtml(steps: WorkStep[], working: string, live: boolean): string {
  const calls = steps.flatMap((s) => ('calls' in s ? s.calls : []))
  const fails = calls.filter((c) => c.isError).length
  const running = calls.findLast((c) => c.activity === 'running')
  const latest = calls.at(-1)
  // Done, it names the work by its latest step, in the agent's own words (Cameron, 2026-12-05: a plain summary, not "Done").
  const what = live ? (running ? callWhat(running) : calls.some((c) => c.activity === 'awaiting') ? 'Waiting for you' : latest ? callWhat(latest) : working) : latest ? callWhat(latest) : 'Done'
  const state = live ? 'live' : 'ok'
  const label = live ? 'running' : 'done'
  const trail = steps.map((s) => ('calls' in s ? repeatedFailures(s.calls).map(repeatHtml).join('') : `<div class="msg assistant note">${esc(s.text)}</div>`)).join('')
  return (
    `<details class="work ${state}"><summary><span class="dot" role="img" aria-label="${label}">${WORK_ICON}</span>` +
    `<span class="what">${esc(what)}</span><span class="count">${calls.length} ${calls.length === 1 ? 'step' : 'steps'}${fails ? ` · <span class="fails">${fails} failed</span>` : ''}</span>${WORK_CHEVRON}</summary>` +
    `<div class="trail">${trail}</div></details>`
  )
}

/**
 * A transcript, turn by turn. Each turn's work (everything up to its last call) folds into one line; what
 * the agent said after its last call is the reply, the only thing with 👍/👎 and copy. Failures happen
 * all the time: the fold counts them and stays closed (Cameron, 2026-11-27).
 */
function itemsHtml(items: ChatItem[], live: ChatCall[] = [], after: (call: string) => string = () => '', working = workingLabel('Your agent'), active = false): string {
  const running = new Map(live.map((c) => [c.id, c]))
  let html = ''
  let steps: (WorkStep & { rkey?: string })[] = []
  let errors: string[] = []
  const pushCalls = (calls: ChatCall[]) => {
    const prev = steps[steps.length - 1]
    if (prev && 'calls' in prev) prev.calls.push(...calls)
    else steps.push({ calls: [...calls] })
  }
  const flushTurn = (last: boolean) => {
    // The active run is authoritative. A running call may be outside the saved transcript window.
    if (last && running.size) pushCalls([...running.values()])
    const liveTurn = last && active
    const lastCall = steps.findLastIndex((s) => 'calls' in s)
    const work = steps.slice(0, lastCall + 1)
    const said = steps.slice(lastCall + 1) as { text: string; rkey?: string }[]
    // Each run of calls folds into one line; what the agent said between them stays out, between the folds (Cameron,
    // 2026-12-03: "useful information that was hidden in the work block"). Only the last fold of a live turn is live.
    work.forEach((s, i) => {
      if (!('calls' in s)) {
        html += `<div class="msg assistant">${esc(s.text)}</div>`
        return
      }
      // A Machine set up from one of these calls follows its fold (machineLineHtml).
      // Messages sent on Discord or Telegram read as replies after it, with where they went.
      html += workHtml([s], working, liveTurn && i === lastCall) + s.calls.map(sentHtml).join('') + s.calls.map((c) => after(c.id)).join('')
    })
    said.forEach((s, i) => {
      html += `<div class="msg assistant">${esc(s.text)}</div>` + (i === said.length - 1 && s.rkey ? feedbackHtml(s.rkey) : '')
    })
    html += errors.map((e) => `<p class="error">${esc(e)}</p>`).join('')
    steps = []
    errors = []
  }
  for (const item of items) {
    if (item.role === 'user') {
      flushTurn(false)
      if (item.task) {
        html += taskResultHtml(item.task)
        continue
      }
      if (item.images?.length) html += `<div class="pics">${item.images.map((src) => `<img src="${esc(src)}" alt="Image sent with the message" loading="lazy">`).join('')}</div>`
      if (item.channel) html += channelPostHtml(item.channel)
      else if (item.text) html += `<div class="msg user"><span class="who">${esc(item.from ?? 'You')}</span>${esc(item.text)}</div>`
      continue
    }
    if (item.text) steps.push({ text: item.text, rkey: item.rkey })
    if (item.error) errors.push(item.error)
    const calls = item.calls.map((c) => {
      const now = running.get(c.id) ?? c
      running.delete(c.id)
      return now
    })
    if (calls.length) pushCalls(calls)
  }
  flushTurn(true)
  return html
}

/** Small stroked icons for the composer, drawn in the text color. */
const icon = ICON_NAV
const ICON_SEND = icon('<path d="M12 19V5.5M6.5 11 12 5.5l5.5 5.5"/>')
/** Send's arrow turned down: the chat's "Jump to latest". */
const ICON_LATEST = icon('<path d="M12 5v13.5M6.5 13l5.5 5.5 5.5-5.5"/>')
const ICON_MIC = icon('<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M6 11.5a6 6 0 0 0 12 0M12 17.5v3"/>')
const ICON_STOP = icon('<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/>')
const ICON_MODEL = icon('<path d="M12 4.5c.6 3.6 2.4 5.4 6 6-3.6.6-5.4 2.4-6 6-.6-3.6-2.4-5.4-6-6 3.6-.6 5.4-2.4 6-6z"/><path d="M18 16.5c.2 1.1.8 1.7 1.9 1.9-1.1.2-1.7.8-1.9 1.9-.2-1.1-.8-1.7-1.9-1.9 1.1-.2 1.7-.8 1.9-1.9z"/>')
/** What a saved always-allow rule lets run, in the Permissions menu's words. */
const RULE_WORDS: Record<string, string> = { bash: 'Commands', edit: 'File edits', write: 'New files' }
const ICON_SHIELD = icon('<path d="M12 3.8l6.5 2.6v5.1c0 4-2.8 7-6.5 8.7-3.7-1.7-6.5-4.7-6.5-8.7V6.4z"/><path d="M12 9v3.5"/><circle cx="12" cy="15.4" r=".8" fill="currentColor" stroke="none"/>')
const ICON_COMPUTER = icon('<rect x="4.5" y="5.5" width="15" height="10" rx="1.5"/><path d="M2.5 19h19"/>')
const ICON_CHECK = icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>')
const ICON_RENAME = icon('<path d="M5 19h3.5L18 9.5a2.1 2.1 0 0 0-3-3L5.5 16z"/><path d="M13.5 8l2.5 2.5"/>')
const ICON_SEARCH = icon('<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4 4"/>')
const ICON_PLUS = icon('<path d="M12 5.5v13M5.5 12h13"/>')
/** Archive: a box with its lid. */
export const ICON_ARCHIVE = icon('<rect x="4" y="5" width="16" height="4" rx="1"/><path d="M5.5 9v9a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9M10 13h4"/>')
const ICON_IMAGE = icon('<rect x="4" y="5" width="16" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.5"/><path d="M19.5 15.5 15 11l-8 8"/>')
const ICON_CHEVRON = icon('<path d="M10 7l5 5-5 5"/>')
const ICON_UP = icon(`<path d="${THUMB_UP}"/>`)
const ICON_DOWN = icon(`<path d="${THUMB_DOWN}"/>`)
/** A test's mark wherever a page lists one: thumbs up or down for the owner's feedback, a pencil for one the agent wrote. No emoji (Cameron, 2026-12-03). */
export const VERDICT_ICONS = { good: ICON_UP, bad: ICON_DOWN, agent: ICON_RENAME }
/** A saved case's name less the 👍/👎 it was stored with: pages draw the mark themselves. */
export const plainCaseName = (name: string) => name.replace(/^\s*(👍|👎)\s*/u, '')


/** How long ago, as the thread panel shows it: "now", "5m", "3h", "2d", then the date. */
export function ago(iso: string, now = Date.now()): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const s = Math.max(0, (now - t) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`
  const d = new Date(t)
  const sameYear = d.getUTCFullYear() === new Date(now).getUTCFullYear()
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' })
}

type MenuModel = ChatView['models'][number]
const menuValue = (m: MenuModel) => `${m.provider}/${m.id}`
const menuUsd = (n: number) => `$${Number(n.toFixed(2))}`
function menuOption(value: string, label: string, selected: boolean, lead: string, note: string, image = false) {
  return `<button type="button" role="option" class="opt" data-value="${esc(value)}" data-label="${esc(label)}"${image ? ' data-image' : ''} aria-selected="${selected}">` +
    `${lead}<span class="opt-name">${esc(label)}</span>${note ? `<span class="opt-note">${esc(note)}</span>` : ''}${ICON_CHECK}</button>`
}
/** One model in the menu: the choice, its price, and its favorite star. `extra` rows wait behind Show all. */
function modelRowHtml(m: MenuModel, current: string, favorites: ReadonlySet<string>, extra = false) {
  const value = menuValue(m)
  const favorite = favorites.has(value)
  const cost = m.cost && (m.cost.input || m.cost.output) ? `${menuUsd(m.cost.input)} / ${menuUsd(m.cost.output)}` : ''
  return `<div class="model-row" data-maker="${esc(makerOf(m))}"${m.levels ? ` data-levels="${esc(m.levels.join(' '))}"` : ''}${extra ? ' data-extra' : ''}>` +
    menuOption(value, m.name, value === current, '', cost, !!m.image) +
    `<button type="button" class="model-favorite" data-value="${esc(value)}" aria-pressed="${favorite}" aria-label="${favorite ? 'Remove' : 'Add'} ${esc(m.name)} ${favorite ? 'from' : 'to'} favorites" title="${favorite ? 'Remove from' : 'Add to'} favorites">${favorite ? '★' : '☆'}</button></div>`
}
/**
 * The models the menu lists (the current one too, even if the service can no longer call it) and how many
 * of each connection show before Show all: every one when there are few; none of Languid's own catalog
 * when Languid's picks lead the menu; otherwise the first few.
 */
function modelMenuModels(v: Pick<ChatView, 'models' | 'model' | 'houseModels'>) {
  const current = v.model
  const options: MenuModel[] = v.models.some((m) => menuValue(m) === current)
    ? v.models
    : [{ provider: current.split('/')[0], id: current.slice(current.indexOf('/') + 1), name: current }, ...v.models]
  const byValue = new Map(options.map((m) => [menuValue(m), m]))
  const few = options.length <= 8
  const house = (v.houseModels ?? []).filter((x) => byValue.has(x))
  const cap = (connection: string, n: number) => (few ? n : connection === 'languid' && house.length ? 0 : CONNECTION_SHOWN)
  // A connection's models, less Languid's picks: those are listed once, up top.
  const picked = new Set(house)
  const inConnection = (connection: string) => options.filter((m) => (m.connection ?? 'languid') === connection && !picked.has(menuValue(m)))
  return { options, byValue, few, house, cap, inConnection }
}
/**
 * The rows behind each connection's Show all, by connection id. The chat page leaves them out (Languid's
 * catalog alone runs to hundreds) and chat.js fetches them when the menu first opens.
 */
export function modelMenuRest(v: Pick<ChatView, 'models' | 'model' | 'houseModels' | 'favoriteModels'>): Record<string, string> {
  const { cap, inConnection } = modelMenuModels(v)
  const favorites = new Set(v.favoriteModels ?? [])
  const out: Record<string, string> = {}
  for (const c of CONNECTIONS) {
    const models = inConnection(c.id)
    const rows = models.slice(cap(c.id, models.length)).map((m) => modelRowHtml(m, v.model, favorites, true)).join('')
    if (rows) out[c.id] = rows
  }
  return out
}

/** The chat page: an agent's threads, the one being shown, and a box to talk in. */
export function chatPage(v: ChatView): Page {
  const shown = v.displayName || v.agent
  const base = agentBase(v.agent)
  // The rail (appRail), which the server fills in; the threads are a palette away (⌘K), not a list down the side.
  const panel = `<aside class="app-nav rail" aria-label="Languid">${APP_RAIL}</aside>`
  const threadName = v.threads.find((t) => t.rkey === v.thread)?.name ?? (v.thread ? 'Thread' : 'New thread')
  // A thread with nothing in it yet opens on a greeting that says who it is and what it can reach,
  // in place of the agent heading, so the name and the memory line aren't said twice.
  const fresh = !v.items.length && !v.hidden && !v.run
  // A new thread is just who you're talking to: the box and its pills say the rest.
  const welcome = `<section class="empty" aria-label="New thread"><h2>${esc(shown)}</h2><p class="handle">${esc(v.handle)}</p></section>`
  const log =
    (v.hidden ? `<p class="muted">${v.hidden} earlier messages aren't shown.</p>` : '') +
    (fresh ? welcome : itemsHtml(v.items, v.run?.calls, (call) => (v.machineLines ?? []).filter((m) => m.call === call).map((m) => machineLineHtml(m, base, v.machineCard?.zone ?? 'UTC', v.machineCard?.now ?? Date.now())).join(''), workingLabel(shown, v.you), !!v.run)) +
    (v.run ? v.run.approvals.map((a) => approvalHtml(v.run!.id, agentAskLabel({ name: shown, handle: v.handle, you: v.you }), a, v.machineCard, base)).join('') : '') +
    (v.interrupted ? resumeHtml(shown, v.interrupted === 'pending') : '')
  // The agent's model. The menu opens short: Languid's picks, recent choices and favorites, then the
  // first few models of each account the owner connected. Everything else (all of Languid's catalog)
  // is a search away, or a "Show all" under its group. Choosing one saves the agent's config (chat.js posts it).
  // The current model is listed even if the service can no longer call it, so the pill shows the truth.
  const current = v.model
  const { options, byValue, few, house, cap, inConnection } = modelMenuModels(v)
  const valueOf = menuValue
  const currentName = byValue.get(current)?.name ?? current
  const option = menuOption
  // The model, computer and permissions are rows in the + menu, each opening its own menu. A row's first
  // span is its current choice (chat.js's setChoice writes it).
  const modelPill =
    `<button type="button" class="ctx-btn" id="model" aria-haspopup="listbox" aria-expanded="false" aria-controls="model-menu" data-value="${esc(current)}"${byValue.get(current)?.image ? ' data-image' : ''} ` +
    `data-reasoning="${esc(v.reasoning ?? 'off')}" title="Model">${ICON_MODEL}<span>${esc(currentName)}</span>` +
    `<span class="pill-note"${byValue.get(current)?.levels && v.reasoning && v.reasoning !== 'off' ? '' : ' hidden'}>${esc(REASONING_LABEL[v.reasoning ?? 'off'] ?? '')}</span>${ICON_CHEVRON}</button>`
  const favorites = new Set(v.favoriteModels ?? [])
  const modelRow = (m: MenuModel) => modelRowHtml(m, current, favorites)
  const group = (label: string, rows: string, attrs: string, more = '') =>
    `<div role="group" aria-label="${esc(label)}" ${attrs}${rows || more ? '' : ' hidden'}><div class="menu-label">${esc(label)}</div>${rows}${more}</div>`
  // Up top, each model once: Languid's picks, then recent and favorites that aren't among them.
  const upTop = new Set(house)
  const recent = (v.recentModels ?? []).filter((x) => byValue.has(x))
  if (!recent.includes(current) && byValue.has(current)) recent.unshift(current)
  const recentTop = recent.filter((x) => !upTop.has(x)).slice(0, RECENT_SHOWN)
  for (const x of recentTop) upTop.add(x)
  const favoriteRows = options.filter((m) => favorites.has(valueOf(m)) && !upTop.has(valueOf(m))).map((m) => modelRow(m)).join('')
  const houseRows = house.map((x) => modelRow(byValue.get(x)!)).join('')
  const recentRows = recentTop.map((x) => modelRow(byValue.get(x)!)).join('')
  // Every model under the account that pays for it, its first few here (modelMenuModels); the rest
  // (modelMenuRest) chat.js fetches from data-rest when the menu first opens.
  let rest = false
  const connectionGroups = CONNECTIONS.map((c) => {
    const models = inConnection(c.id)
    const shown = cap(c.id, models.length)
    if (models.length > shown) rest = true
    const more = models.length > shown
      ? `<button type="button" class="menu-more" aria-expanded="false">Show all ${models.length}</button>`
      : ''
    return group(c.label, models.slice(0, shown).map(modelRow).join(''), `data-connection="${c.id}"`, more)
  }).join('')
  const modelMenu =
    `<div class="menu" id="model-menu" role="listbox" aria-label="Model"${rest ? ` data-rest="${esc(base)}/model-rows"` : ''} hidden>` +
    `<div class="menu-head"><b>Model</b><span>$ per million tokens, in / out</span></div>` +
    // The search box only when there are enough models to search (chat.js reads it, so it's hidden rather than left out).
    `<input type="search" class="menu-search" aria-label="Search models" placeholder="Search ${options.length} models…" autocomplete="off"${few ? ' hidden' : ''}>` +
    `<div class="menu-reasoning"${byValue.get(current)?.levels ? '' : ' hidden'}><span>Reasoning</span><div class="levels" role="group" aria-label="Reasoning">` +
    Object.entries(REASONING_LABEL).map(([k, label]) => {
      const on = (byValue.get(current)?.levels ?? []).includes(k)
      return `<button type="button" class="level" data-level="${k}" aria-pressed="${k === (v.reasoning ?? 'off')}"${on ? '' : ' hidden'}>${label}</button>`
    }).join('') +
    `</div></div>` +
    `<div class="menu-empty" role="status" hidden>No models found.</div>` +
    (houseRows ? `<div role="group" aria-label="${esc(HOUSE_LABEL)}" class="house" data-top data-house><div class="menu-label">${esc(HOUSE_LABEL)}</div>${houseRows}</div>` : '') +
    group('Recent', recentRows, 'data-top data-recent') +
    group('Favorites', favoriteRows, 'data-top data-favorites') +
    connectionGroups +
    // Last, quietly: where plans and keys are connected for more models.
    `<a class="menu-connect" href="/settings/models">Connect models</a>` +
    `</div>`
  // Where computer tools run: "any" lets the service place each call; chat.js remembers the choice per agent.
  const computerPill = v.computers.length
    ? `<button type="button" class="ctx-btn" id="computer" aria-haspopup="listbox" aria-expanded="false" aria-controls="computer-menu" data-value="" ` +
      `title="Where tools run">${ICON_COMPUTER}<span>Any computer</span>${ICON_CHEVRON}</button>`
    : ''
  const computerMenu = v.computers.length
    ? `<div class="menu" id="computer-menu" role="listbox" aria-label="Works on" hidden>` +
      `<div class="menu-head"><b>Works on</b><span>where tools run</span></div>` +
      option('', 'Any computer', true, '<span class="mdot on"></span>', 'the service picks') +
      v.computers.map((m) => option(m.name, m.name, false, `<span class="mdot${m.online ? ' on' : ''}"></span>`, m.online ? '' : 'offline')).join('') +
      `</div>`
    : ''
  // Whether computer tools that change things ask first or just run: the agent's own setting (its config), which chat.js
  // saves when it changes, and sends with each message so it applies to the next run. Only computers run them.
  // A thread someone outside writes in never runs on Allow all: it runs on Auto (src/thread-origin.ts).
  const mode = v.outside && v.approval === 'allow' ? 'auto' : (v.approval ?? 'ask')
  const modeLabel = { ask: 'Ask first', allow: 'Allow all', auto: 'Auto' }[mode]
  const approvalPill = v.computers.length
    ? `<button type="button" role="menuitem" class="row" id="approval" aria-haspopup="listbox" aria-expanded="false" aria-controls="approval-menu" data-value="${mode}"${v.outside ? ' data-outside="1"' : ''} ` +
      `title="Whether ${esc(shown)} asks before bash, edit and write">${ICON_SHIELD}<b>Permissions</b><span>${modeLabel}</span>${ICON_CHEVRON}</button>`
    : ''
  const rules = v.alwaysAllowed ?? []
  // A saved rule, as chat.js's ruleNode draws one: what it lets run, in words, and where.
  const ruleRow = (r: { computer: string; tool: string }) =>
    `<div class="rule" data-computer="${esc(r.computer)}" data-tool="${esc(r.tool)}"><span>${esc(RULE_WORDS[r.tool] ?? r.tool)} on ${esc(r.computer)}</span>` +
    `<button type="button" class="rule-remove" aria-label="${esc(`Ask before ${r.tool} on ${r.computer} again`)}">Ask again</button></div>`
  const approvalMenu = v.computers.length
    ? `<div class="menu" id="approval-menu" role="listbox" aria-label="Permissions" hidden>` +
      `<div class="menu-head"><b>Permissions</b><span>commands and file changes</span></div>` +
      option('ask', 'Ask first', mode === 'ask', '', 'asks every time') +
      (v.outside ? '' : option('allow', 'Allow all', mode === 'allow', '', 'never asks')) +
      option('auto', 'Auto', mode === 'auto', '', v.autoApproval === 'no_credit' ? 'needs credit' : 'asks before risky steps') +
      (v.outside ? `<p class="menu-note">Someone outside Languid wrote in this thread, so Allow all isn't offered here. Auto checks each step against what you asked.</p>` : '') +
      (v.autoApproval === 'no_credit' ? `<p class="menu-note">Auto needs credit. Add some on Billing; until then, ${esc(shown)} asks you every time.</p>` : '') +
      `<div class="rules" data-rules${rules.length ? '' : ' hidden'}><div class="menu-label">Runs without asking</div>${rules.map(ruleRow).join('')}</div>` +
      `</div>`
    : ''
  // Who the owner talks to, as the header and the composer name them: the handle for their own account.
  const who = v.you ? v.handle : shown
  // The header (Cameron, 2026-12-05, "Rail + Trail"): agent / thread as one button that opens the thread's menu, then ⌘K
  // Threads, the details toggle and the one filled pill, New thread. On a phone: menu, the title over the agent, and +.
  const head =
    `<header class="rt-head">` +
    `<label for="nav-open" class="nav-toggle" role="button" tabindex="0" aria-label="Menu" aria-expanded="false">${NAV_MENU}</label>` +
    `<div class="crumb">${APP_AGENT}` +
    `<button type="button" class="crumb-btn" id="thread-menu-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="thread-menu">` +
    `<span class="title-edit" data-thread="${esc(v.thread ?? '')}" data-name="${esc(threadName)}">${esc(threadName)}</span>${ICON_CARET.replace('<svg ', '<svg class="caret" ')}</button>` +
    `<div class="menu thread-menu" id="thread-menu" role="menu" aria-label="Thread" hidden>` +
    `<button type="button" role="menuitem" class="act" data-rename${v.thread ? '' : ' hidden'}>${ICON_RENAME}Rename</button>` +
    `<button type="button" role="menuitem" class="act" data-archive${v.thread ? '' : ' hidden'}>${ICON_ARCHIVE}Archive</button>` +
    `<a role="menuitem" class="act" href="${base}/settings">${NAV_GEAR}Agent settings</a>` +
    // On a phone, where the header has no room for the megaphone, Send feedback is here instead.
    `<a role="menuitem" class="act fb-menu" href="${esc(feedbackHref(base))}" data-feedback aria-haspopup="dialog" aria-expanded="false">${ICON_FEEDBACK}Send feedback</a>` +
    `</div></div>` +
    `<div class="head-acts">` +
    `<a class="k-chip" href="${esc(feedbackHref(base))}" data-feedback aria-haspopup="dialog" aria-expanded="false" aria-label="Send feedback" title="Send feedback">${ICON_FEEDBACK}</a>` +
    `<a class="k-chip" href="${base}?find" data-find data-base="${esc(base)}" aria-haspopup="dialog" aria-label="Search threads" title="Search threads (⌘K)">${ICON_SEARCH}</a>` +
    `<button type="button" class="details-toggle" id="details-toggle" aria-pressed="false" aria-controls="details" aria-label="Thread details" title="Thread details">${ICON_PANEL}</button>` +
    `<a class="new-pill" href="${base}?new" data-nav="new-thread" aria-label="New thread"><span>New thread</span>${ICON_PLUS}</a>` +
    `</div></header>`
  // Thread details, at the right when the header's toggle is pressed (chat.js remembers it): rows and labels, no sentences.
  const row = (label: string, value: string, attr = '') => `<div class="kv"><dt>${esc(label)}</dt><dd${attr}>${value}</dd></div>`
  const reasoningShown = byValue.get(current)?.levels && v.reasoning && v.reasoning !== 'off' ? ` · ${esc(REASONING_LABEL[v.reasoning] ?? '')}` : ''
  const memory = [...new Set(v.items.flatMap((i) => (i.role === 'assistant' ? i.calls : [])).filter((c) => c.tool.startsWith('block_')).map((c) => parseArgs(c.arguments)?.label).filter((l): l is string => typeof l === 'string' && !!l.trim()))].slice(0, 12)
  const tools = v.tools ?? []
  const details =
    `<aside class="rt-details" id="details" aria-label="Thread details" hidden>` +
    `<section><h2 class="rt-lab">This thread</h2><dl>` +
    row('Model', `${esc(currentName)}${reasoningShown}`, ' data-detail="model"') +
    (v.computers.length ? row('Computer', 'Any computer', ' data-detail="computer"') + row('Approvals', esc(modeLabel)) : '') +
    (v.spentUsd !== undefined ? row('Spent', `$${v.spentUsd.toFixed(2)}`) : '') +
    `</dl></section>` +
    (tools.length
      ? `<section><h2 class="rt-lab">Tools</h2><ul class="rows">` +
        tools.map((t) => `<li><span>${esc(t.name)}</span>${t.signedOut ? '<span class="badge">Signed out</span>' : ''}</li>`).join('') +
        `</ul>` +
        tools.filter((t) => t.signedOut).map((t) => `<form method="post" action="${base}/settings"><input type="hidden" name="action" value="mcp-signin"><input type="hidden" name="slug" value="${esc(t.slug)}"><button class="sign-in">Sign in to ${esc(t.name)}</button></form>`).join('') +
        `</section>`
      : '') +
    (memory.length ? `<section><h2 class="rt-lab">Memory used</h2><ul class="rows">${memory.map((l) => `<li><span>${esc(l)}</span></li>`).join('')}</ul></section>` : '') +
    `</aside>`
  return page(
    200,
    v.you ? (v.thread ? `${threadName} · Languid` : 'Languid') : `${shown} · Languid`,
    `<input type="checkbox" id="nav-open" class="nav-state" aria-hidden="true">` +
      panel +
      `<label for="nav-open" class="nav-scrim" aria-hidden="true"></label>` +
      head +
      `<div class="rt-cols">` +
      `<div id="chat" data-agent="${esc(v.agent)}" data-base="${esc(base)}" data-name="${esc(shown)}" data-handle="${esc(v.handle)}" data-who="${esc(who)}"${v.you ? ' data-you' : ''} data-thread="${esc(v.thread ?? '')}"` +
      (v.run ? ` data-run="${esc(v.run.id)}" data-since="${v.run.since}"` : '') +
      (v.tasks ? ` data-tasks="${v.tasks}"` : '') +
      (v.viewer ? ` data-viewer="${esc(v.viewer)}"` : '') +
      `><div id="log">${log}</div><div id="queued" aria-label="Queued messages" hidden></div>` +
      `<form class="composer" id="composer"><div class="activity"><span id="status" role="status"></span></div>` +
      `<div class="wrap">` +
      `<div class="card" id="card"><div class="tray" id="tray" hidden></div>` +
      `<textarea name="text" rows="1" aria-label="Message" placeholder="Message ${esc(who)}" required></textarea>` +
      `<div class="bar">` +
      `<button type="button" class="plus" id="plus" aria-haspopup="menu" aria-expanded="false" aria-controls="plus-menu" aria-label="Add an image${v.computers.length ? ', or set permissions' : ''}" title="${PLUS_TITLE}">${ICON_PLUS}</button><input type="file" id="attach-file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden>` +
      // The model and the computer where tools run, each a tinted pill opening its own menu.
      `<div class="ctx">${modelPill}${computerPill}</div>` +
      (v.voice ? `<button type="button" id="mic" class="mic" aria-label="Speak" aria-pressed="false" title="Speak, then click again to turn it into text" hidden>${ICON_MIC}${ICON_STOP}</button>` : '') +
      `<button type="submit" class="send" aria-label="Send" title="Send (Enter). Shift+Enter starts a new line.">${ICON_SEND}</button>` +
      `<button type="button" id="stop" class="send stop" aria-label="Stop" title="Stop the run" hidden>${ICON_STOP}</button></div></div>` +
      `<div class="menu plus-menu" id="plus-menu" role="menu" aria-label="Add and choose" hidden>` +
      `<button type="button" role="menuitem" class="row" id="attach" title="You can also paste or drop images">${ICON_IMAGE}<b>Add image</b></button>` +
      `${approvalPill ? `<hr>${approvalPill}` : ''}</div>` +
      `${modelMenu}${computerMenu}${approvalMenu}</div></form></div>` +
      details +
      `</div>` +
      `<noscript><p class="error">The chat needs JavaScript. <code>languid chat ${esc(v.handle)}</code> works from a terminal.</p></noscript>` +
      `<script src="${CHAT_JS_HREF}" defer></script>`,
    // The details panel's Sign in goes on to the MCP server's own sign-in page.
    { path: base, script: true, microphone: true, bodyClass: 'rt', header: '', footer: false, formAction: "'self' https:" },
  )
}

/** What + says on hover, and what chat.js puts back when Allow all is turned off. */
const PLUS_TITLE = 'Add an image and more'

/**
 * The chat page's script: sends messages, polls the run, shows text, tool calls and approvals as they
 * come. Everything from the service goes in through textContent, never as HTML.
 */
export const CHAT_JS = String.raw`(() => {
  'use strict'
  const RULE_WORDS = ${JSON.stringify(RULE_WORDS)}
  const root = document.getElementById('chat')
  if (!root) return
  // The page places itself (at the latest message); a reload never restores an old position first.
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual'
  const base = root.dataset.base || '/agents/' + encodeURIComponent(root.dataset.agent)
  const log = document.getElementById('log')
  // A chat app's post shows its time in the viewer's zone.
  for (const t of log ? log.querySelectorAll('.ch-post time[datetime]') : []) {
    const d = new Date(t.dateTime)
    if (!isNaN(d)) t.textContent = d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  }
  const form = document.getElementById('composer')
  const input = form.elements.text
  const sendButton = form.querySelector('button[type=submit]')
  const stopButton = document.getElementById('stop')
  const status = document.getElementById('status')
  // Messages queued during a run (see queueMessage), and the images each took, to show or put back.
  const queuedBox = document.getElementById('queued')
  const queuedPics = new Map()
  let thread = root.dataset.thread || ''
  let run = root.dataset.run || ''
  let since = Number(root.dataset.since || 0)
  // Tasks started here whose results haven't come back: while idle, the page asks every few seconds,
  // and reloads (or follows the run, if a message is being written) when a result wakes the thread.
  let tasksPending = Number(root.dataset.tasks || 0)
  let working = null
  let failures = 0
  // The unsent text of each thread (and of a new one), kept in this browser until it is sent.
  function draftKey() { return 'languid:draft:' + (root.dataset.agent || base) + ':' + (thread || 'new') }
  function saveDraft() {
    try {
      const text = input.value
      if (text.trim()) localStorage.setItem(draftKey(), text)
      else localStorage.removeItem(draftKey())
    } catch { /* Storage blocked or full: the draft just isn't kept. */ }
  }
  // In a tab you aren't looking at, the title says when the agent finished or needs you.
  const pageTitle = document.title
  function attention(text) {
    if (document.hidden) document.title = text + ' · ' + pageTitle
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) document.title = pageTitle })
  // The browser's time zone: routine cards show times in it, and the Routines page starts from it.
  const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch { return '' } })()
  if (tz && !/(?:^|;\s*)languid_tz=/.test(document.cookie)) document.cookie = 'languid_tz=' + encodeURIComponent(tz) + '; Path=/; Max-Age=31536000; SameSite=Lax'

  // Errors from the service are written for the CLI and may start lowercase.
  const upper = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)
  const el = (tag, cls, text) => {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined && text !== null) e.textContent = text
    return e
  }
  // Copy only the code, never the toolbar or fence markers. The fallback also supports HTTP dev.
  const copyText = async (text) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        return
      }
    } catch { /* Clipboard permission denied: try the selection-based fallback. */ }
    const active = document.activeElement
    const selection = window.getSelection()
    const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : []
    const area = el('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.cssText = 'position:fixed;left:-9999px;top:0'
    document.body.appendChild(area)
    try {
      area.select()
      if (!document.execCommand('copy')) throw new Error('Copy failed')
    } finally {
      area.remove()
      active?.focus({ preventScroll: true })
      if (selection) {
        selection.removeAllRanges()
        for (const range of ranges) selection.addRange(range)
      }
    }
  }
  // Code is highlighted as the docs do it (src/highlight.ts, the same scanner), when the fence names a language it knows.
  const HL_RULES = ${RULES_JS}
  const HL_LANGS = ${LANGS_JSON}
  const scan = ${SCAN_JS}
  const codeText = (text, lang) => {
    const code = el('code')
    const rules = HL_RULES[HL_LANGS[(lang || '').toLowerCase()]]
    if (!rules) code.textContent = text
    else scan(text, rules, (cls, s) => code.appendChild(cls ? el('span', 'tk-' + cls, s) : document.createTextNode(s)))
    return code
  }
  const codeBlock = (text, lang) => {
    const block = el('div', 'code-block')
    const toolbar = block.appendChild(el('div', 'code-toolbar'))
    const button = toolbar.appendChild(el('button', 'code-copy'))
    button.insertAdjacentHTML('afterbegin', ${JSON.stringify(COPY_INNER)})
    button.type = 'button'
    button.setAttribute('aria-label', 'Copy code')
    const feedback = toolbar.appendChild(el('span', 'sr-only'))
    feedback.setAttribute('role', 'status')
    let reset
    button.addEventListener('click', async () => {
      clearTimeout(reset)
      button.disabled = true
      try {
        await copyText(text)
        button.classList.add('done')
        feedback.textContent = 'Code copied to clipboard'
      } catch {
        button.textContent = 'Copy failed'
        feedback.textContent = 'Copy failed. Select it to copy manually.'
      } finally {
        button.disabled = false
        reset = setTimeout(() => {
          button.classList.remove('done')
          if (!button.firstElementChild) { button.textContent = ''; button.insertAdjacentHTML('afterbegin', ${JSON.stringify(COPY_INNER)}) }
          feedback.textContent = ''
        }, 2000)
      }
    })
    block.appendChild(el('pre')).appendChild(codeText(text, lang))
    return block
  }
  // Markdown, the subset models write: paragraphs, headings, lists, fences, quotes, tables, rules,
  // and inline code, bold, italics and links. Builds nodes with textContent only; links must be
  // http(s) or mailto.
  const INLINE = /(\`+)([\s\S]*?[^\`])\1(?!\`)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__|(?<![\w*])\*(?=[^\s*])([\s\S]*?[^\s*])\*(?![\w*])|(?<![\w_])_(?=[^\s_])([\s\S]*?[^\s_])_(?![\w_])|\[([^\]\n]+)\]\(<?([^\s)>]+)>?\)|(https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]*_])/g
  const link = (href, label, bare) => {
    const a = /^(https?:\/\/|mailto:)/i.test(href) ? el('a') : document.createDocumentFragment()
    if (a.nodeName === 'A') {
      a.href = href
      a.rel = 'noopener noreferrer nofollow'
      a.target = '_blank'
    }
    if (bare) a.appendChild(document.createTextNode(label))
    else inline(a, label, true)
    return a
  }
  /** Inline markup into parent. Inside a link's text, bare URLs stay text. */
  function inline(parent, text, inLink) {
    const re = new RegExp(INLINE.source, 'g')
    let at = 0
    let m
    while ((m = re.exec(text))) {
      if (m.index > at) parent.appendChild(document.createTextNode(text.slice(at, m.index)))
      if (m[1]) {
        const c = m[2]
        parent.appendChild(el('code', null, /^ .*[^ ].* $/.test(c) ? c.slice(1, -1) : c))
      } else if (m[3] || m[4]) parent.appendChild(inline(el('strong'), m[3] || m[4], inLink))
      else if (m[5] || m[6]) parent.appendChild(inline(el('em'), m[5] || m[6], inLink))
      else if (m[7] && !inLink) parent.appendChild(link(m[8], m[7]))
      else if (m[9] && !inLink) parent.appendChild(link(m[9], m[9], true))
      else parent.appendChild(document.createTextNode(m[0]))
      at = re.lastIndex
    }
    if (at < text.length) parent.appendChild(document.createTextNode(text.slice(at)))
    return parent
  }
  const lines = (parent, ls) => {
    ls.forEach((l, i) => {
      if (i) parent.appendChild(el('br'))
      inline(parent, l)
    })
    return parent
  }
  const FENCE = /^ {0,3}(\`{3,}|~{3,})/
  const RULE = /^ {0,3}([-*_])( *\1){2,} *$/
  const HEADING = /^ {0,3}(#{1,6}) +(.*?)(?: +#+)? *$/
  const ITEM = /^( *)([-*+]|\d{1,9}[.)]) +(.*)$/
  const QUOTE = /^ {0,3}> ?(.*)$/
  const ROW = /^ *\|.*\| *$|^[^|]*\|[^|]*/
  const DIVIDER = /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/
  const cells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
  const special = (l) => FENCE.test(l) || RULE.test(l) || HEADING.test(l) || ITEM.test(l) || QUOTE.test(l)

  function list(ls) {
    // ls: lines of one list block, items and their continuation lines. Nests by indent; a change
    // between bullets and numbers at the same depth starts a new list.
    const out = document.createDocumentFragment()
    const stack = []
    let last = null
    for (const l of ls) {
      const m = ITEM.exec(l)
      if (!m) {
        if (last) {
          last.appendChild(el('br'))
          inline(last, l.trim())
        }
        continue
      }
      const indent = m[1].length
      const ordered = /\d/.test(m[2])
      while (stack.length && indent < stack[stack.length - 1].indent) stack.pop()
      let cur = stack[stack.length - 1]
      if (cur && indent <= cur.indent + 1 && cur.ordered !== ordered) {
        stack.pop()
        cur = stack[stack.length - 1]
      }
      if (!cur || indent > cur.indent + 1) {
        const node = el(ordered ? 'ol' : 'ul')
        if (ordered && parseInt(m[2], 10) !== 1) node.start = parseInt(m[2], 10)
        ;(stack.length ? stack[stack.length - 1].li : out).appendChild(node)
        cur = { indent, ordered, node, li: null }
        stack.push(cur)
      }
      last = cur.li = inline(el('li'), m[3])
      cur.node.appendChild(last)
    }
    return out
  }

  function md(text) {
    const out = document.createDocumentFragment()
    const ls = text.replace(/\r\n?/g, '\n').split('\n')
    let i = 0
    while (i < ls.length) {
      const l = ls[i]
      let m
      if (!l.trim()) {
        i++
      } else if ((m = FENCE.exec(l))) {
        const close = new RegExp('^ {0,3}' + m[1][0] + '{' + m[1].length + ',} *$')
        const body = []
        const lang = l.slice(l.indexOf(m[1]) + m[1].length).trim().split(/\s/)[0]
        for (i++; i < ls.length && !close.test(ls[i]); i++) body.push(ls[i])
        i++
        out.appendChild(codeBlock(body.join('\n'), lang))
      } else if (RULE.test(l)) {
        out.appendChild(el('hr'))
        i++
      } else if ((m = HEADING.exec(l))) {
        out.appendChild(inline(el('h' + Math.min(5, m[1].length + 2)), m[2]))
        i++
      } else if (QUOTE.test(l)) {
        const body = []
        for (; i < ls.length && (m = QUOTE.exec(ls[i])); i++) body.push(m[1])
        out.appendChild(el('blockquote')).appendChild(md(body.join('\n')))
      } else if (ITEM.test(l)) {
        const body = []
        for (; i < ls.length; i++) {
          const x = ls[i]
          if (ITEM.test(x) || (x.trim() && /^\s/.test(x))) body.push(x)
          else if (!x.trim() && i + 1 < ls.length && (ITEM.test(ls[i + 1]) || /^\s+\S/.test(ls[i + 1]))) continue
          else break
        }
        out.appendChild(list(body))
      } else if (ROW.test(l) && i + 1 < ls.length && DIVIDER.test(ls[i + 1]) && ls[i + 1].includes('-')) {
        const wrap = el('div', 'table')
        const table = wrap.appendChild(el('table'))
        const head = table.appendChild(el('thead')).appendChild(el('tr'))
        for (const c of cells(l)) head.appendChild(inline(el('th'), c))
        const tbody = table.appendChild(el('tbody'))
        for (i += 2; i < ls.length && ls[i].trim() && ls[i].includes('|'); i++) {
          const tr = tbody.appendChild(el('tr'))
          for (const c of cells(ls[i])) tr.appendChild(inline(el('td'), c))
        }
        out.appendChild(wrap)
      } else {
        const body = []
        for (; i < ls.length && ls[i].trim() && !(body.length && special(ls[i])); i++) body.push(ls[i])
        out.appendChild(lines(el('p'), body))
      }
    }
    return out
  }
  // A bsky.app post link alone on its line becomes the post, read by the service (src/bsky-embed.ts) and drawn
  // like a channel post. The link stays when the post can't be read.
  const POST_LINK = /^https:\/\/bsky\.app\/profile\/[^\/\s]+\/post\/[A-Za-z0-9]+\/?$/
  const postsRead = new Map()
  const postTimeWords = (iso) => {
    const d = new Date(iso)
    return isNaN(d) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', hour: 'numeric', minute: '2-digit' })
  }
  function postNode(post) {
    const box = el('div', 'ch-card bsky-embed')
    const by = box.appendChild(el('p', 'ch-by'))
    by.appendChild(el('span', 'ch-name', post.author.name))
    if (post.author.handle !== post.author.name) by.appendChild(el('span', 'ch-handle', '@' + post.author.handle))
    const time = by.appendChild(el('a', 'ch-time', post.at ? postTimeWords(post.at) : 'Bluesky'))
    time.href = post.url
    time.target = '_blank'
    time.rel = 'noopener noreferrer'
    if (post.text) box.appendChild(el('p', 'ch-text', post.text))
    if (post.images) {
      const pics = box.appendChild(el('div', 'bsky-pics'))
      pics.dataset.n = String(post.images.length)
      for (const i of post.images) {
        const img = pics.appendChild(el('img'))
        img.src = i.thumb
        img.alt = i.alt
        img.loading = 'lazy'
      }
    }
    const counts = [[post.replies, 'reply', 'replies'], [post.reposts, 'repost', 'reposts'], [post.likes, 'like', 'likes']].filter((c) => c[0])
    if (counts.length) box.appendChild(el('p', 'bsky-counts', counts.map((c) => c[0] + ' ' + (c[0] === 1 ? c[1] : c[2])).join(' · ')))
    return box
  }
  function embedPosts(node) {
    for (const p of node.querySelectorAll('p')) {
      const a = p.querySelector('a')
      if (!a || !POST_LINK.test(a.href) || ![...p.childNodes].every((n) => n === a || (n.nodeType === 3 && !n.textContent.trim()))) continue
      const url = a.href
      if (!postsRead.has(url)) postsRead.set(url, api('/bsky-post?url=' + encodeURIComponent(url)).catch((err) => {
        // The link stays as it is.
        console.debug('bsky post not shown', err.message)
        return null
      }))
      postsRead.get(url).then((post) => {
        if (!post || !p.isConnected) return
        const stick = atBottom()
        p.replaceWith(postNode(post))
        if (stick) toBottom()
      })
    }
  }
  /** Shows text as markdown, or as plain text if rendering fails, and keeps the markdown for the reply's copy button. */
  const sources = new WeakMap()
  const render = (node, text) => {
    sources.set(node, text)
    try {
      node.replaceChildren(md(text))
      node.classList.add('md')
      embedPosts(node)
    } catch {
      node.textContent = text
      node.classList.remove('md')
    }
    return node
  }

  // Scrolling (the window scrolls). While the owner is at the bottom, what arrives keeps them there; once they
  // scroll up, nothing moves them, and a round button takes them back. A message they send goes near the top, just
  // under the bar, and the chat column holds a minimum height so the page ends exactly there: the reply grows into
  // room that is already on screen, and nothing that goes away mid-run (the working line, a closed fold) can pull
  // the page up under them. Never animated.
  const fromBottom = () => document.documentElement.scrollHeight - window.innerHeight - window.scrollY
  const atBottom = () => fromBottom() < 80
  const toBottom = () => window.scrollTo(0, document.documentElement.scrollHeight)
  // The owner's latest message, held at the top while its reply comes.
  let anchor = null
  // Where the page scrolls to put the anchor under the bar. offsetTop, so its fade's rise doesn't count.
  const anchorAt = () => {
    const bar = document.querySelector('.rt-head')
    const under = bar && !bar.hidden ? Math.max(0, bar.getBoundingClientRect().bottom) : 0
    const top = log.getBoundingClientRect().top + window.scrollY + anchor.offsetTop - log.offsetTop
    return top - under - (parseFloat(getComputedStyle(log).rowGap) || 16)
  }
  function reserve() {
    if (!anchor || !anchor.isConnected) return
    const doc = document.documentElement.scrollHeight
    const outside = doc - root.getBoundingClientRect().height
    root.style.minHeight = Math.max(0, Math.ceil(anchorAt() + window.innerHeight - outside)) + 'px'
  }
  // After the page changes: keep an owner who was at the bottom there.
  function settle(stick) {
    if (stick) toBottom()
    showLatest()
  }
  // The owner's own message: it goes up under the bar, unless they are reading further up the thread.
  function hold(node, stick) {
    anchor = node
    reserve()
    if (stick) window.scrollTo(0, Math.max(0, anchorAt()))
    showLatest()
  }
  const latest = el('button', 'latest')
  latest.type = 'button'
  latest.hidden = true
  latest.setAttribute('aria-label', 'Jump to latest')
  latest.title = 'Jump to latest'
  latest.insertAdjacentHTML('afterbegin', ${JSON.stringify(ICON_LATEST)})
  form.prepend(latest)
  function showLatest() {
    latest.hidden = fromBottom() < 160
  }
  latest.addEventListener('click', () => {
    toBottom()
    showLatest()
    input.focus({ preventScroll: true })
  })
  let scrollFrame = 0
  window.addEventListener('scroll', () => {
    if (!scrollFrame) scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; showLatest() })
  }, { passive: true })
  window.addEventListener('resize', () => {
    reserve()
    showLatest()
  })

  // Something new in the thread fades in (chat.css .arrive: the one fade Languid has). History never does.
  function arrive(node) {
    node.classList.add('arrive')
    const done = (ev) => {
      if (ev.target !== node) return
      node.classList.remove('arrive')
      node.removeEventListener('animationend', done)
    }
    node.addEventListener('animationend', done)
    return node
  }
  const add = (node) => {
    const stick = atBottom()
    log.querySelector('.empty')?.remove()
    if (working && working.parentNode === log) log.insertBefore(node, working)
    else log.appendChild(node)
    arrive(node)
    settle(stick)
    return node
  }
  const byId = (sel, id) => [...log.querySelectorAll(sel)].find((n) => n.dataset.id === id)
  // The pills open menus of options. Arrow keys move through them, Escape or a click elsewhere closes.
  const menus = []
  function menu(pill, list, choose) {
    if (!pill || !list) return
    const search = list.querySelector('input[type=search]')
    const options = () => [...list.querySelectorAll('[role=option]')].filter((o) => !o.hidden)
    const filter = () => {
      const terms = search.value.toLowerCase().trim().split(/\s+/)
      // Searching looks through every model, each once; otherwise the short list shows, groups as opened.
      const narrowed = search.value.trim() !== ''
      for (const o of list.querySelectorAll('[role=option]')) {
        const row = o.parentElement?.classList.contains('model-row') ? o.parentElement : null
        const text = (o.dataset.label + ' ' + o.dataset.value + ' ' + (row?.dataset.maker ?? '')).toLowerCase()
        o.hidden = !terms.every((term) => text.includes(term)) || (narrowed && !!o.closest('[data-top]')) ||
          (!narrowed && !!row?.hasAttribute('data-extra') && !row.closest('[data-expanded]'))
        if (row) row.hidden = o.hidden
      }
      for (const more of list.querySelectorAll('.menu-more')) more.hidden = narrowed || more.closest('[role=group]').hasAttribute('data-expanded')
      // The model groups only: the reasoning levels are a group of buttons, not options.
      for (const group of list.querySelectorAll('[role=group]:not(.levels)')) {
        group.hidden = ![...group.querySelectorAll('[role=option], .menu-more')].some((o) => !o.hidden)
      }
      list.querySelector('.menu-empty').hidden = options().length > 0
    }
    search?.addEventListener('input', filter)
    // A row of the + menu opens its menu from the + button, which gets the focus back when it closes.
    const anchor = (pill.closest?.('[role=menu]') && document.getElementById('plus')) || pill
    const close = (refocus) => {
      if (list.hidden) return
      list.hidden = true
      pill.setAttribute('aria-expanded', 'false')
      if (refocus) anchor.focus()
    }
    // A menu grows out of its button: the same left edge, just below it when there's room,
    // otherwise just above it (over the text box), as if the button opened up.
    const place = () => {
      const box = list.offsetParent?.getBoundingClientRect()
      if (!box) return
      const p = anchor.getBoundingClientRect()
      const left = Math.max(8, Math.min(p.left - box.left, box.width - list.offsetWidth - 8))
      const below = window.innerHeight - p.bottom - 16
      const above = p.top - 16
      const tallest = Math.min(416, window.innerHeight * 0.6)
      list.style.left = left + 'px'
      if (below >= Math.min(tallest, 300) || below > above) {
        list.style.top = (p.bottom - box.top + 6) + 'px'
        list.style.bottom = 'auto'
        list.style.maxHeight = Math.min(tallest, below) + 'px'
        list.dataset.side = 'below'
      } else {
        list.style.top = 'auto'
        list.style.bottom = (box.bottom - p.top + 6) + 'px'
        list.style.maxHeight = Math.min(tallest, above) + 'px'
        list.dataset.side = 'above'
      }
    }
    globalThis.addEventListener?.('resize', () => { if (!list.hidden) place() })
    const open = () => {
      for (const m of menus) m.close(false)
      list.hidden = false
      place()
      pill.setAttribute('aria-expanded', 'true')
      if (search) {
        search.value = ''
        for (const g of list.querySelectorAll('[data-expanded]')) g.removeAttribute('data-expanded')
        filter()
      }
      // On a touch screen, focusing the search box would raise the keyboard over the list: focus the choice instead
      // and let them tap the box to search.
      if (search && !globalThis.matchMedia?.('(pointer:coarse)').matches) search.focus()
      else (options().find((o) => o.getAttribute('aria-selected') === 'true') || options()[0])?.focus()
    }
    pill.addEventListener('click', () => (list.hidden ? open() : close(true)))
    // Safari (and some Chromium builds) don't focus a button on click: pressing one sends focus to
    // the body, the focusout below closes the menu, and the click lands on nothing. Keep focus put.
    list.addEventListener('mousedown', (ev) => {
      if (ev.target.closest('button')) ev.preventDefault()
    })
    list.addEventListener('click', (ev) => {
      // "Show all" under a group lists the rest of it.
      const more = ev.target.closest('.menu-more')
      if (more) {
        const group = more.closest('[role=group]')
        group.setAttribute('data-expanded', '')
        filter()
        group.querySelector('[role=option]:not([hidden])')?.focus()
        return
      }
      const o = ev.target.closest('[role=option]')
      if (!o) return
      close(true)
      choose(o)
    })
    list.addEventListener('keydown', (ev) => {
      const all = options()
      const i = all.indexOf(document.activeElement)
      const inSearch = document.activeElement === search
      const to = inSearch
        ? { ArrowDown: 0, ArrowUp: all.length - 1 }[ev.key]
        : { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[ev.key]
      if (ev.key === 'Enter' && inSearch) {
        ev.preventDefault()
        all[0]?.click()
      } else if (to !== undefined) {
        ev.preventDefault()
        all[(to + all.length) % all.length]?.focus()
      } else if (ev.key === 'Escape') {
        ev.preventDefault()
        close(true)
      }
    })
    list.addEventListener('focusout', () => {
      queueMicrotask(() => {
        if (!list.contains(document.activeElement)) close(false)
      })
    })
    document.addEventListener('click', (ev) => {
      if (!list.contains(ev.target) && !pill.contains(ev.target) && !anchor.contains(ev.target)) close(false)
    })
    menus.push({ close })
  }
  /** Show value as the pill's choice: its label, and the check in its menu. */
  function setChoice(pill, list, value) {
    const o = [...list.querySelectorAll('[role=option]')].find((x) => x.dataset.value === value)
    if (!o) return false
    pill.dataset.value = value
    pill.querySelector('span').textContent = o.dataset.label
    for (const x of list.querySelectorAll('[role=option]')) x.setAttribute('aria-selected', String(x.dataset.value === value))
    if (pill.id === 'approval') flagAllow(value)
    return true
  }

  // The + button opens one menu: Add image, and a row that opens the permissions menu.
  // Arrow keys move through it, Enter picks, Escape or a click elsewhere closes it.
  const plus = document.getElementById('plus')
  const plusMenu = document.getElementById('plus-menu')
  const plusTitle = plus?.title || ''
  /** Allow all is out of sight in the + menu, so + wears a dot while it is on. */
  function flagAllow(value) {
    if (!plus) return
    plus.classList.toggle('allow', value === 'allow')
    plus.title = value === 'allow' ? 'Allow all is on' : plusTitle
  }
  if (plus && plusMenu) {
    const items = () => [...plusMenu.querySelectorAll('[role=menuitem]')].filter((b) => !b.hidden && !b.disabled)
    const closePlus = (refocus) => {
      if (plusMenu.hidden) return
      plusMenu.hidden = true
      plus.setAttribute('aria-expanded', 'false')
      if (refocus) plus.focus()
    }
    const openPlus = () => {
      for (const m of menus) m.close(false)
      plusMenu.hidden = false
      plusMenu.dataset.side = 'above'
      plus.setAttribute('aria-expanded', 'true')
      items()[0]?.focus()
    }
    plus.addEventListener('click', () => (plusMenu.hidden ? openPlus() : closePlus(true)))
    plus.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return
      ev.preventDefault()
      openPlus()
    })
    // As in the other menus: keep the focus where it is on a press, so focusout doesn't close it first.
    plusMenu.addEventListener('mousedown', (ev) => {
      if (ev.target.closest('button')) ev.preventDefault()
    })
    // A row's own handler runs first (Add image opens the file picker, the others their menus); then this closes.
    plusMenu.addEventListener('click', (ev) => {
      if (ev.target.closest('[role=menuitem]')) closePlus(false)
    })
    plusMenu.addEventListener('keydown', (ev) => {
      const all = items()
      const i = all.indexOf(document.activeElement)
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[ev.key]
      if (to !== undefined) {
        ev.preventDefault()
        all[(to + all.length) % all.length]?.focus()
      } else if (ev.key === 'Escape') {
        ev.preventDefault()
        closePlus(true)
      } else if (ev.key === 'Tab') closePlus(false)
    })
    plusMenu.addEventListener('focusout', () => {
      queueMicrotask(() => {
        if (!plusMenu.contains(document.activeElement)) closePlus(false)
      })
    })
    document.addEventListener('click', (ev) => {
      if (!plusMenu.contains(ev.target) && !plus.contains(ev.target)) closePlus(false)
    })
    menus.push({ close: closePlus })
  }

  // The computer: sent with each message. Remembered per agent in this browser only.
  const picker = document.getElementById('computer')
  const pickerMenu = document.getElementById('computer-menu')
  const pickKey = 'languid.computer.' + root.dataset.agent
  if (picker) {
    try {
      const saved = localStorage.getItem(pickKey)
      if (saved !== null) setChoice(picker, pickerMenu, saved)
    } catch {}
    menu(picker, pickerMenu, (o) => {
      setChoice(picker, pickerMenu, o.dataset.value)
      try {
        localStorage.setItem(pickKey, o.dataset.value)
      } catch {}
    })
  }

  // Permissions: ask before each change, or allow them all. Saved on the agent, sent with each message, and changing it
  // while a run goes applies to that run's calls still to come; Allow all also says yes to any waiting now.
  const approvalPicker = document.getElementById('approval')
  const approvalMenu = document.getElementById('approval-menu')
  function choosePermission(value, runId) {
    // A thread someone outside wrote in never runs on Allow all: it runs on Auto (src/thread-origin.ts).
    if (approvalPicker?.dataset.outside && value === 'allow') value = 'auto'
    if (approvalPicker) setChoice(approvalPicker, approvalMenu, value)
    api('/approval-mode', { approval: value }).catch((err) => { status.textContent = upper(err.message) })
    if (!runId) return Promise.resolve()
    return api('/runs/' + encodeURIComponent(runId) + '/mode', { approval: value }).catch((err) => {
      if (err.status === 404) return
      status.textContent = upper(err.message)
    })
  }
  if (approvalPicker) {
    flagAllow(approvalPicker.dataset.value)
    menu(approvalPicker, approvalMenu, (o) => choosePermission(o.dataset.value, run))
  }

  // Saved "always allow" rules, listed in the permissions menu. "Ask again" removes one.
  const rules = approvalMenu?.querySelector('[data-rules]')
  // A saved rule, as ruleRow in web.ts draws one.
  function ruleNode(r) {
    const row = el('div', 'rule')
    row.dataset.computer = r.computer
    row.dataset.tool = r.tool
    const what = el('span', null, (RULE_WORDS[r.tool] || r.tool) + ' on ' + r.computer)
    const remove = el('button', 'rule-remove', 'Ask again')
    remove.type = 'button'
    remove.setAttribute('aria-label', 'Ask before ' + r.tool + ' on ' + r.computer + ' again')
    row.append(what, remove)
    return row
  }
  const ruleRows = () => [...(rules?.querySelectorAll('.rule') ?? [])]
  function addRule(r) {
    if (!rules || ruleRows().some((x) => x.dataset.computer === r.computer && x.dataset.tool === r.tool)) return
    rules.appendChild(ruleNode(r))
    rules.hidden = false
  }
  rules?.addEventListener('click', async (ev) => {
    const b = ev.target.closest('.rule-remove')
    if (!b) return
    const row = b.closest('.rule')
    b.disabled = true
    try {
      await api('/approvals/revoke', { computer: row.dataset.computer, tool: row.dataset.tool })
      row.remove()
      rules.hidden = !ruleRows().length
      status.textContent = 'Back to asking before ' + row.dataset.tool + ' on ' + row.dataset.computer
      if (!approvalMenu.hidden) (rules.querySelector('.rule-remove') || approvalMenu.querySelector('[role=option][aria-selected=true]'))?.focus()
    } catch (err) {
      b.disabled = false
      status.textContent = upper(err.message)
    }
  })

  // The model: saved to the agent as soon as it's chosen; a refusal puts the old one back.
  const modelPicker = document.getElementById('model')
  const modelMenu = document.getElementById('model-menu')
  // The rows behind each Show all come from the service the first time the menu opens (or is about to),
  // so the page doesn't carry hundreds of models nobody looks at.
  let restLoad
  const loadRest = () => {
    const url = modelMenu?.dataset.rest
    if (!url || restLoad) return
    restLoad = fetch(url + '?model=' + encodeURIComponent(modelPicker.dataset.value || ''), { headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
      .then((j) => {
        for (const [connection, rows] of Object.entries(j.groups || {})) {
          const group = modelMenu.querySelector('[data-connection="' + CSS.escape(connection) + '"]')
          if (!group) continue
          const more = group.querySelector('.menu-more')
          if (more) more.insertAdjacentHTML('beforebegin', rows)
          else group.insertAdjacentHTML('beforeend', rows)
        }
        delete modelMenu.dataset.rest
        if (!modelMenu.hidden) modelMenu.querySelector('input[type=search]')?.dispatchEvent(new Event('input'))
      })
      .catch(() => { restLoad = undefined })
  }
  modelPicker?.addEventListener('pointerenter', loadRest)
  modelPicker?.addEventListener('focus', loadRest)
  modelPicker?.addEventListener('click', loadRest)
  modelMenu?.addEventListener('click', async (ev) => {
    const star = ev.target.closest('.model-favorite')
    if (!star || star.getAttribute('aria-disabled') === 'true') return
    const favorite = star.getAttribute('aria-pressed') !== 'true'
    star.setAttribute('aria-disabled', 'true')
    try {
      await api('/model-favorite', { value: star.dataset.value, favorite })
      const label = star.previousElementSibling.dataset.label
      const stars = [...modelMenu.querySelectorAll('.model-favorite')].filter((x) => x.dataset.value === star.dataset.value)
      for (const x of stars) {
        x.setAttribute('aria-pressed', String(favorite))
        x.setAttribute('aria-label', (favorite ? 'Remove ' : 'Add ') + label + (favorite ? ' from' : ' to') + ' favorites')
        x.title = (favorite ? 'Remove from' : 'Add to') + ' favorites'
        x.textContent = favorite ? '★' : '☆'
      }
      const group = modelMenu.querySelector('[data-favorites]')
      const kept = stars.find((x) => group.contains(x))
      if (favorite && !kept) {
        const copy = star.parentElement.cloneNode(true)
        copy.removeAttribute('data-extra')
        group.appendChild(copy)
      }
      else if (!favorite && kept) kept.parentElement.remove()
      modelMenu.querySelector('input[type=search]').dispatchEvent(new Event('input'))
      status.textContent = favorite ? 'Model added to favorites' : 'Model removed from favorites'
    } catch (err) {
      status.textContent = err.message
    } finally {
      star.removeAttribute('aria-disabled')
      if (!modelMenu.hidden) star.focus()
    }
  })
  // The model is this thread's: saved on the thread, or, before a new thread's first message, sent
  // with it. The agent's own model (its settings) is what threads start with. It can change mid-run:
  // the run picks it up at its next step.
  let pickedModel = ''
  // How hard the model reasons, for models that can: saved with the thread's model. A model that
  // can't do the level asked for gets the nearest it can, as the service does (clampThinkingLevel).
  const LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  let reasoning = modelPicker?.dataset.reasoning || 'off'
  let pickedReasoning = ''
  const levelsOf = (value) => {
    const o = modelMenu && [...modelMenu.querySelectorAll('[role=option]')].find((x) => x.dataset.value === value)
    const levels = o?.parentElement?.dataset.levels
    return levels ? levels.split(' ') : []
  }
  const clampLevel = (levels, level) => {
    if (!levels.length) return 'off'
    if (levels.includes(level)) return level
    const at = LEVELS.indexOf(level)
    return LEVELS.slice(at).find((l) => levels.includes(l)) || LEVELS.slice(0, at).reverse().find((l) => levels.includes(l)) || 'off'
  }
  const showReasoning = () => {
    if (!modelPicker || !modelMenu) return
    const levels = levelsOf(modelPicker.dataset.value)
    const level = clampLevel(levels, reasoning)
    const box = modelMenu.querySelector('.menu-reasoning')
    if (box) box.hidden = !levels.length
    for (const b of modelMenu.querySelectorAll('.level')) {
      b.hidden = !levels.includes(b.dataset.level)
      b.setAttribute('aria-pressed', String(b.dataset.level === level))
    }
    const note = modelPicker.querySelector('.pill-note')
    if (note) {
      note.hidden = !levels.length || level === 'off'
      note.textContent = modelMenu.querySelector('.level[data-level="' + level + '"]')?.textContent || ''
    }
  }
  // Save this thread's model and level; before a new thread's first message, they go with it.
  const saveModel = async (value, before, beforeReasoning) => {
    if (!thread) {
      pickedModel = value
      pickedReasoning = reasoning
      status.textContent = 'Set for this thread'
      return
    }
    modelPicker.disabled = true
    const slash = value.indexOf('/')
    try {
      await api('/model', { provider: value.slice(0, slash), model: value.slice(slash + 1), thread, reasoning })
      status.textContent = 'Set for this thread'
    } catch (err) {
      setChoice(modelPicker, modelMenu, before)
      reasoning = beforeReasoning
      showReasoning()
      renderTray()
      status.textContent = err.message
    } finally {
      modelPicker.disabled = false
      // Disabling it while saving dropped the focus it had; give it back.
      if (document.activeElement === document.body) modelPicker.focus()
    }
  }
  modelMenu?.querySelector('.levels')?.addEventListener('click', (ev) => {
    const b = ev.target.closest('.level')
    if (!b || b.getAttribute('aria-pressed') === 'true') return
    const before = reasoning
    reasoning = b.dataset.level
    showReasoning()
    saveModel(modelPicker.dataset.value, modelPicker.dataset.value, before)
  })
  menu(modelPicker, modelMenu, async (o) => {
    const before = modelPicker.dataset.value
    const value = o.dataset.value
    if (value === before) return
    setChoice(modelPicker, modelMenu, value)
    showReasoning()
    renderTray()
    await saveModel(value, before, reasoning)
  })

  // Images pasted or dropped into the composer wait above the text as thumbnails until they're sent.
  // Big ones are scaled down here first, so a phone photo or a retina screenshot fits the 5 MB limit.
  const tray = document.getElementById('tray')
  const MAX_IMAGES = 4
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024
  const MAX_SIDE = 2048
  const SMALL_ENOUGH = 1.5 * 1024 * 1024
  let pending = []
  const readBase64 = (blob) => new Promise((ok, fail) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result).slice(String(r.result).indexOf(',') + 1))
    r.onerror = () => fail(r.error)
    r.readAsDataURL(blob)
  })
  const encode = (canvas, type, quality) => new Promise((ok) => canvas.toBlob(ok, type, quality))
  async function shrink(file) {
    // A GIF may move, so it goes as it is.
    if (file.type === 'image/gif') return file
    const bitmap = await createImageBitmap(file).catch(() => null)
    if (!bitmap) return file
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    if (scale === 1 && file.size <= SMALL_ENOUGH) {
      bitmap.close()
      return file
    }
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    let out = await encode(canvas, file.type === 'image/png' ? 'image/png' : 'image/jpeg', 0.88)
    if (!out || out.size > SMALL_ENOUGH) {
      // JPEG has no transparency: paper behind it, not black.
      ctx.globalCompositeOperation = 'destination-over'
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      out = await encode(canvas, 'image/jpeg', 0.85)
    }
    return out && out.size < file.size ? out : file
  }
  const removeIcon = () => {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v)
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', 'M7 7l10 10M17 7 7 17')
    svg.appendChild(path)
    return svg
  }
  // Whether the agent's model can see images, by the model menu's own option for it.
  const modelSees = () => {
    const picker = document.getElementById('model')
    const list = document.getElementById('model-menu')
    if (!picker || !list) return true
    const o = [...list.querySelectorAll('[role=option]')].find((x) => x.dataset.value === picker.dataset.value)
    return !o || 'image' in o.dataset
  }
  function renderTray() {
    if (!tray) return
    tray.replaceChildren(...pending.map((p) => p.el))
    tray.hidden = !pending.length
    input.required = !pending.length
    if (pending.length && !modelSees()) {
      const picker = document.getElementById('model')
      const note = tray.appendChild(el('p', 'tray-note', picker.querySelector('span').textContent + " can't see images. "))
      const pick = note.appendChild(el('button', '', 'Use a model that can'))
      pick.type = 'button'
      pick.addEventListener('click', () => picker.click())
    }
    canSend()
  }
  const drop = (p) => {
    pending = pending.filter((q) => q !== p)
    URL.revokeObjectURL(p.url)
    renderTray()
  }
  function addImages(files) {
    if (!tray) return
    for (const file of files) {
      if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
        status.textContent = 'Images must be PNG, JPEG, GIF or WebP'
        continue
      }
      if (pending.length >= MAX_IMAGES) {
        status.textContent = 'A message takes at most ' + MAX_IMAGES + ' images'
        break
      }
      const p = { url: URL.createObjectURL(file), mimeType: file.type, data: null }
      p.el = el('div', 'thumb loading')
      const img = p.el.appendChild(el('img'))
      img.src = p.url
      img.alt = 'Pasted image'
      const x = p.el.appendChild(el('button', 'x'))
      x.type = 'button'
      x.title = 'Remove'
      x.setAttribute('aria-label', 'Remove image')
      x.appendChild(removeIcon())
      x.addEventListener('click', () => {
        drop(p)
        input.focus()
      })
      p.ready = shrink(file)
        .then(async (blob) => {
          if (blob.size > MAX_IMAGE_BYTES) throw new Error('That image is over 5 MB')
          p.mimeType = blob.type || file.type
          p.data = await readBase64(blob)
          p.el.classList.remove('loading')
        })
        .catch((err) => {
          drop(p)
          status.textContent = upper(err.message || 'That image could not be read')
        })
      pending.push(p)
    }
    renderTray()
  }
  const attach = document.getElementById('attach')
  const attachFile = document.getElementById('attach-file')
  if (attach && attachFile) {
    attach.addEventListener('click', () => attachFile.click())
    attachFile.addEventListener('change', () => {
      addImages([...attachFile.files])
      attachFile.value = ''
      input.focus()
    })
  }
  input.addEventListener('paste', (ev) => {
    const clipboard = ev.clipboardData
    if (!clipboard) return
    // Some clipboard sources expose images as items rather than in the file list. Prefer the
    // file list when present: browsers commonly expose the same image through both APIs.
    let files = [...(clipboard.files || [])].filter((f) => f.type.startsWith('image/'))
    if (!files.length) files = [...(clipboard.items || [])]
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile()).filter(Boolean)
    if (!files.length) return
    // An image copied with text beside it (from a page, say) pastes both.
    if (![...(clipboard.types || [])].includes('text/plain')) ev.preventDefault()
    addImages(files)
  })
  const carriesFiles = (ev) => [...(ev.dataTransfer?.types || [])].includes('Files')
  form.addEventListener('dragover', (ev) => {
    if (!carriesFiles(ev) || !tray) return
    ev.preventDefault()
    form.classList.add('dropping')
  })
  form.addEventListener('dragleave', (ev) => {
    if (!form.contains(ev.relatedTarget)) form.classList.remove('dropping')
  })
  form.addEventListener('drop', (ev) => {
    form.classList.remove('dropping')
    if (!carriesFiles(ev) || !tray) return
    ev.preventDefault()
    addImages([...ev.dataTransfer.files])
    input.focus()
  })

  // Mic and Send sit side by side: the mic whenever voice works here, Send faint until there's text or an
  // image. While a run goes, Stop takes Send's place until there's something to queue.
  const mic = document.getElementById('mic')
  let busyNow = false
  let sending = false
  let micOn = false
  let listening = false
  const canSend = () => {
    const empty = !input.value.trim() && !pending.length
    if (mic) mic.hidden = !micOn
    // While a run goes, Stop stays; Send joins it once there's something to queue.
    sendButton.hidden = busyNow && empty
    sendButton.disabled = empty || sending
    stopButton.hidden = !run
  }
  // The mic: click to speak, click again (or wait out 5 minutes) and the words land in the box to edit.
  if (mic && navigator.mediaDevices?.getUserMedia && window.MediaRecorder) {
    micOn = true
    canSend()
    const MAX_MS = 5 * 60 * 1000
    let rec = null
    let started = 0
    let ticker = 0
    const clock = (ms) => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0')
    const idle = () => {
      listening = false
      mic.setAttribute('aria-pressed', 'false')
      mic.setAttribute('aria-label', 'Speak')
      clearInterval(ticker)
      canSend()
    }
    const insert = (words) => {
      const at = input.selectionStart ?? input.value.length
      const end = input.selectionEnd ?? at
      const before = input.value.slice(0, at)
      const after = input.value.slice(end)
      const pad = before && !/\s$/.test(before) ? ' ' : ''
      const tail = after && !/^\s/.test(after) ? ' ' : ''
      input.value = before + pad + words + tail + after
      const caret = (before + pad + words).length
      input.focus()
      input.setSelectionRange(caret, caret)
      grow()
      canSend()
    }
    mic.addEventListener('click', async () => {
      if (rec) return rec.stop()
      let stream
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch {
        status.textContent = 'Allow the microphone for this site to speak a message'
        return
      }
      const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported?.(t))
      const r = (rec = type ? new MediaRecorder(stream, { mimeType: type }) : new MediaRecorder(stream))
      const chunks = []
      r.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data) }
      r.onstop = async () => {
        rec = null
        stream.getTracks().forEach((t) => t.stop())
        idle()
        const seconds = (Date.now() - started) / 1000
        const blob = new Blob(chunks, { type: (r.mimeType || type || 'audio/webm').split(';')[0] })
        if (seconds < 0.5 || !blob.size) {
          status.textContent = ''
          return
        }
        mic.disabled = true
        status.textContent = 'Turning speech into text'
        try {
          const j = await api('/transcribe', { audio: await readBase64(blob), mimeType: blob.type, seconds })
          if (j.text) insert(j.text)
          status.textContent = j.text ? '' : "Didn't catch any words"
        } catch (err) {
          status.textContent = err.message
        } finally {
          mic.disabled = false
          canSend()
        }
      }
      r.start()
      listening = true
      started = Date.now()
      mic.setAttribute('aria-pressed', 'true')
      mic.setAttribute('aria-label', 'Stop and transcribe')
      status.textContent = 'Listening 0:00'
      ticker = setInterval(() => {
        const ms = Date.now() - started
        if (ms >= MAX_MS && rec) return rec.stop()
        status.textContent = 'Listening ' + clock(ms)
      }, 250)
    })
  }

  const setBusy = (busy) => {
    busyNow = busy
    canSend()
    for (const m of menus) m.close(false)
    if (picker) picker.disabled = busy
  }

  function sendFailed(err) {
    // Signed in as someone else in another tab: this page is stale, so offer Reload, not Retry.
    if (err.code === 'AccountChanged') {
      const reload = el('button', '', 'Reload')
      reload.type = 'button'
      reload.addEventListener('click', () => location.reload())
      status.replaceChildren(upper(err.message) + '. ', reload)
      return
    }
    const retry = el('button', '', 'Retry')
    retry.type = 'button'
    retry.addEventListener('click', () => form.requestSubmit())
    status.replaceChildren('Couldn’t send. ' + upper(err.message) + ' ', retry)
  }

  async function api(path, body) {
    const headers = { accept: 'application/json' }
    if (root.dataset.viewer) headers['x-languid-viewer'] = root.dataset.viewer
    const init = body === undefined
      ? { headers }
      : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }
    const r = await fetch(base + path, init)
    const j = await r.json().catch(() => ({}))
    const message = j.message || 'request failed (' + r.status + ')'
    // The service writes errors for the CLI, lowercase; the page shows them as sentences.
    if (!r.ok) throw Object.assign(new Error(message.charAt(0).toUpperCase() + message.slice(1)), { status: r.status, code: j.error })
    return j
  }

  // 👍/👎 under a reply: say what good looks like, and the moment is saved as an eval case.
  const UP = ${JSON.stringify(THUMB_UP)}
  const DOWN = ${JSON.stringify(THUMB_DOWN)}
  // ICON_COPY and ICON_COPIED as path data, built as elements: the script never writes HTML.
  const COPY = ['M11 8h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z', 'M15 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3']
  const COPIED = ['M4.5 12.5l5 5L19.5 7']
  const thumb = (...ds) => {
    const NS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(NS, 'svg')
    for (const [k, v] of [['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.5'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]) svg.setAttribute(k, v)
    for (const d of ds) svg.appendChild(document.createElementNS(NS, 'path')).setAttribute('d', d)
    return svg
  }
  function feedbackNode(rkey) {
    const d = el('div', 'feedback')
    d.dataset.message = rkey
    for (const [verdict, shape, label] of [['good', UP, 'Good reply'], ['bad', DOWN, 'Bad reply']]) {
      const b = d.appendChild(el('button'))
      b.type = 'button'
      b.dataset.verdict = verdict
      b.appendChild(thumb(shape))
      b.setAttribute('aria-label', label)
      b.title = label
    }
    const c = d.appendChild(el('button'))
    c.type = 'button'
    c.dataset.copy = ''
    c.setAttribute('aria-label', 'Copy reply')
    c.title = 'Copy'
    c.appendChild(thumb(...COPY))
    return d
  }
  // Copy: the reply's markdown, or its text if the source isn't here. The check shows for a moment.
  log.addEventListener('click', async (ev) => {
    const b = ev.target.closest('.feedback > button[data-copy]')
    if (!b) return
    const msg = b.parentElement.previousElementSibling
    if (!msg || !msg.classList.contains('assistant')) return
    clearTimeout(b._reset)
    try {
      await copyText(sources.get(msg) ?? msg.innerText)
      b.replaceChildren(thumb(...COPIED))
      b.title = 'Copied'
      b.setAttribute('aria-label', 'Copied')
    } catch {
      b.title = 'Copy failed'
    }
    b._reset = setTimeout(() => {
      b.replaceChildren(thumb(...COPY))
      b.title = 'Copy'
      b.setAttribute('aria-label', 'Copy reply')
    }, 1500)
  })
  log.addEventListener('click', (ev) => {
    const b = ev.target.closest('.feedback > button[data-verdict]')
    if (!b) return
    const box = b.parentElement
    const verdict = b.dataset.verdict
    for (const x of box.querySelectorAll(':scope > button[data-verdict]')) x.setAttribute('aria-pressed', String(x === b))
    box.querySelector('form')?.remove()
    box.querySelector('.said')?.remove()
    box.classList.add('open')
    const f = box.appendChild(el('form'))
    const who = root.dataset.name || root.dataset.agent
    const label = f.appendChild(el('label', '', verdict === 'good' ? 'What was good?' : 'What should ' + who + ' have done instead?'))
    const note = f.appendChild(el('textarea'))
    note.name = 'note'
    note.id = 'fb-' + box.dataset.message
    label.htmlFor = note.id
    note.maxLength = 2000
    const row = f.appendChild(el('div', 'row'))
    const reset = () => {
      box.classList.remove('open')
      for (const x of box.querySelectorAll(':scope > button[data-verdict]')) x.setAttribute('aria-pressed', 'false')
    }
    const cancel = row.appendChild(el('button', 'quiet', 'Cancel'))
    cancel.type = 'button'
    cancel.addEventListener('click', () => {
      f.remove()
      reset()
    })
    const save = row.appendChild(el('button', 'primary', 'Send feedback'))
    save.type = 'submit'
    save.style.marginLeft = '0'
    f.addEventListener('submit', async (sub) => {
      sub.preventDefault()
      save.disabled = true
      try {
        // Feedback always goes to the holdout: the owner's own test, which the agent never reads.
        const r = await api('/evals/save', { thread, message: box.dataset.message, verdict, note: note.value, holdout: true })
        f.remove()
        box.classList.remove('open')
        const said = box.appendChild(el('span', 'said'))
        said.setAttribute('role', 'status')
        said.append('Thanks. ' + who + ' will work on this overnight. ')
        const undo = said.appendChild(el('button', 'link', 'Undo'))
        undo.type = 'button'
        said.append(' · ')
        const view = said.appendChild(el('a', '', 'View'))
        view.href = base + '/standards/cases/' + encodeURIComponent(r.case) + (r.holdout ? '?by=holdout' : '')
        undo.addEventListener('click', async () => {
          undo.disabled = true
          try {
            await api('/evals/delete', { case: r.case, holdout: r.holdout })
            said.remove()
            reset()
          } catch (err) {
            undo.disabled = false
            said.replaceChildren('Couldn’t undo: ' + err.message + ' ', undo)
          }
        })
      } catch (err) {
        save.disabled = false
        let p = f.querySelector('.error') || f.appendChild(el('p', 'error'))
        p.textContent = err.message
      }
    })
    note.focus()
  })

  // The same labels as callIntention, callSummary and callDetail in web.ts.
  const parse = (args) => {
    try {
      const a = JSON.parse(args)
      return a && typeof a === 'object' && !Array.isArray(a) ? a : null
    } catch {
      return null
    }
  }
  function intention(args) {
    const v = parse(args)?.call_intention
    const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
    return t.length > 160 ? t.slice(0, 159) + '…' : t
  }
  function scriptMethods(code) {
    const out = []
    for (const m of code.matchAll(/tools\.([a-z][a-z0-9-]*(?:_[a-zA-Z0-9-]+){2,})\s*\(|\bnsid\s*:\s*['"${'`'}]([a-zA-Z0-9.-]+)['"${'`'}]/g)) {
      const nsid = m[1] ? m[1].replace(/_/g, '.') : m[2]
      if (nsid === 'ai.languid.xrpc.call' || out.includes(nsid)) continue
      out.push(nsid)
    }
    return out
  }
  function summary(tool, args) {
    let shown = args
    const a = parse(args)
    if (a) {
      const { call_intention, ...rest } = a
      if (tool === 'bash' && typeof a.command === 'string') shown = a.command
      else if (tool === 'send_message' && typeof a.text === 'string') shown = a.text
      else if (tool === 'feedback' && typeof a.text === 'string') shown = a.text
      else if (tool === 'feedback_share') shown = 'Share error reports and feedback with the Languid maintainer'
      else if (typeof a.path === 'string') shown = a.path
      else if (typeof a.label === 'string') shown = a.label
      else if (typeof a.query === 'string') shown = a.query
      else if (typeof a.url === 'string') shown = a.url
      else if ((tool === 'task' || tool === 'notify') && typeof a.title === 'string') shown = a.title
      else if (tool === 'xrpc' && typeof a.code === 'string') shown = scriptMethods(a.code).join(', ') || a.code
      else shown = JSON.stringify(rest)
    }
    shown = shown.replace(/\s+/g, ' ').trim()
    return shown.length > 120 ? shown.slice(0, 119) + '…' : shown
  }
  // As xrpcCallView in xrpc-view.ts.
  function xrpcView(args) {
    const a = parse(args)
    if (!a || typeof a !== 'object' || Array.isArray(a) || typeof a.nsid !== 'string' || !a.nsid) return undefined
    const service = typeof a.service === 'string' && a.service && a.service !== 'pds' ? a.service.replace(/^did:web:/, '').replace(/#.*$/, '') : ''
    const value = (v) => (Array.isArray(v) ? v.map(value).join(', ') : v && typeof v === 'object' ? JSON.stringify(v) : String(v))
    const lines = []
    if (a.params && typeof a.params === 'object' && !Array.isArray(a.params)) {
      for (const [k, v] of Object.entries(a.params)) if (v !== undefined && v !== null) lines.push(k + ': ' + value(v))
    }
    if (a.body !== undefined) lines.push('body: ' + (typeof a.body === 'string' ? a.body : JSON.stringify(a.body, null, 2)))
    return { nsid: a.nsid, host: service, write: a.method === 'POST' || a.body !== undefined, signedOut: a.auth === 'none', lines: lines.join('\n') }
  }
  function detail(tool, args) {
    const a = parse(args)
    if (!a) return args
    if (tool === 'bash' && typeof a.command === 'string') return a.command
    if (tool === 'send_message' && typeof a.text === 'string') return a.text
    if (tool === 'feedback' && typeof a.text === 'string') return a.text
    if (tool === 'xrpc' && typeof a.code === 'string') return a.code
    const { call_intention, ...rest } = a
    const keys = Object.keys(rest)
    if (keys.length && keys.every((k) => ['string', 'number', 'boolean'].includes(typeof rest[k]))) {
      return keys.length === 1 ? String(rest[keys[0]]) : keys.map((k) => k + ': ' + rest[k]).join('\n')
    }
    return JSON.stringify(rest, null, 2)
  }
  // The same as TOOL_LABEL, failReason and clipUrls in web.ts.
  const TOOL_LABEL = ${JSON.stringify(TOOL_LABEL)}
  const AGENT_ONLY_OUTPUT = new Set(${JSON.stringify([...AGENT_ONLY_OUTPUT])})
  function failReason(output) {
    const t = String(output || '').split(/\n\s*Received arguments:/)[0].trim().split('\n')[0].replace(/^Error:\s*/i, '').trim()
    return t.length > 60 ? t.slice(0, 59) + '…' : t
  }
  const clipUrls = (s) => s.replace(/https?:\/\/(\S+)/g, (_, rest) => (rest.length > 48 ? rest.slice(0, 47) + '…' : rest))
  // As sentPlace and sentHtml in web.ts: a message sent on Discord or Telegram reads as a reply after
  // its turn's fold (after any sent before it), with where it went over it.
  function sentPlace(output) {
    const t = String(output || '').trim()
    const m = /^Sent on (Discord|Telegram)(?: in (.+?))?\.$/.exec(t)
    if (m) return m[2] ? m[1] + ' · ' + m[2] : m[1]
    const old = /^sent to (.+)$/.exec(t)
    if (!old) return 'Sent'
    if (old[1] === 'your owner on Telegram') return 'Telegram · your direct messages'
    return old[1].startsWith('#') || old[1] === 'your DMs' ? 'Discord · ' + old[1] : old[1]
  }
  function addSent(d, output) {
    if (byId('.sent-msg', d.dataset.id)) return
    const text = d.querySelector('.io>pre.args')?.textContent || ''
    if (!text.trim()) return
    const box = el('div', 'sent-msg')
    box.dataset.id = d.dataset.id
    const to = el('p', 'sent-to')
    to.insertAdjacentHTML('afterbegin', ${JSON.stringify(ICON_SENT)})
    to.appendChild(el('span', null, sentPlace(output)))
    box.append(to, render(el('div', 'msg assistant'), text))
    let at = d.closest('details.work')
    while (at && at.nextElementSibling?.matches('.sent-msg')) at = at.nextElementSibling
    if (at) {
      const stick = atBottom()
      at.after(arrive(box))
      settle(stick)
    } else add(box)
  }

  // A change to a file, as changeHtml in web.ts draws it: the file and counts, then each hunk's lines.
  const DIFF_KIND = { ' ': 'ctx', '+': 'add', '-': 'del' }
  function changeNode(c) {
    const d = el('div', 'diff')
    const head = d.appendChild(el('div', 'diff-head'))
    const cut = c.path.lastIndexOf('/') + 1
    head.appendChild(el('span', 'diff-path')).append(el('span', 'dir', c.path.slice(0, cut)), c.path.slice(cut))
    head.appendChild(el('span', 'diff-n')).append(el('span', 'a', '+' + c.added), ' ', el('span', 'r', '−' + c.removed))
    for (const h of c.hunks) {
      const hunk = d.appendChild(el('div', 'diff-hunk'))
      for (const l of h) {
        const row = hunk.appendChild(el('div', 'dl ' + (l[0] === '…' ? 'fold' : DIFF_KIND[l[0]])))
        row.appendChild(el('span', 'dg', l[0] === '…' ? '' : l[0]))
        const t = row.appendChild(el('span', 'dt', l[0] === '…' ? l[1] + ' unchanged lines' : null))
        if (l[0] !== '…') for (const [text, changed] of l[1]) t.append(changed ? el('mark', null, text) : text)
      }
    }
    return d
  }
  // What a call does, as argsHtml in web.ts: the diff the service sent with it, else its detail.
  const argsNode = (e, cls) => (e.change ? changeNode(e.change) : el('pre', cls, detail(e.tool, e.arguments)))

  const agentName = root.dataset.name || root.dataset.agent
  // The owner's own account works as "Working", as workingLabel in web.ts says it.
  const workingText = 'you' in root.dataset ? 'Working' : agentName + ' is working'
  // Who an approval asks as, as agentAskLabel in web.ts says it.
  const askName = 'you' in root.dataset ? root.dataset.handle : agentName
  const lowerFirst = (t) => (/^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t)

  // A call's line, as callHtml in web.ts draws it: a dot for its state, its intention, the tool and computer.
  function callNode(e) {
    const d = el('details', 'tool live')
    d.dataset.id = e.id
    const s = el('summary')
    const dot = el('span', 'dot')
    dot.setAttribute('role', 'img')
    dot.setAttribute('aria-label', 'running')
    s.appendChild(dot)
    const said = intention(e.arguments)
    const what = s.appendChild(el('span', 'what', said || null))
    const shown = said ? '' : summary(e.tool, e.arguments)
    if (shown) what.appendChild(el('code', null, shown))
    s.appendChild(document.createTextNode(' '))
    const name = s.appendChild(el('span', 'tool-name'))
    if (TOOL_LABEL[e.tool]) name.appendChild(document.createTextNode(TOOL_LABEL[e.tool]))
    else name.appendChild(el('code', null, e.tool))
    if (e.computer) name.appendChild(document.createTextNode(' · ' + e.computer))
    const running = name.appendChild(el('span', 'call-running', ' · Running'))
    running.setAttribute('aria-hidden', 'true')
    const io = el('div', 'io')
    io.append(argsNode(e, 'args'), el('pre', 'out'))
    d.append(s, io)
    return d
  }

  // A run of calls that failed the same way, as repeatHtml in web.ts draws it: its line follows its latest call.
  function refreshGroup(g) {
    const calls = [...g.querySelectorAll(':scope>.list>details.tool')]
    const last = calls.findLast((c) => c.classList.contains('live')) || calls[calls.length - 1]
    if (!last) return
    g.querySelector(':scope>summary>.latest').replaceChildren(...[...last.querySelector(':scope>summary').childNodes].map((n) => n.cloneNode(true)))
    const count = g.querySelector(':scope>summary>.count')
    count.textContent = calls.length + ' calls'
    const fails = calls.filter((c) => c.classList.contains('err')).length
    if (fails) count.append(' · ', el('span', 'fails', fails + ' failed'))
    for (const c of ['live', 'awaiting', 'ok', 'err']) g.classList.toggle(c, last.classList.contains(c))
  }
  // A turn's calls fold into one line, as workHtml in web.ts draws it; what the agent says between calls stays out, between
  // folds. The fold in progress is the last one since the owner last spoke, with nothing the agent said after it.
  const turnStart = '.msg.user,.pics,details.task-result,.ch-post'
  const said = '.msg.assistant:not(.working)'
  function currentWork() {
    for (let n = log.lastElementChild; n; n = n.previousElementSibling) {
      if (n.matches('details.work')) return n
      if (n.matches(turnStart) || n.matches(said)) return null
    }
    return null
  }
  // A fold that words came after is done: it says Done and how many steps.
  function settleWork(except) {
    for (const w of log.querySelectorAll('details.work.live')) {
      if (w === except) continue
      w.classList.remove('live')
      w.classList.add('ok')
      refreshWork(w)
    }
  }
  function workNode() {
    const w = el('details', 'work live')
    const s = el('summary')
    const dot = el('span', 'dot')
    dot.setAttribute('role', 'img')
    dot.setAttribute('aria-label', 'running')
    dot.insertAdjacentHTML('afterbegin', ${JSON.stringify(WORK_ICON)})
    s.appendChild(dot)
    s.append(el('span', 'what'), el('span', 'count'))
    s.insertAdjacentHTML('beforeend', ${JSON.stringify(WORK_CHEVRON)})
    w.append(s, el('div', 'trail'))
    return w
  }
  // What the line says: while the run goes on, the step running now or else the latest; after, Done and how many steps.
  function refreshWork(w) {
    if (!w) return
    const calls = [...w.querySelectorAll('details.tool')]
    const fails = calls.filter((c) => c.classList.contains('err')).length
    const live = w.classList.contains('live')
    const now = calls.findLast((c) => c.classList.contains('live'))
    const what = w.querySelector(':scope>summary>.what')
    // Between steps it keeps the latest step's line; only before the first step does it say Working.
    const shown = now || calls[calls.length - 1]
    what.textContent = !live ? (shown ? shown.querySelector(':scope>summary>.what').textContent : 'Done') : now ? now.querySelector(':scope>summary>.what').textContent : calls.some((c) => c.classList.contains('awaiting')) ? 'Waiting for you' : shown ? shown.querySelector(':scope>summary>.what').textContent : workingText
    const count = w.querySelector(':scope>summary>.count')
    count.textContent = calls.length + (calls.length === 1 ? ' step' : ' steps')
    if (fails) count.append(' · ', el('span', 'fails', fails + ' failed'))
    w.querySelector(':scope>summary>.dot').setAttribute('aria-label', live ? 'running' : w.classList.contains('err') ? 'failed' : 'done')
  }
  // A call joins the turn's latest fold. Once the agent has said something since that fold, the words stay where they are
  // (Cameron, 2026-12-03: "useful information that was hidden in the work block") and the call starts a new fold after them.
  // Only the reply, after the last call, keeps 👍/👎 and copy.
  function addCall(d) {
    const stick = atBottom()
    let w = currentWork()
    if (!w) {
      for (let n = log.lastElementChild; n && !n.matches(turnStart); n = n.previousElementSibling) if (n.matches('.feedback')) n.remove()
      w = workNode()
      add(w)
      settleWork(w)
    }
    const trail = w.querySelector(':scope>.trail')
    // A step fades in only where it can be seen: in a closed fold it would fade the next time the fold opens.
    trail.appendChild(w.open ? arrive(d) : d)
    refreshWork(w)
    settle(stick)
    return d
  }

  // Nodes from the service's [tag, attributes, ...children] (CardNode in machine-card.ts): text stays text.
  function buildNode(n, svg) {
    if (typeof n === 'string') return document.createTextNode(n)
    const [tag, attrs, ...kids] = n
    const inSvg = svg || tag === 'svg'
    const node = inSvg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag)
    for (const [k, v] of Object.entries(attrs || {})) if (!/^on/i.test(k)) node.setAttribute(k, v === true ? '' : String(v))
    for (const c of kids) node.appendChild(buildNode(c, inSvg))
    return node
  }

  // The question about a call, as approvalHtml in web.ts draws it.
  function approvalNode(e) {
    // A Machine create or update comes from the service as its card's nodes (machineCard in machine-card.ts).
    if (Array.isArray(e.card)) return buildNode(e.card, false)
    const box = el('div', 'approval')
    box.dataset.id = e.id
    box.dataset.run = run
    const need = el('p', 'need', 'Needs you')
    need.insertAdjacentHTML('afterbegin', ${JSON.stringify(ICON_NEEDS_YOU)})
    box.appendChild(need)
    const said = intention(e.arguments)
    const x = e.tool === ${JSON.stringify(XRPC_CALL)} ? xrpcView(e.arguments) : undefined
    const sc = e.tool === ${JSON.stringify(REQUEST_SCOPES)} ? parse(e.arguments) : undefined
    // A record write: the service drew its card (recordCard in record-card.ts).
    if (Array.isArray(e.record)) box.appendChild(buildNode(e.record, false))
    else if (sc && Array.isArray(sc.summary)) {
      // As scopeQuestionHtml in web.ts: the service wrote each request's summary.
      const reqs = Array.isArray(sc.requests) ? sc.requests : []
      const every = (k) => reqs.length > 0 && reqs.every((r) => r && r.kind === k)
      const ask = reqs.some((r) => r && r.kind === 'oauth-scope') ? 'oauth' : every('space') ? 'space' : every('mcp-server') ? 'mcp-server' : 'mixed'
      // scopeQuestion's lines for each kind, the agent's name left out.
      const question = (${JSON.stringify(Object.fromEntries((['oauth', 'space', 'mcp-server', 'mixed'] as const).map((k) => [k, scopeQuestion('', k)])))})[ask]
      box.appendChild(el('p', 'q', askName + question.q))
      box.appendChild(el('p', 'sub', question.sub))
      if (typeof sc.reason === 'string' && sc.reason) box.appendChild(el('p', 'said', sc.reason))
      box.appendChild(el('pre', null, sc.summary.map(String).join('\n')))
      const raw = el('p', 'sub scopes')
      for (const r of Array.isArray(sc.requests) ? sc.requests : []) {
        const text = r && typeof r.scope === 'string' ? r.scope.replace(/%23/g, '#') : r && typeof r.space === 'string' ? r.space : r && typeof r.url === 'string' ? r.url : undefined
        if (text) raw.append(...(raw.childNodes.length ? [document.createElement('br')] : []), el('code', null, text))
      }
      // Behind a fold: protocol details for anyone who wants them, never the question itself.
      const fold = el('details', 'raw')
      fold.append(el('summary', null, 'Details'), raw)
      box.appendChild(fold)
    } else if (x) {
      // As xrpcQuestionHtml in web.ts.
      const q = el('p', 'q', askName + ' would like to call ')
      q.appendChild(el('code', null, x.nsid))
      box.appendChild(q)
      box.appendChild(el('p', 'sub', [x.host || 'own account', ...(x.signedOut ? ['without signing in'] : []), ...(x.write ? ['makes a change'] : [])].join(' · ')))
      if (said) box.appendChild(el('p', 'said', said))
      if (x.lines) box.appendChild(el('pre', null, x.lines))
    } else {
      box.appendChild(el('p', 'q', askName + ' would like to ' + (said ? clipUrls(lowerFirst(said)) : 'run ' + e.tool)))
      box.appendChild(el('p', 'sub', e.mcp ? (e.mcp.local ? e.mcp.tool + ' · MCP server ' + e.mcp.where : e.mcp.server + ' · ' + e.mcp.tool + ' · acts as you on ' + e.mcp.where) : (TOOL_LABEL[e.tool] || e.tool) + (e.computer ? ' on ' + e.computer : '')))
      box.appendChild(argsNode(e))
    }
    const buttons = el('div', 'buttons')
    const yes = el('button', 'yes', 'Allow')
    yes.type = 'button'
    yes.dataset.approve = 'yes'
    const no = el('button', null, 'Deny')
    no.type = 'button'
    no.dataset.approve = 'no'
    buttons.append(yes)
    // As alwaysButton in web.ts.
    if (e.always && (e.computer || e.always.service || e.always.xrpc || e.always.domain || e.always.mcp)) {
      const always = el('button', null, 'Always allow')
      if (e.always.xrpc) {
        always.textContent = 'Always allow '
        always.appendChild(el('code', null, e.always.xrpc))
        always.title = 'Allow, and from now on let ' + askName + ' call ' + e.always.xrpc + ' without asking'
      } else if (e.always.mcp) {
        always.title = 'Allow, and from now on let ' + askName + ' run ' + e.tool + ' without asking'
      } else if (e.always.domain) {
        always.textContent = 'Always allow '
        always.appendChild(el('code', null, e.always.domain))
        always.title = 'Allow, and from now on let ' + askName + ' read ' + e.always.domain + ' without asking'
      } else if (e.always.service) {
        const label = e.always.service === 'pds' ? 'your agent’s own account' : e.always.service.startsWith('did:web:') ? e.always.service.slice(8) : e.always.service
        always.textContent = 'Always allow '
        always.appendChild(el('code', null, label))
        always.title = 'Allow, and from now on let ' + askName + ' make authenticated XRPC calls to ' + label + ' without asking'
      } else {
        const command = e.always.command
        if (command) {
          always.textContent = 'Always allow '
          always.appendChild(el('code', null, command))
        }
        always.title = 'Allow, and from now on let ' + askName + ' run ' + (command ? '“' + command + '”' : e.tool) + ' on ' + e.computer + ' without asking'
      }
      always.type = 'button'
      always.dataset.approve = 'always'
      buttons.append(always)
    }
    buttons.append(no)
    box.appendChild(buttons)
    return box
  }

  // An answered question goes, once: its call's line in the fold says what you chose. A Machine card stays, answered.
  function settleApproval(box, approved, reason) {
    if (box.classList.contains('mcard')) return answered(box, approved, reason)
    if (!box.isConnected) return
    box.remove()
    const call = byId('details.tool', box.dataset.id)
    call?.querySelector('.tool-name')?.append(' · you ' + (approved ? 'allowed' : 'denied') + (reason ? ': ' + reason : ''))
    syncRunActivity()
  }

  function answered(box, approved, reason) {
    const buttons = box.querySelector('.buttons')
    if (!buttons) return
    if (box.classList.contains('mcard')) {
      // The card keeps the routine as it was asked; once set up, the thread shows its line on the next load.
      box.classList.remove('editing')
      for (const x of box.querySelectorAll('form.mc-edit,.mc-error')) x.remove()
      const done = box.dataset.machine === 'update' ? 'Saved' : 'Set up'
      buttons.replaceWith(el('div', 'answer', approved ? done + (reason ? ': ' + reason : '') : reason === 'not now' ? 'Not now' : 'Not ' + done.toLowerCase() + (reason ? ': ' + reason : '')))
      return
    }
    buttons.replaceWith(el('div', 'answer', (approved ? 'Allowed' : 'Denied') + (reason ? ': ' + reason : '')))
  }

  // A routine card's Edit: the Routines page's fields, inside the card. Set up then sends what changed.
  const MACHINE_UNITS = { minutes: 60, hours: 3600, days: 86400, weeks: 604800 }
  function syncWhen(f) {
    const when = f.elements.when.value
    for (const s of f.querySelectorAll('.mc-sub')) s.hidden = s.dataset.when !== when
    const every = f.elements.repeat.value === 'every'
    f.elements.every.hidden = !every
    f.elements.unit.hidden = !every
  }
  function machineEditing(box, open) {
    const f = box.querySelector('form.mc-edit')
    if (!f) return
    box.classList.toggle('editing', open)
    f.hidden = !open
    box.querySelector('[data-machine-edit]').hidden = open
    box.querySelector('[data-machine-cancel]').hidden = !open
    box.querySelector('[data-approve=no]').hidden = open
    const error = box.querySelector('.mc-error')
    if (error) error.hidden = true
    if (open) f.elements.name.focus()
    else {
      f.reset()
      syncWhen(f)
      box.querySelector('[data-machine-edit]').focus()
    }
  }
  // Only what the owner changed: a field left alone keeps the agent's value.
  function machineEdits(box) {
    const f = box.querySelector('form.mc-edit')
    if (!f || f.hidden) return undefined
    const v = (n) => f.elements[n]
    const changed = (n) => v(n) && (v(n).type === 'checkbox' ? v(n).checked !== v(n).defaultChecked : v(n).tagName === 'SELECT' ? !v(n).options[v(n).selectedIndex].defaultSelected : v(n).value !== v(n).defaultValue)
    const edits = {}
    if (changed('name')) edits.name = v('name').value
    if (changed('goal')) edits.goal = v('goal').value
    // "keep": the agent's trigger stays (when something changes, say); only a schedule is made here.
    if (['when', 'at', 'repeat', 'every', 'unit'].some(changed) && v('when').value === 'schedule') {
      {
        const at = new Date(v('at').value)
        if (Number.isNaN(at.getTime())) throw new Error('Pick when it starts.')
        edits.trigger = { type: 'schedule', startsAt: at.toISOString(), ...(v('repeat').value === 'every' ? { intervalSeconds: Number(v('every').value) * MACHINE_UNITS[v('unit').value] } : {}) }
      }
    }
    return Object.keys(edits).length ? edits : undefined
  }
  log.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-machine-edit],button[data-machine-cancel]')
    if (b) machineEditing(b.closest('.mcard'), b.matches('[data-machine-edit]'))
  })
  log.addEventListener('change', (ev) => {
    const f = ev.target.closest('form.mc-edit')
    if (f) syncWhen(f)
  })
  log.addEventListener('submit', (ev) => {
    if (!ev.target.matches('form.mc-edit')) return
    ev.preventDefault()
    ev.target.closest('.mcard').querySelector('button[data-approve=yes]')?.click()
  })

  function endCall(call, state) {
    call.classList.remove('live', 'awaiting')
    if (state !== 'no result') call.classList.add(state === 'failed' ? 'err' : 'ok')
    call.querySelector('.dot').setAttribute('aria-label', state)
    call.querySelector('.call-running')?.remove()
    if (state === 'failed' && !call.querySelector('.tool-name .why')) {
      const why = failReason(call.querySelector('.out')?.textContent)
      if (why) call.querySelector('.tool-name')?.append(' · ', el('span', 'why', why))
    }
    const group = call.closest('details.calls')
    if (group) refreshGroup(group)
    refreshWork(call.closest('details.work'))
  }

  function clearRunActivity() {
    clearPending()
    for (const call of log.querySelectorAll('details.tool:is(.live,.awaiting)')) endCall(call, 'no result')
    for (const box of log.querySelectorAll('.approval .buttons')) box.remove()
  }

  function handle(e) {
    if (e.type === 'queued_sent') {
      // A queued message is in the thread now: it moves into the conversation where the agent read it,
      // and goes up under the bar like one just sent.
      const stick = atBottom()
      for (const n of [...queuedBox.children]) if (n.dataset.id === e.id) n.remove()
      queuedBox.hidden = !queuedBox.children.length
      const pics = queuedPics.get(e.id) || []
      queuedPics.delete(e.id)
      let row = null
      if (pics.length) {
        row = el('div', 'pics')
        for (const p of pics) {
          const img = row.appendChild(el('img'))
          img.src = p.url
          img.alt = 'Image sent with the message'
        }
        add(row)
      }
      if (e.text) {
        const msg = el('div', 'msg user')
        msg.appendChild(el('span', 'who', 'You'))
        msg.appendChild(document.createTextNode(e.text))
        add(msg)
        row = row || msg
      }
      if (row) hold(row, stick)
      return
    }
    if (e.type === 'text') {
      clearPending()
      add(render(el('div', 'msg assistant'), e.text))
    } else if (e.type === 'saved') {
      const replies = log.querySelectorAll('.msg.assistant:not(.working):not(.sent-msg>.msg)')
      const last = replies[replies.length - 1]
      // Words said on the way (in a fold) get none: only the reply does.
      if (last && !last.classList.contains('note') && !(last.nextElementSibling && last.nextElementSibling.classList.contains('feedback'))) {
        const stick = atBottom()
        last.after(arrive(feedbackNode(e.message)))
        settle(stick)
      }
    } else if (e.type === 'tool_call') {
      if (!byId('details.tool', e.id)) addCall(callNode(e))
    } else if (e.type === 'tool_result') {
      const d = byId('details.tool', e.id) || addCall(callNode({ id: e.id, tool: e.tool, arguments: '' }))
      const out = e.output.length > 4000 ? e.output.slice(0, 4000) + '\n… (' + (e.output.length - 4000) + ' more characters)' : e.output
      d.querySelector('.out').textContent = AGENT_ONLY_OUTPUT.has(e.tool) && !e.isError ? '' : out
      const task = e.tool === 'task' ? /(?:^|\n)(?:Task|Helper) thread: ([a-z0-9]+)\s*$/.exec(e.output || '') : null
      if (task && !d.querySelector('.task-link')) {
        const a = el('a', null, 'Open thread')
        a.href = '?thread=' + encodeURIComponent(task[1])
        d.querySelector('.io').appendChild(el('p', 'task-link')).appendChild(a)
        tasksPending++
      }
      endCall(d, e.isError ? 'failed' : 'done')
      if (e.tool === 'send_message' && !e.isError) addSent(d, e.output)
    } else if (e.type === 'approval') {
      if (!byId('.approval', e.id)) { add(approvalNode(e)); attention('Needs you') }
    } else if (e.type === 'decision') {
      const box = byId('.approval', e.id)
      if (box) settleApproval(box, e.approved, e.reason)
    }
  }

  // Between steps, hold the place where the next reply will land. A live call or approval
  // already says what is happening. Update once after each batch so the line never flashes between events.
  function syncRunActivity() {
    if (!run) return clearPending()
    const approvals = new Set([...log.querySelectorAll('.approval:has(.buttons)')].map((box) => box.dataset.id))
    const calls = log.querySelectorAll('details.tool:is(.live,.awaiting)')
    const groups = new Set()
    for (const call of calls) {
      const awaiting = approvals.has(call.dataset.id)
      if (awaiting === call.classList.contains('awaiting')) continue
      call.classList.toggle('awaiting', awaiting)
      call.classList.toggle('live', !awaiting)
      call.querySelector('.dot').setAttribute('aria-label', awaiting ? 'needs approval' : 'running')
      const group = call.closest('details.calls')
      if (group) groups.add(group)
    }
    for (const group of groups) refreshGroup(group)
    // Once the turn has a fold, its line says what's happening.
    const w = currentWork()
    if (w) {
      w.classList.add('live')
      w.classList.remove('ok', 'err')
      refreshWork(w)
      return clearPending()
    }
    if (calls.length || approvals.size) return clearPending()
    if (working?.parentNode === log) return
    working = el('div', 'msg assistant working')
    working.setAttribute('role', 'status')
    working.insertAdjacentHTML('afterbegin', ${JSON.stringify(ICON_SPIN)})
    working.appendChild(el('span', 'what', workingText))
    add(working)
  }

  function clearPending() {
    working?.remove()
    working = null
  }

  async function poll() {
    if (!run) return
    const mine = run
    const nextPoll = () => { if (run === mine) poll() }
    let st
    try {
      st = await api('/runs/' + encodeURIComponent(run) + '?since=' + since + (tz ? '&tz=' + encodeURIComponent(tz) : ''))
      // A message sent as the run ended started another: this poll's run is over.
      if (run !== mine) return
      failures = 0
      if (status.textContent === 'Reconnecting') status.textContent = ''
    } catch (err) {
      if (run !== mine) return
      if (err.status === 404) return lost()
      failures++
      if (!status.textContent) status.textContent = 'Reconnecting'
      return setTimeout(nextPoll, Math.min(10000, 1000 * failures))
    }
    for (const e of st.events) handle(e)
    if (st.status === 'running') showQueued(st.queued || [])
    if (st.title && st.thread) renamed(st.thread, st.title)
    since = st.next
    if (st.status === 'running') {
      syncRunActivity()
      setTimeout(nextPoll, 500)
    } else finish(st)
  }

  function followRun() {
    failures = 0
    setBusy(true)
    syncRunActivity()
    poll()
  }

  function finish(st) {
    clearRunActivity()
    run = ''
    // The folds settle on Done, closed even when steps failed: failures happen all the time.
    settleWork(null)
    // Queued messages the run didn't take go back in the box, with their images, to send or change.
    const unsent = (st.unsent || []).filter((u) => queuedPics.has(u.id) || u.text)
    if (unsent.length) {
      for (const u of unsent) pending.push(...(queuedPics.get(u.id) || []))
      input.value = [...unsent.map((u) => u.text), input.value.trim()].filter(Boolean).join('\n\n')
      renderTray()
      grow()
    }
    queuedBox.replaceChildren()
    queuedBox.hidden = true
    queuedPics.clear()
    setBusy(false)
    if (status.textContent === 'Reconnecting') status.textContent = ''
    if (st.stopped || unsent.length) status.textContent = (st.stopped ? 'Stopped' : '') + (unsent.length ? (st.stopped ? '. ' : '') + 'Your queued ' + (unsent.length === 1 ? 'message is' : 'messages are') + ' back in the box' : '')
    if (st.status === 'error') add(el('p', 'error', upper(st.error || 'the run failed.')))
    attention(st.status === 'error' ? 'Failed' : st.stopped ? 'Stopped' : 'Done')
    input.focus()
    watchTasks()
  }

  // While tasks started here are out, ask now and then whether one came back. A result wakes the
  // thread with a run: reload to show it, unless something is being written, then follow the run.
  let watching = false
  async function watchTasks() {
    if (watching || !thread) return
    watching = true
    while (tasksPending > 0) {
      await new Promise((r) => setTimeout(r, 4000))
      if (run || document.hidden) continue
      let st
      try {
        st = await api('/tasks?thread=' + encodeURIComponent(thread))
      } catch (err) {
        continue
      }
      if (run) continue
      const quiet = !input.value.trim() && !pending.length
      if (st.run) {
        if (quiet) return location.reload()
        run = st.run
        since = 0
        followRun()
      } else if (st.pending < tasksPending && quiet) return location.reload()
      tasksPending = st.pending
    }
    watching = false
  }

  // The service no longer has the run (it restarted): say so on any open question, and pick the
  // thread up, which asks again for whatever was waiting. The service resumes it too; whichever
  // asks first starts it and the other follows the same run.
  function lost() {
    // An open question outlives a restart: the service keeps it waiting under the run it picks up. The page reloads
    // to show it bound to that run, buttons and all (the draft is kept), rather than calling it unanswered
    // (Cameron, 2026-12-09: "Approvals should have absolutely nothing to do with restarts").
    if (log.querySelector('.approval .buttons')) {
      // Once a minute at most: if the reloaded page still can't find the run, the buttons stay and a press says so.
      let last = 0
      try { last = Number(sessionStorage.getItem('languid:lost-reload')) || 0 } catch {}
      if (!pending.length && Date.now() - last > 60000) {
        try { sessionStorage.setItem('languid:lost-reload', String(Date.now())) } catch {}
        return location.reload()
      }
      for (const box of log.querySelectorAll('.approval .buttons')) {
        const again = el('button', '', 'Show it again')
        again.type = 'button'
        again.addEventListener('click', () => location.reload())
        const row = el('div', 'buttons')
        row.appendChild(again)
        box.replaceWith(row)
      }
    }
    finish({ status: 'done' })
    if (log.querySelector('.resume')) return
    pickUp(add(resumeNode(true)))
  }
  function resumeNode(pending) {
    const box = el('div', 'resume')
    if (pending) {
      box.dataset.pending = ''
      box.appendChild(el('p', '', 'Languid restarted. ' + agentName + ' is picking up from there.'))
      return box
    }
    box.appendChild(el('p', '', agentName + ' stopped when Languid restarted.'))
    const b = box.appendChild(el('button', '', 'Continue'))
    b.type = 'button'
    b.dataset.resume = ''
    return box
  }
  // Resume the thread; box is its .resume line. If that fails, the line offers Continue instead.
  // While the service is still picking the thread up itself (503), ask again until its run is there.
  async function pickUp(box, tries = 0) {
    if (run) return
    const b = box.querySelector('button')
    if (b) b.disabled = true
    try {
      const body = { thread }
      if (picker && picker.dataset.value) body.computer = picker.dataset.value
      if (approvalPicker) body.approval = approvalPicker.dataset.value
      const r = await api('/resume', body)
      if (b) box.remove()
      run = r.run
      since = r.since || 0
      followRun()
    } catch (err) {
      // Nothing left to pick up (another tab did): show the thread as it is now.
      if (err.status === 409) return location.reload()
      if (err.status === 503 && tries < 40) {
        if (b) box.replaceWith((box = resumeNode(true)))
        return setTimeout(() => pickUp(box, tries + 1), Math.min(1000 * (tries + 1), 5000))
      }
      if (b) b.disabled = false
      else box.replaceWith(resumeNode(false))
      if (err.status !== 503) status.textContent = upper(err.message)
    }
  }
  log.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-resume]')
    if (b) pickUp(b.closest('.resume'))
  })
  { const box = log.querySelector('.resume[data-pending]'); if (box) pickUp(box) }

  log.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button[data-approve]')
    if (!b) return
    const box = b.closest('.approval')
    const card = box.classList.contains('mcard')
    const cardError = box.querySelector('.mc-error')
    for (const x of box.querySelectorAll('button')) x.disabled = true
    if (b.dataset.approve === 'all') return choosePermission('allow', box.dataset.run)
    try {
      const always = b.dataset.approve === 'always'
      // A Machine card: Not now tells the agent so; Set up carries the owner's edits.
      const edits = card && b.dataset.approve === 'yes' ? machineEdits(box) : undefined
      const extra = card ? (b.dataset.approve === 'no' ? { notNow: true } : edits ? { edits } : {}) : {}
      const r = await api('/runs/' + encodeURIComponent(box.dataset.run) + '/approve', { id: box.dataset.id, approved: always || b.dataset.approve === 'yes', ...(always ? { always } : {}), ...extra })
      // More access for an agent on your own account: Allow goes on to signing in again as it, in this tab.
      if (r.signIn) return location.assign(r.signIn)
      // Only a computer's rule belongs in this list; a service or method rule lives in Settings → Permissions.
      if (r.rule && !r.rule.command && r.rule.computer) addRule(r.rule)
      // Answered: the question goes now, not when (or whether) the run's decision event reaches this page, so
      // the next one is where this one was (Cameron, 2026-12-09: approving didn't collapse them, so he had to scroll up).
      if (!card) settleApproval(box, always || b.dataset.approve === 'yes')
    } catch (err) {
      if (err.status === 404) return lost()
      for (const x of box.querySelectorAll('button')) x.disabled = false
      if (cardError) {
        cardError.textContent = upper(err.message)
        cardError.hidden = false
      } else status.textContent = upper(err.message)
    }
  })

  // Renaming a thread from the picker: the name is a record field, so every client sees it.
  // The link becomes a text field in place; Enter or leaving it saves, Escape cancels.
  document.addEventListener('click', async (ev) => {
    const button = ev.target.closest('.threads .rename')
    if (!button) return
    const item = button.parentElement
    const link = item?.querySelector('a')
    if (!item || !link || item.querySelector('.rename-input')) return
    const rkey = button.dataset.thread
    // In the panel the link also holds the time, so the name is its .t; elsewhere it's the whole link.
    const before = button.dataset.name || (link.querySelector('.t') || link).textContent || ''
    const field = el('input', 'rename-input')
    field.type = 'text'
    field.value = before
    field.maxLength = 200
    field.setAttribute('aria-label', 'Thread name')
    let done = false
    const finish = async (save) => {
      if (done) return
      done = true
      const title = field.value.replace(/\s+/g, ' ').trim()
      if (!save || !title || title === before) {
        field.replaceWith(link)
        button.hidden = false
        return
      }
      try {
        const saved = await api('/threads/rename', { thread: rkey, title })
        // The edited link is out of the page until finally puts it back, so name it here too.
        ;(link.querySelector('.t') || link).textContent = saved.title
        if (link.title) link.title = saved.title
        renamed(rkey, saved.title)
      } catch (err) {
        status.textContent = upper(err.message)
      } finally {
        field.replaceWith(link)
        button.hidden = false
      }
    }
    link.replaceWith(field)
    button.hidden = true
    field.focus()
    field.select()
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); void finish(true) }
      else if (e.key === 'Escape') { e.preventDefault(); void finish(false) }
    })
    field.addEventListener('blur', () => void finish(true))
  })

  stopButton.addEventListener('click', async () => {
    if (!run) return
    stopButton.disabled = true
    try {
      await api('/runs/' + encodeURIComponent(run) + '/stop', {})
    } catch (err) {
      status.textContent = upper(err.message)
    } finally {
      stopButton.disabled = false
    }
  })

  // Messages sent while the agent works wait under the chat until its next step takes them. Until
  // then each can be edited or removed; every open chat shows them (the run's status lists them).
  function queuedNode(q) {
    const box = el('div', 'msg user')
    box.dataset.id = q.id
    box.dataset.at = String(Date.now())
    box.appendChild(el('span', 'q-text', q.text))
    if (q.images) box.appendChild(el('span', 'q-pics', q.images === 1 ? '1 image' : q.images + ' images'))
    const bar = box.appendChild(el('span', 'q-bar'))
    bar.appendChild(el('span', 'q-label', 'Queued'))
    for (const [cls, label] of [['q-edit', 'Edit'], ['q-remove', 'Remove']]) {
      const b = bar.appendChild(el('button', cls, label))
      b.type = 'button'
    }
    return box
  }
  function showQueued(list) {
    const ids = new Set(list.map((q) => q.id))
    // One just sent may be newer than the status that's arriving: leave it a moment.
    for (const n of [...queuedBox.children]) if (!ids.has(n.dataset.id) && Date.now() - Number(n.dataset.at) > 3000) n.remove()
    for (const q of list) {
      const n = [...queuedBox.children].find((x) => x.dataset.id === q.id)
      if (!n) queuedBox.appendChild(queuedNode(q))
      else if (!n.classList.contains('editing')) n.querySelector('.q-text').textContent = q.text
    }
    queuedBox.hidden = !queuedBox.children.length
  }
  function editQueued(box) {
    if (box.classList.contains('editing')) return
    box.classList.add('editing')
    const shown = box.querySelector('.q-text')
    const field = el('textarea')
    field.value = shown.textContent
    field.setAttribute('aria-label', 'Edit queued message')
    shown.replaceWith(field)
    const bar = box.querySelector('.q-bar')
    const before = [...bar.children]
    const save = el('button', 'q-save', 'Save')
    const cancel = el('button', 'q-cancel', 'Cancel')
    save.type = cancel.type = 'button'
    bar.replaceChildren(el('span', 'q-label', 'Editing'), cancel, save)
    const done = (text) => {
      shown.textContent = text
      field.replaceWith(shown)
      bar.replaceChildren(...before)
      box.classList.remove('editing')
    }
    cancel.addEventListener('click', () => done(shown.textContent))
    save.addEventListener('click', async () => {
      save.disabled = true
      try {
        const r = await api('/queued', { thread, id: box.dataset.id, text: field.value })
        if (r.removed) return box.remove(), (queuedBox.hidden = !queuedBox.children.length)
        done(r.text)
      } catch (err) {
        save.disabled = false
        status.textContent = err.status === 409 ? 'Too late to edit: ' + agentName + ' already started on this' : upper(err.message)
        if (err.status === 409) done(shown.textContent)
      }
    })
    field.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); save.click() }
      else if (ev.key === 'Escape') { ev.preventDefault(); cancel.click() }
    })
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)
  }
  queuedBox.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button')
    const box = b && b.closest('#queued>.msg')
    if (!box) return
    if (b.classList.contains('q-edit')) return editQueued(box)
    if (!b.classList.contains('q-remove')) return
    b.disabled = true
    try {
      await api('/queued', { thread, id: box.dataset.id, remove: true })
      for (const p of queuedPics.get(box.dataset.id) || []) URL.revokeObjectURL(p.url)
      queuedPics.delete(box.dataset.id)
      box.remove()
      queuedBox.hidden = !queuedBox.children.length
    } catch (err) {
      b.disabled = false
      status.textContent = err.status === 409 ? 'Too late to remove: ' + agentName + ' already started on this' : upper(err.message)
    }
  })
  async function queueMessage(text) {
    const going = pending.slice()
    sending = true
    status.textContent = ''
    canSend()
    try {
      await Promise.all(going.map((p) => p.ready))
      const sent = going.filter((p) => p.data)
      if (!text && !sent.length) return
      const body = { text, thread, queue: true }
      if (sent.length) body.images = sent.map((p) => ({ data: p.data, mimeType: p.mimeType }))
      if (picker && picker.dataset.value) body.computer = picker.dataset.value
      if (approvalPicker) body.approval = approvalPicker.dataset.value
      const r = await api('/send', body)
      input.value = ''
      grow()
      pending = pending.filter((p) => !going.includes(p))
      renderTray()
      if (r.queued) {
        queuedPics.set(r.queued, sent)
        const stick = atBottom()
        queuedBox.appendChild(arrive(queuedNode({ id: r.queued, text, images: sent.length })))
        queuedBox.hidden = false
        settle(stick)
        return
      }
      // The run ended as the message went: it started a new one, which this page follows now.
      clearRunActivity()
      let mine = null
      if (sent.length) {
        const row = el('div', 'pics')
        for (const p of sent) {
          const img = row.appendChild(el('img'))
          img.src = p.url
          img.alt = 'Image sent with the message'
        }
        mine = add(row)
      }
      if (text) {
        const msg = el('div', 'msg user')
        msg.appendChild(el('span', 'who', 'You'))
        msg.appendChild(document.createTextNode(text))
        add(msg)
        mine = mine || msg
      }
      if (mine) hold(mine, true)
      run = r.run
      since = r.since || 0
      followRun()
    } catch (err) {
      sendFailed(err)
    } finally {
      sending = false
      canSend()
    }
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault()
    const text = input.value.trim()
    if ((!text && !pending.length) || sending) return
    if (run) return queueMessage(text)
    sending = true
    setBusy(true)
    status.textContent = 'Sending'
    try {
      await Promise.all(pending.map((p) => p.ready))
      const sent = pending.filter((p) => p.data)
      if (!text && !sent.length) {
        status.textContent = ''
        return setBusy(false)
      }
      const body = { text }
      if (sent.length) body.images = sent.map((p) => ({ data: p.data, mimeType: p.mimeType }))
      if (thread) body.thread = thread
      if (picker && picker.dataset.value) body.computer = picker.dataset.value
      if (approvalPicker) body.approval = approvalPicker.dataset.value
      if (!thread && pickedModel) {
        body.model = pickedModel
        body.reasoning = pickedReasoning
      }
      const r = await api('/send', body)
      pickedModel = ''
      input.value = ''
      grow()
      canSend()
      let mine = null
      if (sent.length) {
        const pics = el('div', 'pics')
        for (const p of sent) {
          const img = pics.appendChild(el('img'))
          img.src = p.url
          img.alt = 'Image sent with the message'
        }
        mine = add(pics)
        pending = pending.filter((p) => !sent.includes(p))
        renderTray()
      }
      if (text) {
        const msg = el('div', 'msg user')
        msg.appendChild(el('span', 'who', 'You'))
        msg.appendChild(document.createTextNode(text))
        add(msg)
        mine = mine || msg
      }
      // The new message goes up under the bar, with the reply's room under it.
      if (mine) hold(mine, true)
      run = r.run
      since = r.since || 0
      if (r.thread !== thread) {
        thread = r.thread
        root.dataset.thread = thread
        history.replaceState(null, '', base + '?thread=' + encodeURIComponent(thread))
        listThread(thread, text || 'Image')
      } else {
        const time = document.querySelector('.app-nav ul.threads li.on time')
        if (time) {
          time.dateTime = new Date().toISOString()
          time.textContent = 'now'
        }
      }
      status.textContent = ''
      followRun()
    } catch (err) {
      setBusy(false)
      sendFailed(err)
    } finally {
      sending = false
      canSend()
    }
  })

  // The pencil beside a thread, as chatPage draws it.
  function renameButton(rkey, name) {
    const b = el('button', 'rename')
    b.type = 'button'
    b.dataset.thread = rkey
    b.dataset.name = name
    b.title = 'Rename'
    b.setAttribute('aria-label', 'Rename thread: ' + name)
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v)
    for (const d of ['M4 20h4l10-10a2.8 2.8 0 0 0-4-4L4 16z', 'M13.5 6.5l4 4']) {
      const path = document.createElementNS(ns, 'path')
      path.setAttribute('d', d)
      svg.appendChild(path)
    }
    b.appendChild(svg)
    return b
  }
  // The sidebar's archive button for a thread listed here (nav.js archives it).
  function archiveButton(rkey, name) {
    const b = el('button', 'archive')
    b.type = 'button'
    b.dataset.thread = rkey
    b.title = 'Archive'
    b.setAttribute('aria-label', 'Archive thread: ' + name)
    b.insertAdjacentHTML('afterbegin', ${JSON.stringify(ICON_ARCHIVE)})
    return b
  }

  // The bar over the chat names the open thread; its name opens to a text field, as in the lists.
  const bar = document.querySelector('.rt-head')
  const titleButton = bar && bar.querySelector('.title-edit')
  function nameBar(rkey, name) {
    if (!titleButton || titleButton.dataset.thread !== rkey) return
    titleButton.textContent = name
    titleButton.dataset.name = name
  }
  /** A thread got a new name (here, or the agent's rename seen in a run): show it in the bar and in every list. */
  function renamed(rkey, name) {
    nameBar(rkey, name)
    for (const b of document.querySelectorAll('.threads .rename')) {
      if (b.dataset.thread !== rkey || b.dataset.name === name) continue
      const a = b.parentElement.querySelector('a')
      if (a) {
        ;(a.querySelector('.t') || a).textContent = name
        if (a.title) a.title = name
      }
      b.dataset.name = name
      b.setAttribute('aria-label', 'Rename thread: ' + name)
    }
  }
  // The header's agent / thread button opens the thread's menu: Rename, Archive, Send feedback.
  const crumb = bar && bar.querySelector('.crumb-btn')
  const threadMenu = document.getElementById('thread-menu')
  const showMenu = (open) => {
    if (!crumb || !threadMenu) return
    threadMenu.hidden = !open
    crumb.setAttribute('aria-expanded', open ? 'true' : 'false')
    if (open) threadMenu.querySelector('[role=menuitem]:not([hidden])')?.focus()
  }
  if (crumb && threadMenu) {
    crumb.addEventListener('click', () => showMenu(threadMenu.hidden))
    document.addEventListener('click', (e) => { if (!threadMenu.hidden && !e.target.closest('.crumb')) showMenu(false) })
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !threadMenu.hidden) { showMenu(false); crumb.focus() } })
    threadMenu.addEventListener('click', (e) => { if (e.target.closest('[role=menuitem]')) showMenu(false) })
  }
  // Rename: the crumb turns into a text field; Enter saves, Escape leaves it as it was.
  threadMenu?.querySelector('[data-rename]')?.addEventListener('click', () => {
    const rkey = titleButton.dataset.thread
    if (!rkey || !crumb) return
    const before = titleButton.dataset.name || titleButton.textContent || ''
    const field = el('input', 'title-input')
    field.type = 'text'
    field.value = before
    field.maxLength = 200
    field.setAttribute('aria-label', 'Thread name')
    let done = false
    const finish = async (save) => {
      if (done) return
      done = true
      const title = field.value.replace(/\s+/g, ' ').trim()
      field.replaceWith(crumb)
      if (!save || !title || title === before) return crumb.focus()
      try {
        const saved = await api('/threads/rename', { thread: rkey, title })
        renamed(rkey, saved.title)
      } catch (err) {
        status.textContent = upper(err.message)
      }
    }
    crumb.replaceWith(field)
    field.focus()
    field.select()
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); void finish(true) }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void finish(false) }
    })
    field.addEventListener('blur', () => void finish(true))
  })
  // Archive: the thread leaves the lists; the page stays on it, with Undo in the status line.
  threadMenu?.querySelector('[data-archive]')?.addEventListener('click', async () => {
    const rkey = titleButton.dataset.thread
    if (!rkey) return
    try {
      await api('/threads/archive', { thread: rkey, archived: true })
      // Undo stays until it's used or the page changes: no timer.
      const undo = el('button', '', 'Undo')
      undo.type = 'button'
      undo.addEventListener('click', async () => {
        undo.disabled = true
        try {
          await api('/threads/archive', { thread: rkey, archived: false })
          status.textContent = ''
        } catch (err) {
          status.textContent = upper(err.message)
        }
      })
      status.replaceChildren('Archived. ', undo)
    } catch (err) {
      status.textContent = upper(err.message)
    }
  })
  // Thread details, at the right: the toggle remembers its state in this browser, per signed-in owner.
  const details = document.getElementById('details')
  const detailsToggle = document.getElementById('details-toggle')
  const detailsKey = 'languid:details:' + (root.dataset.viewer || '')
  const fillDetails = () => {
    const model = document.querySelector('#model>span')
    const computer = document.querySelector('#computer>span')
    const m = details.querySelector('[data-detail=model]')
    const c = details.querySelector('[data-detail=computer]')
    const note = document.querySelector('#model>.pill-note:not([hidden])')
    if (m && model) m.textContent = model.textContent + (note ? ' · ' + note.textContent : '')
    if (c && computer) c.textContent = computer.textContent
  }
  const showDetails = (open) => {
    if (!details || !detailsToggle) return
    details.hidden = !open
    detailsToggle.setAttribute('aria-pressed', open ? 'true' : 'false')
    if (open) fillDetails()
    try { localStorage.setItem(detailsKey, open ? '1' : '0') } catch { /* Storage blocked: it isn't remembered. */ }
  }
  if (details && detailsToggle) {
    let remembered = null
    try { remembered = localStorage.getItem(detailsKey) } catch { /* Storage blocked: closed. */ }
    if (remembered === '1') showDetails(true)
    detailsToggle.addEventListener('click', () => showDetails(details.hidden))
  }
  // The box says who it's for: Answer while a question waits, Add to the queue while a run goes on.
  const who = root.dataset.who || root.dataset.name || ''
  const placeholder = () => {
    const asking = [...log.querySelectorAll('.approval')].some((b) => b.querySelector('.buttons button:not(:disabled)'))
    const text = asking ? 'Answer ' + who : !stopButton.hidden ? 'Add to the queue' : 'Message ' + who
    if (input.placeholder !== text) input.placeholder = text
  }
  new MutationObserver(placeholder).observe(log, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] })
  new MutationObserver(placeholder).observe(stopButton, { attributes: true, attributeFilter: ['hidden'] })
  placeholder()

  // A thread the first message just started: listed at the top of the thread lists, and marked as the one open.
  function listThread(rkey, text) {
    const href = base + '?thread=' + encodeURIComponent(rkey)
    const preview = text.replace(/\s+/g, ' ').trim().slice(0, 80)
    for (const n of document.querySelectorAll('.app-nav .new, .threads li.new')) n.classList.remove('on')
    for (const n of document.querySelectorAll('.app-nav .new[aria-current]')) n.removeAttribute('aria-current')
    for (const list of document.querySelectorAll('ul.threads:not(.rest)')) {
      for (const li of list.querySelectorAll('li.on')) li.classList.remove('on')
      for (const a of list.querySelectorAll('a[aria-current]')) a.removeAttribute('aria-current')
      const li = el('li', 'on')
      const a = el('a')
      a.href = href
      if (list.closest('.app-nav')) {
        a.title = preview
        a.setAttribute('aria-current', 'page')
        a.appendChild(el('span', 't', preview))
        const time = el('time', '', 'now')
        time.dateTime = new Date().toISOString()
        a.appendChild(time)
      } else {
        a.textContent = preview
      }
      li.appendChild(a)
      li.appendChild(renameButton(rkey, preview))
      if (list.closest('.app-nav')) li.appendChild(archiveButton(rkey, preview))
      const first = list.querySelector('li.new')
      let after = first
      if (list.closest('.app-nav')) {
        after = list.querySelector('li.group[data-group=day]')
        if (!after) {
          after = el('li', 'group', 'Past day')
          after.dataset.group = 'day'
          after.setAttribute('aria-hidden', 'true')
          list.insertBefore(after, list.firstChild)
        }
      }
      list.insertBefore(li, after ? after.nextSibling : list.firstChild)
    }
    if (bar && titleButton) {
      titleButton.dataset.thread = rkey
      nameBar(rkey, preview)
      for (const b of document.querySelectorAll('#thread-menu [data-rename], #thread-menu [data-archive]')) b.hidden = false
    }
  }

  // The open thread, scrolled into view in the panel when the list is long.
  const openThread = document.querySelector('.app-nav li.on')
  if (openThread) openThread.scrollIntoView({ block: 'nearest' })

  // The open question: ⌘↵ (Ctrl+Enter) allows it, Esc denies it. Plain Enter only ever sends.
  const openQuestion = () => [...log.querySelectorAll('.approval')].find((b) => b.querySelector('.buttons button:not(:disabled)'))
  document.addEventListener('keydown', (ev) => {
    if (ev.isComposing) return
    const box = openQuestion()
    if (!box) return
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
      ev.preventDefault()
      ev.stopImmediatePropagation()
      box.querySelector('button[data-approve=yes]')?.click()
    } else if (ev.key === 'Escape' && box.classList.contains('editing')) {
      // Editing a Machine card: Esc leaves the fields as the agent wrote them.
      ev.preventDefault()
      box.querySelector('button[data-machine-cancel]')?.click()
    } else if (ev.key === 'Escape' && !document.querySelector('form.composer .menu:not([hidden])') && !(document.activeElement === input && input.value)) {
      ev.preventDefault()
      box.querySelector('button[data-approve=no]')?.click()
    }
  }, true)

  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) return
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault()
      form.requestSubmit()
    }
  })

  const grow = () => {
    // Measured in the one-row layout: text that won't fit there moves to its own line.
    const box = document.getElementById('card')
    box.classList.remove('multi')
    input.style.height = ''
    if (input.scrollHeight > 40) box.classList.add('multi')
    input.style.height = ''
    // The cap is the stylesheet's max-height (five lines in the chat), 224px where none is set.
    const cap = parseFloat(getComputedStyle(input).maxHeight) || 224
    input.style.height = Math.min(input.scrollHeight, cap) + 'px'
    input.style.overflowY = input.scrollHeight > cap ? 'auto' : 'hidden'
    fadeAbove()
    saveDraft()
  }
  function fadeAbove() { input.classList.toggle('above', input.scrollTop > 1) }
  input.addEventListener('scroll', fadeAbove, { passive: true })
  input.addEventListener('input', () => {
    grow()
    canSend()
  })
  canSend()
  // The pill squares up once it is taller than one row (2.25-2.5rem buttons and .3rem padding).
  const card = document.getElementById('card')
  if (window.ResizeObserver) new ResizeObserver(() => card.classList.toggle('tall', card.offsetHeight > 56)).observe(card)
  // Keep mobile/PWA composer aligned to the visual viewport when the virtual keyboard opens and closes.
  if (window.visualViewport) {
    const vv = window.visualViewport
    let prevH = vv.height
    const syncVv = () => {
      const h = Math.round(vv.height)
      if (Math.abs(h - window.innerHeight) < 8) document.documentElement.style.removeProperty('--vvh')
      else document.documentElement.style.setProperty('--vvh', h + 'px')
      if (h > prevH + 80) {
        const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
        if (window.scrollY > maxY) window.scrollTo(0, maxY)
      }
      prevH = h
    }
    vv.addEventListener('resize', syncVv)
    syncVv()
  }
  // The whole box is the place to type: a click on its padding focuses the text.
  card.addEventListener('click', (ev) => {
    if (!ev.target.closest('button, .menu')) input.focus()
  })

  for (const m of log.querySelectorAll('.msg.assistant')) render(m, m.textContent)

  // A new thread opened with words to start from (the switcher's "New thread: …"): they go in the box.
  const startText = new URL(location.href).searchParams.get('text')
  if (startText !== null) {
    const u = new URL(location.href)
    u.searchParams.delete('text')
    history.replaceState(history.state, '', u.pathname + (u.searchParams.toString() ? '?' + u.searchParams : '') + u.hash)
    if (!input.value && !thread) {
      input.value = startText.slice(0, 20000)
      grow()
      canSend()
    }
  }
  // What was typed and not sent comes back when the thread is opened again.
  if (!input.value) {
    let saved = null
    try { saved = localStorage.getItem(draftKey()) } catch { /* Storage blocked: start empty. */ }
    if (saved) {
      input.value = saved
      grow()
      canSend()
    }
  }
  // On a computer, the box is ready to type in.
  if (matchMedia('(pointer: fine)').matches && document.activeElement === document.body) {
    input.focus({ preventScroll: true })
    input.setSelectionRange(input.value.length, input.value.length)
  }

  // The thread opens at its latest message, at once. Fonts that arrive after can move it: until the owner scrolls
  // themselves, it stays at the end.
  toBottom()
  root.dataset.ready = ''
  let touched = false
  for (const type of ['wheel', 'touchmove', 'keydown', 'mousedown']) window.addEventListener(type, () => { touched = true }, { once: true, passive: true })
  document.fonts?.ready.then(() => { if (!touched) toBottom(); showLatest() })
  if (run) {
    followRun()
  } else {
    watchTasks()
  }
})()
`

/** The script's address carries a hash of it, so a changed script isn't served from an old cache. */
export const CHAT_JS_HREF = `/chat.js?v=${crypto.createHash('sha256').update(CHAT_JS).digest('hex').slice(0, 10)}`
