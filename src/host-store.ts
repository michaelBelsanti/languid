// Durable high-churn host runtime state in `host.sqlite` beside `state.json`.
//
// `state.json` still holds installation bootstrap config, client/runner state and sealed secrets,
// while counters and per-turn runtime tables live here as single-row SQLite writes so turns,
// model calls, approvals and background jobs no longer rewrite the entire JSON file.
//
// When no HostStore is open (CLI commands other than `admin costs`, unit tests without a service),
// callers fall back to `state.*` seamlessly.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ChatAdmission, State } from './state.ts'
import type { OwnerMeter } from './meter.ts'
import { getEnv } from './config.ts'

export interface OwnerCounters {
  spentUsd: number
  providerCostUsd: number
  lastSeenAt?: string
}

/**
 * High-churn host tables in SQLite (WAL + FULL sync + busy_timeout), mirrored in memory for
 * synchronous reads. Not derived data: a file that won't open is left alone (boot falls back
 * to state.json).
 */
export class HostStore {
  private db: DatabaseSync
  private meters = new Map<string, OwnerMeter>()
  private counters = new Map<string, OwnerCounters>()
  private admissions = new Map<string, ChatAdmission>()
  private kv = new Map<string, Map<string, unknown>>()
  readonly file: string

  private stmtUpsertMeter
  private stmtDeleteMeter
  private stmtUpsertCounters
  private stmtDeleteCounters
  private stmtUpsertAdmission
  private stmtDeleteAdmission
  private stmtUpsertKv
  private stmtDeleteKv
  private stmtDeleteKvNs

