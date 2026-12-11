// The method reference (/docs/reference, /docs/reference/<nsid>): a page for each of Languid's own XRPC methods,
// made from its lexicon (lexicons/*.json) when asked for, so the reference can't drift from what the service
// declares. Each page lists the method's parameters or body, its answer and its errors, with a curl example, and
// links the raw lexicon (/docs/reference/<nsid>.json).

import fs from 'node:fs'

type Def = { type: string; description?: string; [k: string]: unknown }
type Props = Record<string, Def>
type ObjectDef = Def & { properties?: Props; required?: string[] }
interface LexDoc {
  id: string
  description?: string
  defs: Record<string, Def>
}
interface MethodDef extends Def {
  type: 'query' | 'procedure'
  parameters?: ObjectDef
  input?: { encoding: string; schema?: ObjectDef }
  output?: { encoding: string; schema?: ObjectDef }
  errors?: { name: string; description?: string }[]
}

const LEXICONS = new URL('../lexicons/', import.meta.url)
let cache: Map<string, LexDoc> | undefined
/** Every lexicon, by NSID, read once. */
function lexicons(): Map<string, LexDoc> {
  if (!cache) {
    cache = new Map()
    for (const f of fs.readdirSync(LEXICONS).filter((f) => f.endsWith('.json')).sort()) {
      const doc = JSON.parse(fs.readFileSync(new URL(f, LEXICONS), 'utf8')) as LexDoc
      cache.set(doc.id, doc)
    }
  }
  return cache
}

const isMethod = (d: Def | undefined): d is MethodDef => d?.type === 'query' || d?.type === 'procedure'

/** Languid's own XRPC methods that have a lexicon, sorted by NSID. */
export function referenceMethods(): string[] {
  return [...lexicons().values()].filter((d) => d.id.startsWith('ai.languid.') && isMethod(d.defs.main)).map((d) => d.id).sort()
}

/** The raw lexicon of a method in the reference, as served. */
export function referenceLexicon(nsid: string): string | undefined {
  return referenceMethods().includes(nsid) ? `${JSON.stringify(lexicons().get(nsid), null, 2)}\n` : undefined
}

/** The NSID a reference path names: /docs/reference/<nsid>, with .md or .json. */
export function referenceAt(pathname: string): { nsid: string; as: 'page' | 'md' | 'json' } | undefined {
  const m = /^\/docs\/reference\/(ai\.languid\.[a-zA-Z0-9.]+?)(\.md|\.json)?\/?$/.exec(pathname)
  if (!m || !referenceMethods().includes(m[1])) return undefined
  return { nsid: m[1], as: m[2] === '.md' ? 'md' : m[2] === '.json' ? 'json' : 'page' }
}

/** The first sentence of a description, for lists. */
const firstSentence = (s = '') => /^.*?[.!?](?=\s|$)/.exec(s.trim())?.[0] ?? s.trim()
const cell = (s = '') => s.replace(/\|/g, '\\|').replace(/\n+/g, ' ')
const group = (nsid: string) => nsid.split('.')[2]
const GROUP_TITLES: Record<string, string> = {
  account: "Your agent's account",
  admin: 'Running your own Languid',
  computer: 'Computers',
  connection: 'Model and tool connections',
  file: 'Memory files',
  home: 'Home',
  message: 'Messages',
  ops: 'Error log',
  routines: 'Routines',
  run: 'Runs and schedules',
  session: 'Sign-in',
  telemetry: 'Error reports and feedback',
  thread: 'Threads',
  tool: 'Tools',
  train: 'Training',
  agent: 'Agents and runs',
  approval: 'Approvals',
  conversation: 'Conversation records',
  eval: 'Evals',
  group: 'Groups',
  model: 'Models',
  notify: 'Notifications',
  space: 'Private space',
  voice: 'Speech to text',
  web: 'Web search and pages',
}
const groupTitle = (g: string) => GROUP_TITLES[g] ?? g[0].toUpperCase() + g.slice(1)

/** Resolves a ref (`#name` or `nsid#name`) from inside lexicon `from`. */
function resolve(ref: string, from: string): { nsid: string; name: string; def?: Def } {
  const [nsid, name = 'main'] = ref.startsWith('#') ? [from, ref.slice(1)] : ref.split('#')
  return { nsid, name, def: lexicons().get(nsid)?.defs[name] }
}

/** The method whose page is being made: its own types are headed by name alone, others' by NSID and name. */
let pageNsid = ''
const anchorOf = (nsid: string, name: string) => (nsid === pageNsid ? name : `${nsid}-${name}`).toLowerCase().replace(/[^a-z0-9-]+/g, '-')

