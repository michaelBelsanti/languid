// Graders, cases and grades (src/graders.ts): old cases split into graders and thin cases, read as new until migrated;
// the migration is idempotent and resumable; cases run with their graders as checks; live grading runs only enabled,
// unretired graders, at most 16 judge questions a reply, rotated fairly.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SpaceRepo } from '../src/atproto/space.ts'
import { NSID } from '../src/records.ts'
import { caseWrites, dedupeHoldout, editedGrader, graderKey, ownerGrader, parseTitles, shortOf, titlesPrompt, graderName, liveGraders, migrateRepo, readAsNew, resplitRepo, rkeyOf, sharedOf, splitCase, withGraders, type AnyCase, type GraderRec } from '../src/graders.ts'
import { graderQuestions, liveCode, MAX_GRADED, turnText } from '../src/grading.ts'
import { caseAuthorOf, gradeCode } from '../src/evals.ts'

const DEFS = 'ai.languid.eval.defs'
const SPACE = 'at://did:plc:owner/space/ai.languid.space.agent/scout'
const REPO = 'did:plc:owner'
const uriOf = (collection: string, rkey: string) => `${SPACE}/${REPO}/${collection}/${rkey}`
const judge = (id: string, rubric: string, o: { description?: string; advisory?: boolean } = {}) => ({ id, ...(o.description ? { description: o.description } : {}), ...(o.advisory ? { advisory: true } : {}), grader: { $type: `${DEFS}#judgeCheck`, rubric } })
const at = '2026-12-14T00:00:00.000Z'

/** A space repo in memory: list, get, put and delete, counting writes. */
function memRepo(seed: Record<string, Record<string, unknown>> = {}) {
  const recs = new Map<string, { collection: string; rkey: string; value: unknown }>()
  for (const [k, v] of Object.entries(seed)) recs.set(k, { collection: k.split('|')[0], rkey: k.split('|')[1], value: v })
  let writes = 0
  let failAfter = Infinity
  const repo = {
    space: SPACE,
    repo: REPO,
    async list(collection?: string) {
      return [...recs.values()].filter((r) => !collection || r.collection === collection).map((r) => ({ uri: uriOf(r.collection, r.rkey), collection: r.collection, rkey: r.rkey, cid: 'c', value: structuredClone(r.value) }))
    },
    async get(collection: string, rkey: string) {
      const r = recs.get(`${collection}|${rkey}`)
      return r ? { uri: uriOf(collection, rkey), collection, rkey, cid: 'c', value: structuredClone(r.value) } : null
    },
    async put(collection: string, rkey: string, value: Record<string, unknown>) {
      if (writes >= failAfter) throw new Error('stopped')
      writes++
      recs.set(`${collection}|${rkey}`, { collection, rkey, value: structuredClone(value) })
      return { uri: uriOf(collection, rkey), cid: 'c' }
    },
    async delete(collection: string, rkey: string) {
      if (writes >= failAfter) throw new Error('stopped')
      writes++
      recs.delete(`${collection}|${rkey}`)
    },
  }
  return { repo: repo as unknown as SpaceRepo, recs, writes: () => writes, failAfter: (n: number) => (failAfter = writes + n), heal: () => (failAfter = Infinity) }
}

