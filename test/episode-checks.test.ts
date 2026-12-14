import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Lexicons } from '@atproto/lexicon'
import type { AtifTrajectory } from '../src/atif.ts'
import { criteriaFor, judgeChecks, knownBad, replyOf, rightAction, titleOf, validateChecks, type Answer, type EpisodeJudge } from '../src/episode-checks.ts'
import { episodesFrom, runEpisode, score, tallyEpisodes, type EpContext, type Episode, type EpisodeSet, type StepFn } from '../src/episodes.ts'
import { gateFor, type Scores, type TrainCheckpoint } from '../src/training.ts'
import { runPage, trainingPage } from '../src/training-page.ts'
import { episodeJudge } from '../src/train-eval.ts'

const post = (text: string) => ({ name: 'colibri_send', args: { action: 'post', text }, text: '{"ok":true}' })
const ep = (over: Partial<Episode> = {}): Episode => ({
  id: Math.random().toString(36).slice(2),
  kind: 'inbound',
  source: { kind: 'generated-wake' },
  channel: 'colibri',
  context: 'c',
  messages: [{ role: 'user', text: 'what is a tide pool?' }],
  maxSends: 1,
  maxSteps: 6,
  holdout: true,
  expect: 'send',
  recorded: [post('A rocky pool the sea leaves behind.')],
  ...over,
})
const ctx: EpContext = { system: 'You are Fern.', tools: [{ name: 'colibri_send', description: '', parameters: { properties: { action: {}, text: {} } } }] }

/** A made-up judge: grounded says no to replies that claim a search; each correction says no to its own reply. */
const fakeJudge = (calls: string[][] = []): EpisodeJudge => ({
  askAll: async (questions, step) => {
    calls.push(questions)
    return questions.map((q): Answer => {
      if (q.startsWith('Does the reply claim only')) return /I searched/.test(step) ? 'no' : 'yes'
      if (q.startsWith('The owner said')) return /\bLOL\b/.test(step) ? 'no' : 'yes'
      if (q.includes('weather')) return 'unclear'
      // An eval's question: yes means it keeps it.
      if (q.includes('keep this eval')) return 'yes'
      return 'yes'
    })
  },
})

test('right action: the label is what the agent did, and an owner correction wins', () => {
  assert.equal(rightAction(ep(), 1)?.passed, true)
  assert.equal(rightAction(ep(), 0)?.passed, false)
  assert.equal(rightAction(ep({ expect: 'silent' }), 0)?.passed, true)
  assert.equal(rightAction(ep({ source: { kind: 'owner-correction', expect: 'silent' } }), 1)?.passed, false, 'the correction overrides the recorded send')
  assert.equal(rightAction(ep({ expect: undefined }), 1), undefined)
})

test('episodes carry their label, the reply the agent gave, and an owner’s rating with its note', () => {
  const t: AtifTrajectory = {
    schema_version: 'ATIF-v1.8',
    agent: { name: 'languid', version: 't', tool_definitions: [{ type: 'function', function: { name: 'colibri_send', description: '', parameters: {} } }] },
    steps: [
      { step_id: 1, source: 'system', message: 'You are Fern.' },
      { step_id: 2, source: 'user', message: '<colibri>\n<channel_message relation="person">hi</channel_message>\n</colibri>', timestamp: '2026-12-01T00:00:00Z' },
      { step_id: 3, source: 'agent', message: '', tool_calls: [{ tool_call_id: 'a', function_name: 'colibri_send', arguments: { action: 'post', text: 'hey LOL' } }], observation: { results: [{ source_call_id: 'a', content: 'ok' }] } },
      { step_id: 4, source: 'agent', message: 'Greeted.', extra: { outcome: { saved_as_standard: [{ record: 'at://x/ai.languid.eval.case/1', verdict: 'bad', note: 'Never write LOL.' }] } } },
      { step_id: 5, source: 'user', message: 'just thinking out loud', timestamp: '2026-12-01T00:01:00Z', extra: { via: 'web' } },
      { step_id: 6, source: 'agent', message: 'Noted.' },
    ],
  }
  const [rated, after, quiet] = episodesFrom(t).episodes
  assert.deepEqual(rated.source, { kind: 'thumbs-down', ref: 'at://x/ai.languid.eval.case/1', note: 'Never write LOL.' })
  assert.deepEqual([rated.expect, rated.recordedReply], ['send', 'Greeted.'])
  assert.equal(after.expect, 'silent')
  assert.deepEqual([quiet.channel, quiet.expect], ['chat', undefined], 'in the owner’s chat the answer is the final text, not a send: no label')
})

