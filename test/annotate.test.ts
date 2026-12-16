import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { Lexicons } from '@atproto/lexicon'
import * as an from '../src/annotate.ts'
import { annotateService, AnnotateError, replyItems } from '../src/annotate-service.ts'
import { answersFromForm, labelsPage, labelTaskPage } from '../src/annotate-page.ts'
import type { Criterion } from '../src/episode-checks.ts'
import type { Episode } from '../src/episodes.ts'
import { MemorySpace } from '../src/memory-space.ts'
import { NSID } from '../src/records.ts'
import { formatSpaceUri } from '../src/space-uri.ts'

const did = 'did:plc:owner'
const space = formatSpaceUri({ spaceDid: did, spaceType: NSID.spaceAgent, skey: 'fern.holdout' })
const ids = ['defs', 'task', 'item', 'answer'].map((x) => `ai.languid.annotate.${x}`)
const lex = new Lexicons(ids.map((id) => JSON.parse(fs.readFileSync(new URL(`../lexicons/${id}.json`, import.meta.url), 'utf8'))))
const valid = (owner: MemorySpace) => {
  for (const r of owner.list()) if (r.collection.startsWith('ai.languid.annotate.')) lex.assertValidRecord(r.collection, r.value)
}

const replies = [
  JSON.stringify({ id: 'r1', message: 'what is a lexicon?', reply: 'A schema for records.', model: 'mini', from: 'ann.example', channel: 'bluesky' }),
  JSON.stringify({ id: 'r2', messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }, { role: 'user', content: 'how are you?' }, { role: 'assistant', content: 'well' }], model: 'v10' }),
  JSON.stringify({ id: 'r3', message: 'and the weather?', reply: 'Cold.', model: 'mini' }),
].join('\n')

test('items from JSONL: replies, chat examples and pairs; a mix or a bad line is refused with its line', () => {
  const items = an.itemsFrom(replies)
  assert.equal(items.length, 3)
  assert.deepEqual(items[1].value.context, { message: 'how are you?', earlier: ['hi', 'hello'] })
  assert.deepEqual(items[1].value.candidates, [{ text: 'well', source: 'v10' }])
  assert.deepEqual(an.sourcesOf(items), ['mini', 'v10'])
  const pairs = an.itemsFrom(JSON.stringify({ message: 'm', a: 'one', b: { text: 'two', model: 'x' } }))
  assert.equal(pairs[0].kind, 'pair')
  assert.deepEqual(pairs[0].value.candidates, [{ text: 'one' }, { text: 'two', source: 'x' }])
  assert.throws(() => an.itemsFrom(`${replies}\n${JSON.stringify({ message: 'm', a: 'one', b: 'two' })}`), /all replies or all pairs/)
  assert.throws(() => an.itemsFrom('{"message":"m"}\nnope'), /line 1: needs a reply/)
  assert.throws(() => an.itemsFrom('{"message":"m","reply":"r"}\nnope'), /line 2: not JSON/)
  assert.throws(() => an.itemsFrom(''), /no items/)
})

test('answers are checked against the questions: only their ids, only the values their kind allows', () => {
  const task = { questions: [...an.ownQuestions(['- Is it grounded?', 'Is it grounded?', '2) Short?']), an.PICK] }
  assert.equal(task.questions.length, 3)
  const [g] = task.questions
  assert.deepEqual(an.checkedAnswers(task, [{ question: g.id, value: 'na' }, { question: 'pick', value: 'tie' }]), [{ question: g.id, value: 'na' }, { question: 'pick', value: 'tie' }])
  assert.throws(() => an.checkedAnswers(task, [{ question: 'pick', value: 'pass' }]), /a, b or tie/)
  assert.throws(() => an.checkedAnswers(task, [{ question: 'nope', value: 'pass' }]), /no question nope/)
  assert.throws(() => an.checkedAnswers({ questions: [{ id: 'x', text: 'x', kind: 'passFail' }] }, [{ question: 'x', value: 'na' }]), /pass or fail/)
})

