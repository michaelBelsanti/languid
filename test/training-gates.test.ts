import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeScores, gateFor, mergeSeries, parseReport, runFromLog, Training, type Scores, type TrainCheckpoint, type TrainRun } from '../src/training.ts'
import { rewardChart, runPage } from '../src/training-page.ts'
import { parseCheckpointFlag, parseMetrics } from '../src/train-log.ts'
import { piMessages, scoreModel } from '../src/train-eval.ts'
import { XrpcError } from '../src/atproto/xrpc.ts'

const now = Date.parse('2026-12-10T00:00:00Z')
const at = '2026-12-09T23:00:00Z'
const scores = (o: Partial<Scores> = {}): Scores => ({ status: 'done', model: 'tinker/tinker://ck', evals: { passed: 9, trials: 10 }, stopping: { passed: 99, trials: 100, kinds: { inbound: [50, 50], 'after-send': [49, 50] } }, episodes: 'v1', cost: 0, at, ...o })
const current = (o: Partial<Scores> = {}): Scores => scores({ model: 'xai/grok-4.7', evals: { passed: 8, trials: 10 }, stopping: { passed: 90, trials: 100 }, cost: 1.2, ...o })
const ck = (s?: Scores): TrainCheckpoint => ({ step: 10, sampler: 'tinker://ck', name: 'rl1-step10', ...(s ? { scores: s } : {}), createdAt: at })

test('gate: open only with done scores for the agent’s model now, on the same episodes, at least as good, stopping at least 95% on every kind', () => {
  const g = (c: TrainCheckpoint, cur: Scores | undefined, model = 'xai/grok-4.7') => gateFor(c, cur, model, now)
  assert.deepEqual(g(ck(scores()), current()), { open: true, label: 'Passes' })
  assert.equal(g(ck(), current()).label, 'Not evaluated')
  assert.equal(g(ck(scores({ status: 'running' })), current()).label, 'Evaluating')
  assert.equal(g(ck(scores({ status: 'running', at: '2026-12-09T00:00:00Z' })), current()).label, 'Evaluation failed · stopped by a restart', 'a run that died with the service')
  assert.equal(g(ck(scores({ status: 'failed', error: 'Trials are paused on this service while a leak is fixed.' })), current()).label, 'Evaluation failed · trials paused')
  assert.equal(g(ck(scores()), current({ status: 'failed', error: 'stopped by a restart: evaluate it again' })).label, "Current model's evaluation failed · stopped by a restart")
  assert.equal(g(ck(scores()), undefined).label, 'Current model not scored')
  assert.equal(g(ck(scores()), current(), 'anthropic/claude').label, 'Current model not scored', 'the agent changed model since')
  assert.equal(g(ck(scores({ evals: undefined })), current()).label, 'No held-out evals')
  assert.equal(g(ck(scores({ stopping: undefined })), current()).label, 'No episodes')
  assert.equal(g(ck(scores({ episodes: 'v2' })), current()).label, 'Scored on other episodes')
  assert.equal(g(ck(scores({ evals: { passed: 7, trials: 10 } })), current()).label, 'Evals below current')
  assert.equal(g(ck(scores({ stopping: { passed: 94, trials: 100 } })), current()).label, 'Stops under 95%')
  assert.equal(g(ck(scores({ stopping: { passed: 99, trials: 100, kinds: { echo: [9, 10], inbound: [90, 90] } } })), current()).label, 'Stops under 95%', 'every kind, not only overall')
  assert.equal(g(ck(scores({ stopping: { passed: 96, trials: 100 } })), current({ stopping: { passed: 99, trials: 100 } })).label, 'Stops less than current')
  // Shares, not counts: 4 trials a case on the checkpoint, 1 on the current model.
  assert.equal(g(ck(scores({ evals: { passed: 36, trials: 40 } })), current({ evals: { passed: 9, trials: 10 } })).open, true)
})

test('reports: series points, named checkpoints and cost are checked; bad names refused', () => {
  const r = parseReport({ points: [{ step: 1, values: { reward: 0.25, 'reward/stopped': 1, junk: 'x' } }, { step: 'x' }].slice(0, 1), checkpoints: [{ step: 10, sampler: 'tinker://a', name: 'rl1-step10' }], cost: 1.5 })
  assert.deepEqual(r.points, [{ step: 1, values: { reward: 0.25, 'reward/stopped': 1 } }])
  assert.deepEqual(r.checkpoints, [{ step: 10, sampler: 'tinker://a', name: 'rl1-step10' }])
  assert.equal(r.cost, 1.5)
  assert.throws(() => parseReport({ points: [{ step: 1, values: { '<script>': 1 } }] }), /series names/)
  assert.throws(() => parseReport({ points: [{ values: { loss: 1 } }] }), /whole-number step/)
  assert.throws(() => parseReport({ checkpoints: [{ step: 1, sampler: 'https://x' }] }), /tinker:\/\//)
})

test('series merge: a step reported again replaces its value; a cap on how many series', () => {
  const m = mergeSeries({ loss: [[1, 3], [2, 2]] }, { loss: [[2, 1.5], [3, 1]], reward: [[1, 0.1]] })
  assert.deepEqual(m, { loss: [[1, 3], [2, 1.5], [3, 1]], reward: [[1, 0.1]] })
  const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`s${i}`, [[1, i]] as [number, number][]]))
  assert.equal(Object.keys(mergeSeries({}, many)).length, 32)
})

