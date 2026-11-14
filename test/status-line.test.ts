import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ago, statusLine } from '../packages/pi-languid/status.ts'

const now = Date.parse('2026-11-14T12:00:00Z')
const thread = { title: 'pi 2026-11-14T10:23', preview: '', messages: 0 }

test('status line shows the computer and whether its runner is online', () => {
  const machines = [{ name: 'clipper', online: true }]
  assert.equal(statusLine({ agent: 'blip', computer: 'clipper', computers: ['clipper'], machines, thread, now }), 'blip on clipper ● online · new thread')
  // An agent with one computer works there whether or not --computer named it.
  assert.equal(statusLine({ agent: 'blip', computers: ['clipper'], machines, now }), 'blip on clipper ● online')
})

test('status line says when the computer was last seen', () => {
  const machines = [{ name: 'clipper', online: false, lastSeenAt: '2026-11-14T09:30:00Z' }]
  assert.equal(statusLine({ agent: 'blip', computers: ['clipper'], machines, now }), 'blip on clipper ○ offline, seen 2h ago')
  assert.equal(statusLine({ agent: 'blip', computers: ['clipper'], machines: [], now }), 'blip on clipper ○ offline')
  assert.equal(
    statusLine({ agent: 'blip', computers: ['clipper'], machines: [{ name: 'clipper', online: false, legacy: true }], now }),
    'blip on clipper ○ needs to join again',
  )
})

test('status line counts computers when none is picked', () => {
  const machines = [{ name: 'a', online: true }, { name: 'b', online: false }, { name: 'c', online: true }]
  assert.equal(statusLine({ agent: 'blip', computers: ['a', 'b', 'c'], machines, now }), 'blip · 2 of 3 computers online')
  assert.equal(statusLine({ agent: 'blip', computers: ['b'], machines, now }), 'blip on b ○ offline')
  assert.equal(statusLine({ agent: 'blip', computers: ['b', 'd'], machines, now }), 'blip · no computers online')
  assert.equal(statusLine({ agent: 'blip', computers: [], machines, now }), 'blip · no computers')
})

test('status line says when the service is unreachable', () => {
  assert.equal(statusLine({ agent: 'blip', computers: ['clipper'], machines: undefined, now }), "blip · can't reach the service")
})

test('status line names the thread by its first message, not its record key', () => {
  const machines = [{ name: 'clipper', online: true }]
  const line = (t: typeof thread) => statusLine({ agent: 'blip', computers: ['clipper'], machines, thread: t, now })
  assert.equal(line({ ...thread, preview: 'fix the deploy script', messages: 2 }), 'blip on clipper ● online · "fix the deploy script"')
  assert.equal(
    line({ ...thread, preview: 'please look at why the\nrunner keeps dropping its connection overnight', messages: 2 }),
    'blip on clipper ● online · "please look at why the runner keeps dro…"',
  )
  // A thread with messages but no user message yet falls back to its title.
  assert.equal(line({ ...thread, messages: 1 }), 'blip on clipper ● online · pi 2026-11-14T10:23')
})

test('status line colors go through the theme', () => {
  const paint = (color: string, text: string) => `<${color}>${text}</${color}>`
  assert.equal(
    statusLine({ agent: 'blip', computers: ['clipper'], machines: [{ name: 'clipper', online: true }], thread, now }, paint),
    'blip on clipper <success>● online</success><muted> · </muted>new thread',
  )
})

test('ago rounds down to the largest unit', () => {
  assert.equal(ago(now - 30_000, now), 'just now')
  assert.equal(ago(now - 5 * 60_000, now), '5m ago')
  assert.equal(ago(now - 3 * 3600_000, now), '3h ago')
  assert.equal(ago(now - 50 * 3600_000, now), '2d ago')
  assert.equal(ago(now + 60_000, now), 'just now') // clock skew
})
