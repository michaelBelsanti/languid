// Agents (`/agents`): every agent of the owner's as one table, the second rung of the ladder (Cameron, 2026-12-16: "people
// like Max who may have, like, thousands of agents ... need more of a tabular view"; You → Agents → one agent → one thing).
// Server-rendered and paged: a search, filters for state, model and group, any column to sort by, PAGE_SIZE rows a page.
// Each row opens the agent's Settings. Checkboxes and one bulk bar for the safe changes only (Change model, Pause, Resume,
// Add to group); anything else in bulk, and anything that deletes, is the CLI's (`languid agent …`). Built from what the
// service has in memory (state, loaded stores, usage, the groups index): no read per row.

import { CHEVRON, KIT_CSS } from './ui-kit.ts'
import { agentBase, ago, esc, page, toast, type Page } from './web.ts'

export const PAGE_SIZE = 100
export const AGENTS_PATH = '/agents'

export type AgentRowState = 'running' | 'waiting' | 'idle' | 'paused'
export const STATE_WORD: Record<AgentRowState, string> = { running: 'Working', waiting: 'Needs you', idle: 'Idle', paused: 'Paused' }

export interface AgentRow {
  name: string
  label: string
  handle: string
  state: AgentRowState
  /** `provider/model`, as far as the service knows without reading the agent (its loaded config, else its last call). */
  model?: string
  /** The model's name to show. */
  modelName?: string
  lastActive?: string
  spendUsd: number
  groups: { handle: string; label: string }[]
}

export type SortKey = 'agent' | 'state' | 'model' | 'active' | 'spend' | 'group'
const SORTS: [SortKey, string][] = [
  ['agent', 'Agent'],
  ['state', 'State'],
  ['model', 'Model'],
  ['active', 'Last active'],
  ['spend', 'Spend 30 days'],
  ['group', 'Group'],
]

export interface AgentsQuery {
  q: string
  state: AgentRowState | ''
  model: string
  group: string
  sort: SortKey
  dir: 'asc' | 'desc'
  page: number
}

/** The page's query from its address, with defaults: newest activity first. */
export function agentsQuery(url: URL): AgentsQuery {
  const p = url.searchParams
  const sort = SORTS.some(([k]) => k === p.get('sort')) ? (p.get('sort') as SortKey) : 'active'
  const state = (['running', 'waiting', 'idle', 'paused'] as const).find((s) => s === p.get('state')) ?? ''
  const n = Number.parseInt(p.get('page') ?? '1', 10)
  return {
    q: (p.get('q') ?? '').trim().slice(0, 200),
    state,
    model: (p.get('model') ?? '').slice(0, 200),
    group: (p.get('group') ?? '').slice(0, 253),
    sort,
    dir: p.get('dir') === 'asc' ? 'asc' : p.get('dir') === 'desc' ? 'desc' : sort === 'agent' || sort === 'group' || sort === 'model' ? 'asc' : 'desc',
    page: Number.isFinite(n) && n > 0 ? n : 1,
  }
}

/** The rows the query asks for, in its order: the filtered total and the page's slice. */
export function agentsSlice(rows: AgentRow[], q: AgentsQuery): { total: number; pages: number; rows: AgentRow[] } {
  const needle = q.q.toLowerCase()
  const kept = rows.filter(
    (r) =>
      (!needle || r.label.toLowerCase().includes(needle) || r.handle.toLowerCase().includes(needle) || r.name.toLowerCase().includes(needle)) &&
      (!q.state || r.state === q.state) &&
      (!q.model || r.model === q.model) &&
      (!q.group || r.groups.some((g) => g.handle === q.group)),
  )
  const key = (r: AgentRow): string | number =>
    q.sort === 'agent' ? r.label.toLowerCase() : q.sort === 'state' ? r.state : q.sort === 'model' ? (r.modelName ?? r.model ?? '') : q.sort === 'active' ? (r.lastActive ?? '') : q.sort === 'spend' ? r.spendUsd : (r.groups[0]?.label ?? '').toLowerCase()
  const sign = q.dir === 'asc' ? 1 : -1
  kept.sort((a, b) => {
    const x = key(a)
    const y = key(b)
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
    return c * sign || a.label.localeCompare(b.label)
  })
  const pages = Math.max(1, Math.ceil(kept.length / PAGE_SIZE))
  const at = Math.min(q.page, pages)
  return { total: kept.length, pages, rows: kept.slice((at - 1) * PAGE_SIZE, at * PAGE_SIZE) }
}

