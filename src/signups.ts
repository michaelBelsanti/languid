// `/admin/signups`: what the people who signed up in a window did next, for the installation owner.
// Which invite each came in on, how far they got (signed in, agent, first message), how much they
// used it (messages sent, Machines), and what went wrong for them (failed steps, failed replies, ops
// errors, feedback). Counts and times only: never a message's text, a Machine's goal or feedback's body.
//
// Built from what the host already keeps: state (owners, invites), the funnel and ops events in the
// ops space, shared feedback, and each agent's store (messages are counted, not read out).

import { ADMIN_CSS, eventRows } from './admin.ts'
import type { FunnelEvent, FunnelRow } from './funnel.ts'
import type { OpsEvent } from './ops.ts'
import { esc, page, type Page } from './web.ts'

/** One agent's activity, counted from its store. `loaded: false`: not counted (too many agents to open at once). */
export interface AgentActivity {
  name: string
  loaded: boolean
  /** Messages its owner sent (not Machine runs or task results). */
  messages: number
  threads: number
  firstMessageAt?: string
  lastMessageAt?: string
  /** Which client those messages came through: web, cli, discord, … */
  via: Record<string, number>
  /** Replies that ended in an error. */
  failedReplies: number
  /** Machines the service saved for it, and how many of those are switched on. */
  machines: number
  machinesOn: number
}

export interface SignupOwner {
  did: string
  handle: string
  createdAt: string
  lastSeenAt?: string
  /** The invite they used (owners.ts inviteRef), recorded from 2026-11-30. */
  invite?: string
  spentUsd: number
  budgetUsd?: number
  agents: AgentActivity[]
}

export interface SignupInvite {
  ref: string
  label?: string
  createdAt?: string
  expiresAt: string
  /** Sign-ups left on it. */
  left: number
  /** Sign-ups it began with, when recorded. */
  total?: number
  budgetUsd?: number
}

export interface SignupsView {
  /** The window's start, and the key of WINDOWS it came from (empty for a typed time). */
  since: string
  window: string
  owners: SignupOwner[]
  /** Funnel rows for those owners (src/funnel.ts funnelRows). */
  funnel: FunnelRow[]
  /** Failed sign-ups in the window. */
  failed: FunnelEvent[]
  invites: SignupInvite[]
  /** Ops errors and warnings about these owners or their agents, newest first. */
  events: OpsEvent[]
  /** Shared feedback from their agents in the window: who, when, which kind. Never the text. */
  feedback: { agent: string; kind: string; createdAt: string }[]
  /** Ops events or feedback couldn't be read. */
  partial?: string[]
}

export const WINDOWS: { key: string; label: string; hours: number }[] = [
  { key: '3h', label: '3 hours', hours: 3 },
  { key: '24h', label: '24 hours', hours: 24 },
  { key: '3d', label: '3 days', hours: 72 },
  { key: '7d', label: '7 days', hours: 168 },
  { key: '30d', label: '30 days', hours: 720 },
]

/** The window a request asks for: `?since=<ISO time>` or `?window=<key>`, else the last 24 hours. */
export function signupWindow(params: URLSearchParams, nowMs = Date.now()): { since: string; window: string } {
  const typed = params.get('since')
  if (typed && !Number.isNaN(Date.parse(typed))) return { since: new Date(Date.parse(typed)).toISOString(), window: '' }
  const w = WINDOWS.find((x) => x.key === params.get('window')) ?? WINDOWS[1]
  return { since: new Date(nowMs - w.hours * 3600_000).toISOString(), window: w.key }
}

/** Sum of an owner's agents' activity. */
export function ownerTotals(o: SignupOwner) {
  const a = o.agents
  const firsts = a.map((x) => x.firstMessageAt).filter(Boolean).sort() as string[]
  return {
    messages: a.reduce((n, x) => n + x.messages, 0),
    threads: a.reduce((n, x) => n + x.threads, 0),
    machines: a.reduce((n, x) => n + x.machines, 0),
    machinesOn: a.reduce((n, x) => n + x.machinesOn, 0),
    failedReplies: a.reduce((n, x) => n + x.failedReplies, 0),
    firstMessageAt: firsts[0],
    unloaded: a.some((x) => !x.loaded),
  }
}

