// The error stream: every error Languid sees, grouped by signature, for agents to read (the ops agent's
// ops_log mode "errors", `languid errors list --json`, ai.languid.ops.listErrors).
//
// It is derived, not stored: the groups are worked out from the ops log's events (src/ops.ts, error
// and warn, 90 days on the PDS), so they survive restarts and rebuild themselves. Only the status a
// maintainer gives a group (acknowledged, resolved) is kept, as ai.languid.ops.errorStatus records in
// the ops space keyed by signature. A resolved group that happens again afterwards shows as regressed.
//
// A signature is a hash of where the error came from (source), what it was (code: UND_ERR_SOCKET,
// ScopeMissingError, HTTP 404, unknown-command, …) and its message with ids, numbers, DIDs, URLs'
// paths and queries, emails and quoted text taken out, so the same failure for different agents or
// records is one group. Nothing here reads any agent's content: ops events are scrubbed metadata.

import crypto from 'node:crypto'
import type { Level, OpsEvent } from './ops.ts'

export const ERROR_STATUS_COLLECTION = 'ai.languid.ops.errorStatus'

/** Where an error came from. */
export const ERROR_SOURCES = ['service', 'xrpc', 'run', 'job', 'cli', 'browser', 'computer', 'integration'] as const
export type ErrorSource = (typeof ERROR_SOURCES)[number]

/** What a maintainer said about a group. `open` clears an earlier status. */
export const ERROR_STATUSES = ['open', 'acknowledged', 'resolved'] as const
export type ErrorStatusValue = (typeof ERROR_STATUSES)[number]
/** A group's status as shown: a resolved group seen again since is `regressed`. */
export type ShownStatus = ErrorStatusValue | 'regressed'

/** ai.languid.ops.errorStatus, rkey = signature. */
export interface ErrorStatusRecord {
  status: ErrorStatusValue
  note?: string
  /** The service version when it was set: a resolved group that recurs on a newer one is regressed. */
  version?: string
  updatedAt: string
}

export interface ErrorGroup {
  signature: string
  source: ErrorSource
  code: string
  /** The ops kind of its latest occurrence. */
  kind: string
  level: Level
  /** The normalized message the signature hashes. */
  title: string
  /** The latest occurrence's message (already scrubbed by the ops log), with queries and emails removed. */
  sample: string
  /** Occurrences over everything kept (90 days), and within the asked window. */
  count: number
  recent: number
  firstSeen: string
  lastSeen: string
  firstVersion?: string
  lastVersion?: string
  /** Client versions seen (the CLI's), newest last. */
  clients?: string[]
  /** Agents or owners it concerned (agent handles where known), at most 20, and how many in all. */
  subjects: string[]
  subjectCount: number
  methods: string[]
  status: ShownStatus
  statusNote?: string
  statusAt?: string
}

export interface ErrorOccurrence {
  at: string
  lastAt?: string
  count: number
  level: Level
  kind: string
  subject?: string
  method?: string
  name?: string
  version?: string
  client?: string
  message: string
}

/** An ops kind's source. */
export function sourceOf(ev: Pick<OpsEvent, 'kind' | 'method'>): ErrorSource {
  switch (ev.kind) {
    case 'client':
      return 'browser'
    case 'computer':
      return 'computer'
    case 'report':
      return /^install /.test(ev.method ?? '') ? 'computer' : 'cli'
    case 'cli':
      return 'cli'
    case 'xrpc':
      return 'xrpc'
    case 'run':
    case 'model':
    case 'wakeup':
    case 'model-auth':
    case 'tool':
      return 'run'
    case 'job':
      return 'job'
    case 'inbound':
    case 'mcp':
    case 'sends':
      return 'integration'
    default:
      return 'service'
  }
}

const GENERIC_NAMES = new Set(['Error', 'TypeError', 'XrpcError', 'XrpcHttpError', 'AbortError', 'RangeError', 'SyntaxError', 'ReferenceError', 'TelemetryError'])
const NET_CODE = /\b(UND_ERR_[A-Z_]+|E(?:CONNRESET|CONNREFUSED|CONNABORTED|TIMEDOUT|NOTFOUND|AI_AGAIN|PIPE|HOSTUNREACH|NETUNREACH|NETDOWN|ACCES|NOENT|ADDRINUSE|MFILE|PROTO|NOSPC|PERM|EXIST|ISDIR|NOTDIR|ROFS|NOMEM|DQUOT))\b/
// An XRPC or library error name in the message: ScopeMissingError, AuthRequired, RecordNotFound, …
const NAMED = /\b([A-Z][a-z]+(?:[A-Z][a-z]+)*(?:Error|Required|NotFound|Missing|Invalid|Denied|Exceeded|Limit|Expired|Unavailable|Refused))\b/
const HTTP = /\b(?:HTTP|status|code)\s*:?\s*([45]\d\d)\b|\b([45]\d\d)\s+(?:Not Found|Forbidden|Unauthorized|Bad Request|Bad Gateway|Service Unavailable|Gateway Timeout|Internal Server Error|Too Many Requests|Conflict|Payload Too Large)\b|^([45]\d\d)\b/i

