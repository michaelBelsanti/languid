// Tools go to the model strictly where the provider can take them, so a call can't leave out a
// required argument (call_intention above all): see src/strict-tools.ts.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInitialSystemMessage, createModels, type Model } from '@earendil-works/pi-ai'
import { createModels as runtime } from '../src/models.ts'
import { CLAUDE_STRICT_LIMITS, dropStrictNulls, markStrict, strictModels, strictUnions } from '../src/strict-tools.ts'
import { CALL_INTENTION, piTools, threadToolSpecs } from '../src/tools.ts'

const env = { LANGUID_INKLING_BASE_URL: 'http://127.0.0.1:9/v1', LANGUID_INKLING_API_KEY: 'test-key' }

/** The request body a model call would send, caught before it goes anywhere. */
async function payloadFor(model: Model<any>, e: NodeJS.ProcessEnv = env): Promise<any> {
  const models = strictModels((await runtime()) as any, e)
  let body: any
  const stream = models.streamSimple(
    model,
    { messages: [createInitialSystemMessage('You are a test.', piTools())!, { role: 'user', content: 'hi', timestamp: Date.now() }] } as any,
    {
      apiKey: 'test-key',
      onPayload: (p: unknown) => {
        body = p
        throw new Error('caught')
      },
    } as any,
  )
  await stream.result()
  assert.ok(body, 'no payload')
  return body
}

const inkling = (await runtime()).getModel('together' as any, 'thinkingmachines/Inkling-2-Small')!

test('the house Inkling on our own GPUs gets strict tools, call_intention required', async () => {
  const body = await payloadFor(inkling)
  const bash = body.tools.find((t: any) => t.function.name === 'bash').function
  assert.equal(bash.strict, true)
  assert.equal(bash.parameters.additionalProperties, false)
  assert.equal(bash.parameters.required[0], CALL_INTENTION)
  // Strict: every property is required; the optional ones take null.
  assert.deepEqual([...bash.parameters.required].sort(), Object.keys(bash.parameters.properties).sort())
  assert.deepEqual(bash.parameters.properties.computer.anyOf[1], { type: 'null' })
  assert.equal(bash.parameters.properties[CALL_INTENTION].type, 'string')
  for (const t of body.tools) {
    assert.equal(t.function.strict, true, t.function.name)
    assert.ok(t.function.parameters.required.includes(CALL_INTENTION), t.function.name)
  }
})

test('Inkling and DeepSeek V4.1 Flash on Together get strict tools too; other Together models as before', async () => {
  for (const id of ['thinkingmachines/Inkling-2-Small', 'deepseek-ai/DeepSeek-V4.1-Flash']) {
    const m = (await runtime()).getModel('together' as any, id)!
    assert.ok(m, id)
    const bash = (await payloadFor(m, {})).tools.find((t: any) => t.function.name === 'bash').function
    assert.equal(bash.strict, true, id)
    assert.equal(bash.parameters.required[0], CALL_INTENTION, id)
    assert.deepEqual(bash.parameters.properties.computer.anyOf[1], { type: 'null' }, id)
  }
  // Any Together model outside STRICT_MODELS. V4-Pro-0813 left the catalog in pi 1.7.0.
  const other = (await runtime()).getModel('together' as any, 'zai-org/GLM-5.3')!
  const bash = (await payloadFor(other, {})).tools.find((t: any) => t.function.name === 'bash').function
  assert.notEqual(bash.strict, true)
  assert.equal(bash.parameters.required[0], CALL_INTENTION)
  assert.equal(bash.parameters.properties.computer.type, 'string')
})

