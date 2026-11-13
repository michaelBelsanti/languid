import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

test('saved approvals: allow, keep other state, revoke', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-approvals-'))
  process.env.LANGUID_HOME = dir
  try {
    const { allowAlways, isAllowed, listRules, revoke } = await import('../src/approvals.ts')
    const { loadState, saveState } = await import('../src/state.ts')
    saveState({ ...loadState(), defaultAgent: 'scout' })

    const bash = { agent: 'scout', machine: 'desk', tool: 'bash' }
    assert.equal(isAllowed(loadState(), bash), false)
    allowAlways(bash)
    allowAlways(bash) // idempotent
    allowAlways({ agent: 'scout', machine: 'desk', tool: 'edit' })
    allowAlways({ agent: 'scout', machine: 'fly', tool: 'bash' })
    const s = loadState()
    assert.equal(s.defaultAgent, 'scout', 'other state survives')
    assert.equal(isAllowed(s, bash), true)
    assert.equal(isAllowed(s, { agent: 'other', machine: 'desk', tool: 'bash' }), false, 'rules are per agent')
    assert.equal(isAllowed(s, { agent: 'scout', machine: 'desk', tool: 'write' }), false, 'and per tool')
    assert.equal(listRules(s, 'scout').length, 3)

    revoke('scout', 'desk', 'bash')
    assert.equal(isAllowed(loadState(), bash), false)
    assert.equal(listRules(loadState(), 'scout').length, 2)
    revoke('scout', 'fly')
    assert.deepEqual(listRules(loadState(), 'scout').map((r) => r.machine), ['desk'])
    revoke('scout')
    assert.equal(loadState().approvals?.scout, undefined)
    assert.equal(fs.statSync(path.join(dir, 'state.json')).mode & 0o777, 0o600)
  } finally {
    delete process.env.LANGUID_HOME
    fs.rmSync(dir, { recursive: true })
  }
})
