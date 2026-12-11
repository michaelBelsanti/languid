// Transcripts from other agent tools, before they become Languid records (docs/site/import.md). Each source's
// adapter (src/import/<source>.ts) turns what the owner uploaded into ImportedSessions; src/import/write.ts turns
// those into threads, messages, tool calls and results, as if the agent had run them under Languid's harness.

/** The tools a transcript can come from. `letta` and `letta-code` read the same formats (src/import/letta.ts). */
export const TRANSCRIPT_SOURCES = ['chatgpt', 'claude-code', 'codex', 'opencode', 'pi', 'letta', 'letta-code', 'atif', 'hermes'] as const
export type TranscriptSource = (typeof TRANSCRIPT_SOURCES)[number]
/** Each source as people know it: the tag imported threads carry. */
export const SOURCE_NAMES: Record<TranscriptSource, string> = { chatgpt: 'ChatGPT', 'claude-code': 'Claude Code', codex: 'Codex', opencode: 'OpenCode', pi: 'pi', letta: 'Letta', 'letta-code': 'Letta Code', atif: 'ATIF', hermes: 'Hermes' }
export const sourceName = (s: string) => (Object.hasOwn(SOURCE_NAMES, s) ? SOURCE_NAMES[s as TranscriptSource] : s)
export const isTranscriptSource = (s: unknown): s is TranscriptSource => typeof s === 'string' && (TRANSCRIPT_SOURCES as readonly string[]).includes(s)

/** One uploaded file: its path as the owner's computer named it (a hint only), and its text. */
export interface UploadedFile {
  name: string
  text: string
}

/**
 * One unit an adapter reads: a file, or files that belong together (a Claude Code session and its subagents'
 * transcripts, a Letta Code conversation's messages and system prompt).
 */
export interface Transcript {
  name: string
  files: UploadedFile[]
}

export interface ImportedCall {
  /** The source's own call id. Made up from the turn's position when the source has none. */
  id: string
  name: string
  /** Arguments as JSON text. */
  args: string
  result?: { output: string; isError: boolean; at?: string }
  /** A subagent's session this call started, when the source says. */
  child?: string
}

export type ImportedTurn =
  | { role: 'user'; id?: string; at?: string; text: string; images?: number }
  | {
    role: 'assistant'
    id?: string
    at?: string
    /** The source's own model id, kept raw. */
    model?: string
    provider?: string
    text: string
    thinking?: string[]
    /** The source kept reasoning it can't show (encrypted or redacted). */
    hiddenThinking?: boolean
    calls: ImportedCall[]
    usage?: { input: number; output: number; cacheRead: number; cacheWrite: number }
    stopReason?: string
    error?: string
  }
  /** The source summarized the context here (a compaction): kept as a note in the thread. */
  | { role: 'summary'; id?: string; at?: string; text: string }

export interface ImportedSession {
  /** The source's conversation or session id: what makes a rerun land on the same thread. */
  id: string
  title?: string
  createdAt?: string
  updatedAt?: string
  /** The model the session mostly ran on, raw. */
  model?: string
  /** The tool's version that wrote it, when the file says. */
  sourceVersion?: string
  /** The system prompt or instructions the session ran with, when the source kept them. */
  system?: string
  /** The working directory or project it ran in. */
  cwd?: string
  /** Where the session ran, as the source names it (Hermes: cli, telegram, discord…). */
  platform?: string
  /** A subagent's session: the session that started it and the call that did. */
  parent?: { session: string; callId?: string }
  turns: ImportedTurn[]
}

/** What an adapter makes of one transcript: its sessions, and anything it left out, by kind. */
export interface ParsedTranscript {
  sessions: ImportedSession[]
  skipped: Record<string, number>
}

export class TranscriptError extends Error {}

// ---- helpers the adapters share --------------------------------------------------------------

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
export const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** An ISO time from seconds, milliseconds or a date string; undefined when it isn't one. */
export function isoTime(v: unknown): string | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
    const ms = v < 1e11 ? v * 1000 : v < 1e14 ? v : v / 1000
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
  }
  if (typeof v === 'string' && v) {
    const ms = Date.parse(v)
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
  }
  return undefined
}

/** JSON text for arguments: strings kept as given, anything else serialized. */
export const argsText = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v ?? {}))

