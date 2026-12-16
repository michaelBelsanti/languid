// Languid's product analytics event types (src/analytics/): the registry the service seeds into its
// ops space, checks every event against, and renders on /what-we-collect.
//
// The sign-up funnel's steps (src/funnel.ts) are written here too, as essential once-per-owner
// events, while /admin still reads the old funnel records; page views are usage events, only for
// owners who turned on Share usage, under a pseudonym.

import type { EventType } from './analytics/index.ts'
import { type FunnelEvent, type FunnelStep, MODEL_SETUP_SINCE } from './funnel.ts'
import { RUN_FAILURES, type RunFailure, PLAN_CHANGES, REFERRERS } from './site-traffic.ts'
import type { RunRecord } from './runs.ts'
import { isModelNoCreditError, isModelSignInError } from './run-error.ts'

export const ANALYTICS_NS = 'ai.languid.analytics'

const SINCE = '2026-11-27T00:00:00Z'
const FUNNEL_DAYS = 400
const via = { type: 'enum' as const, values: ['web', 'cli'] }

/** The rail's controls, by their data-nav name (src/web.ts appRail, accountMenu, the chat header). */
export const NAV_ITEMS = ['agent', 'switch-agent', 'home', 'inbox', 'group', 'new-thread', 'threads', 'memory', 'routines', 'search', 'thread', 'recent', 'notifications', 'account', 'settings', 'feedback', 'docs', 'source'] as const

const essential = (name: string, description: string, extra: Partial<EventType> = {}): EventType => ({
  name, description, class: 'essential', subject: 'did', props: {}, retentionDays: FUNNEL_DAYS, since: SINCE, ...extra,
})

export const LANGUID_EVENTS: EventType[] = [
  essential('signup.completed', 'Made a Languid account with an invite.', { once: true }),
  essential('signin.started', 'Started signing in.', { props: { via }, fold: true, retentionDays: 90 }),
  essential('signin.failed', 'A sign-in didn\'t finish.', { props: { via }, fold: true, retentionDays: 90 }),
  essential('signin.completed', 'Signed in for the first time.', { once: true, props: { via } }),
  essential('onboarding.opened', 'Opened the welcome flow for the first time.', { once: true }),
  essential('about.opened', 'Opened Getting to know you for the first time.', { once: true }),
  essential('about.completed', 'Finished Getting to know you.', { once: true }),
  essential('about.skipped', 'Skipped Getting to know you.', { once: true }),
  essential('onboarding.completed', 'Finished or skipped onboarding.', { once: true, props: { skipped: { type: 'bool' } } }),
  essential('model_setup.opened', 'Saw the model setup screen before making a first agent.', { once: true, since: MODEL_SETUP_SINCE }),
  essential('model_setup.attempted', 'Submitted a model connection during setup.', { once: true, since: MODEL_SETUP_SINCE }),
  essential('model_setup.connected', 'Returned from model setup with a connection.', { once: true, since: MODEL_SETUP_SINCE }),
  essential('first_agent.form_opened', 'Opened the form for a first agent.', { once: true }),
  essential('first_agent.failed', 'Making a first agent failed.', { fold: true, retentionDays: 90 }),
  essential('first_agent.created', 'Made a first agent.', { once: true }),
  essential('first_chat.failed', 'A first message to an agent failed.', { fold: true, retentionDays: 90 }),
  essential('first_chat.sent', 'Sent a first message to an agent.', { once: true, props: { via: { type: 'enum', values: ['web', 'cli', 'mcp', 'other'] } } }),
  {
    name: 'page.viewed',
    description: 'Opened a page of the web app. Only the kind of page is saved, like /agents/:name/settings, with no agent names, chats or anything typed.',
    class: 'usage',
    subject: 'pseudonym',
    props: { route: { type: 'route' } },
    retentionDays: 90,
    fold: true,
    since: SINCE,
  },
  {
    name: 'nav.clicked',
    description: 'Used a control in the web app\'s sidebar. Only which control and the kind of page it was on are saved, with no agent names, threads or anything typed.',
    class: 'usage',
    subject: 'pseudonym',
    props: { item: { type: 'enum', values: [...NAV_ITEMS] }, from: { type: 'route' } },
    retentionDays: 90,
    fold: true,
    since: '2026-12-03T00:00:00Z',
  },
]

