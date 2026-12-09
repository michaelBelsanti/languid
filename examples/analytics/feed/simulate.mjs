// Ask the local feed generator for pages of both feeds, the way a Bluesky app scrolling it would.
//
//   node feed/simulate.mjs [requests]

const base = `http://localhost:${process.env.PORT ?? 3000}`
const n = Number(process.argv[2] ?? 25)
const { feeds } = await (await fetch(`${base}/xrpc/app.bsky.feed.describeFeedGenerator`)).json()

let served = 0
for (let i = 0; i < n; i++) {
  // Most people look at the first page of picks; some scroll on, fewer open quiet.
  const feed = feeds[Math.random() < 0.7 ? 0 : 1].uri
  let cursor
  do {
    const q = new URLSearchParams({ feed, limit: '10', ...(cursor ? { cursor } : {}) })
    const page = await (await fetch(`${base}/xrpc/app.bsky.feed.getFeedSkeleton?${q}`)).json()
    served++
    cursor = page.cursor
  } while (cursor && Math.random() < 0.4)
}
console.log(`Asked for ${served} pages. The server sends feed_served events within 5 seconds.`)
