// Fleet enrollment: join codes that many computers can use. A code is single-use by default (15
// minutes); a reusable one has a number of uses (or none, for unlimited), lives up to 30 days, and
// may carry labels (env=prod, role=db) that every computer joining with it gets. The service keeps
// only the code's hash (state.invites). The pure parts live here so tests need no service.

import crypto from 'node:crypto'

/** Longest a join code lives: 30 days, in minutes. */
export const MAX_TTL_MINUTES = 30 * 24 * 60
/** At most this many labels on a code or computer. */
export const MAX_LABELS = 16

const LABEL_KEY = /^[a-z0-9][a-z0-9._-]{0,31}$/
const LABEL_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/

export type Labels = Record<string, string>

/** A join code as the service keeps it, by the sha256 of the code. */
export interface InviteEntry {
  expiresAt: string
  /** Agents the computer works for; empty: all of the owner's. */
  agents: string[]
  owner?: string
  /** Made by the service for its cloud sandbox, the only invite that may use that name. */
  sandbox?: boolean
  /** Many computers may join with it. Absent: it works once, and rejoining under a taken name replaces that computer. */
  reusable?: boolean
  /** How many more computers may join with a reusable code. Absent on a reusable code: no limit. */
  usesLeft?: number
  /** How many computers have joined with it. */
  used?: number
  labels?: Labels
  createdAt?: string
}

/** A short id for a code, for listing and revoking: the first 12 hex digits of its hash. */
export const inviteId = (hash: string) => hash.slice(0, 12)

/**
 * Labels from `k=v` strings (CLI `--label`, the web form's text box, split on spaces or commas) or
 * an object (XRPC). Throws a message for people on a bad one.
 */
export function parseLabels(input: unknown): Labels {
  const pairs: [string, string][] = []
  if (input === undefined || input === null || input === '') return {}
  if (typeof input === 'string' || Array.isArray(input)) {
    const items = (Array.isArray(input) ? input : [input]).flatMap((s) => String(s).split(/[\s,]+/)).filter(Boolean)
    for (const item of items) {
      const eq = item.indexOf('=')
      if (eq <= 0) throw new Error(`label "${item}" needs the form key=value`)
      pairs.push([item.slice(0, eq), item.slice(eq + 1)])
    }
  } else if (typeof input === 'object') {
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) pairs.push([k, String(v)])
  } else throw new Error('labels must be key=value pairs')
  const out: Labels = {}
  for (const [k, v] of pairs) {
    const key = k.toLowerCase()
    if (!LABEL_KEY.test(key)) throw new Error(`label key "${k}": lowercase letters, digits, dots, dashes and underscores (max 32)`)
    if (!LABEL_VALUE.test(v)) throw new Error(`label ${key}: the value is letters, digits and . _ : / - (max 64)`)
    out[key] = v
  }
  if (Object.keys(out).length > MAX_LABELS) throw new Error(`at most ${MAX_LABELS} labels`)
  return out
}

/** Labels for people and the agent's context: "env=prod, role=db". */
export const labelText = (labels?: Labels) =>
  Object.entries(labels ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join(', ')

/** A TTL like "15", "15m", "12h" or "7d" in minutes. Bare numbers are minutes. NaN when it doesn't parse. */
export function parseTtl(s: string | number | undefined): number {
  if (s === undefined || s === '') return NaN
  if (typeof s === 'number') return s
  const m = /^(\d+)\s*(m|min|h|d)?$/i.exec(s.trim())
  if (!m) return NaN
  const n = Number(m[1])
  const unit = (m[2] ?? 'm').toLowerCase()
  return unit === 'd' ? n * 1440 : unit === 'h' ? n * 60 : n
}

/**
 * `uses` from the CLI or XRPC: a positive whole number, or "unlimited" (also 0 or "0"). Returns
 * undefined for unlimited, the number otherwise. Throws on anything else.
 */
export function parseUses(input: unknown): number | undefined {
  if (input === 'unlimited' || input === 0 || input === '0') return undefined
  const n = typeof input === 'number' ? input : typeof input === 'string' && /^\d+$/.test(input.trim()) ? Number(input) : NaN
  if (!Number.isInteger(n) || n < 1 || n > 100_000) throw new Error('uses is a whole number from 1 to 100000, or "unlimited"')
  return n
}

/** Whether a code may still be used now. */
export const inviteOpen = (v: InviteEntry, now = Date.now()) =>
  !!v && typeof v === 'object' && Date.parse(v.expiresAt) > now && Array.isArray(v.agents) && (v.usesLeft === undefined || v.usesLeft > 0)

/**
 * The name a computer joining with a reusable code gets: the one it asked for when free, otherwise
 * that name with -2, -3… so it never replaces a computer that already joined. Names stay within 40
 * characters by shortening the base.
 */
export function freeName(wanted: string, taken: (name: string) => boolean): string {
  if (!taken(wanted)) return wanted
  for (let i = 2; i < 10_000; i++) {
    const suffix = `-${i}`
    const base = wanted.slice(0, 40 - suffix.length).replace(/-+$/, '')
    const name = `${base}${suffix}`
    if (!taken(name)) return name
  }
  throw new Error(`no free name like ${wanted}`)
}

/** Use a code once: returns whether to delete it (single-use, or the last use). */
export function spendInvite(v: InviteEntry): boolean {
  if (!v.reusable) return true
  v.used = (v.used ?? 0) + 1
  if (v.usesLeft === undefined) return false
  v.usesLeft -= 1
  return v.usesLeft <= 0
}

/** An open reusable code as the owner sees it (never the code itself). */
export interface JoinToken {
  id: string
  expiresAt: string
  createdAt?: string
  used: number
  /** Absent: no limit. */
  usesLeft?: number
  agents: string[]
  labels: Labels
}

/**
 * A new join code: base64url, but never starting with "-", which a command line would read as an
 * option (`languid computer join <url> -g…` failed with "unknown option '-g'").
 */
export function newJoinCode(bytes: number, random: (n: number) => Buffer = crypto.randomBytes): string {
  for (;;) {
    const code = random(bytes).toString('base64url')
    if (!code.startsWith('-')) return code
  }
}

/** A code issued before codes avoided a leading "-": 12 or 18 random bytes in base64url. */
const DASH_CODE = /^-(?:[A-Za-z0-9_-]{15}|[A-Za-z0-9_-]{23})$/

/**
 * `computer join <url> -abc…`: move a join code that starts with "-" after a `--`, so the option
 * parser takes it as the code and not as options. Other arguments are left alone.
 */
export function joinCodeArgv(argv: string[]): string[] {
  const at = argv.findIndex((a, i) => (a === 'computer' || a === 'machine') && argv[i + 1] === 'join')
  if (at < 0 || argv.includes('--')) return argv
  const i = argv.findIndex((a, j) => j > at + 1 && DASH_CODE.test(a) && !/^--[a-z-]+$/.test(a))
  if (i < 0) return argv
  return [...argv.slice(0, i), ...argv.slice(i + 1), '--', argv[i]]
}

/** The command that installs Languid and joins with a code, for a computer that has neither. */
export const installCommand = (url: string, code: string) => `curl -fsSL ${url.replace(/\/+$/, '')}/install | sh -s -- --join ${code}`
