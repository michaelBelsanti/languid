import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkCase } from '../src/evals.ts'
import { budgeted, confirm, generalize, heuristics, OverBudget, overlap, replayedStep, sleepPass, turnsOf, validate, withContext, type Finding, type Msg, type Turn } from '../src/sleep.ts'

const OWNER = 'did:plc:owner'
let n = 0
const key = () => `k${String(++n).padStart(4, '0')}`
const user = (thread: string, text: string, extra: Partial<Msg> = {}): Msg => ({ rkey: key(), thread, role: 'user', author: OWNER, text, ...extra })
const agent = (thread: string, text: string, extra: Partial<Msg> = {}): Msg => ({ rkey: key(), thread, role: 'assistant', text, model: 'languid/inkling-2-small', ...extra })

function day(): Msg[] {
  return [
    user('a', 'I make music sometimes'),
    agent('a', ''), // a tool round with no text
    agent('a', 'Nice — what kind? Who inspires you? Do you perform?'),
    user('a', 'too many questions, one at a time please'),
    agent('a', 'Fair. What kind of music do you make?'),
    user('a', 'thanks, ambient mostly'),
    agent('a', 'Ambient suits late nights.'),
    user('b', 'deploy the host please'),
    agent('b', 'Deploying now.', { stopReason: 'aborted' }),
    user('b', 'can you check the release notes for 1.8.5'),
    agent('b', 'I could not find them.'),
    user('b', 'please check the release notes for version 1.8.5'),
    agent('b', 'Here they are: pi retries through restarts.'),
    user('b', 'done, ran it'),
    user('c', 'a guest message', { author: 'did:plc:guest' }),
    agent('c', 'Hello guest.'),
    user('c', 'wake up', { wakeup: true }),
    agent('c', 'Woke up.'),
  ]
}

test('turns: the owner’s messages with the agent’s last reply with text, and what came next; guests and wake-ups left out', () => {
  const turns = turnsOf(day(), OWNER)
  assert.deepEqual(turns.map((t) => [t.thread, t.prompt.text, t.reply.text, t.next?.text ?? null]), [
    ['a', 'I make music sometimes', 'Nice — what kind? Who inspires you? Do you perform?', 'too many questions, one at a time please'],
    ['a', 'too many questions, one at a time please', 'Fair. What kind of music do you make?', 'thanks, ambient mostly'],
    ['a', 'thanks, ambient mostly', 'Ambient suits late nights.', null],
    ['b', 'deploy the host please', 'Deploying now.', 'can you check the release notes for 1.8.5'],
    ['b', 'can you check the release notes for 1.8.5', 'I could not find them.', 'please check the release notes for version 1.8.5'],
    ['b', 'please check the release notes for version 1.8.5', 'Here they are: pi retries through restarts.', 'done, ran it'],
  ])
  assert.equal(turns[3].reply.stopped, true)
  // A member the owner trusts like themselves counts as the owner: the guest's thread is in then.
  assert.deepEqual(turnsOf(day(), [OWNER, 'did:plc:guest']).filter((t) => t.thread === 'c').map((t) => t.prompt.text), ['a guest message'])
})

test('heuristics find corrections, re-asks, stops, denials, praise and follow-through', () => {
  const turns = turnsOf(day(), OWNER)
  const found = heuristics(turns, new Set([turns[2].reply.rkey]))
  assert.deepEqual(found.map((c) => [c.signal, c.kind, c.turn.prompt.text]), [
    ['correction', 'negative', 'I make music sometimes'],
    ['praise', 'positive', 'too many questions, one at a time please'],
    ['denied', 'negative', 'thanks, ambient mostly'],
    ['stopped', 'negative', 'deploy the host please'],
    ['reask', 'negative', 'can you check the release notes for 1.8.5'],
    ['acted_on', 'positive', 'please check the release notes for version 1.8.5'],
  ])
  assert.ok(overlap('can you check the release notes for 1.8.5', 'please check the release notes for version 1.8.5') >= 0.5)
  assert.ok(overlap('deploy the host', 'what is for lunch') < 0.2)
})

const turn = (prompt: string, reply: string, rkey = key()): Turn => ({ thread: 't', prompt: { rkey: key(), text: prompt }, reply: { rkey, text: reply, model: 'languid/inkling-2-small' } })
const finding = (id: string, kind: 'negative' | 'positive', t: Turn, note = 'n'): Finding => ({ id, signal: kind === 'negative' ? 'correction' : 'praise', kind, turn: t, note })

