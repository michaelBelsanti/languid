// `languid acp`: src/acp.ts driven by an ACP client over a paired NDJSON stream, against a fake Languid
// service whose runs are scripted one step per getRun. No network, no model.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { client as acpClient, ndJsonStream, type ClientContext, type RequestPermissionRequest, type RequestPermissionResponse, type SessionNotification } from '@agentclientprotocol/sdk'
import { serveAcp, SignInNeeded, toolKind, promptInput, workdir, type AcpClient } from '../src/acp.ts'
import type { AgentInfo, ApprovalMode, ApprovalRequestView, RunEvent, RunStatus } from '../src/client.ts'

/** The client's folder: one that exists here, as an editor's open project does. */
const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'languid-acp-')))
test.after(() => fs.rmSync(WORK, { recursive: true, force: true }))

type NewEvent = RunEvent extends infer E ? (E extends RunEvent ? Omit<E, 'seq'> : never) : never

interface FakeRun {
  id: string
  thread: string
  events: RunEvent[]
  partial?: string
  status: RunStatus['status']
  error?: string
  stopped?: boolean
  /** One step per getRun; a step that returns false waits for the next getRun. */
  steps: ((r: FakeRun) => boolean | void)[]
}

/** A fake Languid service: the LanguidClient methods src/acp.ts calls, with scripted runs. */
class FakeLanguid {
  calls: { method: string; args: unknown[] }[] = []
  runs = new Map<string, FakeRun>()
  approval: ApprovalMode = 'auto'
  model = { provider: 'faux', id: 'faux-1' }
  reasoning = 'medium'
  /** Each model's reasoning levels, as ai.languid.model.picker lists them (none: the model doesn't reason). */
  levels: Record<string, string[]> = { 'faux-1': ['off', 'low', 'medium', 'high', 'xhigh'] }
  /** The steps of the next run started. */
  next: FakeRun['steps'] = []
  answers = new Map<string, { approved: boolean; always?: boolean }>()
  context: unknown[] = []
  private n = 0

  push(r: FakeRun, e: NewEvent) {
    r.events.push({ seq: r.events.length, ...e } as RunEvent)
  }

  get client(): AcpClient {
    const self = this
    const note = (method: string, ...args: unknown[]) => self.calls.push({ method, args })
    const api = {
      async describe() {
        note('describe')
        return { name: 'scout', handle: 'scout.test', model: { ...self.model, reasoning: self.reasoning }, computers: ['laptop'], approval: self.approval } as unknown as AgentInfo
      },
      async listModels() {
        return [
          { provider: 'faux', id: 'faux-1', name: 'Faux One' },
          { provider: 'faux', id: 'faux-2', name: 'Faux Two' },
        ]
      },
      async modelPicker() {
        const levels = self.levels[self.model.id]
        return { current: { ...self.model, name: self.model.id, reasoning: self.reasoning, ...(levels ? { levels } : {}) }, groups: [] }
      },
      async setModel(provider: string, model: string) {
        note('setModel', provider, model)
        self.model = { provider, id: model }
        return {}
      },
      async setReasoning(reasoning: string) {
        note('setReasoning', reasoning)
        self.reasoning = reasoning
        return {}
      },
      async setApproval(mode: ApprovalMode) {
        note('setApproval', mode)
        self.approval = mode
        return { approval: mode }
      },
      async run(prompt: string, opts: Record<string, unknown> = {}) {
        note('run', prompt, opts)
        const id = `run${++self.n}`
        const thread = (opts.thread as string | undefined) ?? 'th1'
        self.runs.set(id, { id, thread, events: [], status: 'running', steps: self.next })
        self.next = []
        return { run: id, thread, accepted: 'started', since: 0, message: 'at://x' }
      },
      async getRun(run: string, since = 0) {
        const r = self.runs.get(run)!
        if (r.status === 'running') {
          const step = r.steps[0]
          if (!step) r.status = 'done'
          else if (step(r) !== false) r.steps.shift()
        }
        return { run: r.id, agent: 'scout', thread: r.thread, status: r.status, error: r.error, partial: r.partial, stopped: r.stopped, events: r.events.slice(since), next: r.events.length, startedAt: '' }
      },
      async stopRun(run: string) {
        note('stopRun', run)
        const r = self.runs.get(run)!
        r.status = 'done'
        r.stopped = true
        return { stopped: true }
      },
      async listApprovals(thread?: string) {
        note('listApprovals', thread)
        return [] as ApprovalRequestView[]
      },
      async answerApproval(request: string, approved: boolean, opts: { always?: boolean } = {}) {
        note('answerApproval', request, approved, opts)
        self.answers.set(request, { approved, always: opts.always })
        return {}
      },
      async compact(thread: string, opts: Record<string, unknown> = {}) {
        note('compact', thread, opts)
        return { compacted: true, tokensBefore: 12000, tokensAfter: 3000 }
      },
      async getContext(thread: string) {
        note('getContext', thread)
        return self.context
      },
      async listThreads() {
        return [{ rkey: 'th9', title: 'old', name: 'An old chat', named: true, createdAt: '', updatedAt: '2026-12-01T00:00:00.000Z', messages: 2, preview: '' }]
      },
    }
    return api as unknown as AcpClient
  }
}

