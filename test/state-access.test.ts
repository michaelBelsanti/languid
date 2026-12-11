import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { stateReader } from '../src/state-access.ts'
import type { State } from '../src/state.ts'

test('stateReader: accessors read the state peek returns, without copying it', () => {
  const state = {
    pds: 'http://pds.test',
    owner: { did: 'did:plc:owner', handle: 'owner.test', password: 'pw' },
    agents: {
      a: { name: 'a', owner: 'did:plc:owner', agent: { did: 'did:plc:a', handle: 'a.test', password: 'x' }, space: 'at://a' },
      b: { name: 'b', owner: 'did:plc:other', agent: { did: 'did:plc:b', handle: 'b.test', password: 'y' }, space: 'at://b' },
    },
    runners: {},
    preferences: { 'did:plc:owner': { autoTitle: false } },
  } as unknown as State
  const reads = stateReader(() => state)
  assert.equal(reads.view(), state)
  assert.equal(reads.pds(), 'http://pds.test')
  assert.equal(reads.installOwner(), 'did:plc:owner')
  assert.equal(reads.agent('a'), state.agents.a)
  assert.equal(reads.agent('nope'), undefined)
  assert.throws(() => reads.requireAgent('nope'), /Unknown agent "nope"\. Known: a, b/)
  assert.deepEqual(reads.agentNamesOf('did:plc:owner'), ['a'])
  assert.equal(reads.agents().length, 2)
  assert.equal(reads.preferences('did:plc:owner')?.autoTitle, false)
  assert.equal(stateReader(() => ({ agents: {}, runners: {}, pds: '' }) as State).installOwner(), '')
})

// readState() decrypts and deep-copies the whole state file on every call; it is for read-modify-write
// paths only. Code that only reads uses the accessors in src/state-access.ts. Lower the ceiling when you
// move a call off readState(); raise it only for a path that writes what it read back.
const READ_STATE_CEILING = 91 // +1: editPauses writes routines paused for a model sign-in (routine-pause.ts); +1: a checkpoint's holdout gate (promoteCheckpoint; evalAgent takes State); +2: a supporter plan's tier change and Supporters listing (plansRequest); +1: training rollouts (train.sample; evalAgent takes State); +1: Training keeps its run index (editTrainingRuns); +1: changeBilling writes Familiar seats and checkouts (server.ts); +1: Billing's Remove an unused seat; +1: keepScopes writes an owner's approved OAuth scopes (scope changes); +1: a fix's two test runs (fixAgent; evalAgent takes State); +1: the examiner's baseline run (evalAgent takes State, as the Standards page's runs do); +1: password reset's write (issue, use and clear a reset link); +1: makeLinkedAgent writes the new agent entry (createLinkedAgent); +1: syncHook writes a routine's link; +1: meterRunEnd writes a finished run to the runtime meter

test(`readState() is for writes: at most ${READ_STATE_CEILING} calls in src`, () => {
  const src = path.join(import.meta.dirname, '..', 'src')
  let count = 0
  for (const f of fs.readdirSync(src, { recursive: true }) as string[]) {
    if (!f.endsWith('.ts')) continue
    count += fs.readFileSync(path.join(src, f), 'utf8').match(/\breadState\(\)/g)?.length ?? 0
  }
  assert.ok(count <= READ_STATE_CEILING, `${count} readState() calls in src (at most ${READ_STATE_CEILING}): use the read accessors in src/state-access.ts where nothing is written back`)
})

test('peekState stats the file once per turn of the event loop; saveState and the next turn see changes', async () => {
  const os = await import('node:os')
  const before = process.env.LANGUID_HOME
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-peek-'))
  try {
    const { loadState, peekState, saveState } = await import('../src/state.ts')
    const st = loadState()
    st.pds = 'http://one.test'
    saveState(st)
    assert.equal(peekState().pds, 'http://one.test')
    // Our own save shows at once.
    saveState({ ...st, pds: 'http://two.test' })
    assert.equal(peekState().pds, 'http://two.test')
    // Another process's write shows from the next turn.
    const file = path.join(process.env.LANGUID_HOME, 'state.json')
    fs.writeFileSync(file + '.x', JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), pds: 'http://three.test' }))
    fs.renameSync(file + '.x', file)
    await new Promise((r) => setImmediate(r))
    assert.equal(peekState().pds, 'http://three.test')
  } finally {
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
    if (before === undefined) delete process.env.LANGUID_HOME
    else process.env.LANGUID_HOME = before
  }
})