export interface AgentsView {
  rows: AgentRow[]
  query: AgentsQuery
  /** Models the owner can switch agents to, for the bulk bar: [provider/id, name]. */
  models: [string, string][]
  /** Groups the owner's agents are in, for the filter: [handle, label]. */
  groups: [string, string][]
  now?: number
  notice?: { text: string; error?: boolean }
}

const CSS =
  '<style>' +
  '.ag-bar{display:flex;flex-wrap:wrap;gap:var(--s-2);align-items:center;margin:0 0 var(--s-4)}' +
  '.ag-bar input[type=search]{flex:1 1 14rem;min-width:0}.ag-bar select{flex:0 1 auto;min-width:0;max-width:14rem}' +
  '.ag-wrap{overflow-x:auto;margin:0 calc(-1 * var(--s-2))}' +
  'table.agt{width:100%;border-collapse:collapse;font-size:var(--t-sm);font-variant-numeric:tabular-nums}' +
  'table.agt th{text-align:left;font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);padding:var(--s-2);border-bottom:var(--hairline) solid var(--hair);white-space:nowrap}' +
  'table.agt th a{color:inherit;text-decoration:none}table.agt th a:hover{color:var(--fg)}table.agt th a[aria-sort]{color:var(--fg)}' +
  'table.agt td{padding:var(--s-2);border-bottom:var(--hairline) solid var(--hair);vertical-align:middle;white-space:nowrap}' +
  'table.agt tr:hover td{background:var(--tint)}' +
  'table.agt td.who{white-space:normal;min-width:12rem}table.agt td.who a{color:var(--fg);text-decoration:none;display:block}table.agt td.who a:hover b{text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}' +
  'table.agt td.who b{font-weight:var(--w-regular);font-size:var(--t-md)}table.agt td.who small{display:block;color:var(--muted)}' +
  'table.agt .num{text-align:right}table.agt td.sel,table.agt th.sel{width:1.5rem}table.agt input[type=checkbox]{margin:0}' +
  'table.agt .st{color:var(--muted)}table.agt .st.waiting,table.agt .st.running{color:var(--fg)}' +
  'table.agt .chev{width:1rem}table.agt .k-chev{width:1rem;height:1rem;color:var(--faint)}' +
  '.ag-bulk{display:flex;flex-wrap:wrap;gap:var(--s-2);align-items:center;margin:var(--s-3) 0 0;padding:var(--s-2) 0}' +
  '.ag-bulk select,.ag-bulk input{min-width:0;max-width:14rem}' +
  '.ag-pages{display:flex;gap:var(--s-3);align-items:center;margin:var(--s-4) 0 0;font-size:var(--t-sm);color:var(--muted)}' +
  '@media(max-width:47.99rem){table.agt .opt{display:none}}' +
  '</style>'

const money = (usd: number) => (usd >= 100 ? `$${usd.toFixed(0)}` : `$${usd.toFixed(2)}`)

