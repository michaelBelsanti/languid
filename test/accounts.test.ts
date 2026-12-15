// Several accounts signed in on one computer: `languid account list|use`, `logout <handle>` and
// `--as <handle>`. The services here aren't running; switching and listing work without them.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import { pathToFileURL } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { findLogin, savedLogins, useLogin, type State } from '../src/state.ts'

const root = path.resolve(import.meta.dirname, '..')

const run = (home: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
  new Promise<{ code: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, [path.join(root, 'src/cli.ts'), ...args], { env: { ...process.env, LANGUID_HOME: home, LANGUID_SERVER: '', LANGUID_SERVER_TOKEN: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    child.on('close', (code) => resolve({ code, out }))
  })

const alice = { url: 'http://127.0.0.1:59991', token: 'lgs_alice', did: 'did:plc:alice', handle: 'alice.bsky.social' }
const bob = { url: 'http://127.0.0.1:59992', token: 'lgs_bob', did: 'did:plc:bob', handle: 'bob.example.com', defaultAgent: 'scout' }
// A state file from before accounts: one sign-in, and the agent it opens.
const before = (): State => ({ pds: 'x', agents: {}, runners: {}, server: { url: alice.url, token: alice.token }, login: { did: alice.did, handle: alice.handle }, defaultAgent: 'larry' })

test('switching accounts keeps each one and the agent it opens', () => {
  const state = before()
  assert.deepEqual(savedLogins(state), [{ ...alice, defaultAgent: 'larry' }])
  useLogin(state, bob)
  assert.deepEqual(state.login, { did: bob.did, handle: bob.handle })
  assert.equal(state.defaultAgent, 'scout')
  useLogin(state, findLogin(state, 'alice'))
  assert.equal(state.server?.token, alice.token)
  assert.equal(state.defaultAgent, 'larry', 'alice opens the agent she did before')
  assert.equal(savedLogins(state).length, 2)
  assert.throws(() => findLogin(state, 'carol'), /no account "carol" signed in here; yours: bob.example.com, alice.bsky.social/)
})

test('languid account, logout <handle> and --as', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-accounts-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const file = path.join(home, 'state.json')
  fs.writeFileSync(file, JSON.stringify({ ...before(), accounts: [bob] }))
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'))

  const list = await run(home, ['account', 'list'])
  assert.equal(list.code, 0, list.out)
  assert.match(list.out, /^\* alice\.bsky\.social/m)
  assert.match(list.out, /^  bob\.example\.com/m)

  // Without a terminal and two accounts, `use` alone picks the other one.
  const use = await run(home, ['account', 'use'])
  assert.equal(use.code, 0, use.out)
  assert.match(use.out, /now bob\.example\.com/)
  assert.equal(read().login.did, bob.did)
  assert.equal(read().defaultAgent, 'scout')

  // --as reaches the other account's service without switching.
  const as = await run(home, ['--as', 'alice', 'whoami'])
  assert.match(as.out, /127\.0\.0\.1:59991/)
  assert.equal(read().login.did, bob.did)
  assert.match((await run(home, ['--as', 'carol', 'whoami'])).out, /no account "carol"/)

  const out = await run(home, ['logout', 'alice.bsky.social'])
  assert.equal(out.code, 0, out.out)
  assert.equal(read().login.did, bob.did, 'signing out another account leaves this one')
  assert.deepEqual(read().accounts.map((a: any) => a.did), [bob.did])
  await run(home, ['logout'])
  assert.equal(read().login, undefined)
  assert.deepEqual(read().accounts, [])
})

test('chat --as opens only that account’s agent and computer, without changing either default', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-chat-as-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const seen: string[] = []
  const server = http.createServer((req, res) => {
    const endpoint = new URL(req.url!, 'http://localhost')
    const auth = req.headers.authorization
    if (auth) seen.push(auth)
    const name = auth === `Bearer ${bob.token}` ? 'finch' : 'larry'
    res.setHeader('content-type', 'application/json')
    if (endpoint.pathname.endsWith('session.get')) return res.end(JSON.stringify({ agents: [name], agentHandles: { [name]: `${name}.example.org` } }))
    if (endpoint.pathname.endsWith('agent.describe')) return res.end(JSON.stringify({ name, computers: ['work', 'home'] }))
    res.end('{}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const state = { ...before(), server: { url, token: alice.token }, accounts: [
    { ...alice, url, runner: { name: 'home', token: 'runner-a' } },
    { ...bob, url, runner: { name: 'work', token: 'runner-b' } },
  ] }
  const file = path.join(home, 'state.json')
  fs.writeFileSync(file, JSON.stringify(state))
  // Let the real CLI launch pi, but inspect the handoff before pi starts an interactive session.
  const preload = path.join(home, 'inspect.mjs')
  fs.writeFileSync(preload, `if (process.env.LANGUID_SWITCH_FILE) {
    const { LANGUID_AS, LANGUID_SERVER, LANGUID_SERVER_TOKEN } = process.env
    console.log(JSON.stringify({ as: LANGUID_AS, url: LANGUID_SERVER, token: LANGUID_SERVER_TOKEN, args: process.argv.slice(process.argv.indexOf('--languid')) }))
    process.exit(0)
  }`)
  const env = { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, LANGUID_SWITCH_FILE: '', LANGUID_SERVER_TOKEN: 'old-env-token' }
  const opened = await run(home, ['chat', '--as', bob.handle, 'finch.example.org', '-c'], env)
  assert.equal(opened.code, 0, opened.out)
  assert.deepEqual(JSON.parse(opened.out), { as: bob.did, url, args: ['--languid', 'finch', '--computer', 'work', '-c'] })
  const wrong = await run(home, ['--as=bob', 'chat', 'larry.example.org'], env)
  assert.equal(wrong.code, 2, wrong.out)
  assert.match(wrong.out, /no agent "larry.example.org" under bob.example.com/)
  assert.ok(seen.length >= 3 && seen.every((auth) => auth === `Bearer ${bob.token}`), 'only Bob’s session was queried')
  const same = await run(home, ['chat', '--as=alice', 'larry', '--computer', 'work'], env)
  assert.equal(same.code, 0, same.out)
  assert.deepEqual(JSON.parse(same.out), { as: alice.did, url, args: ['--languid', 'larry', '--computer', 'work'] })
  assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify(state), 'one-off chats never rewrote state.json')

  // A normal chat still finds agents on other accounts and remembers the switch.
  const regular = await run(home, ['chat', 'finch'], { ...env, LANGUID_SERVER_TOKEN: undefined, LANGUID_SERVER: undefined, LANGUID_AS: undefined })
  assert.equal(regular.code, 0, regular.out)
  const switched = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(switched.login.did, bob.did)
  assert.equal(switched.defaultAgent, 'finch')
})

