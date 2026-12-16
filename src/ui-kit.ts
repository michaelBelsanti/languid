// Page patterns for settings-style pages: a short head, lists of rows, label/value rows, status tags,
// numbered steps and option tiles. Pages read as lists to scan, with words only where a row needs them.
// Foot and shell: ink and paper, hairlines between rows, pills for controls, no colour for state.

import { COPY_INNER } from './web-assets.ts'
import { esc } from './web.ts'

/**
 * A run of short facts with a "·" between them that never hangs at a line end: each item carries its dot
 * in front, and the dot that would start a line falls into a clipped gutter. An item too long for a line
 * wraps under itself. Pages without KIT_CSS add DOTS_CSS to their own styles.
 */
export const DOTS_CSS =
  '.k-dots{display:block;overflow:hidden;min-width:0}.k-dots>span{display:block;margin-left:-.9em}' +
  '.k-dots>span>span{display:inline-block;box-sizing:border-box;max-width:100%;padding-left:.9em;text-indent:-.9em}' +
  '.k-dots>span>span::before{content:"\\00b7";display:inline-block;width:.9em;text-indent:0;text-align:center;color:var(--muted)}'

/** Items are HTML; empty ones are dropped. */
export const dots = (items: string[]) => `<span class="k-dots"><span>${items.filter(Boolean).map((i) => `<span>${i}</span>`).join('')}</span></span>`

/** The agent filter's box (agentFilter): a search field, with All agents beside it while a filter is on. */
export const FIND_CSS =
  '.k-find{display:flex;align-items:center;gap:var(--s-3);flex:0 1 16rem;min-width:0;margin:0}.k-find input[type=search]{flex:1;min-width:0;height:var(--control-sm)}' +
  '.k-find a{flex:none;font-size:var(--t-sm);color:var(--muted);white-space:nowrap}.k-find a:hover{color:var(--fg)}' +
  // Beside a page's views: on one line, the box at the right end; under them on a phone.
  '.k-views:has(.k-find){display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s-3)}' +
  '@media(max-width:47.99rem){.k-views .k-find{flex:1 1 100%}}'

