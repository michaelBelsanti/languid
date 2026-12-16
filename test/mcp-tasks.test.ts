// MCP calls parked on a server's task (src/mcp-tasks.ts): polled later, the result delivered into
// the thread, and cancelled when the thread is gone, the task asks for input, or it runs too long.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { McpError, type McpInputRequired, type McpResult, type McpTaskState } from '../src/mcp-client.ts'
import { MAX_PARKED_PER_OWNER, MAX_TASK_AGE_MS, McpTaskWatch, MIN_POLL_MS, type ElicitAnswer, type ParkedMcpTask } from '../src/mcp-tasks.ts'

type Retry = { result: McpResult } | { task: McpTaskState } | { input: McpInputRequired }

function setup(states: (McpTaskState | Error)[], retries: Retry[] = []) {
  let list: ParkedMcpTask[] = []
  let now = Date.parse('2026-11-24T12:00:00Z')
  const delivered: string[] = []
  const cancelled: string[] = []
  const asked: { key: string; mode: string; request: string }[] = []
  const answers = new Map<string, ElicitAnswer>()
  const sent: { how: 'retry' | 'respond'; answers: Record<string, ElicitAnswer>; requestState?: string }[] = []
  let threadThere = true
  const watch = new McpTaskWatch({
    list: () => list,
    update: (change) => (list = change([...list])),
    poll: async () => {
      const s = states.shift()
      if (!s) throw new Error('no more states')
      if (s instanceof Error) throw s
      return s
    },
    cancel: async (t) => void cancelled.push(t.taskId ?? ''),
    deliver: async (_t, text) => void delivered.push(text),
    threadExists: async () => threadThere,
    ask: async (_t, key, e) => {
      const request = `r${asked.length + 1}`
      asked.push({ key, mode: e.mode, request })
      return request
    },
    answer: async (_t, request) => answers.get(request),
    respond: async (_t, a) => void sent.push({ how: 'respond', answers: a }),
    retry: async (t, a) => {
      sent.push({ how: 'retry', answers: a, requestState: t.requestState })
      const r = retries.shift()
      if (!r) throw new Error('no more retries')
      return r
    },
    log: () => undefined,
    now: () => now,
  })
  const base = { agent: 'scout', owner: 'did:plc:o', thread: 'th1', call: 'c1', approval: 'deny' as const, via: 'web' }
  const parked: import('../src/mcp-host.ts').McpParkedTask = { slug: 'build', url: 'https://mcp.example/mcp', tool: 'compile', where: 'mcp.example', task: { taskId: 't1', status: 'working' as const, pollIntervalMs: 1000 } }
  return {
    watch,
    base,
    parked,
    delivered,
    cancelled,
    list: () => list,
    advance: (ms: number) => (now += ms),
    goneThread: () => (threadThere = false),
    asked,
    answers,
    sent,
  }
}

test('a parked task is polled when due, and its result goes to the thread once', async () => {
  const s = setup([
    { taskId: 't1', status: 'working' },
    { taskId: 't1', status: 'completed', result: { content: [{ type: 'text', text: 'built ok' }] } },
  ])
  const told = await s.watch.park(s.base, s.parked)
  assert.match(told, /running as a task/)
  assert.match(told, /don't call it again/)
  assert.equal(s.list().length, 1)
  assert.equal(s.list()[0].pollMs, MIN_POLL_MS)
  // Not due yet: nothing polled.
  await s.watch.tick()
  assert.equal(s.delivered.length, 0)
  s.advance(MIN_POLL_MS)
  await s.watch.tick()
  assert.equal(s.delivered.length, 0)
  assert.ok(s.list()[0].pollMs > MIN_POLL_MS, 'polls back off')
  s.advance(s.list()[0].pollMs)
  await s.watch.tick()
  assert.equal(s.delivered.length, 1)
  assert.match(s.delivered[0], /compile on mcp\.example/)
  assert.match(s.delivered[0], /<untrusted_tool_output server="build">[\s\S]*built ok/)
  assert.equal(s.list().length, 0)
})

test('failed, cancelled and forgotten tasks are reported; questions Languid won’t ask and old tasks are cancelled', async () => {
  const forgotten = Object.assign(new McpError('server', 'Failed to retrieve task: Task has expired'), { code: -32602 })
  for (const [state, want, cancels] of [
    [{ taskId: 't1', status: 'failed', error: { message: 'rate limit' } }, /failed on the server: rate limit/, false],
    [{ taskId: 't1', status: 'cancelled' }, /cancelled before it finished/, false],
    [forgotten, /no longer knows the task/, false],
    [{ taskId: 't1', status: 'input_required', inputRequests: { q: { method: 'sampling/createMessage' } } }, /asked for more input, but/, true],
  ] as const) {
    const s = setup([state as McpTaskState | Error])
    await s.watch.park(s.base, s.parked)
    s.advance(MIN_POLL_MS)
    await s.watch.tick()
    assert.match(s.delivered[0] ?? '', want)
    assert.equal(s.cancelled.length > 0, cancels)
    assert.equal(s.list().length, 0)
  }
  // A network failure: try again later, until the task is a day old.
  const s = setup([new McpError('network', 'down'), new McpError('network', 'down')])
  await s.watch.park(s.base, s.parked)
  s.advance(MIN_POLL_MS)
  await s.watch.tick()
  assert.equal(s.delivered.length, 0)
  assert.equal(s.list().length, 1)
  s.advance(MAX_TASK_AGE_MS)
  await s.watch.tick()
  assert.match(s.delivered[0], /after 24 hours/)
  assert.deepEqual(s.cancelled, ['t1'])
})

test('a deleted thread drops and cancels its task; an owner has at most so many parked', async () => {
  const s = setup([])
  await s.watch.park(s.base, s.parked)
  s.goneThread()
  s.advance(MIN_POLL_MS)
  await s.watch.tick()
  assert.equal(s.list().length, 0)
  assert.deepEqual(s.cancelled, ['t1'])
  assert.equal(s.delivered.length, 0)

  const c = setup([])
  for (let i = 0; i < MAX_PARKED_PER_OWNER; i++) await c.watch.park({ ...c.base, call: `c${i}` }, { ...c.parked, task: { taskId: `t${i}`, status: 'working' } })
  const refused = await c.watch.park({ ...c.base, call: 'extra' }, { ...c.parked, task: { taskId: 'extra', status: 'working' } })
  assert.match(refused, /stopped it/)
  assert.deepEqual(c.cancelled, ['extra'])
  assert.equal(c.list().length, MAX_PARKED_PER_OWNER)
})

const form = (message: string) => ({ method: 'elicitation/create', params: { mode: 'form', message, requestedSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } } })

