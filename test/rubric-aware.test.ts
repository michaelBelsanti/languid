// Rubric-aware agents (Cameron, 2026-12-14: "insert structured rubric text with a toggle in settings for agents that
// are rubric-aware… in training, filter out the inserted block"): the enabled graders, never held-out ones, as one
// tagged block in the compiled prompt, and training data with that block taken out exactly.
import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentStore } from '../src/store.ts'
import { DEFAULT_SYSTEM_PROMPT } from '../src/manager.ts'
import { DEFAULT_POLICY } from '../src/policy.ts'
import { rubricBlock, stripRubric, withoutRubric, type GraderRec } from '../src/graders.ts'
import { summarize, type Grade } from '../src/grading.ts'

const at = '2026-12-14T00:00:00.000Z'
const g = (rkey: string, name: string, o: Partial<GraderRec['value']> = {}, author: GraderRec['author'] = 'owner'): GraderRec => ({ uri: `u/${rkey}`, rkey, author, value: { name, text: name, kind: 'judge', enabled: true, version: 1, createdAt: at, ...o } })
const graders = [
  g('a', 'I end my turn after posting', { group: 'Conduct' }),
  g('b', 'My sentences are short and declarative', { group: 'Voice' }),
  g('c', 'I answer what was asked'),
  g('d', 'Off one', { enabled: false }),
  g('e', 'Retired one', { retired: true }),
  g('f', 'Held-out one', {}, 'holdout'),
  g('s', 'Style one', { kind: 'style' }),
]

test('the block: enabled graders the agent may see, grouped, versioned by its lines; none, no block', () => {
  const b = rubricBlock(graders)!
  assert.match(b.version, /^[0-9a-f]{12}$/)
  assert.equal(b.text, `<graders version="${b.version}">\nWhat your principal grades your replies on. Each line is one behavior.\n- I answer what was asked\n<group name="Conduct">\n- I end my turn after posting\n</group>\n<group name="Voice">\n- My sentences are short and declarative\n</group>\n</graders>`)
  assert.doesNotMatch(b.text, /Off one|Retired one|Held-out one|Style one/, 'never held-out, off, retired or style graders')
  assert.equal(rubricBlock([...graders].reverse())!.version, b.version, 'the same lines, the same version')
  assert.notEqual(rubricBlock(graders.slice(1))!.version, b.version)
  assert.equal(rubricBlock(graders.filter((x) => !x.value.enabled || x.author === 'holdout')), undefined)
})

/** Only what renderSystemPrompt reads, as a new agent has it (as in first-turn-size.test.ts). */
const storeWith = (rubricAware: boolean) => ({
  systemSections: AgentStore.prototype.systemSections,
  files: new Map(),
  config: { systemPrompt: DEFAULT_SYSTEM_PROMPT, provider: 'together', model: 'm', ...(rubricAware ? { evals: { rubricAware: true } } : {}) },
  rubric: rubricBlock(graders),
  policy: () => DEFAULT_POLICY,
  recordsOf: () => [],
  subjectAttrs: () => '',
  archiveCount: () => 0,
  pinnedRoom: () => Number.POSITIVE_INFINITY,
  handles: new Map(),
  relationOf: () => 'owner',
  computers: new Map(),
  runners: { online: () => false, skills: () => [] },
  hasDesktop: () => false,
  visibleJobs: () => [],
  runningLines: () => [],
  entry: { name: 'basil', agent: { handle: 'basil.languid.ai', did: 'did:plc:agent' }, owner: 'did:plc:owner' },
  state: { pds: 'https://pds.languid.ai' },
})

test('the compiled prompt holds the block only when rubric-aware; stripped, it is the prompt compiled with the setting off', () => {
  const render = (on: boolean) => AgentStore.prototype.renderSystemPrompt.call(storeWith(on) as unknown as AgentStore, {}, 'thread') as string
  const on = render(true)
  const off = render(false)
  assert.match(on, /<graders version="[0-9a-f]{12}">\nWhat your principal grades/)
  assert.doesNotMatch(off, /<graders/)
  assert.equal(stripRubric(on), off, 'exactly the setting-off prompt')
  assert.equal(stripRubric(off), off)
  // Its section is named, so each reply's context records it (graders=<hash>).
  const keys = (AgentStore.prototype.systemSections.call(storeWith(true) as unknown as AgentStore, {}, 'thread') as { key: string }[]).map((s) => s.key)
  assert.ok(keys.includes('graders'))
  // A trajectory: every string, wherever it sits, loses the block and nothing else.
  const trajectory = { steps: [{ source: 'system', message: on }, { source: 'user', message: 'hi <graders> is a word here' }], extra: { prompt: [on, 'x'] } }
  assert.deepEqual(withoutRubric(trajectory), { steps: [{ source: 'system', message: off }, { source: 'user', message: 'hi <graders> is a word here' }], extra: { prompt: [off, 'x'] } })
})

test('grades say whether the rubric was shown, and pass rates split by it', () => {
  const now = Date.parse('2026-12-14T12:00:00Z')
  const grade = (shown: boolean, passed: boolean, i: number): Grade => ({ message: `m${i}`, thread: `t${i}`, results: [{ check: 'grader:a', title: 'A', passed }], passed: passed ? 1 : 0, failed: passed ? 0 : 1, judge: 'x', rubricShown: shown, createdAt: new Date(now - 3_600_000).toISOString() })
  const grades = [grade(true, true, 1), grade(true, true, 2), grade(false, false, 3)]
  assert.deepEqual(summarize(grades, now).evals[0].week, [2, 3])
  assert.deepEqual(summarize(grades, now, { shown: true }).evals[0].week, [2, 2])
  assert.deepEqual(summarize(grades, now, { shown: false }).evals[0].week, [0, 1])
})