test('a provider that refuses strict tools is asked again without them', async () => {
  const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai')
  const inkling = (await runtime()).getModel('together' as any, 'thinkingmachines/Inkling-2-Small')!
  const calls: boolean[] = []
  const base = { role: 'assistant', content: [], api: inkling.api, provider: inkling.provider, model: inkling.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: 0 }
  const fake = {
    streamSimple: (m: any) => {
      const strict = m.compat?.supportsStrictMode === true
      calls.push(strict)
      const s = createAssistantMessageEventStream()
      setTimeout(() => {
        s.push({ type: 'start', partial: base } as any)
        if (strict) s.push({ type: 'error', reason: 'error', error: { ...base, stopReason: 'error', errorMessage: '400 strict mode is not supported for this model' } } as any)
        else s.push({ type: 'done', reason: 'stop', message: { ...base, content: [{ type: 'text', text: 'ok' }], stopReason: 'stop' } } as any)
        s.end()
      })
      return s
    },
  }
  const stream = strictModels(fake as any, {}).streamSimple(inkling, { messages: [createInitialSystemMessage('t', piTools())!] } as any)
  const types: string[] = []
  for await (const e of stream) types.push(e.type)
  assert.deepEqual(calls, [true, false])
  assert.deepEqual(types, ['start', 'done'])
  assert.equal(((await stream.result()).content[0] as any).text, 'ok')
})

test('Claude gets strict tools, as many as fit its limits, bash first', async () => {
  const claude = (await runtime()).getModel('anthropic' as any, 'claude-sonnet-5-5')
  assert.ok(claude, 'no Claude model in the catalog')
  assert.equal((claude as any).compat?.supportsStrictTools, true)
  const body = await payloadFor(claude)
  const strict = body.tools.filter((t: any) => t.strict === true)
  assert.ok(strict.length > 0)
  assert.ok(strict.length <= CLAUDE_STRICT_LIMITS.tools)
  assert.ok(strict.reduce((n: number, t: any) => n + strictUnions(t.input_schema), 0) <= CLAUDE_STRICT_LIMITS.unions)
  const bash = body.tools.find((t: any) => t.name === 'bash')
  assert.equal(bash.strict, true)
  assert.equal(bash.input_schema.additionalProperties, false)
  assert.equal(bash.input_schema.required[0], CALL_INTENTION)
  assert.deepEqual([...bash.input_schema.required].sort(), Object.keys(bash.input_schema.properties).sort())
  // Every tool, strict or not, requires call_intention.
  for (const t of body.tools.filter((t: any) => !t.name.startsWith('__pi'))) assert.ok(t.input_schema.required.includes(CALL_INTENTION), t.name)
})

test('the tools marked strict for Claude stay within its limits', () => {
  const claude = { api: 'anthropic-messages' } as Model<any>
  const marked = markStrict(claude, piTools()).filter((t) => t.constrainedSampling)
  assert.ok(marked.length <= CLAUDE_STRICT_LIMITS.tools)
  assert.ok(marked.reduce((n, t) => n + strictUnions(t.parameters), 0) <= CLAUDE_STRICT_LIMITS.unions)
  assert.equal(marked[0]?.name !== undefined, true)
  assert.ok(marked.some((t) => t.name === 'bash'))
  // Elsewhere every tool is marked.
  assert.equal(markStrict({ api: 'openai-responses' } as Model<any>, piTools()).filter((t) => t.constrainedSampling).length, piTools().length)
})

