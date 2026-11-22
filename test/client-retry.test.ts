import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ATTEMPT_HEADER, clientLabel, CLIENT_HEADER, parseClient, parseRetried, RETRIED_HEADER, RetryLedger, tracked } from '../src/client-retry.ts'
import { XrpcError } from '../src/atproto/xrpc.ts'

test('Languid-Retried and Languid-Client parse strictly', () => {
  assert.deepEqual(parseRetried('3;12000;ai.languid.model.stream'), { attempts: 3, waitMs: 12000, route: 'ai.languid.model.stream' })
  assert.deepEqual(parseRetried(' 2 ; 250 '), { attempts: 2, waitMs: 250 })
  assert.deepEqual(parseRetried('2;250;<script>'), { attempts: 2, waitMs: 250 }, 'a bad route is dropped')
  for (const bad of [undefined, '', 'x;1', '0;1', '2;-1', '2.5;1', '99999;1', `2;${8 * 24 * 3600_000}`, 'a'.repeat(300)]) assert.equal(parseRetried(bad), undefined, String(bad))
  assert.deepEqual(parseClient('cli/client-6.1+abc (darwin)'), { kind: 'cli', version: 'client-6.1+abc', platform: 'darwin' })
  assert.deepEqual(parseClient('runner'), { kind: 'runner' })
  assert.equal(parseClient('Mozilla/5.0 (X11; Linux)'), undefined)
  assert.equal(clientLabel('chat', '0ab12', 'linux'), 'chat/0ab12 (linux)')
  assert.equal(clientLabel('chat', 'bad version', 'linux'), 'chat (linux)')
})

test('a ledger counts unanswered tries and reports them on the next request, then clears', () => {
  let now = 1000
  const l = new RetryLedger('cli (darwin)', { clock: () => now })
  assert.deepEqual(l.headers(), { [CLIENT_HEADER]: 'cli (darwin)' })
  l.failed('ai.languid.model.stream')
  now += 5000
  l.failed('ai.languid.agent.describe')
  now += 2500
  const h = l.headers()
  assert.equal(h[ATTEMPT_HEADER], '3')
  assert.equal(h[RETRIED_HEADER], '3;7500;ai.languid.model.stream', 'the first route that failed')
  l.answered()
  assert.equal(l.headers()[RETRIED_HEADER], undefined)
  assert.ok(RetryLedger.unanswered(new TypeError('fetch failed')))
  assert.ok(!RetryLedger.unanswered(Object.assign(new Error('stopped'), { name: 'AbortError' })))
  assert.ok(RetryLedger.unanswered(undefined, 503) && !RetryLedger.unanswered(undefined, 500))
})

test('the CLI ledger survives the command that timed out', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'languid-retry-')), 'retries.json')
  let now = 1000
  new RetryLedger('cli', { file, clock: () => now }).failed('_health')
  now += 3000
  const next = new RetryLedger('cli', { file, clock: () => now })
  assert.equal(next.headers()[RETRIED_HEADER], '2;3000;_health')
  next.answered()
  assert.ok(!fs.existsSync(file))
  // A day-old report says nothing about now.
  new RetryLedger('cli', { file, clock: () => now }).failed('_health')
  now += 25 * 3600_000
  assert.equal(new RetryLedger('cli', { file, clock: () => now }).headers()[RETRIED_HEADER], undefined)
})

test('tracked: thrown network errors and 502-504 count; any other answer clears', async () => {
  const l = new RetryLedger('runner')
  await assert.rejects(tracked(l, 'ai.languid.runner.poll', async () => { throw new TypeError('fetch failed') }))
  await tracked(l, 'ai.languid.runner.poll', async () => ({ status: 503 }), (r) => r.status)
  let sent: Record<string, string> = {}
  await assert.rejects(tracked(l, 'ai.languid.agent.describe', async (h) => { sent = h; throw new XrpcError('x', 404, 'NotFound') }))
  assert.equal(sent[ATTEMPT_HEADER], '3')
  assert.equal(l.headers()[ATTEMPT_HEADER], undefined, 'a 404 is an answer')
  assert.deepEqual(await tracked(undefined, 'x', async (h) => h), {}, 'no ledger, no headers')
})
