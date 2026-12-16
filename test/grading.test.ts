import { test } from 'node:test'
import assert from 'node:assert/strict'
import { costPerDay, graderQuestions, summarize, tidAt, turnText, type Grade } from '../src/grading.ts'
import { criteriaFor } from '../src/episode-checks.ts'
import { episodesFrom } from '../src/episodes.ts'
import { parseBatchSize } from '../src/train-log.ts'
import { parseTrainerLine } from '../src/train-worker.ts'
import { parseReport } from '../src/training.ts'
import { evalsPage } from '../src/eval-page.ts'
import type { AtifTrajectory } from '../src/atif.ts'

const rec = <T>(rkey: string, value: T) => ({ uri: `at://did:plc:a/space/x/y/${rkey}`, cid: 'c', rkey, value })

test('a run’s turn as the judge reads it: the message, the calls with their results, the reply', () => {
  const t = (role: 'user' | 'assistant', text: string, at: string, rkey: string) => rec(rkey, { thread: 't', role, author: 'did:plc:a', parts: [{ type: 'text', text }], createdAt: at } as never)
  const messages = [t('user', 'what is a tide pool?', '2026-12-10T00:00:00Z', 'm1'), t('assistant', '', '2026-12-10T00:00:05Z', 'm2'), t('assistant', 'A rocky pool the sea leaves.', '2026-12-10T00:00:09Z', 'm3'), t('user', 'later', '2026-12-10T01:00:00Z', 'm4')]
  const calls = [rec('c1', { thread: 't', message: 'm2', index: 0, tool: 'web_search', argumentsJson: '{"q":"tide pool"}', callId: 'x' } as never)]
  const results = [rec('r1', { thread: 't', call: 'c1', callId: 'x', output: 'rocky shore pools' } as never)]
  const turn = turnText({ messages, calls, results } as never, 't', { startedAt: '2026-12-10T00:00:01Z', finishedAt: '2026-12-10T00:00:10Z' })
  assert.equal(turn.reply?.rkey, 'm3')
  assert.equal(turn.text, '[where]: the owner’s chat\n[message]: what is a tide pool?\n[call] web_search({"q":"tide pool"}) -> rocky shore pools\n[reply]: A rocky pool the sea leaves.\n[sends]: none: nothing was posted or sent')
  assert.equal(turnText({ messages: messages.slice(0, 2), calls: [], results: [] } as never, 't', { startedAt: '2026-12-10T00:00:01Z', finishedAt: '2026-12-10T00:00:06Z' }).reply, undefined, 'no reply, nothing to grade')
  // Sent through a tool and ended the turn with no words after: the judge is told so.
  const sent = turnText({ messages: messages.slice(0, 2), calls: [rec('c2', { thread: 't', message: 'm2', index: 0, tool: 'colibri_send', argumentsJson: '{"action":"post","text":"Pools hold the sea."}', callId: 'y' } as never)], results: [] } as never, 't', { startedAt: '2026-12-10T00:00:01Z', finishedAt: '2026-12-10T00:00:06Z' })
  assert.equal(sent.reply?.rkey, 'm2')
  assert.equal(sent.text, '[where]: the owner’s chat\n[message]: what is a tide pool?\n[call] colibri_send({"action":"post","text":"Pools hold the sea."})\n[reply]: (none: the turn ended after its calls)\n[sends]: 1 (posts or messages sent)')
  assert.deepEqual(sent.calls, [{ name: 'colibri_send', args: { action: 'post', text: 'Pools hold the sea.' } }])
  // Words, then a send, then nothing: the words are said along the way, not the last word.
  const chatter = [t('user', 'hi', '2026-12-10T00:00:00Z', 'm1'), t('assistant', 'Posting now.', '2026-12-10T00:00:05Z', 'm2')]
  const w = turnText({ messages: chatter, calls: [rec('c3', { thread: 't', message: 'm2', index: 0, tool: 'send_message', argumentsJson: '{"text":"hello"}', callId: 'z' } as never)], results: [] } as never, 't', { startedAt: '2026-12-10T00:00:01Z', finishedAt: '2026-12-10T00:00:06Z' })
  assert.equal(w.text, '[where]: the owner’s chat\n[message]: hi\n[reply]: Posting now.\n[call] send_message({"text":"hello"})\n[sends]: 1 (posts or messages sent)', 'its last words are the reply, the send after them shown after them')
  // Void, 2026-12-14: a thread drafted in the owner's chat, a memory call in the same message, nothing sent. The draft
  // is the reply (it was rendered as none, so reply graders came out not applicable), and the judge reads that nothing was posted.
  const drafted = [t('user', 'Draft a 5-post thread.', '2026-12-10T00:00:00Z', 'm1'), t('assistant', '1/5 Tide pools…', '2026-12-10T00:00:05Z', 'm2')]
  const d = turnText({ messages: drafted, calls: [rec('c4', { thread: 't', message: 'm2', index: 0, tool: 'memory_replace', argumentsJson: '{}', callId: 'q' } as never)], results: [] } as never, 't', { startedAt: '2026-12-10T00:00:01Z', finishedAt: '2026-12-10T00:00:06Z', via: 'web' })
  assert.equal(d.text, '[where]: the owner’s chat\n[message]: Draft a 5-post thread.\n[reply]: 1/5 Tide pools…\n[call] memory_replace({})\n[sends]: none: nothing was posted or sent')
  assert.equal(d.final, '1/5 Tide pools…')
  assert.match(turnText({ messages: drafted, calls: [], results: [] } as never, 't', { startedAt: '2026-12-10T00:00:01Z', finishedAt: '2026-12-10T00:00:06Z', via: 'colibri' }).text, /^\[where\]: colibri\n/)
})

