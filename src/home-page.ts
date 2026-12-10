// Home (`/`) for an owner with agents, about one agent: the one the sidebar shows. A greeting and one big box in the middle
// ("What should scout work on?"); a quiet line when decisions wait on the owner (the Inbox has them); three suggestions from
// what the agent knows, one of them a Machine; and, until setup is done, a faint line at the foot that opens into the two
// steps. Plain forms; /home.js sends on Enter, fills the box from a suggestion and sends images, and /docs.js reveals the
// copy buttons.

import crypto from 'node:crypto'
import type { Suggestion } from './home-suggest.ts'
import { ATTACH_FILE, ATTACH_TRAY, ATTACHMENTS_JS } from './attachments.ts'
import { MODEL_PICKER_JS } from './model-picker.ts'
import { agentBase, COPY_INNER, esc, ICON_NEEDS_YOU, type ModelPickerView, modelPickerHtml, riskNotice, toast } from './web.ts'

export type HomeOs = 'mac' | 'linux' | 'windows'

/** The OS a browser runs on, from its User-Agent, for the install command Home shows first. */
export function osOf(userAgent: string | undefined): HomeOs {
  const ua = userAgent ?? ''
  if (/Windows/i.test(ua)) return 'windows'
  if (/Linux|X11|CrOS/i.test(ua) && !/Android/i.test(ua)) return 'linux'
  return 'mac'
}

/** One hour formatter per zone: making one costs more than the rest of Home's greeting. Only real zones are kept. */
const hourFormats = new Map<string, Intl.DateTimeFormat>()
function hourFormat(zone: string): Intl.DateTimeFormat {
  let f = hourFormats.get(zone)
  if (!f) {
    // Throws for a string that isn't a zone, so nothing is kept for it.
    f = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: zone })
    // Zones match in any case, so spellings are many: start over past a few hundred.
    if (hourFormats.size >= 500) hourFormats.clear()
    hourFormats.set(zone, f)
  }
  return f
}

/** "Morning", "Afternoon" or "Evening" at `now` in `zone` (an IANA zone; UTC when it isn't one). */
export function partOfDay(now: number, zone: string): 'Morning' | 'Afternoon' | 'Evening' {
  let hour = new Date(now).getUTCHours()
  try {
    hour = Number(hourFormat(zone).format(new Date(now)))
  } catch {}
  return hour >= 4 && hour < 12 ? 'Morning' : hour >= 12 && hour < 18 ? 'Afternoon' : 'Evening'
}

/** What Home calls the owner: their handle's first label, capitalized ("cameron.languid.ai" is Cameron). */
export function ownerName(handle: string): string {
  const first = handle.split('.')[0] ?? handle
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : handle
}

export interface HomeView {
  os: HomeOs
  /** The install one-liners: sh for macOS and Linux, ps1 for Windows. Absent on a dev checkout. */
  install: { sh?: string; ps1?: string }
  /** The Languid MCP address. */
  mcpUrl: string
  computers: { name: string; online: boolean }[]
  tools: { mcp: boolean; discord: boolean; telegram: boolean; models: string[] }
  /** How many decisions wait on the owner: approvals from every agent and routine. */
  waiting: number
  /** "Evening, Cameron". */
  greeting: string
  /** Three, one of them a routine (src/home-suggest.ts). */
  suggestions: Suggestion[]
  /** The model picker under the box: the chat's own (web.ts modelPickerHtml), with the agent's model chosen. */
  picker?: ModelPickerView
  /** The agent's Permissions mode, for images sent from the box. */
  approval?: 'ask' | 'allow' | 'auto'
  /** They asked for plain words (Getting to know you): setup leads with the steps that need no terminal. */
  plain?: boolean
  /** They hid the setup line. */
  setupHidden: boolean
  now: number
}

const CHECK = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.5l2.3 2.2L9.5 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'

const cmd = (text: string, label = 'Copy command') =>
  `<div class="cmd"><pre><code>${esc(text)}</code></pre><button type="button" class="copy" aria-label="${esc(label)}" hidden>${COPY_INNER}</button></div>`