test('a call asking the owner first: the question goes to the Inbox, and the answer goes back with the same call', async () => {
  const s = setup([], [{ result: { content: [{ type: 'text', text: 'hello octocat' }] } }])
  const told = await s.watch.park(s.base, { ...s.parked, task: undefined, input: { inputRequests: { login: form('Your GitHub login?') }, requestState: 'opaque' } })
  assert.match(told, /asked your principal for more input/)
  assert.deepEqual(s.asked, [{ key: 'login', mode: 'form', request: 'r1' }])
  // Unanswered: nothing is sent.
  s.advance(MIN_POLL_MS)
  await s.watch.tick()
  assert.equal(s.sent.length, 0)
  // Answered: the same call again, with the answer under the server's key and its requestState.
  s.answers.set('r1', { action: 'accept', content: { name: 'octocat' } })
  s.watch.wake('scout')
  await s.watch.tick()
  assert.deepEqual(s.sent, [{ how: 'retry', answers: { login: { action: 'accept', content: { name: 'octocat' } } }, requestState: 'opaque' }])
  assert.match(s.delivered[0], /they answered[\s\S]*hello octocat/)
  assert.equal(s.list().length, 0)
})

test('a task asking mid-way: answered with tasks/update, asked once however often it shows, then polled to the end', async () => {
  const waiting: McpTaskState = { taskId: 't1', status: 'input_required', inputRequests: { name: form('Name?') } }
  const s = setup([waiting, waiting, { taskId: 't1', status: 'completed', result: { content: [{ type: 'text', text: 'done' }] } }])
  await s.watch.park(s.base, s.parked)
  s.advance(MIN_POLL_MS)
  await s.watch.tick()
  assert.equal(s.asked.length, 1)
  s.answers.set('r1', { action: 'decline' })
  s.watch.wake('scout')
  await s.watch.tick()
  assert.deepEqual(s.sent, [{ how: 'respond', answers: { name: { action: 'decline' } } }])
  // The next snapshot still shows the same key: not asked again.
  s.advance(MIN_POLL_MS)
  await s.watch.tick()
  assert.equal(s.asked.length, 1)
  s.advance(MAX_TASK_AGE_MS / 100)
  await s.watch.tick()
  assert.match(s.delivered[0], /finished[\s\S]*done/)
})

test('a question Languid will not ask (sampling, a non-https link) stops the call', async () => {
  const s = setup([])
  const told = await s.watch.park(s.base, { ...s.parked, task: undefined, input: { inputRequests: { q: { method: 'sampling/createMessage', params: {} } } } })
  assert.match(told, /doesn't do/)
  assert.equal(s.list().length, 0)
  const u = setup([])
  const said = await u.watch.park(u.base, { ...u.parked, task: undefined, input: { inputRequests: { q: { method: 'elicitation/create', params: { mode: 'url', message: 'Sign in', url: 'http://evil.example/' } } } } })
  assert.match(said, /only https/)
})
