// The computers pages. `/computers` lists every computer the owner has (name, system, last seen, a tag
// only when one needs the owner), how to add one, and the cloud sandbox; `/computers/<name>` is one
// computer: details, the agents it works for, and Disconnect last. Built on the page kit (src/ui-kit.ts).

import { COPY_INNER, DOCS_JS_HREF, esc, toast, page, type Page } from './web.ts'
import { RISK_DOCS, RISK_LINES, RISK_TITLE } from './computer-risk.ts'
import { CHEVRON, dots, KIT_CSS, kv, notice, section, tag } from './ui-kit.ts'
import { shortWhen } from './activity-page.ts'
import { SANDBOX_COMPUTER_NAME } from './meter.ts'
import { installCommand, labelText, type JoinToken, type Labels } from './enroll.ts'

export interface ComputerRow {
  name: string
  /** Its runner is connected now. */
  online: boolean
  /** Only a connected runner on a supported system reports this. */
  rex?: 'ready' | 'off' | 'missing'
  lastSeenAt?: string
  registeredAt?: string
  /** It has a runner token. False: only agents' records name it (removed, or never joined). */
  registered: boolean
  /** Registered before runner tokens; needs to join again. */
  legacy?: boolean
  /** The owner's agents it works for. */
  agents: string[]
  /** What the runner said it runs on when it joined, like "Darwin 25.1.0 arm64". */
  os?: string
  hostname?: string
  /** Labels from the join code it used (env=prod, role=db). */
  labels?: Labels
}

type Notice = { text: string; error?: boolean }

export interface ComputersView {
  computers: ComputerRow[]
  /** Every agent the owner has, for the assignment checkboxes. */
  agents: string[]
  /** Each agent's full handle, by name. */
  handles?: Record<string, string>
  /** Each agent's display name, by name: what the page shows. */
  names?: Record<string, string>
  /** The viewer's time zone, for last-seen times. */
  zone?: string
  /** A fresh join code, right after the owner asked for one. `reusable`: many computers may join with it, `uses` of them (absent: no limit). */
  invite?: Invite
  /** The owner's open reusable join codes, to see and revoke. */
  tokens?: JoinToken[]
  /** What the last action did, or why it failed. */
  notice?: Notice
  /** Cloud sandboxes: whether they're offered here, and whether this owner has one. */
  cloud?: { active: boolean; state: 'running' | 'starting' | 'asleep'; usd: number; hours: number; used?: number }
}

export interface Invite {
  code: string
  expiresAt: string
  url: string
  agents: string[]
  reusable?: boolean
  uses?: number
  labels?: Labels
}

export interface ComputerView {
  computer: ComputerRow
  viewer?: string
  agents: string[]
  /** The owner's current agent (the last one opened): the one switch on this page. */
  current?: string
  handles?: Record<string, string>
  names?: Record<string, string>
  zone?: string
  notice?: Notice
}