/** Text out of a string, or a list of parts with `text` (other parts named in brackets, or dropped). */
export function textOf(content: unknown, opts: { name?: boolean } = {}): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return isObj(content) && typeof content.text === 'string' ? content.text : ''
  return content
    .map((p) => {
      if (typeof p === 'string') return p
      if (!isObj(p)) return ''
      if (typeof p.text === 'string') return p.text
      return opts.name && typeof p.type === 'string' ? `[${p.type}]` : ''
    })
    .filter(Boolean)
    .join('\n')
}

/** Lines of JSON, skipping blank and unreadable ones (counted). */
export function jsonLines(text: string, skipped: Record<string, number>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const line of text.split('\n')) {
    const l = line.trim()
    if (!l) continue
    try {
      const v = JSON.parse(l)
      if (isObj(v)) out.push(v)
      else bump(skipped, 'not an object')
    } catch {
      bump(skipped, 'unreadable line')
    }
  }
  return out
}

export const bump = (m: Record<string, number>, k: string, n = 1) => {
  m[k] = (m[k] ?? 0) + n
}

/** Parse JSON, or throw a TranscriptError naming the file. */
export function parseJson(f: UploadedFile): unknown {
  try {
    return JSON.parse(f.text)
  } catch {
    throw new TranscriptError(`${f.name}: not JSON`)
  }
}

/**
 * Attach each tool result to its call by id, across the session: results often come in a later turn than the call.
 * Returns how many results had no call (left out).
 */
export function linkResults(turns: ImportedTurn[], results: { callId: string; output: string; isError: boolean; at?: string }[]): number {
  const calls = new Map<string, ImportedCall>()
  for (const t of turns) if (t.role === 'assistant') for (const c of t.calls) calls.set(c.id, c)
  let orphans = 0
  for (const r of results) {
    const c = calls.get(r.callId)
    if (!c) orphans++
    else if (!c.result) c.result = { output: r.output, isError: r.isError, ...(r.at ? { at: r.at } : {}) }
  }
  return orphans
}

/** The model most of a session's replies came from. */
export function mainModel(turns: ImportedTurn[]): string | undefined {
  const n = new Map<string, number>()
  for (const t of turns) if (t.role === 'assistant' && t.model) n.set(t.model, (n.get(t.model) ?? 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]
}

/**
 * What a person said, as a title would show it: harness blocks (system reminders, command output and caveats) go
 * whole, envelopes (`<wake …>`, `<message …>`, `<command-name>`) keep only the words inside them, and attachment
 * references (`@"…"`, `@/…`) and local paths go. Empty when nothing a person wrote is left.
 */
export function titleText(text: string): string {
  const t = text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    // Blocks a harness adds, whose contents aren't the person's words.
    .replace(/<(system-reminder|local-command-stdout|local-command-stderr|local-command-caveat|command-message|command-args|user-prompt-submit-hook|environment_context|user_instructions|context_update|ide_[a-z_]+)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    // Envelopes: the words inside stay.
    .replace(/<\/?[A-Za-z][\w:-]*(\s[^<>]*)?\/?>/g, ' ')
    // Attachment references and local paths.
    .replace(/@"[^"]*"/g, ' ')
    .replace(/(^|\s)@?(~\/|\/(Users|home|private|tmp|var|root|mnt|Volumes|opt|etc)\/|[A-Za-z]:\\)[^\s"'`)]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  // Only punctuation or a slash command's name left: nothing to title by.
  return /[\p{L}\p{N}]/u.test(t) && !/^\/[\w:-]+$/.test(t) ? t : ''
}

/** A title as imported threads show it: a source's own title cleaned like a person's words; undefined when nothing is left. */
export function cleanTitle(title: string | undefined): string | undefined {
  const t = title ? titleText(title) : ''
  return t ? (t.length > 80 ? `${t.slice(0, 79)}…` : t) : undefined
}

/** A short title from the first thing the owner said that isn't a harness's envelope, an attachment or a path. */
export function titleFrom(turns: ImportedTurn[]): string | undefined {
  for (const t of turns) {
    if (t.role !== 'user') continue
    const title = cleanTitle(t.text)
    if (title) return title
  }
  return undefined
}

/** The session's own title (cleaned) when it has one, else one from what the owner said first. */
export const sessionTitle = (own: string | undefined, turns: ImportedTurn[]): string | undefined => cleanTitle(own) ?? titleFrom(turns)
