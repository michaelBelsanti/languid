// RunnerHub: the service side of outbound runners (see src/runner.ts).
//
// Each registered computer has a queue, under its key in state.runners (its name, or the name and a
// suffix when another owner already has a computer by that name). A tool call for a computer is queued as a
// job; the computer's runner picks it up with a long poll and posts the result.
// A runner is online while it has a poll waiting or polled recently.
//
// Jobs run at most once: a job the runner lost (it restarted, or a poll response
// never arrived) fails instead of being handed out again, since a shell command
// may already have run.

import crypto from 'node:crypto'
import { execute, type Job, type PollResponse, type RunRequest, type RunResponse, type ToolContent } from './runner.ts'
import type { RunnerEntry } from './state.ts'
import { sanitizeSkills, type InstalledSkill } from './skills.ts'
import { sanitizeMcpReport, type LocalReport } from './mcp-local.ts'

export type RexStatus = 'ready' | 'off' | 'missing'

/** How the agent store reaches computers. */
export interface RunnerPool {
  /** The computer has a registered runner. */
  has(name: string): boolean
  online(name: string): boolean
  skills?(name: string): InstalledSkill[]
  /** The MCP servers the computer's ~/.languid/mcp.json starts, and their tools, as its runner reported them. */
  mcp?(name: string): LocalReport[]
  /** The computer's runner has desktop control (Cua Driver, src/desktop.ts). */
  desktop?(name: string): boolean
  rex?(name: string): RexStatus | undefined
  /** Connected right now, not just able to start (a sleeping cloud sandbox is online but not awake). */
  awake?(name: string): boolean
  dispatch(name: string, req: RunRequest): Promise<RunResponse>
}

/** No runners: computer tools need the languid service. */
export const noRunners: RunnerPool = {
  has: () => false,
  online: () => false,
  dispatch: async (name) => ({ output: `computer ${name} is reachable only through the languid service`, isError: true }),
}

/** One computer whose tools run in this process (tests, scripts, a harness without a service). */
export function inProcessRunner(name: string): RunnerPool {
  return {
    has: (n) => n === name,
    online: (n) => n === name,
    dispatch: async (n, req) => (n === name ? execute(req) : noRunners.dispatch(n, req)),
  }
}

/** A runner's tool output, keeping only well-formed text and image parts. */
export function toolContent(parts: unknown[]): ToolContent[] {
  return parts.slice(0, 64).flatMap((p: any): ToolContent[] => {
    if (p?.type === 'text' && typeof p.text === 'string') return [{ type: 'text', text: p.text }]
    if (p?.type === 'image' && typeof p.data === 'string' && typeof p.mimeType === 'string' && /^image\/[a-z0-9.+-]+$/i.test(p.mimeType)) {
      return [{ type: 'image', data: p.data, mimeType: p.mimeType }]
    }
    return []
  })
}

export const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex')

const POLL_WAIT_MS = 25_000
/** A runner that hasn't polled for this long (and has no poll waiting) is offline. */
const ONLINE_GRACE_MS = 45_000
/** Queued jobs an online runner hasn't picked up in this long fail. */
const PICKUP_MS = 30_000
/** Upper bound on one job: the shell tool's own limit is 600s. */
const JOB_MS = 660_000

interface Pending {
  job: Job
  queuedAt: number
  deliveredAt?: number
  session?: string
  resolve: (r: RunResponse) => void
}

interface Conn {
  session?: string
  lastSeen: number
  waiter?: (r: PollResponse) => void
  queue: Pending[]
  inflight: Map<string, Pending>
  cancel: string[]
  skills?: InstalledSkill[]
  mcp?: LocalReport[]
  desktop?: boolean
  rex?: RexStatus
}

/** Computers that sleep when idle and start on demand (cloud sandboxes). */
export interface Waker {
  /** The runner can be started now, so it counts as available though it's offline. */
  can(key: string): boolean
  /** Start it; resolves once it's started (its runner then connects), or throws why it can't. */
  wake(key: string): Promise<void>
}

/** How long a woken computer's runner has to connect. */
const WAKE_MS = 120_000
/** A runner seen this recently that isn't connected now gets RECONNECT_WAIT_MS to come back before a call fails. */
const RECONNECT_RECENT_MS = 30 * 60_000
const RECONNECT_WAIT_MS = 15_000

export class RunnerHub implements RunnerPool {
  private conns = new Map<string, Conn>()
  /** Set by the service when it offers cloud sandboxes. */
  waker?: Waker
  private sweeper: NodeJS.Timeout
  private runners: () => Record<string, RunnerEntry>

  /** `runners` returns the registered runners (state.json), read fresh on each call. */
  constructor(runners: () => Record<string, RunnerEntry>) {
    this.runners = runners
    this.sweeper = setInterval(() => this.sweep(), 5_000)
    this.sweeper.unref()
  }

  close() {
    clearInterval(this.sweeper)
    for (const c of this.conns.values()) c.waiter?.({ jobs: [], cancel: [] })
  }

