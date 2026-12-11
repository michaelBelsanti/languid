// Imports go on after any restart (src/import-jobs.ts afterRestart): a deploy, a clean stop, is never counted against
// MAX_RESTARTS; only crashes are, and a job past the cap fails with a reason. No dev stack.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { afterRestart, loadImportJob, MAX_RESTARTS, newImportJob, saveImportJob } from '../src/import-jobs.ts'

let saved: string | undefined
beforeEach(() => {
  saved = process.env.LANGUID_HOME
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-import-restarts-'))
})
afterEach(() => {
  fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  if (saved === undefined) delete process.env.LANGUID_HOME
  else process.env.LANGUID_HOME = saved
})

test('a running import stopped cleanly fifty times goes on each time; a crash past the cap fails it', () => {
  const j = { ...newImportJob({ id: 'imp1', owner: 'did:plc:o', agent: 'fern', source: 'claude-code' as never }), status: 'running' as const, restarts: MAX_RESTARTS }
  saveImportJob(j)
  for (let i = 0; i < 50; i++) {
    const cur = loadImportJob('imp1')!
    saveImportJob({ ...cur, status: 'running', cleanStop: true })
    const back = afterRestart()
    assert.deepEqual(back.map((x) => x.id), ['imp1'], 'a deploy never fails it')
    const after = loadImportJob('imp1')!
    assert.equal(after.restarts, MAX_RESTARTS)
    assert.equal(after.cleanStop, undefined)
  }
  saveImportJob({ ...loadImportJob('imp1')!, status: 'running' })
  assert.deepEqual(afterRestart(), [])
  const failed = loadImportJob('imp1')!
  assert.equal(failed.status, 'failed')
  assert.match(failed.error ?? '', /kept stopping the service/)
})