/** An ACP client connected to src/acp.ts through NDJSON byte streams, recording what it's sent. */
function connect(fake: FakeLanguid | undefined, opts: { permission?: (p: RequestPermissionRequest, signal: AbortSignal) => Promise<RequestPermissionResponse>; computer?: string } = {}) {
  const toAgent = new TransformStream<Uint8Array, Uint8Array>()
  const toClient = new TransformStream<Uint8Array, Uint8Array>()
  const updates: SessionNotification['update'][] = []
  const permissions: RequestPermissionRequest[] = []
  void serveAcp(ndJsonStream(toClient.writable, toAgent.readable), {
    connect: async () => {
      if (!fake) throw new SignInNeeded('not signed in; run: languid login')
      return { client: fake.client, computer: opts.computer }
    },
    pollMs: 1,
    version: '9.9.9',
    readFile: () => 'old content\n',
  })
  const app = acpClient({ name: 'test' })
    .onNotification('session/update', ({ params }) => {
      updates.push(params.update)
    })
    .onRequest('session/request_permission', async ({ params, signal }) => {
      permissions.push(params)
      if (!opts.permission) return { outcome: { outcome: 'cancelled' } }
      return opts.permission(params, signal)
    })
  const conn = app.connect(ndJsonStream(toAgent.writable, toClient.readable))
  const agent: ClientContext = conn.agent
  return { agent, updates, permissions, close: () => conn.close() }
}

const settle = () => new Promise((r) => setTimeout(r, 20))
const text = (updates: SessionNotification['update'][], kind = 'agent_message_chunk') =>
  updates.flatMap((u) => (u.sessionUpdate === kind && 'content' in u && !Array.isArray(u.content) && u.content?.type === 'text' ? [u.content.text] : [])).join('')
const init = (agent: ClientContext, terminal = true) => agent.request('initialize', { protocolVersion: 1, clientCapabilities: { auth: { terminal } } })

test('initialize: protocol 1, loadSession, images and embedded context, and languid login as Terminal Auth', async () => {
  const c = connect(new FakeLanguid())
  const r = await init(c.agent)
  assert.equal(r.protocolVersion, 1)
  assert.equal(r.agentCapabilities?.loadSession, true)
  assert.deepEqual(r.agentCapabilities?.promptCapabilities, { image: true, embeddedContext: true })
  assert.deepEqual(r.authMethods?.map((m) => [m.id, 'type' in m ? m.type : 'agent', 'args' in m ? m.args : undefined]), [['languid-login', 'terminal', ['login']]])
  assert.equal(r.agentInfo?.version, '9.9.9')
  c.close()

  // A client without Terminal Auth gets an agent method that says what to run.
  const d = connect(new FakeLanguid())
  const plain = await init(d.agent, false)
  assert.equal(plain.authMethods?.[0] && 'type' in plain.authMethods[0], false)
  assert.match(plain.authMethods?.[0]?.description ?? '', /languid login/)
  d.close()
})

