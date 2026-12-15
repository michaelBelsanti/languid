// `languid import <source> [path] --agent <handle>` (docs/site/import.md): finds another tool's transcripts on this
// computer, uploads them in chunks to ai.languid.agent.importTranscripts and follows the job the service makes. Thin:
// it reads files and cuts them into pieces (a ChatGPT export into its conversations, a big file into parts); the
// service reads every format, decides what each line means and writes the records.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { XrpcError } from './atproto/xrpc.ts'
import { TRANSCRIPT_SOURCES, type TranscriptSource } from './import/types.ts'
import { lettaBackendDir, lettaConfigDir } from './letta-memfs.ts'
import { jsonListItems, zipEntries, zipStream } from './import-files.ts'
import { checkRules, stripText, type StripRules } from './import/strip.ts'
import type { ImportTally } from './import/write.ts'
import { dropped } from './dropped.ts'
import { getEnv } from './config.ts'

export interface ImportClient {
  importTranscripts(body: Record<string, unknown>): Promise<{ job: string; status: string; chunks: number; stream?: boolean }>
  getImport(job: string): Promise<ImportStatus>
  /** What may be left out of a source's files before upload (src/import/strip.ts); none from an older service. */
  importRules?(source: string): Promise<{ rules?: unknown }>
}

/** The service's rules for leaving out what it never reads; undefined (send everything) when it has none or is older. */
export async function stripRulesFor(client: ImportClient, source: string): Promise<StripRules | undefined> {
  if (!client.importRules) return undefined
  try {
    return checkRules((await client.importRules(source)).rules)
  } catch (e) {
    // An older service has no such method: everything is sent, as before.
    if (e instanceof XrpcError && (e.status === 404 || e.status === 400 || e.status === 501)) return undefined
    throw e
  }
}

export interface ImportStatus {
  id: string
  status: string
  source: string
  agent: string
  dryRun?: boolean
  chunks: number
  bytes: number
  counts: Record<string, number>
  skipped: Record<string, number>
  errors: { transcript: string; error: string }[]
  error?: string
  /** Waiting for the account's PDS write budget until then. */
  pausedUntil?: string
  /** What a job going on waits for, in the service's words (shown as it is, with " until" pausedUntil). */
  waiting?: string
  /** The last record it wrote (a pause doesn't move it); older services have only updatedAt. */
  movedAt?: string
  createdAt?: string
  updatedAt?: string
  endedAt?: string
}

/** One transcript to upload: its name, and its files (read when it's uploaded). */
export interface LocalTranscript {
  name: string
  files: { name: string; read: () => AsyncIterable<string> | Promise<string> | string }[]
}

export interface Filters {
  /** Only transcripts changed on or after this time (ms). */
  since?: number
  /** Only transcripts last changed before this time (ms): a sync leaves conversations still going for later. */
  until?: number
  /** Only transcripts whose project (folder or working directory) contains this. */
  project?: string
  /** Letta Code: only this agent's conversations (its ID, agent-…). */
  lettaAgent?: string
}

/** Bytes of JSON per upload call: the service takes 16 MB. */
export const CALL_BYTES = 10 * 1024 * 1024
/** Characters per piece of a big file. */
export const PIECE_CHARS = 4 * 1024 * 1024
/** Items per upload call (the service's UPLOAD_MAX_ITEMS). */
const CALL_ITEMS = 500

const HOME = os.homedir()
/** Where each tool keeps its sessions, for when no path is given. */
export const DEFAULT_PATHS: Partial<Record<TranscriptSource, string[]>> = {
  'claude-code': [path.join(getEnv('CLAUDE_CONFIG_DIR') ?? path.join(HOME, '.claude'), 'projects')],
  codex: [path.join(getEnv('CODEX_HOME') ?? path.join(HOME, '.codex'), 'sessions'), path.join(getEnv('CODEX_HOME') ?? path.join(HOME, '.codex'), 'archived_sessions')],
  opencode: [path.join(getEnv('XDG_DATA_HOME') ?? path.join(HOME, '.local', 'share'), 'opencode')],
  pi: [path.join(HOME, '.pi', 'agent', 'sessions')],
  'letta-code': [path.join(lettaBackendDir(), 'conversations'), path.join(lettaConfigDir(), 'transcripts')],
  hermes: [getEnv('HERMES_HOME') ?? path.join(HOME, '.hermes')],
}

const exists = (p: string) => fs.existsSync(p)
const isDir = (p: string) => exists(p) && fs.statSync(p).isDirectory()
const mtime = (p: string) => fs.statSync(p).mtimeMs

function* walk(dir: string, match: (name: string) => boolean): Generator<string> {
  let names: fs.Dirent[]
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const d of names.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, d.name)
    if (d.isDirectory()) yield* walk(p, match)
    else if (d.isFile() && match(d.name)) yield p
  }
}

const fileOf = (p: string, name = path.basename(p)) => ({ name, read: () => fs.readFileSync(p, 'utf8') })
const sinceOk = (f: Filters, p: string) => (f.since === undefined && f.until === undefined) || inWindow(f, mtime(p))
/** Whether a time (ms; 0 when the source doesn't say) is inside the filters' since and until. */
const inWindow = (f: Filters, t: number) => (f.since === undefined || !t || t >= f.since) && (f.until === undefined || !t || t < f.until)
/** Whether any filter is set, so each item has to be looked at. */
const filtering = (f: Filters) => f.since !== undefined || f.until !== undefined || !!f.project
const projectOk = (f: Filters, ...names: (string | undefined)[]) => !f.project || names.some((n) => n?.toLowerCase().includes(f.project!.toLowerCase()))

