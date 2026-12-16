// `/usage`: what spent an owner's credit, when, and why. Credit left, spend per day, what ran with
// nobody chatting, and where it went: by source (chats, tasks, Machines, schedules, Languid's own
// background work), by Machine, agent and model, the costliest runs, and the latest calls. Plain
// HTML, no script; the chart is a row of bars.

import { esc, page, type Page } from './web.ts'
import { agentFilter, FIND_CSS } from './ui-kit.ts'
import { CHANNELS, UNATTENDED, type TopRun, type UsageCall, type UsageSource, type UsageSummary, type UsageTotals } from './usage.ts'

/** Days: 1 is today (UTC). */
export const USAGE_RANGES = [1, 7, 30, 90] as const
const rangeName = (d: number) => (d === 1 ? 'Today' : `${d} days`)
const rangeSpan = (d: number) => (d === 1 ? 'today' : `last ${d} days`)

/** What each source is called on the page. */
export const SOURCE_LABELS: Record<UsageSource, string> = {
  before: 'Before Nov 27 (no reason kept)',
  chat: 'Chats',
  discord: 'Discord messages',
  telegram: 'Telegram messages',
  task: 'Tasks',
  machine: 'Routines',
  schedule: 'Old schedules',
  pi: 'Command line',
  compaction: 'Chat summaries',
  idle: 'Summaries of quiet chats',
  title: 'Chat titles',
  backfill: 'Titles for earlier chats',
  home: 'Ideas on Home',
  auto: 'Auto’s checks',
  voice: 'Voice messages',
  search: 'Web search',
  api: 'Apps',
  eval: 'Eval checks',
  other: 'Older requests, reason unknown',
}

/** What each source is and when it happens: the tooltip on its row. */
export const SOURCE_HELP: Record<UsageSource, string> = {
  before: 'Languid started keeping a reason for each request on Nov 27, 2026 at 00:21 UTC. These earlier requests weren’t part of a chat, task, routine run or old schedule in your agents’ history, so their reason is unknown: for example pi on your computer, chat titles and summaries.',
  chat: 'Your agent answering messages you send in Languid, pi or an app.',
  discord: 'Your agent answering messages in Discord, from you or anyone who can message them there.',
  telegram: 'Your agent answering messages in Telegram, from you or anyone who can message them there.',
  task: 'Work your agent handed to a helper while answering you.',
  machine: 'Routines running on their own, with nobody chatting.',
  schedule: 'Schedules from before routines, which ran with nobody chatting.',
  pi: 'pi on your computer, using your agent’s model.',
  compaction: 'Summaries of long chats, written when a chat gets too long for the model to read at once.',
  idle: 'Summaries Languid writes of long chats that have gone quiet, so the next message is quicker and cheaper. Turn them off in Settings.',
  title: 'A short name for each new chat, written from its first message. Turn titles off in Settings.',
  backfill: 'Names for older chats that had none, written once per agent. Turn titles off in Settings.',
  home: 'The three ideas on Home for what to ask next, written once a day per agent when you open Home. Turn them off in Settings.',
  auto: 'The quick check before an action runs when your agent is on Auto.',
  voice: 'Turning your voice messages into text.',
  search: 'Web searches made outside a chat.',
  api: 'Apps using Languid’s models through your account.',
  eval: 'Checking your agent against their evals.',
  other: 'Requests Languid couldn’t give a reason. This should stay empty; if it isn’t, send feedback.',
}

/** Where the switches for Languid's own background work are. */
export const BACKGROUND_SETTINGS = '/settings/models#background'

export interface UsageView {
  range: number
  summary: UsageSummary
  /** Credit left and the budget, for owners with one; undefined means no limit. */
  credit?: { left: number; budget: number }
  /** Agent name → what the page calls it. */
  agentNames: Record<string, string>
  /** Agent name → its handle, for the Agent column. */
  agentHandles?: Record<string, string>
  /** The agent filter (`?agent=`): the text and the agents it picked out. */
  filter?: { text: string; agents: string[] }
  /** Languid's markup on its own keys, as a percentage. */
  markupPct: number
  /** `agent/rkey` → the Machine's name, for Machines whose agent is loaded. */
  machineNames?: Record<string, string>
  /** The owner's time zone, for run times. */
  zone?: string
  /** The cloud sandbox, when the owner has one, and whether it keeps files on a volume (included with it). */
  sandbox?: { active: boolean; usd: number; hours: number; included: number; volume?: boolean }
  /** Agent name → its daily credit cap and what it spent today (src/spend-caps.ts), for agents with a cap. */
  caps?: Record<string, { dailyUsd: number; todayUsd: number; paused?: boolean }>
}

