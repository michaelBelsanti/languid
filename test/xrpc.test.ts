// The xrpc tool against the local dev stack (./dev/stack up): scripts reading the agent's space and
// other repos, editing blocks, the policy hiding and refusing methods, and the old prompt migrating.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from '@earendil-works/pi-ai'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)

test('xrpc scripts read records and edit blocks under the agent policy', { skip: !up && 'dev PDS not running' }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { runScript } = await import('../src/codemode.ts')
  const { NSID } = await import('../src/records.ts')
  const { BLOCK_READ_HINT, LEGACY_BLOCK_READ_HINT } = await import('../src/tools.ts')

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

  // putRecord: blocks are records the agent writes back whole, e.g. to load or unload one.
  const putNotes = (record: string, swap = '') =>
    run(`return await tools.com_atproto_repo_putRecord({ collection: '${NSID.block}', rkey: 'notes', record: ${record}${swap ? `, swapRecord: '${swap}'` : ''} })`)
  const notes = await run(`return await tools.com_atproto_repo_getRecord({ collection: '${NSID.block}', rkey: 'notes' })`)
  assert.equal(notes.value.value.inContext, false)
  const loaded = await run(`
    const r = await tools.com_atproto_repo_getRecord({ collection: '${NSID.block}', rkey: 'notes' })
    return await tools.com_atproto_repo_putRecord({ collection: '${NSID.block}', rkey: 'notes', record: { ...r.value, inContext: true }, swapRecord: r.cid })`)
  assert.equal(loaded.isError, false, loaded.text)
  assert.notEqual(loaded.value.cid, notes.value.cid)
  assert.equal(fresh.blocks.get('notes')!.value.inContext, true)
  assert.equal(fresh.blocks.get('notes')!.value.value, notes.value.value.value)
  const reread = await run(`return await tools.com_atproto_repo_getRecord({ collection: '${NSID.block}', rkey: 'notes' })`)
  assert.equal(reread.value.value.$type, NSID.block, 'the cached copy keeps $type, as the stored record does')
  assert.equal(reread.value.cid, loaded.value.cid)
  assert.match(fresh.renderSystemPrompt(), /<block label="notes"[^>]*>\n[^<]*zebra crossing/)
  const stale = await putNotes(`{ ...${JSON.stringify(notes.value.value)}, inContext: false }`, notes.value.cid)
  assert.equal(stale.isError, true)
  assert.match(stale.text, /InvalidSwap/)
  const unloaded = await putNotes(`{ ...${JSON.stringify(notes.value.value)}, inContext: false }`, loaded.value.cid)
  assert.equal(unloaded.isError, false, unloaded.text)
  assert.equal(fresh.blocks.get('notes')!.value.inContext, false)
  assert.match(fresh.renderSystemPrompt(), /<available_blocks>[\s\S]*- notes \(/)
  // The owner's fields stay put, records stay block-shaped, and other collections stay closed.
  const base = JSON.stringify({ description: 'd', value: 'v', inContext: false })
  for (const [record, why] of [
    [`{ ...${base}, limit: 99999 }`, /limit is set by the owner/],
    [`{ ...${base}, readOnly: true }`, /readOnly is set by the owner/],
    [`{ ...${base}, extra: 1 }`, /unknown block fields: extra/],
    [`{ description: 'd', value: 'v' }`, /inContext is required/],
    [`{ ...${base}, value: 'x'.repeat(20001) }`, /limit is 20000/],
  ] as const) {
    const bad = await putNotes(record)
    assert.equal(bad.isError, true, record)
    assert.match(bad.text, why)
  }
  const created = await run(`return await tools.com_atproto_repo_putRecord({ collection: '${NSID.block}', rkey: 'scratch', record: { description: 'Scratch', value: 'hi', inContext: false, subject: 'owner' } })`)
  assert.equal(created.isError, false, created.text)
  assert.deepEqual(
    (({ limit, readOnly, inContext, subject }) => ({ limit, readOnly, inContext, subject }))(fresh.blocks.get('scratch')!.value),
    { limit: 5000, readOnly: false, inContext: false, subject: entry.owner },
  )
  const ro = fresh.blocks.get('scratch')!
  fresh.blocks.set('scratch', { ...ro, value: { ...ro.value, readOnly: true } })
  const roLoad = await run(`return await tools.com_atproto_repo_putRecord({ collection: '${NSID.block}', rkey: 'scratch', record: { description: 'Scratch', value: 'hi', inContext: true, subject: '${entry.owner}', readOnly: true } })`)
  assert.equal(roLoad.isError, false, roLoad.text)
  const roEdit = await run(`return await tools.com_atproto_repo_putRecord({ collection: '${NSID.block}', rkey: 'scratch', record: { description: 'Scratch', value: 'changed', inContext: true, subject: '${entry.owner}' } })`)
  assert.equal(roEdit.isError, true)
  assert.match(roEdit.text, /read-only: only inContext can change, not value/)
  const cfgWrite = await run(`return await tools.com_atproto_repo_putRecord({ collection: '${NSID.agentConfig}', rkey: 'self', record: {} })`)
  assert.equal(cfgWrite.isError, true)
  assert.match(cfgWrite.text, /never allowed/)
  const remote = await run(`return await tools.com_atproto_repo_putRecord({ repo: '${entry.agent.handle}', collection: '${NSID.block}', rkey: 'notes', record: {} })`)
  assert.equal(remote.isError, true)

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
  assert.deepEqual(narrow.value, ['com_atproto_repo_listRecords', 'com_atproto_repo_getRecord', 'com_atproto_repo_putRecord'])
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
  await repo.put(NSID.agentConfig, 'self', { ...cfg, systemPrompt: cfg.systemPrompt.replace(BLOCK_READ_HINT, LEGACY_BLOCK_READ_HINT) })
  const old = new Harness(state, entry, session, models)
  await old.load()
  assert.ok(old.config.systemPrompt.includes(BLOCK_READ_HINT))
  const stored = (await repo.get(NSID.agentConfig, 'self'))!.value
  assert.ok(stored.systemPrompt.includes(BLOCK_READ_HINT) && !stored.systemPrompt.includes('block_load'))
})
