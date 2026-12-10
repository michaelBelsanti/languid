// An approval card for a record the agent would write (Cameron, 2026-12-09: "it says would like to create a record in the
// public repo. This is like Void would like to post"): what it does in words ("would like to reply on Bluesky"), the post
// as a post with the one it answers above it, and the request itself under Details. Known Bluesky records get their own
// words; any other collection says what its lexicon says it is, when the lexicon resolves. The chat, its live script
// and the Inbox all draw the same nodes (CardNode).

import type { PostEmbed } from './bsky-embed.ts'
import { postUrl } from './bsky-listen.ts'
import { toHtml, type CardNode } from './machine-card.ts'

const WRITES: Record<string, 'create' | 'put' | 'delete'> = {
  'com.atproto.repo.createRecord': 'create',
  'com.atproto.repo.putRecord': 'put',
  'com.atproto.repo.deleteRecord': 'delete',
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

/** A record write the card can show: the method's kind, the collection, the record, and the posts it points at. */
export interface RecordWrite {
  op: 'create' | 'put' | 'delete'
  collection: string
  repo?: string
  rkey?: string
  record: Record<string, unknown>
  /** The request as the method gets it, without call_intention. */
  raw: Record<string, unknown>
}

/** A record write from an approval's tool and arguments, or undefined for any other call. */
export function recordWrite(tool: string, argumentsJson: string): RecordWrite | undefined {
  const op = WRITES[tool]
  if (!op) return undefined
  let a: unknown
  try {
    a = JSON.parse(argumentsJson)
  } catch {
    return undefined
  }
  if (!isObj(a)) return undefined
  const collection = str(a.collection)
  if (!collection || !/^[a-zA-Z][a-zA-Z0-9-]*(\.[a-zA-Z0-9-]+){2,}$/.test(collection)) return undefined
  const { call_intention: _i, ...raw } = a
  return { op, collection, ...(str(a.repo) ? { repo: str(a.repo) } : {}), ...(str(a.rkey) ? { rkey: str(a.rkey) } : {}), record: isObj(a.record) ? a.record : {}, raw }
}

/** The AT URI of the post a record points at: a reply's parent, a quote, or a like's or repost's subject. */
function subjectUri(w: RecordWrite): string | undefined {
  const r = w.record
  if (w.collection === 'app.bsky.feed.post') {
    const parent = isObj(r.reply) && isObj(r.reply.parent) ? str(r.reply.parent.uri) : undefined
    if (parent) return parent
    const e = isObj(r.embed) ? r.embed : undefined
    const quoted = e && isObj(e.record) ? (str(e.record.uri) ?? (isObj(e.record.record) ? str(e.record.record.uri) : undefined)) : undefined
    return quoted
  }
  if ((w.collection === 'app.bsky.feed.like' || w.collection === 'app.bsky.feed.repost') && isObj(r.subject)) return str(r.subject.uri)
  return undefined
}

/** The bsky.app links of the posts a card shows, for the service to read first (PostEmbeds). */
export function postsToRead(w: RecordWrite | undefined): string[] {
  if (!w) return []
  const uri = w.op === 'delete' && w.collection === 'app.bsky.feed.post' && w.repo && w.rkey ? `at://${w.repo}/${w.collection}/${w.rkey}` : subjectUri(w)
  const url = uri ? postUrl(uri) : undefined
  return url ? [url] : []
}

// ---- lexicon descriptions, for collections without words of their own ----

const LEXICON_TTL_MS = 60 * 60_000
const lexicons = new Map<string, { at: number; description?: string }>()

/** What a collection's published lexicon says it is, if it has been read (learnLexicon). */
export function lexiconDescription(nsid: string): string | undefined {
  return lexicons.get(nsid)?.description
}

/**
 * Read a collection's lexicon (`read` resolves and fetches the com.atproto.lexicon.schema record) and keep what it says
 * for an hour, a miss too. Never throws; resolves once it is known or `waitMs` passes, whichever is first.
 */
export async function learnLexicon(nsid: string, read: (nsid: string) => Promise<unknown>, waitMs = 1500, now = Date.now()): Promise<void> {
  if (KNOWN.has(nsid)) return
  const kept = lexicons.get(nsid)
  if (kept && now - kept.at < LEXICON_TTL_MS) return
  lexicons.set(nsid, { at: now })
  const got = read(nsid).then(
    (doc) => {
      const d = isObj(doc) ? doc : {}
      const main = isObj(d.defs) && isObj(d.defs.main) ? d.defs.main : {}
      const text = (str(main.description) ?? str(d.description) ?? '').replace(/\s+/g, ' ').trim()
      if (text) lexicons.set(nsid, { at: now, description: text.length > 200 ? `${text.slice(0, 199)}…` : text })
    },
    () => undefined,
  )
  await Promise.race([got, new Promise((r) => setTimeout(r, waitMs))])
}

// ---- the card ----

/** What a record write would do, in words after "… would like to" ("reply on Bluesky"), for apps (src/app-view.ts). */
export function recordQuestion(tool: string, argumentsJson: string): { verb: string; sub?: string } | undefined {
  const w = recordWrite(tool, argumentsJson)
  return w ? question(w) : undefined
}

/** Bluesky records with words of their own: what the agent would do, by method. */
const KNOWN = new Set(['app.bsky.feed.post', 'app.bsky.feed.like', 'app.bsky.feed.repost', 'app.bsky.graph.follow', 'app.bsky.graph.block', 'app.bsky.actor.profile', 'app.bsky.feed.threadgate', 'app.bsky.feed.postgate'])

function question(w: RecordWrite): { verb: string; sub?: string } {
  const r = w.record
  const del = w.op === 'delete'
  switch (w.collection) {
    case 'app.bsky.feed.post': {
      if (del) return { verb: 'delete a post on Bluesky' }
      const reply = isObj(r.reply)
      const quote = !reply && !!subjectUri(w)
      return { verb: reply ? 'reply on Bluesky' : quote ? 'quote a post on Bluesky' : 'post on Bluesky', sub: 'Public, as soon as you allow it' }
    }
    case 'app.bsky.feed.like':
      return { verb: del ? 'remove a like on Bluesky' : 'like a post on Bluesky' }
    case 'app.bsky.feed.repost':
      return { verb: del ? 'undo a repost on Bluesky' : 'repost a post on Bluesky' }
    case 'app.bsky.graph.follow':
      return { verb: del ? 'unfollow someone on Bluesky' : 'follow someone on Bluesky' }
    case 'app.bsky.graph.block':
      return { verb: del ? 'unblock someone on Bluesky' : 'block someone on Bluesky' }
    case 'app.bsky.actor.profile':
      return { verb: del ? 'remove the Bluesky profile' : 'change the Bluesky profile' }
    case 'app.bsky.feed.threadgate':
      return { verb: 'change who can reply to a post' }
    case 'app.bsky.feed.postgate':
      return { verb: 'change who can quote a post' }
  }
  const what = lexiconDescription(w.collection)
  const verb = del ? 'delete a record' : w.op === 'put' ? 'write a record' : 'create a record'
  return { verb, sub: what ? `${w.collection}: ${what}` : w.collection }
}

const h = (tag: string, attrs: Record<string, string | undefined> = {}, ...kids: (CardNode | false | undefined)[]): CardNode => {
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) clean[k] = v
  return [tag, clean, ...(kids.filter((k): k is CardNode => k !== false && k !== undefined))]
}

