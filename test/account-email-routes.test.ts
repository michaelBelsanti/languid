// Account email through the service: /admin/email's alpha notice (test to the admin only, then one send
// per account), an invite emailed from /admin, and sign-up's confirm link. comail is a fake; no dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels } from '@earendil-works/pi-ai'
import { hashToken } from '../src/hub.ts'
import { finishEmailVerification, startEmailLink, startEmailVerification } from '../src/notify.ts'
import { loadState, saveState, type State } from '../src/state.ts'

test('/admin/email, invite emails and the confirm link', async (t) => {
  const saved = { home: process.env.LANGUID_HOME, key: process.env.COMAIL_API_KEY, did: process.env.COMAIL_DID }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-mail-'))
  process.env.LANGUID_HOME = dir
  process.env.COMAIL_API_KEY = 'test-key'
  process.env.COMAIL_DID = 'did:plc:brand'
  t.after(() => {
    for (const [k, v] of [['LANGUID_HOME', saved.home], ['COMAIL_API_KEY', saved.key], ['COMAIL_DID', saved.did]] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const owner = 'did:plc:owner'
  const tok = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const state = {
    pds: 'http://127.0.0.1:9',
    owner: { did: owner, handle: 'owner.test' },
    owners: {
      'did:plc:a': { handle: 'a.test', createdAt: '' },
      'did:plc:b': { handle: 'b.test', createdAt: '' },
      'did:plc:new': { handle: 'new.test', createdAt: '' },
    },
    agents: {},
    runners: {},
    sessions: { [hashToken(tok)]: { did: owner, handle: 'owner.test', kind: 'web', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() } },
  } as unknown as State
  for (const [did, addr] of [[owner, 'admin@mail.test'], ['did:plc:a', 'a@mail.test']]) {
    const code = startEmailVerification(state, did, addr)
    assert.equal(finishEmailVerification(state, did, code), undefined)
  }
  const token = startEmailLink(state, 'did:plc:new', 'new@mail.test')
  saveState(state)

  const sent: { to: string; subject: string; text: string; category?: string }[] = []
  const notifyFetch = (async (_u: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)))
    return new Response(JSON.stringify({ accepted: ['x'] }), { status: 200 })
  }) as unknown as typeof fetch
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port
      s.close(() => resolve(p))
    })
  })
  const url = `http://127.0.0.1:${port}`
  const { createService } = await import('../src/server.ts')
  const service = createService({ host: '127.0.0.1', port, url, token: 'service', models: async () => createModels(), discord: false, telegram: false, wakeups: false, telemetry: false, limits: false, creditEmails: false, notifyFetch })
  await service.listen()
  t.after(() => service.close())
  const post = (p: string, form: Record<string, string>) =>
    fetch(`${url}${p}`, { method: 'POST', redirect: 'manual', headers: { cookie: `languid_session=${tok}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) })

  // The preview counts the admin and a (b has no address, new hasn't confirmed).
  const page = await (await fetch(`${url}/admin/email`, { headers: { cookie: `languid_session=${tok}` } })).text()
  assert.match(page, /2 people have an account email and haven&#39;t had it; 0 already had it|2 people have an account email and haven't had it; 0 already had it/)
  assert.match(page, /When Languid moves to the Spaces beta, accounts and data made during the alpha may be deleted\./)

  // A test goes to the admin only and records nothing.
  assert.match(await (await post('/admin/email', { action: 'alpha-test' })).text(), /Test sent to admin@mail\.test/)
  assert.deepEqual(sent.map((m) => m.to), ['admin@mail.test'])
  const { hostStore } = await import('../src/host-store.ts')
  assert.equal(hostStore()?.getKv<{ sent?: unknown }>('accountMail', 'self')?.sent, undefined)
  assert.equal(loadState().accountMail?.sent, undefined)

  // Sending needs the box ticked and the count on the page.
  assert.match(await (await post('/admin/email', { action: 'alpha-send', count: '2' })).text(), /Tick the box/)
  assert.match(await (await post('/admin/email', { action: 'alpha-send', count: '5', sure: '1' })).text(), /number of recipients changed/)
  assert.match(await (await post('/admin/email', { action: 'alpha-send', count: '2', sure: '1' })).text(), /Sent to 2 people/)
  assert.deepEqual(sent.slice(1).map((m) => m.to).sort(), ['a@mail.test', 'admin@mail.test'])
  assert.ok(sent.every((m) => m.category === 'alpha-notice'))
  // Once per account: nobody is left.
  assert.match(await (await fetch(`${url}/admin/email`, { headers: { cookie: `languid_session=${tok}` } })).text(), /0 people have an account email/)
  assert.equal(sent.length, 3)

  // An invite emailed from /admin carries its link.
  const inv = await (await post('/admin', { action: 'invite', usd: '5', email: 'friend@mail.test' })).text()
  assert.match(inv, /Emailed to friend@mail\.test/)
  const mail = sent.at(-1)!
  assert.equal(mail.to, 'friend@mail.test')
  assert.equal(mail.category, 'invite')
  assert.match(mail.text, new RegExp(`${url.replace(/[.]/g, '\\.')}/signup\\?code=[A-Za-z0-9_-]{24}`))
  // A bad address makes no invite and sends nothing.
  const before = sent.length
  assert.equal((await post('/admin', { action: 'invite', usd: '5', email: 'nope' })).status, 303)
  assert.equal(sent.length, before)

  // Sign-up's confirm link: opening it only shows a Confirm button (a mail scanner opening it confirms nothing).
  const opened = await fetch(`${url}/settings/email/confirm?t=${token}`)
  assert.equal(opened.status, 200)
  assert.match(await opened.text(), new RegExp(`<form method="post" action="/settings/email/confirm"><input type="hidden" name="t" value="${token}">`))
  assert.equal(loadState().notify?.['did:plc:new']?.email?.verifiedAt, undefined)
  const confirm = (origin: string) => fetch(`${url}/settings/email/confirm`, { method: 'POST', redirect: 'manual', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ t: token }) })
  assert.equal((await confirm('https://elsewhere.test')).status, 403)
  assert.equal(loadState().notify?.['did:plc:new']?.email?.verifiedAt, undefined)
  // The button confirms once, signed out, and leaves agents' email notifications off.
  const ok = await confirm(url)
  assert.equal(ok.status, 200)
  assert.match(await ok.text(), /Email confirmed/)
  const after = loadState().notify?.['did:plc:new']
  assert.ok(after?.email?.verifiedAt)
  assert.deepEqual(after?.off, ['email'])
  assert.equal((await confirm(url)).status, 400)
  assert.equal((await fetch(`${url}/settings/email/confirm?t=${token}`)).status, 400)
})
