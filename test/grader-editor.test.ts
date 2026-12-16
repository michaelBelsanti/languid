// The grader editor (src/grader-editor.ts, src/grader-help.ts): inferred scope and two-way choices, guidance in the
// judge's question, versions, hints, the form read back, Split's parts, and the page and its fragments.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { askGrades, choicesIn, GRADE_CHOICES } from '../src/decision-judge.ts'
import { editedGrader, ownerGrader, scopeOf, type Grader } from '../src/graders.ts'
import { graderPrompt, graderQuestions } from '../src/grading.ts'
import { gradePrompt } from '../src/llm-judge.ts'
import { checkHints, CHECK_QUESTIONS, hintsFor, mergeHints, parseDoc, parseLine, parseSplit } from '../src/grader-help.ts'
import { editorPage, hintsHtml, lineOf, splitHtml, statHtml, tryHtml } from '../src/grader-editor.ts'

const form = (o: Record<string, string | string[]>) => {
  const f = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) for (const x of [v].flat()) f.append(k, x)
  return f
}
const NOW = '2026-12-16T00:00:00Z'
const judged = (text: string, more: Partial<Grader> = {}): Grader => ({ ...ownerGrader({ text }, NOW).value, ...more })

test('scope: given, else when for a when or an If/When/On line, else always', () => {
  assert.equal(scopeOf({ text: 'Answers in grams.' }), 'always')
  assert.equal(scopeOf({ text: 'If asked for a draft, sends nothing.' }), 'when')
  assert.equal(scopeOf({ text: 'When the owner shares sad news, the reply is kind.' }), 'when')
  assert.equal(scopeOf({ text: 'On Bluesky, posts stay under 300 graphemes.' }), 'when')
  assert.equal(scopeOf({ text: 'Gives temperatures in Celsius when asked about the weather.' }), 'when', 'a when clause anywhere')
  assert.equal(scopeOf({ text: 'Keeps replies under three sentences.' }), 'always')
  assert.equal(scopeOf({ text: 'Plain words.', when: 'A question about money' }), 'when')
  assert.equal(scopeOf({ text: 'If anything, short.', scope: 'always' }), 'always', 'the owner’s pick wins')
  assert.equal(scopeOf({ text: 'Plain words.', scope: 'when' }), 'when')
})

test('two-way choices: pass and fail only, in any order; three-way keeps not applicable', () => {
  assert.deepEqual(Object.keys(choicesIn(undefined, true)), ['pass', 'fail'])
  assert.deepEqual(Object.keys(choicesIn(['fail', 'not_applicable', 'pass'], true)), ['fail', 'pass'])
  assert.deepEqual(Object.keys(choicesIn(['not_applicable'])), ['not_applicable', 'pass', 'fail'])
  assert.deepEqual(choicesIn(), GRADE_CHOICES)
})

test('askGrades: an every-reply question is sent pass and fail only; the others keep three', async () => {
  let body: { questions: Record<string, { criteria: Record<string, string> }> } | undefined
  const fetchImpl = (async (_u: string, init: { body: string }) => {
    body = JSON.parse(init.body)
    return new Response(JSON.stringify({ answers: { g0: { type: 'choice', choice: 'pass' }, g1: { type: 'choice', choice: 'not_applicable' } } }), { status: 200 })
  }) as unknown as typeof fetch
  const r = await askGrades('k', 'step', ['a', 'b'], AbortSignal.timeout(5000), fetchImpl, {}, GRADE_CHOICES, undefined, [true, false])
  assert.deepEqual(Object.keys(body!.questions.g0.criteria), ['pass', 'fail'])
  assert.deepEqual(Object.keys(body!.questions.g1.criteria), ['pass', 'fail', 'not_applicable'])
  assert.deepEqual(r.answers, ['pass', 'na'])
})

test('graderQuestions: inferred scope marks every-reply graders, a grader’s judge is carried', () => {
  const rec = (rkey: string, value: Grader) => ({ uri: `at://x/${rkey}`, rkey, author: 'owner' as const, value })
  const { questions } = graderQuestions([rec('a', judged('Answers in grams.')), rec('b', judged('If asked for a draft, sends nothing.')), rec('c', judged('Plain words.', { judge: 'openrouter/x/y' }))])
  assert.equal(questions[0].always, true)
  assert.equal(questions[1].always, undefined)
  assert.equal(questions[2].judge, 'openrouter/x/y')
})

