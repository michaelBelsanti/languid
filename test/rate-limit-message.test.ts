// A PDS that answers 429 reads as rate-limiting, not as the service breaking (2026-12-14: a run of deploys re-read
// cameron.stream's space on Bluesky's PDS until it refused, and the chat said "Something broke on the service").

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rateLimitMessage, XrpcError } from '../src/atproto/xrpc.ts'

test('a 429 from a PDS names the host and says to try again in a minute', () => {
  const e = new XrpcError('com.atproto.space.listRecords', 429, 'RateLimitExceeded', 'Rate Limit Exceeded')
  assert.equal(rateLimitMessage(e), 'Your account’s host is rate-limiting requests. Try again in a minute.')
  e.host = 'enoki.us-east.host.bsky.network'
  assert.equal(rateLimitMessage(e), 'enoki.us-east.host.bsky.network is rate-limiting requests. Try again in a minute.')
})

test('anything else is not a rate limit', () => {
  assert.equal(rateLimitMessage(new XrpcError('com.atproto.space.listRecords', 500, 'InternalServerError')), undefined)
  assert.equal(rateLimitMessage(new Error('429')), undefined)
  assert.equal(rateLimitMessage(undefined), undefined)
})
