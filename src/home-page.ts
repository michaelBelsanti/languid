// Home (`/`) for an owner with agents, about one agent: the one the sidebar shows. Once the agent has done something: the
// greeting and a line of facts, the box, what needs you (Allow and Deny on each row) and a log of what the agent did today and
// the day before (homeLog). Before that: a greeting and one big box in the middle
// ("What should scout work on?"); a quiet line when decisions wait on the owner (the Inbox has them); three suggestions from
// what the agent knows, one of them a Machine; and, until setup is done, a faint line at the foot that opens into the two
// steps. Plain forms; /home.js sends on Enter, fills the box from a suggestion and sends images, and /docs.js reveals the
// copy buttons.

import crypto from 'node:crypto'
import type { Suggestion } from './home-suggest.ts'
import { ATTACH_FILE, ATTACH_TRAY, ATTACHMENTS_JS } from './attachments.ts'
import { MODEL_PICKER_JS } from './model-picker.ts'
import { agentBase, type AgentState, COPY_INNER, esc, ICON_INBOX, type ModelPickerView, modelPickerHtml, riskNotice, rowMark, toast } from './web.ts'
import { ICON_IMAGE } from './web-assets.ts'
import { dropped } from './dropped.ts'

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
  } catch (e) {
    dropped("a timezone Intl can't format: use UTC hours", e)
  }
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
  /** What waits on the owner, grouped as the Inbox groups it, newest first (all of them; Home shows the first three). */
  needs?: HomeNeed[]
  /** What the agent did lately (homeLog): today and the day before it had any. Empty: the suggestions show instead. */
  log?: HomeLog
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
  '.home{--icon-x:24px}' +
  '.home{display:flex;flex-direction:column;justify-content:center;max-width:34rem;min-height:calc(100dvh - 3.5rem - var(--s-7) * 2);margin:0 auto;padding:var(--s-5) 0 var(--s-6)}' +
  '.home .notice{margin:0 0 var(--s-4)}' +
  '.home .greet{display:flex;align-items:center;justify-content:center;gap:var(--s-3);margin:0 0 var(--s-5)}' +
  '.app-body>main .home .greet h1{margin:0;font-size:var(--d-lg);line-height:1.15;text-align:center}' +
  // The box: the biggest thing on the page.
  '.home .ask{display:flex;flex-direction:column;gap:var(--s-2)}' +
  // The chat's composer, as the desktop app draws it: one row in a tinted box with no border, + at the left, the text, and a
  // Send pill once there is something to send (Cameron, 2026-12-14). The images wait above it; + opens below it.
  '.home .ask .ask-wrap{position:relative;display:flex;flex-direction:column;gap:8px}' +
  '.home .ask .ask-box{display:flex;align-items:flex-end;gap:8px;padding:8px;border:0;border-radius:24px;background:var(--tint2);cursor:text}' +
  '.home form.ask.dropping .ask-box{box-shadow:inset 0 0 0 1px var(--fg)}' +
  '.home .ask textarea{all:unset;flex:1;min-width:0;box-sizing:border-box;height:32px;min-height:32px;max-height:120px;padding:5px 0;overflow-y:auto;font-size:16px;line-height:22px;white-space:pre-wrap;overflow-wrap:anywhere;caret-color:var(--fg)}.home .ask textarea::placeholder{color:var(--muted)}' +
  // Empty, it stays one row: a long question trails off instead of wrapping.
  '.home .ask textarea:placeholder-shown{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
  '.home .ask .tray{display:flex;flex-wrap:wrap;gap:8px;margin:0}.home .ask .tray[hidden]{display:none}' +
  '.home .ask .thumb{width:56px;height:56px;border:1px solid var(--line);border-radius:12px}' +
  '.home .ask .thumb .x,.home .ask .thumb .x:hover{display:inline-flex;top:2px;right:2px;width:18px;height:18px;border:1px solid var(--line);background:var(--bg);color:var(--fg)}.home .ask .thumb .x svg{width:8px;height:8px}' +
  '.home .ask .plus:not([data-control]):not([data-control]){flex:none;margin:0;display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:50%;background:none;color:var(--ink2);cursor:pointer}.home .ask .plus[hidden]{display:none}' +
  '.home .ask .plus:not([data-control]):not([data-control]):is(:hover,[aria-expanded=true]){background:var(--tint2);color:var(--fg)}.home .ask .plus svg{width:20px;height:20px}' +
  '.home .ask .attach-status:empty{display:none}.home .ask .attach-status{margin:0;font-size:var(--t-sm);color:var(--ink2)}' +
  '.home .ask .model-status{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}' +
  '.home .ask .ask-box .go:not([data-control]):not([data-control]){flex:none;display:inline-flex;align-items:center;justify-content:center;height:32px;margin:0;padding:0 16px;border:0;border-radius:var(--r-pill);background:var(--fg);color:var(--bg);font:inherit;font-size:14px;font-weight:var(--w-medium);line-height:1;opacity:1;cursor:pointer}' +
  // Send shows once there's something to send, as in the chat.
  '.home form.ask:has(textarea:placeholder-shown):not(:has(.tray:not([hidden]))) .ask-box .go:not([data-control]):not([data-control]){display:none}' +
  // The + menu: the chat's rows, opening below the box.
  '.home .ask .plus-menu{top:calc(100% + 6px);bottom:auto;left:0;width:min(19rem,100%)}' +
  '.home .ask .error{margin:0;font-size:var(--t-sm)}' +
  '.home .signin-again{display:flex;justify-content:center;margin:12px 0 0}' +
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
  // Each step named with its check; the next one in ink. Show opens the steps.
  '.setup>summary{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:var(--s-2) var(--s-4);padding:var(--s-2) 0;cursor:pointer;list-style:none;font-size:var(--t-xs);color:var(--muted)}.setup>summary::-webkit-details-marker{display:none}' +
  '.setup>summary .lbl{color:var(--faint)}.setup>summary .of{font-variant-numeric:tabular-nums}' +
  '.setup .ss{display:flex;flex-wrap:wrap;justify-content:center;gap:var(--s-1) var(--s-4)}.setup .s{display:inline-flex;align-items:center;gap:var(--s-2)}.setup .s.next{color:var(--fg)}.setup .s.done{color:var(--faint)}' +
  '.setup .s .ck{flex:none;display:grid;place-items:center;width:.85rem;height:.85rem;border-radius:50%;border:1.2px solid var(--line);box-sizing:border-box}.setup .s .ck svg{width:.55rem;height:.55rem}.setup .s.done .ck{background:var(--muted);border-color:var(--muted);color:var(--bg)}' +
  '.setup>summary .chev{text-decoration:underline;text-underline-offset:2px;color:var(--muted)}.setup>summary:hover .chev{color:var(--fg)}.setup[open]>summary .chev{display:none}' +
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
  '.os .k-seg{width:fit-content;margin:var(--s-1) 0}' +
  '.os .p{display:none}' +
  'body #os-mac:checked~.k-seg [for=os-mac],body #os-linux:checked~.k-seg [for=os-linux],body #os-windows:checked~.k-seg [for=os-windows]{background:var(--fg);color:var(--bg)}' +
  '#os-mac:checked~.p-mac,#os-linux:checked~.p-linux,#os-windows:checked~.p-windows{display:block}' +
  '.os>input:focus-visible~.k-seg{outline:var(--stroke) solid var(--fg);outline-offset:2px}' +
  '.os .p p{margin:0;font-size:var(--t-sm);color:var(--ink2)}' +
  '.tool{padding:var(--s-2) 0;border-top:1px solid var(--hair)}.tool:first-child{border-top:0;padding-top:0}' +
  '.tool h3{display:flex;align-items:baseline;gap:var(--s-2);margin:0;font-family:inherit;font-size:var(--t-sm);font-weight:var(--w-medium)}' +
  '.tool h3 .on{font-weight:400;font-size:var(--t-xs);color:var(--muted)}.tool h3 a{margin-left:auto;font-weight:400}' +
  '.tool p{margin:var(--s-1) 0 0;font-size:var(--t-sm);color:var(--muted)}' +
  // With a log (an agent that has done things): the page starts at the top, the greeting on the left, and reads down
  // through what needs you and what the agent did (Cameron, 2026-12-10, direction A "Since this morning").
  '.home.lived{justify-content:flex-start;max-width:40rem;min-height:0;padding-top:var(--s-6)}' +
  '.home.lived .greet{justify-content:flex-start;margin:0 0 var(--s-2)}.app-body>main .home.lived .greet h1{text-align:left}' +
  '.home .facts{display:flex;flex-wrap:wrap;gap:var(--s-1) var(--s-4);margin:0 0 var(--s-5);font-size:var(--t-sm);color:var(--muted)}' +
  '.home .facts span{display:inline-flex;align-items:center;gap:var(--s-2)}.home .facts .asking{width:16px;height:16px;color:var(--fg)}.home .facts .run-dot{color:var(--muted)}' +
  '.home .hs{margin:var(--s-6) 0 0}' +
  '.home .hs>h2{display:flex;align-items:baseline;justify-content:space-between;gap:var(--s-3);margin:0 0 var(--s-1);font-family:inherit;font-size:var(--t-xs);font-weight:var(--w-medium);line-height:1.5;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '.home .hs>h2 a{font-weight:var(--w-regular);letter-spacing:0;text-transform:none;color:var(--muted);text-decoration:none}.home .hs>h2 a:hover{color:var(--fg)}' +
  '.home .hs ul{list-style:none;margin:0;padding:0}.home .hs li{padding:0;text-indent:0;border-top:1px solid var(--hair)}.home .hs li::before{content:none}.home .hs li:first-child{border-top:0}' +
  '.home .hs .row{display:flex;align-items:flex-start;gap:var(--s-4);min-width:0;padding:var(--s-3) var(--s-2);margin:0 calc(var(--s-2) * -1);border-radius:10px;color:var(--fg);text-decoration:none}' +
  '.home .log a.row:hover{background:var(--tint)}' +
  '.home .hs .t{flex:1;min-width:0;color:var(--fg);text-decoration:none}.home .hs .t b{display:block;font-weight:var(--w-regular);overflow-wrap:anywhere}.home .hs .t small{display:block;font-size:var(--t-sm);color:var(--muted)}' +
  '.home .log .time{width:4.5rem;flex:none;padding-top:1px;white-space:nowrap;font-size:var(--t-sm);color:var(--muted);font-variant-numeric:tabular-nums}.home .log .time.now{color:var(--fg)}' +
  '.home .log .g{display:flex;justify-content:center;align-items:center;width:18px;height:1.5em;flex:none}.home .log .g .run-dot{color:var(--muted)}.home .log .g .asking{width:16px;height:16px;color:var(--fg)}.home .log .g .shell{height:13px}' +
  '.home .need .row{align-items:center}.home .need .asking{width:20px;height:20px;flex:none;color:var(--fg)}.home .need a.t:hover b{text-decoration:underline;text-underline-offset:3px}' +
  '.home .need .do{display:flex;align-items:center;gap:var(--s-3);flex:none}.home .need .do form{margin:0}' +
  // Deny is quiet text, Allow an outlined pill: the box's Send stays the page's one filled button.
  '.home .need .do .no:not([data-control]):not([data-control]){all:unset;cursor:pointer;font-size:var(--t-sm);color:var(--muted)}.home .need .do .no:hover{color:var(--fg)}' +
  '.home .need .do .yes:not([data-control]):not([data-control]){display:inline-flex;align-items:center;height:var(--control-sm);margin:0;padding:0 var(--s-4);border:1px solid var(--muted);border-radius:var(--r-pill);background:transparent;color:var(--fg);font:inherit;font-size:var(--t-sm);text-decoration:none;cursor:pointer}.home .need .do .yes:hover{border-color:var(--fg)}' +
  '@media (max-width:47.99rem){' +
    '.home{--icon-x:26px;justify-content:flex-start;min-height:0;padding-top:var(--s-6)}' +
    '.app-body>main .home .greet h1{font-size:2rem;text-align:left}.home .greet{justify-content:flex-start}' +
    '.home .ask .ask-box{padding:4px;border-radius:26px;gap:4px}.home .ask textarea{height:44px;min-height:44px;max-height:132px;padding:11px 0}' +
    '.home .ask .plus:not([data-control]):not([data-control]){width:44px;height:44px}.home .ask .ask-box .go:not([data-control]):not([data-control]){height:40px;margin:2px 2px 2px 0}' +
    '.step .body{padding-left:var(--s-4)}' +
    '.home.lived{padding-top:var(--s-5)}.home .log .time{width:4.25rem}' +
    '.home .need .row{flex-wrap:wrap}.home .need .do{width:100%;justify-content:flex-end}' +
  '}' +
  '</style>'

