import assert from 'node:assert/strict'
import test from 'node:test'
import { agentSummary, tokenCount, type AgentSummary } from '../packages/pi-languid/agent-summary.ts'

test('agent summary shows the selected identity and actual resource counts', () => {
  const info: AgentSummary = { name: 'blip', handle: 'blip.example', blocks: [], computers: ['clipper', 'cumulus'] }
  assert.deepEqual(agentSummary(info), {
    name: 'blip', handle: '@blip.example', details: '0 blocks · 2 computers',
  })
})

test('agent summary displays total recorded tokens, including a known zero', () => {
  const info: AgentSummary = { name: 'blip', handle: 'blip.example', blocks: [], computers: [], usage: { input: 100, output: 20, cacheRead: 1000, cacheWrite: 5, totalTokens: 1125 } }
  assert.equal(agentSummary(info).details, '0 blocks · 0 computers · 1,125 recorded tokens')
  info.usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }
  assert.equal(agentSummary(info).details, '0 blocks · 0 computers · 0 recorded tokens')
  delete info.usage
  assert.equal(agentSummary(info).details, '0 blocks · 0 computers', 'an older server is unavailable, not zero')
})

test('large token counts read in millions and billions', () => {
  assert.deepEqual(
    [999_999, 1_000_000, 1_249_000, 9_960_000, 416_259_492, 999_600_000, 1_200_000_000, 25_000_000_000].map(tokenCount),
    ['999,999', '1M', '1.2M', '10M', '416M', '1B', '1.2B', '25B'],
  )
})

test('agent summary uses singular labels', () => {
  const info: AgentSummary = { name: 'scout', handle: 'scout.example', blocks: [{} as AgentSummary['blocks'][number]], computers: ['clipper'] }
  assert.equal(agentSummary(info).details, '1 block · 1 computer')
})

test('agent summary keeps labels on one line without terminal styling', () => {
  const info: AgentSummary = { name: '\x1b[31mblip\x1b[0m\nagent', handle: '@blip.example\r\n', blocks: [], computers: [] }
  assert.deepEqual(agentSummary(info), {
    name: 'blip agent', handle: '@blip.example', details: '0 blocks · 0 computers',
  })
})
