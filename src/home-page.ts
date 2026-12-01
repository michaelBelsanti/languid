// Home (`/`) for an owner with agents, about one agent: the one the sidebar shows. A greeting and one big box in the middle
// ("What should scout work on?"); a quiet line when decisions wait on the owner (the Inbox has them); three suggestions from
// what the agent knows, one of them a Machine; and, until setup is done, a faint line at the foot that opens into the three
// steps. Plain forms; /home.js sends on Enter, fills the box from a suggestion and sends images, and /docs.js reveals the
// copy buttons.

import crypto from 'node:crypto'
import type { Suggestion } from './home-suggest.ts'
import { agentBase, COPY_INNER, esc, LOGO, riskNotice } from './web.ts'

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
  /** Whether any agent has a job its owner gave it (a wake-up other than memory after conversations, which every first agent gets). */
  ownJob: boolean
  /** How many decisions wait on the owner: approvals from every agent and wake-up. */
  waiting: number
  /** "Evening, Cameron". */
  greeting: string
  /** Three, one of them a wake-up (src/home-suggest.ts). */
  suggestions: Suggestion[]
  /** The agent's model, as the line under the box names it. */
  model?: string
  /** Its provider/id, and the short list its menu offers (the current model first). */
  modelValue?: string
  modelChoices?: { value: string; name: string }[]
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
  '.home{display:flex;flex-direction:column;justify-content:center;max-width:34rem;min-height:calc(100dvh - 3.5rem - var(--s-7) * 2);margin:0 auto;padding:var(--s-5) 0 var(--s-6)}' +
  '.home .notice{margin:0 0 var(--s-4)}' +
  '.home .greet{display:flex;align-items:center;justify-content:center;gap:var(--s-3);margin:0 0 var(--s-5)}' +
  '.home .greet .logo{height:1.6rem;width:auto;flex:none;color:var(--fg)}' +
  '.app-body>main .home .greet h1{margin:0;font-size:var(--d-lg);line-height:1.15;text-align:center}' +
  // The box: the biggest thing on the page.
  '.home .ask{display:flex;flex-direction:column;gap:var(--s-2)}' +
  '.home .ask .ask-box{display:flex;flex-wrap:wrap;align-items:flex-end;gap:0 var(--s-1);padding:var(--s-1);border:1px solid var(--line);border-radius:var(--r-pill);background:var(--bg);cursor:text}' +
  '.home .ask .ask-box.tall{border-radius:var(--r-panel)}.home .ask .ask-box:focus-within{border-color:var(--muted)}' +
  '.home .ask textarea{all:unset;flex:1;min-width:0;align-self:center;min-height:1.5em;max-height:16rem;padding:.3rem var(--s-2);overflow-y:auto;field-sizing:content;font-size:var(--t-md);line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;caret-color:var(--fg)}.home .ask textarea::placeholder{color:var(--faint)}' +
  // Empty, it stays one row: a long question trails off instead of wrapping.
  '.home .ask textarea:placeholder-shown{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
  '.home .ask .ask-box.multi textarea{order:-1;flex-basis:100%}.home .ask .ask-box.multi .tray{order:-2}' +
  '.home .ask .tray{flex-basis:100%;display:flex;flex-wrap:wrap;gap:var(--s-2);margin:var(--s-1) var(--s-1) var(--s-2)}.home .ask .tray[hidden]{display:none}.home .ask .tray span{display:inline-flex;align-items:center;height:var(--control-sm);padding:0 var(--s-3);border:1px solid var(--line);border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--ink2)}' +
  '.home .ask .bar{display:flex;align-items:center;gap:var(--s-2);padding:0 var(--s-1)}' +
  '.home .ask .plus{flex:none;margin:0;display:grid;place-items:center;width:var(--control);height:var(--control);border:0;border-radius:50%;color:var(--muted);cursor:pointer}.home .ask .plus:hover{background:var(--tint2);color:var(--fg)}.home .ask .plus svg{width:16px;height:16px}' +
  '.home .ask .plus input{display:none}' +
  // The model as the chat shows it under its box: quiet text that lights up on hover.
  '.home .ask .bar{position:relative}' +
  '.home .ask .model:not([data-control]):not([data-control]){display:inline-flex;align-items:center;gap:var(--s-1);height:24px;margin:var(--s-1) 0 0;padding:0 var(--s-2);border:0;border-radius:var(--r-pill);background:transparent;font:inherit;font-size:var(--t-xs);color:var(--muted);white-space:nowrap;max-width:16rem;cursor:pointer}' +
  '.home .ask .model:hover,.home .ask .model[aria-expanded=true]{background:var(--tint2);color:var(--fg)}.home .ask .model span{overflow:hidden;text-overflow:ellipsis}' +
  '.home .ask .model svg{width:14px;height:14px;flex:none}.home .ask .model .chev{width:10px;height:10px;transform:rotate(90deg)}' +
  '.home .ask .model-menu{position:absolute;top:calc(100% + 6px);left:0;z-index:5;min-width:15rem;max-width:calc(100vw - 2rem);padding:var(--s-1);border:1px solid var(--line);border-radius:var(--r-panel);background:var(--bg);animation:grow .12s ease-out;transform-origin:top left}' +
  '.home .ask .model-menu[hidden]{display:none}' +
  '.home .ask .model-menu .opt:not([data-control]):not([data-control]){display:flex;align-items:center;gap:var(--s-2);width:100%;height:auto;min-height:var(--control);margin:0;padding:0 var(--s-3);border:0;border-radius:var(--r-pill);background:transparent;color:var(--fg);font:inherit;font-size:var(--t-sm);text-align:left;cursor:pointer}' +
  '.home .ask .model-menu .opt:is(:hover,:focus-visible){background:var(--tint);outline:0}.home .ask .model-menu .check{width:14px;height:14px;margin-left:auto;visibility:hidden}.home .ask .model-menu .opt[aria-selected=true] .check{visibility:visible}' +
  '.home .ask .model-menu .all{display:block;margin:var(--s-1) 0 0;padding:var(--s-2) var(--s-3) var(--s-1);border-top:1px solid var(--hair);font-size:var(--t-xs);color:var(--muted);text-decoration:none}.home .ask .model-menu .all:hover{color:var(--fg)}' +
  '@media (prefers-reduced-motion:reduce){.home .ask .model-menu{animation:none}}' +
  '.home .ask .ask-box .go:not([data-control]):not([data-control]){flex:none;margin-left:auto;display:grid;place-items:center;width:var(--control);height:var(--control);padding:0;border:0;border-radius:50%;background:var(--fg);color:var(--bg)}.home .ask .ask-box .go:hover{opacity:.86}.home .ask .go svg{width:16px;height:16px}' +
  // Empty: Send waits, faint, as in the chat.
  '.home .ask .ask-box:has(textarea:placeholder-shown):not(:has(.tray:not([hidden]))) .go:not([data-control]):not([data-control]){background:var(--tint);color:var(--faint)}' +
  '.home .ask .error{margin:0;font-size:var(--t-sm)}' +
  // Decisions waiting: one quiet line under the box.
  '.home .needs{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:var(--s-2);margin:var(--s-3) 0 0;font-size:var(--t-sm);color:var(--ink2)}' +
  // Open Inbox: a Control, the outlined pill (docs/design-system.md).
  '.home .needs .open-inbox{display:inline-flex;align-items:center;height:var(--control-sm);margin-left:var(--s-1);padding:0 var(--s-4);border:1px solid var(--muted);border-radius:var(--r-pill);color:var(--fg);text-decoration:none}.home .needs .open-inbox:hover{border-color:var(--fg)}' +
  '.home .needs .shell{height:15px;width:auto;flex:none}' +
  // Suggestions: hairline rows, an icon, one line and a muted one under it.
  '.home .sugg{list-style:none;margin:var(--s-5) 0 0;padding:0}' +
  '.home .sugg li{padding:0;text-indent:0;border-top:1px solid var(--hair)}.home .sugg li::before{content:none}.home .sugg li:first-child{border-top:0}' +
  '.home .sugg a{display:flex;align-items:baseline;gap:var(--s-3);padding:var(--s-2) var(--s-1);border-radius:10px;color:var(--ink2);text-decoration:none}.home .sugg a:hover{background:var(--tint);color:var(--fg)}' +
  '.home .sugg svg{width:15px;height:15px;flex:none;color:var(--muted);transform:translateY(2px)}' +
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
  '.chips{display:flex;flex-wrap:wrap;gap:var(--s-2);margin:var(--s-2) 0 0}' +
  '.chips a{display:inline-flex;align-items:center;height:var(--control-sm);padding:0 var(--s-3);border:1px solid var(--line);border-radius:999px;font-size:var(--t-sm);text-decoration:none;color:var(--ink2);background:var(--bg)}.chips a:hover{border-color:var(--fg);color:var(--fg)}' +
  '@media (max-width:47.99rem){' +
    '.home{justify-content:flex-start;min-height:0;padding-top:var(--s-6)}' +
    // A greeting that wraps reads from the snail, not centred away from it.
    '.app-body>main .home .greet h1{font-size:2rem;text-align:left}.home .greet .logo{height:1.3rem}' +
    '.home .ask .ask-box .go:not([data-control]):not([data-control]){width:2.5rem;height:2.5rem}.home .ask .plus{width:2.5rem;height:2.5rem}' +
    '.step .body{padding-left:var(--s-4)}' +
  '}' +
  '</style>'

