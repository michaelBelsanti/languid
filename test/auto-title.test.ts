import { test } from 'node:test'
import assert from 'node:assert/strict'
import { backfillCandidates, cleanTitle, suggestTitle, TITLE_MAX_TOKENS, TITLE_MODEL } from '../src/auto-title.ts'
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
function fakeModels(text: string | Error, auth = true, stopReason = 'stop') {
  const calls: any[] = []
  const models: any = {
    getModel: (provider: string, id: string) => ({ provider, id }),
    getAuth: async () => (auth ? { source: 'test' } : undefined),
    streamSimple: (model: any, context: any, options: any) => {
      calls.push({ model, context, options })
      if (text instanceof Error) throw text
      return { result: async () => ({ stopReason, content: text ? [{ type: 'text', text }] : [{ type: 'thinking', thinking: 'hmm' }], usage: { output: 64 } }) }
    },
  }
  return { models, calls }
}

test('the title comes from Inkling 2 Small, with room for its reasoning, and failures say why', async () => {
  const ok = fakeModels('Weekend hiking plans')
  assert.equal(await suggestTitle(ok.models, 'help me plan a hike this weekend'), 'Weekend hiking plans')
  assert.equal(`${ok.calls[0].model.provider}/${ok.calls[0].model.id}`, TITLE_MODEL)
  assert.equal(ok.calls[0].options.reasoning, 'off')
  // Inkling reasons anyway; 64 tokens went on thinking and left no title at all.
  assert.ok(ok.calls[0].options.maxTokens >= 400 && ok.calls[0].options.maxTokens === TITLE_MAX_TOKENS)
  // The first reply goes along when there is one.
  const withReply = fakeModels('Weekend hiking plans')
  await suggestTitle(withReply.models, 'hike?', { reply: 'Sure,\n  where to?' })
  assert.match(withReply.calls[0].context.messages[0].content, /Reply:\nSure, where to\?/)
  const misses: string[] = []
  assert.equal(await suggestTitle(fakeModels('', true, 'length').models, 'hi', { onMiss: (r) => misses.push(r) }), undefined)
  assert.equal(await suggestTitle(fakeModels(new Error('you have used your $5')).models, 'hi', { onMiss: (r) => misses.push(r) }), undefined)
  assert.deepEqual(misses, ['no text (stop length, 64 tokens out)', 'you have used your $5'])
  // No credit (the metered models refuse the call), no key, or nothing to go on: no title.
  assert.equal(await suggestTitle(fakeModels(new Error('you have used your $5')).models, 'hi'), undefined)
  assert.equal(await suggestTitle(fakeModels('x', false).models, 'hi'), undefined)
  assert.equal(await suggestTitle(fakeModels('x').models, '   '), undefined)
})

test("without Inkling, a self-hosted install's default model writes titles", async () => {
  const before = process.env.LANGUID_DEFAULT_MODEL
  process.env.LANGUID_DEFAULT_MODEL = 'openrouter/deepseek/deepseek-v4-flash'
  try {
    const f = fakeModels('Weekend hiking plans')
    f.models.getModel = (provider: string, id: string) => (provider === 'openrouter' ? { provider, id } : undefined)
    assert.equal(await suggestTitle(f.models, 'help me plan a hike'), 'Weekend hiking plans')
    assert.equal(`${f.calls[0].model.provider}/${f.calls[0].model.id}`, 'openrouter/deepseek/deepseek-v4-flash')
    // Neither has a key: no title, and the miss names both.
    const misses: string[] = []
    assert.equal(await suggestTitle(fakeModels('x', false).models, 'hi', { onMiss: (r) => misses.push(r) }), undefined)
    assert.match(misses[0], /no key for languid; no key for openrouter/)
  } finally {
    if (before === undefined) delete process.env.LANGUID_DEFAULT_MODEL
    else process.env.LANGUID_DEFAULT_MODEL = before
  }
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

test('the backfill names unnamed listed threads with words in them, most recently active first', () => {
  const t = (rkey: string, value: any = {}) => ({ rkey, value })
  const m = (thread: string, role: string, text: string) => ({ value: { thread, role, parts: [{ type: 'text', text }] } })
  const threads = [t('old'), t('named', { named: true }), t('task', { parent: { thread: 'old', call: 'c' } }), t('oneoff', { ephemeral: true }), t('machine'), t('recent'), t('quiet'), t('image')]
  const messages = [
    m('old', 'user', 'plan a hike'),
    m('old', 'assistant', 'Sure, where?'),
    m('named', 'user', 'hi'),
    m('task', 'user', 'do it'),
    m('oneoff', 'user', 'fix'),
    m('machine', 'user', 'tick'),
    m('image', 'user', '/var/folders/ab/T/languid-paste-1.png'),
    m('recent', 'assistant', 'Morning!'),
    m('recent', 'user', 'what is on today'),
    m('old', 'user', 'and the weather?'),
  ]
  const got = backfillCandidates(threads, messages, new Set(['machine']))
  // 'old' was active last; 'recent' has no reply after its first message; 'quiet' has no messages.
  assert.deepEqual(got, [
    { thread: 'old', message: 'plan a hike', reply: 'Sure, where?' },
    { thread: 'recent', message: 'what is on today' },
  ])
  assert.equal(backfillCandidates(threads, messages, new Set(['machine']), 1).length, 1)
})