  /** A file path, or ':memory:'. */
  constructor(file: string) {
    this.file = file
    if (file !== ':memory:') {
      if (getEnv('NODE_TEST_CONTEXT') && (!getEnv('LANGUID_HOME') || path.resolve(path.dirname(file)) === path.resolve(os.homedir(), '.languid'))) {
        throw new Error('tests must set LANGUID_HOME to a directory of their own before opening host.sqlite')
      }
      fs.mkdirSync(path.dirname(file), { recursive: true })
    }
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS owner_meter (did TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS owner_counters (did TEXT PRIMARY KEY, spent_usd REAL NOT NULL, provider_cost_usd REAL NOT NULL, last_seen_at TEXT, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chat_admissions (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS kv_state (ns TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (ns, key));
    `)
    for (const r of this.db.prepare('SELECT did, value FROM owner_meter').all() as { did: string; value: string }[]) {
      this.meters.set(r.did, JSON.parse(r.value))
    }
    for (const r of this.db.prepare('SELECT did, spent_usd, provider_cost_usd, last_seen_at FROM owner_counters').all() as { did: string; spent_usd: number; provider_cost_usd: number; last_seen_at: string | null }[]) {
      this.counters.set(r.did, { spentUsd: r.spent_usd, providerCostUsd: r.provider_cost_usd, ...(r.last_seen_at ? { lastSeenAt: r.last_seen_at } : {}) })
    }
    for (const r of this.db.prepare('SELECT key, value FROM chat_admissions').all() as { key: string; value: string }[]) {
      this.admissions.set(r.key, JSON.parse(r.value))
    }
    for (const r of this.db.prepare('SELECT ns, key, value FROM kv_state').all() as { ns: string; key: string; value: string }[]) {
      let m = this.kv.get(r.ns)
      if (!m) this.kv.set(r.ns, (m = new Map()))
      m.set(r.key, JSON.parse(r.value))
    }

    this.stmtUpsertMeter = this.db.prepare('INSERT INTO owner_meter (did, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (did) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    this.stmtDeleteMeter = this.db.prepare('DELETE FROM owner_meter WHERE did = ?')
    this.stmtUpsertCounters = this.db.prepare(
      'INSERT INTO owner_counters (did, spent_usd, provider_cost_usd, last_seen_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (did) DO UPDATE SET spent_usd = excluded.spent_usd, provider_cost_usd = excluded.provider_cost_usd, last_seen_at = excluded.last_seen_at, updated_at = excluded.updated_at',
    )
    this.stmtDeleteCounters = this.db.prepare('DELETE FROM owner_counters WHERE did = ?')
    this.stmtUpsertAdmission = this.db.prepare('INSERT INTO chat_admissions (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    this.stmtDeleteAdmission = this.db.prepare('DELETE FROM chat_admissions WHERE key = ?')
    this.stmtUpsertKv = this.db.prepare('INSERT INTO kv_state (ns, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (ns, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    this.stmtDeleteKv = this.db.prepare('DELETE FROM kv_state WHERE ns = ? AND key = ?')
    this.stmtDeleteKvNs = this.db.prepare('DELETE FROM kv_state WHERE ns = ?')
  }

  // ---- owner_meter ------------------------------------------------------------------------------

  getMeter(did: string): OwnerMeter | undefined {
    return this.meters.get(did)
  }

  allMeters(): Record<string, OwnerMeter> {
    return Object.fromEntries(this.meters)
  }

  changeMeter(did: string, fn: (m: OwnerMeter) => void): OwnerMeter {
    const m = this.meters.get(did) ?? { days: {} }
    fn(m)
    this.meters.set(did, m)
    this.stmtUpsertMeter.run(did, JSON.stringify(m), Date.now())
    return m
  }

  // ---- owner_counters ---------------------------------------------------------------------------

  getCounters(did: string): OwnerCounters | undefined {
    return this.counters.get(did)
  }

  spentUsd(did: string): number {
    return this.counters.get(did)?.spentUsd ?? 0
  }

  providerCostUsd(did: string): number {
    return this.counters.get(did)?.providerCostUsd ?? 0
  }

  lastSeenAt(did: string): string | undefined {
    return this.counters.get(did)?.lastSeenAt
  }

  addSpend(did: string, chargedUsd: number, providerCostUsd: number) {
    const cur = this.counters.get(did) ?? { spentUsd: 0, providerCostUsd: 0 }
    const next: OwnerCounters = {
      spentUsd: cur.spentUsd + chargedUsd,
      providerCostUsd: cur.providerCostUsd + providerCostUsd,
      ...(cur.lastSeenAt ? { lastSeenAt: cur.lastSeenAt } : {}),
    }
    this.counters.set(did, next)
    this.stmtUpsertCounters.run(did, next.spentUsd, next.providerCostUsd, next.lastSeenAt ?? null, Date.now())
  }

  setLastSeen(did: string, iso: string) {
    const cur = this.counters.get(did) ?? { spentUsd: 0, providerCostUsd: 0 }
    const next: OwnerCounters = { ...cur, lastSeenAt: iso }
    this.counters.set(did, next)
    this.stmtUpsertCounters.run(did, next.spentUsd, next.providerCostUsd, iso, Date.now())
  }

  deleteOwner(did: string) {
    this.meters.delete(did)
    this.counters.delete(did)
    this.stmtDeleteMeter.run(did)
    this.stmtDeleteCounters.run(did)
  }

  // ---- chat_admissions --------------------------------------------------------------------------

  getAdmission(key: string): ChatAdmission | undefined {
    return this.admissions.get(key)
  }

  allAdmissions(): Record<string, ChatAdmission> {
    return Object.fromEntries(this.admissions)
  }

  setAdmission(key: string, value: ChatAdmission) {
    this.admissions.set(key, value)
    this.stmtUpsertAdmission.run(key, JSON.stringify(value), Date.now())
  }

  deleteAdmission(key: string) {
    if (!this.admissions.delete(key)) return
    this.stmtDeleteAdmission.run(key)
  }

  /** Rewrite keys/values across chat_admissions (used by spaces-move-serve during alpha->beta migration). */
  rewriteAdmissions(transform: (key: string, value: ChatAdmission) => [string, ChatAdmission]): number {
    const next = new Map<string, ChatAdmission>()
    for (const [k, v] of this.admissions) {
      const [nk, nv] = transform(k, v)
      next.set(nk, nv)
    }
    const now = Date.now()
    this.db.exec('BEGIN')
    try {
      this.db.exec('DELETE FROM chat_admissions')
      for (const [k, v] of next) this.stmtUpsertAdmission.run(k, JSON.stringify(v), now)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    this.admissions = next
    return next.size
  }

  // ---- kv_state ---------------------------------------------------------------------------------

  getKv<T = unknown>(ns: string, key: string): T | undefined {
    return this.kv.get(ns)?.get(key) as T | undefined
  }

  allKv<T = unknown>(ns: string): Record<string, T> {
    const m = this.kv.get(ns)
    return m ? (Object.fromEntries(m) as Record<string, T>) : {}
  }

  setKv(ns: string, key: string, value: unknown) {
    let m = this.kv.get(ns)
    if (!m) this.kv.set(ns, (m = new Map()))
    m.set(key, value)
    this.stmtUpsertKv.run(ns, key, JSON.stringify(value), Date.now())
  }

  deleteKv(ns: string, key: string) {
    const m = this.kv.get(ns)
    if (m) {
      m.delete(key)
      if (!m.size) this.kv.delete(ns)
    }
    this.stmtDeleteKv.run(ns, key)
  }

  replaceKvNamespace(ns: string, entries: Record<string, unknown>) {
    const next = new Map<string, unknown>(Object.entries(entries))
    const now = Date.now()
    this.db.exec('BEGIN')
    try {
      this.stmtDeleteKvNs.run(ns)
      for (const [k, v] of next) this.stmtUpsertKv.run(ns, k, JSON.stringify(v), now)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    if (next.size) this.kv.set(ns, next)
    else this.kv.delete(ns)
  }

  // ---- migration --------------------------------------------------------------------------------

  /**
   * Move any missing rows from `state` and legacy sidecar files in `homeDir` into SQLite in one
   * transaction. Returns the names of migrated sections; removes migrated sidecar files after commit.
   */
  importFromState(state: State, homeDir?: string): string[] {
    const migrated: string[] = []
    const now = Date.now()
    const putKv = (ns: string, key: string, value: unknown) => {
      let m = this.kv.get(ns)
      if (!m) this.kv.set(ns, (m = new Map()))
      if (m.has(key)) return false
      m.set(key, value)
      this.stmtUpsertKv.run(ns, key, JSON.stringify(value), now)
      return true
    }
    const sidecarsToRemove: string[] = []
    let pendingSleeps: { pass?: string }[] | undefined
    let gradeQueue: unknown[] | undefined
    if (homeDir) {
      const psFile = path.join(homeDir, 'pending-sleeps.json')
      if (fs.existsSync(psFile)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(psFile, 'utf8'))
          if (Array.isArray(parsed)) pendingSleeps = parsed
          sidecarsToRemove.push(psFile)
        } catch (e) {
          console.warn(`host-store: ignoring unreadable pending-sleeps.json: ${e instanceof Error ? e.message : e}`)
        }
      }
      const gqFile = path.join(homeDir, 'grade-queue.json')
      if (fs.existsSync(gqFile)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(gqFile, 'utf8'))
          if (Array.isArray(parsed)) gradeQueue = parsed.slice(0, 100)
          sidecarsToRemove.push(gqFile)
        } catch (e) {
          console.warn(`host-store: ignoring unreadable grade-queue.json: ${e instanceof Error ? e.message : e}`)
        }
      }
    }

    this.db.exec('BEGIN')
    try {
      let nMeter = 0
      for (const [did, m] of Object.entries(state.meter ?? {})) {
        if (this.meters.has(did)) continue
        this.meters.set(did, m)
        this.stmtUpsertMeter.run(did, JSON.stringify(m), now)
        nMeter++
      }
      if (nMeter) migrated.push(`meter(${nMeter})`)

      let nCounters = 0
      for (const [did, o] of Object.entries(state.owners ?? {})) {
        if (this.counters.has(did)) continue
        if (o.spentUsd === undefined && o.providerCostUsd === undefined && !o.lastSeenAt) continue
        const c: OwnerCounters = { spentUsd: o.spentUsd ?? 0, providerCostUsd: o.providerCostUsd ?? 0, ...(o.lastSeenAt ? { lastSeenAt: o.lastSeenAt } : {}) }
        this.counters.set(did, c)
        this.stmtUpsertCounters.run(did, c.spentUsd, c.providerCostUsd, c.lastSeenAt ?? null, now)
        nCounters++
      }
      if (nCounters) migrated.push(`owner_counters(${nCounters})`)

      let nAdm = 0
      for (const [k, v] of Object.entries(state.chatAdmissions ?? {})) {
        if (this.admissions.has(k)) continue
        this.admissions.set(k, v)
        this.stmtUpsertAdmission.run(k, JSON.stringify(v), now)
        nAdm++
      }
      if (nAdm) migrated.push(`chatAdmissions(${nAdm})`)

      for (const [ns, obj] of [
        ['trainingJobs', state.trainingJobs],
        ['routinePauses', state.routinePauses],
        ['agentPauses', state.agentPauses],
        ['completions', state.completions],
        ['passwordResets', state.passwordResets],
        ['sleepPasses', state.sleepPasses],
      ] as const) {
        let count = 0
        for (const [k, v] of Object.entries(obj ?? {})) if (putKv(ns, k, v)) count++
        if (count) migrated.push(`${ns}(${count})`)
      }

      if (state.accountMail && putKv('accountMail', 'self', state.accountMail)) migrated.push('accountMail')

      if (state.tasks?.length && !this.kv.get('tasks')?.size) {
        let count = 0
        for (const t of state.tasks) if (putKv('tasks', `${t.agent}:${t.thread}`, t)) count++
        if (count) migrated.push(`tasks(${count})`)
      }
      if (state.mcpTasks?.length && !this.kv.get('mcpTasks')?.size) {
        let count = 0
        for (const t of state.mcpTasks) if (putKv('mcpTasks', `${t.agent}:${t.call}`, t)) count++
        if (count) migrated.push(`mcpTasks(${count})`)
      }
      if (pendingSleeps?.length && !this.kv.get('pendingSleeps')?.size) {
        let count = 0
        for (const p of pendingSleeps) if (typeof p?.pass === 'string' && putKv('pendingSleeps', p.pass, p)) count++
        if (count) migrated.push(`pendingSleeps(${count})`)
      }
      if (gradeQueue?.length && !this.kv.get('gradeQueue')?.has('queue')) {
        if (putKv('gradeQueue', 'queue', gradeQueue)) migrated.push(`gradeQueue(${gradeQueue.length})`)
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
    for (const f of sidecarsToRemove) {
      try {
        fs.rmSync(f, { force: true })
      } catch (e) {
        console.warn(`host-store: couldn't remove migrated ${path.basename(f)}: ${e instanceof Error ? e.message : e}`)
      }
    }
    return migrated
  }

  close() {
    this.db.close()
  }
}

let active: HostStore | undefined
/** Keep high-churn host state in `s` from now on (the service, at boot), or in state.json again (undefined). */
export function useHostStore(s: HostStore | undefined) {
  active = s
}
export const hostStore = () => active

/** Open `host.sqlite` read-only if it exists on disk (used by CLI helpers like `admin costs`). */
export function openReadOnlyMeters(homeDir: string): Record<string, OwnerMeter> | undefined {
  const file = path.join(homeDir, 'host.sqlite')
  if (!fs.existsSync(file)) return undefined
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout = 5000;')
    const rows = db.prepare('SELECT did, value FROM owner_meter').all() as { did: string; value: string }[]
    const out: Record<string, OwnerMeter> = {}
    for (const r of rows) out[r.did] = JSON.parse(r.value)
    return out
  } finally {
    db.close()
  }
}
