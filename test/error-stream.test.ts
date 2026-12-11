// The error stream: ops events grouped by signature, statuses, regressions, and the text agents read.
// Pure functions; no dev stack needed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  classify,
  codeOf,
  durationHours,
  errorDetailText,
  errorListText,
  getError,
  listErrors,
  normalizeMessage,
  sourceOf,
  type ErrorStatusRecord,
} from '../src/error-stream.ts'
import type { OpsEvent } from '../src/ops.ts'

const ev = (o: Partial<OpsEvent> & Pick<OpsEvent, 'message'>): OpsEvent => ({ level: 'error', kind: 'bug', createdAt: '2026-12-10T12:00:00.000Z', ...o })

test('codes: network codes, XRPC names, HTTP statuses, unknown commands', () => {
  assert.equal(codeOf(ev({ kind: 'run', message: 'terminated: other side closed (UND_ERR_SOCKET)' })), 'UND_ERR_SOCKET')
  assert.equal(codeOf(ev({ kind: 'job', message: 'com.atproto.repo.putRecord: 403 ScopeMissingError Missing required scope', name: 'XrpcError' })), 'ScopeMissingError')
  assert.equal(codeOf(ev({ kind: 'xrpc', name: 'InvalidRequest', message: '400 InvalidRequest: agent is required' })), 'InvalidRequest')
  assert.equal(codeOf(ev({ kind: 'job', message: 'Letta answered 404 Not Found for /v1/agents/agent-1234' })), 'HTTP 404')
  assert.equal(codeOf(ev({ kind: 'cli', message: 'no command examiner' })), 'unknown-command')
  assert.equal(codeOf(ev({ kind: 'bug', message: 'ENOSPC: no space left on device, write' })), 'ENOSPC')
  assert.equal(codeOf(ev({ kind: 'crash', message: 'something odd' })), 'crash')
})

test('sources from ops kinds', () => {
  assert.equal(sourceOf({ kind: 'client' }), 'browser')
  assert.equal(sourceOf({ kind: 'wakeup' }), 'run')
  assert.equal(sourceOf({ kind: 'inbound' }), 'integration')
  assert.equal(sourceOf({ kind: 'report', method: 'install download · abc' }), 'computer')
  assert.equal(sourceOf({ kind: 'report', method: 'languid report · abc' }), 'cli')
  assert.equal(sourceOf({ kind: 'bug' }), 'service')
})

test('normalizing: ids, DIDs, URLs, emails, handles and numbers vary; the words stay', () => {
  const a = normalizeMessage('record at://did:plc:abc123def456/ai.languid.x/3lb2c4d5e6f7g not found for did:plc:zzz999 (try 3 of 5) at https://pds.example.com/xrpc/x?token=abc')
  const b = normalizeMessage('record at://did:plc:qqq/ai.languid.x/3mm2c4d5e6f7k not found for did:plc:yyy111 (try 4 of 5) at https://pds.example.com/xrpc/y')
  assert.equal(a, b)
  assert.ok(!a.includes('did:plc'), a)
  assert.ok(a.includes('https://pds.example.com/…'), a)
  assert.equal(normalizeMessage('mail to a.person@example.com failed'), 'mail to <email> failed')
  assert.equal(normalizeMessage('no agent @cameron.stream here'), 'no agent @<handle> here')
  // A thirteen-letter word isn't an id.
  assert.equal(normalizeMessage('comprehensive failure'), 'comprehensive failure')
})

