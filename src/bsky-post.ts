// Bluesky posts written with com.atproto.repo.createRecord / putRecord: checked and finished before the
// PDS sees them, so a post works on the first try (Cameron, 2026-12-08: Void called app.bsky.feed.post as
// a method, then had two replies refused over 300 graphemes, and looked up DIDs to mention people).
//
// - text over 300 graphemes is refused here, with the count and how much to cut;
// - createdAt defaults to now;
// - with no facets given, @handles (resolved to DIDs on Bluesky's public AppView; one that doesn't
//   resolve stays plain text) and http(s) links become mention and link facets, with UTF-8 byte offsets.

export const POST_COLLECTION = 'app.bsky.feed.post'
export const MAX_GRAPHEMES = 300

/** Record types people call as if they were methods. */
const RECORD_TYPES = new Set([
  'app.bsky.feed.post',
  'app.bsky.feed.like',
  'app.bsky.feed.repost',
  'app.bsky.feed.threadgate',
  'app.bsky.feed.postgate',
  'app.bsky.graph.follow',
  'app.bsky.graph.block',
  'app.bsky.graph.list',
  'app.bsky.graph.listitem',
  'app.bsky.actor.profile',
])

/** The error for calling a record type as an XRPC method, or undefined when it isn't one. */
export function recordTypeError(nsid: string): string | undefined {
  if (!RECORD_TYPES.has(nsid)) return undefined
  return `${nsid} is a record type, not an XRPC method. Write it with com.atproto.repo.createRecord (collection "${nsid}", repo your DID or handle), which goes to your own PDS.`
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
export const graphemes = (s: string) => {
  let n = 0
  for (const _ of segmenter.segment(s)) n++
  return n
}

export interface Facet {
  index: { byteStart: number; byteEnd: number }
  features: ({ $type: 'app.bsky.richtext.facet#mention'; did: string } | { $type: 'app.bsky.richtext.facet#link'; uri: string })[]
}

const bytes = (s: string) => Buffer.byteLength(s, 'utf8')

// As Bluesky's own client: an @handle after the start, whitespace or "(", with a dot and a TLD.
const MENTION_RE = /(^|\s|\()(@)([a-zA-Z0-9.-]+\.[a-zA-Z][a-zA-Z0-9-]*)(?=$|[\s),!?;:'"]|\.(?:\s|$))/g
const LINK_RE = /(^|\s|\()(https?:\/\/[^\s<>"]+)/g

/** Mention and link facets for `text`; `resolve` turns a handle into a DID (undefined: left plain). */
export async function facetsOf(text: string, resolve: (handle: string) => Promise<string | undefined>): Promise<Facet[]> {
  const out: Facet[] = []
  for (const m of text.matchAll(MENTION_RE)) {
    const handle = m[3].replace(/\.+$/, '')
    const start = (m.index ?? 0) + m[1].length
    const did = await resolve(handle.toLowerCase()).catch((e) => {
      console.warn(`bsky-post: resolve(${handle}) failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    if (!did) continue
    out.push({ index: { byteStart: bytes(text.slice(0, start)), byteEnd: bytes(text.slice(0, start + 1 + handle.length)) }, features: [{ $type: 'app.bsky.richtext.facet#mention', did }] })
  }
  for (const { uri, index } of linkSpans(text)) out.push({ index, features: [{ $type: 'app.bsky.richtext.facet#link', uri }] })
  return out.sort((a, b) => a.index.byteStart - b.index.byteStart)
}

/** The http(s) links in `text`, each with its UTF-8 byte range (for a link facet, on Bluesky or Colibri). */
export function linkSpans(text: string): { uri: string; index: { byteStart: number; byteEnd: number } }[] {
  const out: { uri: string; index: { byteStart: number; byteEnd: number } }[] = []
  for (const m of text.matchAll(LINK_RE)) {
    // Trailing punctuation ends a sentence, not the link (a closing paren only when unbalanced).
    let uri = m[2].replace(/[.,;:!?'"]+$/, '')
    if (uri.endsWith(')') && !uri.includes('(')) uri = uri.slice(0, -1)
    const start = (m.index ?? 0) + m[1].length
    out.push({ uri, index: { byteStart: bytes(text.slice(0, start)), byteEnd: bytes(text.slice(0, start + uri.length)) } })
  }
  return out
}

/** A handle's DID, from Bluesky's public AppView (nothing about the agent goes with it). */
export async function resolvePublic(handle: string): Promise<string | undefined> {
  const r = await fetch(`https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`, { signal: AbortSignal.timeout(5000) })
  if (!r.ok) return undefined
  const j = (await r.json()) as { did?: unknown }
  return typeof j.did === 'string' && j.did.startsWith('did:') ? j.did : undefined
}

/** Throws when a post's text is over Bluesky's limit, saying by how much. */
export function checkPostLength(text: string) {
  const n = graphemes(text)
  if (n > MAX_GRAPHEMES) throw new Error(`Bluesky posts are at most ${MAX_GRAPHEMES} graphemes; this one is ${n}. Cut at least ${n - MAX_GRAPHEMES} and try again. Nothing was posted.`)
}

/** The post to write: checked, with createdAt and facets filled in. Throws a plain error the agent can act on. */
export async function finishPost(record: Record<string, unknown>, resolve: (handle: string) => Promise<string | undefined> = resolvePublic): Promise<Record<string, unknown>> {
  const text = record.text
  if (typeof text !== 'string') throw new Error('an app.bsky.feed.post record needs text (a string)')
  checkPostLength(text)
  const out = { ...record }
  if (typeof out.createdAt !== 'string') out.createdAt = new Date().toISOString()
  if (out.facets === undefined && text) {
    const facets = await facetsOf(text, resolve)
    if (facets.length) out.facets = facets
  }
  return out
}