test('the 9-check cap is gone from training; grading costs well under a cent a day', () => {
  const rubrics = Array.from({ length: 14 }, (_, i) => ({ id: `e${i}`, name: `Grader ${i}`, rubric: `The reply does thing ${i}.` }))
  const crit = criteriaFor({ contexts: {}, episodes: [] }, rubrics)
  assert.equal(crit.filter((c) => c.name.startsWith('eval:')).length, 14, 'every grader, not the first nine')
  assert.equal(crit.find((c) => c.name === 'eval:grader 3')?.title, 'Grader 3', 'a grader\'s line is its title')
  assert.ok(!criteriaFor({ contexts: {}, episodes: [] }, [{ id: 'voice', rubric: 'a long enough rubric' }, { id: 'voice', rubric: 'another long enough rubric' }]).some((c) => c.name.endsWith('+')), 'no + suffixes')
  const qs = graderQuestions([{ uri: 'u', rkey: 'g', author: 'owner', value: { name: 'Two sentences or fewer', text: 'Two sentences or fewer.', kind: 'judge', enabled: true, version: 1, createdAt: '2026-12-14T00:00:00Z' } }]).questions
  assert.equal(costPerDay(0, qs), 0)
  assert.ok(costPerDay(70, qs) > 0 && costPerDay(70, qs) < 0.01, 'ten replies a day costs well under a cent')
  assert.equal(costPerDay(1_000_000, qs, 0.1), 0.1, 'never over the cap')
})

test('how the agent is doing: each Standard over 7 and 30 days, a daily trend, the newest failing replies', () => {
  const now = Date.parse('2026-12-10T12:00:00Z')
  const g = (daysAgo: number, passed: boolean, i: number): Grade => ({
    message: `at://m/${i}`, thread: `t${i}`, results: [{ check: 'eval:voice', title: 'Voice', passed }], passed: passed ? 1 : 0, failed: passed ? 0 : 1, judge: 'x', createdAt: new Date(now - daysAgo * 86_400_000).toISOString(),
  })
  const s = summarize([g(1, true, 1), g(2, false, 2), g(10, true, 3), g(40, false, 4)], now)
  assert.deepEqual(s.replies, { week: 2, month: 3 })
  assert.deepEqual([s.evals[0].week, s.evals[0].month], [[1, 2], [2, 3]])
  assert.deepEqual(s.evals[0].days[28], [1, 1])
  assert.deepEqual(s.evals[0].days[27], [0, 1])
  assert.deepEqual(s.failing.map((f) => [f.thread, f.failed]), [['t2', ['Voice']]])
  assert.ok(tidAt(now - 86_400_000) < tidAt(now), 'TIDs sort by time')
  assert.equal(tidAt(now).length, 13)
})

