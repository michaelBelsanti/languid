import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseReport, runFromForm, thin, Training, trainingAllowed, type TrainRun } from '../src/training.ts'
import { lossChart, newRunPage, runPage, trainingPage } from '../src/training-page.ts'
import { parseTrainerLine, trainOne } from '../src/train-worker.ts'
import { appRail } from '../src/web.ts'
import { XrpcError } from '../src/atproto/xrpc.ts'

const run: TrainRun = {
  owner: 'did:plc:owner',
  agent: 'void',
  name: 'void-neutral-v0',
  base: 'thinkingmachines/Inkling-2-Mini:peft:65536:free',
  method: 'sft',
  data: { file: '~/train/sft.jsonl' },
  settings: { rank: 16, batch: 16, learningRate: 1e-4, epochs: 1 },
  checkEvery: 50,
  status: 'done',
  step: 447,
  steps: 447,
  evals: [{ label: 'Holdout', pass: 0.9, cases: 100 }],
  basePass: 0.073,
  createdAt: '2026-12-08T10:00:00Z',
  updatedAt: '2026-12-08T12:00:00Z',
}

test('Training is only for the accounts the service lists (LANGUID_TRAINING_HANDLES); none in the code', async () => {
  const list = ' a.example, B.example ,c.example'
  for (const h of ['a.example', 'b.example', 'C.example']) assert.ok(trainingAllowed(h, list), h)
  for (const h of ['scout.languid.ai', '', undefined, 'evil.a.example']) assert.ok(!trainingAllowed(h, list), String(h))
  assert.ok(!trainingAllowed('a.example', ''), 'unset: nobody')
  // The hosted service's list is its settings, not the code.
  const fs = await import('node:fs')
  assert.match(fs.readFileSync('deploy/fly/host.toml', 'utf8'), /LANGUID_TRAINING_HANDLES = "[^"]+"/)
  assert.doesNotMatch(fs.readFileSync('src/training.ts', 'utf8'), /comind|cameron\.stream/)
})

test('the rail shows Training only when asked to', () => {
  const v = { handle: 'cameron.stream', agents: [], path: '/training' }
  assert.match(appRail({ ...v, training: true }), /href="\/training"[^>]*aria-current="page"/)
  assert.doesNotMatch(appRail(v), /href="\/training"/)
})

test('a report keeps what is well formed and refuses a checkpoint that is not a tinker path', () => {
  const r = parseReport({ step: 12, steps: 447, loss: [[11, 20.123456], [12, 'x'], ['a', 1]], status: 'running', evals: [{ label: 'Holdout', pass: 0.9, cases: 100 }, { label: 'x', pass: 3 }] })
  assert.deepEqual(r, { step: 12, steps: 447, loss: [[11, 20.1235]], status: 'running', evals: [{ label: 'Holdout', pass: 0.9, cases: 100 }] })
  assert.throws(() => parseReport({ checkpoint: { step: 1, sampler: 'https://evil' } }))
  assert.equal(parseReport({ status: 'stopped' }).status, undefined, 'only the page stops a run')
  assert.deepEqual(parseReport({ checkpoint: { step: 50, sampler: 'tinker://a:train:0/sampler_weights/x', probe: { pass: 11, total: 12 } } }).checkpoint, { step: 50, sampler: 'tinker://a:train:0/sampler_weights/x', probe: { pass: 11, total: 12 } })
})

test('a new run from the form: an agent of the owner, a known base, a ready method and a file', () => {
  const form = (o: Record<string, string>) => new URLSearchParams({ agent: 'void', base: 'thinkingmachines/Inkling-2-Mini:peft:65536:free', method: 'sft', file: '~/t.jsonl', ...o })
  const agents = [{ name: 'void', did: 'did:plc:void' }]
  const r = runFromForm(form({ name: 'v1', rank: '32', every: '0' }), agents, 'did:plc:owner')
  assert.equal(r.agentDid, 'did:plc:void')
  assert.deepEqual(r.settings, { rank: 32, batch: 16, learningRate: 1e-4, epochs: 1 })
  assert.equal(r.checkEvery, 0)
  assert.throws(() => runFromForm(form({ agent: 'scout' }), agents, 'o'), /Pick an agent/)
  assert.throws(() => runFromForm(form({ base: 'openai/gpt-5' }), agents, 'o'), /start from/)
  assert.throws(() => runFromForm(form({ method: 'rl' }), agents, 'o'), /Only Copy good replies/)
  assert.throws(() => runFromForm(form({ data: 'file', file: '' }), agents, 'o'), /training file/)
  assert.deepEqual(runFromForm(form({ data: 'file' }), agents, 'o').data, { source: 'file', file: '~/t.jsonl' })
  // History is the default: no file needed.
  assert.deepEqual(runFromForm(form({ file: '' }), agents, 'o').data, { source: 'history' })
  assert.throws(() => runFromForm(form({ rank: '7' }), agents, 'o'), /LoRA rank/)
  assert.ok(runFromForm(form({ base: 'tinker://abc:train:0/sampler_weights/step-1' }), agents, 'o'))
})