/** The first line of a file. */
async function firstLine(p: string): Promise<string> {
  const rl = createInterface({ input: fs.createReadStream(p, { encoding: 'utf8', end: 1024 * 1024 }), crlfDelay: Infinity })
  for await (const l of rl) {
    rl.close()
    return l
  }
  return ''
}

// ---- each source's files --------------------------------------------------------------------

async function* claudeCode(root: string, f: Filters): AsyncGenerator<LocalTranscript> {
  const session = (p: string): LocalTranscript => {
    const subs = path.join(p.replace(/\.jsonl$/, ''), 'subagents')
    const files = [fileOf(p)]
    if (isDir(subs)) for (const s of walk(subs, (n) => n.endsWith('.jsonl'))) files.push(fileOf(s, `subagents/${path.basename(s)}`))
    return { name: path.relative(path.dirname(path.dirname(p)), p), files }
  }
  if (!isDir(root)) return yield session(root)
  // A project's folder, or the folder of projects.
  const projects = fs.readdirSync(root).some((n) => n.endsWith('.jsonl')) ? [root] : fs.readdirSync(root).map((n) => path.join(root, n)).filter(isDir)
  for (const dir of projects) {
    if (!projectOk(f, path.basename(dir))) continue
    for (const n of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, n)
      if (n.endsWith('.jsonl') && sinceOk(f, p)) yield session(p)
    }
  }
}

async function* codex(roots: string[], f: Filters): AsyncGenerator<LocalTranscript> {
  for (const root of roots) {
    const files = isDir(root) ? walk(root, (n) => n.endsWith('.jsonl')) : [root]
    for (const p of files) {
      if (!sinceOk(f, p)) continue
      if (f.project) {
        let cwd = ''
        try {
          const l = JSON.parse(await firstLine(p))
          cwd = String(l?.payload?.cwd ?? l?.cwd ?? '')
        } catch (e) {
          dropped('No first line to read the project from: the service will say what it is', e)
        }
        if (!projectOk(f, cwd)) continue
      }
      yield { name: path.basename(p), files: [fileOf(p)] }
    }
  }
}

async function* pi(root: string, f: Filters): AsyncGenerator<LocalTranscript> {
  for (const p of isDir(root) ? walk(root, (n) => n.endsWith('.jsonl')) : [root]) {
    if (sinceOk(f, p) && projectOk(f, path.basename(path.dirname(p)))) yield { name: path.basename(p), files: [fileOf(p)] }
  }
}

const LETTA_FILES = ['messages.jsonl', 'conversation.json', 'system-prompt.json', 'manifest.json', 'transcript.jsonl']

/** Letta Code's conversations (lc-local-backend) and its transcripts (~/.letta/transcripts/<agent>/<conversation>), each folder one transcript. */
async function* lettaCode(roots: string[], f: Filters): AsyncGenerator<LocalTranscript> {
  for (const root of roots) {
    if (!isDir(root)) {
      yield { name: path.basename(root), files: [fileOf(root)] }
      continue
    }
    // With both usual folders, names say which one: the same conversation id can be in each.
    const prefix = roots.length > 1 ? `${path.basename(root)}/` : ''
    const dirs = new Set<string>()
    for (const p of walk(root, (n) => n === 'messages.jsonl' || n === 'transcript.jsonl')) dirs.add(path.dirname(p))
    for (const d of [...dirs].sort()) {
      const files = LETTA_FILES.map((n) => path.join(d, n)).filter(exists)
      if (!files.some((p) => sinceOk(f, p)) || !projectOk(f, d)) continue
      if (f.lettaAgent && lettaCodeAgentOf(root, d) !== f.lettaAgent) continue
      yield { name: prefix + (path.relative(root, d) || path.basename(d)), files: files.map((p) => fileOf(p)) }
    }
  }
}

/** Which Letta Code agent a conversation folder is: its conversation.json says, else ~/.letta/transcripts/<agent>/<conversation>. */
function lettaCodeAgentOf(root: string, dir: string): string | undefined {
  try {
    const id = JSON.parse(fs.readFileSync(path.join(dir, 'conversation.json'), 'utf8'))?.agent_id
    if (typeof id === 'string' && id) return id
  } catch (e) {
    dropped('No conversation.json: the folder says', e)
  }
  return path.relative(root, dir).split(path.sep)[0] || undefined
}

/** Letta's message rows: one transcript per conversation file, cut into parts of about 32 MB at a day's end. */
async function* letta(root: string, f: Filters): AsyncGenerator<LocalTranscript> {
  const p = isDir(root) ? path.join(root, 'messages.jsonl') : root
  if (!exists(p)) throw new Error(`no messages.jsonl in ${root} (export the agent with languid agent import <name> --letta <agent id> first)`)
  if (!p.endsWith('.jsonl')) return yield { name: path.basename(p), files: [fileOf(p)] }
  const rl = createInterface({ input: fs.createReadStream(p, 'utf8'), crlfDelay: Infinity })
  let lines: string[] = []
  let size = 0
  let day = ''
  let part = 0
  const out = (): LocalTranscript => {
    const text = `${lines.join('\n')}\n`
    lines = []
    size = 0
    return { name: `${path.basename(p)}#${part++}`, files: [{ name: 'rows.jsonl', read: () => text }] }
  }
  for await (const l of rl) {
    if (!l.trim()) continue
    const d = /"date"\s*:\s*"(\d{4}-\d{2}-\d{2})/.exec(l)?.[1] ?? day
    if (size > 32 * 1024 * 1024 && d !== day) yield out()
    day = d
    if (f.since !== undefined && d && Date.parse(d) + 86_400_000 < f.since) continue
    lines.push(l)
    size += l.length
  }
  if (lines.length) yield out()
}

