// Export a Letta agent through its API into a folder `languid agent import` reads (letta-export/1:
// agent.json, blocks.json, conversations.json, messages.jsonl, passages.jsonl, manifest.json).
//
// Letta's API needs care (docs/site/import.md):
// - Cursors are inclusive: `after=<id>` returns that row again. A listing ends when a page brings
//   nothing new, never when the cursor stops moving.
// - A malformed stored tool call or return fails every page holding it with 400 "Invalid tool call:"
//   or "Invalid tool return:". So the history is listed whole first; if that fails, it's listed
//   without tool returns (which pages cleanly), and each tool call's return is fetched on its own:
//   the first tool_return_message after the call, narrowed to the very next row on a 400, whose
//   error body holds the stored payload. That payload is kept as a return marked letta_damaged.
// - A reasoning message and its tool call share an id: rows are told apart by (id, message_type).
// - Archives, folders, steps and the agent-file export are gone (404/410): not read.
// Per-call returns are cached in the folder as they arrive, so a stopped export resumes.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ofTotal, type Progress } from './cli-progress.ts'
import type { LettaRow } from './letta-import.ts'

export const LETTA_URL = 'https://api.letta.com'
const WITHOUT_RETURNS = ['system_message', 'user_message', 'assistant_message', 'reasoning_message', 'hidden_reasoning_message', 'tool_call_message', 'approval_request_message', 'approval_response_message', 'summary_message', 'event_message']
const MALFORMED = /Invalid tool (call|return):/
/** Letta credentials a saved agent state may hold: never written to the export. */
const SECRET_FIELDS = ['secrets', 'tool_exec_environment_variables', 'memory_variables']

export class LettaError extends Error {
  status: number
  body: string
  constructor(path: string, status: number, body: string) {
    super(`Letta ${path.split('?')[0]}: HTTP ${status}`)
    this.status = status
    this.body = body
  }
}

type Query = Record<string, string | number | boolean | string[] | undefined>

export interface LettaApi {
  get<T>(path: string, query?: Query): Promise<T>
}

/** Letta's REST API with retries on 429 and 5xx. The key goes only in the Authorization header. */
export function lettaApi(apiKey: string, base = LETTA_URL): LettaApi {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  return {
    async get<T>(path: string, query: Query = {}) {
      const q = new URLSearchParams()
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined) continue
        for (const one of Array.isArray(v) ? v : [v]) q.append(k, String(one))
      }
      const url = `${base.replace(/\/$/, '')}${path}${q.size ? `?${q}` : ''}`
      for (let attempt = 0; ; attempt++) {
        const r = await fetch(url, { headers: { authorization: `Bearer ${apiKey}` }, redirect: 'error', signal: AbortSignal.timeout(120_000) }).catch((e) => {
          console.warn(`letta-export: fetch failed (attempt ${attempt + 1}): ${e instanceof Error ? e.message : e}`)
          return null
        })
        if (!r || ([429, 500, 502, 503, 504].includes(r.status) && attempt < 6)) {
          await r?.body?.cancel()
          await sleep(Math.min(60_000, Number(r?.headers.get('retry-after') ?? 0) * 1000 || 1000 * 2 ** attempt))
          continue
        }
        const text = await r.text()
        if (!r.ok) throw new LettaError(path, r.status, text.slice(0, 4000))
        return JSON.parse(text) as T
      }
    },
  }
}

const rowKey = (m: LettaRow) => `${m.id}/${m.message_type}`

/** Every row of a listing, oldest first, following inclusive `after` cursors until a page adds nothing. */
export async function listAll<T extends { id?: string }>(api: LettaApi, path: string, query: Query, key: (r: T) => string = (r) => String(r.id), onPage?: (rows: number) => void): Promise<T[]> {
  const seen = new Set<string>()
  const out: T[] = []
  let after: string | undefined
  for (;;) {
    const page = await api.get<T[]>(path, { ...query, limit: 100, after })
    if (!Array.isArray(page) || !page.length) return out
    const fresh = page.filter((r) => !seen.has(key(r)))
    if (!fresh.length) return out
    for (const r of fresh) {
      seen.add(key(r))
      out.push(r)
    }
    onPage?.(out.length)
    after = page.at(-1)!.id
  }
}

/** Messages in one history, listed whole; undefined when a malformed record stops the listing. */
async function listWhole(api: LettaApi, path: string, query: Query, onPage?: (rows: number) => void): Promise<LettaRow[] | undefined> {
  try {
    return await listAll<LettaRow>(api, path, { ...query, order: 'asc', include_err: true }, rowKey, onPage)
  } catch (e) {
    if (e instanceof LettaError && e.status === 400 && MALFORMED.test(e.body)) return undefined
    throw e
  }
}

