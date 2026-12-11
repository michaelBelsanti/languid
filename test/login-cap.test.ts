import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Logins } from '../src/oauth.ts'

test('one client (address or IPv6 /64) holds at most 10 sign-ins in progress; others still start theirs', async () => {
  const logins = new Logins({
    protocol: {
      metadata: () => ({}),
      authorize: async (_input, state) => new URL(`https://host.invalid/oauth/authorize?state=${state}`),
      callback: async () => {
        throw new Error('not used')
      },
      act: async () => {
        throw new Error('not used')
      },
      forget: async () => undefined,
    },
    origin: 'https://languid.example',
    allowed: () => true,
    mint: () => ({ token: 't', expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  })
  const origin = 'https://languid.example'
  for (let i = 0; i < 4; i++) logins.start(undefined, '203.0.113.7')
  for (let i = 0; i < 3; i++) await logins.startWeb(`a${i}.example.com`, origin, undefined, undefined, undefined, undefined, undefined, undefined, undefined, '203.0.113.7')
  for (let i = 0; i < 3; i++) await logins.startServer('https://pds.example.com', origin, false, undefined, '203.0.113.7')
  assert.throws(() => logins.start(undefined, '203.0.113.7'), /too many sign-ins in progress from here/)
  await assert.rejects(logins.startWeb('b.example.com', origin, undefined, undefined, undefined, undefined, undefined, undefined, undefined, '203.0.113.7'), /from here/)
  await assert.rejects(logins.startServer('https://pds.example.com', origin, true, undefined, '203.0.113.7'), /from here/)
  // Another client, and a caller that names none (sign-in from a signed-in page), still start.
  assert.ok(logins.start(undefined, '198.51.100.1').login)
  assert.ok(logins.start().login)
})
