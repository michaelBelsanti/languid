// `/admin/control`: the control room. Aggregate numbers about the service, for the installation owner.
//
// Everything here comes from the host's own state and the ops space: the daily usage totals
// (src/usage.ts), the runs this process has seen, the runner hub, and ops events (src/ops.ts). It
// never reads an agent's space, a message or a summary: only counts, tokens, costs, rates and times.

import { ADMIN_CSS, sizeText } from './admin.ts'
import type { HealthEvent, HealthMinute, THRESHOLDS } from './health.ts'
import type { OpsEvent } from './ops.ts'
import type { OwnerUsage, UsageTotals } from './usage.ts'
import { lastDays } from './usage.ts'
import { esc, page, type Page } from './web.ts'

/** A run as the control room sees it: no thread, no content. */
export interface RunFacts {
  status: 'running' | 'done' | 'error'
  stopped?: boolean
  resumed?: boolean
  via?: string
  startedAt: string
  finishedAt?: string
}

export interface ControlInput {
  /** state.usage: owner DID → daily totals. */
  usage: Record<string, OwnerUsage>
  events: OpsEvent[]
  eventsFromMemory?: boolean
  /** The runs this process kept (the latest 200 since it started). */
  runs: RunFacts[]
  live: {
    activeRuns: number
    approvalsWaiting: number
    /** Owners' own computers (cloud sandboxes aren't counted: they sleep between uses by design). */
    computersOnline: number
    computers: number
    /** Cloud sandboxes registered, and how many are running right now. */
    cloud?: number
    cloudAwake?: number
    /** Tasks still to finish or deliver. */
    tasks: number
    version?: string
    bootedAt: number
    /** The disk that holds the service's data (LANGUID_HOME; on Fly, the volume at /data). */
    disk?: { usedBytes: number; totalBytes: number }
  }
  now?: Date
  /** Stall signals from src/health.ts: this process's minutes and the events it wrote. */
  health?: { minutes: HealthMinute[]; current: HealthMinute; recent: HealthEvent[]; thresholds: typeof THRESHOLDS }
}

/** `billed`: provider cost of the calls that were charged, so margin leaves out own-key and uncharged calls. */
type Totals = { calls: number; prompt: number; cached: number; output: number; cost: number; charged: number; billed: number }
export type Row = { name: string; t: Totals }
export type Window = { label: string; days: number; total: Totals; byModel: Row[]; byAgent: Row[] }

const zero = (): Totals => ({ calls: 0, prompt: 0, cached: 0, output: 0, cost: 0, charged: 0, billed: 0 })

/**
 * Prompt tokens of a call total: most providers count cache reads apart from input, Sail (OpenAI's
 * shape) counts them inside it.
 */
export const promptTokens = (model: string, t: Pick<UsageTotals, 'input' | 'cached'>) => (model.startsWith('sail/') ? Math.max(t.input, t.cached) : t.input + t.cached)

const addTo = (s: Totals, model: string, t: UsageTotals) => {
  s.calls += t.calls
  s.prompt += promptTokens(model, t)
  s.cached += t.cached
  s.output += t.output
  s.cost += t.cost
  s.charged += t.charged
  if (t.charged > 0) s.billed += t.cost
}

/** Cache hit rate: cached prompt tokens over all prompt tokens. Undefined with no prompt tokens. */
export const hitRate = (t: Pick<Totals, 'prompt' | 'cached'>) => (t.prompt > 0 ? t.cached / t.prompt : undefined)