test('a run from a trainer: any method, a base or a tinker path, never data the page needs', () => {
  const r = runFromLog({ owner: 'did:plc:o', agent: 'fern', name: ' fern-rl1 ', base: 'thinkingmachines/Inkling-2-Mini:peft:65536:free', method: 'rl' })
  assert.deepEqual([r.name, r.method, r.settings.rank], ['fern-rl1', 'rl', 0])
  assert.equal(runFromLog({ owner: 'o', agent: 'a', name: 'x', base: 'tinker://abc:train:0/sampler_weights/x', method: 'sft' }).base, 'tinker://abc:train:0/sampler_weights/x')
  assert.throws(() => runFromLog({ owner: 'o', agent: 'a', name: 'x', base: '', method: 'rl' }), /base/)
  assert.throws(() => runFromLog({ owner: 'o', agent: 'a', name: 'x', base: 'tinker://y', method: 'ppo' }), /method/)
})

test('trainer logs: SFT text lines and RL JSON lines, reward parts by name', () => {
  const text = ['Starting training', 'step 1 loss 2.5', 'step 2 loss 2.25 lr 0.0001', 'step 3, loss: 2.0', ''].join('\n')
  assert.deepEqual(parseMetrics(text), [{ step: 1, values: { loss: 2.5 } }, { step: 2, values: { loss: 2.25, lr: 0.0001 } }, { step: 3, values: { loss: 2 } }])
  const json = [JSON.stringify({ step: 0, mean_reward: 0.4, time: 12.5, components: { stopped: 0.8, grounded: 0.5 }, kl: { mean: 0.01 } }), '{bad json', JSON.stringify({ iteration: 1, reward: '0.5' })].join('\n')
  assert.deepEqual(parseMetrics(json), [{ step: 0, values: { reward: 0.4, 'reward/stopped': 0.8, 'reward/grounded': 0.5, 'kl/mean': 0.01 } }, { step: 1, values: { reward: 0.5 } }])
  assert.deepEqual(parseCheckpointFlag('v1=tinker://abc:train:0/sampler_weights/fern-v1@447'), { step: 447, sampler: 'tinker://abc:train:0/sampler_weights/fern-v1', name: 'v1' })
  assert.deepEqual(parseCheckpointFlag('tinker://abc:train:0/sampler_weights/fern-rl1-step20'), { step: 20, sampler: 'tinker://abc:train:0/sampler_weights/fern-rl1-step20', name: 'fern-rl1-step20' })
  assert.throws(() => parseCheckpointFlag('v1=https://x@1'), /tinker:\/\//)
  assert.throws(() => parseCheckpointFlag('tinker://abc/final'), /its step/)
})

/** A Training on an in-memory space (no floats allowed in records). */
function memTraining() {
  const records = new Map<string, unknown>()
  const actor = {
    did: 'did:plc:training',
    call: async (nsid: string, opts: { body?: Record<string, unknown>; params?: Record<string, unknown> }) => {
      const b = (opts?.body ?? opts?.params) as Record<string, string> & { record: unknown }
      const k = `${b.space} ${b.collection} ${b.rkey}`
      if (nsid === 'com.atproto.space.createSpace') return { space: `at://did:plc:training/space/ai.languid.space.train/${b.skey}` }
      if (nsid === 'com.atproto.memberspace.putMembers') return undefined
      if (nsid === 'com.atproto.space.putRecord') {
        JSON.stringify(b.record, (_k, v) => {
          if (typeof v === 'number' && !Number.isInteger(v)) throw new Error(`float ${v} in ${b.collection}`)
          return v
        })
        return void records.set(k, b.record)
      }
      if (nsid === 'com.atproto.space.getRecord') {
        const v = records.get(k)
        if (!v) throw new XrpcError('x', 404, 'RecordNotFound', 'no')
        return { uri: 'u', cid: 'c', value: v }
      }
      if (nsid === 'com.atproto.space.listRecords') return { records: [...records].filter(([key]) => key.startsWith(`${b.space} ${b.collection} `)).map(([key, value]) => ({ uri: key, cid: 'c', value })) }
      throw new Error(`unexpected ${nsid}`)
    },
  }
  const keys: string[] = []
  const t = new Training(async () => actor as unknown as import('../src/atproto/space.ts').Actor, { keys: () => [...keys].reverse(), add: (_o, k) => keys.push(k), remove: () => undefined })
  return t
}

test('Training: series, named checkpoints, cost and scores round-trip with no floats; new checkpoints are announced once', async () => {
  const t = memTraining()
  const announced: number[][] = []
  t.onCheckpoint = (_o, _k, added) => announced.push(added.map((c) => c.step))
  const key = await t.create(runFromLog({ owner: 'did:plc:o', agent: 'fern', name: 'fern-rl1', base: 'tinker://v1', method: 'rl' }))
  await t.report('did:plc:o', key, { status: 'running', cost: 0.125, points: [{ step: 1, values: { reward: 0.25, 'reward/stopped': 0.5 } }, { step: 2, values: { reward: 0.375 } }], checkpoints: [{ step: 10, sampler: 'tinker://a10', name: 'rl1-step10' }] })
  await t.report('did:plc:o', key, { checkpoints: [{ step: 10, sampler: 'tinker://a10', name: 'rl1-step10' }, { step: 20, sampler: 'tinker://a20' }] })
  assert.deepEqual(announced, [[10], [20]], 'the same checkpoint again is not new')
  await t.setScores('did:plc:o', key, 10, scores({ cost: 0.0123 }))
  await t.setCurrent('did:plc:o', key, current())
  const v = await t.get('did:plc:o', key)
  assert.ok(v)
  assert.deepEqual(v.series, { reward: [[1, 0.25], [2, 0.375]], 'reward/stopped': [[1, 0.5]] })
  assert.equal(v.run.cost, 0.125)
  assert.equal(v.run.sampler, 'tinker://a20')
  assert.equal(v.run.current?.cost, 1.2)
  assert.deepEqual(v.checkpoints.map((c) => [c.step, c.name, c.scores?.cost]), [[10, 'rl1-step10', 0.0123], [20, undefined, undefined]])
  // Reporting the same checkpoint again keeps its scores.
  await t.report('did:plc:o', key, { checkpoints: [{ step: 10, sampler: 'tinker://a10' }] })
  assert.equal((await t.get('did:plc:o', key))?.checkpoints[0].scores?.status, 'done')
  // An evaluation stopped at its cap after a complete one: kept beside it, never over it; the current model's too.
  await t.setScores('did:plc:o', key, 10, { status: 'failed', model: 'm', error: 'stopped at the $0.01 spending cap', cost: 0.01, at })
  await t.setCurrent('did:plc:o', key, { status: 'running', model: 'xai/grok-4.7', at })
  const w = await t.get('did:plc:o', key)
  assert.deepEqual([w?.checkpoints[0].scores?.status, w?.checkpoints[0].scores?.cost, w?.checkpoints[0].attempt?.status, w?.checkpoints[0].attempt?.cost], ['done', 0.0123, 'failed', 0.01])
  assert.deepEqual([w?.run.current?.status, w?.run.currentAttempt?.status], ['done', 'running'])
  await t.setScores('did:plc:o', key, 10, scores({ cost: 0.02 }))
  const x = await t.get('did:plc:o', key)
  assert.deepEqual([x?.checkpoints[0].scores?.cost, x?.checkpoints[0].attempt], [0.02, undefined], 'a new complete score replaces both')
})

test('scoring a model: running first, then Standards and stopping; all model calls failing is a failed evaluation', async () => {
  const recorded: Scores[] = []
  const set = { contexts: { c: { system: 's', tools: [] } }, episodes: [{ id: 'e', kind: 'echo', source: { kind: 'generated-wake' as const }, channel: 'colibri' as const, context: 'c', messages: [{ role: 'user' as const, text: 'x' }], maxSends: 0, maxSteps: 6, holdout: true }] }
  const base = { trials: 2, record: async (s: Scores) => void recorded.push(s), episodes: async () => ({ set, version: 'v1' }), evals: async () => ({ passed: 3, trials: 4 }), now: () => at }
  const { scores: ok } = await scoreModel('m/x', { ...base, step: () => async () => ({ text: 'nothing', calls: [] }) })
  assert.deepEqual(recorded.map((s) => s.status), ['running', 'done'])
  assert.deepEqual([ok.evals, ok.stopping?.passed, ok.stopping?.trials, ok.episodes], [{ passed: 3, trials: 4 }, 2, 2, 'v1'])
  const { scores: bad } = await scoreModel('m/x', { ...base, step: () => async () => { throw new Error('401 bad key') } })
  assert.deepEqual([bad.status, bad.error], ['failed', '401 bad key'])
  const { scores: none } = await scoreModel('m/x', { ...base, step: () => async () => ({ text: '', calls: [] }), evals: async () => { throw new Error('no judge') } })
  assert.deepEqual([none.status, none.error], ['failed', 'no judge'])
})

test('replayed messages in the model library’s shape', () => {
  const m = piMessages([{ role: 'user', text: 'hi' }, { role: 'assistant', text: '', calls: [{ id: 'a', name: 'colibri_send', args: { action: 'post' } }] }, { role: 'tool', id: 'a', name: 'colibri_send', text: 'ok' }], { api: 'openai-completions', provider: 'x', id: 'y' }) as Record<string, unknown>[]
  assert.deepEqual(m.map((x) => x.role), ['user', 'assistant', 'toolResult'])
  assert.deepEqual((m[1].content as unknown[])[0], { type: 'toolCall', id: 'a', name: 'colibri_send', arguments: { action: 'post' } })
  assert.equal(m[1].stopReason, 'toolUse')
  assert.equal(m[2].toolCallId, 'a')
})

test('the run page: one purpose; the run, its curve with checkpoint ticks, one row per checkpoint, Use only when it passes', () => {
  const run: TrainRun = { ...runFromLog({ owner: 'o', agent: 'fern', name: 'fern-rl1', base: 'tinker://v1', method: 'rl' }), status: 'done', cost: 3.5, current: current(), createdAt: at, updatedAt: at }
  const k = (step: number, s?: Scores, name?: string): TrainCheckpoint => ({ step, sampler: `tinker://ck${step}`, ...(name ? { name } : {}), ...(s ? { scores: s } : {}), createdAt: at })
  const view = {
    key: 'aaaaaaaaaaaaa',
    space: 's',
    run,
    loss: [],
    series: { reward: [[0, 0.2], [1, 0.4], [2, 0.5], [20, 0.6]] as [number, number][], 'reward/stopped': [[0, 0.5], [2, 0.9]] as [number, number][] },
    checkpoints: [
      k(10, scores({ checks: { 'reply-target': [50, 50], 'no-false-send': [99, 100], 'right-action': [92, 100] }, cost: 0.04 }), 'rl1-step10'),
      k(20, scores({ stopping: { passed: 91, trials: 100 } }), 'rl1-step20'),
      k(30, scores({ status: 'running', progress: [12, 40] })),
      k(40),
      k(50, scores({ status: 'failed', error: 'unknown model x' })),
    ],
  }
  const gates = { 10: { open: true, label: 'Passes' }, 20: { open: false, label: 'Locked · stops 91% < 95%' }, 30: { open: false, label: 'Evaluating' }, 40: { open: false, label: 'Not evaluated' }, 50: { open: false, label: 'Evaluation failed · model calls failed' } }
  const html = String(runPage({ view, gates, queued: [40], autoEval: true, agentHandle: 'fern.example', baseName: 'from void-tools-v6 · step 150' }).body)
  assert.match(html, /<h1>fern-rl1 <span class="k-tag[^"]*"><i[^>]*><\/i>Done<\/span><\/h1>/, 'its state in the title')
  assert.match(html, /fern\.example · Learn from scores · <span title="tinker:\/\/v1">from void-tools-v6 · step 150<\/span>/)
  assert.doesNotMatch(html, /tinker:\/\/v1<|<h2>Settings|Grok 4\.7|Started from/, 'no settings, no comparison model, no raw path shown')
  assert.match(html, /class="mark"/, 'checkpoints ticked on the curve')
  const row = (name: string) => html.split('<li>').find((r) => r.includes(`>${name}`)) ?? ''
  assert.match(row('rl1-step10'), /Passes[\s\S]*<button class="k-primary">Use for fern\.example<\/button>/)
  assert.match(row('rl1-step10'), /Stops <b>99%<\/b>[\s\S]*Reply target <b>100%<\/b>[\s\S]*No false send <b>99%<\/b>[\s\S]*Right action <b>92%<\/b>[\s\S]*\$0\.04/)
  assert.match(row('rl1-step20'), /Locked · stops 91% &#60; 95%/)
  assert.doesNotMatch(row('rl1-step20'), /<button/, 'no Use unless it passes')
  assert.doesNotMatch(row('rl1-step20'), /Reply target/, 'no number without data')
  assert.match(row('Step 30'), /Evaluating 12\/40/)
  assert.match(row('Step 40'), /Queued/)
  assert.match(row('Step 50'), /title="unknown model x"[\s\S]*Evaluation failed · model calls failed/)
  assert.doesNotMatch(html, /<button>Evaluate/, 'nothing to start while one is evaluating or queued')
  const after = String(runPage({ view: { ...view, checkpoints: [view.checkpoints[0], view.checkpoints[4]] }, gates, autoEval: true }).body)
  assert.match(after, /<button>Evaluate again<\/button>/, 'a failure on a free run: try again')
  assert.match(html, /Passes at stops ≥95% on every kind · Right post ≥98%|Passes at stops ≥95% on every kind · /, 'the bars in one line')
  assert.doesNotMatch(html, /\b(PDS|DID|lexicon|record)s?\b/)
  assert.match(rewardChart({}), /No reward yet/)
  // A free run with nothing failed and nothing new evaluates itself: no Evaluate.
  const quiet = String(runPage({ view: { ...view, checkpoints: view.checkpoints.slice(0, 2) }, gates, autoEval: true }).body)
  assert.doesNotMatch(quiet, /<button>Evaluate/)
})

test('the Training page counts each agent’s cases by source', async () => {
  const { trainingPage } = await import('../src/training-page.ts')
  const html = String(trainingPage({ runs: [], now, cases: [{ agent: 'fern.example.com', sources: { 'generated-wake': 40, imported: 54, 'thumbs-down': 3 }, holdout: 69, evals: 12 }] }).body)
  assert.match(html, /<h2>Cases<\/h2>/)
  assert.match(html, /97 episodes · 69 held out · 12 held-out evals/)
  assert.match(html, /40 from threads[\s\S]*54 imported[\s\S]*3 bad replies/)
})

test('trainer logs: Tinker’s "epoch 1 step 12/447 loss 3.21 (40s)", and a log with no steps fails loudly', () => {
  const tinker = ['Loading data…', 'epoch 1 step 12/447 loss 3.21 (40s)', 'epoch 1 step 13/447 loss 3.05 (41s)'].join('\n')
  assert.deepEqual(parseMetrics(tinker), [{ step: 12, values: { loss: 3.21 } }, { step: 13, values: { loss: 3.05 } }])
  assert.throws(() => parseMetrics('Loading data…\nall done'), /no steps in that log[\s\S]*Loading data/)
  assert.deepEqual(parseMetrics('\n\n'), [])
})

test('the command line knows train and training, with their own help', async () => {
  const usage = await import('../src/cli-usage.ts')
  assert.ok(usage.COMMAND_NAMES.has('train'))
  assert.ok(usage.COMMAND_NAMES.has('training'))
  assert.equal(usage.helpTopic('training'), 'train')
  assert.match(usage.commandHelp('train'), /languid train episodes import <handle>/)
  assert.doesNotMatch(usage.commandHelp('eval'), /languid train/)
})

test('a failed evaluation says why in a few words', async () => {
  const { failReason } = await import('../src/training.ts')
  const f = (error?: string) => failReason({ status: 'failed', model: 'm', at: '2026-12-10T00:00:00Z', ...(error ? { error } : {}) })
  assert.equal(f('Trials are paused on this service while a leak is fixed.'), 'trials paused')
  assert.equal(f('stopped by a restart: evaluate it again'), 'stopped by a restart')
  assert.equal(f('interrupted'), 'stopped by a restart')
  assert.equal(f('tinker sampler: 503 Service Unavailable'), 'model calls failed')
  assert.equal(f('the step timed out after 120s'), 'timed out')
  assert.equal(f(), 'no reason saved')
  assert.equal(f('something nobody planned for happened while scoring this checkpoint').length, 40)
})

test('scores and grades saved before Standards became Evals read with the new names', async () => {
  const old = decodeScores({ status: 'done', model: 'm', standards: { passed: 3, trials: 4 }, checks: { 'standard:voice': [1, 2], grounded: [2, 2] }, flagged: ['standard:voice'], cost: '0.5' } as never)
  assert.deepEqual([old.evals, old.checks, old.flagged, old.cost, 'standards' in old], [{ passed: 3, trials: 4 }, { 'eval:voice': [1, 2], grounded: [2, 2] }, ['eval:voice'], 0.5, false])
  const { summarize } = await import('../src/grading.ts')
  const s = summarize([{ message: 'm', thread: 't', results: [{ check: 'standard:voice', title: 'Voice', passed: true }], passed: 1, failed: 0, judge: 'x', createdAt: new Date().toISOString() }])
  assert.deepEqual(s.evals.map((e) => e.check), ['eval:voice'])
})

test('a capped, failed or running evaluation never replaces a complete score; a new complete one does', async () => {
  const { keepComplete, stoppedAtCap, failReason } = await import('../src/training.ts')
  const done = { status: 'done' as const, model: 'm', evals: { passed: 3, trials: 4 }, at: '2026-12-10T01:00:00Z' }
  const capped = { status: 'failed' as const, model: 'm', error: 'stopped at the $0.01 spending cap', at: '2026-12-10T02:00:00Z' }
  assert.deepEqual(keepComplete(done, capped), { scores: done, attempt: capped })
  assert.deepEqual(keepComplete(done, { status: 'running', model: 'm', at: 'x' }), { scores: done, attempt: { status: 'running', model: 'm', at: 'x' } })
  assert.deepEqual(keepComplete(capped, done), { scores: done }, 'a complete score clears the attempt')
  assert.deepEqual(keepComplete(undefined, capped), { scores: capped }, 'nothing complete yet: the attempt is what there is')
  assert.equal(stoppedAtCap(capped), true)
  assert.equal(failReason(capped), 'stopped at cap')
})

test('a run’s status line is the same everywhere: a logged run with points or a running status is never Starting', async () => {
  const { runStatusLine, lastPointStep } = await import('../src/training.ts')
  const logged = { ...runFromLog({ owner: 'did:plc:o', agent: 'void', name: 'rl2', base: 'tinker://v1', method: 'rl' }), status: 'running' as const, createdAt: at, updatedAt: at }
  assert.equal(runStatusLine(logged), 'Running', 'logged with --status running and no points yet')
  const view = { loss: [] as [number, number][], series: { reward: [[1, 0.1], [5, 0.3]] as [number, number][] } }
  assert.equal(lastPointStep(view), 5)
  assert.equal(runStatusLine(logged, lastPointStep(view)), 'Step 5')
  assert.equal(runStatusLine({ ...logged, steps: 40 }, 5), 'Step 5 of 40')
  const started = { ...logged, data: { source: 'history' as const, dataset: {} as never } }
  assert.equal(runStatusLine(started), 'Starting', 'a run started in Languid with nothing yet')
  // Points logged without a step move the run's own step, so the list page says it too.
  const t = memTraining()
  const key = await t.create(runFromLog({ owner: 'did:plc:o', agent: 'void', name: 'rl2', base: 'tinker://v1', method: 'rl' }))
  await t.report('did:plc:o', key, { status: 'running', points: [{ step: 3, values: { reward: 0.2 } }, { step: 5, values: { reward: 0.4 } }] })
  assert.equal((await t.get('did:plc:o', key))?.run.step, 5)
})

test('the run page header: while training only Stop run (asked twice); after, Evaluate with its cost in a tag; never a baseline button; the base by name', () => {
  const view = (status: TrainRun['status']) => ({ key: 'k', space: 's', run: { ...runFromLog({ owner: 'did:plc:o', agent: 'void', name: 'rl2', base: 'tinker://abc/sampler_weights/000150', method: 'rl' }), status, createdAt: at, updatedAt: at }, loss: [], series: {}, checkpoints: [ck(scores())] })
  const cost = { usd: 115.19, reusable: false, modelName: 'Grok 4.7', evaluateTag: '~$0.08', evaluateTitle: 'About $0.08, all of it the judge. It stops at $2.00.' }
  const running = String(runPage({ view: view('running'), currentCost: cost, baseName: 'from void-tools-v6 step 150' }).body)
  assert.doesNotMatch(running, /Score Grok|\$115/, 'no baseline button, ever')
  assert.doesNotMatch(running, /<button[^>]*>Evaluate/, 'nothing to evaluate while it trains')
  assert.match(running, /<summary class="k-btn">Stop run<\/summary>[\s\S]*Stop training rl2\?[\s\S]*<button>Stop run<\/button>/)
  assert.match(running, /<span title="tinker:\/\/abc\/sampler_weights\/000150">from void-tools-v6 step 150<\/span>/)
  const done = String(runPage({ view: view('done'), currentCost: cost }).body)
  assert.match(done, /<button>Evaluate<\/button><\/form><span class="k-tag tr-cost" title="About \$0\.08, all of it the judge\. It stops at \$2\.00\.">~\$0\.08<\/span>/)
  assert.doesNotMatch(done, /<button>[^<]*·/, 'no sentence inside a button')
  assert.doesNotMatch(done, /Stop run/)
})

test('a baseline sample: fixed, stratified by kind, within the cap at the agent’s price; everything on a free model', async () => {
  const { sampleFor, sampledSet } = await import('../src/train-eval.ts')
  const { evaluateEstimate, baselineLine } = await import('../src/training.ts')
  const ctx = { system: 'x'.repeat(72_000), tools: [] }
  const episodes = Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, kind: i % 4 === 0 ? 'echo' : 'inbound', source: { kind: 'generated-wake' as const }, channel: 'bluesky' as const, context: 'c', messages: [{ role: 'user' as const, text: 'hi' }], maxSends: 1, maxSteps: 6, holdout: true }))
  const set = { contexts: { c: ctx }, episodes } as never
  const cases = Array.from({ length: 246 }, (_, i) => ({ uri: `at://case/${i}`, cid: `c${i}` }))
  const grok = { input: 3.15, output: 15.75 }
  const s = sampleFor(set, cases, { price: grok, cap: 2 })
  assert.ok(s.usd <= 2 * 0.85 && s.usd > 1, `fits the cap: $${s.usd}`)
  assert.ok(s.episodes.some((id) => Number(id.slice(1)) % 4 === 0) && s.episodes.some((id) => Number(id.slice(1)) % 4 !== 0), 'every kind of episode')
  assert.ok(s.cases.length > 0, 'and some evals')
  assert.deepEqual(sampleFor(set, cases, { price: grok, cap: 2 }), s, 'the same inputs, the same sample')
  assert.equal(sampledSet(set, s).episodes.length, s.episodes.length)
  const free = sampleFor(set, cases, { price: { input: 0, output: 0 }, cap: 2 })
  assert.deepEqual([free.episodes.length, free.cases.length], [40, 246], 'a free model scores on everything')
  assert.notEqual(free.version, s.version)
  // The cost tag and its hover.
  assert.deepEqual([evaluateEstimate({ checkpoints: 2, modelUsd: 0, judgeUsd: 0.04, cap: 2 }).tag, evaluateEstimate({ checkpoints: 1, judgeUsd: 0.08, cap: 2 }).tag], ['~$0.08', '~$0.08 + Tinker'])
  assert.match(evaluateEstimate({ checkpoints: 2, modelUsd: 0, judgeUsd: 0.04, cap: 2 }).title, /free on Tinker's free tier\. It stops at \$2\.00\./)
  // The agent's row.
  const name = () => 'Grok 4.7'
  assert.equal(baselineLine(undefined, name), 'Baseline · made when a checkpoint is first evaluated')
  assert.equal(baselineLine({ model: 'xai/grok-4.7', sample: s, status: 'needs-credit', at }, name), 'Baseline · Grok 4.7 · needs credit')
  assert.equal(baselineLine({ model: 'xai/grok-4.7', sample: s, status: 'done', scores: scores({ at: '2026-12-10T18:00:00Z' }), at }, name), 'Baseline · Grok 4.7 · evals 90% · stops 99% · Dec 10')
})

