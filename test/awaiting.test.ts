// Threads waiting on the owner (wait_for_owner): what counts as waiting, what clears it, and where it shows.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Message } from '../src/records.ts'
import { awaitingOwner, validateTrigger } from '../src/machines.ts'
import { HELPER_EXCLUDED, specByName } from '../src/tools.ts'
import { type AgentState, agentNest, agentState, appNav } from '../src/web.ts'

const OWNER = 'did:plc:owner'
const msg = (thread: string, role: 'user' | 'assistant', createdAt: string, author = role === 'user' ? OWNER : 'did:plc:agent') => ({ value: { thread, role, author, parts: [], createdAt } as Message })

test('a thread waits on its owner until they write in it after the mark', () => {
  const thread = { rkey: 't1', value: { title: '', createdAt: '2026-11-26T00:00:00.000Z', awaiting: { since: '2026-11-26T10:00:00.000Z', need: 'pick a date' } } }
  const before = [msg('t1', 'user', '2026-11-26T09:59:00.000Z'), msg('t1', 'assistant', '2026-11-26T10:00:01.000Z')]
  assert.equal(awaitingOwner(thread, before, OWNER), 'pick a date')
  // Someone else writing, or the owner in another thread, doesn't answer it.
  assert.equal(awaitingOwner(thread, [...before, msg('t1', 'user', '2026-11-26T10:05:00.000Z', 'did:plc:stranger'), msg('t2', 'user', '2026-11-26T10:05:00.000Z')], OWNER), 'pick a date')
  assert.equal(awaitingOwner(thread, [...before, msg('t1', 'user', '2026-11-26T10:05:00.000Z')], OWNER), undefined)
  assert.equal(awaitingOwner({ rkey: 't1', value: { title: '', createdAt: '' } }, before, OWNER), undefined)
  assert.equal(awaitingOwner(undefined, before, OWNER), undefined)
})

test('threadSettled takes includeAwaiting, and only true or false', () => {
  assert.deepEqual(validateTrigger({ type: 'threadSettled', quietMinutes: 5 }), { $type: 'ai.languid.machine#threadSettled', type: 'threadSettled', quietMinutes: 5 })
  const t = validateTrigger({ type: 'threadSettled', includeAwaiting: true })
  assert.equal(t.type === 'threadSettled' && t.includeAwaiting, true)
  assert.throws(() => validateTrigger({ type: 'threadSettled', includeAwaiting: 'yes' }), /includeAwaiting/)
})

test('wait_for_owner is a harness tool that tasks do not get', () => {
  assert.equal(specByName.get('wait_for_owner')?.executor, 'harness')
  assert.ok(HELPER_EXCLUDED.has('wait_for_owner'))
})

test('a thread whose reply asks the owner something shows its time, not Needs you', () => {
  // threadList still marks it awaiting (Machines skip it), but only an open approval says Needs you.
  const waiting = { rkey: 'a', name: 'Personalized assistant introduction suggestions', updatedAt: '2026-11-26T10:00:00.000Z', awaiting: true }
  const html = agentNest('blip', [waiting, { rkey: 'b', name: 'Other', updatedAt: '2026-11-26T09:00:00.000Z' }], null, Date.parse('2026-11-26T11:00:00.000Z'))
  assert.doesNotMatch(html, /Needs you/)
  for (const li of html.split('<li').slice(1, 3)) assert.match(li, /<time/)
})

test('an agent with an open approval says Needs you; one whose last reply ends in a question does not', () => {
  const now = Date.parse('2026-12-03T07:00:00.000Z')
  const nav = (state: AgentState) => appNav({ handle: 'me.test', agents: [{ name: 'blip', handle: 'blip.test', state }], path: '/agents/blip' })
  // The welcome thread: the run finished with "…which one would you like to start with?" and nothing to approve.
  const asked = agentState([], { status: 'done', finishedAt: '2026-12-03T06:55:00.000Z' }, now)
  assert.deepEqual(asked, { state: 'done' })
  assert.doesNotMatch(nav(asked.state), /Needs you/)
  assert.deepEqual(agentState([], { status: 'done', finishedAt: '2026-12-02T06:55:00.000Z' }, now), { state: 'idle' })
  // A run held on an approval.
  const held = agentState([{ thread: 't1', approvals: 0 }, { thread: 't2', approvals: 1 }], undefined, now)
  assert.deepEqual(held, { state: 'waiting', thread: 't2' })
  assert.match(nav(held.state), /<span class="state">Needs you<\/span>/)
  assert.deepEqual(agentState([{ thread: 't1', approvals: 0 }], undefined, now), { state: 'running', thread: 't1' })
})
