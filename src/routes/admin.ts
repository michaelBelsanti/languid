// /admin (owners, invites, credit, test onboarding) and /admin/owners/<owner>: the installation owner's only.
import type http from 'node:http'
import { adminOwnerPage, adminPage, type AdminView, COHORTS, inviteQr } from '../admin.ts'
import { COMP, COMP_MONTH_MS, forSale, grantCredit, hasVolume, isActive, isComp, isPlan } from '../billing.ts'
import { failedSignups, firstSessionOf, type Funnel, type FunnelEvent, funnelRows } from '../funnel.ts'
import { findOwnerDid, inviteRef, MAX_INVITE_USES, newOwnerInvite, openInviteUses, ownerLastSeen, ownerSpent, ownerSummary, parseDollars } from '../owners.ts'
import { saveState } from '../state.ts'
import { inviteEmail, type MailDeps, sendAccountEmail } from '../account-email.ts'
import { validEmail } from '../notify.ts'
import { summarizeUsage } from '../usage.ts'
import type { Visit, Visits } from '../visits.ts'
import { notFoundPage, simplePage } from '../web.ts'
import type { OpsLog, OpsSpace } from '../ops.ts'
import { type SandboxProvider, VOLUME_LIMIT_BYTES } from '../sandboxes.ts'
import type { StateView } from '../state-access.ts'
import type { PageCtx, Route } from './ctx.ts'
import { isAdmin } from '../admins.ts'
import { type AgentActivity, adminSignupsPage, type SignupOwner, signupWindow } from '../signups.ts'
import type { InboxItem } from '../feedback-triage.ts'

/** The most agents /admin/signups opens to count; past that, an agent is counted only if it's open already. */
const SIGNUP_AGENTS = 60
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** What /admin and /admin/owners/<owner> needs from createService besides PageCtx. */
export interface AdminDeps {
  agentsOf: (state: StateView, did: string) => string[]
  afterBilling: (did: string) => Promise<void>
  deleteTestOwners: () => Promise<{ deleted: number; failed: string[] }>
  funnel: Funnel
  sandboxes: SandboxProvider | undefined
  ops: OpsLog
  opsSpace: OpsSpace
  ownerByHandle: (handle: string) => string | undefined
  sharesUsage: (did: string) => boolean
  visits: Visits
  /** Count an agent's messages and Machines; `open`: open its store if it isn't already. */
  agentActivity: (name: string, open: boolean) => Promise<AgentActivity>
  feedbackItems: (o: { limit?: number }) => Promise<InboxItem[]>
  accountMail: MailDeps
}