test('not signed in: session/new asks for authentication', async () => {
  const c = connect(undefined)
  await init(c.agent)
  await assert.rejects(c.agent.request('session/new', { cwd: WORK, mcpServers: [] }), (e: { code?: number }) => e.code === -32000)
  c.close()
})

test('a new session has the saved permissions mode, the model picker and /compact', async () => {
  const fake = new FakeLanguid()
  const c = connect(fake)
  await init(c.agent)
  const s = await c.agent.request('session/new', { cwd: WORK, mcpServers: [] })
  assert.match(s.sessionId, /^[0-9a-f-]{36}$/)
  assert.equal(s.modes?.currentModeId, 'auto')
  assert.deepEqual(s.modes?.availableModes.map((m) => m.id), ['ask', 'auto', 'allow'])
  const model = s.configOptions?.[0]
  assert.equal(model?.id, 'model')
  assert.equal(model && 'currentValue' in model ? model.currentValue : undefined, 'faux/faux-1')
  await settle()
  const commands = c.updates.find((u) => u.sessionUpdate === 'available_commands_update')
  assert.deepEqual(commands?.sessionUpdate === 'available_commands_update' && commands.availableCommands.map((x) => x.name), ['compact'])
  assert.equal(fake.calls.some((x) => x.method === 'run'), false, 'no thread until the first prompt')

  // Mode and model are saved on the agent.
  await c.agent.request('session/set_mode', { sessionId: s.sessionId, modeId: 'ask' })
  await settle()
  assert.deepEqual(fake.calls.find((x) => x.method === 'setApproval')?.args, ['ask'])
  assert.ok(c.updates.some((u) => u.sessionUpdate === 'current_mode_update' && u.currentModeId === 'ask'))
  await c.agent.request('session/set_config_option', { sessionId: s.sessionId, configId: 'model', value: 'faux/faux-2' })
  assert.deepEqual(fake.calls.find((x) => x.method === 'setModel')?.args, ['faux', 'faux-2'])
  c.close()
})

test('the reasoning picker shows the saved level and the model\'s levels, saves a pick, and follows the model', async () => {
  const fake = new FakeLanguid()
  fake.levels['faux-2'] = ['low', 'high']
  const c = connect(fake)
  await init(c.agent)
  const s = await c.agent.request('session/new', { cwd: WORK, mcpServers: [] })
  const pick = (opts: typeof s.configOptions) => {
    const o = opts?.find((x) => x.id === 'reasoning')
    return o && 'options' in o ? { category: o.category, current: o.currentValue, values: (o.options as { value: string; name: string }[]).map((x) => x.value), names: (o.options as { name: string }[]).map((x) => x.name) } : undefined
  }
  assert.deepEqual(s.configOptions?.map((o) => o.id), ['model', 'reasoning'])
  assert.deepEqual(pick(s.configOptions), { category: 'thought_level', current: 'medium', values: ['off', 'low', 'medium', 'high', 'xhigh'], names: ['Off', 'Low', 'Medium', 'High', 'X-high'] })

  // A pick is saved on the agent, through the service's setReasoning.
  const set = await c.agent.request('session/set_config_option', { sessionId: s.sessionId, configId: 'reasoning', value: 'high' })
  assert.deepEqual(fake.calls.find((x) => x.method === 'setReasoning')?.args, ['high'])
  assert.equal(pick(set.configOptions)?.current, 'high')

  // Another model: its own levels...
  const other = await c.agent.request('session/set_config_option', { sessionId: s.sessionId, configId: 'model', value: 'faux/faux-2' })
  assert.deepEqual(pick(other.configOptions)?.values, ['low', 'high'])
  fake.levels['faux-2'] = []
  // ...and a model that doesn't reason has no reasoning picker.
  const plain = await c.agent.request('session/set_config_option', { sessionId: s.sessionId, configId: 'model', value: 'faux/faux-2' })
  assert.deepEqual(plain.configOptions.map((o) => o.id), ['model'])
  c.close()
})

