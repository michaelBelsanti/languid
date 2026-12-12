// An agent's past social replies (from Letta-era exports, scrapes, any source) as SFT examples in Languid's current
// format: what src/train-dataset.ts makes from the agent's own Bluesky threads, so a trainer (scripts/blip-ft/
// tinker_sft.py, `languid train work`) can't tell them apart. Pure here; the command is scripts/social-history-to-sft.ts.
//
// Live Languid keeps one thread per Bluesky conversation (its root post), so rows are grouped by their thread's first
// post into one conversation, in time order: one example per conversation (split only past the trainer's context),
// each later wake seeing the agent's earlier replies already in it, and one prompt for all of them. Each wake is:
//   user       the wake as the listener renders it (src/bsky-listen.ts bskyTurn): the earlier posts it shows
//              (earlierShown: the first post and the newest that fit), the post being answered, embeds (quotes, links,
//              images) in both, and the <instructions>. Raw text, no <message> envelope, as thread exports store it;
//   assistant  one xrpc call per reply post, com.atproto.repo.createRecord of an app.bsky.feed.post (town.delve.feed.post)
//              in the agent's public repo, each with the PDS's answer as its tool result; a multi-post answer is a
//              self-thread, each later post replying to the one before it under the same root;
//              A post the app refused as too long (`refused`) comes before the post that replaced it: the call (weight 0,
//              so the too-long text isn't learnt) and the error the live path returns (bsky-post.ts checkPostLength, as a
//              script error), then the shorter retry, which is trained;
//   assistant  "Posted." (as Void's own Languid turns end after a post), weight 0 unless trainFinal: the format needs a
//              final text reply, and stopping there is what the agent should learn once the posts are done.
// A wake the agent saw and chose not to answer (`quiet`, with `reply` empty) is the wake and one plain-text turn: the
// agent's own note on why it isn't posting, trained, as a live no-post turn ends (no call, nothing sent).
// The system prompt and tools are the agent's own, from a thread of its own (the context file: an ATIF export).
//
// Input rows (JSONL), oldest post first in `thread`, the last one the post being answered:
//   { id, app: 'bluesky'|'delve', at (ISO, the reply's time), split?: 'train'|'validation', agent: { handle, did? },
//     thread: [{ handle, name?, did?, uri?, cid?, at?, text, embed? }], reply: [post text, …],
//     refused?: [{ text, before }], reasoning?, reason?, meta? }
// `embed` is the listener's parts (bsky-listen.ts PostEmbedPart[]) or a one-line summary: "[image: alt] [link: title /
// description] [quoting @handle: text]". What a row leaves out is made up deterministically from the post itself (its
// author and text): DIDs from the handle, URIs and CIDs from the post, so one post is the same in every row; times
// count back from the reply's, and the agent's replies are the posts later rows see.

import { createHash } from 'node:crypto'
import type { ChatMessage } from './atif-chat.ts'
import { bskyTurn, PARENT_HEIGHT, SOCIAL_APPS, type BskyNotification, type BskyPost, type BskyReason, type PostEmbedPart, type SocialApp, type StrongRef } from './bsky-listen.ts'
import { checkPostLength, graphemes } from './bsky-post.ts'
import { MAX_EXAMPLE_TOKENS, toolNames } from './train-dataset.ts'

export interface SocialPost {
  handle: string
  name?: string
  did?: string
  uri?: string
  cid?: string
  at?: string
  text: string
  embed?: string | PostEmbedPart[]
}

export interface SocialRow {
  id: string
  app: SocialApp
  at: string
  split?: 'train' | 'validation'
  agent: { handle: string; did?: string }
  thread: SocialPost[]
  reply: string[]
  /** The agent's note on why it didn't answer, for a wake it chose to leave (reply empty). */
  quiet?: string
  /** Posts the app refused as over its length, each tried just before reply[before], the post that replaced it. */
  refused?: { text: string; before: number }[]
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
  /** Earlier posts read, as the listener reads them (getPostThread parentHeight); the renderer then cuts to its budget. */
  maxParents?: number
  /** The final plain-text message after each answer. */
  final?: string
  /** Train on the final message (weight 1): the agent learns to stop after its posts. Default: weight 0. */
  trainFinal?: boolean
  /** A score in each row's meta (a style score, say): counted at 0.5, 0.7 and 0.9; with min, rows under it (or without it) are left out. */
  minScore?: { key: string; min?: number }
}

