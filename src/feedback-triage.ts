// Private maintainer triage. Originals stay in the reporting agent's telemetry space.
// Each change is an immutable event; a URI hash groups it without conflating equal rkeys
// from different reporters. This is not an agent inbox or a reply delivery mechanism.
import { createHash } from 'node:crypto'
import type { SpaceRepo } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'

export const TRIAGE_COLLECTION = 'ai.languid.ops.feedbackTriage'
export type FeedbackStatus = 'open' | 'resolved'
export interface FeedbackTriage {
  feedback: string
  cid: string
  status: FeedbackStatus
  note: string
  fix: string
  actor: string
  updatedAt: string
}
export function triageStatus(value: unknown): FeedbackStatus {
  if (value !== 'open' && value !== 'resolved') throw new Error('status must be open or resolved')
  return value
}
export function triageFilter(value: unknown): FeedbackStatus | undefined {
  if (value === undefined || value === '' || value === 'all') return undefined
  return triageStatus(value)
}
export function triageKey(uri: string): string {
  return createHash('sha256').update(uri).digest('hex')
}
export class FeedbackTriageJournal {
  private space: () => Promise<SpaceRepo>
  constructor(space: () => Promise<SpaceRepo>) { this.space = space }
  async latest(): Promise<Map<string, FeedbackTriage>> {
    const rows = await (await this.space()).list<FeedbackTriage>(TRIAGE_COLLECTION)
    const out = new Map<string, FeedbackTriage>()
    // SpaceRepo sorts by key; TIDs order changes to each URI even within a millisecond.
    for (const r of rows.sort((a, b) => a.rkey.localeCompare(b.rkey))) out.set(r.value.feedback, r.value)
    return out
  }
  async record(original: { uri: string; cid: string }, actor: string, input: { status: unknown; note?: unknown; fix?: unknown }): Promise<FeedbackTriage> {
    const status = triageStatus(input.status)
    const field = (value: unknown, name: string, max: number) => {
      if (value === undefined) return ''
      if (typeof value !== 'string' || value.length > max) throw new Error(`${name} must be text, at most ${max} characters`)
      return value.trim()
    }
    const note = field(input.note, 'note', 4000)
    const fix = field(input.fix, 'fix', 1000)
    if (fix && !/^https:\/\/[^\s]+$/.test(fix)) throw new Error('fix must be an HTTPS link')
    const value: FeedbackTriage = { feedback: original.uri, cid: original.cid, status, note, fix, actor, updatedAt: new Date().toISOString() }
    await (await this.space()).put(TRIAGE_COLLECTION, `${triageKey(original.uri)}.${tid()}`, { ...value })
    return value
  }
}
