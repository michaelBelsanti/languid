// Skills that connected MCP servers publish (the Skills extension, io.modelcontextprotocol/skills),
// as the agent's guidance: listed by name and description in <mcp>, and loaded on demand with the
// mcp_skill tool, the way runner skills are (src/skills.ts). Like everything a server sends, they
// are untrusted guidance: they grant no tools, approvals or permissions.
//
// Lists are checked and capped here. A file is read only when the agent asks for it, then checked
// against the manifest (size and SHA-256 digest; SKILL.md's frontmatter against the entry) before
// the agent sees it. Skills whose manifest is "dynamic" are declined.

import crypto from 'node:crypto'
import { parseFrontmatter } from '@earendil-works/pi-coding-agent'

export const SKILLS_EXT = 'io.modelcontextprotocol/skills'

export interface McpSkillFile {
  uri: string
  digest: string
  size: number
}

export interface McpSkill {
  /** The SKILL.md resource's URI: the skill's identity on its server. */
  uri: string
  name: string
  description: string
  files: McpSkillFile[]
}

/** Skills kept per server, and the most text their names and descriptions may take. */
export const MAX_SKILLS_PER_SERVER = 50
const LIST_BUDGET = 12_000
/** The most of one file the agent reads, and of a whole skill, in bytes (as Claude Code's limits). */
export const MAX_SKILL_FILE = 100_000
export const MAX_SKILL_BYTES = 400_000
const MAX_FILES = 512

const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const DIGEST = /^sha256:[0-9a-f]{64}$/

const clean = (s: string) => s.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim()

/** A skills/list page, checked: well-formed entries only, within the caps. */
export function sanitizeMcpSkills(raw: unknown): McpSkill[] {
  if (!Array.isArray(raw)) return []
  let budget = LIST_BUDGET
  const seen = new Set<string>()
  const out: McpSkill[] = []
  for (const e of raw) {
    if (out.length >= MAX_SKILLS_PER_SERVER) break
    const s = readEntry(e)
    if (!s || seen.has(s.name)) continue
    budget -= s.name.length + s.description.length
    if (budget < 0) break
    seen.add(s.name)
    out.push(s)
  }
  return out
}

function readEntry(e: unknown): McpSkill | undefined {
  if (!e || typeof e !== 'object') return undefined
  const entry = e as { uri?: unknown; frontmatter?: { name?: unknown; description?: unknown }; resources?: unknown }
  const uri = entry.uri
  const name = entry.frontmatter?.name
  const description = entry.frontmatter?.description
  if (typeof uri !== 'string' || uri.length > 1000 || !uri.endsWith('/SKILL.md')) return undefined
  if (typeof name !== 'string' || name.length > 64 || !NAME.test(name)) return undefined
  // The SKILL.md's directory is named for the skill.
  if (uri.slice(0, -'/SKILL.md'.length).split('/').at(-1) !== name) return undefined
  if (typeof description !== 'string' || !clean(description)) return undefined
  if (!Array.isArray(entry.resources) || entry.resources.length > MAX_FILES) return undefined
  const files: McpSkillFile[] = []
  let total = 0
  for (const r of entry.resources) {
    const f = r as { uri?: unknown; digest?: unknown; size?: unknown }
    if (typeof f?.uri !== 'string' || f.uri.length > 1000 || typeof f.digest !== 'string' || !DIGEST.test(f.digest) || !Number.isInteger(f.size) || (f.size as number) < 0) return undefined
    total += f.size as number
    files.push({ uri: f.uri, digest: f.digest, size: f.size as number })
  }
  if (total > MAX_SKILL_BYTES || !files.some((f) => f.uri === uri)) return undefined
  return { uri, name, description: clean(description).slice(0, 1024), files }
}

/** A file of the skill, by its path relative to the skill's root ("SKILL.md" by default). */
export function skillFile(s: McpSkill, rel = 'SKILL.md'): McpSkillFile | undefined {
  const root = s.uri.slice(0, -'SKILL.md'.length)
  const want = rel.replace(/^\.?\//, '')
  if (!want || want.includes('..')) return undefined
  return s.files.find((f) => f.uri === root + want)
}

/** The other files of a skill, as paths relative to its root, for the agent to ask for. */
export function otherFiles(s: McpSkill): string[] {
  const root = s.uri.slice(0, -'SKILL.md'.length)
  return s.files.filter((f) => f.uri !== s.uri && f.uri.startsWith(root)).map((f) => f.uri.slice(root.length))
}

/**
 * Check a file the server sent against the manifest. Returns its text, or why it won't be shown.
 * SKILL.md's frontmatter must also match the listed name and description.
 */
export function verifySkillFile(s: McpSkill, f: McpSkillFile, text: string): { text: string } | { problem: string } {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length !== f.size) return { problem: 'the file the server sent is not the size its list says' }
  if (`sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}` !== f.digest) return { problem: 'the file the server sent does not match its list (digest)' }
  if (f.uri === s.uri) {
    const header = text.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)?.[0]
    if (!header) return { problem: 'SKILL.md has no frontmatter' }
    let fm: Record<string, unknown>
    try {
      fm = parseFrontmatter<Record<string, unknown>>(header).frontmatter
    } catch {
      return { problem: 'SKILL.md has frontmatter Languid can\'t read' }
    }
    if (fm.name !== s.name || typeof fm.description !== 'string' || clean(fm.description).slice(0, 1024) !== s.description) return { problem: 'SKILL.md does not match the skill the server listed' }
  }
  return { text: bytes.length > MAX_SKILL_FILE ? `${text.slice(0, MAX_SKILL_FILE)}\n… [cut at ${MAX_SKILL_FILE} bytes]` : text }
}