/** ChatGPT's export: the zip, its folder, or conversations.json; one transcript per conversation. */
async function* chatgpt(root: string, f: Filters): AsyncGenerator<LocalTranscript> {
  const lists: { name: string; stream: () => AsyncIterable<string | Buffer> }[] = []
  const isList = (n: string) => /(^|\/)conversations(-\d+)?\.json$/.test(n)
  if (root.endsWith('.zip')) {
    for (const e of zipEntries(root).filter((x) => isList(x.name))) lists.push({ name: e.name, stream: () => zipStream(root, e) })
  } else if (isDir(root)) {
    for (const p of walk(root, isList)) lists.push({ name: path.relative(root, p), stream: () => fs.createReadStream(p) })
  } else lists.push({ name: path.basename(root), stream: () => fs.createReadStream(root) })
  if (!lists.length) throw new Error(`no conversations.json in ${root}`)
  for (const l of lists) {
    let i = 0
    for await (const text of jsonListItems(l.stream())) {
      i++
      if (filtering(f)) {
        // Filters only: the service reads the conversation.
        try {
          const c = JSON.parse(text)
          const t = Number(c?.update_time ?? c?.create_time ?? 0) * 1000
          if (!inWindow(f, t)) continue
          if (!projectOk(f, String(c?.title ?? ''))) continue
        } catch (e) {
          dropped("Sent as it is: the service reports what it can't read", e)
        }
      }
      yield { name: `${l.name}#${i}`, files: [{ name: 'conversation.json', read: () => text }] }
    }
  }
}

async function* atif(root: string, f: Filters): AsyncGenerator<LocalTranscript> {
  for (const p of isDir(root) ? walk(root, (n) => /\.(json|jsonl)$/.test(n)) : [root]) {
    if (!sinceOk(f, p)) continue
    if (!p.endsWith('.jsonl')) {
      yield { name: path.basename(p), files: [fileOf(p)] }
      continue
    }
    // One trajectory per line (languid agent export): each its own transcript.
    const rl = createInterface({ input: fs.createReadStream(p, 'utf8'), crlfDelay: Infinity })
    let i = 0
    for await (const l of rl) if (l.trim()) yield { name: `${path.basename(p)}#${++i}`, files: [{ name: 'trajectory.json', read: () => l }] }
  }
}

// OpenCode: an export file (opencode export <id> > file.json), its storage folder, or its database.

