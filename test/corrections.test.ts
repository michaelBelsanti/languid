// Corrections (Cameron, 2026-12-10: "it should try and rewrite or submit a correction"; his card: train on 70%, hold
// out 30%): the owner rewrites a reply; the train share becomes examples, the held-out share checks of their own.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { correctionCriterion, correctionExample, correctionFrom, splitCorrections, type Correction } from '../src/corrections.ts'
import { validateChecks, judgeChecks } from '../src/episode-checks.ts'
import type { Atif } from '../src/atif-chat.ts'

const at = (i: number) => `2026-12-10T0${i}:00:00Z`
const corr = (i: number): { rkey: string; value: Correction } => ({ rkey: `c${i}`, value: { source: { thread: `t${i}`, message: `m${i}` }, prompt: `q${i}`, original: { reply: 'Hey!! LOL' }, corrected: { reply: 'Hello.', how: 'rewritten' }, createdAt: at(i) } })

test('the newest 30% of an agent’s corrections are held out; the rest train', () => {
  const { train, heldOut } = splitCorrections([1, 2, 3, 4, 5, 6, 7, 8, 9].map(corr))
  assert.deepEqual(heldOut.map((r) => r.rkey), ['c9', 'c8', 'c7'])
  assert.equal(train.length, 6)
  assert.deepEqual(splitCorrections([corr(1)]), { heldOut: [], train: [corr(1)] }, 'one correction trains')
  assert.equal(splitCorrections([corr(1), corr(2)]).heldOut.length, 1)
})

test('a correction from the owner’s form: the thread and reply named, the reply written and changed', () => {
  const c = correctionFrom({ thread: 't1', message: 'm1', prompt: 'hi', original: 'Hey!! LOL', reply: '  Hello.  ', note: 'no LOL' })
  assert.deepEqual([c.source, c.corrected, c.note, c.original.reply], [{ thread: 't1', message: 'm1' }, { reply: 'Hello.', how: 'rewritten' }, 'no LOL', 'Hey!! LOL'])
  assert.throws(() => correctionFrom({ thread: 't1', message: 'm1', original: 'same', reply: 'same' }), /Change the reply/)
  assert.throws(() => correctionFrom({ thread: 't1', message: 'm1', original: 'x', reply: '' }), /Write the reply/)
  assert.throws(() => correctionFrom({ thread: '../x', message: 'm1', original: 'x', reply: 'y' }), /names the thread/)
  // The reasoning alone may be what changed.
  assert.equal(correctionFrom({ thread: 't', message: 'm', original: 'r', originalReasoning: 'a', reply: 'r', reasoning: 'b' }).corrected.reasoning, 'b')
})

const traj = (agentStep: Record<string, unknown>): Atif => ({
  agent: { tool_definitions: [{ type: 'function', function: { name: 'send_message', description: '', parameters: {} } }] },
  steps: [
    { source: 'system', message: 'You are fern.' },
    { source: 'user', message: 'earlier' },
    { source: 'agent', message: 'earlier answer', extra: { record: 'at://x/ai.languid.message/m0' } },
    { source: 'user', message: 'what now?' },
    { source: 'agent', ...agentStep, extra: { record: 'at://x/ai.languid.message/m1' } } as never,
    { source: 'user', message: 'later' },
  ],
})

test('a training example: the turn as it was up to the reply, then the corrected reply (a send stays a send)', () => {
  const c: Correction = { source: { thread: 't', message: 'm1' }, original: { reply: 'Hey!! LOL' }, corrected: { reply: 'Hello.', reasoning: 'Be plain.', how: 'rewritten' }, createdAt: at(1) }
  const text = correctionExample(traj({ message: 'Hey!! LOL', reasoning_content: 'be loud' }), c)!
  assert.deepEqual(text.messages.map((m) => m.role), ['system', 'user', 'assistant', 'user', 'assistant'])
  assert.deepEqual(text.messages.at(-1), { role: 'assistant', content: 'Hello.', reasoning_content: 'Be plain.' })
  assert.ok(!JSON.stringify(text).includes('later'), 'nothing after the corrected reply')
  const send = correctionExample(traj({ message: '', tool_calls: [{ tool_call_id: 'k1', function_name: 'send_message', arguments: { text: 'Hey!! LOL', to: 'ana' } }], observation: { results: [{ source_call_id: 'k1', content: '{}' }] } }), c)!
  const last = send.messages.at(-1)!
  assert.equal(last.content, null)
  assert.deepEqual(JSON.parse(last.tool_calls![0].function.arguments), { text: 'Hello.', to: 'ana' })
  assert.equal(correctionExample(traj({ message: 'x' }), { ...c, source: { thread: 't', message: 'nope' } }), undefined)
})

