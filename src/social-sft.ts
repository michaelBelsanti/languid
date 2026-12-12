// An agent's past social replies (from Letta-era exports, scrapes, any source) as SFT examples in Languid's current
// format: the same examples src/train-dataset.ts makes from a Bluesky wake in the agent's own threads, so a
// trainer (scripts/blip-ft/tinker_sft.py, `languid train work`) can't tell them apart. Pure here; the command is
// scripts/social-history-to-sft.ts.
//
// Each example, built with production's own functions so it follows the format when that changes:
//   system     the agent's prompt, as a thread of its own recorded it (the context file: an ATIF export);
//   user       the wake, as the Bluesky (or Delve) listener renders it (src/bsky-listen.ts bskyTurn): up to 8 earlier
//              posts in <earlier> (getPostThread's parentHeight), the post being answered, and the <instructions>.
//              Stored as the raw text, no <message> envelope, as thread exports (src/atif.ts) and so datasets have it;
//   assistant  one xrpc call per reply post, com.atproto.repo.createRecord of an app.bsky.feed.post (town.delve.feed.post)
//              in the agent's public repo, each with the PDS's answer as its tool result; a multi-post answer is a
//              self-thread, each later post replying to the one before it under the same root;
//   assistant  a short plain-text final message: examples end at the agent's final reply (train-dataset.ts flush).
//
// Input rows (JSONL), oldest post first in `thread`, the last one the post being answered:
//   { id, app: 'bluesky'|'delve', at (ISO, the reply's time), split?: 'train'|'validation', agent: { handle, did? },
//     thread: [{ handle, name?, did?, uri?, cid?, at?, text, embed? }], reply: [post text, …], reasoning?, reason?, meta? }
// What a row leaves out is made up deterministically: DIDs from the handle (one account, one DID in every row), post
// URIs and CIDs from the row id, times counted back from `at`. Embeds are dropped: the listener shows only post text.

import { createHash } from 'node:crypto'
import type { ChatMessage } from './atif-chat.ts'
import { bskyTurn, SOCIAL_APPS, type BskyNotification, type BskyPost, type BskyReason, type SocialApp, type StrongRef } from './bsky-listen.ts'
import { graphemes } from './bsky-post.ts'
import { MAX_EXAMPLE_TOKENS, toolNames } from './train-dataset.ts'

export interface SocialPost {
  handle: string
  name?: string
  did?: string
  uri?: string
  cid?: string
  at?: string
  text: string
  embed?: string
}

export interface SocialRow {
  id: string
  app: SocialApp
  at: string
  split?: 'train' | 'validation'
  agent: { handle: string; did?: string }
  thread: SocialPost[]
  reply: string[]
  reasoning?: string
  /** Why the agent was woken; else 'reply' when the post answers one of the agent's, 'mention' otherwise. */
  reason?: BskyReason
  meta?: Record<string, unknown>
}

/** The agent's prompt and tools, as a thread of its own recorded them. */
export interface SocialContext {
  system: string
  tools: unknown[]
  /** The agent's DID, when the context knows it: used for rows that don't give one. */
  did?: string
}

export interface SocialOptions {
  /** The owner's DID: their posts read relation="owner". */
  ownerDid?: string
  /** Handles that are the owner's (handles change): their posts take ownerDid. */
  ownerHandles?: readonly string[]
  /** Earlier posts shown, as the listener reads them (getPostThread parentHeight). */
  maxParents?: number
  /** The final plain-text message; {handle} is the answered post's author, {app} the app's name. */
  final?: string
}

export interface SocialExample {
  id: string
  split: 'train' | 'validation'
  messages: ChatMessage[]
  tools: unknown[]
  meta?: Record<string, unknown>
}

export const DEFAULT_FINAL = 'Replied to {handle} on {app}.'
export const MAX_PARENTS = 8

const B32 = 'abcdefghijklmnopqrstuvwxyz234567'
const S32 = '234567abcdefghijklmnopqrstuvwxyz'
const digest = (s: string, n: number) => {
  let out = ''
  for (let i = 0; out.length < n; i++) for (const b of createHash('sha256').update(`${i}:${s}`).digest()) if (out.length < n) out += B32[b % 32]
  return out
}

/** A made-up DID for a handle: the same in every row. */
export const syntheticDid = (handle: string) => `did:plc:${digest(`did:${handle.toLowerCase()}`, 24)}`
/** A made-up CIDv1 (dag-cbor, sha256) shape. */
export const syntheticCid = (seed: string) => `bafyrei${digest(`cid:${seed}`, 52)}`
/** A record key (TID) for a time, its clock id from the seed. */
export function tidAt(ms: number, seed: string): string {
  let v = (BigInt(Math.max(0, Math.floor(ms))) * 1000n) << 10n
  v |= BigInt(createHash('sha256').update(seed).digest()[0] * 4)
  let s = ''
  for (let i = 0; i < 13; i++) {
    s = S32[Number(v & 31n)] + s
    v >>= 5n
  }
  return s
}

