// Bring a whole Letta agent over through Letta's API (`languid import letta agent-…`), streamed: each page Letta
// lists is converted (src/letta-import.ts) and sent with ai.languid.agent.importRecords as it comes, so memory stays
// flat however long the history is (Co: 1,220 conversations and over 124,000 messages ran Node out of a 4 GB heap
// when the whole history was held first, 2026-12-11).
//
// Letta's API needs care (docs/site/import.md):
// - Cursors are inclusive: `after=<id>` returns that row again. A listing ends when a page brings
//   nothing new, never when the cursor stops moving.
// - A malformed stored tool call or return fails every page holding it with 400 "Invalid tool call:"
//   or "Invalid tool return:". Such a page is listed again without tool returns (which pages cleanly),
//   and each of its tool calls' return is fetched on its own: the first tool_return_message after the
//   call, narrowed to the very next row on a 400, whose error body holds the stored payload. That
//   payload is kept as a return marked letta_damaged.
// - A reasoning message and its tool call share an id: rows are told apart by (id, message_type).
// - Archives, folders, steps and the agent-file export are gone (404/410): not read.
//
// Resuming: every row read is appended to a file per history under ~/.languid/letta/<agent id>/, with the cursor
// it reached. A run that stops (a dropped connection, Ctrl-C, a crash) reads those files again on the next run,
// which makes the same writes in the same batches; the batches already sent are skipped, and Letta is asked only
// for what comes after the saved cursor. Nothing goes in the working directory.

import { appendFileSync, createReadStream, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { ofTotal, type Progress } from './cli-progress.ts'
import { LettaConverter, type ImportWrite, type LettaRow } from './letta-import.ts'
import { plural, readJson, RecordSender, type ImportTarget } from './letta-import-cli.ts'
import { dropped } from './dropped.ts'

export const LETTA_URL = 'https://api.letta.com'
export const WITHOUT_RETURNS = ['system_message', 'user_message', 'assistant_message', 'reasoning_message', 'hidden_reasoning_message', 'tool_call_message', 'approval_request_message', 'approval_response_message', 'summary_message', 'event_message']
export const MALFORMED = /Invalid tool (call|return):/
/** Letta credentials a saved agent state may hold: never written to the export. */
export const SECRET_FIELDS = ['secrets', 'tool_exec_environment_variables', 'memory_variables']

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

/** Letta's REST API with retries on 429 and 5xx. The key goes only in the Authorization header, left out when empty (a server you run with no password). */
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
        const r = await fetch(url, { headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {}, redirect: 'error', signal: AbortSignal.timeout(120_000) }).catch((e) => {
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

export const rowKey = (m: LettaRow) => `${m.id}/${m.message_type}`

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

/** The return for one tool call: the next tool_return_message after its message, or Letta's stored payload when it refuses to render it. */
export async function returnFor(api: LettaApi, path: string, query: Query, call: LettaRow, ids: string[]): Promise<LettaRow[]> {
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
  } catch (e) {
    dropped('Not JSON: kept as it came', e)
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

export const callIds = (m: LettaRow) => [...new Set([m.tool_call?.tool_call_id, ...(m.tool_calls ?? []).map((c) => c.tool_call_id)].filter((x): x is string => !!x))]

/** Oldest first; within one time, Letta's sequence, with a tool return after its call. */
const RANK: Record<string, number> = { system_message: 0, user_message: 1, reasoning_message: 2, hidden_reasoning_message: 2, assistant_message: 3, approval_request_message: 4, tool_call_message: 4, approval_response_message: 5, tool_return_message: 6 }
export function sortRows(rows: (LettaRow & { seq_id?: number })[]) {
  const d = (r: LettaRow) => String(r.date ?? '')
  return rows.sort((a, b) => (d(a) < d(b) ? -1 : d(a) > d(b) ? 1 : (a.seq_id ?? 0) - (b.seq_id ?? 0) || (RANK[a.message_type ?? ''] ?? 9) - (RANK[b.message_type ?? ''] ?? 9)))
}


/** Rows per page asked of Letta. */
export const PAGE = 100

/** One listing (a history, or the archive) read page by page, oldest first, kept in `file` as it goes. */
interface Listing {
  path: string
  query: Query
  /** Where its rows and cursor are kept; none on a dry run. */
  file?: string
  label: string
  /** Fetch each tool call's return on its own when a page holds a malformed one (histories only). */
  returns: boolean
}

async function* fileRows(file: string): AsyncGenerator<LettaRow> {
  if (!existsSync(file)) return
  const rl = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity })
  for await (const line of rl) {
    if (!line.trim()) continue
    try {
      yield JSON.parse(line)
    } catch (e) {
      dropped('A line cut short by a crash: the cursor saved before it means it is read from Letta again', e)
    }
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }))
  return out
}

/**
 * Every row of a listing, oldest first, each once (`seen` holds row keys across listings). Rows kept from an
 * earlier run come first, then Letta's, from the saved cursor.
 */
