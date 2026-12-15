// What each agent and owner costs to run: the runtime meter.
//
// usage.ts counts what model calls cost at the provider. This counts the rest of what an agent uses,
// so Languid's own bills (Fly for the service and PDS, Modal for sandboxes) can be spread over the
// agents that caused them: steps (advance() calls), runs by kind, tool calls by where they ran, model
// tokens by who paid (Languid's key or the owner's own), transcription seconds, sandbox seconds, and
// a daily sample of how much each agent stores and where. Counts only, never content.
//
// Kept on the service host in state.json (`state.meter`), a row per owner, day and agent, so it stays
// small however busy an agent is. Owners on their own PDS are metered the same way: the service does
// their steps and tool calls wherever their records live; only their storage isn't Languid's cost.
// Days older than METER_DAYS are dropped.
//
// estimateCosts turns the counters and a period's bills into an estimated cost per step, per agent and
// per owner (`languid admin costs`). Runtime isn't charged for (Cameron, 2026-11-26): this measures it,
// and fairUseRefusal is where a daily step limit per agent goes once one is set (LANGUID_FAIR_USE_STEPS).

import type { State } from './state.ts'
import type { StateView } from './state-access.ts'
import { hostStore } from './host-store.ts'
import { processEnv } from './config.ts'

export const METER_DAYS = 90
/** Sample an agent's storage at most this often. */
export const STORAGE_SAMPLE_MS = 24 * 3600_000

/**
 * The model-call option that marks a call as a step: set by the service's own step callers (chat
 * turns and tasks in harness.ts, wakeups, a client's model.stream), and removed by meteredModels
 * before the provider sees it. Not set inside advance(): remote step workers run advance() on
 * models that aren't metered, and must not pass it on.
 */
export const STEP_OPTION = 'languidStep'

/** Where a tool call ran: an owner's own computer (runner), Languid's cloud sandbox, or the service itself (block_*, xrpc, web_search...). */
export type Placement = 'runner' | 'sandbox' | 'service'
export type Tokens = { calls: number; input: number; output: number; cached: number }

/** One agent's runtime on one day. The agent key '' holds what belongs to the owner, not an agent (their sandbox's uptime). */
export interface RuntimeTotals {
  /** advance() calls: one model call each, the unit of service work. */
  steps: number
  /** Steps that failed (the provider errored or the run was stopped mid-call). Counted in `steps` too. */
  failedSteps: number
  /** Chat turns and tasks (runs.ts 'chat' and 'helper'). */
  runs: number
  /** Schedule wakeups ('wakeup' runs). */
  wakeups: number
  /** Machine runs. */
  machineRuns: number
  /** Wall time of runs, ms: mostly waiting on models and tools, so an upper bound on service time. */
  runMs: number
  toolCalls: Record<Placement, number>
  /** Model calls on Languid's keys. */
  hosted: Tokens
  /** Model calls on the owner's own key or plan: free to Languid but still a step. */
  ownKey: Tokens
  transcriptionSeconds: number
  /** Seconds the owner's cloud sandbox ran (under agent '' only: a sandbox is the owner's, not an agent's). */
  sandboxSeconds: number
}

/** How much an agent stores, from its last sample. `location` is who pays for it. */
export interface StorageSample {
  at: string
  /** 'languid': its space is on Languid's PDS. 'own': on the owner's own PDS, so not Languid's cost. */
  location: 'languid' | 'own'
  records: number
  /** Bytes of the records as JSON: close to what the PDS stores, before its own indexes. */
  recordBytes: number
  /** Bytes of blobs the records refer to (images). */
  blobBytes: number
  /** Some threads were held as stubs (bodies not in memory) when sampled, so the bytes are a lower bound. */
  partial?: boolean
}

export interface OwnerMeter {
  /** Day (UTC, YYYY-MM-DD) → agent ('' for the owner) → totals. */
  days: Record<string, Record<string, RuntimeTotals>>
  /** Agent → its latest storage sample. */
  storage?: Record<string, StorageSample>
  /** Their sandbox volume's size, when last seen. */
  volume?: { at: string; bytes: number }
}

const tokens = (): Tokens => ({ calls: 0, input: 0, output: 0, cached: 0 })
export const zeroRuntime = (): RuntimeTotals => ({
  steps: 0,
  failedSteps: 0,
  runs: 0,
  wakeups: 0,
  machineRuns: 0,
  runMs: 0,
  toolCalls: { runner: 0, sandbox: 0, service: 0 },
  hosted: tokens(),
  ownKey: tokens(),
  transcriptionSeconds: 0,
  sandboxSeconds: 0,
})

