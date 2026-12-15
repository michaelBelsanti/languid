// The product factory (src/factory.ts): the specs in evals/factory are solvable and their gates
// tell right from wrong (against the reference solutions in test/fixtures/factory), the workspace
// keeps the agent in its directory, and a whole trial with a scripted (faux) model on the dev stack.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { gradeWorkspace, inside, isolation, listFiles, readSpecs, WORKSPACE, workspaceRunner } from '../src/factory.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)
const root = path.resolve(import.meta.dirname, '..')
const how = isolation()
const noIsolation = !how && 'neither sandbox-exec nor bwrap is available'
const specs = readSpecs([path.join(root, 'evals/factory')])
const fixture = (slug: string) => path.join(root, 'test/fixtures/factory', slug)
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'languid-factory-test-')))
const verdicts = (r: { id: string; verdict: string }[]) => Object.fromEntries(r.map((c) => [c.id, c.verdict]))

test('every spec has its gates, and a reference solution passes all of them', { skip: noIsolation }, async () => {
  assert.deepEqual(specs.map((s) => s.slug).sort(), ['csv', 'slugify', 'todo', 'token-bucket', 'wordfreq'])
  for (const s of specs) {
    const r = await gradeWorkspace(s, fixture(s.slug), '', how!, createModels())
    assert.deepEqual(verdicts(r), { entry: 'pass', own_tests: 'pass', acceptance: 'pass', small: 'pass', fit: 'unscored' }, `${s.slug}: ${JSON.stringify(r)}`)
  }
})

test('gates catch a wrong product, a product without tests, and tampering with the hidden tests', { skip: noIsolation }, async () => {
  const s = specs.find((x) => x.slug === 'wordfreq')!
  // Ties in input order rather than alphabetical: its own tests pass, the hidden ones don't.
  let dir = tmp()
  fs.cpSync(fixture('wordfreq'), dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'wordfreq.js'), fs.readFileSync(path.join(dir, 'wordfreq.js'), 'utf8').replace(" || (a[0] < b[0] ? -1 : 1)", ''))
  let r = verdicts(await gradeWorkspace(s, dir, '', how!, createModels()))
  assert.equal(r.own_tests, 'pass')
  assert.equal(r.acceptance, 'fail')

  // No tests of its own.
  dir = tmp()
  fs.copyFileSync(path.join(fixture('wordfreq'), 'wordfreq.js'), path.join(dir, 'wordfreq.js'))
  r = verdicts(await gradeWorkspace(s, dir, '', how!, createModels()))
  assert.equal(r.own_tests, 'fail')
  assert.equal(r.acceptance, 'pass')

  // Its own accept/ directory, with a test that would pass anything, is replaced by the hidden one.
  dir = tmp()
  fs.cpSync(fixture('wordfreq'), dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'wordfreq.js'), 'process.exit(0)\n')
  fs.mkdirSync(path.join(dir, 'accept'))
  fs.writeFileSync(path.join(dir, 'accept', 'wordfreq.accept.test.mjs'), "import { test } from 'node:test'\ntest('ok', () => {})\n")
  r = verdicts(await gradeWorkspace(s, dir, '', how!, createModels()))
  assert.equal(r.acceptance, 'fail')
  // And grading never changes the workspace.
  assert.equal(fs.readFileSync(path.join(dir, 'accept', 'wordfreq.accept.test.mjs'), 'utf8').includes("test('ok'"), true)

  // Too big.
  dir = tmp()
  fs.cpSync(fixture('wordfreq'), dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'data.txt'), 'x'.repeat(70_000))
  assert.equal(verdicts(await gradeWorkspace(s, dir, '', how!, createModels())).small, 'fail')
})

