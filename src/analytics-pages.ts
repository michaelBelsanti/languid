// Product analytics pages: /admin/analytics (counts per event over time, split by a prop),
// /admin/analytics/funnel (conversion between once-per-owner events by signup week), both for the
// installation owner, and /what-we-collect, public, rendered from the registry.

import { ADMIN_CSS } from './admin.ts'
import type { EventType, FunnelCohort, Series } from './analytics/index.ts'
import type { Page } from './oauth.ts'
import { RUN_FAILURES, type TrafficReport } from './site-traffic.ts'
import { esc, toast, page } from './web.ts'

const STYLE =
  '<style>' +
  '.an-nav{display:flex;flex-wrap:wrap;gap:var(--s-3);margin:0 0 var(--s-5);font-size:var(--t-sm)}.an-nav b{font-weight:var(--w-medium)}' +
  '.an-pick{display:flex;flex-wrap:wrap;gap:var(--s-2);align-items:center;margin:0 0 var(--s-4)}.an-pick label{font-size:var(--t-sm);color:var(--muted)}' +
  '.an-pick select{height:var(--control);border-radius:var(--r-pill);padding:0 var(--s-3);font:inherit;font-size:var(--t-sm);background:var(--bg);color:var(--fg);border:1px solid var(--muted);width:auto;margin:0}' +
  '.an-pick button,.an-actions button{height:var(--control);padding:0 var(--s-4);font-size:var(--t-sm)}' +
  '.an-actions{display:flex;flex-wrap:wrap;gap:var(--s-2);margin:var(--s-5) 0}.an-actions form{margin:0}' +
  '.an-bar{display:block;height:4px;background:var(--fg);opacity:.55;border-radius:2px;margin-top:3px;min-width:1px}' +
  '.an-steps{display:flex;flex-wrap:wrap;gap:var(--s-2) var(--s-4);margin:0 0 var(--s-4)}.an-steps label{display:flex;gap:var(--s-1);align-items:center;font-size:var(--t-sm)}' +
  '.an-steps label{white-space:nowrap}.an-steps input{flex:none;width:auto;height:auto;padding:0;margin:0;accent-color:var(--fg)}' +
  '@media (max-width:700px){.owners.an-grid thead{display:table-header-group}.owners.an-grid tr{display:table-row}.owners.an-grid td{display:table-cell;padding:.5rem;border-bottom:1px solid var(--line)}.owners.an-grid tr{padding:0}}' +
  '.owners.an-grid td,.owners.an-grid th{white-space:nowrap}.owners .pct{color:var(--muted);font-size:var(--t-xs);margin-left:var(--s-1)}.owners th.val{text-transform:none;letter-spacing:0}.owners td.kind{white-space:nowrap}' +
  '.an-stats{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));border-top:var(--hairline) solid var(--fg);margin:0 0 var(--s-5)}' +
  '.an-stat{display:flex;flex-direction:column;gap:var(--s-1);padding:var(--s-3) var(--s-3) var(--s-3) 0;min-width:0}.an-stat+.an-stat{padding-left:var(--s-3);border-left:var(--hairline) solid var(--hair)}' +
  '.an-stat .label{font-size:var(--t-sm);color:var(--muted);white-space:nowrap}.an-stat .num{font-size:var(--d-sm,1.5rem);line-height:1.15;font-variant-numeric:tabular-nums;white-space:nowrap}.an-stat small{font-size:var(--t-xs);color:var(--muted);white-space:nowrap}' +
  '.an-two{display:grid;grid-template-columns:1fr 1fr;gap:var(--s-5);margin:0 0 var(--s-5)}.an-two h2{margin-top:0}' +
  '@media (max-width:700px){.an-stats{grid-template-columns:repeat(3,minmax(0,1fr))}.an-stat:nth-child(4){padding-left:0;border-left:0}.an-two{grid-template-columns:1fr}}' +
  '</style>'

const nav = (current: 'explorer' | 'funnel') =>
  `<p class="an-nav">${current === 'explorer' ? '<b>Events</b>' : '<a href="/admin/analytics">Events</a>'}` +
  `${current === 'funnel' ? '<b>Funnel</b>' : '<a href="/admin/analytics/funnel">Funnel</a>'}` +
  `<a href="/what-we-collect">What we collect</a><a href="/admin">Admin</a></p>`

