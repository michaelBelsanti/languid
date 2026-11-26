import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { createAssistantMessageEventStream, type AssistantMessage, type AssistantMessageEvent, type Models } from '@earendil-works/pi-ai'
import { REMOTE_OK, RemoteSteps, workerAuthorized } from '../src/remote-steps.ts'
import { advance, directLane } from '../src/step.ts'
import { work } from '../src/step-worker.ts'

type Stream = NonNullable<Parameters<typeof work>[0]['stream']>

const reply = (text: string, extra: Record<string, unknown> = {}): AssistantMessage => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
  api: 'openai-completions',
  provider: 'p',
  model: 'm',
  stopReason: 'stop',
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  timestamp: Date.now(),
  ...extra,
})

const fakeStream = (message: AssistantMessage) => {
  const s = createAssistantMessageEventStream()
  queueMicrotask(() => {
    s.push((message.stopReason === 'error' ? { type: 'error', reason: 'error', error: message } : { type: 'done', reason: message.stopReason, message }) as AssistantMessageEvent)
    s.end()
  })
  return s
}

/** A stand-in for pi's runtime: records local calls and resolves auth to a fixed key. */
function fakeModels() {
  const local: Record<string, unknown>[] = []
  return {
    local,
    models: {
      getAuth: async () => ({ auth: { apiKey: 'sk-test', headers: { 'x-a': '1' } } }),
      streamSimple: (_model: unknown, _context: unknown, options: Record<string, unknown>) => {
        local.push(options)
        return fakeStream(reply('local'))
      },
    } as unknown as Models,
  }
}

