// Model connections (/settings/models): what the owner's agents run on, as rows to scan. Plans
// (ChatGPT, Grok), API keys (Claude, OpenRouter, Gemini, Vertex AI), the owner's own servers, web search, and the small
// requests Languid makes on its own. Setup folds away under each row until it's needed. Plain forms
// posting to /settings/models; pages carry only a key's last four characters.

import { ownServerSection } from './own-server-section.ts'
import type { EndpointView } from './custom-endpoints.ts'
import { type SearchSettingsView, webSearchSection } from './search-settings.ts'
import { CHEVRON, dots, KIT_CSS, kv, section, tag } from './ui-kit.ts'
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
  /** What powers the owner's agents now, for the summary at the top. */
  summary: {
    /** The model Languid's credit pays for, by name ("Inkling 2 Small"); none on a service without one. */
    house?: string
    /** Credit left, in US dollars, for owners with a credit balance. */
    creditLeft?: number
    /** The search service their agents use, by name; none when search is off. */
    search?: string
  }
}

const ACTION = '/settings/models'
const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const button = (action: string, label: string, cls = '') => `<form method="post" action="${ACTION}">${hidden('action', action)}<button${cls ? ` class="${cls}"` : ''}>${esc(label)}</button></form>`
const ext = (href: string, text: string) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`

export const MODELS_CSS =
  '<style>' +
  '.m-page .k-row form{flex:none;margin:0}.m-page .k-row .k-tag{flex:none}' +
  '.m-page .k-sub code{font-size:.92em}' +
  // A plan's device code while its sign-in runs: big enough to read across to the provider's page.
  '.m-page .k-sub code.m-code{font-size:var(--t-lg);letter-spacing:.06em;white-space:nowrap;user-select:all}' +
  '@media(max-width:47.99rem){.m-page .k-row.m-pending{flex-wrap:wrap}.m-page .k-row.m-pending .k-do{width:100%;justify-content:flex-end}}' +
  '.m-page .k-sub.err{color:var(--red);white-space:normal}' +
  '.m-page .k-sub.wrap{white-space:normal}' +
  // A row whose setup folds away under it: the summary is the row, the form opens below.
  '.m-fold>summary{list-style:none;cursor:pointer}.m-fold>summary::-webkit-details-marker{display:none}' +
  '.m-fold>summary:hover{background:var(--tint)}.m-fold>summary:focus-visible{outline:1.5px solid var(--fg);outline-offset:-1.5px}' +
  '.m-fold .k-chev{transition:transform .12s ease-out}.m-fold[open]>summary .k-chev{transform:rotate(90deg)}' +
  '.m-fold>.m-body{padding:0 var(--s-2) var(--s-4)}' +
  '.m-body .k-form{max-width:28rem;margin:0}' +
  '.m-body .k-form .help{margin:calc(var(--s-1) * -1) 0 var(--s-1);font-size:var(--t-xs);color:var(--muted)}' +
  '.m-page .m-body .k-form label.check{display:flex;align-items:center;justify-content:flex-start;gap:var(--s-2);color:var(--fg)}.m-page .m-body .k-form label.check input[type=checkbox]{flex:0 0 auto;width:1rem;min-width:0;height:1rem;margin:0}' +
  '.m-body .pair{display:grid;grid-template-columns:1fr 1fr;gap:var(--s-2) var(--s-3)}.m-body .pair>div{display:grid;gap:var(--s-2);min-width:0}' +
  '.m-body .acts{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s-3);max-width:28rem;margin:var(--s-1) 0 0}.m-body .acts form{margin:0}.m-body .k-form .acts button{margin:0}' +
  '.m-body .models{margin:0 0 var(--s-3);font-size:var(--t-sm);color:var(--muted)}.m-body .models code{font-size:var(--t-xs)}' +
  '.m-body .alert{margin:0 0 var(--s-3);font-size:var(--t-sm);color:var(--red)}' +
  // A second way to connect, under a row: one quiet line that opens a short form.
  '.m-alt{padding:0 var(--s-2) var(--s-3)}.m-alt>summary{cursor:pointer;width:fit-content;font-size:var(--t-sm);color:var(--muted)}.m-alt>summary:hover{color:var(--fg)}.m-alt .k-form{max-width:28rem}' +
  // Checkbox rows: the whole row is the label.
  '.m-page .k-list label.k-row{cursor:pointer;margin:0;align-items:flex-start;padding-top:var(--s-3);padding-bottom:var(--s-3)}.m-page .k-list label.k-row input{flex:none;width:auto;margin:.2rem 0 0}' +
  '.m-page .k-list label.k-row .k-sub{white-space:normal}' +
  '.m-save{margin:var(--s-3) 0 0}' +
  '.m-now .k-kv dd{font-size:var(--t-md)}' +
  '.m-page .k-list label.k-row.off{cursor:default;color:var(--muted)}.m-page .k-list label.k-row .k-meta{margin-top:.1rem}' +
  '.m-addkey{margin:var(--s-3) 0 0}.m-addkey select{flex:0 1 10rem;min-width:0}' +
  '@media(max-width:47.99rem){.m-page .k-row .k-sub{white-space:normal}.m-page .k-row{align-items:flex-start}.m-page .k-row .k-do,.m-page .k-row>form{margin-top:.15rem}.m-body .pair{grid-template-columns:1fr}.m-fold>.m-body,.m-alt{padding-left:var(--s-1);padding-right:var(--s-1)}}' +
  '</style>'

function planRow(name: string, c: PlanStatus, o: { connect: string; disconnect: string; blurb: string; site: string; failed: string }): string {
  let sub = o.blurb
  let side = button(o.connect, 'Connect')
  if (c.status === 'connected') {
    sub = 'Your plan’s limits apply'
    side = `<span class="k-do">${tag('Connected', 'on')}${button(o.disconnect, 'Disconnect', 'k-quiet')}</span>`
  } else if (c.status === 'expired') {
    sub = `<span class="k-sub err">Your ${esc(name)} sign-in expired. Connect again to keep using your plan.</span>`
    side = `<span class="k-do">${button(o.disconnect, 'Disconnect', 'k-quiet')}${button(o.connect, 'Connect again')}</span>`
  } else if (c.status === 'pending') {
    // The code shows only once the sign-in starts (Cameron, 2026-12-08: "a copy code button or a better flow",
    // "Progressive disclosure"): one button copies it and opens the provider's page, and this page looks again every
    // 3 seconds until it connects.
    sub = c.code && c.url ? `<span class="k-sub"><code class="m-code">${esc(c.code)}</code></span>` : '<span class="k-sub">Getting a code…</span>'
    side = `<span class="k-do">${button(o.disconnect, 'Cancel', 'k-quiet')}${c.code && c.url ? `<a class="k-btn k-primary" href="${esc(c.url)}" target="_blank" rel="noopener noreferrer" data-copy-open="${esc(c.code)}">Copy code and open ${esc(o.site)}</a>` : ''}</span>`
  } else if (c.status === 'error') {
    sub = `<span class="k-sub err">${esc(o.failed)}</span>`
    side = button(o.connect, 'Try again')
  }
  const subHtml = sub.startsWith('<span') ? sub : `<span class="k-sub">${esc(sub)}</span>`
  const state = c.status === 'expired' ? tag('Expired', 'bad') : ''
  return `<li><div class="k-row${c.status === 'pending' ? ' m-pending' : ''}"><span class="k-main"><span class="k-title">${esc(name)}</span>${subHtml}</span>${state}${side}</div></li>`
}

function keyForm(action: string, id: string, label: string, placeholder: string, submit: string, help: string): string {
  return `<form method="post" action="${ACTION}" class="k-form">${hidden('action', action)}` +
    `<label for="${id}">${esc(label)}</label><input id="${id}" type="password" name="key" autocomplete="off" spellcheck="false" placeholder="${esc(placeholder)}" required>` +
    `<p class="help">${help}</p><button>${esc(submit)}</button></form>`
}

function claudeRow(v: ModelsView): string {
  const k = v.claude
  if (k.status === 'connected') {
    return `<li><div class="k-row"><span class="k-main"><span class="k-title">Claude</span><span class="k-sub">Anthropic API key ending <code>${esc(k.hint)}</code></span></span><span class="k-do">${tag('Connected', 'on')}${button('claude-remove', 'Remove', 'k-quiet')}</span></div></li>`
  }
  return `<li id="claude"><details class="m-fold"${v.claudeError || v.claudeOpen ? ' open' : ''}><summary class="k-row"><span class="k-main"><span class="k-title">Claude</span><span class="k-sub">Paste an Anthropic API key</span></span>${CHEVRON}</summary>` +
    `<div class="m-body">${v.claudeError ? `<p class="alert" role="alert">${esc(v.claudeError)}</p>` : ''}` +
    keyForm('claude-save', 'claude-key', 'Anthropic API key', 'sk-ant-…', 'Connect Claude', `Make one in the ${ext('https://console.anthropic.com/settings/keys', 'Claude Console')}. Languid checks it with Anthropic first.`) +
    `</div></details></li>`
}

/** A key connection whose setup is one pasted key: Gemini, Vertex AI. */
function pastedKeyRow(o: { id: string; name: string; k: KeyStatus; error?: string; blurb: string; label: string; placeholder: string; help: string }): string {
  if (o.k.status === 'connected') {
    return `<li><div class="k-row"><span class="k-main"><span class="k-title">${esc(o.name)}</span><span class="k-sub">Key ending <code>${esc(o.k.hint)}</code></span></span><span class="k-do">${tag('Connected', 'on')}${button(`${o.id}-remove`, 'Remove', 'k-quiet')}</span></div></li>`
  }
  return `<li id="${o.id}"><details class="m-fold"${o.error ? ' open' : ''}><summary class="k-row"><span class="k-main"><span class="k-title">${esc(o.name)}</span><span class="k-sub">${esc(o.blurb)}</span></span>${CHEVRON}</summary>` +
    `<div class="m-body">${o.error ? `<p class="alert" role="alert">${esc(o.error)}</p>` : ''}` +
    keyForm(`${o.id}-save`, `${o.id}-key`, o.label, o.placeholder, `Connect ${o.name}`, o.help) +
    `</div></details></li>`
}

function openrouterRow(v: ModelsView): string {
  const k = v.openrouter
  if (k.status === 'connected') {
    return `<li><div class="k-row"><span class="k-main"><span class="k-title">OpenRouter</span><span class="k-sub">Key ending <code>${esc(k.hint)}</code></span></span><span class="k-do">${tag('Connected', 'on')}${button('openrouter-remove', 'Remove', 'k-quiet')}</span></div></li>`
  }
  const err = v.openrouterError ? `<span class="k-sub err">${esc(v.openrouterError)}</span>` : '<span class="k-sub">Sign in on OpenRouter, which makes a key for Languid</span>'
  return `<li><div class="k-row"><span class="k-main"><span class="k-title">OpenRouter</span>${err}</span>${button('openrouter-connect', 'Connect OpenRouter')}</div>` +
    `<details class="m-alt"${v.pasted ? ' open' : ''}><summary>Paste a key instead</summary>` +
    keyForm('openrouter-save', 'openrouter-key', 'OpenRouter API key', 'sk-or-…', 'Save key', `Make one in ${ext('https://openrouter.ai/settings/keys', 'OpenRouter’s settings')}.`) +
    `</details></li>`
}

function backgroundSection(b: ModelsView['background']): string {
  const row = (name: string, on: boolean, title: string, help: string) =>
    `<li><label class="k-row"><input type="checkbox" name="${name}"${on ? ' checked' : ''}><span class="k-main"><span class="k-title">${esc(title)}</span><span class="k-sub">${esc(help)}</span></span></label></li>`
  return `<div id="background">` + section(
    'Work Languid does for you',
    `<form method="post" action="${ACTION}">${hidden('action', 'background')}<ul class="k-list">` +
      row('autoTitle', b.autoTitle, 'Auto-title chats', 'Name each new chat from its first message, and name older chats that have no name, once per agent.') +
      row('idleSummaries', b.idleSummaries, 'Summarize quiet chats', 'Summarize a long chat on Languid’s models once it has gone quiet, so your next message there is quicker and costs less. With this off, a long chat is summarized when you next write in it.') +
      row('homeIdeas', b.homeIdeas, 'Ideas on Home', 'Write three ideas for what to ask next on Home, once a day per agent when you open Home. With this off, Home shows the same general ideas every day.') +
      `</ul><p class="m-save"><button>Save</button></p></form>`,
    '<a href="/usage">Usage</a>',
  ) + `</div>`
}

function summary(v: ModelsView): string {
  const s = v.summary
  const own: string[] = []
  if (v.chatgpt.status === 'connected') own.push('ChatGPT plan')
  if (v.grok.status === 'connected') own.push('Grok plan')
  if (v.claude.status === 'connected') own.push('Claude key')
  if (v.openrouter.status === 'connected') own.push('OpenRouter key')
  if (v.gemini?.status === 'connected') own.push('Gemini key')
  if (v.vertex?.status === 'connected') own.push('Vertex AI key')
  for (const e of v.servers) own.push(e.name)
  const left = s.creditLeft === undefined ? [] : [`<span class="k-note">$${s.creditLeft.toFixed(2)} of credit left</span>`, '<a class="k-note" href="/billing">Billing</a>']
  const rows: [string, string][] = []
  if (s.house) rows.push(['Included', dots([`${esc(s.house)}, on your Languid credit`, ...left])])
  rows.push(['Your connections', own.length ? esc(own.join(', ')) : '<span class="k-note">None yet. Connect one below to use other models.</span>'])
  rows.push(['Web search', s.search ? esc(s.search) : '<span class="k-note">Off. Add a search key below.</span>'])
  return `<div class="m-now">${kv(rows)}</div>`
}

/** The page's main column. */
export function modelsPage(v: ModelsView): string {
  const plans = `<ul class="k-list">` +
    planRow('ChatGPT', v.chatgpt, { connect: 'connect', disconnect: 'disconnect', blurb: 'Use your ChatGPT plan', site: 'OpenAI', failed: 'Couldn’t connect. The code may have expired, or device-code sign-in is off in ChatGPT’s security settings.' }) +
    planRow('Grok', v.grok, { connect: 'grok-connect', disconnect: 'grok-disconnect', blurb: 'Use your SuperGrok or X Premium plan', site: 'xAI', failed: 'Couldn’t connect. The code may have expired, or the sign-in was declined.' }) +
    `</ul>`
  const gemini = pastedKeyRow({ id: 'gemini', name: 'Gemini', k: v.gemini ?? { status: 'disconnected' }, ...(v.geminiError ? { error: v.geminiError } : {}), blurb: 'Paste a Gemini API key', label: 'Gemini API key', placeholder: 'AIza…', help: `Make one in ${ext('https://aistudio.google.com/apikey', 'Google AI Studio')}. Languid checks it with Google first.` })
  const vertex = pastedKeyRow({ id: 'vertex', name: 'Vertex AI', k: v.vertex ?? { status: 'disconnected' }, ...(v.vertexError ? { error: v.vertexError } : {}), blurb: 'Paste a Vertex AI API key', label: 'Vertex AI API key', placeholder: 'Key from Google Cloud', help: `Make one in ${ext('https://console.cloud.google.com/apis/credentials', 'Google Cloud credentials')}. Languid checks it with Google first.` })
  const keys = `<ul class="k-list">${claudeRow(v)}${openrouterRow(v)}${gemini}${vertex}</ul>`
  const servers = ownServerSection({ servers: v.servers, allowLocal: v.allowLocal, ...(v.serverError ? { error: v.serverError.error, input: v.serverError.input } : {}) })
  return KIT_CSS + MODELS_CSS +
    `<div class="m-page">` +
    `<div class="k-head"><div><h1>Model connections</h1></div><div class="k-acts"><a href="/docs/models#bring-your-own-account">Docs</a></div></div>` +
    section('What your agents run on', summary(v)) +
    section('Plans', plans) +
    section('API keys', keys, '<span>Billed by the provider</span>') +
    `<div id="own-server">${section('Your own servers', servers, `<a href="/docs/models#connect-your-own-model-server">How it works</a>`)}</div>` +
    webSearchSection(v.search) +
    backgroundSection(v.background) +
    `</div>`
}
