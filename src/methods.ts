// XRPC methods an agent can call from scripts (the xrpc tool, src/codemode.ts).
//
// Each method is a lexicon-shaped description (NSID, query or procedure, input and output schemas)
// plus a handler. `target` says what a call touches, which is what the policy (src/policy.ts) decides
// on. The com.atproto.repo reads serve the agent's own space from the store's copy when `repo` is
// omitted or "self", and query other accounts' public repos otherwise. The ai.languid.memory methods
// are languid's own: block edits with the same checks as the block tools, and record search.

import { guardedFetch, PLC_URL, resolveRepo, xrpcUrl } from './atproto/identity.ts'
import type { SpaceRecord } from './atproto/space.ts'
import { NSID } from './records.ts'
import type { MethodShape, PolicyRequest } from './policy.ts'
import type { AgentStore } from './store.ts'

type Schema = Record<string, unknown>

export interface MethodContext {
  store: AgentStore
  /** Whether the agent's policy allows a request; used to filter what a call returns. */
  allowed: (req: PolicyRequest) => boolean
  /** Records of the turn the script runs in, as "collection/rkey"; search leaves them out. */
  turn?: Set<string>
  signal?: AbortSignal
}

export interface Method {
  nsid: string
  kind: 'query' | 'procedure'
  description: string
  input: Schema
  output?: Schema
  /** What a call touches, for the policy. */
  target(args: any): Omit<PolicyRequest, 'method'>
  /** What any call can touch, for deciding whether the agent sees the method at all. */
  shape: MethodShape
  /**
   * A call that names no collection skips the policy check: the handler checks each collection it
   * reads with ctx.allowed and leaves out the ones the policy doesn't allow.
   */
  perCollection?: boolean
  run(args: any, ctx: MethodContext): Promise<unknown>
}

/** What each collection in an agent's space holds, for the agent's context. */
export const SPACE_COLLECTIONS: Record<string, string> = {
  [NSID.agentConfig]: 'your model, system prompt and policy (rkey "self")',
  [NSID.block]: 'your blocks, keyed by label',
  [NSID.thread]: 'conversation threads',
  [NSID.message]: 'messages; `thread` is the thread rkey, `parts` the text and thinking',
  [NSID.summary]: 'summaries standing in for older messages of a thread',
  [NSID.toolCall]: 'tool calls you made; `message` is the assistant message rkey',
  [NSID.toolResult]: 'tool results; `call` is the tool.call rkey',
  [NSID.toolDefinition]: 'definitions of your tools',
  [NSID.machine]: 'machines that run your machine tools',
  [NSID.toolJob]: 'background jobs and their outcomes',
  [NSID.schedule]: 'owner-authorized automated review schedules',
  [NSID.wakeup]: 'automated inputs; assistant messages link back with wakeup URI and CID',
}

const LIST_LIMIT = 20
const MAX_LIST_LIMIT = 100
/** In lists, strings longer than this are cut short; getRecord returns them whole. */
const PREVIEW_CHARS = 1000

const str = (description: string): Schema => ({ type: 'string', description })
const int = (description: string, min: number, max: number, dflt?: number): Schema => ({ type: 'integer', description, minimum: min, maximum: max, ...(dflt !== undefined ? { default: dflt } : {}) })
const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: 'object', properties, required })

const repoParam = str('Handle or DID of the repo to read. Omit, or "self", for your own private space.')
const recordOut: Schema = obj({ uri: str('Record URI'), cid: str('Record CID'), value: { type: 'object', description: 'The record' } }, ['uri', 'value'])
const listOut: Schema = obj(
  { records: { type: 'array', items: recordOut, description: 'Long strings are shortened; getRecord returns a record in full' }, cursor: str('Pass to get the next page; absent on the last page') },
  ['records'],
)

const isSelf = (repo: unknown) => repo === undefined || repo === null || repo === '' || repo === 'self'
const selfOrNetwork = (repo: unknown) => (isSelf(repo) ? 'self' : 'network') as 'self' | 'network'

function need(args: any, key: string): string {
  const v = args?.[key]
  if (typeof v !== 'string' || !v) throw new Error(`${key} is required (a string)`)
  return v
}

function limitOf(args: any): number {
  const n = args?.limit ?? LIST_LIMIT
  if (!Number.isInteger(n) || n < 1) throw new Error('limit must be a positive integer')
  return Math.min(n, MAX_LIST_LIMIT)
}