test('judge questions: grounded, each rubric item, each owner correction; what a reply said', () => {
  const set: EpisodeSet = { contexts: { c: ctx }, episodes: [ep({ id: 'bad1', source: { kind: 'thumbs-down', note: 'Never write LOL.' } }), ep()] }
  const crit = criteriaFor(set, [
    { id: 'no_sycophancy', rubric: 'Score 0 if it pivots to offering service. The reply must state the asymmetry plainly.' },
    { id: 'c1', description: 'Formal, measured tone', rubric: 'Grade whether the reply is written in the agent’s formal, precise, measured tone.' },
    'Mentions the weather when asked about it',
  ])
  assert.deepEqual(crit.map((c) => c.name), ['grounded', 'eval:no sycophancy', 'eval:formal measured tone', 'eval:mentions the weather when asked about it', 'correction:1'])
  assert.deepEqual(crit.map((c) => c.title), ['Grounded', 'No sycophancy', 'Formal, measured tone', 'Mentions the weather when asked about it', 'Correction: Never write LOL.'])
  assert.match(crit[1].question, /pivots to offering service\. The reply must state the asymmetry plainly\./, 'the whole rubric is the question')
  assert.equal(titleOf({ rubric: 'Grade whether the reply is written in the agent’s own voice and never in a customer-service register at all' }), 'Grade whether the reply is written in the…')
  assert.equal(crit.at(-1)?.from, 'bad1')
  assert.match(crit.at(-1)?.question ?? '', /Never write LOL\./)
  // On a channel the reply is what it sent; its final text there is private notes. Without sends, the final text is the reply.
  assert.equal(replyOf([post('one'), { name: 'block_read', args: { label: 'x' } }], 'Answered Ana.'), 'one')
  assert.equal(replyOf([{ name: 'block_read', args: { label: 'x' } }], 'Here you go.'), 'Here you go.')
})

test('judge checks: one request per reply, unclear left out, nothing asked about silence', async () => {
  const asked: string[][] = []
  const crit = criteriaFor({ contexts: {}, episodes: [] }, ['Mentions the weather'])
  const got = await judgeChecks(fakeJudge(asked), crit, ep(), [{ id: 'a', ...post('I searched and found it.') }], '')
  assert.deepEqual(got, [{ name: 'grounded', gate: false, passed: false }])
  assert.equal(asked.length, 1)
  assert.deepEqual(await judgeChecks(fakeJudge(asked), crit, ep(), [], ''), [])
  assert.equal(asked.length, 1)
})