/** The return for one tool call: the next tool_return_message after its message, or Letta's stored payload when it refuses to render it. */
async function returnFor(api: LettaApi, path: string, query: Query, call: LettaRow, ids: string[]): Promise<LettaRow[]> {
  const ask = (limit: number) => api.get<LettaRow[]>(path, { ...query, after: call.id, limit, order: 'asc', include_err: true, include_return_message_types: 'tool_return_message' })
  const mine = (rows: LettaRow[]) => rows.filter((r) => ids.includes(String(r.tool_call_id)) || (r.tool_returns ?? []).some((t) => ids.includes(String(t.tool_call_id))))
  let failure: LettaError | undefined
  for (const limit of [3, 1, 20]) {
    try {
      const got = mine(await ask(limit))
      if (got.length) return got
      failure = undefined
    } catch (e) {
      if (!(e instanceof LettaError) || e.status !== 400 || !MALFORMED.test(e.body)) throw e
      failure = e
      // A 400 at 3 may be a later row's; at 1 it is the row right after this call.
      if (limit === 1) break
    }
  }
  if (!failure) return []
  let error = failure.body
  try {
    error = String(JSON.parse(failure.body)?.error ?? failure.body)
  } catch {
    // Not JSON: kept as it came.
  }
  let payload: LettaRow = {}
  const stored = /^Invalid tool return: (.*)$/s.exec(error)?.[1]
  try {
    payload = stored ? JSON.parse(stored) : {}
  } catch {
    payload = { tool_return: stored }
  }
  return ids.map((id) => ({ id: `letta-damaged-${id}`, message_type: 'tool_return_message', date: call.date, tool_call_id: id, status: payload.status ?? 'error', tool_return: payload.tool_return ?? '', stdout: payload.stdout ?? null, stderr: payload.stderr ?? null, letta_damaged: true, letta_error: error } as LettaRow))
}

const callIds = (m: LettaRow) => [...new Set([m.tool_call?.tool_call_id, ...(m.tool_calls ?? []).map((c) => c.tool_call_id)].filter((x): x is string => !!x))]

/** One history (the agent's own, or a conversation's), oldest first, with every tool call's return. */
async function history(api: LettaApi, path: string, query: Query, cachePath: string, p: Progress, concurrency: number, label: string): Promise<{ rows: LettaRow[]; perCall: number; damaged: number }> {
  const print = p.line
  const whole = await listWhole(api, path, query, (n) => p.step(`${label}: ${n.toLocaleString('en-US')} messages read`))
  if (whole) {
    p.line(`${label}: ${whole.length.toLocaleString('en-US')} messages`)
    return { rows: whole, perCall: 0, damaged: 0 }
  }
  print(`${label}: Letta refuses to list some damaged tool results, so reading the messages again without them, then each tool result on its own`)
  const rows = await listAll<LettaRow>(api, path, { ...query, order: 'asc', include_err: true, include_return_message_types: WITHOUT_RETURNS }, rowKey, (n) => p.step(`${label}: ${n.toLocaleString('en-US')} messages read (without tool results)`))
  p.line(`${label}: ${rows.length.toLocaleString('en-US')} messages without tool results`)
  // Returns fetched by an earlier, stopped run.
  const cached = new Map<string, LettaRow[]>()
  if (existsSync(cachePath)) {
    for (const line of readFileSync(cachePath, 'utf8').split('\n')) {
      if (!line) continue
      const r = JSON.parse(line) as { call: string; returns: LettaRow[] }
      cached.set(r.call, r.returns)
    }
  }
  const calls = rows.filter((m) => (m.message_type === 'tool_call_message' || m.message_type === 'approval_request_message') && callIds(m).length)
  const todo = calls.filter((c) => !cached.has(String(c.id)))
  if (cached.size) print(`${cached.size.toLocaleString('en-US')} tool returns already fetched`)
  let next = 0
  let done = 0
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < todo.length) {
        const call = todo[next++]
        const returns = await returnFor(api, path, query, call, callIds(call))
        cached.set(String(call.id), returns)
        appendFileSync(cachePath, JSON.stringify({ call: call.id, returns }) + '\n')
        p.step(`${label}: tool results ${ofTotal(++done, todo.length)}`)
      }
    }),
  )
  let damaged = 0
  const seen = new Set(rows.map(rowKey))
  for (const returns of cached.values()) {
    for (const r of returns) {
      if (seen.has(rowKey(r))) continue
      seen.add(rowKey(r))
      if (r.letta_damaged) damaged++
      rows.push(r)
    }
  }
  if (todo.length) p.line(`${label}: ${todo.length.toLocaleString('en-US')} tool results read one by one${damaged ? `, ${damaged.toLocaleString('en-US')} stored damaged in Letta` : ''}`)
  return { rows, perCall: todo.length, damaged }
}

