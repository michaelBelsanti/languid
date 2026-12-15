// Letta Code's memory ("memfs") as Languid memory files (docs/site/import.md, Import Letta Code's memory).
//
// Letta Code keeps each agent's memory as a folder of files, a git repo:
// - an agent on Letta's API: <config>/agents/<agent id>/memory, where <config> is $LETTA_CONFIG_DIR or ~/.letta;
// - a local agent (agent-local-…): <backend>/memfs/<agent id>/memory, where <backend> is $LETTA_LOCAL_BACKEND_DIR
//   or <config>/lc-local-backend. Its record, with its system prompt, is <backend>/agents/<base64url(id)>.json.
// In that folder, system/** is in the agent's context every turn and the rest is read on demand. Files open with
// frontmatter (description, sometimes name and others), then the text.
//
// Each text file becomes the memory file at the same path: system/** pinned (the first PINNED_MAX), the rest not.
// A file longer than a memory file holds comes in parts beside it. .git and .letta (Letta Code's own settings) stay
// behind, and so does anything not text.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PINNED_MAX } from './letta-import.ts'
import { processEnv } from './config.ts'

/** The most characters a memory file holds (src/files.ts FILE_TEXT_MAX). */
export const MEMFS_TEXT_MAX = 100_000
/** A new memory file's limit when none is given (src/files.ts DEFAULT_FILE_LIMIT). */
const DEFAULT_LIMIT = 5000

export function lettaConfigDir(env: NodeJS.ProcessEnv = processEnv()): string {
  const set = env.LETTA_CONFIG_DIR
  return set && path.isAbsolute(set) ? set : path.join(os.homedir(), '.letta')
}

export function lettaBackendDir(env: NodeJS.ProcessEnv = processEnv()): string {
  return env.LETTA_LOCAL_BACKEND_DIR || path.join(lettaConfigDir(env), 'lc-local-backend')
}

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

export const isLettaAgentId = (s: string | undefined): s is string => !!s && /^agent-(local-)?[0-9a-f-]{8,}$/.test(s)

/** The memory folder of a Letta Code agent on this computer, if it has one. */
export function memfsOf(agentId: string, env: NodeJS.ProcessEnv = processEnv()): string | undefined {
  return [path.join(lettaBackendDir(env), 'memfs', agentId, 'memory'), path.join(lettaConfigDir(env), 'agents', agentId, 'memory')].find(isDir)
}

/** Every Letta Code agent on this computer with a memory folder, most recently changed first, with its name when known. */
export function memfsAgents(env: NodeJS.ProcessEnv = processEnv()): { id: string; dir: string; name?: string; changed: number }[] {
  const out: { id: string; dir: string; name?: string; changed: number }[] = []
  for (const parent of [path.join(lettaBackendDir(env), 'memfs'), path.join(lettaConfigDir(env), 'agents')]) {
    let ids: string[] = []
    try {
      ids = fs.readdirSync(parent)
    } catch {
      continue
    }
    for (const id of ids) {
      const dir = path.join(parent, id, 'memory')
      if (!isLettaAgentId(id) || !isDir(dir) || out.some((a) => a.id === id)) continue
      const rec = localAgent(id, env)
      out.push({ id, dir, ...(rec?.name ? { name: rec.name } : {}), changed: fs.statSync(dir).mtimeMs })
    }
  }
  return out.sort((a, b) => b.changed - a.changed)
}

/** A local agent's record (name, system prompt), when Letta Code's local backend has it. */
export function localAgent(agentId: string, env: NodeJS.ProcessEnv = processEnv()): { name?: string; system?: string } | undefined {
  const file = path.join(lettaBackendDir(env), 'agents', `${Buffer.from(agentId).toString('base64url')}.json`)
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'))
    return { ...(typeof v?.name === 'string' ? { name: v.name } : {}), ...(typeof v?.system === 'string' && v.system ? { system: v.system } : {}) }
  } catch {
    return undefined
  }
}

export interface MemfsFile {
  /** Its path in the memory folder, and in Languid. */
  path: string
  description?: string
  pinned: boolean
  /** The text after the frontmatter. */
  text: string
}

export interface MemfsRead {
  files: MemfsFile[]
  /** Left behind, with why. */
  skipped: { path: string; why: string }[]
}

const yaml = (s: string) => JSON.stringify(s)

/** Letta's frontmatter: only description is kept (Languid sets pinned from the folder). Anything unreadable stays in the text. */
export function splitFrontmatter(raw: string): { description?: string; text: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw)
  if (!m) return { text: raw }
  let description: string | undefined
  for (const line of m[1].split(/\r?\n/)) {
    const d = /^description:\s*(.*)$/.exec(line)
    if (!d) continue
    let v = d[1].trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      try {
        v = v.startsWith('"') ? JSON.parse(v) : v.slice(1, -1).replace(/''/g, "'")
      } catch {
        v = v.slice(1, -1)
      }
    }
    if (v && v !== '|' && v !== '>') description = v.replace(/\s+/g, ' ')
  }
  return { ...(description ? { description } : {}), text: raw.slice(m[0].length) }
}