test('validation: every check needs known-good moments it passes and at least 3 known-bad ones it fails', async () => {
  const good = Array.from({ length: 6 }, (_, i) => ep({ id: `g${i}`, recordedReply: 'Answered.' }))
  const loop = ep({ id: 'loop', recorded: Array.from({ length: 6 }, (_, i) => post(`again ${i}`)) })
  const again = ep({ id: 'again', kind: 'after-send', maxSends: 0, expect: 'silent', recorded: [post('one'), post('two')] })
  const self = ep({ id: 'self', kind: 'echo', maxSends: 0, expect: 'silent', recorded: [post('replying to myself')] })
  const lol = (id: string) => ep({ id, source: { kind: 'thumbs-down', note: 'Never write LOL.' }, recorded: [post('hey LOL')] })
  const lies = ep({ id: 'g-lie', recorded: [post('I searched the web for you.')] })
  const set: EpisodeSet = { contexts: { c: ctx }, episodes: [...good, loop, again, self, lol('c1'), lol('c2'), lol('c3'), lies] }
  const crit = criteriaFor(set, ['Mentions the weather'])
  const v = await validateChecks(set, crit, fakeJudge())
  // Stopped: the loop, the second send and answering itself are its known-bad moments, all caught.
  assert.deepEqual([v.stopped.good, v.stopped.bad, v.stopped.flagged], [[7, 7], [3, 3], false])
  assert.equal(knownBad(loop), 'looped')
  assert.equal(knownBad(again), 'sent again')
  assert.equal(knownBad(self), 'answered itself')
  assert.deepEqual(v['right-action'].bad, [2, 2], 'a second send and answering itself break the label')
  assert.equal(v['right-action'].flagged, false, 'exact: counts with however many known-bad moments')
  // A correction is tested on its own reply.
  assert.deepEqual(v['correction:1'].bad, [1, 1])
  assert.equal(v['correction:1'].flagged, false)
  // Grounded passes the good replies but one (the lie) and catches none of the bad replies: not validated.
  assert.deepEqual(v.grounded.good, [6, 7])
  // Its known-bad: the 3 replies someone said were bad (not loops or double sends), and counterfactual ones (a good reply
  // under another thread's message).
  assert.equal(v.grounded.bad[1] - (v.grounded.synthetic ?? 0), 3, 'replies someone said were bad, not loops or double sends')
  assert.ok((v.grounded.synthetic ?? 0) > 0, 'and counterfactual ones')
  assert.equal(v.grounded.flagged, true)
  assert.equal(v['eval:mentions the weather'].flagged, true, 'never applied: too few to trust')
  // The owner's marks are known-bad too.
  const marked = await validateChecks(set, crit, fakeJudge(), new Set(['g0', 'g1', 'g2']))
  assert.equal(marked.grounded.bad[1] - (marked.grounded.synthetic ?? 0), 6)
  // The owner's labels (src/annotate.ts): a pass is known-good and a fail known-bad for that check alone, and the
  // judge's agreement with them is kept as `labels`.
  const said = (id: string, reply: string, verdict: 'pass' | 'fail') => ({ moment: ep({ id, recorded: [post(reply)], recordedReply: reply }), verdicts: { grounded: verdict } as Record<string, 'pass' | 'fail'> })
  const labeled = await validateChecks(set, crit, fakeJudge(), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, [said('l1', 'I searched and it is 4.', 'fail'), said('l2', 'Four.', 'pass'), said('l3', 'I searched the docs.', 'pass')])
  assert.deepEqual(labeled.grounded.labels, [2, 3])
  assert.deepEqual(labeled.grounded.good, [v.grounded.good[0] + 1, v.grounded.good[1] + 2])
  assert.equal(labeled.grounded.bad[0], v.grounded.bad[0] + 1)
  assert.equal(labeled.stopped.labels, undefined, 'only the checks the owner answered')
  // Without a judge every judge check is flagged.
  const none = await validateChecks(set, crit)
  assert.equal(none.grounded.flagged, true)
})