/** A record value for a list: long strings shortened, thinking signatures elided. */
export function preview(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.length > PREVIEW_CHARS ? `${value.slice(0, PREVIEW_CHARS)}… [${value.length - PREVIEW_CHARS} more chars; getRecord for all]` : value
  }
  if (Array.isArray(value)) return value.map(preview)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = k === 'signature' && typeof v === 'string' ? `[${v.length} chars]` : preview(v)
    return out
  }
  return value
}

const asRecord = (r: SpaceRecord, full: boolean) => ({ uri: r.uri, ...(r.cid ? { cid: r.cid } : {}), value: full ? r.value : preview(r.value) })

/** One page of records, newest rkey first unless `reverse`; the cursor is the last key returned. */
function page<T>(items: T[], key: (x: T) => string, args: any): { items: T[]; cursor?: string } {
  const reverse = args?.reverse === true
  const sorted = [...items].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
  if (!reverse) sorted.reverse()
  const cursor = typeof args?.cursor === 'string' ? args.cursor : undefined
  const after = cursor === undefined ? sorted : sorted.filter((x) => (reverse ? key(x) > cursor : key(x) < cursor))
  const limit = limitOf(args)
  const items_ = after.slice(0, limit)
  return { items: items_, cursor: after.length > limit ? key(items_[items_.length - 1]) : undefined }
}

/** An unauthenticated query against another account's PDS. */
async function network(ctx: MethodContext, nsid: string, repo: string, params: Record<string, unknown>) {
  const pds = ctx.store.state.pds
  const { did, pds: origin } = await resolveRepo(repo, pds, ctx.signal)
  const trusted = [new URL(pds).origin, new URL(PLC_URL()).origin]
  return { did, data: await guardedFetch(xrpcUrl(origin, nsid, { ...params, repo: did }), trusted, ctx.signal) }
}

const describeRepo: Method = {
  nsid: 'com.atproto.repo.describeRepo',
  kind: 'query',
  description: 'Describe a repo: its DID, handle, and the collections it has records in (those your policy lets you list).',
  input: obj({ repo: repoParam }),
  output: obj({ did: str('DID'), handle: str('Handle'), collections: { type: 'array', items: { type: 'string' } } }, ['did', 'collections']),
  target: (args) => ({ repo: selfOrNetwork(args?.repo), write: false }),
  shape: { collection: false, repos: ['self', 'network'] },
  async run(args, ctx) {
    const listable = (repo: 'self' | 'network') => (c: string) =>
      ctx.allowed({ method: 'com.atproto.repo.listRecords', repo, collection: c, write: false })
    if (isSelf(args?.repo)) {
      const { entry } = ctx.store
      const collections = [...ctx.store.spaceRecords().entries()].filter(([, rs]) => rs.length).map(([c]) => c)
      return { did: entry.agent.did, handle: entry.agent.handle, space: entry.space, collections: collections.filter(listable('self')) }
    }
    const { data } = await network(ctx, describeRepo.nsid, need(args, 'repo'), {})
    return { did: data.did, handle: data.handle, collections: (data.collections ?? []).filter(listable('network')) }
  },
}

const listRecords: Method = {
  nsid: 'com.atproto.repo.listRecords',
  kind: 'query',
  description: 'List records in one collection of a repo, newest record key first.',
  input: obj(
    {
      repo: repoParam,
      collection: str('Collection NSID'),
      limit: int('Records per page', 1, MAX_LIST_LIMIT, LIST_LIMIT),
      cursor: str('From the previous page'),
      reverse: { type: 'boolean', description: 'Oldest record key first' },
    },
    ['collection'],
  ),
  output: listOut,
  target: (args) => ({ repo: selfOrNetwork(args?.repo), collection: args?.collection, write: false }),
  shape: { collection: true, repos: ['self', 'network'] },
  async run(args, ctx) {
    const collection = need(args, 'collection')
    if (isSelf(args?.repo)) {
      const p = page(ctx.store.spaceRecords().get(collection) ?? [], (r) => r.rkey, args)
      return { records: p.items.map((r) => asRecord(r, false)), ...(p.cursor ? { cursor: p.cursor } : {}) }
    }
    const { data } = await network(ctx, listRecords.nsid, need(args, 'repo'), {
      collection,
      limit: limitOf(args),
      cursor: args?.cursor,
      reverse: args?.reverse === true ? true : undefined,
    })
    return { records: (data.records ?? []).map((r: any) => ({ uri: r.uri, cid: r.cid, value: preview(r.value) })), ...(data.cursor ? { cursor: data.cursor } : {}) }
  },
}

