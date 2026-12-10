// Tools go to the model strictly where the provider can take them, so a call can't leave out a
// required argument (call_intention above all): see src/strict-tools.ts.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Api, createInitialSystemMessage, createModels, type Model, type Models, type Tool } from '@earendil-works/pi-ai'
import { createModels as runtime } from '../src/models.ts'
import { CLAUDE_STRICT_LIMITS, configureToolSchemaReport, dropStrictNulls, markStrict, refusedTool, strictModels, strictSafe, strictUnions } from '../src/strict-tools.ts'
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

const inkling = (await runtime()).getModel('languid' as never, 'inkling-2-small')!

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
  const inkling = (await runtime()).getModel('languid' as never, 'inkling-2-small')!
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

// Real MCP tool schemas, as servers send them. alphaxiv's url had `format: "uri"`, which Codex
// refused in a strict schema and so failed every turn on GPT-6.2 Sol (2026-12-10).
const MCP_TOOLS = [
  {
    name: 'alphaxiv__get_paper_content',
    description: 'Get the content of a paper',
    parameters: { type: 'object', properties: { url: { type: 'string', format: 'uri', description: 'arXiv or alphaXiv URL' } }, required: ['url'], additionalProperties: false, $schema: 'http://json-schema.org/draft-07/schema#' },
  },
  {
    // zod-to-json-schema, the usual TypeScript MCP server.
    name: 'github__list_issues',
    description: 'List issues',
    parameters: {
      type: 'object',
      properties: {
        owner: { type: 'string', minLength: 1 },
        state: { type: 'string', enum: ['open', 'closed', 'all'], default: 'open' },
        per_page: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
        labels: { type: 'array', items: { type: 'string', pattern: '^[a-z-]+$' }, minItems: 1, uniqueItems: true },
        since: { type: 'string', format: 'date-time', examples: ['2026-01-01T00:00:00Z'] },
      },
      required: ['owner'],
      additionalProperties: false,
      $schema: 'http://json-schema.org/draft-07/schema#',
    },
  },
  {
    // A $ref schema (pydantic): strict can't take it, so it goes without strict.
    name: 'linear__save_issue',
    description: 'Save an issue',
    parameters: { type: 'object', properties: { issue: { $ref: '#/$defs/Issue' } }, required: ['issue'], $defs: { Issue: { type: 'object', properties: { title: { type: 'string', maxLength: 255 } } } } },
  },
] as unknown as Tool[]

const NOT_STRICT_SAFE = ['format', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'uniqueItems', 'default', 'examples', '$schema']

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

function keysIn(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) keysIn(x, out)
  else if (isObj(v))
    for (const [k, x] of Object.entries(v)) {
      // A property's name is not a keyword (grep has a parameter called pattern).
      if (k === 'properties' && isObj(x)) for (const p of Object.values(x)) keysIn(p, out)
      else (out.add(k), keysIn(x, out))
    }
  return out
}

type Prop = { description?: string; enum?: unknown[]; items: { description?: string } }

test('strictSafe moves constraints a strict schema cannot carry into the description', () => {
  assert.deepEqual(strictSafe(MCP_TOOLS[0]!.parameters), { type: 'object', properties: { url: { type: 'string', description: 'arXiv or alphaXiv URL (format: "uri")' } }, required: ['url'], additionalProperties: false })
  const gh = strictSafe(MCP_TOOLS[1]!.parameters) as { properties: Record<string, Prop> }
  assert.equal(gh.properties.per_page!.description, '(minimum: 1, maximum: 100, default: 30)')
  assert.equal(gh.properties.labels!.items.description, '(pattern: "^[a-z-]+$")')
  assert.deepEqual(gh.properties.state!.enum, ['open', 'closed', 'all'])
  for (const k of NOT_STRICT_SAFE) assert.ok(!keysIn(gh).has(k), k)
  // $ref structure is left alone (pi-ai then sends the tool without strict).
  assert.deepEqual(strictSafe(MCP_TOOLS[2]!.parameters), MCP_TOOLS[2]!.parameters)
})

