// Where an agent's grades (ai.languid.eval.grade, src/grading.ts) are kept.
//
// By default in the agent's own space, written with the agent's session. With `evals.gradesTo: 'owner'` (Cameron,
// 2026-12-16: an agent mustn't be able to see, change or delete its grades) they go to the owner's own private space
// (at://<owner>/space/ai.languid.space.owner/self), written as the owner: the agent has no session there, and its
// tools have no raw space access (policy.ts floor), so nothing it runs can reach them. Every agent of the owner shares
// that collection: each grade names its agent (`agent`, a DID), and its key's clock bits come from the agent's DID,
// so two agents' replies finished in the same millisecond don't take one key.

import { createHash } from 'node:crypto'
import { cleanTid } from './atproto/tid.ts'

export type GradesTo = 'agent' | 'owner'

/** Where an agent's config sends its grades: anything but 'owner' is the agent's own space. */
export const gradesToOf = (evals: { gradesTo?: unknown } | undefined): GradesTo => (evals?.gradesTo === 'owner' ? 'owner' : 'agent')

/** The 10 clock bits of a TID for an agent: the same agent always gets the same ones. */
export function agentClock(agentDid: string): bigint {
  return BigInt(createHash('sha256').update(agentDid).digest().readUInt16BE(0) & 1023)
}

/** A grade's key: the reply's finish time, so grading a reply again replaces its grade; in the owner's space, the agent's clock bits too. */
export function gradeKey(finishedMs: number, to: GradesTo, agentDid: string): string {
  const micros = BigInt(Math.max(0, Math.floor(finishedMs))) * 1000n
  return cleanTid(micros, to === 'owner' ? agentClock(agentDid) : 0n).key
}

/** Whether a grade read from the owner's space is this agent's. */
export const isAgentsGrade = (value: unknown, agentDid: string) => !!value && typeof value === 'object' && (value as { agent?: unknown }).agent === agentDid

export { tidMs } from './atproto/tid.ts'
