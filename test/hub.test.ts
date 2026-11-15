// RunnerHub failure paths, without a PDS or network: offline computers, a runner that
// restarts mid-job, a job lost on the way, results for unknown jobs.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hashToken, RunnerHub } from '../src/hub.ts'

const runners = { box: { name: 'box', tokenHash: hashToken('secret'), registeredAt: '' } }
const never = new AbortController().signal

test('runner hub', async (t) => {
  const hub = new RunnerHub(() => runners)
  t.after(() => hub.close())

  assert.equal(hub.authenticate('secret'), 'box')
  assert.equal(hub.authenticate('wrong'), undefined)
  assert.equal(hub.has('box'), true)
  assert.equal(hub.has('ghost'), false)

  // Never connected: calls fail at once instead of waiting.
  assert.match((await hub.dispatch('box', { tool: 'ls', args: { path: '/' } })).output, /offline/)
  assert.match((await hub.dispatch('ghost', { tool: 'ls', args: {} })).output, /no registered runner/)

  // A new runner process's first poll answers immediately; the next one waits for a job.
  assert.deepEqual(await hub.poll('box', 's1', [], never), { jobs: [], cancel: [] })
  assert.equal(hub.online('box'), true)
  const waiting = hub.poll('box', 's1', [], never)
  const call = hub.dispatch('box', { tool: 'ls', args: { path: '/' } })
  const { jobs } = await waiting
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].tool, 'ls')
  assert.equal(hub.result('box', jobs[0].id, { output: 'ok', isError: false }), true)
  assert.deepEqual(await call, { output: 'ok', isError: false })
  assert.equal(hub.result('box', jobs[0].id, { output: 'again', isError: false }), false, 'a job finishes once')

  // The runner restarts while a job is running: the call fails rather than running twice.
  const p1 = hub.poll('box', 's1', [], never)
  const call2 = hub.dispatch('box', { tool: 'bash', args: { command: 'true' } })
  const [job2] = (await p1).jobs
  void hub.poll('box', 's2', [], never)
  assert.match((await call2).output, /restarted/)
  assert.equal(hub.result('box', job2.id, { output: 'late', isError: false }), false)

  // A poll that doesn't list a job it was given: the response was lost, so the job fails.
  const p2 = hub.poll('box', 's2', [], never)
  const call3 = hub.dispatch('box', { tool: 'bash', args: { command: 'true' } })
  await p2
  const next = hub.poll('box', 's2', [], never)
  assert.match((await call3).output, /never received/)

  // While the job is listed as running, the next poll leaves it alone.
  const call4 = hub.dispatch('box', { tool: 'bash', args: { command: 'true' } })
  const [job4] = (await next).jobs
  const held = new AbortController()
  void hub.poll('box', 's2', [job4.id], held.signal)
  hub.result('box', job4.id, { output: 'done', isError: false })
  assert.equal((await call4).output, 'done')

  // Removing the computer fails what's pending.
  const call5 = hub.dispatch('box', { tool: 'bash', args: { command: 'true' } })
  hub.forget('box')
  assert.match((await call5).output, /removed/)
  held.abort()
})

test('two owners can each have a computer by the same name; calls reach their own', async (t) => {
  const both = {
    box: { name: 'box', tokenHash: hashToken('alice-secret'), registeredAt: '', owner: 'did:alice' },
    'box~b0b': { name: 'box', tokenHash: hashToken('bob-secret'), registeredAt: '', owner: 'did:bob' },
  }
  const hub = new RunnerHub(() => both)
  t.after(() => hub.close())
  const ownerOf = (r: { owner?: string }) => r.owner ?? ''
  const alice = hub.forOwner('did:alice', ownerOf)
  const bob = hub.forOwner('did:bob', ownerOf)
  assert.equal(hub.authenticate('bob-secret'), 'box~b0b')
  assert.equal(hub.label('box~b0b'), 'box')

  // Only bob's runner is connected: bob's box is online, alice's isn't, and messages say "box".
  await hub.poll('box~b0b', 's1', [], never)
  assert.equal(bob.online('box'), true)
  assert.equal(alice.online('box'), false)
  assert.match((await alice.dispatch('box', { tool: 'ls', args: {} })).output, /^computer box is offline/)
  assert.equal(hub.forOwner('did:carol', ownerOf).has('box'), false)

  const waiting = hub.poll('box~b0b', 's1', [], never)
  const call = bob.dispatch('box', { tool: 'ls', args: {} })
  const [job] = (await waiting).jobs
  assert.equal(hub.result('box~b0b', job.id, { output: "bob's", isError: false }), true)
  assert.deepEqual(await call, { output: "bob's", isError: false })
})