/** The service's two worker endpoints, as server.ts serves them. */
async function serve(steps: RemoteSteps, secret: string) {
  const server = http.createServer(async (req, res) => {
    const send = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (!workerAuthorized(req.headers.authorization, secret)) return send(401, {})
    let body = ''
    for await (const c of req) body += c
    const input = JSON.parse(body)
    if (req.url === '/xrpc/ai.languid.step.claim') return send(200, (await steps.claim(input.worker, 300)) ?? {})
    const ok = typeof input.error === 'string' ? steps.fail(input.lease, input.error) : steps.complete(input.lease, input.message)
    return send(ok ? 200 : 409, {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { server, host: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

test('a marked step runs on a spawned worker with the resolved auth; unmarked calls stay local', async () => {
  const secret = 's3cret'
  const seen: { model: unknown; options: Record<string, unknown> }[] = []
  let host = ''
  const workers: Promise<number>[] = []
  const steps = new RemoteSteps({
    spawn: async () => {
      workers.push(work({ host, secret, idleMs: 0, log: () => undefined, stream: ((model: unknown, _ctx: unknown, options: Record<string, unknown>) => {
        seen.push({ model, options })
        return fakeStream(reply('remote', { toolCalls: undefined }))
      }) as unknown as Stream }))
    },
  })
  const s = await serve(steps, secret)
  host = s.host
  try {
    const { models, local } = fakeModels()
    const wrapped = steps.wrap(models)
    const lanes = [directLane(wrapped, 0)]
    const step = await advance({ thread: 't', latency: 'soon', model: { provider: 'p', id: 'm', api: 'openai-completions' }, context: { messages: [] }, maxTokens: 99, options: { [REMOTE_OK]: true } }, lanes, 0)
    assert.equal(step.message.content[0].text, 'remote')
    assert.equal(step.next, 'done')
    assert.equal(seen.length, 1)
    assert.equal(seen[0].options.apiKey, 'sk-test')
    assert.equal((seen[0].options.headers as Record<string, string>)['x-a'], '1')
    assert.equal(seen[0].options.maxTokens, 99)
    assert.equal(seen[0].options[REMOTE_OK], undefined)
    assert.equal(local.length, 0)
    // Unmarked: never leaves the process.
    const chat = await advance({ thread: 't', latency: 'now', model: { provider: 'p', id: 'm' }, context: { messages: [] } }, lanes, 0)
    assert.equal(chat.message.content[0].text, 'local')
    assert.equal(local.length, 1)
    assert.equal(steps.stats.remote, 1)
    await Promise.all(workers)
  } finally {
    s.server.close()
  }
})

test('a model error from the worker comes back as a StepError carrying the failed reply', async () => {
  const secret = 'x'
  let host = ''
  const steps = new RemoteSteps({
    spawn: async () => {
      void work({ host, secret, idleMs: 0, log: () => undefined, stream: (() => fakeStream(reply('', { stopReason: 'error', errorMessage: 'rate limited' }))) as unknown as Stream })
    },
  })
  const s = await serve(steps, secret)
  host = s.host
  try {
    const { models } = fakeModels()
    await assert.rejects(
      advance({ thread: 't', latency: 'soon', model: { provider: 'p', id: 'm' }, context: { messages: [] }, options: { [REMOTE_OK]: true } }, [directLane(steps.wrap(models), 0)], 0),
      (e: { output?: { errorMessage?: string } }) => e.output?.errorMessage === 'rate limited',
    )
  } finally {
    s.server.close()
  }
})

test('a step no worker claims runs in-process', async () => {
  let spawns = 0
  const steps = new RemoteSteps({ spawn: async () => void spawns++, claimWaitMs: 30 })
  const { models, local } = fakeModels()
  const step = await advance({ thread: 't', latency: 'soon', model: { provider: 'p', id: 'm' }, context: { messages: [] }, options: { [REMOTE_OK]: true } }, [directLane(steps.wrap(models), 0)], 0)
  assert.equal(step.message.content[0].text, 'local')
  assert.equal(spawns, 1)
  assert.equal(local.length, 1)
  assert.equal(local[0][REMOTE_OK], undefined)
  assert.equal(steps.status().queued, 0)
})

test('a failed spawn falls back too', async () => {
  const steps = new RemoteSteps({ spawn: async () => { throw new Error('no modal') }, claimWaitMs: 10_000 })
  const { models } = fakeModels()
  const step = await advance({ thread: 't', latency: 'soon', model: { provider: 'p', id: 'm' }, context: { messages: [] }, options: { [REMOTE_OK]: true } }, [directLane(steps.wrap(models), 0)], 0)
  assert.equal(step.message.content[0].text, 'local')
  assert.equal(steps.stats.spawnFailures, 1)
  // Paused: the next step doesn't wait for a worker at all.
  const t = Date.now()
  await advance({ thread: 't', latency: 'soon', model: { provider: 'p', id: 'm' }, context: { messages: [] }, options: { [REMOTE_OK]: true } }, [directLane(steps.wrap(models), 0)], 0)
  assert.ok(Date.now() - t < 25)
  assert.equal(steps.stats.spawns, 1)
})

test('a lapsed lease runs the step here and refuses the late reply', async () => {
  const steps = new RemoteSteps({ spawn: async () => undefined, leaseMs: 30 })
  const { models, local } = fakeModels()
  const done = advance({ thread: 't', latency: 'soon', model: { provider: 'p', id: 'm' }, context: { messages: [] }, options: { [REMOTE_OK]: true } }, [directLane(steps.wrap(models), 0)], 0)
  await new Promise((r) => setTimeout(r, 10))
  const claimed = await steps.claim('w', 0)
  assert.ok(claimed)
  const step = await done
  assert.equal(step.message.content[0].text, 'local')
  assert.equal(local.length, 1)
  assert.equal(steps.complete(claimed.lease, reply('late')), false)
})

test('an aborted step leaves the queue and its caller sees an abort', async () => {
  const steps = new RemoteSteps({ spawn: async () => undefined })
  const { models } = fakeModels()
  const ac = new AbortController()
  const done = advance({ thread: 't', latency: 'soon', model: { provider: 'p', id: 'm' }, context: { messages: [] }, signal: ac.signal, options: { [REMOTE_OK]: true } }, [directLane(steps.wrap(models), 0)], 0)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(steps.status().queued, 1)
  ac.abort()
  await assert.rejects(done)
  assert.equal(steps.status().queued, 0)
})

test('worker auth needs the exact secret', () => {
  assert.equal(workerAuthorized('Bearer abc', 'abc'), true)
  assert.equal(workerAuthorized('Bearer abd', 'abc'), false)
  assert.equal(workerAuthorized('Bearer abc', undefined), false)
  assert.equal(workerAuthorized(undefined, 'abc'), false)
})

test("the Modal worker image pins the service's pi version", async () => {
  const fs = await import('node:fs')
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const py = fs.readFileSync(new URL('../infra/modal/steps.py', import.meta.url), 'utf8')
  assert.equal(py.match(/^PI_AI = "([^"]+)"/m)?.[1], pkg.dependencies['@earendil-works/pi-ai'])
})