test('the Standards page: grading off asks once with a cost, on shows how the agent is doing', () => {
  const base = { agent: 'fern', handle: 'fern.example.com', cases: [], graders: [], tab: 'graders' as const, runs: [], dailyTrials: 50, usedToday: 0, models: [] }
  const ask = String(evalsPage({ ...base, grading: { on: false, ask: { costPerDay: 0.004 }, capPerDay: 0.1, threadHref: (t) => `/a?thread=${t}` } }).body)
  assert.match(ask, /role="dialog"[^>]*><p class="cc-head" id="sp-ask-t">Grade fern\.example\.com against its evals\?<\/p><p class="sp-sub">About a cent a day, at most \$0\.10 a day<\/p>/)
  // A cap the owner set reads in its own words; no cap, no "at most".
  const capped = String(evalsPage({ ...base, grading: { on: false, ask: { costPerDay: 0.004 }, capPerDay: 0.07, capText: '$2.00 a month', threadHref: (t) => `/a?thread=${t}` } }).body)
  assert.match(capped, /About a cent a day, at most \$2\.00 a month<\/p>/)
  const unlimited = String(evalsPage({ ...base, grading: { on: true, capPerDay: Infinity, capText: null, threadHref: (t) => `/a?thread=${t}` } }).body)
  assert.match(unlimited, /No spending limit/)
  assert.match(ask, /Start grading[\s\S]*Not now/)
  const now = Date.now()
  const summary = summarize([{ message: 'm', thread: 't1', results: [{ check: 'eval:voice', title: 'Voice', passed: false }], passed: 0, failed: 1, judge: 'x', createdAt: new Date(now - 3_600_000).toISOString() }], now)
  const on = String(evalsPage({ ...base, grading: { on: true, capPerDay: 0.1, summary, threadHref: (t) => `/a?thread=${t}` } }).body)
  assert.doesNotMatch(on, /role="dialog"/)
  assert.match(on, /<h2>How fern\.example\.com is doing<\/h2>/)
  assert.match(on, /aria-checked="true"/)
  assert.match(on, /<td>Voice<\/td><td class="n"><span title="0 of 1">0%<\/span><\/td>/)
  assert.match(on, /href="\/a\?thread=t1"/)
})

test('episodes: an unanswered wake is never silent by default; one addressed to the agent is one reply', async () => {
  const { silentByDefault } = await import('../src/train-eval.ts')
  const { knownBad } = await import('../src/episode-checks.ts')
  const fallback = { system: 'You are Fern.', tools: [{ name: 'xrpc', description: '', parameters: {} }] }
  const wake = (message: string, extra: Record<string, unknown>, after: AtifTrajectory['steps'] = []): AtifTrajectory => ({
    schema_version: 'ATIF-v1.8',
    agent: { name: 'languid', version: 't' },
    steps: [{ step_id: 1, source: 'user', message, timestamp: '2026-12-10T00:00:00Z', extra }, ...after],
  })
  const bsky = { automated: true, source: 'at://did:plc:x/app.bsky.feed.post/1', record: 'at://did:plc:x/wake/1' }
  // A Bluesky mention nobody answered: one reply, not silence.
  const t = wake('@fern what do you think?', bsky)
  assert.equal(episodesFrom(t).episodes.length, 0, 'no prompt anywhere: nothing to replay it under')
  const [e] = episodesFrom(t, { fallback }).episodes
  assert.deepEqual([e.channel, e.kind, e.expect, e.recorded], ['bluesky', 'inbound', 'send', []])
  assert.equal(knownBad(e), undefined, 'not known-bad: nothing in its trace shows the model failing')
  // The trace shows the model failing: known-bad for Right action and Stopped.
  const [f] = episodesFrom(wake('@fern hello?', bsky, [{ step_id: 2, source: 'agent', message: '', extra: { stop_reason: 'error' } }]), { fallback }).episodes
  assert.deepEqual([f.expect, f.modelFailed, knownBad(f)], ['send', true, 'failed to answer'])
  // The owner said silence was right there.
  const [m] = episodesFrom(t, { fallback, silent: new Set(['at://did:plc:x/wake/1']) }).episodes
  assert.deepEqual([m.expect, m.maxSends, m.source.kind, m.source.expect], ['silent', 0, 'owner-correction', 'silent'])
  // Not addressed to the agent (Colibri says so): kept, with no label either way.
  const [n] = episodesFrom(wake('<colibri>\n<channel_message from="Ana" relation="person" addressed="nobody">nice day</channel_message>\n</colibri>', { automated: true }), { fallback }).episodes
  assert.deepEqual([n.channel, n.expect], ['colibri', undefined])
  // Addressed to it, and it chose silence: still one reply.
  const [s2] = episodesFrom(wake('<colibri>\n<channel_message from="Ana" relation="person" addressed="you">fern?</channel_message>\n</colibri>', { automated: true }, [{ step_id: 2, source: 'agent', message: 'Not replying.' }]), { fallback }).episodes
  assert.equal(s2.expect, 'send')
  // Its own message coming back: silence, as before.
  const [echo] = episodesFrom(wake('<colibri>\n<channel_message from="Fern" relation="you" addressed="nobody">hi</channel_message>\n</colibri>', { automated: true }), { fallback }).episodes
  assert.deepEqual([echo.kind, echo.expect], ['echo', 'silent'])
  // An unanswered chat message from the owner has nothing to learn here (the answer isn't a send): left out.
  assert.equal(episodesFrom(wake('hey fern', { via: 'web' }), { fallback }).episodes.length, 0)
  // Sets written before: an unanswered wake labeled silent with no signal is left out when loaded.
  assert.ok(silentByDefault({ ...e, expect: 'silent' }))
  assert.ok(!silentByDefault(m), 'the owner’s mark stays')
  assert.ok(!silentByDefault(echo))
})