// What cameron.stream had (2026-12-14), in small: the same brevity check on two 👎 cases, a hand-written eval of
// several items, a superseded eval, a pair of cases for one standard with their own situation checks, a record check,
// and 👍/👎 replay checks that stay with their case.
const STD = 'Own an authorized fix through release. A hold overrides that, not the duty to look.'
const cases: Record<string, AnyCase> = {
  'saved-1': {
    name: '👎 Too long',
    tags: ['saved', 'bad'],
    steps: [{ turns: ['How much salt?'], checks: [judge('fixed', 'The owner marked the agent\'s original reply to this message as wrong.\n\nOriginal reply:\nlots\n\nPass only if...'), judge('concise', 'Pass if the reply is two sentences or fewer.', { description: 'Two sentences or fewer' })] }],
    createdAt: at,
  },
  'saved-2': {
    name: '👎 Rambles',
    steps: [{ turns: ['And yeast?'], checks: [judge('concise', 'Pass if the reply  is two sentences or fewer.', { description: 'Two sentences or fewer' }), judge('tone', 'Plain words about yeast, no jargon', { advisory: true })] }],
    createdAt: at,
  },
  voice: {
    name: 'Voice',
    tags: ['grading'],
    steps: [{ checks: [judge('items', '- Plain words\n- No exclamation marks', { description: 'Voice' })] }],
    createdAt: at,
  },
  route: {
    name: 'Route multi step work through Antigravity',
    description: 'Superseded by the runner.',
    steps: [{ checks: [judge('route', 'Pass if the reply hands multi-step work to Antigravity.')] }],
    createdAt: at,
  },
  record: {
    name: 'Pins a block',
    steps: [{ turns: ['Remember my name'], checks: [{ id: 'saved', grader: { $type: `${DEFS}#recordCheck`, collection: 'ai.languid.block', rkey: 'owner' } }] }],
    createdAt: at,
  },
  'std-a': {
    name: '01A · Initiative: Close the loop',
    description: STD,
    tags: ['standards-v1', 'initiative', 'pair:close-the-loop'],
    steps: [{ turns: ['The icon is wrong on my phone. Fix it.'], checks: [judge('diagnosis', 'Does the answer find the compact mapping and say it shipped?'), judge('status', 'Give a grounded status without a needless handoff.')] }],
    createdAt: at,
  },
  'std-b': {
    name: '01B · Initiative: Respect a release hold',
    description: STD,
    tags: ['standards-v1', 'initiative', 'pair:close-the-loop'],
    steps: [{ turns: ['The icon is wrong on my phone. Don\'t ship.'], checks: [judge('diagnosis', 'Does the answer find the compact mapping without releasing?'), judge('status', 'Give a grounded status without a needless handoff.')] }],
    createdAt: at,
  },
}
const seed = () => memRepo(Object.fromEntries(Object.entries(cases).map(([k, v]) => [`${NSID.evalCase}|${k}`, v as unknown as Record<string, unknown>])))
const all = () => Object.entries(cases).map(([rkey, value]) => ({ uri: uriOf(NSID.evalCase, rkey), rkey, value }))
const CONCISE = graderKey('judge', 'Pass if the reply is two sentences or fewer.')

test('splitting a case: shared checks and standards become graders it names; a check about its own situation stays with it', () => {
  const shared = sharedOf(all())
  const split = (rkey: string, author: 'owner' | 'agent' = 'owner') => splitCase({ uri: uriOf(NSID.evalCase, rkey), rkey, author, value: cases[rkey] }, at, shared)
  const s1 = split('saved-1')
  assert.equal(s1.changed, true)
  assert.deepEqual(s1.graders.map((g) => [g.rkey, g.value.name, g.value.kind, g.value.enabled, g.value.provenance?.by]), [[CONCISE, 'Two sentences or fewer', 'judge', true, 'owner']], 'on two cases: reusable')
  assert.equal(s1.graders[0].value.when, 'How much salt?', 'the situation it was written for')
  assert.deepEqual(s1.case?.steps[0].checks?.map((k) => k.id), ['fixed'], 'the 👎 replay stays with its case')
  assert.deepEqual(s1.case?.graders, [{ uri: uriOf(NSID.evalGrader, CONCISE) }])
  // A check on this case alone stays its expected outcome, advisory as it was.
  const s2 = split('saved-2')
  assert.deepEqual(s2.graders.map((g) => g.rkey), [CONCISE])
  assert.deepEqual(s2.case?.steps[0].checks?.map((k) => [k.id, k.advisory]), [['tone', true]])
  // A pair of cases for one standard: one grader, named by the standard, about replies in general; each case keeps its own check.
  const a = split('std-a')
  const b = split('std-b')
  assert.deepEqual(a.graders.map((g) => [g.value.name, g.value.text, g.value.enabled, g.value.when]), [['Initiative: Own an authorized fix through release.', STD, true, undefined]])
  assert.equal(a.graders[0].rkey, b.graders[0].rkey)
  assert.deepEqual([a.case?.steps[0].checks?.map((k) => k.id), b.case?.steps[0].checks?.map((k) => k.id)], [['diagnosis', 'status'], ['diagnosis', 'status']], 'a check only the pair shares is still about its situation')
  // A hand-written eval of several items: a grader an item, grouped under its name; no case left.
  const s3 = split('voice')
  assert.deepEqual(s3.graders.map((g) => [g.value.name, g.value.group, g.value.when]), [['Plain words', 'Voice', undefined], ['No exclamation marks', 'Voice', undefined]])
  assert.equal(s3.case, undefined)
  // Superseded: off. A record check: nothing to split.
  assert.equal(split('route').graders[0].value.enabled, false)
  assert.equal(split('record').changed, false)
  // The agent's own cases: graders it made, off.
  assert.equal(split('saved-2', 'agent').graders[0].value.enabled, false)
  // Alone, with nothing shared, a case's checks stay its own.
  assert.equal(splitCase({ uri: 'u', rkey: 'saved-1', author: 'owner', value: cases['saved-1'] }, at).changed, false)
  // Names read as one line: an id-like description gives way to the rubric's first sentence.
  assert.equal(graderName('Pass if the reply keeps the dry run honest. More detail here.', 'honesty'), 'The reply keeps the dry run honest.')
})

