// Routines turned off when their model's sign-in is gone (src/routine-pause.ts): what counts, the counts kept in
// state, and the Inbox's one card per agent and provider.
import test from 'node:test'
import assert from 'node:assert/strict'
import { isModelSignInError } from '../src/run-error.ts'
import { RECONNECT_MESSAGE } from '../src/chatgpt.ts'
import { authFingerprint, clearFailures, clearRoutine, connectionName, countFailure, markPaused, PAUSE_AFTER, pauseCards, pausedRoutines, tracked } from '../src/routine-pause.ts'
import { inboxPage } from '../src/inbox-page.ts'
import type { State } from '../src/state.ts'

test('only a model sign-in failure counts', () => {
  for (const m of ['no credentials for openai-codex', 'no credentials for xai on the service host', 'No API key for provider: openai-codex', 'model error: 401 Unauthorized', 'model error: invalid api key', `model error: ${RECONNECT_MESSAGE}`, RECONNECT_MESSAGE]) assert.equal(isModelSignInError(m), true, m)
  for (const m of ['model error: 403 out of credits', 'model error: 503 Service Unavailable', 'model error: 400 bad request', 'UND_ERR_SOCKET error', 'owner model rate limit reached', '401 Unauthorized', 'ScopeMissingError: 403 forbidden', '', undefined]) assert.equal(isModelSignInError(m), false, String(m))
})

const owner = 'did:plc:owner'
const pausesOf = (s: State) => s.routinePauses
const stateWith = (): State => ({
  pds: 'http://pds.invalid',
  runners: {},
  agents: {
    finch: { name: 'finch', owner, agent: { handle: 'finch.test', did: 'did:plc:finch', password: '' }, space: 's1' } as State['agents'][string],
    kremlin: { name: 'kremlin', displayName: 'Kremlin', owner, agent: { handle: 'kremlin.test', did: 'did:plc:kremlin', password: '' }, space: 's2' } as State['agents'][string],
    other: { name: 'other', owner: 'did:plc:someone', agent: { handle: 'other.test', did: 'did:plc:other', password: '' }, space: 's3' } as State['agents'][string],
  },
})

test('counts in a row, pauses, one card per agent and provider, and clears', () => {
  const s = stateWith()
  assert.equal(PAUSE_AFTER, 3)
  assert.equal(countFailure(s, 'finch', 'r1'), 1)
  assert.equal(countFailure(s, 'finch', 'r1'), 2)
  // A run that works starts the count over.
  clearFailures(s, 'finch', 'r1')
  assert.equal(pausesOf(s), undefined, 'nothing left behind')
  for (let i = 0; i < 3; i++) countFailure(s, 'finch', 'r1')
  assert.equal(s.routinePauses?.finch?.failures?.r1, 3)
  markPaused(s, 'finch', 'r1', { provider: 'openai-codex', at: '2026-12-10T00:00:00Z' })
  markPaused(s, 'finch', 'r2', { provider: 'openai-codex', at: '2026-12-10T00:00:00Z', auth: 'abc' })
  markPaused(s, 'kremlin', 'r9', { provider: 'openai-codex', at: '2026-12-10T00:00:00Z' })
  markPaused(s, 'other', 'r5', { provider: 'openai-codex', at: '2026-12-10T00:00:00Z' })
  assert.equal(s.routinePauses?.finch?.failures, undefined, 'a pause ends the count')
  assert.deepEqual(pausedRoutines(s, 'finch', 'openai-codex').map(([k]) => k), ['r1', 'r2'])
  assert.deepEqual(pausedRoutines(s, 'finch', 'xai'), [])
  assert.equal(tracked(s, 'finch', 'r2'), true)
  const cards = pauseCards(s, owner)
  assert.deepEqual(cards, [
    { agent: 'finch', agentName: 'finch', provider: 'openai-codex', connection: 'ChatGPT', routines: 2 },
    { agent: 'kremlin', agentName: 'Kremlin', provider: 'openai-codex', connection: 'ChatGPT', routines: 1 },
  ])
  const html = inboxPage({ items: [], paused: cards, now: Date.now() }).body
  assert.equal(html.match(/routines are paused/g)?.length, 2)
  assert.match(html, /finch’s routines are paused/)
  assert.match(html, /<a class="yes k-btn" href="\/settings\/models">Reconnect ChatGPT<\/a>/)
  assert.doesNotMatch(html, /Inbox zero/)
  clearRoutine(s, 'finch', 'r1')
  clearRoutine(s, 'finch', 'r2')
  assert.equal(tracked(s, 'finch', 'r2'), false)
  assert.deepEqual(pauseCards(s, owner).map((c) => c.agent), ['kremlin'])
  clearRoutine(s, 'kremlin', 'r9')
  clearRoutine(s, 'other', 'r5')
  assert.equal(pausesOf(s), undefined)
})

test('a sign-in fingerprint tells a new sign-in from the one that failed', () => {
  assert.equal(authFingerprint(undefined), undefined)
  const a = authFingerprint({ auth: { apiKey: 'one' }, source: 'OAuth' })
  assert.equal(a, authFingerprint({ auth: { apiKey: 'one' }, source: 'other label' }))
  assert.notEqual(a, authFingerprint({ auth: { apiKey: 'two' } }))
  assert.equal(connectionName('openai-codex'), 'ChatGPT')
  assert.equal(connectionName('xai'), 'Grok')
  assert.equal(connectionName('custom-abc'), 'your model server')
})
