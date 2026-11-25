// Space URIs in the alpha (at://<did>/space/...) and new (at:space/<did>/...) forms.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatSpaceUri, inSpace, isSpaceUri, parseSpaceUri, SPACE_URI_FORM, sameSpaceUri, spaceDidOf, spaceRefOf } from '../src/space-uri.ts'

const did = 'did:plc:owner123'
const agent = 'did:plc:agent456'
const space = { spaceDid: did, spaceType: 'ai.languid.space.agent', skey: 'nova' }
const record = { ...space, authorDid: agent, collection: 'ai.languid.block', rkey: '3kabc' }

const alphaRef = `at://${did}/space/ai.languid.space.agent/nova`
const newRef = `at:space/${did}/ai.languid.space.agent/nova`
const alphaRec = `${alphaRef}/${agent}/ai.languid.block/3kabc`
const newRec = `${newRef}/${agent}/ai.languid.block/3kabc`

test('parses space refs in both forms', () => {
  assert.deepEqual(parseSpaceUri(alphaRef), space)
  assert.deepEqual(parseSpaceUri(newRef), space)
  assert.deepEqual(parseSpaceUri(`${newRef}/`), space)
})

test('parses records, member repos and collections in both forms', () => {
  assert.deepEqual(parseSpaceUri(alphaRec), record)
  assert.deepEqual(parseSpaceUri(newRec), record)
  assert.deepEqual(parseSpaceUri(`${newRef}/${agent}`), { ...space, authorDid: agent })
  assert.deepEqual(parseSpaceUri(`${alphaRef}/${agent}/ai.languid.block`), { ...space, authorDid: agent, collection: 'ai.languid.block' })
})

test('rejects garbage and public AT URIs', () => {
  for (const s of [
    undefined,
    42,
    '',
    'at:space/',
    'at:space/did:plc:x',
    'at://did:plc:x/space',
    'at://did:plc:x/space/type',
    `at://${did}/ai.languid.block/3kabc`,
    `at://${did}`,
    'at://example.com/space/t/k',
    'at:space/notadid/t/k',
    `${newRec}/extra`,
    `${newRef}//c`,
    'https://example.com/space/t/k',
    `${newRef}?x=1`,
  ]) {
    assert.equal(parseSpaceUri(s), undefined, String(s))
    assert.equal(isSpaceUri(s), false, String(s))
  }
})

test('formats in either form; alpha is the default for now', () => {
  assert.equal(SPACE_URI_FORM, 'alpha')
  assert.equal(formatSpaceUri(space), alphaRef)
  assert.equal(formatSpaceUri(space, 'new'), newRef)
  assert.equal(formatSpaceUri(record, 'alpha'), alphaRec)
  assert.equal(formatSpaceUri(record, 'new'), newRec)
  for (const s of [alphaRef, newRef, alphaRec, newRec]) {
    assert.equal(formatSpaceUri(parseSpaceUri(s)!, s.startsWith('at:space/') ? 'new' : 'alpha'), s)
  }
})

test('spaceRefOf, spaceDidOf, sameSpaceUri, inSpace', () => {
  assert.equal(spaceRefOf(newRec), alphaRef)
  assert.equal(spaceRefOf(alphaRec, 'new'), newRef)
  assert.equal(spaceRefOf('at://did:plc:x/col/rk'), undefined)
  assert.equal(spaceDidOf(newRec), did)
  assert.equal(spaceDidOf(alphaRef), did)
  assert.ok(sameSpaceUri(alphaRef, newRef))
  assert.ok(sameSpaceUri(alphaRec, newRec))
  assert.ok(!sameSpaceUri(alphaRef, newRec))
  assert.ok(!sameSpaceUri(alphaRef, `at:space/${did}/ai.languid.space.agent/other`))
  assert.ok(sameSpaceUri('x', 'x'))
  assert.ok(inSpace(alphaRef, newRec))
  assert.ok(inSpace(newRef, alphaRef))
  assert.ok(!inSpace(newRef, `at:space/${did}/ai.languid.space.agent/other/${agent}`))
  assert.ok(!inSpace(newRef, `at://${did}/ai.languid.block/3kabc`))
})
