import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PromptContexts, renderSections, type PromptSection } from '../src/prompt-context.ts'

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
  assert.equal(third.after.get('m2')![0], second.pending)

  // The task ends: its section is named as removed.
  p.commit('t', 'm3')
  const fourth = p.compile('t', base('I help a lot.'), [tool('a')], { live: ['m1', 'm2', 'm3'] })
  assert.match(fourth.pending!, /Removed: <running>\./)
})

test('the tool list only grows, new tools at the end; a tool that goes away renders a new base', () => {
  const p = new PromptContexts()
  p.compile('t', base(), [tool('a'), tool('b')], { live: [] })
  p.commit('t', undefined)
  const more = p.compile('t', base(), [tool('c'), tool('b'), tool('a')], { live: ['m1'] })
  assert.deepEqual(more.tools.map((t) => t.name), ['a', 'b', 'c'])
  assert.match(more.pending!, /New tools you can call now: c\./)
  p.commit('t', 'm1')
  const again = p.compile('t', base(), [tool('c'), tool('a'), tool('b')], { live: ['m1'] })
  assert.deepEqual(again.tools.map((t) => t.name), ['a', 'b', 'c'])
  assert.equal(again.pending, undefined)
  const fewer = p.compile('t', base(), [tool('c'), tool('a')], { live: ['m1'] })
  assert.deepEqual(fewer.tools.map((t) => t.name), ['c', 'a'])
  assert.equal(fewer.after.size, 0)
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

test('a new base after a compaction, when an update\'s record is gone, or when updates outgrow the base', () => {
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

  // Many big edits: past half the base, the next compile starts over.
  let live = ['m5']
  for (let i = 0; i < 6; i++) {
    p.compile('t', base('x'.repeat(200) + i), [], { live, summary: 's1' })
    p.commit('t', live.at(-1))
    live = [...live, `n${i}`]
  }
  const rebased = p.compile('t', base('x'.repeat(200) + 5), [], { live, summary: 's1' })
  assert.doesNotMatch(rebased.system, /Edited\./)
  assert.ok(rebased.after.size <= 1)
})
