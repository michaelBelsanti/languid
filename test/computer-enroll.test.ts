// Fleet enrollment: reusable join codes (uses, expiry, revoke, labels) and names for computers that
// join with one. Needs no PDS: the owner has no agents, so joining writes only the service's state.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { freeName, joinCodeArgv, newJoinCode, parseLabels, parseTtl, parseUses, spendInvite } from '../src/enroll.ts'
import { computersPage, reusableCodePage } from '../src/computers.ts'
import { hashToken, RunnerHub } from '../src/hub.ts'
import { Harness } from '../src/harness.ts'
import { createModels } from '../src/models.ts'
import { createService } from '../src/server.ts'
import { loadState, saveState } from '../src/state.ts'

test('join codes never start with "-", and one that does still joins', () => {
  // The first draw starts with "-" (0xfb encodes as "-"); the code comes from the second.
  const draws = [Buffer.alloc(12, 0xfb), Buffer.alloc(12, 0x41)]
  const code = newJoinCode(12, () => draws.shift()!)
  assert.equal(code, Buffer.alloc(12, 0x41).toString('base64url'))
  for (let i = 0; i < 2000; i++) assert.ok(!newJoinCode(i % 2 ? 18 : 12).startsWith('-'))

  // A code issued before that, which starts with "-", moves after `--` so it isn't read as options.
  const old = Buffer.alloc(12, 0xfb).toString('base64url')
  assert.ok(old.startsWith('-'))
  assert.deepEqual(joinCodeArgv(['computer', 'join', 'https://x', old, '--name', 'n']), ['computer', 'join', 'https://x', '--name', 'n', '--', old])
  assert.deepEqual(joinCodeArgv(['computer', 'join', 'https://x', 'abc', '--insecure-http']), ['computer', 'join', 'https://x', 'abc', '--insecure-http'])
  assert.deepEqual(joinCodeArgv(['computer', 'join', 'https://x', '--', old]), ['computer', 'join', 'https://x', '--', old])
  assert.deepEqual(joinCodeArgv(['login', old]), ['login', old])

  // The real CLI parses it: without --yes or a terminal it gets as far as asking, then declines.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-dashcode-'))
  const run = spawnSync(process.execPath, [path.join(import.meta.dirname, '../src/cli.ts'), 'computer', 'join', 'http://127.0.0.1:9', old, '--name', 'dash'], {
    env: { ...process.env, LANGUID_HOME: home },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  })
  fs.rmSync(home, { recursive: true, force: true })
  assert.doesNotMatch(run.stderr, /unknown option/)
  assert.match(run.stdout, /this computer is not connected/)
})

test('labels, TTLs and uses parse, and refuse what they must', () => {
  assert.deepEqual(parseLabels(['env=prod', 'role=db,zone=us-east-1']), { env: 'prod', role: 'db', zone: 'us-east-1' })
  assert.deepEqual(parseLabels('Env=prod  tier=1'), { env: 'prod', tier: '1' })
  assert.deepEqual(parseLabels({ env: 'prod' }), { env: 'prod' })
  assert.deepEqual(parseLabels(undefined), {})
  assert.throws(() => parseLabels('env'), /key=value/)
  assert.throws(() => parseLabels('env=<b>'), /value/)
  assert.throws(() => parseLabels('=x'), /key=value/)
  assert.throws(() => parseLabels(Array.from({ length: 17 }, (_, i) => `k${i}=v`)), /at most 16/)
  assert.equal(parseTtl('15'), 15)
  assert.equal(parseTtl('12h'), 720)
  assert.equal(parseTtl('30d'), 43200)
  assert.ok(Number.isNaN(parseTtl('soon')))
  assert.equal(parseUses('10'), 10)
  assert.equal(parseUses(3), 3)
  assert.equal(parseUses('unlimited'), undefined)
  assert.throws(() => parseUses('-1'))
  assert.throws(() => parseUses('1.5'))
})

test('a taken name gets the next free number, within 40 characters', () => {
  const taken = new Set(['web', 'web-2'])
  assert.equal(freeName('db', (n) => taken.has(n)), 'db')
  assert.equal(freeName('web', (n) => taken.has(n)), 'web-3')
  const long = 'a'.repeat(40)
  const name = freeName(long, (n) => n === long)
  assert.equal(name, `${'a'.repeat(38)}-2`)
  assert.ok(name.length <= 40)
})

test('spending a code: single-use goes at once, a counted one at zero, an unlimited one never', () => {
  const at = new Date(Date.now() + 60_000).toISOString()
  assert.equal(spendInvite({ expiresAt: at, agents: [] }), true)
  const two = { expiresAt: at, agents: [], reusable: true, usesLeft: 2, used: 0 }
  assert.equal(spendInvite(two), false)
  assert.equal(spendInvite(two), true)
  assert.equal(two.used, 2)
  const many = { expiresAt: at, agents: [], reusable: true, used: 0 }
  for (let i = 0; i < 5; i++) assert.equal(spendInvite(many), false)
  assert.equal(many.used, 5)
})