test('a held-out correction is a check of its own: the owner’s reply passes, the original fails, asked only in its thread', async () => {
  const cr = correctionCriterion('c9', corr(9).value)
  assert.equal(cr.name, 'rewrite:c9')
  assert.equal(cr.breach, true)
  // A judge that says the reply gets it wrong when it shouts.
  const judge = { askAll: async (qs: string[], step: string) => qs.map(() => (/\[reply\]: Hey!! LOL/.test(step) ? 'yes' : 'no') as 'yes' | 'no') }
  const v = await validateChecks({ contexts: { c: { system: 's', tools: [] } }, episodes: [] } as never, [], judge, undefined, undefined, [], undefined, new Set(), [], [], [cr])
  assert.deepEqual([v['rewrite:c9'].good, v['rewrite:c9'].bad, v['rewrite:c9'].flagged], [[1, 1], [1, 1], false])
  const only = { ...cr, onlyThread: 't9' }
  const ep = (thread: string) => ({ id: 'e', kind: 'inbound', source: { kind: 'generated-wake' as const }, channel: 'chat' as const, context: 'c', messages: [{ role: 'user' as const, text: 'q9' }], maxSends: 1, maxSteps: 6, holdout: true, thread })
  const send = [{ id: 'k', name: 'send_message', args: { text: 'Hey!! LOL' } }]
  assert.deepEqual((await judgeChecks(judge, [only], ep('t9') as never, send, '')).map((c) => [c.name, c.passed]), [['rewrite:c9', false]])
  assert.deepEqual(await judgeChecks(judge, [only], ep('other') as never, send, ''), [], 'not asked of other moments')
})

test('the correction page: the message, the reasoning and reply to edit, a note, Save correction', async () => {
  const { correctPage } = await import('../src/routes/correct.ts')
  const html = String(correctPage({ agent: 'fern', thread: 't1', message: 'm1', who: 'fern.example', prompt: 'what now?', reply: 'Hey!! LOL', reasoning: 'be loud', back: '/agents/fern.example?thread=t1' }).body)
  assert.match(html, /<h1>Correct a reply<\/h1>/)
  assert.match(html, /<blockquote>what now\?<\/blockquote>/)
  assert.match(html, /<label>Reasoning<textarea class="reasoning" name="reasoning">be loud<\/textarea><\/label><label>Reply<textarea name="reply" required>Hey!! LOL<\/textarea><\/label><label>Note<input name="note"/)
  assert.match(html, /<button class="k-primary" name="action" value="save">Save correction<\/button>/)
  assert.doesNotMatch(html, /Continue from here/, 'closed models: no Continue')
  const open = String(correctPage({ agent: 'fern', thread: 't1', message: 'm1', who: 'fern', prompt: '', reply: 'x', back: '/', canContinue: true, continuedBy: 'custom-tk/m', note: 'n' }).body)
  assert.match(open, /<button name="action" value="continue" formnovalidate>Continue from here<\/button>/)
  assert.match(open, /name="continued_by" value="custom-tk\/m"/)
  assert.match(open, /name="note" maxlength="1000" value="n"/)
  const none = String(correctPage({ agent: 'fern', thread: 't1', message: 'm1', who: 'fern', prompt: '', reply: 'x', back: '/' }).body)
  assert.doesNotMatch(none, /Reasoning/, 'no reasoning kept: no field for it')
})

test('a continued correction says so, with the model', () => {
  const c = correctionFrom({ thread: 't', message: 'm', prompt: 'p', original: 'a', reply: 'b', continuedBy: 'custom-tk/m' })
  assert.deepEqual([c.corrected.how, c.corrected.model], ['continued', 'custom-tk/m'])
  assert.equal(correctionFrom({ thread: 't', message: 'm', prompt: 'p', original: 'a', reply: 'b' }).corrected.how, 'rewritten')
})
