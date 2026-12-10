import assert from 'node:assert/strict'
import test from 'node:test'
import { approvalsList, groupApprovals, type PendingApproval } from '../src/inbox-page.ts'

const ask = (n: number, over: Partial<PendingApproval> = {}): PendingApproval => ({
  uri: `at://did:plc:a/ai.languid.approval.request/r${n}`,
  agent: 'blip',
  agentName: 'Blip',
  thread: `t${n}`,
  tool: 'xrpc',
  arguments: '{"method":"app.bsky.feed.getFeed"}',
  machine: { rkey: 'm1', name: 'Bluesky study' },
  createdAt: `2026-11-27T0${n}:00:00Z`,
  ...over,
})

test('identical asks from one Machine are one card that answers them all', () => {
  const items = [ask(3), ask(2), ask(1), ask(0, { arguments: '{"method":"other"}' })]
  const groups = groupApprovals(items)
  assert.equal(groups.length, 2)
  assert.deepEqual(groups[0].uris, [items[0].uri, items[1].uri, items[2].uri])
  const html = approvalsList(items, { action: '/inbox', now: Date.parse('2026-11-27T04:00:00Z') })
  assert.equal(html.match(/<li>/g)?.length, 2)
  assert.match(html, /Approval request · 3 runs are waiting on this/)
  // Each Allow and Deny form carries all three requests.
  const allow = html.match(/<form [^>]*>(?:<input [^>]*>)*<button class="yes">Allow/)![0]
  assert.equal(allow.match(/name="request"/g)?.length, 3)
})

test('chat asks in different threads, and questions, stay apart', () => {
  const chat = (n: number) => ask(n, { machine: undefined })
  assert.equal(groupApprovals([chat(1), chat(2)]).length, 2)
  assert.equal(groupApprovals([chat(1), { ...chat(2), thread: 't1' }]).length, 1)
  const q = (n: number) => ask(n, { elicitation: { mode: 'url', message: 'Open', url: 'https://x.example' } })
  assert.equal(groupApprovals([q(1), q(2)]).length, 2)
})
