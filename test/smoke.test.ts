// src/smoke.ts: the checks after a deploy, against a fake and against the service itself.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels } from '@earendil-works/pi-ai'
import { smoke } from '../src/smoke.ts'
import { saveState, type State } from '../src/state.ts'

const PDS = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'

test('a 5xx, a wrong version or a missing stylesheet is a failure, named', async () => {
  const fake = (async (u: URL) => {
    const p = u.pathname
    if (p === '/xrpc/_health') return new Response(JSON.stringify({ ok: true, version: 'old' }))
    if (p === '/') return new Response('<html><link href="/static/app.123.css">')
    if (p === '/static/app.123.css') return new Response('nope', { status: 404 })
    if (p.startsWith('/xrpc/ai.languid.agent.run')) return new Response('boom', { status: 500 })
    return new Response('ok', { status: p.length > 500 ? 400 : 200 })
  }) as unknown as typeof fetch
  const failures = await smoke('http://x.test', { fetch: fake, version: 'new' })
  assert.deepEqual(failures, ['/xrpc/_health: runs old, not new', '/: /static/app.123.css: status 404', 'a 600-character clientMessageId: status 500'])
})

test('an unreachable service fails every check without throwing', async () => {
  const fake = (async () => {
    throw new Error('connect ECONNREFUSED')
  }) as unknown as typeof fetch
  const failures = await smoke('http://x.test', { fetch: fake })
  assert.ok(failures.length >= 5)
  assert.ok(failures.every((f) => f.includes('ECONNREFUSED')))
})

test('the service passes its own smoke check, signed out', async (t) => {
  const saved = process.env.LANGUID_HOME
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-smoke-'))
  process.env.LANGUID_HOME = dir
  t.after(() => {
    if (saved === undefined) delete process.env.LANGUID_HOME
    else process.env.LANGUID_HOME = saved
    fs.rmSync(dir, { recursive: true, force: true })
  })
  saveState({ pds: PDS, owners: {}, agents: {}, runners: {}, sessions: {} } as unknown as State)
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port
      s.close(() => resolve(p))
    })
  })
  const url = `http://127.0.0.1:${port}`
  const { createService } = await import('../src/server.ts')
  const service = createService({ host: '127.0.0.1', port, url, token: 'service', models: async () => createModels(), discord: false, telegram: false, wakeups: false, telemetry: false, limits: false, creditEmails: false })
  await service.listen()
  t.after(() => service.close())
  assert.deepEqual(await smoke(url), [])
  const health = await (await fetch(`${url}/xrpc/_health`)).json()
  assert.equal(health.ok, true)
  assert.equal(typeof health.version, 'string')
})
