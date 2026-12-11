// /forgot-password and /reset-password through the service, against the dev stack's PDS (a real
// account, a real admin password change). comail is a fake.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels } from '@earendil-works/pi-ai'
import { hashToken } from '../src/hub.ts'
import { finishEmailVerification, startEmailVerification } from '../src/notify.ts'
import { handleDomain } from '../src/manager.ts'
import { loadState, saveState, type State } from '../src/state.ts'

const PDS = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'

function adminPassword() {
  if (process.env.LANGUID_PDS_ADMIN_PASSWORD) return process.env.LANGUID_PDS_ADMIN_PASSWORD
  return /^PDS_ADMIN_PASSWORD=(\S+)$/m.exec(fs.readFileSync(new URL('../.dev/pds.env', import.meta.url), 'utf8'))![1]
}

async function xrpcPost(nsid: string, body: unknown, auth?: string) {
  const res = await fetch(`${PDS}/xrpc/${nsid}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json().catch(() => ({})) }
}

test('forgot password → email → reset at the PDS, with no way to tell accounts apart', async (t) => {
  const saved = { home: process.env.LANGUID_HOME, key: process.env.COMAIL_API_KEY, did: process.env.COMAIL_DID }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-reset-'))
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

  // A real owner account on the dev PDS.
  const admin = 'Basic ' + Buffer.from('admin:' + adminPassword()).toString('base64')
  const invite = await xrpcPost('com.atproto.server.createInviteCode', { useCount: 1 }, admin)
  const domain = await handleDomain(PDS)
  const handle = `rst${crypto.randomBytes(4).toString('hex')}${domain}`
  const made = await xrpcPost('com.atproto.server.createAccount', { handle, email: `${handle}@languid.invalid`, password: 'old-password-1', inviteCode: invite.body.code })
  assert.equal(made.status, 200, JSON.stringify(made.body))
  const did: string = made.body.did

  const tok = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const other = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const later = new Date(Date.now() + 3600_000).toISOString()
  const state = {
    pds: PDS,
    owners: {
      [did]: { handle, createdAt: '' },
      'did:plc:elsewhere': { handle: 'elsewhere.example.com', createdAt: '' },
    },
    agents: {},
    runners: {},
    sessions: {
      [hashToken(tok)]: { did, handle, kind: 'web', createdAt: '', expiresAt: later },
      [hashToken(other)]: { did: 'did:plc:elsewhere', handle: 'elsewhere.example.com', kind: 'web', createdAt: '', expiresAt: later },
    },
  } as unknown as State
  assert.equal(finishEmailVerification(state, did, startEmailVerification(state, did, 'owner@mail.test')), undefined)
  assert.equal(finishEmailVerification(state, 'did:plc:elsewhere', startEmailVerification(state, 'did:plc:elsewhere', 'else@mail.test')), undefined)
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
  const post = (p: string, form: Record<string, string>, origin = url) =>
    fetch(`${url}${p}`, { method: 'POST', redirect: 'manual', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) })
  const settle = () => new Promise((r) => setTimeout(r, 1500))

  // The landing links to it.
  assert.match(await (await fetch(`${url}/`)).text(), /<a href="\/forgot-password">Forgot password\?<\/a>/)
  const form = await fetch(`${url}/forgot-password`)
  assert.equal(form.status, 200)
  assert.match(await form.text(), /Handle or email/)

  // Unknown, outside this PDS, and a real account: the same page, word for word.
  const pages: string[] = []
  for (const account of ['nobody-here', 'elsewhere.example.com', 'else@mail.test', handle]) {
    const r = await post('/forgot-password', { account })
    assert.equal(r.status, 200)
    pages.push(await r.text())
  }
  assert.ok(pages.every((p) => p === pages[0]))
  assert.match(pages[0], /If that account has a confirmed email, Languid sent it a link/)
  await settle()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].to, 'owner@mail.test')
  assert.equal(sent[0].category, 'password-reset')
  const link = new RegExp(`${url.replace(/[.]/g, '\\.')}/reset-password\\?t=([A-Za-z0-9_-]{43})`).exec(sent[0].text)
  assert.ok(link, sent[0].text)
  const token = link[1]
  assert.ok(!fs.readFileSync(path.join(dir, 'state.json'), 'utf8').includes(token))

  // Opening the link shows the form and uses nothing up; a cross-site POST does nothing.
  const opened = await fetch(`${url}/reset-password?t=${token}`)
  assert.equal(opened.status, 200)
  assert.equal(opened.headers.get('cache-control'), 'no-store')
  assert.match(await opened.text(), /Choose a new password/)
  assert.equal((await post('/reset-password', { t: token, password: 'new-password-1', confirm: 'new-password-1' }, 'https://evil.test')).status, 403)
  assert.match(await (await post('/reset-password', { t: token, password: 'new-password-1', confirm: 'new-password-2' })).text(), /don&#39;t match|don't match/)
  assert.equal((await fetch(`${url}/reset-password?t=${'A'.repeat(43)}`)).status, 400)

  // The reset: the PDS takes the new password, this owner's browsers are signed out, nobody else's.
  const done = await post('/reset-password', { t: token, password: 'new-password-1', confirm: 'new-password-1' })
  assert.equal(done.status, 303)
  assert.equal(done.headers.get('location'), '/?reset=done')
  assert.equal((await xrpcPost('com.atproto.server.createSession', { identifier: handle, password: 'old-password-1' })).status, 401)
  assert.equal((await xrpcPost('com.atproto.server.createSession', { identifier: handle, password: 'new-password-1' })).status, 200)
  const after = loadState()
  assert.equal(after.sessions?.[hashToken(tok)], undefined)
  assert.ok(after.sessions?.[hashToken(other)])
  const { resetEntryFor } = await import('../src/password-reset.ts')
  assert.equal(resetEntryFor(after, did), undefined)
  assert.equal(after.passwordResets?.[did], undefined)
  assert.match(await (await fetch(`${url}/?reset=done`)).text(), /Password changed\. Sign in with your new password\./)
  await settle()
  assert.equal(sent.at(-1)!.category, 'password-changed')
  assert.equal(sent.at(-1)!.to, 'owner@mail.test')

  // Once only.
  assert.equal((await post('/reset-password', { t: token, password: 'new-password-3', confirm: 'new-password-3' })).status, 400)
  assert.equal((await xrpcPost('com.atproto.server.createSession', { identifier: handle, password: 'new-password-1' })).status, 200)
})
