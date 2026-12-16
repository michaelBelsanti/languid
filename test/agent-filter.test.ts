// The agent filter on account pages that span agents (Usage, Inbox): `?agent=` text matched on name, handle and
// display name, an Agent column on Usage, and the agent named on every Inbox card.

import assert from 'node:assert/strict'
import test from 'node:test'
import type http from 'node:http'
import { matchAgents } from '../src/agent-filter.ts'
import { recordUsage, summarizeUsage } from '../src/usage.ts'
import type { State } from '../src/state.ts'
import type { StateView } from '../src/state-access.ts'
import { usagePage } from '../src/usage-page.ts'
import type { PendingApproval } from '../src/inbox-page.ts'
import { usageRoutes } from '../src/routes/usage.ts'
import { inboxRoutes } from '../src/routes/inbox.ts'
import type { PageCtx } from '../src/routes/ctx.ts'
import type { Page } from '../src/web.ts'

const AGENTS: Record<string, { name: string; displayName?: string; owner: string; agent: { handle: string; did: string; password: string } }> = {
  scout: { name: 'scout', displayName: 'Scout the First', owner: 'did:x', agent: { handle: 'scout.languid.ai', did: 'did:plc:scout', password: '' } },
  scouter: { name: 'scouter', owner: 'did:x', agent: { handle: 'scouter.languid.ai', did: 'did:plc:scouter', password: '' } },
  gardener: { name: 'gardener', displayName: 'Garden', owner: 'did:x', agent: { handle: 'gardener.languid.ai', did: 'did:plc:g', password: '' } },
  other: { name: 'other', owner: 'did:y', agent: { handle: 'other.languid.ai', did: 'did:plc:o', password: '' } },
}
const entry = (n: string) => AGENTS[n]

test('the filter matches name, handle and display name, any case; an exact match wins over partial ones', () => {
  const names = ['scout', 'scouter', 'gardener']
  assert.deepEqual(matchAgents(names, entry, 'scout'), ['scout'], 'exact name beats scouter')
  assert.deepEqual(matchAgents(names, entry, 'SCOU'), ['scout', 'scouter'])
  assert.deepEqual(matchAgents(names, entry, '@scouter.languid.ai'), ['scouter'])
  assert.deepEqual(matchAgents(names, entry, 'garden'), ['gardener'], 'display name')
  assert.deepEqual(matchAgents(names, entry, 'the first'), ['scout'])
  assert.deepEqual(matchAgents(names, entry, 'nobody'), [])
  assert.deepEqual(matchAgents(['gone'], () => undefined, 'gon'), ['gone'], 'a deleted agent matches on its name')
})

const call = (agent: string, model: string, charged: number) => ({ at: new Date().toISOString(), agent, model, input: 1000, output: 100, cached: 0, cost: charged / 1.05, charged })

function usageState() {
  const state = { agents: AGENTS } as unknown as State
  recordUsage(state, 'did:x', call('scout', 'openrouter/deepseek/deepseek-v4-flash', 0.5))
  recordUsage(state, 'did:x', call('gardener', 'anthropic/claude-sonnet-5-5', 0.25))
  return state
}

test('summarizeUsage with an agent set counts only those agents, and no owner-wide sources', () => {
  const state = usageState()
  const s = summarizeUsage(state, 'did:x', 7, new Date(), undefined, new Set(['gardener']))
  assert.equal(s.total.calls, 1)
  assert.deepEqual(s.byAgent.map((a) => a.name), ['gardener'])
  assert.deepEqual(s.byModel.map((m) => m.name), ['anthropic/claude-sonnet-5-5'])
  assert.deepEqual(s.bySource, [])
  assert.deepEqual(s.recent.map((c) => c.agent), ['gardener'])
  assert.equal(summarizeUsage(state, 'did:x', 7).total.calls, 2)
})

test('Usage: an Agent column with name and handle, a filter box, and the filter kept across periods', () => {
  const state = usageState()
  const base = { range: 7, agentNames: { scout: 'Scout the First', gardener: 'Garden' }, agentHandles: { scout: 'scout.languid.ai', gardener: 'gardener.languid.ai' }, markupPct: 5 }
  const all = usagePage({ ...base, summary: summarizeUsage(state, 'did:x', 7) }).body
  assert.match(all, /<th>Agent<\/th>/)
  assert.match(all, /<a href="\/usage\?days=7&#38;agent=scout\.languid\.ai">Scout the First<\/a><\/b><small>@scout\.languid\.ai<\/small>/)
  assert.match(all, /<form class="k-find" method="get" action="\/usage" role="search"><input type="hidden" name="days" value="7"><input type="search" name="agent" value="" placeholder="Filter by agent"/)
  assert.doesNotMatch(all, /All agents/, 'nothing to clear')
  assert.match(all, /What spent it/)

  const one = usagePage({ ...base, summary: summarizeUsage(state, 'did:x', 7, new Date(), undefined, new Set(['gardener'])), filter: { text: 'garden', agents: ['gardener'] } }).body
  assert.match(one, /name="agent" value="garden"/)
  assert.match(one, /<a href="\/usage\?days=7">All agents<\/a>/)
  assert.match(one, /href="\/usage\?days=30&#38;agent=garden"/, 'the periods keep the filter')
  assert.doesNotMatch(one, /Scout the First/)
  assert.doesNotMatch(one, /What spent it/, 'sources are per owner, not per agent')

  const none = usagePage({ ...base, summary: summarizeUsage(state, 'did:x', 7, new Date(), undefined, new Set()), filter: { text: 'zzz', agents: [] } }).body
  assert.match(none, /No agent matches “zzz”\./)
})