test('a prompt streams the answer once, and the next prompt goes to the same thread', async () => {
  const fake = new FakeLanguid()
  const c = connect(fake, { computer: 'laptop' })
  await init(c.agent)
  const { sessionId } = await c.agent.request('session/new', { cwd: WORK, mcpServers: [] })
  fake.next = [
    (r) => void (r.partial = 'Hel'),
    (r) => void (r.partial = 'Hello wor'),
    (r) => {
      r.partial = undefined
      fake.push(r, { type: 'text', text: 'Hello world.' })
    },
  ]
  const res = await c.agent.request('session/prompt', {
    sessionId,
    prompt: [
      { type: 'text', text: 'say hi' },
      { type: 'resource', resource: { uri: 'file:///work/a.ts', text: 'const a = 1' } },
      { type: 'image', data: 'aGk=', mimeType: 'image/png' },
    ],
  })
  await settle()
  assert.equal(res.stopReason, 'end_turn')
  assert.equal(text(c.updates), 'Hello world.')
  const [prompt, opts] = fake.calls.find((x) => x.method === 'run')!.args as [string, Record<string, unknown>]
  assert.equal(prompt, 'say hi\n\n<file uri="file:///work/a.ts">\nconst a = 1\n</file>')
  assert.equal(opts.thread, undefined)
  assert.equal(opts.computer, 'laptop')
  assert.equal(opts.cwd, WORK, 'tools on this machine work in the session\'s folder')
  assert.equal(opts.approval, 'auto')
  assert.deepEqual(opts.images, [{ data: 'aGk=', mimeType: 'image/png' }])
  assert.equal(typeof opts.clientMessageId, 'string')

  fake.next = [(r) => fake.push(r, { type: 'text', text: 'Again.' })]
  await c.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'more' }] })
  assert.equal((fake.calls.filter((x) => x.method === 'run')[1].args[1] as { thread?: string }).thread, 'th1')
  c.close()
})

test('tool calls become ACP tool calls with a kind, a title, the file, and a diff for edits', async () => {
  const fake = new FakeLanguid()
  const c = connect(fake, { computer: 'laptop' })
  await init(c.agent)
  const { sessionId } = await c.agent.request('session/new', { cwd: WORK, mcpServers: [] })
  const edit = JSON.stringify({ call_intention: 'Fix the typo', path: 'src/a.ts', edits: [{ oldText: 'teh', newText: 'the' }] })
  fake.next = [
    (r) => fake.push(r, { type: 'tool_call', id: 'c1', tool: 'bash', arguments: JSON.stringify({ call_intention: 'List files', command: 'ls' }) }),
    (r) => fake.push(r, { type: 'tool_result', id: 'c1', tool: 'bash', output: 'a.ts\n', isError: false }),
    (r) => fake.push(r, { type: 'tool_call', id: 'c2', tool: 'edit', arguments: edit }),
    (r) => fake.push(r, { type: 'tool_result', id: 'c2', tool: 'edit', output: 'Edited src/a.ts', isError: false }),
    (r) => fake.push(r, { type: 'tool_call', id: 'c3', tool: 'read', arguments: JSON.stringify({ path: '/etc/missing' }) }),
    (r) => fake.push(r, { type: 'tool_result', id: 'c3', tool: 'read', output: 'no such file', isError: true }),
  ]
  await c.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'go' }] })
  await settle()
  const calls = c.updates.filter((u) => u.sessionUpdate === 'tool_call')
  assert.deepEqual(calls.map((u) => u.sessionUpdate === 'tool_call' && [u.toolCallId, u.title, u.kind, u.status]), [
    ['c1', 'List files', 'execute', 'in_progress'],
    ['c2', 'Fix the typo', 'edit', 'in_progress'],
    ['c3', 'read /etc/missing', 'read', 'in_progress'],
  ])
  assert.deepEqual(calls[1].sessionUpdate === 'tool_call' && calls[1].locations, [{ path: path.join(WORK, 'src/a.ts') }])
  const done = c.updates.filter((u) => u.sessionUpdate === 'tool_call_update')
  assert.deepEqual(done.map((u) => u.sessionUpdate === 'tool_call_update' && [u.toolCallId, u.status]), [['c1', 'completed'], ['c2', 'completed'], ['c3', 'failed']])
  const c2 = done[1].sessionUpdate === 'tool_call_update' ? done[1].content ?? [] : []
  assert.deepEqual(c2[0], { type: 'diff', path: path.join(WORK, 'src/a.ts'), oldText: 'teh', newText: 'the' })
  assert.deepEqual(c2[1], { type: 'content', content: { type: 'text', text: 'Edited src/a.ts' } })
  c.close()
})