test('groups: one signature across agents and ids, counts with repeats, versions, subjects', () => {
  const events: OpsEvent[] = [
    ev({ level: 'warn', kind: 'run', subject: 'alice', message: 'fetch failed: UND_ERR_SOCKET other side closed', version: 'aaa1111', createdAt: '2026-12-09T10:00:00.000Z' }),
    ev({ level: 'warn', kind: 'run', subject: 'bob', message: 'fetch failed: UND_ERR_SOCKET other side closed', version: 'bbb2222', count: 3, createdAt: '2026-12-10T10:00:00.000Z', lastAt: '2026-12-10T10:04:00.000Z' }),
    ev({ level: 'info', kind: 'boot', message: 'started' }),
    ev({ level: 'error', kind: 'job', subject: 'alice', method: 'examiner pass', name: 'XrpcError', message: 'com.atproto.repo.putRecord: 403 ScopeMissingError Missing required scope "repo:ai.languid.eval.sleep"' }),
  ]
  const { groups, total } = listErrors(events, new Map(), { since: '2026-12-01T00:00:00.000Z' }, (s) => (s === 'alice' ? 'alice.languid.ai' : s))
  assert.equal(total, 2, 'info events are not errors')
  const sock = groups.find((g) => g.code === 'UND_ERR_SOCKET')!
  assert.equal(sock.source, 'run')
  assert.equal(sock.count, 4)
  assert.equal(sock.firstVersion, 'aaa1111')
  assert.equal(sock.lastVersion, 'bbb2222')
  assert.equal(sock.lastSeen, '2026-12-10T10:04:00.000Z')
  assert.deepEqual(sock.subjects.sort(), ['alice.languid.ai', 'bob'])
  const scope = groups.find((g) => g.code === 'ScopeMissingError')!
  assert.equal(scope.source, 'job')
  assert.deepEqual(scope.methods, ['examiner pass'])

  // Filters.
  assert.equal(listErrors(events, new Map(), { since: '2026-12-01T00:00:00.000Z', source: 'job' }).total, 1)
  assert.equal(listErrors(events, new Map(), { since: '2026-12-01T00:00:00.000Z', code: 'und_err' }).total, 1)
  assert.equal(listErrors(events, new Map(), { since: '2026-12-01T00:00:00.000Z', subject: '@bob' }).total, 1)
  assert.equal(listErrors(events, new Map(), { since: '2026-12-01T00:00:00.000Z', warn: false }).total, 1)
  assert.throws(() => listErrors(events, new Map(), { since: '2026-12-01T00:00:00.000Z', source: 'nope' }), /source must be/)
  // The window counts only what happened in it.
  const recent = listErrors(events, new Map(), { since: '2026-12-10T00:00:00.000Z' }).groups.find((g) => g.code === 'UND_ERR_SOCKET')!
  assert.equal(recent.recent, 3)
  assert.equal(recent.count, 4)

  const text = errorListText({ groups, total }, { since: '2026-12-01T00:00:00.000Z' })
  assert.match(text, /2 unresolved error group\(s\)/)
  assert.match(text, new RegExp(sock.signature))
})

test('statuses: resolved groups hide, and come back as regressed when they recur', () => {
  const first = ev({ kind: 'xrpc', name: 'InternalServerError', message: '500 InternalServerError: boom', createdAt: '2026-12-09T10:00:00.000Z' })
  const sig = classify(first).signature
  const resolved = new Map<string, ErrorStatusRecord>([[sig, { status: 'resolved', updatedAt: '2026-12-09T11:00:00.000Z' }]])
  const q = { since: '2026-12-01T00:00:00.000Z' }
  assert.equal(listErrors([first], resolved, q).total, 0, 'resolved: hidden by default')
  assert.equal(listErrors([first], resolved, { ...q, status: 'all' }).groups[0].status, 'resolved')
  const again = ev({ ...first, createdAt: '2026-12-10T10:00:00.000Z' })
  const back = listErrors([first, again], resolved, q).groups[0]
  assert.equal(back.status, 'regressed')
  const acked = new Map<string, ErrorStatusRecord>([[sig, { status: 'acknowledged', note: 'known, fix next', updatedAt: '2026-12-09T11:00:00.000Z' }]])
  assert.equal(listErrors([first, again], acked, q).groups[0].status, 'acknowledged')

  const d = getError([first, again], acked, sig)!
  assert.equal(d.occurrences.length, 2)
  assert.equal(d.occurrences[0].at, '2026-12-10T10:00:00.000Z', 'newest first')
  assert.match(errorDetailText(d), /known, fix next/)
  assert.equal(getError([first], new Map(), '000000000000'), undefined)
})

test('durations', () => {
  assert.equal(durationHours('24h'), 24)
  assert.equal(durationHours('7d'), 168)
  assert.equal(durationHours('30m'), 0.5)
  assert.equal(durationHours('2026-12-01'), undefined)
  assert.equal(durationHours(12), undefined)
})
