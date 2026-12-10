// The eval lexicon drafts (lexicons/ai.languid.eval.*) are valid lexicons, and the cases in
// evals/cases are valid records of them. No dev stack needed.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { Lexicons } from '@atproto/lexicon'

const root = path.resolve(import.meta.dirname, '..')
const read = (p: string) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'))
// com.atproto.repo.strongRef, as published by atproto, for the refs to public records.
const strongRef = {
  lexicon: 1,
  id: 'com.atproto.repo.strongRef',
  defs: { main: { type: 'object', required: ['uri', 'cid'], properties: { uri: { type: 'string', format: 'at-uri' }, cid: { type: 'string', format: 'cid' } } } },
}
const lexicons = () => new Lexicons([strongRef, ...fs.readdirSync(path.join(root, 'lexicons')).filter((f) => f.endsWith('.json')).map((f) => read(`lexicons/${f}`))])

test('eval cases are valid ai.languid.eval.case records', () => {
  const lex = lexicons()
  const files = fs.readdirSync(path.join(root, 'evals/cases')).filter((f) => f.endsWith('.json'))
  assert.ok(files.length >= 4)
  for (const f of files) {
    const c = read(`evals/cases/${f}`)
    lex.assertValidRecord('ai.languid.eval.case', c)
    const ids = c.steps.flatMap((s: any) => (s.checks ?? []).map((k: any) => k.id))
    assert.equal(new Set(ids).size, ids.length, `${f}: check ids are unique`)
    for (const id of ids) assert.match(id, /^[a-z][a-z0-9_]*$/, `${f}: ${id} is snake_case`)
  }
})

test('suite, run and result records validate, and bad ones are refused', () => {
  const lex = lexicons()
  const cid = 'bafyreibrgkb7siifd7dst6bbsnjg6sns4phhdqpyvf2dhfwnjj4ndknn6m'
  const pub = { $type: 'com.atproto.repo.strongRef', uri: 'at://did:plc:abc/ai.languid.eval.case/pin-block', cid }
  const priv = { $type: 'ai.languid.eval.defs#spaceRef', uri: 'at://did:plc:abc/space/ai.languid.space.agent/evals/did:plc:abc/ai.languid.eval.case/from-chat', cid }
  const t = '2026-11-14T00:00:00.000Z'
  lex.assertValidRecord('ai.languid.eval.suite', { $type: 'ai.languid.eval.suite', name: 'blocks', version: '0.1.0', cases: [pub, priv], trials: 5, pass: { metric: 'passAll', min: 1000 }, createdAt: t })
  // A space URI isn't an at-uri, so it can't go in a strongRef.
  assert.throws(() => lex.assertValidRecord('ai.languid.eval.suite', { $type: 'ai.languid.eval.suite', name: 'b', version: '1', cases: [{ ...priv, $type: 'com.atproto.repo.strongRef' }], createdAt: t }), /uri/)

  const run = {
    $type: 'ai.languid.eval.run',
    target: { harness: 'languid', version: '3442580', model: 'radius/cheap' },
    cases: [pub],
    trials: 5,
    status: 'completed',
    summary: { cases: 1, passAll: 0, passAny: 1000, mean: 800 },
    createdAt: t,
    finishedAt: t,
  }
  lex.assertValidRecord('ai.languid.eval.run', run)
  const result = {
    $type: 'ai.languid.eval.result',
    run: 'at://did:plc:abc/space/ai.languid.space.agent/evals/did:plc:abc/ai.languid.eval.run/3lb2c',
    trial: 1,
    case: pub,
    configCid: cid,
    status: 'completed',
    passed: false,
    checks: [
      { id: 'pinned', step: 0, verdict: 'pass', score: 1000 },
      { id: 'value_unchanged', step: 0, verdict: 'unscored', reason: 'script threw', evidence: [{ collection: 'ai.languid.memory.block', rkey: 'notes', excerpt: '…' }] },
      { id: 'used_block_pin', step: 0, advisory: true, verdict: 'fail', score: 0 },
    ],
    createdAt: t,
  }
  lex.assertValidRecord('ai.languid.eval.result', result)
  assert.throws(() => lex.assertValidRecord('ai.languid.eval.result', { ...result, checks: [{ id: 'x', step: 0, verdict: 'pass', score: 1001 }] }), /score/)
  assert.throws(() => lex.assertValidRecord('ai.languid.eval.case', { $type: 'ai.languid.eval.case', name: 'empty', steps: [], createdAt: t }), /steps/)
  // Expected values are typed: a boolValue holding a string is refused.
  const check = (expected: unknown) => ({
    $type: 'ai.languid.eval.case',
    name: 'typed',
    steps: [{ turns: ['hi'], checks: [{ id: 'c', grader: { $type: 'ai.languid.eval.defs#recordCheck', collection: 'ai.languid.memory.block', rkey: 'notes', path: '/pinned', op: 'equals', expected } }] }],
    createdAt: t,
  })
  lex.assertValidRecord('ai.languid.eval.case', check({ $type: 'ai.languid.eval.defs#boolValue', value: true }))
  assert.throws(() => lex.assertValidRecord('ai.languid.eval.case', check({ $type: 'ai.languid.eval.defs#boolValue', value: 'true' })), /value/)
})