/** A run that asks about one bash call, then waits for the answer. */
function askingRun(fake: FakeLanguid, always: boolean) {
  const args = JSON.stringify({ call_intention: 'Delete the build', command: 'rm -rf build' })
  return [
    (r: FakeRun) => fake.push(r, { type: 'tool_call', id: 'b1', tool: 'bash', arguments: args }),
    (r: FakeRun) => fake.push(r, { type: 'approval', id: 'b1', tool: 'bash', arguments: args, request: 'at://req/1', ...(always ? { always: { command: 'rm' } } : {}) }),
    (r: FakeRun) => {
      const a = fake.answers.get('at://req/1')
      if (!a) return false
      fake.push(r, { type: 'decision', id: 'b1', approved: a.approved })
      fake.push(r, { type: 'tool_result', id: 'b1', tool: 'bash', output: a.approved ? '' : 'the owner denied this tool call', isError: !a.approved })
    },
  ]
}

for (const [choice, always, approved] of [['allow', true, true], ['always', true, true], ['deny', false, false]] as const) {
  test(`an approval answered ${choice} in the client`, async () => {
    const fake = new FakeLanguid()
    const c = connect(fake, { permission: async () => ({ outcome: { outcome: 'selected', optionId: choice } }) })
    await init(c.agent)
    const { sessionId } = await c.agent.request('session/new', { cwd: WORK, mcpServers: [] })
    fake.next = askingRun(fake, always)
    const res = await c.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'clean up' }] })
    assert.equal(res.stopReason, 'end_turn')
    assert.equal(c.permissions.length, 1)
    assert.equal(c.permissions[0].toolCall.title, 'Delete the build')
    assert.deepEqual(c.permissions[0].options.map((o) => [o.optionId, o.kind]), [['allow', 'allow_once'], ...(always ? [['always', 'allow_always']] : []), ['deny', 'reject_once']])
    assert.deepEqual(fake.calls.find((x) => x.method === 'answerApproval')?.args, ['at://req/1', approved, { always: choice === 'always', via: 'acp' }])
    c.close()
  })
}

test('an approval answered elsewhere first closes the client\'s dialog', async () => {
  const fake = new FakeLanguid()
  let withdrawn = false
  const c = connect(fake, {
    // The person never answers here: the dialog stays open until it's withdrawn.
    permission: (_p, signal) =>
      new Promise((resolve) =>
        signal.addEventListener('abort', () => {
          withdrawn = true
          resolve({ outcome: { outcome: 'cancelled' } })
        }),
      ),
  })
  await init(c.agent)
  const { sessionId } = await c.agent.request('session/new', { cwd: WORK, mcpServers: [] })
  const steps = askingRun(fake, false)
  // Answered in the Inbox once the dialog is open.
  steps[2] = (r) => {
    if (!c.permissions.length) return false
    fake.push(r, { type: 'decision', id: 'b1', approved: true })
    fake.push(r, { type: 'tool_result', id: 'b1', tool: 'bash', output: '', isError: false })
  }
  fake.next = steps
  const res = await c.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'clean up' }] })
  await settle()
  assert.equal(res.stopReason, 'end_turn')
  assert.equal(withdrawn, true)
  assert.equal(fake.calls.some((x) => x.method === 'answerApproval'), false)
  c.close()
})

test('session/cancel stops the run and the prompt ends cancelled', async () => {
  const fake = new FakeLanguid()
  const c = connect(fake)
  await init(c.agent)
  const { sessionId } = await c.agent.request('session/new', { cwd: WORK, mcpServers: [] })
  fake.next = [(r) => void (r.partial = 'Working on it'), () => false]
  const prompt = c.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'long job' }] })
  while (!text(c.updates)) await settle()
  await c.agent.notify('session/cancel', { sessionId })
  assert.equal((await prompt).stopReason, 'cancelled')
  assert.deepEqual(fake.calls.find((x) => x.method === 'stopRun')?.args, ['run1'])
  c.close()
})

