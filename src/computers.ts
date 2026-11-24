// The computers pages. `/computers` lists every computer the owner has (name, system, last seen, a tag
// only when one needs the owner), how to add one, and the cloud sandbox; `/computers/<name>` is one
// computer: details, the agents it works for, and Disconnect last. Built on the page kit (src/ui-kit.ts).

import { esc, page, riskNotice, type Page } from './web.ts'
import { CHEVRON, KIT_CSS, kv, notice, section, tag } from './ui-kit.ts'
import { shortWhen } from './activity-page.ts'

export interface ComputerRow {
  name: string
  /** Its runner is connected now. */
  online: boolean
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
  /** A fresh join code, right after the owner asked for one. */
  invite?: { code: string; expiresAt: string; url: string; agents: string[] }
  /** What the last action did, or why it failed. */
  notice?: Notice
  /** Cloud sandboxes: whether they're offered here, and whether this owner has one. */
  cloud?: { active: boolean; state: 'running' | 'starting' | 'asleep'; usd: number; hours: number; used?: number }
}

export interface ComputerView {
  computer: ComputerRow
  agents: string[]
  handles?: Record<string, string>
  names?: Record<string, string>
  zone?: string
  notice?: Notice
}

const CSS =
  '<style>' +
  '.k-row .k-tag{flex:none}.k-list label.k-row{cursor:pointer;margin:0}.k-row input[type=checkbox]{flex:none;margin:0}' +
  '.cm-save{margin:var(--s-3) 0 0}' +
  '.k-opt pre{margin:0;overflow-x:auto}.k-opt>p code{font-size:.92em}' +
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

/** Only what needs the owner: offline, never joined, or joined the old way. */
function stateTag(c: ComputerRow): string {
  if (c.legacy) return tag('Join again', 'bad')
  if (!c.registered) return tag('Not joined')
  return c.online ? '' : tag('Offline')
}

function lastSeen(c: ComputerRow, zone: string): string {
  if (c.online) return 'Online now'
  return c.lastSeenAt ? shortWhen(c.lastSeenAt, zone) : ''
}

const worksFor = (c: ComputerRow, names: Record<string, string> = {}) => (c.agents.length ? `For ${c.agents.map((a) => names[a] ?? a).join(', ')}` : 'For no agents')

export function computersPage(v: ComputersView): Page {
  const zone = v.zone ?? 'UTC'
  const list = v.computers.length
    ? `<ul class="k-list">${v.computers
        .map((c) => {
          const meta = lastSeen(c, zone)
          const sub = [osLabel(c.os), worksFor(c, v.names)].filter(Boolean).join(' · ')
          return (
            `<li><a class="k-row" href="${href(c.name)}"><span class="k-main"><span class="k-title">${esc(c.name)}</span><span class="k-sub">${esc(sub)}</span></span>` +
            `${meta ? `<span class="k-meta">${esc(meta)}</span>` : ''}${stateTag(c)}${CHEVRON}</a></li>`
          )
        })
        .join('')}</ul>`
    : `<p class="k-empty">No computers yet.</p>`
  const mins = v.invite ? Math.max(1, Math.round((Date.parse(v.invite.expiresAt) - Date.now()) / 60_000)) : 0
  const join = v.invite
    ? `<p>Run this on the new computer within ${mins} minutes. The code works once.</p>` +
      `<pre><code>bun run languid computer join ${esc(v.invite.url)} ${esc(v.invite.code)}</code></pre>` +
      `<p>Add <code>--name</code> to pick a name other than the hostname.</p>`
    : `<p>For a computer where you won’t sign in.</p><form method="post" action="/computers">${hidden('action', 'invite')}<button${v.computers.length ? ' class="small"' : ' class="k-primary"'}>Get a join code</button></form>`
  const add =
    riskNotice() +
    `<div class="k-opts">` +
    `<div class="k-opt"><h3>Signed in</h3><p>On a computer where you ran <code>languid login</code>:</p><pre><code>languid computer setup</code></pre></div>` +
    `<div class="k-opt"><h3>With a join code</h3>${join}</div>` +
    `</div>`
  const c = v.cloud
  const cloud = !c
    ? ''
    : section(
        'Cloud sandbox',
        c.active
          ? kv([
              ['Computer', `<span>languid-cloud</span><span class="k-note">${c.state === 'running' ? 'Running' : c.state === 'starting' ? 'Starting' : 'Asleep'}</span>`],
              ['This month', `<span>${(c.used ?? 0).toFixed(1)} of ${c.hours} hours</span>`],
              ['Plan', `<span>$${c.usd} a month</span><a class="k-note" href="/billing">Billing</a>`],
            ])
          : `<div class="k-next"><p><b>A computer in the cloud</b><span>Linux that wakes when your agents use it and sleeps after 5 idle minutes. ${c.hours} hours a month.</span></p><a class="k-btn" href="/billing">Get a cloud sandbox · $${c.usd}/month</a></div>`,
        `<a href="/docs/computers#a-cloud-sandbox">Docs</a>`,
      )
  return page(
    200,
    'Computers · Languid',
    KIT_CSS +
      CSS +
      `<div class="k-head"><div><h1>Computers</h1><p>Where your agents read files and run commands.</p></div><div class="k-acts"><a class="k-btn" href="/docs/computers">Docs</a></div></div>` +
      notice(v.notice) +
      section('Your computers', list) +
      section('Add a computer', add) +
      cloud,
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
  if (c.hostname && c.hostname !== c.name) rows.push(['Hostname', `<span>${esc(c.hostname)}</span>`])
  if (c.registeredAt) rows.push(['Joined', `<span>${esc(shortWhen(c.registeredAt, zone))}</span>`])

  const agents = v.agents.length
    ? `<form method="post" action="/computers">${hidden('action', 'assign')}${hidden('name', c.name)}${hidden('back', 'computer')}<ul class="k-list">` +
      v.agents
        .map(
          (a) =>
            `<li><label class="k-row"><input type="checkbox" name="agent" value="${esc(a)}"${c.agents.includes(a) ? ' checked' : ''}>` +
            `<span class="k-main"><span class="k-title">${esc(names[a] ?? a)}</span>${v.handles?.[a] ? `<span class="k-sub">${esc(v.handles[a])}</span>` : ''}</span></label></li>`,
        )
        .join('') +
      `</ul><p class="cm-save"><button class="small">Save</button></p></form><p class="k-tip">Checked agents may read files and run commands here.</p>`
    : `<p class="k-empty">No agents yet.</p>`

  return page(
    200,
    `${c.name} · Computers · Languid`,
    KIT_CSS +
      CSS +
      `<p class="k-crumb"><a href="/computers">Computers</a> /</p>` +
      `<div class="k-head"><div><h1>${esc(c.name)}</h1><p>${esc([osLabel(c.os), worksFor(c, names)].filter(Boolean).join(' · '))} ${stateTag(c)}</p></div></div>` +
      notice(v.notice) +
      section('Details', kv(rows)) +
      section('Works for', agents) +
      `<div class="k-danger"><form method="post" action="/computers">${hidden('action', 'remove')}${hidden('name', c.name)}` +
      `<button class="k-quiet" title="Cuts off the runner; no agent can use this computer.">Disconnect ${esc(c.name)}</button></form></div>`,
    { path: '/computers', app: true, settings: true },
  )
}
