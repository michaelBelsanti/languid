import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ago, footerLine, statusLine, textWidth } from '../packages/pi-languid/status.ts'

const now = Date.parse('2026-11-14T12:00:00Z')
const thread = { title: 'pi 2026-11-14T10:23', name: 'pi 2026-11-14T10:23', named: false, preview: '', messages: 0 }

test('status line shows the computer, with a dot for whether its runner is online', () => {
  const runners = [{ name: 'clipper', online: true }]
  assert.equal(statusLine({ agent: 'blip', computer: 'clipper', computers: ['clipper'], runners, thread, now }), 'blip | ● clipper · new thread')
  // An agent with one computer works there whether or not --computer named it.
  assert.equal(statusLine({ agent: 'blip', computers: ['clipper'], runners, now }), 'blip | ● clipper')
})

test('status line names a local model the session runs on', () => {
  const runners = [{ name: 'clipper', online: true }]
  assert.equal(statusLine({ agent: 'blip', computers: ['clipper'], runners, local: 'ollama/lfm3:latest', now }), 'blip on ollama/lfm3:latest | ● clipper')
})

test('status line shows the permissions mode unless it is Ask first', () => {
  const runners = [{ name: 'clipper', online: true }]
  assert.equal(statusLine({ agent: 'blip', computers: ['clipper'], runners, thread, approval: 'auto', now }), 'blip | ● clipper · auto · new thread')
  assert.equal(statusLine({ agent: 'blip', computers: ['clipper'], runners, approval: 'allow', now }), 'blip | ● clipper · allow all')
  assert.equal(statusLine({ agent: 'blip', computers: ['clipper'], runners, approval: 'ask', now }), 'blip | ● clipper')
})

test('status line says when an offline computer was last seen', () => {
  const runners = [{ name: 'clipper', online: false, lastSeenAt: '2026-11-14T09:30:00Z' }]
  assert.equal(statusLine({ agent: 'blip', computers: ['clipper'], runners, now }), 'blip | ○ clipper (seen 2h ago)')
  assert.equal(statusLine({ agent: 'blip', computers: ['clipper'], runners: [], now }), 'blip | ○ clipper')
  assert.equal(
    statusLine({ agent: 'blip', computers: ['clipper'], runners: [{ name: 'clipper', online: false, legacy: true }], now }),
    'blip | ○ clipper (needs to join again)',
  )
})

test('status line counts computers when none is picked', () => {
  const runners = [{ name: 'a', online: true }, { name: 'b', online: false }, { name: 'c', online: true }]
  assert.equal(statusLine({ agent: 'blip', computers: ['a', 'b', 'c'], runners, now }), 'blip | 2 of 3 computers online')
  assert.equal(statusLine({ agent: 'blip', computers: ['b'], runners, now }), 'blip | ○ b')
  assert.equal(statusLine({ agent: 'blip', computers: ['b', 'd'], runners, now }), 'blip | no computers online')
  assert.equal(statusLine({ agent: 'blip', computers: [], runners, now }), 'blip | no computers')
})

test('status line says when the service is unreachable', () => {
  assert.equal(statusLine({ agent: 'blip', computers: ['clipper'], runners: undefined, now }), "blip | can't reach the service")
})

test('status line names the thread by its first message, not its record key', () => {
  const runners = [{ name: 'clipper', online: true }]
  const line = (t: typeof thread) => statusLine({ agent: 'blip', computers: ['clipper'], runners, thread: t, now })
  assert.equal(line({ ...thread, preview: 'fix the deploy script', messages: 2 }), 'blip | ● clipper · "fix the deploy script"')
  assert.equal(
    line({ ...thread, preview: 'please look at why the\nrunner keeps dropping its connection overnight', messages: 2 }),
    'blip | ● clipper · "please look at why the runner keeps dro…"',
  )
  // A thread with messages but no user message yet falls back to its title.
  assert.equal(line({ ...thread, messages: 1 }), 'blip | ● clipper · pi 2026-11-14T10:23')
})

test('status line shows a name the owner gave the thread, unquoted', () => {
  const runners = [{ name: 'clipper', online: true }]
  const line = (t: typeof thread) => statusLine({ agent: 'blip', computers: ['clipper'], runners, thread: t, now })
  // The name wins over the first message, which is still there as the preview.
  assert.equal(line({ ...thread, name: 'deploy script', named: true, preview: 'fix the deploy script', messages: 4 }), 'blip | ● clipper · deploy script')
  // An empty thread that has been named shows its name, not "new thread".
  assert.equal(line({ ...thread, name: 'deploy script', named: true, messages: 0 }), 'blip | ● clipper · deploy script')
})

test('status line colors go through the theme', () => {
  const paint = (color: string, text: string) => `<${color}>${text}</${color}>`
  assert.equal(
    statusLine({ agent: 'blip', computers: ['clipper'], runners: [{ name: 'clipper', online: true }], thread, now }, paint),
    'blip<muted> | </muted><success>●</success> clipper<muted> · </muted>new thread',
  )
  assert.equal(
    statusLine({ agent: 'blip', computers: ['clipper'], runners: [{ name: 'clipper', online: false, lastSeenAt: '2026-11-14T11:55:00Z' }], now }, paint),
    'blip<muted> | </muted><warning>○</warning> clipper<muted> (seen 5m ago)</muted>',
  )
})

test('footer puts the status left and the model right, dropping the model when both do not fit', () => {
  assert.equal(footerLine('blip | ● clipper', 'radius/cheap · medium', 50), 'blip | ● clipper' + ' '.repeat(13) + 'radius/cheap · medium')
  assert.equal(footerLine('blip | ● clipper', 'radius/cheap · medium', 39), 'blip | ● clipper' + '  ' + 'radius/cheap · medium')
  assert.equal(footerLine('blip | ● clipper', 'radius/cheap · medium', 38), 'blip | ● clipper')
  assert.equal(footerLine('blip | ● clipper', '', 80), 'blip | ● clipper')
  // Color codes take no columns.
  assert.equal(footerLine('\x1b[32m●\x1b[39m a', '\x1b[2mm\x1b[22m', 6), '\x1b[32m●\x1b[39m a' + '  ' + '\x1b[2mm\x1b[22m')
})

test('textWidth counts terminal columns', () => {
  assert.equal(textWidth('blip | ● clipper'), 16)
  assert.equal(textWidth('\x1b[38;2;74;222;128m●\x1b[39m'), 1)
  assert.equal(textWidth('"修正して"'), 10)
  assert.equal(textWidth('ship it 🚀'), 10)
  assert.equal(textWidth('café'), 4)
})

test('ago rounds down to the largest unit', () => {
  assert.equal(ago(now - 30_000, now), 'just now')
  assert.equal(ago(now - 5 * 60_000, now), '5m ago')
  assert.equal(ago(now - 3 * 3600_000, now), '3h ago')
  assert.equal(ago(now - 50 * 3600_000, now), '2d ago')
  assert.equal(ago(now + 60_000, now), 'just now') // clock skew
})
