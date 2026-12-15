import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { createAssistantMessageEventStream, type AssistantMessage, type AssistantMessageEvent, type Models } from '@earendil-works/pi-ai'
import { REMOTE_OK, RemoteSteps } from '../src/remote-steps.ts'
import { mintWorkerToken, workerTokenValid } from '../src/worker-token.ts'
import { advance, directLane } from '../src/step.ts'
import { work } from '../src/step-worker.ts'
import { waitFor } from './wait.ts'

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

/** The service's worker endpoints, as server.ts serves them. */
async function serve(steps: RemoteSteps, secret: string, o: { dropEvents?: number } = {}) {
  let drop = o.dropEvents ?? 0
  const server = http.createServer(async (req, res) => {
    // A dropped connection (UND_ERR_SOCKET on the worker), as a restart or a network blip gives.
    if (req.url === '/xrpc/ai.languid.step.events' && drop > 0) {
      drop--
      return req.socket.destroy()
    }
    const send = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (!workerTokenValid(req.headers.authorization, secret, 'step')) return send(401, {})
    let body = ''
    for await (const c of req) body += c
    const input = JSON.parse(body)
    if (req.url === '/xrpc/ai.languid.step.claim') return send(200, (await steps.claim(input.worker, 300)) ?? {})
    const ok =
      req.url === '/xrpc/ai.languid.step.events'
        ? steps.events(input.lease, input.events)
        : typeof input.error === 'string'
          ? steps.fail(input.lease, input.error)
          : steps.complete(input.lease, input.message, input.events)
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
      workers.push(work({ host, secret: mintWorkerToken(secret, 'step'), idleMs: 0, log: () => undefined, stream: ((model: unknown, _ctx: unknown, options: Record<string, unknown>) => {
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
      void work({ host, secret: mintWorkerToken(secret, 'step'), idleMs: 0, log: () => undefined, stream: (() => fakeStream(reply('', { stopReason: 'error', errorMessage: 'rate limited' }))) as unknown as Stream })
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

test("a marked step for an owner's own server runs here, never on a worker", async () => {
  let spawns = 0
  const steps = new RemoteSteps({ spawn: async () => void spawns++, claimWaitMs: 30 })
  const { models, local } = fakeModels()
  const step = await advance({ thread: 't', latency: 'soon', model: { provider: 'custom-abc', id: 'm' }, context: { messages: [] }, options: { [REMOTE_OK]: true } }, [directLane(steps.wrap(models), 0)], 0)
  assert.equal(step.message.content[0].text, 'local')
  assert.equal(spawns, 0)
  assert.equal(local[0][REMOTE_OK], undefined)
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

test('a worker token holds only for its kind, with its secret, unchanged and before its expiry', () => {
  const t = mintWorkerToken('abc', 'step', 1_000, 60_000)
  assert.equal(workerTokenValid(`Bearer ${t}`, 'abc', 'step', 2_000), true)
  assert.equal(workerTokenValid(`Bearer ${t}`, 'abc', 'job', 2_000), false, 'a step token claims no jobs')
  assert.equal(workerTokenValid(`Bearer ${t}`, 'abd', 'step', 2_000), false, 'another secret')
  assert.equal(workerTokenValid(`Bearer ${t}`, 'abc', 'step', 61_000), false, 'expired')
  assert.equal(workerTokenValid(`Bearer ${t}x`, 'abc', 'step', 2_000), false, 'changed')
  assert.equal(workerTokenValid(`Bearer ${t}`, undefined, 'step', 2_000), false)
  assert.equal(workerTokenValid(undefined, 'abc', 'step', 2_000), false)
  // The secret itself no longer gets a worker in.
  assert.equal(workerTokenValid('Bearer abc', 'abc', 'step', 2_000), false)
  assert.notEqual(mintWorkerToken('abc', 'step'), mintWorkerToken('abc', 'step'), 'one per worker')
})

test("the Modal worker image pins the service's pi version", async () => {
  const fs = await import('node:fs')
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const py = fs.readFileSync(new URL('../infra/modal/steps.py', import.meta.url), 'utf8')
  assert.equal(py.match(/^PI_AI = "([^"]+)"/m)?.[1], pkg.dependencies['@earendil-works/pi-ai'])
})

test('the Modal worker image has every file the step worker imports at run time', async () => {
  const fs = await import('node:fs')
  const py = fs.readFileSync(new URL('../infra/modal/steps.py', import.meta.url), 'utf8')
  const shipped = new Set([...py.matchAll(/add_local_file\(ROOT \/ "src\/([^"]+)"/g)].map((m) => m[1]))
  for (const file of ['step-worker.ts', ...shipped]) {
    const src = fs.readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
    for (const m of src.matchAll(/^import (?!type )[^'\n]*from '\.\/([^']+)'/gm)) assert.ok(shipped.has(m[1]), `${file} imports ./${m[1]}, which steps.py doesn't add`)
  }
})

/** A model call that streams `words` as text deltas, one every `gapMs`, then finishes. */
const wordsStream = (words: string[], gapMs: number, signal?: AbortSignal) => {
  const s = createAssistantMessageEventStream()
  const partial = reply('')
  void (async () => {
    s.push({ type: 'start', partial } as AssistantMessageEvent)
    for (const w of words) {
      if (signal?.aborted) {
        s.push({ type: 'error', reason: 'aborted', error: reply('', { stopReason: 'aborted' }) } as AssistantMessageEvent)
        return s.end()
      }
      s.push({ type: 'text_delta', contentIndex: 0, delta: w, partial } as AssistantMessageEvent)
      await new Promise((r) => setTimeout(r, gapMs))
    }
    const message = reply(words.join(''))
    s.push({ type: 'done', reason: 'stop', message } as AssistantMessageEvent)
    s.end()
  })()
  return s
}

test('a `now` step with no worker polling runs here at once, and starts a worker for the next', async () => {
  let spawns = 0
  const steps = new RemoteSteps({ spawn: async () => void spawns++ })
  const { models, local } = fakeModels()
  const t = Date.now()
  const step = await advance({ thread: 't', latency: 'now', model: { provider: 'p', id: 'm' }, context: { messages: [] }, options: { [REMOTE_OK]: 'now' } }, [directLane(steps.wrap(models), 0)], 0)
  assert.equal(step.message.content[0].text, 'local')
  assert.ok(Date.now() - t < 50)
  assert.equal(local.length, 1)
  assert.equal(spawns, 1)
})

test('a `now` step goes to a polling worker and streams its text back as it comes', async () => {
  const secret = 'x'
  const steps = new RemoteSteps({ spawn: async () => undefined })
  const s = await serve(steps, secret)
  const worker = work({ host: s.host, secret: mintWorkerToken(secret, 'step'), idleMs: 0, log: () => undefined, stream: ((_m: unknown, _c: unknown, o: { signal?: AbortSignal }) => wordsStream(['Hel', 'lo ', 'there'], 120, o.signal)) as unknown as Stream })
  try {
    // Wait until the worker is polling.
    await waitFor(() => steps.status().workers, { label: 'steps.status().workers' })
    await new Promise((r) => setTimeout(r, 20))
    const { models, local } = fakeModels()
    const deltas: { text: string; at: number }[] = []
    const step = await advance(
      { thread: 't', latency: 'now', model: { provider: 'p', id: 'm' }, context: { messages: [] }, options: { [REMOTE_OK]: 'now' }, onEvent: (e) => e.type === 'text_delta' && deltas.push({ text: e.delta, at: Date.now() }) },
      [directLane(steps.wrap(models), 0)],
      0,
    )
    assert.equal(step.message.content[0].text, 'Hello there')
    assert.equal(local.length, 0)
    assert.deepEqual(deltas.map((d) => d.text), ['Hel', 'lo ', 'there'])
    // Streamed, not all at the end.
    assert.ok(deltas[2].at - deltas[0].at >= 100, `deltas came ${deltas[2].at - deltas[0].at}ms apart`)
  } finally {
    await worker
    s.server.close()
  }
})

test('stopping a streamed step stops the call on the worker', async () => {
  const secret = 'x'
  const steps = new RemoteSteps({ spawn: async () => undefined })
  const s = await serve(steps, secret)
  let aborted = false
  const worker = work({
    host: s.host,
    secret: mintWorkerToken(secret, 'step'),
    idleMs: 0,
    log: () => undefined,
    stream: ((_m: unknown, _c: unknown, o: { signal?: AbortSignal }) => {
      o.signal?.addEventListener('abort', () => (aborted = true))
      return wordsStream(Array.from({ length: 40 }, () => 'word '), 50, o.signal)
    }) as unknown as Stream,
  })
  try {
    await waitFor(() => steps.status().workers, { label: 'steps.status().workers' })
    await new Promise((r) => setTimeout(r, 20))
    const { models } = fakeModels()
    const ac = new AbortController()
    const done = advance(
      { thread: 't', latency: 'now', model: { provider: 'p', id: 'm' }, context: { messages: [] }, signal: ac.signal, options: { [REMOTE_OK]: 'now' }, onEvent: (e) => e.type === 'text_delta' && ac.abort() },
      [directLane(steps.wrap(models), 0)],
      0,
    )
    await assert.rejects(done)
    await waitFor(() => aborted, { label: 'the worker stopping its model call', timeoutMs: 2000, everyMs: 20 })
  } finally {
    await worker
    s.server.close()
  }
})

test('a worker that starts but never polls pauses remote steps after one wait', async () => {
  let spawns = 0
  const steps = new RemoteSteps({ spawn: async () => void spawns++, claimWaitMs: 30 })
  const { models, local } = fakeModels()
  const lanes = [directLane(steps.wrap(models), 0)]
  await advance({ thread: 't', latency: 'soon', model: { provider: 'p', id: 'm' }, context: { messages: [] }, options: { [REMOTE_OK]: 'soon' } }, lanes, 0)
  const t = Date.now()
  await advance({ thread: 't', latency: 'soon', model: { provider: 'p', id: 'm' }, context: { messages: [] }, options: { [REMOTE_OK]: 'soon' } }, lanes, 0)
  assert.ok(Date.now() - t < 25, 'the second step did not wait')
  assert.equal(local.length, 2)
  assert.equal(spawns, 1)
})

test("a streamed step's events that don't get through once are sent again, and the reply still comes from the worker", async () => {
  const secret = 'x'
  const steps = new RemoteSteps({ spawn: async () => undefined })
  const s = await serve(steps, secret, { dropEvents: 1 })
  const worker = work({ host: s.host, secret: mintWorkerToken(secret, 'step'), idleMs: 0, log: () => undefined, stream: ((_m: unknown, _c: unknown, o: { signal?: AbortSignal }) => wordsStream(['Hel', 'lo ', 'there'], 120, o.signal)) as unknown as Stream })
  try {
    await waitFor(() => steps.status().workers, { label: 'steps.status().workers' })
    await new Promise((r) => setTimeout(r, 20))
    const { models, local } = fakeModels()
    const deltas: string[] = []
    const step = await advance(
      { thread: 't', latency: 'now', model: { provider: 'p', id: 'm' }, context: { messages: [] }, options: { [REMOTE_OK]: 'now' }, onEvent: (e) => e.type === 'text_delta' && deltas.push(e.delta) },
      [directLane(steps.wrap(models), 0)],
      0,
    )
    assert.equal(step.message.content[0].text, 'Hello there')
    assert.equal(local.length, 0)
    assert.equal(deltas.join(''), 'Hello there')
  } finally {
    await worker
    s.server.close()
  }
})

test('a worker gone partway through a streamed reply: the step runs again here from its start, not a failed run', async () => {
  const steps = new RemoteSteps({ spawn: async () => undefined, leaseMs: 60 })
  const local: unknown[] = []
  const models = {
    getAuth: async () => ({ auth: { apiKey: 'sk-test' } }),
    streamSimple: (_m: unknown, _c: unknown, options: unknown) => {
      local.push(options)
      return wordsStream(['loc', 'al'], 1)
    },
  } as unknown as Models
  // A worker is polling, so the `now` step is handed to it.
  const claiming = steps.claim('w', 2000)
  await new Promise((r) => setTimeout(r, 10))
  const seen: string[] = []
  const done = advance(
    { thread: 't', latency: 'now', model: { provider: 'p', id: 'm' }, context: { messages: [] }, options: { [REMOTE_OK]: 'now' }, onEvent: (e) => seen.push(e.type === 'text_delta' ? e.delta : e.type) },
    [directLane(steps.wrap(models), 0)],
    0,
  )
  const claimed = await claiming
  assert.ok(claimed)
  // Half a reply streams from the worker, then it goes quiet and its lease lapses.
  assert.equal(steps.events(claimed.lease, [{ type: 'start', partial: reply('') }, { type: 'text_delta', contentIndex: 0, delta: 'half a ' }]), true)
  // The service's timers don't hold the process open; the test does.
  const keep = setInterval(() => undefined, 1000)
  const step = await done.finally(() => clearInterval(keep))
  assert.equal(step.message.content[0].text, 'local')
  assert.equal(local.length, 1)
  assert.equal(steps.stats.restarted, 1)
  // The local run's own start comes after what the worker sent: a listener drops the half reply there.
  assert.deepEqual(seen, ['start', 'half a ', 'start', 'loc', 'al', 'done'])
})