export const KIT_CSS =
  '<style>' +
  // A page's views (segLinks) under its heading.
  '.k-views{margin:var(--s-1) 0 var(--s-5)}' +
  FIND_CSS +
  DOTS_CSS +
  // Head: the title, one line under it, and the page's own actions on the right.
  '.k-head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:var(--s-3) var(--s-5);margin:0 0 var(--s-6)}' +
  '.app-body>main .k-head h1{margin:0;font-size:var(--d-lg);line-height:1.1}.k-head p{margin:var(--s-2) 0 0;color:var(--muted);font-size:var(--t-md)}' +
  '.k-head .k-acts{display:flex;flex-wrap:wrap;gap:var(--s-2)}' +
  '.k-crumb{margin:0 0 var(--s-2);font-size:var(--t-sm);color:var(--muted)}.k-crumb a{color:inherit}' +
  // Sections: a small label, with an action at its right end.
  '.k-sec{margin:0 0 var(--s-6);max-width:46rem}' +
  '.k-sec>header{display:flex;align-items:baseline;justify-content:space-between;gap:var(--s-3);margin:0 0 var(--s-2)}' +
  '.k-sec>header h2{margin:0;font-family:inherit;font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '.k-sec>header a,.k-sec>header span{font-size:var(--t-sm);color:var(--muted)}' +
  '.k-tip{margin:var(--s-2) 0 0;font-size:var(--t-sm);color:var(--muted)}' +
  // Lists: rows between hairlines. A row that opens something is one link with a chevron.
  '.k-list{list-style:none;margin:0;padding:0;border-top:var(--hairline) solid var(--hair)}' +
  '.k-list>li{margin:0;padding:0;text-indent:0;border-bottom:var(--hairline) solid var(--hair)}.k-list>li::before{content:none}' +
  '.k-row{display:flex;align-items:center;gap:var(--s-3);min-height:3.5rem;padding:var(--s-2) var(--s-2);color:var(--fg);text-decoration:none}' +
  'a.k-row:hover{background:var(--tint);color:var(--fg)}' +
  '.k-row .k-main{flex:1;min-width:0}.k-row .k-title{display:block;font-size:var(--t-md);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.k-row .k-sub{display:block;font-size:var(--t-sm);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.k-row .k-meta{flex:none;font-size:var(--t-sm);color:var(--muted);white-space:nowrap;font-variant-numeric:tabular-nums}' +
  '.k-row .k-chev{flex:none;width:1rem;height:1rem;color:var(--faint)}' +
  '.k-row .k-av{flex:none;width:2rem;height:2rem;display:grid;place-items:center;border:var(--hairline) solid var(--line);border-radius:50%;font-size:var(--t-sm);color:var(--muted)}.k-row img.k-av{border:0;object-fit:cover;background:var(--tint)}' +
  // A row's actions: at its right end, quiet text first and the main one last, so the main action is always in the same place.
  // A row asking to confirm (data-ask, FORMS_JS) swaps its line and actions for the question and Cancel, then the action.
  '.k-row .k-do{flex:none;display:flex;align-items:center;gap:var(--s-3)}.k-row .k-do form{margin:0}' +
  '.app-body>main button.k-quiet[data-cancel]:hover{color:var(--fg)}' +
  '.k-row .k-ask,.k-row.asking .k-do:not(.k-ask),.k-row.asking .k-sub:not(.k-ask){display:none}.k-row.asking .k-do.k-ask{display:flex}.k-row.asking .k-sub.k-ask{display:block;color:var(--fg);white-space:normal}' +
  '.k-empty{margin:0;padding:var(--s-4) var(--s-2);border-top:var(--hairline) solid var(--hair);border-bottom:var(--hairline) solid var(--hair);color:var(--muted);font-size:var(--t-sm)}' +
  // Label and value rows; a value can hold a small form.
  '.k-kv{margin:0;border-top:var(--hairline) solid var(--hair)}' +
  '.k-kv>div{display:grid;grid-template-columns:10rem minmax(0,1fr);gap:var(--s-1) var(--s-4);align-items:center;min-height:3.25rem;padding:var(--s-2) var(--s-2);border-bottom:var(--hairline) solid var(--hair)}' +
  '.k-kv dt{font-size:var(--t-sm);color:var(--muted)}.k-kv dd{margin:0;min-width:0;display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2) var(--s-3)}' +
  '.k-kv dd form{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2);margin:0}' +
  '.k-kv dd .k-note{font-size:var(--t-sm);color:var(--muted)}' +
  '@media(max-width:47.99rem){.k-kv>div{grid-template-columns:1fr;padding:var(--s-3) var(--s-1)}.k-row{padding-left:var(--s-1);padding-right:var(--s-1)}}' +
  // Status: a tag with a shape, never a colour. Errors alone use red text.
  '.k-tag{display:inline-flex;align-items:center;gap:.35rem;height:1.375rem;padding:0 var(--s-2);border:var(--hairline) solid var(--line);border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--muted);white-space:nowrap;vertical-align:middle;letter-spacing:0}' +
  '.k-tag i{width:.45rem;height:.45rem;border-radius:50%;box-shadow:inset 0 0 0 1.5px currentColor}' +
  '.k-tag.on{color:var(--fg);border-color:var(--fg)}.k-tag.on i{background:currentColor}' +
  '.k-tag.bad{color:var(--red);border-color:currentColor}.k-tag.bad i{border-radius:0;box-shadow:none;background:none;width:auto;height:auto;font-style:normal}.k-tag.bad i::before{content:"\\00d7"}' +
  // A next step: one line and its button, set apart by a hairline box.
  '.k-next{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s-3);max-width:46rem;margin:0 0 var(--s-6);padding:var(--s-4) var(--s-5);border:var(--hairline) solid var(--fg);border-radius:var(--r-block)}' +
  '.k-next p{margin:0}.k-next p b{display:block;font-weight:var(--w-medium)}.k-next p span{font-size:var(--t-sm);color:var(--muted)}' +
  // Option tiles: two ways to do one thing, side by side.
  '.k-opts{display:grid;grid-template-columns:repeat(auto-fit,minmax(17rem,1fr));gap:var(--s-4);max-width:46rem;margin:0 0 var(--s-6)}' +
  '.k-opt{display:flex;flex-direction:column;gap:var(--s-3);padding:var(--s-4) var(--s-5);border:var(--hairline) solid var(--line);border-radius:var(--r-block)}' +
  // A lone option isn't a choice: no tile around it.
  '.k-opts>.k-opt:only-child{padding:0;border:0}' +
  '.app-body>main .k-opt h3{margin:0;font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-size:var(--d-sm);font-weight:var(--w-regular)}' +
  '.k-opt>p{margin:0;font-size:var(--t-sm);color:var(--muted)}' +
  '.k-opt form{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2);margin:0}.k-opt form select{flex:1 1 9rem;min-width:0}' +
  '.k-opt details>summary{cursor:pointer;font-size:var(--t-sm);width:fit-content}' +
  // Numbered steps.
  '.k-steps{list-style:none;counter-reset:k;margin:var(--s-2) 0;padding:0;display:grid;gap:var(--s-2)}' +
  '.k-steps>li{counter-increment:k;display:flex;gap:var(--s-3);align-items:baseline;margin:0;padding:0;text-indent:0;font-size:var(--t-sm)}.k-steps>li::before{content:counter(k);flex:none;width:1.4rem;height:1.4rem;display:inline-grid;place-items:center;border:var(--hairline) solid var(--line);border-radius:50%;font-size:var(--t-xs);color:var(--muted)}' +
  '.k-form{display:grid;gap:var(--s-2);margin:var(--s-2) 0 0}.k-form label{margin:0;font-size:var(--t-sm);color:var(--muted)}.k-form input,.k-form select{width:100%}.k-form button{justify-self:start;margin-top:var(--s-1)}' +
  // Buttons: links drawn as pills; one filled per page.
  '.app-body>main a.k-btn{display:inline-flex;align-items:center;gap:var(--s-2);height:var(--control);padding:0 var(--s-4);border:var(--hairline) solid var(--muted);border-radius:var(--r-pill);font-size:var(--t-sm);line-height:1;color:var(--fg);text-decoration:none;white-space:nowrap}' +
  '.app-body>main a.k-btn:hover{border-color:var(--fg);background:var(--tint2)}' +
  '.app-body>main :is(a.k-btn,button).k-primary{background:var(--fg);border-color:var(--fg);color:var(--bg)}.app-body>main :is(a.k-btn,button).k-primary:hover{background:var(--fg);color:var(--bg);opacity:.86}' +
  // The last step of a delete, after the question: the one red button.
  '.app-body>main button.k-danger-go,.app-body>main .danger button.k-danger-go{background:var(--red);border-color:var(--red);color:var(--bg)}.app-body>main button.k-danger-go:hover,.app-body>main .danger button.k-danger-go:hover{background:var(--red);color:var(--bg);opacity:.86}' +
  '.app-body>main button.k-quiet{border:0;padding:0;height:auto;background:none;color:var(--muted);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}.app-body>main button.k-quiet:hover{background:none;color:var(--red)}' +
  // The notice's shape is shared with every page (src/web.ts); here only its place under the head.
  'p.k-notice{margin:0 0 var(--s-5)}' +
  // Activity: time, then what happened.
  '.k-log{list-style:none;margin:0;padding:0;border-top:var(--hairline) solid var(--hair)}' +
  '.k-log>li{display:grid;grid-template-columns:8rem minmax(0,1fr);gap:var(--s-3);margin:0;padding:var(--s-2) var(--s-2);text-indent:0;border-bottom:var(--hairline) solid var(--hair);font-size:var(--t-sm)}.k-log>li::before{content:none}' +
  '.k-log time{color:var(--muted);font-variant-numeric:tabular-nums}.k-log .err{color:var(--red)}' +
  '.k-inline{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2);margin:0;max-width:46rem}.k-inline input{flex:1 1 14rem;min-width:0}' +
  // A switch: a one-button form that flips a setting (role=switch, aria-checked).
  '.app-body>main button.k-sw{display:inline-flex;align-items:center;gap:var(--s-2);height:auto;padding:0;background:transparent;border:0;color:var(--fg);font-size:var(--t-sm);cursor:pointer}.app-body>main button.k-sw:hover{background:transparent;color:var(--fg)}' +
  '.k-sw .track{position:relative;flex:none;width:2.25rem;height:1.25rem;border-radius:var(--r-pill);border:var(--hairline) solid var(--fg);background:transparent;transition:background var(--fast)}' +
  '.k-sw .track::after{content:"";position:absolute;top:50%;left:.2rem;width:.8rem;height:.8rem;margin-top:-.4rem;border-radius:50%;background:var(--fg);transition:left var(--fast),background var(--fast)}' +
  '.k-sw[aria-checked=true] .track{background:var(--fg)}.k-sw[aria-checked=true] .track::after{left:calc(100% - 1rem);background:var(--bg)}.k-sw[aria-checked=false] .lbl{color:var(--muted)}' +
  '.k-sw:focus-visible{outline:1.5px solid var(--fg);outline-offset:3px;border-radius:var(--r-pill)}' +
  '.k-danger{max-width:46rem;margin:var(--s-7) 0 0;padding-top:var(--s-4);border-top:var(--hairline) solid var(--hair)}.k-danger form{margin:0}' +
  // On a touch screen, text buttons and switches look the same but take a finger-sized tap.
  '@media(pointer:coarse){.app-body>main :is(button.k-quiet,button.k-sw){padding-block:.6rem;margin-block:-.6rem}}' +
  '</style>'