test('thin keeps at most 2,000 points and always the last', () => {
  const pts = Array.from({ length: 5001 }, (_, i) => [i, i] as [number, number])
  const t = thin(pts)
  assert.equal(t.length, 2000)
  assert.deepEqual(t[t.length - 1], [5000, 5000])
})

test('the trainer’s lines become reports', () => {
  assert.deepEqual(parseTrainerLine('epoch 1 step 3/447 loss 40.7847 (96s)'), { step: 3, steps: 447, loss: [[3, 40.7847]] })
  assert.deepEqual(parseTrainerLine('{"checkpoint": "tinker://a/sampler_weights/x-step50", "step": 50}'), { checkpoint: { step: 50, sampler: 'tinker://a/sampler_weights/x-step50' } })
  assert.deepEqual(parseTrainerLine('{"sampler": "tinker://a/sampler_weights/x", "step": 447}'), { checkpoint: { step: 447, sampler: 'tinker://a/sampler_weights/x' }, done: true })
  assert.equal(parseTrainerLine('7147 conversations -> 7147 examples'), undefined)
})

test('without a Tinker key the worker fails the run with a reason, and starts nothing', async () => {
  const saved = process.env.TINKER_API_KEY
  delete process.env.TINKER_API_KEY
  const reports: unknown[] = []
  try {
    const end = await trainOne({ trainClaim: async () => ({}), trainReport: async (_k, r) => (reports.push(r), { status: 'failed' }) }, 'k', run, () => undefined)
    assert.equal(end, 'failed')
    assert.match(JSON.stringify(reports), /TINKER_API_KEY/)
  } finally {
    if (saved !== undefined) process.env.TINKER_API_KEY = saved
  }
})

test('pages: the list, the form and a run, with no internals in the copy', () => {
  const list = String(trainingPage({ runs: [{ key: 'aaaaaaaaaaaaa', run }], now: Date.parse('2026-12-09T00:00:00Z') }).body)
  assert.match(list, /<h1[^>]*>Training<\/h1>/)
  assert.match(list, /href="\/training\/aaaaaaaaaaaaa"/)
  assert.match(list, /Holdout 90% · base 7%/)
  assert.match(list, /Inkling 2 Mini/)
  const form = String(newRunPage({ agents: [{ name: 'void' }], checkpoints: [{ sampler: 'tinker://x', label: 'void-neutral-v0' }] }).body)
  assert.doesNotMatch(form, /value="rl"|value="dpo"|Not ready/)
  assert.match(form, /<input type="hidden" name="method" value="sft">/)
  assert.match(form, /value="tinker:\/\/x"/)
  assert.match(form, /Start training/)
  const one = String(runPage({ view: { key: 'aaaaaaaaaaaaa', space: 's', run, loss: [[1, 41.7], [447, 19.7]], series: { loss: [[1, 41.7], [447, 19.7]] }, checkpoints: [{ step: 50, sampler: 'tinker://c', probe: { pass: 11, total: 12 }, createdAt: '' }] } }).body)
  assert.match(one, /11 of 12 probes pass/)
  assert.doesNotMatch(one + list + form, /\b(PDS|DID|lexicon|record)s?\b/)
})

test('the loss chart says where it starts and ends', () => {
  assert.match(lossChart([[1, 41.77], [447, 19.73]]), /Loss from 41\.8 at step 1 to 19\.7 at step 447.*<span>Step 1<\/span><span>Loss 19\.7 at step 447<\/span>/s)
  assert.match(lossChart([]), /No loss yet/)
})