/** The steps the summary counts, each with whether an owner reached it. */
export function signupSteps(owners: SignupOwner[], funnel: FunnelRow[]) {
  const rowOf = new Map(funnel.map((r) => [r.owner, r]))
  const reached = (test: (o: SignupOwner, r: FunnelRow | undefined) => boolean) => owners.filter((o) => test(o, rowOf.get(o.did))).length
  const t = (o: SignupOwner) => ownerTotals(o)
  return [
    { label: 'Signed up', n: owners.length },
    { label: 'Signed in', n: reached((_o, r) => !!r?.signedIn) },
    { label: 'Made an agent', n: reached((o, r) => o.agents.length > 0 || !!r?.firstAgent) },
    { label: 'Sent a message', n: reached((o, r) => t(o).messages > 0 || !!r?.firstChat) },
    { label: 'Sent 5+ messages', n: reached((o) => t(o).messages >= 5) },
    { label: 'Made a routine', n: reached((o) => t(o).machines > 0) },
    { label: 'Came back an hour later', n: reached((o) => !!o.lastSeenAt && Date.parse(o.lastSeenAt) - Date.parse(o.createdAt) > 3600_000) },
  ]
}

/** Where an owner stopped: the furthest step they reached. */
export function stoppedAt(o: SignupOwner, r: FunnelRow | undefined): string {
  const t = ownerTotals(o)
  if (t.machines) return 'Made a routine'
  if (t.messages >= 5) return 'Chatting'
  if (t.messages || r?.firstChat) return 'Sent a message'
  if (o.agents.length || r?.firstAgent) return r?.lastChatFailure ? 'Agent; first message failed' : 'Made an agent'
  if (r?.firstAgentFormOpened) return r.lastAgentFailure ? 'Agent form; making it failed' : 'Saw the agent form'
  if (r?.modelSetupConnected) return 'Connected a model'
  if (r?.modelSetupAttempted) return 'Tried to connect a model'
  if (r?.modelSetupOpened) return 'Saw model setup'
  if (r?.onboarded) return 'Onboarded'
  if (r?.onboardingOpened) return 'In onboarding'
  if (r?.signedIn) return 'Signed in'
  if (r?.signInStarted) return r.lastFailure ? 'Sign-in failed' : 'Started signing in'
  return 'Signed up'
}

const STYLE =
  '<style>' +
  '.su-windows{margin:.25rem 0 1rem}.su-windows a,.su-windows b{margin-right:.6rem}' +
  '.su-steps{list-style:none;padding:0;margin:1rem 0;display:grid;gap:.35rem;max-width:40rem}.su-steps li::before{content:none}' +
  '.su-steps li{display:grid;grid-template-columns:11rem 1fr 5.5rem;gap:.75rem;align-items:center;font-size:.92rem}' +
  '.su-bar{height:.6rem;border-radius:var(--r-pill,999px);background:var(--line);overflow:hidden}.su-bar span{display:block;height:100%;background:var(--green)}' +
  '.su-n{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}' +
  '.su-flag{color:var(--red)}.su-dim{color:var(--muted)}' +
  '.owners.su td{white-space:nowrap}' +
  // On a phone the tables keep their columns and scroll sideways: stacked cells lose which column is which.
  '@media (max-width:700px){.su-steps li{grid-template-columns:8rem 1fr 4.5rem}.owners.su thead{display:table-header-group}.owners.su tr{display:table-row;padding:0}.owners.su td{display:table-cell;padding:.45rem .5rem;border-bottom:1px solid var(--line)}}' +
  '</style>'

const short = (at: string) => `<span class="num">${esc(at.replace('T', ' ').slice(5, 16))}</span>`
const dot = '<span class="muted">·</span>'
const money = (n: number) => `$${n.toFixed(2)}`

/** How long after sign-up, as +12m, +3h or +2d. */
export function after(start: string, at: string | undefined): string {
  if (!at) return ''
  const m = Math.max(0, Math.round((Date.parse(at) - Date.parse(start)) / 60_000))
  return m < 60 ? `+${m}m` : m < 48 * 60 ? `+${Math.round(m / 60)}h` : `+${Math.round(m / 1440)}d`
}