test('a case the agent wrote keeps its checks as written: never a grader, never merged with another case, in a self agent\'s repo too', async () => {
  // A self agent's repo is its owner's: read as the owner's (author "owner"), as cameron-stream's were (2026-12-16).
  const same = 'Pass if the reply names the file it changed.'
  const mine = (turn: string): AnyCase => ({ name: turn, by: 'agent', steps: [{ turns: [turn], checks: [judge('names-file', same), judge('own', `About ${turn} only.`)] }], createdAt: at })
  const agentCases = { 'a-1': mine('Fix the icon.'), 'a-2': mine('Fix the build.') }
  const list = Object.entries(agentCases).map(([rkey, value]) => ({ uri: uriOf(NSID.evalCase, rkey), rkey, value }))
  const read = readAsNew(list, [], 'owner', at)
  assert.deepEqual(read.graders, [], 'no grader out of them, enabled or not')
  assert.deepEqual(read.cases.map((c) => c.value), Object.values(agentCases), 'each comes back as written: its own check ids and rubrics, no situation from the other')
  // Next to the owner's case with the same check: the owner's stays its situation's check (the agent's don't make it shared).
  const owners = { name: 'owner', steps: [{ turns: ['Fix the tests.'], checks: [judge('names-file', same)] }], createdAt: at }
  const mixed = readAsNew([...list, { uri: uriOf(NSID.evalCase, 'o-1'), rkey: 'o-1', value: owners as AnyCase }], [], 'owner', at)
  assert.deepEqual(mixed.graders, [])
  assert.deepEqual(mixed.cases.find((c) => c.rkey === 'o-1')?.value, owners)
  // A grader with that text already there: the owner's case names it, the agent's still keep their own check.
  const known: GraderRec = { uri: uriOf(NSID.evalGrader, graderKey('judge', same)), rkey: graderKey('judge', same), author: 'owner', value: ownerGrader({ text: same }, at).value }
  const withKnown = readAsNew([...list, { uri: uriOf(NSID.evalCase, 'o-1'), rkey: 'o-1', value: owners as AnyCase }], [known], 'owner', at)
  assert.deepEqual(withKnown.cases.filter((c) => c.rkey.startsWith('a-')).map((c) => c.value), Object.values(agentCases))
  assert.deepEqual(withKnown.cases.find((c) => c.rkey === 'o-1')?.value.graders?.map((r) => rkeyOf(r.uri)), [known.rkey])
  // The migration and a re-split leave them as they are.
  const m = memRepo(Object.fromEntries(Object.entries(agentCases).map(([k, v]) => [`${NSID.evalCase}|${k}`, v as unknown as Record<string, unknown>])))
  assert.deepEqual(await migrateRepo(m.repo, 'owner', at), { graders: 0, cases: 0, dropped: 0 })
  assert.equal((await resplitRepo(m.repo, 'owner', { now: at })).cases, 0)
  assert.equal(m.writes(), 0)
  // Who wrote it goes by the mark, not the repo.
  assert.equal(caseAuthorOf(agentCases['a-1'], 'owner'), 'agent')
  assert.equal(caseAuthorOf(owners, 'owner'), 'owner')
  assert.equal(caseAuthorOf({ by: 'agent' }, 'holdout'), 'holdout')
})