export const CHEVRON = '<svg class="k-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10 7 5 5-5 5"/></svg>'

/**
 * A segmented control: one of a few radio options as one pill (`.k-seg`, styled for every page in src/web.ts SEG_CSS).
 * Options are [value, label]; labels are HTML (an icon and a <span> are fine). `sm` is the small control height, `fill`
 * spreads it across its row. Name it with `label`, or `labelledBy` when a visible label sits elsewhere.
 */
export function segmented(o: { name: string; value: string; options: [string, string][]; label?: string; labelledBy?: string; size?: 'sm'; fill?: boolean }): string {
  const cls = ['k-seg', o.size, o.fill ? 'fill' : ''].filter(Boolean).join(' ')
  const named = o.labelledBy ? ` aria-labelledby="${esc(o.labelledBy)}"` : o.label ? ` aria-label="${esc(o.label)}"` : ''
  return (
    `<span class="${cls}" role="radiogroup"${named}>` +
    o.options.map(([v, l]) => `<label><input type="radio" name="${esc(o.name)}" value="${esc(v)}"${v === o.value ? ' checked' : ''}>${l}</label>`).join('') +
    `</span>`
  )
}

/** A segmented control of links (`.k-seg`), for views of one page: [href, label, current]. */
export const segLinks = (label: string, items: [string, string, boolean][]) =>
  `<nav class="k-seg" aria-label="${esc(label)}">${items.map(([href, text, on]) => `<a href="${esc(href)}"${on ? ' aria-current="page"' : ''}>${esc(text)}</a>`).join('')}</nav>`