const dayOf = (at: Date | string) => (typeof at === 'string' ? at : at.toISOString()).slice(0, 10)

/** The totals for `agent` on the day of `at` inside `m`, made if need be; old days dropped. */
function rowIn(m: OwnerMeter, agent: string, at: Date | string): RuntimeTotals {
  const day = dayOf(at)
  const t = ((m.days[day] ??= {})[agent] ??= zeroRuntime())
  const cutoff = new Date(Date.parse(`${day}T00:00:00Z`) - METER_DAYS * 86_400_000).toISOString().slice(0, 10)
  for (const d of Object.keys(m.days)) if (d < cutoff) delete m.days[d]
  return t
}

/** Mutate `did`'s meter in `host.sqlite` when open, otherwise in `state.meter`. */
function mutateMeter(state: State | undefined, did: string, fn: (m: OwnerMeter) => void) {
  const hs = hostStore()
  if (hs) {
    hs.changeMeter(did, fn)
    return
  }
  const m = ((state!.meter ??= {})[did] ??= { days: {} })
  fn(m)
}

/** A step (one model call made by advance()) ended. Its tokens are counted to whoever paid for them. */
export function meterStep(state: State, did: string, agent: string, call: { input: number; output: number; cached: number; ownKey?: boolean; failed?: boolean }, at: Date = new Date()) {
  mutateMeter(state, did, (m) => {
    const t = rowIn(m, agent, at)
    t.steps++
    if (call.failed) t.failedSteps++
    const k = call.ownKey ? t.ownKey : t.hosted
    k.calls++
    k.input += call.input
    k.output += call.output
    k.cached += call.cached
  })
}

/** A model call that wasn't a step (titles, compaction, the auto-approve check): its tokens only. */
export function meterCall(state: State, did: string, agent: string, call: { input: number; output: number; cached: number; ownKey?: boolean }, at: Date = new Date()) {
  mutateMeter(state, did, (m) => {
    const t = rowIn(m, agent, at)
    const k = call.ownKey ? t.ownKey : t.hosted
    k.calls++
    k.input += call.input
    k.output += call.output
    k.cached += call.cached
  })
}

/** A run ended (src/runs.ts): count it by kind, with its tool calls by placement. */
export function meterRun(state: State, did: string, agent: string, run: { kind: 'chat' | 'helper' | 'machine' | 'wakeup'; durationMs: number; tools?: Partial<Record<Placement, number>> }, at: Date = new Date()) {
  mutateMeter(state, did, (m) => {
    const t = rowIn(m, agent, at)
    if (run.kind === 'machine') t.machineRuns++
    else if (run.kind === 'wakeup') t.wakeups++
    else t.runs++
    t.runMs += Math.max(0, run.durationMs || 0)
    for (const p of ['runner', 'sandbox', 'service'] as const) t.toolCalls[p] += run.tools?.[p] ?? 0
  })
}

export function meterTranscription(state: State, did: string, agent: string, seconds: number, at: Date = new Date()) {
  if (!Number.isFinite(seconds) || seconds <= 0) return
  mutateMeter(state, did, (m) => {
    rowIn(m, agent, at).transcriptionSeconds += seconds
  })
}

/** The owner's sandbox ran `seconds`, ending at `at`. Counted to the owner (agent ''), not an agent. */
export function meterSandbox(state: State, did: string, seconds: number, at: Date = new Date()) {
  if (!Number.isFinite(seconds) || seconds <= 0) return
  mutateMeter(state, did, (m) => {
    rowIn(m, '', at).sandboxSeconds += seconds
  })
}

/** The cloud sandbox's computer name (sandboxes.ts SANDBOX_COMPUTER), here so this needn't load Modal's SDK. */
export const SANDBOX_COMPUTER_NAME = 'languid-cloud'

/** Where a tool call ran, from the computer it was placed on. */
export const placementOf = (computer: unknown): Placement => (typeof computer === 'string' && computer ? (computer === SANDBOX_COMPUTER_NAME ? 'sandbox' : 'runner') : 'service')

