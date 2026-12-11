// Password reset for owners whose account is on this service's PDS (pds.languid.ai).
//
// Their PDS email is <handle>@languid.invalid, so the PDS's own reset email can't arrive. The address
// that can is the owner's confirmed account email (src/account-email.ts). /forgot-password takes a
// handle or that address and emails a link; /reset-password sets the new password with the PDS admin
// password (com.atproto.admin.updateAccountPassword), which also ends the account's password sign-ins.
//
// Nothing here says whether an account exists: /forgot-password answers the same way, straight away,
// for every request, and does the lookup and the send afterwards (requestReset). Limits are silent.
//
// The link's token is 32 random bytes; state keeps only its sha256, per owner, for 30 minutes. One
// owner has at most one live link: a new request replaces it, and a reset (or its use) deletes it.

import crypto from 'node:crypto'
import { accountEmail, type Email, type MailDeps, sendAccountEmail } from './account-email.ts'
import { knownAccounts } from './manager.ts'
import { validEmail } from './notify.ts'
import type { State } from './state.ts'
import type { StateView } from './state-access.ts'
import { hostStore } from './host-store.ts'

export interface PasswordResetEntry {
  /** sha256 (hex) of the link's token. */
  hash: string
  expiresAt: string
  createdAt: string
}

export const RESET_TTL_MS = 30 * 60_000
/** At least what sign-up asks for; at most the PDS's own limit (NEW_PASSWORD_MAX_LENGTH). */
export const PASSWORD_MIN = 10
export const PASSWORD_MAX = 256
/** Requests per account per hour that send an email, and requests per address per hour. Over either, nothing is sent. */
export const PER_ACCOUNT_HOURLY = 3
export const PER_IP_HOURLY = 10

const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex')
const TOKEN = /^[A-Za-z0-9_-]{43}$/

const resetsOf = (state: Pick<StateView, 'passwordResets'>): Record<string, PasswordResetEntry> => hostStore()?.allKv<PasswordResetEntry>('passwordResets') ?? state.passwordResets ?? {}

/** Make a new reset link token for `did`, replacing any older one. Returns the token (only its hash is kept). */
export function issueResetToken(state: State, did: string, now = Date.now()): string {
  const token = crypto.randomBytes(32).toString('base64url')
  pruneResets(state, now)
  const entry: PasswordResetEntry = { hash: hash(token), expiresAt: new Date(now + RESET_TTL_MS).toISOString(), createdAt: new Date(now).toISOString() }
  const hs = hostStore()
  if (hs) hs.setKv('passwordResets', did, entry)
  else {
    state.passwordResets ??= {}
    state.passwordResets[did] = entry
  }
  return token
}

/** Whose live link `token` is, if anyone's. */
export function resetTokenOwner(state: Pick<StateView, 'passwordResets'>, token: string, now = Date.now()): string | undefined {
  if (!TOKEN.test(token)) return undefined
  const h = Buffer.from(hash(token))
  for (const [did, e] of Object.entries(resetsOf(state))) {
    if (Date.parse(e.expiresAt) <= now) continue
    if (e.hash.length === h.length && crypto.timingSafeEqual(Buffer.from(e.hash), h)) return did
  }
  return undefined
}

/** Use up `token`: delete it and return its owner, or undefined when it isn't a live link. */
export function consumeResetToken(state: State, token: string, now = Date.now()): string | undefined {
  const did = resetTokenOwner(state, token, now)
  if (did) {
    const hs = hostStore()
    if (hs) hs.deleteKv('passwordResets', did)
    else delete state.passwordResets![did]
  }
  return did
}

export function resetEntryFor(state: Pick<StateView, 'passwordResets'>, did: string): PasswordResetEntry | undefined {
  return resetsOf(state)[did]
}

export function restoreResetToken(state: State, did: string, entry: PasswordResetEntry) {
  const hs = hostStore()
  if (hs) {
    if (!hs.getKv('passwordResets', did)) hs.setKv('passwordResets', did, entry)
    return
  }
  if (!state.passwordResets?.[did]) state.passwordResets = { ...state.passwordResets, [did]: entry }
}

export function clearResetTokens(state: State, did: string) {
  const hs = hostStore()
  if (hs) hs.deleteKv('passwordResets', did)
  else if (state.passwordResets) delete state.passwordResets[did]
}

export function pruneResets(state: State, now = Date.now()) {
  const hs = hostStore()
  if (hs) {
    for (const [did, e] of Object.entries(hs.allKv<PasswordResetEntry>('passwordResets'))) if (Date.parse(e.expiresAt) <= now) hs.deleteKv('passwordResets', did)
    return
  }
  for (const [did, e] of Object.entries(state.passwordResets ?? {})) if (Date.parse(e.expiresAt) <= now) delete state.passwordResets![did]
}

/**
 * End every sign-in of `did` on this service after a password reset: browsers, terminals, MCP apps and API keys,
 * since any of them may be what someone else holds. Returns how many.
 */
export function revokeWebSessions(state: State, did: string): number {
  let n = 0
  for (const [key, s] of Object.entries(state.sessions ?? {})) {
    if (s.did === did) {
      delete state.sessions![key]
      n++
    }
  }
  return n
}

