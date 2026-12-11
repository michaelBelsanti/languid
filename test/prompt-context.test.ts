import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PromptContexts as Held, renderSections, type PromptSection, type PromptRequest } from '../src/prompt-context.ts'

/** The held prompts, committing the latest compile's request by thread, as a turn does once answered. */
class PromptContexts extends Held {
  last = new Map<string, PromptRequest>()
  override compile<T extends { name: string; description: string; parameters: unknown }>(thread: string, sections: PromptSection[], tools: T[], opts: Parameters<Held['compile']>[3]) {
    const r = super.compile(thread, sections, tools, opts)
    this.last.set(thread, r.request)
    return r
  }
  commit(thread: string, after: string | undefined) {
    this.last.get(thread)?.commit(after)
  }
}

const tool = (name: string, description = name) => ({ name, description, parameters: { type: 'object' } })
const base = (persona = 'I help.', running?: string): PromptSection[] => [
  { key: 'instructions', text: 'You are an agent. '.repeat(40) },
  { key: 'block:persona', group: 'pinned_blocks', text: `<block label="persona">\n${persona}\n</block>` },
  { key: 'unpinned:notes', group: 'unpinned_blocks', text: '- notes (10 chars): scratch' },
  ...(running ? [{ key: 'running', text: `<running>\n${running}\n</running>` }] : []),
]

test('sections render in order, each group inside its tag, an empty group as its tags', () => {
  const text = renderSections([{ key: 'a', text: 'A' }, { key: 'pinned:none', group: 'pinned_blocks', text: '' }, { key: 'unpinned:x', group: 'unpinned_blocks', text: '- x' }, { key: 'b', text: 'B' }])
  assert.equal(text, 'A\n<pinned_blocks>\n</pinned_blocks>\n<unpinned_blocks>\n- x\n</unpinned_blocks>\nB')
})

test('a thread keeps its first system prompt; what changes is told once, after the record it followed', () => {
  const p = new PromptContexts()
  const first = p.compile('t', base(), [tool('a')], { live: ['m1'] })
  assert.equal(first.pending, undefined)
  p.commit('t', 'm1')
  // Nothing changed: the same prompt, nothing after it.
  assert.equal(p.compile('t', base(), [tool('a')], { live: ['m1', 'm2'] }).system, first.system)

  // A block edit and a task starting: the system prompt holds, the update carries only those.
  const second = p.compile('t', base('I help a lot.', '- task x'), [tool('a')], { live: ['m1', 'm2'] })
  assert.equal(second.system, first.system)
  assert.match(second.pending!, /^<context_update>\n/)
  assert.match(second.pending!, /<pinned_blocks>\n<block label="persona">\nI help a lot\.\n<\/block>\n<\/pinned_blocks>/)
  assert.match(second.pending!, /<running>\n- task x\n<\/running>/)
  assert.doesNotMatch(second.pending!, /notes|You are an agent/)
  p.commit('t', 'm2')

  // Later requests repeat it after m2, and add nothing new.
  const third = p.compile('t', base('I help a lot.', '- task x'), [tool('a')], { live: ['m1', 'm2', 'm3'] })
  assert.equal(third.system, first.system)
  assert.equal(third.pending, undefined)
  assert.deepEqual([...third.after.keys()], ['m2'])
  assert.equal(third.after.get('m2')![0].text, second.pending)

  // The task ends: its section is named as removed.
  p.commit('t', 'm3')
  const fourth = p.compile('t', base('I help a lot.'), [tool('a')], { live: ['m1', 'm2', 'm3'] })
  assert.match(fourth.pending!, /Removed: <running>\./)
})

test('append-only tools: baseTools stay frozen, new tools emit mid-transcript toolsAdded, unavailable stay declared', () => {
  const p = new PromptContexts()
  const first = p.compile('t', base(), [tool('a'), tool('b')], { live: [] })
  assert.deepEqual(first.baseTools.map((t) => t.name), ['a', 'b'])
  assert.equal(first.pendingToolsAdded, undefined)
  p.commit('t', undefined)
  const more = p.compile('t', base(), [tool('c'), tool('b'), tool('a')], { live: ['m1'] })
  assert.deepEqual(more.baseTools.map((t) => t.name), ['a', 'b'], 'baseTools stay frozen so leading prefix holds')
  assert.deepEqual(more.pendingToolsAdded?.map((t) => t.name), ['c'])
  assert.deepEqual(more.tools.map((t) => t.name), ['a', 'b', 'c'])
  assert.deepEqual(more.request.toolsAdded, ['c'])
  assert.match(more.pending!, /New tools you can call now: c\./)
  p.commit('t', 'm1')
  const fewer = p.compile('t', base(), [tool('c'), tool('a')], { live: ['m1', 'm2'] })
  assert.deepEqual(fewer.baseTools.map((t) => t.name), ['a', 'b'])
  assert.deepEqual(fewer.tools.map((t) => t.name), ['a', 'b', 'c'])
  assert.equal(fewer.pendingToolsAdded, undefined)
  assert.equal(fewer.after.get('m1')?.[0]?.toolsAdded?.map((t) => t.name).join(','), 'c')
  assert.equal(fewer.after.size, 1, 'the earlier update holds: no new base')
  assert.match(fewer.pending!, /<unavailable_tools>\nNot available now, so calling them fails: b\./)
  p.commit('t', 'm2')
  const back = p.compile('t', base(), [tool('a'), tool('b'), tool('c')], { live: ['m1', 'm2', 'm3'] })
  assert.deepEqual(back.baseTools.map((t) => t.name), ['a', 'b'])
  assert.deepEqual(back.tools.map((t) => t.name), ['a', 'b', 'c'])
  assert.equal(back.pendingToolsAdded, undefined)
  assert.match(back.pending!, /Removed: <unavailable_tools>\./)
})

