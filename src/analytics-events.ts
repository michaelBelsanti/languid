// Languid's product analytics event types (src/analytics/): the registry the service seeds into its
// ops space, checks every event against, and renders on /what-we-collect.
//
// The sign-up funnel's steps (src/funnel.ts) are written here too, as essential once-per-owner
// events, while /admin still reads the old funnel records; page views are usage events, only for
// owners who turned on Share usage, under a pseudonym.

import type { EventType } from './analytics/index.ts'
import type { FunnelEvent, FunnelStep } from './funnel.ts'

export const ANALYTICS_NS = 'ai.languid.analytics'

const SINCE = '2026-11-27T00:00:00Z'
const FUNNEL_DAYS = 400
const via = { type: 'enum' as const, values: ['web', 'cli'] }

/** The rail's controls, by their data-nav name (src/web.ts appRail, accountMenu, the chat header). */
export const NAV_ITEMS = ['agent', 'switch-agent', 'home', 'inbox', 'group', 'new-thread', 'threads', 'memory', 'routines', 'search', 'thread', 'notifications', 'account', 'settings', 'feedback', 'docs', 'source'] as const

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