test('a failed run is a JSON-RPC error with its message', async () => {
  const fake = new FakeLanguid()
  const c = connect(fake)
  await init(c.agent)
  const { sessionId } = await c.agent.request('session/new', { cwd: WORK, mcpServers: [] })
  fake.next = [
    (r) => {
      r.status = 'error'
      r.error = 'out of credit'
    },
  ]
  await assert.rejects(c.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] }), /out of credit/)
  c.close()
})

test('/compact summarizes the thread', async () => {
  const fake = new FakeLanguid()
  const c = connect(fake)
  await init(c.agent)
  const { sessionId } = await c.agent.request('session/new', { cwd: WORK, mcpServers: [] })
  await c.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/compact' }] })
  await settle()
  assert.equal(text(c.updates), 'Nothing to compact yet.')
  fake.next = [(r) => fake.push(r, { type: 'text', text: 'ok' })]
  await c.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] })
  await c.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/compact keep the plan' }] })
  await settle()
  assert.deepEqual(fake.calls.find((x) => x.method === 'compact')?.args, ['th1', { force: true, instructions: 'keep the plan' }])
  assert.match(text(c.updates), /Compacted: about 12,000 tokens down to 3,000\.$/)
  c.close()
})

test('session/load replays the thread; session/list lists threads', async () => {
  const fake = new FakeLanguid()
  fake.context = [
    { role: 'system', content: 'prompt' },
    { role: 'user', content: 'what is here?', timestamp: 0 },
    { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }, { type: 'toolCall', id: 't1', name: 'ls', arguments: { call_intention: 'List the folder', path: '.' } }] },
    { role: 'toolResult', toolCallId: 't1', toolName: 'ls', content: [{ type: 'text', text: 'a.ts' }], isError: false },
    { role: 'assistant', content: [{ type: 'text', text: 'One file.' }] },
  ]
  const c = connect(fake)
  await init(c.agent)
  const list = await c.agent.request('session/list', { cwd: WORK })
  assert.deepEqual(list.sessions, [{ sessionId: 'th9', cwd: WORK, title: 'An old chat', updatedAt: '2026-12-01T00:00:00.000Z' }])
  const loaded = await c.agent.request('session/load', { sessionId: 'th9', cwd: WORK, mcpServers: [] })
  await settle()
  assert.equal(loaded.modes?.currentModeId, 'auto')
  assert.deepEqual(fake.calls.find((x) => x.method === 'getContext')?.args, ['th9'])
  assert.deepEqual(c.updates.filter((u) => u.sessionUpdate !== 'available_commands_update').map((u) => u.sessionUpdate), ['user_message_chunk', 'agent_message_chunk', 'tool_call', 'tool_call_update', 'agent_message_chunk'])
  assert.equal(text(c.updates, 'user_message_chunk'), 'what is here?')
  assert.equal(text(c.updates), 'Looking.One file.')

  // A prompt after loading continues that thread.
  fake.next = [(r) => fake.push(r, { type: 'text', text: 'ok' })]
  await c.agent.request('session/prompt', { sessionId: 'th9', prompt: [{ type: 'text', text: 'and now?' }] })
  assert.equal((fake.calls.find((x) => x.method === 'run')!.args[1] as { thread?: string }).thread, 'th9')
  c.close()
})

test('tool kinds and prompt input', () => {
  assert.deepEqual(['read', 'ls', 'find', 'grep', 'edit', 'write', 'bash', 'web_search', 'web_fetch', 'block_append'].map(toolKind), ['read', 'read', 'search', 'search', 'edit', 'edit', 'execute', 'search', 'fetch', 'other'])
  assert.deepEqual(promptInput([{ type: 'resource_link', name: 'a.ts', uri: 'file:///a.ts' }]), { text: '[a.ts](file:///a.ts)', images: [] })
})