export const HOME_STYLE =
  '<style>' +
  // The greeting and the box sit in the middle of the page; on a phone they start near the top.
  // Home's column centers in the space right of the rail, like the chat: the app's 72rem page cap would pin it left (Cameron, 2026-12-08).
  'body.app .app-body>main:has(>.home){max-width:none}' +
  // One icon line and one text line down the column: the model's spark and each suggestion's icon sit under the + (its
  // centre is the box's 1px edge, --s-1 of padding and half a control in), and their words start together --s-2 after.
  '.home{--icon-x:calc(1px + var(--s-1) + var(--control) / 2)}' +
  '.home{display:flex;flex-direction:column;justify-content:center;max-width:34rem;min-height:calc(100dvh - 3.5rem - var(--s-7) * 2);margin:0 auto;padding:var(--s-5) 0 var(--s-6)}' +
  '.home .notice{margin:0 0 var(--s-4)}' +
  '.home .greet{display:flex;align-items:center;justify-content:center;gap:var(--s-3);margin:0 0 var(--s-5)}' +
  '.app-body>main .home .greet h1{margin:0;font-size:var(--d-lg);line-height:1.15;text-align:center}' +
  // The box: the biggest thing on the page.
  '.home .ask{display:flex;flex-direction:column;gap:var(--s-2)}' +
  '.home .ask .ask-box{display:flex;flex-wrap:wrap;align-items:flex-end;gap:0 var(--s-1);padding:var(--s-1);border:1px solid var(--line);border-radius:var(--r-pill);background:var(--bg);cursor:text}' +
  '.home .ask .ask-box.tall{border-radius:var(--r-panel)}.home .ask .ask-box:focus-within{border-color:var(--muted)}' +
  '.home .ask textarea{all:unset;flex:1;min-width:0;align-self:center;min-height:1.5em;max-height:16rem;padding:.3rem var(--s-2);overflow-y:auto;field-sizing:content;font-size:var(--t-md);line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;caret-color:var(--fg)}.home .ask textarea::placeholder{color:var(--faint)}' +
  // Empty, it stays one row: a long question trails off instead of wrapping.
  '.home .ask textarea:placeholder-shown{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
  '.home .ask .ask-box.multi textarea{order:-1;flex-basis:100%}.home .ask .ask-box.multi .tray{order:-2}' +
  '.home .ask .tray{flex-basis:100%;display:flex;flex-wrap:wrap;gap:var(--s-2);margin:var(--s-1) var(--s-1) var(--s-2)}.home .ask .tray[hidden]{display:none}.home form.ask.dropping .ask-box{border-color:var(--fg)}' +
  '.home .ask .bar{display:flex;align-items:center;gap:var(--s-2);padding:0 0 0 calc(var(--icon-x) - 7px - var(--s-2))}' +
  '.home .ask .plus{flex:none;margin:0;display:grid;place-items:center;width:var(--control);height:var(--control);padding:0;border:0;border-radius:50%;background:none;color:var(--muted);cursor:pointer}.home .ask .plus[hidden]{display:none}.home .ask .plus:hover{background:var(--tint2);color:var(--fg)}.home .ask .plus svg{width:16px;height:16px}' +
  '.home .ask .attach-status:empty{display:none}.home .ask .attach-status{margin:0;font-size:var(--t-sm);color:var(--ink2)}' +
  // The model picker is the chat's (web.ts styles it for form.ask too); its menu places itself from the bar.
  '.home .ask .bar{position:relative}.home .ask .bar .ctx-btn{margin:var(--s-1) 0 0;max-width:16rem}' +
  '.home .ask .model-status{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}' +
  '.home .ask .ask-box .go:not([data-control]):not([data-control]){flex:none;margin-left:auto;display:grid;place-items:center;width:var(--control);height:var(--control);padding:0;border:0;border-radius:50%;background:var(--fg);color:var(--bg)}.home .ask .ask-box .go:hover{opacity:.86}.home .ask .go svg{width:16px;height:16px}' +
  // Empty: Send waits, faint, as in the chat.
  '.home .ask .ask-box:has(textarea:placeholder-shown):not(:has(.tray:not([hidden]))) .go:not([data-control]):not([data-control]){background:var(--tint);color:var(--faint)}' +
  '.home .ask .error{margin:0;font-size:var(--t-sm)}' +
  // Decisions waiting: one quiet line under the box.
  '.home .needs{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:var(--s-2);margin:var(--s-3) 0 0;font-size:var(--t-sm);color:var(--ink2)}' +
  // Open Inbox: a Control, the outlined pill (docs/design-system.md).
  '.home .needs .open-inbox{display:inline-flex;align-items:center;height:var(--control-sm);margin-left:var(--s-1);padding:0 var(--s-4);border:1px solid var(--muted);border-radius:var(--r-pill);color:var(--fg);text-decoration:none}.home .needs .open-inbox:hover{border-color:var(--fg)}' +
  '.home .needs .asking{width:20px;height:20px;flex:none;color:var(--fg)}' +
  // Suggestions: hairline rows, an icon, one line and a muted one under it.
  '.home .sugg{list-style:none;margin:var(--s-5) 0 0;padding:0}' +
  '.home .sugg li{padding:0;text-indent:0;border-top:1px solid var(--hair)}.home .sugg li::before{content:none}.home .sugg li:first-child{border-top:0}' +
  '.home .sugg a{display:flex;align-items:baseline;gap:var(--s-2);padding:var(--s-2) var(--s-1) var(--s-2) calc(var(--icon-x) - 7px);border-radius:10px;color:var(--ink2);text-decoration:none}.home .sugg a:hover{background:var(--tint);color:var(--fg)}' +
  '.home .sugg svg{width:14px;height:14px;flex:none;color:var(--muted);transform:translateY(2px)}' +
  '.home .sugg .t{flex:1;min-width:0;font-size:var(--t-sm);line-height:1.45;overflow-wrap:anywhere}.home .sugg small{display:block;font-size:var(--t-xs);color:var(--muted)}' +
  // Setup: one faint line at the foot that opens into the steps.
  '.setup{margin:var(--s-6) 0 0}' +
  '.setup>summary{display:flex;align-items:center;justify-content:center;gap:var(--s-3);padding:var(--s-2) 0;cursor:pointer;list-style:none;font-size:var(--t-xs);color:var(--faint)}.setup>summary::-webkit-details-marker{display:none}' +
  '.setup>summary:hover{color:var(--fg)}.setup>summary .chev{display:none}' +
  '.setup .meter{display:flex;gap:3px;flex:none}.setup .meter i{width:1rem;height:3px;border-radius:2px;background:var(--line)}.setup .meter i.f{background:var(--muted)}' +
  '.setup[open]{border:1px solid var(--line);border-radius:var(--r-block);overflow:hidden}.setup[open]>summary{padding:var(--s-3) var(--s-4);border-bottom:1px solid var(--hair);color:var(--muted)}' +
  '.setup .hide{display:flex;justify-content:flex-end;margin:0;padding:var(--s-2) var(--s-4);border-top:1px solid var(--hair)}' +
  '.setup .hide button:not([data-control]):not([data-control]){all:unset;cursor:pointer;font-size:var(--t-xs);color:var(--muted)}.setup .hide button:hover{color:var(--fg)}' +
  '.step{border-top:1px solid var(--hair)}.setup>summary+.step{border-top:0}' +
  '.step>summary{display:flex;align-items:center;gap:var(--s-3);padding:var(--s-3) var(--s-4);cursor:pointer;list-style:none}.step>summary::-webkit-details-marker{display:none}' +
  '.step .ck{flex:none;display:grid;place-items:center;width:1.1rem;height:1.1rem;border-radius:50%;border:1.5px solid var(--line)}' +
  '.step .ck svg{width:.65rem;height:.65rem}.step.done .ck{background:var(--fg);border-color:var(--fg);color:var(--bg)}' +
  '.step .t{font-weight:var(--w-medium)}.step.done .t{color:var(--muted)}' +
  '.step .go{margin-left:auto;font-size:var(--t-xs);color:var(--muted)}.step[open] .go{display:none}' +
  '.step[open]{background:var(--box)}.step .body{padding:0 var(--s-4) var(--s-4) calc(var(--s-4) + 1.1rem + var(--s-3))}' +
  '.step .body>p{margin:0 0 var(--s-2);color:var(--ink2);font-size:var(--t-sm);max-width:36rem}.step .body .cmd{background:var(--bg);margin:var(--s-2) 0}' +
  '.step .risk{font-size:var(--t-xs);color:var(--muted);margin:var(--s-3) 0 0}.step .risk h3{font-size:var(--t-sm);color:var(--ink2)}' +
  '.os{display:flex;flex-direction:column}.os>input{position:absolute;opacity:0;pointer-events:none}' +
  '.os .tabs{display:inline-flex;width:fit-content;border:1px solid var(--line);border-radius:999px;padding:2px;margin:var(--s-1) 0 var(--s-1);background:var(--bg)}' +
  '.os .tabs label{padding:.15rem .8rem;border-radius:999px;font-size:var(--t-xs);color:var(--muted);cursor:pointer}' +
  '.os .p{display:none}' +
  '#os-mac:checked~.tabs [for=os-mac],#os-linux:checked~.tabs [for=os-linux],#os-windows:checked~.tabs [for=os-windows]{background:var(--fg);color:var(--bg)}' +
  '#os-mac:checked~.p-mac,#os-linux:checked~.p-linux,#os-windows:checked~.p-windows{display:block}' +
  '.os>input:focus-visible~.tabs{outline:1.5px solid var(--fg);outline-offset:2px}' +
  '.os .p p{margin:0;font-size:var(--t-sm);color:var(--ink2)}' +
  '.tool{padding:var(--s-2) 0;border-top:1px solid var(--hair)}.tool:first-child{border-top:0;padding-top:0}' +
  '.tool h3{display:flex;align-items:baseline;gap:var(--s-2);margin:0;font-family:inherit;font-size:var(--t-sm);font-weight:var(--w-medium)}' +
  '.tool h3 .on{font-weight:400;font-size:var(--t-xs);color:var(--muted)}.tool h3 a{margin-left:auto;font-weight:400}' +
  '.tool p{margin:var(--s-1) 0 0;font-size:var(--t-sm);color:var(--muted)}' +
  '@media (max-width:47.99rem){' +
    '.home{--icon-x:calc(1px + var(--s-1) + 1.25rem);justify-content:flex-start;min-height:0;padding-top:var(--s-6)}' +
    '.app-body>main .home .greet h1{font-size:2rem;text-align:left}.home .greet{justify-content:flex-start}' +
    '.home .ask .ask-box .go:not([data-control]):not([data-control]){width:2.5rem;height:2.5rem}.home .ask .plus{width:2.5rem;height:2.5rem}' +
    '.step .body{padding-left:var(--s-4)}' +
  '}' +
  '</style>'