const CSS =
  '<style>' +
  '.usage{max-width:52rem}' +
  '.usage .head{display:flex;align-items:flex-end;justify-content:space-between;gap:var(--s-4);flex-wrap:wrap}' +
  '.usage .head h1{margin-bottom:0}' +
  FIND_CSS +
  '.usage .k-find{margin:var(--s-4) 0 0}' +
  '.usage .range{display:inline-flex;gap:2px;padding:2px;border:var(--hairline) solid var(--hair);border-radius:var(--r-pill);margin-bottom:.35rem}' +
  '.usage .range a{padding:0 var(--s-3);height:var(--control-sm);display:inline-flex;align-items:center;border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--muted);text-decoration:none}' +
  '.usage .range a:hover{color:var(--fg);background:var(--tint)}.usage .range a[aria-current]{background:var(--fg);color:var(--bg)}' +
  '.usage .stats{display:grid;grid-template-columns:repeat(4,1fr);margin:var(--s-6) 0 0;border-top:var(--hairline) solid var(--fg)}' +
  '.usage .stat{padding:var(--s-4) var(--s-4) var(--s-4) 0;display:flex;flex-direction:column;gap:var(--s-1);min-width:0}' +
  '.usage .stat+.stat{padding-left:var(--s-4);border-left:var(--hairline) solid var(--hair)}' +
  '.usage .stat .label{white-space:nowrap}' +
  '.usage .stat .num{font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-size:var(--d-md);line-height:1.15;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
  '.usage .stat small{font-size:var(--t-xs);color:var(--muted)}.usage .stat small a{color:var(--fg)}' +
  '.app-body>main .usage h2{margin:var(--s-7) 0 var(--s-3);padding-top:var(--s-3);border-top:var(--hairline) solid var(--fg);font-size:var(--d-sm);line-height:1.3;letter-spacing:0;text-transform:none;color:var(--fg);display:flex;align-items:baseline;justify-content:space-between;gap:var(--s-3)}' +
  '.app-body>main .usage h2 span{font-family:"Libre Franklin",system-ui,sans-serif;font-size:var(--t-xs);color:var(--muted)}' +
  // The chart: a bar a day, the tallest day's value marked on a hairline at the top.
  '.usage .chart{position:relative;height:11rem;margin-top:var(--s-5)}' +
  '.usage .chart .max{position:absolute;left:0;right:0;top:0;border-top:var(--hairline) dashed var(--line);font-size:var(--t-xs);color:var(--muted)}' +
  // The value sits at the left, above the line: bars never cross the line, and the range caption is on the right.
  '.usage .chart .max span{position:absolute;left:0;bottom:var(--s-1);line-height:1;font-variant-numeric:tabular-nums}' +
  '.usage .bars{position:absolute;inset:0;display:flex;align-items:flex-end;gap:2px;border-bottom:var(--hairline) solid var(--fg)}' +
  '.usage .bars .d{flex:1;height:100%;display:flex;align-items:flex-end;min-width:0}' +
  '.usage .bars .d i{display:block;width:100%;background:var(--fg);border-radius:2px 2px 0 0;min-height:0}' +
  '.usage .bars .d.none i{height:1px!important;background:var(--line)}' +
  '.usage .bars .d:hover i{background:var(--muted)}' +
  '.usage .axis{display:flex;justify-content:space-between;margin-top:var(--s-2);font-size:var(--t-xs);color:var(--muted);font-variant-numeric:tabular-nums}' +
  // Breakdowns and the latest calls.
  '.usage table{width:100%;border-collapse:collapse;font-size:var(--t-sm)}' +
  '.usage th{text-align:left;font-size:var(--t-xs);font-weight:var(--w-medium);color:var(--muted);padding:0 var(--s-3) var(--s-2) 0;white-space:nowrap}' +
  '.usage td{padding:var(--s-3) var(--s-3) var(--s-3) 0;border-top:var(--hairline) solid var(--hair);vertical-align:middle}' +
  '.usage :is(td,th).n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.usage :is(td,th):last-child{padding-right:0}' +
  '.usage td.name{width:40%;min-width:9rem}' +
  '.usage td.name b{display:block;font-weight:var(--w-regular);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:20rem}' +
  '.usage .share{display:block;height:3px;margin-top:6px;background:var(--hair);border-radius:2px;overflow:hidden}.usage .share i{display:block;height:100%;background:var(--fg)}' +
  '.usage .agent{font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;white-space:nowrap}' +
  '.usage .muted{color:var(--muted)}.usage .when{white-space:nowrap;color:var(--muted)}' +
  '.usage .model{color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:14rem}' +
  '.usage .tag{margin-left:var(--s-2)}' +
  '.usage .alone{margin:var(--s-5) 0 0;padding:var(--s-3) var(--s-4);border:var(--hairline) solid var(--hair);border-radius:var(--r-block);font-size:var(--t-sm);line-height:1.5}' +
  '.usage .alone b{font-weight:var(--w-medium)}.usage .alone p{margin:0}.usage .alone p+p{margin-top:var(--s-2)}.usage .alone a{color:var(--fg)}' +
  '.usage .note{margin:var(--s-3) 0 0;font-size:var(--t-xs);color:var(--muted)}.usage .note a{color:var(--fg)}' +
  '.usage td.name small{display:block;color:var(--muted);font-size:var(--t-xs)}' +
  '.usage tr.sub td.name b{padding-left:var(--s-4);color:var(--muted)}' +
  '.usage h3{margin:var(--s-5) 0 var(--s-2);font-size:var(--t-sm);font-weight:var(--w-medium);color:var(--muted)}' +
  '.usage td a{color:var(--fg)}' +
  '.usage .empty{padding:var(--s-6) 0;color:var(--muted);border-top:var(--hairline) solid var(--hair)}' +
  '.usage .foot{margin-top:var(--s-6);font-size:var(--t-xs);color:var(--muted)}' +
  '@media (max-width:40rem){.usage .stats{grid-template-columns:1fr 1fr}.usage .stat:nth-child(3){padding-left:0;border-left:0}.usage .stat:nth-child(n+3){border-top:var(--hairline) solid var(--hair)}' +
  '.usage .hide-sm{display:none}.usage .model{max-width:8rem}' +
  // A long model or reason name truncates instead of widening the table past the screen.
  '.usage td.name{width:100%;max-width:0;min-width:0}}' +
  '</style>'