const timeWords = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${d.toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}, ${d.toISOString().slice(11, 16)} UTC`
}

/** A post read from Bluesky, framed like the chat's channel posts and post links (bsky-embed.ts). */
export function postNode(p: PostEmbed): CardNode {
  const counts = ([[p.replies, 'reply', 'replies'], [p.reposts, 'repost', 'reposts'], [p.likes, 'like', 'likes']] as const).filter((c) => c[0])
  return h(
    'div',
    { class: 'ch-card bsky-embed' },
    h('p', { class: 'ch-by' }, h('span', { class: 'ch-name' }, p.author.name), p.author.handle !== p.author.name && h('span', { class: 'ch-handle' }, `@${p.author.handle}`), h('a', { class: 'ch-time', href: p.url, target: '_blank', rel: 'noopener noreferrer' }, p.at ? timeWords(p.at) : 'Bluesky')),
    !!p.text && h('p', { class: 'ch-text' }, p.text),
    !!counts.length && h('p', { class: 'bsky-counts' }, counts.map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(' · ')),
  )
}

/** The post the agent would write, as it would read: its text, and what else it carries in words. */
function draftNode(w: RecordWrite, who: string, handle?: string): CardNode {
  const r = w.record
  const e = isObj(r.embed) ? r.embed : undefined
  const pics = e && Array.isArray(e.images) ? e.images.length : e && isObj(e.media) && Array.isArray(e.media.images) ? e.media.images.length : 0
  const ext = e && isObj(e.external) ? str(e.external.uri) : undefined
  const extras = [pics ? `${pics} ${pics === 1 ? 'image' : 'images'}` : '', ext ? `link card: ${ext}` : ''].filter(Boolean)
  const text = str(r.text) ?? ''
  return h(
    'div',
    { class: 'ch-card bsky-embed rec-draft' },
    h('p', { class: 'ch-by' }, h('span', { class: 'ch-name' }, who), !!handle && handle !== who && h('span', { class: 'ch-handle' }, `@${handle}`)),
    h('p', { class: 'ch-text' }, text || '(no text)'),
    !!extras.length && h('p', { class: 'bsky-counts' }, extras.join(' · ')),
  )
}

/** A profile change: the fields it sets, in words. */
function profileNode(w: RecordWrite): CardNode | undefined {
  const r = w.record
  const rows = [['Name', str(r.displayName)], ['Bio', str(r.description)]].filter((x): x is [string, string] => !!x[1])
  return rows.length ? h('dl', { class: 'rec-fields' }, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])) : undefined
}

/**
 * The card's body for a record write: the question, then what it would write and the post it points at, then the
 * request under Details. `posts` are the posts the service read (postsToRead), by bsky.app link. Undefined for any other call.
 */
export function recordCard(o: { who: string; handle?: string; tool: string; argumentsJson: string; posts?: ReadonlyMap<string, PostEmbed> }): CardNode | undefined {
  const w = recordWrite(o.tool, o.argumentsJson)
  if (!w) return undefined
  const q = question(w)
  const url = postsToRead(w)[0]
  const read = url ? o.posts?.get(url) : undefined
  const ref: CardNode | undefined = url ? (read ? postNode(read) : h('p', { class: 'sub' }, h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, 'The post on Bluesky'))) : undefined
  const isPost = w.collection === 'app.bsky.feed.post' && w.op !== 'delete'
  const reply = isPost && isObj(w.record.reply)
  const subject = !isPost && isObj(w.record.subject) ? str(w.record.subject) : undefined
  const body: (CardNode | undefined | false)[] = isPost
    ? reply
      ? [h('p', { class: 'rec-label' }, 'Replying to'), ref, draftNode(w, o.who, o.handle)]
      : [draftNode(w, o.who, o.handle), !!ref && h('p', { class: 'rec-label' }, 'Quoting'), ref]
    : w.collection === 'app.bsky.actor.profile'
      ? [profileNode(w)]
      : [ref, !!subject && subject.startsWith('did:') && h('p', { class: 'sub' }, h('a', { href: `https://bsky.app/profile/${subject}`, target: '_blank', rel: 'noopener noreferrer' }, 'Their profile on Bluesky'))]
  return h(
    'div',
    { class: 'rec' },
    h('p', { class: 'q' }, `${o.who} would like to ${q.verb}`),
    !!q.sub && h('p', { class: 'sub' }, q.sub),
    ...body,
    h('details', { class: 'raw' }, h('summary', {}, 'Details'), h('p', { class: 'sub' }, Object.keys(WRITES).find((k) => WRITES[k] === w.op) ?? ''), h('pre', {}, JSON.stringify(w.raw, null, 2))),
  )
}

export const recordCardHtml = (o: Parameters<typeof recordCard>[0]): string | undefined => {
  const n = recordCard(o)
  return n === undefined ? undefined : toHtml(n)
}

export const RECORD_CARD_CSS = [
  '.rec .bsky-embed{margin:var(--s-2) 0}.rec .rec-draft{border-color:var(--fg)}',
  '.rec .rec-label{margin:var(--s-3) 0 0;font-size:var(--t-xs);color:var(--muted)}',
  '.rec .rec-label+.bsky-embed{margin-top:var(--s-1)}',
  '.rec .rec-fields{display:grid;grid-template-columns:max-content 1fr;gap:var(--s-1) var(--s-3);margin:var(--s-2) 0;font-size:var(--t-sm)}.rec .rec-fields dt{color:var(--muted)}.rec .rec-fields dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}',
].join('')