async function service(t: { after: (f: () => Promise<void>) => void }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-enroll-'))
  process.env.LANGUID_HOME = home
  const state = loadState()
  const alice = { did: 'did:plc:alice', handle: 'alice.test', password: 'unused' }
  state.owner = alice
  state.agents = {}
  saveState(state)
  const svc = createService({ host: '127.0.0.1', port: 0, token: 'owner-token' })
  const server = await svc.listen()
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  t.after(async () => {
    await svc.close()
    fs.rmSync(home, { recursive: true, force: true })
  })
  const auth = { authorization: 'Bearer owner-token', 'content-type': 'application/json' }
  // biome-ignore lint/suspicious/noExplicitAny: XRPC replies of several shapes
  type Json = Record<string, any>
  const post = async (nsid: string, body: unknown) => {
    const res = await fetch(`${url}/xrpc/${nsid}`, { method: 'POST', headers: auth, body: JSON.stringify(body) })
    return { status: res.status, body: (await res.json()) as Json }
  }
  const get = async (nsid: string) => (await (await fetch(`${url}/xrpc/${nsid}`, { headers: auth })).json()) as Json
  const register = async (code: string, name: string) => {
    const res = await fetch(`${url}/xrpc/ai.languid.computer.register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name, hostname: name }) })
    return { status: res.status, body: (await res.json()) as Json }
  }
  return { alice, post, get, register }
}

test('a reusable code joins computers until its uses run out, with suffixed names and labels', async (t) => {
  const { alice, post, get, register } = await service(t)
  const inv = await post('ai.languid.computer.invite', { uses: 3, ttlMinutes: 7 * 1440, labels: { env: 'prod', role: 'web' } })
  assert.equal(inv.status, 200, JSON.stringify(inv.body))
  assert.equal(inv.body.reusable, true)
  assert.equal(inv.body.uses, 3)
  const code = inv.body.code
  // Only the hash is kept.
  assert.ok(!JSON.stringify(loadState().invites).includes(code))

  const first = await register(code, 'web')
  assert.equal(first.status, 200)
  assert.equal(first.body.name, 'web')
  const listed = await get('ai.languid.computer.tokens')
  assert.equal(listed.tokens.length, 1)
  assert.equal(listed.tokens[0].id, inv.body.id)
  assert.equal(listed.tokens[0].used, 1)
  assert.equal(listed.tokens[0].usesLeft, 2)
  assert.ok(!JSON.stringify(listed).includes(code))

  // Same hostname again: a name of its own, and web keeps its token.
  const webToken = Object.values(loadState().runners).find((r) => r.name === 'web')!.tokenHash
  const second = await register(code, 'web')
  assert.equal(second.body.name, 'web-2')
  assert.equal(Object.values(loadState().runners).find((r) => r.name === 'web')!.tokenHash, webToken)
  assert.equal((await register(code, 'web')).body.name, 'web-3')

  // Used up: gone, and the next try fails.
  assert.equal(loadState().invites?.[hashToken(code)], undefined)
  assert.equal((await register(code, 'web')).status, 403)
  assert.equal((await get('ai.languid.computer.tokens')).tokens.length, 0)

  // Labels land on the runner entry and in the list.
  const runners = Object.values(loadState().runners)
  assert.ok(runners.every((r) => r.owner === alice.did && r.labels?.env === 'prod' && r.labels?.role === 'web'))
  const computers = (await get('ai.languid.computer.list')).computers
  assert.deepEqual(computers.map((c: { labels?: object }) => c.labels), [{ env: 'prod', role: 'web' }, { env: 'prod', role: 'web' }, { env: 'prod', role: 'web' }])
})

test('a single-use code still rejoins under a taken name, replacing its token', async (t) => {
  const { post, register } = await service(t)
  const a = (await post('ai.languid.computer.invite', {})).body.code
  assert.equal((await register(a, 'box')).body.name, 'box')
  const before = Object.values(loadState().runners).find((r) => r.name === 'box')!.tokenHash
  assert.equal((await register(a, 'box')).status, 403, 'a single-use code works once')
  const b = (await post('ai.languid.computer.invite', {})).body.code
  assert.equal((await register(b, 'box')).body.name, 'box')
  assert.equal(Object.values(loadState().runners).filter((r) => r.name === 'box').length, 1)
  assert.notEqual(Object.values(loadState().runners).find((r) => r.name === 'box')!.tokenHash, before)
})

test('revoking a code stops it at once; expired codes fail; TTL is capped at 30 days', async (t) => {
  const { post, get, register } = await service(t)
  const inv = (await post('ai.languid.computer.invite', { uses: 'unlimited', ttlMinutes: 30 * 1440 })).body
  assert.equal(inv.uses, undefined)
  assert.equal((await register(inv.code, 'a')).status, 200)
  assert.equal((await post('ai.languid.computer.revokeToken', { id: inv.id })).status, 200)
  assert.equal((await register(inv.code, 'b')).status, 403)
  assert.equal((await get('ai.languid.computer.tokens')).tokens.length, 0)
  assert.equal((await post('ai.languid.computer.revokeToken', { id: inv.id })).status, 404)

  assert.equal((await post('ai.languid.computer.invite', { uses: 5, ttlMinutes: 30 * 1440 + 1 })).status, 400)
  assert.equal((await post('ai.languid.computer.invite', { uses: 0.5 })).status, 400)
  assert.equal((await post('ai.languid.computer.invite', { uses: 2, labels: { 'bad key': 'x' } })).status, 400)
  // agents is a list of the owner's agent names (empty, or left out, for all of them): nothing else means "every agent".
  for (const agents of ['scout', [1], [''], { scout: true }]) {
    const r = await post('ai.languid.computer.invite', { agents })
    assert.equal(r.status, 400, JSON.stringify(agents))
    assert.equal(r.body.error, 'InvalidRequest')
  }
  assert.equal((await post('ai.languid.computer.invite', { agents: ['nobody'] })).body.error, 'AgentNotFound')
  assert.equal((await post('ai.languid.computer.invite', { agents: null })).status, 200)
  assert.equal((await post('ai.languid.computer.invite', { agents: [] })).status, 200)

  const late = (await post('ai.languid.computer.invite', { uses: 5, ttlMinutes: 60 })).body
  const state = loadState()
  state.invites![hashToken(late.code)].expiresAt = new Date(Date.now() - 1000).toISOString()
  saveState(state)
  assert.equal((await register(late.code, 'c')).status, 403)
})

test('the Computers page shows labels, the one-line install for a reusable code, and open codes with Revoke', () => {
  const p = computersPage({
    computers: [{ name: 'web-2', online: true, registered: true, agents: ['scout'], os: 'Linux 6.1 x86_64', labels: { env: 'prod', role: 'web' } }],
    agents: ['scout'],
    invite: { code: 'abcDEF_123-x', expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString(), url: 'https://languid.example', agents: ['scout'], reusable: true, uses: 10, labels: { env: 'prod' } },
    tokens: [{ id: '0123456789ab', expiresAt: new Date(Date.now() + 86400_000).toISOString(), used: 2, usesLeft: 8, agents: [], labels: { env: 'prod' } }],
  })
  const html = p.body
  assert.match(html, /env=prod, role=web/)
  assert.match(html, /curl -fsSL https:\/\/languid\.example\/install \| sh -s -- --join abcDEF_123-x/)
  assert.match(html, /<span>10 computers<\/span>/)
  assert.match(html, /Reusable join codes/)
  assert.match(html, /name="id" value="0123456789ab"/)
  assert.match(html, /2 joined, 8 left/)
  // Without a fresh code: a row to the reusable code's own page, which has the form.
  const list = computersPage({ computers: [], agents: [] }).body
  assert.match(list, /<a class="k-row cm-way" href="\/computers\?add=reusable">/)
  assert.doesNotMatch(list, /name="reusable"|<details class="cm-reuse"/)
  const form = reusableCodePage({ notice: { text: 'Labels look like key=value.', error: true } }).body
  assert.match(form, /<h1[^>]*>Reusable code<\/h1>/)
  assert.match(form, /Labels look like key=value\./)
  assert.match(form, /name="reusable"/)
  assert.match(form, /<button class="k-primary">Get a reusable code<\/button><a href="\/computers">Cancel<\/a>/)
})

test("labels reach the agent's <computers> context", async (t) => {
  const runners = { a: { name: 'db-2', owner: 'alice', tokenHash: hashToken('a'), registeredAt: '' } }
  const hub = new RunnerHub(() => runners)
  t.after(() => hub.close())
  type Args = ConstructorParameters<typeof Harness>
  const h = new Harness({} as Args[0], { name: 'scout', owner: 'alice', agent: { did: 'did:scout', handle: 'scout.test' }, space: 'at://alice/space/scout' } as unknown as Args[1], {} as Args[2], await createModels())
  h.config = { systemPrompt: 'Test agent' } as typeof h.config
  h.computers.set('db-2', { value: { name: 'db-2', hostname: 'db-2', os: 'Linux', capabilities: ['posix-shell'], labels: { env: 'prod', role: 'db' }, createdAt: '', lastSeenAt: '' } } as unknown as ReturnType<typeof h.computers.get> & object)
  h.runners = hub.forOwner('alice', (r) => r.owner!)
  assert.match(h.renderSystemPrompt(), /- db-2 \[offline\]: db-2 \(Linux\), capabilities: posix-shell, labels: env=prod, role=db/)
})