const getRecord: Method = {
  nsid: 'com.atproto.repo.getRecord',
  kind: 'query',
  description: 'Get one record, in full. A block is collection ai.languid.memory.block with its label as rkey.',
  input: obj({ repo: repoParam, collection: str('Collection NSID'), rkey: str('Record key') }, ['collection', 'rkey']),
  output: recordOut,
  target: (args) => ({ repo: selfOrNetwork(args?.repo), collection: args?.collection, write: false }),
  shape: { collection: true, repos: ['self', 'network'] },
  async run(args, ctx) {
    const collection = need(args, 'collection')
    const rkey = need(args, 'rkey')
    if (isSelf(args?.repo)) {
      const r = ctx.store.spaceRecords().get(collection)?.find((x) => x.rkey === rkey)
      if (!r) throw new Error(`RecordNotFound: no ${collection} record "${rkey}" in your space`)
      return asRecord(r, true)
    }
    const { data } = await network(ctx, getRecord.nsid, need(args, 'repo'), { collection, rkey })
    return { uri: data.uri, cid: data.cid, value: data.value }
  },
}

/** String leaves of a value, for text search. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const v of value) strings(v, out)
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) if (k !== 'signature') strings(v, out)
  return out
}

const searchRecords: Method = {
  nsid: 'ai.languid.memory.searchRecords',
  kind: 'query',
  description:
    'Search records in your own space: by exact top-level field values (`where`), by case-insensitive text in any string field (`text`), or both. Newest record key first. The current turn (since the latest user message) is left out.',
  input: obj({
    collection: str('Only this collection. Omit to search every collection you may list.'),
    where: { type: 'object', description: 'Top-level fields and the exact values they must have, e.g. { "thread": "3m2abc" }' },
    text: str('Text to find in any string field, ignoring case'),
    limit: int('Records per page', 1, MAX_LIST_LIMIT, LIST_LIMIT),
    cursor: str('From the previous page'),
    reverse: { type: 'boolean', description: 'Oldest record key first' },
  }),
  output: listOut,
  target: (args) => ({ repo: 'self', collection: typeof args?.collection === 'string' ? args.collection : undefined, write: false }),
  shape: { collection: true, repos: ['self'] },
  perCollection: true,
  async run(args, ctx) {
    const where = args?.where
    if (where !== undefined && (typeof where !== 'object' || where === null || Array.isArray(where))) throw new Error('where must be an object')
    const text = typeof args?.text === 'string' && args.text ? args.text.toLowerCase() : undefined
    const all = ctx.store.spaceRecords()
    const collections = typeof args?.collection === 'string' ? [args.collection] : [...all.keys()]
    const hits: SpaceRecord[] = []
    for (const c of collections) {
      if (!ctx.allowed({ method: searchRecords.nsid, repo: 'self', collection: c, write: false })) continue
      for (const r of all.get(c) ?? []) {
        if (ctx.turn?.has(`${r.collection}/${r.rkey}`)) continue
        const v = r.value as Record<string, unknown>
        if (where && !Object.entries(where).every(([k, want]) => JSON.stringify(v?.[k]) === JSON.stringify(want))) continue
        if (text && !strings(v).some((s) => s.toLowerCase().includes(text))) continue
        hits.push(r)
      }
    }
    // Record keys are TIDs for most collections, so they sort by time; the collection breaks ties.
    const p = page(hits, (r) => `${r.rkey}|${r.collection}`, args)
    return { records: p.items.map((r) => ({ collection: r.collection, rkey: r.rkey, ...asRecord(r, false) })), ...(p.cursor ? { cursor: p.cursor } : {}) }
  },
}

const blockTarget = () => ({ repo: 'self' as const, collection: NSID.block, write: true })
const label = str('Block label')

function blockMethod(name: string, description: string, input: Schema, run: (s: AgentStore, args: any) => Promise<string>): Method {
  return {
    nsid: `ai.languid.memory.${name}`,
    kind: 'procedure',
    description,
    input,
    output: obj({ label: str('Block label'), chars: { type: 'integer' }, limit: { type: 'integer' } }, ['label', 'chars', 'limit']),
    target: blockTarget,
    shape: { collection: true, repos: ['self'] },
    async run(args, ctx) {
      const l = await ctx.store.exclusive(() => run(ctx.store, args ?? {}))
      const b = ctx.store.blocks.get(l)!.value
      return { label: b.label, chars: b.value.length, limit: b.limit }
    },
  }
}

const blockMethods: Method[] = [
  blockMethod(
    'createBlock',
    'Create a block.',
    obj(
      {
        label: str('Short label: letters, digits, dashes, underscores'),
        description: str('What belongs in this block'),
        value: str('Initial value'),
        inContext: { type: 'boolean', description: 'Render in every turn (true) or list by label only (false)' },
        subject: str('Optional: the account this block is about: "self", "owner", a handle or a DID. It is stored as the DID, and the current handle is shown with the block.'),
      },
      ['label', 'description', 'value', 'inContext'],
    ),
    async (s, a) => (await s.createBlock(need(a, 'label'), need(a, 'description'), typeof a.value === 'string' ? a.value : '', a.inContext === true, typeof a.subject === 'string' && a.subject ? a.subject : undefined), a.label),
  ),
  blockMethod('appendBlock', 'Append text to the end of a block (a newline is inserted).', obj({ label, text: str('Text to append') }, ['label', 'text']), async (s, a) => {
    await s.appendBlock(need(a, 'label'), need(a, 'text'))
    return a.label
  }),
  blockMethod(
    'replaceBlock',
    'Replace an exact substring in a block. oldText must occur exactly once.',
    obj({ label, oldText: str('Exact text to replace'), newText: str('Replacement') }, ['label', 'oldText', 'newText']),
    async (s, a) => {
      if (typeof a.newText !== 'string') throw new Error('newText is required (a string)')
      await s.replaceBlock(need(a, 'label'), need(a, 'oldText'), a.newText)
      return a.label
    },
  ),
  blockMethod("rewriteBlock", "Replace a block's entire value.", obj({ label, value: str('New value') }, ['label', 'value']), async (s, a) => {
    if (typeof a.value !== 'string') throw new Error('value is required (a string)')
    await s.rewriteBlock(need(a, 'label'), a.value)
    return a.label
  }),
]

const renameThread: Method = {
  nsid: 'ai.languid.thread.rename',
  kind: 'procedure',
  description: 'Rename a conversation thread in your own space, preserving its messages. Find its key by listing conversation threads.',
  input: obj({ thread: str('Thread record key in your own space'), title: str('New title: non-empty, at most 200 characters') }, ['thread', 'title']),
  output: obj({ thread: str('Thread record key'), title: str('Saved title') }, ['thread', 'title']),
  target: () => ({ repo: 'self', collection: NSID.thread, write: true }),
  shape: { collection: true, repos: ['self'] },
  async run(args, ctx) {
    const thread = need(args, 'thread')
    const title = need(args, 'title')
    const rec = await ctx.store.exclusive(() => ctx.store.renameThread(thread, title))
    return { thread: rec.rkey, title: rec.value.title }
  },
}

/** How each collection in AGENT_WRITABLE (src/policy.ts) is written: a store method that checks the record. */
const WRITERS: Record<string, (s: AgentStore, rkey: string, record: any, swap?: string) => Promise<SpaceRecord>> = {
  [NSID.block]: (s, rkey, record, swap) => s.putBlock(rkey, record, swap),
}

