import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lanOrigin } from '../src/server.ts'

test('a LAN address counts only on a self-hosted install, never on Fly', () => {
  assert.equal(lanOrigin({ LANGUID_SELFHOST: '1', LANGUID_LAN_URL: 'http://192.168.1.5:2590/' }), 'http://192.168.1.5:2590')
  assert.equal(lanOrigin({ LANGUID_LAN_URL: 'http://192.168.1.5:2590' }), undefined)
  assert.equal(lanOrigin({ LANGUID_SELFHOST: '1', FLY_APP_NAME: 'x', LANGUID_LAN_URL: 'http://192.168.1.5:2590' }), undefined)
  assert.equal(lanOrigin({ LANGUID_SELFHOST: '1', LANGUID_LAN_URL: 'ftp://192.168.1.5' }), undefined)
  assert.equal(lanOrigin({ LANGUID_SELFHOST: '1', LANGUID_LAN_URL: 'not a url' }), undefined)
  assert.equal(lanOrigin({ LANGUID_SELFHOST: '1' }), undefined)
})
