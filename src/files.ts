// An agent's memory as files (docs/design.md, Memory): one ai.languid.file record per file in the agent's
// space, keyed by TID, with its path as a field. Folders come from paths; nothing stores them.
//
// This module is the part that needs no store: paths, frontmatter, and how files read to the agent (the
// memory tool's views and the prompt's <pinned_files> and <files>). The store (src/store.ts) keeps the
// records and their revisions; the methods (src/methods.ts) and the memory tool call it.
//
// Paths are shown rooted at the collection, `ai.languid.file/notes.md`, so the agent sees where a file
// really lives (Cameron, 2026-12-10: no made-up /memories root). They're stored without that root.

import type { ImportOrigin } from './records.ts'
import { dropped } from './dropped.ts'

export const FILE_NSID = 'ai.languid.file'
export const FILE_REVISION_NSID = 'ai.languid.file.revision'
/** The root every path is shown under. */
export const FILE_ROOT = FILE_NSID
/** The most text a file holds, whatever its limit. */
export const FILE_TEXT_MAX = 100_000
/** A new file's limit when nobody set one: the same budget a new block had. */
export const DEFAULT_FILE_LIMIT = 5000
/** The most a pinned file's limit can be set to, or a file can hold when the agent pins it: it's in every turn. */
export const PINNED_FILE_MAX = 20_000
/** Revisions kept per file; older ones are deleted as new ones are written. */
export const REVISIONS_KEPT = 50
/** A folder with more files than this is listed in <files> as one line: its count and frontmatter keys. */
export const FOLDER_COLLAPSE = 20
const PATH_MAX = 512
const SEGMENT_MAX = 128
const PROPS_MAX = 50
const PROP_STRING_MAX = 2000

export type PropValue = string | number | boolean | string[]

/** ai.languid.file: one file. `text` or `blob`, never both. */
export interface FileRecord {
  path: string
  description?: string
  text?: string
  blob?: { $type: 'blob'; ref: { $link: string }; mimeType: string; size: number }
  mimeType: string
  props?: Record<string, PropValue>
  /** Shown in full every turn. */
  pinned?: boolean
  /** Most characters in `text`. */
  limit?: number
  readOnly?: boolean
  /** DID of the account the file is about. */
  subject?: string
  /** The memory block this file was made from (the block's label), when it was migrated. */
  block?: string
  imported?: ImportOrigin
  createdAt: string
  updatedAt: string
}

/** Who changed a file, through what. */
export type RevisionVia = 'agent' | 'web' | 'api' | 'correction' | 'migration'

/** ai.languid.file.revision: a file's text before one change, so the change can be undone. */
export interface FileRevision {
  /** The file's AT URI. */
  file: string
  /** Its path when the change was made. */
  path: string
  /** The text before the change. */
  text: string
  /** Its description and pinned state before the change. */
  description?: string
  pinned?: boolean
  props?: Record<string, PropValue>
  /** The change deleted the file. */
  deleted?: boolean
  by: string
  via: RevisionVia
  undoneAt?: string
  createdAt: string
}

/** The limit a file is held to. */
export const limitOf = (f: Pick<FileRecord, 'limit'>) => Math.min(FILE_TEXT_MAX, f.limit ?? DEFAULT_FILE_LIMIT)

/** A path as shown: `ai.languid.file/notes.md`. A folder ends in a slash. */
export const shown = (path: string) => (path ? `${FILE_ROOT}/${path}` : `${FILE_ROOT}/`)

/**
 * A path as given (with or without the `ai.languid.file/` root or a leading slash) as stored: no root, no
 * leading or trailing slash. '' is the root. Throws on another root, `..`, empty segments or odd characters.
 */