type Row = Record<string, unknown>
const parse = (s: unknown): Row => {
  try {
    const v = JSON.parse(String(s))
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

/** OpenCode's databases at a path: the file itself, or the ones in its data folder (none when it keeps a storage folder). */
export function opencodeDbs(root: string): string[] {
  if (!isDir(root)) return root.endsWith('.json') ? [] : [root]
  if (isDir(path.join(root, 'storage')) || isDir(path.join(root, 'session'))) return []
  return ['opencode.db', 'opencode-local.db'].map((n) => path.join(root, n)).filter(exists)
}

/** The source keeps nothing at the place looked: not an error when it was the tool's usual place. */
export class NothingHere extends Error {}

async function* opencode(root: string, f: Filters): AsyncGenerator<LocalTranscript> {
  const one = (info: Row, messages: { info: Row; parts: Row[] }[]): LocalTranscript => {
    const text = JSON.stringify({ info, messages })
    return { name: String(info.id ?? 'session'), files: [{ name: 'session.json', read: () => text }] }
  }
  const keep = (info: Row) => {
    const t = Number((info.time as Row | undefined)?.updated ?? (info.time as Row | undefined)?.created ?? 0)
    return inWindow(f, t) && projectOk(f, String(info.directory ?? ''), String(info.title ?? ''))
  }
  if (!isDir(root) && root.endsWith('.json')) return yield { name: path.basename(root), files: [fileOf(root)] }
  const storage = isDir(path.join(root, 'storage')) ? path.join(root, 'storage') : isDir(path.join(root, 'session')) ? root : undefined
  if (storage) {
    // storage/session/<project>/<id>.json, storage/message/<session>/<id>.json, storage/part/<message>/<id>.json
    const readDir = (d: string) => (isDir(d) ? fs.readdirSync(d).filter((n) => n.endsWith('.json')).map((n) => parse(fs.readFileSync(path.join(d, n), 'utf8'))) : [])
    for (const p of walk(path.join(storage, 'session'), (n) => n.endsWith('.json'))) {
      const info = parse(fs.readFileSync(p, 'utf8'))
      if (!info.id || !keep(info)) continue
      const msgs = readDir(path.join(storage, 'message', String(info.id))).sort((a, b) => Number((a.time as Row)?.created ?? 0) - Number((b.time as Row)?.created ?? 0) || String(a.id).localeCompare(String(b.id)))
      yield one(info, msgs.map((m) => ({ info: m, parts: readDir(path.join(storage, 'part', String(m.id))).sort((a, b) => String(a.id).localeCompare(String(b.id))) })))
    }
    return
  }
  const dbs = opencodeDbs(root)
  if (!dbs.length) throw new NothingHere(`no OpenCode sessions in ${root} (give an export file from opencode export <session>, the storage folder or the database)`)
  const { DatabaseSync } = await import('node:sqlite')
  for (const file of dbs) {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const tables = new Set((db.prepare(`select name from sqlite_master where type = 'table'`).all() as Row[]).map((r) => String(r.name)))
      if (tables.has('session_v2') && tables.has('session_message')) yield* opencodeV2(db, tables, keep, one)
      if (!tables.has('session') || !tables.has('message') || !tables.has('part')) continue
      for (const s of db.prepare('select * from session order by time_created').all() as Row[]) {
        const info: Row = { id: s.id, title: s.title, version: s.version, directory: s.directory, parentID: s.parent_id ?? undefined, time: { created: s.time_created, updated: s.time_updated } }
        if (!keep(info)) continue
        const msgs = (db.prepare('select id, data from message where session_id = ? order by time_created, id').all(String(s.id)) as Row[]).map((m) => ({ id: String(m.id), info: { id: m.id, ...parse(m.data) } }))
        yield one(info, msgs.map((m) => ({ info: m.info, parts: (db.prepare('select id, data from part where message_id = ? order by id').all(m.id) as Row[]).map((p) => ({ id: p.id, ...parse(p.data) })) })))
      }
    } finally {
      db.close()
    }
  }
}

/**
 * OpenCode 2.x's tables: session_v2, and session_message rows (seq order) whose `type` is user (data.text), assistant
 * (one model call: data.content holds its reasoning, text and tool items inline, a tool's result in state.content or
 * state.error), synthetic or system (text OpenCode added), or a marker (idle, model-switched, location-switched).
 * Parts kept apart in session_part (by message, in ordinal order) are read when an assistant row has no content.
 * Each session goes out in the shape `opencode export` writes, so the service's adapter reads it as any other.
 */
function* opencodeV2(db: import('node:sqlite').DatabaseSync, tables: Set<string>, keep: (info: Row) => boolean, one: (info: Row, messages: { info: Row; parts: Row[] }[]) => LocalTranscript): Generator<LocalTranscript> {
  const MARKERS = new Set(['idle', 'model-switched', 'location-switched'])
  const partsOf = tables.has('session_part') ? db.prepare('select type, call_id, data from session_part where message_id = ? order by ordinal') : undefined
  const textOf = (c: unknown) => (Array.isArray(c) ? c.map((x: Row) => (x?.type === 'text' && typeof x.text === 'string' ? x.text : '')).filter(Boolean).join('\n') : typeof c === 'string' ? c : '')
  const part = (c: Row, i: number, id: string): Row | undefined => {
    if (c.type === 'reasoning') return { id: `${id}-${i}`, type: 'reasoning', text: c.text ?? '' }
    if (c.type === 'text') return { id: `${id}-${i}`, type: 'text', text: c.text ?? '' }
    if (c.type === 'tool') {
      const st = (c.state ?? {}) as Row
      const err = st.error as Row | string | undefined
      return {
        id: `${id}-${i}`,
        type: 'tool',
        callID: String(c.id ?? c.callID ?? c.call_id ?? `${id}-${i}`),
        tool: c.name ?? c.tool,
        state: { status: st.status, input: st.input ?? {}, output: st.output ?? textOf(st.content), ...(err ? { error: typeof err === 'string' ? err : (err.message ?? err.type) } : {}), ...(st.metadata ? { metadata: st.metadata } : {}), ...(c.time ? { time: { end: (c.time as Row).completed } } : {}) },
      }
    }
    return undefined
  }
  for (const s of db.prepare('select * from session_v2 order by time_created').all() as Row[]) {
    const info: Row = { id: s.id, title: s.title ?? undefined, version: s.version, directory: s.directory, parentID: s.parent_id ?? undefined, time: { created: s.time_created, updated: s.time_updated } }
    if (!keep(info)) continue
    const messages: { info: Row; parts: Row[] }[] = []
    for (const m of db.prepare('select id, type, time_created, data from session_message where session_id = ? order by seq').all(String(s.id)) as Row[]) {
      const type = String(m.type)
      if (MARKERS.has(type)) continue
      const d = parse(m.data)
      const id = String(m.id)
      const time = { created: (d.time as Row | undefined)?.created ?? m.time_created }
      if (type === 'user') {
        messages.push({ info: { id, role: 'user', time }, parts: [{ id: `${id}-0`, type: 'text', text: d.text ?? '' }] })
      } else if (type === 'assistant') {
        let content = Array.isArray(d.content) ? (d.content as Row[]) : []
        if (!content.length && partsOf) content = (partsOf.all(id) as Row[]).map((p) => ({ type: p.type, ...(p.call_id ? { id: p.call_id } : {}), ...parse(p.data) }))
        const model = (d.model ?? {}) as Row
        const tokens = d.tokens as Row | undefined
        const parts: Row[] = [{ id: `${id}-start`, type: 'step-start' }, ...content.map((c, i) => part(c, i, id)).filter((x): x is Row => !!x)]
        if (tokens || d.finish) parts.push({ id: `${id}-finish`, type: 'step-finish', ...(tokens ? { tokens } : {}), ...(d.finish ? { reason: d.finish } : {}) })
        messages.push({ info: { id, role: 'assistant', time, modelID: model.id, providerID: model.providerID, ...(d.error ? { error: d.error } : {}) }, parts })
      } else {
        // synthetic, system and anything newer: counted as left out by the adapter.
        messages.push({ info: { id, role: type, time }, parts: [] })
      }
    }
    yield one(info, messages)
  }
}

// Hermes Agent: its database (state.db in ~/.hermes, and one per profile), an export file (hermes sessions export),
// a /save json file, or older Hermes's sessions folder (session_<id>.json logs and <id>.jsonl transcripts).

/** Hermes's databases at a path: the file itself, or its home's state.db and each profile's. */
export function hermesDbs(root: string): string[] {
  if (!isDir(root)) return root.endsWith('.db') ? [root] : []
  const profiles = path.join(root, 'profiles')
  const each = isDir(profiles) ? fs.readdirSync(profiles).sort().map((n) => path.join(profiles, n, 'state.db')) : []
  return [path.join(root, 'state.db'), ...each].filter(exists)
}

/** Hermes's sessions, one transcript each where they can be told apart (a database, an export file). */
async function* hermes(root: string, f: Filters): AsyncGenerator<LocalTranscript> {
  const keep = (s: Row) => {
    const t = Number(s.last_activity_at ?? s.ended_at ?? s.started_at ?? 0) * 1000
    return inWindow(f, t) && projectOk(f, String(s.cwd ?? ''), String(s.title ?? ''))
  }
  const dbs = hermesDbs(root)
  if (dbs.length) {
    const { DatabaseSync } = await import('node:sqlite')
    const { HERMES_JSON_CONTENT } = await import('./import/hermes.ts')
    const { STRIP_RULES } = await import('./import/strip.ts')
    const fields = new Set(STRIP_RULES.hermes.trim.messages)
    const list = (v: unknown) => {
      try {
        return typeof v === 'string' ? JSON.parse(v) : v
      } catch {
        return v
      }
    }
    const decode = (v: unknown) => {
      if (typeof v !== 'string' || !v.startsWith(HERMES_JSON_CONTENT)) return v
      try {
        return JSON.parse(v.slice(HERMES_JSON_CONTENT.length))
      } catch {
        return v
      }
    }
    for (const file of dbs) {
      const db = new DatabaseSync(file, { readOnly: true })
      try {
        const tables = new Set((db.prepare(`select name from sqlite_master where type = 'table'`).all() as Row[]).map((r) => String(r.name)))
        if (!tables.has('sessions') || !tables.has('messages')) continue
        const prompts = tables.has('system_prompts') ? db.prepare('select prompt from system_prompts where hash = ?') : undefined
        // Content as bytes: Hermes marks a list kept as JSON with a NUL, where node:sqlite's text ends.
        const messages = db.prepare('select *, cast(content as blob) as content_bytes from messages where session_id = ? order by id')
        const label = dbs.length > 1 ? `${path.relative(root, file) || path.basename(file)}:` : ''
        for (const s of db.prepare('select * from sessions order by started_at, id').all() as Row[]) {
          if (!s.id || !keep(s)) continue
          const prompt = s.system_prompt ?? (s.system_prompt_hash && prompts ? (prompts.get(String(s.system_prompt_hash)) as Row | undefined)?.prompt : undefined)
          const session: Row = { id: s.id, source: s.source, model: s.model, model_config: parse(s.model_config), title: s.title, started_at: s.started_at, ended_at: s.ended_at, last_activity_at: s.last_activity_at, cwd: s.cwd, parent_session_id: s.parent_session_id, ...(prompt ? { system_prompt: prompt } : {}) }
          const rows = (messages.all(String(s.id)) as Row[]).map((m) => {
            const out: Row = {}
            for (const [k, v] of Object.entries(m)) if (fields.has(k) && v !== null) out[k] = k === 'tool_calls' ? list(v) : v
            if (m.content_bytes instanceof Uint8Array) out.content = decode(Buffer.from(m.content_bytes).toString('utf8'))
            return out
          })
          const text = JSON.stringify({ ...session, messages: rows })
          yield { name: `${label}${String(s.id)}`, files: [{ name: 'session.json', read: () => text }] }
        }
      } finally {
        db.close()
      }
    }
    return
  }
  if (!isDir(root) && !root.endsWith('.jsonl')) return yield { name: path.basename(root), files: [fileOf(root)] }
  if (!isDir(root)) {
    // An export: one session per line, each its own transcript. A transcript file (one message per line) goes whole.
    let first: Row = {}
    try {
      first = JSON.parse(await firstLine(root))
    } catch (e) {
      dropped("an import's first line that isn't JSON: the service works out the format", e)
    }
    if (!Array.isArray(first?.messages)) return yield { name: path.basename(root), files: [fileOf(root)] }
    const rl = createInterface({ input: fs.createReadStream(root, 'utf8'), crlfDelay: Infinity })
    let i = 0
    for await (const l of rl) {
      if (!l.trim()) continue
      i++
      if (filtering(f)) {
        try {
          if (!keep(JSON.parse(l))) continue
        } catch (e) {
          dropped("Sent as it is: the service reports what it can't read", e)
        }
      }
      yield { name: `${path.basename(root)}#${i}`, files: [{ name: 'session.json', read: () => l }] }
    }
    return
  }
  // Older Hermes: sessions/session_<id>.json logs, or <id>.jsonl transcripts (the log when a session has both).
  const dir = isDir(path.join(root, 'sessions')) ? path.join(root, 'sessions') : root
  const names = fs.readdirSync(dir).sort()
  const logs = new Set(names.filter((n) => /^session_.+\.json$/.test(n)).map((n) => n.slice('session_'.length, -'.json'.length)))
  let any = false
  for (const n of names) {
    const p = path.join(dir, n)
    const log = /^session_.+\.json$/.test(n)
    if (!log && !(n.endsWith('.jsonl') && !logs.has(n.slice(0, -'.jsonl'.length)))) continue
    any = true
    if (sinceOk(f, p)) yield { name: n, files: [fileOf(p)] }
  }
  if (!any) throw new NothingHere(`no Hermes sessions in ${root} (give its state.db, an export from hermes sessions export, or its sessions folder)`)
}

/** Where a source's transcripts are read from, as the CLI says it: OpenCode's database files by name, else nothing. */
export function readFrom(source: TranscriptSource, given: string | undefined): { db: boolean; where: string } {
  if (source !== 'opencode' && source !== 'hermes') return { db: false, where: '' }
  const roots = given ? [path.resolve(given)] : (DEFAULT_PATHS[source] ?? []).filter(exists)
  if (source === 'hermes') {
    const dbs = roots.flatMap((r) => (exists(r) ? hermesDbs(r) : []))
    if (dbs.length) return { db: true, where: dbs.length === 1 ? path.basename(dbs[0]) : `${dbs.length} databases` }
    // An export file holds sessions too, one per line.
    return { db: roots.some((r) => r.endsWith('.jsonl') && !isDir(r)), where: '' }
  }
  const dbs = roots.flatMap((r) => (exists(r) ? opencodeDbs(r) : []))
  return dbs.length ? { db: true, where: dbs.map((d) => path.basename(d)).join(' and ') } : { db: false, where: '' }
}

/** The transcripts for a source at a path, or at the tool's usual place. */
export async function* localTranscripts(source: TranscriptSource, given: string | undefined, f: Filters): AsyncGenerator<LocalTranscript> {
  const roots = given ? [path.resolve(given)] : (DEFAULT_PATHS[source] ?? []).filter(exists)
  if (!roots.length) throw new (given ? Error : NothingHere)(given ? `${given} doesn't exist` : DEFAULT_PATHS[source] ? `no ${source} sessions found at ${DEFAULT_PATHS[source]!.join(' or ')}; give a path` : `give the path to the ${source} export`)
  for (const root of roots) if (!exists(root)) throw new Error(`${root} doesn't exist`)
  const root = roots[0]
  if (source === 'claude-code') yield* claudeCode(root, f)
  else if (source === 'codex') yield* codex(roots, f)
  else if (source === 'pi') yield* pi(root, f)
  else if (source === 'letta-code') yield* lettaCode(roots, f)
  else if (source === 'letta') yield* letta(root, f)
  else if (source === 'chatgpt') yield* chatgpt(root, f)
  else if (source === 'atif') yield* atif(root, f)
  else if (source === 'opencode') yield* opencode(root, f)
  else if (source === 'hermes') yield* hermes(root, f)
}

async function readAll(r: AsyncIterable<string> | Promise<string> | string): Promise<string> {
  if (typeof r === 'string') return r
  if (r instanceof Promise) return r
  const parts: string[] = []
  for await (const s of r) parts.push(s)
  return parts.join('')
}

async function retrying<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (e) {
      const retry = !(e instanceof XrpcError) || e.status === 429 || e.status >= 500
      if (!retry || attempt >= 6) throw e
      // As long as the service asked (Retry-After), else longer each time.
      const asked = e instanceof XrpcError ? e.retryAfterMs : undefined
      await new Promise((r) => setTimeout(r, asked ?? Math.min(60_000, 1000 * 2 ** attempt)))
    }
  }
}