/** The clients run.finished names; any other is "other". */
export const RUN_VIAS = ['web', 'cli', 'api', 'mcp', 'app', 'discord', 'telegram', 'colibri', 'tangled', 'email', 'group', 'task', 'memory', 'agent', 'desktop', 'pi'] as const

const TRAFFIC_SINCE = '2026-12-11T23:30:00Z'
const PLAN_NAMES = ['sandbox', 'volume', 'familiar', 'support']
const counted = (name: string, description: string, props: EventType['props'], extra: Partial<EventType> = {}): EventType => ({
  name, description, class: 'essential', subject: 'none', props, retentionDays: 400, since: TRAFFIC_SINCE, ...extra,
})

/** Classify only identifiable causes. A socket drop or a bare HTTP code doesn't say which service failed. */
function runFailure(error: string | undefined, ownerFunded: boolean | undefined): RunFailure {
  const message = error?.trim() ?? ''
  const model = /^model error:\s*/i.test(message)
  const detail = message.replace(/^model error:\s*/i, '')
  // Local budget checks can throw before a model call is metered, even on a run with earlier paid steps.
  if (/^(?:BudgetExhausted\b|you've used your \$[\d.]+ of Languid credit\b|Languid's credit covers\b|your credit is used up\b)/i.test(detail)) return 'account'
  if (/^the (?:step worker stopped partway through the reply|worker returned an unfinished reply)\b/i.test(detail)) return 'platform'
  if (!model && /^(?:ENOSPC|SQLITE_(?:FULL|IOERR|CORRUPT)|ERR_SQLITE_ERROR|SIGTERM|service shutting down)\b/i.test(detail)) return 'platform'
  if (model && /^(?:HTTP\s+)?(?:429|5\d\d)\b|^(?:rate.?limit(?:ed|exceeded)?|too many requests|overloaded(?:_error)?|service unavailable)\b/i.test(detail)) return 'provider'
  // Credentials and provider credit belong to the operator when Languid supplies the key.
  if (ownerFunded !== undefined && (isModelNoCreditError(message) || isModelSignInError(message))) return ownerFunded ? 'account' : 'platform'
  return 'unclassified'
}

/** A closed set of props. Never spread a private run record or send the raw error. */
export function runFinishedProps(rec: Pick<RunRecord, 'kind' | 'via' | 'status' | 'error' | 'ownKey' | 'durationMs'>, ownerFunded: boolean | undefined) {
  const via = (RUN_VIAS as readonly string[]).includes(rec.via ?? '') ? rec.via : 'other'
  return {
    kind: rec.kind, via, outcome: rec.status, ownKey: rec.ownKey === true, durationMs: Math.max(0, Math.round(rec.durationMs || 0)),
    ...(rec.status === 'error' ? { failure: runFailure(rec.error, ownerFunded) } : {}),
  }
}