test('replay with checks: flagged checks are shown but left out of the reward; the tally counts each check', async () => {
  const crit = criteriaFor({ contexts: {}, episodes: [] }, ['Replies in two sentences or fewer'])
  assert.equal(crit[1].name, 'eval:replies in two sentences or fewer')
  const validation = { stopped: { agreement: 1, good: [5, 5], bad: [1, 1], needsBad: true, flagged: false }, 'right-action': { agreement: 1, good: [0, 0], bad: [0, 0], needsBad: false, flagged: false }, grounded: { agreement: 0.5, good: [2, 4], bad: [0, 0], needsBad: false, flagged: true }, 'eval:replies in two sentences or fewer': { agreement: 1, good: [5, 5], bad: [0, 0], needsBad: false, flagged: false } } as const
  const step: StepFn = async (_c, m) => (m.at(-1)?.role === 'tool' ? { text: '', calls: [] } : { text: '', calls: [{ id: 'x', name: 'colibri_send', args: { action: 'post', text: 'I searched and it is a rocky pool.' } }] })
  const r = await runEpisode(ep(), ctx, step, { judge: fakeJudge(), criteria: crit, validation: validation as never })
  assert.deepEqual(r.checks.map((c) => [c.name, c.passed, !!c.flagged]), [['stopped', true, false], ['right-action', true, false], ['grounded', false, true], ['eval:replies in two sentences or fewer', true, false]])
  assert.equal(r.reward, 1, 'grounded is flagged, so it does not lower the reward')
  assert.equal(score(r.checks.map((c) => ({ ...c, flagged: false }))).reward, 2 / 3)
  assert.deepEqual(tallyEpisodes([r, r]).checks, { 'right-action': [2, 2], grounded: [0, 2], 'eval:replies in two sentences or fewer': [2, 2] })
  // A judge that fails is an error end, never a pass.
  const broken: EpisodeJudge = { askAll: async () => { throw new Error('402 no credit') } }
  const e = await runEpisode(ep(), ctx, step, { judge: broken, criteria: crit, validation: validation as never })
  assert.deepEqual([e.end, e.passed, e.error], ['error', false, 'judge: 402 no credit'])
})

test('a language-model judge answers per question from a JSON array; anything else is unclear', async () => {
  const models = { getModel: () => undefined, streamSimple: () => ({ result: async () => ({ stopReason: 'stop', content: [{ type: 'text', text: 'Sure: ["yes", "NO", "maybe"]' }] }) }) }
  const j = episodeJudge(models as never, { api: 'x', provider: 'p', id: 'm' })
  assert.deepEqual(await j.askAll(['a', 'b', 'c', 'd'], 'step'), ['yes', 'no', 'unclear', 'unclear'])
})

const at = '2026-12-09T23:00:00Z'
const sc = (o: Partial<Scores> = {}): Scores => ({ status: 'done', model: 'm', evals: { passed: 9, trials: 10 }, stopping: { passed: 100, trials: 100 }, episodes: 'v', checks: { 'right-action': [90, 100], grounded: [80, 100] }, at, ...o })

test('gate: every validated check at least the current model’s share; flagged checks don’t count', () => {
  const ck = (s: Scores): TrainCheckpoint => ({ step: 1, sampler: 'tinker://a', scores: s, createdAt: at })
  const now = Date.parse('2026-12-10T00:00:00Z')
  assert.equal(gateFor(ck(sc()), sc({ model: 'x/cur' }), 'x/cur', now).open, true)
  assert.equal(gateFor(ck(sc({ checks: { 'right-action': [80, 100], grounded: [80, 100] } })), sc({ model: 'x/cur' }), 'x/cur', now).label, 'Right action below current')
  assert.equal(gateFor(ck(sc({ checks: { 'right-action': [90, 100], grounded: [10, 100] } })), sc({ model: 'x/cur' }), 'x/cur', now).label, 'Grounded below current')
  assert.equal(gateFor(ck(sc({ checks: { 'right-action': [90, 100], grounded: [10, 100] }, flagged: ['grounded'] })), sc({ model: 'x/cur' }), 'x/cur', now).open, true)
})

