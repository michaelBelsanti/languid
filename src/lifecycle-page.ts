// /admin/lifecycle: the run lifecycle's statechart (src/run-lifecycle.ts TRANSITIONS, the table the property tests
// hold the code to), and one thread's records replayed through it, each with the phase it left the thread in.
// Drawn on the server as SVG: the page loads no script. The Mermaid source is there to paste elsewhere.

import type { AgentRecords, Rec } from './work.ts'
import { PHASES, phaseOf, statechart, TRANSITIONS, type LifecycleEvent, type Phase } from './run-lifecycle.ts'
import { esc, page, type Page } from './web.ts'

/** Where each phase sits: the chat path along the top, the quiet and approval phases below. */
const AT: Record<Phase | 'any', { x: number; y: number }> = {
  any: { x: 90, y: 40 },
  user: { x: 330, y: 40 },
  calls: { x: 570, y: 40 },
  done: { x: 90, y: 200 },
  results: { x: 330, y: 200 },
  parked: { x: 570, y: 200 },
  wakeup: { x: 90, y: 360 },
  approved: { x: 570, y: 360 },
}
const W = 150
const H = 46

/**
 * The statechart as SVG: a box per phase (the current one filled), an arrow per move to another phase, labelled
 * with what was written. An owner message moves every phase to user, drawn once from "any phase".
 */
export function statechartSvg(current?: Phase): string {
  const pairs = new Map<string, LifecycleEvent[]>([['any>user', ['owner message']]])
  for (const t of TRANSITIONS) {
    if (t.from === t.to || t.event === 'owner message') continue
    const k = `${t.from}>${t.to}`
    const l = pairs.get(k) ?? []
    if (!l.includes(t.event)) l.push(t.event)
    pairs.set(k, l)
  }
  const edges = [...pairs].map(([k, events]) => {
    const [from, to] = k.split('>') as [Phase | 'any', Phase]
    const a = AT[from]
    const b = AT[to]
    const back = pairs.has(`${to}>${from}`)
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy) || 1
    // Two-way pairs bend apart so both arrows and labels show; one-way ones bend a little, off the straight line.
    const bend = back ? 34 : 14
    const mx = (a.x + b.x) / 2 - (dy / len) * bend
    const my = (a.y + b.y) / 2 + (dx / len) * bend
    const clip = (p: { x: number; y: number }, toward: { x: number; y: number }) => {
      const ux = toward.x - p.x
      const uy = toward.y - p.y
      const f = Math.min(Math.abs(ux) > 0 ? W / 2 / Math.abs(ux) : Infinity, Math.abs(uy) > 0 ? H / 2 / Math.abs(uy) : Infinity)
      return { x: p.x + ux * f, y: p.y + uy * f }
    }
    const st = clip(a, { x: mx, y: my })
    const en = clip(b, { x: mx, y: my })
    const n = (v: number) => v.toFixed(1)
    return `<path class="edge" d="M${n(st.x)},${n(st.y)} Q${n(mx)},${n(my)} ${n(en.x)},${n(en.y)}" marker-end="url(#arrow)"/><text class="lbl" x="${n(mx)}" y="${n(my + 4)}">${esc(events.join(' · '))}</text>`
  })
  const nodes = (Object.keys(AT) as (Phase | 'any')[]).map((p) => {
    const { x, y } = AT[p]
    if (p === 'any') return `<g class="node any"><rect x="${x - W / 2}" y="${y - H / 2}" width="${W}" height="${H}" rx="12"/><text x="${x}" y="${y + 5}" class="name">any phase</text></g>`
    return `<g class="node${p === current ? ' now' : ''}"><rect x="${x - W / 2}" y="${y - H / 2}" width="${W}" height="${H}" rx="12"/><text x="${x}" y="${y - 4}" class="name">${esc(p)}</text><text x="${x}" y="${y + 14}" class="what">${esc(PHASES[p])}</text></g>`
  })
  return (
    `<svg class="lifecycle" viewBox="0 0 660 400" role="img" aria-label="Run lifecycle statechart">` +
    `<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>` +
    edges.join('') +
    nodes.join('') +
    `</svg>`
  )
}

export interface LifecycleRow {
  rkey: string
  event: LifecycleEvent
  phase: Phase
}

