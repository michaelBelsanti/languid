// Imports are background work: they may use only a share of an account's PDS write budget, so the agent's own
// writes (replies, memory, the examiner) always have room (Cameron's 142 MB import used up cameron.stream's whole
// budget on 2026-12-11 and starved his examiner with 429s).
//
// A PDS limits writes per account by points: by default 5,000 an hour and 35,000 a day, a create costing 3, an
// update 2 and a delete 1 (PDS_RATE_LIMITS_ENABLED). An import here spends at most LANGUID_IMPORT_PDS_SHARE (35%)
// of each window, counted per account over a sliding hour and day. The spend log is kept on the volume, so a
// restart doesn't forget what was spent. A PDS 429 on an import write also pauses every import for that account
// until the reset it named.
//
// Agent accounts this installation made live on its own PDS, which lets the service's bypass key through, so
// their imports aren't paced (a 429 still pauses them). A self agent writes on the owner's own PDS: paced.

import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomicQuiet } from './durable.ts'
import { home } from './state.ts'
import { dropped } from './dropped.ts'
import { processEnv } from './config.ts'

export const POINTS = { create: 3, update: 2, delete: 1 } as const

const HOUR = 3600_000
const DAY = 24 * HOUR
const MINUTE = 60_000

const num = (v: string | undefined, d: number) => {
  const n = Number(v)
  return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : d
}

export interface BudgetLimits {
  hourPoints: number
  dayPoints: number
  /** The share of each window imports may spend, 0 to 1. */
  share: number
}

export function budgetLimits(env: NodeJS.ProcessEnv = processEnv()): BudgetLimits {
  return {
    hourPoints: num(env.LANGUID_IMPORT_PDS_HOUR_POINTS, 5000),
    dayPoints: num(env.LANGUID_IMPORT_PDS_DAY_POINTS, 35_000),
    share: Math.min(1, num(env.LANGUID_IMPORT_PDS_SHARE, 0.35)),
  }
}

interface Account {
  /** [minute start (ms), points spent in it], oldest first, the last day only. */
  spent: [number, number][]
  /** No import writes before this (a PDS 429). */
  pausedUntil?: number
}

export class ImportBudget {
  private accounts = new Map<string, Account>()
  private readonly file: string | undefined
  private readonly now: () => number
  readonly limits: BudgetLimits

  constructor(o: { file?: string; now?: () => number; limits?: BudgetLimits } = {}) {
    this.file = o.file
    this.now = o.now ?? Date.now
    this.limits = o.limits ?? budgetLimits()
    if (this.file) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, Account>
        for (const [did, a] of Object.entries(saved)) if (Array.isArray(a?.spent)) this.accounts.set(did, { spent: a.spent.filter((x) => Array.isArray(x) && x.length === 2), ...(a.pausedUntil ? { pausedUntil: a.pausedUntil } : {}) })
      } catch (e) {
        dropped('None yet, or unreadable: start empty', e)
      }
    }
  }

  /** Most points one call may spend: a batch bigger than this has to be split. */
  get maxPoints() {
    return Math.floor(Math.min(this.limits.hourPoints, this.limits.dayPoints) * this.limits.share)
  }

  private account(did: string): Account {
    let a = this.accounts.get(did)
    if (!a) this.accounts.set(did, (a = { spent: [] }))
    const t = this.now()
    while (a.spent.length && a.spent[0][0] <= t - DAY) a.spent.shift()
    return a
  }

  /** Milliseconds until `points` may be spent for `did` (0: now). */
  waitFor(did: string, points: number): number {
    const a = this.account(did)
    const t = this.now()
    let wait = Math.max(0, (a.pausedUntil ?? 0) - t)
    for (const [window, limit] of [[HOUR, this.limits.hourPoints], [DAY, this.limits.dayPoints]] as const) {
      const cap = limit * this.limits.share
      const inWindow = a.spent.filter(([m]) => m > t - window)
      let sum = inWindow.reduce((s, [, p]) => s + p, 0)
      // Drop the oldest minutes until it fits: it fits once the last one dropped has left the window.
      for (const [m, p] of inWindow) {
        if (sum + points <= cap) break
        sum -= p
        wait = Math.max(wait, m + MINUTE + window - t)
      }
    }
    return wait
  }

  /** Points spent for `did` now. */
  spend(did: string, points: number) {
    if (points <= 0) return
    const a = this.account(did)
    const m = Math.floor(this.now() / MINUTE) * MINUTE
    const last = a.spent.at(-1)
    if (last && last[0] === m) last[1] += points
    else a.spent.push([m, points])
    this.save()
  }

  /** The PDS said to stop (a 429): no import writes for `did` for `ms`. */
  pause(did: string, ms: number) {
    const a = this.account(did)
    a.pausedUntil = Math.max(a.pausedUntil ?? 0, this.now() + ms)
    this.save()
  }

  /** When `did`'s imports may write again, if they're paused. */
  pausedUntil(did: string): number | undefined {
    const p = this.accounts.get(did)?.pausedUntil
    return p && p > this.now() ? p : undefined
  }

  private save() {
    if (!this.file) return
    const out: Record<string, Account> = {}
    for (const [did, a] of this.accounts) if (a.spent.length || (a.pausedUntil ?? 0) > this.now()) out[did] = a
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    writeFileAtomicQuiet(this.file, JSON.stringify(out))
  }
}

let shared: ImportBudget | undefined
/** The service's one budget, kept on the volume. */
export function importBudget(): ImportBudget {
  shared ??= new ImportBudget({ file: path.join(home(), 'import-budget.json') })
  return shared
}

/** Points a list of writes costs. */
export const pointsOf = (writes: { op?: string }[]) => writes.reduce((s, w) => s + (POINTS[(w.op ?? 'create') as keyof typeof POINTS] ?? 3), 0)
