// Home (`/`) for an owner with agents, about one agent: the one the sidebar shows. Everything waiting on the owner comes
// first (approvals from every agent and Machine, and messages from Languid; the Inbox has the full list), then the agent's
// latest thread as one block to pick back up, then a box to start something new. Until setup is done, a quiet line under
// the box opens into the three steps (connect a computer, connect tools, give the agent a job). Plain forms; /docs.js only
// reveals the copy buttons.

import { approvalsList, messagesList, type PendingApproval } from './inbox-page.ts'
import type { InboxMessage } from './messages.ts'
import { agentBase, ago, COPY_INNER, esc, riskNotice, shellGlyph, type AgentState } from './web.ts'

export type HomeOs = 'mac' | 'linux' | 'windows'

/** The OS a browser runs on, from its User-Agent, for the install command Home shows first. */
export function osOf(userAgent: string | undefined): HomeOs {
  const ua = userAgent ?? ''
  if (/Windows/i.test(ua)) return 'windows'
  if (/Linux|X11|CrOS/i.test(ua) && !/Android/i.test(ua)) return 'linux'
  return 'mac'
}

/** The agent's latest thread, as Home's Continue block shows it. */
export interface HomeThread {
  rkey: string
  name: string
  /** Its latest words: the agent's last reply, else its last message. */
  last: string
  updatedAt: string
  state?: AgentState
}

export interface HomeView {
  os: HomeOs
  /** The install one-liners: sh for macOS and Linux, ps1 for Windows. Absent on a dev checkout. */
  install: { sh?: string; ps1?: string }
  /** The Languid MCP address. */
  mcpUrl: string
  computers: { name: string; online: boolean }[]
  tools: { mcp: boolean; discord: boolean; models: string[] }
  /** Whether any agent has a job its owner gave it (a Machine other than the Memory keeper every first agent gets). */
  ownJob: boolean
  approvals: PendingApproval[]
  /** Messages from Languid they haven't dismissed, and the account that sent them. */
  messages: InboxMessage[]
  from?: string
  /** The agent's latest thread, if it has one. */
  latest?: HomeThread
  /** They hid the setup card. */
  setupHidden: boolean
  now: number
}

const CHECK = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.5l2.3 2.2L9.5 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'

const cmd = (text: string, label = 'Copy command') =>
  `<div class="cmd"><pre><code>${esc(text)}</code></pre><button type="button" class="copy" aria-label="${esc(label)}" hidden>${COPY_INNER}</button></div>`

