import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { test } from 'node:test'
import { STYLE_PATH, styleResponse } from '../src/static-css.ts'
import { landingPage, notFoundPage, page, simplePage, STYLE_CSS, STYLE_HREF, styleHref } from '../src/web.ts'

test('the shared stylesheet lives at an address made from its contents', () => {
  assert.equal(STYLE_HREF, styleHref(STYLE_CSS))
  assert.match(STYLE_HREF, STYLE_PATH)
  // Change the CSS and the address changes, so a browser never keeps an old sheet for it.
  assert.notEqual(styleHref(STYLE_CSS + 'a{color:red}'), STYLE_HREF)
  assert.equal(styleHref(STYLE_CSS), STYLE_HREF)
  assert.ok(STYLE_CSS.length > 50_000)
})

test('pages link the stylesheet in the head instead of inlining it, and their own CSS stays inline after it', () => {
  const link = `<link rel="stylesheet" href="${STYLE_HREF}">`
  const pages = {
    app: page(200, 'Home · Languid', '<h1>Hi</h1>', { app: true }),
    plain: page(200, 'Docs', '<p>x</p>', { style: '.mine{color:red}' }),
    simple: simplePage(400, 'Sign-in failed', '<p>no</p>'),
    notFound: notFoundPage('/nope'),
    landing: landingPage({ origin: 'https://languid.test' }),
  }
  const marker = STYLE_CSS.slice(0, 200)
  for (const [name, p] of Object.entries(pages)) {
    assert.equal(p.body.split(link).length, 2, `${name} links the sheet once`)
    assert.ok(p.body.indexOf(link) < p.body.indexOf('<body') || !p.body.includes('<body'), `${name}: in the head`)
    assert.ok(!p.body.includes(marker), `${name} doesn't inline the shared CSS`)
    assert.match(String(p.headers['content-security-policy']), /style-src 'self' 'unsafe-inline'/, name)
  }
  // A page's own CSS comes after the shared sheet, as when they were one.
  assert.ok(pages.plain.body.indexOf('<style>.mine{color:red}</style>') > pages.plain.body.indexOf(link))
  assert.ok(pages.plain.body.length < 20_000)
})

test('the stylesheet is served compressed, cached for good at its own address only', async () => {
  const br = await styleResponse(STYLE_HREF, 'gzip, deflate, br')
  assert.equal(br.headers['content-encoding'], 'br')
  assert.equal(br.headers['cache-control'], 'public, max-age=31536000, immutable')
  assert.equal(br.headers['content-type'], 'text/css; charset=utf-8')
  assert.equal(br.headers.vary, 'accept-encoding')
  assert.equal(zlib.brotliDecompressSync(br.body).toString(), STYLE_CSS)
  assert.ok(br.body.length < STYLE_CSS.length / 4)
  const gz = await styleResponse(STYLE_HREF, 'gzip')
  assert.equal(gz.headers['content-encoding'], 'gzip')
  assert.equal(zlib.gunzipSync(gz.body).toString(), STYLE_CSS)
  const raw = await styleResponse(STYLE_HREF, undefined)
  assert.equal(raw.headers['content-encoding'], undefined)
  assert.equal(raw.body.toString(), STYLE_CSS)
  assert.equal(raw.headers['content-length'], raw.body.length)
  // An open page from before a deploy still gets styled, but that answer isn't kept under its old address.
  const old = await styleResponse('/static/app.0123456789.css', 'br')
  assert.equal(old.headers['cache-control'], 'no-cache')
  assert.ok(!STYLE_PATH.test('/static/app.0123456789.css/x') && !STYLE_PATH.test('/static/app.zz.css'))
})