/** The two setup steps, and whether each is done. */
export function setupSteps(v: Pick<HomeView, 'computers' | 'tools'>) {
  return { computer: v.computers.length > 0, tools: v.tools.mcp || v.tools.discord || v.tools.telegram || v.tools.models.length > 0 }
}

export type SetupStep = 'computer' | 'tools'
export const SETUP_STEP_LABEL: Record<SetupStep, string> = { computer: 'Connect this computer', tools: 'Connect your tools' }

/** The setup step to do next, or none when both are done: what Home's setup card opens and the Settings sub-nav links to. */
export function nextSetupStep(steps: ReturnType<typeof setupSteps>, plain?: boolean): SetupStep | undefined {
  if (steps.computer && steps.tools) return undefined
  return plain ? (!steps.tools ? 'tools' : 'computer') : !steps.computer ? 'computer' : 'tools'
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
    `<div class="k-seg sm"><label for="os-mac">macOS</label><label for="os-linux">Linux</label><label for="os-windows">Windows</label></div>` +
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
/**
 * Something waits on you: the asking icon, as the Inbox count and approval cards show it (docs/design-system.md, rule 2).
 * A function, not a constant: web.ts imports this module, so its icons aren't set yet while this one loads.
 */
const asking = () => ICON_INBOX.replace('<svg ', '<svg class="asking" ')

/** Where a routine suggestion opens: the agent's Routines page with New routine filled in. */
export function machineHref(agent: string, m: NonNullable<Suggestion['machine']>): string {
  const q = new URLSearchParams({ start: 'suggested', name: m.name, goal: m.goal, every: m.every, ...(m.hour !== undefined ? { hour: String(m.hour) } : {}), ...(m.weekday !== undefined ? { weekday: String(m.weekday) } : {}) })
  return `${agentBase(agent)}/routines?${q}#new`
}

/** One thing waiting on the owner, as Home's row shows it: what, whose and where, and the requests Allow and Deny answer. */
export interface HomeNeed {
  /** Every request this row stands for (the Inbox's grouping): answering it answers them all. */
  uris: string[]
  agent: string
  /** "Run git push origin main", in the agent's words when the call said why. */
  title: string
  /** "Scout · Fix the docs". */
  sub: string
  /** The thread (or routine) it came from. */
  href: string
  /** A plain call: Allow and Deny on the row. Anything else (a question, a proposed change, a message request) opens the Inbox. */
  simple: boolean
}

/** One run, as homeLog reads it from the agent's run records. */
export interface HomeRunIn {
  thread: string
  kind: string
  via?: string
  status: string
  startedAt: string
  /** A routine's run: the routine's record key. */
  machine?: string
}

export interface HomeEntry {
  /** "3:40 PM", or "Now" for a run going on. */
  time: string
  at: string
  title: string
  /** Where it happened: "Discord", "Routine", "Languid". */
  where: string
  href: string
  state: AgentState
}

export interface HomeLog {
  days: { label: string; entries: HomeEntry[] }[]
  /** Threads the agent worked in today, the ones going on included. */
  today: number
  running: number
}

/** Where a run came from, in words. Unknown clients read as Languid. */
const WHERE: Record<string, string> = {
  web: 'Languid', app: 'Languid', api: 'Languid', session: 'Languid', token: 'Languid', discord: 'Discord', telegram: 'Telegram', bluesky: 'Bluesky',
  colibri: 'Colibri', group: 'Group', message: 'Message', agent: 'Another agent', mcp: 'MCP', cli: 'Command line', memory: 'Memory', evals: 'Evals',
}
const RUN_STATE: Record<string, AgentState> = { done: 'done', error: 'failed', waiting: 'waiting', stopped: 'idle' }

/** Day keys and labels in a zone, made once per zone (Intl formatters cost more than the rest of the log). */
const dayFormats = new Map<string, { key: Intl.DateTimeFormat; time: Intl.DateTimeFormat; weekday: Intl.DateTimeFormat }>()
function dayFormat(zone: string) {
  let f = dayFormats.get(zone)
  if (!f) {
    let z = zone
    try {
      new Intl.DateTimeFormat('en-CA', { timeZone: z })
    } catch {
      z = 'UTC'
    }
    f = {
      key: new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: z }),
      time: new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: z }),
      weekday: new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: z }),
    }
    if (dayFormats.size >= 500) dayFormats.clear()
    dayFormats.set(zone, f)
  }
  return f
}