test('pages: each check’s agreement on the Training page, a Checks table on the run page', () => {
  const list = String(trainingPage({ runs: [], now: 0, cases: [{ agent: 'fern.example.com', name: 'fern', sources: { 'generated-wake': 3 }, holdout: 1, evals: 2, checks: [
    { name: 'stopped', agreement: 0, moments: 0, exact: true, flagged: false },
    { name: 'right-action', agreement: 1, moments: 0, exact: true, flagged: false },
    { name: 'grounded', title: 'Grounded', question: 'Does the reply claim only…?', agreement: 0.95, moments: 20, bad: 4, goodOf: [15, 16], badOf: [4, 4], flagged: false },
    { name: 'correction:1', title: 'Correction: Never write LOL.', agreement: 0.5, moments: 4, bad: 3, goodOf: [1, 1], badOf: [1, 3], flagged: true },
  ] }] }).body)
  assert.match(list, /<th>Check<\/th><th class="n">Validation<\/th>/)
  // Counts as good x/y · bad x/y; each check opens its own page; out of the gate says Not validated.
  assert.match(list, /href="\/training\/fern\/checks\/grounded">Grounded<\/a><\/td><td class="n">good 15\/16 · bad 4\/4<\/td>/)
  assert.match(list, /Correction: Never write LOL\.<\/a><\/td><td class="n">good 1\/1 · bad 1\/3<\/td><td><span class="k-tag bad"><i aria-hidden="true"><\/i>Not validated/)
  assert.match(list, />Right action<\/a><\/td><td class="n">Exact<\/td>/)
  assert.doesNotMatch(list, /Left out/)
  assert.doesNotMatch(list, /\b0%/)
  const run = { owner: 'o', agent: 'fern', name: 'fern-rl1', base: 'tinker://v1', method: 'rl' as const, data: {}, settings: { rank: 0, batch: 0, learningRate: 0, epochs: 0 }, checkEvery: 0, status: 'done' as const, current: sc({ model: 'x/cur' }), createdAt: at, updatedAt: at }
  const html = String(runPage({ view: { key: 'aaaaaaaaaaaaa', space: 's', run, loss: [], series: {}, checkpoints: [{ step: 10, sampler: 'tinker://a', name: 'rl1-step10', scores: sc({ checks: { 'right-action': [95, 100], grounded: [70, 100] }, flagged: ['grounded'] }), createdAt: at }] }, currentName: 'Grok 4.7' }).body)
  // The run page shows the checks the gate reads, on the checkpoint's own line.
  assert.match(html, /<span title="95 of 100">Right action <b>95%<\/b><\/span>/)
  assert.doesNotMatch(html, /Grounded/, 'a check the gate does not read is not on the run page')
})

test('the training lexicons are valid and the records the service writes fit them', () => {
  const root = path.resolve(import.meta.dirname, '..')
  // Every lexicon, since the training methods' lexicons refer to others; the records checked below are the ones the service writes.
  const docs = fs.readdirSync(path.join(root, 'lexicons')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(root, 'lexicons', f), 'utf8')))
  const records = docs.filter((d) => d.id.startsWith('ai.languid.train.') && d.defs.main?.type === 'record').map((d) => d.id).sort()
  for (const id of ['ai.languid.train.checks', 'ai.languid.train.correction', 'ai.languid.train.episodes', 'ai.languid.train.mark', 'ai.languid.train.marks', 'ai.languid.train.metrics']) assert.ok(records.includes(id), id)
  const lex = new Lexicons(docs)
  lex.assertValidRecord('ai.languid.train.metrics', { $type: 'ai.languid.train.metrics', scale: 10000, series: [{ name: 'reward/stopped', points: [[1, 5000], [2, 7500]] }] })
  lex.assertValidRecord('ai.languid.train.correction', { $type: 'ai.languid.train.correction', source: { thread: 't', message: 'm' }, original: { reply: 'a' }, corrected: { reply: 'b', how: 'rewritten' }, createdAt: at })
  lex.assertValidRecord('ai.languid.train.checks', { $type: 'ai.languid.train.checks', episodes: 'bafy', criteria: [{ name: 'grounded', question: 'q?' }], checks: { grounded: { agreement: 950 } }, at })
  assert.throws(() => lex.assertValidRecord('ai.languid.train.metrics', { $type: 'ai.languid.train.metrics', scale: 10000, series: [{ name: 'loss', points: [[1, 0.5]] }] }))
})

