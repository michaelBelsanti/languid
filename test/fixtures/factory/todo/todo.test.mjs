import { test } from 'node:test'
import assert from 'node:assert'
import { spawnSync } from 'node:child_process'
test('unknown command', () => assert.equal(spawnSync(process.execPath, ['todo.mjs', 'x'], { env: { ...process.env, TODO_FILE: `${process.env.TMPDIR}/t.json` } }).status, 1))