/** The three setup steps, and whether each is done. */
export function setupSteps(v: Pick<HomeView, 'computers' | 'tools' | 'ownJob'>) {
  return { computer: v.computers.length > 0, tools: v.tools.mcp || v.tools.discord || v.tools.telegram || v.tools.models.length > 0, job: v.ownJob }
}

function computerStep(v: HomeView, open: boolean, done: boolean): string {
  const on = (os: HomeOs) => (v.os === os ? ' checked' : '')
  const sh = v.install.sh
  const ps1 = v.install.ps1
  const panel = (os: HomeOs, command: string | undefined, where: string, after: string) =>
    `<div class="p p-${os}">` +
    (command
      ? `${cmd(command)}<p>Paste this in ${where}. It signs you in, then asks before connecting this computer. ${after}</p>`
      : `${cmd('languid computer setup')}<p>Run this in ${where} where you're signed in with <code>languid login</code>. ${after}</p>`) +
    `</div>`
  return (
    `<details class="step${done ? ' done' : ''}"${open ? ' open' : ''}><summary><span class="ck">${done ? CHECK : ''}</span><span class="t">Connect this computer</span><span class="go">${done ? 'Add another' : 'Show'}</span></summary>` +
    `<div class="body"><p>Your agents can then read your files and run commands here, and keep working while you're away.</p>` +
    `<div class="os">` +
    `<input type="radio" name="os" id="os-mac"${on('mac')}><input type="radio" name="os" id="os-linux"${on('linux')}><input type="radio" name="os" id="os-windows"${on('windows')}>` +
    `<div class="tabs"><label for="os-mac">macOS</label><label for="os-linux">Linux</label><label for="os-windows">Windows</label></div>` +
    panel('mac', sh, 'Terminal', 'A snail in your menu bar shows when Languid is on.') +
    panel('linux', sh, 'a terminal', 'A snail in your system tray shows when Languid is on.') +
    panel('windows', ps1, 'PowerShell', 'It needs Node 22.18 or newer and Git for Windows. <a href="/docs/windows">Windows guide</a>') +
    `</div>${riskNotice()}` +
    `<p style="margin-top:var(--s-3)"><a href="/computers">Computers</a> lists what's connected, and offers a cloud sandbox.</p></div></details>`
  )
}