test('pi-languid resolves LANGUID_AS from state.json without requiring LANGUID_SERVER_TOKEN (L7)', async () => {
  const { clientForAgent } = await import('../packages/pi-languid/index.ts')
  const state: State = { ...before(), accounts: [alice, bob] }

  // Account selector via LANGUID_AS + LANGUID_SERVER resolves the matching login token from state.json.
  const asBob = clientForAgent(state, 'scout', { LANGUID_AS: bob.did, LANGUID_SERVER: bob.url })
  assert.equal(asBob.url, bob.url)
  assert.equal((asBob as any).headers.authorization, `Bearer ${bob.token}`)

  // Handle selector works too when unambiguous.
  const asAliceByHandle = clientForAgent(state, 'larry', { LANGUID_AS: alice.handle })
  assert.equal(asAliceByHandle.url, alice.url)
  assert.equal((asAliceByHandle as any).headers.authorization, `Bearer ${alice.token}`)

  // Explicitly set LANGUID_SERVER_TOKEN remains backwards-compatible.
  const explicit = clientForAgent(state, 'scout', { LANGUID_SERVER: 'https://custom.example', LANGUID_SERVER_TOKEN: 'explicit-tok', LANGUID_AS: bob.did })
  assert.equal(explicit.url, 'https://custom.example')
  assert.equal((explicit as any).headers.authorization, 'Bearer explicit-tok')

  // Fallback without LANGUID_AS or LANGUID_SERVER_TOKEN uses state.server.
  const fallback = clientForAgent(state, 'larry', {})
  assert.equal(fallback.url, alice.url)
  assert.equal((fallback as any).headers.authorization, `Bearer ${alice.token}`)

  // Unknown account fails cleanly.
  assert.throws(() => clientForAgent(state, 'scout', { LANGUID_AS: 'did:plc:nobody' }), /no signed-in account matching/)

  // Same DID on two services requires LANGUID_SERVER to disambiguate.
  const dupState: State = {
    ...before(),
    accounts: [alice, { ...alice, url: 'https://other.example', token: 'lgs_alice_other' }],
  }
  assert.throws(() => clientForAgent(dupState, 'larry', { LANGUID_AS: alice.did }), /multiple accounts match/)
  const disambiguated = clientForAgent(dupState, 'larry', { LANGUID_AS: alice.did, LANGUID_SERVER: 'https://other.example' })
  assert.equal((disambiguated as any).headers.authorization, 'Bearer lgs_alice_other')
})
