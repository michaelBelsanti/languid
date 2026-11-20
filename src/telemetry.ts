// Error reports: what went wrong for an agent (a CLI crash, a failed run, a provider error, a
// service bug), kept as records in a small space of the agent's own, and shared with languid's
// maintainer only if the owner says yes.
//
// The space is at://<agent DID>/space/ai.languid.space.telemetry/self. The agent is its authority
// (the service holds the agent's login, so owners grant nothing new), the agent writes, and the
// owner reads. It holds error reports and the owner's sharing decision, nothing else, so sharing
// it never shows anyone the agent's memory, messages or tool output.
//
// Sharing adds the recipient as a read-only member; stopping removes them. The membership is the
// grant; the `sharing` record remembers the owner's answer, so they're asked once. The recipient is
// the service's ops account (ops.languid.ai, src/ops.ts), Languid's one destination for feedback and
// error reports, which /admin/feedback and the maintainer's agents read; LANGUID_TELEMETRY_RECIPIENT
// overrides it. Spaces shared with an earlier recipient move to the current one (follow()).
//
// A report is scrubbed before it's written: tokens, keys and passwords that look like secrets are
// replaced, home directories are shortened, and every field is capped. Callers pass errors, never
// prompts, arguments or message text.

import { execFileSync } from 'node:child_process'
import os from 'node:os'
import { installedClient } from './client-update.ts'
import { SpaceRepo, type SpaceRecord } from './atproto/space.ts'
import { tid } from './atproto/tid.ts'
import { XrpcError, type Session } from './atproto/xrpc.ts'
import { resolveRepo } from './atproto/identity.ts'
import { NSID, now } from './records.ts'

let defaultRecipient = 'ops.languid.ai'
/** The service sets this to its ops account's handle once it knows it (another handle domain in dev). */
export function setTelemetryRecipient(handle: string) {
  defaultRecipient = handle
}
export const TELEMETRY_RECIPIENT = () => process.env.LANGUID_TELEMETRY_RECIPIENT || defaultRecipient

export const SOURCES = ['cli', 'service', 'run', 'model', 'wakeup'] as const
export type Source = (typeof SOURCES)[number]

/** ai.languid.telemetry.error: one error, scrubbed. */
export interface ErrorReport {
  source: Source
  /** The error's class, like TypeError or XrpcError. */
  name: string
  message: string
  stack?: string
  /** The XRPC method or CLI command it happened in. */
  method?: string
  provider?: string
  model?: string
  /** The languid commit that was running, when known. */
  version?: string
  /** os.platform()/arch of the process that hit it. */
  platform?: string
  createdAt: string
}

export const FEEDBACK_KINDS = ['bug', 'idea', 'other'] as const
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number]

/** ai.languid.telemetry.feedback: something the agent itself wants Languid's maintainer to know. */
export interface Feedback {
  kind: FeedbackKind
  /** The agent's own words, scrubbed like a report. */
  text: string
  provider?: string
  model?: string
  version?: string
  createdAt: string
}

/** Feedback from an agent: checked, scrubbed and capped. */
export function feedbackRecord(kind: unknown, text: unknown, extra: { provider?: string; model?: string } = {}): Feedback {
  if (typeof text !== 'string' || !text.trim()) throw new TelemetryError('text is required')
  const f: Feedback = {
    kind: FEEDBACK_KINDS.includes(kind as FeedbackKind) ? (kind as FeedbackKind) : 'other',
    text: scrub(text.trim(), 4000),
    createdAt: now(),
  }
  if (extra.provider) f.provider = scrub(extra.provider, LIMITS.provider)
  if (extra.model) f.model = scrub(extra.model, LIMITS.model)
  const v = languidVersion()
  if (v) f.version = v
  return f
}

/** ai.languid.telemetry.sharing/self: the owner's answer. */
export interface Sharing {
  share: boolean
  /** Who it's shared with (or would be): a DID. */
  recipient: string
  /** The recipient's handle when it was decided, for display. */
  recipientHandle?: string
  decidedBy: string
  decidedAt: string
}

export const telemetrySpaceRef = (agentDid: string) => `at://${agentDid}/space/${NSID.spaceTelemetry}/self`

const LIMITS = { name: 100, message: 2000, stack: 6000, method: 200, provider: 100, model: 200 }