export interface SocialExample {
  /** The conversation's key (its first post's hash) and, past the trainer's context, the part. */
  id: string
  split: 'train' | 'validation'
  messages: ChatMessage[]
  tools: unknown[]
  /** The rows answered in it, in order, with their meta. */
  rows: { id: string; meta?: Record<string, unknown> }[]
}

export const DEFAULT_FINAL = 'Posted.'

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

/** A one-line embed summary ("[image: alt] [link: title / description] [quoting @handle: text]") as the listener's parts. */
export function parseEmbedLine(s: string): PostEmbedPart[] {
  const out: PostEmbedPart[] = []
  let rest = s.trim()
  while (rest.startsWith('[')) {
    // An item runs to the "]" that ends the line or comes before the next item.
    const m = /\](?=\s*(?:\[(?:image|video|link|quoting)\b|$))/.exec(rest)
    const end = m ? m.index : rest.length
    const item = rest.slice(1, end)
    rest = rest.slice(end + 1).trim()
    const q = /^quoting @([^\s:]+):?\s*([\s\S]*)$/.exec(item)
    if (q) out.push({ kind: 'quote', handle: q[1], ...(q[2].trim() ? { text: q[2].trim() } : {}) })
    else if (/^image\b/.test(item)) out.push({ kind: 'image', ...(item.replace(/^image:?\s*/, '').trim() ? { alt: item.replace(/^image:?\s*/, '').trim() } : {}) })
    else if (/^video\b/.test(item)) out.push({ kind: 'video', ...(item.replace(/^video:?\s*/, '').trim() ? { alt: item.replace(/^video:?\s*/, '').trim() } : {}) })
    else if (/^link\b/.test(item)) {
      const body = item.replace(/^link:?\s*/, '')
      const i = body.indexOf(' / ')
      const title = (i >= 0 ? body.slice(0, i) : body).trim()
      const description = i >= 0 ? body.slice(i + 3).trim() : ''
      out.push({ kind: 'link', ...(title ? { title } : {}), ...(description ? { description } : {}) })
    }
  }
  return out
}
const embedOf = (e: SocialPost['embed']): PostEmbedPart[] | undefined => {
  const parts = Array.isArray(e) ? e : typeof e === 'string' && e.trim() ? parseEmbedLine(e) : []
  return parts.length ? parts : undefined
}

/** Why a row made no turn. */
export type SocialSkip = 'malformed' | 'no-thread' | 'no-reply' | 'own-post' | 'over-length' | 'too-long' | 'below-score'

/** A conversation's posts, by author and text: the same post has the same URI, CID and time in every row. */
type Known = Map<string, { uri: string; cid: string; at: number }>
const postKey = (handle: string, text: string) => `${handle.toLowerCase()}\n${text}`

/** Why a row can't be a turn, before any rendering. */
function rowProblem(row: SocialRow): { skip: SocialSkip; detail?: string } | undefined {
  if (!row || typeof row.id !== 'string' || !row.id || !(row.app in SOCIAL_APPS) || !row.agent?.handle || !Array.isArray(row.thread) || !Array.isArray(row.reply)) return { skip: 'malformed' }
  const thread = row.thread.filter((p) => p && typeof p.handle === 'string' && typeof p.text === 'string')
  if (!thread.length || thread.length !== row.thread.length) return { skip: thread.length ? 'malformed' : 'no-thread' }
  const reply = row.reply.map((t) => (typeof t === 'string' ? t.trim() : ''))
  if (reply.some((t) => !t)) return { skip: 'no-reply' }
  if (!reply.length && !(typeof row.quiet === 'string' && row.quiet.trim())) return { skip: 'no-reply' }
  if (reply.length && row.quiet !== undefined) return { skip: 'malformed', detail: 'a row is either a reply or quiet' }
  const max = SOCIAL_APPS[row.app].maxLen
  const long = max ? reply.findIndex((t) => graphemes(t) > max) : -1
  if (long >= 0) return { skip: 'over-length', detail: `post ${long + 1} is ${graphemes(reply[long])} graphemes, over ${max}` }
  if (row.refused !== undefined) {
    if (!Array.isArray(row.refused)) return { skip: 'malformed', detail: 'refused is not a list' }
    for (const r of row.refused) {
      if (typeof r?.text !== 'string' || !r.text.trim() || !Number.isInteger(r.before) || r.before < 0 || r.before >= reply.length) return { skip: 'malformed', detail: 'a refused post needs text and the index of the post that replaced it' }
      if (!max || graphemes(r.text.trim()) <= max) return { skip: 'malformed', detail: `a refused post is within ${row.app}'s length` }
    }
  }
  if (!Number.isFinite(Date.parse(row.at))) return { skip: 'malformed', detail: 'at is not a time' }
  if (row.thread.at(-1)!.handle.toLowerCase() === row.agent.handle.toLowerCase()) return { skip: 'own-post' }
  return undefined
}

