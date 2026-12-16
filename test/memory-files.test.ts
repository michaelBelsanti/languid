// Memory as files (src/files.ts): paths, frontmatter and listings without a stack, then with the dev stack the
// store's side: blocks moving to files once and keeping the block records, the memory tool's commands,
// revisions and undo, the block tools as aliases, and the prompt's <pinned_files> and <files>.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxProvider, validateToolArguments, type Tool } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'
import { fileTree, labelOf, listing, normalizePath, numbered, parseDocument, pathOfLabel, renderDocument, shown, viewLines } from '../src/files.ts'
import { FileIndex, ftsQuery, PassageIndexer, passageDoc } from '../src/file-index.ts'
import { decide, DEFAULT_POLICY } from '../src/policy.ts'
import { waitFor } from './wait.ts'
import { TOOL_SPECS } from '../src/tools.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

// "limit: unknown field" was reported twice: the schema the model sees is the one its call is checked against.
test('the memory tool takes limit on create, str_replace and insert', () => {
  const tool = { name: 'memory', description: '', parameters: TOOL_SPECS.find((s) => s.name === 'memory')!.parameters } as unknown as Tool
  const check = (args: Record<string, unknown>) => validateToolArguments(tool, { type: 'toolCall', id: 'c1', name: 'memory', arguments: { call_intention: 'Saving notes', ...args } })
  for (const args of [
    { command: 'create', path: 'ai.languid.file/ref.md', file_text: 'x', limit: 20_000 },
    { command: 'str_replace', path: 'ref.md', old_str: 'x', new_str: 'y', limit: 8000 },
    { command: 'insert', path: 'ref.md', insert_line: 0, insert_text: 'z', limit: 8000 },
  ]) assert.equal(check(args).limit, args.limit, args.command)
  assert.throws(() => check({ command: 'create', path: 'ref.md', file_text: 'x', size: 9 }), /size: unknown field/)
})