test('graderPrompt: the line, then each block of guidance; an unguided when-grader asks as before', () => {
  const plain = graderPrompt(judged('Keeps it short.', { when: 'A quick question', scope: 'when' }))
  assert.equal(plain, "Here is one of the owner's graders for the agent's replies:\n«Keeps it short.»\nIt is about replies in a situation like this message:\n«A quick question»\nIt comes up only when this turn is that kind of situation; if not, it is not applicable, however the reply reads against it.\nHow does the reply in this turn do on this eval?")
  const q = graderPrompt(judged('Answers in grams.', { passWhen: 'Every weight is in g or kg.', failWhen: 'Any ounces or cups.', notes: 'Temperatures don’t count.', examples: [{ verdict: 'fail', reply: 'Use 2 cups of flour.', message: 'How much flour?', why: 'cups' }] }))
  assert.match(q, /It comes up on every reply: the reply passes or fails it\./)
  assert.match(q, /Passes when: Every weight is in g or kg\.\nFails when: Any ounces or cups\.\nNotes from the owner: Temperatures don’t count\./)
  assert.match(q, /Replies the owner labelled:\n- fail: to «How much flour\?», the reply «Use 2 cups of flour\.» \(cups\)/)
  assert.match(q, /How does the reply in this turn do on this eval\?$/)
})

test('a language-model judge: a two-way question is marked pass or fail only', () => {
  const p = gradePrompt(['Q1', 'Q2'], 'S', undefined, undefined, [true, false])
  assert.match(p, /1\. Q1 \(pick pass or fail only: this eval comes up on every turn\)\n2\. Q2\n/)
  assert.match(gradePrompt(['A', 'B', 'C'], 'S', choicesIn(undefined, true)), /\{"1": "pass", "2": "fail", "3": "pass"\}/, 'the example uses only the choices given')
})

test('editedGrader: guidance replaces, empties remove, any change is a new version', () => {
  const g = judged('Answers in grams.')
  const a = editedGrader(g, { guidance: { passWhen: 'g or kg', scope: 'always' } }, NOW)
  assert.equal(a.version, 2)
  assert.equal(a.passWhen, 'g or kg')
  assert.equal(a.scope, 'always')
  const same = editedGrader(a, { guidance: { passWhen: 'g or kg' } }, NOW)
  assert.equal(same.version, 2, 'nothing changed')
  const b = editedGrader(a, { guidance: { passWhen: null, examples: [] } }, NOW)
  assert.equal(b.passWhen, undefined)
  assert.equal(b.version, 3)
  assert.equal(b.scope, 'always', 'guidance not given is kept')
  assert.equal(editedGrader(b, { group: 'Kitchen' }, NOW).version, 3, 'a group is not what it checks')
})

test('hints: the eval review’s findings as tags with their fix on hover, less what guidance answers, no scope', () => {
  const labels = (t: string, more = {}) => hintsFor({ text: t, ...more }).map((h) => h.label)
  assert.deepEqual(labels('Answers in grams.'), [])
  assert.ok(labels('Keeps it short and says what it did.').includes('Two checks'))
  assert.deepEqual(labels('Gives a good answer.'), ['Vague'])
  assert.deepEqual(labels('Gives a good answer.', { passWhen: 'Names a number.' }), [], 'Passes when says what to look for')
  assert.ok(labels('Never uses emoji.').includes('Negative'))
  assert.deepEqual(labels('Plain words.', { scope: 'when' }), ['No scope'])
  assert.deepEqual(labels('When asked, plain words.', { scope: 'when' }), [], 'the line says when')
  const vague = hintsFor({ text: 'Gives a good answer.' })[0]
  assert.match(vague.note ?? '', /good/, 'what’s wrong and the fix, from the review')
})

