// High-churn host runtime state in host.sqlite: WAL + FULL + busy_timeout, migration from state.json
// and legacy sidecar files, persistence across reopen, and stripping migrated keys from state.json.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { HostStore, openReadOnlyMeters, useHostStore } from '../src/host-store.ts'
import { estimateCosts, meterRun, meterStep } from '../src/meter.ts'
import { addOwnerSpend, ownerLastSeen, ownerProviderCost, ownerSpent, setOwnerLastSeen } from '../src/owners.ts'
import { keepHostStateOutOfState, loadState, saveState, type State } from '../src/state.ts'

test('host.sqlite: WAL + busy_timeout, migration from state.json + sidecars, persistence, and read-only meters', () => {
  const beforeHome = process.env.LANGUID_HOME
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-host-store-'))
  process.env.LANGUID_HOME = dir

  try {
    const legacyState: State = {
      pds: 'http://pds.test',
      agents: {},
      runners: {},
      owners: {
        'did:alice': {
          handle: 'alice.test',
          createdAt: '2026-12-01T00:00:00.000Z',
          budgetUsd: 10,
          spentUsd: 1.25,
          providerCostUsd: 1.1,
          lastSeenAt: '2026-12-10T01:00:00.000Z',
        },
      },
      meter: {
        'did:alice': {
          days: {
            '2026-12-10': {
              scout: {
                steps: 4,
                failedSteps: 0,
                runs: 1,
                wakeups: 0,
                machineRuns: 0,
                runMs: 500,
                toolCalls: { runner: 0, sandbox: 0, service: 2 },
                hosted: { calls: 4, input: 100, output: 50, cached: 20 },
                ownKey: { calls: 0, input: 0, output: 0, cached: 0 },
                transcriptionSeconds: 0,
                sandboxSeconds: 0,
              },
            },
          },
        },
      },
      chatAdmissions: {
        'at://alice/space/s1/t1': { message: 'm1', approval: 'ask' },
      },
      tasks: [
        { agent: 'scout', owner: 'did:alice', thread: 't2', parent: 't1', approval: 'ask', via: 'web', startedAt: '2026-12-10T00:00:00.000Z' },
      ],
      mcpTasks: [
        { agent: 'scout', owner: 'did:alice', thread: 't1', call: 'c1', slug: 'srv', url: 'https://mcp.example', tool: 'run', where: 'mcp', taskId: 'tk1', approval: 'ask', via: 'web', startedAt: '2026-12-10T00:00:00.000Z', nextPollAt: '2026-12-10T00:01:00.000Z', pollMs: 5000 },
      ],
      routinePauses: {
        scout: { failures: { r1: 2 } },
      },
      trainingJobs: {
        j1: { id: 'j1', kind: 'generate', agent: 'scout', owner: 'did:alice', input: {}, status: 'done', startedAt: '2026-12-10T00:00:00.000Z' },
      },
      completions: {
        comp1: { owner: 'did:alice', agent: 'scout', model: 'zai-org/GLM-5.3', speed: 'balanced', sail: 's_1', at: '2026-12-10T00:00:00.000Z', billed: false },
      },
      passwordResets: {
        'did:alice': { hash: 'abc', expiresAt: '2026-12-11T00:00:00.000Z', createdAt: '2026-12-10T00:00:00.000Z' },
      },
      accountMail: {
        since: '2026-12-01T00:00:00.000Z',
        sent: { 'did:alice': { 'credit-low': { period: '10.00', at: '2026-12-10T00:00:00.000Z' } } },
      },
      sleepPasses: {
        scout: { p1: { createdAt: '2026-12-10T02:00:00.000Z' } },
      },
    }
    saveState(legacyState)
    fs.writeFileSync(path.join(dir, 'pending-sleeps.json'), JSON.stringify([{ name: 'scout', owner: 'did:alice', hours: 24, maxUsd: 0.5, pass: 'p2' }]))
    fs.writeFileSync(path.join(dir, 'grade-queue.json'), JSON.stringify([{ name: 'scout', owner: 'did:alice', thread: 't1', startedAt: '2026-12-10T00:00:00.000Z', finishedAt: '2026-12-10T00:01:00.000Z' }]))

    const hostFile = path.join(dir, 'host.sqlite')
    const hs = new HostStore(hostFile)
    const raw = new DatabaseSync(hostFile, { readOnly: true })
    assert.equal((raw.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode, 'wal')
    raw.close()
    assert.equal(((hs as unknown as { db: DatabaseSync }).db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout, 5000)

    const loadedBefore = loadState()
    const migrated = hs.importFromState(loadedBefore, dir)
    assert.ok(migrated.some((m) => m.startsWith('meter(')))
    assert.ok(migrated.some((m) => m.startsWith('owner_counters(')))
    assert.ok(migrated.some((m) => m.startsWith('chatAdmissions(')))
    assert.ok(migrated.some((m) => m.startsWith('tasks(')))
    assert.ok(migrated.some((m) => m.startsWith('pendingSleeps(')))
    assert.ok(migrated.some((m) => m.startsWith('gradeQueue(')))
    assert.equal(fs.existsSync(path.join(dir, 'pending-sleeps.json')), false)
    assert.equal(fs.existsSync(path.join(dir, 'grade-queue.json')), false)

    useHostStore(hs)
    keepHostStateOutOfState(true)
    saveState(loadedBefore)

    const disk = loadState()
    assert.equal(disk.meter, undefined)
    assert.equal(disk.chatAdmissions, undefined)
    assert.equal(disk.tasks, undefined)
    assert.equal(disk.mcpTasks, undefined)
    assert.equal(disk.routinePauses, undefined)
    assert.equal(disk.trainingJobs, undefined)
    assert.equal(disk.completions, undefined)
    assert.equal(disk.passwordResets, undefined)
    assert.equal(disk.accountMail, undefined)
    assert.equal(disk.sleepPasses, undefined)
    assert.equal(disk.owners?.['did:alice']?.spentUsd, undefined)
    assert.equal(disk.owners?.['did:alice']?.providerCostUsd, undefined)
    assert.equal(disk.owners?.['did:alice']?.lastSeenAt, undefined)
    assert.equal(disk.owners?.['did:alice']?.budgetUsd, 10)

    // Mutate counters and meters through helpers without touching state.json.
    const stateBefore = fs.readFileSync(path.join(dir, 'state.json'), 'utf8')
    meterStep(disk, 'did:alice', 'scout', { input: 20, output: 10, cached: 5 }, new Date('2026-12-10T12:00:00.000Z'))
    meterRun(disk, 'did:alice', 'scout', { kind: 'chat', durationMs: 250 }, new Date('2026-12-10T12:00:00.000Z'))
    addOwnerSpend('did:alice', 0.25, 0.2)
    setOwnerLastSeen('did:alice', '2026-12-10T12:05:00.000Z')
    assert.equal(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'), stateBefore)

    assert.equal(ownerSpent(disk, 'did:alice'), 1.5)
    assert.equal(ownerProviderCost(disk, 'did:alice'), 1.3)
    assert.equal(ownerLastSeen(disk, 'did:alice'), '2026-12-10T12:05:00.000Z')

    hs.close()
    useHostStore(undefined)
    keepHostStateOutOfState(false)

    // Reopen + read-only meter access (for CLI `admin costs`).
    const hs2 = new HostStore(hostFile)
    try {
      assert.equal(hs2.spentUsd('did:alice'), 1.5)
      assert.equal(hs2.getMeter('did:alice')?.days['2026-12-10']?.scout?.steps, 5)
      assert.equal(hs2.getAdmission('at://alice/space/s1/t1')?.message, 'm1')
      assert.equal(hs2.getKv<{ thread: string }>('tasks', 'scout:t2')?.thread, 't2')
      const ro = openReadOnlyMeters(dir)
      const est = estimateCosts(disk, { from: '2026-12-10', to: '2026-12-11', serviceUsd: 5, pdsUsd: 0, modalUsd: 0 }, ro)
      assert.equal(est.steps, 5)
    } finally {
      hs2.close()
    }
  } finally {
    useHostStore(undefined)
    keepHostStateOutOfState(false)
    fs.rmSync(dir, { recursive: true, force: true })
    if (beforeHome === undefined) delete process.env.LANGUID_HOME
    else process.env.LANGUID_HOME = beforeHome
  }
})
