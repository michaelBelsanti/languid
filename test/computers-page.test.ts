// The computers page: a signed-in browser sees its computers at /computers, assigns them to agents,
// gets a join code and removes one. A fake OAuth protocol signs the browser in; the agent, its records
// and a runner are real, on the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { waitFor } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('owners see, assign and remove their computers in the browser', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-computers-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { connect, register } = await import('../src/runner.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `cp${sfx}.test`)
  const entry = await createAgent(state, `p${sfx}`)
  const alice = { handle: state.owner!.handle, did: state.owner!.did }

  const handles = new Map<string, string>()
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string) => {
      handles.set(st, handle)
      return new URL(`https://pds.invalid/oauth/authorize?state=${st}`)
    },
    callback: async (params: URLSearchParams) => {
      const st = params.get('state') ?? ''
      if (handles.get(st) !== alice.handle) throw new Error('unknown state')
      return { did: alice.did, state: st }
    },
    act: async () => {
      throw new Error('not used')
    },
    forget: async () => {},
  }
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth })
  await svc.listen()
  const stopRunner = new AbortController()
  t.after(async () => {
    stopRunner.abort()
    await svc.close()
    for (const did of [entry.agent.did, state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const client = new LanguidClient(url, token, entry.name)
  const invite = await client.inviteComputer([entry.name], 5)
  const joined = await register(url, invite.code, 'box')
  void connect({ serviceUrl: url, token: joined.token, signal: stopRunner.signal, log: () => {} })
  await waitFor(async () => (await client.listComputers()).find((m) => m.name === 'box')?.online, { label: 'the computer box online', timeoutMs: 30_000 })

  const started = await fetch(`${url}/oauth/web/start`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
    body: new URLSearchParams({ handle: alice.handle }),
  })
  const st = new URL(started.headers.get('location')!).searchParams.get('state')!
  const flow = started.headers.get('set-cookie')!.split(';')[0]
  const back = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: flow } })
  const cookie = back.headers.getSetCookie().find((c) => c.startsWith('languid_session='))!.split(';')[0]

  const view = async () => (await fetch(`${url}/computers`, { headers: { cookie, accept: 'text/html' } })).text()
  const post = (body: Record<string, string | string[]>, origin = url) => {
    const form = new URLSearchParams()
    for (const [k, v] of Object.entries(body)) for (const x of [v].flat()) form.append(k, x)
    return fetch(`${url}/computers`, { method: 'POST', redirect: 'manual', headers: { cookie, origin, 'content-type': 'application/x-www-form-urlencoded' }, body: form })
  }
  const agentMachines = async () => (await client.describe()).computers

  // Signed out: back to the front page. The account page links here.
  assert.equal((await fetch(`${url}/computers`, { redirect: 'manual' })).status, 303)
  assert.match(await (await fetch(`${url}/`, { headers: { cookie: `${cookie}; languid_about_skip=1` } })).text(), /href="\/computers"/)

  // The computer, online, working for the agent: a row on the list, and its own page with the agents.
  let html = await view()
  assert.match(html, /<a class="k-row" href="\/computers\/box"><span class="k-av" aria-hidden="true"><svg[^>]*>.*?<\/svg><\/span><span class="k-main"><span class="k-title">box<\/span>/)
  assert.match(html, /<span class="k-tag on"><i aria-hidden="true"><\/i>Online<\/span>/)
  assert.doesNotMatch(html, /Offline/)
  const page = async () => (await fetch(`${url}/computers/box`, { headers: { cookie, accept: 'text/html' } })).text()
  // One switch, for the current agent: on, and pressing it sends the set without it (never a box per agent).
  assert.match(await page(), /role="switch" aria-checked="true" aria-label="[^"]+ works on box"/)
  assert.equal((await fetch(`${url}/computers/nope`, { headers: { cookie, accept: 'text/html' } })).status, 404)

  // Unticking takes it away from the agent; ticking gives it back.
  let r = await post({ action: 'assign', name: 'box' })
  assert.equal(r.status, 303)
  assert.match(r.headers.get('location')!, /done=/)
  assert.deepEqual(await agentMachines(), [])
  assert.match(await page(), new RegExp(`name="agent" value="${entry.name}"><button type="submit" class="k-sw" role="switch" aria-checked="false"`))
  r = await post({ action: 'assign', name: 'box', agent: entry.name, back: 'computer' })
  assert.equal(r.status, 303)
  assert.match(r.headers.get('location')!, /^\/computers\/box\?done=/, 'back to the computer page')
  assert.deepEqual(await agentMachines(), ['box'])

  // Only from this service's own page.
  assert.equal((await post({ action: 'remove', name: 'box' }, 'https://evil.example')).status, 403)
  assert.deepEqual(await agentMachines(), ['box'])

  // A join code, shown once.
  html = await (await post({ action: 'invite' })).text()
  const code = html.match(/computer join \S+ ([\w-]+)<\/code>/)?.[1]
  assert.ok(code, 'the page shows a join command')
  assert.ok(loadState().invites?.[crypto.createHash('sha256').update(code!).digest('hex')], 'the code is a live invite, kept by its hash')
  assert.ok(!loadState().invites?.[code!], 'the code itself is not stored')

  // An unknown computer can't be assigned.
  r = await post({ action: 'assign', name: 'nope', agent: entry.name })
  assert.match(r.headers.get('location')!, /error=/)

  // Removing forgets it everywhere.
  stopRunner.abort()
  r = await post({ action: 'remove', name: 'box' })
  assert.equal(r.status, 303)
  assert.deepEqual(await agentMachines(), [])
  assert.equal((await client.listComputers()).length, 0)
  assert.match(await view(), /No computers yet/)
})