const tokensOf = (v: unknown) => Math.ceil((typeof v === 'string' ? v.length : JSON.stringify(v).length) / 4)
const MIN = 60_000

/** Why a row made no example. */
export type SocialSkip = 'malformed' | 'no-thread' | 'no-reply' | 'own-post' | 'over-length' | 'too-long'

/** One row as an example, or why it can't be one. Throws on nothing: a bad row is a skip. */
export function socialExample(row: SocialRow, ctx: SocialContext, o: SocialOptions = {}): { example: SocialExample } | { skip: SocialSkip; detail?: string } {
  if (!row || typeof row.id !== 'string' || !row.id || !(row.app in SOCIAL_APPS) || !row.agent?.handle || !Array.isArray(row.thread) || !Array.isArray(row.reply)) return { skip: 'malformed' }
  const thread = row.thread.filter((p) => p && typeof p.handle === 'string' && typeof p.text === 'string')
  if (!thread.length || thread.length !== row.thread.length) return { skip: thread.length ? 'malformed' : 'no-thread' }
  const reply = row.reply.map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean)
  if (!reply.length || reply.length !== row.reply.length) return { skip: 'no-reply' }
  const app = SOCIAL_APPS[row.app]
  const max = app.maxLen
  const long = max ? reply.findIndex((t) => graphemes(t) > max) : -1
  if (long >= 0) return { skip: 'over-length', detail: `post ${long + 1} is ${graphemes(reply[long])} graphemes, over ${max}` }
  const at = Date.parse(row.at)
  if (!Number.isFinite(at)) return { skip: 'malformed', detail: 'at is not a time' }

  const self = row.agent.did ?? ctx.did ?? syntheticDid(row.agent.handle)
  const selfHandle = row.agent.handle.toLowerCase()
  const owners = new Set((o.ownerHandles ?? []).map((h) => h.toLowerCase()))
  const owner = o.ownerDid ?? (owners.size ? syntheticDid([...owners][0]) : 'did:plc:unknownowner0000000000000')
  const didOf = (p: SocialPost) => p.did ?? (p.handle.toLowerCase() === selfHandle ? self : owners.has(p.handle.toLowerCase()) ? owner : syntheticDid(p.handle))
  const n = thread.length
  // Posts without a time: the answered one a minute before the reply, each earlier one two minutes before the next.
  const timeOf = (i: number) => {
    const t = Date.parse(thread[i].at ?? '')
    return Number.isFinite(t) ? t : at - MIN - (n - 1 - i) * 2 * MIN
  }
  const posts = thread.map((p, i) => {
    const did = didOf(p)
    const time = timeOf(i)
    return {
      did,
      at: time,
      uri: p.uri ?? `at://${did}/${app.post}/${tidAt(time, `${row.id}:${i}`)}`,
      cid: p.cid ?? syntheticCid(`${row.id}:${i}`),
      author: { did, handle: p.handle, ...(p.name ? { displayName: p.name } : {}), isBot: false },
      text: p.text,
    }
  })
  const last = posts[n - 1]
  if (last.did === self) return { skip: 'own-post' }
  const parents: BskyPost[] = posts.slice(Math.max(0, n - 1 - (o.maxParents ?? MAX_PARENTS)), n - 1).map((p) => ({ uri: p.uri, author: p.author, text: p.text, at: p.at }))
  const root: StrongRef = { uri: posts[0].uri, cid: posts[0].cid }
  const parent = n > 1 ? posts[n - 2] : undefined
  const reason: BskyReason = row.reason ?? (parent?.did === self ? 'reply' : 'mention')
  const wake: BskyNotification = {
    uri: last.uri,
    cid: last.cid,
    author: last.author,
    reason,
    text: last.text,
    ...(parent ? { reply: { root, parent: { uri: parent.uri, cid: parent.cid } } } : {}),
    indexedAt: last.at,
    at: last.at,
  }
  const user = bskyTurn(wake, { self, parents, owner, app: row.app })

  // The reply posts: the first answers the woken post, each later one the post before it, all under the same root.
  const answerRoot: StrongRef = parent ? root : { uri: last.uri, cid: last.cid }
  let replyTo: StrongRef = { uri: last.uri, cid: last.cid }
  const messages: ChatMessage[] = [{ role: 'system', content: ctx.system }, { role: 'user', content: user }]
  for (const [i, text] of reply.entries()) {
    const time = at + i * 1000
    const rkey = tidAt(time, `${row.id}:reply:${i}`)
    const made = { uri: `at://${self}/${app.post}/${rkey}`, cid: syntheticCid(`${row.id}:reply:${i}`) }
    const args = { repo: self, collection: app.post, record: { text, createdAt: new Date(time).toISOString(), reply: { root: answerRoot, parent: replyTo } } }
    const id = `call_${digest(`${row.id}:call:${i}`, 24)}`
    const intention = reply.length === 1 ? `Reply to ${last.author.handle} on ${app.name}` : `Post part ${i + 1} of ${reply.length} of the reply on ${app.name}`
    messages.push({
      role: 'assistant',
      content: null,
      ...(i === 0 && row.reasoning ? { reasoning_content: row.reasoning } : {}),
      tool_calls: [{ id, type: 'function', function: { name: 'xrpc', arguments: JSON.stringify({ call_intention: intention, code: `return await tools.com_atproto_repo_createRecord(${JSON.stringify(args, null, 2)})` }) } }],
    })
    // The PDS's answer, as the script returns it.
    messages.push({ role: 'tool', tool_call_id: id, content: JSON.stringify({ ...made, commit: { cid: syntheticCid(`${row.id}:commit:${i}`), rev: rkey }, validationStatus: 'valid' }) })
    replyTo = made
  }
  messages.push({ role: 'assistant', content: (o.final ?? DEFAULT_FINAL).replaceAll('{handle}', last.author.handle).replaceAll('{app}', app.name) })
  if (tokensOf(messages) + tokensOf(ctx.tools) > MAX_EXAMPLE_TOKENS) return { skip: 'too-long' }
  return { example: { id: row.id, split: row.split === 'validation' ? 'validation' : 'train', messages, tools: ctx.tools, ...(row.meta ? { meta: row.meta } : {}) } }
}

