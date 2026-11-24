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
const READ_STATE_CEILING = 75

test(`readState() is for writes: at most ${READ_STATE_CEILING} calls in src`, () => {
  const src = path.join(import.meta.dirname, '..', 'src')
  let count = 0
  for (const f of fs.readdirSync(src, { recursive: true }) as string[]) {
    if (!f.endsWith('.ts')) continue
    count += fs.readFileSync(path.join(src, f), 'utf8').match(/\breadState\(\)/g)?.length ?? 0
  }
  assert.ok(count <= READ_STATE_CEILING, `${count} readState() calls in src (at most ${READ_STATE_CEILING}): use the read accessors in src/state-access.ts where nothing is written back`)
})
