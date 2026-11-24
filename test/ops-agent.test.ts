// The ops agent: the service's ops account adopted as an agent of the installation owner, with the
// read-only ops_log tool and three starter Machines, switched off. It can't be deleted or moved to
// another handle. The formatting and Machine wiring need nothing; adoption runs on the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { machineToolNames, opsStarterMachines, permissionsFrom, toolEffect, validateMachine } from '../src/machines.ts'
import { opsLogText, type OpsEvent } from '../src/ops.ts'
import { DEFAULT_POLICY, narrow } from '../src/policy.ts'
import { MAINTAINER_TOOLS } from '../src/tools.ts'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const NOW = Date.parse('2026-11-24T12:00:00Z')
const ev = (o: Partial<OpsEvent> & { createdAt: string }): OpsEvent => ({ level: 'error', kind: 'bug', message: 'boom', ...o })

test('ops_log text: filters by level, kind and age, newest first, stacks only when asked', () => {
  const events = [
    ev({ createdAt: '2026-11-24T11:00:00Z', message: 'recent bug', subject: 'scout', method: 'ai.languid.x', version: 'abcdef1234', stack: '    at f (x.ts:1)', count: 3, lastAt: '2026-11-24T11:30:00Z' }),
    ev({ createdAt: '2026-11-24T10:00:00Z', level: 'info', kind: 'boot', message: 'started' }),
    ev({ createdAt: '2026-11-24T09:00:00Z', kind: 'stall', level: 'warn', message: 'event loop stalled' }),
    ev({ createdAt: '2026-11-20T09:00:00Z', message: 'old bug' }),
    ev({ createdAt: '2026-11-23T09:00:00Z', kind: 'report', level: 'info', message: 'install failed', detail: 'Note: it broke' }),
  ]
  const read = { events, fromMemory: false }
  const all = opsLogText({}, read, undefined, NOW)
  assert.match(all, /^3 event\(s\) since 2026-11-23 12:00 UTC:/)
  assert.ok(all.indexOf('recent bug') < all.indexOf('started'), 'newest first')
  assert.match(all, /2026-11-24 11:00 UTC error bug x3 \(last 2026-11-24 11:30 UTC\): recent bug \[subject scout, in ai\.languid\.x, @abcdef1\]/)
  assert.doesNotMatch(all, /old bug/, 'outside the default day')
  assert.doesNotMatch(all, /at f/, 'no stack unless asked')
  assert.match(opsLogText({ stack: true }, read, undefined, NOW), /at f \(x\.ts:1\)/)
  assert.match(opsLogText({ since: '200' }, read, undefined, NOW), /old bug/, 'hours back')
  assert.match(opsLogText({ since: '2026-11-01T00:00:00Z', level: 'error' }, read, undefined, NOW), /^2 error event/)
  const stalls = opsLogText({ kind: 'stall' }, read, undefined, NOW)
  assert.match(stalls, /^1 stall event/)
  assert.match(opsLogText({ mode: 'reports' }, read, undefined, NOW), /install failed[^]*Detail: Note: it broke/)
  assert.match(opsLogText({ kind: 'crash' }, read, undefined, NOW), /^No crash events since/)
  assert.match(opsLogText({ limit: 1 }, read, undefined, NOW), /newest 1 shown/)
  assert.match(opsLogText({}, { events: [], fromMemory: true }, undefined, NOW), /could not be read/)
  assert.throws(() => opsLogText({ kind: 'nope' }, read, undefined, NOW), /kind must be one of/)
  assert.throws(() => opsLogText({ since: 'yesterday' }, read, undefined, NOW), /since must be/)

  const funnel = [
    { step: 'signed-up', owner: 'did:plc:a', handle: 'a.test', createdAt: '2026-11-23T00:00:00Z' },
    { step: 'signed-in', owner: 'did:plc:a', createdAt: '2026-11-23T00:01:00Z' },
    { step: 'sign-in-failed', owner: 'did:plc:b', handle: 'b.test', detail: 'InvalidToken', createdAt: '2026-11-23T01:00:00Z' },
    { step: 'signed-up', owner: 'did:plc:c', createdAt: '2026-10-01T00:00:00Z' },
  ]
  const f = opsLogText({ mode: 'funnel' }, { events: [], fromMemory: false }, funnel, NOW)
  assert.match(f, /3 step\(s\) by 2 owner\(s\)/)
  assert.match(f, /- signed-up: 1 owner/)
  assert.match(f, /sign-in-failed b\.test: InvalidToken/)
})

test('ops_log is a maintainer tool, and Machines with tools on maintainer agents get it', () => {
  assert.ok(MAINTAINER_TOOLS.has('ops_log'))
  const memory = narrow(DEFAULT_POLICY, permissionsFrom({ editMemory: true, notify: true })!.rules)
  const sink = {}
  const maintainer = { inbox: () => {}, opsLog: () => {} }
  assert.ok(!machineToolNames(memory, sink).includes('ops_log'))
  assert.ok(machineToolNames(memory, maintainer).includes('ops_log'))
  assert.equal(toolEffect(memory, 'ops_log', sink), 'deny')
  assert.equal(toolEffect(memory, 'ops_log', maintainer), 'allow')
  assert.ok(!machineToolNames(narrow(DEFAULT_POLICY, [{ method: '*', effect: 'deny' }]), maintainer).includes('ops_log'), 'a Machine granted nothing stays tool-free')
})

