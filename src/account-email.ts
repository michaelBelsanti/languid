// Account email: what Languid itself emails an owner about their account, through comail (src/notify.ts).
//
// The address is the owner's account email: the one they confirmed at sign-up or on Settings →
// Notifications (sealed in state.notify, private to them). Agents' notifications by email are a
// separate switch on that page; these go whenever the owner has a confirmed address.
//
// Only these kinds exist: an invite link the admin emails someone, a code or link that confirms an
// address, credit running low, credit used up, the one-time alpha notice, and a password reset link
// and its "password changed" note (src/password-reset.ts). Nothing about
// approvals, tasks or Machines is ever emailed from here (Cameron, 2026-11-30).
//
// Every send goes through the service's MailGuard (the warm-up cap) and, for kinds an owner can get
// again, a dedupe kept in state.accountMail: (owner, kind, period) is sent at most once, and survives
// restarts. Telemetry gets the kind and outcome only, never an address or the text.

import { comailConfig, type ComailConfig, emailOf, emailVerified, type MailGuard, mailGuard, sendEmail, settingsOf } from './notify.ts'
import type { State } from './state.ts'
import type { StateView } from './state-access.ts'
import { hostStore } from './host-store.ts'
import { ownerSpent } from './owners.ts'

/** Every kind of account email. A test pins this list. */
export const ACCOUNT_MAIL_KINDS = ['invite', 'confirm', 'credit-low', 'credit-out', 'alpha-notice', 'password-reset', 'password-changed'] as const
export type AccountMailKind = (typeof ACCOUNT_MAIL_KINDS)[number]

/** Kinds kept in the dedupe: those an owner could otherwise get twice for one event. */
type DedupedKind = 'credit-low' | 'credit-out' | 'alpha-notice'

/** state.accountMail: what went to whom, by owner DID then kind, and when the credit check began. */
export interface AccountMailState {
  /** When the first credit check ran: owners already low then were marked, not emailed. */
  since?: string
  sent?: Record<string, Partial<Record<DedupedKind, { period: string; at: string }>>>
}

/** Credit at or under this, in US dollars, is running low. */
export const CREDIT_LOW_USD = 1

/** The owner's confirmed account email, if any. */
export function accountEmail(state: StateView, did: string): string | undefined {
  const s = settingsOf(state as State, did)
  return emailVerified(s) ? emailOf(s) : undefined
}

const mailState = (state: StateView): AccountMailState | undefined => hostStore()?.getKv<AccountMailState>('accountMail', 'self') ?? state.accountMail

function mutateMail(state: State, fn: (m: AccountMailState) => void) {
  const hs = hostStore()
  if (hs) {
    const m: AccountMailState = structuredClone(hs.getKv<AccountMailState>('accountMail', 'self') ?? state.accountMail ?? {})
    fn(m)
    hs.setKv('accountMail', 'self', m)
    return
  }
  state.accountMail ??= {}
  fn(state.accountMail)
}

export const wasSent = (state: StateView, did: string, kind: DedupedKind, period: string) => mailState(state)?.sent?.[did]?.[kind]?.period === period

export function markSent(state: State, did: string, kind: DedupedKind, period: string, now = new Date()) {
  mutateMail(state, (m) => {
    m.sent ??= {}
    ;(m.sent[did] ??= {})[kind] = { period, at: now.toISOString() }
  })
}

export function unmarkSent(state: State, did: string, kind: DedupedKind, period: string) {
  mutateMail(state, (m) => {
    const e = m.sent?.[did]
    if (e?.[kind]?.period === period) delete e[kind]
  })
}

// ---- the emails ---------------------------------------------------------------------------------

export interface Email {
  subject: string
  text: string
}

const footer = (origin: string) => `\n\nThis is your Languid account email. Change it on ${origin}/settings/notifications`

export const inviteEmail = (link: string, expiresAt: string): Email => ({
  subject: 'Your invite to Languid',
  text: `You're invited to Languid, where you make AI agents that work on your computers and in the cloud.\n\nOpen this link to pick a handle and make your account:\n${link}\n\nThe link works until ${expiresAt.slice(0, 10)}.\n\nLanguid`,
})

export const confirmLinkEmail = (link: string): Email => ({
  subject: 'Confirm your email for Languid',
  text: `Open this link to confirm your Languid account email:\n${link}\n\nThe link works for 7 days. If you didn't make a Languid account, ignore this email.\n\nLanguid`,
})

export const confirmCodeEmail = (code: string, origin: string): Email => ({
  subject: `Your Languid code: ${code}`,
  text: `Your code is ${code}. Enter it on ${origin}/settings/notifications to confirm your Languid account email. It expires in 15 minutes.\n\nIf you didn't ask for this, ignore this email.`,
})

const money = (usd: number) => `$${Math.max(0, usd).toFixed(2)}`

export const creditLowEmail = (leftUsd: number, origin: string): Email => ({
  subject: 'Your Languid credit is running low',
  text: `You have ${money(leftUsd)} of Languid credit left. To keep chatting when it runs out, switch to a model on your own plan, API key or server.\n\nModel connections: ${origin}/settings/models${footer(origin)}`,
})

export const creditOutEmail = (origin: string): Email => ({
  subject: 'Your Languid credit is used up',
  text: `Your Languid credit is used up. Agents on your own connections keep working. For other agents, connect a plan, API key or server and choose its model in the chat.\n\nModel connections: ${origin}/settings/models${footer(origin)}`,
})