/** The prompt and tools from a thread export (`languid thread export <agent> <thread> --format atif`), or from a line of an SFT file. */
export function socialContext(v: unknown): SocialContext {
  const o = v as { steps?: { source?: string; message?: unknown }[]; agent?: { tool_definitions?: unknown[]; extra?: { did?: unknown } }; messages?: { role?: string; content?: unknown }[]; tools?: unknown[] }
  const atif = o?.steps?.[0]
  const system = atif ? (atif.source === 'system' ? atif.message : undefined) : o?.messages?.[0]?.role === 'system' ? o.messages[0].content : undefined
  if (typeof system !== 'string' || !system) throw new Error('the context has no system prompt (an ATIF export whose first step is the system prompt, or an SFT line starting with one)')
  const tools = (atif ? o.agent?.tool_definitions : o.tools) ?? []
  if (!toolNames(tools).has('xrpc')) throw new Error('the context has no xrpc tool: the agent posts with it')
  const did = o?.agent?.extra?.did
  return { system, tools, ...(typeof did === 'string' && did.startsWith('did:') ? { did } : {}) }
}

export interface SocialStats {
  rows: number
  examples: { train: number; validation: number }
  skipped: Partial<Record<SocialSkip, number>>
  /** The first few skipped rows, by id, with why. */
  skippedRows: { id: string; why: SocialSkip; detail?: string }[]
  /** Examples by how many posts the answer has. */
  postsPerReply: Record<string, number>
  /** Examples whose thread had more earlier posts than the listener shows (only the newest are kept). */
  parentsCut: number
  withReasoning: number
  /** About how many tokens, at four characters a token, messages and tools. */
  tokens: number
}

/** Every row, as examples and counts. */
export function socialDataset(rows: Iterable<SocialRow | undefined>, ctx: SocialContext, o: SocialOptions = {}): { examples: SocialExample[]; stats: SocialStats } {
  const examples: SocialExample[] = []
  const stats: SocialStats = { rows: 0, examples: { train: 0, validation: 0 }, skipped: {}, skippedRows: [], postsPerReply: {}, parentsCut: 0, withReasoning: 0, tokens: 0 }
  const toolTokens = tokensOf(ctx.tools)
  for (const row of rows) {
    stats.rows++
    const r: ReturnType<typeof socialExample> = row ? socialExample(row, ctx, o) : { skip: 'malformed' }
    if ('skip' in r) {
      stats.skipped[r.skip] = (stats.skipped[r.skip] ?? 0) + 1
      if (stats.skippedRows.length < 50) stats.skippedRows.push({ id: String(row?.id ?? `row ${stats.rows}`), why: r.skip, ...(r.detail ? { detail: r.detail } : {}) })
      continue
    }
    const e = r.example
    examples.push(e)
    stats.examples[e.split]++
    const posts = String(row!.reply.length)
    stats.postsPerReply[posts] = (stats.postsPerReply[posts] ?? 0) + 1
    if (row!.thread.length - 1 > (o.maxParents ?? MAX_PARENTS)) stats.parentsCut++
    if (row!.reasoning) stats.withReasoning++
    stats.tokens += tokensOf(e.messages) + toolTokens
  }
  return { examples, stats }
}