  private conn(name: string) {
    let c = this.conns.get(name)
    if (!c) this.conns.set(name, (c = { lastSeen: 0, queue: [], inflight: new Map(), cancel: [] }))
    return c
  }

  /** The key (in state.runners) of the runner a token belongs to. */
  authenticate(token: string): string | undefined {
    const want = Buffer.from(hashToken(token))
    for (const [key, r] of Object.entries(this.runners())) {
      if (!r.tokenHash) continue
      const have = Buffer.from(r.tokenHash)
      if (have.length === want.length && crypto.timingSafeEqual(have, want)) return key
    }
    return undefined
  }

  /** A runner's computer name, for messages: keys differ from names when two owners use the same name. */
  label(key: string) {
    return this.runners()[key]?.name ?? key
  }

  /**
   * One owner's computers, by name. Names are unique per owner, not per service, so an agent's
   * store reaches runners through this: `ownerOf` says whose a runner is.
   */
  forOwner(owner: string, ownerOf: (r: RunnerEntry) => string): RunnerPool {
    const key = (name: string) => Object.entries(this.runners()).find(([, r]) => r.name === name && ownerOf(r) === owner)?.[0]
    return {
      has: (name) => {
        const k = key(name)
        return !!k && this.has(k)
      },
      online: (name) => {
        const k = key(name)
        return !!k && (this.online(k) || !!this.waker?.can(k))
      },
      awake: (name) => {
        const k = key(name)
        return !!k && this.online(k)
      },
      skills: (name) => {
        const k = key(name)
        return k ? this.skills(k) : []
      },
      mcp: (name) => {
        const k = key(name)
        return k ? this.mcp(k) : []
      },
      rex: (name) => {
        const k = key(name)
        return k ? this.rex(k) : undefined
      },
      desktop: (name) => {
        const k = key(name)
        return !!k && this.desktop(k)
      },
      dispatch: (name, req) => {
        const k = key(name)
        return k ? this.dispatch(k, req) : Promise.resolve({ output: `computer ${name} has no registered runner`, isError: true })
      },
    }
  }

  has(name: string) {
    return !!this.runners()[name]?.tokenHash
  }

  online(name: string) {
    const c = this.conns.get(name)
    return !!c && (!!c.waiter || Date.now() - c.lastSeen < ONLINE_GRACE_MS)
  }

  skills(name: string): InstalledSkill[] {
    return this.has(name) ? this.conns.get(name)?.skills ?? [] : []
  }

  rex(name: string): RexStatus | undefined {
    return this.has(name) && this.online(name) ? this.conns.get(name)?.rex : undefined
  }

  async configureRex(key: string, enabled: boolean): Promise<void> {
    const c = this.conns.get(key)
    const state = this.rex(key)
    if (!c || !state || (enabled && state === 'missing')) throw new Error('Connect this computer and install Rex first.')
    const session = c.session
    const result = await this.dispatch(key, { tool: 'rex_config', args: { enabled } })
    if (result.isError || session !== c.session || c !== this.conns.get(key)) throw new Error('Could not confirm the change. Check Rex on this computer and refresh.')
    c.rex = enabled ? 'ready' : 'off'
  }

  desktop(name: string): boolean {
    return this.has(name) && this.conns.get(name)?.desktop === true
  }

  mcp(name: string): LocalReport[] {
    return this.has(name) ? this.conns.get(name)?.mcp ?? [] : []
  }

  lastSeen(name: string): string | undefined {
    const t = this.conns.get(name)?.lastSeen
    return t ? new Date(t).toISOString() : undefined
  }

  async dispatch(name: string, req: RunRequest): Promise<RunResponse> {
    if (!this.has(name)) return { output: `computer ${this.label(name)} has no registered runner`, isError: true }
    // A sleeping computer has no poll waiting: wake it. (online() stays true for a while after a runner
    // stops, which is right for a laptop that's reconnecting, but a sandbox that stopped won't.)
    const c0 = this.conns.get(name)
    const polling = !!c0 && (!!c0.waiter || Date.now() - c0.lastSeen < 3_000)
    if (!polling && this.waker?.can(name)) {
      try {
        await this.waker.wake(name)
        const until = Date.now() + WAKE_MS
        while (!this.online(name) && Date.now() < until) await new Promise((r) => setTimeout(r, 300))
      } catch (e: any) {
        return { output: `computer ${this.label(name)} couldn't start: ${e?.message ?? e}`, isError: true }
      }
      if (!this.online(name)) return { output: `computer ${this.label(name)} didn't start in time; try again`, isError: true }
    }
    if (!this.online(name)) {
      // Seen lately: a laptop waking from sleep or a runner restarting reconnects within seconds, so give it a moment.
      const last = this.conns.get(name)?.lastSeen
      if (last && Date.now() - last < RECONNECT_RECENT_MS) {
        const until = Date.now() + RECONNECT_WAIT_MS
        while (!this.online(name) && Date.now() < until) await new Promise((r) => setTimeout(r, 300))
      }
    }
    if (!this.online(name)) {
      const seen = this.lastSeen(name)
      return { output: `computer ${this.label(name)} is offline${seen ? ` (last seen ${seen})` : ''}: its runner isn't connected. If your principal is using it, it may be asleep or reconnecting; try again in a minute.`, isError: true }
    }
    const c = this.conn(name)
    return new Promise((resolve) => {
      c.queue.push({ job: { id: crypto.randomUUID(), ...req }, queuedAt: Date.now(), resolve })
      this.flush(c)
    })
  }