const notice = toast
const num = (n: number) => `<span class="num">${n.toLocaleString('en-US')}</span>`
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–')

export interface ExplorerView {
  types: EventType[]
  type: string
  /** Props the chosen type can be split by. */
  splits: string[]
  split?: string
  days: number
  series: Series
  /** Events per type over the window, for the list. */
  totals: Record<string, number>
  updatedAt?: string
  notice?: { text: string; error?: boolean }
  /** The last 7 days' launch numbers (src/site-traffic.ts). */
  traffic?: TrafficReport
}

/** Today and the last 7 days at a glance, with the week's top pages and referrers. */
export function trafficPanel(t: TrafficReport): string {
  const today = t.days[t.days.length - 1]
  if (!today) return ''
  const stat = (label: string, now: string, week: string) => `<div class="an-stat"><span class="label">${label}</span><span class="num">${now}</span><small>${week} in 7 days</small></div>`
  const n = (x: number) => x.toLocaleString('en-US')
  const usd = (x: number) => `$${x.toFixed(2)}`
  const table = (title: string, head: string, rows: { k: string; v: number }[]) =>
    `<div><h2>${title}</h2><div class="owners-wrap"><table class="owners"><thead><tr><th>${head}</th><th>Views</th></tr></thead><tbody>` +
    (rows.length ? rows.map((r) => `<tr><td>${esc(r.k)}</td><td>${num(r.v)}</td></tr>`).join('') : '<tr><td class="muted">None yet</td><td></td></tr>') +
    `</tbody></table></div></div>`
  return (
    `<h2>Today (UTC)</h2><section class="an-stats" aria-label="Today and the last 7 days">` +
    stat('Views', n(today.views), n(t.totals.views)) +
    stat('Visitors', n(today.uniques), n(t.totals.uniques)) +
    stat('Sign-ups', n(today.signups), n(t.totals.signups)) +
    stat('Runs', n(today.runs), n(t.totals.runs)) +
    stat('Chats', n(today.chats), n(t.totals.chats)) +
    stat('Purchases', usd(today.purchasedUsd), usd(t.totals.purchasedUsd)) +
    `</section><h2>Failed runs</h2><div class="owners-wrap"><table class="owners an-grid"><thead><tr><th>Cause</th><th>Today</th><th>7 days</th></tr></thead><tbody>` +
    RUN_FAILURES.map((cause) => `<tr><td>${cause === 'account' ? 'Account settings or credit' : cause[0]!.toUpperCase() + cause.slice(1)}</td><td>${n(today.failures[cause])}</td><td>${n(t.totals.failures[cause])}</td></tr>`).join('') +
    `<tr><td>Total</td><td>${n(today.failedRuns)}</td><td>${n(t.totals.failedRuns)}</td></tr></tbody></table></div><div class="an-two">` +
    table('Top pages, 7 days', 'Page', t.paths.map((p) => ({ k: p.path, v: p.views }))) +
    table('Top referrers, 7 days', 'Site', t.referrers.map((p) => ({ k: p.domain, v: p.views }))) +
    `</div>`
  )
}