export function normalizePath(raw: unknown, opts: { folder?: boolean } = {}): string {
  if (typeof raw !== 'string') throw new Error('path is required')
  let p = raw.trim().replace(/^\/+/, '')
  if (p === FILE_ROOT || p.startsWith(`${FILE_ROOT}/`)) p = p.slice(FILE_ROOT.length).replace(/^\/+/, '')
  else if (p.startsWith('ai.languid.') || p.startsWith('memories/') || p === 'memories' || /^[a-z]+:\/\//.test(p))
    throw new Error(`${raw} isn't one of your files: paths are under ${FILE_ROOT}/, like ${FILE_ROOT}/notes.md`)
  p = p.replace(/\/+$/, '')
  if (!p) {
    if (opts.folder) return ''
    throw new Error(`name a file under ${FILE_ROOT}/, like ${FILE_ROOT}/notes.md`)
  }
  if (p.length > PATH_MAX) throw new Error(`path is longer than ${PATH_MAX} characters`)
  for (const seg of p.split('/')) {
    if (!seg) throw new Error(`${raw}: empty folder name`)
    if (seg === '.' || seg === '..') throw new Error(`${raw}: . and .. aren't allowed`)
    if (seg.length > SEGMENT_MAX) throw new Error(`${raw}: a name is longer than ${SEGMENT_MAX} characters`)
    if (!/^[A-Za-z0-9._@~+:=, ()'&#!-]+$/.test(seg)) throw new Error(`${raw}: use letters, digits, spaces and . _ - @ : in names`)
  }
  return p
}

/** The label a block would have for this path: its name without `.md`. The block tools and old clients use it. */
export const labelOf = (path: string) => path.replace(/\.md$/, '')

/** The path a block label names: the label plus `.md`, unless it already has an extension. */
export const pathOfLabel = (label: string) => (label.endsWith('.md') ? label : `${label}.md`)

// ---- frontmatter ------------------------------------------------------------------------------

const KEY = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/
/** Keys that are the file's own fields, not props. */
const OWN_KEYS = new Set(['description', 'pinned', 'subject'])

/** A value as YAML: plain when that reads back the same, else JSON (a valid YAML flow scalar). */
function yamlValue(v: PropValue): string {
  if (typeof v === 'boolean' || typeof v === 'number') return String(v)
  if (Array.isArray(v)) return `[${v.map((s) => yamlString(s)).join(', ')}]`
  return yamlString(v)
}

function yamlString(s: string): string {
  const plain = s && s === s.trim() && !/^[-?:,[\]{}#&*!|>'"%@`]/.test(s) && !/: |\s#|[\n\r\t]/.test(s) && !/[:,[\]{}]$/.test(s) && !/^(true|false|null|~|yes|no|on|off|-?\d+(\.\d+)?)$/i.test(s)
  return plain ? s : JSON.stringify(s)
}

function parseValue(raw: string, line: number): PropValue {
  const v = raw.trim()
  if (v === 'true' || v === 'false') return v === 'true'
  if (/^-?\d{1,15}$/.test(v)) return Number(v)
  if (v.startsWith('"')) {
    try {
      const s = JSON.parse(v)
      if (typeof s === 'string') return s
    } catch (e) {
      dropped('Not JSON: refused below', e)
    }
    throw new Error(`frontmatter line ${line}: a quoted value must be one "..." string`)
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'")
  if (v.startsWith('[')) {
    if (!v.endsWith(']')) throw new Error(`frontmatter line ${line}: a list is [a, b, c] on one line`)
    try {
      const a = JSON.parse(v)
      if (Array.isArray(a) && a.every((x) => typeof x === 'string')) return a
    } catch (e) {
      dropped('Not JSON: read as a YAML flow list below', e)
    }
    const inner = v.slice(1, -1).trim()
    return inner ? inner.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean) : []
  }
  const plain = v.replace(/\s+#.*$/, '')
  if (plain !== v) return parseValue(plain, line)
  if (/^-?\d+\.\d+$/.test(v)) throw new Error(`frontmatter line ${line}: numbers are whole numbers; write "${v}" in quotes to keep it as text`)
  return v
}

/** What frontmatter sets. Keys left out are left as they were. */
export interface Frontmatter {
  description?: string
  pinned?: boolean
  /** Who the file is about, as written: a DID, a handle, "self" or "owner". */
  subject?: string
  props?: Record<string, PropValue>
}

/** A file's text as the agent reads it: frontmatter (description, pinned, props) then the body. */
export function renderDocument(f: Pick<FileRecord, 'description' | 'pinned' | 'props' | 'text' | 'subject'>, subjectHandle?: string): string {
  const lines = ['---']
  if (f.description) lines.push(`description: ${yamlString(f.description)}`)
  lines.push(`pinned: ${f.pinned === true}`)
  if (f.subject) lines.push(`subject: ${f.subject}${subjectHandle ? `  # ${subjectHandle}` : ''}`)
  for (const [k, v] of Object.entries(f.props ?? {})) lines.push(`${k}: ${yamlValue(v)}`)
  lines.push('---')
  return `${lines.join('\n')}\n${f.text ?? ''}`
}

/** Props alone as frontmatter, for a pinned file in the prompt (its description and pin are the tag's). */
export function renderProps(props: Record<string, PropValue> | undefined): string {
  const keys = Object.entries(props ?? {})
  if (!keys.length) return ''
  return `---\n${keys.map(([k, v]) => `${k}: ${yamlValue(v)}`).join('\n')}\n---\n`
}

/** Split text into its frontmatter (if it starts with one) and body. */
export function parseDocument(text: string): { front?: Frontmatter; body: string } {
  const all = text.split('\n')
  if (all[0]?.trimEnd() !== '---') return { body: text }
  const end = all.findIndex((l, i) => i > 0 && l.trimEnd() === '---')
  if (end < 0) return { body: text }
  const front: Frontmatter = {}
  const props: Record<string, PropValue> = {}
  const lines = all.slice(1, end).map((l) => l.replace(/\r$/, ''))
  lines.forEach((line, i) => {
    if (!line.trim() || line.trim().startsWith('#')) return
    const at = line.indexOf(':')
    if (at < 1) throw new Error(`frontmatter line ${i + 2} isn't "key: value"`)
    const key = line.slice(0, at).trim()
    if (!KEY.test(key)) throw new Error(`frontmatter line ${i + 2}: "${key}" isn't a usable key (letters, digits, _ and -)`)
    const value = parseValue(line.slice(at + 1), i + 2)
    if (key === 'description') {
      if (typeof value !== 'string' && typeof value !== 'number') throw new Error('frontmatter: description is one line of text')
      front.description = String(value)
    } else if (key === 'subject') {
      if (typeof value !== 'string') throw new Error('frontmatter: subject is a DID, a handle, "self" or "owner"')
      front.subject = value.trim()
    } else if (key === 'pinned') {
      if (typeof value !== 'boolean') throw new Error('frontmatter: pinned is true or false')
      front.pinned = value
    } else {
      if (typeof value === 'string' && value.length > PROP_STRING_MAX) throw new Error(`frontmatter: ${key} is longer than ${PROP_STRING_MAX} characters`)
      props[key] = value
    }
  })
  if (Object.keys(props).length > PROPS_MAX) throw new Error(`frontmatter: at most ${PROPS_MAX} keys`)
  front.props = props
  return { front, body: all.slice(end + 1).join('\n') }
}

/** Whether a key is one of a file's own fields rather than a prop. */
export const isOwnKey = (k: string) => OWN_KEYS.has(k)

// ---- views --------------------------------------------------------------------------------------

const size = (n: number) => (n < 1000 ? `${n}` : n < 100_000 ? `${(n / 1000).toFixed(1)}K` : `${Math.round(n / 1000)}K`)

/** A view_range as a model sent it, made into 1-based inclusive lines within a file of `count` lines. Never refuses: extra
 * items are ignored, [start] or a bare number runs to the end, -1 (or any end past the file, or before the start) means the last
 * line, and a start past the file shows its last line. Numbers may come as strings. */
export function viewLines(range: unknown, count: number): { from: number; to: number } {
  const all = { from: 1, to: count }
  if (range === undefined || range === null || range === '') return all
  const raw: unknown[] = Array.isArray(range) ? range : typeof range === 'string' ? (range.match(/(?<!\d)-?\d+/g) ?? []) : [range]
  const nums = raw.slice(0, 2).map((n) => (typeof n === 'string' ? Number.parseInt(n, 10) : typeof n === 'number' ? Math.trunc(n) : Number.NaN))
  if (!Number.isFinite(nums[0])) return all
  const from = Math.min(Math.max(1, nums[0]), Math.max(1, count))
  const end = nums[1]
  const to = !Number.isFinite(end) || end < 0 || end > count || end < from ? count : end
  return { from, to }
}

/** One file's text with line numbers, as the memory tool's view shows it. `range` is 1-based and inclusive; -1 ends at the last line. */
export function numbered(path: string, doc: string, range?: unknown): string {
  const lines = doc.split('\n')
  const { from, to } = viewLines(range, lines.length)
  const out = lines.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(6)}\t${l}`)
  const note = to < lines.length || from > 1 ? ` (lines ${from}-${to} of ${lines.length})` : ''
  return `Here's the content of ${shown(path)} with line numbers${note}:\n${out.join('\n')}`
}

/** What a listing needs to know about a file. */
export interface FileEntry {
  path: string
  description?: string
  pinned?: boolean
  readOnly?: boolean
  chars: number
  props?: Record<string, PropValue>
  blob?: boolean
}

/** The files and folders under `dir` (stored form, '' for the root), two levels deep, with sizes and descriptions. */
export function listing(dir: string, files: FileEntry[]): string {
  const prefix = dir ? `${dir}/` : ''
  const under = files.filter((f) => f.path.startsWith(prefix))
  const total = under.reduce((n, f) => n + f.chars, 0)
  const lines = [`${size(total)}\t${shown(dir)}${dir ? '/' : ''}`]
  const folders = new Map<string, FileEntry[]>()
  const here: FileEntry[] = []
  for (const f of under) {
    const rest = f.path.slice(prefix.length)
    const slash = rest.indexOf('/')
    if (slash < 0) here.push(f)
    else {
      const name = rest.slice(0, slash)
      folders.set(name, [...(folders.get(name) ?? []), f])
    }
  }
  const fileLine = (f: FileEntry, indent = '') => {
    const flags = [f.pinned ? 'pinned' : '', f.readOnly ? 'read only' : '', f.blob ? 'blob' : ''].filter(Boolean)
    return `${size(f.chars)}\t${indent}${shown(f.path)}${flags.length ? ` (${flags.join(', ')})` : ''}${f.description ? `: ${f.description}` : ''}`
  }
  for (const name of [...folders.keys()].sort()) {
    const inside = folders.get(name)!
    const folder = `${prefix}${name}`
    lines.push(`${size(inside.reduce((n, f) => n + f.chars, 0))}\t${shown(folder)}/ (${inside.length} file${inside.length === 1 ? '' : 's'})`)
    const direct = inside.filter((f) => !f.path.slice(folder.length + 1).includes('/'))
    const subs = new Set(inside.filter((f) => f.path.slice(folder.length + 1).includes('/')).map((f) => f.path.slice(folder.length + 1).split('/')[0]))
    if (direct.length + subs.size > FOLDER_COLLAPSE) {
      lines.push(`\t  ... view ${shown(folder)} to list them`)
      continue
    }
    for (const s of [...subs].sort()) {
      const n = inside.filter((f) => f.path.startsWith(`${folder}/${s}/`)).length
      lines.push(`\t  ${shown(`${folder}/${s}`)}/ (${n} file${n === 1 ? '' : 's'})`)
    }
    for (const f of direct.sort((a, b) => (a.path < b.path ? -1 : 1))) lines.push(fileLine(f, '  '))
  }
  for (const f of here.sort((a, b) => (a.path < b.path ? -1 : 1))) lines.push(fileLine(f))
  if (!under.length) lines.push(dir ? '(empty)' : '(no files yet)')
  return `Here're the files and folders up to 2 levels deep in ${shown(dir)}${dir ? '/' : ''}:\n${lines.join('\n')}`
}

/**
 * The <files> lines for files not shown in full: one per file, `ai.languid.file/notes.md (12400 chars): description`,
 * except that a folder with more than FOLDER_COLLAPSE files below it is one line with its count and the
 * frontmatter keys its files use. Each line is keyed, so the prompt cache sends only lines that change.
 */
export function fileTree(files: FileEntry[], about: (f: FileEntry) => string = () => ''): { key: string; text: string }[] {
  const out: { key: string; text: string }[] = []
  const walk = (dir: string, inside: FileEntry[]) => {
    const prefix = dir ? `${dir}/` : ''
    const folders = new Map<string, FileEntry[]>()
    const here: FileEntry[] = []
    for (const f of inside) {
      const rest = f.path.slice(prefix.length)
      const slash = rest.indexOf('/')
      if (slash < 0) here.push(f)
      else {
        const name = rest.slice(0, slash)
        folders.set(name, [...(folders.get(name) ?? []), f])
      }
    }
    const entries: { name: string; run: () => void }[] = []
    for (const f of here) {
      entries.push({
        name: f.path.slice(prefix.length),
        run: () => {
          const flags = [`${f.chars} chars`, f.readOnly ? 'read only' : '', f.blob ? 'blob' : '', about(f)].filter(Boolean).join(', ')
          out.push({ key: `files:${f.path}`, text: `${shown(f.path)} (${flags})${f.description ? `: ${f.description}` : ''}` })
        },
      })
    }
    for (const [name, list] of folders) {
      const folder = `${prefix}${name}`
      entries.push({
        name: `${name}/`,
        run: () => {
          if (list.length > FOLDER_COLLAPSE) {
            const keys = [...new Set(list.flatMap((f) => Object.keys(f.props ?? {})))].sort().slice(0, 20)
            out.push({ key: `files:${folder}/`, text: `${shown(folder)}/ (${list.length} files${keys.length ? `; frontmatter: ${keys.join(', ')}` : ''})` })
          } else walk(folder, list)
        },
      })
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) e.run()
  }
  walk('', files)
  return out
}

/** A short excerpt around a line of the document, numbered, for what an edit returns. */
export function snippet(path: string, doc: string, line: number, around = 4): string {
  const lines = doc.split('\n')
  const from = Math.max(1, line - around)
  const to = Math.min(lines.length, line + around)
  const body = lines.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(6)}\t${l}`).join('\n')
  return `The file ${shown(path)} has been edited. Here's a snippet of it:\n${body}`
}

/** A memory block as a file at `path`, with the same text, pin, limit and subject. */
export function fileOfBlock(b: { label: string; description?: string; value?: string; limit?: number; readOnly?: boolean; pinned?: boolean; subject?: string; imported?: ImportOrigin; updatedAt?: string }, path: string, at: string): FileRecord {
  const text = b.value ?? ''
  return {
    path,
    ...(b.description ? { description: b.description } : {}),
    text,
    mimeType: 'text/markdown',
    pinned: b.pinned === true,
    limit: Math.min(FILE_TEXT_MAX, Math.max(b.limit ?? DEFAULT_FILE_LIMIT, text.length)),
    ...(b.readOnly ? { readOnly: true } : {}),
    ...(b.subject ? { subject: b.subject } : {}),
    block: b.label,
    ...(b.imported ? { imported: b.imported } : {}),
    createdAt: b.updatedAt ?? at,
    updatedAt: b.updatedAt ?? at,
  }
}

/** A name made safe for a path segment. */
export const safeSegment = (s: string) => s.replace(/[^A-Za-z0-9._@~+:=, ()'&#!-]/g, '_').replace(/^\.+/, '_').slice(0, SEGMENT_MAX - 8) || 'file'

/** What a listing shows of a file. */
export function entryOf(f: FileRecord): FileEntry {
  return { path: f.path, ...(f.description ? { description: f.description } : {}), ...(f.pinned ? { pinned: true } : {}), ...(f.readOnly ? { readOnly: true } : {}), chars: f.blob ? f.blob.size : (f.text ?? '').length, ...(f.props ? { props: f.props } : {}), ...(f.blob ? { blob: true } : {}) }
}