test('a task, its items and answers are records in the holdout space; labeled moments and export read them back', async () => {
  const owner = new MemorySpace({ did, space })
  const criteria: Criterion[] = [{ name: 'grounded', question: 'Is the reply grounded?', title: 'Grounded' } as Criterion, { name: 'eval:voice', question: 'Rubric: «Sounds like the agent»', title: 'Voice' } as Criterion]
  const key = an.taskKey()
  const task = await an.saveTask(owner, space, key, { name: 'Replies', source: 'import', questions: an.checkQuestions(criteria), items: an.itemsFrom(replies) })
  assert.equal(task.count, 3)
  assert.deepEqual(task.sources, ['mini', 'v10'])
  assert.ok(an.blind(task))
  assert.equal(task.questions[1].text, 'Sounds like the agent')
  const items = await an.listItems(owner, space, key)
  assert.deepEqual(items.map((i) => i.value.ref), ['r1', 'r2', 'r3'])
  await an.putAnswer(owner, space, { task: key, item: items[0].key, labeler: did, answers: [{ question: 'grounded', value: 'pass' }, { question: 'eval:voice', value: 'fail' }], createdAt: new Date().toISOString() })
  await an.putAnswer(owner, space, { task: key, item: items[1].key, labeler: did, answers: [{ question: 'grounded', value: 'na' }], createdAt: new Date().toISOString() })
  // Answering again replaces: one record per item and labeler.
  await an.putAnswer(owner, space, { task: key, item: items[1].key, labeler: did, answers: [{ question: 'grounded', value: 'fail' }], note: 'made up', createdAt: new Date().toISOString() })
  await an.putAnswer(owner, space, { task: key, item: items[2].key, labeler: 'did:plc:someone', answers: [{ question: 'grounded', value: 'pass' }], createdAt: new Date().toISOString() })
  valid(owner)
  const answers = await an.listAnswers(owner, space, key)
  assert.equal(answers.length, 3)
  assert.equal(an.nextItem(items, answers, did)?.key, items[2].key)
  assert.equal(an.nextItem(items, answers, 'did:plc:someone', items[2].key)?.key, items[0].key)
  assert.deepEqual(an.tally(task, answers).grounded, { pass: 2, fail: 1 })
  // Only the owner's answers, only pass or fail, only questions that are checks.
  const tasks = await an.listTasks(owner, space)
  const moments = an.labeledMoments(tasks, items, answers, did, 'ctx')
  assert.deepEqual(moments.map((m) => m.verdicts), [{ grounded: 'pass', 'eval:voice': 'fail' }, { grounded: 'fail' }])
  assert.equal(moments[0].moment.recordedReply, 'A schema for records.')
  assert.equal(moments[0].moment.channel, 'bluesky')
  assert.ok(moments[0].moment.holdout)
  const digest = an.answersDigest(answers)
  await an.putAnswer(owner, space, { task: key, item: items[0].key, labeler: did, answers: [{ question: 'grounded', value: 'fail' }], createdAt: new Date().toISOString() })
  assert.notEqual(an.answersDigest(await an.listAnswers(owner, space, key)), digest)
  const out = an.exported(key, task, items, answers)
  assert.equal(out.items.length, 3)
  assert.deepEqual(out.items[1].answers, [{ labeler: did, at: out.items[1].answers[0].at, note: 'made up', values: { grounded: 'fail' } }])
  await an.deleteTask(owner, space, key)
  assert.equal(owner.list().filter((r) => r.collection.startsWith('ai.languid.annotate.')).length, 0)
})

const episode = (id: string, at: string, reply: string, extra: Partial<Episode> = {}): Episode =>
  ({ id, kind: 'inbound', source: { kind: 'thread', ref: id }, channel: 'bluesky', context: 'c', messages: [{ role: 'user', text: 'earlier' }, { role: 'assistant', text: 'ok' }, { role: 'user', text: `question ${id}` }], maxSends: 1, maxSteps: 4, recorded: [{ name: 'search', args: {}, text: '' }, { name: 'send_message', args: { text: reply }, text: '' }], at, model: 'm', ...extra }) as Episode