/**
 * Which date group a thread list puts something last active at `at` (ISO) under, in the owner's zone: Today, Yesterday,
 * This week (the last seven days) or Earlier. Apps lay the labels out; they don't work out dates themselves.
 */
export function threadWhen(at: string, now: number, zone: string): 'Today' | 'Yesterday' | 'This week' | 'Earlier' {
  const t = Date.parse(at)
  if (!Number.isFinite(t)) return 'Earlier'
  const f = dayFormat(zone)
  const day = (x: number) => f.key.format(new Date(x))
  const d = day(t)
  if (d >= day(now)) return 'Today'
  if (d === day(now - 86_400_000)) return 'Yesterday'
  return t >= now - 7 * 86_400_000 ? 'This week' : 'Earlier'
}

/**
 * Home's log: what the agent did lately, one line per thread per day (its newest run), newest first. Runs going on come
 * first, as Now. Only today and the latest earlier day with anything in the past week show, at most `limit` lines.
 */
export function homeLog(
  runs: HomeRunIn[],
  o: { agent: string; active: string[]; title: (thread: string) => string | undefined; routine: (rkey: string) => string | undefined; zone: string; now: number; limit?: number },
): HomeLog {
  const f = dayFormat(o.zone)
  const day = (t: number) => f.key.format(new Date(t))
  const today = day(o.now)
  const yesterday = day(o.now - 86_400_000)
  const since = o.now - 7 * 86_400_000
  const href = (thread: string) => `${agentBase(o.agent)}?thread=${encodeURIComponent(thread)}`
  const whereOf = (r: HomeRunIn) => (r.kind === 'machine' || r.kind === 'wakeup' ? 'Routine' : r.kind === 'helper' ? 'Task' : (WHERE[r.via ?? ''] ?? 'Languid'))
  const titleOf = (r: HomeRunIn) => (r.machine && (r.kind === 'machine' || r.kind === 'wakeup') ? o.routine(r.machine) : undefined) ?? o.title(r.thread)
  const active = new Set(o.active)
  const byDay = new Map<string, HomeEntry[]>()
  const seen = new Set<string>()
  const latest = new Map<string, HomeRunIn>()
  for (const r of runs) if (!latest.has(r.thread)) latest.set(r.thread, r)
  const now: HomeEntry[] = []
  for (const thread of active) {
    const r = latest.get(thread)
    const title = (r && titleOf(r)) ?? o.title(thread)
    if (!title) continue
    now.push({ time: 'Now', at: new Date(o.now).toISOString(), title, where: r ? whereOf(r) : 'Languid', href: href(thread), state: 'running' })
  }
  for (const r of runs) {
    const at = Date.parse(r.startedAt)
    if (!(at >= since) || active.has(r.thread)) continue
    const d = day(at)
    if (seen.has(`${d}\0${r.thread}`)) continue
    seen.add(`${d}\0${r.thread}`)
    const title = titleOf(r)
    if (!title) continue
    const list = byDay.get(d) ?? []
    list.push({ time: f.time.format(new Date(at)), at: r.startedAt, title, where: whereOf(r), href: href(r.thread), state: RUN_STATE[r.status] ?? 'idle' })
    byDay.set(d, list)
  }
  const limit = o.limit ?? 12
  const days: HomeLog['days'] = []
  let left = limit
  const todays = [...now, ...(byDay.get(today) ?? [])]
  if (todays.length) days.push({ label: 'Today', entries: todays.slice(0, left) }), (left -= days[0].entries.length)
  // The newest earlier day with anything in it.
  const earlier = [...byDay.keys()].filter((d) => d < today).sort().at(-1)
  if (earlier && left > 0) {
    const first = byDay.get(earlier)!
    days.push({ label: earlier === yesterday ? 'Yesterday' : f.weekday.format(new Date(Date.parse(first[0].at))), entries: first.slice(0, left) })
  }
  return { days, today: todays.length, running: now.length }
}

