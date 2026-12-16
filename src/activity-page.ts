// An agent's Activity tab (`/agents/<name>/activity`): its runs, newest first, from its
// ai.languid.run records (src/runs.ts). Each row says when, what started it, how it ended, the
// model, how long it took, what it used and cost, and links to its thread. A summary of the last
// 30 days sits on top; filters narrow to chats, helpers, routines or failures. Plain links, no script.

import type { RunRecord } from './runs.ts'
import { describeRunError } from './run-error.ts'
import { threadsViews } from './threads-page.ts'
import { KIT_CSS } from './ui-kit.ts'
import { esc, page, type Page } from './web.ts'

export const ACTIVITY_PAGE_SIZE = 50
export const FILTERS = { all: 'All', chat: 'Chats', helper: 'Tasks', machine: 'Routines', failed: 'Failed' } as const
export type ActivityFilter = keyof typeof FILTERS

export interface ActivityRun {
  rkey: string
  value: RunRecord
}

export interface ActivityView {
  agent: string
  handle: string
  runs: ActivityRun[]
  filter: ActivityFilter
  /** The rkey to page on from, when there are older runs. */
  older?: string
  /** Totals over the last 30 days, all kinds. */
  month: { runs: number; failed: number; chargedUsd: number; tokens: number }
  /** Thread rkey → title, for threads that still exist. */
  threads: Map<string, string>
  /** Machine rkey → name. */
  machines: Map<string, string>
  /** `provider/id` → the name to show. */
  modelName: (model: string) => string
  zone: string
}

export function parseFilter(v: string | null): ActivityFilter {
  return v && Object.hasOwn(FILTERS, v) ? (v as ActivityFilter) : 'all'
}

export function matches(r: RunRecord, f: ActivityFilter): boolean {
  if (f === 'all') return true
  if (f === 'failed') return r.status === 'error'
  if (f === 'machine') return r.kind === 'machine' || r.kind === 'wakeup'
  return r.kind === f
}

const VIA: Record<string, string> = { web: 'Chat', discord: 'Discord', mcp: 'MCP', memory: 'Memory correction', cli: 'Command line', api: 'App', app: 'App' }

/** What started a run, in words. */
export function startedBy(r: RunRecord, machines: Map<string, string>): string {
  if (r.kind === 'helper') return 'Task'
  if (r.kind === 'wakeup') return 'Scheduled'
  if (r.kind === 'machine') return r.machine && machines.has(r.machine) ? `Routine: ${machines.get(r.machine)}` : 'Routine'
  return VIA[r.via ?? ''] ?? 'App'
}

/** 2m 14s. */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 1) return 'under 1s'
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`
  const h = Math.floor(m / 60)
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
}

/** 12.4k tokens. */
export function tokens(n: number): string {
  const one = (x: number) => (x >= 100 ? Math.round(x).toString() : x.toFixed(1).replace(/\.0$/, ''))
  const t = n >= 1_000_000 ? `${one(n / 1_000_000)}M` : n >= 1000 ? `${one(n / 1000)}k` : String(n)
  return `${t} ${n === 1 ? 'token' : 'tokens'}`
}

export function dollars(usd: number): string {
  if (usd <= 0) return '$0'
  if (usd < 0.01) return '<$0.01'
  return `$${usd.toFixed(2)}`
}

/** What the run cost the owner: Languid credit, their own key, or nothing to say. */
export function costText(r: RunRecord): string | undefined {
  const charged = (r.chargedUsdMicros ?? 0) / 1_000_000
  if (charged > 0) return dollars(charged)
  if (r.ownKey) return 'Your key'
  return undefined
}

/** Nov 20, 9:42 AM, in the owner's zone (the year only when it isn't this one). */
export function shortWhen(iso: string, zone: string, now = Date.now()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const year = (t: Date | number) => new Date(t).toLocaleString('en-US', { year: 'numeric', timeZone: zone })
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', ...(year(d) === year(now) ? {} : { year: 'numeric' }), hour: 'numeric', minute: '2-digit', timeZone: zone })
}

/** A failed run's error in plain words (src/run-error.ts); the stored error stays in the tooltip. */
const runError = (raw: string) => {
  const e = describeRunError(raw)
  return `<p class="run-error ${e.tone}"${e.detail ? ` title="${esc(e.detail)}"` : ''}>${esc(e.label)}</p>`
}

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`)

const STATUS: Partial<Record<RunRecord['status'], string>> = { error: 'Failed', stopped: 'Stopped', waiting: 'Waiting on you' }