test('a headless client with raw JSON lines, no folder and no way to ask: prompts work, and approvals wait in the Inbox', async () => {
  const fake = new FakeLanguid()
  const toAgent = new TransformStream<Uint8Array, Uint8Array>()
  const toClient = new TransformStream<Uint8Array, Uint8Array>()
  const logs: string[] = []
  void serveAcp(ndJsonStream(toClient.writable, toAgent.readable), {
    connect: async () => ({ client: fake.client, computer: 'laptop' }),
    log: (l) => logs.push(l),
    pollMs: 1,
  })
  const writer = toAgent.writable.getWriter()
  const enc = new TextEncoder()
  const received: { id?: number; method?: string; params?: { update?: { sessionUpdate: string; content?: { text?: string } } }; result?: Record<string, unknown>; error?: { code: number; message: string } }[] = []
  void (async () => {
    const dec = new TextDecoder()
    let buf = ''
    for await (const chunk of toClient.readable) {
      buf += dec.decode(chunk, { stream: true })
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        if (!line.trim()) continue
        const m = JSON.parse(line)
        received.push(m)
        // No permission handler: answer as a client without one would.
        if (m.method === 'session/request_permission') await writer.write(enc.encode(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }) + '\n'))
      }
    }
  })()
  let id = 0
  const call = async (method: string, params: unknown) => {
    const n = ++id
    await writer.write(enc.encode(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'))
    for (;;) {
      const r = received.find((m) => m.id === n && !m.method)
      if (r) return r
      await settle()
    }
  }
  assert.equal((await call('initialize', { protocolVersion: 1 })).result?.protocolVersion, 1)
  const created = await call('session/new', { cwd: '', mcpServers: [] })
  const sessionId = created.result?.sessionId as string
  assert.ok(sessionId, JSON.stringify(created.error))

  fake.next = [(r) => fake.push(r, { type: 'text', text: 'Hi.' })]
  assert.equal((await call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'hi' }] })).result?.stopReason, 'end_turn')
  assert.equal((fake.calls.find((x) => x.method === 'run')!.args[1] as { cwd?: string }).cwd, process.cwd(), 'no folder from the client: the one languid acp started in')
  assert.ok(received.some((m) => m.method === 'session/update' && m.params?.update?.sessionUpdate === 'agent_message_chunk' && m.params.update.content?.text === 'Hi.'))

  // The client can't ask: nothing is answered here, and the run goes on once the owner answers in the Inbox.
  const steps = askingRun(fake, false)
  steps[2] = (r) => {
    if (!logs.some((l) => l.includes('waits in the Inbox'))) return false
    fake.push(r, { type: 'decision', id: 'b1', approved: true })
    fake.push(r, { type: 'tool_result', id: 'b1', tool: 'bash', output: '', isError: false })
  }
  fake.next = steps
  assert.equal((await call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'clean up' }] })).result?.stopReason, 'end_turn')
  assert.equal(fake.calls.some((x) => x.method === 'answerApproval'), false)
  await writer.close()
})

test('workdir: the client folder when it exists here, else where languid acp started', () => {
  assert.equal(workdir('/', '/fallback'), '/')
  assert.equal(workdir('', '/fallback'), '/fallback')
  assert.equal(workdir('relative/dir', '/fallback'), '/fallback')
  assert.equal(workdir('/no/such/folder/here', '/fallback'), '/fallback')
  assert.equal(workdir(undefined, '/fallback'), '/fallback')
})

test('a client that answers cancelled leaves the approval waiting in the Inbox, and the turn goes on once it is answered there', async () => {
  const fake = new FakeLanguid()
  const c = connect(fake, { permission: async () => ({ outcome: { outcome: 'cancelled' } }) })
  await init(c.agent)
  const { sessionId } = await c.agent.request('session/new', { cwd: WORK, mcpServers: [] })
  const steps = askingRun(fake, false)
  let polls = 0
  // Answered in the Inbox a little after the client's dialog closed.
  steps[2] = (r) => {
    if (!c.permissions.length || ++polls < 20) return false
    fake.push(r, { type: 'decision', id: 'b1', approved: true })
    fake.push(r, { type: 'tool_result', id: 'b1', tool: 'bash', output: '', isError: false })
  }
  fake.next = steps
  const res = await c.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'clean up' }] })
  assert.equal(res.stopReason, 'end_turn')
  assert.equal(fake.calls.some((x) => x.method === 'answerApproval'), false, 'nothing answered for the owner')
  c.close()
})