test('Training: create, list, claim, report, stop, on a fake space', async () => {
  type Args = { space: string; collection: string; rkey: string; skey: string; record: unknown; members: unknown[] }
  const records = new Map<string, unknown>()
  const blobs = new Map<string, unknown>()
  const members: unknown[] = []
  const actor = {
    did: 'did:plc:training',
    call: async (nsid: string, opts: { body?: Partial<Args>; params?: Partial<Args> }) => {
      const b = (opts?.body ?? opts?.params) as Args
      const k = (r: Args) => `${r.space} ${r.collection} ${r.rkey}`
      if (nsid === 'com.atproto.space.createSpace') return { space: `at://did:plc:training/space/ai.languid.space.train/${b.skey}` }
      if (nsid === 'com.atproto.memberspace.putMembers') return void members.push(...b.members)
      if (nsid === 'com.atproto.space.putRecord') {
        // Like the PDS: the atproto data model has no floats.
        JSON.stringify(b.record, (_k, v) => {
          if (typeof v === 'number' && !Number.isInteger(v)) throw new Error(`float ${v} in ${b.collection}`)
          return v
        })
        return void records.set(k(b), b.record)
      }
      if (nsid === 'com.atproto.space.getRecord') {
        const v = records.get(k(b))
        if (!v) throw new XrpcError('x', 404, 'RecordNotFound', 'no')
        return { uri: 'u', cid: 'c', value: v }
      }
      if (nsid === 'com.atproto.repo.uploadBlob') {
        // Like the PDS: an upload over its blob limit (5 MB by default) is refused.
        if (Buffer.byteLength(JSON.stringify(opts.body)) > 5 * 1024 * 1024) throw new XrpcError('x', 413, 'PayloadTooLarge', 'request entity too large')
        const cid = `bafy${blobs.size}`
        blobs.set(cid, structuredClone(opts.body))
        return { blob: { $type: 'blob', ref: { $link: cid }, mimeType: 'application/json', size: 1 } }
      }
      if (nsid === 'com.atproto.space.getBlob') return blobs.get((b as unknown as { cid: string }).cid)
      if (nsid === 'com.atproto.space.listRecords') return { records: [...records].filter(([key]) => key.startsWith(`${b.space} ${b.collection} `)).map(([key, value]) => ({ uri: key, cid: 'c', value })) }
      throw new Error(`unexpected ${nsid}`)
    },
  }
  const index = new Map<string, string[]>()
  const t = new Training(async () => actor as unknown as import('../src/atproto/space.ts').Actor, {
    keys: (o) => [...(index.get(o) ?? [])].reverse(),
    add: (o, key) => index.set(o, [...(index.get(o) ?? []), key]),
    remove: () => undefined,
  })
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-train-data-'))
  t.dataDir = () => dataDir
  const { status: _s, createdAt: _c, updatedAt: _u, evals: _e, basePass: _b, step: _st, steps: _sts, ...input } = run
  const key = await t.create(input)
  assert.deepEqual(members, [{ did: 'did:plc:owner', read: true, write: false }])
  assert.equal((await t.list('did:plc:owner'))[0].run.status, 'queued')
  assert.equal(await t.get('did:plc:someone-else', key), undefined)
  const claimed = await t.claim('did:plc:owner', 'mac')
  assert.equal(claimed?.run.status, 'running')
  await t.report('did:plc:owner', key, { step: 2, steps: 10, loss: [[1, 3], [2, 2]] })
  await t.report('did:plc:owner', key, { loss: [[3, 1.25]], checkpoint: { step: 3, sampler: 'tinker://c' }, evals: [{ label: 'Holdout', pass: 0.9 }], basePass: 0.073 })
  const view = await t.get('did:plc:owner', key)
  assert.deepEqual(view?.loss, [[1, 3], [2, 2], [3, 1.25]])
  assert.equal(view?.run.settings.learningRate, 1e-4)
  assert.equal(view?.run.basePass, 0.073)
  assert.equal(view?.run.evals?.[0].pass, 0.9)
  assert.equal(view?.run.sampler, 'tinker://c')
  await t.stop('did:plc:owner', key)
  assert.equal((await t.report('did:plc:owner', key, { status: 'running' })).status, 'stopped', 'a stopped run stays stopped')
  assert.equal(await t.claim('did:plc:owner', 'mac'), undefined)

  // A history run: no computer claims it until its data is built, and then only one that downloads it.
  const hk = await t.create({ ...input, name: 'from-history', data: { source: 'history' } })
  assert.equal(await t.claim('did:plc:owner', 'mac', true), undefined, 'not built yet')
  const examples = Array.from({ length: 5 }, (_, i) => ({ messages: [{ role: 'user', content: `q${i} ${'x'.repeat(40)}` }], tools: [] }))
  await t.setDataset('did:plc:owner', hk, examples, { threads: 2, examples: 5, turns: 5, heldOut: 3, tokens: 100, excluded: { 'held-out': 3 } }, 200)
  // Derived data never goes to the PDS (Cameron, 2026-12-11): the record holds the manifest, the service's cache the examples.
  assert.equal((await t.get('did:plc:owner', hk))?.run.data.dataset?.blobs, undefined)
  assert.equal(blobs.size, 0, 'no blob uploaded')
  assert.deepEqual(await t.dataset('did:plc:owner', hk), examples)
  // Big, in text that takes more than a byte a character (it once failed the PDS's 5 MB limit): read back whole.
  const big = Array.from({ length: 400 }, (_, i) => ({ messages: [{ role: 'user', content: `q${i} ${'é漢'.repeat(8_000)}` }], tools: [] }))
  const bk = await t.create({ ...input, name: 'big', data: { source: 'history' } })
  await t.setDataset('did:plc:owner', bk, big, { threads: 1, examples: 400, turns: 400, heldOut: 0, tokens: 1, excluded: {} })
  assert.deepEqual(await t.dataset('did:plc:owner', bk), big)
  // Built again with changed records: the first build's sources stay, and what changed is on the run.
  await t.setDataset('did:plc:owner', bk, big, { threads: 1, examples: 400, turns: 400, heldOut: 0, tokens: 1, excluded: {}, sources: [{ thread: 't1', digest: 'a' }, { thread: 't2', digest: 'b' }] })
  await t.setDataset('did:plc:owner', bk, big, { threads: 1, examples: 400, turns: 400, heldOut: 0, tokens: 1, excluded: {}, sources: [{ thread: 't1', digest: 'a2' }] })
  const rebuilt = (await t.get('did:plc:owner', bk))?.run.data.dataset
  assert.deepEqual([rebuilt?.sources?.length, rebuilt?.drift?.changed, rebuilt?.drift?.missing], [2, ['t1'], ['t2']])
  assert.equal(await t.datasetPath('did:plc:owner', bk), path.join(t.dataDir(), `${bk}.jsonl.gz`))
  // The cache gone (a new machine): DatasetMissing, so the service builds it again from the records.
  fs.rmSync(path.join(t.dataDir(), `${bk}.jsonl.gz`))
  const { DatasetMissing } = await import('../src/training.ts')
  await assert.rejects(t.dataset('did:plc:owner', bk), (e: unknown) => e instanceof DatasetMissing)
  // A failed run tried again: queued, error and data cleared, settings kept.
  await t.fail('did:plc:owner', bk, 'Training data: 413')
  const again = await t.retry('did:plc:owner', bk)
  assert.deepEqual([again.status, again.error, again.data.dataset, again.data.source, again.name], ['queued', undefined, undefined, 'history', 'big'])
  await assert.rejects(t.dataset('did:plc:someone-else', hk), /no such run/)
  assert.equal(await t.claim('did:plc:owner', 'old-mac'), undefined, 'a worker that only trains on files')
  assert.equal((await t.claim('did:plc:owner', 'mac', true))?.key, hk)

  // Rollouts (src/rollouts.ts): a blob per step in the run's space, numbers on the run as text (no floats); a report
  // and rollouts at once both land; a resend of the same step merges.
  const { parseRollouts } = await import('../src/rollouts.ts')
  const rk = await t.create({ ...input, name: 'rl' })
  const ro = (id: string, reward: number) => ({ id, step: 1, group: 'g', reply: id, reward })
  await Promise.all([t.report('did:plc:owner', rk, { step: 1, points: [{ step: 1, values: { reward: 1.5 } }] }), t.addRollouts('did:plc:owner', rk, parseRollouts([ro('a', 1), ro('b', 2)]))])
  await t.addRollouts('did:plc:owner', rk, parseRollouts([ro('c', 1.5)]))
  const rv = await t.get('did:plc:owner', rk)
  assert.equal(rv?.run.step, 1, 'the report kept')
  assert.deepEqual(rv?.run.rollouts?.map((s) => [s.step, s.count, s.groups, s.flat, s.mean]), [[1, 3, 1, 0, '1.5000']])
  assert.deepEqual((await t.rollouts('did:plc:owner', rk, 1))?.rollouts.map((r) => r.id), ['a', 'b', 'c'])
  assert.equal(await t.rollouts('did:plc:someone-else', rk, 1), undefined)
  assert.equal(await t.rollouts('did:plc:owner', rk, 2), undefined)

  // A checkpoint's failing exact-check replays: a blob in the run's space, counts on the checkpoint, the scores kept.
  await t.report('did:plc:owner', rk, { checkpoint: { step: 5, sampler: 'tinker://r5' } })
  await t.setScores('did:plc:owner', rk, 5, { status: 'done', model: 'm', at: '2026-12-10T00:00:00Z' } as never)
  const f = { check: 'no-false-send', episode: 'e1', kind: 'inbound', channel: 'bluesky', message: 'm', calls: [], reply: 'I posted it.' }
  await t.setFailures('did:plc:owner', rk, 5, [f, { ...f, episode: 'e2' }])
  const ck = (await t.get('did:plc:owner', rk))?.checkpoints.find((c) => c.step === 5)
  assert.deepEqual(ck?.failures?.counts, { 'no-false-send': 2 })
  assert.equal(ck?.scores?.status, 'done')
  assert.deepEqual((await t.failures('did:plc:owner', rk, 5))?.map((x) => x.episode), ['e1', 'e2'])
  assert.equal(await t.failures('did:plc:someone-else', rk, 5), undefined)
})