test('the service: tasks from the newest replies, blind items, answers, export and 404s', async () => {
  const owner = new MemorySpace({ did, space })
  const eps = [episode('e1', '2026-12-01T00:00:00Z', 'one'), episode('e2', '2026-12-03T00:00:00Z', 'two'), episode('e3', '2026-12-02T00:00:00Z', 'three', { synthetic: true } as Partial<Episode>), episode('e4', '2026-12-04T00:00:00Z', '')]
  const criteria = [{ name: 'grounded', question: 'Is it grounded?' } as Criterion]
  const svc = annotateService(
    {
      log: (x) => void x,
      open: async () => ({ name: 'fern', handle: 'fern.example', owner, space, write: (fn) => fn(space), criteria: async () => criteria, episodes: async () => eps, validation: async () => ({ grounded: { agreement: 1, good: [1, 1], bad: [3, 3], needsBad: false, flagged: false, labels: [2, 2] } }) as never }),
    },
    { replyOf: (calls) => String(calls.find((c) => c.name === 'send_message')?.args.text ?? ''), messageOf: (t) => t, sends: (name) => (name === 'send_message' ? 1 : 0) },
  )
  const caller = { did }
  const made = await svc.create('fern', caller, { replies: 10 })
  assert.equal(made.count, 2)
  assert.equal(made.agent, 'fern')
  // The same replies aren't taken twice.
  await assert.rejects(svc.create('fern', caller, {}), (e: unknown) => e instanceof AnnotateError && e.status === 400)
  const one = await svc.item('fern', caller, { task: made.key })
  assert.equal(one.steps, 2)
  assert.equal(one.at, 1)
  assert.equal(one.question?.id, 'grounded')
  assert.equal(one.item?.context.message, 'question e2')
  assert.deepEqual(one.item?.context.earlier, ['earlier', 'ok'])
  assert.deepEqual(one.item?.candidates, [{ text: 'two', calls: ['search'], source: 'm' }])
  const r = await svc.answer('fern', caller, { task: made.key, item: one.item!.key, answers: [{ question: 'grounded', value: 'pass' }] })
  assert.equal(r.answered, 1)
  assert.equal(r.next, 2)
  await assert.rejects(svc.answer('fern', caller, { task: made.key, item: one.item!.key, answers: [] }), /answer at least one/)
  await assert.rejects(svc.item('fern', caller, { task: made.key, at: 3 }), /at is 1 to 2/)
  // Back shows the step answered, with its value.
  assert.equal((await svc.item('fern', caller, { task: made.key, at: 1 })).value, 'pass')
  await assert.rejects(svc.item('fern', caller, { task: 'tnope' }), (e: unknown) => e instanceof AnnotateError && e.status === 404)
  const list = await svc.list('fern', caller)
  assert.deepEqual(list.tasks[0].questions[0].agreement, { agreed: 2, of: 2, validated: true })
  const ex = await svc.exportTasks('fern', caller, {})
  assert.equal(ex.tasks.length, 1)
  valid(owner)
  // The pages render the same answers.
  const html = labelTaskPage({ agent: 'fern', one: await svc.item('fern', caller, { task: made.key }), summary: list.tasks[0] }).body
  assert.match(String(html), /question e1/)
  assert.doesNotMatch(String(html), /\bit\b answers/)
  assert.match(String(html), /aria-pressed="false">Pass/)
  assert.match(String(labelsPage({ agent: 'fern', list }).body), /1 of 2/)
  assert.deepEqual(answersFromForm(new URLSearchParams([['question', 'grounded'], ['value', 'fail']])), [{ question: 'grounded', value: 'fail' }])
  assert.deepEqual(answersFromForm(new URLSearchParams([['question', 'grounded']])), [])
  assert.equal(replyItems(eps, new Set(['e2']), 5, (c) => String(c.at(-1)?.args.text ?? ''), (t) => t, () => 0).length, 1)
})

test('one question at a time: answers join an item\'s earlier ones, the queue resumes at the first unanswered question', async () => {
  const owner = new MemorySpace({ did, space })
  const svc = annotateService(
    { log: (x) => void x, open: async () => ({ name: 'fern', handle: 'fern.example', owner, space, write: (fn) => fn(space), criteria: async () => [], episodes: async () => [], validation: async () => undefined }) },
    { replyOf: () => '', messageOf: (t) => t, sends: () => 0 },
  )
  const caller = { did }
  const made = await svc.create('fern', caller, { items: replies, questions: ['Grounded?', 'Short?'] })
  const steps: string[][] = []
  let one = await svc.item('fern', caller, { task: made.key })
  assert.equal(one.steps, 6)
  // Answer three questions, then reopen: it resumes at the fourth.
  for (let k = 0; k < 3; k++) {
    steps.push([one.item!.key, one.question!.id])
    const r = await svc.answer('fern', caller, { task: made.key, item: one.item!.key, answers: [{ question: one.question!.id, value: k === 1 ? 'fail' : 'pass' }] })
    assert.equal(r.next, k + 2)
    one = await svc.item('fern', caller, { task: made.key })
  }
  assert.equal(one.at, 4)
  assert.equal(one.answered, 3)
  // The first item's two answers are one record.
  const answers = (await an.listAnswers(owner, space, made.key)).filter((a) => a.value.item === steps[0][0])
  assert.equal(answers.length, 1)
  assert.deepEqual(answers[0].value.answers.map((x) => x.value), ['pass', 'fail'])
  // Changing one answer keeps the other.
  await svc.answer('fern', caller, { task: made.key, item: steps[0][0], answers: [{ question: steps[1][1], value: 'na' }] })
  const again = (await an.listAnswers(owner, space, made.key)).find((a) => a.value.item === steps[0][0])!
  assert.deepEqual(again.value.answers.map((x) => x.value), ['pass', 'na'])
  // Skipping past the end wraps to the first open step.
  const r = await svc.answer('fern', caller, { task: made.key, item: steps[2][0], answers: [{ question: 'q:x', value: 'pass' }] }).catch((e: Error) => e)
  assert.match(String(r), /no question q:x/)
  valid(owner)
})
