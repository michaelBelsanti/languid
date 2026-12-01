// Moving space data from a Spaces alpha PDS to the beta (src/spaces-move.ts): the pure parts. The
// whole move was rehearsed against real alpha and beta PDSes (docs/context/spaces-compat.md).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blobCids, stateInNewForm, toNewForm } from '../src/spaces-move.ts'

const alpha = 'at://did:plc:owner123/space/ai.languid.space.agent/nova'
const beta = 'at:space/did:plc:owner123/ai.languid.space.agent/nova'

test('values and state move to the at:space/ form; other URIs stay', () => {
  const value = { space: alpha, call: { uri: `${alpha}/did:plc:agent/ai.languid.tool.call/3abc`, cid: 'bafy' }, post: 'at://did:plc:x/app.bsky.feed.post/1', list: [alpha, 'plain'] }
  assert.deepEqual(toNewForm(value), { space: beta, call: { uri: `${beta}/did:plc:agent/ai.languid.tool.call/3abc`, cid: 'bafy' }, post: 'at://did:plc:x/app.bsky.feed.post/1', list: [beta, 'plain'] })
  assert.equal(stateInNewForm(JSON.stringify({ agents: { nova: { space: alpha } } })), JSON.stringify({ agents: { nova: { space: beta } } }))
  assert.equal(toNewForm(beta), beta)
})

test('blobCids finds every blob a record references', () => {
  const blob = (cid: string) => ({ $type: 'blob', ref: { $link: cid }, mimeType: 'image/png', size: 1 })
  assert.deepEqual([...blobCids({ image: blob('a'), parts: [{ image: blob('b') }, { text: 'x' }], again: blob('a') })].sort(), ['a', 'b'])
})
