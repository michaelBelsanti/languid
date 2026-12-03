import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeEvidenceHtml, isFixProposal } from '../src/change-card.ts'
import { appendLines, draftLines, example, noiseMargin, present, removeLines, standing, tally, verdict, type Arm } from '../src/fix.ts'
import { approvalsList } from '../src/inbox-page.ts'

const RULES = ['Ask at most one question per reply.', 'Use at most one em dash per reply; prefer commas or periods.']

test('drafted lines: plain rules, deduped, none the instructions already hold, at most three', async () => {
  let asked = ''
  const lines = await draftLines(
    async (_s, user) => ((asked = user), JSON.stringify({ lines: ['- Ask at most one question per reply.', 'Ask at most one question per reply.', 'Be helpful.', 'x', 'Use at most one em dash per reply; prefer commas or periods.', 'Keep it short.'] })),
    'You are Blip.\nBe helpful.',
    [{ id: 'limit_questions', description: 'Ask at most one question in a reply.' }],
  )
  assert.match(asked, /- Ask at most one question in a reply\.\n\nThe agent's instructions now:\nYou are Blip\./)
  assert.deepEqual(lines, [RULES[0], RULES[1], 'Keep it short.'])
})

test('append and remove lines; the rest of the instructions is untouched', () => {
  const before = 'You are Blip.\n\nBe direct.\n'
  const after = appendLines(before, RULES)
  assert.equal(after, `You are Blip.\n\nBe direct.\n\n${RULES.join('\n')}`)
  assert.equal(appendLines(after, RULES), after, 'lines already there are not added twice')
  assert.ok(present(after, '  ask at most ONE question per reply. '))
  assert.equal(removeLines(after, RULES), 'You are Blip.\n\nBe direct.')
})

const arm = (h: [number, number], r: [number, number]): Arm => ({ heldout: { passed: h[0], trials: h[1] }, regression: { passed: r[0], trials: r[1] } })

test('proposed only past the noise, and only when regression is no worse', () => {
  // Blip's numbers: 15% → 79% held-out, 29 → 31 regression.
  assert.equal(verdict(arm([6, 40], [29, 32]), arm([32, 40], [31, 32])).propose, true)
  // A small gain on few trials is noise.
  const small = verdict(arm([4, 10], [10, 10]), arm([6, 10], [10, 10]))
  assert.equal(small.propose, false)
  assert.match(small.why, /within the noise/)
  // A big gain that breaks regression cases isn't proposed.
  const broke = verdict(arm([6, 40], [30, 32]), arm([32, 40], [27, 32]))
  assert.equal(broke.propose, false)
  assert.match(broke.why, /regression 30\/32 → 27\/32/)
  assert.equal(verdict(arm([0, 0], [1, 1]), arm([0, 0], [1, 1])).propose, false)
  assert.ok(noiseMargin({ passed: 20, trials: 40 }, { passed: 20, trials: 40 }) > 0.17)
  assert.equal(noiseMargin({ passed: 0, trials: 400 }, { passed: 0, trials: 400 }), 0.1)
})

test('tally: held-out and regression trials apart; errors left out', () => {
  const held = new Set(['at://h/1'])
  const got = tally(
    [
      { case: { uri: 'at://h/1' }, passed: true, status: 'completed' },
      { case: { uri: 'at://h/1' }, passed: false, status: 'timeout' },
      { case: { uri: 'at://r/1' }, passed: true, status: 'completed' },
      { case: { uri: 'at://r/2' }, passed: false, status: 'error' },
    ],
    held,
  )
  assert.deepEqual(got, arm([1, 2], [1, 1]))
})

test('a fix proposed or applied for a case stands: not proposed again', () => {
  const fixes = [
    { rkey: 'a', value: { sources: ['saved-1'], status: 'declined' as const, kind: 'append' as const } },
    { rkey: 'b', value: { sources: ['saved-2'], status: 'applied' as const, kind: 'append' as const } },
  ]
  assert.equal(standing(fixes, ['saved-1']), undefined)
  assert.equal(standing(fixes, ['saved-2', 'saved-3'])?.rkey, 'b')
})

const proposal = (kind: 'append' | 'revert' = 'append') =>
  JSON.stringify({
    kind: 'eval-change',
    run: '3run',
    summary: 'Add 2 lines',
    evidence: { runKey: '3run', runUri: 'at://x/run/3run', by: 'owner', createdAt: '2026-12-03T00:00:00Z', gate: false, trials: 1, model: 'languid/inkling-2-small', currentModel: 'languid/inkling-2-small', configDrifted: false, changes: { systemPrompt: 'You are Blip.' }, changeLabels: ['instructions'] },
    fix: { key: '3fix', kind, lines: RULES, checks: [{ id: 'limit_questions', description: 'Ask at most one question in a reply.' }], sources: ['saved-1'], scores: { before: arm([6, 40], [29, 32]), after: arm([32, 40], [31, 32]), marginPermille: 150 } },
  })

test('the Inbox card for a fix: a headline, the habits, one figure, Details; Approve and Skip', () => {
  const tool = 'ai.languid.eval.proposeChange'
  assert.ok(isFixProposal(tool, proposal()))
  const html = changeEvidenceHtml(tool, proposal(), '/agents/blip', 'Blip')!
  assert.match(html, /<p class="cc-head">Two new habits for Blip<\/p>/)
  assert.match(html, /<li>Ask at most one question per reply\.<\/li>/)
  assert.match(html, /<strong>32 of 40<\/strong> tests pass<span class="cc-was-n">was 6<\/span>/)
  assert.match(html, /style="width:15%".*style="width:80%"/)
  // Regression didn't get worse: no warning; the numbers are in Details.
  assert.doesNotMatch(html, /now fail/)
  assert.match(html, /<details class="cc-more"><summary>Details<\/summary>/)
  assert.match(html, /<dt>Held-out<\/dt><dd><span class="cc-meta">15% → <\/span><strong>80%<\/strong><span class="cc-meta">40 tests<\/span>/)
  assert.match(html, /<dt>Regression<\/dt><dd><span class="cc-meta">29 → <\/span><strong>31<\/strong><span class="cc-meta">of 32<\/span>/)
  assert.match(html, /href="\/agents\/blip\/standards\?run=3run"/)
  assert.doesNotMatch(html, /badge|<pre|record/i)
  const revert = changeEvidenceHtml(tool, proposal('revert'), '/agents/blip', 'Blip')!
  assert.match(revert, /Remove two habits from Blip/)
  assert.match(revert, /<li class="cc-out">Ask at most one question/)
  const worse = JSON.parse(proposal())
  worse.fix.scores.after.regression.passed = 27
  worse.fix.example = { before: 'Hi! What do you need? And when?', after: 'Hi! What do you need?' }
  const worseHtml = changeEvidenceHtml(tool, JSON.stringify(worse), '/agents/blip', 'Blip')!
  assert.match(worseHtml, /<p class="cc-broke">Two earlier tests now fail<\/p>/)
  assert.match(worseHtml, /Before<\/p><p class="cc-ex">Hi! What do you need\? And when\?<\/p>.*After<\/p><p class="cc-ex">Hi! What do you need\?<\/p>/)
  const list = approvalsList([{ uri: 'at://x/req/1', agent: 'blip', agentName: 'Blip', thread: '', tool, arguments: proposal(), createdAt: '2026-12-03T00:00:00Z' }], { action: '/inbox', now: Date.parse('2026-12-03T00:01:00Z') })
  assert.match(list, /Two new habits for Blip/)
  assert.match(list, />Approve</)
  assert.match(list, />Skip</)
  assert.doesNotMatch(list, /Apply change|Decline|Not this|Instructions for/)
  // Other proposed changes keep their card.
  const other = JSON.parse(proposal())
  delete other.fix
  assert.ok(!isFixProposal(tool, JSON.stringify(other)))
})

test('the example: a held-out test that failed before and passes with the fix, the last reply each time', () => {
  const t = (uri: string, passed: boolean, text: string) => ({ case: { uri }, passed, status: 'completed', transcript: [{ role: 'user', text: 'hi' }, { role: 'assistant', text }] })
  const held = new Set(['h1', 'h2'])
  assert.deepEqual(example([t('h1', true, 'a'), t('h2', false, 'Was. Long?')], [t('h1', true, 'b'), t('h2', true, 'Now.')], held), { before: 'Was. Long?', after: 'Now.' })
  // Regression cases and tests that passed both times don't count.
  assert.equal(example([t('r1', false, 'x'), t('h1', true, 'a')], [t('r1', true, 'y'), t('h1', true, 'b')], held), undefined)
  assert.equal(example([t('h1', false, 'x'.repeat(400))], [t('h1', true, 'ok')], held, 10)?.before.length, 10)
})