/** How a field's type reads in a table; collects the object types it names, to list under the table. */
function typeOf(d: Def, from: string, named: Map<string, { nsid: string; name: string; def: Def }>): string {
  switch (d.type) {
    case 'string': {
      if (typeof d.const === 'string') return `\`${d.const}\``
      const known = (d.knownValues ?? d.enum) as string[] | undefined
      const fmt = d.format ? ` (${d.format})` : ''
      return known ? `string${fmt}: ${known.map((k) => `\`${k}\``).join(', ')}` : `string${fmt}`
    }
    case 'integer': {
      const range = d.minimum !== undefined || d.maximum !== undefined ? ` (${d.minimum ?? ''} to ${d.maximum ?? ''})`.replace('( to', '(up to').replace(' to )', ' or more)') : ''
      return `integer${range}`
    }
    case 'unknown':
      return 'any JSON'
    case 'array':
      return `list of ${typeOf(d.items as Def, from, named)}${d.maxLength !== undefined ? `, at most ${d.maxLength}` : ''}`
    case 'ref': {
      const r = resolve(d.ref as string, from)
      if (r.def?.type === 'string' || r.def?.type === 'integer') return typeOf(r.def, r.nsid, named)
      if (r.def) named.set(`${r.nsid}#${r.name}`, { nsid: r.nsid, name: r.name, def: r.def })
      return `[${r.name === 'main' ? r.nsid : r.name}](#${anchorOf(r.nsid, r.name)})`
    }
    case 'union':
      return `one of ${(d.refs as string[]).map((ref) => typeOf({ type: 'ref', ref }, from, named)).join(', ')}`
    default:
      return d.type
  }
}

function fieldTable(o: ObjectDef | undefined, from: string, named: Map<string, { nsid: string; name: string; def: Def }>): string {
  const props = Object.entries(o?.properties ?? {})
  if (!props.length) return 'None.\n'
  const req = new Set(o?.required ?? [])
  return (
    '| Name | Type | Required | Description |\n| --- | --- | --- | --- |\n' +
    props.map(([k, d]) => `| \`${k}\` | ${cell(typeOf(d, from, named))} | ${req.has(k) ? 'Yes' : 'No'} | ${cell(d.description)} |`).join('\n') +
    '\n'
  )
}

/** A value of a field's type, for the curl example: the docs' agent is `scout`. */
function sample(name: string, d: Def, from: string, depth = 0): unknown {
  if (d.type === 'ref') {
    const r = resolve(d.ref as string, from)
    return r.def ? sample(name, r.def, r.nsid, depth + 1) : {}
  }
  if (d.type === 'string') {
    if (typeof d.const === 'string') return d.const
    const known = (d.knownValues ?? d.enum) as string[] | undefined
    if (known?.length) return known[0]
    const byFormat: Record<string, string> = {
      did: 'did:plc:example',
      handle: 'scout.example.com',
      'at-uri': 'at://did:plc:example/ai.languid.approval.request/3n2mivd4nlscu',
      datetime: '2026-12-11T09:00:00.000Z',
      nsid: 'app.bsky.feed.post',
      uri: 'https://example.com/',
      cid: 'bafyreibrgkb7siifd7dst6bbsnjg6sns4phhdqpyvf2dhfwnjj4ndknn6m',
    }
    if (d.format && byFormat[d.format as string]) return byFormat[d.format as string]
    if (name === 'clientMessageId') return 'my-message-1'
    return name === 'agent' ? 'scout' : `<${name}>`
  }
  if (d.type === 'integer') return d.minimum ?? 1
  if (d.type === 'boolean') return true
  if (d.type === 'array') return depth > 3 ? [] : [sample(name, d.items as Def, from, depth + 1)]
  if (d.type === 'object' && depth <= 3) {
    const o = d as ObjectDef
    // The required fields, and a message key where the method takes one: the Developer API says to send it every time.
    const keys = [...(o.required ?? []), ...(depth === 0 && o.properties?.clientMessageId && !o.required?.includes('clientMessageId') ? ['clientMessageId'] : [])]
    return Object.fromEntries(keys.map((k) => [k, sample(k, o.properties![k], from, depth + 1)]))
  }
  return {}
}

