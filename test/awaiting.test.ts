// Threads waiting on the owner (wait_for_owner): what counts as waiting, what clears it, and where it shows.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Message } from '../src/records.ts'
import { awaitingOwner, validateTrigger } from '../src/machines.ts'
import { HELPER_EXCLUDED, specByName } from '../src/tools.ts'
import { agentNest } from '../src/web.ts'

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

test('the sidebar shows Needs you in place of the time for a waiting thread', () => {
  const html = agentNest('blip', [
    { rkey: 'a', name: 'Plan the launch', updatedAt: '2026-11-26T10:00:00.000Z', awaiting: true },
    { rkey: 'b', name: 'Other', updatedAt: '2026-11-26T09:00:00.000Z' },
  ], null, Date.parse('2026-11-26T11:00:00.000Z'))
  const [a, b] = html.split('<li').slice(1)
  assert.match(a, /<span class="need">Needs you<\/span>/)
  assert.doesNotMatch(a, /<time/)
  assert.doesNotMatch(b, /Needs you/)
  assert.match(b, /<time/)
})