/** Oldest first; within one time, Letta's sequence, with a tool return after its call. */
const RANK: Record<string, number> = { system_message: 0, user_message: 1, reasoning_message: 2, hidden_reasoning_message: 2, assistant_message: 3, approval_request_message: 4, tool_call_message: 4, approval_response_message: 5, tool_return_message: 6 }
export function sortRows(rows: (LettaRow & { seq_id?: number })[]) {
  const d = (r: LettaRow) => String(r.date ?? '')
  return rows.sort((a, b) => (d(a) < d(b) ? -1 : d(a) > d(b) ? 1 : (a.seq_id ?? 0) - (b.seq_id ?? 0) || (RANK[a.message_type ?? ''] ?? 9) - (RANK[b.message_type ?? ''] ?? 9)))
}

export async function exportLetta(api: LettaApi, agentId: string, dir: string, print: ((line: string) => void) | Progress, opts: { concurrency?: number } = {}) {
  const p: Progress = typeof print === 'function' ? { step: () => undefined, line: print, done: () => undefined } : print
  if (!/^agent-[0-9a-f-]+$/.test(agentId)) throw new Error('a Letta agent id looks like agent-…')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const concurrency = opts.concurrency ?? 8
  const agent = await api.get<Record<string, unknown>>(`/v1/agents/${agentId}`, { include: ['agent.tools', 'agent.blocks', 'agent.sources', 'agent.tags', 'agent.identities'] })
  for (const k of SECRET_FIELDS) delete agent[k]
  p.line(`exporting ${String(agent.name ?? agentId)} (${agentId}) from Letta into ${dir}`)
  p.step('reading memory blocks')
  let blocks = ((agent.memory as { blocks?: LettaRow[] } | undefined)?.blocks ?? (agent.blocks as LettaRow[] | undefined) ?? []) as LettaRow[]
  if (!blocks.length) blocks = await listAll<LettaRow>(api, `/v1/agents/${agentId}/core-memory/blocks`, {})
  const passages = await listAll<LettaRow>(api, `/v1/agents/${agentId}/archival-memory`, { ascending: true }, undefined, (n) => p.step(`archival memory: ${n.toLocaleString('en-US')} passages read`))
  p.line(`memory: ${blocks.length.toLocaleString('en-US')} blocks, ${passages.length.toLocaleString('en-US')} archival passages`)
  p.step('listing conversations')
  const conversations = await listAll<{ id?: string; name?: string }>(api, '/v1/conversations/', { agent_id: agentId, archive_status: 'all', order_by: 'created_at', include_hidden: true }).catch((e) => {
    if (e instanceof LettaError && (e.status === 404 || e.status === 410)) return []
    throw e
  })
  const messages = new Map<string, LettaRow & { conversation_id?: string }>()
  let perCall = 0
  let damaged = 0
  if (conversations.length) p.line(`${conversations.length.toLocaleString('en-US')} conversations besides the main history`)
  const own = await history(api, `/v1/agents/${agentId}/messages`, {}, join(dir, '.returns-default.jsonl'), p, concurrency, 'main history')
  for (const m of own.rows) messages.set(rowKey(m), { ...m, conversation_id: 'default' })
  perCall += own.perCall
  damaged += own.damaged
  for (const [i, c] of conversations.entries()) {
    if (!c.id) continue
    const h = await history(api, `/v1/conversations/${c.id}/messages`, {}, join(dir, `.returns-${c.id}.jsonl`), p, concurrency, `conversation ${i + 1} of ${conversations.length}${c.name ? ` (${String(c.name).slice(0, 40)})` : ''}`)
    for (const m of h.rows) messages.set(rowKey(m), { ...m, conversation_id: c.id })
    perCall += h.perCall
    damaged += h.damaged
  }
  p.step(`saving the export to ${dir}`)
  const rows = sortRows([...messages.values()])
  writeFileSync(join(dir, 'agent.json'), JSON.stringify(agent, null, 2) + '\n', { mode: 0o600 })
  writeFileSync(join(dir, 'blocks.json'), JSON.stringify(blocks, null, 2) + '\n', { mode: 0o600 })
  writeFileSync(join(dir, 'conversations.json'), JSON.stringify(conversations, null, 2) + '\n', { mode: 0o600 })
  writeFileSync(join(dir, 'messages.jsonl'), rows.map((m) => JSON.stringify(m)).join('\n') + (rows.length ? '\n' : ''), { mode: 0o600 })
  const byDate = [...passages].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  writeFileSync(join(dir, 'passages.jsonl'), byDate.map((p) => JSON.stringify(p)).join('\n') + (byDate.length ? '\n' : ''), { mode: 0o600 })
  const manifest = { format: 'letta-export/1', agent_id: agentId, name: agent.name, created_at: new Date().toISOString(), messages: rows.length, first: rows[0]?.date, last: rows.at(-1)?.date, tool_returns_fetched_per_call: perCall, damaged_tool_returns: damaged, passages: passages.length, blocks: blocks.length, conversations: conversations.length }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
  p.done()
  return manifest
}