/** A memory folder's files, in path order. */
export function readMemfs(dir: string): MemfsRead {
  const files: MemfsFile[] = []
  const skipped: { path: string; why: string }[] = []
  const walk = (at: string) => {
    let names: fs.Dirent[]
    try {
      names = fs.readdirSync(at, { withFileTypes: true })
    } catch {
      return
    }
    for (const d of names.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(at, d.name)
      const rel = path.relative(dir, full).split(path.sep).join('/')
      if (d.isDirectory()) {
        if (rel === '.git' || rel === '.letta') continue
        walk(full)
        continue
      }
      if (!d.isFile()) continue
      const buf = fs.readFileSync(full)
      if (buf.includes(0)) {
        skipped.push({ path: rel, why: 'not text' })
        continue
      }
      const { description, text } = splitFrontmatter(buf.toString('utf8'))
      const pinned = rel.startsWith('system/')
      const parts = splitText(text, MEMFS_TEXT_MAX)
      if (parts.length === 1) {
        files.push({ path: rel, ...(description ? { description } : {}), pinned, text })
        continue
      }
      // Longer than a memory file holds: in parts, the first at the file's own path, the rest beside it.
      const ext = path.extname(rel)
      const stem = rel.slice(0, rel.length - ext.length)
      parts.forEach((part, i) => {
        const of = `part ${i + 1} of ${parts.length} of ${rel}`
        files.push({ path: i ? `${stem}.part-${i + 1}${ext}` : rel, description: description ? `${description} (${of})` : of, pinned: pinned && !i, text: part })
      })
    }
  }
  walk(dir)
  // As with Letta's blocks (src/letta-import.ts), only the first PINNED_MAX are pinned.
  let pinned = 0
  for (const f of files) if (f.pinned && ++pinned > PINNED_MAX) f.pinned = false
  return { files, skipped }
}

/** Text cut into pieces of at most `max` characters, at a line's end where one is near. */
export function splitText(text: string, max: number): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > max) {
    const nl = rest.lastIndexOf('\n', max - 1)
    const cut = nl > max / 2 ? nl + 1 : max
    out.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  out.push(rest)
  return out
}

/** A memfs file as the text ai.languid.file.write takes. */
export function documentOf(f: Pick<MemfsFile, 'description' | 'pinned' | 'text'>): string {
  const front = [...(f.description ? [`description: ${yaml(f.description)}`] : []), `pinned: ${f.pinned}`]
  return `---\n${front.join('\n')}\n---\n${f.text}`
}

/** The limit to ask for: none when the default fits. */
export const limitFor = (text: string) => (text.length > DEFAULT_LIMIT ? Math.min(MEMFS_TEXT_MAX, text.length) : undefined)

/** The memory file methods this needs (src/client.ts). */
export interface MemoryTarget {
  listFiles(): Promise<{ path: string }[]>
  readFile(path: string): Promise<{ body: string; description: string; pinned: boolean }>
  writeFile(path: string, text: string, limit?: number): Promise<unknown>
}

export interface MemfsResult {
  written: number
  unchanged: number
  /** Paths the agent already had with other text: written under letta/ instead. */
  moved: string[]
  failed: { path: string; error: string }[]
}

/** Where an imported file goes when the agent has its own file at that path. */
export const MOVED_ROOT = 'letta'

/**
 * Writes a memory folder's files into an agent. A path the agent doesn't have is written as it is. One it has with the
 * same text is left alone (a rerun writes nothing). One it has with other text is never overwritten: the import goes
 * to letta/<path> instead, which a later run may replace.
 */
export async function writeMemfs(target: MemoryTarget, files: MemfsFile[], onFile?: (done: number) => void): Promise<MemfsResult> {
  const out: MemfsResult = { written: 0, unchanged: 0, moved: [], failed: [] }
  const strip = (p: string) => p.replace(/^ai\.languid\.file\//, '')
  const have = new Set((await target.listFiles()).map((f) => strip(f.path)))
  const same = async (p: string, f: MemfsFile) => {
    const r = await target.readFile(p)
    return r.body === f.text && (r.description ?? '') === (f.description ?? '') && r.pinned === f.pinned
  }
  let done = 0
  for (const f of files) {
    try {
      let at = f.path
      if (have.has(at)) {
        if (await same(at, f)) {
          out.unchanged++
          continue
        }
        at = `${MOVED_ROOT}/${f.path}`
        if (have.has(at) && (await same(at, f))) {
          out.unchanged++
          continue
        }
        out.moved.push(f.path)
      }
      await target.writeFile(at, documentOf(f), limitFor(f.text))
      out.written++
    } catch (e) {
      out.failed.push({ path: f.path, error: e instanceof Error ? e.message : String(e) })
    } finally {
      onFile?.(++done)
    }
  }
  return out
}