const CSS =
  '<style>' +
  '.crumbs{font-size:.88rem;margin:1rem 0 0}' +
  '.lede{font-size:1.05rem;color:var(--ink2);max-width:40rem;margin:0 0 .5rem}' +
  '.month{display:flex;gap:.35rem 1.25rem;flex-wrap:wrap;margin:1.25rem 0 0;font-size:.9rem;font-variant-numeric:tabular-nums}' +
  '.month b{font-weight:600}' +
  '.month span{color:var(--muted)}' +
  '.filters{display:flex;gap:.5rem;flex-wrap:wrap;font-size:.88rem;margin:1.5rem 0 0}' +
  '.filters a{text-decoration:none;padding:.2rem .75rem;border:1px solid var(--line);border-radius:999px;color:var(--muted)}' +
  '.filters a:hover{color:var(--fg);border-color:var(--fg)}' +
  '.filters a[aria-current]{border-color:var(--fg);color:var(--fg)}' +
  '.runs{margin:1rem 0 0;padding:0;list-style:none;max-width:46rem}' +
  '.runs li{display:grid;grid-template-columns:minmax(0,1fr);gap:.3rem;padding:.85rem 0;border-top:1px solid var(--hair);font-size:.9rem;text-indent:0}.runs li::before{content:none}' +
  '.run-head{display:flex;gap:.25rem 1rem;align-items:baseline}' +
  '.run-head .what{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '.run-head .what a{color:var(--fg);text-decoration:none}.run-head .what a:hover{text-decoration:underline}' +
  '.run-head time{font-variant-numeric:tabular-nums;color:var(--muted);white-space:nowrap;font-size:.82rem}' +
  '.run-meta{display:flex;gap:.25rem .9rem;flex-wrap:wrap;font-size:.82rem;color:var(--muted);font-variant-numeric:tabular-nums}' +
  '.tag{display:inline-block;font-size:.72rem;padding:0 .5rem;border:1px solid var(--line);border-radius:999px;color:var(--muted);white-space:nowrap}' +
  '.tag.bad{border-color:var(--red);color:var(--red)}' +
  '.run-error{margin:0;font-size:.84rem;color:var(--muted);line-height:1.45;overflow-wrap:anywhere}.run-error.action{color:var(--red)}' +
  '.none{color:var(--muted);font-size:.92rem;margin:1rem 0 0}' +
  '.older{margin:1.25rem 0 0;font-size:.9rem}' +
  '</style>'

export function activityPage(v: ActivityView): Page {
  const b = `/agents/${encodeURIComponent(v.agent)}`
  // The Runs view of Threads (2026-12-16; /activity moves here).
  const at = `${b}/threads`
  const href = (f: ActivityFilter, before?: string) => {
    const q = new URLSearchParams({ view: 'runs' })
    if (f !== 'all') q.set('show', f)
    if (before) q.set('before', before)
    return `${at}?${q}`
  }
  const row = ({ value: r }: ActivityRun) => {
    const title = v.threads.get(r.thread)
    const what = title ? `<a href="${b}?thread=${encodeURIComponent(r.thread)}">${esc(title)}</a>` : `<span>${esc(startedBy(r, v.machines))}</span>`
    const status = STATUS[r.status]
    const meta: string[] = []
    if (title) meta.push(esc(startedBy(r, v.machines)))
    meta.push(esc(v.modelName(r.model)))
    const used = (r.inputTokens ?? 0) + (r.outputTokens ?? 0)
    if (used) meta.push(tokens(used))
    const cost = costText(r)
    if (cost) meta.push(cost)
    if (r.flexible) meta.push(r.deferred ? 'Slow, waiting for compute' : 'Slow')
    if (r.toolCalls) meta.push(`${r.toolCalls} ${r.toolCalls === 1 ? 'tool' : 'tools'}`)
    const a = r.approvals
    if (a?.asked) meta.push(`Asked you ${times(a.asked)}`)
    if (a?.auto) meta.push(`Auto approved ${a.auto}`)
    if (a?.outside) meta.push(`Answered outside Languid ${times(a.outside)}`)
    return (
      `<li><div class="run-head"><span class="what">${what}</span>` +
      (status ? `<span class="tag${r.status === 'error' ? ' bad' : ''}">${status}</span>` : '') +
      `<time datetime="${esc(r.startedAt)}">${esc(shortWhen(r.startedAt, v.zone))}</time></div>` +
      `<div class="run-meta">${meta.map((m) => `<span>${m}</span>`).join('')}</div>` +
      (r.status === 'error' && r.error ? runError(r.error) : '') +
      `</li>`
    )
  }
  const m = v.month
  return page(
    200,
    `Threads · Languid`,
    KIT_CSS +
      CSS +
      `<h1>Threads</h1><div class="k-views">${threadsViews(at, 'runs')}</div>` +
      `<p class="month"><span>Last 30 days</span><b>${m.runs.toLocaleString('en-US')} ${m.runs === 1 ? 'run' : 'runs'}</b>` +
      (m.failed ? `<b>${m.failed.toLocaleString('en-US')} failed</b>` : '') +
      (m.tokens ? `<b>${tokens(m.tokens)}</b>` : '') +
      `<b>${dollars(m.chargedUsd)}</b></p>` +
      `<nav class="filters" aria-label="Show">${(Object.keys(FILTERS) as ActivityFilter[])
        .map((f) => `<a href="${href(f)}"${f === v.filter ? ' aria-current="true"' : ''}>${FILTERS[f]}</a>`)
        .join('')}</nav>` +
      (v.runs.length ? `<ul class="runs">${v.runs.map(row).join('')}</ul>` : `<p class="none">${v.filter === 'all' ? 'No runs yet.' : 'None.'}</p>`) +
      (v.older ? `<p class="older"><a href="${href(v.filter, v.older)}">Older</a></p>` : ''),
    { path: `${at}?view=runs`, app: true },
  )
}