test('paths: the ai.languid.file root, bare paths, and nothing outside', () => {
  assert.equal(normalizePath('ai.languid.file/notes.md'), 'notes.md')
  assert.equal(normalizePath('/ai.languid.file/people/alice.bsky.social.md'), 'people/alice.bsky.social.md')
  assert.equal(normalizePath('notes.md'), 'notes.md')
  assert.equal(normalizePath('ai.languid.file/', { folder: true }), '')
  assert.equal(normalizePath('people/did:plc:abc.md'), 'people/did:plc:abc.md')
  assert.throws(() => normalizePath('/memories/notes.md'), /under ai\.languid\.file\//)
  assert.throws(() => normalizePath('ai.languid.memory.block/notes'), /under ai\.languid\.file\//)
  assert.throws(() => normalizePath('a/../b.md'), /\.\./)
  assert.throws(() => normalizePath('a//b.md'), /empty/)
  assert.throws(() => normalizePath('ai.languid.file/'), /name a file/)
  assert.equal(shown('notes.md'), 'ai.languid.file/notes.md')
  assert.equal(labelOf('people/alice.bsky.social.md'), 'people/alice.bsky.social')
  assert.equal(pathOfLabel('people/alice.bsky.social'), 'people/alice.bsky.social.md')
  assert.equal(pathOfLabel('notes'), 'notes.md')
})

test('frontmatter: rendered from the fields, parsed back the same, keys of their own as props', () => {
  const f = { description: 'Who: people I talk to', pinned: true, props: { handle: 'alice.bsky.social', seen: 3, active: false, tags: ['a', 'b c'], note: 'true' }, text: 'Body\n---\nmore' }
  const doc = renderDocument(f)
  assert.match(doc, /^---\ndescription: "Who: people I talk to"\npinned: true\nhandle: alice\.bsky\.social\nseen: 3\nactive: false\ntags: \[a, b c\]\nnote: "true"\n---\nBody/)
  const back = parseDocument(doc)
  assert.equal(back.body, f.text)
  assert.equal(back.front?.description, f.description)
  assert.equal(back.front?.pinned, true)
  assert.deepEqual(back.front?.props, f.props)
  // No frontmatter: all body. A comment after a plain value is dropped.
  assert.deepEqual(parseDocument('just text'), { body: 'just text' })
  assert.equal(parseDocument('---\nsubject: did:plc:abc  # alice\n---\n').front?.subject, 'did:plc:abc')
  assert.throws(() => parseDocument('---\nscore: 1.5\n---\n'), /whole numbers/)
  assert.throws(() => parseDocument('---\npinned: maybe\n---\n'), /true or false/)
  assert.throws(() => parseDocument('---\nnot a pair\n---\n'), /key: value/)
})

test('listings and the <files> tree: sizes, descriptions, and big folders as one line with their keys', () => {
  const people = Array.from({ length: 25 }, (_, i) => ({ path: `people/p${i}.md`, chars: 10, props: { handle: `p${i}`, last_seen: '2026-12-10' } }))
  const files = [{ path: 'notes.md', chars: 1200, description: 'Notes' }, { path: 'projects/launch.md', chars: 30 }, ...people]
  const tree = fileTree(files)
  assert.deepEqual(tree.map((t) => t.text), [
    'ai.languid.file/notes.md (1200 chars): Notes',
    'ai.languid.file/people/ (25 files; frontmatter: handle, last_seen)',
    'ai.languid.file/projects/launch.md (30 chars)',
  ])
  assert.deepEqual(tree.map((t) => t.key), ['files:notes.md', 'files:people/', 'files:projects/launch.md'])
  const view = listing('', files)
  assert.match(view, /^Here're the files and folders up to 2 levels deep in ai\.languid\.file\/:/)
  assert.match(view, /ai\.languid\.file\/people\/ \(25 files\)\n\t {2}\.\.\. view ai\.languid\.file\/people to list them/)
  assert.match(view, /1\.2K\tai\.languid\.file\/notes\.md: Notes/)
})

test('the index: search ranks and snippets, frontmatter queries, passages read a page at a time', async () => {
  const ix = new FileIndex(':memory:')
  const at = '2026-12-01T00:00:00.000Z'
  const file = (path: string, text: string, props?: Record<string, string | number | boolean | string[]>) => ({ cid: `c-${path}-${text.length}`, rkey: path, value: { path, text, mimeType: 'text/markdown', ...(props ? { props } : {}), createdAt: at, updatedAt: at } })
  ix.syncFiles('s1', [file('notes.md', 'The heron nests by the river.'), file('people/ann.md', 'Ann likes herons too.', { handle: 'ann.test', seen: 20261201, tags: ['bird', 'friend'] }), file('people/bob.md', 'Bob.', { handle: 'bob.test', seen: 20251101, tags: ['work'] })])
  ix.syncFiles('s2', [file('notes.md', 'heron elsewhere')])
  assert.deepEqual(ix.search('s1', 'heron').map((h) => h.path).sort(), ['notes.md', 'people/ann.md'])
  assert.match(ix.search('s1', 'river')[0].snippet, /«river»/)
  assert.deepEqual(ix.search('s1', 'heron', { prefix: 'people' }).map((h) => h.path), ['people/ann.md'])
  assert.deepEqual(ix.search('s1', '"; DROP TABLE docs; --'), [])
  assert.equal(ftsQuery('a-b "c"'), '"a"* "b"* "c"*')
  assert.deepEqual(ix.query('s1', 'people', { where: { tags: 'bird' } }).rows.map((r) => r.path), ['people/ann.md'])
  assert.deepEqual(ix.query('s1', 'people', { where: { seen: { gte: 20260101 } } }).rows.map((r) => r.path), ['people/ann.md'])
  assert.deepEqual(ix.query('s1', 'people', { sort: 'seen', desc: true }).rows.map((r) => r.path), ['people/ann.md', 'people/bob.md'])
  assert.deepEqual(ix.query('s1', 'people', { where: { handle: { contains: 'bob' } } }).rows[0].props, { handle: 'bob.test', seen: 20251101, tags: 'work' })
  const page = ix.query('s1', '', { limit: 2 })
  assert.equal(page.more, true)
  // A file that changed or went is changed or dropped; another space's rows stay.
  ix.syncFiles('s1', [file('notes.md', 'Now about otters.')])
  assert.deepEqual(ix.search('s1', 'heron'), [])
  assert.equal(ix.search('s2', 'heron').length, 1)
  // Passages: three pages, a pause between them, the archive by month.
  const pages: Record<string, { records: { rkey: string; cid: string; value: unknown }[]; cursor?: string }> = {
    '': { records: [{ rkey: '3k1', cid: 'p1', value: { text: 'The kestrel hovered.', tags: ['bird'], createdAt: '2025-03-02T00:00:00Z' } }], cursor: 'a' },
    a: { records: [{ rkey: '3k2', cid: 'p2', value: { text: 'Otters at dusk.', createdAt: '2025-04-01T00:00:00Z' } }], cursor: 'b' },
    b: { records: [], cursor: undefined },
  }
  const indexer = new PassageIndexer(ix, { pauseMs: 0 })
  indexer.request('s1', async (cursor) => pages[cursor ?? ''])
  await waitFor(() => !(indexer.pending('s1')), { label: "!(indexer.pending('s1'))", timeoutMs: 30_000 })
  assert.deepEqual(ix.passageState('s1'), { count: 2, done: true })
  assert.deepEqual(ix.archiveMonths('s1'), [{ month: '2025-03', count: 1 }, { month: '2025-04', count: 1 }])
  assert.deepEqual(ix.search('s1', 'kestrel').map((h) => [h.path, h.kind]), [['archive/2025-03/3k1.md', 'passage']])
  assert.deepEqual(ix.query('s1', 'archive', { where: { tags: 'bird' } }).rows.map((r) => r.path), ['archive/2025-03/3k1.md'])
  assert.equal(passageDoc({ rkey: 'x', cid: 'c', value: { text: 't' } }).path, 'archive/undated/x.md')
  // Done is remembered: asking again reads nothing.
  indexer.request('s1', async () => {
    throw new Error('should not read')
  })
  assert.equal(indexer.pending('s1'), false)
  ix.resetPassages('s1')
  assert.equal(ix.passageState('s1'), undefined)
})

test('view_range never refuses: extra items, one item, ends past the file, strings', () => {
  assert.deepEqual(viewLines(undefined, 8), { from: 1, to: 8 })
  assert.deepEqual(viewLines([2, 5], 8), { from: 2, to: 5 })
  assert.deepEqual(viewLines([1, 10], 8), { from: 1, to: 8 })
  assert.deepEqual(viewLines([3, -1], 8), { from: 3, to: 8 })
  assert.deepEqual(viewLines([3], 8), { from: 3, to: 8 })
  assert.deepEqual(viewLines([1, 4, 9, 9, 9], 8), { from: 1, to: 4 })
  assert.deepEqual(viewLines([20, 30], 8), { from: 8, to: 8 })
  assert.deepEqual(viewLines([5, 2], 8), { from: 5, to: 8 })
  assert.deepEqual(viewLines(['2', '3'], 8), { from: 2, to: 3 })
  assert.deepEqual(viewLines('2-4', 8), { from: 2, to: 4 })
  assert.deepEqual(viewLines(4, 8), { from: 4, to: 8 })
  assert.deepEqual(viewLines(['x'], 8), { from: 1, to: 8 })
  assert.match(numbered('ai.languid.file/a.md', 'a\nb\nc', [2, 99]), /\(lines 2-3 of 3\):\n {5}2\tb\n {5}3\tc$/)
})

test('old block rules decide memory file calls too', () => {
  const asks = { rules: [{ method: 'ai.languid.memory.*', effect: 'approve' as const }] }
  assert.equal(decide(asks, { method: 'ai.languid.file.write', repo: 'self', collection: 'ai.languid.file', write: true }).effect, 'approve')
  assert.equal(decide({ rules: [{ method: 'ai.languid.memory.searchRecords', effect: 'allow' as const }] }, { method: 'ai.languid.file.write', repo: 'self', collection: 'ai.languid.file', write: true }).effect, 'deny')
  assert.equal(decide(DEFAULT_POLICY, { method: 'ai.languid.file.search', repo: 'self', collection: 'ai.languid.file', write: false }).effect, 'allow')
})

test('blocks become files once, the memory tool works on them, and every change can be undone', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { NSID } = await import('../src/records.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const entry = await createAgent(state, `f${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const session = await agentSession(state, entry)
  const models = createModels()
  models.setProvider(faux.provider)
  const open = async () => {
    const h = new Harness(state, entry, session, models)
    await h.load()
    return h
  }
  const repo = new SpaceRepo(session, entry.space)

  // A new agent starts with files, not blocks.
  const fresh = await open()
  for (const p of ['persona.md', 'owner.md', 'notes.md']) assert.ok(fresh.files.has(p), p)
  assert.equal((await repo.list(NSID.block)).length, 0)

  // An agent from before files: its blocks, one of them about someone else.
  const stranger = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa'
  const at = '2026-12-01T00:00:00.000Z'
  await repo.put(NSID.block, 'projects', { label: 'projects', description: 'Ongoing work', value: 'Launch on Friday.', limit: 8000, readOnly: false, pinned: true, updatedAt: at })
  await repo.put(NSID.block, 'friend', { label: 'friend', description: 'A friend', value: 'Likes tea.', limit: 5000, readOnly: false, pinned: false, subject: stranger, updatedAt: at })
  // A Letta import into a new agent: its persona block takes the starting persona.md's place.
  await repo.put(NSID.block, 'persona', { label: 'persona', description: 'Imported', value: 'Imported persona.', limit: 5000, readOnly: false, pinned: true, imported: { source: 'letta', agent: 'agent-1' }, updatedAt: at })
  const h = await open()
  assert.equal(h.files.get('persona.md')!.value.text, 'Imported persona.')
  assert.equal([...h.files.keys()].filter((p) => p.startsWith('persona')).length, 1)
  const projects = h.files.get('projects.md')!.value
  assert.equal(projects.text, 'Launch on Friday.')
  assert.equal(projects.pinned, true)
  assert.equal(projects.limit, 8000)
  assert.equal(projects.block, 'projects')
  assert.equal(h.files.get(`people/${stranger}.md`)?.value.subject, stranger)
  // The block records stay, and opening again moves nothing twice.
  assert.equal((await repo.list(NSID.block)).length, 3)
  const again = await open()
  assert.equal((await repo.list(NSID.file)).length, again.files.size)
  assert.equal([...again.files.values()].filter((r) => r.value.block === 'projects').length, 1)

  // The prompt: pinned files in full, the rest by path.
  const prompt = again.renderSystemPrompt()
  assert.match(prompt, /<pinned_files>\n[\s\S]*<file path="ai\.languid\.file\/projects\.md" description="Ongoing work" chars="17\/8000">\nLaunch on Friday\.\n<\/file>/)
  assert.match(prompt, /<files>\n[\s\S]*ai\.languid\.file\/notes\.md \(0 chars\)/)
  assert.match(prompt, new RegExp(`ai\\.languid\\.file/people/${stranger.replace(/[.:]/g, '\\$&')}\\.md \\(10 chars, about ${stranger.replace(/[.:]/g, '\\$&')} \\(other\\)\\): A friend`))
  assert.doesNotMatch(prompt, /<pinned_blocks>|<block label=/)
  // Pinned files bigger than their share of the model's window are listed, not shown in full (Void, 2026-12-10).
  const room = again as unknown as { pinnedRoom: (thread?: string) => number }
  const own = room.pinnedRoom
  room.pinnedRoom = () => 5
  const tight = again.renderSystemPrompt()
  room.pinnedRoom = own
  assert.doesNotMatch(tight, /<file path="ai\.languid\.file\/projects\.md"/)
  assert.match(tight, /ai\.languid\.file\/projects\.md \(17 chars\): Ongoing work/)
  assert.match(tight, /Pinned, but too big to show in full with your model's context window: [^\n]*ai\.languid\.file\/projects\.md/)
  assert.ok(Number.isFinite(own.call(again)), "a known model's window bounds pinned files")

  // The memory tool.
  const mem = (args: Record<string, unknown>) => again.exclusive(() => again.memoryTool(args))
  assert.match(await mem({ command: 'view' }), /ai\.languid\.file\/projects\.md \(pinned\): Ongoing work/)
  assert.match(await mem({ command: 'view', path: 'ai.languid.file/projects.md' }), /^Here's the content of ai\.languid\.file\/projects\.md with line numbers:\n {5}1\t---\n {5}2\tdescription: Ongoing work\n {5}3\tpinned: true\n {5}4\t---\n {5}5\tLaunch on Friday\./)
  assert.match(await mem({ command: 'create', path: 'ai.languid.file/people/bob.md', file_text: '---\ndescription: Bob\nhandle: bob.test\ntags: [work]\n---\nMet at the conference.' }), /File created successfully at: ai\.languid\.file\/people\/bob\.md/)
  const bob = again.files.get('people/bob.md')!.value
  assert.deepEqual(bob.props, { handle: 'bob.test', tags: ['work'] })
  assert.ok(!bob.pinned)
  // Pinning is editing the frontmatter.
  assert.match(await mem({ command: 'str_replace', path: 'people/bob.md', old_str: 'pinned: false', new_str: 'pinned: true' }), /Pinned: shown in full every turn/)
  assert.equal(again.files.get('people/bob.md')!.value.pinned, true)
  assert.match(await mem({ command: 'insert', path: 'people/bob.md', insert_line: 7, insert_text: 'Prefers email.' }), /has been edited/)
  assert.equal(again.files.get('people/bob.md')!.value.text, 'Met at the conference.\nPrefers email.')
  await assert.rejects(mem({ command: 'insert', path: 'people/bob.md', insert_line: 0, insert_text: 'x' }), /above the frontmatter/)
  await assert.rejects(mem({ command: 'str_replace', path: 'people/bob.md', old_str: 'nowhere', new_str: 'x' }), /did not appear verbatim/)
  await assert.rejects(mem({ command: 'str_replace', path: 'people/bob.md', old_str: 'e', new_str: 'x' }), /Multiple occurrences/)
  await assert.rejects(mem({ command: 'create', path: '/memories/x.md', file_text: '' }), /under ai\.languid\.file\//)
  await assert.rejects(mem({ command: 'create', path: 'people', file_text: '' }), /is a folder/)
  await assert.rejects(mem({ command: 'create', path: 'projects.md/x.md', file_text: '' }), /is a file/)
  await assert.rejects(mem({ command: 'create', path: 'big.md', file_text: 'x'.repeat(5001) }), /limit is 5000/)
  // An import may raise a limit (ai.languid.file.write's limit, src/letta-memfs.ts), never lower one.
  assert.equal((await again.writeFile('big.md', 'x'.repeat(7000), {}, { limit: 7000 })).rec.value.limit, 7000)
  assert.equal((await again.writeFile('big.md', 'y'.repeat(6000), {}, { limit: 6000 })).rec.value.limit, 7000)
  await again.deleteFiles('big.md')
  // The agent sets a file's own limit (ekana, 2026-12-14): up to 100000 unpinned, 20000 pinned, never below its text.
  await assert.rejects(mem({ command: 'create', path: 'ref.md', file_text: 'x'.repeat(5001) }), /pass a higher limit \(up to 100000\)/)
  assert.match(await mem({ command: 'create', path: 'ref.md', file_text: 'x'.repeat(30_000), limit: 40_000 }), /30000\/40000 characters/)
  assert.match(await mem({ command: 'insert', path: 'ref.md', insert_line: 4, insert_text: 'end', limit: 100_000 }), /30004\/100000 characters/)
  await assert.rejects(mem({ command: 'insert', path: 'ref.md', insert_line: 3, insert_text: 'z', limit: 100 }), /would be 30006 characters; its limit is 100\b/)
  await assert.rejects(mem({ command: 'create', path: 'ref.md', file_text: 'x', limit: 100_001 }), /from 1 to 100000/)
  await assert.rejects(mem({ command: 'view', path: 'ref.md', limit: 9000 }), /limit goes with create, str_replace or insert/)
  // Pinning: a file over 20000 can't be; a pinned file's limit stops at 20000, and pinning lowers a higher one.
  await assert.rejects(mem({ command: 'create', path: 'ref.md', file_text: `---\npinned: true\n---\n${'x'.repeat(20_001)}` }), /a pinned file holds at most 20000/)
  assert.match(await mem({ command: 'create', path: 'ref.md', file_text: `---\npinned: true\n---\n${'x'.repeat(12_000)}` }), /12000\/20000 characters\)\. Pinned/)
  await assert.rejects(mem({ command: 'insert', path: 'ref.md', insert_line: 3, insert_text: 'z', limit: 25_000 }), /is pinned, so its limit can be at most 20000/)
  assert.match(await mem({ command: 'insert', path: 'ref.md', insert_line: 3, insert_text: 'z', limit: 15_000 }), /12002\/15000 characters/)
  assert.match(await mem({ command: 'str_replace', path: 'ref.md', old_str: 'pinned: true', new_str: 'pinned: false', limit: 60_000 }), /12002\/60000 characters\)\. Unpinned/)
  await again.deleteFiles('ref.md')
  // A file pinned before (an import) keeps its size and limit.
  await again.writeFile('core.md', `---\npinned: true\n---\n${'x'.repeat(25_000)}`, {}, { limit: 25_000 })
  assert.match(await mem({ command: 'str_replace', path: 'core.md', old_str: '---\nxx', new_str: '---\nyy' }), /25000\/25000 characters/)
  await again.deleteFiles('core.md')
  assert.match(await mem({ command: 'rename', old_path: 'people', new_path: 'contacts' }), /Successfully renamed ai\.languid\.file\/people to ai\.languid\.file\/contacts \(2 files\)/)
  assert.ok(again.files.has('contacts/bob.md') && !again.files.has('people/bob.md'))

  // Revisions: each change keeps the text before it, and restoring one is itself undoable.
  const revs = await again.listRevisions('contacts/bob.md')
  assert.equal(revs.length, 2, 'the pin and the insert, newest first')
  assert.equal(revs[0].chars, 'Met at the conference.'.length)
  await again.exclusive(() => again.restoreRevision(revs[0].rkey))
  assert.equal(again.files.get('contacts/bob.md')!.value.text, 'Met at the conference.')
  assert.equal((await again.listRevisions('contacts/bob.md')).length, 3)
  assert.match(await mem({ command: 'delete', path: 'contacts/bob.md' }), /Successfully deleted/)
  assert.equal(again.files.has('contacts/bob.md'), false)
  const gone = await again.listRevisions('contacts/bob.md')
  assert.equal(gone[0].deleted, true)
  await again.exclusive(() => again.restoreRevision(gone[0].rkey))
  assert.equal(again.files.get('contacts/bob.md')!.value.text, 'Met at the conference.')

  // The block tools still work, on the files.
  const run = (tool: string, args: Record<string, unknown>) => again.exclusive(() => (again as unknown as { runHarnessTool(t: string, a: unknown): Promise<string> }).runHarnessTool(tool, args))
  await run('block_append', { label: 'notes', text: 'From the old tool.' })
  assert.equal(again.files.get('notes.md')!.value.text, 'From the old tool.')
  await run('block_create', { label: 'ideas', description: 'Ideas', value: 'One.', pinned: false })
  assert.equal(again.files.get('ideas.md')!.value.text, 'One.')
  assert.match(await run('block_read', { label: 'contacts/bob' }), /Met at the conference/)
  assert.equal(again.blocks.get('projects')!.value.value, 'Launch on Friday.')

  // What was written is what a fresh open reads.
  const reread = await open()
  assert.equal(reread.files.get('contacts/bob.md')!.value.text, 'Met at the conference.')
  assert.equal(reread.files.get('ideas.md')!.value.description, 'Ideas')

  // Search and query through the store; the archive over passages, read only.
  assert.match(reread.memorySearchTool({ query: 'conference' }), /ai\.languid\.file\/contacts\/bob\.md/)
  await reread.exclusive(() => reread.memoryTool({ command: 'create', path: 'people/cy.md', file_text: '---\nrank: 7\n---\nCy.' }))
  assert.match(reread.memoryQueryTool({ path: 'people', where: { rank: { gt: 5 } } }), /people\/cy\.md \| rank: 7/)
  assert.match(reread.memorySearchTool({ query: 'Cy' }), /people\/cy\.md/, 'a write after the first search is in the index')
  await repo.put(NSID.passage, '3jzzzzzzzzz22', { text: 'An old note about kestrels.', tags: ['bird'], createdAt: '2025-03-02T10:00:00.000Z' })
  reread.reindexPassages()
  await waitFor(() => !(reread.passagesPending()), { label: '!(reread.passagesPending())', timeoutMs: 30_000 })
  assert.match(reread.memorySearchTool({ query: 'kestrels' }), /ai\.languid\.file\/archive\/2025-03\/3jzzzzzzzzz22\.md \(archive, read only\)/)
  const mem2 = (args: Record<string, unknown>) => reread.exclusive(() => reread.memoryTool(args))
  assert.match(await mem2({ command: 'view', path: 'archive' }), /ai\.languid\.file\/archive\/2025-03\/ \(1 passage\)/)
  assert.match(await mem2({ command: 'view', path: 'archive/2025-03/3jzzzzzzzzz22.md' }), /tags: \["bird"\][\s\S]*An old note about kestrels\.[\s\S]*read only/)
  await assert.rejects(mem2({ command: 'create', path: 'archive/x.md', file_text: 'x' }), /read only/)
  assert.match(reread.renderSystemPrompt(), /ai\.languid\.file\/archive\/ \(1 passages, read only\)/)
  assert.deepEqual(reread.grepMemory('conf.rence').map((m) => m.path), ['contacts/bob.md'])

  // A space that refuses files (an owner's sign-in from before them): the blocks stand in, and changes go to them.
  const old = await createAgent(state, `g${sfx}`, { model: { provider: model.provider, model: model.id } })
  const oldSession = await agentSession(state, old)
  const oldRepo = new SpaceRepo(oldSession, old.space)
  for (const r of await oldRepo.list(NSID.file)) await oldRepo.delete(NSID.file, r.rkey)
  await oldRepo.put(NSID.block, 'notes', { label: 'notes', description: 'Notes', value: 'Old note.', limit: 5000, readOnly: false, pinned: false, updatedAt: at })
  await oldRepo.put(NSID.block, 'pal', { label: 'pal', description: 'A pal', value: 'Hi.', limit: 5000, readOnly: false, pinned: false, subject: stranger, updatedAt: at })
  const refuse = (w: { collection: string }[]) => {
    if (w.some((x) => x.collection === NSID.file || x.collection === NSID.fileRevision)) throw new Error('403 ScopeMissingError')
  }
  const proto = SpaceRepo.prototype as unknown as { applyWritesChunked: Function; put: Function }
  const [chunked, put] = [proto.applyWritesChunked, proto.put]
  proto.applyWritesChunked = function (w: { collection: string }[], ...rest: unknown[]) {
    refuse(w)
    return chunked.call(this, w, ...rest)
  }
  proto.put = function (collection: string, ...rest: unknown[]) {
    refuse([{ collection }])
    return put.call(this, collection, ...rest)
  }
  try {
    const g = new Harness(state, old, oldSession, models)
    await g.load()
    assert.equal(g.filesRefused, true)
    assert.equal(g.files.get('notes.md')!.value.text, 'Old note.')
    const gm = (args: Record<string, unknown>) => g.exclusive(() => g.memoryTool(args))
    await gm({ command: 'str_replace', path: 'notes.md', old_str: 'Old note.', new_str: 'New note.' })
    assert.equal((await oldRepo.get(NSID.block, 'notes'))!.value.value, 'New note.')
    await gm({ command: 'str_replace', path: `people/${stranger}.md`, old_str: 'Hi.', new_str: 'Hello.' })
    assert.equal((await oldRepo.get(NSID.block, 'pal'))!.value.value, 'Hello.')
    await gm({ command: 'create', path: 'ideas.md', file_text: 'One.' })
    assert.equal((await oldRepo.get(NSID.block, 'ideas'))!.value.value, 'One.')
    await assert.rejects(gm({ command: 'create', path: 'projects/a.md', file_text: 'x' }), /sign in to Languid again/)
  } finally {
    proto.applyWritesChunked = chunked
    proto.put = put
  }
  // Once files are allowed, the next open moves the blocks, changes included.
  const moved = new Harness(state, old, oldSession, models)
  await moved.load()
  assert.equal(moved.filesRefused, false)
  assert.equal(moved.files.get('notes.md')!.value.text, 'New note.')
  assert.equal(moved.files.get('ideas.md')!.value.text, 'One.')
  assert.equal(moved.files.get(`people/${stranger}.md`)!.value.text, 'Hello.')
})