type Routes = ReturnType<typeof usageRoutes>

test('/usage?agent= filters server-side and reads run records only for the agents it picked', async () => {
  const state = usageState()
  const read: string[] = []
  const agentsOf = (s: StateView, did: string) => Object.values(s.agents).filter((a) => a.owner === did).map((a) => a.name)
  const mk = (ctx: PageCtx) => usageRoutes(ctx, { agentsOf, runs: async (agent) => (read.push(agent), []) })
  const html = await getWith(mk, '/usage?days=7&agent=Garden', state)
  assert.deepEqual(read, ['gardener'])
  assert.match(html, /name="agent" value="Garden"/)
  assert.match(html, /claude-sonnet-5-5/)
  assert.doesNotMatch(html, /deepseek-v4-flash/)
  read.length = 0
  await getWith(mk, '/usage?days=7', state)
  assert.deepEqual(read.sort(), ['gardener', 'scout', 'scouter'])
})

const ask = (agent: string, agentName: string, n: number): PendingApproval => ({ uri: `at://did:plc:a/ai.languid.approval.request/r${n}`, agent, agentName, thread: `t${n}`, threadTitle: `Thread ${n}`, tool: 'shell', arguments: '{"command":"ls"}', createdAt: new Date().toISOString() })

test('/inbox?agent= keeps only that agent’s cards, beside the views, and keeps view', async () => {
  const state = { agents: AGENTS }
  const mk = (ctx: PageCtx) =>
    inboxRoutes(ctx, {
      store: async () => {
        throw new Error('not here')
      },
      answerApproval: async () => undefined,
      undoInstructions: async () => undefined,
      ownerApprovals: async () => [ask('scout', 'Scout the First', 1), ask('gardener', 'Garden', 2)],
      mcpSignIns: () => [{ agent: 'gardener', slug: 'linear', name: 'linear.app' }],
      spendCaps: () => [{ agent: 'scout', agentName: 'Scout the First', dailyUsd: 1, spentUsd: 1 }],
    })
  const all = await getWith(mk, '/inbox', state)
  assert.match(all, /<div class="k-views"><nav class="k-seg"[^]*?<\/nav><form class="k-find" method="get" action="\/inbox" role="search"><input type="search" name="agent"/)
  assert.match(all, /Scout the First/)
  assert.match(all, /<p class="where">Garden<\/p><p class="q">linear\.app/, 'the MCP card names its agent')

  const one = await getWith(mk, '/inbox?agent=garden', state)
  assert.match(one, /Garden&nbsp;·&nbsp;Thread 2/)
  assert.doesNotMatch(one, /Scout the First/)
  assert.match(one, /linear\.app/)
  assert.match(one, /<a href="\/inbox">All agents<\/a>/)

  const kept = await getWith(mk, '/inbox?view=waiting&agent=scout', state)
  assert.match(kept, /<input type="hidden" name="view" value="waiting">/)
  assert.match(kept, /<a href="\/inbox\?view=waiting">All agents<\/a>/)
  assert.doesNotMatch(kept, /Garden/)

  assert.match(await getWith(mk, '/inbox?agent=zzz', state), /No agent matches “zzz”\./)
  assert.match(await getWith(mk, '/inbox?agent=other', state), /No agent matches “other”\./, 'another owner’s agent never matches')
})

/** Build the routes on a fake ctx and GET `path` as did:x. */
async function getWith(mk: (ctx: PageCtx) => Routes, path: string, state: unknown): Promise<string> {
  let written: Page | undefined
  const ctx = {
    reads: { view: () => state },
    log: () => undefined,
    signedInPage: () => ({ did: 'did:x', handle: 'x.test' }),
    writePage: (_req: unknown, _res: unknown, p: Page) => {
      written = p
    },
    zoneOf: () => 'UTC',
    seeOther: () => undefined,
    takeNotice: () => undefined,
    issueNotice: () => undefined,
    readText: async () => '',
  } as unknown as PageCtx
  const url = new URL(path, 'http://x')
  const req = { method: 'GET', headers: {} } as http.IncomingMessage
  const route = mk(ctx).find((r) => r.match(url, req))!
  await route.handle(url, req, {} as http.ServerResponse, '127.0.0.1')
  assert.ok(written, `${path} wrote a page`)
  return written.body
}