/** Whether `agent`'s storage is due a new sample. */
export function storageDue(state: StateView, did: string, agent: string, now = Date.now()): boolean {
  const s = (hostStore()?.getMeter(did) ?? state.meter?.[did])?.storage?.[agent]
  return !s || now - Date.parse(s.at) >= STORAGE_SAMPLE_MS
}

export function meterStorage(state: State, did: string, agent: string, sample: Omit<StorageSample, 'at'>, at: Date = new Date()) {
  mutateMeter(state, did, (m) => {
    ;(m.storage ??= {})[agent] = { at: at.toISOString(), ...sample }
  })
}

/** Measure what some records take: their count, their bytes as JSON, and the blobs (images) they refer to, each counted once. */
export function measureRecords(records: Iterable<{ value: unknown }>): { records: number; recordBytes: number; blobBytes: number } {
  let n = 0
  let recordBytes = 0
  let blobBytes = 0
  const seen = new Set<string>()
  const walk = (x: unknown, depth: number) => {
    if (!x || typeof x !== 'object' || depth > 8) return
    if (Array.isArray(x)) {
      for (const y of x) walk(y, depth + 1)
      return
    }
    const v = x as { $type?: unknown; size?: unknown; ref?: { $link?: unknown } | string }
    // A blob ref: { $type: 'blob', ref: { $link }, size }.
    if (v.$type === 'blob' && typeof v.size === 'number') {
      const id = String((typeof v.ref === 'object' ? v.ref?.$link : v.ref) ?? '')
      if (!id || !seen.has(id)) {
        if (id) seen.add(id)
        blobBytes += v.size
      }
      return
    }
    for (const y of Object.values(v)) walk(y, depth + 1)
  }
  for (const r of records) {
    n++
    recordBytes += Buffer.byteLength(JSON.stringify(r.value) ?? '')
    walk(r.value, 0)
  }
  return { records: n, recordBytes, blobBytes }
}

/** Whether a space lives on Languid's PDS ('languid') or the owner's own ('own'). An unknown PDS is Languid's. */
export const storageLocation = (agentPds: string | undefined, languidPds: string): 'languid' | 'own' => (agentPds && agentPds.replace(/\/+$/, '') !== languidPds.replace(/\/+$/, '') ? 'own' : 'languid')

// Fair use. Runtime is free for now, within a generous daily limit per agent (Cameron, 2026-11-26).

/** The daily step limit per agent, from LANGUID_FAIR_USE_STEPS; undefined (no limit) when unset or not a positive number. */
export function fairUseLimit(env: NodeJS.ProcessEnv = processEnv()): number | undefined {
  const n = Number(env.LANGUID_FAIR_USE_STEPS)
  return Number.isInteger(n) && n > 0 ? n : undefined
}

/** Steps `agent` has taken today (UTC). */
export function stepsToday(state: StateView, did: string, agent: string, now = new Date()): number {
  return (hostStore()?.getMeter(did) ?? state.meter?.[did])?.days[dayOf(now)]?.[agent]?.steps ?? 0
}

/** Why `agent` may not take another step today, or undefined. Checked before each step's model call (owners.ts meteredModels). */
export function fairUseRefusal(state: StateView, did: string, agent: string, limit: number | undefined, now = new Date()): string | undefined {
  if (!limit || !agent) return undefined
  const used = stepsToday(state, did, agent, now)
  return used >= limit ? `${agent} has taken ${used} steps today, this service's fair-use limit per agent; it can go on tomorrow (00:00 UTC)` : undefined
}

export class FairUseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FairUseError'
  }
}

// Turning counts into costs.

/** What Languid paid over a period, in US dollars, from the providers' invoices. */
export interface Bills {
  from: string
  /** Exclusive, YYYY-MM-DD. */
  to: string
  /** The service's Fly app (compute and its volume). Spread over steps. */
  serviceUsd: number
  /** The PDS's Fly app. Spread over GB stored on Languid's PDS. */
  pdsUsd: number
  /** Modal: sandboxes and volumes. Spread over sandbox seconds. */
  modalUsd: number
}

export interface AgentCost {
  owner: string
  agent: string
  steps: number
  runs: number
  wakeups: number
  machineRuns: number
  toolCalls: Record<Placement, number>
  hosted: Tokens
  ownKey: Tokens
  sandboxSeconds: number
  transcriptionSeconds: number
  storage?: StorageSample
  /** Estimated US dollars: the service's share by steps, the PDS by storage, Modal by sandbox time. */
  serviceUsd: number
  pdsUsd: number
  sandboxUsd: number
  totalUsd: number
}