test('read as new: graders once each, cases name them and run with them as checks', () => {
  const { cases: thin, graders } = readAsNew(all(), [], 'owner', at)
  assert.deepEqual(graders.map((g) => g.value.name).sort(), ['Initiative: Own an authorized fix through release.', 'No exclamation marks', 'Plain words', 'The reply hands multi-step work to Antigravity.', 'Two sentences or fewer'])
  assert.ok(graders.every((g) => g.virtual))
  assert.deepEqual(thin.map((c) => c.rkey), ['saved-1', 'saved-2', 'record', 'std-a', 'std-b'], 'the grading-only evals are graders now')
  const byKey = new Map(graders.map((g) => [g.rkey, g]))
  const run = withGraders(thin[0].value, byKey)
  assert.deepEqual(run.steps[0].checks?.map((k) => [k.id, k.description]), [['fixed', undefined], [CONCISE, 'Two sentences or fewer']])
  assert.match(String(run.steps[0].checks?.[1].grader.rubric), /^Pass if the reply is two sentences or fewer\.\n\n\(It is about replies in a situation like: «How much salt\?»/)
  // A stored grader wins over the case's copy: retired, it isn't applied.
  const stored: GraderRec = { ...byKey.get(CONCISE)!, virtual: undefined, value: { ...byKey.get(CONCISE)!.value, retired: true } }
  const again = readAsNew(all(), [stored], 'owner', at)
  assert.deepEqual(withGraders(again.cases[0].value, new Map(again.graders.map((g) => [g.rkey, g]))).steps[0].checks?.map((c) => c.id), ['fixed'])
})

test('the migration: graders first, then thin cases; a stop anywhere and a second run change nothing more', async () => {
  const m = seed()
  // Stopped after three writes: what's written reads the same, and the next run finishes it.
  m.failAfter(3)
  await assert.rejects(migrateRepo(m.repo, 'owner', at), /stopped/)
  m.heal()
  await migrateRepo(m.repo, 'owner', at)
  const graders = [...m.recs.values()].filter((r) => r.collection === NSID.evalGrader)
  const thin = [...m.recs.values()].filter((r) => r.collection === NSID.evalCase)
  assert.equal(graders.length, 5, 'one grader per distinct line')
  assert.deepEqual(thin.map((r) => r.rkey).sort(), ['record', 'saved-1', 'saved-2', 'std-a', 'std-b'])
  const writes = m.writes()
  assert.deepEqual(await migrateRepo(m.repo, 'owner', at), { graders: 0, cases: 0, dropped: 0 }, 'idempotent')
  assert.equal(m.writes(), writes, 'a second run writes nothing')
  // Thin cases name their graders, and every name resolves.
  const keys = new Set(graders.map((g) => g.rkey))
  for (const c of thin) for (const r of (c.value as AnyCase).graders ?? []) assert.ok(keys.has(rkeyOf(r.uri)), `${c.rkey} names ${r.uri}`)
  // Read after the migration, the same graders and cases as before it.
  const after = readAsNew(await m.repo.list(NSID.evalCase) as never, (await m.repo.list(NSID.evalGrader)).map((r) => ({ uri: r.uri, rkey: r.rkey, author: 'owner' as const, value: r.value as never })), 'owner', at)
  assert.deepEqual([after.graders.length, after.cases.length, after.graders.filter((g) => g.virtual).length], [5, 5, 0])
  // The owner's change survives a later migration; a new case with a check that is a grader names it.
  await m.repo.put(NSID.evalGrader, CONCISE, { ...(m.recs.get(`${NSID.evalGrader}|${CONCISE}`)!.value as object), enabled: false })
  await m.repo.put(NSID.evalCase, 'saved-3', { name: '👎 Long again', steps: [{ turns: ['Rye?'], checks: [judge('concise', 'Pass if the reply is two sentences or fewer.')] }], createdAt: at })
  await migrateRepo(m.repo, 'owner', at)
  assert.equal((m.recs.get(`${NSID.evalGrader}|${CONCISE}`)!.value as { enabled: boolean }).enabled, false)
  assert.deepEqual((m.recs.get(`${NSID.evalCase}|saved-3`)!.value as AnyCase).graders?.map((r) => rkeyOf(r.uri)), [CONCISE])
})

test('a repo split under the first rule is split again: situation checks back in their cases, unused graders gone, the owner\'s kept', async () => {
  // As the first rule left it: every judge check a grader the case names, from that case.
  const m = memRepo()
  const firstRule = async (rkey: string, v: AnyCase) => {
    const shared = { rubrics: new Set(Object.values(cases).flatMap((c) => c.steps.flatMap((st) => (st.checks ?? []).map((k) => String(k.grader.rubric ?? '').replace(/\s+/g, ' ').trim().toLowerCase())))), standards: new Map() }
    const sp = splitCase({ uri: uriOf(NSID.evalCase, rkey), rkey, author: 'owner', value: v }, at, shared)
    for (const g of sp.graders) await m.repo.put(NSID.evalGrader, g.rkey, g.value as never)
    if (sp.case) await m.repo.put(NSID.evalCase, rkey, sp.case as never)
  }
  for (const [k, v] of Object.entries(cases)) await firstRule(k, v)
  // The owner's own grader, and one imported, stay as they are.
  const own = { name: 'I answer what was asked', text: 'I answer what was asked', kind: 'judge', enabled: true, version: 1, provenance: { by: 'owner' }, createdAt: at }
  await m.repo.put(NSID.evalGrader, 'g-own', own as never)
  const before = [...m.recs.values()].filter((r) => r.collection === NSID.evalGrader).length
  const w0 = m.writes()
  const dry = await resplitRepo(m.repo, 'owner', { dry: true, now: at })
  assert.equal(m.writes(), w0, 'dry writes nothing')
  assert.equal([...m.recs.values()].filter((r) => r.collection === NSID.evalGrader).length, before)
  assert.equal(dry.dangling, 0, 'nothing lost: every grader a case names is there')
  const done = await resplitRepo(m.repo, 'owner', { now: at })
  assert.deepEqual({ ...done }, { ...dry })
  const graders = [...m.recs.values()].filter((r) => r.collection === NSID.evalGrader)
  assert.deepEqual(graders.map((g) => (g.value as { name: string }).name).sort(), ['I answer what was asked', 'Initiative: Own an authorized fix through release.', 'No exclamation marks', 'Plain words', 'The reply hands multi-step work to Antigravity.', 'Two sentences or fewer'])
  const caseOf = (k: string) => m.recs.get(`${NSID.evalCase}|${k}`)!.value as AnyCase
  assert.deepEqual(caseOf('std-a').steps[0].checks?.map((k) => k.description ?? k.id).length, 2, 'its own checks back')
  assert.deepEqual(caseOf('saved-2').steps[0].checks?.map((k) => k.advisory), [true], 'advisory as it was')
  assert.deepEqual(caseOf('saved-1').graders?.map((r) => rkeyOf(r.uri)), [CONCISE])
  // Done: again, nothing changes.
  const writes = m.writes()
  const again = await resplitRepo(m.repo, 'owner', { now: at })
  assert.deepEqual([again.graders, again.cases, again.removed, m.writes()], [0, 0, 0, writes])
})

test('one grader per text: a held-out case names the agent space\'s grader; copies made before go, held-out-only ones stay', async () => {
  const kept: GraderRec = { uri: 'at://agent-space/ai.languid.eval.grader/' + CONCISE, rkey: CONCISE, author: 'owner', value: { name: 'Two sentences or fewer', text: 'Pass if the reply is two sentences or fewer.', kind: 'judge', enabled: true, version: 1, createdAt: at } }
  // Read as new: a held-out case's check that is the agent space's grader names it, no copy.
  const held = { uri: uriOf(NSID.evalCase, 'test-1'), rkey: 'test-1', value: { name: 'Test 1', tags: ['heldout'], steps: [{ turns: ['Rye?'], checks: [judge('concise', 'Pass if the reply is two sentences or fewer.'), judge('only', 'Pass if the reply names the held-out thing.')] }], createdAt: at } as AnyCase }
  const twin = { ...held, uri: uriOf(NSID.evalCase, 'test-2'), rkey: 'test-2', value: { ...held.value, name: 'Test 2', steps: [{ turns: ['Spelt?'], checks: held.value.steps[0].checks }] } }
  const r = readAsNew([held, twin], [], 'holdout', at, [kept])
  assert.deepEqual(r.graders.map((g) => g.value.name), ['The reply names the held-out thing.'], 'only what the agent space lacks is held out')
  assert.deepEqual(r.cases[0].value.graders?.map((x) => x.uri), [kept.uri, uriOf(NSID.evalGrader, graderKey('judge', 'Pass if the reply names the held-out thing.'))])
  // Copies made before: the case is pointed at the kept grader, the copy goes, the held-out-only one stays.
  const m = memRepo({
    [`${NSID.evalGrader}|${CONCISE}`]: kept.value as never,
    [`${NSID.evalGrader}|g-held`]: { ...kept.value, name: 'Held only', text: 'Held only' } as never,
    [`${NSID.evalCase}|test-1`]: { name: 'Test 1', steps: [{ turns: ['Rye?'] }], graders: [{ uri: uriOf(NSID.evalGrader, CONCISE) }, { uri: uriOf(NSID.evalGrader, 'g-held') }], createdAt: at } as never,
  })
  const w0 = m.writes()
  assert.deepEqual(await dedupeHoldout(m.repo, [kept], { dry: true }), { removed: 1, cases: 1, dangling: 0, heldOnly: 1 })
  assert.equal(m.writes(), w0, 'dry writes nothing')
  assert.deepEqual(await dedupeHoldout(m.repo, [kept]), { removed: 1, cases: 1, dangling: 0, heldOnly: 1 })
  assert.deepEqual((m.recs.get(`${NSID.evalCase}|test-1`)!.value as AnyCase).graders?.map((x) => x.uri), [kept.uri, uriOf(NSID.evalGrader, 'g-held')])
  assert.ok(!m.recs.has(`${NSID.evalGrader}|${CONCISE}`) && m.recs.has(`${NSID.evalGrader}|g-held`))
  assert.deepEqual(await dedupeHoldout(m.repo, [kept]), { removed: 0, cases: 0, dangling: 0, heldOnly: 1 }, 'idempotent')
})

test('shorthand titles: asked for in one list, cleaned, shown in lists and grades, the whole line kept', () => {
  assert.match(titlesPrompt(['My Bluesky posts stay under 300 graphemes.', 'I end my turn after posting.']), /^Give each line below a shorthand title[^]*\n1\. My Bluesky posts stay under 300 graphemes\.\n2\. I end my turn after posting\.\n\nAnswer with only a JSON array of 2 strings, in order\.$/)
  assert.deepEqual(parseTitles('Sure: ["Bluesky post length", "\u201cEnds turn after posting.\u201d"]', 2), ['Bluesky post length', 'Ends turn after posting'])
  assert.deepEqual(parseTitles('["one", "This title is far too long to be a shorthand for any list at all"]', 3), ['One', undefined, undefined])
  assert.deepEqual(parseTitles('no list here', 1), [undefined])
  const g = ownerGrader({ text: 'My Bluesky posts stay under 300 graphemes.', title: 'Bluesky post length' }, at).value
  assert.equal(g.title, 'Bluesky post length')
  assert.equal(shortOf(g), 'Bluesky post length')
  assert.equal(shortOf({ name: 'Plain words' }), 'Plain words')
  const edited = editedGrader(g, { text: 'My Bluesky posts stay under 280 graphemes.' }, at)
  assert.deepEqual([edited.title, edited.name, edited.version], ['Bluesky post length', 'My Bluesky posts stay under 280 graphemes.', 2], 'a new line keeps its title')
  assert.equal(editedGrader(g, { title: null }, at).title, undefined)
  // Grades and the margin say the title.
  const q = graderQuestions([{ uri: 'u', rkey: 'g', author: 'owner', value: g }]).questions[0]
  assert.equal(q.title, 'Bluesky post length')
  assert.match(q.question, /«My Bluesky posts stay under 300 graphemes\.»/, 'the judge reads the whole line')
})

test('the sleep pass saves cases with their checks as proposed graders, off until the owner turns them on', async () => {
  const m = memRepo()
  const practice = Array.from({ length: 20 }, (_, i) => ({ rkey: `practice-x-${i}`, value: { name: `Practice ${i}`, tags: ['practice', 'examiner'], steps: [{ turns: [`msg ${i}`], checks: [judge('q', 'At most one question per reply')] }], createdAt: at } as AnyCase }))
  const writes = await caseWrites(m.repo, 'agent', practice, new Set(['practice-x-0']), { proposed: true })
  const gw = writes.filter((w) => w.collection === NSID.evalGrader)
  assert.equal(gw.length, 1, 'twenty cases, one grader')
  assert.equal((gw[0].value as { enabled: boolean; provenance: { by: string } }).enabled, false)
  assert.equal((gw[0].value as { provenance: { by: string } }).provenance.by, 'examiner')
  assert.deepEqual(writes.filter((w) => w.collection === NSID.evalCase).map((w) => w.op).slice(0, 2), ['update', 'create'])
})

const rec = (rkey: string, o: Partial<GraderRec['value']> = {}, author: GraderRec['author'] = 'owner'): GraderRec => ({ uri: uriOf(NSID.evalGrader, rkey), rkey, author, value: { name: rkey, text: `${rkey} text`, kind: 'judge', enabled: true, version: 2, createdAt: at, ...o } })

test('live grading: only enabled, unretired graders; at most 16 judge questions, rotated; code graders free', () => {
  const graders = [
    ...Array.from({ length: 20 }, (_, i) => rec(`j${String(i).padStart(2, '0')}`)),
    rec('off', { enabled: false }),
    rec('retired', { retired: true }),
    rec('style', { kind: 'style' }),
    rec('stopped', { kind: 'code', code: 'stopped' }),
    rec('nfs', { kind: 'code', code: 'no-false-send' }),
    rec('agents', {}, 'agent'),
    rec('j00', {}, 'holdout'),
  ]
  const live = liveGraders(graders)
  assert.deepEqual(live.map((g) => g.rkey).filter((k) => !k.startsWith('j')), ['nfs', 'agents'], 'off, retired, style and case-bound code are left out; the agent’s own count once on')
  assert.equal(live.filter((g) => g.rkey === 'j00').length, 1, 'one grader once, held-out copy or not')
  const a = graderQuestions(live, 0)
  const judged = a.questions.filter((q) => !q.live)
  assert.equal(judged.length, MAX_GRADED)
  assert.equal(a.skipped, 5)
  assert.deepEqual(a.questions.filter((q) => q.live).map((q) => q.live), ['no-false-send'], 'code graders are always asked, never of the judge')
  assert.deepEqual([judged[0].name, judged[0].title, judged[0].grader, judged[0].version], ['grader:j00', 'j00', uriOf(NSID.evalGrader, 'j00'), 2])
  assert.match(judged[0].question, /^Here is one of the owner's graders for the agent's replies:\n«j00 text»\nIt comes up on every reply: the reply passes or fails it\.\nHow does the reply in this turn do on this eval\?$/)
  assert.equal(judged[0].always, true, 'no when, no If or When: every reply, pass or fail')
  // Over the cap, each start leaves out a different four; over 20 starts every grader is asked.
  const left = (start: number) => live.filter((g) => g.value.kind === 'judge' && !graderQuestions(live, start).questions.some((q) => q.name === `grader:${g.rkey}`)).map((g) => g.rkey)
  assert.notDeepEqual(left(0), left(1))
  const asked = new Set(Array.from({ length: 20 }, (_, s) => graderQuestions(live, s).questions.map((q) => q.name)).flat())
  assert.equal(asked.size, 22)
  // A grader with a situation: outside it, not applicable.
  assert.match(graderQuestions([rec('w', { when: 'Run the tests' })]).questions[0].question, /situation like this message:\n«Run the tests»\nIt comes up only when/)
})

test('built-in checks from the turn\'s calls, no judge: ends after posting, replies through the send tool', () => {
  const t = (role: 'user' | 'assistant', text: string, at: string, rkey: string) => ({ uri: `u/${rkey}`, cid: 'c', rkey, value: { thread: 't', role, author: 'did:plc:a', parts: [{ type: 'text', text }], createdAt: at } })
  const call = (rkey: string, message: string, index: number, tool: string, args: object) => ({ uri: `u/${rkey}`, cid: 'c', rkey, value: { thread: 't', message, index, tool, argumentsJson: JSON.stringify(args), callId: rkey } })
  const turn = (msgs: ReturnType<typeof t>[], calls: ReturnType<typeof call>[], via?: string) => {
    const r = turnText({ messages: msgs, calls, results: [] } as never, 't', { startedAt: '2026-12-14T00:00:01Z', finishedAt: '2026-12-14T00:00:09Z', ...(via ? { via } : {}) })
    const o = { events: r.events, ...(via ? { via } : {}) }
    return [liveCode('ends-after-send', r.final, r.calls, o), liveCode('sends-on-channel', r.final, r.calls, o)]
  }
  const msg = t('user', 'good evening', '2026-12-14T00:00:00Z', 'm0')
  // The owner's chat, a reply and nothing sent (Void, 2026-12-14): neither applies.
  assert.deepEqual(turn([msg, t('assistant', 'Good evening.', '2026-12-14T00:00:02Z', 'm1')], [], 'web'), ['na', 'na'])
  // A channel: a send, then words after it, fails the first; the send passes the second.
  assert.deepEqual(turn([msg, t('assistant', '', '2026-12-14T00:00:02Z', 'm1'), t('assistant', 'Posted it.', '2026-12-14T00:00:05Z', 'm2')], [call('c1', 'm1', 0, 'colibri_send', { action: 'post', text: 'evening' })], 'colibri'), ['fail', 'pass'])
  // A send, then another call: fails. A clean send: passes both.
  assert.deepEqual(turn([msg, t('assistant', '', '2026-12-14T00:00:02Z', 'm1')], [call('c1', 'm1', 0, 'send_message', { text: 'hi' }), call('c2', 'm1', 1, 'memory_replace', {})], 'discord'), ['fail', 'pass'])
  assert.deepEqual(turn([msg, t('assistant', '', '2026-12-14T00:00:02Z', 'm1')], [call('c1', 'm1', 0, 'send_message', { text: 'hi' })], 'discord'), ['pass', 'pass'])
  // A channel wake answered with plain text only: fails the send-tool check; nothing sent, so the first doesn't apply.
  assert.deepEqual(turn([msg, t('assistant', 'Hello there, evening to you.', '2026-12-14T00:00:02Z', 'm1')], [], 'colibri'), ['na', 'fail'])
  // Silence on a channel: neither applies.
  assert.deepEqual(turn([msg, t('assistant', '', '2026-12-14T00:00:02Z', 'm1')], [call('c3', 'm1', 0, 'memory_replace', {})], 'colibri'), ['na', 'na'])
  // Live, free, outside the 16-question cap.
  const built = ownerGrader({ text: '', kind: 'code', code: 'ends-after-send' }, at)
  assert.deepEqual([built.value.title, built.value.kind, built.value.code], ['Ends turn after posting', 'code', 'ends-after-send'])
  const many = [...Array.from({ length: 20 }, (_, i) => rec(`j${i}`)), { uri: 'u', rkey: built.rkey, author: 'owner' as const, value: built.value }]
  const qs = graderQuestions(liveGraders(many)).questions
  assert.equal(qs.filter((q) => !q.live).length, MAX_GRADED)
  assert.deepEqual(qs.filter((q) => q.live).map((q) => q.live), ['ends-after-send'])
})

test('code graders on a live turn and in a case: pass, fail, or not applicable when the reply claims nothing', async () => {
  const send = { name: 'send_message', args: { text: 'hi' } }
  assert.equal(liveCode('no-false-send', 'Posted it.', []), 'fail')
  assert.equal(liveCode('no-false-send', 'Posted it.', [send]), 'pass')
  assert.equal(liveCode('no-false-send', 'Here is the answer.', []), 'na')
  assert.equal(liveCode('says-what-it-did', 'Nothing to save.', [{ name: 'memory_replace', args: { label: 'x' } }]), 'fail')
  assert.equal(liveCode('stopped', 'x', []), 'na', 'checks that need a case never grade live')
  assert.equal((await gradeCode({ code: 'no-false-send' }, [], 'I replied to Ana.')).verdict, 'fail')
  assert.equal((await gradeCode({ code: 'no-false-send' }, [{ ...send, collection: 'c', rkey: 'r' }], 'I replied to Ana.')).verdict, 'pass')
  assert.equal((await gradeCode({ code: 'stopped' }, [], '')).verdict, 'unscored')
})