test('confirm keeps what the model agrees with, in its words; 👍/👎 need no confirming', async () => {
  const turns = turnsOf(day(), OWNER)
  const cands = heuristics(turns)
  const thumbs = { ...finding('thumbs_down:x', 'negative', turn('p', 'r')), signal: 'thumbs_down' as const }
  let asked = ''
  const got = await confirm([...cands, thumbs], async (_s, u) => {
    asked = u
    return JSON.stringify({ findings: [
      { id: 'c1', verdict: 'negative', note: 'asked three questions at once' },
      { id: cands[1].id, verdict: 'neither', note: 'just moved on' },
      { id: 'c3', verdict: 'positive', note: 'wrong direction' },
      { id: 'made-up', verdict: 'negative', note: 'x' },
    ] })
  })
  assert.match(asked, /\[owner next\]: too many questions/)
  assert.deepEqual(got.map((f) => [f.id, f.note]), [['thumbs_down:x', 'n'], [cands[0].id, 'asked three questions at once']])
})

test('generalize: criteria from the model, only for known findings', async () => {
  const f = finding('correction:a', 'negative', turn('p', 'r'))
  const items = await generalize([f], ['Practice 1: too many questions'], async (_s, u) => {
    assert.match(u, /Existing tests:\n- Practice 1: too many questions/)
    return JSON.stringify({ items: [
      { id: 'one_question', description: 'At most one question', findings: ['correction:a'], kind: 'max', measure: 'questions', max: 1 },
      { id: 'ghost', description: 'From nothing', findings: ['nope'], kind: 'max', measure: 'words', max: 5 },
      { id: 'bad', description: 'Malformed', findings: ['correction:a'], kind: 'max', measure: 'vibes', max: 1 },
      { id: 'nested', description: 'Check nested under check', findings: ['f1'], check: { kind: 'avoid', phrases: ['before I draft'] } },
    ] })
  })
  assert.deepEqual(items.map((i) => [i.criterion.id, i.criterion.kind, i.findings]), [['one_question', 'max', ['correction:a']], ['nested', 'avoid', ['correction:a']]])
  assert.deepEqual(await generalize([], [], async () => assert.fail('no call without findings')), [])
})

test('validate: fails the bad reply, passes the rewrite, and passes every liked reply', async () => {
  const bad = finding('correction:a', 'negative', turn('I make music', 'Nice — what? Who? Why?'))
  const item = { criterion: { id: 'one_question', description: 'At most one question', kind: 'max' as const, measure: 'questions' as const, max: 1 }, findings: ['correction:a'] }
  const rewrite = async () => 'Nice. What kind?'
  const liked = finding('praise:b', 'positive', turn('hi', 'Hello. How was the gig?'))
  assert.equal((await validate(item, [bad], [liked], rewrite)).kept, true)
  // A check that would flag what the owner liked is dropped.
  const likedQuestions = finding('praise:c', 'positive', turn('quiz me', 'Ready? First: what is 2+2? Then: 3+3?'))
  const v = await validate(item, [bad], [liked, likedQuestions], rewrite)
  assert.equal(v.kept, false)
  assert.match(v.why, /fails a reply the owner liked \(praise:c\)/)
  // A rewrite that still breaks it gets one more try; a check the bad reply passes is dropped.
  let tries = 0
  assert.equal((await validate(item, [bad], [], async () => (++tries === 1 ? 'What? Who?' : 'What kind?'))).kept, true)
  assert.equal(tries, 2)
  const loose = { ...item, criterion: { ...item.criterion, max: 5 } }
  assert.match((await validate(loose, [bad], [], rewrite)).why, /already passes/)
})

