// Private maintainer triage. Originals stay in the reporting agent's telemetry space.
// Each change is an immutable event; a URI hash groups it without conflating equal rkeys
// from different reporters. Nothing here is sent to the reporting agent; replies go through telemetry.
import { createHash } from 'node:crypto'
import type { SpaceRepo } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'
import type { ErrorReport, FeedbackItem } from './telemetry.ts'
import { invalid, XrpcHttpError } from './xrpc-error.ts'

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

/** One agent's error reports and feedback, as shared with the maintainer (server sharedWith). */
export interface SharedAgent {
  agent: string
  handle: string
  reports: (ErrorReport & { rkey: string })[]
  feedback: (FeedbackItem & { uri: string; cid: string })[]
}
/**
 * One shared feedback record, with the agent it came from, the maintainer's private triage, and
 * the latest reply sent to the agent (replyStatus: its status, or 'open' until there is one).
 */
export type InboxItem = FeedbackItem & { uri: string; cid: string; agent: string; handle: string; replyStatus: string; triage?: FeedbackTriage }

/**
 * The maintainer's feedback inbox, over what agents share with them (`shared`) and the private
 * triage journal.
 */
export function feedbackInbox({ shared, journal }: { shared: () => Promise<SharedAgent[]>; journal: FeedbackTriageJournal }) {
  /**
   * Every feedback record shared with the maintainer, newest first: of one kind, by triage status
   * (open, resolved or all), or only those with no reply yet (open). Filtered before the limit.
   */
  async function items({ kind, open, status, limit }: { kind?: string; open?: boolean; status?: string; limit?: number }, agents?: SharedAgent[]): Promise<InboxItem[]> {
    const filter = triageFilter(status)
    const n = Math.min(500, Math.max(1, limit || 30))
    agents ??= await shared()
    const triage = agents.some((a) => a.feedback.length) ? await journal.latest() : new Map<string, FeedbackTriage>()
    return agents
      .flatMap((a) => a.feedback.map((f) => ({ ...f, agent: a.agent, handle: a.handle, replyStatus: f.reply?.status ?? 'open', triage: triage.get(f.uri) })))
      .filter((f) => (!kind || f.kind === kind) && (!open || !f.reply) && (!filter || (f.triage?.status ?? 'open') === filter))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, n)
  }
  /** The feedback inbox: every shared report or feedback, newest first, as text for an agent. */
  async function text({ kind, limit, status, open }: { kind?: string; limit?: number; status?: string; open?: boolean }): Promise<string> {
    const n = Math.min(200, Math.max(1, limit || 30))
    const agents = await shared()
    const when = (s: string) => `${s.replace('T', ' ').slice(0, 16)} UTC`
    if (kind === 'errors') {
      const rows = agents.flatMap((a) => a.reports.map((r) => ({ ...r, handle: a.handle }))).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, n)
      if (!rows.length) return `No error reports shared (${agents.length} agent(s) share).`
      return rows.map((r) => `- ${when(r.createdAt)} ${r.handle} [${r.source}] ${r.name}: ${r.message}${r.method ? ` (${r.method})` : ''}${r.version ? ` @${r.version.slice(0, 7)}` : ''}`).join('\n')
    }
    const rows = await items({ kind, open, status, limit: n }, agents)
    if (!rows.length) return `No ${open ? 'unanswered ' : ''}feedback${kind ? ` of kind ${kind}` : ''} yet, from ${agents.length} agent(s) that share.`
    const reply = (f: InboxItem) => (f.reply ? `${f.reply.status}${f.reply.version ? ` (${f.reply.version})` : ''}: ${f.reply.text}` : 'none yet')
    return rows
      .map(
        (f) =>
          `## ${f.kind} from ${f.source === 'owner' ? `the owner of ${f.handle}${f.page ? ` on ${f.page}` : ''}` : f.handle}, ${when(f.createdAt)}${f.model ? ` (${f.provider}/${f.model})` : ''}${f.version ? ` @${f.version.slice(0, 7)}` : ''}\nReference: ${f.uri}\nCID: ${f.cid}\nAgent: ${f.agent}, rkey ${f.rkey}\nStatus: ${f.triage?.status ?? 'open'}\nReply: ${reply(f)}\n${f.text}` +
          `${f.triage?.note ? `\nInternal note (not sent): ${f.triage.note}` : ''}${f.triage?.fix ? `\nFix: ${f.triage.fix}` : ''}`,
      )
      .join('\n\n')
  }
  /**
   * Record the maintainer's private triage of one shared feedback record. The record is found
   * only among what is shared now, never from a caller-supplied DID or handle.
   */
  async function triage(input: { feedback?: unknown; reply?: unknown; status?: unknown; note?: unknown; fix?: unknown }, actor: string): Promise<FeedbackTriage> {
    const original = (await shared()).flatMap((a) => a.feedback).find((f) => f.uri === input.feedback)
    if (!original) throw new XrpcHttpError(404, 'FeedbackNotFound', 'feedback is not currently shared with the maintainer')
    if (input.reply !== undefined) throw invalid('triage notes are private and never sent; answer the agent with ai.languid.telemetry.replyFeedback (languid feedback reply)')
    try { return await journal.record(original, actor, { status: input.status, note: input.note, fix: input.fix }) }
    catch (e) { throw invalid(e instanceof Error ? e.message : String(e)) }
  }
  return { items, text, triage }
}
