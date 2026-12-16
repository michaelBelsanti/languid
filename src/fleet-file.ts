// A fleet file for `languid agent create-many`: many agents, each with its own model, in JSON, TOML or CSV.
// This only reads the file into one spec per agent; the service makes or updates each one (ai.languid.agent.apply),
// so the rules live there. The format is in docs/site/fleet.md.
//
//   JSON  { "defaults": {…}, "agents": [{ "name": "…", "model": "provider/id", … }] }, or just the list
//   TOML  [defaults] …, then one [[agents]] table per agent
//   CSV   a header row: name, model, and any of instructions, cap, every, prompt (one routine)
//
// `defaults` go into every agent that doesn't set the same key. In text, {name} and {model} become the agent's own.
// `instructionsFile` (relative to the fleet file) is read into `instructions`.

import fs from 'node:fs'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'

export type FleetSpec = Record<string, unknown> & { name: string }

/** Other spellings people write for a key, and the key the service takes. */
const ALIASES: Record<string, string> = {
  cap: 'dailyCapUsd',
  daily_cap: 'dailyCapUsd',
  daily_cap_usd: 'dailyCapUsd',
  dailycap: 'dailyCapUsd',
  dailyCap: 'dailyCapUsd',
  persona: 'instructions',
  system_prompt: 'instructions',
  systemPrompt: 'instructions',
  instructions_file: 'instructionsFile',
  handle: 'name',
}

const normalize = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [ALIASES[k] ?? k, v]))

/** One CSV line's fields: commas, with "quoted" fields that may hold commas, quotes ("") and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"' && field === '') quoted = true
    else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      field = ''
      if (row.some((f) => f.trim())) rows.push(row)
      row = []
    } else field += ch
  }
  row.push(field)
  if (row.some((f) => f.trim())) rows.push(row)
  return rows
}

/** A CSV fleet: a header row, then an agent a row. `every` and `prompt` make one routine, "Check in". */
function fromCsv(text: string): { defaults: Record<string, unknown>; agents: Record<string, unknown>[] } {
  const [header, ...rows] = parseCsv(text)
  if (!header) throw new Error('the CSV file is empty')
  const keys = header.map((h) => h.trim())
  if (!keys.includes('name') && !keys.includes('handle')) throw new Error('the CSV header needs a name column')
  const agents = rows.map((r) => {
    const o: Record<string, unknown> = {}
    keys.forEach((k, i) => {
      const v = (r[i] ?? '').trim()
      if (v) o[k] = v
    })
    const { every, prompt, ...rest } = o
    if (every || prompt) {
      if (!every || !prompt) throw new Error(`${String(o.name ?? o.handle)}: a routine needs both every and prompt`)
      rest.routines = [{ name: 'Check in', every, prompt }]
    }
    return rest
  })
  return { defaults: {}, agents }
}

/** Put the agent's own name and model into {name} and {model} in text, anywhere in `v`. */
function fill(v: unknown, spec: Record<string, unknown>): unknown {
  if (typeof v === 'string') return v.replaceAll('{name}', String(spec.name ?? '')).replaceAll('{model}', String(spec.model ?? ''))
  if (Array.isArray(v)) return v.map((x) => fill(x, spec))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, spec)]))
  return v
}

/** The agents in `text` (a fleet file's contents), with defaults applied. `file` gives the format and where instructionsFile is. */
export function parseFleet(text: string, file: string): FleetSpec[] {
  const ext = path.extname(file).toLowerCase()
  let defaults: Record<string, unknown> = {}
  let agents: unknown[]
  if (ext === '.csv') ({ defaults, agents } = fromCsv(text))
  else {
    const doc = ext === '.toml' ? (parseToml(text) as Record<string, unknown>) : (JSON.parse(text) as unknown)
    if (Array.isArray(doc)) agents = doc
    else if (doc && typeof doc === 'object') {
      const d = doc as Record<string, unknown>
      defaults = (d.defaults as Record<string, unknown> | undefined) ?? {}
      agents = (d.agents ?? d.agent) as unknown[]
      if (!Array.isArray(agents)) throw new Error('the file has no list of agents: an "agents" list (JSON) or [[agents]] tables (TOML)')
    } else throw new Error('the file has no list of agents')
  }
  const dir = path.dirname(path.resolve(file))
  const seen = new Set<string>()
  return agents.map((a, i) => {
    if (!a || typeof a !== 'object') throw new Error(`agent ${i + 1} isn't a table of settings`)
    const own = normalize(a as Record<string, unknown>)
    const spec = { ...normalize(defaults), ...own }
    if (typeof spec.name !== 'string' || !spec.name.trim()) throw new Error(`agent ${i + 1} has no name`)
    spec.name = spec.name.trim().replace(/^@/, '').toLowerCase()
    if (seen.has(spec.name as string)) throw new Error(`${spec.name} is in the file twice`)
    seen.add(spec.name as string)
    if (typeof spec.instructionsFile === 'string') {
      spec.instructions = fs.readFileSync(path.resolve(dir, spec.instructionsFile), 'utf8')
      delete spec.instructionsFile
    }
    // CSV and hand-typed caps come as text: "5", "$5", "off".
    if (typeof spec.dailyCapUsd === 'string') spec.dailyCapUsd = /^(off|none)$/i.test(spec.dailyCapUsd.trim()) ? null : Number(spec.dailyCapUsd.trim().replace(/^\$/, ''))
    return fill(spec, spec) as FleetSpec
  })
}
