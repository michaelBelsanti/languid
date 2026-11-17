const { test } = require('node:test')
const assert = require('node:assert')
const { spawnSync } = require('node:child_process')
test('missing file', () => assert.equal(spawnSync(process.execPath, ['wordfreq.js', 'nope']).status, 1))