/** One wake and its answer, as messages, with the conversation's known posts updated. */
function turnOf(row: SocialRow, ctx: SocialContext, o: SocialOptions, known: Known): ChatMessage[] {
  const app = SOCIAL_APPS[row.app]
  const at = Date.parse(row.at)
  const self = row.agent.did ?? ctx.did ?? syntheticDid(row.agent.handle)
  const selfHandle = row.agent.handle.toLowerCase()
  const owners = new Set((o.ownerHandles ?? []).map((h) => h.toLowerCase()))
  const owner = o.ownerDid ?? (owners.size ? syntheticDid([...owners][0]) : 'did:plc:unknownowner0000000000000')
  const didOf = (p: SocialPost) => p.did ?? (p.handle.toLowerCase() === selfHandle ? self : owners.has(p.handle.toLowerCase()) ? owner : syntheticDid(p.handle))
  const thread = row.thread
  const n = thread.length
  let prev = -Infinity
  const posts = thread.map((p, i) => {
    const did = didOf(p)
    const key = postKey(p.handle, p.text)
    let k = known.get(key)
    if (!k || p.uri) {
      // Posts without a time: the answered one a minute before the reply, each earlier one two minutes before the next,
      // never before the post it follows.
      const given = Date.parse(p.at ?? '')
      const time = Number.isFinite(given) ? given : Math.max(at - MIN - (n - 1 - i) * 2 * MIN, prev + 1000)
      k = { uri: p.uri ?? `at://${did}/${app.post}/${tidAt(time, key)}`, cid: p.cid ?? syntheticCid(key), at: time }
      known.set(key, k)
    }
    prev = k.at
    const embed = embedOf(p.embed)
    return { did, ...k, author: { did, handle: p.handle, ...(p.name ? { displayName: p.name } : {}), isBot: false }, text: p.text, ...(embed ? { embed } : {}) }
  })
  const last = posts[n - 1]
  const parents: BskyPost[] = posts.slice(Math.max(0, n - 1 - (o.maxParents ?? PARENT_HEIGHT)), n - 1).map((p) => ({ uri: p.uri, author: p.author, text: p.text, at: p.at, ...(p.embed ? { embed: p.embed } : {}) }))
  const root: StrongRef = { uri: posts[0].uri, cid: posts[0].cid }
  const parent = n > 1 ? posts[n - 2] : undefined
  const reason: BskyReason = row.reason ?? (parent?.did === self ? 'reply' : 'mention')
  const wake: BskyNotification = {
    uri: last.uri,
    cid: last.cid,
    author: last.author,
    reason,
    text: last.text,
    ...(last.embed ? { embed: last.embed } : {}),
    ...(parent ? { reply: { root, parent: { uri: parent.uri, cid: parent.cid } } } : {}),
    indexedAt: last.at,
    at: last.at,
  }
  const messages: ChatMessage[] = [{ role: 'user', content: bskyTurn(wake, { self, parents, owner, app: row.app }) }]

  // The reply posts: the first answers the woken post, each later one the post before it, all under the same root.
  const answerRoot: StrongRef = parent ? root : { uri: last.uri, cid: last.cid }
  let replyTo: StrongRef = { uri: last.uri, cid: last.cid }
  const reply = row.reply.map((t) => t.trim())
  for (const [i, text] of reply.entries()) {
    const intention = reply.length === 1 ? `Reply to ${last.author.handle} on ${app.name}` : `Post part ${i + 1} of ${reply.length} of the reply on ${app.name}`
    // Refused tries of this post first: the call, untrained, and the error the agent sees today.
    for (const [j, r] of (row.refused ?? []).entries()) {
      if (r.before !== i) continue
      const t = r.text.trim()
      const time = Math.max(at + i * 1000, last.at + 1000 * (i + 1)) - 500
      const args = { repo: self, collection: app.post, record: { text: t, createdAt: new Date(time).toISOString(), reply: { root: answerRoot, parent: replyTo } } }
      const id = `call_${digest(`${row.id}:refused:${j}`, 24)}`
      messages.push({ ...callMessage(id, intention, args, i === 0 && j === 0 ? row.reasoning : undefined), weight: 0 })
      messages.push({ role: 'tool', tool_call_id: id, content: `script error: Error: ${lengthError(t)}` })
    }
    const time = Math.max(at + i * 1000, last.at + 1000 * (i + 1))
    const key = postKey(row.agent.handle, text)
    const rkey = tidAt(time, key)
    const made = { uri: `at://${self}/${app.post}/${rkey}`, cid: syntheticCid(key) }
    // Later rows see this post in their threads: the same URI there.
    known.set(key, { ...made, at: time })
    const args = { repo: self, collection: app.post, record: { text, createdAt: new Date(time).toISOString(), reply: { root: answerRoot, parent: replyTo } } }
    const id = `call_${digest(`${row.id}:call:${i}`, 24)}`
    const tried = (row.refused ?? []).some((r) => r.before === 0)
    messages.push(callMessage(id, intention, args, i === 0 && !tried ? row.reasoning : undefined))
    // The PDS's answer, as the script returns it.
    messages.push({ role: 'tool', tool_call_id: id, content: JSON.stringify({ ...made, commit: { cid: syntheticCid(`${key}:commit`), rev: rkey }, validationStatus: 'valid' }) })
    replyTo = made
  }
  // A wake left unanswered ends in the agent's own note; posts end in the closing line.
  if (!reply.length) messages.push({ role: 'assistant', content: row.quiet!.trim(), ...(row.reasoning ? { reasoning_content: row.reasoning } : {}) })
  else messages.push({ role: 'assistant', content: o.final ?? DEFAULT_FINAL, ...(o.trainFinal ? {} : { weight: 0 as const }) })
  return messages
}

