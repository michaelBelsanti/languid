// SpaceRepo.listFrom: a collection's records from one rkey on, read newest first and stopping at the first
// older page, so a run's eval results don't mean reading every result the agent has.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SpaceRepo } from '../src/atproto/space.ts'

/** A listRecords that serves `rkeys` in the given order, `limit` at a time, counting pages. */
function fake(rkeys: string[]) {
  const seen = { pages: 0 }
  const session = {
    did: 'did:plc:me',
    call: async (_nsid: string, { params }: { params: { cursor?: string; limit: number } }) => {
      seen.pages++
      const at = Number(params.cursor ?? 0)
      const records = rkeys.slice(at, at + params.limit).map((rkey) => ({ collection: 'c', rkey, cid: 'x', value: { rkey } }))
      return { records, ...(at + params.limit < rkeys.length ? { cursor: String(at + params.limit) } : {}) }
    },
  }
  return { repo: new SpaceRepo(session as never, 'at://space'), seen }
}

const keys = Array.from({ length: 50 }, (_, i) => `3n${String(i).padStart(4, '0')}`)

test('listFrom stops at the first page that reaches older records', async () => {
  const { repo, seen } = fake([...keys].reverse())
  const got = await repo.listFrom('c', keys[45], 3)
  assert.deepEqual(got.map((r) => r.rkey), keys.slice(45))
  assert.equal(seen.pages, 2)
})

test('listFrom reads everything when the pages are not newest first', async () => {
  const { repo, seen } = fake(keys)
  const got = await repo.listFrom('c', keys[45], 3)
  assert.deepEqual(got.map((r) => r.rkey), keys.slice(45))
  assert.equal(seen.pages, 17)
})