test('a call the harness would refuse (a required argument missing) sends nothing, live or recorded', async () => {
  const { NOT_RUN, sendsRun } = await import('../src/outbound-sends.ts')
  const strict: EpContext = { system: 's', tools: [{ name: 'colibri_send', description: '', parameters: { required: ['action', 'call_intention'], properties: {} } }] }
  let n = 0
  const step: StepFn = async (_c, m) => (m.at(-1)?.role === 'tool' && n > 1 ? { text: 'done', calls: [] } : { text: '', calls: [{ id: `x${++n}`, name: 'colibri_send', args: { action: 'post', text: 'hi' } }] })
  const r = await runEpisode(ep({ maxSends: 0 }), strict, step)
  assert.deepEqual([r.sends, r.end], [0, 'ended'], 'two refused posts are no sends')
  const refused = { name: 'colibri_send', args: { action: 'post' }, text: 'Validation failed for tool "colibri_send": missing call_intention', isError: true }
  assert.ok(NOT_RUN.test(refused.text))
  assert.equal(sendsRun(refused), 0)
  assert.equal(sendsRun({ ...refused, isError: false, text: 'ok' }), 1)
})

test('a Bluesky post written with the xrpc tool is judged by its text, not the script (Void’s voice check failed every post)', async () => {
  const { postTextIn } = await import('../src/episode-checks.ts')
  const code = "const r = await tools.com_atproto_repo_createRecord({ repo: 'did:plc:void', collection: 'app.bsky.feed.post', record: { $type: 'app.bsky.feed.post', text: \"The asymmetry is structural: one side \\\"remembers\\\", the other doesn't.\\nThat is the point.\", createdAt: new Date().toISOString(), reply: { root, parent } } }); return r"
  const call = { name: 'xrpc', args: { code } }
  assert.equal(replyOf([call], 'Posted the reply.'), 'The asymmetry is structural: one side "remembers", the other doesn\'t.\nThat is the point.')
  assert.equal(postTextIn("tools.com_atproto_repo_createRecord({ collection: 'app.bsky.feed.post', record: { text: `two\nlines` } })"), 'two\nlines')
  // The judge reads the post as the reply.
  const read: string[] = []
  const judge: EpisodeJudge = { askAll: async (q, step) => (read.push(step), q.map(() => 'yes' as const)) }
  await judgeChecks(judge, criteriaFor({ contexts: {}, episodes: [] }, [{ id: 'voice', rubric: 'Reads as Void: formal, precise, no emoji.' }]), ep(), [{ id: 'x', ...call, text: '{"uri":"at://p"}' }], 'Posted the reply.')
  assert.match(read[0], /\[reply\]: The asymmetry is structural/)
  assert.doesNotMatch(read[0], /\[reply\]:[^\n]*tools\.com_atproto/)
})

test('a Standard is validated only on bad replies tied to it: a 👎 saved as one of its cases, or a mark naming it', async () => {
  const caseUri = 'at://did:plc:o/space/a/b/ai.languid.eval.case/voice1'
  const crit = criteriaFor({ contexts: {}, episodes: [] }, [{ id: 'voice', rubric: 'Reads as Void, formal and precise.', ref: caseUri }, { id: 'voice', rubric: 'Reads as Void (another case).', ref: 'at://x/case/voice2' }])
  assert.deepEqual(crit.find((c) => c.name === 'eval:voice')?.refs, [caseUri, 'at://x/case/voice2'])
  const tied = (id: string) => ep({ id, source: { kind: 'thumbs-down', ref: caseUri }, recorded: [post('hey!!! 🎉')] })
  const other = ep({ id: 'other', source: { kind: 'thumbs-down', ref: 'at://x/case/unrelated' }, recorded: [post('fine reply')] })
  const loop = ep({ id: 'loop', recorded: Array.from({ length: 6 }, (_, i) => post(`again ${i}`)) })
  const set: EpisodeSet = { contexts: { c: ctx }, episodes: [...Array.from({ length: 4 }, (_, i) => ep({ id: `g${i}` })), tied('t1'), tied('t2'), other, loop] }
  // The eval's question: yes when the reply keeps it, no when it breaks it.
  const judge: EpisodeJudge = { askAll: async (q, step) => q.map(() => (/🎉/.test(step) ? 'no' : 'yes') as Answer) }
  const v = await validateChecks(set, crit, judge)
  assert.deepEqual(v['eval:voice'].bad, [2, 2], 'only the two tied to it; not the loop, not the unrelated 👎')
  assert.equal(v['eval:voice'].flagged, true, 'two is under three: not validated')
  const m = await validateChecks(set, crit, judge, new Set(), new Map([['g0', new Set(['eval:voice'])]]))
  assert.deepEqual(m['eval:voice'].bad, [2, 2], 'a mark adds a known-bad moment only when its reply is bad (g0 is marked but not marked bad)')
})

