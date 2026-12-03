// Export a Letta agent through its API into a folder `languid agent import` reads (letta-export/1:
// agent.json, blocks.json, conversations.json, messages.jsonl, passages.jsonl, manifest.json).
//
// Letta's API needs care (docs/site/import-letta.md):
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
        const r = await fetch(url, { headers: { authorization: `Bearer ${apiKey}` }, redirect: 'error', signal: AbortSignal.timeout(120_000) }).catch(() => null)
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
export async function listAll<T extends { id?: string }>(api: LettaApi, path: string, query: Query, key: (r: T) => string = (r) => String(r.id)): Promise<T[]> {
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
    after = page.at(-1)!.id
  }
}

/** Messages in one history, listed whole; undefined when a malformed record stops the listing. */
async function listWhole(api: LettaApi, path: string, query: Query): Promise<LettaRow[] | undefined> {
  try {
    return await listAll<LettaRow>(api, path, { ...query, order: 'asc', include_err: true }, rowKey)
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
async function history(api: LettaApi, path: string, query: Query, cachePath: string, print: (l: string) => void, concurrency: number): Promise<{ rows: LettaRow[]; perCall: number; damaged: number }> {
  const whole = await listWhole(api, path, query)
  if (whole) return { rows: whole, perCall: 0, damaged: 0 }
  print(`${path}: Letta refuses to list some stored tool records; listing without tool returns, then each return on its own`)
  const rows = await listAll<LettaRow>(api, path, { ...query, order: 'asc', include_err: true, include_return_message_types: WITHOUT_RETURNS }, rowKey)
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
        if (++done % 1000 === 0) print(`tool returns: ${done.toLocaleString('en-US')} of ${todo.length.toLocaleString('en-US')}`)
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
  return { rows, perCall: todo.length, damaged }
}

/** Oldest first; within one time, Letta's sequence, with a tool return after its call. */
const RANK: Record<string, number> = { system_message: 0, user_message: 1, reasoning_message: 2, hidden_reasoning_message: 2, assistant_message: 3, approval_request_message: 4, tool_call_message: 4, approval_response_message: 5, tool_return_message: 6 }
export function sortRows(rows: (LettaRow & { seq_id?: number })[]) {
  const d = (r: LettaRow) => String(r.date ?? '')
  return rows.sort((a, b) => (d(a) < d(b) ? -1 : d(a) > d(b) ? 1 : (a.seq_id ?? 0) - (b.seq_id ?? 0) || (RANK[a.message_type ?? ''] ?? 9) - (RANK[b.message_type ?? ''] ?? 9)))
}

export async function exportLetta(api: LettaApi, agentId: string, dir: string, print: (line: string) => void, opts: { concurrency?: number } = {}) {
  if (!/^agent-[0-9a-f-]+$/.test(agentId)) throw new Error('a Letta agent id looks like agent-…')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const concurrency = opts.concurrency ?? 8
  const agent = await api.get<Record<string, unknown>>(`/v1/agents/${agentId}`, { include: ['agent.tools', 'agent.blocks', 'agent.sources', 'agent.tags', 'agent.identities'] })
  for (const k of SECRET_FIELDS) delete agent[k]
  print(`exporting ${String(agent.name ?? agentId)} from Letta`)
  let blocks = ((agent.memory as { blocks?: LettaRow[] } | undefined)?.blocks ?? (agent.blocks as LettaRow[] | undefined) ?? []) as LettaRow[]
  if (!blocks.length) blocks = await listAll<LettaRow>(api, `/v1/agents/${agentId}/core-memory/blocks`, {})
  const passages = await listAll<LettaRow>(api, `/v1/agents/${agentId}/archival-memory`, { ascending: true })
  print(`${blocks.length.toLocaleString('en-US')} blocks, ${passages.length.toLocaleString('en-US')} archival passages`)
  const conversations = await listAll<{ id?: string; name?: string }>(api, '/v1/conversations/', { agent_id: agentId, archive_status: 'all', order_by: 'created_at', include_hidden: true }).catch((e) => {
    if (e instanceof LettaError && (e.status === 404 || e.status === 410)) return []
    throw e
  })
  const messages = new Map<string, LettaRow & { conversation_id?: string }>()
  let perCall = 0
  let damaged = 0
  const own = await history(api, `/v1/agents/${agentId}/messages`, {}, join(dir, '.returns-default.jsonl'), print, concurrency)
  for (const m of own.rows) messages.set(rowKey(m), { ...m, conversation_id: 'default' })
  perCall += own.perCall
  damaged += own.damaged
  for (const c of conversations) {
    if (!c.id) continue
    const h = await history(api, `/v1/conversations/${c.id}/messages`, {}, join(dir, `.returns-${c.id}.jsonl`), print, concurrency)
    for (const m of h.rows) messages.set(rowKey(m), { ...m, conversation_id: c.id })
    perCall += h.perCall
    damaged += h.damaged
  }
  const rows = sortRows([...messages.values()])
  writeFileSync(join(dir, 'agent.json'), JSON.stringify(agent, null, 2) + '\n', { mode: 0o600 })
  writeFileSync(join(dir, 'blocks.json'), JSON.stringify(blocks, null, 2) + '\n', { mode: 0o600 })
  writeFileSync(join(dir, 'conversations.json'), JSON.stringify(conversations, null, 2) + '\n', { mode: 0o600 })
  writeFileSync(join(dir, 'messages.jsonl'), rows.map((m) => JSON.stringify(m)).join('\n') + (rows.length ? '\n' : ''), { mode: 0o600 })
  const byDate = [...passages].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  writeFileSync(join(dir, 'passages.jsonl'), byDate.map((p) => JSON.stringify(p)).join('\n') + (byDate.length ? '\n' : ''), { mode: 0o600 })
  const manifest = { format: 'letta-export/1', agent_id: agentId, name: agent.name, created_at: new Date().toISOString(), messages: rows.length, first: rows[0]?.date, last: rows.at(-1)?.date, tool_returns_fetched_per_call: perCall, damaged_tool_returns: damaged, passages: passages.length, blocks: blocks.length, conversations: conversations.length }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 })
  return manifest
}
