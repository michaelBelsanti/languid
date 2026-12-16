import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agentCap, capFromInput, capWords, overCap, ownerCap, parseCap, periodStart } from '../src/grade-caps.ts'
import { gradeKey, gradesToOf, isAgentsGrade } from '../src/grade-store.ts'
import { tidAt } from '../src/grading.ts'

test('an agent cap: gradeCap first, else the old day cap in cents, else the default a day', () => {
  assert.deepEqual(agentCap(undefined, 0.1), { usd: 0.1, per: 'day' })
  assert.deepEqual(agentCap({ gradeDailyCents: 100 }, 0.1), { usd: 1, per: 'day' })
  assert.deepEqual(agentCap({ gradeDailyCents: 100, gradeCap: { cents: 500, per: 'month' } }, 0.1), { usd: 5, per: 'month' })
  assert.equal(agentCap({ gradeDailyCents: 100, gradeCap: { none: true } }, 0.1), null)
  // A malformed cap reads as if it weren't there.
  assert.deepEqual(agentCap({ gradeCap: { cents: 1.5, per: 'day' } }, 0.1), { usd: 0.1, per: 'day' })
  assert.deepEqual(agentCap({ gradeCap: { cents: 5, per: 'year' } }, 0.1), { usd: 0.1, per: 'day' })
})

test('an owner cap: none unless one is set', () => {
  assert.equal(ownerCap(undefined), null)
  assert.equal(ownerCap({ none: true }), null)
  assert.deepEqual(ownerCap({ cents: 200, per: 'week' }), { usd: 2, per: 'week' })
})

test('caps from what a caller typed', () => {
  assert.deepEqual(capFromInput(0.5, undefined), { cents: 50, per: 'day' })
  assert.deepEqual(capFromInput('$1', 'month'), { cents: 100, per: 'month' })
  assert.deepEqual(capFromInput(null, 'week'), { none: true })
  assert.deepEqual(capFromInput('none', undefined), { none: true })
  assert.throws(() => capFromInput(-1, 'day'), /amount in dollars/)
  assert.throws(() => capFromInput('lots', 'day'), /amount in dollars/)
  assert.throws(() => capFromInput(1, 'year'), /day, week or month/)
  assert.throws(() => capFromInput(5000, 'day'), /at most/)
  assert.deepEqual(parseCap(capFromInput(0.25, 'week')), { cents: 25, per: 'week' })
})

test('periods start at UTC midnight, Monday and the 1st', () => {
  const wed = Date.UTC(2026, 11, 16, 15, 30) // Wednesday 2026-12-16
  assert.equal(new Date(periodStart('day', wed)).toISOString(), '2026-12-16T00:00:00.000Z')
  assert.equal(new Date(periodStart('week', wed)).toISOString(), '2026-12-14T00:00:00.000Z')
  assert.equal(new Date(periodStart('month', wed)).toISOString(), '2026-12-01T00:00:00.000Z')
  const sun = Date.UTC(2026, 11, 20, 23)
  assert.equal(new Date(periodStart('week', sun)).toISOString(), '2026-12-14T00:00:00.000Z')
})

test('over a cap, and the words for one', () => {
  assert.equal(overCap(null, 1000, 1), false)
  assert.equal(overCap({ usd: 0.1, per: 'day' }, 0.09, 0.005), false)
  assert.equal(overCap({ usd: 0.1, per: 'day' }, 0.099, 0.005), true)
  assert.equal(capWords({ usd: 0.1, per: 'day' }), '$0.10 a day')
  assert.equal(capWords(null), 'no limit')
})

test('grade keys: the agent space keeps the old key; the owner space adds the agent clock bits', () => {
  const at = Date.UTC(2026, 11, 16, 1, 2, 3)
  assert.equal(gradeKey(at, 'agent', 'did:plc:a'), tidAt(at))
  const a = gradeKey(at, 'owner', 'did:plc:a')
  assert.equal(a, gradeKey(at, 'owner', 'did:plc:a'))
  assert.notEqual(a, gradeKey(at, 'owner', 'did:plc:b'))
  // Same time, so listing from tidAt(at) still finds it.
  assert.ok(a >= tidAt(at) && a < tidAt(at + 1))
  assert.equal(gradesToOf({ gradesTo: 'owner' }), 'owner')
  assert.equal(gradesToOf({ gradesTo: 'elsewhere' }), 'agent')
  assert.equal(isAgentsGrade({ agent: 'did:plc:a' }, 'did:plc:a'), true)
  assert.equal(isAgentsGrade({ agent: 'did:plc:b' }, 'did:plc:a'), false)
})
