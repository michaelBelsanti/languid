import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cpuRoom, roomIn } from '../src/cpu-room.ts'

test('background work has room unless the host is stolen from or busy', () => {
  assert.equal(roomIn(undefined), true)
  assert.equal(roomIn({ userSysPct: 10, stealPct: 2 }), true)
  assert.equal(roomIn({ userSysPct: 8, stealPct: 92 }), false)
  assert.equal(roomIn({ userSysPct: 80, stealPct: 0 }), false)
})

test('off the hosted service nothing waits', async () => {
  const t = Date.now()
  await cpuRoom({})
  assert.ok(Date.now() - t < 100)
})