test('a trainer waits while the service builds a run’s data again, then trains on it', async () => {
  const { datasetFile, setDatasetWait } = await import('../src/train-worker.ts')
  setDatasetWait(1)
  let asks = 0
  const client = {
    trainClaim: async () => ({}),
    trainReport: async () => ({ status: 'running' }),
    trainGetDataset: async () => {
      if (++asks < 3) throw new Error('ai.languid.train.getDataset: 503 DatasetBuilding: the training data is being built again')
      return { examples: [{ messages: [{ role: 'user', content: 'hi' }], tools: [] }] }
    },
  }
  const file = await datasetFile(client, 'k', { data: { source: 'history' } } as never)
  assert.equal(asks, 3)
  assert.match(fs.readFileSync(file!, 'utf8'), /"hi"/)
  fs.rmSync(path.dirname(file!), { recursive: true, force: true })
})

test('a streamed dataset: gzipped NDJSON into a file, its drift from the header; the trainer waits through DatasetBuilding', async (t) => {
  const http = await import('node:http')
  const zlib = await import('node:zlib')
  const { LanguidClient } = await import('../src/client.ts')
  const { datasetFile, setDatasetWait } = await import('../src/train-worker.ts')
  setDatasetWait(1)
  const lines = Array.from({ length: 3 }, (_, i) => JSON.stringify({ messages: [{ role: 'user', content: `q${i} é漢` }], tools: [] }))
  let asks = 0
  const srv = http.createServer((req, res) => {
    assert.match(req.url ?? '', /^\/xrpc\/ai\.languid\.train\.streamDataset\?key=k1$/)
    assert.equal(req.headers.authorization, 'Bearer tok')
    if (++asks === 1) return void res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'DatasetBuilding', message: 'being built again; try again in a minute' }))
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'content-encoding': 'gzip', 'x-languid-dataset': JSON.stringify({ examples: 3, drift: { changed: 2, missing: 1 } }) })
    res.end(zlib.gzipSync(lines.join('\n')))
  })
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
  t.after(() => srv.close())
  const c = new LanguidClient(`http://127.0.0.1:${(srv.address() as import('node:net').AddressInfo).port}`, 'tok', 'fern')
  const file = await datasetFile(c, 'k1', { data: { source: 'history' } } as never)
  assert.equal(asks, 2)
  assert.deepEqual(fs.readFileSync(file!, 'utf8').trim().split('\n'), lines)
  fs.rmSync(path.dirname(file!), { recursive: true, force: true })
})

test('a dataset’s sources: a digest per thread; built again, what changed or went since the first build', async () => {
  const { sourceDigest, sourceDrift } = await import('../src/train-dataset.ts')
  const a = { schema_version: 'ATIF-v1.6', agent: { name: 'f', version: '1' }, steps: [{ step_id: 1, source: 'user', message: 'hi' }] } as never
  const b = { schema_version: 'ATIF-v1.6', agent: { name: 'f', version: '1' }, steps: [{ step_id: 1, source: 'user', message: 'hi, edited' }] } as never
  assert.notEqual(sourceDigest(a), sourceDigest(b))
  assert.equal(sourceDigest(a), sourceDigest(structuredClone(a)))
  assert.deepEqual(sourceDrift([{ thread: 't1', digest: sourceDigest(a) }, { thread: 't2', digest: 'x' }, { thread: 't3', digest: 'y' }], [{ thread: 't1', digest: sourceDigest(b) }, { thread: 't3', digest: 'y' }]), { changed: ['t1'], missing: ['t2'] })
  assert.equal(sourceDrift(undefined, []), undefined)
})