/** The one-time alpha notice, in an email (admin-only; the app no longer shows it). */
export const ALPHA_NOTICE_LINE = 'Languid is in alpha. When Languid moves to the Spaces beta, accounts and data made during the alpha may be deleted.'
export const alphaNoticeEmail = (origin: string): Email => ({
  subject: 'Languid is in alpha',
  text: `${ALPHA_NOTICE_LINE}\n\nWhat's planned: ${origin}/docs/how-it-works#whats-planned${footer(origin)}`,
})

// ---- sending ------------------------------------------------------------------------------------

export type SendOutcome = 'sent' | 'off' | 'limited' | 'failed'

export interface MailDeps {
  cfg?: ComailConfig
  guard?: MailGuard
  fetch?: typeof fetch
  /** Not account email (a test send): it stops short of the part of the limit kept for account email. */
  shared?: boolean
  /** One line per send: kind and outcome, never the address or text. */
  telemetry?: (kind: AccountMailKind, outcome: SendOutcome, detail?: string) => void
}

/** Send one account email. Never throws: the outcome says what happened. */
export async function sendAccountEmail(deps: MailDeps, kind: AccountMailKind, to: string, email: Email): Promise<{ outcome: SendOutcome; error?: string }> {
  const cfg = deps.cfg ?? comailConfig()
  const done = (outcome: SendOutcome, error?: string) => {
    deps.telemetry?.(kind, outcome, error)
    return { outcome, ...(error ? { error } : {}) }
  }
  if (!cfg) return done('off', "Email isn't available on this service yet.")
  const held = (deps.guard ?? mailGuard).take(Date.now(), deps.shared)
  if (held) return done('limited', held)
  try {
    await sendEmail(cfg, { to, subject: email.subject, text: email.text, category: kind }, deps.fetch ?? fetch)
    return done('sent')
  } catch (e) {
    return done('failed', (e instanceof Error ? e.message : String(e)).slice(0, 200))
  }
}

// ---- credit -------------------------------------------------------------------------------------

export interface CreditCrossing {
  did: string
  kind: 'credit-low' | 'credit-out'
  /** The credit total it crossed under: adding credit raises it, so the next crossing is a new one. */
  period: string
  leftUsd: number
}

/** Owners whose credit is low or used up and who haven't been told for this credit total. Test owners are left out. */
export function creditCrossings(state: StateView, low = CREDIT_LOW_USD): CreditCrossing[] {
  const out: CreditCrossing[] = []
  for (const [did, o] of Object.entries(state.owners ?? {})) {
    if (o.test || o.budgetUsd === undefined || o.budgetUsd <= 0) continue
    const leftUsd = o.budgetUsd - ownerSpent(state, did)
    const kind = leftUsd < 0.005 ? 'credit-out' : leftUsd <= low ? 'credit-low' : undefined
    if (!kind) continue
    const period = o.budgetUsd.toFixed(2)
    if (wasSent(state, did, kind, period)) continue
    out.push({ did, kind, period, leftUsd })
  }
  return out
}

/**
 * One pass of the credit check: mark each new crossing sent and email the owner, if they have an
 * account email. The first pass ever only marks (owners already low at deploy aren't emailed late).
 * `save` is called with the state after marking, before any send; a failed send is unmarked.
 */
export async function checkCredit(o: { read: () => State; save: (s: State) => void; origin: string; deps: MailDeps; now?: Date }): Promise<{ sent: number; marked: number }> {
  const hs = hostStore()
  const state = hs ? undefined : o.read()
  const view: StateView = state ?? (o.read() as StateView)
  const now = o.now ?? new Date()
  const first = !mailState(view)?.since
  const due = creditCrossings(view)
  if (first) {
    mutateMail(view as State, (m) => {
      m.since = now.toISOString()
    })
  }
  if (!due.length && !first) return { sent: 0, marked: 0 }
  for (const c of due) markSent(view as State, c.did, c.kind, c.period, now)
  if (!hs && state) o.save(state)
  if (first) return { sent: 0, marked: due.length }
  let sent = 0
  for (const c of due) {
    const to = accountEmail(view, c.did)
    if (!to) continue
    const r = await sendAccountEmail(o.deps, c.kind, to, c.kind === 'credit-low' ? creditLowEmail(c.leftUsd, o.origin) : creditOutEmail(o.origin))
    if (r.outcome === 'sent') sent++
    else if (r.outcome === 'limited' || r.outcome === 'failed') {
      // Try again on the next pass.
      const s = hs ? (view as State) : o.read()
      unmarkSent(s, c.did, c.kind, c.period)
      if (!hs) o.save(s)
    }
  }
  return { sent, marked: due.length }
}

// ---- alpha notice -------------------------------------------------------------------------------

export const ALPHA_PERIOD = 'spaces-beta'

/** Who the alpha notice would go to: owners (and the installation owner) with an account email who haven't had it. */
export function alphaRecipients(state: StateView): { did: string; handle: string }[] {
  const owners = Object.entries(state.owners ?? {}).filter(([, o]) => !o.test).map(([did, o]) => ({ did, handle: o.handle }))
  if (state.owner && !owners.some((o) => o.did === state.owner!.did)) owners.push({ did: state.owner.did, handle: state.owner.handle })
  return owners.filter((o) => accountEmail(state, o.did) && !wasSent(state, o.did, 'alpha-notice', ALPHA_PERIOD))
}

/** Those who already had it. */
export const alphaSentCount = (state: StateView) => Object.values(mailState(state)?.sent ?? {}).filter((e) => e['alpha-notice']?.period === ALPHA_PERIOD).length
