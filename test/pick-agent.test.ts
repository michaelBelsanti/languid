// From a signed-in client's home: `languid chat` with no agent named or remembered lists the owner's
// agents or says how to make one (at a terminal it asks instead; that isn't covered here), and
// `languid agent list` shows the owner's agents from the service. An agent that can't use the computer
// `chat` runs on says how to let it.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { waitFor } from './wait.ts'

const root = path.resolve(import.meta.dirname, '..')
const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

const run = (home: string, args: string[]) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, [path.join(root, 'src/cli.ts'), ...args], { env: { ...process.env, LANGUID_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    child.on('close', (code) => resolve({ code, out }))
  })

test('languid chat without an agent lists yours or says how to make one', { skip: skipWithoutStack(up) }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-pick-'))
  const serviceHome = path.join(tmp, 'service')
  const clientHome = path.join(tmp, 'client')
  process.env.LANGUID_HOME = serviceHome
  const { loadState, saveState } = await import('../src/state.ts')
  const { createAgent, deleteAccount, ensureOwner } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `pkowner${sfx}.test`)
  const token = crypto.randomBytes(16).toString('hex')
  const svc = createService({ host: '127.0.0.1', port: 0, token })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as any).port}`
  state.server = { url, token }
  saveState(state)
  // A client that knows only the service: no agents of its own, none remembered.
  fs.mkdirSync(clientHome)
  fs.writeFileSync(path.join(clientHome, 'state.json'), JSON.stringify({ agents: {}, server: { url, token } }))
  t.after(async () => {
    await svc.close()
    const final = loadState()
    for (const a of Object.values(final.agents)) await deleteAccount(pds, a.agent.did).catch(() => {})
    await deleteAccount(pds, final.owner!.did).catch(() => {})
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  const none = await run(clientHome, ['chat'])
  assert.notEqual(none.code, 0)
  assert.match(none.out, /you have no agents yet; make one with: languid agent create <handle>/)
  assert.match((await run(clientHome, ['agent', 'list'])).out, /no agents yet/)

  for (const n of ['a', 'b']) await createAgent(loadState(), `pk${n}${sfx}`)
  const two = await run(clientHome, ['chat'])
  assert.notEqual(two.code, 0)
  const handles = `pka${sfx}\\.\\S+, pkb${sfx}\\.\\S+`
  assert.match(two.out, new RegExp(`which agent\\? yours: ${handles}; open one with: languid chat <handle>`))
  // A name that isn't a handle, or a handle that isn't yours, lists your handles.
  const bare = await run(clientHome, ['chat', `pka${sfx}`])
  assert.notEqual(bare.code, 0)
  assert.match(bare.out, new RegExp(`"pka${sfx}" is not a handle; open an agent by its full handle, like languid chat pka${sfx}\\.\\S+; yours: ${handles}`))
  const wrong = await run(clientHome, ['chat', 'nope.example.com'])
  assert.notEqual(wrong.code, 0)
  assert.match(wrong.out, new RegExp(`you have no agent with the handle nope\\.example\\.com; yours: ${handles}`))
  // A remembered agent that's gone (made under another sign-in) is forgotten.
  const c0 = JSON.parse(fs.readFileSync(path.join(clientHome, 'state.json'), 'utf8'))
  fs.writeFileSync(path.join(clientHome, 'state.json'), JSON.stringify({ ...c0, defaultAgent: 'larry-guy' }))
  const stale = await run(clientHome, ['chat'])
  assert.notEqual(stale.code, 0)
  assert.match(stale.out, /larry-guy is gone/)
  assert.match(stale.out, new RegExp(`which agent\\? yours: ${handles}`))
  assert.equal(JSON.parse(fs.readFileSync(path.join(clientHome, 'state.json'), 'utf8')).defaultAgent, undefined)
  // agent list on the signed-in computer shows the owner's agents from the service, with handle and model.
  const list = await run(clientHome, ['agent', 'list'])
  assert.equal(list.code, 0, list.out)
  for (const n of ['a', 'b']) assert.match(list.out, new RegExp(`^pk${n}${sfx}\\tpk${n}${sfx}\\.\\S+\\t\\S+/\\S+\\tdid:plc:`, 'm'))
  // Every command that names an agent takes its handle (or its name, as before).
  const handleA = loadState().agents[`pka${sfx}`].agent.handle
  const byHandle = await run(clientHome, ['thread', 'list', handleA, '--json'])
  assert.equal(byHandle.code, 0, byHandle.out)
  assert.equal(byHandle.out, (await run(clientHome, ['thread', 'list', `pka${sfx}`, '--json'])).out)
  // eval add goes through the service from a signed-in computer, as the owner's own case.
  const caseFile = path.join(tmp, 'says-hi.json')
  fs.writeFileSync(caseFile, JSON.stringify({ $type: 'ai.languid.eval.case', name: 'Says hi', steps: [{ turns: ['hi'], checks: [{ id: 'short', grader: { $type: 'ai.languid.eval.defs#scriptCheck', code: 'return true' } }] }], createdAt: new Date().toISOString() }))
  const added = await run(clientHome, ['eval', 'add', handleA, caseFile])
  assert.equal(added.code, 0, added.out)
  assert.match(added.out, /^says-hi$/m)

  // This computer is set up ("box"), but the agent was made after, so it can't use it yet.
  const { hashToken } = await import('../src/hub.ts')
  const withBox = loadState()
  withBox.runners = { ...withBox.runners, box: { name: 'box', owner: withBox.owner!.did, tokenHash: hashToken('box-token'), registeredAt: new Date().toISOString() } }
  saveState(withBox)
  const client = JSON.parse(fs.readFileSync(path.join(clientHome, 'state.json'), 'utf8'))
  fs.writeFileSync(path.join(clientHome, 'state.json'), JSON.stringify({ ...client, computer: { name: 'box', token: 'box-token', serviceUrl: url } }))
  // Without a terminal it says how, then goes on to pi, which isn't needed here.
  const child = spawn(process.execPath, [path.join(root, 'src/cli.ts'), 'chat', loadState().agents[`pka${sfx}`].agent.handle], { env: { ...process.env, LANGUID_HOME: clientHome }, stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = once(child, 'close')
  let out = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (out += d))
  const hint = `pka${sfx} can't use this computer ("box") yet. Allow pka${sfx} with: languid computer attach box --agent pka${sfx}`
  await waitFor(() => !(!out.includes(hint) && child.exitCode === null), { label: '!(!out.includes(hint) && child.exitCode === null)', timeoutMs: 30_000 })
  child.kill()
  // The CLI can still write client/retries.json until it exits. Don't race the cleanup hook.
  await closed
  assert.ok(out.includes(hint), out)
})
