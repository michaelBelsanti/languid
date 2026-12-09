// Model connections (/settings/models): one list of what the owner's agents can run on, every row the
// same shape (name, one muted line, Connect or Connected): Languid's credit, plans (ChatGPT, Grok), API
// keys (Claude, OpenRouter, Gemini, Vertex AI) and the owner's own servers. Then web search and the small
// requests Languid makes on its own. Setup folds away under each row until it's needed; no helper
// sentences (Cameron, 2026-12-09: "make this simpler and cleaner"). Plain forms posting to
// /settings/models; pages carry only a key's last four characters.

import { ownServerRows } from './own-server-section.ts'
import type { EndpointView } from './custom-endpoints.ts'
import { type SearchSettingsView, webSearchSection } from './search-settings.ts'
import { KIT_CSS, section, tag } from './ui-kit.ts'
import { esc } from './web.ts'

export type PlanStatus = { status: 'disconnected' | 'pending' | 'connected' | 'expired' | 'error'; code?: string; url?: string }
export type KeyStatus = { status: 'disconnected' } | { status: 'connected'; hint: string }

export interface ModelsView {
  chatgpt: PlanStatus
  grok: PlanStatus
  claude: KeyStatus
  openrouter: KeyStatus
  /** Gemini API and Vertex AI keys; disconnected when left out. */
  gemini?: KeyStatus
  vertex?: KeyStatus
  geminiError?: string
  vertexError?: string
  /** Errors from saving a key, shown on that key's row with its form open. */
  claudeError?: string
  /** Open the Claude key form (the welcome page's Claude button). */
  claudeOpen?: boolean
  openrouterError?: string
  /** The OpenRouter paste form was used: keep it open. */
  pasted?: boolean
  servers: EndpointView[]
  allowLocal: boolean
  serverError?: { error: string; input: URLSearchParams }
  search: SearchSettingsView
  background: { autoTitle: boolean; idleSummaries: boolean; homeIdeas: boolean }
  /** Languid's own row, first in the list. */
  summary: {
    /** The model Languid's credit pays for, by name ("Inkling 2 Small"); none on a service without one. */
    house?: string
    /** Credit left, in US dollars, for owners with a credit balance. */
    creditLeft?: number
  }
}