export function agentsPage(v: AgentsView): Page {
  const q = v.query
  const slice = agentsSlice(v.rows, q)
  const at = Math.min(q.page, slice.pages)
  const href = (over: Partial<AgentsQuery>) => {
    const n = { ...q, ...over }
    const p = new URLSearchParams()
    if (n.q) p.set('q', n.q)
    if (n.state) p.set('state', n.state)
    if (n.model) p.set('model', n.model)
    if (n.group) p.set('group', n.group)
    if (n.sort !== 'active') p.set('sort', n.sort)
    if (over.sort || n.dir !== agentsQuery(new URL(`http://x/?sort=${n.sort}`)).dir) p.set('dir', n.dir)
    if (n.page > 1) p.set('page', String(n.page))
    const s = p.toString()
    return s ? `${AGENTS_PATH}?${s}` : AGENTS_PATH
  }
  const opt = (value: string, label: string, on: boolean) => `<option value="${esc(value)}"${on ? ' selected' : ''}>${esc(label)}</option>`
  const modelsSeen = [...new Map(v.rows.filter((r) => r.model).map((r) => [r.model!, r.modelName ?? r.model!])).entries()].sort((a, b) => a[1].localeCompare(b[1]))
  const filters =
    `<form class="ag-bar" method="get" action="${AGENTS_PATH}" role="search">` +
    `<input type="search" id="ag-q" name="q" value="${esc(q.q)}" placeholder="Search agents" aria-label="Search agents" autocomplete="off" spellcheck="false">` +
    `<select id="ag-state" name="state" aria-label="State">${opt('', 'Any state', !q.state)}${(['running', 'waiting', 'idle', 'paused'] as const).map((s) => opt(s, STATE_WORD[s], q.state === s)).join('')}</select>` +
    `<select id="ag-model" name="model" aria-label="Model">${opt('', 'Any model', !q.model)}${modelsSeen.map(([id, name]) => opt(id, name, q.model === id)).join('')}</select>` +
    (v.groups.length ? `<select id="ag-group" name="group" aria-label="Group">${opt('', 'Any group', !q.group)}${v.groups.map(([h, l]) => opt(h, l, q.group === h)).join('')}</select>` : '') +
    (q.sort !== 'active' ? `<input type="hidden" name="sort" value="${q.sort}"><input type="hidden" name="dir" value="${q.dir}">` : '') +
    `<button class="small">Filter</button></form>`
  const th = (k: SortKey, label: string, cls = '') => {
    const on = q.sort === k
    const dir = on && q.dir === 'desc' ? 'asc' : on ? 'desc' : undefined
    return `<th${cls ? ` class="${cls}"` : ''}><a href="${esc(href({ sort: k, page: 1, ...(dir ? { dir } : { dir: k === 'agent' || k === 'group' || k === 'model' ? 'asc' : 'desc' }) }))}"${on ? ` aria-sort="${q.dir === 'asc' ? 'ascending' : 'descending'}"` : ''}>${esc(label)}${on ? (q.dir === 'asc' ? ' ↑' : ' ↓') : ''}</a></th>`
  }
  const row = (r: AgentRow) =>
    `<tr><td class="sel"><input type="checkbox" name="agent" value="${esc(r.name)}" form="ag-bulk" aria-label="Select ${esc(r.label)}"></td>` +
    `<td class="who"><a href="${esc(agentBase(r.name))}/settings"><b>${esc(r.label)}</b>${r.handle !== r.label ? `<small>${esc(r.handle)}</small>` : ''}</a></td>` +
    `<td><span class="st ${r.state}">${STATE_WORD[r.state]}</span></td>` +
    `<td class="opt">${esc(r.modelName ?? r.model ?? '')}</td>` +
    `<td class="opt">${r.lastActive ? `<time datetime="${esc(r.lastActive)}">${esc(ago(r.lastActive, v.now))}</time>` : ''}</td>` +
    `<td class="num opt">${money(r.spendUsd)}</td>` +
    `<td class="opt">${esc(r.groups.map((g) => g.label).join(', '))}</td>` +
    `<td class="chev">${CHEVRON}</td></tr>`
  const table = slice.rows.length
    ? `<div class="ag-wrap"><table class="agt"><thead><tr><th class="sel" aria-label="Select"></th>${SORTS.map(([k, l]) => th(k, l, k === 'agent' || k === 'state' ? '' : k === 'spend' ? 'num opt' : 'opt')).join('')}<th></th></tr></thead><tbody>${slice.rows.map(row).join('')}</tbody></table></div>`
    : `<p class="k-empty">${v.rows.length ? 'No agents match.' : 'No agents yet.'}</p>`
  const bulk =
    `<form id="ag-bulk" class="ag-bulk" method="post" action="${AGENTS_PATH}"><input type="hidden" name="back" value="${esc(href({}))}">` +
    `<select id="ag-to-model" name="model" aria-label="Model to switch to">${opt('', 'Change model to…', true)}${v.models.map(([id, name]) => opt(id, name, false)).join('')}</select>` +
    `<button class="small" name="action" value="model">Change model</button>` +
    `<button class="small" name="action" value="pause">Pause</button><button class="small" name="action" value="resume">Resume</button>` +
    `<input id="ag-to-group" name="group" placeholder="Group handle" aria-label="Group to add the selected agents to" autocomplete="off" spellcheck="false">` +
    `<button class="small" name="action" value="group">Add to group</button></form>`
  const pages =
    slice.pages > 1
      ? `<nav class="ag-pages" aria-label="Pages">${at > 1 ? `<a href="${esc(href({ page: at - 1 }))}">Previous</a>` : ''}<span>Page ${at} of ${slice.pages} · ${slice.total.toLocaleString('en-US')} agents</span>${at < slice.pages ? `<a href="${esc(href({ page: at + 1 }))}">Next</a>` : ''}</nav>`
      : `<p class="ag-pages">${slice.total.toLocaleString('en-US')} agent${slice.total === 1 ? '' : 's'}</p>`
  return page(
    200,
    'Agents · Languid',
    KIT_CSS +
      CSS +
      `<div class="k-head"><div><h1>Agents</h1></div><div class="k-acts"><a class="k-btn k-primary" href="/agents/new">New agent</a></div></div>` +
      toast(v.notice) +
      filters +
      table +
      (slice.rows.length ? bulk : '') +
      pages,
    { path: AGENTS_PATH, app: true },
  )
}