/** The two setup steps, and whether each is done. */
export function setupSteps(v: Pick<HomeView, 'computers' | 'tools'>) {
  return { computer: v.computers.length > 0, tools: v.tools.mcp || v.tools.discord || v.tools.telegram || v.tools.models.length > 0 }
}

function computerStep(v: HomeView, open: boolean, done: boolean): string {
  const on = (os: HomeOs) => (v.os === os ? ' checked' : '')
  const sh = v.install.sh
  const ps1 = v.install.ps1
  const panel = (os: HomeOs, command: string | undefined, where: string, after: string) =>
    `<div class="p p-${os}">` +
    (command
      ? `${cmd(command)}<p>Paste this in ${where}.${after ? ` ${after}` : ''}</p>`
      : `${cmd('languid computer setup')}<p>Run this in ${where} where you're signed in with <code>languid login</code>.${after ? ` ${after}` : ''}</p>`) +
    `</div>`
  return (
    `<details class="step${done ? ' done' : ''}"${open ? ' open' : ''}><summary><span class="ck">${done ? CHECK : ''}</span><span class="t">Connect this computer</span><span class="go">${done ? 'Add another' : 'Show'}</span></summary>` +
    `<div class="body"><div class="os">` +
    `<input type="radio" name="os" id="os-mac"${on('mac')}><input type="radio" name="os" id="os-linux"${on('linux')}><input type="radio" name="os" id="os-windows"${on('windows')}>` +
    `<div class="tabs"><label for="os-mac">macOS</label><label for="os-linux">Linux</label><label for="os-windows">Windows</label></div>` +
    panel('mac', sh, 'Terminal', '') +
    panel('linux', sh, 'a terminal', '') +
    panel('windows', ps1, 'PowerShell', 'Needs Node 22.18 or newer and Git for Windows. <a href="/docs/windows">Windows guide</a>') +
    `</div>${riskNotice()}` +
    `<p style="margin-top:var(--s-3)"><a href="/computers">All computers and cloud sandboxes</a></p></div></details>`
  )
}

