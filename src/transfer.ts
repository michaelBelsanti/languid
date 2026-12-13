// Move an agent to another owner (Cameron, 2026-12-09: "let's make a transfer flow"). The agent keeps its
// account, handle and everything in its space; the space moves under the new owner's DID:
// at://<new owner DID>/space/ai.languid.space.agent/<name>, with the new owner and the agent as members.
//
// The new owner proves themselves by signing in (an OAuth sign-in started by the old owner, who is signed
// in), and the service acts as each through their own sign-in. Records are copied one by one as in
// migrate.ts (a STAR archive names its space), with the old space ref and the old owner's DID rewritten to
// the new ones. Records the service signed bind the space in their proof: those whose proof was valid in
// the old space are signed again for the new one, and only those. Private blobs are uploaded again by the
// agent, since a blob is reachable only through a record in its space.
//
// A free agent account takes one of the old owner's free ones along; a paid seat stays on the old owner's plan.
//
// Nothing is deleted: the old space stays under the old owner (kept in `previousSpaces`) until removed by hand.
//
// Ownership is one DID on the entry for now. When several people can talk to one agent, they become more
// members of the space; the owner stays the one who pays and answers approvals.

import { Session, XrpcError } from './atproto/xrpc.ts'
import { SpaceRepo, type Actor, type SpaceRecord } from './atproto/space.ts'
import { blobCids } from './spaces-move.ts'
import { hostedHere } from './agent-tier.ts'
import { agentSpaceRef, isOpsAgent, openAgentSpace } from './manager.ts'
import { canonical, copyRepo, countByCollection, diff, replaceIn } from './migrate.ts'
import { NSID } from './records.ts'
import { type State, getAgent, updateState } from './state.ts'
import type { StateView } from './state-access.ts'

export interface TransferReport {
  agent: string
  from: string
  to: string
  oldSpace: string
  newSpace: string
  /** Records copied per collection: the agent's repo, and the owner's answers. */
  agentRecords: Record<string, number>
  ownerRecords: Record<string, number>
  /** Owner records left behind: collections the new owner's sign-in can't write. */
  ownerSkipped: string[]
  blobs: number
}

/** `next` (the rewritten copy of `old`), signed again for the new space when the service signed `old` in the old one. */
export type Resign = (old: Record<string, unknown>, next: Record<string, unknown>, collection: string, rkey: string) => Record<string, unknown>

/** Why an agent can't change owner, or undefined when it can. */
export function transferRefusal(state: StateView, name: string, from: string, to: string): string | undefined {
  const entry = state.agents[name]
  if (!entry || entry.owner !== from) return `no agent named "${name}"`
  if (to === from) return 'That’s the account you’re signed in with. Sign in with the account you want to move it to.'
  if (entry.self) return `${entry.agent.handle} is an account of its own, not one Languid made, so it can’t move to another owner.`
  if (isOpsAgent(state, name)) return 'The ops agent stays with the installation’s owner.'
  if (!entry.agent.password) return `${name} has no account this service can sign in as.`
  if (to === entry.agent.did) return 'An agent can’t own itself.'
  // An account an agent runs as is refused, except a person's own account they also run as their agent (a self agent whose
  // DID is its owner's): that is still a person (kremlin's feedback, 2026-12-12: an owner of an own-account agent was refused).
  if (Object.values(state.agents).some((a) => a.agent.did === to && !(a.self && a.owner === to))) return 'That account is an agent. Sign in with a person’s account.'
  return undefined
}

/**
 * Move agent `name` from owner `from` to owner `to`, acting as each through `fromActor` and `toActor`.
 * `entry.owner` and `entry.space` switch only after every record is copied and checked.
 */