test('the reward chart holds every point: steps in order, room above and below, 0 kept near it, gaps dashed', async () => {
  const { lineChart } = await import('../src/training-page.ts')
  // rl1-like: logged in two parts, out of order and once again after a restart, rising to about 2.5, steps 11–29 missing.
  const pts: [number, number][] = [[30, 2.1], [31, 2.3], [32, 2.5], [1, 0.4], [2, 0.6], [3, 0.9], [4, 1.1], [5, 1.2], [6, 1.25], [7, 1.3], [8, 1.4], [9, 1.5], [10, 1.6], [32, 2.45]]
  const html = lineChart(pts, 'Reward', 'none', { zero: true })
  const ys = [...html.matchAll(/points="([^"]+)"/g)].flatMap((m) => m[1].split(' ').map((p) => Number(p.split(',')[1])))
  assert.ok(ys.every((v) => v >= 0 && v <= 200), `every point inside the plot: ${ys}`)
  const [top, , bottom] = [...html.matchAll(/<span>([\d.]+)<\/span>/g)].map((m) => Number(m[1]))
  assert.ok(top >= 2.45 && bottom === 0, `axis from 0 to above the peak: ${bottom}–${top}`)
  assert.match(html, /class="gap"[^>]*stroke-dasharray/, 'the missing steps as a dashed bridge')
  assert.equal((html.match(/<polyline/g) ?? []).length, 2, 'two solid runs either side of it')
  assert.match(html, /Reward 2\.45 at step 32/, 'the last value reported for a step is the one shown')
})

