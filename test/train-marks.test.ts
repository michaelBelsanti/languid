import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { test } from 'node:test'
import { Lexicons } from '@atproto/lexicon'
import { SpaceRepo, type Actor } from '../src/atproto/space.ts'
import { Session, XrpcError } from '../src/atproto/xrpc.ts'
import { memoryCid, MemorySpace } from '../src/memory-space.ts'
import { NSID, PUBLIC_COLLECTIONS, spaceAgentLexicon } from '../src/records.ts'
import { isRkey } from '../src/safe-id.ts'
import { formatSpaceUri } from '../src/space-uri.ts'
import { addMark, getTraceMark, loadMarks, setTraceMark } from '../src/train-eval.ts'
import { skipWithoutStack } from './stack.ts'

const did = 'did:plc:owner'
const space = formatSpaceUri({ spaceDid: did, spaceType: NSID.spaceAgent, skey: 'fern.holdout' })
const at = '2026-12-10T00:00:00.000Z'
const through = { uri: formatSpaceUri({ spaceDid: did, spaceType: NSID.spaceAgent, skey: 'fern', authorDid: 'did:plc:fern', collection: NSID.message, rkey: 'm' }), cid: memoryCid('m') }
const legacy = (marks: unknown[]) => new MemorySpace({ did, space, records: [{ collection: NSID.trainMarks, rkey: 'self', value: { marks } }] })
const individual = (owner: MemorySpace) => owner.list().filter((r) => r.collection === NSID.trainMark)
const lex = new Lexicons([NSID.trainMark, NSID.trainMarks, 'ai.languid.conversation.defs'].map((id) => JSON.parse(fs.readFileSync(new URL(`../lexicons/${id}.json`, import.meta.url), 'utf8'))))

test('a legacy read is read-only; the first training write moves each identity once, the latest answer winning', async () => {
  const saved = [
    { ref: 'thread', standard: 'standard:voice', note: 'old', at },
    { ref: 'thread', eval: 'eval:voice', note: 'new', at },
    { ref: 'thread', kind: 'good', at },
    { ref: 'wake', kind: 'silent', at },
    { ref: 'thread', standard: 'standard:length', at },
  ]
  const owner = legacy(saved)
  assert.deepEqual(await loadMarks(owner, space), [saved[1], saved[2], saved[3], { ref: 'thread', eval: 'eval:length', at }])
  assert.equal(owner.writes, 0)
  assert.equal(await addMark(owner, space, 'thread', 'x'.repeat(700), 'bad', 'standard:voice'), 4)
  const archived = owner.list().find((r) => r.collection === NSID.trainMarks)!
  assert.deepEqual(archived.value.marks, saved)
  assert.equal(archived.value.migratedCount, 4)
  for (const r of owner.list()) lex.assertValidRecord(r.collection, r.value)
  const voice = individual(owner).find((r) => r.value.eval === 'eval:voice')!
  assert.equal(voice.value.note, 'x'.repeat(500))
  assert.equal(voice.value.kind, undefined)
  assert.ok(!('standard' in voice.value))
  const n = owner.writes
  assert.equal(await addMark(owner, space, 'thread', undefined, 'good', 'eval:voice'), 4)
  assert.equal(owner.writes, n + 1, 'once moved, a change writes only its own record')
  assert.equal(individual(owner).find((r) => r.rkey === voice.rkey)?.value.kind, 'good')
  await new SpaceRepo(owner, space).delete(NSID.trainMark, voice.rkey)
  assert.equal((await loadMarks(owner, space)).length, 3)
  assert.equal(await addMark(owner, space, 'next'), 4)
  assert.ok(!(await loadMarks(owner, space)).some((m) => m.eval === 'eval:voice'), 'the archived answer stays deleted')
})

test('an individual answer takes precedence during read-through and is never replaced by an old snapshot', async () => {
  const owner = new MemorySpace({ did, space })
  await addMark(owner, space, 'thread', 'newer', 'good')
  const [answer] = individual(owner)
  await new SpaceRepo(owner, space).put(NSID.trainMarks, 'self', { marks: [{ ref: 'thread', note: 'old', at }, { ref: 'wake', at }] })
  assert.equal((await loadMarks(owner, space)).find((m) => m.ref === 'thread')?.kind, 'good')
  assert.equal(await addMark(owner, space, 'new'), 3)
  assert.deepEqual(individual(owner).find((r) => r.rkey === answer.rkey), answer)
})

