// What `languid import` may leave out before it uploads: only what the service's adapter (src/import/) never reads.
// The service decides the rules (ai.languid.agent.importRules) and the CLI applies them line by line, so a newer
// adapter that reads more just sends different rules. Anything a rule doesn't name goes as it is; a line that isn't
// JSON goes as it is.
//
// Claude Code's history was 1.2 GB on Cameron's computer for about 225 MB of conversation (2026-12-11): base64
// images (counted by the adapter, never read), `toolUseResult` (the tool's own copy of a result already in the
// tool_result block; only its agentId is read), and log lines (api-request*, attachments, queue operations).

export interface StripRules {
  /** Files these rules apply to (by suffix); others go whole. */
  files: string[]
  /** Line types kept whole (besides the fields below). */
  keepTypes: string[]
  /** Other lines keep only these fields (how lines link up); one with none of them left but `type` is dropped. */
  linkFields: string[]
  /** Fields of kept lines cut down to these keys. */
  trim: Record<string, string[]>
  /** Base64 data (any { type: 'base64', data }) is blanked: the adapter counts images, it never reads them. */
  blankBase64: boolean
}

/** The rules per source, as the service hands them out. Sources not here go whole. */
export const STRIP_RULES: Record<string, StripRules> = {
  'claude-code': {
    files: ['.jsonl'],
    keepTypes: ['user', 'assistant', 'summary', 'custom-title', 'ai-title'],
    linkFields: ['type', 'uuid', 'parentUuid', 'logicalParentUuid', 'isSidechain', 'sessionId', 'timestamp'],
    trim: { toolUseResult: ['agentId'] },
    blankBase64: true,
  },
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Rules as they came over the wire, checked; undefined when they aren't usable (then the file goes whole). */
export function checkRules(v: unknown): StripRules | undefined {
  if (!isObj(v)) return undefined
  const list = (x: unknown) => (Array.isArray(x) && x.every((s) => typeof s === 'string') ? (x as string[]) : undefined)
  const files = list(v.files)
  const keepTypes = list(v.keepTypes)
  const linkFields = list(v.linkFields)
  if (!files || !keepTypes || !linkFields || !isObj(v.trim)) return undefined
  const trim: Record<string, string[]> = {}
  for (const [k, keys] of Object.entries(v.trim)) {
    const l = list(keys)
    if (!l) return undefined
    trim[k] = l
  }
  return { files, keepTypes, linkFields, trim, blankBase64: v.blankBase64 === true }
}

function blank(v: unknown): number {
  let n = 0
  if (Array.isArray(v)) {
    for (const x of v) n += blank(x)
  } else if (isObj(v)) {
    if (v.type === 'base64' && typeof v.data === 'string' && v.data.length) {
      n += v.data.length
      v.data = ''
      v.stripped = true
    }
    for (const x of Object.values(v)) n += blank(x)
  }
  return n
}

/** One file's text with the rules applied. */
export function stripText(name: string, text: string, rules: StripRules | undefined): string {
  if (!rules || !rules.files.some((s) => name.endsWith(s))) return text
  const out: string[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let o: unknown
    try {
      o = JSON.parse(line)
    } catch {
      out.push(line)
      continue
    }
    if (!isObj(o) || typeof o.type !== 'string') {
      out.push(line)
      continue
    }
    if (!rules.keepTypes.includes(o.type)) {
      const kept: Record<string, unknown> = {}
      for (const k of rules.linkFields) if (k in o) kept[k] = o[k]
      if (Object.keys(kept).some((k) => k !== 'type')) out.push(JSON.stringify(kept))
      continue
    }
    for (const [field, keys] of Object.entries(rules.trim)) {
      const f = o[field]
      if (isObj(f)) {
        const t: Record<string, unknown> = {}
        for (const k of keys) if (k in f) t[k] = f[k]
        o[field] = t
      } else if (f !== undefined) delete o[field] // not an object: nothing in it is read
    }
    if (rules.blankBase64) blank(o)
    out.push(JSON.stringify(o))
  }
  return out.length ? `${out.join('\n')}\n` : ''
}