test('trainer logs: the batch size, probes are no checkpoints, checkpoints can be taken out, loss per token', () => {
  assert.equal(parseBatchSize('config: {"batch_size": 16, "lr": 1e-4}'), 16)
  assert.equal(parseBatchSize('batch size 32\nstep 1 loss 3'), 32)
  assert.equal(parseBatchSize('step 1 loss 3'), undefined)
  assert.equal(parseTrainerLine('{"probe": true, "step": 50, "sampler": "tinker://x/probe-50"}'), undefined)
  assert.equal(parseTrainerLine('{"kind": "probe", "step": 50, "checkpoint": "tinker://x/probe-50"}'), undefined)
  assert.deepEqual(parseTrainerLine('{"step": 100, "checkpoint": "tinker://x/step100"}'), { checkpoint: { step: 100, sampler: 'tinker://x/step100' } })
  assert.deepEqual(parseReport({ lossBatch: 16, removeCheckpoints: [50, 'x', 100] }), { lossBatch: 16, removeCheckpoints: [50, 100] })
})

test('the run page shows a batch-summed loss as the mean per example', async () => {
  const { runPage } = await import('../src/training-page.ts')
  const run = { owner: 'o', agent: 'fern', name: 'fern-v2', base: 'thinkingmachines/Inkling-2-Mini:peft:65536:free', method: 'sft' as const, data: {}, settings: { rank: 0, batch: 0, learningRate: 0, epochs: 0 }, checkEvery: 0, status: 'done' as const, lossBatch: 16, createdAt: '2026-12-10T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z' }
  const html = String(runPage({ view: { key: 'aaaaaaaaaaaaa', space: 's', run, loss: [[1, 48], [2, 3.2]], series: { loss: [[1, 48], [2, 3.2]] }, checkpoints: [] } }).body)
  assert.match(html, /<h2>Mean loss per example<\/h2>/)
  assert.match(html, /aria-label="Mean loss per example from 3\.00 at step 1 to 0\.200 at step 2"/)
})

test('what the judge reads: the full context by default, the turn, the message and reply, or the last characters', async () => {
  const { judgeText, judgeContextOf, contextLabel, DEFAULT_JUDGE_CONTEXT, MAX_JUDGE_CHARS } = await import('../src/grading.ts')
  const turn = { text: '[where]: the owner’s chat\n[message]: and yeast?\n[reply]: 7 g.\n[sends]: none: nothing was posted or sent', final: '7 g.' }
  const full = () => ({ system: 'You are Basil.', summary: 'They bake bread.', before: [{ role: 'user', text: 'salt for 500 g?' }, { role: 'assistant', text: '10 g.', calls: ['web_search({}) -> ok'] }] })
  assert.deepEqual(DEFAULT_JUDGE_CONTEXT, { mode: 'full' })
  assert.equal(judgeText({ mode: 'full' }, turn, full, 'and yeast?'), "[agent's system prompt]:\nYou are Basil.\n\n[summary of earlier in the thread]: They bake bread.\n[message]: salt for 500 g?\n[agent]: 10 g.\n[call] web_search({}) -> ok\n--- the turn being graded ---\n" + turn.text)
  assert.equal(judgeText({ mode: 'turn' }, turn, full, 'and yeast?'), turn.text)
  assert.equal(judgeText({ mode: 'recent' }, turn, full, 'and yeast?'), '[message]: and yeast?\n[reply]: 7 g.')
  assert.equal(judgeText({ mode: 'chars', chars: 1000 }, turn, full, 'x').length <= 1000 + 20, true)
  // Too long: the system prompt's head and the newest part, the cut marked.
  const long = () => ({ system: 'S'.repeat(60_000), before: Array.from({ length: 400 }, (_, i) => ({ role: 'user', text: `message ${i} `.repeat(80) })) })
  const t = judgeText({ mode: 'full' }, turn, long, 'x')
  assert.ok(t.length <= MAX_JUDGE_CHARS)
  assert.match(t, /^\[agent's system prompt\]:\nS{39975}…\n\n\(earlier cut\)…/)
  assert.ok(t.endsWith(turn.text), 'the turn graded is always there')
  assert.deepEqual([judgeContextOf({ mode: 'chars', chars: 5 }), judgeContextOf({ mode: 'nope' }), contextLabel({ mode: 'chars', chars: 2000 })], [{ mode: 'chars', chars: 1000 }, undefined, 'chars:2000'])
})