test('a lost batch response resumes at its durable cursor, preserving later edits and deletes; no rolling limit', async () => {
  const owner = legacy(Array.from({ length: 500 }, (_, i) => ({ ref: `r${i}`, at })))
  const interrupted: Actor = { did, call: async (nsid, opts) => {
    const result = await owner.call(nsid, opts)
    if (nsid.endsWith('.applyWrites')) throw new Error('response lost')
    return result
  } }
  await assert.rejects(addMark(interrupted, space, 'new'), /response lost/)
  assert.ok(individual(owner).length > 0 && individual(owner).length < 500)
  assert.equal((await loadMarks(owner, space)).length, 500)
  const repo = new SpaceRepo(owner, space)
  const [gone, changed] = individual(owner)
  await repo.delete(NSID.trainMark, gone.rkey)
  await repo.put(NSID.trainMark, changed.rkey, { ...changed.value, kind: 'good' })
  assert.deepEqual(await Promise.all([addMark(owner, space, 'new'), addMark(owner, space, 'another')]), [500, 501])
  assert.equal(individual(owner).length, 501)
  const marks = await loadMarks(owner, space)
  assert.equal(marks.length, 501)
  assert.ok(!marks.some((m) => m.ref === gone.value.ref))
  assert.equal(marks.find((m) => m.ref === changed.value.ref)?.kind, 'good')
  assert.ok(marks.some((m) => m.ref === 'r499'))
})

test('keys include the complete ref and eval, and reads and counts follow every page', async () => {
  const owner = new MemorySpace({ did, space })
  const ref = `at://did:plc:writer/wake/${'a'.repeat(260)}`
  const inputs = [[ref, 'eval:a'], [ref, 'eval:b'], [ref + ':eval:a'], [ref + '1'], [ref + '2'], ['a:eval:b', 'eval:c'], ['a', 'eval:b:eval:c']]
  for (const [r, check] of inputs) await addMark(owner, space, r, undefined, 'bad', check)
  assert.equal(owner.list().length, inputs.length)
  assert.ok(individual(owner).every((r) => isRkey(r.rkey)))
  let pages = 0
  const paged: Actor = { did, call: (nsid, opts) => {
    if (!nsid.endsWith('.listRecords')) return owner.call(nsid, opts)
    pages++
    return owner.call(nsid, { params: { ...opts?.params, limit: 2 } })
  } }
  assert.equal((await loadMarks(paged, space)).length, inputs.length)
  assert.ok(pages >= 4)
  assert.equal(await addMark(paged, space, ref, undefined, 'silent', 'eval:a'), inputs.length)
  assert.equal(individual(owner).length, inputs.length)
  assert.equal((await loadMarks(owner, space)).filter((m) => m.kind === 'silent').length, 1)
})

test('the trace-only path touches one mark, not validation for the same thread; setting and removing are idempotent', async () => {
  const owner = new MemorySpace({ did, space })
  await addMark(owner, space, 't', 'episode')
  const [raw] = individual(owner)
  const traceOnly: Actor = { did, call: (nsid, opts) => {
    assert.ok(!nsid.endsWith('.listRecords'))
    const args = (opts?.body ?? opts?.params) as { space: string; repo: string; collection: string }
    assert.deepEqual([args.space, args.repo, args.collection], [space, did, NSID.trainMark])
    return owner.call(nsid, opts)
  } }
  assert.equal(await getTraceMark(traceOnly, space, 't'), undefined)
  const first = await setTraceMark(traceOnly, space, 't', through, 'keep')
  assert.ok(first)
  assert.deepEqual(await getTraceMark(traceOnly, space, 't'), { ref: 't', kind: 'good', through, note: 'keep', at: first.at })
  const trace = individual(owner).find((r) => r.rkey !== raw.rkey)!
  lex.assertValidRecord(NSID.trainMark, trace.value)
  const n = owner.writes
  assert.deepEqual(await setTraceMark(traceOnly, space, 't', through, 'keep'), first)
  assert.equal(owner.writes, n)
  const updated = { ...through, cid: memoryCid('edit') }
  await setTraceMark(traceOnly, space, 't', updated)
  assert.deepEqual((await getTraceMark(traceOnly, space, 't'))?.through, updated)
  assert.equal(individual(owner).length, 2)
  assert.equal(individual(owner).find((r) => r.rkey === trace.rkey)?.value.note, undefined)
  assert.deepEqual(await loadMarks(owner, space), [{ ref: 't', note: 'episode', at: raw.value.at }])
  assert.equal(await addMark(owner, space, 'other'), 2, 'trace excluded from counts too')
  await setTraceMark(traceOnly, space, 't', null)
  const afterDelete = owner.writes
  await setTraceMark(traceOnly, space, 't', null)
  assert.equal(owner.writes, afterDelete)
  assert.equal(await getTraceMark(traceOnly, space, 't'), undefined)
  assert.deepEqual(individual(owner).find((r) => r.rkey === raw.rkey), raw)
})