/** A ChatGPT-plan token as Codex reads it: only the account id in its claims matters here. */
const CODEX_TOKEN = ['e30', Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acct-test' } })).toString('base64'), 'sig'].join('.')

/** A request's body with the MCP tools offered too, caught before it goes anywhere. */
async function payloadWith(model: Model<Api>, tools: Tool[]): Promise<unknown> {
  // A Codex model is configured per owner (chatgpt.ts): call its API directly.
  const codex = model.api === 'openai-codex-responses' ? await import('@earendil-works/pi-ai/api/openai-codex-responses') : undefined
  const models = strictModels((codex ? { streamSimple: codex.streamSimple } : await runtime()) as Models, env)
  let body: unknown
  const context = { messages: [createInitialSystemMessage('You are a test.', [...piTools(), ...tools])!, { role: 'user', content: 'hi', timestamp: Date.now() }] }
  const options = { apiKey: model.provider === 'openai-codex' ? CODEX_TOKEN : 'test-key', onPayload: (p: unknown) => ((body = p), Promise.reject(new Error('caught'))) }
  await models.streamSimple(model, context as never, options as never).result()
  assert.ok(body, 'no payload')
  return body
}

/** Every tool a request body sends strict, wherever the API puts its tools (Codex: inside input). */
function strictTools(v: unknown, out: Obj[] = []): Obj[] {
  if (Array.isArray(v)) for (const x of v) strictTools(x, out)
  else if (isObj(v)) {
    if (v.strict === true && (v.parameters || v.input_schema)) out.push(v)
    else for (const x of Object.values(v)) strictTools(x, out)
  }
  return out
}

for (const [provider, id] of [['openai-codex', 'gpt-6.2-sol'], ['openai', 'o3'], ['anthropic', 'claude-sonnet-5-5'], ['google', 'gemini-2.5-pro'], ['mistral', 'mistral-large-latest']] as const) {
  test(`MCP schemas go to ${provider} with no keyword its strict mode refuses`, async (t) => {
    const model = (await runtime()).getModel(provider as never, id as never) as Model<Api> | undefined
    if (!model) return t.skip(`${provider}/${id} not in the catalog`)
    const body = await payloadWith(model, MCP_TOOLS)
    const text = JSON.stringify(body)
    for (const tool of MCP_TOOLS) assert.ok(text.includes(tool.name), tool.name)
    const strict = strictTools(body)
    if (provider === 'openai-codex' || provider === 'openai' || provider === 'anthropic') assert.ok(strict.length > 0, 'no strict tools')
    for (const s of strict) for (const k of NOT_STRICT_SAFE) assert.ok(!keysIn(s).has(k), `${String(s.name)}: ${k}`)
    if (provider === 'openai-codex' || provider === 'openai') assert.ok(strict.some((s) => s.name === 'alphaxiv__get_paper_content'), 'alphaxiv is not strict')
  })
}

/** A provider that refuses a request when `refuse` returns an error message for its context. */
async function refusing(refuse: (tools: Tool[]) => string | undefined) {
  const { createAssistantMessageEventStream } = await import('@earendil-works/pi-ai')
  const model = (await runtime()).getModel('openai' as never, 'o3' as never) as Model<Api>
  const base = { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: 0 }
  const fake = {
    streamSimple: (_m: unknown, c: { messages: Array<{ toolsAdded?: Tool[] }> }) => {
      const error = refuse(c.messages[0]!.toolsAdded ?? [])
      const s = createAssistantMessageEventStream()
      setTimeout(() => {
        s.push({ type: 'start', partial: base } as never)
        if (error) s.push({ type: 'error', reason: 'error', error: { ...base, stopReason: 'error', errorMessage: error } } as never)
        else s.push({ type: 'done', reason: 'stop', message: { ...base, content: [{ type: 'text', text: 'ok' }], stopReason: 'stop' } } as never)
        s.end()
      })
      return s
    },
  }
  return async (tools: Tool[]) => {
    const stream = strictModels(fake as unknown as Models, {}).streamSimple(model, { messages: [createInitialSystemMessage('t', tools)!] } as never)
    const types: string[] = []
    for await (const e of stream) types.push(e.type)
    return types
  }
}

test('a tool schema the provider refuses: sent again without strict, then without the tool; the rest of the turn goes on', async () => {
  const name = 'alphaxiv__get_paper_content'
  const seen: Array<{ offered: boolean; strict: boolean }> = []
  const run = await refusing((tools) => {
    const tool = tools.find((t) => t.name === name)
    seen.push({ offered: !!tool, strict: !!tool?.constrainedSampling })
    return tool && `Codex error: Invalid schema for function '${name}': At schema path /properties/url, format "uri" is not supported for strict schemas`
  })
  const reports: Array<{ tool: string; action: string }> = []
  configureToolSchemaReport((r) => reports.push(r))
  try {
    assert.deepEqual(await run([...piTools(), MCP_TOOLS[0]!]), ['start', 'done'])
    assert.deepEqual(seen, [{ offered: true, strict: true }, { offered: true, strict: false }, { offered: false, strict: false }])
    assert.deepEqual(reports.map((r) => [r.tool, r.action]), [[name, 'unstrict'], [name, 'dropped']])
  } finally {
    configureToolSchemaReport(undefined)
  }
})

test('a schema refusal naming no tool: every tool sent again as given, without strict; a lasting failure still ends the turn', async () => {
  const strictness: boolean[] = []
  const run = await refusing((tools) => {
    strictness.push(tools.some((t) => t.constrainedSampling))
    return '400 tools.12.custom.input_schema: invalid schema'
  })
  assert.deepEqual(await run(piTools()), ['start', 'error'])
  assert.deepEqual(strictness, [true, false])
})

test('refusedTool finds the tool a refusal names, and only a real one', () => {
  const names = ['bash', 'alphaxiv__get_paper_content']
  assert.equal(refusedTool(`Invalid schema for function 'alphaxiv__get_paper_content': format "uri"`, names), 'alphaxiv__get_paper_content')
  assert.equal(refusedTool('Invalid schema for function "bash"', names), 'bash')
  assert.equal(refusedTool(`format "uri" is not supported`, names), undefined)
})
