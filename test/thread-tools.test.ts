import { test } from 'node:test'
import assert from 'node:assert/strict'
import { threadToolSpecs } from '../src/tools.ts'

test('Discord tools are offered only where they apply, and never to answer in the web chat', () => {
  const names = (r: { bot: boolean; discordThread: boolean }) => threadToolSpecs(r).map((s) => s.name)
  // No bot: no Discord tools at all.
  for (const t of ['send_message', 'dismiss', 'discord_channels']) assert.ok(!names({ bot: false, discordThread: false }).includes(t))
  // A Discord thread: everything, send_message answers there.
  assert.ok(['send_message', 'dismiss', 'discord_channels'].every((t) => names({ bot: true, discordThread: true }).includes(t)))
  // A web or terminal thread of an agent with a bot: send_message only posts elsewhere, `to` required; no dismiss.
  const web = threadToolSpecs({ bot: true, discordThread: false })
  assert.ok(!web.some((s) => s.name === 'dismiss'))
  const send = web.find((s) => s.name === 'send_message')!
  assert.deepEqual((send.parameters as any).required, ['call_intention', 'text', 'to'])
  assert.match(send.description, /plain text is the answer/)
})
