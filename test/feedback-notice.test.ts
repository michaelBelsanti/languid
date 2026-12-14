// The owner's Inbox notice for a reply to their agent's feedback: plain words, no internals, one key per reply.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { feedbackNotice, feedbackNoticeKey, feedbackSummary, maintainerAccountDids } from '../src/feedback-notice.ts'

const INTERNALS = /\brecords?\b|\bspaces?\b|rkey|\bit\b/i

test('feedback notice: what they sent, what we did, what they can do', () => {
  const n = feedbackNotice({
    agent: 'kyle.bsky.social',
    feedback: { text: 'languid chat fails on Windows: spawn pi ENOENT\n\nSteps: run languid chat.' },
    reply: { status: 'fixed', version: '1.33.0', text: 'languid chat now starts pi through node.' },
    action: 'Run `languid update`.',
    agentUrl: 'https://languid.ai/agents/kyle.bsky.social',
  })
  assert.equal(n.title, 'Fixed: languid chat fails on Windows: spawn pi ENOENT')
  assert.equal(
    n.body,
    [
      'kyle.bsky.social sent this feedback:',
      '> languid chat fails on Windows: spawn pi ENOENT\n>\n> Steps: run languid chat.',
      '**Fixed in 1.33.0.**',
      'languid chat now starts pi through node.',
      '**What you can do:** Run `languid update`.',
      '[Open kyle.bsky.social](https://languid.ai/agents/kyle.bsky.social)',
    ].join('\n\n'),
  )
  assert.doesNotMatch(n.title + n.body.replace(/^>.*$/gm, ''), INTERNALS)
})

test('feedback notice: every status reads plainly, and no action means no extra paragraph', () => {
  for (const status of ['fixed', 'wontfix', 'needs-info', 'noted'] as const) {
    const n = feedbackNotice({ agent: 'void', feedback: { text: 'x', source: 'owner' }, reply: { status, text: 'Thanks.' } })
    assert.match(n.body, /^You sent this feedback about void:/)
    assert.doesNotMatch(n.body, /What you can do/)
    assert.doesNotMatch(n.title + n.body, INTERNALS)
  }
  assert.match(feedbackNotice({ agent: 'a', feedback: { text: 'x' }, reply: { status: 'wontfix', text: 't' } }).title, /^Not changing: x$/)
})

test('feedback notice: long feedback is cut for the title and the quote', () => {
  assert.equal(feedbackSummary('one two three four five six seven eight nine ten eleven twelve thirteen'), 'one two three four five six seven eight nine ten eleven…')
  const long = 'a'.repeat(1000)
  assert.ok(feedbackNotice({ agent: 'a', feedback: { text: long }, reply: { status: 'noted', text: 't' } }).body.length < 600)
})

test('feedback notice key: the same for one reply, different for another', () => {
  const k = feedbackNoticeKey('did:plc:a', '3abc', '3def')
  assert.equal(k, feedbackNoticeKey('did:plc:a', '3abc', '3def'))
  assert.notEqual(k, feedbackNoticeKey('did:plc:a', '3abc', '3deg'))
  assert.match(k, /^fbr-[0-9a-f]{32}$/)
})

test('maintainer accounts: a list of DIDs, nothing else', () => {
  assert.deepEqual(maintainerAccountDids('did:plc:a, did:plc:b  did:plc:a\nnope'), ['did:plc:a', 'did:plc:b'])
  assert.deepEqual(maintainerAccountDids(undefined), [])
})
