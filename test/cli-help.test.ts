import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const cli = path.resolve(import.meta.dirname, '../src/cli.ts')

test('logged-out client help omits admin commands but explicit admin help remains available', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-help-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8', env: { ...process.env, LANGUID_HOME: home },
  })
  for (const args of [[], ['--help'], ['unknown', '--help']]) {
    const result = run(...args)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /languid login/)
    assert.doesNotMatch(result.stdout, /languid admin/)
  }
  const invalid = run('--not-an-option')
  assert.equal(invalid.status, 2, invalid.stderr)
  assert.match(invalid.stderr, /languid login/)
  assert.doesNotMatch(invalid.stderr, /languid admin/)

  const admin = run('admin', '--help')
  assert.equal(admin.status, 0, admin.stderr)
  assert.match(admin.stdout, /languid admin owners/)
  assert.match(admin.stdout, /languid admin publish-lexicon/)
})