/**
 * The agent filter on an account page that spans agents (Cameron, 2026-12-16): a GET form whose search box sends `agent`,
 * keeping the page's other parameters (`keep`), and All agents to clear it while it's on. Never a row of agent pills:
 * an owner may have thousands. Styled by FIND_CSS (in KIT_CSS).
 */
export function agentFilter(o: { action: string; value?: string; keep?: Record<string, string | undefined> }): string {
  const keep = Object.entries(o.keep ?? {}).filter((e): e is [string, string] => !!e[1])
  const hid = keep.map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')
  const clear = keep.length ? `${o.action}?${new URLSearchParams(keep)}` : o.action
  return (
    `<form class="k-find" method="get" action="${esc(o.action)}" role="search">${hid}` +
    `<input type="search" name="agent" value="${esc(o.value ?? '')}" placeholder="Filter by agent" aria-label="Filter by agent" autocomplete="off" spellcheck="false" enterkeyhint="search">` +
    (o.value ? `<a href="${esc(clear)}">All agents</a>` : '') +
    `</form>`
  )
}

/** A status tag: on (filled dot), off (ring) or bad (a cross, in red text). */
export const tag = (text: string, state: 'on' | 'off' | 'bad' = 'off') => `<span class="k-tag${state === 'off' ? '' : ` ${state}`}"><i aria-hidden="true"></i>${esc(text)}</span>`

/** A section with a label and an optional right-side note or link (HTML). */
/** A row with a title and an On/Off switch that saves on press: a form posting `fields` plus `name`=on|off (the next value) to `action`. */
export function switchRow(o: { title: string; on: boolean; action: string; name: string; fields?: Record<string, string>; id?: string }): string {
  const hid = Object.entries(o.fields ?? {}).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')
  return (
    `<li${o.id ? ` id="${esc(o.id)}"` : ''}><div class="k-row"><span class="k-main"><span class="k-title">${esc(o.title)}</span></span><span class="k-do"><form method="post" action="${esc(o.action)}">${hid}<input type="hidden" name="${esc(o.name)}" value="${o.on ? 'off' : 'on'}">` +
    `<button type="submit" class="k-sw" role="switch" aria-checked="${o.on}" aria-label="${esc(o.title)}"><span class="lbl">${o.on ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form></span></div></li>`
  )
}