export const isSource = (s: string | undefined): s is TranscriptSource => !!s && (TRANSCRIPT_SOURCES as readonly string[]).includes(s)

/**
 * Upload every transcript as one job and queue it. Files bigger than a piece go in several items; items go in calls
 * of at most CALL_BYTES. Returns the job's id and how many transcripts went.
 */
/**
 * Bytes of upload one job holds at most (as the service stores it: JSON). The service keeps an owner's uploads until
 * they're read, at most 128 MB at a time (src/import-jobs.ts importLimits), so a bigger import goes as several jobs,
 * each written before the next is sent.
 */
export const JOB_BYTES = 96 * 1024 * 1024
/**
 * A service that writes an import as it arrives (`stream`, src/import-jobs.ts) holds only a window of it, so the
 * whole import goes as one job; an upload call it answers with 429 ImportBusy is sent again after BUSY_WAIT_MS,
 * for as long as the service asks. An older service ignores `stream` and the import goes in JOB_BYTES parts as before.
 */
export const BUSY_WAIT_MS = 3000
const BUSY = Symbol('busy')

type Item = { transcript: string; file: string; text: string }
/** A transcript cut into upload items, and their size as the service stores them. */
async function itemsOf(t: LocalTranscript, rules?: StripRules): Promise<{ items: Item[]; json: number; chars: number; raw: number }> {
  const items: Item[] = []
  let json = 0
  let chars = 0
  let raw = 0
  for (const f of t.files) {
    const read = await readAll(f.read())
    raw += read.length
    const text = stripText(f.name, read, rules)
    chars += text.length
    for (let i = 0; i < Math.max(1, text.length); i += PIECE_CHARS) {
      const item = { transcript: t.name, file: f.name, text: text.slice(i, i + PIECE_CHARS) }
      json += Buffer.byteLength(JSON.stringify(item))
      items.push(item)
    }
  }
  return { items, json, chars, raw }
}

