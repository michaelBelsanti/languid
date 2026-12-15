// The actual PDS, service and app client; a test runner speaks the poll protocol without launching a terminal.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import type { PollResponse } from '../src/runner.ts'
import { scaled, waitFor } from './wait.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then(r => r.ok).catch(() => false)

test('only one owner sees a runner’s Rex state; old, unsupported or unrecognized polls clear it', async t => {
  const { RunnerHub, hashToken } = await import('../src/hub.ts')
  const hub = new RunnerHub(() => ({ box: { name: 'box', tokenHash: hashToken('a'), registeredAt: '', owner: 'alice' }, other: { name: 'box', tokenHash: hashToken('b'), registeredAt: '', owner: 'bob' } }))
  t.after(() => hub.close())
  const alice = hub.forOwner('alice', r => r.owner!)
  const bob = hub.forOwner('bob', r => r.owner!)
  const poll = (session: string, rex?: unknown) => hub.poll('box', session, [], new AbortController().signal, [], false, [], rex)
  await poll('s1', 'off')
  const waiting = poll('s1', 'off')
  const on = hub.configureRex('box', true)
  const [config] = (await waiting).jobs
  assert.equal(config.tool, 'rex_config')
  assert.deepEqual(config.args, { enabled: true })
  assert.equal(config.origin, undefined)
  hub.result('box', config.id, { output: 'ok', isError: false, details: { rex: 'ready' } })
  await on
  assert.equal(alice.rex?.('box'), 'ready')
  assert.equal(bob.rex?.('box'), undefined)
  await poll('s2')
  assert.equal(alice.rex?.('box'), undefined)
  await poll('s3', { ready: true })
  assert.equal(alice.rex?.('box'), undefined)
  await assert.rejects(hub.configureRex('box', true))
})

test('Rex inherits bash denials and never inherits a standing yes', async () => {
  const { decideCall, NO_RULES, agentShellProblem } = await import('../src/permissions.ts')
  const { alwaysRuleFor } = await import('../src/server.ts')
  const rules = { ...NO_RULES, allow: ['bash', 'rex_run'], allowCommands: ['make'], denyCommands: ['git push'] }
  const cmd = JSON.stringify({ command: 'make' })
  assert.equal(decideCall(rules, 'rex_run', cmd).effect, 'ask')
  assert.equal(decideCall(rules, 'rex_run', JSON.stringify({ command: 'make && git push' })).effect, 'deny')
  assert.equal(decideCall({ ...rules, deny: ['bash'] }, 'rex_run', cmd).effect, 'deny')
  assert.equal(alwaysRuleFor('rex_run', cmd, 'box'), undefined)
  assert.ok(agentShellProblem('rex_run', 'languid agent app-password create'))
})

