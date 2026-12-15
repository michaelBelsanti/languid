import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fauxModels, fauxSpec, readFixture, replyFor } from '../src/faux-models.ts'
import { FAUX_FIXTURE } from './seeds/index.ts'

test('LANGUID_MODEL=faux:<fixture> is for dev stacks: the hosted service refuses it', () => {
  assert.equal(fauxSpec({}), undefined)
  assert.equal(fauxSpec({ LANGUID_MODEL: 'anthropic/claude' }), undefined)
  assert.equal(fauxSpec({ LANGUID_MODEL: 'faux:/tmp/f.json' }), '/tmp/f.json')
  assert.throws(() => fauxSpec({ LANGUID_MODEL: 'faux:/tmp/f.json', FLY_APP_NAME: 'languid-nimbus' }), /hosted service refuses it/)
  assert.throws(() => fauxSpec({ LANGUID_MODEL: 'faux:' }), /needs a fixture file/)
})

test('a fixture answers by turn (owner messages) and step (replies since), repeating a turn’s last reply', () => {
  const f = { turns: [[{ text: 'a1', tools: [{ name: 't' }] }, { text: 'a2' }], [{ text: 'b1' }]] }
  const u = { role: 'user' }
  const a = { role: 'assistant' }
  const r = { role: 'toolResult' }
  assert.equal(replyFor(f, [u]).text, 'a1')
  assert.equal(replyFor(f, [u, a, r]).text, 'a2')
  assert.equal(replyFor(f, [u, a, r, a, r]).text, 'a2')
  assert.equal(replyFor(f, [u, a, r, a, u]).text, 'b1')
  assert.equal(replyFor(f, [u, a, u, a, u]).text, 'a1')
})

test('the seeds’ fixture parses and its model streams the scripted reply', async () => {
  const fixture = readFixture(FAUX_FIXTURE)
  const models = fauxModels(fixture)
  const model = models.getModel('faux', 'faux-1')
  assert.ok(model)
  const ctx = { messages: [{ role: 'user', content: 'hi', timestamp: 0 }] }
  const msg = await models.streamSimple(model!, ctx as never).result()
  assert.equal(msg.stopReason, 'toolUse')
  assert.ok(msg.content.some((c) => c.type === 'toolCall' && c.name === 'block_read'))
})
