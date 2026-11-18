import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanTitle, suggestTitle, TITLE_MODEL } from '../src/auto-title.ts'
import { AgentStore } from '../src/store.ts'
import { NSID } from '../src/records.ts'

test("a model's answer becomes a short title: no quotes, prefix or trailing punctuation", () => {
  assert.equal(cleanTitle('"Planning a Lisbon trip."'), 'Planning a Lisbon trip')
  assert.equal(cleanTitle('Title: **Fixing the flaky deploy**\n\nextra'), 'Fixing the flaky deploy')
  assert.equal(cleanTitle('<think>hmm</think>\n“Blip’s RPG character”'), 'Blip’s RPG character')
  assert.equal(cleanTitle('   '), undefined)
  const long = cleanTitle('A very long title that goes on and on about many different things at once')!
  assert.ok(long.length <= 60 && !long.endsWith(' '), long)
})

/** Models that answer every call with `text`, recording what they were asked. */
function fakeModels(text: string | Error, auth = true) {
  const calls: any[] = []
  const models: any = {
    getModel: (provider: string, id: string) => ({ provider, id }),
    getAuth: async () => (auth ? { source: 'test' } : undefined),
    streamSimple: (model: any, context: any, options: any) => {
      calls.push({ model, context, options })
      if (text instanceof Error) throw text
      return { result: async () => ({ stopReason: 'stop', content: [{ type: 'text', text }] }) }
    },
  }
  return { models, calls }
}

test('the title comes from Inkling 2 Small, without reasoning, and failures are silent', async () => {
  const ok = fakeModels('Weekend hiking plans')
  assert.equal(await suggestTitle(ok.models, 'help me plan a hike this weekend'), 'Weekend hiking plans')
  assert.equal(`${ok.calls[0].model.provider}/${ok.calls[0].model.id}`, TITLE_MODEL)
  assert.equal(ok.calls[0].options.reasoning, 'off')
  // No credit (the metered models refuse the call), no key, or nothing to go on: no title.
  assert.equal(await suggestTitle(fakeModels(new Error('you have used your $5')).models, 'hi'), undefined)
  assert.equal(await suggestTitle(fakeModels('x', false).models, 'hi'), undefined)
  assert.equal(await suggestTitle(fakeModels('x').models, '   '), undefined)
})

test('an automatic title never replaces a name, and a name given by hand replaces it', async () => {
  const puts: any[] = []
  const store: any = Object.create(AgentStore.prototype)
  store.messages = []
  store.otherRecords = new Map()
  store.repo = { put: async (collection: string, rkey: string, value: any) => (puts.push({ collection, rkey, value }), { uri: `at://x/${collection}/${rkey}`, cid: 'c' + puts.length }) }
  const thread = (rkey: string, value: any) => ({ collection: NSID.thread, rkey, uri: '', cid: '', value: { createdAt: '2026-11-18T00:00:00Z', ...value } })
  store.threads = [thread('a', { title: 'chat 2026-11-18T00:00' }), thread('b', { title: 'Mine', named: true }), thread('c', { title: 'fix', ephemeral: true })]

  const rec = await store.autoTitleThread('a', 'Weekend hiking plans')
  assert.deepEqual({ title: rec.value.title, named: rec.value.named, autoTitled: rec.value.autoTitled }, { title: 'Weekend hiking plans', named: true, autoTitled: true })
  // Named now: a second automatic title (a late job) leaves it be, as it does a name the owner gave.
  assert.equal(await store.autoTitleThread('a', 'Something else'), undefined)
  assert.equal(await store.autoTitleThread('b', 'Something else'), undefined)
  assert.equal(await store.autoTitleThread('c', 'Something else'), undefined)
  assert.equal(puts.length, 1)

  const renamed = await store.renameThread('a', 'Hikes')
  assert.equal(renamed.value.title, 'Hikes')
  assert.equal(renamed.value.named, true)
  assert.equal(renamed.value.autoTitled, undefined)
})
