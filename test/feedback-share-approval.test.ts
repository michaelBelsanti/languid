// feedback_share in a web chat asks the owner, whatever the chat's mode (2026-12-03: in "allow all" it was
// refused with "this run cannot prompt for approval", so the owner couldn't say yes), and their yes shares
// the error-reports space with the maintainer. Also: a call the model wrote as its reply's text (Inkling)
// runs as that call. The agent, its records and the service are real, on the dev stack. The model is scripted.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

type RunEvent = { type: string; id?: string; tool?: string; text?: string; output?: string; isError?: boolean }
type RunState = { status: string; events: RunEvent[] }
type Started = { run: string; thread: string }

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('feedback_share in an allow-all chat asks the owner, and their yes shares', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-share-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAccount, createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { LanguidClient } = await import('../src/client.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `sh${sfx}.test`)
  const entry = await createAgent(state, `s${sfx}`)
  const alice = { handle: state.owner!.handle, did: state.owner!.did }
  // This test's own ops account, which the maintainer reads as.
  const opsAccount = await createAccount(state.pds, `sops${sfx}.test`)
  const before = process.env.LANGUID_TELEMETRY_RECIPIENT
  process.env.LANGUID_TELEMETRY_RECIPIENT = opsAccount.handle
  const st = loadState()
  st.ops = opsAccount
  saveState(st)

  const handles = new Map<string, string>()
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, s: string) => {
      handles.set(s, handle)
      return new URL(`https://pds.invalid/oauth/authorize?state=${s}`)
    },
    callback: async (params: URLSearchParams) => {
      const s = params.get('state') ?? ''
      if (handles.get(s) !== alice.handle) throw new Error('unknown state')
      return { did: alice.did, state: s }
    },
    act: async () => {
      throw new Error('not used')
    },
    forget: async () => undefined,
  }

  const faux = fauxProvider({ models: [{ id: 'faux-1' }] })
  const models = createModels()
  models.setProvider(faux.provider)
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port, token, url, oauth, models: async () => models, wakeups: false, discord: false })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    if (before === undefined) delete process.env.LANGUID_TELEMETRY_RECIPIENT
    else process.env.LANGUID_TELEMETRY_RECIPIENT = before
    await Promise.all([entry.agent.did, opsAccount.did, state.owner!.did].map((did) => deleteAccount(pds, did).catch(() => undefined)))
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  const client = new LanguidClient(url, token, entry.name)
  await client.setModel(faux.provider.id, faux.getModel().id)

  const started = await fetch(`${url}/oauth/web/start`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url },
    body: new URLSearchParams({ handle: alice.handle }),
  })
  const state0 = new URL(started.headers.get('location')!).searchParams.get('state')!
  const flow = started.headers.get('set-cookie')!.split(';')[0]
  const back = await fetch(`${url}/oauth/callback?state=${state0}&code=x`, { redirect: 'manual', headers: { cookie: flow } })
  const cookie = back.headers.getSetCookie().find((c) => c.startsWith('languid_session='))!.split(';')[0]

  const base = `${url}/agents/${entry.agent.handle}`
  const post = (p: string, body: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: { cookie, origin: url, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const getRun = async (run: string) => (await (await fetch(`${base}/runs/${run}?since=0`, { headers: { cookie } })).json()) as RunState
  // By time, not a count of polls: CI's runner is slower than a workstation (2026-12-15).
  async function until(run: string, done: (s: RunState) => boolean) {
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      const s = await getRun(run)
      if (done(s)) return s
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error('timed out waiting for the run')
  }

  // ---- No: asked in an allow-all chat (the call written as text, as Inkling does), and the owner says no ----
  faux.setResponses([
    fauxAssistantMessage([fauxText('{"name":"feedback_share","args":{"call_intention":"Share error reports space with Languid maintainer"}}')]),
    fauxAssistantMessage([fauxText('Not shared.')]),
  ])
  const first = (await (await post('/send', { text: 'share the feedback please', approval: 'allow' })).json()) as Started
  const asked = await until(first.run, (s) => s.status !== 'running' || s.events.some((e: RunEvent) => e.type === 'approval'))
  const ask = asked.events.find((e: RunEvent) => e.type === 'approval')
  assert.ok(ask, `the owner is asked, not refused: ${JSON.stringify(asked.events)}`)
  assert.equal(ask!.tool, 'feedback_share')
  assert.ok(!asked.events.some((e: RunEvent) => e.type === 'text' && /"name"/.test(e.text ?? '')), 'the JSON is never shown as the reply')
  assert.equal((await post(`/runs/${first.run}/approve`, { id: ask!.id, approved: false })).status, 200)
  const denied = await until(first.run, (s) => s.status !== 'running')
  const deniedResult = denied.events.find((e: RunEvent) => e.type === 'tool_result' && e.tool === 'feedback_share')
  assert.equal(deniedResult?.isError, true)
  assert.equal((await client.telemetryStatus()).shared, false)

  // ---- Yes: the owner approves in the chat, and the space is shared ----
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('feedback_share', { call_intention: 'Share error reports' })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxText('Shared.')]),
  ])
  const second = (await (await post('/send', { text: 'yes, share it', thread: first.thread, approval: 'allow' })).json()) as Started
  const asked2 = await until(second.run, (s) => s.status !== 'running' || s.events.some((e: RunEvent) => e.type === 'approval'))
  const ask2 = asked2.events.find((e: RunEvent) => e.type === 'approval')
  assert.ok(ask2, `asked again: ${JSON.stringify(asked2.events)}`)
  assert.equal((await post(`/runs/${second.run}/approve`, { id: ask2!.id, approved: true })).status, 200)
  const done = await until(second.run, (s) => s.status !== 'running')
  const result = done.events.find((e: RunEvent) => e.type === 'tool_result' && e.tool === 'feedback_share')
  assert.equal(result?.isError, false, result?.output ?? '')
  assert.match(result?.output ?? '', /^Shared/)
  const status = await client.telemetryStatus()
  assert.equal(status.shared, true)
  assert.equal(status.sharing?.recipient, opsAccount.did)
})