const CSS =
  '<style>' +
  '.k-row .k-tag{flex:none}.k-list label.k-row{cursor:pointer;margin:0}.k-row input[type=checkbox]{flex:none;margin:0}' +
  '.cm-save{margin:var(--s-3) 0 0}' +
  '.k-row form{flex:none;margin:0}' +
  // Head: one quiet Docs link.
  '.app-body>main a.cm-docs{font-size:var(--t-sm);color:var(--muted)}.app-body>main a.cm-docs:hover{color:var(--fg)}' +
  // Add a computer: the command, then the other ways as rows. With no computers yet, a card with the steps.
  '.cm-add .cmd{max-width:none;margin:var(--s-3) 0 0}.cm-add .k-tip code,.k-steps code{font-size:.92em}' +
  '.cm-first{padding:0}' +
  '.cm-lede{margin:0 0 var(--s-3)}.cm-lede b{display:block;font-weight:var(--w-medium);font-size:var(--t-md)}.cm-lede span{font-size:var(--t-sm);color:var(--muted)}' +
  '.cm-first .k-steps{margin:var(--s-4) 0 0}' +
  // The notice, folded to one muted line; More opens the full wording.
  '.cm-risk{margin:0 0 var(--s-1);font-size:var(--t-sm);color:var(--muted)}' +
  '.cm-risk>summary{display:flex;align-items:flex-start;gap:var(--s-2);list-style:none;cursor:pointer;width:fit-content}.cm-risk>summary::-webkit-details-marker{display:none}' +
  '.cm-risk>summary svg{flex:none;margin-top:.15em}.cm-risk>summary u{text-decoration:underline;text-underline-offset:2px;color:var(--fg)}.cm-risk[open]>summary u{display:none}' +
  '.cm-risk .risk{margin:var(--s-3) 0 var(--s-2) calc(16px + var(--s-2));font-size:var(--t-sm);color:var(--muted)}.cm-risk .risk h3{font-size:var(--t-sm);color:var(--fg)}' +
  '.cm-or{margin:var(--s-5) 0 var(--s-2);font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '.cm-ways form{margin:0}' +
  '.app-body>main button.cm-way{all:unset;box-sizing:border-box;width:100%;cursor:pointer}' +
  '.app-body>main :is(button,a).cm-way{display:flex;align-items:center;gap:var(--s-3);min-height:3.5rem;padding:var(--s-2);color:var(--fg);text-decoration:none}' +
  '.cm-way:hover{background:var(--tint)}.cm-way:focus-visible{outline:1.5px solid var(--fg);outline-offset:-1.5px}' +
  'form.cm-reuse{max-width:28rem;margin:0}.cm-acts{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-4);margin:var(--s-3) 0 0}.cm-acts a{font-size:var(--t-sm);color:var(--muted)}.app-body>main .k-form .cm-acts button{margin:0}' +
  '.cm-invite{margin:var(--s-5) 0 0}' +
  '.app-body>main .cm-invite h3{margin:0 0 var(--s-2);font-size:var(--t-md);font-weight:var(--w-medium)}' +
  '.cm-invite p{margin:var(--s-3) 0 0;font-size:var(--t-sm);color:var(--muted)}.cm-invite .cmd{max-width:none;margin:var(--s-2) 0 0}' +
  '@media(max-width:47.99rem){.k-row .k-meta:has(+.k-tag){display:none}}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

/** An OS for people: "macOS", "Linux", "Windows", from what the runner sent when it joined. */
export function osLabel(os?: string): string {
  if (!os) return ''
  if (/cloud sandbox/i.test(os)) return 'Linux, in the cloud'
  const arch = /\b(arm64|aarch64)\b/.test(os) ? ' (Arm)' : ''
  if (/^Darwin\b/i.test(os)) return `macOS${arch}`
  if (/^Windows/i.test(os)) return `Windows${arch}`
  if (/^Linux\b/i.test(os)) return `Linux${arch}`
  return os.split(' ')[0]
}

const href = (name: string) => `/computers/${encodeURIComponent(name)}`

/** Where the computer stands: online, offline, never joined, or joined the old way. Online gets a tag too, so the column reads the same either way. */
function stateTag(c: ComputerRow): string {
  if (c.legacy) return tag('Join again', 'bad')
  if (!c.registered) return tag('Not joined')
  return c.online ? tag('Online', 'on') : tag('Offline')
}

/** When an offline computer was last seen (an online one says so in its tag). */
function lastSeen(c: ComputerRow, zone: string): string {
  if (c.online) return ''
  return c.lastSeenAt ? shortWhen(c.lastSeenAt, zone) : ''
}

const worksFor = (c: ComputerRow, names: Record<string, string> = {}) => (c.agents.length ? `For ${c.agents.map((a) => names[a] ?? a).join(', ')}` : 'For no agents')

/** The system's icon for a row's k-av: a laptop for macOS, a window for Windows, a prompt for Linux, a cloud for the sandbox. */
function osIcon(os?: string): string {
  const svg = (d: string) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  if (/cloud sandbox/i.test(os ?? '')) return svg('<path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.5 4.25 4.25 0 0 0 7 18Z"/>')
  if (/^Darwin\b/i.test(os ?? '')) return svg('<rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2.5 19h19"/>')
  if (/^Windows/i.test(os ?? '')) return svg('<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="M3.5 9h17"/>')
  if (/^Linux\b/i.test(os ?? '')) return svg('<rect x="3.5" y="4.5" width="17" height="15" rx="1.5"/><path d="m7.5 10 2.5 2-2.5 2M12.5 14.5h4"/>')
  return svg('<rect x="3.5" y="4.5" width="17" height="12" rx="1.5"/><path d="M9 20h6M12 16.5V20"/>')
}

/** A command on its own line, with the house Copy button (docs.js reveals it). */
const cmd = (text: string, label = 'Copy command') =>
  `<div class="cmd"><pre><code>${esc(text)}</code></pre><button type="button" class="copy" aria-label="${esc(label)}" hidden>${COPY_INNER}</button></div>`