export interface CostEstimate {
  bills: Bills
  steps: number
  sandboxSeconds: number
  /** GB on Languid's PDS, from the latest samples. */
  languidGb: number
  /** The service's bill over its steps: what one step costs to run, before models and sandboxes. */
  usdPerStep: number
  usdPerSandboxHour: number
  /** The PDS bill over what it stores, for the period. */
  usdPerGb: number
  agents: AgentCost[]
  owners: { owner: string; steps: number; totalUsd: number; agents: number }[]
}

/**
 * Spread a period's bills over what was metered in it. The service bill is shared by steps, the
 * PDS bill by bytes stored on Languid's PDS (records and blobs; agents on their own PDS take none),
 * and the Modal bill by sandbox seconds, each owner's sandbox time then shared among their agents by
 * the tool calls they sent it. Model and transcription spend aren't here: usage.ts has them, at cost.
 */
export function estimateCosts(state: StateView, bills: Bills, metersOverride?: Record<string, OwnerMeter>): CostEstimate {
  const per = new Map<string, AgentCost>()
  const ownerSandbox = new Map<string, number>()
  const key = (o: string, a: string) => `${o}\0${a}`
  const get = (owner: string, agent: string) => {
    let c = per.get(key(owner, agent))
    if (!c) {
      const z = zeroRuntime()
      c = { owner, agent, steps: 0, runs: 0, wakeups: 0, machineRuns: 0, toolCalls: z.toolCalls, hosted: z.hosted, ownKey: z.ownKey, sandboxSeconds: 0, transcriptionSeconds: 0, serviceUsd: 0, pdsUsd: 0, sandboxUsd: 0, totalUsd: 0 }
      per.set(key(owner, agent), c)
    }
    return c
  }
  const meters = metersOverride ?? hostStore()?.allMeters() ?? state.meter ?? {}
  for (const [owner, m] of Object.entries(meters)) {
    for (const [day, agents] of Object.entries(m.days)) {
      if (day < bills.from || day >= bills.to) continue
      for (const [agent, t] of Object.entries(agents)) {
        if (!agent) {
          ownerSandbox.set(owner, (ownerSandbox.get(owner) ?? 0) + t.sandboxSeconds)
          continue
        }
        const c = get(owner, agent)
        c.steps += t.steps
        c.runs += t.runs
        c.wakeups += t.wakeups
        c.machineRuns += t.machineRuns
        for (const p of ['runner', 'sandbox', 'service'] as const) c.toolCalls[p] += t.toolCalls[p]
        for (const k of ['hosted', 'ownKey'] as const) for (const f of ['calls', 'input', 'output', 'cached'] as const) c[k][f] += t[k][f]
        c.transcriptionSeconds += t.transcriptionSeconds
      }
    }
    for (const [agent, s] of Object.entries(m.storage ?? {})) get(owner, agent).storage = s
  }
  // An owner's sandbox time goes to their agents by the tool calls each sent it; evenly if none did.
  for (const [owner, seconds] of ownerSandbox) {
    const mine = [...per.values()].filter((c) => c.owner === owner)
    const calls = mine.reduce((n, c) => n + c.toolCalls.sandbox, 0)
    const targets = mine.length ? mine : [get(owner, '')]
    for (const c of targets) c.sandboxSeconds += calls ? (seconds * c.toolCalls.sandbox) / calls : seconds / targets.length
  }
  const agents = [...per.values()]
  const steps = agents.reduce((n, c) => n + c.steps, 0)
  const sandboxSeconds = agents.reduce((n, c) => n + c.sandboxSeconds, 0)
  const bytesOn = (c: AgentCost) => (c.storage?.location === 'languid' ? c.storage.recordBytes + c.storage.blobBytes : 0)
  const languidBytes = agents.reduce((n, c) => n + bytesOn(c), 0)
  const usdPerStep = steps ? bills.serviceUsd / steps : 0
  const usdPerSandboxSecond = sandboxSeconds ? bills.modalUsd / sandboxSeconds : 0
  const usdPerByte = languidBytes ? bills.pdsUsd / languidBytes : 0
  for (const c of agents) {
    c.serviceUsd = c.steps * usdPerStep
    c.sandboxUsd = c.sandboxSeconds * usdPerSandboxSecond
    c.pdsUsd = bytesOn(c) * usdPerByte
    c.totalUsd = c.serviceUsd + c.sandboxUsd + c.pdsUsd
  }
  agents.sort((a, b) => b.totalUsd - a.totalUsd || b.steps - a.steps)
  const owners = new Map<string, { owner: string; steps: number; totalUsd: number; agents: number }>()
  for (const c of agents) {
    const o = owners.get(c.owner) ?? { owner: c.owner, steps: 0, totalUsd: 0, agents: 0 }
    o.steps += c.steps
    o.totalUsd += c.totalUsd
    if (c.agent) o.agents++
    owners.set(c.owner, o)
  }
  return {
    bills,
    steps,
    sandboxSeconds,
    languidGb: languidBytes / 1e9,
    usdPerStep,
    usdPerSandboxHour: usdPerSandboxSecond * 3600,
    usdPerGb: languidBytes ? bills.pdsUsd / (languidBytes / 1e9) : 0,
    agents,
    owners: [...owners.values()].sort((a, b) => b.totalUsd - a.totalUsd),
  }
}

