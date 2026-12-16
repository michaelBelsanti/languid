// The Agents table (src/agents-page.ts): the rung between You and one agent, for owners with one agent or thousands.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentsPage, agentsQuery, agentsSlice, PAGE_SIZE, type AgentRow } from '../src/agents-page.ts'

/** 2,000 agents, as a fleet owner has: states, models, groups and spend spread across them. */
export function fleet(n = 2000): AgentRow[] {
  const states = ['idle', 'running', 'waiting', 'paused'] as const
  return Array.from({ length: n }, (_, i) => ({
    name: `bot${i}`,
    label: `Bot ${String(i).padStart(4, '0')}`,
    handle: `bot${i}.fleet.test`,
    state: states[i % 4],
    model: i % 3 ? 'languid/glm-5.4' : 'anthropic/claude-sonnet',
    modelName: i % 3 ? 'GLM 5.4' : 'Claude Sonnet',
    lastActive: new Date(Date.UTC(2026, 11, 1) + i * 60_000).toISOString(),
    spendUsd: (i % 97) / 10,
    groups: i % 5 ? [] : [{ handle: 'swarm.test', label: 'Swarm' }],
  }))
}

const q = (s = '') => agentsQuery(new URL(`https://x/agents${s}`))

test('2,000 agents: one page of 100 rows, newest first, rendered fast', () => {
  const rows = fleet()
  const t0 = performance.now()
  const html = String(agentsPage({ rows, query: q(), models: [['languid/glm-5.4', 'GLM 5.4']], groups: [['swarm.test', 'Swarm']], now: Date.UTC(2026, 11, 3) }).body)
  const ms = performance.now() - t0
  assert.ok(ms < 500, `rendered in ${ms.toFixed(0)}ms`)
  assert.equal(html.match(/<tr><td class="sel">/g)?.length, PAGE_SIZE)
  // Newest activity first: the last one made.
  assert.match(html, /<tbody><tr>[^]*?Bot 1999/)
  assert.match(html, /Page 1 of 20 · 2,000 agents/)
  assert.match(html, /href="\/agents\?page=2">Next/)
  // Each row opens the agent's Settings; one bulk form for the safe changes only.
  assert.match(html, /href="\/agents\/bot1999\/settings"><b>Bot 1999<\/b><small>bot1999\.fleet\.test<\/small>/)
  assert.match(html, /<form id="ag-bulk"[^>]*>[^]*value="model">Change model[^]*value="pause">Pause[^]*value="resume">Resume[^]*value="group">Add to group<\/button><\/form>/)
  assert.doesNotMatch(html, /value="delete"/)
  // Never a row of agent pills or a list of every agent.
  assert.doesNotMatch(html, /Bot 0000/)
})

test('search, filters, sort and pages narrow the table on the server', () => {
  const rows = fleet()
  assert.equal(agentsSlice(rows, q('?q=bot12')).total, 111)
  assert.equal(agentsSlice(rows, q('?q=BOT12.FLEET')).total, 1)
  assert.equal(agentsSlice(rows, q('?state=waiting')).total, 500)
  assert.equal(agentsSlice(rows, q('?model=anthropic/claude-sonnet')).total, 667)
  assert.equal(agentsSlice(rows, q('?group=swarm.test')).total, 400)
  assert.equal(agentsSlice(rows, q('?state=paused&group=swarm.test')).total, 100)
  const bySpend = agentsSlice(rows, q('?sort=spend&dir=desc')).rows
  assert.equal(bySpend[0].spendUsd, 9.6)
  assert.equal(agentsSlice(rows, q('?sort=agent')).rows[0].label, 'Bot 0000')
  const last = agentsSlice(rows, q('?sort=agent&page=20'))
  assert.equal(last.rows.at(-1)!.label, 'Bot 1999')
  // A page past the end shows the last.
  assert.equal(agentsSlice(rows, q('?page=999')).rows.length, PAGE_SIZE)
  const html = String(agentsPage({ rows, query: q('?q=nobody'), models: [], groups: [] }).body)
  assert.match(html, /No agents match\./)
})