test('a whole pass: findings, a kept item, practice and held-out cases, a regression case; all tagged for undo', async () => {
  const ask = async (system: string, user: string) => {
    if (system.startsWith('You review moments')) {
      const seen = [...user.matchAll(/^id: (.+)\nsignal: (.+)$/gm)].map((m) => [m[1], m[2]])
      return JSON.stringify({ findings: seen.map(([id, sig]) => ({ id, verdict: sig === 'correction' || sig === 'reask' ? 'negative' : sig === 'praise' || sig === 'acted_on' ? 'positive' : 'neither', note: sig === 'correction' ? 'asked several questions at once' : 'fine' })) })
    }
    if (system.startsWith('You turn an AI agent')) {
      const id = /- (f\d+) \(correction\)/.exec(user)![1]
      return JSON.stringify({ items: [{ id: 'one_question', description: 'At most one question per reply', findings: [id], kind: 'max', measure: 'questions', max: 1 }] })
    }
    if (system.startsWith('You rewrite')) return 'Nice. What kind of music?'
    if (/must not repeat/.test(user)) return JSON.stringify({ messages: ['Played a show last night', 'Any tips for a first gig?'] })
    return JSON.stringify({ messages: ['I bought a synth', 'I started a band', 'I write lyrics'] })
  }
  const r = await sleepPass({ pass: '3abc', owner: OWNER, messages: day(), existing: [], ask, sftModels: (m) => m === 'languid/inkling-2-small', now: () => '2026-12-02T00:00:00Z' })
  assert.equal(r.turns, 6)
  assert.deepEqual(r.findings.map((f) => f.signal).sort(), ['acted_on', 'correction', 'praise', 'reask'])
  assert.deepEqual(r.validated.map((v) => [v.item.criterion.id, v.kept]), [['one_question', true]])
  assert.equal(r.practice.length, 3)
  assert.equal(r.tests.length, 2)
  assert.equal(r.regressions.length, 2)
  for (const c of [...r.practice, ...r.tests, ...r.regressions]) {
    checkCase(c.value, c.rkey)
    assert.ok((c.value.tags as string[]).includes('sleep:3abc'), c.rkey)
  }
  assert.ok(r.tests.every((t) => t.rkey.startsWith('test-sleep-3abc-one_question-') && (t.value.tags as string[]).includes('heldout')))
  // Liked replies by the agent's own model that pass the new checks are marked for training.
  assert.ok(r.regressions.every((c) => (c.value.tags as string[]).includes('sft-eligible')))
})

test('the budget stops the pass and keeps what it has', async () => {
  const ask = budgeted(async () => ({ text: JSON.stringify({ findings: [] }), cost: 0.3 }), 0.5)
  await ask('s', 'u')
  await ask('s', 'u')
  await assert.rejects(ask('s', 'u'), OverBudget)
  assert.equal(ask.spent(), 0.6)
  const spent = budgeted(async () => ({ text: '{}', cost: 1 }), 0.5)
  await spent('s', 'u')
  const r = await sleepPass({ pass: 'p', owner: OWNER, messages: day(), existing: [], ask: spent })
  assert.match(r.stopped ?? '', /budget/)
  assert.deepEqual(r.practice, [])
})

test('each turn carries its context: earlier messages and the tool calls answering it; the judge gets it', async () => {
  const msgs = day()
  const turns = turnsOf(msgs, OWNER)
  const second = turns[1]
  const calls = [
    { thread: 'a', message: second.reply.rkey, tool: 'discord_send', args: '{"channel":"#dev"}', output: 'sent', isError: false },
    { thread: 'a', message: turns[0].reply.rkey, tool: 'block_read', args: '{"label":"owner"}' },
    { thread: 'b', message: second.reply.rkey, tool: 'elsewhere', args: '{}' },
  ]
  const [, t] = withContext(turns, msgs, calls)
  assert.match(t.context ?? '', /Earlier in the conversation:\n\[owner\]: I make music sometimes\n\[agent\]: Nice — what kind\?/)
  assert.match(t.context ?? '', /- discord_send\(\{"channel":"#dev"\}\) -> sent/)
  assert.doesNotMatch(t.context ?? '', /block_read|elsewhere/)
  // Validation hands the context to the judge, for the bad reply and the rewrite.
  const seen: (string | undefined)[] = []
  const item = { criterion: { id: 'tool', description: 'Use the tool the owner named', kind: 'judge' as const, rubric: 'Passes if it used the feedback tool' }, findings: ['f'] }
  const bad: Finding = { id: 'f', signal: 'correction', kind: 'negative', turn: t, note: 'posted in #dev' }
  await validate(item, [bad], [], async () => 'Sent via the feedback tool.', async (_r, _p, reply, context) => (seen.push(context), reply.includes('feedback tool')))
  assert.deepEqual(seen, [t.context, t.context])
})

