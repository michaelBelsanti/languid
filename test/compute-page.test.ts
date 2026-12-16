// Settings → Compute (/settings/compute): the Languid sandbox row, and the owner's own Modal and Fly.io tokens,
// stored sealed like model keys and shown only by their last four characters.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import type http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { checkFlyToken, flyAuthorization, flyKeys, modalKeys, type ComputeKeys } from '../src/compute-keys.ts'
import { computePage, sandboxPage, tokenPage, type SandboxView } from '../src/compute-page.ts'
import { computeRoutes } from '../src/routes/compute.ts'
import type { PageCtx } from '../src/routes/ctx.ts'
import type { Page } from '../src/web.ts'

const MODAL_ID = 'ak-abcdefghijkl0123456789'
const MODAL_SECRET = 'as-zyxwvutsrqpo9876543210'
const FLY = 'FlyV1 fm2_lJPECAAAAAAAAbcdefghijklmnop0123456789+abc/def==,fm2_qrstuvwxyz0123456789wxyz'

const sandbox = (o: Partial<SandboxView> = {}): SandboxView => ({ offered: true, forSale: true, usd: 10, hours: 100, ...o })

/** Sealing on, and a fresh directory for tokens, for one test. */
function setup(t: { after: (fn: () => void) => void }) {
  const before = process.env.LANGUID_SECRET_KEY
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 7).toString('base64')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-compute-'))
  t.after(() => {
    if (before === undefined) delete process.env.LANGUID_SECRET_KEY
    else process.env.LANGUID_SECRET_KEY = before
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const keys: ComputeKeys = {
    modal: modalKeys({ dir: (did) => path.join(dir, did), check: async (k) => (k.endsWith('nope') ? 'invalid' : 'ok') }),
    fly: flyKeys({ dir: (did) => path.join(dir, did), check: async () => 'ok' }),
  }
  return { dir, keys }
}

test('the page has a row per provider: the sandbox plan, then Connect or Connected with the last four only', () => {
  const html = computePage({ sandbox: sandbox(), modal: { status: 'disconnected' }, fly: { status: 'connected', hint: 'wxyz' } })
  assert.match(html, /<h1>Compute<\/h1>/)
  assert.match(html, /Languid sandbox/)
  assert.match(html, /\$10 a month/)
  assert.match(html, /href="\/settings\/compute\/languid"/)
  assert.match(html, /id="modal">.*Modal.*href="\/settings\/compute\/modal">Connect</s)
  assert.match(html, /Connected · …wxyz/)
  assert.doesNotMatch(html, /fm2_/)
  // An owner with a sandbox sees Active; a service without sandboxes has no sandbox row.
  assert.match(computePage({ sandbox: sandbox({ live: { id: 'sub_1', status: 'active' } }), modal: { status: 'disconnected' }, fly: { status: 'disconnected' } }), /Active/)
  assert.doesNotMatch(computePage({ sandbox: sandbox({ offered: false }), modal: { status: 'disconnected' }, fly: { status: 'disconnected' } }), /Languid sandbox/)
})

test('a token page has the fields, Save and Cancel, and Remove once a token is saved', () => {
  const empty = tokenPage('modal', { status: 'disconnected' })
  assert.match(empty, /name="tokenId"/)
  assert.match(empty, /name="tokenSecret" type="password"|type="password" name="tokenSecret"/)
  assert.match(empty, />Save</)
  assert.doesNotMatch(empty, /Remove token/)
  const saved = tokenPage('fly', { status: 'connected', hint: 'wxyz' })
  assert.match(saved, /…wxyz/)
  assert.match(saved, /value="remove"/)
  assert.match(saved, /https:\/\/fly\.io\/user\/personal_access_tokens/)
})

test('the sandbox page shows hours and volume to an owner with one, else what it includes and Billing', () => {
  const on = sandboxPage(sandbox({ live: { id: 'sub_1', status: 'active' }, used: 12.5, state: 'asleep', volumeBytes: 2.5e9 }))
  assert.match(on, /languid-cloud/)
  assert.match(on, /12\.5 of 100 hours/)
  assert.match(on, /2\.5 GB used/)
  assert.match(on, /href="\/billing"/)
  const off = sandboxPage(sandbox())
  assert.match(off, /Subscribe on Billing/)
  assert.doesNotMatch(sandboxPage(sandbox({ forSale: false })), /Subscribe on Billing/)
})

test('tokens are sealed on disk, shown by their last four, and removed', async (t) => {
  const { dir, keys } = setup(t)
  await keys.modal.save('alice', `${MODAL_ID}:${MODAL_SECRET}`)
  const disk = fs.readFileSync(path.join(dir, 'alice', 'modal.json'), 'utf8')
  assert.ok(!disk.includes(MODAL_SECRET) && !disk.includes(MODAL_ID))
  assert.deepEqual({ ...keys.modal.status('alice'), addedAt: '' }, { status: 'connected', hint: '3210', addedAt: '' })
  assert.equal(keys.modal.openKey('alice'), `${MODAL_ID}:${MODAL_SECRET}`)
  await assert.rejects(keys.modal.save('alice', `${MODAL_ID}:as-zyxwvutsrqponope`), /didn’t accept/)
  await keys.modal.remove('alice')
  assert.equal(keys.modal.status('alice').status, 'disconnected')
  assert.ok(!fs.existsSync(path.join(dir, 'alice', 'modal.json')))
})

test('Fly.io answers: only a 401 means a wrong token; macaroons go in their own scheme', async () => {
  const answer = (status: number) => (async () => new Response('{}', { status })) as unknown as typeof fetch
  assert.equal(await checkFlyToken(FLY, answer(200)), 'ok')
  assert.equal(await checkFlyToken(FLY, answer(403)), 'ok')
  assert.equal(await checkFlyToken(FLY, answer(401)), 'invalid')
  assert.equal(await checkFlyToken(FLY, answer(503)), 'unreachable')
  assert.equal(flyAuthorization(FLY), FLY)
  assert.equal(flyAuthorization('fm2_abc'), 'FlyV1 fm2_abc')
  assert.equal(flyAuthorization('fo1_abc'), 'Bearer fo1_abc')
})

/** Just enough of PageCtx for computeRoutes, signed in as alice. */
function fakeCtx() {
  const pages: Page[] = []
  const redirects: string[] = []
  const logs: string[] = []
  const ctx = {
    reads: { view: () => ({ agents: {}, runners: {}, billing: {} }) },
    log: (line: string) => logs.push(line),
    logins: { sameOrigin: (o?: string) => o === 'https://languid.test' },
    maxBody: { register: 64 * 1024 },
    signedInPage: () => ({ did: 'alice', handle: 'alice.test' }),
    limit: () => 0,
    tooMany: () => assert.fail('rate limited'),
    readText: async (req: http.IncomingMessage) => {
      let s = ''
      for await (const c of req) s += c
      return s
    },
    writePage: (_req: unknown, _res: unknown, p: Page) => pages.push(p),
    seeOther: (_res: unknown, to: string) => redirects.push(to),
    seeOtherWithNotice: (_res: unknown, _did: string, to: string, n: { text: string }) => redirects.push(`${to}?done=${n.text}`),
    takeNotice: () => undefined,
  } as unknown as PageCtx
  return { ctx, pages, redirects, logs }
}

const request = (method: string, body = '', origin = 'https://languid.test') =>
  Object.assign(Readable.from(body ? [body] : []), { method, headers: { origin, 'content-type': 'application/x-www-form-urlencoded' } }) as unknown as http.IncomingMessage

test('the routes save a token, list it by its last four, and remove it; nothing logs the token', async (t) => {
  const { keys } = setup(t)
  const { ctx, pages, redirects, logs } = fakeCtx()
  const [route] = computeRoutes(ctx, { keys, sandboxes: undefined, sandboxStarting: new Map(), sandboxHours: () => 0, runnerKey: () => undefined, hub: { online: () => false } })
  const res = {} as http.ServerResponse
  const go = (method: string, at: string, body = '', origin?: string) => {
    const url = new URL(`https://languid.test${at}`)
    assert.ok(route.match(url, request(method)))
    return route.handle(url, request(method, body, origin), res, '127.0.0.1')
  }

  // A form from elsewhere changes nothing.
  await go('POST', '/settings/compute/fly', new URLSearchParams({ action: 'save', token: FLY }).toString(), 'https://evil.test')
  assert.equal(pages.at(-1)?.status, 403)
  assert.equal(keys.fly.status('alice').status, 'disconnected')

  // A malformed token stays on its page with an error.
  await go('POST', '/settings/compute/fly', new URLSearchParams({ action: 'save', token: 'hello' }).toString())
  assert.equal(pages.at(-1)?.status, 400)
  assert.match(pages.at(-1)!.body, /doesn’t look like a Fly\.io token/)

  await go('POST', '/settings/compute/fly', new URLSearchParams({ action: 'save', token: FLY }).toString())
  assert.equal(redirects.at(-1), '/settings/compute?done=Saved your Fly.io token.')
  await go('POST', '/settings/compute/modal', new URLSearchParams({ action: 'save', tokenId: MODAL_ID, tokenSecret: MODAL_SECRET }).toString())
  assert.equal(redirects.at(-1), '/settings/compute?done=Saved your Modal token.')

  await go('GET', '/settings/compute')
  const list = pages.at(-1)!
  assert.equal(list.status, 200)
  assert.match(list.body, /Connected · …wxyz/)
  assert.match(list.body, /Connected · …3210/)
  // No sandboxes on this service: no sandbox row.
  assert.doesNotMatch(list.body, /Languid sandbox/)
  for (const secret of [FLY, FLY.slice(6, 30), MODAL_SECRET, MODAL_ID]) assert.ok(!list.body.includes(secret))

  await go('GET', '/settings/compute/modal')
  assert.match(pages.at(-1)!.body, /…3210/)
  assert.ok(!pages.at(-1)!.body.includes(MODAL_SECRET))

  await go('POST', '/settings/compute/modal', 'action=remove')
  assert.equal(redirects.at(-1), '/settings/compute?done=Removed your Modal token.')
  assert.equal(keys.modal.status('alice').status, 'disconnected')

  await go('GET', '/settings/compute/nope')
  assert.equal(pages.at(-1)?.status, 404)

  for (const line of logs) for (const secret of [FLY.slice(6, 30), MODAL_SECRET]) assert.ok(!line.includes(secret), line)
})
