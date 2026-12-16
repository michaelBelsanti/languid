// A form posted in place (forms.js): the server answers a redirect as 204 + x-languid-location, which fetch can read.

import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { answerRedirectsInPlace, INPLACE_HEADER, INPLACE_LOCATION } from '../src/inplace.ts'

test('a redirect answers in place only for a form posted in place', async () => {
  const server = http.createServer((req, res) => {
    answerRedirectsInPlace(req, res)
    if (req.url === '/explicit') {
      res.writeHead(303, { location: '/agents/a/evals?done=Saved#graders', 'cache-control': 'no-store' })
      return res.end()
    }
    if (req.url === '/implicit') {
      res.statusCode = 302
      res.setHeader('location', 'https://checkout.example/pay')
      return res.end()
    }
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<p>ok</p>')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const inplace = { method: 'POST', headers: { [INPLACE_HEADER]: '1' }, redirect: 'manual' } as const
    let r = await fetch(`${base}/explicit`, inplace)
    assert.equal(r.status, 204)
    assert.equal(r.headers.get(INPLACE_LOCATION), '/agents/a/evals?done=Saved#graders')
    assert.equal(r.headers.get('location'), null)
    assert.equal(r.headers.get('cache-control'), 'no-store')
    r = await fetch(`${base}/implicit`, inplace)
    assert.equal(r.status, 204)
    assert.equal(r.headers.get(INPLACE_LOCATION), 'https://checkout.example/pay')
    r = await fetch(`${base}/page`, inplace)
    assert.equal(r.status, 200)
    assert.equal(await r.text(), '<p>ok</p>')
    // A plain post, and a GET with the header, redirect as always.
    r = await fetch(`${base}/explicit`, { method: 'POST', redirect: 'manual' })
    assert.equal(r.status, 303)
    assert.equal(r.headers.get('location'), '/agents/a/evals?done=Saved#graders')
    r = await fetch(`${base}/explicit`, { headers: { [INPLACE_HEADER]: '1' }, redirect: 'manual' })
    assert.equal(r.status, 303)
  } finally {
    server.close()
  }
})