/** `/admin/analytics`: one event type's counts per day, split by a prop, and every type's total. */
export function adminAnalyticsPage(v: ExplorerView): Page {
  const option = (value: string, label: string, chosen: boolean) => `<option value="${esc(value)}"${chosen ? ' selected' : ''}>${esc(label)}</option>`
  const pick =
    `<form class="an-pick" method="get" action="/admin/analytics">` +
    `<label for="an-type">Event</label><select id="an-type" name="type">${v.types.map((t) => option(t.name, t.name, t.name === v.type)).join('')}</select>` +
    `<label for="an-split">Split by</label><select id="an-split" name="split">${option('', 'nothing', !v.split)}${v.splits.map((s) => option(s, s, s === v.split)).join('')}</select>` +
    `<label for="an-days">Days</label><select id="an-days" name="days">${[7, 30, 90].map((d) => option(String(d), String(d), d === v.days)).join('')}</select>` +
    `<button type="submit">Show</button></form>`
  const values = v.series.values.slice(0, 6)
  const rest = v.series.values.length > values.length
  const max = Math.max(1, ...v.series.rows.map((r) => r.total))
  const rows = [...v.series.rows].reverse()
  const table =
    `<div class="owners-wrap"><table class="owners an-grid"><thead><tr><th>Day (UTC)</th><th>Events</th><th>People</th>${values.map((x) => `<th class="val">${esc(x)}</th>`).join('')}${rest ? '<th>Others</th>' : ''}</tr></thead><tbody>` +
    rows
      .map((r) => {
        const others = rest ? Object.entries(r.split).filter(([k]) => !values.includes(k)).reduce((a, [, n]) => a + n, 0) : 0
        return `<tr><td class="num">${esc(r.day)}</td><td>${num(r.total)}<span class="an-bar" style="width:${Math.round((r.total / max) * 100)}%"></span></td><td>${num(r.unique)}</td>` +
          values.map((x) => `<td>${num(r.split[x] ?? 0)}</td>`).join('') + (rest ? `<td>${num(others)}</td>` : '') + '</tr>'
      })
      .join('') +
    `</tbody></table></div>`
  const list =
    `<h2>Every event, last ${v.days} days</h2><div class="owners-wrap"><table class="owners"><thead><tr><th>Event</th><th>Kind</th><th>Events</th></tr></thead><tbody>` +
    v.types.map((t) => `<tr><td><a href="/admin/analytics?type=${encodeURIComponent(t.name)}&amp;days=${v.days}">${esc(t.name)}</a><br><span class="muted">${esc(t.description)}</span></td><td class="kind">${t.class === 'usage' ? 'Usage (opt-in)' : 'Essential'}</td><td>${num(v.totals[t.name] ?? 0)}</td></tr>`).join('') +
    `</tbody></table></div>`
  const actions =
    `<div class="an-actions"><form method="post" action="/admin/analytics"><input type="hidden" name="action" value="update"><button type="submit">Count new events now</button></form>` +
    `<form method="post" action="/admin/analytics"><input type="hidden" name="action" value="rebuild"><button type="submit">Recount every kept day</button></form></div>`
  return page(
    200,
    'Analytics · Languid',
    ADMIN_CSS + STYLE + `<h1>Analytics</h1>` + nav('explorer') + notice(v.notice) +
      `<p class="muted">Daily counts from the ops space, updated hourly${v.updatedAt ? `; last at ${esc(v.updatedAt.replace('T', ' ').slice(0, 16))} UTC` : ''}. Usage events count only owners who share usage.</p>` +
      (v.traffic ? trafficPanel(v.traffic) : '') + pick + table + list + actions,
    { path: '/admin', app: true },
  )
}

export interface FunnelView {
  /** Once-per-owner types that can be steps, in registry order. */
  candidates: EventType[]
  steps: string[]
  cohorts: FunnelCohort[]
  total: number[]
}

/** `/admin/analytics/funnel`: how many owners reached each step, by the week they reached the first. */
export function adminFunnelPage(v: FunnelView): Page {
  const pick =
    `<form method="get" action="/admin/analytics/funnel"><div class="an-steps">` +
    v.candidates.map((t) => `<label><input type="checkbox" name="step" value="${esc(t.name)}"${v.steps.includes(t.name) ? ' checked' : ''}>${esc(t.name)}</label>`).join('') +
    `</div><p class="an-pick"><button type="submit">Show</button></p></form>`
  const cells = (reached: number[]) => reached.map((n, i) => `<td>${num(n)}${i ? `<span class="pct">${pct(n, reached[i - 1])}</span>` : ''}</td>`).join('')
  const head = v.steps.map((s) => `<th class="val">${esc(s)}</th>`).join('')
  const table = v.steps.length < 2
    ? '<p class="muted">Pick two steps or more.</p>'
    : `<div class="owners-wrap"><table class="owners an-grid"><thead><tr><th>Week of</th>${head}</tr></thead><tbody>` +
      `<tr><td><b>All weeks</b></td>${cells(v.total)}</tr>` +
      v.cohorts.map((c) => `<tr><td class="num">${esc(c.week)}</td>${cells(c.reached)}</tr>`).join('') +
      `</tbody></table></div>` +
      `<p class="muted">An owner counts at a step after reaching every step before it, in order. Percentages are of the step before. Weeks start on Monday, by when owners reached the first step.</p>`
  return page(200, 'Funnel · Languid', ADMIN_CSS + STYLE + `<h1>Funnel</h1>` + nav('funnel') + pick + table, { path: '/admin', app: true })
}

