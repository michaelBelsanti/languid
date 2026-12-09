// Every tool takes a required call_intention: a short phrase clients show as the call's label.
// It is listed first, checked before a call runs, and never reaches a tool's implementation.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CALL_INTENTION, callIntention as stated, intentionProblem, TOOL_SPECS, withoutIntention } from '../src/tools.ts'
import { callDetail, callIntention, callSummary, scriptMethods } from '../src/web.ts'

test('every tool lists call_intention first and requires it', () => {
  for (const spec of TOOL_SPECS) {
    const p = spec.parameters as { properties: Record<string, any>; required: string[] }
    assert.equal(Object.keys(p.properties)[0], CALL_INTENTION, spec.name)
    assert.equal(p.required[0], CALL_INTENTION, spec.name)
    assert.equal(p.required.filter((k) => k === CALL_INTENTION).length, 1, spec.name)
    assert.match(spec.description, /^Always give call_intention first/, spec.name)
  }
  // The tools' own arguments are still there.
  const bash = TOOL_SPECS.find((s) => s.name === 'bash')!.parameters as any
  assert.ok(bash.required.includes('command'))
  assert.ok('computer' in bash.properties)
})

test('the schema asks for three characters once trimmed, as the check does, with no minLength (strict schemas refuse it)', () => {
  const p = (TOOL_SPECS[0].parameters as any).properties[CALL_INTENTION]
  assert.equal(p.minLength, undefined)
  const re = new RegExp(p.pattern)
  const anchored = new RegExp(`^(?:${p.pattern})$`)
  for (const ok of ['List the files', 'a b', 'abc', '  ls -l  ']) assert.ok(re.test(ok) && anchored.test(ok), ok)
  for (const bad of ['', '   ', 'x', 'ab', '  ab  ', 'a\n']) assert.ok(!re.test(bad) && !anchored.test(bad), JSON.stringify(bad))
  for (const s of ['abc', 'a b', 'ab', ' x ']) assert.equal(re.test(s), intentionProblem('bash', { call_intention: s }) === undefined, s)
})

test('a call needs an intention of a few characters', () => {
  assert.equal(intentionProblem('bash', { call_intention: 'List the files', command: 'ls' }), undefined)
  for (const bad of [{}, { call_intention: '' }, { call_intention: '   ' }, { call_intention: 'x' }, { call_intention: 7 }, null, []]) {
    assert.match(intentionProblem('bash', bad) ?? '', /bash requires call_intention.*Nothing was run/, JSON.stringify(bad))
  }
  assert.equal(stated({ call_intention: '  Read the log  ' }), 'Read the log')
})

test('a script with no intention is labelled by the methods it calls', () => {
  const code = "const [p, s] = await Promise.all([tools.app_bsky_actor_getProfile({ actor }), tools.ai_languid_xrpc_call({ nsid: 'com.atproto.sync.getRepoStatus', params: { did } })])\nreturn tools.app_bsky_actor_getProfile({ actor: 'b' })"
  assert.deepEqual(scriptMethods(code), ['app.bsky.actor.getProfile', 'com.atproto.sync.getRepoStatus'])
  assert.equal(callSummary('xrpc', JSON.stringify({ code })), 'app.bsky.actor.getProfile, com.atproto.sync.getRepoStatus')
  assert.equal(callSummary('xrpc', JSON.stringify({ code: 'return ALL_TOOLS.length' })), 'return ALL_TOOLS.length')
})

test('implementations get the arguments without the intention', () => {
  assert.deepEqual(withoutIntention({ call_intention: 'List', path: '/tmp', computer: 'laptop' }), { path: '/tmp', computer: 'laptop' })
  assert.equal(withoutIntention(undefined), undefined)
})

test('labels show the intention; details still show what the call does', () => {
  const args = JSON.stringify({ call_intention: 'Check   the\nrecent commits', command: 'git log -3' })
  assert.equal(callIntention(args), 'Check the recent commits')
  assert.equal(callSummary('bash', args), 'git log -3')
  assert.equal(callDetail('bash', args), 'git log -3')
  const edit = JSON.stringify({ call_intention: 'Fix the typo', path: 'a.md', edits: [] })
  assert.equal(callDetail('edit', edit), JSON.stringify({ path: 'a.md', edits: [] }, null, 2))
  assert.equal(callSummary('job_stop', JSON.stringify({ call_intention: 'Stop it', job: 'job_1' })), '{"job":"job_1"}')
  // Calls recorded before tools had an intention, or with a blank one, have no label.
  assert.equal(callIntention(JSON.stringify({ command: 'ls' })), undefined)
  assert.equal(callIntention(JSON.stringify({ call_intention: '  ' })), undefined)
  assert.equal(callIntention('not json'), undefined)
  // A long one is cut.
  const long = callIntention(JSON.stringify({ call_intention: 'a'.repeat(500) }))!
  assert.equal(long.length, 160)
  assert.ok(long.endsWith('…'))
})
