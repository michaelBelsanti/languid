// Link Telegram is a plain link: GET /telegram/<key>/link mints a one-time code and redirects to
// t.me (a POST form's redirect off-site would be blocked by the page's form-action 'self').

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels } from '@earendil-works/pi-ai'
import { hashToken } from '../src/hub.ts'
import { saveState, type State } from '../src/state.ts'
import { telegramBotPage, telegramNewPage, telegramPage } from '../src/telegram/page.ts'

test('Link Telegram is a link that redirects to t.me with a fresh code, for the owner only', async (t) => {
  const oldHome = process.env.LANGUID_HOME
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-telegram-link-'))
  process.env.LANGUID_HOME = dir
  t.after(() => {
    if (oldHome === undefined) delete process.env.LANGUID_HOME
    else process.env.LANGUID_HOME = oldHome
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const alice = 'did:plc:alice'
  const bob = 'did:plc:bob'
  const token = () => `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const aliceToken = token(), bobToken = token()
  const session = (did: string) => ({ did, handle: `${did.slice(8)}.test`, kind: 'web' as const, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() })
  const agent = (name: string, owner: string) => ({ name, owner, space: 'unused', agent: { did: `did:plc:${name}`, handle: `${name}.test`, password: 'unused' } })
  const state = {
    pds: 'http://127.0.0.1:9', agents: { first: agent('first', alice) }, runners: {},
    sessions: { [hashToken(aliceToken)]: session(alice), [hashToken(bobToken)]: session(bob) },
    telegramBots: { '222222222': { key: '222222222', token: '222222222:' + 'b'.repeat(35), secret: 's'.repeat(48), owner: alice, agent: 'first', username: 'first_bot', name: 'First', botId: 222222222, addedAt: new Date().toISOString() } },
  } as unknown as State
  saveState(state)
  const port = await new Promise<number>((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port
      server.close(() => resolve(port))
    })
  })
  const url = `http://127.0.0.1:${port}`
  const { createService } = await import('../src/server.ts')
  const service = createService({ host: '127.0.0.1', port, url, token: 'service', models: async () => createModels(), discord: false, telegram: false } as any)
  await service.listen()
  t.after(() => service.close())
  const get = (p: string, auth = aliceToken) => fetch(`${url}${p}`, { redirect: 'manual', headers: { cookie: `languid_session=${auth}` } })

  const res = await get('/telegram/222222222/link')
  assert.equal(res.status, 303)
  const to = new URL(res.headers.get('location')!)
  assert.equal(to.origin + to.pathname, 'https://t.me/first_bot')
  assert.match(to.searchParams.get('start')!, /^[\w-]{16}$/)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
  const again = new URL((await get('/telegram/222222222/link')).headers.get('location')!)
  assert.notEqual(again.searchParams.get('start'), to.searchParams.get('start'), 'a fresh code each time')

  // Someone else's bot, a made-up one, signed out, and the wrong method.
  assert.equal((await get('/telegram/222222222/link', bobToken)).status, 404)
  assert.equal((await get('/telegram/333333333/link')).status, 404)
  assert.equal((await get('/telegram/222222222/link', '')).headers.get('location'), '/')
  assert.equal((await fetch(`${url}/telegram/222222222/link`, { method: 'POST', redirect: 'manual', headers: { cookie: `languid_session=${aliceToken}` } })).status, 405)
  // Languid's own bot isn't set up here: back to /telegram with the reason, not off-site.
  const shared = await get('/telegram/link?agent=first')
  assert.equal(shared.status, 303)
  assert.match(shared.headers.get('location')!, /^\/telegram\?error=/)

  // Add a bot is its own page; a bad form comes back to it with the reason.
  const list = await (await get('/settings/apps/telegram')).text()
  assert.match(list, /<a class="k-btn k-primary" href="\/telegram\/new">Add a bot<\/a>/)
  assert.doesNotMatch(list, /<summary>Set up/)
  const add = await get('/settings/apps/telegram/new?agent=first')
  assert.equal(add.status, 200)
  const addHtml = await add.text()
  assert.match(addHtml, /<form method="post" action="\/telegram\/new"/)
  assert.match(addHtml, /<input type="hidden" name="agent" value="first">/)
  const bad = await fetch(`${url}/telegram/new`, { method: 'POST', redirect: 'manual', headers: { cookie: `languid_session=${aliceToken}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: 'agent=nobody&token=x' })
  assert.equal(bad.status, 303)
  assert.match(bad.headers.get('location')!, /^\/telegram\/new/)
  assert.equal((await get('/settings/apps/telegram/new', '')).headers.get('location'), '/')
})

test('the pages link instead of posting, and only /telegram may send a form to t.me', () => {
  const bot = { key: '222222222', shared: false, username: 'first_bot', name: 'First', agent: 'first', linked: false, routes: 0, topics: true, groupsAnyone: false, approvals: true, addedAt: new Date().toISOString() }
  const page = telegramBotPage({ bot, agents: [{ name: 'first', handle: 'first.test' }], places: [], activity: [] })
  assert.match(String(page.body), /<a class="k-btn k-primary" href="\/telegram\/222222222\/link"/)
  assert.doesNotMatch(String(page.body), /name="action" value="link"/)
  assert.match(String(page.headers['content-security-policy']), /form-action 'self';/)
  const list = telegramPage({ rows: [], agents: [{ name: 'first', handle: 'first.test' }], shared: { username: 'LanguidBot' } })
  assert.match(String(list.body), /<form method="get" action="\/telegram\/link"/)
  assert.match(String(list.headers['content-security-policy']), /form-action 'self' https:\/\/t\.me;/)
  const add = telegramNewPage({ agents: [{ name: 'first', handle: 'first.test' }] })
  assert.match(String(add.body), /href="https:\/\/t\.me\/BotFather"/)
  assert.match(String(add.body), /<button class="k-primary">Add bot<\/button>/)
})
