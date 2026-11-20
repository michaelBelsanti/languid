import assert from 'node:assert/strict'
import test from 'node:test'
import { agentSummary, type AgentSummary } from '../packages/pi-languid/agent-summary.ts'

test('agent summary shows the selected identity and actual resource counts', () => {
  const info: AgentSummary = { name: 'blip', handle: 'blip.example', blocks: [], computers: ['clipper', 'cumulus'] }
  assert.deepEqual(agentSummary(info), {
    name: 'blip', handle: '@blip.example', details: '0 memory blocks · 2 computers',
  })
})

test('agent summary uses singular labels', () => {
  const info: AgentSummary = { name: 'scout', handle: 'scout.example', blocks: [{} as AgentSummary['blocks'][number]], computers: ['clipper'] }
  assert.equal(agentSummary(info).details, '1 memory block · 1 computer')
})

test('agent summary keeps labels on one line without terminal styling', () => {
  const info: AgentSummary = { name: '\x1b[31mblip\x1b[0m\nagent', handle: '@blip.example\r\n', blocks: [], computers: [] }
  assert.deepEqual(agentSummary(info), {
    name: 'blip agent', handle: '@blip.example', details: '0 memory blocks · 0 computers',
  })
})