/** Usage over the last `days` UTC days, across every owner, by model and by agent. */
export function usageWindow(usage: Record<string, OwnerUsage>, days: number, label: string, now = new Date()): Window {
  const total = zero()
  const models = new Map<string, Totals>()
  const agents = new Map<string, Totals>()
  for (const day of lastDays(days, now)) {
    for (const u of Object.values(usage)) {
      for (const [agent, byModel] of Object.entries(u.days?.[day] ?? {})) {
        for (const [model, t] of Object.entries(byModel)) {
          addTo(total, model, t)
          if (!models.has(model)) models.set(model, zero())
          addTo(models.get(model)!, model, t)
          if (!agents.has(agent)) agents.set(agent, zero())
          addTo(agents.get(agent)!, model, t)
        }
      }
    }
  }
  const rank = (m: Map<string, Totals>) => [...m].map(([name, t]) => ({ name, t })).sort((a, b) => b.t.cost - a.t.cost || b.t.prompt - a.t.prompt || b.t.calls - a.t.calls)
  return { label, days, total, byModel: rank(models), byAgent: rank(agents) }
}

/** One point a day for the chart: cost, charged and cache hit rate. */
export function dailySeries(usage: Record<string, OwnerUsage>, days: number, now = new Date()) {
  return lastDays(days, now).map((day) => {
    const t = zero()
    for (const u of Object.values(usage)) for (const byModel of Object.values(u.days?.[day] ?? {})) for (const [model, x] of Object.entries(byModel)) addTo(t, model, x)
    return { day, ...t }
  })
}

export type Compactions = {
  runs: number
  byTrigger: Record<string, number>
  byPath: { cached: number; fallback: number }
  tokensBefore: number
  tokensAfter: number
  prompt: number
  cacheRead: number
}

const COMPACTION = /^(\w+) compaction of thread .*? \((cached request|transcript fallback)\): (\d+) -> (\d+) tokens.*?input (\d+), cache read (\d+)/

/** Compactions from their ops events (the numbers in each event's line), over the last `hours`. */
export function compactions(events: OpsEvent[], hours: number, now = new Date()): Compactions {
  const since = new Date(now.getTime() - hours * 3600_000).toISOString()
  const c: Compactions = { runs: 0, byTrigger: {}, byPath: { cached: 0, fallback: 0 }, tokensBefore: 0, tokensAfter: 0, prompt: 0, cacheRead: 0 }
  for (const e of events) {
    if (e.kind !== 'compaction' || (e.lastAt ?? e.createdAt) < since) continue
    // Only finished compactions: a failure is a warn event of the same kind, with no numbers.
    const m = COMPACTION.exec(e.message)
    if (!m) continue
    const n = e.count ?? 1
    c.runs += n
    c.byTrigger[m[1]] = (c.byTrigger[m[1]] ?? 0) + n
    if (m[2] === 'cached request') c.byPath.cached += n
    else c.byPath.fallback += n
    c.tokensBefore += Number(m[3]) * n
    c.tokensAfter += Number(m[4]) * n
    c.prompt += (Number(m[5]) + Number(m[6])) * n
    c.cacheRead += Number(m[6]) * n
  }
  return c
}

export type RunStats = { total: number; running: number; done: number; errors: number; stopped: number; resumed: number; medianMs?: number; p90Ms?: number; byVia: Record<string, number>; since?: string }

export function runStats(runs: RunFacts[]): RunStats {
  const s: RunStats = { total: runs.length, running: 0, done: 0, errors: 0, stopped: 0, resumed: 0, byVia: {} }
  const ms: number[] = []
  for (const r of runs) {
    if (r.status === 'running') s.running++
    else if (r.status === 'error') s.errors++
    else s.done++
    if (r.stopped) s.stopped++
    if (r.resumed) s.resumed++
    if (r.via) s.byVia[r.via] = (s.byVia[r.via] ?? 0) + 1
    if (r.finishedAt) ms.push(Date.parse(r.finishedAt) - Date.parse(r.startedAt))
    if (!s.since || r.startedAt < s.since) s.since = r.startedAt
  }
  ms.sort((a, b) => a - b)
  if (ms.length) {
    s.medianMs = ms[Math.floor((ms.length - 1) / 2)]
    s.p90Ms = ms[Math.min(ms.length - 1, Math.floor(ms.length * 0.9))]
  }
  return s
}