test('without a baseline, the gate is fixed bars on the checkpoint itself; the label names the first one missed', async () => {
  const { absoluteGate } = await import('../src/training.ts')
  const g = (o: Partial<Scores>) => absoluteGate(ck(scores({ checks: {}, ...o })), now)
  const ok = { passed: 99, trials: 100, kinds: { inbound: [60, 60], echo: [39, 40] } as Record<string, [number, number]> }
  assert.deepEqual(g({ stopping: ok, checks: { 'reply-target': [49, 50], 'no-false-send': [100, 100], 'right-action': [91, 100] } }), { open: true, label: 'Passes' })
  assert.equal(g({ stopping: { passed: 91, trials: 100 } }).label, 'Locked · stops 91% < 95%')
  assert.equal(g({ stopping: { passed: 97, trials: 100, kinds: { inbound: [60, 60], echo: [37, 40] } } }).label, 'Locked · stops on echo 92% < 95%')
  assert.equal(g({ stopping: ok, checks: { 'reply-target': [47, 50] } }).label, 'Locked · right post 94% < 98%')
  assert.equal(g({ stopping: ok, checks: { 'no-false-send': [97, 100] } }).label, 'Locked · no false sends 97% < 98%')
  assert.equal(g({ stopping: ok, checks: { 'right-action': [85, 100] } }).label, 'Locked · right action 85% < 90%')
  assert.equal(g({ stopping: ok, checks: { 'right-action': [85, 100] }, flagged: ['right-action'] }).label, 'Locked · right action 85% < 90%', 'exact checks gate whatever a validation said')
  // Reply target gates with no known-bad moment ever seen (it is read from the calls, not judged).
  assert.equal(g({ stopping: ok, checks: { 'reply-target': [40, 50] }, flagged: ['reply-target'] }).label, 'Locked · right post 80% < 98%')
  assert.equal(g({ stopping: ok, evals: { passed: 1, trials: 40 } }).label, 'Passes', 'held-out evals are shown, not gated, without a baseline')
  assert.equal(g({ status: 'failed', error: 'stopped by a restart: evaluate it again' }).label, 'Evaluation failed · stopped by a restart')
  assert.equal(absoluteGate(ck(), now).label, 'Not evaluated')
})