export const section = (label: string, body: string, aside = '') => `<section class="k-sec"><header><h2>${esc(label)}</h2>${aside}</header>${body}</section>`

/** Label/value rows. Values are HTML. */
export const kv = (rows: [string, string][]) => `<dl class="k-kv">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>`

export const notice = (n?: { text: string; error?: boolean }) => (n ? `<p class="k-notice${n.error ? ' error' : ''}" role="${n.error ? 'alert' : 'status'}">${esc(n.text)}</p>` : '')

/**
 * Every copy button: the copy icon alone, named by its aria-label and title, and a check for a moment once it has
 * copied. With `text`, nav.js copies it; without, the button sits in a `.cmd` or `.code-block` beside its <code>,
 * hidden until docs.js (which copies that code) shows it.
 */
export const copyButton = (o: { text?: string; label?: string } = {}) =>
  `<button type="button" class="copy" aria-label="${esc(o.label ?? 'Copy')}" title="Copy"${o.text === undefined ? ' hidden' : ` data-copy-text="${esc(o.text)}"`}>${COPY_INNER}</button>`

/**
 * An empty page's one thing to do (Cameron, 2026-12-01, after Colibri): a round icon, one line saying what's missing, one
 * sentence on what goes here, and one button (full width on a phone). `fill` centres it in the space under the page head. `icon` is the inside of a 24×24 line icon.
 */
export function emptyState(o: { icon: string; title: string; line: string; action?: { href: string; label: string }; /** A whole line drawing (an <svg>) in place of the round icon. */ art?: string; /** Nothing else on the page: centre it in the space under the page head. */ fill?: boolean }): string {
  return (
    `<style>${EMPTY_CSS}</style><div class="k-zero${o.fill ? ' fill' : ''}">` +
    (o.art ? `<span class="art">${o.art}</span>` : `<span class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${o.icon}</svg></span>`) +
    `<h2>${esc(o.title)}</h2><p>${esc(o.line)}</p>` +
    (o.action ? `<a class="k-zero-go" href="${esc(o.action.href)}">${esc(o.action.label)}</a>` : '') +
    `</div>`
  )
}
const EMPTY_CSS =
  // A full-page empty state centres in the whole space right of the rail, not in the page's left-aligned 72rem column
  // (Cameron, 2026-12-08, 12-09 and 12-12: "off center again" on a wide window). Main loses its cap; everything else in it
  // (the title, notices) keeps the column's width, so only the empty state moves.
  'body.app .app-body>main:has(.k-zero.fill){max-width:none}' +
  'body.app .app-body>main:has(.k-zero.fill)>:not(:has(.k-zero.fill)):not(.k-zero){max-width:calc(var(--page-max,72rem) - 5rem)}' +
  '.k-zero{display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:var(--s-2);max-width:24rem;margin:var(--s-7) auto;padding:var(--s-4) 0}.k-zero.fill{min-height:min(60vh,32rem);margin:0 auto}' +
  '.k-zero .ic{display:grid;place-items:center;width:3.5rem;height:3.5rem;margin-bottom:var(--s-2);border-radius:50%;background:var(--tint);color:var(--fg)}.k-zero .ic svg{width:1.5rem;height:1.5rem}' +
  '.k-zero .art{display:block;width:160px;margin-bottom:var(--s-3);color:var(--fg)}.k-zero .art svg{display:block;width:100%;height:auto}' +
  '@media (max-width:47.99rem){.k-zero .art{width:128px}body .k-zero a.k-zero-go{align-self:stretch}}' +
  'body .k-zero h2{margin:0}.k-zero h2{margin:0;font-size:var(--t-lg);font-weight:500}.k-zero p{margin:0;color:var(--muted);font-size:var(--t-sm)}' +
  'body .k-zero a.k-zero-go{display:flex;align-items:center;justify-content:center;min-width:12rem;padding:0 var(--s-6);height:2.75rem;margin-top:var(--s-3);border-radius:var(--r-pill);background:var(--fg);color:var(--bg);text-decoration:none;font-size:var(--t-md)}' +
  'body .k-zero a.k-zero-go:hover{opacity:.86;color:var(--bg)}'