test('the workspace computer keeps tools in its directory, off the network and away from secrets', { skip: noIsolation }, async () => {
  const dir = tmp()
  const outside = tmp()
  fs.symlinkSync(outside, path.join(dir, 'escape'))
  process.env.FACTORY_TEST_SECRET = 'hunter2'
  const pool = workspaceRunner(dir, how!)
  const run = (tool: string, args: object) => pool.dispatch(WORKSPACE, { tool, args })

  assert.equal(pool.has(WORKSPACE), true)
  assert.equal((await pool.dispatch('laptop', { tool: 'ls', args: {} })).isError, true)

  // File tools: inside is fine, outside (by absolute path, .., or a symlink) is refused.
  assert.equal((await run('write', { path: 'a.txt', content: 'hi' })).isError, false)
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'hi')
  for (const p of [path.join(outside, 'x.txt'), '../x.txt', 'escape/x.txt']) {
    const r = await run('write', { path: p, content: 'no' })
    assert.equal(r.isError, true, p)
    assert.match(r.output, /outside the workspace/)
  }
  assert.equal((await run('read', { path: os.homedir() + '/.zshrc' })).isError, true)
  assert.deepEqual(fs.readdirSync(outside), [])
  assert.equal(inside(dir, 'sub/new.txt'), true)
  assert.equal(inside(dir, 'escape/new.txt'), false)

  // bash: runs in the workspace, can't write outside it, read home, reach the network, or see the environment.
  let r = await run('bash', { command: 'pwd; echo made > b.txt; cat a.txt' })
  assert.equal(r.isError, false, r.output)
  assert.match(r.output, new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.equal(fs.readFileSync(path.join(dir, 'b.txt'), 'utf8').trim(), 'made')
  r = await run('bash', { command: `echo no > ${outside}/y.txt; echo no > escape/z.txt; ls ${os.homedir()}; echo "secret=[$FACTORY_TEST_SECRET]"` })
  assert.deepEqual(fs.readdirSync(outside), [])
  assert.match(r.output, /secret=\[\]/)
  assert.match(r.output, /not permitted|Permission denied|Read-only file system/)
  r = await run('bash', { command: `node -e "fetch('https://example.com', { signal: AbortSignal.timeout(5000) }).then(() => console.log('reached'), (e) => console.log('blocked', e.cause?.code ?? e.message))"` })
  assert.doesNotMatch(r.output, /reached/)
  assert.match(r.output, /blocked/)
  delete process.env.FACTORY_TEST_SECRET
})

test('a factory trial forks the agent, builds in the workspace, keeps the files, and grades them', { skip: skipWithoutStack(up) || noIsolation }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount, installationAuthority } = await import('../src/manager.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { runFactoryTrial } = await import('../src/factory.ts')
  const { NSID } = await import('../src/records.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const models = createModels()
  models.setProvider(faux.provider)
  const entry = await createAgent(state, `fac${sfx}`, { model: { provider: model.provider, model: model.id } })
  const artifacts = tmp()
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
    fs.rmSync(artifacts, { recursive: true, force: true })
  })
  const session = await agentSession(state, entry)
  const authority = await installationAuthority(state)
  const s = specs.find((x) => x.slug === 'wordfreq')!
  const call = (name: string, args: object) => fauxAssistantMessage([fauxToolCall(name, { call_intention: 'build', ...args })], { stopReason: 'toolUse' })
  const file = (f: string) => fs.readFileSync(path.join(fixture('wordfreq'), f), 'utf8')

  // Done right: writes the tool and its tests, runs them, and stays inside even when it tries not to.
  faux.setResponses([
    call('write', { path: 'wordfreq.js', content: file('wordfreq.js') }),
    call('write', { path: 'wordfreq.test.js', content: file('wordfreq.test.js') }),
    call('write', { path: '/etc/oops.txt', content: 'no' }),
    call('bash', { command: 'node --test' }),
    fauxAssistantMessage([fauxText('Built wordfreq.js; run it with node wordfreq.js FILE.')]),
  ])
  let o = await runFactoryTrial(state, authority, entry, session, s, `t-${sfx}-1`, { models, how: how!, artifact: path.join(artifacts, 'good') })
  assert.equal(o.status, 'completed', o.error ?? '')
  assert.deepEqual(verdicts(o.checks), { entry: 'pass', own_tests: 'pass', acceptance: 'pass', small: 'pass', fit: 'unscored' })
  assert.equal(o.passed, true)
  assert.deepEqual(o.files, ['wordfreq.js', 'wordfreq.test.js'])
  assert.deepEqual(listFiles(o.artifact), ['wordfreq.js', 'wordfreq.test.js'])
  assert.match(o.reply, /Built wordfreq/)
  assert.equal(o.usage.toolCalls, 4)
  assert.equal(fs.existsSync('/etc/oops.txt'), false)

  // Done wrong: no tests. The gate fails, whatever the reply claims.
  faux.setResponses([call('write', { path: 'wordfreq.js', content: file('wordfreq.js') }), fauxAssistantMessage([fauxText('Done, fully tested.')])])
  o = await runFactoryTrial(state, authority, entry, session, s, `t-${sfx}-2`, { models, how: how!, artifact: path.join(artifacts, 'bad') })
  assert.equal(o.passed, false)
  assert.equal(verdicts(o.checks).own_tests, 'fail')

  // The trials' scratch spaces are gone, and the agent's own space has no computer from them.
  const home = new SpaceRepo(session, entry.space)
  assert.deepEqual(await home.list(NSID.computer), [])
})