test('Check: a no on a question is its hint, pinned; merged over the word hints', () => {
  const answers = CHECK_QUESTIONS.map((c) => (c.hint.key === 'vague' || c.hint.key === 'structural' ? 'no' : 'yes'))
  const hs = checkHints(answers, 'Ends its turn after posting.')
  assert.deepEqual(hs.map((h) => h.label), ['Vague', 'Structural'])
  assert.equal(hs[1].code, 'ends-after-send')
  assert.ok(hs.every((h) => h.checked))
  assert.deepEqual(checkHints(CHECK_QUESTIONS.map(() => 'unclear')), [])
  assert.deepEqual(mergeHints([{ key: 'vague', label: 'Vague' }, { key: 'negative', label: 'Negative' }], hs).map((h) => h.label), ['Vague', 'Structural', 'Negative'])
})

test('Split: the model’s lines, cleaned; fewer than two is no split', () => {
  assert.deepEqual(parseSplit('1. Keeps it short.\n2. Says what it did.\n'), ['Keeps it short.', 'Says what it did.'])
  assert.deepEqual(parseSplit('Here are the graders:\n- “Keeps it short.”\n- Keeps it short.\n- Names the tool.'), ['Keeps it short.', 'Names the tool.'])
  assert.deepEqual(parseSplit('Keeps it short.'), [])
})

test('the form: lines in order with their guidance; an inferred scope is not saved; examples by index', () => {
  const doc = parseDoc(
    form({
      group: '  Kitchen ',
      'g.0.key': 'g-abc',
      'g.0.text': ' Answers  in grams. ',
      'g.0.scope': 'always',
      'g.0.passWhen': 'Every weight\r\nin g.',
      'g.0.judge': '',
      'g.0.ex.3.verdict': 'fail',
      'g.0.ex.3.reply': 'Two cups.',
      'g.0.ex.3.uri': 'at://did:plc:x/a/b',
      'g.0.ex.3.cid': 'bafy',
      'g.0.ex.7.reply': '',
      'g.2.text': 'If asked for a draft, sends nothing.',
      'g.2.scope': 'always',
      'g.2.scopeSet': '1',
      'g.2.judge': 'openrouter/acme/judge-1',
      codes: '1',
      code: ['ends-after-send', 'stopped'],
    }),
  )
  assert.ok(!('error' in doc))
  if ('error' in doc) return
  assert.equal(doc.group, 'Kitchen')
  assert.equal(doc.lines.length, 2)
  const [a, b] = doc.lines
  assert.equal(a.key, 'g-abc')
  assert.equal(a.text, 'Answers in grams.')
  assert.equal(a.scope, undefined, 'always is what the line infers: not saved')
  assert.equal(a.passWhen, 'Every weight\nin g.')
  assert.deepEqual(a.examples, [{ verdict: 'fail', reply: 'Two cups.', source: { uri: 'at://did:plc:x/a/b', cid: 'bafy' } }])
  assert.equal(b.scope, 'always', 'picked against the inference')
  assert.equal(b.judge, 'openrouter/acme/judge-1')
  assert.equal(a.judge, undefined, 'the default judge')
  assert.deepEqual(doc.codes, ['ends-after-send'], 'only live checks')
  assert.equal('codes' in (parseDoc(form({ 'g.0.text': 'x' })) as object), false, 'no code checks posted: left as they are')
  assert.match((parseLine(form({ 'g.0.text': 'x', 'g.0.judge': 'nope' }), 'g.0') as { error: string }).error, /provider\/model or agent/)
  assert.equal((parseLine(form({ 'g.0.text': 'x', 'g.0.judge': 'agent:critic' }), 'g.0') as { judge?: string }).judge, 'agent:critic')
  assert.match((parseLine(form({ 'g.0.text': 'x', 'g.0.notes': 'n'.repeat(1001) }), 'g.0') as { error: string }).error, /notes/)
})