/** Ops events of the last `hours`, by kind and level (repeats counted). */
export function eventCounts(events: OpsEvent[], hours: number, now = new Date()) {
  const since = new Date(now.getTime() - hours * 3600_000).toISOString()
  const out = new Map<string, { error: number; warn: number; info: number }>()
  for (const e of events) {
    if ((e.lastAt ?? e.createdAt) < since) continue
    const k = out.get(e.kind) ?? { error: 0, warn: 0, info: 0 }
    k[e.level] += e.count ?? 1
    out.set(e.kind, k)
  }
  return [...out].map(([kind, n]) => ({ kind, ...n })).sort((a, b) => b.error - a.error || b.warn - a.warn || b.info - a.info)
}

// ---- rendering ----

const n0 = (n: number) => Math.round(n).toLocaleString('en-US')
export const tok = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n)))
const usd = (n: number): string => (n < 0 ? `−${usd(-n)}` : n === 0 ? '$0' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`)
/** Breakable after each slash, so long model names wrap at their parts. */
const breakable = (s: string) => esc(s).replaceAll('/', '/<wbr>')
const pct = (r?: number) => (r === undefined ? '<span class="muted">·</span>' : `${(r * 100).toFixed(r >= 0.995 || r < 0.1 ? 1 : 0)}%`)
const dur = (ms?: number) => (ms === undefined ? '·' : ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 3_600_000 ? `${(ms / 60_000).toFixed(1)} min` : `${(ms / 3_600_000).toFixed(1)} h`)
const uptime = (ms: number) => {
  const m = Math.floor(ms / 60_000)
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`
}

const stat = (value: string, label: string, href?: string) => `<li>${href ? `<a href="${href}">` : ''}<b class="num">${value}</b>${href ? '</a>' : ''}<span>${label}</span></li>`

function usageTable(title: string, rows: Row[], total: Totals): string {
  if (!rows.length) return `<p class="muted">No calls.</p>`
  const tr = (name: string, t: Totals, cls = '') =>
    `<tr${cls ? ` class="${cls}"` : ''}><td class="name">${breakable(name)}</td><td class="num">${n0(t.calls)}</td><td class="num">${tok(t.prompt)}</td><td class="num">${tok(t.output)}</td>` +
    `<td class="num">${pct(hitRate(t))}</td><td class="num">${usd(t.cost)}</td><td class="num">${usd(t.charged)}</td><td class="num">${usd(t.charged - t.billed)}</td></tr>`
  return (
    `<div class="owners-wrap"><table class="owners cr"><thead><tr><th>${title}</th><th>Calls</th><th>Prompt</th><th>Output</th><th>Cache hit</th><th>Cost</th><th>Charged</th><th>Margin</th></tr></thead>` +
    `<tbody>${rows.map((r) => tr(r.name, r.t)).join('')}${rows.length > 1 ? tr('All', total, 'all') : ''}</tbody></table></div>`
  )
}