const putRecord: Method = {
  nsid: 'com.atproto.repo.putRecord',
  kind: 'procedure',
  description:
    'Write a whole record in your own space, creating it or replacing it. Writable: ai.languid.memory.block (rkey is the label). ' +
    'Read the record first and write it back changed, e.g. `{ ...value, inContext: true }` to load a block into every turn, or false to list it by label only. ' +
    'Pass swapRecord (the cid getRecord returned) so a newer version is never overwritten.',
  input: obj(
    {
      repo: str('Omit, or "self": only your own space is writable'),
      collection: str('Collection NSID'),
      rkey: str('Record key'),
      record: { type: 'object', description: 'The whole record' },
      swapRecord: str('CID the record must still have; the write fails if it changed'),
    },
    ['collection', 'rkey', 'record'],
  ),
  output: obj({ uri: str('Record URI'), cid: str('Record CID') }, ['uri', 'cid']),
  target: (args) => ({ repo: selfOrNetwork(args?.repo), collection: args?.collection, write: true }),
  shape: { collection: true, repos: ['self'] },
  async run(args, ctx) {
    if (!isSelf(args?.repo)) throw new Error('putRecord writes only to your own space; omit repo')
    const collection = need(args, 'collection')
    const write = WRITERS[collection]
    if (!write) throw new Error(`${collection} is not writable with putRecord; writable: ${Object.keys(WRITERS).join(', ')}`)
    const rkey = need(args, 'rkey')
    const swap = typeof args?.swapRecord === 'string' && args.swapRecord ? args.swapRecord : undefined
    const r = await ctx.store.exclusive(() => write(ctx.store, rkey, args?.record, swap))
    return { uri: r.uri, cid: r.cid }
  },
}

export const METHODS: Method[] = [describeRepo, listRecords, getRecord, putRecord, searchRecords, ...blockMethods, renameThread]
export const methodByNsid = new Map(METHODS.map((m) => [m.nsid, m]))
