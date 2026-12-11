import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Only the service seals state.json (2026-12-10: a test run with a key sealed this computer's own state).
test('state.json: a key in the environment never seals a plain file; the service seals, and a sealed file stays sealed', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-seal-'))
  const was = { home: process.env.LANGUID_HOME, key: process.env.LANGUID_SECRET_KEY }
  t.after(() => {
    for (const [k, v] of [['LANGUID_HOME', was.home], ['LANGUID_SECRET_KEY', was.key]] as const) if (v === undefined) delete process.env[k]
    else process.env[k] = v
    fs.rmSync(dir, { recursive: true, force: true })
  })
  process.env.LANGUID_HOME = dir
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 5).toString('base64')
  const { loadState, saveState, sealStateAsService } = await import('../src/state.ts')
  const file = path.join(dir, 'state.json')
  const state = { pds: 'https://pds.example', agents: {}, runners: {}, server: { url: 'https://x.example', token: 'tok-plain' } }
  saveState(state as never)
  assert.ok(!fs.readFileSync(file, 'utf8').includes('enc:v1:'), 'a CLI or test with a key writes plain')
  sealStateAsService(true)
  saveState(state as never)
  assert.ok(fs.readFileSync(file, 'utf8').includes('enc:v1:'), 'the service seals')
  sealStateAsService(false)
  saveState(loadState())
  assert.ok(fs.readFileSync(file, 'utf8').includes('enc:v1:'), 'a sealed file stays sealed')
  assert.equal(loadState().server?.token, 'tok-plain')
})

test('a test never writes the real ~/.languid/state.json, even when the shell exports it as LANGUID_HOME', async (t) => {
  const was = process.env.LANGUID_HOME
  t.after(() => (was === undefined ? delete process.env.LANGUID_HOME : (process.env.LANGUID_HOME = was)))
  process.env.LANGUID_HOME = path.join(os.homedir(), '.languid')
  const { saveState } = await import('../src/state.ts')
  assert.throws(() => saveState({ pds: 'x', agents: {}, runners: {} } as never), /tests must set LANGUID_HOME to a directory of their own/)
  delete process.env.LANGUID_HOME
  assert.throws(() => saveState({ pds: 'x', agents: {}, runners: {} } as never), /tests must set LANGUID_HOME/)
})

test('state.json: the training account password is sealed like every other account, and a plain one seals on the next save', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-seal-'))
  const was = { home: process.env.LANGUID_HOME, key: process.env.LANGUID_SECRET_KEY }
  t.after(() => {
    for (const [k, v] of [['LANGUID_HOME', was.home], ['LANGUID_SECRET_KEY', was.key]] as const) if (v === undefined) delete process.env[k]
    else process.env[k] = v
    fs.rmSync(dir, { recursive: true, force: true })
  })
  process.env.LANGUID_HOME = dir
  process.env.LANGUID_SECRET_KEY = Buffer.alloc(32, 6).toString('base64')
  const { loadState, saveState, sealStateAsService } = await import('../src/state.ts')
  const file = path.join(dir, 'state.json')
  const training = { did: 'did:plc:training', handle: 'training.example', password: 'training-secret-pw' }
  // A file written before the fix: the training password in plain text.
  fs.writeFileSync(file, JSON.stringify({ pds: 'https://pds.example', agents: {}, runners: {}, owner: { did: 'did:plc:o', handle: 'o.example', password: 'owner-pw' }, training }))
  sealStateAsService(true)
  t.after(() => sealStateAsService(false))
  saveState(loadState())
  const disk = fs.readFileSync(file, 'utf8')
  assert.ok(!disk.includes('training-secret-pw'), 'no plaintext training password on disk')
  assert.ok(!disk.includes('owner-pw'))
  assert.equal(loadState().training?.password, 'training-secret-pw')
})