const SHIELD = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 5 6v5.5c0 4.2 2.9 7.6 7 9 4.1-1.4 7-4.8 7-9V6l-7-2.5Z"/></svg>'

/** What connecting a computer saves: one muted line, with the full notice (src/computer-risk.ts) folded under More. */
const riskLine = () =>
  `<details class="cm-risk"><summary>${SHIELD}<span>Commands, output and screenshots are saved to your private space. Keep secrets out of reach. <u>More</u></span></summary>` +
  `<aside class="risk" aria-label="${esc(RISK_TITLE)}"><h3>${esc(RISK_TITLE)}</h3><p>${RISK_LINES.map(esc).join(' ')} <a href="${RISK_DOCS}">Who can read it</a></p></aside></details>`

function inviteBlock(inv: Invite, zone: string): string {
  const works = inv.reusable ? (inv.uses === undefined ? 'Any number of computers' : `${inv.uses} computer${inv.uses === 1 ? '' : 's'}`) : 'One computer'
  const labels = labelText(inv.labels)
  return (
    `<div class="cm-invite"><h3>${inv.reusable ? 'Your reusable code' : 'Your join code'}</h3>` +
    `<p>${dots([esc(works), esc(`Ends ${shortWhen(inv.expiresAt, zone)}`), labels ? esc(`Labels ${labels}`) : '', 'Shown once'])}</p>` +
    cmd(installCommand(inv.url, inv.code)) +
    `<p>With Languid installed already:</p>` +
    cmd(`languid computer join ${inv.url} ${inv.code}`) +
    `<p>Add <code>--name</code> to pick a name other than the hostname.</p></div>`
  )
}

/** The other ways in, as rows: a one-time join code, and a reusable code for many computers. */
function otherWays(): string {
  return (
    `<ul class="k-list cm-ways">` +
    `<li><form method="post" action="/computers">${hidden('action', 'invite')}<button class="k-row cm-way"><span class="k-main"><span class="k-title">Get a join code</span><span class="k-sub">For a computer where you won’t sign in</span></span>${CHEVRON}</button></form></li>` +
    `<li><a class="k-row cm-way" href="${REUSABLE_PATH}"><span class="k-main"><span class="k-title">A reusable code for many computers</span><span class="k-sub">Up to 30 days, with labels for each computer that joins</span></span>${CHEVRON}</a></li>` +
    `</ul>`
  )
}

/** The reusable code's own page (Cameron, 2026-12-10: "Progressive disclosure!"): the form, then Computers shows the code once. */
export const REUSABLE_PATH = '/computers?add=reusable'

export function reusableCodePage(v: { notice?: { text: string; error?: boolean } } = {}): Page {
  return page(
    200,
    'Reusable code · Languid',
    KIT_CSS +
      CSS +
      `<p class="k-crumb"><a href="/computers">Computers</a> /</p>` +
      `<div class="k-head"><div><h1>Reusable code</h1></div></div>` +
      notice(v.notice) +
      `<form method="post" action="/computers" class="k-form cm-reuse">${hidden('action', 'invite')}${hidden('reusable', '1')}` +
      `<label for="cm-uses">How many computers</label><input id="cm-uses" name="uses" type="number" min="1" max="100000" inputmode="numeric" placeholder="Any number" autofocus>` +
      `<label for="cm-ttl">Works for</label><select id="cm-ttl" name="ttl"><option value="1d">1 day</option><option value="7d" selected>7 days</option><option value="30d">30 days</option></select>` +
      `<label for="cm-labels">Labels</label><input id="cm-labels" name="labels" type="text" autocomplete="off" spellcheck="false" placeholder="env=prod role=db">` +
      `<p class="cm-acts"><button class="k-primary">Get a reusable code</button><a href="/computers">Cancel</a></p></form>`,
    { path: '/computers', app: true, settings: true },
  )
}

function tokensSection(tokens: JoinToken[], zone: string): string {
  if (!tokens.length) return ''
  const rows = tokens
    .map((t) => {
      const uses = t.usesLeft === undefined ? `${t.used} joined` : `${t.used} joined, ${t.usesLeft} left`
      const sub = [uses, `Ends ${shortWhen(t.expiresAt, zone)}`].join(' · ')
      return (
        `<li><div class="k-row"><span class="k-main"><span class="k-title">${esc(labelText(t.labels) || 'No labels')}</span><span class="k-sub">${esc(sub)}</span></span>` +
        `<form method="post" action="/computers">${hidden('action', 'revoke')}${hidden('id', t.id)}<button class="k-quiet" title="Computers can no longer join with this code. Ones that joined stay.">Revoke</button></form></div></li>`
      )
    })
    .join('')
  return section('Reusable join codes', `<ul class="k-list">${rows}</ul>`)
}

