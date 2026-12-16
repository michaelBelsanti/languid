import assert from 'node:assert/strict'
import test from 'node:test'
import { appHistory, approvalModes, approvalWords, composerPlaceholder, creditLabel, memorySummary, routineWhen, stepsLabel, stepsTitle, threadActivity, threadStateLabel, type AppStep } from '../src/app-view.ts'

test('an approval in words, as the web card says it', () => {
  const bash = approvalWords('Scout', { tool: 'bash', arguments: JSON.stringify({ call_intention: 'Delete the old drafts', command: 'rm drafts/*.md' }), computer: 'clipper', always: { command: 'rm' } })
  assert.deepEqual(bash, { question: 'Scout would like to delete the old drafts', sub: 'bash on clipper', alwaysLabel: 'Always allow rm on clipper', details: 'command: rm drafts/*.md' })
  const shot = approvalWords('cameron.stream', { tool: 'desktop_screenshot', arguments: JSON.stringify({ call_intention: 'Read paste probe results' }), computer: 'clipper', always: {} })
  assert.equal(shot.alwaysLabel, 'Always allow desktop_screenshot on clipper')
  const post = approvalWords('void', { tool: 'com.atproto.repo.createRecord', arguments: JSON.stringify({ repo: 'did:plc:x', collection: 'app.bsky.feed.post', record: { text: 'hi' } }) })
  assert.match(post.question, /^void would like to post on Bluesky$/)
  assert.equal(approvalWords('Scout', { tool: 'web_fetch', arguments: '{}' }).alwaysLabel, undefined)
})

test('an approval says when to offer Always allow first, and links a site draft', () => {
  const rm = { tool: 'bash', arguments: JSON.stringify({ command: 'rm a' }), computer: 'clipper', always: { command: 'rm' } }
  assert.equal(approvalWords('Scout', { ...rm, allowedBefore: 2 }).allowedTag, undefined)
  assert.equal(approvalWords('Scout', { ...rm, allowedBefore: 4 }).allowedTag, 'Allowed 4 times')
  // No rule to save, no tag.
  assert.equal(approvalWords('Scout', { tool: 'bash', arguments: '{}', allowedBefore: 9 }).allowedTag, undefined)
  const preview = 'https://languid.ai/sites/preview/0123456789abcdef0123456789abcdef/'
  const site = approvalWords('Scout', { tool: 'ai.languid.site.publish', arguments: JSON.stringify({ site: 'blog', files: ['index.html (20 chars)'], preview }) })
  assert.deepEqual(site.link, { label: 'Preview', url: preview })
  assert.doesNotMatch(site.details, /preview/)
  assert.equal(approvalWords('Scout', { tool: 'ai.languid.site.publish', arguments: JSON.stringify({ site: 'blog', files: [], preview: 'https://evil.example/x' }) }).link, undefined)
})

test('when a routine runs, in words', () => {
  assert.equal(routineWhen({ type: 'schedule', startsAt: '2026-12-01T15:00:00Z', intervalSeconds: 86400 }), 'Every day')
  assert.equal(routineWhen({ type: 'threadSettled', quietMinutes: 30 }), 'After a conversation goes quiet for 30 minutes')
  assert.equal(routineWhen(undefined), 'Never: it has no trigger')
})

test('apps get the words they show from the service', () => {
  const step = (what: string, status: AppStep['status']): AppStep => ({ what, call: '', where: 'bash', status })
  assert.equal(stepsLabel([step('a', 'done')]), '1 step')
  assert.equal(stepsLabel([step('a', 'done'), step('b', 'failed'), step('c', 'done')]), '3 steps · 1 failed')
  assert.equal(stepsTitle([step('Read the log', 'running'), step('Check', 'done')]), 'Read the log')
  assert.equal(stepsTitle([step('Read the log', 'done'), step('Check', 'done')]), 'Check')
  assert.equal(threadStateLabel('waiting'), 'Waiting for approval')
  assert.equal(threadStateLabel(undefined, true), 'Asked you')
  assert.equal(threadStateLabel(undefined), undefined)
  assert.equal(threadActivity(0).label, 'Working')
  assert.equal(threadActivity(2).label, 'Waiting for approval')
  assert.equal(composerPlaceholder('scout'), 'Message scout')
  assert.equal(composerPlaceholder('scout', { running: true }), 'Add to the queue')
  assert.equal(composerPlaceholder('scout', { running: true, awaiting: true }), 'Answer scout')
  assert.deepEqual(approvalModes(true).map((m) => [m.value, m.note]), [['ask', 'asks every time'], ['allow', 'never asks'], ['auto', 'needs credit']])
  assert.equal(creditLabel(10, 1.2), '$1.20 of $10.00 credit used')
  assert.equal(memorySummary([{ pinned: true, chars: 3000 }, { chars: 5 }, { pinned: true, chars: 287 }]), '3 files · 3,287 characters every turn')
})

test('a reply with steps carries its fold line', () => {
  const calls: AppStep[] = [{ what: 'Save the note', call: 'x', where: 'ATProto', status: 'running' }]
  const items = appHistory([
    { kind: 'you', text: 'Keep it', at: '2026-12-16T00:00:00Z' },
    { kind: 'assistant', text: 'Saving.', at: '2026-12-16T00:00:01Z', calls },
  ], [], true)
  const tail = items.at(-1)
  assert.ok(tail?.kind === 'reply')
  assert.equal(tail.stepsTitle, 'Save the note')
  assert.equal(tail.stepsLabel, '1 step')
})