  /** A runner's long poll: resolves with jobs as soon as there are any, or empty after a while. */
  poll(name: string, session: string, running: string[], closed: AbortSignal, skills?: unknown, desktop?: unknown, mcp?: unknown, rex?: unknown): Promise<PollResponse> {
    // Missing metadata (older clients) clears any previous index.
    this.conn(name).skills = sanitizeSkills(skills)
    this.conn(name).desktop = desktop === true
    this.conn(name).rex = rex === 'ready' || rex === 'off' || rex === 'missing' ? rex : undefined
    // Names and tool lists only: a runner never reports, and the host never sends, a command line.
    this.conn(name).mcp = sanitizeMcpReport(mcp)
    const c = this.conn(name)
    c.lastSeen = Date.now()
    if (c.session && c.session !== session) {
      for (const p of c.inflight.values()) this.finish(c, p, `computer ${this.label(name)}'s runner restarted while running this call; it may or may not have run`)
    }
    const fresh = c.session !== session
    c.session = session
    // Delivered jobs this runner doesn't know about were lost on the way (a dropped poll response).
    const known = new Set(running)
    for (const p of c.inflight.values()) {
      if (p.session === session && !known.has(p.job.id)) this.finish(c, p, `computer ${this.label(name)}'s runner never received this call`)
    }
    c.waiter?.({ jobs: [], cancel: [] }) // a newer poll replaces an older one
    // A new runner process gets an immediate answer, so it knows it's connected.
    if (fresh && !c.queue.length) return Promise.resolve({ jobs: [], cancel: c.cancel.splice(0) })
    return new Promise((resolve) => {
      const timer = setTimeout(() => done({ jobs: [], cancel: [] }), POLL_WAIT_MS)
      const done = (r: PollResponse) => {
        clearTimeout(timer)
        if (c.waiter === done) c.waiter = undefined
        c.lastSeen = Date.now()
        resolve(r)
      }
      // The runner hung up: don't hand this poll any jobs.
      closed.addEventListener('abort', () => done({ jobs: [], cancel: [] }), { once: true })
      c.waiter = done
      this.flush(c)
    })
  }

  /** A runner's result for a job it was given. False if the job is unknown (already failed or finished). */
  result(name: string, id: string, r: RunResponse): boolean {
    const c = this.conns.get(name)
    const p = c?.inflight.get(id)
    if (!c || !p) return false
    c.lastSeen = Date.now()
    c.inflight.delete(id)
    const res: RunResponse = { output: typeof r.output === 'string' ? r.output : String(r.output ?? ''), isError: r.isError === true }
    if (Array.isArray(r.content)) res.content = toolContent(r.content)
    if (r.details !== undefined) res.details = r.details
    p.resolve(res)
    return true
  }

  /** Forget a computer: fail its pending jobs. */
  forget(name: string) {
    const c = this.conns.get(name)
    if (!c) return
    for (const p of [...c.queue, ...c.inflight.values()]) p.resolve({ output: `computer ${this.label(name)} was removed`, isError: true })
    c.waiter?.({ jobs: [], cancel: [] })
    this.conns.delete(name)
  }

  private flush(c: Conn) {
    if (!c.waiter || (!c.queue.length && !c.cancel.length)) return
    const jobs = c.queue.splice(0)
    const t = Date.now()
    for (const p of jobs) {
      p.deliveredAt = t
      p.session = c.session
      c.inflight.set(p.job.id, p)
    }
    c.waiter({ jobs: jobs.map((p) => p.job), cancel: c.cancel.splice(0) })
  }

  private finish(c: Conn, p: Pending, error: string, cancel = false) {
    c.inflight.delete(p.job.id)
    c.queue = c.queue.filter((q) => q !== p)
    if (cancel) {
      c.cancel.push(p.job.id)
      this.flush(c)
    }
    p.resolve({ output: error, isError: true })
  }

  private sweep() {
    const t = Date.now()
    for (const [name, c] of this.conns) {
      const gone = !this.online(name)
      for (const p of c.queue) {
        if (gone || t - p.queuedAt > PICKUP_MS) this.finish(c, p, `computer ${this.label(name)} did not pick up this call (offline?)`)
      }
      for (const p of c.inflight.values()) {
        if (gone) this.finish(c, p, `computer ${this.label(name)} went offline while running this call`)
        else if (t - p.deliveredAt! > JOB_MS) this.finish(c, p, `computer ${this.label(name)} did not finish this call in ${JOB_MS / 1000}s; cancelled`, true)
      }
    }
  }
}