function toolsStep(v: HomeView, open: boolean, done: boolean): string {
  const t = v.tools
  const mark = (yes: boolean, text = 'Connected') => (yes ? `<span class="on">${text}</span>` : '')
  return (
    `<details class="step${done ? ' done' : ''}"${open ? ' open' : ''}><summary><span class="ck">${done ? CHECK : ''}</span><span class="t">Connect your tools</span><span class="go">Show</span></summary>` +
    `<div class="body">` +
    `<div class="tool"><h3>Claude, ChatGPT and Claude Code ${mark(t.mcp)}<a href="/docs/mcp">How</a></h3>` +
    `<p>In Claude or ChatGPT, add a custom connector with this address:</p>${cmd(v.mcpUrl, 'Copy address')}` +
    `<p>In Claude Code:</p>${cmd(`claude mcp add --transport http languid ${v.mcpUrl}`)}</div>` +
    `<div class="tool"><h3>Discord ${mark(t.discord)}<a href="/settings/apps/discord">${t.discord ? 'Manage' : 'Add a bot'}</a></h3><p>Talk to your agents in your servers and DMs.</p></div>` +
    `<div class="tool"><h3>Telegram ${mark(t.telegram)}<a href="/settings/apps/telegram">${t.telegram ? 'Manage' : 'Connect'}</a></h3><p>Talk to your agents in Telegram chats and groups.</p></div>` +
    `<div class="tool"><h3>Your model plans ${mark(t.models.length > 0, esc(t.models.join(', ')))}<a href="/settings/models">${t.models.length ? 'Manage' : 'Connect'}</a></h3><p>ChatGPT or Grok plans, Claude or OpenRouter keys.</p></div>` +
    `</div></details>`
  )
}

const ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h13M13 7l5 5-5 5"/></svg>'
const CLOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="7.5"/><path d="M12 8v4l2.5 2"/></svg>'
const PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13"/></svg>'
const UP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 18.5v-13M6.5 11 12 5.5 17.5 11"/></svg>'
/**
 * Something waits on you: the asking icon, as the Inbox count and approval cards show it (docs/design-system.md, rule 2).
 * A function, not a constant: web.ts imports this module, so its icons aren't set yet while this one loads.
 */
const asking = () => ICON_NEEDS_YOU.replace('<svg ', '<svg class="asking" ')

/** Where a routine suggestion opens: the agent's Routines page with New routine filled in. */
export function machineHref(agent: string, m: NonNullable<Suggestion['machine']>): string {
  const q = new URLSearchParams({ start: 'suggested', name: m.name, goal: m.goal, every: m.every, ...(m.hour !== undefined ? { hour: String(m.hour) } : {}), ...(m.weekday !== undefined ? { weekday: String(m.weekday) } : {}) })
  return `${agentBase(agent)}/routines?${q}#new`
}

/** Home's main column, about `agent` (the one the sidebar shows), called `name` (empty: the owner's own unnamed account). `draft` fills the box (a suggestion's link). */
export function homeMain(v: HomeView, o: { agent: string; name: string; notice?: string; error?: string; sendError?: string; showSetup?: boolean; draft?: string }): string {
  const base = agentBase(o.agent)
  const ask =
    `<form class="ask" method="post" action="/home" data-base="${esc(base)}" data-approval="${v.approval ?? 'ask'}">` +
    `<input type="hidden" name="action" value="send"><input type="hidden" name="agent" value="${esc(o.agent)}">` +
    // The chat's box: one row that grows, + at the left, Send at the right (filled once there's text); the model under it.
    // Images: the chat's tray, file input and script (attachments.ts), so paste, drop and + work as they do there.
    `<div class="ask-box">${ATTACH_TRAY}` +
    `<button type="button" class="plus" id="attach" aria-label="Add an image" title="Add an image. You can also paste or drop one." hidden>${PLUS}</button>${ATTACH_FILE}` +
    `<textarea name="text" rows="1" aria-label="Message" placeholder="${o.name ? `What should ${esc(o.name)} work on?` : 'What should we work on?'}" required maxlength="20000"${o.draft ? ' autofocus' : ''}>${esc(o.draft ?? '')}</textarea>` +
    `<button class="go" aria-label="Send" title="Send">${UP}</button></div>` +
    `<p class="attach-status" role="status"></p>` +
    (v.picker
      ? (() => {
          const p = modelPickerHtml(v.picker, base, { title: `${o.name ? `${o.name}’s model` : 'Model'} for new threads` })
          return `<div class="bar">${p.pill}${p.menu}<span class="model-status" role="status"></span></div>`
        })()
      : '') +
    (o.sendError ? `<p class="error" role="alert">${esc(o.sendError)}</p>` : '') +
    `</form>`

  const needs = v.waiting
    ? `<p class="needs">${asking()}<span>${v.waiting === 1 ? '1 approval waiting' : `${v.waiting} approvals waiting`}</span><a class="open-inbox" href="/inbox">Open Inbox</a></p>`
    : ''

  const row = (s: Suggestion) =>
    s.machine
      ? `<li><a href="${esc(machineHref(o.agent, s.machine))}">${CLOCK}<span class="t">${esc(s.text)}<small>${esc(s.sub)}</small></span></a></li>`
      : s.thread
        ? `<li><a href="${esc(`${base}?thread=${encodeURIComponent(s.thread)}`)}">${ARROW}<span class="t">${esc(s.text)}${s.sub ? `<small>${esc(s.sub)}</small>` : ''}</span></a></li>`
        : `<li><a href="/?${new URLSearchParams({ draft: s.text })}" data-draft="${esc(s.text)}">${ARROW}<span class="t">${esc(s.text)}${s.sub ? `<small>${esc(s.sub)}</small>` : ''}</span></a></li>`
  const suggestions = v.suggestions.length ? `<ul class="sugg" aria-label="Suggestions">${v.suggestions.map(row).join('')}</ul>` : ''

  const steps = setupSteps(v)
  const doneCount = Number(steps.computer) + Number(steps.tools)
  const showSetup = doneCount < 2 && (!v.setupHidden || o.showSetup)
  const openStep = v.plain ? (!steps.tools ? 'tools' : 'computer') : !steps.computer ? 'computer' : 'tools'
  const next = openStep === 'computer' ? 'Connect this computer' : 'Connect your tools'
  const setup = showSetup
    ? `<details class="setup"${o.showSetup ? ' open' : ''}><summary aria-label="Set up Languid">` +
      `<span class="meter" aria-hidden="true">${[0, 1].map((i) => `<i${i < doneCount ? ' class="f"' : ''}></i>`).join('')}</span>` +
      `<span>Setup: <span class="of">${doneCount} of 2</span> · ${esc(next)}</span><span class="chev">Show</span></summary>` +
      (v.plain
        ? toolsStep(v, openStep === 'tools', steps.tools) + computerStep(v, openStep === 'computer', steps.computer)
        : computerStep(v, openStep === 'computer', steps.computer) + toolsStep(v, openStep === 'tools', steps.tools)) +
      `<form class="hide" method="post" action="/home"><input type="hidden" name="action" value="hide-setup"><button>Hide setup</button></form>` +
      `</details>`
    : ''

  return (
    HOME_STYLE +
    `<div class="home">` +
    toast(o.notice ? { text: o.notice } : undefined) +
    toast(o.error ? { text: o.error, error: true } : undefined) +
    // The snail is the rail's alone (Cameron, 2026-12-07: once, at the top left).
    `<div class="greet"><h1 data-greet>${esc(v.greeting)}</h1></div>` +
    ask +
    needs +
    suggestions +
    setup +
    `</div>`
  )
}