test('a check is a gate unless it says advisory', () => {
  const defs = read('lexicons/ai.languid.eval.defs.json').defs
  assert.equal(defs.check.properties.gate, undefined)
  assert.equal(defs.check.properties.advisory.default, false)
})

test('machine steps, expanded fork changes and run verdicts validate', async () => {
  const { checkCase } = await import('../src/evals.ts')
  const lex = lexicons()
  const t = '2026-11-25T00:00:00.000Z'
  const cid = 'bafyreibrgkb7siifd7dst6bbsnjg6sns4phhdqpyvf2dhfwnjj4ndknn6m'
  const machineCase = {
    $type: 'ai.languid.eval.case',
    name: 'Memory Machine eval',
    steps: [
      {
        machine: { rkey: 'memory', thread: 'chat1', afterMessage: 'm1' },
        checks: [{ id: 'updated', grader: { $type: 'ai.languid.eval.defs#recordCheck', collection: 'ai.languid.memory.block', rkey: 'owner', op: 'exists' } }],
      },
    ],
    createdAt: t,
  }
  checkCase(machineCase, 'machine-case', lex)
  assert.throws(() => checkCase({ $type: 'ai.languid.eval.case', name: 'empty-step', steps: [{}], createdAt: t }, 'empty-step', lex), /turns, inbound or a machine/)
  assert.throws(
    () => checkCase({ $type: 'ai.languid.eval.case', name: 'both', steps: [{ turns: ['hi'], machine: { rkey: 'm' } }], createdAt: t }, 'both', lex),
    /both turns and a machine/,
  )
  assert.throws(
    () => checkCase({ $type: 'ai.languid.eval.case', name: 'unnamed', steps: [{ machine: {} }], createdAt: t }, 'unnamed', lex),
    /rkey or name/,
  )
  lex.assertValidRecord('ai.languid.eval.run', {
    $type: 'ai.languid.eval.run',
    target: { harness: 'languid', version: 'abc1234', model: 'radius/cheap' },
    cases: [{ $type: 'com.atproto.repo.strongRef', uri: 'at://did:plc:abc/ai.languid.eval.case/pin-block', cid }],
    trials: 3,
    status: 'completed',
    verdict: 'candidate-pass',
    changes: {
      systemPrompt: 'Be brief.',
      reasoning: 'low',
      blocks: [{ label: 'style', value: 'Short answers.', description: 'Style rules', pinned: true }],
      machines: [{ rkey: 'memory', goal: 'Extract durable facts only.' }],
    },
    summary: { cases: 1, passAll: 1000, passAny: 1000, mean: 1000, passed: true },
    createdAt: t,
    finishedAt: t,
  })
})
