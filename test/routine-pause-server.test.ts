// Routines whose model's sign-in is gone are turned off after 3 failures in a row, with one Inbox card per agent and
// provider, and turned back on by a run that works or by signing in again (src/routine-pause.ts). Other errors don't
// count. Real Spaces PDS, faux inference. No production service or accounts are touched.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxProvider, fauxAssistantMessage, fauxText } from '@earendil-works/pi-ai'
import { waitFor } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('routines pause on a lost model sign-in, with one Inbox card, and resume', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-routine-pause-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { ensureOwner, createAgent, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { Analytics } = await import('../src/analytics/index.ts')
  const track = t.mock.method(Analytics.prototype, 'track')
  const { hostStore } = await import('../src/host-store.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const { hashToken } = await import('../src/hub.ts')
  const state = loadState()
  const suffix = crypto.randomBytes(3).toString('hex')
  await ensureOwner(state, `pause${suffix}.test`)
  const entry = await createAgent(state, `p${suffix}`)
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  // The owner's sign-in for the model: gone while `signedOut`, as when ChatGPT is disconnected.
  let signedOut = false
  const proxied = new Proxy(models, {
    get(target, prop) {
      if (prop === 'getAuth') return async (...args: Parameters<typeof models.getAuth>) => (signedOut ? undefined : target.getAuth(...args))
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const ownerWeb = `lgs_${crypto.randomBytes(32).toString('base64url')}`
  const withWeb = loadState()
  withWeb.sessions = { ...(withWeb.sessions ?? {}), [hashToken(ownerWeb)]: { did: state.owner!.did, handle: state.owner!.handle, kind: 'web', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() } }
  saveState(withWeb)
  const token = crypto.randomBytes(16).toString('hex')
  const logs: string[] = []
  // Web sign-in (for the Inbox) needs the service's own address up front: one port for every restart.
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port
      s.close(() => resolve(p))
    })
  })
  const url = `http://127.0.0.1:${port}`
  const oauth = { metadata: () => ({ client_id: 'fake' }), authorize: async () => new URL('https://pds.invalid/'), callback: async () => { throw new Error('not used') }, act: async () => { throw new Error('not used') }, forget: async () => undefined }
  const options = { host: '127.0.0.1', port, url, token, oauth, models: async () => proxied, wakeups: false as const, wakeupBackoffMs: 0, log: (s: string) => logs.push(s) } as unknown as Parameters<typeof createService>[0]
  let svc = createService(options)
  const client = new LanguidClient(url, token, entry.name)
  const listen = async () => void (await svc.listen())
  await listen()
  t.after(async () => {
    await svc.close()
    await Promise.all([entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did].map((did) => deleteAccount(pds, did).catch(() => undefined)))
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  await client.setModel(faux.provider.id, faux.getModel().id)
  const provider = faux.provider.id
  const every = { type: 'schedule' as const, startsAt: new Date(Date.now() - 60_000).toISOString(), intervalSeconds: 3600 }
  const r1 = (await client.createMachine({ name: 'Morning notes', goal: 'Write the morning notes.', trigger: every })).machine
  const r2 = (await client.createMachine({ name: 'Evening notes', goal: 'Write the evening notes.', trigger: every })).machine
  const enabled = async (rkey: string) => (await client.listMachines()).machines.find((m) => m.rkey === rkey)?.value.enabled
  const pauses = () => hostStore()?.getKv<import('../src/routine-pause.ts').RoutinePauses>('routinePauses', entry.name) ?? loadState().routinePauses?.[entry.name]
  const cards = async () => {
    const res = await fetch(`${url}/inbox`, { headers: { cookie: `languid_session=${ownerWeb}` }, redirect: 'manual' })
    const html = await res.text()
    assert.equal(res.status, 200, html.slice(0, 300))
    return (html.match(/routines are paused/g) ?? []).length
  }
  // A sweep on a fresh service: a failure holds the agent's wakeups back for a minute and more, and a restart doesn't.
  const round = () => svc.tickWakeups()
  let calls = 0
  const failWith = (message: string) => faux.setResponses(Array.from({ length: 10 }, () => () => { calls++; throw new Error(message) }))

  // Other errors don't count, nor a 402 on a model the owner doesn't pay for with their own key (Languid's hosted credit).
  failWith('400 bad request')
  await svc.tickWakeups()
  await round()
  await round()
  assert.equal(calls, 3, logs.join('\n'))
  assert.equal(pauses(), undefined, 'an error that is not the sign-in is not counted')
  calls = 0
  failWith('402 {"error":{"message":"Insufficient credits","code":402}}')
  for (let i = 0; i < 3; i++) await round()
  assert.ok(calls >= 3, logs.join('\n'))
  assert.equal(pauses(), undefined, "a 402 on a model that isn't the owner's own key is not counted")
  // The warnings are coalesced, but all six attempts must reach the anonymous report.
  const failures = track.mock.calls.filter(({ arguments: [event] }) => event === 'run.finished').map(({ arguments: [, , props] }) => props?.failure)
  assert.deepEqual(failures, ['unclassified', 'unclassified', 'unclassified', 'platform', 'platform', 'platform'])
  assert.equal(await enabled(r1.rkey), true)

  // The model refuses the sign-in three times in a row: that routine is turned off, with one card.
  calls = 0
  failWith('401 Unauthorized')
  await round()
  await round()
  const counted = Object.values(pauses()?.failures ?? {})
  assert.deepEqual(counted, [2], JSON.stringify(pauses()))
  assert.equal(await cards(), 0)
  await svc.close()
  svc = createService(options)
  await listen()
  await round()
  assert.equal(calls, 3)
  const first = Object.keys(pauses()?.paused ?? {})
  assert.equal(first.length, 1, JSON.stringify(pauses()))
  assert.equal(pauses()?.paused?.[first[0]].provider, provider)
  assert.equal(await enabled(first[0]), false)
  assert.equal(await cards(), 1)
  const other = first[0] === r1.rkey ? r2.rkey : r1.rkey

  // Then the sign-in is gone (no credentials): the other routine fails before running, and is turned off too, under the same card.
  calls = 0
  signedOut = true
  for (let i = 0; i < 3; i++) await round()
  const noCredentials = () => logs.filter((l) => /remains pending: no credentials for/.test(l)).length
  assert.equal(noCredentials(), 3, logs.join('\n'))
  assert.equal(calls, 0)
  assert.equal(await enabled(other), false)
  assert.deepEqual(Object.keys(pauses()?.paused ?? {}).sort(), [r1.rkey, r2.rkey].sort())
  assert.equal(await cards(), 1, 'one card for the agent and provider, however many routines')
  // A fourth wakeup doesn't run, and logs nothing.
  await round()
  await round()
  assert.equal(noCredentials(), 3)
  assert.equal(calls, 0)

  // The owner turns one back on: that one is no longer paused; the card stays for the other.
  await client.updateMachine(first[0], { enabled: true })
  assert.deepEqual(Object.keys(pauses()?.paused ?? {}), [other])
  assert.equal(await cards(), 1)
  await client.updateMachine(first[0], { enabled: false })

  // A run on that model works (a chat, signed in again): the paused routine goes on, and the card goes.
  signedOut = false
  faux.setResponses(Array.from({ length: 10 }, () => fauxAssistantMessage([fauxText('Done.')])))
  await client.runToCompletion('hello')
  await waitFor(() => !(pauses()), { label: '!(pauses())', timeoutMs: 30_000 })
  assert.equal(pauses(), undefined, JSON.stringify(pauses()))
  assert.equal(await enabled(other), true)
  assert.equal(await enabled(first[0]), false, 'a routine its owner turned off stays off')
  assert.equal(await cards(), 0)

  // Signing in again (the sign-in changes) turns paused routines back on at the next sweep.
  signedOut = true
  for (let i = 0; i < 3; i++) await round()
  assert.deepEqual(Object.keys(pauses()?.paused ?? {}), [other], JSON.stringify(pauses()))
  assert.equal(pauses()?.paused?.[other].auth, undefined, 'no sign-in when it was paused')
  assert.equal(await cards(), 1)
  signedOut = false
  await svc.close()
  svc = createService(options)
  await listen()
  await round()
  assert.equal(pauses(), undefined, logs.join('\n'))
  assert.equal(await enabled(other), true)
  assert.equal(await cards(), 0)

  // The owner's own key ran out of credit (as routineRunFailed records it): its card has Resume, which turns the routine back on.
  await client.updateMachine(other, { enabled: false })
  hostStore()!.setKv('routinePauses', entry.name, { paused: { [other]: { provider, at: new Date().toISOString(), reason: 'credit' } } })
  const page = await (await fetch(`${url}/inbox`, { headers: { cookie: `languid_session=${ownerWeb}` } })).text()
  assert.match(page, /key has no credit/)
  assert.match(page, /value="resume-routines"/)
  const resume = (agent: string) =>
    fetch(`${url}/inbox`, { method: 'POST', headers: { cookie: `languid_session=${ownerWeb}`, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ action: 'resume-routines', agent, provider }), redirect: 'manual' })
  const res = await resume(entry.name)
  assert.equal(res.status, 303, await res.text())
  assert.match(res.headers.get('location') ?? '', /done=Resumed/)
  assert.equal(pauses(), undefined, JSON.stringify(pauses()))
  assert.equal(await enabled(other), true)
  const again = await resume(entry.name)
  assert.match(again.headers.get('location') ?? '', /error=/, 'nothing left to resume')
})