function toolsStep(v: HomeView, open: boolean, done: boolean): string {
  const t = v.tools
  const mark = (yes: boolean, text = 'Connected') => (yes ? `<span class="on">${text}</span>` : '')
  return (
    `<details class="step${done ? ' done' : ''}"${open ? ' open' : ''}><summary><span class="ck">${done ? CHECK : ''}</span><span class="t">Connect your tools</span><span class="go">Show</span></summary>` +
    `<div class="body">` +
    `<div class="tool"><h3>Claude, ChatGPT and Claude Code ${mark(t.mcp)}<a href="/docs/mcp">How</a></h3>` +
    `<p>Hand tasks to your agents from any app that speaks MCP. In Claude or ChatGPT, add a custom connector with this address:</p>${cmd(v.mcpUrl, 'Copy address')}` +
    `<p>In Claude Code:</p>${cmd(`claude mcp add --transport http languid ${v.mcpUrl}`)}</div>` +
    `<div class="tool"><h3>Discord ${mark(t.discord)}<a href="/discord">${t.discord ? 'Manage' : 'Add a bot'}</a></h3><p>Talk to your agents in your servers and DMs.</p></div>` +
    `<div class="tool"><h3>Telegram ${mark(t.telegram)}<a href="/telegram">${t.telegram ? 'Manage' : 'Connect'}</a></h3><p>Talk to your agents in Telegram chats and groups.</p></div>` +
    `<div class="tool"><h3>Your model plans ${mark(t.models.length > 0, esc(t.models.join(', ')))}<a href="/settings/models">${t.models.length ? 'Manage' : 'Connect'}</a></h3><p>Optional. Your agent already runs on Inkling 2 Small with your Languid credit. Bring your ChatGPT or Grok plan, or a Claude or OpenRouter key, to use other models.</p></div>` +
    `</div></details>`
  )
}

