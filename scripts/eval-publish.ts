// Publish the community suite (evals/cases) as public records: each case as an ai.languid.eval.case keyed by its file
// name, and one ai.languid.eval.suite (rkey `community`) pinning them by CID, train cases in `cases` and the held-out
// split in `holdout` (src/eval-split.ts). Idempotent: unchanged cases aren't written, cases gone from evals/ are
// deleted, and the suite gets a new version only when a case changed. Reads only evals/ (public) and runs no trials.
//
//   just eval-publish                  # what would change, as the account below; writes nothing
//   just eval-publish --write          # publish
//
// The account: LANGUID_SUITE_HANDLE (default LANGUID_BRAND_HANDLE) with the app password LANGUID_SUITE_APP_PASSWORD,
// from the secrets source (`just secrets run -- just eval-publish`).

import { parseArgs } from 'node:util'
import { suiteRecord, SUITE_RKEY, communityFiles } from '../src/community-suite.ts'
import { same } from '../src/evals.ts'
import { resolveRepo } from '../src/atproto/identity.ts'
import { xrpc, XrpcError } from '../src/atproto/xrpc.ts'
import { NSID } from '../src/records.ts'

const { values } = parseArgs({ options: { write: { type: 'boolean', default: false }, pds: { type: 'string' }, handle: { type: 'string' } } })
const handle = values.handle ?? process.env.LANGUID_SUITE_HANDLE ?? process.env.LANGUID_BRAND_HANDLE
if (!handle) {
  console.error('no account: set LANGUID_SUITE_HANDLE (or LANGUID_BRAND_HANDLE), or pass --handle')
  process.exit(2)
}
const repo = await resolveRepo(handle, values.pds ?? process.env.LANGUID_SUITE_PDS ?? 'https://pds.languid.ai')
const files = communityFiles()

type Listed = { uri: string; cid: string; value: Record<string, unknown> }
const existing = new Map<string, Listed>()
let cursor: string | undefined
do {
  const page = await xrpc<{ records: Listed[]; cursor?: string }>(repo.pds, 'com.atproto.repo.listRecords', { params: { repo: repo.did, collection: NSID.evalCase, limit: 100, cursor } })
  for (const r of page.records) existing.set(r.uri.split('/').pop()!, r)
  cursor = page.records.length ? page.cursor : undefined
} while (cursor)

const changed = files.filter((f) => !existing.has(f.rkey) || !same(existing.get(f.rkey)!.value, f.value)).map((f) => f.rkey)
const gone = [...existing.keys()].filter((k) => !files.some((f) => f.rkey === k))
const suite = await xrpc<Listed>(repo.pds, 'com.atproto.repo.getRecord', { params: { repo: repo.did, collection: NSID.evalSuite, rkey: SUITE_RKEY } }).catch((e: unknown) => {
  if (e instanceof XrpcError && e.status === 400) return undefined
  throw e
})
console.log(`${repo.did} (${handle}) on ${repo.pds}: ${files.length} cases, ${changed.length} to write, ${gone.length} to delete; suite ${suite ? `version ${String(suite.value.version)}` : 'not published yet'}`)
for (const k of changed) console.log(`  write   ${k}`)
for (const k of gone) console.log(`  delete  ${k}`)
if (!values.write) {
  if (changed.length || gone.length || !suite) console.log('dry run: nothing written (add --write)')
  process.exit(0)
}

const password = process.env.LANGUID_SUITE_APP_PASSWORD
if (!password) {
  console.error('--write needs LANGUID_SUITE_APP_PASSWORD (an app password of that account) from the secrets source')
  process.exit(2)
}
const session = await xrpc<{ accessJwt: string; did: string }>(repo.pds, 'com.atproto.server.createSession', { body: { identifier: handle, password } })
if (session.did !== repo.did) throw new Error(`signed in as ${session.did}, not ${repo.did}`)
const headers = { authorization: `Bearer ${session.accessJwt}` }
const cids = new Map([...existing].map(([k, r]) => [k, r.cid]))
for (const k of changed) {
  const value = files.find((f) => f.rkey === k)!.value
  const out = await xrpc<{ cid: string }>(repo.pds, 'com.atproto.repo.putRecord', { headers, body: { repo: repo.did, collection: NSID.evalCase, rkey: k, record: value, validate: false } })
  cids.set(k, out.cid)
}
for (const k of gone) await xrpc(repo.pds, 'com.atproto.repo.deleteRecord', { headers, body: { repo: repo.did, collection: NSID.evalCase, rkey: k } })
const next = suiteRecord(repo.did, cids, files)
if (suite && suite.value.version === next.version) console.log(`suite unchanged: at://${repo.did}/${NSID.evalSuite}/${SUITE_RKEY} version ${next.version}`)
else {
  await xrpc(repo.pds, 'com.atproto.repo.putRecord', { headers, body: { repo: repo.did, collection: NSID.evalSuite, rkey: SUITE_RKEY, record: next, validate: false } })
  console.log(`published at://${repo.did}/${NSID.evalSuite}/${SUITE_RKEY} version ${next.version}: ${next.cases.length} cases, ${next.holdout.length} held out`)
}