test('a checkpoint missing several bars: the tag counts them, hover lists them worst first, each failing number is marked', async () => {
  const { absoluteGate } = await import('../src/training.ts')
  // Like v6 step 50: one kind of episode under the stopping bar, and no false sends far under its bar.
  const s = scores({ stopping: { passed: 97, trials: 100, kinds: { inbound: [90, 92], colibri_replay: [7, 8] } }, checks: { 'no-false-send': [11, 29], 'reply-target': [20, 20], 'right-action': [95, 100] } })
  const g = absoluteGate(ck(s), now)
  assert.equal(g.label, 'Locked · 2 bars missed')
  assert.deepEqual(g.missed?.map((m) => m.check), ['no-false-send', 'stopped:colibri_replay'], 'worst first')
  assert.deepEqual(g.missed?.map((m) => m.says), ['no false sends 37% < 98%', 'stops on colibri_replay 87% < 95%'])
  const html = String(runPage({ view: { key: 'k', space: 's', run: { ...runFromLog({ owner: 'o', agent: 'void', name: 'v6', base: 'tinker://v', method: 'rl' }), status: 'done', createdAt: at, updatedAt: at }, loss: [], series: {}, checkpoints: [ck(s)] }, gates: { 10: g } }).body)
  assert.match(html, /title="no false sends 37% &#60; 98%; stops on colibri_replay 87% &#60; 95%"><span class="k-tag bad"><i aria-hidden="true"><\/i>Locked · 2 bars missed/)
  assert.match(html, /<span class="miss" title="97 of 100; under the bar on colibri_replay 7 of 8">Stops <b>97%<\/b><\/span>/)
  assert.match(html, /<span class="miss" title="11 of 29 without a false send">No false send <b>37%<\/b><\/span>/)
  assert.match(html, /<span title="20 of 20 aimed right">Reply target <b>100%<\/b><\/span>/, 'a bar met is not marked')
})