export const HOME_STYLE =
  '<style>' +
  '.home{display:flex;flex-direction:column;gap:var(--s-6);max-width:35rem;padding-top:var(--s-4)}' +
  '.home>section{margin:0}' +
  // Section labels: the one label style, with a quiet link at the right.
  '.home .hd{display:flex;align-items:baseline;gap:var(--s-2);margin:0 0 var(--s-2);font-family:inherit;font-size:var(--t-xs);font-weight:var(--w-medium);line-height:1.4;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '.home .hd a{margin-left:auto;font-weight:400;letter-spacing:0;text-transform:none;color:var(--muted)}.home .hd a:hover{color:var(--fg)}' +
  '.home .notice{margin:0}' +
  // Waiting on you: the approval cards and messages, no frame of its own (Foot and shell: no double frames).
  '.home .waiting .inbox{margin-top:0}.home .waiting .messages{margin-top:var(--s-4)}.home .waiting .inbox+.messages{margin-top:var(--s-5)}' +
  // Continue: the latest thread as one block.
  '.home .last{display:flex;flex-direction:column;gap:var(--s-1);padding:var(--s-4) var(--s-5);border:1px solid var(--line);border-radius:var(--r-panel);color:var(--fg);text-decoration:none}' +
  '.home .last:hover{border-color:var(--fg)}.home .last:focus-visible{outline:1.5px solid var(--fg);outline-offset:2px}' +
  `.home .last .tn{font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-size:var(--d-sm);line-height:1.3;overflow-wrap:anywhere}` +
  '.home .last .tp{color:var(--ink2);font-size:var(--t-sm);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}' +
  '.home .last .m{display:flex;align-items:center;gap:var(--s-2);margin-top:var(--s-2);font-size:var(--t-xs);color:var(--muted)}' +
  '.home .last .m .shell{height:14px;width:auto;flex:none;color:var(--fg)}' +
  '.home .last .go{margin-left:auto;display:inline-flex;align-items:center;height:var(--control-sm);padding:0 var(--s-4);border-radius:var(--r-pill);background:var(--fg);color:var(--bg);font-size:var(--t-sm);line-height:1}' +
  '.home .last:hover .go{opacity:.86}' +
  // The composer.
  '.ask{display:flex;flex-direction:column;gap:var(--s-2);border:1px solid var(--line);border-radius:var(--r-panel);padding:var(--s-3) var(--s-3) var(--s-3) var(--s-4)}' +
  '.ask:focus-within{border-color:var(--fg)}' +
  '.ask textarea{all:unset;display:block;min-height:1.5em;max-height:14rem;overflow-y:auto;field-sizing:content;font-size:var(--t-md);line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}.ask textarea::placeholder{color:var(--faint)}' +
  '.ask .bar{display:flex;align-items:center;gap:var(--s-2)}' +
  '.ask button{margin-left:auto;height:var(--control-sm);padding:0 var(--s-4);border-radius:var(--r-pill);background:var(--fg);color:var(--bg);border-color:var(--fg);font-size:var(--t-sm)}.ask button:hover{opacity:.86}' +
  '.ask .error{margin:0;font-size:var(--t-sm)}' +
  // Setup: one quiet line that opens into the steps.
  '.setup{border-top:1px solid var(--hair)}' +
  '.setup>summary{display:flex;align-items:center;gap:var(--s-3);min-height:var(--control-sm);padding:var(--s-3) 0;cursor:pointer;list-style:none;font-size:var(--t-sm);color:var(--muted)}.setup>summary::-webkit-details-marker{display:none}' +
  '.setup>summary:hover{color:var(--fg)}.setup>summary .chev{margin-left:auto;font-size:var(--t-xs)}.setup[open]>summary .chev{display:none}' +
  '.setup .meter{display:flex;gap:3px;flex:none}.setup .meter i{width:1.1rem;height:3px;border-radius:2px;background:var(--line)}.setup .meter i.f{background:var(--fg)}' +
  '.setup[open]{border:1px solid var(--line);border-radius:var(--r-block);overflow:hidden}.setup[open]>summary{padding:var(--s-3) var(--s-4);border-bottom:1px solid var(--hair)}' +
  '.setup .hide{display:flex;justify-content:flex-end;margin:0;padding:var(--s-2) var(--s-4);border-top:1px solid var(--hair)}' +
  '.setup .hide button{all:unset;cursor:pointer;font-size:var(--t-xs);color:var(--muted)}.setup .hide button:hover{color:var(--fg)}' +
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
  // New agent: shown only when the switcher's New agent row (or a name that didn't work) points here.
  '.home .new-agent{display:none}.home .new-agent:has(:target){display:block}' +
  '.home .new-agent form.new{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2);margin:0}' +
  '.home .new-agent label{flex-basis:100%;font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '.home .new-agent input{flex:1;min-width:0;height:var(--control-sm);padding:0 var(--s-3);font-size:var(--t-sm)}.home .new-agent button{height:var(--control-sm);padding:0 var(--s-4);font-size:var(--t-sm)}' +
  '@media (max-width:40rem){' +
    '.home{padding-top:var(--s-2);gap:var(--s-5)}.home .last{padding:var(--s-4)}' +
    '.step .body{padding-left:var(--s-4)}' +
    '.ask button,.home .last .go{height:2.25rem}' +
  '}' +
  '</style>'

/** The three setup steps, and whether each is done. */
export function setupSteps(v: Pick<HomeView, 'computers' | 'tools' | 'ownJob'>) {
  return { computer: v.computers.length > 0, tools: v.tools.mcp || v.tools.discord || v.tools.models.length > 0, job: v.ownJob }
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
    `<div class="tool"><h3>Your model plans ${mark(t.models.length > 0, esc(t.models.join(', ')))}<a href="/settings/models">${t.models.length ? 'Manage' : 'Connect'}</a></h3><p>Use your ChatGPT or Grok plan, or a Claude or OpenRouter key.</p></div>` +
    `</div></details>`
  )
}

function jobStep(agent: string, label: string, open: boolean, done: boolean): string {
  const b = `${agentBase(agent)}/machines`
  return (
    `<details class="step${done ? ' done' : ''}"${open ? ' open' : ''}><summary><span class="ck">${done ? CHECK : ''}</span><span class="t">Give ${esc(label)} a job</span><span class="go">Show</span></summary>` +
    `<div class="body"><p>A job runs on a schedule or after each conversation, while you're away.</p>` +
    `<div class="chips"><a href="${b}?start=consolidator#new">Review memory every day</a><a href="${b}#new">Tidy memory after each chat</a><a href="${b}?start=blank#new">Something else</a></div>` +
    `</div></details>`
  )
}

