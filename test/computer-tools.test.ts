// Computer tools (read, bash, edit, write, grep, find, ls, the desktop tools and job_stop) are offered
// only while the agent has a computer; connecting one brings them on the next turn.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Harness } from '../src/harness.ts'
import { createModels } from '../src/models.ts'
import { PI_TOOLS } from '../src/tools.ts'

const COMPUTER = [...Object.keys(PI_TOOLS), 'job_stop']

async function harness() {
  const h = new Harness({} as never, { name: 'scout', owner: 'alice', agent: { did: 'did:scout', handle: 'scout.test' }, space: 'at://alice/space/scout' } as never, {} as never, await createModels())
  h.config = { systemPrompt: "Test agent" } as never
  return h
}

test('no computer: no computer tools, and the prompt says how to connect one', async () => {
  const h = await harness()
  for (const thread of [undefined, 't1']) {
    const names = h.agentTools(thread).map((t) => t.name)
    assert.ok(!COMPUTER.some((n) => names.includes(n)), `offered ${names.join(', ')}`)
    assert.ok(names.includes('xrpc'))
  }
  const prompt = h.renderSystemPrompt()
  assert.doesNotMatch(prompt, /Computer tools will fail/)
  assert.match(prompt, /<computers>\nNone connected yet[^\n]*\/computers/)
})

test('a computer connected mid-thread brings the tools on the next turn', async () => {
  const h = await harness()
  assert.ok(!h.agentTools('t1').some((t) => t.name === 'bash'))
  h.computers.set('box', { value: { hostname: 'box', os: 'darwin', capabilities: ['posix-shell'] } } as never)
  const names = h.agentTools('t1').map((t) => t.name)
  assert.ok(COMPUTER.every((n) => names.includes(n)))
  h.computers.clear()
  assert.ok(!h.agentTools('t1').some((t) => t.name === 'bash'))
})