/** The bills from `languid admin costs` flags: --from and --to (YYYY-MM-DD, `to` exclusive; default this month so far), and each bill in US dollars. */
export function billsFrom(values: Record<string, unknown>, now = new Date()): Bills {
  const day = /^\d{4}-\d{2}-\d{2}$/
  const from = typeof values.from === 'string' ? values.from : `${now.toISOString().slice(0, 7)}-01`
  const to = typeof values.to === 'string' ? values.to : new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10)
  if (!day.test(from) || !day.test(to) || to <= from) throw new Error('--from and --to are days (YYYY-MM-DD), --to after --from')
  const usd = (k: string) => {
    const v = values[k]
    if (v === undefined) return 0
    const n = Number(v)
    if (!Number.isFinite(n) || n < 0) throw new Error(`--${k} is an amount in US dollars`)
    return n
  }
  return { from, to, serviceUsd: usd('service-usd'), pdsUsd: usd('pds-usd'), modalUsd: usd('modal-usd') }
}

/** `languid admin costs` as text: the rates, then owners and their agents, costliest first. `names` maps owner DIDs to handles. */
export function costReport(e: CostEstimate, names: Record<string, string> = {}): string {
  const usd = (n: number) => (n === 0 ? '$0' : n < 0.01 ? `$${n.toPrecision(2)}` : `$${n.toFixed(2)}`)
  const mb = (s?: StorageSample) => (s ? `${s.partial ? '≥' : ''}${((s.recordBytes + s.blobBytes) / 1e6).toFixed(1)} MB${s.location === 'own' ? ' (own PDS)' : ''}` : '-')
  const lines = [
    `${e.bills.from} to ${e.bills.to}: ${e.steps} steps, ${(e.sandboxSeconds / 3600).toFixed(1)} sandbox hours, ${e.languidGb.toFixed(3)} GB on Languid's PDS`,
    `per step ${usd(e.usdPerStep)} (service ${usd(e.bills.serviceUsd)})  per sandbox hour ${usd(e.usdPerSandboxHour)} (Modal ${usd(e.bills.modalUsd)})  per GB ${usd(e.usdPerGb)} (PDS ${usd(e.bills.pdsUsd)})`,
    'Model, search and voice spend are in /usage, at provider cost.',
    '',
  ]
  for (const o of e.owners) {
    lines.push(`${names[o.owner] ?? o.owner}  ${usd(o.totalUsd)}  ${o.steps} steps  ${o.agents} agent(s)`)
    for (const a of e.agents.filter((x) => x.owner === o.owner)) {
      const tools = `${a.toolCalls.service}/${a.toolCalls.runner}/${a.toolCalls.sandbox}`
      lines.push(
        `  ${(a.agent || '(owner)').padEnd(20)} ${usd(a.totalUsd).padStart(8)}  steps ${a.steps}  runs ${a.runs}  wakeups ${a.wakeups}  machine ${a.machineRuns}  tools svc/runner/sbx ${tools}  tokens hosted ${a.hosted.input + a.hosted.output} own ${a.ownKey.input + a.ownKey.output}  sandbox ${(a.sandboxSeconds / 3600).toFixed(2)} h  voice ${(a.transcriptionSeconds / 60).toFixed(1)} min  storage ${mb(a.storage)}`,
      )
    }
  }
  return lines.join('\n')
}