const ACTION = '/settings/models'
const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const button = (action: string, label: string, cls = '') => `<form method="post" action="${ACTION}">${hidden('action', action)}<button${cls ? ` class="${cls}"` : ''}>${esc(label)}</button></form>`
const ext = (href: string, text: string) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`

export const MODELS_CSS =
  '<style>' +
  '.m-page .k-row form{flex:none;margin:0}.m-page .k-row .k-tag{flex:none}' +
  '.m-page .k-sub code{font-size:.92em;line-height:1}' +
  // A plan's device code while its sign-in runs: big enough to read across to the provider's page.
  '.m-page .k-sub code.m-code{font-size:var(--t-lg);letter-spacing:.06em;white-space:nowrap;user-select:all}' +
  '@media(max-width:47.99rem){.m-page .k-row.m-pending{flex-wrap:wrap}.m-page .k-row.m-pending .k-do{width:100%;justify-content:flex-end}}' +
  '.m-page .k-sub.err{color:var(--red);white-space:normal}' +
  // A row whose setup folds away under it: the summary is the row, the form opens below.
  '.m-fold>summary{list-style:none;cursor:pointer}.m-fold>summary::-webkit-details-marker{display:none}' +
  '.m-fold>summary:hover{background:var(--tint)}.m-fold>summary:focus-visible{outline:1.5px solid var(--fg);outline-offset:-1.5px}' +
  // The fold's Connect: the same pill as a button, and inked while its form is open.
  '.m-btn{flex:none;display:inline-flex;align-items:center;height:var(--control);padding:0 var(--s-4);border:var(--hairline) solid var(--muted);border-radius:var(--r-pill);font-size:var(--t-sm);line-height:1;white-space:nowrap}' +
  '.m-fold>summary:hover .m-btn,.m-fold[open]>summary .m-btn{border-color:var(--fg);background:var(--tint2)}' +
  '.m-body .m-signin{margin:0 0 var(--s-5)}' +
  // A fold opened by a text action (a server's Edit), drawn like the quiet buttons beside Connected.
  '.m-quiet{font-size:var(--t-sm);color:var(--muted);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}.m-fold>summary:hover .m-quiet{color:var(--fg)}' +
  '.m-fold>.m-body{padding:0 var(--s-2) var(--s-4)}' +
  '.m-body .k-form{max-width:28rem;margin:0}' +
  '.m-body .k-form .help{margin:calc(var(--s-1) * -1) 0 var(--s-1);font-size:var(--t-xs);color:var(--muted)}' +
  '.m-page .m-body .k-form label.check{display:flex;align-items:center;justify-content:flex-start;gap:var(--s-2);color:var(--fg)}.m-page .m-body .k-form label.check input[type=checkbox]{flex:0 0 auto;width:1rem;min-width:0;height:1rem;margin:0}' +
  '.m-body .pair{display:grid;grid-template-columns:1fr 1fr;gap:var(--s-2) var(--s-3)}.m-body .pair>div{display:grid;gap:var(--s-2);min-width:0}' +
  '.m-body .acts{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-4);max-width:28rem;margin:var(--s-1) 0 0}.m-body .acts a{font-size:var(--t-sm);color:var(--muted)}.m-body .acts form{margin:0}.m-body .k-form .acts button{margin:0}' +
  '.m-body .models{margin:0 0 var(--s-3);font-size:var(--t-sm);color:var(--muted)}.m-body .models code{font-size:var(--t-xs)}' +
  '.m-body .alert{margin:0 0 var(--s-3);font-size:var(--t-sm);color:var(--red)}' +
  // Checkbox rows: the whole row is the label.
  '.m-page .k-list label.k-row{cursor:pointer;margin:0;align-items:flex-start;padding-top:var(--s-3);padding-bottom:var(--s-3)}.m-page .k-list label.k-row input{flex:none;width:auto;margin:.2rem 0 0}' +
  '.m-page .k-list label.k-row .k-sub{white-space:normal}' +
  '.m-save{margin:var(--s-3) 0 0}' +
  '.m-page .k-list label.k-row.off{cursor:default;color:var(--muted)}.m-page .k-list label.k-row .k-meta{margin-top:.1rem}' +
  '.m-addkey{margin:var(--s-3) 0 0}.m-addkey select{flex:0 1 10rem;min-width:0}' +
  '@media(max-width:47.99rem){.m-page .k-row .k-sub{white-space:normal}.m-page .k-row{align-items:flex-start}.m-page .k-row .k-do,.m-page .k-row>form{margin-top:.15rem}.m-body .pair{grid-template-columns:1fr}.m-fold>.m-body{padding-left:var(--s-1);padding-right:var(--s-1)}}' +
  '</style>'

/** One connection's row: its name, one muted line, and its actions at the right end. */
function row(o: { id?: string; title: string; sub: string; side: string; cls?: string }): string {
  return `<li${o.id ? ` id="${o.id}"` : ''}><div class="k-row${o.cls ? ` ${o.cls}` : ''}"><span class="k-main"><span class="k-title">${esc(o.title)}</span>${o.sub}</span>${o.side}</div></li>`
}

/** A row whose setup folds away under it: the row is the summary, its Connect pill opens the form. */
function foldRow(o: { id?: string; title: string; sub: string; open?: boolean; opener?: string; body: string }): string {
  return `<li${o.id ? ` id="${o.id}"` : ''}><details class="m-fold"${o.open ? ' open' : ''}><summary class="k-row"><span class="k-main"><span class="k-title">${esc(o.title)}</span>${o.sub}</span>` +
    `<span class="m-btn">${esc(o.opener ?? 'Connect')}</span></summary><div class="m-body">${o.body}</div></details></li>`
}

const sub = (text: string) => `<span class="k-sub">${text}</span>`
const connected = (action: string, label: string) => `<span class="k-do">${button(action, label, 'k-quiet')}${tag('Connected', 'on')}</span>`
const alert = (error?: string) => (error ? `<p class="alert" role="alert">${esc(error)}</p>` : '')

function planRow(name: string, c: PlanStatus, o: { connect: string; disconnect: string; site: string; failed: string }): string {
  if (c.status === 'connected') return row({ title: name, sub: sub('Plan'), side: connected(o.disconnect, 'Disconnect') })
  if (c.status === 'expired') {
    return row({ title: name, sub: sub('Plan'), side: `<span class="k-do">${button(o.disconnect, 'Disconnect', 'k-quiet')}${tag('Expired', 'bad')}${button(o.connect, 'Connect again')}</span>` })
  }
  if (c.status === 'pending') {
    // The code shows only once the sign-in starts (Cameron, 2026-12-08: "a copy code button or a better flow",
    // "Progressive disclosure"): one button copies it and opens the provider's page, and this page looks again every
    // 3 seconds until it connects.
    const code = c.code && c.url ? sub(`<code class="m-code">${esc(c.code)}</code>`) : sub('Getting a code…')
    const open = c.code && c.url ? `<a class="k-btn k-primary" href="${esc(c.url)}" target="_blank" rel="noopener noreferrer" data-copy-open="${esc(c.code)}">Copy code and open ${esc(o.site)}</a>` : ''
    return row({ title: name, sub: code, side: `<span class="k-do">${button(o.disconnect, 'Cancel', 'k-quiet')}${open}</span>`, cls: 'm-pending' })
  }
  if (c.status === 'error') return row({ title: name, sub: `<span class="k-sub err">${esc(o.failed)}</span>`, side: button(o.connect, 'Try again') })
  return row({ title: name, sub: sub('Plan'), side: button(o.connect, 'Connect') })
}

/** The form under a key row: the key, then Connect and where to get one. */
function keyForm(action: string, id: string, placeholder: string, get: string): string {
  return `<form method="post" action="${ACTION}" class="k-form">${hidden('action', action)}` +
    `<label for="${id}">API key</label><input id="${id}" type="password" name="key" autocomplete="off" spellcheck="false" placeholder="${esc(placeholder)}" required>` +
    `<div class="acts"><button>Connect</button>${ext(get, 'Get a key')}</div></form>`
}

/** A connection whose setup is one pasted key: Claude, Gemini, Vertex AI. */
function keyRow(o: { id: string; name: string; k: KeyStatus; error?: string; open?: boolean; placeholder: string; get: string }): string {
  if (o.k.status === 'connected') return row({ id: o.id, title: o.name, sub: sub(`Key ending <code>${esc(o.k.hint)}</code>`), side: connected(`${o.id}-remove`, 'Remove') })
  return foldRow({ id: o.id, title: o.name, sub: sub('API key'), open: !!o.error || o.open, body: alert(o.error) + keyForm(`${o.id}-save`, `${o.id}-key`, o.placeholder, o.get) })
}

/** OpenRouter: sign in there (it makes a key for Languid), or paste a key. */
function openrouterRow(v: ModelsView): string {
  const k = v.openrouter
  if (k.status === 'connected') return row({ id: 'openrouter', title: 'OpenRouter', sub: sub(`Key ending <code>${esc(k.hint)}</code>`), side: connected('openrouter-remove', 'Remove') })
  return foldRow({
    id: 'openrouter', title: 'OpenRouter', sub: sub('Account or API key'), open: !!v.openrouterError || v.pasted,
    body: alert(v.openrouterError) + `<div class="acts m-signin">${button('openrouter-connect', 'Sign in with OpenRouter')}</div>` +
      keyForm('openrouter-save', 'openrouter-key', 'sk-or-…', 'https://openrouter.ai/settings/keys'),
  })
}

function backgroundSection(b: ModelsView['background']): string {
  const row = (name: string, on: boolean, title: string, help: string) =>
    `<li><label class="k-row"><input type="checkbox" name="${name}"${on ? ' checked' : ''}><span class="k-main"><span class="k-title">${esc(title)}</span><span class="k-sub">${esc(help)}</span></span></label></li>`
  return `<div id="background">` + section(
    'Work Languid does for you',
    `<form method="post" action="${ACTION}">${hidden('action', 'background')}<ul class="k-list">` +
      row('autoTitle', b.autoTitle, 'Auto-title chats', 'From the first message') +
      row('idleSummaries', b.idleSummaries, 'Summarize quiet chats', 'On your Languid credit') +
      row('homeIdeas', b.homeIdeas, 'Ideas on Home', 'Once a day per agent, on your Languid credit') +
      `</ul><p class="m-save"><button>Save</button></p></form>`,
    '<a href="/usage">Usage</a>',
  ) + `</div>`
}

/** The model Languid's credit pays for, as the list's first row. */
function houseRow(s: ModelsView['summary']): string {
  if (!s.house) return ''
  const left = s.creditLeft === undefined ? '' : `<span class="k-meta">$${s.creditLeft.toFixed(2)} left</span>`
  return row({ title: 'Languid', sub: sub(esc(s.house)), side: `${left}<a class="k-btn" href="/billing">Billing</a>` })
}

/** The page's main column. */
export function modelsPage(v: ModelsView): string {
  const list = `<ul class="k-list">` +
    houseRow(v.summary) +
    planRow('ChatGPT', v.chatgpt, { connect: 'connect', disconnect: 'disconnect', site: 'OpenAI', failed: 'Couldn’t connect. The code may have expired, or device-code sign-in is off in ChatGPT’s security settings.' }) +
    planRow('Grok', v.grok, { connect: 'grok-connect', disconnect: 'grok-disconnect', site: 'xAI', failed: 'Couldn’t connect. The code may have expired, or the sign-in was declined.' }) +
    keyRow({ id: 'claude', name: 'Claude', k: v.claude, ...(v.claudeError ? { error: v.claudeError } : {}), ...(v.claudeOpen ? { open: true } : {}), placeholder: 'sk-ant-…', get: 'https://console.anthropic.com/settings/keys' }) +
    openrouterRow(v) +
    keyRow({ id: 'gemini', name: 'Gemini', k: v.gemini ?? { status: 'disconnected' }, ...(v.geminiError ? { error: v.geminiError } : {}), placeholder: 'AIza…', get: 'https://aistudio.google.com/apikey' }) +
    keyRow({ id: 'vertex', name: 'Vertex AI', k: v.vertex ?? { status: 'disconnected' }, ...(v.vertexError ? { error: v.vertexError } : {}), placeholder: 'Key from Google Cloud', get: 'https://console.cloud.google.com/apis/credentials' }) +
    ownServerRows({ servers: v.servers, allowLocal: v.allowLocal, ...(v.serverError ? { error: v.serverError.error, input: v.serverError.input } : {}) }) +
    `</ul>`
  return KIT_CSS + MODELS_CSS +
    `<div class="m-page">` +
    `<div class="k-head"><div><h1>Model connections</h1></div><div class="k-acts"><a href="/docs/models#bring-your-own-account">Docs</a></div></div>` +
    section('Connections', list) +
    webSearchSection(v.search) +
    backgroundSection(v.background) +
    `</div>`
}