/** What an error was, in one token: a network code, an error name, an HTTP status, or its kind. */
export function codeOf(ev: Pick<OpsEvent, 'kind' | 'message' | 'name'>): string {
  const text = `${ev.message ?? ''}`
  const net = NET_CODE.exec(`${text} ${ev.name ?? ''}`)?.[1]
  if (net) return net
  if (ev.name && !GENERIC_NAMES.has(ev.name) && /^[A-Za-z][\w.-]{1,60}$/.test(ev.name)) return ev.name
  if (/^(unknown command|no command)\b/i.test(text)) return 'unknown-command'
  const named = NAMED.exec(text)?.[1]
  if (named && !GENERIC_NAMES.has(named)) return named
  const http = HTTP.exec(text)
  const status = http?.[1] ?? http?.[2] ?? http?.[3]
  if (status) return `HTTP ${status}`
  if (/\btimed? ?out\b|\btimeout\b/i.test(text)) return 'timeout'
  if (ev.name && ev.name !== 'Error') return ev.name
  return ev.kind
}

/** Emails, URL queries and fragments out: for anything shown. */
export function cleanSample(message: string, max = 500): string {
  const s = message
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
    .replace(/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/g, '$1')
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

/** The message with everything that varies between occurrences taken out: what the signature hashes. */
export function normalizeMessage(message: string): string {
  let s = (message ?? '').split('\n')[0]
  s = s
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
    .replace(/at:\/\/[^\s"'<>)]+/g, '<at-uri>')
    .replace(/\bdid:(plc|web|key):[A-Za-z0-9._:%-]+/g, '<did>')
    // A URL keeps its host; its path and query vary with ids.
    .replace(/\b(https?|wss?):\/\/([^\s/?#"'<>]+)[^\s"'<>)]*/g, '$1://$2/…')
    .replace(/@[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+/gi, '@<handle>')
    .replace(/"[^"\n]{1,200}"|“[^”\n]{1,200}”|‘[^’\n]{1,200}’/g, '"…"')
    .replace(/'[^'\s][^'\n]{0,198}'/g, "'…'")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b(?=[a-z2-7]*\d)[a-z2-7]{13}\b/g, '<id>')
    .replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gi, '<id>')
    .replace(/\b[a-z]+_[A-Za-z0-9]{8,}\b/g, '<id>')
    .replace(/\d+(\.\d+)*/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
  return s.length > 300 ? `${s.slice(0, 299)}…` : s
}

export function signatureOf(source: string, code: string, title: string): string {
  return crypto.createHash('sha256').update(`${source}\n${code}\n${title}`).digest('hex').slice(0, 12)
}

export interface Classified {
  signature: string
  source: ErrorSource
  code: string
  title: string
}

export function classify(ev: OpsEvent): Classified {
  const source = sourceOf(ev)
  const code = codeOf(ev)
  const title = normalizeMessage(ev.message)
  return { signature: signatureOf(source, code, title), source, code, title }
}

export interface ErrorQuery {
  /** Groups last seen at or after this ISO time. */
  since: string
  source?: string
  code?: string
  /** An agent name, handle or owner DID the group concerned. */
  subject?: string
  /** Default: everything but resolved. `all` for every group. */
  status?: string
  /** Include warnings (default true). */
  warn?: boolean
  limit?: number
}

/** Which levels count as errors. Info events (boots, compactions, routine notes) never do. */
const isError = (ev: OpsEvent, warn: boolean) => ev.level === 'error' || (warn && ev.level === 'warn')

const LEVEL_RANK: Record<Level, number> = { error: 2, warn: 1, info: 0 }

export function shownStatus(rec: ErrorStatusRecord | undefined, lastSeen: string): ShownStatus {
  if (!rec) return 'open'
  if (rec.status === 'resolved' && lastSeen > rec.updatedAt) return 'regressed'
  return rec.status
}

/** One pass over the events: every group, newest first, before filters. */
export function groupErrors(
  events: OpsEvent[],
  statuses: Map<string, ErrorStatusRecord>,
  opts: { since: string; warn?: boolean; label?: (subject: string) => string },
): ErrorGroup[] {
  const warn = opts.warn !== false
  const groups = new Map<string, ErrorGroup & { _subjects: Set<string>; _methods: Set<string>; _clients: Set<string>; _first: string }>()
  // Oldest first, so first/last version and sample come out right.
  const sorted = events.filter((e) => isError(e, warn)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  for (const ev of sorted) {
    const c = classify(ev)
    const n = Math.max(1, ev.count ?? 1)
    const last = ev.lastAt ?? ev.createdAt
    let g = groups.get(c.signature)
    if (!g) {
      g = {
        signature: c.signature, source: c.source, code: c.code, kind: ev.kind, level: ev.level, title: c.title, sample: cleanSample(ev.message),
        count: 0, recent: 0, firstSeen: ev.createdAt, lastSeen: last, subjects: [], subjectCount: 0, methods: [], status: 'open',
        _subjects: new Set(), _methods: new Set(), _clients: new Set(), _first: ev.createdAt,
      }
      if (ev.version) g.firstVersion = ev.version
      groups.set(c.signature, g)
    }
    g.count += n
    if (last >= opts.since) g.recent += ev.createdAt >= opts.since ? n : 1
    if (last >= g.lastSeen) {
      g.lastSeen = last
      g.kind = ev.kind
      g.sample = cleanSample(ev.message)
      if (ev.version) g.lastVersion = ev.version
    }
    if (LEVEL_RANK[ev.level] > LEVEL_RANK[g.level]) g.level = ev.level
    if (ev.subject) g._subjects.add(opts.label ? opts.label(ev.subject) : ev.subject)
    if (ev.method) g._methods.add(ev.method)
    if (ev.client) g._clients.add(ev.client)
  }
  const out: ErrorGroup[] = []
  for (const g of groups.values()) {
    const { _subjects, _methods, _clients, _first: _f, ...rest } = g
    const rec = statuses.get(g.signature)
    const group: ErrorGroup = { ...rest, subjects: [..._subjects].slice(0, 20), subjectCount: _subjects.size, methods: [..._methods].slice(-5), status: shownStatus(rec, g.lastSeen) }
    if (_clients.size) group.clients = [..._clients].slice(-5)
    if (!group.lastVersion && group.firstVersion) group.lastVersion = group.firstVersion
    if (rec?.note) group.statusNote = rec.note
    if (rec) group.statusAt = rec.updatedAt
    out.push(group)
  }
  return out.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
}

/** Check a query's filters; throws with a message for the caller. */
export function checkQuery(q: { source?: unknown; status?: unknown }) {
  if (q.source !== undefined && !(ERROR_SOURCES as readonly string[]).includes(String(q.source))) throw new Error(`source must be one of ${ERROR_SOURCES.join(', ')}`)
  if (q.status !== undefined && !['all', 'regressed', ...ERROR_STATUSES].includes(String(q.status))) throw new Error('status must be open, acknowledged, resolved, regressed or all')
}

/** The groups a query asks for, newest first. */
export function listErrors(events: OpsEvent[], statuses: Map<string, ErrorStatusRecord>, q: ErrorQuery, label?: (subject: string) => string): { groups: ErrorGroup[]; total: number } {
  checkQuery(q)
  const code = q.code?.toLowerCase()
  const subject = q.subject?.replace(/^@/, '').toLowerCase()
  const all = groupErrors(events, statuses, { since: q.since, warn: q.warn, label }).filter(
    (g) =>
      g.lastSeen >= q.since &&
      (!q.source || g.source === q.source) &&
      (!code || g.code.toLowerCase() === code || g.code.toLowerCase().includes(code)) &&
      (!subject || g.subjects.some((s) => s.toLowerCase() === subject)) &&
      (q.status === 'all' ? true : q.status ? g.status === q.status : g.status !== 'resolved'),
  )
  const limit = Math.min(500, Math.max(1, Math.floor(Number(q.limit) || 50)))
  return { groups: all.slice(0, limit), total: all.length }
}

/** One group and its latest occurrences. Undefined when no kept event has this signature. */
export function getError(events: OpsEvent[], statuses: Map<string, ErrorStatusRecord>, signature: string, limit = 20, label?: (subject: string) => string): { group: ErrorGroup; occurrences: ErrorOccurrence[] } | undefined {
  const mine = events.filter((e) => (e.level === 'error' || e.level === 'warn') && classify(e).signature === signature)
  if (!mine.length) return
  const group = groupErrors(mine, statuses, { since: '0000', label })[0]
  const occurrences = mine
    .sort((a, b) => (b.lastAt ?? b.createdAt).localeCompare(a.lastAt ?? a.createdAt))
    .slice(0, Math.min(200, Math.max(1, limit)))
    .map((e): ErrorOccurrence => {
      const o: ErrorOccurrence = { at: e.createdAt, count: Math.max(1, e.count ?? 1), level: e.level, kind: e.kind, message: cleanSample(e.message, 1000) }
      if (e.lastAt) o.lastAt = e.lastAt
      if (e.subject) o.subject = label ? label(e.subject) : e.subject
      if (e.method) o.method = e.method
      if (e.name) o.name = e.name
      if (e.version) o.version = e.version
      if (e.client) o.client = e.client
      return o
    })
  return { group, occurrences }
}

const utc = (iso: string) => `${iso.replace('T', ' ').slice(0, 16)} UTC`

/** One group as a line (with an indented sample), for agents and the CLI. */
export function errorGroupLine(g: ErrorGroup): string {
  const seen = g.recent !== g.count ? `x${g.count} (${g.recent} in window)` : `x${g.count}`
  const who = g.subjectCount ? `, ${g.subjectCount} subject(s): ${g.subjects.slice(0, 5).join(', ')}${g.subjectCount > 5 ? ', …' : ''}` : ''
  const ver = g.lastVersion ? `, version ${g.lastVersion.slice(0, 12)}${g.firstVersion && g.firstVersion !== g.lastVersion ? ` (first ${g.firstVersion.slice(0, 12)})` : ''}` : ''
  const clients = g.clients?.length ? `, clients ${g.clients.join(', ')}` : ''
  const status = g.status === 'open' ? '' : ` [${g.status}${g.statusNote ? `: ${g.statusNote.slice(0, 120)}` : ''}]`
  return (
    `- ${g.signature} ${g.level} ${g.source} ${g.code} ${seen}${status}: first ${utc(g.firstSeen)}, last ${utc(g.lastSeen)}${who}${ver}${clients}${g.methods.length ? `, in ${g.methods.join('; ')}` : ''}\n` +
    `  ${g.sample.replace(/\s+/g, ' ').slice(0, 300)}`
  )
}

/** A list of groups as text. */
export function errorListText(r: { groups: ErrorGroup[]; total: number }, q: ErrorQuery, note = ''): string {
  const what = [q.status && q.status !== 'all' ? q.status : q.status === 'all' ? '' : 'unresolved', q.source, q.code && `code ${q.code}`, q.subject && `for ${q.subject}`].filter(Boolean).join(' ')
  if (!r.groups.length) return `No ${what ? `${what} ` : ''}error groups seen since ${utc(q.since)}${note}.`
  return [
    `${r.total} ${what ? `${what} ` : ''}error group(s) seen since ${utc(q.since)}${r.total > r.groups.length ? `, newest ${r.groups.length} shown` : ''}${note}. Each: signature, level, source, code, count, then the latest message. Details: the signature.`,
    ...r.groups.map(errorGroupLine),
  ].join('\n')
}

/** One group and its occurrences as text. */
export function errorDetailText(d: { group: ErrorGroup; occurrences: ErrorOccurrence[] }): string {
  const g = d.group
  return [
    errorGroupLine(g),
    `  Normalized: ${g.title}`,
    `  Status: ${g.status}${g.statusAt ? ` since ${utc(g.statusAt)}` : ''}${g.statusNote ? ` (${g.statusNote})` : ''}`,
    `Latest ${d.occurrences.length} occurrence(s):`,
    ...d.occurrences.map(
      (o) =>
        `- ${utc(o.at)}${o.count > 1 ? ` x${o.count}${o.lastAt ? ` (last ${utc(o.lastAt)})` : ''}` : ''} ${o.level} ${o.kind}${o.subject ? ` ${o.subject}` : ''}${o.method ? ` in ${o.method}` : ''}${o.version ? ` @${o.version.slice(0, 12)}` : ''}${o.client ? ` client ${o.client}` : ''}: ${o.message.replace(/\s+/g, ' ').slice(0, 500)}`,
    ),
  ].join('\n')
}

/** "24h", "7d", "30m", "2w" as hours; undefined for anything else (an ISO time, a bare number of hours). */
export function durationHours(v: unknown): number | undefined {
  const m = typeof v === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*(m|h|d|w)\s*$/i.exec(v) : null
  if (!m) return
  return Number(m[1]) * { m: 1 / 60, h: 1, d: 24, w: 168 }[m[2].toLowerCase() as 'm' | 'h' | 'd' | 'w']
}