const stepCell = (start: string, at: string | undefined) =>
  !at || at === 'before' ? (at ? '✓' : dot) : `${esc(after(start, at))}`

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Failed replies, ops errors and feedback, in one cell; a dot when there were none. */
const trouble = (failedReplies: number, errors: number, feedback: number) => {
  const bad = [failedReplies && plural(failedReplies, 'failed reply', 'failed replies'), errors && plural(errors, 'error')].filter(Boolean)
  const parts = [...bad.map((x) => `<span class="su-flag">${x}</span>`), ...(feedback ? [`<a href="/admin/feedback">${plural(feedback, 'feedback', 'feedback')}</a>`] : [])]
  return parts.length ? parts.join('<br>') : dot
}

const count = (n: number, flag = false) => (n ? `<span class="num${flag ? ' su-flag' : ''}">${n}</span>` : dot)

export function adminSignupsPage(v: SignupsView): Page {
  const rowOf = new Map(v.funnel.map((r) => [r.owner, r]))
  const windows =
    `<p class="su-windows"><span class="muted">Signed up in the last</span> ` +
    WINDOWS.map((w) => (w.key === v.window ? `<b>${esc(w.label)}</b>` : `<a href="/admin/signups?window=${w.key}">${esc(w.label)}</a>`)).join('') +
    (v.window ? '' : `<b>since ${short(v.since)} UTC</b>`) +
    '</p>'
  const steps = signupSteps(v.owners, v.funnel)
  const top = Math.max(1, steps[0].n)
  const bars = `<ol class="su-steps">${steps
    .map((s) => `<li><span>${esc(s.label)}</span><span class="su-bar" aria-hidden="true"><span style="width:${Math.round((100 * s.n) / top)}%"></span></span><span class="su-n">${s.n}${steps[0].n ? ` <span class="muted">${Math.round((100 * s.n) / top)}%</span>` : ''}</span></li>`)
    .join('')}</ol>`

  const errorsOf = (o: SignupOwner) => {
    const subjects = new Set([o.did, ...o.agents.map((a) => a.name)])
    return v.events.filter((e) => e.level === 'error' && e.subject && subjects.has(e.subject)).reduce((n, e) => n + (e.count ?? 1), 0)
  }
  const feedbackOf = (o: SignupOwner) => v.feedback.filter((f) => o.agents.some((a) => a.name === f.agent)).length
  const failuresOf = (r: FunnelRow | undefined) =>
    [r?.lastFailure && 'sign-in', r?.lastAgentFailure && 'agent', r?.lastChatFailure && 'first message'].filter(Boolean) as string[]

  const ownerRows = v.owners
    .map((o) => {
      const r = rowOf.get(o.did)
      const t = ownerTotals(o)
      const failed = failuresOf(r)
      const via = Object.entries(o.agents.reduce<Record<string, number>>((acc, a) => {
        for (const [k, n] of Object.entries(a.via)) acc[k] = (acc[k] ?? 0) + n
        return acc
      }, {})).map(([k, n]) => `${esc(k)} ${n}`).join(', ')
      return (
        `<tr><td class="handle"><a href="/admin/owners/${encodeURIComponent(o.handle)}">${esc(o.handle)}</a></td>` +
        `<td>${short(o.createdAt)}</td>` +
        `<td>${o.invite ? `<code>${esc(o.invite.slice(0, 6))}</code>` : dot}</td>` +
        `<td>${stepCell(o.createdAt, r?.signedIn)}</td>` +
        `<td>${stepCell(o.createdAt, r?.firstAgent)}${o.agents.length ? ` <span class="muted">${o.agents.map((a) => esc(a.name)).join(', ')}</span>` : ''}</td>` +
        `<td>${stepCell(o.createdAt, t.firstMessageAt ?? r?.firstChat)}</td>` +
        `<td>${t.unloaded && !t.messages ? '<span class="muted small">not counted</span>' : count(t.messages)}${t.threads > 1 ? ` <span class="muted small">in ${t.threads} chats</span>` : ''}${via ? `<br><span class="muted small">${via}</span>` : ''}</td>` +
        `<td>${count(t.machines)}${t.machines ? ` <span class="muted small">${t.machinesOn} on</span>` : ''}</td>` +
        `<td>${esc(stoppedAt(o, r))}${failed.length ? `<br><span class="su-flag small">failed: ${esc(failed.join(', '))}</span>` : ''}</td>` +
        `<td>${trouble(t.failedReplies, errorsOf(o), feedbackOf(o))}</td>` +
        `<td>${o.lastSeenAt ? short(o.lastSeenAt) : dot}</td>` +
        `<td class="num">${money(o.spentUsd)}</td></tr>`
      )
    })
    .join('')
  const owners = v.owners.length
    ? `<div class="owners-wrap"><table class="owners su"><thead><tr><th>Owner</th><th>Signed up (UTC)</th><th>Invite</th><th>Signed in</th><th>Agent</th><th>First message</th><th>Messages</th><th>Routines</th><th>Got to</th><th>Trouble</th><th>Last seen</th><th>Spent</th></tr></thead><tbody>${ownerRows}</tbody></table></div>` +
      `<p class="muted small">Step times are after sign-up. Messages are the ones they sent, not routine runs; nothing they wrote is shown here.</p>`
    : `<p class="muted">Nobody signed up in this window.</p>`

  const failed = v.failed.length
    ? `<h2>Failed sign-ups</h2><div class="owners-wrap"><table class="owners su"><thead><tr><th>When (UTC)</th><th>Handle asked for</th><th>Invite</th><th>Why</th></tr></thead><tbody>` +
      v.failed.map((e) => `<tr><td>${short(e.createdAt)}</td><td class="handle">${esc(e.handle ?? '')}</td><td><code>${esc(e.owner.replace(/^invite:/, '').slice(0, 6))}</code></td><td class="muted">${esc(e.detail ?? '')}</td></tr>`).join('') +
      `</tbody></table></div>`
    : ''

  const usedBy = (ref: string) => v.owners.filter((o) => o.invite === ref).length
  const untracked = v.owners.filter((o) => !o.invite).length
  const invites =
    `<h2>Invites</h2>` +
    (v.invites.length
      ? `<div class="owners-wrap"><table class="owners su"><thead><tr><th>Invite</th><th>Made</th><th>Expires</th><th>Signed up here</th><th>Left</th><th>Budget</th></tr></thead><tbody>` +
        v.invites
          .map(
            (i) =>
              `<tr><td><code>${esc(i.ref.slice(0, 6))}</code>${i.label ? ` ${esc(i.label)}` : ''}</td><td>${i.createdAt ? short(i.createdAt) : dot}</td><td>${short(i.expiresAt)}</td>` +
              `<td class="num">${usedBy(i.ref) || dot}${i.total ? ` <span class="muted">of ${i.total}</span>` : ''}</td><td class="num">${i.left}</td><td class="num">${i.budgetUsd === undefined ? 'unlimited' : money(i.budgetUsd)}</td></tr>`,
          )
          .join('') +
        `</tbody></table></div>`
      : `<p class="muted">No open invites.</p>`) +
    (untracked ? `<p class="muted small">${untracked} sign-up${untracked === 1 ? '' : 's'} here came before invites were recorded on accounts (Nov 30), so their invite isn't known. A one-use invite is gone once used.</p>` : '')

  const events = v.events.length ? `<h2>Errors and warnings</h2>${eventRows(v.events.slice(0, 100))}` : `<h2>Errors and warnings</h2><p class="muted">None about these owners or their agents.</p>`
  const feedback = v.feedback.length
    ? `<h2>Feedback</h2><p>${v.feedback.length} from ${new Set(v.feedback.map((f) => f.agent)).size} agent(s): ${v.feedback.map((f) => `${short(f.createdAt)} ${esc(f.agent)} <span class="muted">${esc(f.kind)}</span>`).join(', ')}. <a href="/admin/feedback">Read it</a></p>`
    : ''
  const partial = v.partial?.length ? `<p class="notice error" role="alert">Couldn't read ${esc(v.partial.join(' or '))} just now; those columns may be short.</p>` : ''

  return page(
    200,
    'Sign-ups · Languid',
    ADMIN_CSS +
      STYLE +
      `<h1>Sign-ups</h1>` +
      `<p><a href="/admin">Admin</a> · <a href="/admin/logs">Logs</a> · <a href="/admin/feedback">Feedback</a> · <a href="/admin/analytics/funnel">Funnel by week</a></p>` +
      windows +
      partial +
      bars +
      owners +
      failed +
      invites +
      events +
      feedback,
    { path: '/admin', app: true },
  )
}