function jobStep(agent: string, label: string, open: boolean, done: boolean): string {
  const b = `${agentBase(agent)}/wakeups`
  const brief = machineHref(agent, { name: 'Morning brief', goal: 'Write me a short brief for the day ahead: what I asked you to keep track of, what’s due, and anything waiting on me. Keep it to a few lines.', every: 'day', hour: 8 })
  const week = machineHref(agent, { name: 'Weekly review', goal: 'Look back at my week with me: what moved, what’s stuck, and the one next step that matters most.', every: 'week', hour: 17, weekday: 5 })
  return (
    `<details class="step${done ? ' done' : ''}"${open ? ' open' : ''}><summary><span class="ck">${done ? CHECK : ''}</span><span class="t">Give ${esc(label)} a job</span><span class="go">Show</span></summary>` +
    `<div class="body"><p>A wake-up starts your agent at a time you pick or when something changes, while you’re away.</p>` +
    `<div class="chips"><a href="${esc(brief)}">A brief every morning</a><a href="${esc(week)}">A weekly review</a><a href="${b}?new">Something else</a></div>` +
    `</div></details>`
  )
}

const ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h13M13 7l5 5-5 5"/></svg>'
const CLOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="7.5"/><path d="M12 8v4l2.5 2"/></svg>'
const PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13"/></svg>'
const SPARK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4.5c.6 3.6 2.4 5.4 6 6-3.6.6-5.4 2.4-6 6-.6-3.6-2.4-5.4-6-6 3.6-.6 5.4-2.4 6-6z"/></svg>'
const CHEV = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 7l5 5-5 5"/></svg>'
const PICKED = '<svg class="check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
const UP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 18.5v-13M6.5 11 12 5.5 17.5 11"/></svg>'
/** The shell with its head up: something needs you. */
const ASKING = '<svg class="shell" viewBox="8 19 50 37" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 44a5 5 0 1 1 5-5 10 10 0 1 1-10-10 15 15 0 0 1 15 15"/><path d="M26 54H44Q53 54 53 45C53 39 50 35 49 30M53 45C53 39 56 35 57 31"/></svg>'

/** Where a wake-up suggestion opens: the agent's Wake-ups page with New wake-up filled in. */
export function machineHref(agent: string, m: NonNullable<Suggestion['machine']>): string {
  const q = new URLSearchParams({ start: 'suggested', name: m.name, goal: m.goal, every: m.every, ...(m.hour !== undefined ? { hour: String(m.hour) } : {}), ...(m.weekday !== undefined ? { weekday: String(m.weekday) } : {}) })
  return `${agentBase(agent)}/wakeups?${q}#new`
}

