// Volume size on /admin: each owner's sandbox volume (measured, stored on billing) and the host disk on the control room.

import assert from 'node:assert/strict'
import os from 'node:os'
import test from 'node:test'
import { adminPage, sizeText } from '../src/admin.ts'
import { VOLUME_MEASURE_MS, volumeMeasureDue } from '../src/billing.ts'
import { controlRoomPage } from '../src/control-room.ts'
import { diskOf } from '../src/routes/admin-control.ts'

const owner = { did: 'did:plc:a', handle: 'a.test', createdAt: '2026-12-01T00:00:00Z', spentUsd: 0, agents: [] }
const body = (p: { body: string | Buffer }) => String(p.body)

test('sizes read in the units the volume is sold in', () => {
  assert.equal(sizeText(0), '0 KB')
  assert.equal(sizeText(12_400_000), '12 MB')
  assert.equal(sizeText(1_234_000_000), '1.2 GB')
  assert.equal(sizeText(10e9), '10.0 GB')
})

test('a live volume is measured when never measured or measured over VOLUME_MEASURE_MS ago', () => {
  const now = Date.parse('2026-12-14T12:00:00Z')
  const sandbox = { id: 'comp', status: 'active' }
  assert.equal(volumeMeasureDue({ sandbox }, now), true)
  assert.equal(volumeMeasureDue({ sandbox, volumeUsage: { bytes: 1, at: new Date(now - 60_000).toISOString() } }, now), false)
  assert.equal(volumeMeasureDue({ sandbox, volumeUsage: { bytes: 1, at: new Date(now - VOLUME_MEASURE_MS).toISOString() } }, now), true)
  assert.equal(volumeMeasureDue({ sandbox: { id: 'sub', status: 'canceled' } }, now), false, 'no live volume')
  assert.equal(volumeMeasureDue(undefined, now), false)
})

test('the owner row shows volume used / limit, a dash before the first measurement, nothing without a volume', () => {
  const measured = body(adminPage({ sandboxes: true, openInvites: 0, owners: [{ ...owner, sandbox: 'given', volumeSize: { bytes: 2_500_000_000, at: '2026-12-14T08:00:00.000Z', limitBytes: 10e9 } }] }))
  assert.match(measured, /Volume: 2\.5 GB \/ 10\.0 GB/)
  assert.match(measured, /title="Measured 2026-12-14 08:00 UTC"/)
  const unmeasured = body(adminPage({ sandboxes: true, openInvites: 0, owners: [{ ...owner, sandbox: 'given', volumeSize: { limitBytes: 10e9 } }] }))
  assert.match(unmeasured, /Volume: — \/ 10\.0 GB/)
  const none = body(adminPage({ sandboxes: true, openInvites: 0, owners: [owner] }))
  assert.doesNotMatch(none, /Volume: /)
})

test('the control room shows the host disk', async () => {
  const disk = await diskOf(os.tmpdir())
  assert.ok(disk && disk.totalBytes > 0 && disk.usedBytes <= disk.totalBytes)
  assert.equal(await diskOf('/no/such/dir/here'), undefined)
  const live = { activeRuns: 0, approvalsWaiting: 0, computersOnline: 0, computers: 0, tasks: 0, bootedAt: 0 }
  const html = body(controlRoomPage({ usage: {}, events: [], runs: [], live: { ...live, disk: { usedBytes: 1_200_000_000, totalBytes: 5e9 } } }))
  assert.match(html, /1\.2 GB<span class="muted"> \/ 5\.0 GB<\/span>/)
  assert.match(html, /host disk used/)
  assert.doesNotMatch(body(controlRoomPage({ usage: {}, events: [], runs: [], live })), /host disk used/)
})