/**
 * Home's script: Enter (without Shift) sends; a suggestion fills the box instead of reloading; images pasted, dropped or
 * added with + (the chat's code, attachments.ts) go through the agent's send endpoint (the plain form can't carry them) before opening the new thread.
 */
export const HOME_JS = String.raw`(() => {
  // The greeting by this browser's clock: the server only knows the owner's zone once a page has told it (the languid_tz
  // cookie), so before that it guesses UTC. Tell it now, for the next visit and for Machines.
  const greet = document.querySelector('.home [data-greet]')
  if (greet) {
    const h = new Date().getHours()
    const word = h >= 4 && h < 12 ? 'Morning' : h >= 12 && h < 18 ? 'Afternoon' : 'Evening'
    greet.textContent = greet.textContent.replace(/^(Morning|Afternoon|Evening)/, word)
  }
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (tz && !/(?:^|;\s*)languid_tz=/.test(document.cookie)) document.cookie = 'languid_tz=' + encodeURIComponent(tz) + '; Path=/; Max-Age=31536000; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '')
  } catch {}
  // The model under the box: the chat's picker (model-picker.ts). A pick sets the agent's model for new threads, in place.
${MODEL_PICKER_JS}
  const host = document.querySelector('.home form.ask')
  const ask = async (path, body) => {
    const r = await fetch(host.dataset.base + path, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) })
    const j = await r.json().catch(() => ({}))
    const message = j.message || 'request failed (' + r.status + ')'
    if (!r.ok) throw new Error(message.charAt(0).toUpperCase() + message.slice(1))
    return j
  }
  if (host) setupModelMenu(document.getElementById('model'), document.getElementById('model-menu'), {
    api: ask,
    say: (text, error) => {
      host.querySelector('.model-status').textContent = error ? '' : text
      let p = host.querySelector('.error')
      if (!error) return p?.remove()
      if (!p) { p = document.createElement('p'); p.className = 'error'; p.setAttribute('role', 'alert'); host.append(p) }
      p.textContent = text
    },
    save: async (value, reasoning) => {
      const slash = value.indexOf('/')
      await ask('/model', { provider: value.slice(0, slash), model: value.slice(slash + 1), reasoning })
      return 'Model set for new threads'
    },
  })
  const form = document.querySelector('.home form.ask')
  if (!form) return
  const box = form.querySelector('textarea')
  // Names the shared image code (attachments.ts) expects, as the chat has them.
  const input = box
  const status = form.querySelector('.attach-status')
  const upper = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)
  const el = (tag, cls, text) => {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined && text !== null) e.textContent = text
    return e
  }
  // The box grows to hold the tray, as it does for a long message.
  const canSend = () => fit()
${ATTACHMENTS_JS}
  const attachButton = document.getElementById('attach')
  if (attachButton) attachButton.hidden = false
  // As in the chat: text past one row takes the width, and the pill squares up once it's taller than a row.
  const card = form.querySelector('.ask-box')
  const fit = () => {
    card.classList.remove('multi')
    if (box.scrollHeight > 40) card.classList.add('multi')
    card.classList.toggle('tall', card.offsetHeight > 56)
  }
  box.addEventListener('input', fit)
  fit()
  document.fonts?.ready.then(fit)
  card.addEventListener('click', (e) => { if (!e.target.closest('button, label, a')) box.focus() })
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      if (box.value.trim() || pending.length) form.requestSubmit()
    }
  })
  for (const a of document.querySelectorAll('.home .sugg a[data-draft]')) {
    a.addEventListener('click', (e) => {
      e.preventDefault()
      box.value = a.dataset.draft
      fit()
      box.focus()
      box.setSelectionRange(box.value.length, box.value.length)
    })
  }
  // The plain form can't carry images: with any, the message goes through the agent's send endpoint, then the new thread opens.
  form.addEventListener('submit', async (e) => {
    if (!pending.length) return
    e.preventDefault()
    const button = form.querySelector('.go')
    if (button.disabled) return
    button.disabled = true
    status.textContent = ''
    try {
      await Promise.all(pending.map((p) => p.ready))
      const images = pending.filter((p) => p.data).map((p) => ({ data: p.data, mimeType: p.mimeType }))
      if (!images.length && !box.value.trim()) throw new Error(status.textContent || 'Add a message or an image')
      const res = await fetch(form.dataset.base + '/send', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ text: box.value.trim(), images, approval: form.dataset.approval }) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(upper(j.message) || 'That didn’t send. Try again.')
      location.href = form.dataset.base + '?thread=' + encodeURIComponent(j.thread)
    } catch (err) {
      button.disabled = false
      let p = form.querySelector('.error')
      if (!p) { p = document.createElement('p'); p.className = 'error'; p.setAttribute('role', 'alert'); form.append(p) }
      p.textContent = err.message
    }
  })
})()`

/** Home's script, by its hash so a new one is fetched when it changes. */
export const HOME_JS_HREF = `/home.js?v=${crypto.createHash('sha256').update(HOME_JS).digest('hex').slice(0, 10)}`