/** One createRecord call through the xrpc tool, as the agent writes it. */
function callMessage(id: string, intention: string, args: unknown, reasoning?: string): ChatMessage {
  return {
    role: 'assistant',
    content: null,
    ...(reasoning ? { reasoning_content: reasoning } : {}),
    tool_calls: [{ id, type: 'function', function: { name: 'xrpc', arguments: JSON.stringify({ call_intention: intention, code: `return await tools.com_atproto_repo_createRecord(${JSON.stringify(args, null, 2)})` }) } }],
  }
}

/** What the post path says of a post over the limit (bsky-post.ts checkPostLength). */
function lengthError(text: string): string {
  try {
    checkPostLength(text)
  } catch (e) {
    return (e as Error).message
  }
  throw new Error('not over the limit')
}

/** A conversation's rows (same app, agent and first post) in time order, as examples: one, or several past the trainer's context. */
export function conversationExamples(rows: SocialRow[], ctx: SocialContext, o: SocialOptions = {}): { examples: SocialExample[]; skipped: { id: string; why: SocialSkip }[] } {
  const sorted = [...rows].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id))
  const key = digest(`${sorted[0].app}:${sorted[0].agent.handle}:${postKey(sorted[0].thread[0].handle, sorted[0].thread[0].text)}`, 16)
  const split = sorted.some((r) => r.split === 'validation') ? 'validation' : 'train'
  const known: Known = new Map()
  const base = tokensOf(ctx.system) + tokensOf(ctx.tools)
  const examples: SocialExample[] = []
  const skipped: { id: string; why: SocialSkip }[] = []
  let cur: { messages: ChatMessage[]; rows: SocialExample['rows']; tokens: number } | undefined
  const flush = () => {
    if (cur?.rows.length) examples.push({ id: examples.length ? `${key}-${examples.length + 1}` : key, split, messages: [{ role: 'system', content: ctx.system }, ...cur.messages], tools: ctx.tools, rows: cur.rows })
    cur = undefined
  }
  for (const row of sorted) {
    const turn = turnOf(row, ctx, o, known)
    const t = tokensOf(turn)
    if (base + t > MAX_EXAMPLE_TOKENS) {
      skipped.push({ id: row.id, why: 'too-long' })
      continue
    }
    if (cur && base + cur.tokens + t > MAX_EXAMPLE_TOKENS) flush()
    cur ??= { messages: [], rows: [], tokens: 0 }
    cur.messages.push(...turn)
    cur.rows.push({ id: row.id, ...(row.meta ? { meta: row.meta } : {}) })
    cur.tokens += t
  }
  flush()
  return { examples, skipped }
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
  /** Rows answered in the examples. */
  turns: number
  conversations: number
  examples: { train: number; validation: number }
  /** Examples by how many wakes they hold. */
  turnsPerExample: Record<string, number>
  skipped: Partial<Record<SocialSkip, number>>
  /** The first few skipped rows, by id, with why. */
  skippedRows: { id: string; why: SocialSkip; detail?: string }[]
  /** Turns by how many posts the answer has. */
  postsPerReply: Record<string, number>
  withEmbeds: number
  withReasoning: number
  /** Posts refused as too long and then retried shorter. */
  refused: number
  /** Rows at or over each score, when minScore names a meta key. */
  atScore?: Record<string, number>
  /** About how many tokens, at four characters a token, messages and tools. */
  tokens: number
}