/** The curl command that calls a method with its required fields. */
export function referenceExample(nsid: string): { curl: string; params?: Record<string, unknown>; body?: Record<string, unknown> } {
  const m = lexicons().get(nsid)!.defs.main as MethodDef
  const auth = `  -H "Authorization: Bearer $LANGUID_API_KEY"`
  if (m.type === 'query') {
    const params = Object.fromEntries((m.parameters?.required ?? []).map((k) => [k, sample(k, m.parameters!.properties![k], nsid)]))
    const lines = [`curl --get @SERVICE@/xrpc/${nsid}`, auth, ...Object.entries(params).map(([k, v]) => `  --data-urlencode '${k}=${String(v)}'`)]
    return { curl: lines.join(' \\\n'), params }
  }
  const body = m.input?.schema ? (sample('', m.input.schema, nsid) as Record<string, unknown>) : undefined
  const lines = [`curl @SERVICE@/xrpc/${nsid}`, auth, ...(body ? [`  -H 'Content-Type: application/json'`, `  -d '${JSON.stringify(body).replaceAll("'", "'\\''")}'`] : [`  -X POST`])]
  return { curl: lines.join(' \\\n'), body }
}

/** /docs/reference/<nsid>: one method, from its lexicon. */
export function referenceMethodMarkdown(nsid: string): string {
  const m = lexicons().get(nsid)!.defs.main as MethodDef
  pageNsid = nsid
  const named = new Map<string, { nsid: string; name: string; def: Def }>()
  const verb = m.type === 'query' ? 'GET' : 'POST'
  const out = [`# ${nsid}`, '', m.description ?? '', '', '```http', `${verb} @SERVICE@/xrpc/${nsid}`, '```', '']
  out.push(
    m.type === 'query'
      ? 'A query: send it as GET, with its parameters in the URL. Sign in with your API key in an `Authorization: Bearer` header ([Developer API](/docs/developer-api#how-requests-work)).'
      : 'A procedure: send it as POST, with a JSON body and a `Content-Type: application/json` header. Sign in with your API key in an `Authorization: Bearer` header ([Developer API](/docs/developer-api#how-requests-work)).',
    '',
  )
  if (m.type === 'query') out.push('## Parameters', '', fieldTable(m.parameters, nsid, named))
  else out.push('## Body', '', m.input?.schema ? fieldTable(m.input.schema, nsid, named) : 'None.\n')
  out.push('## Answer', '', m.output?.schema ? fieldTable(m.output.schema, nsid, named) : m.output ? `\`${m.output.encoding}\`\n` : 'An empty JSON object.\n')
  out.push('## Errors', '')
  out.push(m.errors?.length ? `${m.errors.map((e) => `- \`${e.name}\`${e.description ? `: ${e.description}` : ''}`).join('\n')}\n\nAny method can also answer with the errors on [Errors](/docs/errors#any-request).\n` : 'The errors any method can answer with: see [Errors](/docs/errors#any-request).\n')
  out.push('## Example', '', '```sh', referenceExample(nsid).curl, '```', '')
  // The object types the tables name, each once, including the ones they name in turn.
  const done = new Set<string>()
  const types: string[] = []
  for (let added = true; added; ) {
    added = false
    for (const [key, t] of [...named]) {
      if (done.has(key)) continue
      done.add(key)
      added = true
      const o = t.def as ObjectDef
      const title = t.nsid === nsid ? t.name : `${t.nsid}#${t.name}`
      types.push(`### ${title}`, '', ...(o.description ? [o.description, ''] : []), o.type === 'object' ? fieldTable(o, t.nsid, named) : `${typeOf(o, t.nsid, named)}\n`)
    }
  }
  if (types.length) out.push('## Types', '', ...types)
  out.push('## Lexicon', '', `[${nsid}.json](/docs/reference/${nsid}.json) is the method's lexicon, the schema this page is made from.`, '')
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
}

/** A method's first sentence, for lists. */
export const referenceSummary = (nsid: string) => firstSentence((lexicons().get(nsid)?.defs.main as MethodDef | undefined)?.description)

/** /docs/reference: every method, by area. */
export function referenceIndexMarkdown(): string {
  const groups = new Map<string, string[]>()
  for (const nsid of referenceMethods()) groups.set(group(nsid), [...(groups.get(group(nsid)) ?? []), nsid])
  const out = [
    '# Method reference',
    '',
    "Every method of Languid's API that has a published schema, with its parameters, answer, errors and a curl example. Each page is made from the method's lexicon, so it matches what Languid accepts.",
    '',
    'To make your first request, start with the [Developer API](developer-api.md). For what each error means, see [Errors](errors.md).',
    '',
  ]
  for (const [g, list] of [...groups].sort((a, b) => groupTitle(a[0]).localeCompare(groupTitle(b[0])))) {
    out.push(`## ${groupTitle(g)}`, '', '| Method | Type | What it does |', '| --- | --- | --- |')
    for (const nsid of list) {
      const m = lexicons().get(nsid)!.defs.main as MethodDef
      out.push(`| [\`${nsid}\`](/docs/reference/${nsid}) | ${m.type === 'query' ? 'GET' : 'POST'} | ${cell(firstSentence(m.description))} |`)
    }
    out.push('')
  }
  return out.join('\n')
}
