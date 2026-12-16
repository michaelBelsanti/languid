// Record writes into another account's repo: a Tangled repository's own DID account, written through its knot
// (2026-12-16, Schromp: agents couldn't open Tangled issues or pull requests, which are records in the repository's
// account). The policy asks first by default, keyed on the record's collection (policy.ts FOREIGN_WRITE_RULE).
//
// The write goes to the knot named by `#tangled_knot` in the repo DID's document (its origin: the endpoint's path names
// the repo, and the knot answers XRPC only at the origin, 2026-12-16), with a service-auth token the agent's own
// PDS mints for that repo DID and that one method (aud = the repo DID, lxm = the method), as thimble does. A repo with
// no knot is refused: a PDS takes writes only from its own account. After a create or replace, the agent's own public
// repo gets an org.tangled.graph.attestation naming the record, which Tangled reads as proof the agent wrote it.

import { IdentityError, resolveRepo } from './atproto/identity.ts'
import { callAuthenticatedXrpc } from './atproto/service-proxy.ts'
import type { AgentSession } from './atproto/xrpc.ts'
import { tid } from './atproto/tid.ts'
import { refuseInEval } from './eval-guard.ts'

export const KNOT_SERVICE = '#tangled_knot'
export const ATTESTATION_NSID = 'org.tangled.graph.attestation'

const DID_RE = /^did:(plc:[a-z2-7]{24}|web:[a-zA-Z0-9.-]+)$/

export interface ForeignWriteEnv {
  session: AgentSession
  /** The agent's own DID: the author of the attestation, and never a foreign repo. */
  agentDid: string
  localPds: string
  selfOrigins: string[]
  signal?: AbortSignal
}

export interface ForeignWriteResult {
  uri?: string
  cid?: string
  /** Something after the write didn't happen (the attestation): the record is written. */
  warning?: string
}

/** The repo's DID: a DID as given, or a handle resolved. */
export async function foreignRepoDid(repo: string, localPds: string, signal?: AbortSignal): Promise<string> {
  const id = repo.trim().replace(/^@/, '').replace(/^at:\/\//, '')
  if (DID_RE.test(id)) return id
  return (await resolveRepo(id, localPds, signal)).did
}

/** A create, replace or delete of a record in `repo`, through the knot that hosts it, as the agent's own account. */
export async function foreignWrite(
  env: ForeignWriteEnv,
  nsid: 'com.atproto.repo.createRecord' | 'com.atproto.repo.putRecord' | 'com.atproto.repo.deleteRecord',
  repo: string,
  body: { collection: string; rkey?: string; record?: Record<string, unknown> },
): Promise<ForeignWriteResult> {
  refuseInEval(`${nsid} into ${repo}`)
  const did = await foreignRepoDid(repo, env.localPds, env.signal)
  if (did === env.agentDid) throw new Error(`${repo} is your own repo: write it without naming another account`)
  // As the agent wrote it: no ai.languid.agent marker. The knot validates against Tangled's lexicons and refused the
  // field (2026-12-16, blip's first comment); the service auth and the attestation already say who wrote it.
  const record = body.record
  let out: unknown
  try {
    out = await callAuthenticatedXrpc({
      session: env.session,
      localPds: env.localPds,
      nsid,
      target: { kind: 'remote', did, canonical: did, fragment: KNOT_SERVICE },
      method: 'POST',
      body: { repo: did, collection: body.collection, ...(body.rkey ? { rkey: body.rkey } : {}), ...(record ? { record } : {}) },
      auth: 'service-auth',
      selfOrigins: env.selfOrigins,
      ...(env.signal ? { signal: env.signal } : {}),
    })
  } catch (e) {
    if (e instanceof IdentityError && /has no service #tangled_knot|lists no services/.test(e.message)) {
      throw new Error(`${repo} has no knot (${KNOT_SERVICE} in its DID document), so it takes writes only from its own account. Only a Tangled repository's DID can be written by others.`)
    }
    throw e
  }
  const receipt = (out ?? {}) as { uri?: unknown; cid?: unknown; 'x-tngl-change'?: unknown }
  if (nsid === 'com.atproto.repo.deleteRecord') return {}
  const uri = typeof receipt.uri === 'string' ? receipt.uri : undefined
  const cid = typeof receipt.cid === 'string' ? receipt.cid : undefined
  if (!uri || !cid) return { ...(uri ? { uri } : {}), warning: 'the knot returned no record URI and CID, so no attestation was written' }
  if (!uri.startsWith(`at://${did}/${body.collection}/`)) throw new Error(`the knot answered with ${uri}, which isn't a ${body.collection} record in ${did}`)
  const change = typeof receipt['x-tngl-change'] === 'string' ? receipt['x-tngl-change'] : undefined
  try {
    await env.session.call('com.atproto.repo.putRecord', {
      body: {
        repo: env.agentDid,
        collection: ATTESTATION_NSID,
        rkey: tid(),
        record: { $type: ATTESTATION_NSID, subject: { uri, cid }, ...(change ? { change } : {}), createdAt: new Date().toISOString() },
      },
      ...(env.signal ? { signal: env.signal } : {}),
    })
  } catch (e) {
    return { uri, cid, warning: `written, but the attestation in your own repo wasn't: ${e instanceof Error ? e.message : String(e)}` }
  }
  return { uri, cid }
}