const REX_GUIDE = '/docs/computers#open-a-job-in-rex'

function rexStatus(c: ComputerRow): string {
  if (!c.online || !c.registered || c.legacy || c.name === SANDBOX_COMPUTER_NAME) return ''
  return c.rex === 'ready' ? 'Rex on' : c.rex === 'off' ? 'Rex off' : c.rex === 'missing' ? 'Rex not found' : ''
}

function rexRow(c: ComputerRow, viewer?: string): string {
  if (!c.registered || c.legacy || c.name === SANDBOX_COMPUTER_NAME || /cloud sandbox/i.test(c.os ?? '')) return ''
  const guide = `<a class="k-note" href="${REX_GUIDE}">Rex setup</a>`
  if (!c.rex && c.os && !/^(Darwin|Linux)\b/i.test(c.os)) return '<span>Mac and Linux only</span>'
  if (!c.online) return `<span>Check when online</span>${guide}`
  if (!c.rex) return `<span>Unavailable</span><a class="k-note" href="/docs/commands#update-languid">Update Languid</a>${guide}`
  if (c.rex === 'missing') {
    const linux = /^Linux\b/i.test(c.os ?? '')
    return `<span>Rex command not found</span><a class="k-note" href="https://www.superlogical.com/rex/docs/${linux ? 'linux/' : ''}installation">${linux ? 'Personal Linux server (<code>--user</code>)' : 'Install Rex'}</a>${guide}`
  }
  const on = c.rex === 'ready'
  const risk = on ? 'Turning Rex off leaves existing sessions open.' : 'Anyone with access to this Rex server can see live sessions and type in them. Each interactive command needs your approval.'
  return (
    tag(on ? 'On' : 'Off', on ? 'on' : 'off') +
    `<form method="post" action="/computers">${hidden('action', 'rex')}${hidden('name', c.name)}${hidden('viewer', viewer ?? '')}${hidden('enabled', on ? '0' : '1')}` +
    `<button aria-describedby="rex-risk">Turn ${on ? 'off' : 'on'} Rex</button></form>${guide}` +
    `<span class="k-note" id="rex-risk">${risk}</span>`
  )
}

export function computersPage(v: ComputersView): Page {
  const zone = v.zone ?? 'UTC'
  const none = v.computers.length === 0
  const list = `<ul class="k-list">${v.computers
    .map((c) => {
      const meta = lastSeen(c, zone)
      const sub = [rexStatus(c), osLabel(c.os), worksFor(c, v.names), labelText(c.labels)].filter(Boolean).join(' · ')
      return (
        `<li><a class="k-row" href="${href(c.name)}"><span class="k-av" aria-hidden="true">${osIcon(c.os)}</span><span class="k-main"><span class="k-title">${esc(c.name)}</span><span class="k-sub">${esc(sub)}</span></span>` +
        `${meta ? `<span class="k-meta">${esc(meta)}</span>` : ''}${stateTag(c)}${CHEVRON}</a></li>`
      )
    })
    .join('')}</ul>`
  const setup =
    riskLine() +
    (none
      ? `<ol class="k-steps"><li><span>Install Languid and run <code>languid login</code>. <a href="/docs/quickstart">Quick start</a></span></li><li><span>Run this, then pick the agents who may use the computer:</span></li></ol>` + cmd('languid computer setup')
      : cmd('languid computer setup') + `<p class="k-tip">Run this on a computer where you’ve run <code>languid login</code>.</p>`)
  const add =
    `<div class="cm-add${none ? ' cm-first' : ''}">` +
    (none ? `<div class="cm-lede"><b>No computers yet</b></div>` : '') +
    setup +
    `</div>` +
    (v.invite ? inviteBlock(v.invite, zone) : `<p class="cm-or">Other ways</p>${otherWays()}`)
  const c = v.cloud
  const cloud = !c
    ? ''
    : section(
        'Languid sandbox',
        c.active
          ? kv([
              ['Computer', `<span>languid-cloud</span><span class="k-note">${c.state === 'running' ? 'Running' : c.state === 'starting' ? 'Starting' : 'Asleep'}</span>`],
              ['This month', `<span>${(c.used ?? 0).toFixed(1)} of ${c.hours} hours</span>`],
              ['Plan', `<span>$${c.usd} a month</span><a class="k-note" href="/billing">Billing</a>`],
            ])
          : `<div class="k-next"><p><b>A computer in the cloud</b><span>Linux that wakes when your agents use it and sleeps after 5 idle minutes. ${c.hours} hours a month.</span></p><a class="k-btn" href="/settings/compute/languid">Get a Languid sandbox ·$${c.usd}/month</a></div>`,
      )
  return page(
    200,
    'Computers · Languid',
    KIT_CSS +
      CSS +
      `<div class="k-head"><div><h1>Computers</h1></div><div class="k-acts"><a class="cm-docs" href="/docs/computers">Docs</a></div></div>` +
      toast(v.notice) +
      // Setup first, then the list (Cameron, 2026-12-16: "The instructions should be on the top").
      section('Add a computer', add, `<a href="${REX_GUIDE}">Set up Rex</a>`) +
      (none ? '' : section('Your computers', list)) +
      tokensSection(v.tokens ?? [], zone) +
      cloud +
      `<script src="${DOCS_JS_HREF}" defer></script>`,
    { path: '/computers', app: true, settings: true },
  )
}