/** Home's main column, about `agent` (the one the sidebar shows), called `name`. `draft` fills the box (a suggestion's link). */
export function homeMain(v: HomeView, o: { agent: string; name: string; notice?: string; error?: string; sendError?: string; showSetup?: boolean; draft?: string }): string {
  const base = agentBase(o.agent)
  const ask =
    `<form class="ask" method="post" action="/home" data-base="${esc(base)}" data-approval="${v.approval ?? 'ask'}">` +
    `<input type="hidden" name="action" value="send"><input type="hidden" name="agent" value="${esc(o.agent)}">` +
    // The chat's box: one row that grows, + at the left, Send at the right (filled once there's text); the model under it.
    `<div class="ask-box"><div class="tray" hidden></div>` +
    `<label class="plus" title="Add an image" hidden>${PLUS}<input type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple aria-label="Add an image"></label>` +
    `<textarea name="text" rows="1" aria-label="Message" placeholder="What should ${esc(o.name)} work on?" required maxlength="20000"${o.draft ? ' autofocus' : ''}>${esc(o.draft ?? '')}</textarea>` +
    `<button class="go" aria-label="Send" title="Send">${UP}</button></div>` +
    (v.model
      ? `<div class="bar"><button type="button" class="model" aria-haspopup="listbox" aria-expanded="false" aria-controls="home-models" data-value="${esc(v.modelValue ?? '')}" title="${esc(o.name)}’s model for new threads">${SPARK}<span>${esc(v.model)}</span>${CHEV}</button>` +
        `<div class="model-menu" id="home-models" role="listbox" aria-label="Model" hidden>` +
        (v.modelChoices ?? []).map((m) => `<button type="button" role="option" class="opt" data-value="${esc(m.value)}" data-label="${esc(m.name)}" aria-selected="${m.value === v.modelValue}"><span>${esc(m.name)}</span>${PICKED}</button>`).join('') +
        `<a class="all" href="${base}/settings#model">All models and reasoning</a></div></div>`
      : '') +
    (o.sendError ? `<p class="error" role="alert">${esc(o.sendError)}</p>` : '') +
    `</form>`

  const needs = v.waiting
    ? `<p class="needs">${ASKING}<span>${v.waiting === 1 ? '1 approval waiting' : `${v.waiting} approvals waiting`}</span><a class="open-inbox" href="/inbox">Open Inbox</a></p>`
    : ''

  const row = (s: Suggestion) =>
    s.machine
      ? `<li><a href="${esc(machineHref(o.agent, s.machine))}">${CLOCK}<span class="t">${esc(s.text)}<small>${esc(s.sub)}</small></span></a></li>`
      : `<li><a href="/?${new URLSearchParams({ draft: s.text })}" data-draft="${esc(s.text)}">${ARROW}<span class="t">${esc(s.text)}${s.sub ? `<small>${esc(s.sub)}</small>` : ''}</span></a></li>`
  const suggestions = v.suggestions.length ? `<ul class="sugg" aria-label="Suggestions">${v.suggestions.map(row).join('')}</ul>` : ''

  const steps = setupSteps(v)
  const doneCount = Number(steps.computer) + Number(steps.tools) + Number(steps.job)
  const showSetup = doneCount < 3 && (!v.setupHidden || o.showSetup)
  const openStep = v.plain ? (!steps.tools ? 'tools' : !steps.computer ? 'computer' : 'job') : !steps.computer ? 'computer' : !steps.tools ? 'tools' : 'job'
  const next = openStep === 'computer' ? 'Connect this computer' : openStep === 'tools' ? 'Connect your tools' : `Give ${o.name} a job`
  const setup = showSetup
    ? `<details class="setup"${o.showSetup ? ' open' : ''}><summary aria-label="Set up Languid">` +
      `<span class="meter" aria-hidden="true">${[0, 1, 2].map((i) => `<i${i < doneCount ? ' class="f"' : ''}></i>`).join('')}</span>` +
      `<span>Setup: <span class="of">${doneCount} of 3</span> · ${esc(next)}</span><span class="chev">Show</span></summary>` +
      (v.plain
        ? toolsStep(v, openStep === 'tools', steps.tools) + computerStep(v, openStep === 'computer', steps.computer)
        : computerStep(v, openStep === 'computer', steps.computer) + toolsStep(v, openStep === 'tools', steps.tools)) +
      jobStep(o.agent, o.name, openStep === 'job', steps.job) +
      `<form class="hide" method="post" action="/home"><input type="hidden" name="action" value="hide-setup"><button>Hide setup</button></form>` +
      `</details>`
    : ''

  return (
    HOME_STYLE +
    `<div class="home">` +
    (o.notice ? `<p class="notice" role="status">${esc(o.notice)}</p>` : '') +
    (o.error ? `<p class="notice error" role="alert">${esc(o.error)}</p>` : '') +
    `<div class="greet">${LOGO}<h1 data-greet>${esc(v.greeting)}</h1></div>` +
    ask +
    needs +
    suggestions +
    setup +
    `</div>`
  )
}