/** What's wrong with a new password, or undefined when it's fine. */
export function checkNewPassword(password: string, confirm: string): string | undefined {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`
  if (password !== confirm) return "The two passwords don't match."
  return undefined
}

/** A sliding-window counter per key, in memory. */
export class HourlyLimiter {
  private hits = new Map<string, number[]>()
  readonly max: number
  private windowMs: number
  constructor(max: number, windowMs = 3600_000) {
    this.max = max
    this.windowMs = windowMs
  }
  /** Count one hit for `key`; false when it's over the limit (the hit isn't counted then). */
  take(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs)
    if (recent.length >= this.max) {
      this.hits.set(key, recent)
      return false
    }
    recent.push(now)
    this.hits.set(key, recent)
    if (this.hits.size > 20_000) for (const [k, v] of this.hits) if (!v.some((t) => t > now - this.windowMs)) this.hits.delete(k)
    return true
  }
}

/**
 * Owners a typed handle or email address could mean, from what this service knows: a handle an
 * owner signed in with, or a confirmed account email. Unconfirmed addresses never match.
 */
export function candidateOwners(state: StateView, input: string, handleDomain: string): { dids: string[]; handle?: string } {
  const raw = input.trim().slice(0, 254)
  if (raw.includes('@') && !raw.startsWith('@') && validEmail(raw)) {
    const want = raw.toLowerCase()
    const dids = Object.keys(state.notify ?? {}).filter((did) => accountEmail(state, did)?.toLowerCase() === want)
    return { dids }
  }
  let handle = raw.replace(/^@/, '').toLowerCase()
  if (!/^[a-z0-9][a-z0-9.-]{0,252}$/.test(handle)) return { dids: [] }
  if (!handle.includes('.')) handle += handleDomain
  const owners: [string, string][] = Object.entries(state.owners ?? {}).map(([did, o]) => [did, o.handle])
  if (state.owner) owners.push([state.owner.did, state.owner.handle])
  return { dids: [...new Set(owners.filter(([, h]) => h?.toLowerCase() === handle).map(([did]) => did))], handle }
}

/** Whether `did` may reset its password here: an owner, not an account the service signs in with itself, with a confirmed email. The PDS check is separate. */
export function resettable(state: StateView, did: string): boolean {
  if (!state.owners?.[did]) return false
  // Accounts whose password the service keeps (the installation owner, agents, space authorities): a reset would lock the service out.
  if (knownAccounts(state as State).some((a) => a.did === did)) return false
  return !!accountEmail(state, did)
}

export const passwordResetEmail = (link: string): Email => ({
  subject: 'Reset your Languid password',
  text: `Someone asked to reset the password for your Languid account. Open this link to choose a new one:\n${link}\n\nThe link works for 30 minutes, once. If you didn't ask for this, ignore this email: your password stays the same.\n\nLanguid`,
})

export const passwordChangedEmail = (handle: string, origin: string): Email => ({
  subject: 'Your Languid password was changed',
  text: `The password for ${handle} was changed. Every browser, terminal and app signed in to Languid was signed out, and your API keys were revoked: make new ones in Settings if you need them.\n\nIf you didn't do this, reset your password now: ${origin}/forgot-password\n\nLanguid`,
})

export interface ResetDeps {
  /** Read-only state, for lookups. */
  view: () => StateView
  /** Change a fresh copy of the state and save it. */
  update: (change: (s: State) => void) => void
  /** The PDS's handle suffix, for a handle typed without one (".languid.ai"). */
  handleDomain: () => Promise<string>
  /** Whether `did` is on that PDS. */
  onPds: (did: string) => Promise<boolean>
  /** Resolve a handle on that PDS when no owner here has it (an owner who changed handles). */
  resolveHandle?: (handle: string) => Promise<string | null>
  origin: () => string
  mail: MailDeps
  perAccount: HourlyLimiter
  perIp: HourlyLimiter
  /** One line per request: the outcome only, never the handle, address or DID. */
  telemetry?: (outcome: string) => void
}

/**
 * Handle one /forgot-password request, after the page has already answered. Never throws. Emails a
 * link to each matching owner who may reset here and is under the limits.
 */
export async function requestReset(deps: ResetDeps, input: string, ip: string): Promise<number> {
  const told = (outcome: string, n = 0) => (deps.telemetry?.(outcome), n)
  try {
    if (!deps.perIp.take(ip)) return told('limited-ip')
    const domain = await deps.handleDomain().catch(() => '.languid.ai')
    const found = candidateOwners(deps.view(), input, domain)
    let dids = found.dids
    if (!dids.length && found.handle && found.handle.endsWith(domain) && deps.resolveHandle) {
      const did = await deps.resolveHandle(found.handle).catch((e) => {
        console.warn(`password-reset: resolveHandle(${found.handle}) failed: ${e instanceof Error ? e.message : e}`)
        return null
      })
      if (did) dids = [did]
    }
    let sent = 0
    for (const did of dids.slice(0, 3)) {
      if (!resettable(deps.view(), did)) continue
      if (!(await deps.onPds(did).catch(() => false))) continue
      if (!deps.perAccount.take(did)) {
        told('limited-account')
        continue
      }
      const to = accountEmail(deps.view(), did)
      if (!to) continue
      let token = ''
      deps.update((s) => {
        token = issueResetToken(s, did)
      })
      const r = await sendAccountEmail(deps.mail, 'password-reset', to, passwordResetEmail(`${deps.origin()}/reset-password?t=${token}`))
      if (r.outcome === 'sent') sent++
    }
    return told(sent ? 'sent' : 'none', sent)
  } catch (e) {
    return told(`failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`)
  }
}