/** Dollars: cents when it's at least a cent, otherwise enough digits to show it isn't nothing. */
export function usd(n: number): string {
  if (n === 0) return '$0'
  if (Math.abs(n) < 0.0001) return 'under $0.0001'
  if (Math.abs(n) < 0.01) return `$${n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}`
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** Token counts the way people say them: 950, 12.4k, 3.1M. */
export function tokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0).replace(/\.0$/, '')}M`
}

/** The model's own name, without its provider: `deepseek-v4-flash` for `openrouter/deepseek/deepseek-v4-flash`. */
const shortModel = (m: string) => m.split('/').pop() || m

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayLabel = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`

/** How long ago `at` was, briefly. */
export function ago(at: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(at)) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`
  const d = Math.floor(s / 86_400)
  return d === 1 ? 'yesterday' : d < 7 ? `${d} days ago` : dayLabel(at.slice(0, 10))
}

/** What a day's bar measures: what they paid Languid if anything was paid, otherwise tokens. */
function measure(total: UsageTotals): { of: (t: UsageTotals) => number; show: (n: number) => string; label: string } {
  if (total.charged > 0) return { of: (t) => t.charged, show: usd, label: 'Spent per day' }
  return { of: (t) => t.input + t.output, show: tokens, label: 'Tokens per day' }
}

function chart(v: UsageView): string {
  const m = measure(v.summary.total)
  const values = v.summary.days.map((d) => m.of(d.totals))
  const max = Math.max(...values, 0)
  const bars = v.summary.days
    .map((d, i) => {
      const value = values[i]
      const title = `${dayLabel(d.day)}: ${m.show(value)}${d.totals.calls ? `, ${d.totals.calls} request${d.totals.calls === 1 ? '' : 's'}` : ''}`
      return value > 0
        ? `<span class="d" title="${esc(title)}"><i style="height:${Math.max(1.5, (value / max) * 100).toFixed(2)}%"></i></span>`
        : `<span class="d none" title="${esc(title)}"><i></i></span>`
    })
    .join('')
  const first = v.summary.days[0].day
  const mid = v.summary.days[Math.floor(v.summary.days.length / 2)].day
  return (
    `<h2>${m.label}<span>${v.range} days</span></h2>` +
    `<div class="chart" role="img" aria-label="${esc(`${m.label}, last ${v.range} days, highest ${m.show(max)}`)}">` +
    (max > 0 ? `<div class="max"><span>${esc(m.show(max))}</span></div>` : '') +
    `<div class="bars">${bars}</div></div>` +
    `<div class="axis"><span>${dayLabel(first)}</span><span>${dayLabel(mid)}</span><span>Today</span></div>`
  )
}

type Row = { name: string; label: string; cls: string; totals: UsageTotals; hint?: string; sub?: boolean; title?: string; href?: string }

function breakdown(title: string, rows: Row[], total: UsageTotals, aside = '', head = ''): string {
  if (!rows.length) return ''
  const paid = total.charged > 0
  const share = (t: UsageTotals) => (paid ? (total.charged ? t.charged / total.charged : 0) : total.input + total.output ? (t.input + t.output) / (total.input + total.output) : 0)
  return (
    `<h2>${esc(title)}${aside ? `<span>${esc(aside)}</span>` : ''}</h2><table><thead><tr><th>${esc(head)}</th><th class="n">Requests</th><th class="n hide-sm">In</th><th class="n hide-sm">Out</th><th class="n hide-sm">Reused</th><th class="n">${paid ? 'Spent' : 'Provider price'}</th></tr></thead><tbody>` +
    rows
      .map(
        (r) =>
          `<tr${r.sub ? ' class="sub"' : ''}><td class="name"><b class="${r.cls}" title="${esc(r.title ?? r.name)}">${r.href ? `<a href="${esc(r.href)}">${esc(r.label)}</a>` : esc(r.label)}</b>${r.hint ? `<small>${esc(r.hint)}</small>` : ''}${r.sub ? '' : `<span class="share"><i style="width:${(share(r.totals) * 100).toFixed(1)}%"></i></span>`}</td>` +
          `<td class="n">${r.totals.calls.toLocaleString('en-US')}</td>` +
          `<td class="n hide-sm">${tokens(r.totals.input)}</td>` +
          `<td class="n hide-sm">${tokens(r.totals.output)}</td>` +
          `<td class="n hide-sm">${tokens(r.totals.cached)}</td>` +
          `<td class="n">${spentText(r.totals, paid)}</td></tr>`,
      )
      .join('') +
    '</tbody></table>'
  )
}

/** An agent's cap under its name: today's spend of the cap, and paused once it's reached. */
const capHint = (c: { dailyUsd: number; todayUsd: number; paused?: boolean }) => `${usd(c.todayUsd)} of ${usd(c.dailyUsd)} cap today${c.paused ? ' · paused until 00:00 UTC' : ''}`

/** A row's money: what they paid, "Your key" when it ran on theirs, or the cost when nothing was paid at all. */
const spentText = (t: UsageTotals, paid: boolean) => (paid && !t.charged && t.cost ? '<span class="muted">Your key</span>' : usd(paid ? t.charged : t.cost))

/** Why it spent: each source, its Machines under Machines. */
function bySource(v: UsageView): string {
  const s = v.summary
  const rows: Row[] = []
  for (const src of s.bySource) {
    const hint = UNATTENDED.has(src.name) ? 'Nobody chatting' : CHANNELS.has(src.name) ? 'You or others' : undefined
    rows.push({ name: src.name, label: SOURCE_LABELS[src.name] ?? src.name, cls: '', totals: src.totals, title: SOURCE_HELP[src.name], ...(hint ? { hint } : {}) })
    if (src.name === 'machine') {
      for (const m of s.byMachine) rows.push({ name: `${m.agent}/${m.machine}`, label: machineLabel(v, m.agent, m.machine), cls: '', totals: m.totals, sub: true })
    }
  }
  return breakdown('What spent it', rows, s.total) + `<p class="note">Turn off summaries of quiet chats, chat titles and ideas on Home in <a href="${BACKGROUND_SETTINGS}">Settings</a>.</p>`
}

const machineLabel = (v: UsageView, agent: string, rkey: string) => `${v.machineNames?.[`${agent}/${rkey}`] ?? 'Routine'} · ${v.agentNames[agent] ?? agent}`

/** How much a source did: runs (when known), requests, tokens, and money when any was spent. */
function activity(v: UsageView, name: UsageSource, t: UsageTotals): string {
  const runs = v.summary.runsKnown && (name === 'machine' || name === 'schedule' || CHANNELS.has(name)) ? v.summary.runCounts[name] ?? 0 : undefined
  const money = t.charged > 0 ? usd(t.charged) : t.cost > 0 ? `${usd(t.cost)} at the provider` : undefined
  return [
    ...(runs !== undefined ? [`${runs.toLocaleString('en-US')} run${runs === 1 ? '' : 's'}`] : []),
    `${t.calls.toLocaleString('en-US')} request${t.calls === 1 ? '' : 's'}`,
    `${tokens(t.input + t.output)} tokens`,
    ...(money ? [money] : []),
  ].join(', ')
}

/**
 * The line people look for first: what ran while nobody was chatting, counted by what it did (runs,
 * requests, tokens) so work on their own key shows too. When nothing did, there's no box: the table
 * under it already shows every reason with its numbers.
 */
function alone(v: UsageView): string {
  const s = v.summary
  const by = (names: ReadonlySet<UsageSource>) => s.bySource.filter((x) => names.has(x.name) && x.totals.calls)
  const lines: string[] = []
  const unattended = by(UNATTENDED)
  const runsAlone = (s.runCounts.machine ?? 0) + (s.runCounts.schedule ?? 0)
  if (unattended.length) {
    lines.push(`<b>With nobody chatting</b> ${esc(rangeSpan(v.range))}: ${unattended.map((x) => `${esc(SOURCE_LABELS[x.name])}: ${esc(activity(v, x.name, x.totals))}`).join('; ')}.`)
  } else if (s.runsKnown && runsAlone) {
    lines.push(`<b>With nobody chatting</b> ${esc(rangeSpan(v.range))}: ${runsAlone.toLocaleString('en-US')} routine run${runsAlone === 1 ? '' : 's'} and old schedules, which used no model.`)
  }
  const channels = by(CHANNELS)
  if (channels.length) lines.push(`<b>Started from outside Languid</b>, by you or anyone who can message your agents: ${channels.map((x) => `${esc(SOURCE_LABELS[x.name])}: ${esc(activity(v, x.name, x.totals))}`).join('; ')}.`)
  return lines.length ? `<div class="alone">${lines.map((l) => `<p>${l}</p>`).join('')}</div>` : ''
}

/** A day in the owner's zone, as a key and a label. */
function zoneDay(iso: string, zone: string): { key: string; label: string } {
  const d = new Date(iso)
  try {
    return { key: new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(d), label: d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: zone }) }
  } catch {
    return { key: iso.slice(0, 10), label: dayLabel(iso.slice(0, 10)) }
  }
}

function clock(iso: string, zone: string): string {
  try {
    return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone })
  } catch {
    return iso.slice(11, 16)
  }
}

const VIA: Record<string, string> = { discord: 'Discord', telegram: 'Telegram', mcp: 'MCP', cli: 'Command line', api: 'App', app: 'App', memory: 'Memory correction' }

/** Runs come from these sources; a run is one of them. */
const RUN_LABELS: Partial<Record<UsageSource, string>> = { chat: 'Chat', discord: 'Discord message', telegram: 'Telegram message', task: 'Task', machine: 'Routine', schedule: 'Old schedule' }

/** What started a run, in words. */
function runSourceText(v: UsageView, r: TopRun): string {
  if (r.source === 'machine' && r.machine) return v.machineNames?.[`${r.agent}/${r.machine}`] ? `Routine: ${v.machineNames[`${r.agent}/${r.machine}`]}` : 'Routine'
  if (r.source === 'chat' && r.via && VIA[r.via]) return `Chat from ${VIA[r.via]}`
  return RUN_LABELS[r.source] ?? SOURCE_LABELS[r.source] ?? 'Run'
}

/** The costliest runs, a few a day, newest day first. */
function costliest(v: UsageView): string {
  const zone = v.zone ?? 'UTC'
  const runs = v.summary.runs
  if (!runs.length) return ''
  const days = new Map<string, { label: string; runs: TopRun[] }>()
  for (const r of runs) {
    const d = zoneDay(r.at, zone)
    const day = days.get(d.key) ?? { label: d.label, runs: [] }
    day.runs.push(r)
    days.set(d.key, day)
  }
  const ordered = [...days].sort(([a], [b]) => (a < b ? 1 : -1)).slice(0, 14)
  const price = (r: TopRun) => r.charged || r.cost
  for (const [, d] of ordered) d.runs.sort((a, b) => price(b) - price(a))
  const row = (r: TopRun) => {
    const agent = encodeURIComponent(r.agent)
    return (
      `<tr><td class="when">${esc(clock(r.at, zone))}</td>` +
      `<td><a class="agent" href="/agents/${agent}/activity">${esc(v.agentNames[r.agent] ?? r.agent)}</a></td>` +
      `<td><a href="/agents/${agent}?thread=${encodeURIComponent(r.thread)}">${esc(runSourceText(v, r))}</a>${r.status === 'error' ? ' <span class="muted">· failed</span>' : ''}</td>` +
      `<td class="hide-sm"><div class="model" title="${esc(r.model)}">${esc(shortModel(r.model))}</div></td>` +
      `<td class="n hide-sm">${tokens(r.input)} / ${tokens(r.output)}${r.cached ? ` <span class="muted">(${tokens(r.cached)} reused)</span>` : ''}</td>` +
      `<td class="n">${r.charged ? usd(r.charged) : r.ownKey ? '<span class="muted">Your key</span>' : usd(r.cost)}</td></tr>`
    )
  }
  return (
    `<h2>What cost most each day<span>up to 5 a day, costliest first, times in ${esc(zone === 'UTC' ? 'UTC' : zone.replace(/_/g, ' '))}</span></h2>` +
    ordered
      .map(([, d]) => `<h3>${esc(d.label)}</h3><table><thead><tr><th>Time</th><th>Agent</th><th>Started by</th><th class="hide-sm">Model</th><th class="n hide-sm">In / out</th><th class="n">Cost</th></tr></thead><tbody>${d.runs.map(row).join('')}</tbody></table>`)
      .join('')
  )
}

/** The cloud sandbox and its volume: a monthly plan, paid by card, not from credit. */
function sandbox(v: UsageView): string {
  const sb = v.sandbox
  if (!sb) return ''
  const rows = [
    `<tr><td class="name"><b>Cloud sandbox</b><small>${sb.active ? `${usd(sb.usd)} a month by card, spends no credit` : 'Not subscribed now'}</small></td><td class="n">${sb.hours < 0.1 && sb.hours > 0 ? 'under 0.1' : sb.hours.toFixed(1)} of ${sb.included} hours</td><td class="n hide-sm">this month</td></tr>`,
    ...(sb.volume ? [`<tr><td class="name"><b>Volume</b><small>Included with the sandbox</small></td><td class="n">10 GB</td><td class="n hide-sm"></td></tr>`] : []),
  ]
  return `<h2>Cloud sandbox<span><a href="/billing">Billing</a></span></h2><table><tbody>${rows.join('')}</tbody></table>`
}

function recent(calls: UsageCall[], names: Record<string, string>, now: number): string {
  if (!calls.length) return ''
  return (
    `<h2>Latest requests</h2><table><thead><tr><th>When</th><th>Agent</th><th>For</th><th class="hide-sm">Model</th><th class="n hide-sm">In / out</th><th class="n">Cost</th></tr></thead><tbody>` +
    calls
      .map(
        (c) =>
          `<tr><td class="when" title="${esc(c.at.replace('T', ' ').slice(0, 19))} UTC">${esc(ago(c.at, now))}</td>` +
          `<td><span class="agent">${esc(names[c.agent] ?? c.agent ?? '')}</span></td>` +
          `<td>${esc(SOURCE_LABELS[c.source ?? 'before'] ?? 'Other')}${c.flex ? ' <span class="muted">· slow</span>' : ''}</td>` +
          `<td class="hide-sm"><div class="model" title="${esc(c.model)}">${esc(shortModel(c.model))}</div></td>` +
          `<td class="n hide-sm">${tokens(c.input)} / ${tokens(c.output)}</td>` +
          `<td class="n">${c.ownKey ? '<span class="muted">Your key</span>' : usd(c.charged || c.cost)}</td></tr>`,
      )
      .join('') +
    '</tbody></table>'
  )
}

/** The Agent column's rows: each agent's name (it filters the page to that agent), its handle and its cap under it. */
function byAgent(v: UsageView): string {
  const rows = v.summary.byAgent.map((a): Row => {
    const handle = v.agentHandles?.[a.name]
    const hint = [handle ? `@${handle}` : '', v.caps?.[a.name] ? capHint(v.caps[a.name]!) : ''].filter(Boolean).join(' · ')
    return { name: a.name, label: v.agentNames[a.name] ?? a.name, cls: 'agent', totals: a.totals, href: `/usage?${new URLSearchParams({ days: String(v.range), agent: handle ?? a.name })}`, ...(hint ? { hint } : {}) }
  })
  return breakdown('By agent', rows, v.summary.total, '', 'Agent')
}

export function usagePage(v: UsageView, now = Date.now()): Page {
  const s = v.summary
  const f = v.filter
  const range = `<nav class="range" aria-label="Period">${USAGE_RANGES.map((d) => `<a href="${esc(`/usage?${new URLSearchParams({ days: String(d), ...(f ? { agent: f.text } : {}) })}`)}"${d === v.range ? ' aria-current="page"' : ''}>${rangeName(d)}</a>`).join('')}</nav>`
  const credit = v.credit
    ? `<div class="stat"><span class="label">Credit left</span><span class="num">${usd(v.credit.left)}</span><small>of ${usd(v.credit.budget)} · <a href="/billing">Add credit</a></small></div>`
    : `<div class="stat"><span class="label">Credit</span><span class="num">No limit</span><small>&nbsp;</small></div>`
  const stats =
    `<section class="stats" aria-label="${esc(rangeName(v.range))}">` +
    credit +
    // Spent is what Languid charged. Requests on the owner's own keys cost nothing here; the tables show their provider price.
    `<div class="stat"><span class="label">Spent</span><span class="num">${usd(s.total.charged)}</span><small>${!s.total.charged && s.total.cost ? `${usd(s.total.cost)} at provider price, on your own keys` : rangeSpan(v.range)}</small></div>` +
    `<div class="stat"><span class="label">Requests</span><span class="num">${s.total.calls.toLocaleString('en-US')}</span><small>${s.byAgent.length} agent${s.byAgent.length === 1 ? '' : 's'}</small></div>` +
    `<div class="stat"><span class="label">Tokens</span><span class="num">${tokens(s.total.input + s.total.output)}</span><small>${tokens(s.total.input)} in · ${tokens(s.total.output)} out · ${tokens(s.total.cached)} reused</small></div>` +
    '</section>'
  // With the agent filter on, why it spent is kept per owner, not per agent: its routines stand in for it.
  const why = f
    ? breakdown('Routines', s.byMachine.map((m) => ({ name: `${m.agent}/${m.machine}`, label: machineLabel(v, m.agent, m.machine), cls: '', totals: m.totals })), s.total)
    : alone(v) + (v.range > 1 ? chart(v) : '') + bySource(v)
  const body = f && !f.agents.length
    ? `<p class="empty">No agent matches “${esc(f.text)}”.</p>`
    : s.total.calls
    ? (f && v.range > 1 ? chart(v) : '') +
      why +
      byAgent(v) +
      breakdown('By model', s.byModel.map((m) => ({ name: m.name, label: shortModel(m.name), cls: '', totals: m.totals })), s.total) +
      costliest(v) +
      recent(s.recent.slice(0, 20), v.agentNames, now)
    : `<p class="empty">Nothing used a model ${v.range === 1 ? 'today' : `in the last ${v.range} days`}.</p>`
  return page(
    200,
    'Usage · Languid',
    CSS +
      `<div class="usage"><div class="head"><h1>Usage</h1>${range}</div>` +
      agentFilter({ action: '/usage', value: f?.text, keep: { days: String(v.range) } }) +
      stats +
      body +
      sandbox(v) +
      `<p class="foot">Languid's models cost the provider's price plus ${v.markupPct}%. Your own keys cost nothing on Languid. Days are UTC.</p></div>`,
    { path: '/usage', app: true, settings: true },
  )
}