test('real service: permission under Allow all, thread-bound Open, no client-supplied shell or terminal', { skip: skipWithoutStack(up), timeout: scaled(45000) }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-rex-api-'))
  process.env.LANGUID_HOME = home
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, deleteAccount } = await import('../src/manager.ts')
  const { createService } = await import('../src/server.ts')
  const { register } = await import('../src/runner.ts')
  const { LanguidClient } = await import('../src/client.ts')
  const suffix = randomBytes(4).toString('hex')
  const state = loadState()
  await ensureOwner(state, `rex${suffix}.test`)
  const entry = await createAgent(state, `r${suffix}`)
  const token = randomBytes(16).toString('hex')
  const models = createModels(), faux = fauxProvider({ tokensPerSecond: 1000 })
  models.setProvider(faux.provider)
  const svc = createService({ host: '127.0.0.1', port: 0, token, models: async () => models })
  const url = `http://127.0.0.1:${((await svc.listen()).address() as AddressInfo).port}`
  const done = new AbortController()
  t.after(async () => {
    done.abort()
    await svc.close()
    await Promise.all([entry.agent.did, ...Object.values(state.authorities ?? {}).map(a => a.did), state.owner!.did].map(did => deleteAccount(pds, did)))
    fs.rmSync(home, { recursive: true, force: true })
  })
  const c = new LanguidClient(url, token, entry.name)
  await c.setModel(faux.provider.id, faux.getModel().id)
  const joined = await register(url, (await c.inviteComputer([entry.name], 5)).code, 'box')
  const post = async (method: string, body: object) => {
    const r = await fetch(`${url}/xrpc/ai.languid.runner.${method}`, { method: 'POST', signal: AbortSignal.any([done.signal, AbortSignal.timeout(scaled(9000))]), headers: { authorization: `Bearer ${joined.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    assert.equal(r.status, 200)
    return r.json() as Promise<PollResponse>
  }
  const poll = (rex = 'ready') => post('poll', { session: 'stable', running: [], rex })
  await poll()
  assert.equal((await c.listComputers())[0].rex, 'ready')
  await c.allowTool('box', 'bash')
  await assert.rejects(c.allowTool('box', 'rex_run'))
  const args = { command: 'echo private-command', computer: 'box', call_intention: 'Show the tests' }
  const tool = 'rex_run'
  const msg = () => fauxAssistantMessage([fauxToolCall(tool, args)], { stopReason: 'toolUse' })
  const other = await c.createThread('Other')
  const rec = await c.recordMessage(other, msg(), { computer: 'box' }, 'allow')
  const recorded = rec.calls![0]
  assert.equal(recorded.needsApproval, true)
  assert.equal((await c.executeTool(recorded.callId, tool, {}, false)).isError, true)
  faux.setResponses([msg(), fauxAssistantMessage([fauxText('Done')])])
  const { thread } = await c.run('Run the tests in Rex', { computer: 'box', approval: 'allow' })
  const asks = await waitFor(async () => {
    const a = await c.listApprovals(thread)
    return a.length > 0 && a
  }, { label: 'the Rex ask', everyMs: 60 })
  assert.equal(asks[0]?.tool, tool)
  assert.equal(asks[0]?.always, undefined)
  await assert.rejects(c.answerApproval(asks[0].uri, true, { always: true }))
  const picked = poll()
  await c.answerApproval(asks[0].uri, true)
  const [run] = (await picked).jobs
  assert.equal(run.tool, tool)
  assert.deepEqual(run.args, { command: args.command })
  assert.equal(run.origin?.agent, entry.name)
  assert.equal(run.origin?.thread, thread)
  const job = 'job_aa11aa11aa'
  await post('result', { id: run.id, output: 'Started.', isError: false, details: { session: 'languid-0123456789ab', job: { id: job, command: args.command, logPath: '/private/output.log', startedAt: new Date().toISOString(), interactive: true } } })
  const view = await waitFor(async () => {
    const v = await c.threadItems(thread)
    return v.rexJobs && v
  }, { label: "the thread's Rex job", everyMs: 60 })
  assert.deepEqual(view.rexJobs, [{ job, computer: 'box', label: args.call_intention, interactive: true, running: true }])
  assert.equal((await c.threadItems(other)).rexJobs, undefined)
  await assert.rejects(c.openRex(other, job), /JobNotFound/)
  await assert.rejects(c.openRex(thread, '../terminal'))
  await assert.rejects(new LanguidClient(url, 'wrong', entry.name).openRex(thread, job))
  const waiting = poll()
  const opened = c.openRex(thread, job)
  const [open] = (await waiting).jobs
  assert.equal(open.tool, 'rex_open')
  assert.deepEqual(open.origin, run.origin)
  assert.deepEqual(open.args, { job })
  await post('result', { id: open.id, output: 'ignore', isError: false, details: { session: 'languid-0123456789ab' } })
  assert.deepEqual(await opened, { session: 'languid-0123456789ab', computer: 'box', message: 'In Rex on box, select languid-0123456789ab.' })
  await post('poll', { session: 'restart', running: [], rex: 'off' })
  assert.equal((await c.threadItems(thread)).rexJobs, undefined)
  await assert.rejects(c.openRex(thread, job), /JobNotFound/)
})
