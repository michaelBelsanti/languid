// Each docs page has a link card at /docs/<slug>.png, and the page's head points to it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DOC_PAGES, docCard, docCardAt, docsPage } from '../src/docs.ts'

const ORIGIN = 'https://languid.test'

test('card paths find their page, and nothing else', () => {
  assert.equal(docCardAt('/docs/routines.png')?.slug, 'routines')
  assert.equal(docCardAt('/docs/index.png')?.slug, '')
  assert.equal(docCardAt('/docs/nope.png'), undefined)
  assert.equal(docCardAt('/docs/routines'), undefined)
  assert.equal(docCardAt('/docs/../wakeups.png'), undefined)
  // The old page's card is gone with the page: /docs/machines.png redirects (docRedirect).
  assert.equal(docCardAt('/docs/machines.png'), undefined)
})

test('a card is a 1200×630 PNG, drawn once', async () => {
  const doc = DOC_PAGES.find((p) => p.slug === 'api')!
  const png = await docCard(doc, ORIGIN)
  assert.deepEqual([...png.subarray(1, 4)].map((c) => String.fromCharCode(c)).join(''), 'PNG')
  assert.equal(png.readUInt32BE(16), 1200)
  assert.equal(png.readUInt32BE(20), 630)
  assert.equal(await docCard(doc, ORIGIN), png)
  // resvg's musl check reads process.report; without the network section it doesn't block the loop on the host.
  assert.equal((process.report as { excludeNetwork?: boolean }).excludeNetwork, true)
})

test("a docs page shares its own title, line and card", () => {
  const doc = DOC_PAGES.find((p) => p.slug === 'routines')!
  const body = docsPage(doc, ORIGIN).body
  assert.match(body, /<meta property="og:title" content="Routines · Languid docs">/)
  assert.match(body, new RegExp(`<meta property="og:image" content="${ORIGIN}/docs/routines\\.png\\?v=dark">`))
  assert.match(body, /<meta name="twitter:card" content="summary_large_image">/)
  assert.ok(body.includes(`<meta name="description" content="${doc.description}">`))
  assert.equal(body.match(/property="og:title"/g)?.length, 1)
})