export function computerPage(v: ComputerView): Page {
  const c = v.computer
  const zone = v.zone ?? 'UTC'
  const names = v.names ?? {}
  const status = c.legacy ? 'Joined before runner tokens. Join it again.' : !c.registered ? 'Not joined' : c.online ? 'Online' : 'Offline'
  const rows: [string, string][] = [['Status', `<span>${esc(status)}</span>`]]
  if (!c.online && c.registered) rows.push(['Last seen', `<span>${c.lastSeenAt ? esc(shortWhen(c.lastSeenAt, zone)) : 'Not since Languid last restarted'}</span>`])
  if (c.os) rows.push(['System', `<span>${esc(osLabel(c.os))}</span><span class="k-note">${esc(c.os)}</span>`])
  const rex = rexRow(c, v.viewer)
  if (rex) rows.push(['Rex', rex])
  if (c.hostname && c.hostname !== c.name) rows.push(['Hostname', `<span>${esc(c.hostname)}</span>`])
  if (c.registeredAt) rows.push(['Joined', `<span>${esc(shortWhen(c.registeredAt, zone))}</span>`])
  if (c.labels && Object.keys(c.labels).length) rows.push(['Labels', `<span>${esc(labelText(c.labels))}</span>`])

  // How many agents it works for, and one switch for the current agent: never a box for every agent (2026-12-16). Each
  // agent picks its computers in its own Settings → Computers.
  const cur = v.current && v.agents.includes(v.current) ? v.current : v.agents[0]
  const on = !!cur && c.agents.includes(cur)
  const others = c.agents.filter((a) => a !== cur)
  const agents = cur
    ? `<ul class="k-list"><li><div class="k-row"><span class="k-main"><span class="k-title">${esc(names[cur] ?? cur)}</span>${others.length ? `<span class="k-sub">And ${others.length} other agent${others.length === 1 ? '' : 's'}</span>` : ''}</span>` +
      `<span class="k-do"><form method="post" action="/computers">${hidden('action', 'assign')}${hidden('name', c.name)}${hidden('back', 'computer')}${others.map((a) => hidden('agent', a)).join('')}${on ? '' : hidden('agent', cur)}` +
      `<button type="submit" class="k-sw" role="switch" aria-checked="${on}" aria-label="${esc(`${names[cur] ?? cur} works on ${c.name}`)}"><span class="lbl">${on ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form></span></div></li></ul>`
    : `<p class="k-empty">No agents yet.</p>`

  return page(
    200,
    `${c.name} · Computers · Languid`,
    KIT_CSS +
      CSS +
      `<p class="k-crumb"><a href="/computers">Computers</a> /</p>` +
      `<div class="k-head"><div><h1>${esc(c.name)}</h1><p>${esc([osLabel(c.os), worksFor(c, names)].filter(Boolean).join(' · '))} ${stateTag(c)}</p></div></div>` +
      toast(v.notice) +
      section('Details', kv(rows)) +
      section('Works for', agents) +
      `<div class="k-danger"><form method="post" action="/computers">${hidden('action', 'remove')}${hidden('name', c.name)}` +
      `<button class="k-quiet" title="Cuts off the runner; no agent can use this computer.">Disconnect ${esc(c.name)}</button></form></div>`,
    { path: '/computers', app: true, settings: true },
  )
}
