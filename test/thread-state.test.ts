// Per-thread chat state kept beside live runs (src/thread-state.ts). No dev stack needed.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MessageQueues } from '../src/thread-state.ts'

type M = { id: string; text: string }
const msg = (id: string): M => ({ id, text: `text ${id}` })

test('a queue holds messages oldest first, up to its cap, per thread', () => {
  const q = new MessageQueues<M>(2)
  assert.equal(q.max, 2)
  assert.deepEqual(q.list('a/t1'), [])
  assert.equal(q.first('a/t1'), undefined)
  assert.ok(q.add('a/t1', msg('1')))
  assert.ok(q.add('a/t1', msg('2')))
  assert.equal(q.add('a/t1', msg('3')), false, 'full')
  assert.ok(q.add('a/t2', msg('x')), 'another thread has its own cap')
  assert.deepEqual(q.list('a/t1').map((m) => m.id), ['1', '2'])
  assert.equal(q.count('a/t1'), 2)
  assert.equal(q.first('a/t1')?.id, '1')
  assert.equal(q.find('a/t1', '2')?.text, 'text 2')
  assert.equal(q.find('a/t1', 'x'), undefined)
})

test('removing goes by the message itself, and an empty queue is forgotten', () => {
  const q = new MessageQueues<M>()
  const [a, b] = [msg('a'), msg('b')]
  q.add('k', a)
  q.add('k', b)
  q.remove('k', b)
  q.remove('k', b)
  q.remove('k', msg('a'))
  assert.deepEqual(q.list('k'), [a], 'removing one that is gone (or only looks the same) leaves the rest')
  q.remove('k', a)
  assert.equal(q.count('k'), 0)
  assert.ok(q.add('k', msg('c')), 'starts over')
})

test('draining a thread empties it and returns what was waiting', () => {
  const q = new MessageQueues<M>()
  q.add('k', msg('1'))
  q.add('k', msg('2'))
  assert.deepEqual(q.drain('k').map((m) => m.id), ['1', '2'])
  assert.deepEqual(q.drain('k'), [])
  assert.equal(q.count('k'), 0)
})