// Things that look like secrets. Each is replaced whole; better a scrubbed hash than a leaked key.
const SECRETS: [RegExp, string][] = [
  [/\b(Bearer|Basic|DPoP|Atproto-Space-Credential)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[jwt]'],
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, '[key]'],
  [/\b(lgs|lgr|lgi|ghp|gho|ghs|github_pat|xox[abprs]|AKIA|AIza)[A-Za-z0-9_-]{10,}/g, '[token]'],
  [/\b((?:api[_-]?key|token|secret|password|passwd|auth|authorization|cookie|session)["']?\s*[:=]\s*["']?)[^\s"'&,;)}]{4,}/gi, '$1[redacted]'],
  [/([?&](?:key|token|code|state|sig|signature|access_token)=)[^&\s#]+/gi, '$1[redacted]'],
  [/(\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[redacted]@'],
  [/\b[A-Za-z0-9+_-]{40,}={0,2}/g, '[long]'],
]

export function scrub(text: string, limit: number): string {
  let s = String(text)
  for (const [re, to] of SECRETS) s = s.replace(re, to)
  const home = os.homedir()
  if (home && home.length > 1) s = s.split(home).join('~')
  s = s.replace(/\/(Users|home)\/[^/\s]+/g, '~')
  s = s.replace(/\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\r\n:"']+/gi, '~') // Windows names may have spaces
  return s.length > limit ? `${s.slice(0, limit - 1)}…` : s
}

let commit: string | undefined | null = null
/** The deployed image, managed client release, or development checkout this process runs. */
export function languidVersion(): string | undefined {
  if (commit !== null) return commit
  const label = process.env.LANGUID_COMMIT || /:git-([0-9a-f]{7,40})$/.exec(process.env.FLY_IMAGE_REF ?? '')?.[1]
  if (label) return (commit = label)
  const installed = installedClient()
  if (installed) return (commit = `client-${installed.version}+${installed.revision.slice(0, 12)}`)
  try {
    commit = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: new URL('.', import.meta.url), stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).toString().trim() || undefined
  } catch {
    commit = undefined
  }
  return commit
}

/** A report for `error`, scrubbed and capped. `extra` says where it happened. */
export function errorReport(source: Source, error: unknown, extra: { method?: string; provider?: string; model?: string } = {}): ErrorReport {
  const e: any = error
  const name = typeof e?.name === 'string' && e.name ? e.name : typeof e === 'object' && e ? e.constructor?.name ?? 'Error' : 'Error'
  const message = typeof e?.message === 'string' ? e.message : String(e)
  const report: ErrorReport = {
    source,
    name: scrub(name, LIMITS.name),
    message: scrub(message || '(no message)', LIMITS.message),
    platform: `${os.platform()}/${os.arch()}`,
    createdAt: now(),
  }
  if (typeof e?.stack === 'string') {
    // The stack's first line repeats the message; keep only the frames.
    const frames = e.stack.split('\n').filter((l: string) => /^\s+at /.test(l)).join('\n')
    if (frames) report.stack = scrub(frames, LIMITS.stack)
  }
  if (extra.method) report.method = scrub(extra.method, LIMITS.method)
  if (extra.provider) report.provider = scrub(extra.provider, LIMITS.provider)
  if (extra.model) report.model = scrub(extra.model, LIMITS.model)
  const v = languidVersion()
  if (v) report.version = v
  return report
}

/** A report a client sent (the CLI's crash): checked field by field, then scrubbed again. */
export function clientReport(input: any): ErrorReport {
  const str = (v: unknown, n: number) => (typeof v === 'string' && v ? scrub(v, n) : undefined)
  const report: ErrorReport = {
    source: 'cli',
    name: str(input?.name, LIMITS.name) ?? 'Error',
    message: str(input?.message, LIMITS.message) ?? '(no message)',
    createdAt: now(),
  }
  const stack = str(input?.stack, LIMITS.stack)
  if (stack) report.stack = stack
  const method = str(input?.method, LIMITS.method)
  if (method) report.method = method
  const version = str(input?.version, 40)
  if (version && /^[0-9a-f]{7,40}$/.test(version)) report.version = version
  const platform = str(input?.platform, 40)
  if (platform) report.platform = platform
  return report
}

export class TelemetryError extends Error {}

/** What an owner sees about an agent's error reports. */
export interface TelemetryStatus {
  space: string
  recipient: { did?: string; handle: string }
  /** Undefined until the owner has answered. */
  sharing?: Sharing
  /** Whether the recipient is a member right now. */
  shared: boolean
  count: number
  recent: (ErrorReport & { rkey: string })[]
  feedbackCount?: number
  /** The agent's own feedback, newest first. */
  feedback?: (Feedback & { rkey: string })[]
}

/**
 * One agent's error reports. The service keeps one per agent; `session` is the agent's own.
 * Writes are best effort: a report that can't be written is dropped (and logged by the caller),
 * never turned into a second error.
 */
export class AgentTelemetry {
  session: Session
  ownerDid: string
  space: string
  repo: SpaceRepo
  private opening?: Promise<void>
  /** Recent writes, for the rate limit: at most MAX_PER_HOUR an hour, and no repeats within a minute. */
  recentWrites: { at: number; key: string }[] = []
  static MAX_PER_HOUR = 60

  constructor(session: Session, ownerDid: string) {
    this.session = session
    this.ownerDid = ownerDid
    this.space = telemetrySpaceRef(session.did)
    this.repo = new SpaceRepo(session, this.space)
  }

  /**
   * Create the space if it isn't there yet, and make sure the agent writes and the owner reads. Once
   * per process: callers that arrive together share one attempt, and a failed one is tried again.
   */
  open(): Promise<void> {
    this.opening ??= this.ensure().catch((e) => {
      this.opening = undefined
      throw e
    })
    return this.opening
  }

  private async ensure() {
    try {
      await this.session.call('com.atproto.space.getSpace', { params: { space: this.space } })
    } catch (e) {
      if (!(e instanceof XrpcError && e.error === 'SpaceNotFound')) throw e
      try {
        const created = await this.session.call('com.atproto.space.createSpace', {
          body: { spaceType: NSID.spaceTelemetry, skey: 'self', policy: { $type: 'com.atproto.memberspace.policy' } },
        })
        if (created.space !== this.space) throw new Error(`createSpace returned ${created.space}, expected ${this.space}`)
      } catch (e) {
        // Another process made it first.
        if (!(e instanceof XrpcError && e.error === 'SpaceAlreadyExists')) throw e
      }
    }
    // Adds, never removes, so it's safe every time; it also mends a space whose first open stopped halfway.
    await this.session.call('com.atproto.memberspace.putMembers', {
      body: {
        space: this.space,
        members: [
          { did: this.session.did, read: true, write: true },
          { did: this.ownerDid, read: true, write: false },
        ],
      },
    })
  }

  /** Whether the rate limit lets a write with this key through now (and counts it if so). */
  private admit(key: string): boolean {
    const t = Date.now()
    this.recentWrites = this.recentWrites.filter((w) => t - w.at < 3600_000)
    if (this.recentWrites.length >= AgentTelemetry.MAX_PER_HOUR) return false
    if (this.recentWrites.some((w) => w.key === key && t - w.at < 60_000)) return false
    this.recentWrites.push({ at: t, key })
    return true
  }

  /** Write a report. Returns its rkey, or undefined if the rate limit dropped it. */
  async record(report: ErrorReport): Promise<string | undefined> {
    if (!this.admit(`${report.source}\u0000${report.name}\u0000${report.message}`)) return undefined
    await this.open()
    const rkey = tid()
    await this.repo.put(NSID.telemetryError, rkey, { ...report })
    return rkey
  }

  /** Write the agent's feedback. Returns its rkey, or undefined if the rate limit dropped it. */
  async recordFeedback(feedback: Feedback): Promise<string | undefined> {
    if (!this.admit(`feedback\u0000${feedback.text}`)) return undefined
    await this.open()
    const rkey = tid()
    await this.repo.put(NSID.telemetryFeedback, rkey, { ...feedback })
    return rkey
  }

  async listFeedback(limit = 50): Promise<SpaceRecord<Feedback>[]> {
    await this.open()
    return (await this.repo.list<Feedback>(NSID.telemetryFeedback)).reverse().slice(0, limit)
  }

  /** Whether it's shared with the recipient right now: the owner said yes and they're a member. */
  async isShared(): Promise<{ shared: boolean; recipient: string }> {
    const sharing = await this.existingSharing()
    const shared = !!sharing?.share && (await this.members()).some((m) => m.did === sharing.recipient)
    return { shared, recipient: sharing?.recipientHandle ?? TELEMETRY_RECIPIENT() }
  }

  async sharing(): Promise<Sharing | undefined> {
    await this.open()
    return (await this.repo.get<Sharing>(NSID.telemetrySharing, 'self'))?.value
  }

  /** The owner's answer, without creating the space when there isn't one yet. */
  async existingSharing(): Promise<Sharing | undefined> {
    try {
      return (await this.repo.get<Sharing>(NSID.telemetrySharing, 'self'))?.value
    } catch (e) {
      if (e instanceof XrpcError && (e.error === 'SpaceNotFound' || e.error === 'InvalidRequest')) return undefined
      throw e
    }
  }

  async members(): Promise<{ did: string; read: boolean; write: boolean }[]> {
    await this.open()
    const out: { did: string; read: boolean; write: boolean }[] = []
    let cursor: string | undefined
    do {
      const page = await this.session.call('com.atproto.memberspace.listMembers', { params: { space: this.space, cursor, limit: 100 } })
      out.push(...page.members)
      cursor = page.members.length === 100 ? page.cursor : undefined
    } while (cursor)
    return out
  }

  /**
   * Share (or stop sharing) with the recipient, and remember the answer. Sharing makes them a
   * read-only member; stopping removes them, along with anyone a past recipient setting added.
   */
  async setSharing(share: boolean, decidedBy: string, localPds: string): Promise<Sharing> {
    await this.open()
    const handle = TELEMETRY_RECIPIENT()
    const before = await this.sharing()
    let recipient: string
    try {
      recipient = (await resolveRepo(handle, localPds)).did
    } catch (e: any) {
      if (share) throw new TelemetryError(`can't find ${handle}, who error reports would be shared with: ${e?.message ?? e}`)
      recipient = before?.recipient ?? handle
    }
    if (share) {
      await this.session.call('com.atproto.memberspace.putMembers', {
        body: { space: this.space, members: [{ did: recipient, read: true, write: false }] },
      })
    }
    // Only ever the agent and the owner stay when sharing stops; a member that is neither is a recipient.
    const extra = (await this.members()).map((m) => m.did).filter((d) => d !== this.session.did && d !== this.ownerDid && (!share || d !== recipient))
    if (extra.length) await this.session.call('com.atproto.memberspace.removeMembers', { body: { space: this.space, dids: extra } })
    const sharing: Sharing = { share, recipient, recipientHandle: handle.startsWith('did:') ? undefined : handle, decidedBy, decidedAt: now() }
    if (!sharing.recipientHandle) delete sharing.recipientHandle
    await this.repo.put(NSID.telemetrySharing, 'self', { ...sharing })
    return sharing
  }

  /**
   * If the owner shared with an earlier recipient (cameron.languid.ai, before the ops account was
   * the destination), share with the current one instead: the owner's yes was to the Languid
   * maintainer, whichever account reads for them. Returns whether it moved. Never makes the space.
   */
  async follow(localPds: string): Promise<boolean> {
    const sharing = await this.existingSharing()
    if (!sharing?.share || sharing.recipientHandle === TELEMETRY_RECIPIENT()) return false
    await this.setSharing(true, sharing.decidedBy, localPds)
    return true
  }

  async list(limit = 50): Promise<SpaceRecord<ErrorReport>[]> {
    await this.open()
    const all = await this.repo.list<ErrorReport>(NSID.telemetryError)
    return all.reverse().slice(0, limit)
  }

  /** Whether the space has been made yet, without making it. */
  async exists(): Promise<boolean> {
    if (this.opening) return true
    try {
      await this.session.call('com.atproto.space.getSpace', { params: { space: this.space } })
      return true
    } catch (e) {
      if (e instanceof XrpcError && e.error === 'SpaceNotFound') return false
      throw e
    }
  }

  /** What the owner sees. Looking never makes the space: an agent with no reports has none. */
  async status(limit = 10): Promise<TelemetryStatus> {
    if (!(await this.exists())) return { space: this.space, recipient: { handle: TELEMETRY_RECIPIENT() }, shared: false, count: 0, recent: [], feedbackCount: 0, feedback: [] }
    await this.open()
    const [sharing, members, reports, feedback] = await Promise.all([this.sharing(), this.members(), this.repo.list<ErrorReport>(NSID.telemetryError), this.repo.list<Feedback>(NSID.telemetryFeedback)])
    const shared = !!sharing?.share && members.some((m) => m.did === sharing.recipient)
    const handle = TELEMETRY_RECIPIENT()
    return {
      space: this.space,
      recipient: { handle, ...(sharing?.recipient?.startsWith('did:') ? { did: sharing.recipient } : {}) },
      ...(sharing ? { sharing } : {}),
      shared,
      count: reports.length,
      recent: reports.reverse().slice(0, limit).map((r) => ({ ...r.value, rkey: r.rkey })),
      feedbackCount: feedback.length,
      feedback: feedback.reverse().slice(0, limit).map((r) => ({ ...r.value, rkey: r.rkey })),
    }
  }

  /** Delete every report and all feedback (the sharing decision stays). */
  async clear(): Promise<number> {
    const all = [...(await this.list(Number.MAX_SAFE_INTEGER)), ...(await this.listFeedback(Number.MAX_SAFE_INTEGER))]
    for (const r of all) await this.repo.delete(r.collection, r.rkey)
    return all.length
  }
}