// Launch numbers (src/site-traffic.ts): counts with nobody attached.
LANGUID_EVENTS.push(
  counted('site.page_viewed', 'Someone without a Languid session opened a public page, like the home page or the docs. Only the page\'s path (with no query) and which site linked to it, by a short list of names (bsky.app, github.com, other, direct), are saved. No cookie, no address.', {
    path: { type: 'route' },
    ref: { type: 'enum', values: [...REFERRERS] },
  }, { fold: true, retentionDays: 90 }),
  counted('run.finished', 'An agent finished a run. We count the kind of run, app, outcome, duration, whether you used your own key and the category of any failure. No names, messages or error text.', {
    kind: { type: 'enum', values: ['chat', 'helper', 'machine', 'wakeup'] },
    via: { type: 'enum', values: [...RUN_VIAS, 'other'] },
    outcome: { type: 'enum', values: ['done', 'error', 'stopped', 'waiting'] },
    failure: { type: 'enum', values: [...RUN_FAILURES] },
    ownKey: { type: 'bool' },
    durationMs: { type: 'duration' },
  }, { retentionDays: 90 }),
  counted('credit.purchased', 'Someone bought model credit. Only the amount and currency are saved, with no card or person.', {
    cents: { type: 'int' },
    currency: { type: 'enum', values: ['usd', 'eur', 'gbp', 'cad', 'aud', 'other'] },
  }),
  counted('credit.refunded', 'A credit purchase was refunded or disputed. Only the amount is saved.', {
    cents: { type: 'int' },
    reason: { type: 'enum', values: ['refund', 'dispute'] },
  }),
  counted('plan.changed', 'A plan was bought, renewed, canceled or ended. Only the plan, the change and the amount are saved, with no card or person.', {
    plan: { type: 'enum', values: PLAN_NAMES },
    change: { type: 'enum', values: [...PLAN_CHANGES] },
    pair: { type: 'enum', values: PLAN_NAMES.flatMap((p) => PLAN_CHANGES.map((c) => `${p}.${c}`)) },
    cents: { type: 'int' },
    currency: { type: 'enum', values: ['usd', 'eur', 'gbp', 'cad', 'aud', 'other'] },
  }),
)

/** The funnel /admin/analytics/funnel shows unless asked for others. */
export const DEFAULT_FUNNEL = ['signup.completed', 'signin.completed', 'onboarding.completed', 'first_agent.created', 'first_chat.sent']

/** The analytics event for a funnel step the old funnel just wrote, or undefined for steps it doesn't carry. */
export function funnelAnalytics(e: FunnelEvent): { type: string; props: Record<string, unknown> } | undefined {
  const kind = e.detail === 'web' || e.detail === 'cli' ? { via: e.detail } : {}
  const map: Partial<Record<FunnelStep, () => { type: string; props: Record<string, unknown> }>> = {
    'signed-up': () => ({ type: 'signup.completed', props: {} }),
    'sign-in-started': () => ({ type: 'signin.started', props: kind }),
    'sign-in-failed': () => ({ type: 'signin.failed', props: {} }),
    'signed-in': () => ({ type: 'signin.completed', props: kind }),
    'onboarding-opened': () => ({ type: 'onboarding.opened', props: {} }),
    'about-opened': () => ({ type: 'about.opened', props: {} }),
    'about-done': () => ({ type: 'about.completed', props: {} }),
    'about-skipped': () => ({ type: 'about.skipped', props: {} }),
    onboarded: () => ({ type: 'onboarding.completed', props: { skipped: e.detail === 'skipped' } }),
    'model-setup-opened': () => ({ type: 'model_setup.opened', props: {} }),
    'model-setup-attempted': () => ({ type: 'model_setup.attempted', props: {} }),
    'model-setup-connected': () => ({ type: 'model_setup.connected', props: {} }),
    'first-agent-form-opened': () => ({ type: 'first_agent.form_opened', props: {} }),
    'first-agent-failed': () => ({ type: 'first_agent.failed', props: {} }),
    'first-agent': () => ({ type: 'first_agent.created', props: {} }),
    'first-chat-failed': () => ({ type: 'first_chat.failed', props: {} }),
    'first-chat': () => ({ type: 'first_chat.sent', props: { via: ['web', 'cli', 'mcp'].includes(e.detail ?? '') ? e.detail : 'other' } }),
  }
  // A backfilled sign-in happened before analytics did; a failed sign-up has no DID.
  if (e.detail === 'backfill' || !e.owner.startsWith('did:')) return
  return map[e.step]?.()
}