test('nulls for arguments left out are dropped; real values and nullable ones stay', () => {
  const schema = {
    type: 'object',
    properties: {
      call_intention: { type: 'string' },
      command: { type: 'string' },
      timeout: { type: 'number' },
      computer: { type: 'string' },
      note: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      edits: { type: 'array', items: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a'] } },
    },
    required: ['call_intention', 'command'],
  }
  const args = { call_intention: 'Run it', command: null, timeout: null, computer: 'laptop', note: null, edits: [{ a: 'x', b: null }] }
  assert.deepEqual(dropStrictNulls(schema, args), { call_intention: 'Run it', command: null, computer: 'laptop', note: null, edits: [{ a: 'x' }] })
})

test('a strict call comes back without the nulls it had to write', async () => {
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('@earendil-works/pi-ai')
  const faux = fauxProvider()
  const models = createModels()
  models.setProvider(faux.provider)
  faux.setResponses([fauxAssistantMessage([fauxToolCall('bash', { call_intention: 'Say hi', command: 'echo hi', timeout: null, computer: null })], { stopReason: 'toolUse' })])
  const strict = strictModels(models as any, {})
  const stream = strict.streamSimple(faux.getModel(), { messages: [createInitialSystemMessage('t', piTools())!, { role: 'user', content: 'hi', timestamp: 0 }] } as any)
  let ended: any
  for await (const e of stream) if (e.type === 'toolcall_end') ended = e.toolCall.arguments
  const final = await stream.result()
  assert.deepEqual(ended, { call_intention: 'Say hi', command: 'echo hi' })
  assert.deepEqual((final.content.find((c: any) => c.type === 'toolCall') as any).arguments, { call_intention: 'Say hi', command: 'echo hi' })
})

test('provider diagnostics are off by default and limited to Inkling OpenAI SSE', () => {
  const transport = async () => new Response('unused')
  let passed: any
  const fake = { streamSimple: (_model: any, _context: any, options: any) => { passed = options; return {} } }
  const options = { fetch: transport }
  const context = { messages: [] }
  for (const [env, model, wrapped] of [
    [{}, inkling, false],
    [{ LANGUID_PROVIDER_DIAGNOSTICS: '1' }, { ...inkling, id: 'other' }, false],
    [{ LANGUID_PROVIDER_DIAGNOSTICS: '1' }, { ...inkling, api: 'openai-responses' }, false],
    [{ LANGUID_PROVIDER_DIAGNOSTICS: '1' }, inkling, true],
  ] as const) {
    strictModels(fake as any, env).streamSimple(model as any, context, options)
    assert.equal(passed.fetch !== transport, wrapped)
    assert.equal(options.fetch, transport, 'caller options are never mutated')
  }
})

test('raw provider text and tool names are not guessed or rewritten', async (t) => {
  const summaries: any[] = []
  t.mock.method(console, 'error', (value: string) => summaries.push(JSON.parse(value)))
  const content = 'Quoted token: <|end_message|>'
  const args = { call_intention: 'Read a file', path: '/private/example' }
  const events = [
    { content },
    { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'bash', arguments: JSON.stringify(args) } }] },
  ]
  const bytes = events.map((delta) => `data: ${JSON.stringify({ id: 'test', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`).join('') + `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`
  const strict = strictModels((await runtime()) as any, { LANGUID_PROVIDER_DIAGNOSTICS: '1' })
  const response = await strict.streamSimple(inkling, { messages: [createInitialSystemMessage('test', piTools())!, { role: 'user', content: 'test', timestamp: 0 }] } as any, {
    apiKey: 'not-a-real-key',
    fetch: async () => new Response(bytes, { headers: { 'content-type': 'text/event-stream' } }),
  }).result()
  assert.notEqual(response.stopReason, 'error', response.errorMessage)
  assert.equal(response.content.find((c: any) => c.type === 'text')?.text, content)
  const call = response.content.find((c: any) => c.type === 'toolCall') as any
  assert.equal(call.name, 'bash')
  assert.deepEqual(call.arguments, args)
  assert.equal(summaries.length, 1)
  assert.equal(summaries[0].markers, 1)
  assert.equal(summaries[0].strict, piTools().length)
  assert.equal(summaries[0].calls[0].tool, piTools().findIndex((t) => t.name === 'bash'))
  assert.ok(summaries[0].calls[0].missing > 0)
  assert.ok(summaries[0].calls[0].extra > 0)
  assert.doesNotMatch(JSON.stringify(summaries), /private|Quoted|Read a file|end_message/)
  // Fail closed under the declared tool schema; do not silently reinterpret this as read.
  const { validateToolArguments } = await import('@earendil-works/pi-ai')
  assert.throws(() => validateToolArguments(piTools().find((t) => t.name === 'bash')!, call))
})

test('send_message outside Discord still requires call_intention', () => {
  const send = threadToolSpecs({ bot: true, discordThread: false }).find((s) => s.name === 'send_message')!
  assert.deepEqual((send.parameters as any).required, [CALL_INTENTION, 'text', 'to'])
})
