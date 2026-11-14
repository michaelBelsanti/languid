import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatPage, type ChatView } from '../src/web.ts'

const view: ChatView = {
  agent: 'scout', handle: 'scout.test', model: 'test/model', models: [],
  machines: [], threads: [], items: [], hidden: 0,
}

test('chat leads with identity and keeps supporting details available', () => {
  const html = String(chatPage(view).body)
  assert.match(html, /<h1>scout<\/h1>/)
  assert.match(html, /@scout\.test/)
  assert.match(html, /<details class="chat-meta"><summary>About this space<\/summary>/)
  assert.match(html, /Computers: None yet:/)
  assert.match(html, /<details class="thread-nav"><summary>Threads/)
  assert.match(html, /href="\/agents\/scout\?new"/)
  assert.match(html, /Its memory carries across conversations/)
  assert.match(html, /before it runs <code>bash<\/code>, <code>edit<\/code> or <code>write<\/code>/)
  assert.match(html, /placeholder="Message scout…"/)
  assert.doesNotMatch(html, /class="aura"/)
})

test('existing threads retain transcript, history links, and approval controls', () => {
  const html = String(chatPage({
    ...view, agent: 'scout<&', thread: 'thread-1',
    threads: [{ rkey: 'thread-1', title: 'Hello', name: 'A <thought>', preview: 'A <thought>', updatedAt: '2026-11-14T00:00:00Z' }],
    items: [{ role: 'user', text: 'Keep this conversation', at: '2026-11-14T00:00:00Z' }],
    run: { id: 'run-1', since: 0, approvals: [{ id: 'call-1', tool: 'bash', arguments: '{"command":"pwd"}' }] },
  }).body)
  assert.match(html, /scout&#60;&#38;/)
  assert.match(html, /A &#60;thought&#62;/)
  assert.match(html, /class="on"><a href="\/agents\/scout%3C%26\?thread=thread-1"/)
  assert.match(html, /Keep this conversation/)
  assert.doesNotMatch(html, /class="empty"/)
  assert.match(html, /data-approve="yes">Allow/)
  assert.match(html, /data-approve="no">Deny/)
  assert.match(html, /id="status" role="status"/)
  // Each thread in the picker has a rename control, which the page's script wires up.
  assert.match(html, /class="rename" data-thread="thread-1"/)
})

test('a thread the owner named shows its name instead of its first message', () => {
  const html = String(chatPage({
    ...view, thread: 'thread-1',
    threads: [{ rkey: 'thread-1', title: 'deploy script', name: 'deploy script', preview: 'fix the deploy script', updatedAt: '2026-11-14T00:00:00Z' }],
    items: [],
  }).body)
  assert.match(html, />deploy script<\/a>/)
  assert.doesNotMatch(html, />fix the deploy script<\/a>/)
})