async function* listing(api: LettaApi, l: Listing, seen: Set<string>, o: { concurrency: number; onDamaged?: () => void; onPage?: () => void }): AsyncGenerator<LettaRow> {
  const cursorFile = l.file ? `${l.file}.cursor` : undefined
  if (l.file) {
    for await (const r of fileRows(l.file)) {
      if (seen.has(rowKey(r))) continue
      seen.add(rowKey(r))
      yield r
    }
  }
  const cursor = (cursorFile ? readJson(cursorFile, {}) : {}) as { after?: string; done?: boolean }
  if (cursor.done) return
  let after = cursor.after
  for (;;) {
    let page: LettaRow[]
    let rows: LettaRow[]
    try {
      page = await api.get<LettaRow[]>(l.path, { ...l.query, order: 'asc', include_err: true, limit: PAGE, after })
      if (!Array.isArray(page)) page = []
      rows = page.filter((r) => !seen.has(rowKey(r)))
    } catch (e) {
      if (!l.returns || !(e instanceof LettaError) || e.status !== 400 || !MALFORMED.test(e.body)) throw e
      // A malformed return on this page: the page without returns, then each call's return on its own.
      page = await api.get<LettaRow[]>(l.path, { ...l.query, order: 'asc', include_err: true, limit: PAGE, after, include_return_message_types: WITHOUT_RETURNS })
      if (!Array.isArray(page)) page = []
      const fresh = page.filter((r) => !seen.has(rowKey(r)))
      const returns = await mapLimit(fresh, o.concurrency, (r) => ((r.message_type === 'tool_call_message' || r.message_type === 'approval_request_message') && callIds(r).length ? returnFor(api, l.path, l.query, r, callIds(r)) : Promise.resolve([] as LettaRow[])))
      rows = []
      const here = new Set<string>()
      for (const [i, r] of fresh.entries()) {
        for (const x of [r, ...returns[i]]) {
          const k = rowKey(x)
          if (seen.has(k) || here.has(k)) continue
          here.add(k)
          if (x.letta_damaged) o.onDamaged?.()
          rows.push(x)
        }
      }
    }
    const last = page.at(-1)?.id
    // Ends when a page brings nothing new and can't go further (inclusive cursors: the last row comes back).
    if (!rows.length && (page.length < PAGE || !last || last === after)) break
    if (rows.length) {
      if (l.file) appendFileSync(l.file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', { mode: 0o600 })
      for (const r of rows) seen.add(rowKey(r))
    }
    after = last
    if (cursorFile) writeFileSync(cursorFile, JSON.stringify({ after }), { mode: 0o600 })
    o.onPage?.()
    for (const r of rows) yield r
    if (page.length < PAGE) break
  }
  if (cursorFile) writeFileSync(cursorFile, JSON.stringify({ after, done: true }), { mode: 0o600 })
}

/** How many messages the agent has, when Letta says (best effort: only for the progress line). */
async function messageTotal(api: LettaApi, agentId: string): Promise<number | undefined> {
  const ask = async () => {
    try {
      const c = await api.get<{ num_recall_memory?: number }>(`/v1/agents/${agentId}/context`)
      return Number.isFinite(c?.num_recall_memory) ? Number(c.num_recall_memory) : undefined
    } catch {
      // Not every Letta has it: the progress line goes without a total.
      return undefined
    }
  }
  return Promise.race([ask(), new Promise<undefined>((r) => (setTimeout(r, 20_000) as unknown as NodeJS.Timeout).unref())])
}

/** Where a Letta agent's pull is kept between runs. */
export const pullDir = (home: string, agentId: string) => join(home, 'letta', agentId)

export interface PullResult {
  written: number
  unchanged: number
  rows: number
  damaged: number
  conversations: number
  stats: LettaConverter['stats']
  dir?: string
}

/**
 * A whole Letta agent into a Languid agent, streamed (see the top of this file). With no `target` it's a dry run:
 * everything is read and converted, nothing is sent and nothing is kept.
 */
export async function pullLetta(api: LettaApi, agentId: string, target: ImportTarget | undefined, p: Progress, o: { agentName: string; dir?: string; restart?: boolean; concurrency?: number; sleep?: (ms: number) => Promise<void>; skipBlock?: (label: string) => boolean }): Promise<PullResult> {
  if (!/^agent-[0-9a-f-]+$/.test(agentId)) throw new Error('a Letta agent id looks like agent-…')
  const dir = target ? o.dir : undefined
  if (dir && o.restart) rmSync(dir, { recursive: true, force: true })
  if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const concurrency = o.concurrency ?? 8
  const agent = await api.get<Record<string, unknown>>(`/v1/agents/${agentId}`, { include: ['agent.tools', 'agent.blocks', 'agent.sources', 'agent.tags', 'agent.identities'] })
  for (const k of SECRET_FIELDS) delete agent[k]
  p.line(`${target ? 'importing' : 'reading (dry run, nothing is sent)'} ${String(agent.name ?? agentId)} (${agentId}) from Letta${target ? ` into ${o.agentName}` : ''}`)
  p.step('reading memory blocks')
  let blocks = ((agent.memory as { blocks?: LettaRow[] } | undefined)?.blocks ?? (agent.blocks as LettaRow[] | undefined) ?? []) as LettaRow[]
  if (!blocks.length) blocks = await listAll<LettaRow>(api, `/v1/agents/${agentId}/core-memory/blocks`, {})
  // Blocks Letta Code mirrors from its memory folder, which is imported from the folder itself.
  if (o.skipBlock) blocks = blocks.filter((b) => !o.skipBlock!(String(b?.label ?? '')))
  // The conversation list is kept, so a rerun goes through the same ones in the same order (and makes the same batches).
  const listFile = dir ? join(dir, 'conversations.json') : undefined
  let conversations = (listFile && existsSync(listFile) ? readJson(listFile, []) : undefined) as { id?: string; name?: string; summary?: string }[] | undefined
  if (!conversations) {
    p.step('listing conversations')
    conversations = await listAll<{ id?: string; name?: string }>(api, '/v1/conversations/', { agent_id: agentId, archive_status: 'all', order_by: 'created_at', include_hidden: true }).catch((e) => {
      if (e instanceof LettaError && (e.status === 404 || e.status === 410)) return []
      throw e
    })
    if (listFile) writeFileSync(listFile, JSON.stringify(conversations), { mode: 0o600 })
  }
  conversations = conversations.filter((c) => c?.id)
  const total = await messageTotal(api, agentId)
  p.line(`${plural(blocks.length, 'memory block')}, ${plural(conversations.length, 'conversation')} besides the main history${total ? `, about ${plural(total, 'message')} in all` : ''}`)

  const describe = target ? (await target.describe()).did : 'did:example:dry-run'
  const converter = new LettaConverter({ id: agentId, name: typeof agent.name === 'string' ? agent.name : undefined, model: (agent.llm_config as { model?: string } | undefined)?.model ?? (typeof agent.model === 'string' ? agent.model : undefined) }, { owner: '', agent: describe })
  const s = converter.stats
  let rows = 0
  let passages = 0
  let damaged = 0
  let where = 'memory blocks'
  const started = Date.now()
  const status = () => {
    const read = passages ? `archival memory: ${plural(passages, 'passage')} read` : `${where}: ${ofTotal(rows, total)} messages read`
    const made = `${plural(s.threads, 'thread')}, ${plural(s.messages, 'message')}, ${plural(s.calls, 'tool call')}`
    if (!target) return `${read}; ${made}`
    const sent = sender.skipping ? 'skipping what was sent before' : `${sender.written.toLocaleString('en-US')} saved`
    return `${read}; ${made}; ${sent}, ${Math.round((Date.now() - started) / 1000)}s${sender.paused()}`
  }
  const sender: RecordSender = new RecordSender({ target, progressPath: dir ? join(dir, `sent-${o.agentName.replace(/[^A-Za-z0-9_.-]/g, '_')}.json`) : undefined, restart: o.restart, onSent: () => p.step(status()), ...(o.sleep ? { sleep: o.sleep } : {}) })
  if (sender.resumedFrom) p.line(`resuming: ${plural(sender.resumedFrom, 'batch', 'batches')} were sent before, and Letta is read from where it stopped`)
  const put = async (ws: Iterable<ImportWrite>) => {
    for (const w of ws) await sender.push(w)
  }
  await put(converter.blocks(blocks, typeof agent.system === 'string' ? agent.system : undefined))

  const titles = new Map<string, string>()
  for (const c of conversations) titles.set(String(c.id), String(c.name || c.summary || c.id).slice(0, 80))
  // Conversations first, then the main history without the rows a conversation already had.
  const seen = new Set<string>()
  const histories: { id: string; path: string; label: string }[] = [
    ...conversations.map((c, i) => ({ id: String(c.id), path: `/v1/conversations/${c.id}/messages`, label: `conversation ${i + 1} of ${conversations!.length}${c.name ? ` (${String(c.name).slice(0, 40)})` : ''}` })),
    { id: 'default', path: `/v1/agents/${agentId}/messages`, label: 'main history' },
  ]
  for (const h of histories) {
    where = h.label
    p.step(status())
    const l: Listing = { path: h.path, query: {}, label: h.label, returns: true, ...(dir ? { file: join(dir, `history-${h.id.replace(/[^A-Za-z0-9_-]/g, '_')}.jsonl`) } : {}) }
    for await (const r of listing(api, l, seen, { concurrency, onDamaged: () => damaged++, onPage: () => p.step(status()) })) {
      rows++
      await put(converter.add({ ...r, conversation_id: h.id }, titles))
    }
  }
  await put(converter.finish())
  const archive: Listing = { path: `/v1/agents/${agentId}/archival-memory`, query: { ascending: true }, label: 'archival memory', returns: false, ...(dir ? { file: join(dir, 'passages.jsonl') } : {}) }
  for await (const r of listing(api, archive, new Set(), { concurrency, onPage: () => p.step(status()) })) {
    passages++
    await put(converter.passage(r))
  }
  p.step(target ? 'finishing' : status())
  await sender.finish()
  p.done()
  return { written: sender.written, unchanged: sender.unchanged, rows, damaged, conversations: conversations.length, stats: converter.stats, ...(dir ? { dir } : {}) }
}
