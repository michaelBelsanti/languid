import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import languid from '../packages/pi-languid/index.ts'

// Real extension and client against a fake service. No local command or user session.
async function attach(t: TestContext) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-rex-pi-'))
  const before = process.env
  process.env = { ...before, LANGUID_HOME: home, LANGUID_SERVER: 'https://fake.invalid', LANGUID_SERVER_TOKEN: 'fake-session' }
  t.after(() => { process.env = before; fs.rmSync(home, { recursive: true, force: true }) })
  const hooks = new Map<string, (event: unknown, ctx: unknown) => Promise<unknown>>()
  let picker!: (args: string, ctx: unknown) => Promise<void>
  let execute!: (id: string, args: unknown, signal: undefined, update: undefined, ctx: unknown) => Promise<unknown>
  const noop = () => undefined
  languid({
    registerFlag: noop, setModel: noop, registerProvider: noop, unregisterProvider: noop, setActiveTools: noop, getActiveTools: () => [],
    getFlag: (flag: string) => flag === 'languid' ? 'scout' : flag === 'languid-yes',
    registerTool: (tool: { name: string; execute: typeof execute }) => { if (tool.name === 'rex_run') execute = tool.execute },
    registerCommand: (name: string, command: { handler: typeof picker }) => { if (name === 'rex') picker = command.handler },
    on: (name: string, handler: (event: unknown, ctx: unknown) => Promise<unknown>) => hooks.set(name, handler),
  } as unknown as Parameters<typeof languid>[0])
  const notices: string[] = []
  const ctx = {
    hasUI: false, mode: 'rpc', isIdle: () => false, modelRegistry: { find: () => ({}) },
    sessionManager: { getEntries: () => [{ type: 'custom', customType: 'languid-thread', data: { agent: 'scout', thread: 'th1' } }] },
    ui: { notify: (s: string) => notices.push(s), select: async (_title: string, _rows: string[], _opts?: { blockedKind: string }): Promise<string | undefined> => undefined },
  }
  const requests: { nsid: string; method: string; input: Record<string, unknown> }[] = []
  const answers: Record<string, unknown> = {
    'agent.describe': { computers: ['box'], threads: [{ rkey: 'th1' }], model: { provider: 'test', id: 'fake' } },
    'model.list': { models: [] },
    'thread.getItems': { items: [] },
    'thread.openRex': { session: 'languid-1234', computer: 'box', message: 'Select languid-1234 in Rex.' },
    'tool.execute': { output: 'Started.', isError: false },
  }
  t.mock.method(globalThis, 'fetch', async (address: string | URL, init: RequestInit) => {
    const url = new URL(address)
    assert.equal(url.origin, 'https://fake.invalid')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fake-session')
    const nsid = url.pathname.replace('/xrpc/ai.languid.', '')
    const input = init.body ? JSON.parse(String(init.body)) : Object.fromEntries(url.searchParams)
    requests.push({ nsid, method: init.method ?? 'GET', input })
    assert.ok(nsid in answers, `unexpected request: ${nsid}`)
    return Response.json(answers[nsid])
  })
  const fire = (name: string, event: unknown = {}) => hooks.get(name)!(event, ctx)
  await fire('session_start')
  assert.deepEqual(notices, [])
  t.after(async () => { await fire('session_shutdown') })
  ctx.hasUI = true
  requests.length = 0
  return { requests, answers, notices, fire, ctx, execute, pick: () => picker('ignored-user-supplied-job', ctx) }
}

test('/rex only opens the selected service job on the attached thread, escaping terminal controls', async (t) => {
  const { requests, answers, notices, fire, ctx, pick } = await attach(t)
  await pick()
  assert.match(notices.at(-1)!, /No jobs/)
  assert.deepEqual(requests, [{ nsid: 'thread.getItems', method: 'GET', input: { agent: 'scout', thread: 'th1' } }])
  const job = { computer: 'box', label: 'Check\x1b]52;\x07\u202e', interactive: true, running: true }
  answers['thread.getItems'] = { items: [], rexJobs: [{ ...job, job: 'job_first' }, { ...job, job: 'job_second' }] }
  await pick() // Escape
  ctx.ui.select = async (_title, rows) => {
    assert.notEqual(rows[0], rows[1])
    assert.doesNotMatch(rows[1], /[\p{Cc}\p{Cf}]/u)
    assert.match(rows[1], /box.*Interactive.*Running/)
    return rows[1]
  }
  await pick()
  assert.deepEqual(requests.at(-1), { nsid: 'thread.openRex', method: 'POST', input: { agent: 'scout', thread: 'th1', job: 'job_second' } })
  assert.equal(notices.at(-1), 'Select languid-1234 in Rex.')
  ctx.ui.select = async (_title, rows) => { await fire('session_shutdown'); return rows[0] }
  await pick()
  assert.equal(requests.filter((r) => r.method === 'POST').length, 1)
})

test('rex_run asks once per command even under Allow all; blocked and headless calls stay blocked', async (t) => {
  const { requests, answers, fire, ctx, execute } = await attach(t)
  const input = { call_intention: 'Test', command: 'npm test\x1b[2J', computer: 'box' }
  const tool = 'rex_run'
  answers['message.record'] = { calls: ['blocked', 'first', 'second'].map((callId) => ({ callId, tool, computer: 'box', needsApproval: true, blocked: callId === 'blocked' ? 'Never' : undefined })) }
  await fire('message_end', { message: { role: 'assistant' } })
  const ask = (toolCallId: string) => fire('tool_call', { toolName: tool, toolCallId, input })
  assert.deepEqual(await ask('blocked'), { block: true, reason: 'Never' })
  ctx.hasUI = false
  assert.ok(await ask('first'))
  ctx.hasUI = true
  let prompts = 0
  ctx.ui.select = async (title, rows, opts) => {
    assert.match(title, /Rex.*box.*npm test/s)
    assert.ok(!title.includes('\x1b'))
    assert.deepEqual(rows, ['Deny', 'Allow once'])
    assert.equal(opts?.blockedKind, 'permission')
    return ++prompts === 1 ? 'Allow once' : undefined
  }
  assert.equal(await ask('first'), undefined)
  await execute('first', input, undefined, undefined, ctx)
  assert.deepEqual(requests.at(-1), { nsid: 'tool.execute', method: 'POST', input: { agent: 'scout', callId: 'first', tool, args: input, approved: true } })
  assert.ok(await ask('second'))
  assert.equal(prompts, 2)
  assert.deepEqual(requests.map((r) => r.nsid), ['message.record', 'tool.execute'])
})