/** Every row, grouped into conversations, as examples and counts. */
export function socialDataset(rows: Iterable<SocialRow | undefined>, ctx: SocialContext, o: SocialOptions = {}): { examples: SocialExample[]; stats: SocialStats } {
  const stats: SocialStats = { rows: 0, turns: 0, conversations: 0, examples: { train: 0, validation: 0 }, turnsPerExample: {}, skipped: {}, skippedRows: [], postsPerReply: {}, withEmbeds: 0, withReasoning: 0, refused: 0, tokens: 0 }
  const skip = (id: string, why: SocialSkip, detail?: string) => {
    stats.skipped[why] = (stats.skipped[why] ?? 0) + 1
    if (stats.skippedRows.length < 50) stats.skippedRows.push({ id, why, ...(detail ? { detail } : {}) })
  }
  const groups = new Map<string, SocialRow[]>()
  const scores: number[] = []
  for (const row of rows) {
    stats.rows++
    const bad = row ? rowProblem(row) : { skip: 'malformed' as const }
    if (bad) {
      skip(String(row?.id ?? `row ${stats.rows}`), bad.skip, bad.detail)
      continue
    }
    const r = row!
    if (o.minScore) {
      const v = Number(r.meta?.[o.minScore.key])
      if (Number.isFinite(v)) scores.push(v)
      if (o.minScore.min !== undefined && !(v >= o.minScore.min)) {
        skip(r.id, 'below-score')
        continue
      }
    }
    const k = `${r.app}\n${r.agent.handle.toLowerCase()}\n${postKey(r.thread[0].handle, r.thread[0].text)}`
    groups.set(k, [...(groups.get(k) ?? []), r])
    stats.postsPerReply[r.reply.length] = (stats.postsPerReply[r.reply.length] ?? 0) + 1
    if (r.thread.some((p) => embedOf(p.embed))) stats.withEmbeds++
    if (r.reasoning) stats.withReasoning++
    stats.refused += r.refused?.length ?? 0
  }
  if (o.minScore) stats.atScore = Object.fromEntries([0.5, 0.7, 0.9].map((t) => [String(t), scores.filter((v) => v >= t).length]))
  const examples: SocialExample[] = []
  for (const g of groups.values()) {
    stats.conversations++
    const got = conversationExamples(g, ctx, o)
    for (const s of got.skipped) skip(s.id, s.why)
    examples.push(...got.examples)
  }
  for (const e of examples) {
    stats.examples[e.split]++
    stats.turns += e.rows.length
    stats.turnsPerExample[e.rows.length] = (stats.turnsPerExample[e.rows.length] ?? 0) + 1
    stats.tokens += tokensOf(e.messages) + tokensOf(e.tools)
  }
  return { examples, stats }
}