const SUBJECT: Record<EventType['subject'], string> = {
  did: 'Your account',
  pseudonym: 'A code only Languid can match to your account',
  none: 'Nobody: a count only',
}

const PROP: Record<string, string> = {
  enum: 'one of',
  int: 'a number',
  bool: 'yes or no',
  route: 'which page, as a pattern like /agents/:name',
  duration: 'how long it took',
  version: 'the version of Languid',
}

/** `/what-we-collect`: every event Languid may record about you, from the registry. Public. */
export function whatWeCollectPage(types: EventType[]): Page {
  const days = (n: number) => (n % 365 === 0 ? `${n / 365} year${n === 365 ? '' : 's'}` : `${n} days`)
  const props = (t: EventType) => {
    const entries = Object.entries(t.props)
    if (!entries.length) return 'Nothing else.'
    return entries.map(([k, p]) => `<code>${esc(k)}</code>: ${esc(PROP[p.type] ?? p.type)}${p.type === 'enum' ? ` ${p.values.map((x) => `<code>${esc(x)}</code>`).join(', ')}` : ''}`).join('<br>')
  }
  const section = (cls: EventType['class'], title: string, lede: string) => {
    const of = types.filter((t) => t.class === cls)
    if (!of.length) return ''
    return `<h2 id="${cls}">${title}</h2><p>${lede}</p><div class="owners-wrap"><table class="owners"><thead><tr><th>Event</th><th>About</th><th>Also saved</th><th>Kept</th></tr></thead><tbody>` +
      of.map((t) => `<tr><td><code>${esc(t.name)}</code><br><span class="muted">${esc(t.description)}</span>${t.once ? '<br><span class="muted">Once per account.</span>' : ''}</td><td>${esc(SUBJECT[t.subject])}</td><td>${props(t)}</td><td class="num">${days(t.retentionDays)}</td></tr>`).join('') +
      `</tbody></table></div>`
  }
  return page(
    200,
    'What we collect · Languid',
    ADMIN_CSS +
      `<h1>What we collect</h1>` +
      `<p>This is every event Languid saves about how people use it, generated from the same list the service checks before saving anything. No event can hold your messages, your agents' names or anything you typed: each detail is a number, yes or no, a page pattern, or a word from a fixed list.</p>` +
      `<p>Languid keeps these in a private space on its own server that only the people running Languid can read. Daily totals stay after the details are deleted, and they hold counts only.</p>` +
      section('essential', 'Always saved', 'How far people get when they start with Languid, so we can fix the steps where they get stuck, and counts with nobody attached: visits to the public pages, finished runs and purchases.') +
      `<h2 id="visits">Visits to the public pages</h2>` +
      `<p>When someone who isn't signed in opens a public page, like the home page or the docs, a small script on the page tells Languid the page's path (without anything after a <code>?</code>) and the name of the site that linked to it, like bsky.app. It sets no cookie, uses no outside analytics service, and doesn't keep your IP address or browser.</p>` +
      `<p>To count each visitor once a day, the service mixes your IP address and browser with a random value made for that day and keeps only a short code from the result. At the end of the day the random value and the codes are deleted, so a visit can't be linked to you or to another day. Only the day's totals stay.</p>` +
      section('usage', 'Only when you share usage', 'Saved only after you turn on <b>Share usage with Languid</b> in <a href="/profile#sharing">About you</a>. Turn it off there at any time and nothing more is saved.'),
    { path: '/what-we-collect' },
  )
}
