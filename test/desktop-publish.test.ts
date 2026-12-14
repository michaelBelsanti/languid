import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { test } from 'node:test'
import * as dag from '@ipld/dag-cbor'
import { CID } from 'multiformats/cid'
import { sha256 } from 'multiformats/hashes/sha2'
import { manifestFor, plan } from '../scripts/desktop-publish.ts'

// Ephemeral publisher. No signing key, service credentials, or network access in tests.
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const read = (file: string) => Buffer.from(`archive: ${file}`)
const signed = (version: string) => manifestFor(version, read, publicKey, b => sign(null, b, privateKey).toString('base64'))
const version = '0.0.9'
const m = signed(version)
const commit = 'a'.repeat(40)

test('release.software uses raw CIDv1 SHA-256, signed version, target and bytes', async () => {
  assert.deepEqual(m.artifacts.map(a => a.target), [
    { os: 'macos', architectures: ['arm64'] }, { os: 'linux', architectures: ['amd64'] }, { os: 'windows', architectures: ['amd64'] },
  ])
  for (const a of m.artifacts) {
    assert.equal(a.cid, CID.createV1(0x55, await sha256.digest(read(a.fileName))).toString())
  }
  const reuse = (_: Buffer, i: number) => m.artifacts[i].metadata[0].signature
  assert.deepEqual(manifestFor(version, read, publicKey, reuse), m)
  assert.throws(() => manifestFor('0.0.10', read, publicKey, reuse), /bad signature/)
  assert.throws(() => manifestFor(version, () => Buffer.from('tampered'), publicKey, reuse), /bad signature/)
  assert.throws(() => manifestFor(version, read, publicKey, (b, i) => reuse(b, (i+1)%3)), /bad signature/)
  assert.throws(() => manifestFor(version, read, generateKeyPairSync('ed25519').publicKey, reuse), /bad signature/)
  assert.throws(() => signed('00.1.2'))
})

test('one transaction, immutable manifest and version, idempotent retry, forward-only latest', async () => {
  const writes = await plan(version, m, async () => null, commit)
  assert.equal((writes[2].value as Record<string, unknown>).changelog,
    `https://tangled.org/cameron.stream/languid/blob/${commit}/desktop/CHANGELOG.md#009`)
  assert.deepEqual(writes.map(w => w.collection), ['project','manifest','version','channel'].map(k => `software.release.${k}`))
  assert(writes.every(w => w.$type === 'com.atproto.repo.applyWrites#create'))
  const repo = new Map<string, {uri: string; cid: string; value: Record<string, unknown>}>()
  for (const { collection, rkey, value } of writes) {
    const uri = `${m.project.split('/software.release.')[0]}/${collection}/${rkey}`
    const cid = CID.createV1(dag.code, await sha256.digest(dag.encode(value))).toString()
    repo.set(`${collection}/${rkey}`, { uri, cid, value: { ...value } })
  }
  const lookup = async (kind: string, key: string) => repo.get(`software.release.${kind}/${key}`) ?? null
  assert.equal((writes[3].value as { version: { cid: string } }).version.cid, (await lookup('version', `languid-desktop:${version}`))?.cid)
  assert.deepEqual(await plan(version, m, lookup, commit), [])
  await assert.rejects(plan(version, m, lookup, 'b'.repeat(40)), /changelog/)
  await assert.rejects(plan(version, signed('0.0.10'), lookup, commit), /different bytes/)
  await assert.rejects(plan('0.0.8', signed('0.0.8'), lookup, commit), /rollback/)
  const next = await plan('0.0.10', signed('0.0.10'), lookup, commit)
  assert.deepEqual(next.map(w => w.$type.split('#')[1]), ['create','create','update'])
  assert.equal(next[2].rkey, 'languid-desktop:latest')
  const original = await lookup('project', 'languid-desktop')
  original!.value.renamedTo = 'at://other'
  await assert.rejects(plan(version, m, lookup, commit), /rename/)
})