/** One thread's records in the order they were written, each with the phase the thread was in after it. */
export function threadHistory(r: AgentRecords, thread: string, at = Date.now()): LifecycleRow[] {
  const mine = <T extends { thread?: string }>(list: Rec<T>[]) => list.filter((x) => x.value.thread === thread)
  const messages = mine(r.messages)
  const msgKeys = new Set(messages.map((m) => m.rkey))
  const calls = r.calls.filter((c) => msgKeys.has(c.value.message))
  const callKeys = new Set(calls.map((c) => c.rkey))
  const results = r.results.filter((x) => callKeys.has(x.value.call))
  const requests = mine(r.requests)
  const reqKeys = new Set(requests.map((q) => q.rkey))
  const approvals = r.approvals.filter((a) => reqKeys.has(a.rkey))
  const wakeups = mine(r.wakeups)
  const summaries = mine(r.summaries)
  type Item = { rkey: string; event: LifecycleEvent; add: (into: AgentRecords) => void }
  const items: Item[] = [
    ...messages.map((m): Item => {
      const own = calls.filter((c) => c.value.message === m.rkey)
      const event: LifecycleEvent = m.value.role === 'user' ? 'owner message' : m.value.stopReason === 'error' || m.value.stopReason === 'aborted' ? 'failed reply' : own.length ? 'reply with calls' : 'reply'
      // A reply and its calls are one write as far as the phase goes.
      return { rkey: m.rkey, event, add: (into) => void (into.messages.push(m), into.calls.push(...own)) }
    }),
    ...results.map((x): Item => ({ rkey: x.rkey, event: 'tool result', add: (into) => void into.results.push(x) })),
    ...requests.map((q): Item => ({ rkey: q.rkey, event: 'ask', add: (into) => void into.requests.push(q) })),
    ...approvals.map((a): Item => ({ rkey: `${a.rkey}~answer`, event: 'answer', add: (into) => void into.approvals.push(a) })),
    ...wakeups.map((w): Item => ({ rkey: w.rkey, event: 'wakeup', add: (into) => void into.wakeups.push(w) })),
    ...summaries.map((s): Item => ({ rkey: s.rkey, event: 'summary', add: (into) => void into.summaries.push(s) })),
  ].sort((a, b) => a.rkey.localeCompare(b.rkey))
  const into: AgentRecords = { threads: [], messages: [], calls: [], results: [], requests: [], approvals: [], wakeups: [], summaries: [] }
  return items.map((it) => {
    it.add(into)
    return { rkey: it.rkey.replace(/~answer$/, ''), event: it.event, phase: phaseOf(into, thread, at) }
  })
}

export interface LifecycleView {
  agent?: string
  thread?: string
  rows?: LifecycleRow[]
  /** Why there are no rows for the asked thread. */
  missing?: string
}

const CSS =
  '<style>.lc-chart{overflow-x:auto;margin:1.5rem 0}.lifecycle{width:100%;min-width:560px;height:auto;display:block}.lifecycle .edge{fill:none;stroke:var(--muted);stroke-width:1.5}' +
  '.lifecycle marker path{fill:var(--muted)}.lifecycle .lbl{font-size:11px;fill:var(--fg);text-anchor:middle;paint-order:stroke;stroke:var(--bg);stroke-width:5px;stroke-linejoin:round}' +
  '.lifecycle rect{fill:var(--bg);stroke:var(--fg);stroke-width:1.5}.lifecycle .any rect{stroke-dasharray:5 4}.lifecycle .now rect{fill:var(--fg)}.lifecycle .now text{fill:var(--bg)}' +
  '.lifecycle .name{font-size:14px;font-weight:600;fill:var(--fg);text-anchor:middle}.lifecycle .what{font-size:10px;fill:var(--muted);text-anchor:middle}' +
  '.lc-form{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;max-width:40rem}.lc-form input{flex:1 1 12rem}' +
  '.lc-log{border-collapse:collapse;font-size:.875rem}.lc-log td,.lc-log th{padding:.4rem 1rem .4rem 0;text-align:left;border-bottom:1px solid var(--line)}.lc-log code{font-size:.8125rem}</style>'

export function lifecyclePage(v: LifecycleView): Page {
  const current = v.rows?.at(-1)?.phase
  const log = v.rows
    ? v.rows.length
      ? `<table class="lc-log"><thead><tr><th>Record</th><th>Written</th><th>Phase after</th></tr></thead><tbody>${v.rows.map((r) => `<tr><td><code>${esc(r.rkey)}</code></td><td>${esc(r.event)}</td><td>${esc(r.phase)}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">No records in this thread.</p>'
    : v.missing
      ? `<p class="muted">${esc(v.missing)}</p>`
      : ''
  return page(
    200,
    'Run lifecycle · Admin · Languid',
    CSS +
      '<h1>Run lifecycle</h1><p><a href="/admin">Admin</a></p>' +
      `<form class="lc-form" method="get" action="/admin/lifecycle"><input type="text" name="agent" placeholder="Agent" aria-label="Agent" value="${esc(v.agent ?? '')}" autocomplete="off"><input type="text" name="thread" placeholder="Thread" aria-label="Thread" value="${esc(v.thread ?? '')}" autocomplete="off"><button class="small">Show</button></form>` +
      `<div class="lc-chart">${statechartSvg(current)}</div>` +
      log +
      `<details><summary>Mermaid</summary><pre>${esc(statechart(current))}</pre></details>`,
    { wide: true },
  )
}