export function adminRoutes(ctx: PageCtx, deps: AdminDeps): Route[] {
  const { opts, readState, reads, log, signIn, webSession, pageLimit, tooMany, readText, writePage, takeNotice, seeOtherWithNotice } = ctx
  const MAX_BODY = ctx.maxBody
  const { agentsOf, afterBilling, deleteTestOwners, funnel, sandboxes, ops, opsSpace, ownerByHandle, sharesUsage, visits, agentActivity, feedbackItems, accountMail } = deps

  async function adminRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const install = reads.installOwner()
    if (!who || !isAdmin(who.did, install)) return writePage(req, res, notFoundPage(url.pathname))
    const view = async (extra: { notice?: { text: string; error?: boolean }; invite?: AdminView["invite"]; testLink?: string } = {}) => {
      const events = await funnel.list().catch((e: any) => {
        log(`funnel: couldn't read: ${e?.message ?? e}`)
        return undefined
      })
      const state = reads.view()
      const owners = Object.entries(state.owners ?? {})
        .filter(([, o]) => !o.test)
        .map(([did, o]) => {
          const b = state.billing?.[did]
          const kind = (sub?: { id: string; status: string }) => (!sub || !isActive(sub) ? undefined : isComp(sub) ? ('given' as const) : ('paid' as const))
          const sandbox = kind(b?.sandbox)
          return { ...ownerSummary(did, o), agents: agentsOf(state, did).map((name) => ({ name, handle: state.agents[name].agent.handle })), sandbox, ...(sandbox === 'given' && b?.sandbox?.periodEnd ? { sandboxUntil: b.sandbox.periodEnd } : {}), volume: kind(b?.volume), ...(hasVolume(b) ? { volumeSize: { ...b?.volumeUsage, limitBytes: VOLUME_LIMIT_BYTES } } : {}) }
        })
        .sort((a, b) => a.handle.localeCompare(b.handle))
      const openInvites = openInviteUses(state)
      const funnelOwners = Object.entries(state.owners ?? {}).filter(([, o]) => !o.test).map(([did, o]) => {
        const firstSession = firstSessionOf(state, did)
        const lastSeenAt = ownerLastSeen(state, did)
        return { did, handle: o.handle, createdAt: o.createdAt, agents: agentsOf(state, did).length > 0, ...(firstSession ? { firstSession } : {}), ...(lastSeenAt ? { lastSeenAt } : {}) }
      })
      const cohort = url.searchParams.get('cohort') ?? ''
      return adminPage({
        owners, openInvites, sandboxes: !!sandboxes,
        tests: Object.values(state.owners ?? {}).filter((o) => o.test).length,
        ...(events ? { funnel: funnelRows(funnelOwners, events), failedSignups: failedSignups(events) } : {}),
        ...(COHORTS.some((c) => c.key === cohort) ? { cohort } : {}),
        ...extra,
      })
    }
    const back = (text: string, error = false) => {
      seeOtherWithNotice(res, who.did, '/admin', { text, error })
    }
    if (req.method === 'POST') {
      if (!ctx.logins!.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      if (!/^application\/x-www-form-urlencoded(;|$)/i.test(req.headers['content-type'] ?? '')) return writePage(req, res, simplePage(400, 'Bad request', '<p>Send the form.</p>'))
      const form = new URLSearchParams(await readText(req, MAX_BODY.register))
      const action = form.get('action')
      if (action === 'test-signup') {
        const state = readState()
        const { code } = newOwnerInvite(state, { ttlDays: 1, budgetUsd: 5, test: true })
        saveState(state)
        log('test sign-up link made from /admin')
        const p = await view({ testLink: `${'origin' in signIn ? signIn.origin : (opts.url ?? '')}/signup?code=${code}` })
        return writePage(req, res, { ...p, headers: { ...p.headers, 'cache-control': 'no-store' } })
      }
      if (action === 'delete-tests') {
        const { deleted, failed } = await deleteTestOwners()
        log(`${who.handle} deleted ${deleted} test account(s) from /admin${failed.length ? `; failed: ${failed.join(', ')}` : ''}`)
        return back(failed.length ? `Deleted ${deleted}. Couldn't delete ${failed.join(', ')}; see the logs.` : `Deleted ${deleted} test account${deleted === 1 ? '' : 's'}.`, failed.length > 0)
      }
      if (action === 'invite') {
        // A blank budget is unlimited spend on the service's keys, so it has to be asked for.
        const unlimited = !!form.get('unlimited')
        const typed = (form.get('usd') ?? '').trim()
        if (!unlimited && !typed) return back('Type a budget, or tick Unlimited.', true)
        const budgetUsd = unlimited ? undefined : parseDollars(typed)
        if (!unlimited && budgetUsd === undefined) return back('The budget must be a dollar amount, like 10 or 7.50.', true)
        const days = Number((form.get('days') ?? '').trim() || '7')
        if (!Number.isInteger(days) || days < 1 || days > 90) return back('The link can last 1 to 90 days.', true)
        const uses = Number((form.get('uses') ?? '').trim() || '1')
        if (!Number.isInteger(uses) || uses < 1 || uses > MAX_INVITE_USES) return back(`One link can sign up 1 to ${MAX_INVITE_USES} people.`, true)
        const to = (form.get('email') ?? '').trim()
        if (to && !validEmail(to)) return back("That doesn't look like an email address.", true)
        const state = readState()
        const label = (form.get('label') ?? '').trim().slice(0, 60) || undefined
        const { code, invite } = newOwnerInvite(state, { ttlDays: days, budgetUsd, uses, label })
        saveState(state)
        log(`owner invite made from /admin (expires ${invite.expiresAt}${budgetUsd !== undefined ? `, budget $${budgetUsd}` : ''})`)
        // Shown in this response, never put in a redirect's URL: the code is the invite.
        const base = 'origin' in signIn ? signIn.origin : (opts.url ?? '')
        const link = `${base}/signup?code=${code}`
        const emailed = to ? await sendAccountEmail(accountMail, 'invite', to, inviteEmail(link, invite.expiresAt)) : undefined
        const p = await view({ invite: { url: link, expiresAt: invite.expiresAt, budgetUsd, uses, qr: await inviteQr(link), ...(emailed ? { emailed: emailed.error ? `Not emailed: ${emailed.error}` : `Emailed to ${to}.` } : {}) } })
        return writePage(req, res, { ...p, headers: { ...p.headers, 'cache-control': 'no-store' } })
      }
      if (action === 'give' || action === 'take') {
        const plan = form.get('plan')
        const state = readState()
        const did = findOwnerDid(state, form.get('owner'))
        if (!did || !isPlan(plan)) return back('There is no such owner or plan.', true)
        const b = ((state.billing ??= {})[did] ??= {})
        const live = b[plan]
        if (action === 'give') {
          if (isActive(live)) return back(`${state.owners![did].handle} already has one.`, true)
          if (!forSale(plan)) return back('The sandbox includes its volume.', true)
          const month = plan === 'sandbox' && form.get('for') === 'month'
          b[plan] = { id: COMP, status: 'active', ...(month ? { periodEnd: new Date(Date.now() + COMP_MONTH_MS).toISOString() } : {}) } as any
        } else {
          if (!isComp(live)) return back('Only a plan you gave can be taken back here; paid ones are cancelled in Stripe.', true)
          b[plan] = { ...live!, status: 'canceled', endedAt: new Date().toISOString() } as any
        }
        saveState(state)
        await afterBilling(did)
        const until = action === 'give' ? b[plan]?.periodEnd : undefined
        log(`${who.handle} ${action === 'give' ? 'gave' : 'took back'} a ${plan} for ${state.owners![did].handle}${until ? ` until ${until}` : ''}`)
        return back(`${state.owners![did].handle}: ${plan} ${action === 'give' ? 'given' : 'taken back'}${until ? ` until ${until.slice(0, 10)}` : ''}.`)
      }
      if (action !== 'add' && action !== 'set' && action !== 'unlimited') return back('Unknown action.', true)
      const amount = action === 'unlimited' ? undefined : parseDollars(form.get('usd'))
      if (action !== 'unlimited' && amount === undefined) return back('Type a dollar amount, like 5 or 2.50.', true)
      const state = readState()
      const did = findOwnerDid(state, form.get('owner'))
      if (!did) return back('There is no such owner.', true)
      const o = state.owners![did]
      const spent = ownerSpent(state, did)
      if (action === 'add') {
        grantCredit(state, `admin:${crypto.randomUUID()}`, { did, usd: amount!, source: 'admin', at: new Date().toISOString() })
        o.budgetUsd = Math.min(100_000, o.budgetUsd!)
      }
      else if (action === 'set') o.budgetUsd = amount
      else o.budgetUsd = undefined
      saveState(state)
      log(`${who.handle} set ${o.handle}'s budget to ${o.budgetUsd === undefined ? 'none' : `$${o.budgetUsd}`} from /admin`)
      return back(o.budgetUsd === undefined ? `${o.handle} is unlimited now.` : `${o.handle}'s budget is $${o.budgetUsd.toFixed(2)} now, with $${Math.max(0, o.budgetUsd - spent).toFixed(2)} left.`)
    } else if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>Use the forms on the page.</p>'))
    const consume = req.method === 'GET'
    const done = takeNotice(who.did, '/admin', 'done', url.searchParams.get('done'), consume)
    const error = takeNotice(who.did, '/admin', 'error', url.searchParams.get('error'), consume)
    return writePage(req, res, await view(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}))
  }

  /**
   * `/admin/owners/<handle>`: one owner's funnel, ops events about them or their agents, sessions,
   * spend and credit, from the ops space and state. Installation owner only; never their agents' spaces.
   */
  async function adminOwnerRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const install = reads.installOwner()
    if (!who || !isAdmin(who.did, install)) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only shows an owner.</p>'))
    let handle: string
    try {
      handle = decodeURIComponent(url.pathname.slice('/admin/owners/'.length))
    } catch {
      return writePage(req, res, notFoundPage(url.pathname))
    }
    const state = reads.view()
    const did = ownerByHandle(handle)
    const o = did ? state.owners?.[did] : undefined
    if (!did || !o) return writePage(req, res, notFoundPage(url.pathname))
    const agents = agentsOf(state, did)
    const subjects = new Set([did, ...agents, ...agents.map((n) => state.agents[n].agent.did)])
    const [steps, { events, fromMemory }, days] = await Promise.all([
      funnel.list().catch(() => [] as FunnelEvent[]),
      ops.list(),
      opsSpace.open().then((repo) => visits.list(repo)).catch((e: any) => (log(`visits: couldn't read: ${e?.message ?? e}`), undefined)),
    ])
    const summary = ownerSummary(did, o)
    const lastSeenAt = ownerLastSeen(state, did)
    return writePage(req, res, adminOwnerPage({
      did, handle: o.handle, createdAt: o.createdAt, agents,
      spentUsd: summary.spentUsd,
      ...(summary.budgetUsd !== undefined ? { budgetUsd: summary.budgetUsd } : {}),
      ...(summary.providerCostUsd ? { providerCostUsd: summary.providerCostUsd } : {}),
      ...(lastSeenAt ? { lastSeenAt } : {}),
      funnel: steps.filter((e) => e.owner === did),
      events: events.filter((e) => e.subject && subjects.has(e.subject)),
      fromMemory,
      sessions: Object.values(state.sessions ?? {}).filter((x) => x.did === did).map((x) => ({ kind: x.kind ?? 'cli', createdAt: x.createdAt })).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      usage: summarizeUsage(state, did, 30),
      grants: Object.values(state.creditGrants ?? {}).filter((g) => g.did === did).sort((a, b) => b.at.localeCompare(a.at)),
      sharing: sharesUsage(did),
      ...(days ? { visits: days.filter((d: Visit) => d.owner === did).slice(0, 90) } : {}),
    }))
  }

  /**
   * `/admin/signups`: owners who signed up in a window and what they did next: invite, funnel steps,
   * messages and Machines counted from their agents' stores, failed steps, ops errors, feedback.
   * Counts and times only. Installation owner only.
   */
  async function adminSignupsRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const install = reads.installOwner()
    if (!who || !isAdmin(who.did, install)) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only shows sign-ups.</p>'))
    const { since, window } = signupWindow(url.searchParams)
    const state = reads.view()
    const cohort = Object.entries(state.owners ?? {})
      .filter(([, o]) => !o.test && o.createdAt >= since)
      .sort(([, a], [, b]) => b.createdAt.localeCompare(a.createdAt))
    const partial: string[] = []
    const [events, opsEvents, feedback] = await Promise.all([
      funnel.list().catch((e: unknown) => (log(`funnel: couldn't read: ${errText(e)}`), partial.push('the funnel'), [] as FunnelEvent[])),
      ops.list().then((x) => x.events).catch((e: unknown) => (log(`signups: ops events: ${errText(e)}`), partial.push('ops events'), [])),
      feedbackItems({ limit: 500 }).catch((e: unknown) => (log(`signups: feedback: ${errText(e)}`), partial.push('feedback'), [] as InboxItem[])),
    ])
    let opened = 0
    const owners: SignupOwner[] = []
    for (const [did, o] of cohort) {
      const names = agentsOf(state, did)
      const agents = await Promise.all(names.map((n) => agentActivity(n, opened++ < SIGNUP_AGENTS).catch((e: unknown) => {
        log(`signups: couldn't count ${n}: ${errText(e)}`)
        return { name: n, loaded: false, messages: 0, threads: 0, via: {}, failedReplies: 0, machines: 0, machinesOn: 0 } satisfies AgentActivity
      })))
      const s = ownerSummary(did, o)
      const lastSeenAt = ownerLastSeen(state, did)
      owners.push({ did, handle: o.handle, createdAt: o.createdAt, ...(lastSeenAt ? { lastSeenAt } : {}), ...(o.invite ? { invite: o.invite } : {}), spentUsd: s.spentUsd, ...(s.budgetUsd !== undefined ? { budgetUsd: s.budgetUsd } : {}), agents })
    }
    const subjects = new Set(owners.flatMap((o) => [o.did, ...o.agents.map((a) => a.name), ...o.agents.map((a) => state.agents[a.name]?.agent.did).filter(Boolean)]))
    const agentNames = new Set(owners.flatMap((o) => o.agents.map((a) => a.name)))
    const rows = funnelRows(owners.map((o) => ({ did: o.did, handle: o.handle, createdAt: o.createdAt, agents: o.agents.length > 0 })), events)
    const invites = Object.entries(state.ownerInvites ?? {})
      .filter(([, v]) => !v.test && Date.parse(v.expiresAt) > Date.now())
      .map(([key, v]) => ({ ref: inviteRef(key), expiresAt: v.expiresAt, left: v.uses ?? 1, ...(v.label ? { label: v.label } : {}), ...(v.createdAt ? { createdAt: v.createdAt } : {}), ...(v.total ? { total: v.total } : {}), ...(v.budgetUsd !== undefined ? { budgetUsd: v.budgetUsd } : {}) }))
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || a.expiresAt.localeCompare(b.expiresAt))
    return writePage(req, res, adminSignupsPage({
      since, window, owners, funnel: rows,
      failed: failedSignups(events).filter((e) => e.createdAt >= since),
      invites,
      // An agent's events name it by agent name or DID; keep each one once.
      events: opsEvents.filter((e) => (e.level === 'error' || e.level === 'warn') && e.subject && subjects.has(e.subject) && (e.lastAt ?? e.createdAt) >= since).map((e) => {
        const name = Object.values(state.agents).find((a) => a.agent.did === e.subject)?.name
        return name ? { ...e, subject: name } : e
      }),
      feedback: feedback.filter((f) => agentNames.has(f.agent) && f.createdAt >= since).map((f) => ({ agent: f.agent, kind: f.kind, createdAt: f.createdAt })),
      ...(partial.length ? { partial } : {}),
    }))
  }

  return [
    { match: (url) => url.pathname === '/admin', handle: adminRequest },
    { match: (url) => url.pathname === '/admin/signups', handle: adminSignupsRequest },
    { match: (url) => url.pathname.startsWith('/admin/owners/'), handle: adminOwnerRequest },
  ]
}
