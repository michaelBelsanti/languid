// A Web Tile's URI alone on a line of a reply runs as the tile, under the chat page's own CSP, from the files the service
// hands over (src/tiles.ts, chat.js runTile). Needs Chrome and the network (the frame is on load.webtil.es).
// Run with CHROME=/path/to/chromium node --test test/chat-tiles.test.ts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, type Browser, type Frame } from 'playwright-core'
import { openChat } from './chat-fixture.ts'
import { tileFilesOf } from '../src/tiles.ts'
import { scaled } from './wait.ts'

const skip = !process.env.CHROME
let browser: Browser
const launch = async () => (browser ??= await chromium.launch({ executablePath: process.env.CHROME, args: ['--unsafely-treat-insecure-origin-as-secure=http://chat.test'] }))
test.after(() => browser?.close())

const URI = 'at://did:plc:me/ing.dasl.masl/3mtiletest22'
const files = tileFilesOf([
  { path: 'index.html', data: '<!doctype html><meta charset="utf-8"><title>Counter</title><link rel="stylesheet" href="/style.css"><h1>Hello from a tile</h1><button id="b">Poke</button> <output id="n">0</output><script src="/app.js"></script>' },
  { path: 'style.css', data: ':root{color-scheme:light dark;font-family:system-ui}body{margin:12px}' },
  { path: 'app.js', data: "let n=0;document.getElementById('b').onclick=()=>{document.getElementById('n').textContent=String(++n)};fetch('https://example.com/').then(()=>{document.title='LEAK'},()=>{document.body.dataset.net='refused'})" },
])
const view = {
  uri: URI,
  cid: 'bafyreitest',
  name: 'Counter',
  description: 'Counts pokes.',
  sizing: { height: 200 },
  page: 'https://appmosphe.re/@did:plc:me/3mtiletest22',
  resources: Object.fromEntries(files.map((f) => [f.path, { contentType: f.contentType, data: f.bytes.toString('base64') }])),
}

const at = '2026-12-10T00:00:00Z'

test('a tile URI on its own line runs as the tile, cut off from the network', { skip, timeout: scaled(60_000) }, async () => {
  const fx = await openChat(await launch(), {
    width: 1280,
    height: 900,
    csp: true,
    tiles: { [URI]: view },
    items: [
      { role: 'user', text: 'Make me a counter', at },
      { role: 'assistant', text: `Here it is:\n\n${URI}\n\nAnd one that doesn't exist:\n\nat://did:plc:me/ing.dasl.masl/3mnothere222`, at, calls: [] },
    ],
  })
  const { page } = fx
  await page.waitForSelector('figure.tile-embed iframe', { timeout: 20_000 })
  assert.equal(await page.locator('figure.tile-embed').count(), 1)
  assert.equal(await page.locator('figure.tile-embed figcaption a').textContent(), 'Counter')
  assert.equal(await page.locator('figure.tile-embed figcaption a').getAttribute('href'), view.page)
  // The tile that can't be read stays as its URI.
  assert.ok((await page.locator('#log .msg.assistant p').allTextContents()).includes('at://did:plc:me/ing.dasl.masl/3mnothere222'))
  // The tile itself, two frames down on an origin of its own.
  let tile: Frame | undefined
  for (let i = 0; i < 100 && !tile; i++) {
    for (const f of page.frames()) if (await f.locator('#b').count().catch(() => 0)) tile = f
    if (!tile) await page.waitForTimeout(200)
  }
  assert.ok(tile, 'the tile ran')
  assert.notEqual(new URL(tile.url()).origin, new URL(page.url()).origin)
  await tile.click('#b')
  await tile.click('#b')
  assert.equal(await tile.locator('#n').textContent(), '2')
  await tile.waitForSelector('body[data-net="refused"]', { timeout: 10_000 })
  if (process.env.TILE_SHOT) await page.screenshot({ path: process.env.TILE_SHOT })
})
