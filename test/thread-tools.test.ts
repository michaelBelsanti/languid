import { test } from 'node:test'
import assert from 'node:assert/strict'
import { threadToolSpecs } from '../src/tools.ts'
import { Harness } from '../src/harness.ts'
import { AgentStore } from '../src/store.ts'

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

for (const reach of [{ bot: false, discordThread: false }, { bot: true, discordThread: false }, { bot: true, discordThread: true }]) {
  test(`model and execution use the same tool schemas: ${JSON.stringify(reach)}`, (t) => {
    // No records needed: inspect exactly which catalog the harness passes to the compiler.
    const h = Object.assign(Object.create(Harness.prototype), {
      entry: { name: 'scout' }, messenger: { reach: () => reach },
    }) as Harness
    let offered: any[] = []
    t.mock.method(AgentStore.prototype, 'compileRequest', (_thread: string, tools: any[]) => {
      offered = tools
      return { messages: [], prompt: { base: true, sections: [], commit: () => undefined } }
    })
    const runtime = h.agentTools('thread')
    h.compileTranscript('thread')
    const schemas = (tools: any[]) => tools.map(({ name, parameters }) => ({ name, parameters }))
    assert.deepEqual(schemas(offered), schemas(runtime))
    // A request must also honor an explicit execution snapshot, not recompute it mid-run.
    h.compileTranscript('thread', runtime)
    assert.deepEqual(schemas(offered), schemas(runtime))
    assert.doesNotThrow(() => structuredClone(offered), 'execution callbacks never leak into model context')
  })
}