/**
 * Upload transcripts as one job and queue it: big files in pieces, calls of at most CALL_BYTES. With `next`, the
 * transcripts come from that iterator and the job stops before one that would take it past `maxBytes`; that one is
 * handed back as `left` for the next job. Returns the job's id and what went.
 */
export async function uploadTranscripts(
  client: ImportClient,
  source: TranscriptSource,
  list: AsyncIterable<LocalTranscript> | AsyncIterator<LocalTranscript>,
  opts: { dryRun?: boolean; progress?: (transcripts: number, bytes: number, raw: number) => void; maxBytes?: number; carry?: Awaited<ReturnType<typeof itemsOf>>; busy?: (text: string) => void; busyWaitMs?: number; rules?: StripRules; onJob?: (job: string) => void } = {},
): Promise<{ job: string; transcripts: number; bytes: number; raw: number; left?: Awaited<ReturnType<typeof itemsOf>>; done: boolean; stream?: boolean }> {
  const it = Symbol.asyncIterator in list ? (list as AsyncIterable<LocalTranscript>)[Symbol.asyncIterator]() : (list as AsyncIterator<LocalTranscript>)
  let job: string | undefined
  let chunk = 0
  let items: Item[] = []
  let size = 0
  let transcripts = 0
  let bytes = 0
  let raw = 0
  let held = 0
  let stream = false
  const send = async (done: boolean) => {
    const body = { ...(job ? { job } : { source, stream: true, ...(opts.dryRun ? { dryRun: true } : {}) }), ...(items.length ? { items, chunk } : {}), ...(done ? { done: true } : {}) }
    let busyText = ''
    let r: Awaited<ReturnType<ImportClient['importTranscripts']>> | typeof BUSY
    for (;;) {
      // The service is writing what came so far: send the same part again shortly.
      let asked: number | undefined
      r = await retrying(() =>
        client.importTranscripts(body).catch((e: unknown) => {
          if (!(e instanceof XrpcError && e.status === 429 && e.error === 'ImportBusy')) throw e
          asked = e.retryAfterMs
          const until = /paused for the PDS rate limit until (\S+)/.exec(e.detail ?? '')?.[1]
          busyText = until && Number.isFinite(Date.parse(until)) ? `paused for the PDS rate limit until ${hhmm(until)}` : 'waiting while Languid writes what came so far'
          return BUSY
        }),
      )
      if (r !== BUSY) break
      // As long as it takes: a paced import can wait hours for the PDS's write budget. Stopping loses nothing.
      opts.busy?.(busyText)
      await new Promise((res) => setTimeout(res, opts.busyWaitMs ?? asked ?? BUSY_WAIT_MS))
    }
    if (!job && r.stream) stream = true
    if (job !== r.job) opts.onJob?.(r.job)
    job = r.job
    if (items.length) chunk++
    items = []
    size = 0
  }
  // The job first, so the service says whether it streams before anything could be split off.
  await send(false)
  let next = opts.carry
  for (;;) {
    if (!next) {
      const r = await it.next()
      if (r.done) break
      next = await itemsOf(r.value, opts.rules)
    }
    // This one would take the job past its room: it starts the next job.
    if (opts.maxBytes && !stream && transcripts && held + next.json > opts.maxBytes) {
      await send(true)
      return { job: job!, transcripts, bytes, raw, left: next, done: false }
    }
    for (const item of next.items) {
      const n = Buffer.byteLength(JSON.stringify(item))
      if (items.length && (size + n > CALL_BYTES || items.length >= CALL_ITEMS)) await send(false)
      items.push(item)
      size += n
    }
    held += next.json
    bytes += next.chars
    raw += next.raw
    transcripts++
    next = undefined
    opts.progress?.(transcripts, bytes, raw)
  }
  if (!transcripts) throw new Error('nothing to import there')
  await send(true)
  return { job: job!, transcripts, bytes, raw, done: true, stream }
}

