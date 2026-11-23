// Home (`/`) for an owner with agents: what gets them more out of Languid, in the order they need it.
// Until setup is done, a three-step card leads (connect a computer, connect tools, give an agent a
// job); each step folds to a check, and the card goes once all three are done or they hide it.
// Then the same order every day: what needs them, a composer, where they left off, their agents'
// jobs, and what their agents did today. Plain forms; /docs.js only reveals the copy buttons.

import { approvalsList, type PendingApproval } from './inbox-page.ts'
import { agentBase, ago, COPY_INNER, esc, riskNotice, shellGlyph, type AgentState } from './web.ts'

export type HomeOs = 'mac' | 'linux' | 'windows'

/** The OS a browser runs on, from its User-Agent, for the install command Home shows first. */
export function osOf(userAgent: string | undefined): HomeOs {
  const ua = userAgent ?? ''
  if (/Windows/i.test(ua)) return 'windows'
  if (/Linux|X11|CrOS/i.test(ua) && !/Android/i.test(ua)) return 'linux'
  return 'mac'
}

export interface HomeThread {
  agent: string
  rkey: string
  name: string
  preview: string
  updatedAt: string
  state?: AgentState
}

export interface HomeJob {
  agent: string
  rkey: string
  name: string
  /** When it fires, in words (firesWhen). */
  when: string
  enabled: boolean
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
  jobs: HomeJob[]
  approvals: PendingApproval[]
  threads: HomeThread[]
  /** Per agent, the last 24 hours. */
  today: { agent: string; runs: number; toolCalls: number; failed: number }[]
  /** They hid the setup card. */
  setupHidden: boolean
  now: number
}

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`

const CHECK = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.5l2.3 2.2L9.5 3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'

const cmd = (text: string, label = 'Copy command') =>
  `<div class="cmd"><pre><code>${esc(text)}</code></pre><button type="button" class="copy" aria-label="${esc(label)}" hidden>${COPY_INNER}</button></div>`

export const HOME_STYLE =
  '<style>' +
  '.home{display:flex;flex-direction:column;gap:var(--s-6);max-width:46rem}' +
  '.home>section>h2,.home .hd{display:flex;align-items:baseline;gap:var(--s-2);margin:0 0 var(--s-2);font-size:var(--d-sm)}' +
  '.home .hd a{margin-left:auto;font-family:inherit;font-size:var(--t-xs);color:var(--muted)}' +
  '.home .lede{margin:var(--s-1) 0 0}' +
  // Setup.
  '.setup{border:1px solid var(--line);border-radius:var(--r-block);overflow:hidden}' +
  '.setup>header{display:flex;align-items:center;gap:var(--s-3);padding:var(--s-3) var(--s-4);border-bottom:1px solid var(--hair)}' +
  '.setup>header h2{margin:0;font-size:var(--d-sm)}.setup>header .of{font-size:var(--t-sm);color:var(--muted)}' +
  '.setup .meter{display:flex;gap:3px}.setup .meter i{width:1.4rem;height:4px;border-radius:2px;background:var(--line)}.setup .meter i.f{background:var(--fg)}' +
  '.setup>header form{margin:0 0 0 auto}.setup>header form button{all:unset;cursor:pointer;font-size:var(--t-xs);color:var(--muted)}.setup>header form button:hover{color:var(--fg)}' +
  '.step{border-top:1px solid var(--hair)}.step:first-of-type{border-top:0}' +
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
  // Needs you: no outer box around the approval card (Foot and shell: no double frames).
  '.needs-you{padding:0}.needs-you .inbox{margin-top:var(--s-2)}' +
  // Composer.
  '.ask{display:flex;flex-direction:column;gap:var(--s-2);border:1px solid var(--line);border-radius:18px;padding:var(--s-3) var(--s-3) var(--s-2) var(--s-4)}' +
  '.ask:focus-within{border-color:var(--fg)}' +
  '.ask textarea{all:unset;display:block;min-height:3.2rem;font-size:var(--t-md);line-height:1.5;white-space:pre-wrap}.ask textarea::placeholder{color:var(--faint)}' +
  '.ask .bar{display:flex;align-items:center;gap:var(--s-2)}' +
  '.ask select{height:var(--control-sm);padding:0 .8rem;font-size:var(--t-sm)}' +
  '.ask button{margin-left:auto;height:var(--control-sm);padding:0 var(--s-4);border-radius:999px;background:var(--fg);color:var(--bg);border-color:var(--fg);font-size:var(--t-sm)}.ask button:hover{opacity:.86}' +
  // Lists.
  '.list{list-style:none;margin:0;padding:0}' +
  '.list li{display:flex;align-items:center;gap:var(--s-3);padding:var(--s-2) 0;text-indent:0;border-top:1px solid var(--hair);min-width:0}.list li::before{content:none}.list li:first-child{border-top:0}' +
  `.list .who{flex:none;width:4.5rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-size:var(--t-sm);color:var(--muted)}` +
  '.list .what{flex:1;min-width:0;display:flex;flex-direction:column;text-decoration:none}.list a.what:hover .tn{text-decoration:underline}' +
  '.list .tn,.list .tp{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.list .tp{font-size:var(--t-xs);color:var(--muted)}' +
  '.list .st{flex:none;display:inline-flex;align-items:center;gap:.35rem;font-size:var(--t-xs);color:var(--muted)}.list .st .shell{height:14px;width:auto}.list .st.waiting,.list .st.running{color:var(--fg)}' +
  '.list .when{flex:none;font-size:var(--t-xs);color:var(--faint);white-space:nowrap}' +
  '.list li.off .tn{color:var(--muted)}' +
  '.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(16rem,1fr));gap:var(--s-6)}' +
  '.feed{list-style:none;margin:0;padding:0;display:grid;gap:var(--s-1);font-size:var(--t-sm);color:var(--ink2)}.feed li{padding:0;text-indent:0}.feed li::before{content:none}.feed .faint{color:var(--muted)}' +
  '.empty-line{margin:0;font-size:var(--t-sm);color:var(--muted)}' +
  // Footer: the agents, setup status, money.
  '.home .foot{display:flex;flex-direction:column;gap:var(--s-2);padding-top:var(--s-4);border-top:1px solid var(--hair);font-size:var(--t-sm);color:var(--muted)}' +
  '.home .foot p{margin:0}.home .foot a{color:inherit}.home .foot a:hover{color:var(--fg)}' +
  '.home .foot .dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--fg);margin:0 .3rem 1px 0}.home .foot .dot.off{background:none;box-shadow:inset 0 0 0 1px var(--muted)}' +
  '.home .foot details{display:inline}.home .foot summary{display:inline;cursor:pointer;list-style:none}.home .foot summary::-webkit-details-marker{display:none}.home .foot summary:hover{color:var(--fg)}' +
  '.home .foot form.new{display:flex;gap:var(--s-2);margin:var(--s-2) 0 0;max-width:24rem}.home .foot form.new input{flex:1;min-width:0;height:var(--control-sm);padding:0 var(--s-3);font-size:var(--t-sm)}.home .foot form.new button{height:var(--control-sm);padding:0 var(--s-3);font-size:var(--t-sm)}' +
  '.home .foot .error{color:var(--fg)}' +
  '@media (max-width:40rem){' +
    '.setup>header{flex-wrap:wrap;gap:var(--s-2)}.step .body{padding-left:var(--s-4)}' +
    '.ask select,.ask button{height:2.25rem}' +
    '.list li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:.15rem var(--s-2);padding:var(--s-3) 0;align-items:baseline}' +
    '.list .what{grid-column:1;grid-row:1}.list .when{grid-column:2;grid-row:1;justify-self:end}' +
    '.list .who{grid-column:1;grid-row:2;width:auto;font-size:var(--t-xs)}.list .st{grid-column:2;grid-row:2;justify-self:end}' +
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

/** Home's main column. `agents` are the owner's agents, most recently active first; `names` maps them to display names. */
export function homeMain(
  v: HomeView,
  o: { agents: string[]; names: Record<string, string>; lede: string; notice?: string; error?: string; money: string; newAgent: string; showSetup?: boolean },
): string {
  const name = (a: string) => o.names[a] ?? a
  const first = o.agents[0]
  // Machine asks don't show in an agent's state, so the count comes from the approvals themselves.
  const k = v.approvals.length
  const lede = k && !o.lede ? (k === 1 ? 'One thing needs you.' : `${k} things need you.`) : o.lede
  const steps = setupSteps(v)
  const doneCount = Number(steps.computer) + Number(steps.tools) + Number(steps.job)
  const showSetup = doneCount < 3 && (!v.setupHidden || o.showSetup)
  const openStep = !steps.computer ? 'computer' : !steps.tools ? 'tools' : 'job'
  const setup = showSetup
    ? `<section class="setup" aria-label="Set up Languid"><header><h2>Set up Languid</h2><span class="of">${doneCount} of 3</span>` +
      `<span class="meter" aria-hidden="true">${[0, 1, 2].map((i) => `<i${i < doneCount ? ' class="f"' : ''}></i>`).join('')}</span>` +
      `<form method="post" action="/home"><input type="hidden" name="action" value="hide-setup"><button>Hide</button></form></header>` +
      computerStep(v, openStep === 'computer', steps.computer) +
      toolsStep(v, openStep === 'tools', steps.tools) +
      jobStep(first, name(first), openStep === 'job', steps.job) +
      `</section>`
    : ''

  const needs = v.approvals.length
    ? `<section class="needs-you" aria-label="Needs you"><h2 class="hd">Needs you${v.approvals.length > 3 ? `<a href="/inbox">All ${v.approvals.length} in Inbox</a>` : '<a href="/inbox">Inbox</a>'}</h2>` +
      approvalsList(v.approvals.slice(0, 3), { action: '/inbox', now: v.now, back: '/' }) +
      `</section>`
    : ''

  const ask =
    `<form class="ask" method="post" action="/home"><input type="hidden" name="action" value="send">` +
    `<textarea name="text" rows="2" aria-label="Message" placeholder="Ask ${esc(name(first))} anything" required maxlength="20000"></textarea>` +
    `<div class="bar">` +
    (o.agents.length > 1
      ? `<select name="agent" aria-label="Agent">${o.agents.map((a) => `<option value="${esc(a)}">${esc(name(a))}</option>`).join('')}</select>`
      : `<input type="hidden" name="agent" value="${esc(first)}">`) +
    `<button>Start a thread</button></div>${o.error ? `<p class="error" role="alert">${esc(o.error)}</p>` : ''}</form>`

  const threads = v.threads.length
    ? `<section aria-label="Continue"><h2 class="hd">Continue</h2><ul class="list">${v.threads
        .map((t) => {
          const label = t.state ? STATE_LABEL[t.state] : undefined
          return (
            `<li><span class="who">${esc(name(t.agent))}</span>` +
            `<a class="what" href="${agentBase(t.agent)}?thread=${encodeURIComponent(t.rkey)}"><span class="tn">${esc(t.name)}</span>${t.preview && t.preview !== t.name ? `<span class="tp">${esc(t.preview)}</span>` : ''}</a>` +
            (label ? `<span class="st ${t.state}">${shellGlyph(t.state!)}${label}</span>` : '') +
            `<span class="when">${esc(ago(t.updatedAt, v.now))}</span></li>`
          )
        })
        .join('')}</ul></section>`
    : ''

  const jobs = v.jobs.length
    ? `<section aria-label="Jobs"><h2 class="hd">Jobs</h2><ul class="list">${v.jobs
        .slice(0, 5)
        .map(
          (j) =>
            `<li${j.enabled ? '' : ' class="off"'}><a class="what" href="${agentBase(j.agent)}/machines/${encodeURIComponent(j.rkey)}"><span class="tn">${esc(j.name)}</span><span class="tp">${esc(name(j.agent))} · ${esc(j.enabled ? j.when : 'Off')}</span></a></li>`,
        )
        .join('')}</ul></section>`
    : `<section aria-label="Jobs"><h2 class="hd">Jobs</h2><p class="empty-line">None yet. <a href="${agentBase(first)}/machines#new">Give ${esc(name(first))} a job</a></p></section>`

  const busy = v.today.filter((d) => d.runs > 0)
  const today =
    `<section aria-label="Today"><h2 class="hd">Today<a href="${agentBase(busy[0]?.agent ?? first)}/activity">Activity</a></h2>` +
    (busy.length
      ? `<ul class="feed">${busy
          .map((d) => `<li>${esc(name(d.agent))} ran ${n(d.runs, 'time')}${d.toolCalls ? `, ${n(d.toolCalls, 'tool call')}` : ''}${d.failed ? `, ${d.failed} failed` : ''}</li>`)
          .join('')}${o.money ? `<li class="faint">${o.money}</li>` : ''}</ul>`
      : `<p class="empty-line">Quiet so far.${o.money ? ` ${o.money}` : ''}</p>`) +
    `</section>`

  const computers = v.computers.length
    ? `<a href="/computers">${v.computers.map((c) => `<span class="dot${c.online ? '' : ' off'}"></span>${esc(c.name)}`).join(' &nbsp;')}</a>`
    : `<a href="/computers">No computer connected</a>`
  const tools = [v.tools.mcp ? 'MCP' : '', v.tools.discord ? 'Discord' : '', ...v.tools.models].filter(Boolean)
  const foot =
    `<footer class="foot">` +
    `<p>${computers} · ${tools.length ? `<a href="/settings/models">${esc(tools.join(', '))}</a>` : '<a href="/?setup=show">Connect your tools</a>'}${doneCount < 3 && !showSetup ? ' · <a href="/?setup=show">Finish setup</a>' : ''}</p>` +
    `<p>${o.agents.map((a) => `<a href="${agentBase(a)}">${esc(name(a))}</a>`).join(' · ')} · ${o.newAgent}</p>` +
    `</footer>`

  return (
    HOME_STYLE +
    `<div class="home"><div><h1>Home</h1>${o.notice ? `<p class="notice" role="status">${esc(o.notice)}</p>` : ''}${lede ? `<p class="lede">${lede}</p>` : ''}</div>` +
    setup +
    needs +
    ask +
    threads +
    `<div class="pair">${jobs}${today}</div>` +
    foot +
    `</div>`
  )
}
