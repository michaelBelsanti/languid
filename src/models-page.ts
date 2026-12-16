// Model connections (/settings/models): one list of what the owner's agents can run on, every row the
// same shape (name, one muted line, Connect or Connected): Languid's credit, plans (ChatGPT, Grok), API
// keys (Claude, OpenRouter, Gemini, Vertex AI) and the owner's own servers. Then web search and the small
// requests Languid makes on its own. Each setup form is its own page, /settings/models/<id> (Cameron,
// 2026-12-10: "it should be a separate page. Progressive disclosure!"); no helper sentences (2026-12-09:
// "make this simpler and cleaner"). Plain forms; pages carry only a key's last four characters.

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
  sail?: KeyStatus
  servers: EndpointView[]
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
const button = (action: string, label: string, cls = '', to = ACTION) => `<form method="post" action="${to}">${hidden('action', action)}<button${cls ? ` class="${cls}"` : ''}>${esc(label)}</button></form>`
const ext = (href: string, text: string) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`

export const MODELS_CSS =
  '<style>' +
  '.m-page .k-row form{flex:none;margin:0}.m-page .k-row .k-tag{flex:none}' +
  '.m-page .k-sub code{font-size:.92em;line-height:1}' +
  // A plan's device code while its sign-in runs: big enough to read across to the provider's page.
  '.m-page .k-sub code.m-code{font-size:var(--t-lg);letter-spacing:.06em;white-space:nowrap;user-select:all}' +
  '@media(max-width:47.99rem){.m-page .k-row.m-pending{flex-wrap:wrap}.m-page .k-row.m-pending .k-do{width:100%;justify-content:flex-end}}' +
  '.m-page .k-sub.err{color:var(--red);white-space:normal}' +
  // A server row's Edit: a link drawn like the quiet buttons beside Connected.
  '.m-page a.k-quiet{font-size:var(--t-sm);color:var(--muted);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}.m-page a.k-quiet:hover{color:var(--fg)}' +
  // A connection's own page (/settings/models/<id>): one form, its buttons at the foot.
  '.m-page .k-form{max-width:28rem;margin:0}' +
  '.m-page .k-form label.check{display:flex;align-items:center;justify-content:flex-start;gap:var(--s-2);color:var(--fg)}.m-page .k-form label.check input[type=checkbox]{flex:0 0 auto;width:1rem;min-width:0;height:1rem;margin:0}' +
  '.m-page .pair{display:grid;grid-template-columns:1fr 1fr;gap:var(--s-2) var(--s-3)}.m-page .pair>div{display:grid;gap:var(--s-2);min-width:0}' +
  '.m-page .acts{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-4);max-width:28rem;margin:var(--s-3) 0 0}.m-page .acts a{font-size:var(--t-sm);color:var(--muted)}.m-page .acts form{margin:0}.m-page .k-form .acts button{margin:0}' +
  '.m-page .m-or{margin:var(--s-6) 0 var(--s-3)}' +
  '.m-page .models{margin:0 0 var(--s-4);font-size:var(--t-sm);color:var(--muted)}.m-page .models code{font-size:var(--t-xs)}' +
  '.m-page .alert{margin:0 0 var(--s-4);font-size:var(--t-sm);color:var(--red)}' +
  '.m-page .m-remove{margin:var(--s-6) 0 0;padding-top:var(--s-4);border-top:var(--hairline) solid var(--hair);max-width:28rem}' +
  // Checkbox rows: the whole row is the label.
  '.m-page .k-list label.k-row{cursor:pointer;margin:0;align-items:flex-start;padding-top:var(--s-3);padding-bottom:var(--s-3)}.m-page .k-list label.k-row input{flex:none;width:auto;margin:.2rem 0 0}' +
  '.m-page .k-list label.k-row .k-sub{white-space:normal}' +
  '.m-save{margin:var(--s-3) 0 0}' +
  '.m-page .k-list label.k-row.off{cursor:default;color:var(--muted)}.m-page .k-list label.k-row .k-meta{margin-top:.1rem}' +
  '.m-addkey{margin:var(--s-3) 0 0}.m-addkey select{flex:0 1 10rem;min-width:0}' +
  '@media(max-width:47.99rem){.m-page .k-row .k-sub{white-space:normal}.m-page .k-row{align-items:flex-start}.m-page .k-row .k-do,.m-page .k-row>form,.m-page .k-row>.k-btn{margin-top:.15rem}.m-page .pair{grid-template-columns:1fr}}' +
  '</style>'

/** One connection's row: its name, one muted line, and its actions at the right end. */
function row(o: { id?: string; title: string; sub: string; side: string; cls?: string }): string {
  return `<li${o.id ? ` id="${o.id}"` : ''}><div class="k-row${o.cls ? ` ${o.cls}` : ''}"><span class="k-main"><span class="k-title">${esc(o.title)}</span>${o.sub}</span>${o.side}</div></li>`
}

const sub = (text: string) => `<span class="k-sub">${text}</span>`
const connected = (action: string, label: string) => `<span class="k-do">${button(action, label, 'k-quiet')}${tag('Connected', 'on')}</span>`
const alert = (error?: string) => (error ? `<p class="alert" role="alert">${esc(error)}</p>` : '')
/** A row's way into its own page (progressive disclosure, Cameron 2026-12-10: "This should not open an accordion, it should be a separate page"). */
const opens = (id: string, label = 'Connect') => `<a class="k-btn" href="${ACTION}/${id}">${esc(label)}</a>`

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

/** The connections whose setup is a pasted key, each with its own page at /settings/models/<id>. */
export const KEY_CONNECTIONS = {
  claude: { name: 'Claude', placeholder: 'sk-ant-…', get: 'https://console.anthropic.com/settings/keys' },
  openrouter: { name: 'OpenRouter', placeholder: 'sk-or-…', get: 'https://openrouter.ai/settings/keys' },
  gemini: { name: 'Gemini', placeholder: 'AIza…', get: 'https://aistudio.google.com/apikey' },
  vertex: { name: 'Vertex AI', placeholder: 'Key from Google Cloud', get: 'https://console.cloud.google.com/apis/credentials' },
  sail: { name: 'Sail', placeholder: 'sk_…', get: 'https://sailresearch.com' },
} as const
export type KeyConnection = keyof typeof KEY_CONNECTIONS

/** A key connection's row: Connected with Remove, or Connect to its page. */
function keyRow(id: KeyConnection, k: KeyStatus, line: string): string {
  const name = KEY_CONNECTIONS[id].name
  if (k.status === 'connected') return row({ id, title: name, sub: sub(`Key ending <code>${esc(k.hint)}</code>`), side: connected(`${id}-remove`, 'Remove') })
  return row({ id, title: name, sub: sub(line), side: opens(id) })
}

/** A connection's own page: where it came from, its name, and the page's action at the right. */
export function connectionHead(title: string, side = ''): string {
  return `<p class="k-crumb"><a href="${ACTION}">Model connections</a></p><div class="k-head"><div><h1>${esc(title)}</h1></div>${side ? `<div class="k-acts">${side}</div>` : ''}</div>`
}

/** A key connection's page: the key, Connect and Cancel. OpenRouter also signs in there first. */
export function keyPage(id: KeyConnection, error?: string): string {
  const c = KEY_CONNECTIONS[id]
  // OpenRouter's sign-in is the main way in (it makes a key for Languid); a pasted key is the other.
  const signIn = id === 'openrouter'
    ? `<div class="acts">${button('openrouter-connect', 'Sign in with OpenRouter', 'k-primary', `${ACTION}/${id}`)}</div>`
    : ''
  const form = `<form method="post" action="${ACTION}/${id}" class="k-form${signIn ? ' m-or' : ''}">${hidden('action', `${id}-save`)}` +
    `<label for="${id}-key">API key</label><input id="${id}-key" type="password" name="key" autocomplete="off" spellcheck="false" placeholder="${esc(c.placeholder)}" required${signIn ? '' : ' autofocus'}>` +
    `<div class="acts"><button${signIn ? '' : ' class="k-primary"'}>Connect</button><a href="${ACTION}">Cancel</a></div></form>`
  return KIT_CSS + MODELS_CSS + `<div class="m-page">` + connectionHead(c.name, ext(c.get, 'Get a key')) + alert(error) + signIn + form + `</div>`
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

/** The model Languid's credit pays for, after the owner's connections. */
function houseRow(s: ModelsView['summary']): string {
  if (!s.house) return ''
  const left = s.creditLeft === undefined ? '' : `<span class="k-meta">$${s.creditLeft.toFixed(2)} left</span>`
  return row({ title: 'Languid', sub: sub(esc(s.house)), side: `${left}<a class="k-btn" href="/billing">Billing</a>` })
}

/** The page's main column. */
export function modelsPage(v: ModelsView): string {
  const list = `<ul class="k-list">` +
    planRow('ChatGPT', v.chatgpt, { connect: 'connect', disconnect: 'disconnect', site: 'OpenAI', failed: 'Couldn’t connect. The code may have expired, or device-code sign-in is off in ChatGPT’s security settings.' }) +
    planRow('Grok', v.grok, { connect: 'grok-connect', disconnect: 'grok-disconnect', site: 'xAI', failed: 'Couldn’t connect. The code may have expired, or the sign-in was declined.' }) +
    keyRow('claude', v.claude, 'API key') +
    keyRow('openrouter', v.openrouter, 'Account or API key') +
    keyRow('gemini', v.gemini ?? { status: 'disconnected' }, 'API key') +
    keyRow('vertex', v.vertex ?? { status: 'disconnected' }, 'API key') +
    keyRow('sail', v.sail ?? { status: 'disconnected' }, 'API key') +
    ownServerRows(v.servers) +
    houseRow(v.summary) +
    `</ul>`
  return KIT_CSS + MODELS_CSS +
    `<div class="m-page">` +
    `<div class="k-head"><div><h1>Model connections</h1></div><div class="k-acts"><a href="/docs/models#bring-your-own-account">Docs</a></div></div>` +
    section('Connections', list) +
    webSearchSection(v.search) +
    backgroundSection(v.background) +
    `</div>`
}
