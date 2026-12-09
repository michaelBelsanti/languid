// A Bluesky custom feed generator that counts how often each feed is served, with Languid Analytics.
//
//   LANGUID_PROJECT_KEY=lpk_... node feed/server.mjs
//
// Two feeds, built from the latest posts of a few accounts (FEED_ACTORS):
//   picks  every post
//   quiet  only posts with no image, link or quote
//
// Each answer to app.bsky.feed.getFeedSkeleton sends one feed_served event: which feed, whether it
// was a later page, how many posts, and how long it took. It's about nobody: the request's viewer
// isn't sent, so there's nothing to ask consent for. Run feed/simulate.mjs to send it some traffic.

import http from 'node:http'
import { env, loadClient, need } from '../shared.mjs'

const PORT = Number(process.env.PORT ?? 3000)
// The address Bluesky reaches this server at. did:web needs a host name, such as feed.example.com.
const HOSTNAME = process.env.FEED_HOSTNAME ?? `localhost:${PORT}`
const SERVICE_DID = process.env.FEED_SERVICE_DID ?? `did:web:${HOSTNAME.replace(':', '%3A')}`
// The account the feed records belong to (app.bsky.feed.generator records in its repo).
const PUBLISHER_DID = process.env.FEED_PUBLISHER_DID ?? SERVICE_DID
const ACTORS = (process.env.FEED_ACTORS ?? 'bsky.app,atproto.com,pfrazee.com').split(',').map((s) => s.trim()).filter(Boolean)
const FEEDS = ['picks', 'quiet']

const { Languid } = await loadClient()
const languid = new Languid(need('LANGUID_PROJECT_KEY', env.projectKey, 'run setup.mjs, then export the key it prints'), {
  host: env.host,
  flushInterval: 5_000,
  onError: (e) => console.warn(`[languid] ${e.message}`),
})

// The latest posts of each actor, from Bluesky's public API, kept for a minute.
let cache = { at: 0, posts: [] }
async function latestPosts() {
  if (Date.now() - cache.at < 60_000) return cache.posts
  const lists = await Promise.all(
    ACTORS.map(async (actor) => {
      const url = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&filter=posts_no_replies&limit=30`
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(8_000) })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const { feed } = await res.json()
        return feed.filter((f) => !f.reason).map((f) => ({ uri: f.post.uri, at: f.post.indexedAt, embed: !!f.post.embed }))
      } catch (e) {
        console.warn(`Couldn't read ${actor}'s posts: ${e.message}`)
        return []
      }
    }),
  )
  cache = { at: Date.now(), posts: lists.flat().sort((a, b) => b.at.localeCompare(a.at)) }
  return cache.posts
}

async function skeleton(feed, limit, cursor) {
  const all = await latestPosts()
  const posts = feed === 'quiet' ? all.filter((p) => !p.embed) : all
  const start = cursor ? Number(cursor) || 0 : 0
  const page = posts.slice(start, start + limit)
  const next = start + page.length < posts.length ? String(start + page.length) : undefined
  return { feed: page.map((p) => ({ post: p.uri })), ...(next ? { cursor: next } : {}) }
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${HOSTNAME}`)
  if (url.pathname === '/.well-known/did.json') {
    return send(res, 200, {
      '@context': ['https://www.w3.org/ns/did/v1'],
      id: SERVICE_DID,
      service: [{ id: '#bsky_fg', type: 'BskyFeedGenerator', serviceEndpoint: `https://${HOSTNAME}` }],
    })
  }
  if (url.pathname === '/xrpc/app.bsky.feed.describeFeedGenerator') {
    return send(res, 200, { did: SERVICE_DID, feeds: FEEDS.map((f) => ({ uri: `at://${PUBLISHER_DID}/app.bsky.feed.generator/${f}` })) })
  }
  if (url.pathname === '/xrpc/app.bsky.feed.getFeedSkeleton') {
    const started = performance.now()
    const rkey = (url.searchParams.get('feed') ?? '').split('/').pop()
    if (!FEEDS.includes(rkey)) return send(res, 400, { error: 'UnknownFeed', message: `No feed ${rkey}` })
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 30, 1), 100)
    const cursor = url.searchParams.get('cursor') ?? undefined
    const body = await skeleton(rkey, limit, cursor)
    send(res, 200, body)
    // The event: closed values only. The feed's name is one of a list, the rest are numbers.
    languid.capture({
      event: 'feed_served',
      properties: { feed: rkey, paged: !!cursor, items: body.feed.length, latency: Math.round(performance.now() - started) },
    })
    return
  }
  send(res, 404, { error: 'NotFound', message: `Nothing at ${url.pathname}` })
})

server.listen(PORT, () => {
  console.log(`Feed generator on http://localhost:${PORT} as ${SERVICE_DID}`)
  console.log(`Feeds: ${FEEDS.map((f) => `at://${PUBLISHER_DID}/app.bsky.feed.generator/${f}`).join(', ')}`)
  console.log(`Events go to ${env.host}. Try: node feed/simulate.mjs`)
})

// Send what's waiting before the process stops, or the last events are lost.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    server.close()
    await languid.shutdown()
    process.exit(0)
  })
}