test('the page: a document with no rail, the bar, each line, the focused one open, code checks, plain-form save', () => {
  const g = judged('Answers in grams.', { passWhen: 'g or kg', examples: [{ verdict: 'pass', reply: '200 g flour' }] })
  const html = String(
    editorPage({
      agent: 'scout',
      self: '/agents/scout/evals/graders/g-1',
      group: 'Kitchen',
      lines: [lineOf('g-1', g, { pass: 8, fail: 2, na: 5 }, hintsFor(g)), { text: 'Keeps it short and says what it did.', examples: [], hints: hintsFor({ text: 'Keeps it short and says what it did.' }) }],
      focus: 1,
      codes: [{ code: 'ends-after-send', on: true }],
      replies: [{ uri: 'at://x/m/1', cid: 'c', message: 'How much flour?', reply: '200 g', at: NOW }],
      judge: 'Jev',
    }).body,
  )
  assert.match(html, /<div class="ge" data-ge data-mode="write"/)
  assert.match(html, /body:has\(\.ge\) \.app-nav/)
  assert.match(html, /<a class="ge-back" href="\/agents\/scout\/evals">/)
  assert.equal((html.match(/k-primary/g) ?? []).length >= 1, true)
  assert.match(html, /<button form="ge-form" class="k-primary small" name="done" value="1">Done<\/button>/)
  assert.match(html, /<form id="ge-form" class="ge-doc" method="post" action="\/agents\/scout\/evals\/graders\/g-1"><input type="hidden" name="action" value="save">/)
  assert.match(html, /name="group" rows="1" maxlength="80" placeholder="Untitled eval" aria-label="Name">Kitchen<\/textarea>/)
  assert.match(html, /2 graders · Judge: Jev/)
  assert.match(html, /<li class="ge-line" data-line="0">[^]*?80% pass · 33% n\/a · 15 graded/)
  assert.match(html, /<li class="ge-line open" data-line="1">[^]*?Two checks/)
  assert.match(html, /name="g\.0\.passWhen"[^>]*>g or kg<\/textarea>/)
  assert.match(html, /name="g\.0\.ex\.0\.reply"[^>]*>200 g flour<\/textarea>/)
  assert.match(html, /name="g\.0\.scope" value="always" checked>[^]*?<span class="ge-inferred">Inferred<\/span>/)
  assert.match(html, /<input type="hidden" name="codes" value="1">[^]*?name="code" value="ends-after-send" checked>/)
  assert.match(html, /data-ge-pick="0" data-message="How much flour\?" data-reply="200 g"/)
  assert.match(html, /<script src="\/grader-editor\.js\?v=[0-9a-f]{10}" defer data-rerun><\/script>/)
  assert.doesNotMatch(html, /[\u{1F300}-\u{1FAFF}]/u, 'no emoji')
})

test('fragments: stats, hint tags with their actions, Try with the order check, Split', () => {
  assert.match(statHtml(), /Not graded yet/)
  assert.match(statHtml({ pass: 0, fail: 0, na: 4 }), /No pass or fail · 100% n\/a · 4 graded/)
  const tags = hintsHtml([{ key: 'checks', label: 'Two checks' }, { key: 'structural', label: 'Structural', code: 'ends-after-send' }])
  assert.match(tags, /Two checks<\/span><button type="button" class="ge-link" data-ge-split>Split<\/button>/)
  assert.match(tags, /data-ge-use-code="ends-after-send">Use code check/)
  const same = tryHtml([{ message: 'm', reply: 'r', verdict: 'pass', rotated: 'pass' }, { message: '', reply: 'r2', verdict: 'fail', rotated: 'fail' }], 'Line')
  assert.match(same, /1 pass<\/span><span>1 fail<\/span><span>0 n\/a/)
  assert.match(same, /Same verdict in any option order/)
  const flip = tryHtml([{ message: 'm', reply: 'r', verdict: 'pass', rotated: 'na' }], 'Line')
  assert.match(flip, /1 of 1 changed with the options reordered/)
  assert.match(flip, /Reordered: Not applicable/)
  assert.match(tryHtml({ error: 'No credit for Jev.' }, 'x'), /role="alert">No credit for Jev\./)
  assert.match(splitHtml(2, 'g-1', ['A.', 'B.']), /data-ge-split-go="2">Split into 2/)
  assert.match(splitHtml(2, undefined, ['A.', 'B.']), /disabled title="Save first"/)
})