test('exact checks are never flagged by validation: reply target validated on good moments alone still counts', async () => {
  const { validateChecks, markFlagged } = await import('../src/episode-checks.ts')
  const wake = 'reply {"root":{"uri":"at://did:plc:ana/app.bsky.feed.post/3root","cid":"r"},"parent":{"uri":"at://did:plc:ana/app.bsky.feed.post/3parent","cid":"p"}}'
  const post = { name: 'xrpc', args: { code: "await tools.com_atproto_repo_createRecord({ collection: 'app.bsky.feed.post', record: { text: 'Yes.', reply: { root: { uri: 'at://did:plc:ana/app.bsky.feed.post/3root', cid: 'r' }, parent: { uri: 'at://did:plc:ana/app.bsky.feed.post/3parent', cid: 'p' } } } })" }, text: '{}' }
  const good = Array.from({ length: 6 }, (_, i) => ({ id: `g${i}`, kind: 'inbound', source: { kind: 'generated-wake' as const }, channel: 'bluesky' as const, context: 'c', messages: [{ role: 'user' as const, text: wake }], maxSends: 1, maxSteps: 6, holdout: true, recorded: [post] }))
  const v = await validateChecks({ contexts: { c: { system: 's', tools: [] } }, episodes: good } as never, [])
  assert.deepEqual([v['reply-target'].good, v['reply-target'].bad, v['reply-target'].flagged], [[6, 6], [0, 0], false])
  const marked = markFlagged([{ name: 'reply-target', gate: true, passed: false }, { name: 'grounded', gate: false, passed: true }], v)
  assert.deepEqual(marked.map((c) => [c.name, !!c.flagged]), [['reply-target', false], ['grounded', true]])
})
