// Per-thread chat state kept beside live runs (src/thread-state.ts). No dev stack needed.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ApprovalWaiters, BusyKeys, ClientTurns, MessageQueues, ThreadState } from '../src/thread-state.ts'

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

test('a busy key is claimed once until released', () => {
  const b = new BusyKeys()
  assert.equal(b.has('k'), false)
  assert.ok(b.claim('k'))
  assert.equal(b.claim('k'), false, 'a second claim is refused')
  assert.ok(b.has('k'))
  assert.ok(b.claim('other'))
  b.release('k')
  assert.equal(b.has('k'), false)
  assert.ok(b.claim('k'))
})

test('a key is held while its work runs, and let go when it fails', async () => {
  const b = new BusyKeys()
  const got = await b.during('k', async () => {
    assert.ok(b.has('k'))
    return 7
  })
  assert.equal(got, 7)
  assert.equal(b.has('k'), false)
  await assert.rejects(b.during('k', async () => { throw new Error('write failed') }), /write failed/)
  assert.equal(b.has('k'), false)
})

test("a thread's state keeps each kind of work apart", () => {
  const s = new ThreadState<M>()
  assert.equal(s.queues.max, 20)
  assert.ok(s.drivingTasks.claim('a/t'))
  assert.ok(s.deliveringTasks.claim('a/t'), 'delivering is not driving')
  assert.equal(s.pickingUp.has('a/t'), false)
})

test('stopping covers a shutdown and a close', () => {
  const a = new ThreadState<M>()
  assert.equal(a.stopping, false)
  a.shuttingDown = true
  assert.ok(a.stopping)
  const b = new ThreadState<M>()
  b.closing = true
  assert.ok(b.stopping)
  assert.equal(b.shuttingDown, false, 'a close alone is not a shutdown')
})

test('a run or a stream waits on an approval request, and the stream is woken once', () => {
  const w = new ApprovalWaiters()
  assert.equal(w.waiting('at://r1'), false)
  w.addRun('at://r1', { run: 'run1', callId: 'c1' })
  assert.deepEqual(w.run('at://r1'), { run: 'run1', callId: 'c1' })
  assert.ok(w.waiting('at://r1'))
  assert.equal(w.stream('at://r1'), undefined, 'a run is not a stream')
  w.dropRun('at://r1')
  assert.equal(w.waiting('at://r1'), false)

  const answers: boolean[] = []
  w.addStream('at://r2', (approved) => answers.push(approved))
  assert.ok(w.waiting('at://r2'))
  assert.equal(w.run('at://r2'), undefined)
  w.stream('at://r2')?.(true)
  assert.deepEqual(answers, [true])
  assert.ok(w.dropStream('at://r2'))
  assert.equal(w.dropStream('at://r2'), false, 'answered already')
  assert.equal(w.waiting('at://r2'), false)
})

test("a client's turn is open from its user message to a reply without tools, or until it goes quiet", async () => {
  let now = 1_000_000
  const turns = new ClientTurns(1000, () => now)
  assert.equal(turns.active('a/t'), false)
  await turns.idle('a/t') // nothing open: at once
  turns.note('a/t', true)
  assert.ok(turns.active('a/t'))
  let woke = false
  const waiting = turns.idle('a/t').then(() => (woke = true))
  now += 900
  turns.touch('a/t') // a model call or a tool run keeps it open
  now += 900
  assert.ok(turns.active('a/t'))
  await new Promise((r) => setImmediate(r))
  assert.equal(woke, false)
  turns.note('a/t', false) // the reply that ends the turn
  await waiting
  assert.ok(woke)
  // A client that goes away mid-turn: after idleMs the turn counts as over.
  turns.note('a/t', true)
  now += 1000
  assert.equal(turns.active('a/t'), false)
  turns.touch('a/t')
  assert.equal(turns.active('a/t'), false, 'touch never reopens a turn')
  // A guess from records older than idleMs opens nothing.
  turns.note('a/u', true, now - 2000)
  assert.equal(turns.active('a/u'), false)
  // A wait is given up when its signal aborts.
  turns.note('a/v', true)
  const ac = new AbortController()
  const gave = turns.idle('a/v', ac.signal)
  ac.abort()
  await assert.rejects(gave, /aborted/)
  turns.note('a/v', false)
})

test("a client that goes away mid-turn frees its thread on its own: what waits on the turn is woken without another call", async () => {
  const turns = new ClientTurns(30)
  turns.note('a/t', true)
  assert.ok(turns.active('a/t'))
  const started = Date.now()
  const alive = setTimeout(() => undefined, 1000) // the timer is unref'd: a service keeps the process up
  await turns.idle('a/t') // only the idle timer ends it: nothing else touches the turn
  clearTimeout(alive)
  assert.ok(Date.now() - started >= 25)
  assert.equal(turns.active('a/t'), false)
})