/**
 * Home's script: Enter (without Shift) sends; a suggestion fills the box instead of reloading; + adds images, which go
 * through the agent's send endpoint (the plain form can't carry them) before opening the new thread.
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
  // The model under the box opens a short menu; a pick sets the agent's model for new threads, in place.
  const pick = document.querySelector('.home form.ask .model')
  const menu = pick && document.getElementById('home-models')
  if (pick && menu) {
    const opts = () => [...menu.querySelectorAll('[role=option]')]
    const close = (refocus) => {
      if (menu.hidden) return
      menu.hidden = true
      pick.setAttribute('aria-expanded', 'false')
      if (refocus) pick.focus()
    }
    const open = () => {
      menu.hidden = false
      pick.setAttribute('aria-expanded', 'true')
      ;(opts().find((o) => o.getAttribute('aria-selected') === 'true') || opts()[0])?.focus()
    }
    pick.addEventListener('click', () => (menu.hidden ? open() : close(true)))
    menu.addEventListener('mousedown', (ev) => { if (ev.target.closest('button')) ev.preventDefault() })
    menu.addEventListener('keydown', (ev) => {
      const all = opts()
      const i = all.indexOf(document.activeElement)
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[ev.key]
      if (to !== undefined) { ev.preventDefault(); all[(to + all.length) % all.length]?.focus() }
      else if (ev.key === 'Escape') { ev.preventDefault(); close(true) }
      else if (ev.key === 'Tab') close(false)
    })
    document.addEventListener('click', (ev) => { if (!menu.contains(ev.target) && !pick.contains(ev.target)) close(false) })
    menu.addEventListener('click', async (ev) => {
      const o = ev.target.closest('[role=option]')
      if (!o) return
      close(true)
      const value = o.dataset.value
      const before = pick.dataset.value
      if (value === before) return
      const label = pick.querySelector('span')
      const was = label.textContent
      const choose = (v, text) => {
        pick.dataset.value = v
        label.textContent = text
        for (const x of opts()) x.setAttribute('aria-selected', String(x.dataset.value === v))
      }
      choose(value, o.dataset.label)
      const slash = value.indexOf('/')
      const host = pick.closest('form')
      try {
        const r = await fetch(host.dataset.base + '/model', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ provider: value.slice(0, slash), model: value.slice(slash + 1) }) })
        if (!r.ok) {
          const j = await r.json().catch(() => ({}))
          throw new Error(j.message || 'request failed (' + r.status + ')')
        }
      } catch (err) {
        choose(before, was)
        let p = host.querySelector('.error')
        if (!p) { p = document.createElement('p'); p.className = 'error'; p.setAttribute('role', 'alert'); host.append(p) }
        p.textContent = err.message.charAt(0).toUpperCase() + err.message.slice(1)
      }
    })
  }
  const form = document.querySelector('.home form.ask')
  if (!form) return
  const box = form.querySelector('textarea')
  const tray = form.querySelector('.tray')
  const plus = form.querySelector('.plus')
  const files = plus && plus.querySelector('input')
  let picked = []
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
      if (box.value.trim()) form.requestSubmit()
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
  if (plus && files) {
    plus.hidden = false
    files.addEventListener('change', () => {
      picked = [...files.files].slice(0, 8)
      tray.replaceChildren(...picked.map((f) => { const s = document.createElement('span'); s.textContent = f.name; return s }))
      tray.hidden = !picked.length
    })
    const read = (f) => new Promise((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result).split(',')[1])
      r.onerror = reject
      r.readAsDataURL(f)
    })
    form.addEventListener('submit', async (e) => {
      if (!picked.length) return
      e.preventDefault()
      const button = form.querySelector('.go')
      button.disabled = true
      try {
        const images = await Promise.all(picked.map(async (f) => ({ data: await read(f), mimeType: f.type })))
        const res = await fetch(form.dataset.base + '/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: box.value, images, approval: form.dataset.approval }) })
        const j = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(j.message || 'That didn’t send. Try again.')
        location.href = form.dataset.base + '?thread=' + encodeURIComponent(j.thread)
      } catch (err) {
        button.disabled = false
        let p = form.querySelector('.error')
        if (!p) { p = document.createElement('p'); p.className = 'error'; p.setAttribute('role', 'alert'); form.append(p) }
        p.textContent = err.message
      }
    })
  }
})()`

/** Home's script, by its hash so a new one is fetched when it changes. */
export const HOME_JS_HREF = `/home.js?v=${crypto.createHash('sha256').update(HOME_JS).digest('hex').slice(0, 10)}`