/**
 * Upload and write every transcript, as as many jobs as the service's room needs (JOB_BYTES each), each written
 * before the next goes. Returns each job's end state.
 */
export async function importInJobs(
  client: ImportClient,
  source: TranscriptSource,
  list: AsyncIterable<LocalTranscript>,
  o: { progress?: (transcripts: number, bytes: number, raw: number) => void; each?: (j: ImportStatus, before: { transcripts: number }) => void; maxBytes?: number; busy?: (text: string) => void; rules?: StripRules; onJob?: (job: string) => void } = {},
): Promise<{ jobs: ImportStatus[]; transcripts: number; bytes: number; raw: number }> {
  const it = list[Symbol.asyncIterator]()
  const jobs: ImportStatus[] = []
  let transcripts = 0
  let bytes = 0
  let raw = 0
  let carry: Awaited<ReturnType<typeof itemsOf>> | undefined
  for (;;) {
    const before = { transcripts }
    const up = await uploadTranscripts(client, source, it, { maxBytes: o.maxBytes ?? JOB_BYTES, ...(carry ? { carry } : {}), ...(o.busy ? { busy: o.busy } : {}), ...(o.rules ? { rules: o.rules } : {}), ...(o.onJob ? { onJob: o.onJob } : {}), progress: (t, b, r) => o.progress?.(before.transcripts + t, bytes + b, raw + r) })
    transcripts += up.transcripts
    bytes += up.bytes
    raw += up.raw
    const j = await waitForImport(client, up.job, () => undefined, (st) => o.each?.(st, before))
    jobs.push(j)
    if (j.status !== 'done' || up.done) return { jobs, transcripts, bytes, raw }
    carry = up.left
  }
}

/** A size in KB or MB. */
export const sizeText = (chars: number) => (chars < 1024 * 1024 ? `${Math.max(1, Math.round(chars / 1024))} KB` : `${(chars / 1024 / 1024).toFixed(chars < 10 * 1024 * 1024 ? 1 : 0)} MB`)

/** "1 file", "2 OpenCode sessions": what one of a source's transcripts is, as the CLI found it. */
export function unitOf(source: string, opts: { db?: boolean } = {}): { one: string; many: string } {
  if (source === 'opencode' && opts.db) return { one: 'OpenCode session', many: 'OpenCode sessions' }
  if (source === 'hermes' && opts.db) return { one: 'Hermes session', many: 'Hermes sessions' }
  if (source === 'chatgpt') return { one: 'conversation', many: 'conversations' }
  return { one: 'file', many: 'files' }
}

const count = (v: number, one: string, many = `${one}s`) => `${v.toLocaleString('en-US')} ${v === 1 ? one : many}`

/**
 * What an import brought or would bring: conversations as threads and subagent runs (a subagent's thread sits inside
 * the one that started it, and thread lists leave it out), messages and tool calls. An older service's job has no
 * subagents count: its conversations are shown as they were.
 */
export function bringsText(c: Partial<Record<string, number>> | ImportTally): string {
  const k = (key: string) => (c as Partial<Record<string, number>>)[key]
  const subagents = k('subagents') ?? 0
  const split = subagents > 0 ? ` (${count(k('threads') ?? 0, 'thread')}, ${count(subagents, 'subagent run')} inside them)` : ''
  return `${count(k('sessions') ?? 0, 'conversation')}${split}: ${count(k('messages') ?? 0, 'message')}, ${count(k('calls') ?? 0, 'tool call')}`
}

