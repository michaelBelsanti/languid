// From a signed-in client's home: `languid chat` with no agent named or remembered lists the owner's
// agents or says how to make one (at a terminal it asks instead; that isn't covered here), and
// `languid agent list` shows the owner's agents from the service.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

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

test('languid chat without an agent lists yours or says how to make one', { skip: !up && 'dev PDS not running' }, async (t) => {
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
  assert.match(none.out, /you have no agents yet; make one with: languid agent create <name>/)
  assert.match((await run(clientHome, ['agent', 'list'])).out, /no agents yet/)

  for (const n of ['a', 'b']) await createAgent(loadState(), `pk${n}${sfx}`)
  const two = await run(clientHome, ['chat'])
  assert.notEqual(two.code, 0)
  assert.match(two.out, new RegExp(`which agent\\? yours: pka${sfx}, pkb${sfx}; open one with: languid chat <agent>`))
  // agent list on the signed-in machine shows the owner's agents from the service, with handle and model.
  const list = await run(clientHome, ['agent', 'list'])
  assert.equal(list.code, 0, list.out)
  for (const n of ['a', 'b']) assert.match(list.out, new RegExp(`^pk${n}${sfx}\\tpk${n}${sfx}\\.\\S+\\t\\S+/\\S+\\tdid:plc:`, 'm'))
})