test('with the owner\'s agents (languid-acp, no handle): sessions start with the default agent and switch with the Agent option', async () => {
  const fakes: Record<string, FakeLanguid> = { scout: new FakeLanguid(), heron: new FakeLanguid() }
  fakes.heron.approval = 'ask'
  const connects: (string | undefined)[] = []
  const toAgent = new TransformStream<Uint8Array, Uint8Array>()
  const toClient = new TransformStream<Uint8Array, Uint8Array>()
  const updates: SessionNotification['update'][] = []
  void serveAcp(ndJsonStream(toClient.writable, toAgent.readable), {
    connect: async (agent) => {
      connects.push(agent)
      const name = agent ?? 'scout'
      return { client: fakes[name]!.client, agent: name }
    },
    agents: async () => [
      { name: 'scout', handle: 'scout.test' },
      { name: 'heron', handle: 'heron.test' },
    ],
    pollMs: 1,
  })
  const conn = acpClient({ name: 'sesh' })
    .onNotification('session/update', ({ params }) => void updates.push(params.update))
    .connect(ndJsonStream(toAgent.writable, toClient.readable))
  await init(conn.agent)
  const s = await conn.agent.request('session/new', { cwd: WORK, mcpServers: [] })
  const agentOpt = s.configOptions?.find((o) => o.id === 'agent')
  assert.ok(agentOpt && 'options' in agentOpt, 'an Agent picker')
  assert.equal(agentOpt.currentValue, 'scout')
  assert.deepEqual((agentOpt.options as { value: string; name: string }[]).map((o) => [o.value, o.name]), [['scout', 'scout.test'], ['heron', 'heron.test']])
  assert.equal(s.configOptions?.[1]?.id, 'model')

  // The first prompt makes a thread with scout.
  fakes.scout.next = [(r) => fakes.scout.push(r, { type: 'text', text: 'scout here' })]
  await conn.agent.request('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: 'hi' }] })
  assert.equal(fakes.scout.calls.filter((x) => x.method === 'run').length, 1)

  // Switching to heron: heron's saved mode, and the next prompt starts a new thread with heron.
  const switched = await conn.agent.request('session/set_config_option', { sessionId: s.sessionId, configId: 'agent', value: 'heron' })
  assert.equal(switched.configOptions.find((o) => o.id === 'agent')?.currentValue, 'heron')
  await settle()
  assert.ok(updates.some((u) => u.sessionUpdate === 'current_mode_update' && u.currentModeId === 'ask'))
  fakes.heron.next = [(r) => fakes.heron.push(r, { type: 'text', text: 'heron here' })]
  await conn.agent.request('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: 'hi again' }] })
  const heronRun = fakes.heron.calls.find((x) => x.method === 'run')
  assert.equal((heronRun?.args[1] as { thread?: string }).thread, undefined, 'a new thread with the other agent')
  assert.equal((heronRun?.args[1] as { approval?: string }).approval, 'ask')
  assert.equal(fakes.scout.calls.filter((x) => x.method === 'run').length, 1)
  assert.match(text(updates), /scout here.*heron here/s)

  // An agent the owner doesn't have is refused; each agent signed in once.
  await assert.rejects(conn.agent.request('session/set_config_option', { sessionId: s.sessionId, configId: 'agent', value: 'nobody' }), /no agent nobody/)
  assert.deepEqual(connects, [undefined, 'heron'])
  conn.close()
})

test('with one fixed agent (languid acp <handle>): no Agent picker', async () => {
  const c = connect(new FakeLanguid())
  await init(c.agent)
  const s = await c.agent.request('session/new', { cwd: WORK, mcpServers: [] })
  assert.deepEqual(s.configOptions?.map((o) => o.id), ['model', 'reasoning'])
  await assert.rejects(c.agent.request('session/set_config_option', { sessionId: s.sessionId, configId: 'agent', value: 'heron' }), /unknown option agent/)
  c.close()
})
