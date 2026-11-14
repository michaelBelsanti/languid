// The xrpc tool against the local dev stack (./dev/stack up): scripts reading the agent's space and
// other repos, editing blocks, the policy hiding and refusing methods, and the old prompt migrating.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('xrpc scripts read records and edit blocks under the agent policy', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { runScript } = await import('../src/codemode.ts')
  const { NSID } = await import('../src/records.ts')
  const { BLOCK_READ_HINT, BLOCKS_INTRO, PROMPT_MIGRATIONS } = await import('../src/tools.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const entry = await createAgent(state, `x${sfx}`, { model: { provider: model.provider, model: model.id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const session = await agentSession(state, entry)
  const models = createModels()
  models.setProvider(faux.provider)

  // A model turn that runs a script: it reads a block, appends to another, and is recorded.
  faux.setResponses([
    fauxAssistantMessage(
      [
        fauxToolCall('xrpc', { call_intention: 'Test the tool',
          code: `
            const persona = await tools.com_atproto_repo_getRecord({ collection: 'ai.languid.memory.block', rkey: 'persona' })
            const r = await tools['ai.languid.memory.appendBlock']({ label: 'notes', text: 'zebra crossing' })
            return { persona: persona.value.value.slice(0, 4), chars: r.chars }`,
        }),
      ],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage([fauxText('Done.')]),
  ])
  const h = new Harness(state, entry, session, models)
  await h.load()
  const thread = await h.newThread('xrpc')
  await h.prompt(thread.rkey, 'look yourself up')

  // Search leaves out the turn it runs in: this prompt and this script say "zebra", and so did the last turn.
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('xrpc', { call_intention: 'Test the tool', code: `return await tools.ai_languid_memory_searchRecords({ text: 'zebra' })` })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxText('Found them.')]),
  ])
  const thread2 = await h.newThread('search')
  await h.prompt(thread2.rkey, 'where did I mention a zebra?')
  const searched = h.results.findLast((r) => r.value.thread === thread2.rkey)!
  assert.equal(searched.value.isError, false, searched.value.output)
  const hits = JSON.parse(searched.value.output).records.map((r: any) => `${r.collection}/${r.rkey}`)
  const thisTurn = h.turnRecords(h.calls.findLast((c) => c.value.thread === thread2.rkey)!.value.callId)
  assert.ok(thisTurn.size >= 3, 'the user message, the assistant message and its tool call')
  assert.deepEqual(hits.filter((k: string) => thisTurn.has(k)), [])
  assert.ok(hits.includes(`${NSID.block}/notes`))
  assert.ok(hits.some((k: string) => k.startsWith(`${NSID.toolCall}/`)), "the last turn's script")

  const fresh = new Harness(state, entry, session, models)
  await fresh.load()
  assert.equal(fresh.blocks.get('notes')!.value.value.endsWith('zebra crossing'), true)
  const result = fresh.results.find((r) => r.value.tool === 'xrpc')!
  assert.equal(result.value.isError, false, result.value.output)
  assert.match(result.value.output, /"persona":"I am"/)
  assert.deepEqual(result.value.nestedCalls!.map((c) => [c.method, c.status]), [
    ['com.atproto.repo.getRecord', 'ok'],
    ['ai.languid.memory.appendBlock', 'ok'],
  ])
  assert.ok(result.value.nestedCalls!.every((c) => Number.isInteger(c.durationMs)))
  const prompt = fresh.renderSystemPrompt()
  assert.match(prompt, /<xrpc>[\s\S]*com\.atproto\.repo\.getRecord[\s\S]*ai\.languid\.memory\.block: your blocks/)
  assert.doesNotMatch(prompt, /block_load/)

  const run = async (code: string) => {
    const r = await runScript(fresh, code)
    return { ...r, value: r.isError ? undefined : (() => { try { return JSON.parse(r.text) } catch { return r.text } })() }
  }

  // Own space: describe, page through a collection, search across collections.
  const desc = await run(`return await tools.com_atproto_repo_describeRepo({})`)
  assert.equal(desc.value.did, entry.agent.did)
  assert.ok(desc.value.collections.includes(NSID.block) && desc.value.collections.includes(NSID.message))
  const p1 = await run(`return await tools.com_atproto_repo_listRecords({ collection: '${NSID.block}', limit: 2, reverse: true })`)
  assert.deepEqual(p1.value.records.map((r: any) => r.value.label), ['notes', 'owner'])
  const p2 = await run(`return await tools.com_atproto_repo_listRecords({ collection: '${NSID.block}', limit: 2, reverse: true, cursor: '${p1.value.cursor}' })`)
  assert.deepEqual(p2.value.records.map((r: any) => r.value.label), ['persona'])
  assert.equal(p2.value.cursor, undefined)
  const hit = await run(`return await tools.ai_languid_memory_searchRecords({ text: 'ZEBRA' })`)
  assert.ok(hit.value.records.some((r: any) => r.collection === NSID.block && r.rkey === 'notes'))
  assert.ok(hit.value.records.some((r: any) => r.collection === NSID.toolCall), 'the script itself mentions zebra')
  const inThread = await run(`return await tools.ai_languid_memory_searchRecords({ collection: '${NSID.message}', where: { thread: '${thread.rkey}', role: 'user' } })`)
  assert.equal(inThread.value.records.length, 1)
  const missing = await run(`return await tools.com_atproto_repo_getRecord({ collection: '${NSID.block}', rkey: 'nope' })`)
  assert.equal(missing.isError, true)
  assert.match(missing.text, /RecordNotFound/)

  // Agents can name only threads in their own space, with the same validation as owner routes.
  const before = fresh.threads.find((t) => t.rkey === thread.rkey)!
  const messageCount = fresh.messages.length
  const renamed = await run(`return await tools.ai_languid_thread_rename({ thread: '${thread.rkey}', title: '  Model   config verified  ' })`)
  assert.equal(renamed.isError, false, renamed.text)
  assert.deepEqual(renamed.value, { thread: thread.rkey, title: 'Model config verified' })
  const saved = await run(`return await tools.com_atproto_repo_getRecord({ collection: '${NSID.thread}', rkey: '${thread.rkey}' })`)
  assert.equal(saved.value.value.named, true)
  assert.equal(saved.value.value.createdAt, before.value.createdAt)
  assert.equal(fresh.messages.length, messageCount)
  for (const title of ['', '   ', 'x'.repeat(201)]) {
    const bad = await run(`return await tools.ai_languid_thread_rename({ thread: '${thread.rkey}', title: ${JSON.stringify(title)} })`)
    assert.equal(bad.isError, true)
  }
  assert.equal((await run(`return await tools.ai_languid_thread_rename({ thread: 'unknown-thread', title: 'No' })`)).isError, true)

  // Pinning flips one flag and nothing else, from a script or the block_pin tool.
  const notesBefore = fresh.blocks.get('notes')!.value
  assert.equal(notesBefore.pinned, false)
  assert.match(fresh.renderSystemPrompt(), /<unpinned_blocks>[\s\S]*- notes \(/)
  const pinned = await run(`return await tools.ai_languid_memory_pinBlock({ label: 'notes', pinned: true })`)
  assert.equal(pinned.isError, false, pinned.text)
  const notesAfter = fresh.blocks.get('notes')!.value
  assert.equal(notesAfter.pinned, true)
  assert.deepEqual(
    (({ pinned, updatedAt, ...rest }) => rest)(notesAfter),
    (({ pinned, updatedAt, ...rest }) => rest)(notesBefore),
    'only pinned changed',
  )
  assert.match(fresh.renderSystemPrompt(), /<pinned_blocks>[\s\S]*<block label="notes"[^>]*>\n[^<]*zebra crossing/)
  const viaRecord = await run(`return await tools.com_atproto_repo_getRecord({ collection: '${NSID.block}', rkey: 'notes' })`)
  assert.equal(viaRecord.value.value.$type, NSID.block, 'the cached copy keeps $type, as the stored record does')
  const harnessTool = (tool: string, args: object) => (fresh as any).runHarnessTool(tool, args) as Promise<string>
  assert.match(await harnessTool('block_pin', { label: 'notes', pinned: true }), /already pinned; nothing changed/)
  assert.match(await harnessTool('block_pin', { label: 'notes', pinned: false }), /unpinned notes: listed by label only/)
  assert.equal(fresh.blocks.get('notes')!.value.pinned, false)
  await assert.rejects(harnessTool('block_pin', { label: 'nope', pinned: true }), /no block "nope"/)
  await assert.rejects(harnessTool('block_pin', { label: 'notes' }), /pinned is required/)
  // Pinning is about what the agent sees, so read-only blocks can be pinned and unpinned.
  const persona = fresh.blocks.get('persona')!
  fresh.blocks.set('persona', { ...persona, value: { ...persona.value, readOnly: true } })
  assert.match(await harnessTool('block_pin', { label: 'persona', pinned: false }), /unpinned persona/)
  assert.equal(fresh.blocks.get('persona')!.value.readOnly, true)
  assert.match(await harnessTool('block_pin', { label: 'persona', pinned: true }), /pinned persona/)
  // Generic writes to blocks stay refused: putRecord isn't a method, and the floor would deny it.
  assert.equal((await run(`return ALL_TOOLS.some((t) => t.name === 'com_atproto_repo_putRecord')`)).value, false)

  // Discovery from inside a script.
  const found = await run(`return { all: ALL_TOOLS.map((t) => t.name), search: await searchTools('block append'), decl: await describeTool('com.atproto.repo.getRecord') }`)
  assert.ok(found.value.all.includes('ai_languid_memory_rewriteBlock'))
  assert.deepEqual(found.value.search.map((s: any) => s.nsid), ['ai.languid.memory.appendBlock'])
  assert.match(found.value.decl, /com_atproto_repo_getRecord\(args: \{/)

  // Another repo over the network: the agent's public repo, by handle.
  const pub = await run(`return await tools.com_atproto_repo_getRecord({ repo: '${entry.agent.handle}', collection: '${NSID.agentProfile}', rkey: 'self' })`)
  assert.equal(pub.isError, false, pub.text)
  assert.equal(pub.value.value.name, entry.name)
  const ssrf = await run(`return await tools.com_atproto_repo_describeRepo({ repo: 'did:web:localhost' })`)
  assert.equal(ssrf.isError, true)
  assert.match(ssrf.text, /private address/)

  // The policy hides methods and refuses calls, also for collections a call returns.
  fresh.config = { ...fresh.config, policy: { rules: [{ method: 'com.atproto.repo.*', collection: 'ai.languid.conversation.*', effect: 'allow' }] } }
  const narrow = await run(`return ALL_TOOLS.map((t) => t.name)`)
  assert.deepEqual(narrow.value, ['com_atproto_repo_listRecords', 'com_atproto_repo_getRecord'])
  const denied = await runScript(fresh, `return await tools.com_atproto_repo_getRecord({ collection: '${NSID.block}', rkey: 'persona' })`)
  assert.equal(denied.isError, true)
  assert.match(denied.text, /denied: .*no policy rule allows it/)
  assert.deepEqual(denied.calls.map((c) => c.status), ['denied'])
  assert.equal((await run(`return await tools.ai_languid_thread_rename({ thread: '${thread.rkey}', title: 'Denied' })`)).isError, true)
  const noWrite = await run(`return await tools.ai_languid_memory_appendBlock({ label: 'notes', text: 'x' })`)
  assert.equal(noWrite.isError, true)
  assert.match(noWrite.text, /does not exist/)
  assert.doesNotMatch(fresh.renderSystemPrompt(), /ai\.languid\.memory\.block: your blocks/)
  // Search with no collection named keeps only the collections the policy allows.
  fresh.config = { ...fresh.config, policy: { rules: [{ method: 'ai.languid.memory.searchRecords', collection: NSID.block, effect: 'allow' }] } }
  const blocksOnly = await run(`return await tools.ai_languid_memory_searchRecords({ text: 'zebra' })`)
  assert.deepEqual(blocksOnly.value.records.map((r: any) => r.collection), [NSID.block])
  const otherCollection = await run(`return await tools.ai_languid_memory_searchRecords({ collection: '${NSID.toolCall}', text: 'zebra' })`)
  assert.equal(otherCollection.isError, true)
  fresh.config = { ...fresh.config, policy: { rules: [{ method: '*', effect: 'yes' }] } as any }
  assert.deepEqual((await run(`return ALL_TOOLS`)).value, [], 'a malformed policy allows nothing')
  assert.match(fresh.renderSystemPrompt(), /Your policy allows no XRPC methods/)

  // Agents created before the xrpc tool have the block_load hint in their prompt; loading updates it.
  const repo = new SpaceRepo(session, entry.space)
  const cfg = (await repo.get(NSID.agentConfig, 'self'))!.value
  // Each earlier wording migrates, the block_load hint and the <blocks> intro alike.
  for (const [from, to] of PROMPT_MIGRATIONS) {
    await repo.put(NSID.agentConfig, 'self', { ...cfg, systemPrompt: cfg.systemPrompt.replace(to, from) })
    const old = new Harness(state, entry, session, models)
    await old.load()
    assert.ok(old.config.systemPrompt.includes(to))
    const stored = (await repo.get(NSID.agentConfig, 'self'))!.value
    assert.ok(stored.systemPrompt.includes(BLOCK_READ_HINT) && stored.systemPrompt.includes(BLOCKS_INTRO))
    assert.ok(!stored.systemPrompt.includes('block_load') && !stored.systemPrompt.includes('<available_blocks>') && !stored.systemPrompt.includes('in <blocks>'))
  }
})