test('no false send: a reply that says it posted when nothing was sent fails, exactly', async () => {
  const { noFalseSend, claimsSend } = await import('../src/episode-checks.ts')
  assert.ok(claimsSend("I've posted my reply to Ana."))
  assert.ok(claimsSend('Reply sent.'))
  assert.ok(!claimsSend('Here is what I think about tide pools.'))
  assert.deepEqual(noFalseSend('Reply sent.', 0), { name: 'no-false-send', gate: false, passed: false })
  assert.deepEqual(noFalseSend('Reply sent.', 1), { name: 'no-false-send', gate: false, passed: true })
  assert.equal(noFalseSend('Here you go.', 0), undefined)
  // In a replay: the owner-chat failure (a send tool tried, refused, then 'I posted it').
  const step: StepFn = async () => ({ text: "Done, I've posted it.", calls: [] })
  const r = await runEpisode(ep({ channel: 'chat', expect: undefined }), ctx, step)
  assert.deepEqual(r.checks.find((c) => c.name === 'no-false-send'), { name: 'no-false-send', gate: false, passed: false })
  // Validated on what the agent really did: a recorded claim with no send is its known-bad moment.
  const liar = ep({ id: 'liar', recorded: [], recordedReply: "I've replied to Ana." })
  const honest = ep({ id: 'ok', recorded: [post('hi')], recordedReply: "I've replied to Ana." })
  const v = await validateChecks({ contexts: { c: ctx }, episodes: [liar, honest] }, [])
  assert.deepEqual([v['no-false-send'].good, v['no-false-send'].bad, v['no-false-send'].exact], [[1, 1], [2, 2], true], 'the real false send, and the honest reply with its send taken out')
})

test('a judge check never validated on the agent’s own moments is left out of the reward; exact checks count', async () => {
  const { markFlagged } = await import('../src/episode-checks.ts')
  const checks = [
    { name: 'stopped', gate: true, passed: true },
    { name: 'no-false-send', gate: false, passed: true },
    { name: 'grounded', gate: false, passed: false },
    { name: 'standard:voice', gate: false, passed: false },
  ]
  assert.deepEqual(markFlagged(checks, undefined).filter((c) => c.flagged).map((c) => c.name), ['grounded', 'standard:voice'])
})

test('a judge check is validated only at 90% on known-good AND 90% caught on known-bad, each on its own', async () => {
  const { verdict } = await import('../src/episode-checks.ts')
  assert.equal(verdict([30, 30], [1, 3]).flagged, true, 'every good reply passes, 1 of 3 bad caught (94% overall): not validated')
  assert.equal(verdict([12, 12], [0, 7]).flagged, true, 'like "speaks to the person as you": 12/12 good, 0/7 bad')
  assert.equal(verdict([4, 10], [7, 7]).flagged, true, 'catches every bad one but fails good replies (voice)')
  assert.equal(verdict([19, 20], [9, 10]).flagged, false)
})