/** Daily cost as bars, cache hit rate as a line on its own 0–100% scale. Inline SVG, no script. */
export function chart(series: ReturnType<typeof dailySeries>): string {
  const W = 720
  const H = 160
  const pad = { l: 44, r: 40, t: 10, b: 22 }
  const iw = W - pad.l - pad.r
  const ih = H - pad.t - pad.b
  const max = Math.max(0.01, ...series.map((d) => d.cost))
  const step = iw / series.length
  const bw = Math.max(2, step * 0.62)
  const y = (v: number) => pad.t + ih - (v / max) * ih
  const bars = series
    .map((d, i) => {
      const h = (d.cost / max) * ih
      return `<rect x="${(pad.l + i * step + (step - bw) / 2).toFixed(1)}" y="${(pad.t + ih - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}"><title>${d.day}: ${usd(d.cost)} cost, ${usd(d.charged)} charged, ${tok(d.prompt)} prompt tokens, cache ${hitRate(d) === undefined ? 'n/a' : `${((hitRate(d) ?? 0) * 100).toFixed(0)}%`}</title></rect>`
    })
    .join('')
  const pts = series.map((d, i) => [pad.l + i * step + step / 2, hitRate(d)] as const)
  const line = pts
    .filter(([, r]) => r !== undefined)
    .map(([x, r], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${(pad.t + ih - (r ?? 0) * ih).toFixed(1)}`)
    .join('')
  const dots = pts
    .filter(([, r]) => r !== undefined)
    .map(([x, r]) => `<circle cx="${x.toFixed(1)}" cy="${(pad.t + ih - (r ?? 0) * ih).toFixed(1)}" r="2"/>`)
    .join('')
  const labels = [0, Math.floor(series.length / 2), series.length - 1]
    .map((i) => `<text x="${(pad.l + i * step + step / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle">${series[i].day.slice(5)}</text>`)
    .join('')
  return (
    `<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily cost and cache hit rate over ${series.length} days">` +
    `<line class="axis" x1="${pad.l}" x2="${W - pad.r}" y1="${pad.t + ih}" y2="${pad.t + ih}"/><line class="grid" x1="${pad.l}" x2="${W - pad.r}" y1="${y(max)}" y2="${y(max)}"/>` +
    `<text x="${pad.l - 6}" y="${y(max) + 4}" text-anchor="end">${usd(max)}</text><text x="${pad.l - 6}" y="${pad.t + ih + 4}" text-anchor="end">$0</text>` +
    `<text x="${W - pad.r + 6}" y="${pad.t + 4}">100%</text><text x="${W - pad.r + 6}" y="${pad.t + ih + 4}">0%</text>` +
    `<g class="bars">${bars}</g><path class="rate" d="${line}"/><g class="dots">${dots}</g>${labels}</svg>` +
    `<figcaption><span class="key bar"></span>Provider cost per day <span class="key line"></span>Cache hit rate</figcaption></figure>`
  )
}

const CSS =
  '<style>' +
  '.now{display:grid;grid-template-columns:repeat(auto-fill,minmax(9.5rem,1fr));gap:0;list-style:none;padding:0;margin:1rem 0;border-top:1px solid var(--line)}' +
  '.now li{padding:.7rem .75rem .7rem 0;border-bottom:1px solid var(--line)}.now li::before{content:none}' +
  '.now b{display:block;font-size:1.5rem;font-weight:500;line-height:1.2}.now li>span{font-size:.8rem;color:var(--muted)}.now b .muted{font-size:.8rem}.now a{text-decoration:none;color:inherit}' +
  '.num{font-variant-numeric:tabular-nums}.cr td.num,.cr th:not(:first-child){text-align:right;white-space:nowrap}.cr td.name{overflow-wrap:break-word;min-width:8rem}.cr tr.all td{font-weight:500}' +
  '.tabs{display:flex;gap:1rem;margin:.25rem 0 .5rem}.tabs a,.tabs b{font-size:.92rem}' +
  '.chart{margin:1rem 0}.chart svg{display:block;width:100%;height:auto;overflow:visible}.chart text{font-size:10px;fill:var(--muted);font-variant-numeric:tabular-nums}' +
  '.chart .bars rect{fill:var(--line)}.chart .bars rect:hover{fill:var(--muted)}.chart .rate{fill:none;stroke:var(--fg);stroke-width:1.5}.chart .dots circle{fill:var(--fg)}' +
  '.chart .axis{stroke:var(--muted);stroke-width:1}.chart .grid{stroke:var(--hair);stroke-width:1;stroke-dasharray:2 3}' +
  '.chart figcaption{font-size:.8rem;color:var(--muted);display:flex;gap:.4rem;align-items:center;flex-wrap:wrap}.key{display:inline-block;width:.8rem;height:.6rem;margin-left:.6rem}.key.bar{background:var(--line);margin-left:0}.key.line{height:0;border-top:1.5px solid var(--fg)}' +
  '.pairs{display:grid;grid-template-columns:repeat(auto-fit,minmax(16rem,1fr));gap:0 2rem}' +
  '.kv{list-style:none;padding:0;margin:.5rem 0}.kv li{display:flex;justify-content:space-between;gap:1rem;padding:.35rem 0;border-bottom:1px solid var(--line);font-size:.92rem}.kv li::before{content:none}.kv li b{font-weight:500}' +
  '.err{color:var(--red)}' +
  '@media (max-width:700px){.cr thead{display:table-header-group}.cr tr{display:table-row}.cr td{display:table-cell;padding:.45rem .35rem;border-bottom:1px solid var(--line)}.cr th{padding:.4rem .35rem}.cr{font-size:.82rem}.now b{font-size:1.25rem}}' +
  '</style>'

export interface ControlView extends ControlInput {
  /** Which usage window the tables show: 1, 7 or 30 days. */
  window?: number
}

export const WINDOWS = [
  [1, 'Today'],
  [7, '7 days'],
  [30, '30 days'],
] as const

const ms = (n: number | undefined) => (n === undefined ? '·' : n >= 10_000 ? `${Math.round(n / 1000)}s` : n >= 1000 ? `${(n / 1000).toFixed(1)}s` : `${Math.round(n)}ms`)
const pc = (n: number | undefined) => (n === undefined ? '·' : `${n.toFixed(1)}%`)

/** The service's own stall signals: the latest minutes, what tripped, and the thresholds. */
export function healthPanel(h: NonNullable<ControlInput['health']>): string {
  const t = h.thresholds
  const rows = h.minutes.slice(-15).reverse()
  const over = (v: number | undefined, limit: number) => (v !== undefined && v > limit ? ' err' : '')
  const table = rows.length
    ? `<div class="owners-wrap"><table class="owners cr"><thead><tr><th>Minute (UTC)</th><th>Loop p99</th><th>Loop max</th><th>Lock wait</th><th>Slow calls</th><th>Busy</th><th>Steal</th><th>Heap</th><th>RSS</th><th>Discord first</th><th>Client retries</th></tr></thead><tbody>` +
      rows
        .map(
          (m) =>
            `<tr><td class="name">${esc(m.at.slice(11, 16))}</td><td class="num">${ms(m.loopP99Ms)}</td><td class="num${over(m.loopMaxMs, t.loopMaxMs)}">${ms(m.loopMaxMs)}</td>` +
            `<td class="num${over(m.lockWaitMaxMs, t.lockWaitMs)}">${m.lockWaitMaxMs ? ms(m.lockWaitMaxMs) : '·'}</td><td class="num${m.slowRequests ? ' err' : ''}">${m.slowRequests || '·'}</td>` +
            `<td class="num">${pc(m.userSysPct)}</td><td class="num${over(m.stealPct, t.stealPct)}">${pc(m.stealPct)}</td>` +
            `<td class="num${m.heapUsedMb !== undefined && m.heapLimitMb && (100 * m.heapUsedMb) / m.heapLimitMb > t.heapPct ? ' err' : ''}">${m.heapUsedMb !== undefined ? `${m.heapUsedMb} / ${m.heapLimitMb} MB` : '·'}</td><td class="num">${m.rssMb !== undefined ? `${m.rssMb} MB` : '·'}</td>` +
            `<td class="num${over(m.discordFirstMaxMs, t.discordFirstMs)}">${m.discordReplies ? ms(m.discordFirstMaxMs) : '·'}</td><td class="num">${m.clientRetries || '·'}</td></tr>`,
        )
        .join('') +
      `</tbody></table></div>`
    : `<p class="muted">The first minute isn't over yet.</p>`
  const events = h.recent.length
    ? `<ul class="kv">${h.recent
        .slice(0, 10)
        .map((e) => `<li><span>${esc((e.createdAt ?? '').replace('T', ' ').slice(5, 16))} · ${esc(e.kind)}</span><b>${esc(e.message)}</b></li>`)
        .join('')}</ul>`
    : `<p class="muted">No stalls or client retries since this process started.</p>`
  return (
    `<h2>Health</h2>` +
    `<p class="muted">Sampled every minute by this process. A stall is logged when the event loop is blocked over ${ms(t.loopMaxMs)}, a request waits over ${ms(t.lockWaitMs)} for an agent's lock, a call takes over ${ms(t.slowRequestMs)} (not long-polls or remote commands), steal is over ${t.stealPct}% for a minute, busy CPU averages over ${t.cpuAvgPct}% for ${t.cpuWindowMin} minutes, a Discord message waits over ${ms(t.discordFirstMs)} for typing or a reply, Discord's API fails, or the heap is over ${t.heapPct}% of its limit at the end of a minute. Each signal at most every 5 minutes, in the ops log only. When ${t.runFailPct}% or more of the runs that ended in ${t.runWindowMin} minutes failed (at least ${t.runFailMin}), one run-failures event an hour. All of them: <a href="/admin/logs?kind=stall">stall</a> · <a href="/admin/logs?kind=client-retry">client-retry</a> · <a href="/admin/logs?kind=run-failures">run-failures</a>.</p>` +
    table +
    events
  )
}

export function controlRoomPage(v: ControlView): Page {
  const now = v.now ?? new Date()
  const days = WINDOWS.some(([d]) => d === v.window) ? v.window! : 7
  const label = WINDOWS.find(([d]) => d === days)![1]
  const w = usageWindow(v.usage, days, label, now)
  const today = usageWindow(v.usage, 1, 'Today', now)
  const runs = runStats(v.runs)
  const comp = compactions(v.events, days * 24, now)
  const errs = eventCounts(v.events, 24, now)
  const errors24 = errs.reduce((s, e) => s + e.error, 0)
  const L = v.live

  const nowStrip =
    `<ul class="now">` +
    stat(String(L.activeRuns), 'runs in progress') +
    stat(String(L.approvalsWaiting), 'approvals waiting', '/inbox') +
    stat(`${L.computersOnline}<span class="muted"> / ${L.computers}</span>`, 'computers online') +
    (L.cloud ? stat(`${L.cloudAwake ?? 0}<span class="muted"> / ${L.cloud}</span>`, 'cloud sandboxes awake') : '') +
    stat(String(L.tasks), 'tasks queued') +
    stat(pct(hitRate(today.total)), 'cache hit today') +
    stat(usd(today.total.cost), 'provider cost today') +
    stat(usd(today.total.charged - today.total.billed), 'margin today') +
    stat(`<span class="${errors24 ? 'err' : ''}">${errors24}</span>`, 'errors, 24 h', '/admin/logs?level=error') +
    (L.disk ? stat(`${sizeText(L.disk.usedBytes)}<span class="muted"> / ${sizeText(L.disk.totalBytes)}</span>`, 'host disk used') : '') +
    stat(esc((L.version ?? '·').slice(0, 7)), `up ${uptime(now.getTime() - L.bootedAt)}`) +
    `</ul>`

  const tabs = `<p class="tabs">${WINDOWS.map(([d, l]) => (d === days ? `<b>${l}</b>` : `<a href="/admin/control${d === 7 ? '' : `?days=${d}`}">${l}</a>`)).join('')}</p>`
  const usage =
    `<h2>Models and cache</h2>` +
    `<p class="muted">Every model call on the service, on its keys or owners' own, from the daily totals in host state (UTC days). Cache hit is cached prompt tokens over all prompt tokens. Margin is what owners were charged less what those calls cost; own-key calls and the installation owner's aren't charged.</p>` +
    tabs +
    chart(dailySeries(v.usage, 30, now)) +
    usageTable('Model', w.byModel, w.total) +
    usageTable('Agent', w.byAgent, w.total)

  const trig = Object.entries(comp.byTrigger).sort((a, b) => b[1] - a[1])
  const compaction =
    `<h2>Compaction</h2>` +
    (comp.runs
      ? `<div class="pairs"><ul class="kv"><li><span>Compactions, ${esc(label.toLowerCase())}</span><b class="num">${comp.runs}</b></li>` +
        trig.map(([t, n]) => `<li><span>${esc(t)}</span><b class="num">${n}</b></li>`).join('') +
        `</ul><ul class="kv"><li><span>Cached request</span><b class="num">${comp.byPath.cached}</b></li><li><span>Transcript fallback</span><b class="num">${comp.byPath.fallback}</b></li>` +
        `<li><span>Cache hit on compaction calls</span><b class="num">${pct(hitRate({ prompt: comp.prompt, cached: comp.cacheRead }))}</b></li>` +
        `<li><span>Tokens before → after</span><b class="num">${tok(comp.tokensBefore)} → ${tok(comp.tokensAfter)}</b></li></ul></div>`
      : `<p class="muted">No compactions ${days === 1 ? 'today' : `in ${days} days`}. They are logged from v215 on.</p>`)

  const vias = Object.entries(runs.byVia).sort((a, b) => b[1] - a[1])
  const runPanel =
    `<h2>Runs</h2>` +
    `<p class="muted">The runs this process kept: the latest 200 since it started${runs.since ? `, from ${esc(runs.since.replace('T', ' ').slice(5, 16))} UTC` : ''}.</p>` +
    (runs.total
      ? `<div class="pairs"><ul class="kv"><li><span>Runs</span><b class="num">${runs.total}</b></li><li><span>Running</span><b class="num">${runs.running}</b></li>` +
        `<li><span>Failed</span><b class="num${runs.errors ? ' err' : ''}">${runs.errors}</b></li><li><span>Stopped by the owner</span><b class="num">${runs.stopped}</b></li><li><span>Resumed after a restart</span><b class="num">${runs.resumed}</b></li></ul>` +
        `<ul class="kv"><li><span>Median duration</span><b class="num">${dur(runs.medianMs)}</b></li><li><span>90th percentile</span><b class="num">${dur(runs.p90Ms)}</b></li>` +
        vias.map(([k, n]) => `<li><span>From ${esc(k)}</span><b class="num">${n}</b></li>`).join('') +
        `</ul></div>`
      : `<p class="muted">No runs since this process started.</p>`)

  const errorPanel =
    `<h2>Ops events, 24 hours</h2>` +
    (v.eventsFromMemory ? `<p class="notice error" role="alert">The ops space couldn't be read; these are only what this process saw since it started.</p>` : '') +
    (errs.length
      ? `<div class="owners-wrap"><table class="owners cr"><thead><tr><th>Kind</th><th>Errors</th><th>Warnings</th><th>Info</th></tr></thead><tbody>` +
        errs
          .map(
            (e) =>
              `<tr><td class="name"><a href="/admin/logs?kind=${encodeURIComponent(e.kind)}">${esc(e.kind)}</a></td><td class="num${e.error ? ' err' : ''}">${e.error}</td><td class="num">${e.warn}</td><td class="num">${e.info}</td></tr>`,
          )
          .join('') +
        `</tbody></table></div>`
      : `<p class="muted">Nothing logged in the last 24 hours.</p>`)

  return page(
    200,
    'Control room · Languid',
    ADMIN_CSS +
      CSS +
      `<h1>Control room</h1>` +
      `<p><a href="/admin">Admin</a> · <a href="/admin/logs">Logs</a></p>` +
      `<p class="muted">Counts, tokens, costs and times from host state and the ops space. Nothing here reads agents' spaces or messages.</p>` +
      nowStrip +
      usage +
      compaction +
      (v.health ? healthPanel(v.health) : '') +
      runPanel +
      errorPanel,
    { path: '/admin', app: true },
  )
}