test('a compile that no request sends keeps nothing', () => {
  const p = new PromptContexts()
  p.compile('t', base(), [tool('a'), tool('b')], { live: [] })
  const first = p.compile('t', base('Other.'), [tool('a')], { live: [] })
  assert.match(first.system, /Other\./)
  assert.equal(first.pending, undefined)
})

test('a run\'s notices are told once', () => {
  const p = new PromptContexts()
  const notices = ['The maintainer replied.']
  p.compile('t', base(), [], { live: [] })
  p.commit('t', undefined)
  const first = p.compile('t', base(), [], { live: ['m1'], notices })
  assert.match(first.pending!, /The maintainer replied\./)
  p.commit('t', 'm1')
  assert.equal(p.compile('t', base(), [], { live: ['m1', 'm2'], notices }).pending, undefined)
})

test('a new base only after a compaction; updates never outgrow into one', () => {
  const p = new PromptContexts()
  p.compile('t', base(), [], { live: ['m1'] })
  p.commit('t', 'm1')
  p.compile('t', base('Edited.'), [], { live: ['m1'] })
  p.commit('t', 'm1')
  // Compacted: the summary changed, so the prompt is rendered as it is now, with no updates.
  const after = p.compile('t', base('Edited.'), [], { live: ['m5'], summary: 's1' })
  assert.match(after.system, /Edited\./)
  assert.equal(after.after.size, 0)
  assert.equal(after.pending, undefined)

  p.commit('t', 'm5')
  // Many big edits: still appended, never a new base.
  let live = ['m5']
  for (let i = 0; i < 60; i++) {
    p.compile('t', base('x'.repeat(200) + i), [], { live, summary: 's1' })
    p.commit('t', live.at(-1))
    live = [...live, `n${i}`]
  }
  const held = p.compile('t', base('x'.repeat(200) + 59), [], { live, summary: 's1' })
  assert.equal(held.system, after.system)
  assert.equal([...held.after.values()].flat().length, 60)
})

test('a request kept for later restores as it was: same prompt, same updates in place, nothing new to tell', () => {
  const p = new PromptContexts()
  const first = p.compile('t', base(), [tool('a')], { live: ['m1'] })
  assert.equal(first.request.base, true)
  p.commit('t', 'm1')
  const second = p.compile('t', base('Edited.'), [tool('a'), tool('b')], { live: ['m1', 'm2'] })
  assert.equal(second.request.base, false)
  p.commit('t', 'm2')
  const before = p.compile('t', base('Edited.'), [tool('a'), tool('b')], { live: ['m1', 'm2', 'm3'] })

  // What the reply records kept: the base, the update before the reply that told it, baseTools + mid-transcript toolsAdded and hashes.
  const q = new PromptContexts()
  q.restore('t', { base: first.system, baseTools: [tool('a')], tools: [tool('a'), tool('b')], updates: [{ after: 'm2', text: second.pending!, toolsAdded: [tool('b')] }], sections: second.request.sections })
  const after = q.compile('t', base('Edited.'), [tool('a'), tool('b')], { live: ['m1', 'm2', 'm3'] })
  assert.equal(after.system, before.system)
  assert.deepEqual(after.baseTools.map((t) => t.name), ['a'])
  assert.deepEqual([...after.after], [...before.after])
  assert.deepEqual(after.tools.map((t) => t.name), before.tools.map((t) => t.name))
  assert.equal(after.pending, undefined)

  // Legacy records without baseTools/toolsAdded restore cleanly into baseTools.
  const legacy = new PromptContexts()
  legacy.restore('t', { base: first.system, tools: [tool('a'), tool('b')], updates: [{ after: 'm2', text: second.pending! }], sections: second.request.sections })
  const afterLegacy = legacy.compile('t', base('Edited.'), [tool('a'), tool('b')], { live: ['m1', 'm2', 'm3'] })
  assert.deepEqual(afterLegacy.baseTools.map((t) => t.name), ['a', 'b'])
  assert.equal(afterLegacy.pending, undefined)
})

test('a compile whose thread moved on meanwhile keeps nothing when committed', () => {
  const p = new Held()
  const a = p.compile('t', base(), [], { live: [] })
  a.request.commit(undefined)
  const stale = p.compile('t', base('One.'), [], { live: ['m1'] })
  const fresh = p.compile('t', base('Two.'), [], { live: ['m1'] })
  fresh.request.commit('m1')
  stale.request.commit('m1')
  const now = p.compile('t', base('Two.'), [], { live: ['m1', 'm2'] })
  assert.equal(now.pending, undefined)
  assert.equal(now.after.get('m1')!.length, 1)
  assert.match(now.after.get('m1')![0].text!, /Two\./)
})