/** Home's main column, about `agent` (the one the sidebar shows), called `name` (empty: the owner's own unnamed account). `draft` fills the box (a suggestion's link). */
/** What Home says when the agent can't work because its owner's sign-in lapsed; Sign in follows it. */
export const HOME_SIGN_IN_AGAIN = 'Your sign-in ran out, so your agent can’t work. Sign in again to pick up where you left off.'

/** Sign in again as the account already in use, back to Home. */
function signInAgainForm(handle: string): string {
  return (
    `<form class="signin-again" method="post" action="/oauth/web/start">` +
    `<input type="hidden" name="handle" value="${esc(handle)}"><input type="hidden" name="next" value="/">` +
    `<button>Sign in</button></form>`
  )
}

export function homeMain(v: HomeView, o: { agent: string; name: string; notice?: string; error?: string; sendError?: string; showSetup?: boolean; draft?: string; handle?: string }): string {
  const base = agentBase(o.agent)
  // The chat's composer (as the desktop app's): images waiting above, then one row: +, the text, and Send once there's
  // something to send. + opens Add image and the model for new threads; with no model to pick, + adds an image.
  const picker = v.picker ? modelPickerHtml(v.picker, base, { title: `${o.name ? `${o.name}’s model` : 'Model'} for new threads` }) : undefined
  const plusMenu = picker
    ? `<button type="button" class="plus" id="plus" aria-haspopup="menu" aria-expanded="false" aria-controls="plus-menu" aria-label="Add an image and more" title="Add an image and more">${PLUS}</button>`
    : `<button type="button" class="plus" id="attach" aria-label="Add an image" title="Add an image. You can also paste or drop one." hidden>${PLUS}</button>`
  const ask =
    `<form class="ask" method="post" action="/home" data-base="${esc(base)}" data-approval="${v.approval ?? 'ask'}">` +
    `<input type="hidden" name="action" value="send"><input type="hidden" name="agent" value="${esc(o.agent)}">` +
    // Images: the chat's tray, file input and script (attachments.ts), so paste, drop and + work as they do there.
    `<div class="ask-wrap">${ATTACH_TRAY}` +
    `<div class="ask-box">${plusMenu}${ATTACH_FILE}` +
    `<textarea name="text" rows="1" aria-label="Message" placeholder="${o.name ? `What should ${esc(o.name)} work on?` : 'What should we work on?'}" required maxlength="20000"${o.draft ? ' autofocus' : ''}>${esc(o.draft ?? '')}</textarea>` +
    `<button class="go">Send</button></div>` +
    (picker
      ? `<div class="menu plus-menu" id="plus-menu" role="menu" aria-label="Add and choose" hidden>` +
        `<button type="button" role="menuitem" class="row" id="attach" title="You can also paste or drop images">${ICON_IMAGE}<b>Add image</b></button>` +
        `<hr>${picker.pill}</div>${picker.menu}`
      : '') +
    `</div>` +
    `<p class="attach-status" role="status"></p>` +
    (picker ? `<span class="model-status" role="status"></span>` : '') +
    (o.sendError ? `<p class="error" role="alert">${esc(o.sendError)}</p>` : '') +
    `</form>` +
    // A lapsed sign-in is fixed by signing in, not by sending again: the button starts it for this account.
    (o.sendError === HOME_SIGN_IN_AGAIN && o.handle ? signInAgainForm(o.handle) : '')

  const lived = !!v.log?.days.length
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  // One line of facts under the greeting: what needs you, what's going on, how much happened today.
  const facts = lived
    ? [
        v.waiting ? `<span>${asking()}${count(v.waiting, 'approval request', 'approval requests')}</span>` : '',
        v.log!.running ? `<span>${rowMark('running')}${count(v.log!.running, 'running', 'running')}</span>` : '',
        v.log!.today ? `<span>${count(v.log!.today, 'thread today', 'threads today')}</span>` : '',
      ].filter(Boolean)
    : []
  const factLine = facts.length ? `<p class="facts">${facts.join('')}</p>` : ''

  const hidden = (n: string, val: string) => `<input type="hidden" name="${n}" value="${esc(val)}">`
  const answer = (n: HomeNeed, act: 'allow' | 'deny', label: string, cls: string) =>
    `<form method="post" action="/inbox">${n.uris.map((u) => hidden('request', u)).join('')}${hidden('agent', n.agent)}${hidden('action', act)}${hidden('back', '/')}<button class="${cls}">${label}</button></form>`
  const shownNeeds = (v.needs ?? []).slice(0, 3)
  const more = (v.needs?.length ?? 0) > shownNeeds.length ? `All ${v.waiting || v.needs!.length}` : 'Inbox'
  // What waits on you, with Allow and Deny on each plain call; anything else opens the Inbox.
  const needs = shownNeeds.length
    ? `<section class="hs need" aria-label="Approvals"><h2><span>Approvals</span><a href="/inbox">${more}</a></h2><ul>` +
      shownNeeds
        .map(
          (n) =>
            `<li><div class="row">${asking()}<a class="t" href="${esc(n.href)}"><b>${esc(n.title)}</b><small>${esc(n.sub)}</small></a>` +
            `<div class="do">${n.simple ? answer(n, 'deny', 'Deny', 'no') + answer(n, 'allow', 'Allow', 'yes') : `<a class="yes" href="/inbox">Open</a>`}</div></div></li>`,
        )
        .join('') +
      `</ul></section>`
    : v.waiting
      ? `<p class="needs">${asking()}<span>${v.waiting === 1 ? '1 approval waiting' : `${v.waiting} approvals waiting`}</span><a class="open-inbox" href="/inbox">Open Inbox</a></p>`
      : ''

  // What the agent did: the time, a quiet state mark (nothing when idle or done), then the thread and where.
  const log = lived
    ? v.log!.days
        .map(
          (d, i) =>
            `<section class="hs log" aria-label="${esc(d.label)}"><h2><span>${esc(d.label)}</span>${i === 0 ? `<a href="${esc(base)}/activity">All activity</a>` : ''}</h2><ul>` +
            d.entries
              .map(
                (e) =>
                  `<li><a class="row" href="${esc(e.href)}">${e.time === 'Now' ? `<span class="time now">Now</span>` : `<time class="time" datetime="${esc(e.at)}">${esc(e.time)}</time>`}` +
                  `<span class="g">${rowMark(e.state)}</span><span class="t"><b>${esc(e.title)}</b><small>${esc(e.where)}</small></span></a></li>`,
              )
              .join('') +
            `</ul></section>`,
        )
        .join('')
    : ''

  const row = (s: Suggestion) =>
    s.machine
      ? `<li><a href="${esc(machineHref(o.agent, s.machine))}">${CLOCK}<span class="t">${esc(s.text)}<small>${esc(s.sub)}</small></span></a></li>`
      : s.thread
        ? `<li><a href="${esc(`${base}?thread=${encodeURIComponent(s.thread)}`)}">${ARROW}<span class="t">${esc(s.text)}${s.sub ? `<small>${esc(s.sub)}</small>` : ''}</span></a></li>`
        : `<li><a href="/?${new URLSearchParams({ draft: s.text })}" data-draft="${esc(s.text)}">${ARROW}<span class="t">${esc(s.text)}${s.sub ? `<small>${esc(s.sub)}</small>` : ''}</span></a></li>`
  const suggestions = !lived && v.suggestions.length ? `<ul class="sugg" aria-label="Suggestions">${v.suggestions.map(row).join('')}</ul>` : ''

  const steps = setupSteps(v)
  const doneCount = Number(steps.computer) + Number(steps.tools)
  const openStep = nextSetupStep(steps, v.plain)
  const showSetup = openStep !== undefined && (!v.setupHidden || o.showSetup)
  const order: SetupStep[] = v.plain ? ['tools', 'computer'] : ['computer', 'tools']
  const setup = showSetup
    ? `<details class="setup"${o.showSetup ? ' open' : ''}><summary aria-label="Set up Languid">` +
      `<span class="lbl">Setup <span class="of">${doneCount} of 2</span></span>` +
      `<span class="ss">${order.map((k) => `<span class="s${steps[k] ? ' done' : ''}${k === openStep ? ' next' : ''}"><span class="ck">${steps[k] ? CHECK : ''}</span>${esc(SETUP_STEP_LABEL[k])}</span>`).join('')}</span>` +
      `<span class="chev">Show</span></summary>` +
      (v.plain
        ? toolsStep(v, openStep === 'tools', steps.tools) + computerStep(v, openStep === 'computer', steps.computer)
        : computerStep(v, openStep === 'computer', steps.computer) + toolsStep(v, openStep === 'tools', steps.tools)) +
      `<form class="hide" method="post" action="/home"><input type="hidden" name="action" value="hide-setup"><button>Hide setup</button></form>` +
      `</details>`
    : ''

  return (
    HOME_STYLE +
    `<div class="home${lived ? ' lived' : ''}">` +
    toast(o.notice ? { text: o.notice } : undefined) +
    toast(o.error ? { text: o.error, error: true } : undefined) +
    // The snail is the rail's alone (Cameron, 2026-12-07: once, at the top left).
    `<div class="greet"><h1 data-greet>${esc(v.greeting)}</h1></div>` +
    factLine +
    ask +
    needs +
    log +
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
  // The model, a row of the + menu: the chat's picker (model-picker.ts). A pick sets the agent's model for new threads, in place.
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
    save: async (value, reasoning, speed) => {
      const slash = value.indexOf('/')
      await ask('/model', { provider: value.slice(0, slash), model: value.slice(slash + 1), reasoning, speed })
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
  // + opens Add image and the model (setupPlusMenu in model-picker.ts), below the box: Home's box sits near the top.
  setupPlusMenu(document.getElementById('plus'), document.getElementById('plus-menu'), 'below')
  // As in the chat: the box grows with its text to five lines, then scrolls.
  const card = form.querySelector('.ask-box')
  const fit = () => {
    box.style.height = ''
    const cap = parseFloat(getComputedStyle(box).maxHeight) || 120
    box.style.height = Math.min(box.scrollHeight, cap) + 'px'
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
