import { test } from 'node:test'
import assert from 'node:assert/strict'
import { comailConfig, selfHostName, vapidKeys } from '../src/notify.ts'
import { colibriEnabled } from '../src/colibri.ts'

const keys = { LANGUID_VAPID_PUBLIC_KEY: 'pub', LANGUID_VAPID_PRIVATE_KEY: 'priv' }
const comail = { COMAIL_API_KEY: 'k', COMAIL_DID: 'did:plc:x' }

test('the hosted service keeps languid.ai as its senders', () => {
  assert.equal(selfHostName({ LANGUID_URL: 'https://languid.ai' }), undefined)
  assert.equal(selfHostName({ LANGUID_URL: 'https://agents.example.com', LANGUID_SELFHOST: '0' }), undefined)
  // A checkout run by hand on its own public address, without LANGUID_SELFHOST, is a self-hosted install too.
  assert.equal(selfHostName({ LANGUID_URL: 'https://agents.example.com' }), 'agents.example.com')
  assert.equal(vapidKeys(keys)?.subject, 'https://languid.ai')
  assert.equal(comailConfig(comail)?.from, 'notifications@languid.ai')
})

test("a self-hosted install sends from its own host, never languid.ai's", () => {
  const env = { LANGUID_SELFHOST: '1', LANGUID_URL: 'https://agents.example.com:8443/' }
  assert.equal(selfHostName(env), 'agents.example.com')
  assert.equal(vapidKeys({ ...env, ...keys })?.subject, 'https://agents.example.com')
  assert.equal(comailConfig({ ...env, ...comail })?.from, 'notifications@agents.example.com')
  assert.equal(comailConfig({ ...env, ...comail, COMAIL_FROM: 'me@example.org' })?.from, 'me@example.org')
  assert.equal(vapidKeys({ ...env, ...keys, LANGUID_VAPID_SUBJECT: 'mailto:me@example.org' })?.subject, 'mailto:me@example.org')
})

test('a self-hosted install on 127.0.0.1 sends no email without COMAIL_FROM, and push names no outside host', () => {
  for (const url of ['http://127.0.0.1:2590', 'http://localhost:2590', 'http://[::1]:2590', undefined]) {
    const env = { LANGUID_SELFHOST: '1', LANGUID_URL: url }
    assert.equal(selfHostName(env), null)
    assert.equal(comailConfig({ ...env, ...comail }), undefined)
    assert.equal(vapidKeys({ ...env, ...keys })?.subject, 'mailto:languid@localhost')
  }
})

test('Colibri: on by default, self-hosted installs included, and LANGUID_COLIBRI=0 turns it off', () => {
  assert.equal(colibriEnabled({}), true)
  assert.equal(colibriEnabled({ LANGUID_COLIBRI: '0' }), false)
  assert.equal(colibriEnabled({ LANGUID_SELFHOST: '1' }), true)
  assert.equal(colibriEnabled({ LANGUID_SELFHOST: '1', LANGUID_COLIBRI: '0' }), false)
  assert.equal(colibriEnabled({ LANGUID_SELFHOST: '1', LANGUID_COLIBRI: '1' }), true)
})