export async function transferAgent(
  state: State,
  name: string,
  opts: { from: Actor; to: Actor & { handle: string }; resign: (oldSpace: string, newSpace: string) => Resign },
): Promise<TransferReport> {
  const refused = transferRefusal(state, name, opts.from.did, opts.to.did)
  if (refused) throw new Error(refused)
  const entry = getAgent(state, name)
  const from = opts.from.did
  const to = opts.to.did
  const oldSpace = entry.space
  const newSpace = agentSpaceRef(to, name)
  const agentSession = await Session.login(state.pds, entry.agent.did, entry.agent.password)

  const opened = await openAgentSpace(opts.to, name, [to, entry.agent.did])
  if (opened !== newSpace) throw new Error(`opened ${opened}, expected ${newSpace}`)
  const resign = opts.resign(oldSpace, newSpace)
  const rewrite = (v: unknown, r: SpaceRecord) => resign(v as Record<string, unknown>, replaceIn(replaceIn(v, oldSpace, newSpace), from, to) as Record<string, unknown>, r.collection, r.rkey)

  // Blobs first: a record that names a blob the agent can't reach in the new space would be refused.
  const agentOld = new SpaceRepo(agentSession, oldSpace)
  const cids = new Set<string>()
  for (const r of await agentOld.list()) blobCids(r.value, cids)
  for (const cid of cids) {
    const { data, contentType } = await agentSession.download('com.atproto.space.getBlob', { space: oldSpace, repo: agentSession.did, cid })
    await agentSession.upload('com.atproto.repo.uploadBlob', data, contentType || 'application/octet-stream')
  }

  // The agent's repo: everything.
  await copyRepo(agentOld, new SpaceRepo(agentSession, newSpace), rewrite)
  const [src, dst] = await Promise.all([agentOld.list(), new SpaceRepo(agentSession, newSpace).list()])
  if (canonical(countByCollection(src)) !== canonical(countByCollection(dst)) || diff(src, dst, rewrite).length) {
    throw new Error(`the copy of ${name}'s records doesn't match: old ${canonical(countByCollection(src))}, new ${canonical(countByCollection(dst))}`)
  }

  // The owner's repo: their approval answers, written as the new owner (all an owner's sign-in may write there).
  const ownerOld = await new SpaceRepo(opts.from, oldSpace).list()
  const answers = ownerOld.filter((r) => r.collection === NSID.toolApproval)
  const ownerSkipped = [...new Set(ownerOld.filter((r) => r.collection !== NSID.toolApproval).map((r) => r.collection))]
  const ownerNew = new SpaceRepo(opts.to, newSpace)
  const writes = diff(answers, (await ownerNew.list()).filter((r) => r.collection === NSID.toolApproval), rewrite)
  for (let i = 0; i < writes.length; i += 100) await ownerNew.applyWrites(writes.slice(i, i + 100))

  // The public owner link, in the agent's repo.
  const link = await agentSession
    .call('com.atproto.repo.getRecord', { params: { repo: agentSession.did, collection: NSID.agentOwner, rkey: 'self' } })
    .catch((e: unknown) => {
      if (e instanceof XrpcError && (e.error === 'RecordNotFound' || e.status === 400)) return undefined
      throw e
    })
  const value = { $type: NSID.agentOwner, ...(link?.value ?? {}), owner: to, space: newSpace, createdAt: link?.value?.createdAt ?? new Date().toISOString() }
  await agentSession.call('com.atproto.repo.putRecord', { body: { repo: agentSession.did, collection: NSID.agentOwner, rkey: 'self', record: value } })

  updateState(state, (s) => {
    const e = s.agents[name]
    if (!e || e.space !== oldSpace || e.owner !== from) throw new Error(`${name} changed in state.json during the move; nothing switched`)
    e.previousSpaces = [...(e.previousSpaces ?? []), oldSpace]
    e.space = newSpace
    e.owner = to
    // A free agent account stays free: one of the old owner's free ones goes along (paid seats stay on their plan).
    const giver = s.owners?.[from]
    const taker = s.owners?.[to]
    if (hostedHere(e, s.pds) && giver?.freeFamiliars && taker) {
      giver.freeFamiliars -= 1
      taker.freeFamiliars = (taker.freeFamiliars ?? 0) + 1
    }
    // Its Discord and Telegram bots speak for it to the same people: they go along.
    for (const b of Object.values(s.discordBots ?? {})) if (b.agent === name && b.owner === from) b.owner = to
    for (const b of Object.values(s.telegramBots ?? {})) if (b.agent === name && b.owner === from) b.owner = to
    for (const c of Object.values(s.telegramCodes ?? {})) if (c.agent === name && c.owner === from) c.owner = to
  })
  return {
    agent: name,
    from,
    to,
    oldSpace,
    newSpace,
    agentRecords: countByCollection(dst),
    ownerRecords: countByCollection(answers),
    ownerSkipped,
    blobs: cids.size,
  }
}
