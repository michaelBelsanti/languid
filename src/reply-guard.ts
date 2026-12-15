// Replies go only to posts that exist (Cameron, 2026-12-10, on a decision card: "Refuse unresolvable reply targets").
// Void's v4 trial wrote 30 of 33 Bluesky replies to parent posts that don't exist: invented rkeys, invented DIDs. Before
// any app.bsky.feed.post with a `reply` is written, by any path (a script, a tool, the service itself), both its parent
// and its root are looked up where they live: the author's PDS, found through their DID. If either isn't there, its DID
// is malformed or unknown, or a cid is given and differs, the write is refused with an error the agent sees, and nothing
// is sent. If the lookup itself can't be done (a PDS or PLC down, a timeout), the write goes ahead and a warning is
// logged: a guard that blocks every reply during someone else's outage would do more harm than the replies it stops.
// No limit on how many posts.

import { guardedFetch, IdentityError, PLC_URL, resolveRepo, xrpcUrl } from './atproto/identity.ts'
import { dropped } from './dropped.ts'

const POST = 'app.bsky.feed.post'
const AT_URI = /^at:\/\/(did:[a-z]+:[a-zA-Z0-9._:%-]+)\/([a-zA-Z0-9.-]+)\/([a-zA-Z0-9._:~-]{1,512})$/

export interface PostRef {
  uri: string
  cid?: string
}

/** A reply target that doesn't resolve: the error the tool call fails with. */
export class ReplyTargetRefused extends Error {
  constructor(which: 'parent' | 'root', ref: PostRef, why: string) {
    super(`Reply not sent: its ${which} post ${ref.uri} ${why}. Reply only to a post you were given: copy its uri and cid exactly from your mention or from a read of the thread.`)
    this.name = 'ReplyTargetRefused'
  }
}

/** The reply targets in a write: every post a createRecord, putRecord or applyWrites would write with a `reply`. */
export function replyTargetsIn(nsid: string, body: unknown): { parent?: unknown; root?: unknown }[] {
  if (!body || typeof body !== 'object') return []
  type Rec = { reply?: { parent?: unknown; root?: unknown } } | undefined
  type Write = { $type?: unknown; collection?: unknown; value?: Rec }
  const b = body as { collection?: unknown; record?: Rec; writes?: unknown }
  const reply = (record: Rec) => (record && typeof record === 'object' && record.reply ? [record.reply] : [])
  if (nsid === 'com.atproto.repo.createRecord' || nsid === 'com.atproto.repo.putRecord') return b.collection === POST ? reply(b.record) : []
  if (nsid === 'com.atproto.repo.applyWrites' && Array.isArray(b.writes))
    return (b.writes as Write[]).flatMap((w) => (w?.collection === POST && /#(create|update)$/.test(String(w.$type ?? '')) ? reply(w.value) : []))
  return []
}

/** Who hears of a refusal or a skipped check (server.ts: ops, kind sends), and the installation's own PDS. */
let report: ((r: { refused: boolean; message: string }) => void) | undefined
let ownPds: string | undefined
export function configureReplyGuard(opts: { pds?: string; report?: typeof report }) {
  ownPds = opts.pds
  report = opts.report
}

/** Posts that were found, by uri, with their cid: a thread replied to over and over is looked up once a minute. */
const found = new Map<string, { cid: string; at: number }>()
const FOUND_MS = 60_000
const TIMEOUT_MS = 5_000

type Lookup = { ok: true; cid: string } | { ok: false; why: string } | { unknown: string }

/** Find a post where it lives. `unknown` when the lookup couldn't be done (not the post's fault). */
async function lookUp(uri: string, near: string | undefined): Promise<Lookup> {
  const m = AT_URI.exec(uri)
  if (!m) return { ok: false, why: 'is not a post URI' }
  const [, did, collection, rkey] = m
  if (collection !== POST) return { ok: false, why: 'is not a post' }
  const hit = found.get(uri)
  if (hit && Date.now() - hit.at < FOUND_MS) return { ok: true, cid: hit.cid }
  const local = near ?? ownPds ?? PLC_URL()
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  let pds: string
  try {
    pds = (await resolveRepo(did, local, signal)).pds
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (e instanceof IdentityError && /malformed|unsupported DID|invalid|names no PDS|: 404\b|: 410\b/.test(msg)) return { ok: false, why: `names an account that doesn't exist (${did})` }
    return { unknown: msg }
  }
  try {
    const trusted = [new URL(local).origin, new URL(PLC_URL()).origin]
    const r = await guardedFetch(xrpcUrl(pds, 'com.atproto.repo.getRecord', { repo: did, collection, rkey }), trusted, signal)
    if (typeof r?.cid !== 'string') return { unknown: `${pds} answered getRecord without a cid` }
    found.set(uri, { cid: r.cid, at: Date.now() })
    if (found.size > 5000) found.delete(found.keys().next().value as string)
    return { ok: true, cid: r.cid }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (e instanceof IdentityError && /: 400 (RecordNotFound|InvalidRequest)|: 404\b|RepoNotFound|RepoDeactivated|RepoTakendown/.test(msg)) return { ok: false, why: "doesn't exist" }
    return { unknown: msg }
  }
}

/**
 * The PDS clients' check (atproto/xrpc.ts, oauth.ts): before a post with a reply is written, its parent and root must
 * exist with the cids given. Throws ReplyTargetRefused; any other call passes untouched, with no lookup.
 */
export async function guardReplyTargets(nsid: string, body: unknown, near?: string): Promise<void> {
  const targets = replyTargetsIn(nsid, body)
  for (const t of targets) {
    for (const which of ['parent', 'root'] as const) {
      const ref = t[which] as PostRef | undefined
      if (!ref || typeof ref !== 'object' || typeof ref.uri !== 'string') {
        const err = new ReplyTargetRefused(which, { uri: String((ref as PostRef | undefined)?.uri ?? '(none)') }, 'is missing: a reply names both its parent and its root')
        refuse(err)
      }
      const r = await lookUp(ref!.uri, near)
      if ('unknown' in r) {
        report?.({ refused: false, message: `reply target ${ref!.uri} not checked, sent anyway: ${r.unknown}` })
        continue
      }
      if (!r.ok) refuse(new ReplyTargetRefused(which, ref!, r.why))
      else if (typeof ref!.cid === 'string' && ref!.cid !== r.cid) refuse(new ReplyTargetRefused(which, ref!, `has cid ${r.cid}, not ${ref!.cid}`))
    }
  }
}

function refuse(err: ReplyTargetRefused): never {
  try {
    report?.({ refused: true, message: err.message })
  } catch (e) {
    dropped('A failing report never lets the reply through', e)
  }
  throw err
}