const STATE_LABEL: Partial<Record<AgentState, string>> = { running: 'Working', waiting: 'Needs you', done: 'Done', failed: 'Failed' }

/** How many waiting items Home shows before it points to the Inbox. */
export const HOME_WAITING = 3

/** Home's main column, about `agent` (the one the sidebar shows), called `name`. */
export function homeMain(v: HomeView, o: { agent: string; name: string; notice?: string; error?: string; sendError?: string; newAgent: string; showSetup?: boolean }): string {
  // Waiting on them: approvals first, then messages from Languid, three in all; the Inbox has the rest.
  const total = v.approvals.length + v.messages.length
  const asks = v.approvals.slice(0, HOME_WAITING)
  const notes = v.messages.slice(0, HOME_WAITING - asks.length)
  const waiting = total
    ? `<section class="waiting" aria-label="Waiting on you"><h2 class="hd">Waiting on you${total > HOME_WAITING ? `<a href="/inbox">See all ${total}</a>` : ''}</h2>` +
      (asks.length ? approvalsList(asks, { action: '/inbox', now: v.now, back: '/' }) : '') +
      messagesList(notes, v.now, v.from, { back: '/', heading: false }) +
      `</section>`
    : ''

  const t = v.latest
  const label = t?.state ? STATE_LABEL[t.state] : undefined
  const when = t ? ago(t.updatedAt, v.now) : ''
  const whenText = when === 'now' ? 'just now' : /^\d/.test(when) ? `${when} ago` : when
  const latest = t
    ? `<section aria-label="Continue"><h2 class="hd">Continue</h2>` +
      `<a class="last" href="${agentBase(o.agent)}?thread=${encodeURIComponent(t.rkey)}">` +
      `<span class="tn">${esc(t.name)}</span>` +
      (t.last && t.last !== t.name ? `<span class="tp">${esc(t.last)}</span>` : '') +
      `<span class="m">${shellGlyph(t.state ?? 'idle')}<span>${label ? `${label} · ` : ''}${esc(whenText)}</span><span class="go">Continue</span></span>` +
      `</a></section>`
    : ''

  const ask =
    `<section aria-label="Start something new"><h2 class="hd">Start something new</h2>` +
    `<form class="ask" method="post" action="/home"><input type="hidden" name="action" value="send"><input type="hidden" name="agent" value="${esc(o.agent)}">` +
    `<textarea name="text" rows="1" aria-label="Message" placeholder="Ask ${esc(o.name)} anything" required maxlength="20000"></textarea>` +
    `<div class="bar"><button>Start a thread</button></div>${o.sendError ? `<p class="error" role="alert">${esc(o.sendError)}</p>` : ''}</form></section>`

  const steps = setupSteps(v)
  const doneCount = Number(steps.computer) + Number(steps.tools) + Number(steps.job)
  const showSetup = doneCount < 3 && (!v.setupHidden || o.showSetup)
  const openStep = !steps.computer ? 'computer' : !steps.tools ? 'tools' : 'job'
  const next = openStep === 'computer' ? 'Connect this computer' : openStep === 'tools' ? 'Connect your tools' : `Give ${o.name} a job`
  const setup = showSetup
    ? `<details class="setup"${o.showSetup ? ' open' : ''}><summary aria-label="Set up Languid">` +
      `<span class="meter" aria-hidden="true">${[0, 1, 2].map((i) => `<i${i < doneCount ? ' class="f"' : ''}></i>`).join('')}</span>` +
      `<span>Setup: <span class="of">${doneCount} of 3</span> · ${esc(next)}</span><span class="chev">Show</span></summary>` +
      computerStep(v, openStep === 'computer', steps.computer) +
      toolsStep(v, openStep === 'tools', steps.tools) +
      jobStep(o.agent, o.name, openStep === 'job', steps.job) +
      `<form class="hide" method="post" action="/home"><input type="hidden" name="action" value="hide-setup"><button>Hide setup</button></form>` +
      `</details>`
    : ''

  return (
    HOME_STYLE +
    `<div class="home">` +
    (o.notice ? `<p class="notice" role="status">${esc(o.notice)}</p>` : '') +
    (o.error ? `<p class="notice error" role="alert">${esc(o.error)}</p>` : '') +
    waiting +
    latest +
    ask +
    setup +
    // New agent (the switcher's last row links here): out of the way until asked for.
    `<section class="new-agent" aria-label="New agent">${o.newAgent}</section>` +
    `</div>`
  )
}