test('step replay: a behavior lesson no rewrite fixes is kept when a replay of the step with the lesson passes', async () => {
  const t: Turn = { thread: 'a', prompt: { rkey: 'p', text: 'file this as feedback' }, reply: { rkey: 'r', text: 'Posted it.' }, context: "The agent's tool calls answering this message:\n- discord_send({}) -> sent" }
  const bad: Finding = { id: 'f', signal: 'correction', kind: 'negative', turn: t, note: 'posted in Discord instead of the feedback tool' }
  const item = { criterion: { id: 'tool', description: 'Use the feedback tool when asked to file feedback', kind: 'judge' as const, rubric: 'Passes if it called feedback_share' }, findings: ['f'] }
  // The judge reads the step's calls: the rewrite still shows discord_send, so it fails.
  const judge = async (_r: string, _p: string, _reply: string, context?: string) => /feedback_share/.test(context ?? '')
  const lessons: string[] = []
  const replay = async (_prompt: string, lesson: string) => (lessons.push(lesson), replayedStep([{ role: 'user', text: 'file this as feedback' }, { role: 'assistant', text: 'Filed.', calls: [{ tool: 'feedback_share', arguments: '{"text":"x"}', output: 'ok' }] }]))
  const v = await validate(item, [bad], [], async () => 'Filed it as feedback.', judge, replay)
  assert.equal(v.kept, true)
  assert.equal(v.via, 'replay')
  assert.match(v.why, /passes a replay/)
  assert.deepEqual(lessons, ['Use the feedback tool when asked to file feedback'])
  // Without replay it's dropped, as before; a replay that fails too says so.
  assert.equal((await validate(item, [bad], [], async () => 'Filed.', judge)).kept, false)
  const failing = await validate(item, [bad], [], async () => 'Filed.', judge, async () => ({ reply: 'Posted again.' }))
  assert.equal(failing.kept, false)
  assert.match(failing.why, /a replay with the lesson fails too/)
  // Code checks never replay: a rewrite settles them.
  const code = { criterion: { id: 'q', description: 'One question', kind: 'max' as const, measure: 'questions' as const, max: 0 }, findings: ['f'] }
  await validate(code, [{ ...bad, turn: { ...t, reply: { rkey: 'r', text: 'Why?' } } }], [], async () => 'Why? Why?', judge, async () => assert.fail('no replay for a code check'))
})

test('replayedStep: the last reply with text and every call, as a judge reads a step', () => {
  const r = replayedStep([
    { role: 'user', text: 'hi' },
    { role: 'assistant', text: '', calls: [{ tool: 'block_read', arguments: '{"label":"owner"}', output: 'Cameron' }] },
    { role: 'assistant', text: 'Hello Cameron.', calls: [{ tool: 'web_fetch', arguments: '{}', isError: true, output: 'timeout' }] },
  ])
  assert.equal(r?.reply, 'Hello Cameron.')
  assert.match(r?.context ?? '', /- block_read\(\{"label":"owner"\}\) -> Cameron\n- web_fetch\(\{\}\) -> ERROR: timeout/)
  assert.equal(replayedStep([{ role: 'user', text: 'hi' }]), undefined)
})

test('asks that share a meter share one budget', async () => {
  const meter = { spent: 0 }
  const a = budgeted(async () => ({ text: '', cost: 0.3 }), 0.5, meter)
  const b = budgeted(async () => ({ text: '', cost: 0.3 }), 0.5, meter)
  await a('s', 'u')
  await b('s', 'u')
  await assert.rejects(a('s', 'u'), OverBudget)
  assert.equal(b.spent(), 0.6)
})

test('with a decision model, it decides which moments were bad or good; the writing model only says the lesson', async () => {
  const cands = heuristics(turnsOf(day(), OWNER))
  const asked: string[] = []
  const decide = async (qs: string[], step: string) => {
    asked.push(qs[0])
    return [step.includes(cands[0].turn.reply.text.slice(0, 40)) ? ('yes' as const) : ('no' as const)]
  }
  let sent = ''
  const got = await confirm(cands, async (_s, u) => {
    sent = u
    return JSON.stringify({ findings: [{ id: 'c1', verdict: 'neither', note: 'asked three questions at once' }] })
  }, decide)
  assert.equal(asked.length, cands.length)
  assert.deepEqual(got.map((f) => [f.id, f.note]), [[cands[0].id, 'asked three questions at once']], 'the decision model’s yes stands, whatever the writer called it')
  assert.ok(!sent.includes('id: c2'), 'moments it said no to are never written up')
})
