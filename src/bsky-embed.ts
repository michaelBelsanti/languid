// A bsky.app post link on a line of its own in a reply is drawn as the post (Cameron, 2026-12-09: "can we
// render bluesky links on their own line as an embed"). The chat page asks the service; the service reads
// the post from Bluesky's public AppView, nothing about the owner or agent going with it, and keeps the
// answer for a while. No third-party script: the page draws it like the channel posts (channelPostHtml).

import { resolvePublic } from './bsky-post.ts'

export interface PostEmbed {
  url: string
  author: { name: string; handle: string }
  text: string
  /** ISO time the post was written. */
  at?: string
  replies?: number
  reposts?: number
  likes?: number
  /** Image thumbnails on Bluesky's CDN. */
  images?: { thumb: string; alt: string }[]
}

/** The profile (handle or DID) and record key of a bsky.app post link, or undefined. */
export function parsePostUrl(u: string): { actor: string; rkey: string } | undefined {
  const m = /^https:\/\/bsky\.app\/profile\/([A-Za-z0-9.:_-]{3,253})\/post\/([A-Za-z0-9]{1,64})\/?$/.exec(u.trim())
  return m ? { actor: m[1], rkey: m[2] } : undefined
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function imagesOf(embed: unknown): PostEmbed['images'] {
  if (!isObj(embed)) return undefined
  const view = embed.$type === 'app.bsky.embed.recordWithMedia#view' ? embed.media : embed
  if (!isObj(view) || view.$type !== 'app.bsky.embed.images#view' || !Array.isArray(view.images)) return undefined
  const out = view.images.flatMap((i) => {
    const thumb = isObj(i) ? str(i.thumb) : undefined
    return thumb?.startsWith('https://cdn.bsky.app/') ? [{ thumb, alt: (isObj(i) && str(i.alt)) || '' }] : []
  })
  return out.length ? out.slice(0, 4) : undefined
}

/** One post from app.bsky.feed.getPosts, as the embed shows it. */
export function embedOf(url: string, post: unknown): PostEmbed | undefined {
  if (!isObj(post) || !isObj(post.author) || !isObj(post.record)) return undefined
  const handle = str(post.author.handle)
  if (!handle) return undefined
  const at = str(post.record.createdAt)
  const images = imagesOf(post.embed)
  const count = (k: string) => num(post[k])
  return {
    url,
    author: { name: (str(post.author.displayName) ?? '').trim() || handle, handle },
    text: str(post.record.text) ?? '',
    ...(at && Number.isFinite(Date.parse(at)) ? { at: new Date(at).toISOString() } : {}),
    ...(count('replyCount') !== undefined ? { replies: count('replyCount') } : {}),
    ...(count('repostCount') !== undefined ? { reposts: count('repostCount') } : {}),
    ...(count('likeCount') !== undefined ? { likes: count('likeCount') } : {}),
    ...(images ? { images } : {}),
  }
}

const TTL_MS = 10 * 60_000
const MAX_KEPT = 500

export class PostEmbeds {
  private readonly kept = new Map<string, { at: number; v: Promise<PostEmbed | undefined> }>()
  private readonly fetcher: typeof fetch
  private readonly resolve: (handle: string) => Promise<string | undefined>
  private readonly log: (line: string) => void

  constructor(o: { fetch?: typeof fetch; resolve?: (handle: string) => Promise<string | undefined>; log?: (line: string) => void } = {}) {
    this.fetcher = o.fetch ?? fetch
    this.resolve = o.resolve ?? resolvePublic
    this.log = o.log ?? (() => undefined)
  }

  /** The post a link names, or undefined when it isn't a post link or Bluesky doesn't have it. */
  get(url: string, now = Date.now()): Promise<PostEmbed | undefined> {
    const p = parsePostUrl(url)
    if (!p) return Promise.resolve(undefined)
    const key = `${p.actor.toLowerCase()}/${p.rkey}`
    const hit = this.kept.get(key)
    if (hit && now - hit.at < TTL_MS) return hit.v
    const v = this.load(url.trim(), p).catch((e: unknown) => {
      this.log(`bsky embed ${key}: not read: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    this.kept.delete(key)
    this.kept.set(key, { at: now, v })
    while (this.kept.size > MAX_KEPT) this.kept.delete(this.kept.keys().next().value as string)
    return v
  }

  private async load(url: string, p: { actor: string; rkey: string }): Promise<PostEmbed | undefined> {
    const did = p.actor.startsWith('did:') ? p.actor : await this.resolve(p.actor.toLowerCase())
    if (!did) return undefined
    const uri = `at://${did}/app.bsky.feed.post/${p.rkey}`
    const r = await this.fetcher(`https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts?uris=${encodeURIComponent(uri)}`, { signal: AbortSignal.timeout(5000) })
    if (!r.ok) return undefined
    const j = (await r.json()) as { posts?: unknown[] }
    return embedOf(url, Array.isArray(j.posts) ? j.posts[0] : undefined)
  }
}
