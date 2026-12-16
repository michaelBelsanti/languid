// Settings → Apps → Bluesky and → Delvetown (src/bluesky-page.ts): each of the signed-in account's agents, what wakes
// it there and what it may do there. Delvetown is a fork of Bluesky's app with the same notifications and records under
// town.delve.*, so it's the same page, for the agents that joined it (src/connections.ts).
import type http from 'node:http'
import { ABILITIES, abilityChoice, DELVE_ABILITIES, setAbility, type Ability } from '../abilities.ts'
import { SETTINGS_LIMITS } from '../agent-settings.ts'
import { agentBase } from '../web-assets.ts'
import { BLUESKY_APP, BLUESKY_PATH, blueskyPage, DELVE_PATH, type SocialPageApp } from '../bluesky-page.ts'
import type { BskyReason } from '../bsky-listen.ts'
import { connection } from '../connections.ts'
import type { Harness } from '../harness.ts'
import { DEFAULT_POLICY, parsePolicy } from '../policy.ts'
import { notFoundPage, simplePage } from '../web.ts'
import { atprotoConnected } from './agent-settings.ts'
import type { PageCtx, Route } from './ctx.ts'

/** What the Bluesky settings page needs from createService besides PageCtx. */
export interface BlueskyDeps {
  store: (agent: string, owner: string) => Promise<Harness>
  withLock: <T>(name: string, fn: () => Promise<T>) => Promise<T>
  /** Whether Delvetown has the agent as a member already (joined in the browser); undefined when it couldn't say. */
  delveMember?: (h: Harness) => Promise<boolean | undefined>
  /** The owner's current agent (the header's switcher), when the page names none. */
  currentAgent?: (names: string[], cookies: string | undefined) => string | undefined
}

/** One app's page: its rows, which agents it lists, and how its wakes are read and set. */
interface SocialApp {
  page: SocialPageApp
  name: string
  rows: readonly Ability[]
  /** Whether the agent's settings here apply: Bluesky always, Delvetown once it joined. */
  listed: (h: Harness) => boolean
  wakes: (h: Harness) => Set<BskyReason>
  setWake: (h: Harness, on: boolean, reason: BskyReason) => Promise<void>
}

const DELVE = connection('delve')

const APPS: SocialApp[] = [
  {
    page: BLUESKY_APP,
    name: 'Bluesky',
    rows: ABILITIES.filter((a) => a.group === 'Bluesky'),
    listed: () => true,
    wakes: (h) => h.bskyWakeReasons(),
    setWake: (h, on, reason) => h.setBskyWake(on, reason),
  },
  {
    page: { path: DELVE_PATH, title: 'Delvetown', disconnect: (agent) => `${agentBase(agent)}/settings` },
    name: 'Delvetown',
    rows: DELVE_ABILITIES,
    listed: (h) => !!DELVE && atprotoConnected(h, DELVE),
    wakes: (h) => h.delveWakeReasons(),
    setWake: (h, on, reason) => h.setDelveWake(on, reason, !!DELVE && atprotoConnected(h, DELVE)),
  },
]

export function blueskyRoutes(ctx: PageCtx, deps: BlueskyDeps): Route[] {
  const { reads, log, signedInPage, writePage, readText, seeOtherWithNotice, takeNotice } = ctx

  const handler = (app: SocialApp) => async (url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) => {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const path = app.page.path
    const mine = reads.agentNamesOf(who.did).filter((n) => reads.agent(n)?.owner === who.did)
    if (req.method === 'POST') {
      if (!ctx.logins?.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      const form = new URLSearchParams(await readText(req, 16 * 1024))
      const name = form.get('agent') ?? ''
      if (!mine.includes(name)) return writePage(req, res, notFoundPage(path))
      const h = await deps.store(name, who.did)
      if (!app.listed(h)) return writePage(req, res, notFoundPage(path))
      let said = ''
      try {
        const reason = form.get('wake')
        const value = form.get('value')
        const ability = app.rows.find((a) => a.id === form.get('ability'))
        const choice = form.get('choice')
        if ((reason === 'mention' || reason === 'reply' || reason === 'quote') && (value === 'on' || value === 'off')) {
          await deps.withLock(name, () => app.setWake(h, value === 'on', reason))
          said = `Wakes on ${reason === 'mention' ? 'mentions' : reason === 'reply' ? 'replies' : 'quotes'}: ${value === 'on' ? 'On' : 'Off'}`
        } else if (ability && (choice === 'always' || choice === 'ask' || choice === 'never')) {
          await deps.withLock(name, async () => {
            const rules = [...h.policy().rules]
            if (choice === abilityChoice(rules, ability)) return
            const next = setAbility(rules, ability, choice)
            if (next.length > SETTINGS_LIMITS.policyRules) throw new Error(`at most ${SETTINGS_LIMITS.policyRules} rules`)
            const same = JSON.stringify({ rules: next }) === JSON.stringify(parsePolicy(DEFAULT_POLICY))
            await h.updateConfig({ policy: same ? undefined : { rules: next } })
          })
          said = `${ability.label}: ${choice === 'always' ? 'Always' : choice === 'ask' ? 'Ask' : 'Never'}`
        }
      } catch (e: unknown) {
        return seeOtherWithNotice(res, who.did, path, { text: `Not saved: ${(e instanceof Error ? e.message : String(e)).replace(/^./, (c) => c.toLowerCase())}.`, error: true }, `&agent=${encodeURIComponent(name)}`)
      }
      if (said) log(`${who.handle} set ${name}'s ${app.name} settings: ${said}`)
      return seeOtherWithNotice(res, who.did, path, { text: said ? `Saved: ${said}.` : 'Nothing changed.' }, `&agent=${encodeURIComponent(name)}`)
    }
    const done = takeNotice(who.did, path, 'done', url.searchParams.get('done'))
    const error = takeNotice(who.did, path, 'error', url.searchParams.get('error'))
    // One agent (Cameron, 2026-12-16: a list of every agent "does not scale to hundreds of agents"): `?agent=`, else the current one.
    const wanted = url.searchParams.get('agent')
    const one = wanted && mine.includes(wanted) ? wanted : (deps.currentAgent?.(mine, req.headers.cookie) ?? mine[0])
    const stores = one ? [await deps.store(one, who.did)] : []
    const members = await Promise.all(stores.map(async (h) => (app.page.disconnect && !app.listed(h) && deps.delveMember ? (await deps.delveMember(h)) === true : false)))
    const agents = stores.map((h, i) => {
        const wake = app.wakes(h)
        const rules = h.policy().rules
        return {
          name: h.entry.name,
          handle: h.entry.agent.handle,
          wake: { mention: wake.has('mention'), reply: wake.has('reply'), quote: wake.has('quote') },
          abilities: app.rows.map((a) => ({ id: a.id, label: a.label, choice: abilityChoice(rules, a) })),
          ...(app.page.disconnect ? { joined: app.listed(h), ...(members[i] ? { member: true } : {}) } : {}),
        }
      })
    return writePage(req, res, blueskyPage({ agents, ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}) }, app.page))
  }

  const [bluesky, delve] = APPS
  return [
    { match: (url) => url.pathname === BLUESKY_PATH, handle: handler(bluesky) },
    { match: (url) => url.pathname === DELVE_PATH, handle: handler(delve) },
  ]
}