test('the starter Machines are off, on the model given, and valid', () => {
  const machines = opsStarterMachines({ provider: 'together', model: 'thinkingmachines/Inkling-2-Small' }, NOW)
  assert.deepEqual(machines.map((m) => m.name), ['Bug triage', 'Feedback digest', 'Stall watch'])
  for (const m of machines) {
    const v = validateMachine(m, 'did:plc:owner')
    assert.equal(v.enabled, false, m.name)
    assert.deepEqual(v.model, { provider: 'together', id: 'thinkingmachines/Inkling-2-Small' })
    assert.ok(Date.parse((v.trigger as any).startsAt) > NOW)
  }
  assert.deepEqual(machines.map((m) => (m.trigger as any).intervalSeconds), [86_400, 7 * 86_400, 3_600])
  assert.equal(new Date((machines[1].trigger as any).startsAt).getUTCDay(), 1, 'the digest runs on Mondays')
})

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

test('the ops account becomes an agent of the installation owner, once, and is kept', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-ops-agent-'))
  process.env.TOGETHER_API_KEY ??= 'test-not-used'
  const { loadState, saveState } = await import('../src/state.ts')
  const { adoptOpsAgent, createAccount, deactivateAgent, deleteAccount, ensureOwner, isOpsAgent, knownAccounts, OPS_AGENT } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { NSID } = await import('../src/records.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `oo${sfx}.test`)
  // The dev PDS is shared between test runs, so the ops account gets a handle of its own here.
  state.ops = await createAccount(pds, `ops${sfx}.test`, undefined, { reserved: true })
  saveState(state)
  const owner = state.owner!
  const opsDid = state.ops.did

  const handles = new Map<string, string>()
  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async (handle: string, st: string) => (handles.set(st, handle), new URL(`https://pds.invalid/oauth/authorize?state=${st}`)),
    callback: async (params: URLSearchParams) => ({ did: owner.did, state: params.get('state') ?? '' }),
    act: async () => { throw new Error('not used') },
    forget: async () => {},
  }
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const svc = createService({ host: '127.0.0.1', port, token: crypto.randomBytes(16).toString('hex'), url, oauth, ops: true, wakeups: false, discord: false })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    for (const did of [opsDid, owner.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  // Boot adopts it: same DID and credentials as the ops account, owned by the installation owner.
  let entry
  for (let i = 0; i < 100 && !(entry = loadState().agents[OPS_AGENT]); i++) await new Promise((r) => setTimeout(r, 100))
  assert.ok(entry, 'the ops agent exists after boot')
  let s = loadState()
  assert.equal(entry.agent.did, opsDid)
  assert.equal(entry.agent.password, s.ops!.password)
  assert.equal(entry.owner, owner.did)
  assert.ok(isOpsAgent(s, OPS_AGENT))
  assert.equal(knownAccounts(s).filter((a) => a.did === opsDid).length, 1, 'one account, listed once')

  // Its space has its config and blocks, written as the ops account; its Machines come once it's up.
  const session = await Session.login(pds, opsDid, s.ops!.password)
  const repo = new SpaceRepo(session, entry.space)
  const config = await repo.get(NSID.agentConfig, 'self')
  assert.match(config!.value.systemPrompt, /operations agent/)
  assert.match((await repo.get(NSID.block, 'persona'))!.value.value, /operations agent/)
  let machines: any[] = []
  for (let i = 0; i < 100 && machines.length < 3; i++) {
    machines = await repo.list(NSID.machine)
    if (machines.length < 3) await new Promise((r) => setTimeout(r, 100))
  }
  assert.deepEqual(machines.map((m) => m.value.name).sort(), ['Bug triage', 'Feedback digest', 'Stall watch'])
  assert.ok(machines.every((m) => m.value.enabled === false), 'all off')

  // Again: nothing new.
  assert.equal(await adoptOpsAgent(loadState(), { model: { provider: 'together', model: 'thinkingmachines/Inkling-2-Small' } }), undefined)

  // It can't be deleted, from the manager or settings, nor moved to another handle.
  await assert.rejects(deactivateAgent(loadState(), OPS_AGENT), /can't be deleted/)
  const started = await fetch(`${url}/oauth/web/start`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: url }, body: new URLSearchParams({ handle: owner.handle }) })
  const st = new URL(started.headers.get('location')!).searchParams.get('state')!
  const flow = started.headers.get('set-cookie')!.split(';')[0]
  const back = await fetch(`${url}/oauth/callback?state=${st}&code=x`, { redirect: 'manual', headers: { cookie: flow } })
  const cookie = back.headers.getSetCookie().find((c) => c.startsWith('languid_session='))!.split(';')[0]
  const page = `${url}/agents/${entry.agent.handle}/settings`
  const post = (body: Record<string, string>) =>
    fetch(page, { method: 'POST', redirect: 'manual', headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) })
  for (const body of [{ action: 'delete', confirm: entry.agent.handle }, { action: 'handle', handle: `x${sfx}` }] as Record<string, string>[]) {
    const r = await post(body)
    assert.equal(r.status, 303, body.action)
    assert.match(new URL(r.headers.get('location')!, url).searchParams.get('error') ?? '', /can't be deleted or moved/, body.action)
  }
  s = loadState()
  assert.ok(s.agents[OPS_AGENT])
  assert.equal(s.agents[OPS_AGENT].agent.handle, s.ops!.handle)
  assert.equal((await fetch(`${pds}/xrpc/com.atproto.sync.getRepoStatus?did=${opsDid}`).then((x) => x.json())).active, true)
})