test('old scopes can read the untouched snapshot, never write it or silently substitute it after migration', async () => {
  const saved = [{ ref: 'old', at }]
  const owner = legacy(saved)
  const old: Actor = { did, call: async (nsid, opts) => {
    if (opts?.params?.collection === NSID.trainMarks) return owner.call(nsid, opts)
    throw new XrpcError(nsid, 403, 'ScopeMissingError')
  } }
  assert.deepEqual(await loadMarks(old, space), saved)
  await assert.rejects(addMark(old, space, 'new'), /ScopeMissingError/)
  await assert.rejects(setTraceMark(old, space, 't', through), /ScopeMissingError/)
  assert.equal(owner.writes, 0)
  const readOnly: Actor = { did, call: async (nsid, opts) => {
    if (opts?.body) throw new XrpcError(nsid, 403, 'ScopeMissingError')
    return owner.call(nsid, opts)
  } }
  await assert.rejects(addMark(readOnly, space, 'new'), /ScopeMissingError/)
  assert.deepEqual(await loadMarks(owner, space), saved)
  assert.equal(await addMark(owner, space, 'new'), 2)
  await assert.rejects(loadMarks(old, space), /ScopeMissingError/)
  const broken: Actor = { did, call: async (nsid) => { throw new XrpcError(nsid, 502, 'BadGateway') } }
  await assert.rejects(loadMarks(broken, space), /BadGateway/)
  await assert.rejects(getTraceMark(broken, space, 't'), /BadGateway/)
})

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('the PDS applies the move atomically in the owner’s private holdout, not the public repo', { skip: skipWithoutStack(up) }, async (t) => {
  const { createAccount, deleteAccount, openAgentSpace, agentSpaceRef } = await import('../src/manager.ts')
  for (const id of [NSID.trainMarks, NSID.trainMark]) {
    assert.ok(spaceAgentLexicon().defs.main.collections.includes(id))
    assert.ok(!PUBLIC_COLLECTIONS.includes(id))
  }
  const account = await createAccount(pds, `marks${randomBytes(4).toString('hex')}.test`)
  t.after(() => deleteAccount(pds, account.did))
  const owner = await Session.login(pds, account.did, account.password)
  const holdout = agentSpaceRef(owner.did, 'fern.holdout')
  assert.deepEqual(await loadMarks(owner, holdout), [])
  assert.equal(await getTraceMark(owner, holdout, 't'), undefined)
  await openAgentSpace(owner, 'fern.holdout', [owner.did])
  const repo = new SpaceRepo(owner, holdout)
  await repo.put(NSID.trainMarks, 'self', { marks: [{ ref: 't', standard: 'standard:voice', at }] })
  assert.equal(await addMark(owner, holdout, 'new'), 2)
  await setTraceMark(owner, holdout, 't', through)
  assert.deepEqual((await getTraceMark(owner, holdout, 't'))?.through, through)
  assert.equal((await repo.list(NSID.trainMark)).length, 3)
  assert.equal((await loadMarks(owner, holdout))[0].eval, 'eval:voice')
  await setTraceMark(owner, holdout, 't', null)
  assert.equal((await repo.list(NSID.trainMark)).length, 2)
  const publicRepo = await owner.call('com.atproto.repo.listRecords', { params: { repo: owner.did, collection: NSID.trainMark } })
  assert.deepEqual(publicRepo.records, [])
})
