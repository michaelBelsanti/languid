import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

test('old saved approvals: list them, and remove them while keeping other state', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-approvals-'))
  process.env.LANGUID_HOME = dir
  try {
    const { listRules, revoke } = await import('../src/approvals.ts')
    const { loadState, saveState } = await import('../src/state.ts')
    saveState({ ...loadState(), defaultAgent: 'scout', approvals: { scout: { desk: ['bash', 'edit'], fly: ['bash'] }, other: { desk: ['bash'] } } })

    assert.deepEqual(listRules(loadState(), 'scout').map((r) => `${r.tool} on ${r.computer}`), ['bash on desk', 'edit on desk', 'bash on fly'])
    assert.deepEqual(listRules(loadState(), 'nobody'), [])
    revoke('scout', 'desk', 'bash')
    assert.deepEqual(listRules(loadState(), 'scout').map((r) => `${r.tool} on ${r.computer}`), ['edit on desk', 'bash on fly'])
    revoke('scout', 'fly')
    assert.deepEqual(listRules(loadState(), 'scout').map((r) => r.computer), ['desk'])
    revoke('scout')
    const s = loadState()
    assert.equal(s.approvals?.scout, undefined)
    assert.equal(listRules(s, 'other').length, 1, 'rules are per agent')
    assert.equal(s.defaultAgent, 'scout', 'other state survives')
    revoke('other')
    assert.equal(loadState().approvals, undefined, 'nothing left, no field')
    assert.equal(fs.statSync(path.join(dir, 'state.json')).mode & 0o777, 0o600)
  } finally {
    delete process.env.LANGUID_HOME
    fs.rmSync(dir, { recursive: true })
  }
})

test('moving old rules: saved ones and dropped ones leave state; an error stops and keeps the rest', async () => {
  const { moveRules, listRules } = await import('../src/approvals.ts')
  let state: any = { agents: {}, runners: {}, approvals: { scout: { box: ['bash', 'edit'], gone: ['bash'] } } }
  const io = { load: () => structuredClone(state), save: (s: any) => (state = s) }
  const seen: string[] = []
  const saved = await moveRules('scout', async (computer, tool) => {
    seen.push(`${tool} on ${computer}`)
    return computer === 'gone' ? 'dropped' : 'saved'
  }, io)
  assert.equal(saved, 2)
  assert.deepEqual(seen, ['bash on box', 'edit on box', 'bash on gone'])
  assert.equal(state.approvals, undefined, 'all handled, none left')

  state = { agents: {}, runners: {}, approvals: { scout: { box: ['bash', 'edit'] } } }
  await assert.rejects(moveRules('scout', async (_c, tool) => {
    if (tool === 'edit') throw new Error('offline')
    return 'saved'
  }, io), /offline/)
  assert.deepEqual(listRules(state, 'scout').map((r) => r.tool), ['edit'], 'the failed one waits for next time')
})
