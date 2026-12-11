// The community suite for training (src/community-suite.ts): the held-out split only ever gates, the train split only
// ever trains, the cases run at valid public refs, and the published suite record is valid.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { caseCid, communityCases, communityExamples, communityOn, communityPairs, suiteRecord } from '../src/community-suite.ts'
import { splitOf } from '../src/eval-split.ts'
import { lexicons } from '../src/evals.ts'
import { NSID } from '../src/records.ts'

test('the train split trains and the held-out split gates, never the other way', () => {
  const held = new Set(communityCases('holdout').map((c) => c.rkey))
  const train = communityCases('train')
  assert.ok(held.size > 0 && train.length > 0)
  assert.ok(train.every((c) => !held.has(c.rkey) && c.author === 'community'))
  const examples = communityExamples('You are an agent.')
  const pairs = communityPairs('You are an agent.')
  assert.ok(examples.length > 50 && pairs.length > 50, `${examples.length} examples, ${pairs.length} pairs`)
  for (const e of examples) assert.equal(splitOf(e.thread.replace(/^community:/, '')), 'train', e.thread)
  for (const p of pairs) assert.equal(splitOf(p.case), 'train', p.case)
})

test('community examples are well-formed chat: every call has its result and a tool definition, no call_intention asked', () => {
  for (const e of communityExamples('sys')) {
    assert.equal(e.messages[0]!.role, 'system')
    const names = new Set(e.tools.map((t) => t.function.name))
    for (const [i, m] of e.messages.entries()) {
      for (const call of m.tool_calls ?? []) {
        assert.ok(names.has(call.function.name), `${e.thread}: no definition for ${call.function.name}`)
        assert.equal(e.messages[i + 1]?.tool_call_id, call.id, `${e.thread}: ${call.function.name} has no result after it`)
      }
    }
    assert.equal(e.messages.at(-1)!.role, 'assistant')
    for (const t of e.tools) assert.ok(!JSON.stringify(t.function.parameters).includes('call_intention'), t.function.name)
  }
})

test('the gate is the community held-out split only when the agent trains on it', () => {
  assert.equal(communityOn(undefined), false)
  assert.equal(communityOn({ evals: {} }), false)
  assert.equal(communityOn({ evals: { community: true } }), true)
})

test('cases run at valid public refs, and the suite record is valid with the held-out split apart', () => {
  const lex = lexicons()
  const [c] = communityCases('all', 'did:plc:example')
  assert.match(caseCid({ a: 1 }), /^bafkrei[a-z2-7]{52}$/)
  assert.equal(c!.uri, `at://did:plc:example/${NSID.evalCase}/${c!.rkey}`)
  const cids = new Map(communityCases('all').map((k) => [k.rkey, caseCid(k.value)]))
  const suite = suiteRecord('did:plc:example', cids)
  lex.assertValidRecord(NSID.evalSuite, suite)
  assert.equal(suite.cases.length + suite.holdout.length, cids.size)
  assert.ok(suite.holdout.every((r) => splitOf(r.uri.split('/').pop()!) === 'holdout'))
  assert.equal(suiteRecord('did:plc:example', cids).version, suite.version, 'the version depends only on the cases')
})