/** One line of a job's progress. */
/** What a job going on waits for, from the service: "queued behind 2 other imports on Languid", "… until 21:53". */
export function waitingLine(j: ImportStatus): string | undefined {
  const until = j.pausedUntil && Date.parse(j.pausedUntil) > Date.now() ? ` until ${hhmm(j.pausedUntil)}` : ''
  if (j.waiting) return `${j.waiting}${until}`
  // An older service says only that it's paused.
  return until ? `paused for the PDS rate limit${until}` : undefined
}

export function statusLine(j: ImportStatus): string {
  const c = j.counts
  const going = j.status === 'running' || j.status === 'uploading' || j.status === 'queued'
  const paused = (going && waitingLine(j)) || ''
  let when = ''
  if (!going) {
    const end = j.endedAt ?? j.updatedAt
    if (end) when = ` (${hhmm(end)})`
  } else {
    // The last write, not the last save: a pause saves the job without anything moving. An older service has only
    // the last save, shown as such and never while paused.
    const bits = [paused, j.movedAt ? `last wrote ${hhmm(j.movedAt)}` : !paused && j.updatedAt ? `updated ${hhmm(j.updatedAt)}` : ''].filter(Boolean)
    if (bits.length) when = ` (${bits.join('; ')})`
  }
  const unit = unitOf(j.source, { db: j.source === 'opencode' || j.source === 'hermes' })
  const saved = j.dryRun ? '' : `; ${count(c.written ?? 0, 'record')} saved${c.records ? ` of ${(c.records ?? 0).toLocaleString('en-US')}` : ''}, ${(c.unchanged ?? 0).toLocaleString('en-US')} already there`
  return `${j.status}${when}: ${count(c.transcripts ?? 0, unit.one, unit.many)}, ${bringsText(c)}${saved}${j.errors.length ? `; ${j.errors.length.toLocaleString('en-US')} couldn't be read` : ''}${j.status === 'failed' && j.error ? `; ${j.error}` : ''}`
}

/**
 * "578 harness notes", "1 harness note", "2 sidechain lines in the main file": a count of what an adapter left out,
 * its noun made plural (the word before " in ", " with ", " past " or " from ", else the last), unless it already is.
 */
export function leftOut(n: number, what: string): string {
  const count = n.toLocaleString('en-US')
  if (n === 1) return `${count} ${what}`
  const m = /^(.*?)(\S+)((?: (?:in|with|past|from|of) .*)?)$/.exec(what)
  if (!m) return `${count} ${what}`
  const [, head, noun, tail] = m
  const plural = /s$/.test(noun) ? noun : /(x|ch|sh)$/.test(noun) ? `${noun}es` : `${noun}s`
  return `${count} ${head}${plural}${tail}`
}

/** A time on this computer's clock: HH:MM today, else the date too. */
export function hhmm(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString('en-CA')} ${time}`
}

/** What an import would bring, read on this computer with the same adapters and counts the service uses: nothing is uploaded. */
export interface DryRun extends ImportTally {
  transcripts: number
  /** Characters to send, and on disk before what the service never reads was left out. */
  bytes: number
  raw: number
  skipped: Record<string, number>
  errors: { transcript: string; error: string }[]
  /** Each conversation's id and the messages it brings: what checkImport compares with the agent. */
  conversations: { id: string; messages: number }[]
}

export async function dryRunTranscripts(source: TranscriptSource, list: AsyncIterable<LocalTranscript>, progress?: (r: DryRun) => void, rules?: StripRules): Promise<DryRun> {
  const { parseTranscript } = await import('./import/index.ts')
  const { emptyTally, sessionWrites, tallySession } = await import('./import/write.ts')
  const r: DryRun = { transcripts: 0, bytes: 0, raw: 0, ...emptyTally(), skipped: {}, errors: [], conversations: [] }
  for await (const t of list) {
    const files = []
    for (const f of t.files) {
      // Read as it would be sent: what the service's rules leave out is left out here too.
      const read = await readAll(f.read())
      r.raw += read.length
      const text = stripText(f.name, read, rules)
      r.bytes += text.length
      files.push({ name: f.name, text })
    }
    try {
      // As the service's worker reads it (src/import-run.ts): the same adapter, the same records, the same tally.
      const parsed = parseTranscript(source, { name: t.name, files })
      for (const [k, n] of Object.entries(parsed.skipped)) r.skipped[k] = (r.skipped[k] ?? 0) + n
      for (const s of parsed.sessions) {
        const w = sessionWrites(s, { source, owner: '', agent: '', job: 'dry-run', importedAt: '' })
        tallySession(r, s, w)
        r.conversations.push({ id: s.id, messages: w.counts.messages })
      }
      r.transcripts++
    } catch (e) {
      r.errors.push({ transcript: t.name, error: e instanceof Error ? e.message : String(e) })
    }
    progress?.(r)
  }
  return r
}

/** Count the transcripts a listing has (reading each file's list, not its contents; a ChatGPT export is read through once). */
export async function countTranscripts(list: AsyncIterable<LocalTranscript>): Promise<number> {
  let n = 0
  for await (const _ of list) n++
  return n
}

/** Follow a job until it ends, printing its progress when it changes. */
export async function waitForImport(client: ImportClient, job: string, print: (line: string) => void, each?: (j: ImportStatus) => void): Promise<ImportStatus> {
  let last = ''
  for (;;) {
    const j = await retrying(() => client.getImport(job))
    each?.(j)
    const line = statusLine(j)
    if (line !== last) print(line)
    last = line
    if (j.status === 'done' || j.status === 'failed' || j.status === 'cancelled' || j.status === 'abandoned') return j
    await new Promise((r) => setTimeout(r, 2000))
  }
}
