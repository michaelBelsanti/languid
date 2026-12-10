// Settings → Apps → Bluesky (src/bluesky-page.ts): each of the signed-in account's agents, what wakes
// it there and what it may do there.
import type http from 'node:http'
import { ABILITIES, abilityChoice, setAbility } from '../abilities.ts'
import { SETTINGS_LIMITS } from '../agent-settings.ts'
import { BLUESKY_PATH, blueskyPage } from '../bluesky-page.ts'
import type { Harness } from '../harness.ts'
import { DEFAULT_POLICY, parsePolicy } from '../policy.ts'
import { notFoundPage, simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'

/** What the Bluesky settings page needs from createService besides PageCtx. */
export interface BlueskyDeps {
  store: (agent: string, owner: string) => Promise<Harness>
  withLock: <T>(name: string, fn: () => Promise<T>) => Promise<T>
}

export function blueskyRoutes(ctx: PageCtx, deps: BlueskyDeps): Route[] {
  const { reads, log, signedInPage, writePage, readText, seeOtherWithNotice, takeNotice } = ctx

  async function blueskySettingsRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = signedInPage(req, res, ip, true)
    if (!who) return
    const path = BLUESKY_PATH
    const mine = reads.agentNamesOf(who.did).filter((n) => reads.agent(n)?.owner === who.did)
    const bskyRows = ABILITIES.filter((a) => a.group === 'Bluesky')
    if (req.method === 'POST') {
      if (!ctx.logins?.sameOrigin(req.headers.origin)) return writePage(req, res, simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
      const form = new URLSearchParams(await readText(req, 16 * 1024))
      const name = form.get('agent') ?? ''
      if (!mine.includes(name)) return writePage(req, res, notFoundPage(path))
      const h = await deps.store(name, who.did)
      let said = ''
      try {
        const reason = form.get('wake')
        const value = form.get('value')
        const ability = bskyRows.find((a) => a.id === form.get('ability'))
        const choice = form.get('choice')
        if ((reason === 'mention' || reason === 'reply' || reason === 'quote') && (value === 'on' || value === 'off')) {
          await deps.withLock(name, () => h.setBskyWake(value === 'on', reason))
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
        return seeOtherWithNotice(res, who.did, path, { text: `Not saved: ${(e instanceof Error ? e.message : String(e)).replace(/^./, (c) => c.toLowerCase())}.`, error: true })
      }
      if (said) log(`${who.handle} set ${name}'s Bluesky settings: ${said}`)
      return seeOtherWithNotice(res, who.did, path, { text: said ? `Saved: ${said}.` : 'Nothing changed.' }, `#agent-${encodeURIComponent(name)}`)
    }
    const done = takeNotice(who.did, path, 'done', url.searchParams.get('done'))
    const error = takeNotice(who.did, path, 'error', url.searchParams.get('error'))
    const agents = await Promise.all(
      mine.map(async (name) => {
        const h = await deps.store(name, who.did)
        const wake = h.bskyWakeReasons()
        const rules = h.policy().rules
        return {
          name,
          handle: h.entry.agent.handle,
          wake: { mention: wake.has('mention'), reply: wake.has('reply'), quote: wake.has('quote') },
          abilities: bskyRows.map((a) => ({ id: a.id, label: a.label, choice: abilityChoice(rules, a) })),
        }
      }),
    )
    return writePage(req, res, blueskyPage({ agents, ...(error ? { notice: { text: error, error: true } } : done ? { notice: { text: done } } : {}) }))
  }

  return [{ match: (url) => url.pathname === BLUESKY_PATH, handle: blueskySettingsRequest }]
}
