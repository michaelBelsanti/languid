// `/usage`: what an owner's model calls used. Credit left, spend per day, and where it went: by
// agent, by model, and the latest calls. Plain HTML, no script; the chart is a row of bars.

import { esc, page, type Page } from './web.ts'
import type { UsageCall, UsageSummary, UsageTotals } from './usage.ts'

export const USAGE_RANGES = [7, 30, 90] as const

export interface UsageView {
  range: number
  summary: UsageSummary
  /** Credit left and the budget, for owners with one; undefined means no limit. */
  credit?: { left: number; budget: number }
  /** Agent name → what the page calls it. */
  agentNames: Record<string, string>
  /** Languid's markup on its own keys, as a percentage. */
  markupPct: number
}

const CSS =
  '<style>' +
  '.usage{max-width:52rem}' +
  '.usage .head{display:flex;align-items:flex-end;justify-content:space-between;gap:var(--s-4);flex-wrap:wrap}' +
  '.usage .head h1{margin-bottom:0}' +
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
  '.usage .agent{font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif}' +
  '.usage .muted{color:var(--muted)}.usage .when{white-space:nowrap;color:var(--muted)}' +
  '.usage .model{color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:14rem}' +
  '.usage .tag{margin-left:var(--s-2)}' +
  '.usage .empty{padding:var(--s-6) 0;color:var(--muted);border-top:var(--hairline) solid var(--hair)}' +
  '.usage .foot{margin-top:var(--s-6);font-size:var(--t-xs);color:var(--muted)}' +
  '@media (max-width:40rem){.usage .stats{grid-template-columns:1fr 1fr}.usage .stat:nth-child(3){padding-left:0;border-left:0}.usage .stat:nth-child(n+3){border-top:var(--hairline) solid var(--hair)}' +
  '.usage .hide-sm{display:none}.usage td.name{width:auto}.usage .model{max-width:8rem}}' +
  '</style>'

/** Dollars: cents when it's at least a cent, otherwise enough digits to show it isn't nothing. */
export function usd(n: number): string {
  if (n === 0) return '$0'
  if (Math.abs(n) < 0.01) return `$${n.toFixed(4).replace(/0+$/, '')}`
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
      const title = `${dayLabel(d.day)}: ${m.show(value)}${d.totals.calls ? `, ${d.totals.calls} call${d.totals.calls === 1 ? '' : 's'}` : ''}`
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

function breakdown(title: string, rows: { name: string; label: string; cls: string; totals: UsageTotals }[], total: UsageTotals): string {
  if (!rows.length) return ''
  const paid = total.charged > 0
  const share = (t: UsageTotals) => (paid ? (total.charged ? t.charged / total.charged : 0) : total.input + total.output ? (t.input + t.output) / (total.input + total.output) : 0)
  return (
    `<h2>${esc(title)}</h2><table><thead><tr><th></th><th class="n">Calls</th><th class="n hide-sm">Tokens</th><th class="n">${paid ? 'Spent' : 'Cost'}</th></tr></thead><tbody>` +
    rows
      .map(
        (r) =>
          `<tr><td class="name"><b class="${r.cls}" title="${esc(r.name)}">${esc(r.label)}</b><span class="share"><i style="width:${(share(r.totals) * 100).toFixed(1)}%"></i></span></td>` +
          `<td class="n">${r.totals.calls.toLocaleString('en-US')}</td>` +
          `<td class="n hide-sm">${tokens(r.totals.input + r.totals.output)}</td>` +
          `<td class="n">${paid && !r.totals.charged && r.totals.cost ? '<span class="muted">Your key</span>' : usd(paid ? r.totals.charged : r.totals.cost)}</td></tr>`,
      )
      .join('') +
    '</tbody></table>'
  )
}

function recent(calls: UsageCall[], names: Record<string, string>, now: number): string {
  if (!calls.length) return ''
  return (
    `<h2>Latest calls</h2><table><thead><tr><th>When</th><th>Agent</th><th class="hide-sm">Model</th><th class="n hide-sm">In / out</th><th class="n">Cost</th></tr></thead><tbody>` +
    calls
      .map(
        (c) =>
          `<tr><td class="when" title="${esc(c.at.replace('T', ' ').slice(0, 19))} UTC">${esc(ago(c.at, now))}</td>` +
          `<td><span class="agent">${esc(names[c.agent] ?? c.agent ?? '')}</span></td>` +
          `<td class="hide-sm"><div class="model" title="${esc(c.model)}">${esc(shortModel(c.model))}</div></td>` +
          `<td class="n hide-sm">${tokens(c.input)} / ${tokens(c.output)}</td>` +
          `<td class="n">${c.ownKey ? '<span class="muted">Your key</span>' : usd(c.charged || c.cost)}</td></tr>`,
      )
      .join('') +
    '</tbody></table>'
  )
}

export function usagePage(v: UsageView, now = Date.now()): Page {
  const s = v.summary
  const range = `<nav class="range" aria-label="Period">${USAGE_RANGES.map((d) => `<a href="/usage?days=${d}"${d === v.range ? ' aria-current="page"' : ''}>${d} days</a>`).join('')}</nav>`
  const credit = v.credit
    ? `<div class="stat"><span class="label">Credit left</span><span class="num">${usd(v.credit.left)}</span><small>of ${usd(v.credit.budget)} · <a href="/billing">Add credit</a></small></div>`
    : `<div class="stat"><span class="label">Credit</span><span class="num">No limit</span><small>&nbsp;</small></div>`
  const stats =
    `<section class="stats" aria-label="Last ${v.range} days">` +
    credit +
    `<div class="stat"><span class="label">Spent</span><span class="num">${usd(s.total.charged)}</span><small>last ${v.range} days</small></div>` +
    `<div class="stat"><span class="label">Calls</span><span class="num">${s.total.calls.toLocaleString('en-US')}</span><small>${s.byAgent.length} agent${s.byAgent.length === 1 ? '' : 's'}</small></div>` +
    `<div class="stat"><span class="label">Tokens</span><span class="num">${tokens(s.total.input + s.total.output)}</span><small>${tokens(s.total.input)} in · ${tokens(s.total.output)} out</small></div>` +
    '</section>'
  const body = s.total.calls
    ? chart(v) +
      breakdown('By agent', s.byAgent.map((a) => ({ name: a.name, label: v.agentNames[a.name] ?? a.name, cls: 'agent', totals: a.totals })), s.total) +
      breakdown('By model', s.byModel.map((m) => ({ name: m.name, label: shortModel(m.name), cls: '', totals: m.totals })), s.total) +
      recent(s.recent.slice(0, 20), v.agentNames, now)
    : `<p class="empty">No model calls in the last ${v.range} days.</p>`
  return page(
    200,
    'Usage · Languid',
    CSS +
      `<div class="usage"><div class="head"><h1>Usage</h1>${range}</div>` +
      stats +
      body +
      `<p class="foot">On Languid's keys, the provider's price plus ${v.markupPct}%.</p></div>`,
    { path: '/usage', app: true, settings: true },
  )
}
