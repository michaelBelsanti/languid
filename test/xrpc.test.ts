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
  const { BLOCK_READ_HINT, BLOCKS_INTRO, FILES_INTRO, FILES_READ_HINT, PROMPT_MIGRATIONS } = await import('../src/tools.ts')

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
  assert.match(result.value.output, /"persona":"I'm "/)
  assert.deepEqual(result.value.nestedCalls!.map((c) => [c.method, c.status]), [
    ['com.atproto.repo.getRecord', 'ok'],
    ['ai.languid.memory.appendBlock', 'ok'],
  ])
  assert.ok(result.value.nestedCalls!.every((c) => Number.isInteger(c.durationMs)))
  const prompt = fresh.renderSystemPrompt()
  assert.match(prompt, /<xrpc>[\s\S]*com\.atproto\.repo\.getRecord[\s\S]*ai\.languid\.file: your memory files/)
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
  // What a reply cost is its owner's to know: no read or search shows it, or finds a record by it (src/spend-fields.ts).
  const priced = fresh.messages.find((m) => m.value.role === 'assistant')!
  fresh.remember([{ ...priced, value: { ...priced.value, costUsdMicros: 1680000, chargedUsdMicros: 2000000 } }])
  const pricedRead = await run(`return await tools.com_atproto_repo_getRecord({ collection: '${NSID.message}', rkey: '${priced.rkey}' })`)
  assert.equal(pricedRead.isError, false)
  assert.doesNotMatch(JSON.stringify(pricedRead.value), /UsdMicros|1680000/)
  const pricedList = await run(`return await tools.com_atproto_repo_listRecords({ collection: '${NSID.message}', limit: 100 })`)
  assert.doesNotMatch(JSON.stringify(pricedList.value), /UsdMicros|1680000/)
  const byCost = await run(`return await tools.ai_languid_memory_searchRecords({ collection: '${NSID.message}', where: { costUsdMicros: 1680000 } })`)
  assert.deepEqual(byCost.value.records, [])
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
  assert.match(fresh.renderSystemPrompt(), /<files>[\s\S]*ai\.languid\.file\/notes\.md \(/)
  const pinned = await run(`return await tools.ai_languid_memory_pinBlock({ label: 'notes', pinned: true })`)
  assert.equal(pinned.isError, false, pinned.text)
  const notesAfter = fresh.blocks.get('notes')!.value
  assert.equal(notesAfter.pinned, true)
  assert.deepEqual(
    (({ pinned, updatedAt, ...rest }) => rest)(notesAfter),
    (({ pinned, updatedAt, ...rest }) => rest)(notesBefore),
    'only pinned changed',
  )
  assert.match(fresh.renderSystemPrompt(), /<pinned_files>[\s\S]*<file path="ai\.languid\.file\/notes\.md"[^>]*>\n[^<]*zebra crossing/)
  const viaRecord = await run(`return await tools.com_atproto_repo_getRecord({ collection: '${NSID.block}', rkey: 'notes' })`)
  assert.equal(viaRecord.value.value.$type, NSID.block, 'the cached copy keeps $type, as the stored record does')
  const harnessTool = (tool: string, args: object) => (fresh as any).runHarnessTool(tool, args) as Promise<string>
  assert.match(await harnessTool('block_pin', { label: 'notes', pinned: true }), /already pinned; nothing changed/)
  assert.match(await harnessTool('block_pin', { label: 'notes', pinned: false }), /unpinned notes: listed by label only/)
  assert.equal(fresh.blocks.get('notes')!.value.pinned, false)
  // block_read reads unpinned (and pinned) blocks directly without changing pin state.
  const readOut = await harnessTool('block_read', { label: 'notes' })
  assert.match(readOut, /^notes \(unpinned, /)
  assert.match(readOut, /zebra crossing/)
  assert.equal(fresh.blocks.get('notes')!.value.pinned, false)
  await assert.rejects(harnessTool('block_read', { label: 'nope' }), /no block "nope"/)
  await assert.rejects(harnessTool('block_read', {}), /label is required/)
  await assert.rejects(harnessTool('block_pin', { label: 'nope', pinned: true }), /no block "nope"/)
  await assert.rejects(harnessTool('block_pin', { label: 'notes' }), /pinned is required/)
  // Pinning is about what the agent sees, so read-only blocks can be pinned and unpinned.
  const persona = fresh.files.get('persona.md')!
  fresh.files.set('persona.md', { ...persona, value: { ...persona.value, readOnly: true } })
  assert.match(await harnessTool('block_pin', { label: 'persona', pinned: false }), /unpinned persona/)
  assert.equal(fresh.blocks.get('persona')!.value.readOnly, true)
  assert.match(await harnessTool('block_pin', { label: 'persona', pinned: true }), /pinned persona/)
  // Generic writes are shown by the default policy, which asks first (and the floor denies them on blocks, below).
  assert.equal((await run(`return ALL_TOOLS.some((t) => t.name === 'com_atproto_repo_putRecord')`)).value, true)

  // Discovery from inside a script.
  const found = await run(`return { all: ALL_TOOLS.map((t) => t.name), search: await searchTools('block append'), decl: await describeTool('com.atproto.repo.getRecord') }`)
  assert.ok(found.value.all.includes('ai_languid_memory_rewriteBlock'))
  assert.deepEqual(found.value.search.flatMap((s: any) => (s.nsid ? [s.nsid] : [])), ['ai.languid.memory.appendBlock'])
  assert.match(found.value.decl, /com_atproto_repo_getRecord\(args: \{/)
  // No method matches: the agent's own tools that do, with how to reach them (2026-12-02: "do you have colibri tools?" got []).
  const other = await run(`return await searchTools('colibri')`)
  assert.deepEqual((other.value as { tool?: string }[]).flatMap((t) => (t.tool ? [t.tool] : [])), ['colibri', 'colibri_send'])
  // Joining a Colibri Space by request is a method, listed after the tools.
  assert.ok((other.value as { nsid?: string }[]).some((t) => t.nsid === 'ai.languid.auth.requestScopes'))
  assert.match(other.value[0].note, /colibri\.social\/invite/)

  // Another repo over the network: the agent's public repo, by handle.
  const pub = await run(`return await tools.com_atproto_repo_getRecord({ repo: '${entry.agent.handle}', collection: '${NSID.agentOwner}', rkey: 'self' })`)
  assert.equal(pub.isError, false, pub.text)
  assert.equal(pub.value.value.owner, entry.owner)
  const ssrf = await run(`return await tools.com_atproto_repo_describeRepo({ repo: 'did:web:localhost' })`)
  assert.equal(ssrf.isError, true)
  assert.match(ssrf.text, /private address|invalid or unsupported did:web host/)

  // The policy hides methods and refuses calls, also for collections a call returns.
  fresh.config = { ...fresh.config, policy: { rules: [{ method: 'com.atproto.repo.*', collection: 'ai.languid.conversation.*', effect: 'allow' }] } }
  const narrow = await run(`return ALL_TOOLS.map((t) => t.name)`)
  // Web search, notify, authenticated XRPC and reading the account and blobs are built into every policy that has no rule of its own for them (policy.ts withBuiltins).
  assert.deepEqual(narrow.value, ['com_atproto_repo_listRecords', 'com_atproto_repo_getRecord', 'com_atproto_sync_getBlob', 'ai_languid_web_search', 'ai_languid_web_fetch', 'ai_languid_notify_send', 'ai_languid_xrpc_call', 'ai_languid_bsky_notifications', 'ai_languid_auth_requestScopes', 'ai_languid_colibri_requestSetting', 'ai_languid_account_listApps', 'ai_languid_account_listRecords', 'ai_languid_account_getRecord', 'ai_languid_account_applyWrites', 'ai_languid_account_listChanges', 'ai_languid_account_undo', 'ai_languid_account_publishTile'])
  const denied = await runScript(fresh, `return await tools.com_atproto_repo_getRecord({ collection: '${NSID.block}', rkey: 'persona' })`)
  assert.equal(denied.isError, true)
  assert.match(denied.text, /denied: .*no policy rule allows it/)
  assert.deepEqual(denied.calls.map((c) => c.status), ['denied'])
  assert.equal((await run(`return await tools.ai_languid_thread_rename({ thread: '${thread.rkey}', title: 'Denied' })`)).isError, true)
  const noWrite = await run(`return await tools.ai_languid_memory_appendBlock({ label: 'notes', text: 'x' })`)
  assert.equal(noWrite.isError, true)
  assert.match(noWrite.text, /does not exist/)
  assert.doesNotMatch(fresh.renderSystemPrompt(), /ai\.languid\.file: your memory files/)
  // Search with no collection named keeps only the collections the policy allows.
  fresh.config = { ...fresh.config, policy: { rules: [{ method: 'ai.languid.memory.searchRecords', collection: NSID.block, effect: 'allow' }] } }
  const blocksOnly = await run(`return await tools.ai_languid_memory_searchRecords({ text: 'zebra' })`)
  assert.deepEqual(blocksOnly.value.records.map((r: any) => r.collection), [NSID.block])
  const otherCollection = await run(`return await tools.ai_languid_memory_searchRecords({ collection: '${NSID.toolCall}', text: 'zebra' })`)
  assert.equal(otherCollection.isError, true)
  fresh.config = { ...fresh.config, policy: { rules: [{ method: '*', effect: 'yes' }] } as any }
  assert.deepEqual((await run(`return ALL_TOOLS`)).value, [], 'a malformed policy allows nothing')
  assert.match(fresh.renderSystemPrompt(), /Your policy allows no XRPC methods/)

  // Record writes: the agent's own space and its own public repo, under rules naming collections and keys.
  fresh.config = {
    ...fresh.config,
    policy: {
      rules: [
        { method: 'com.atproto.repo.*Record', collection: 'com.example.note', effect: 'allow' },
        { method: 'com.atproto.repo.putRecord', collection: 'com.example.pinned', rkey: 'only', effect: 'allow' },
        { method: 'com.atproto.repo.createRecord', collection: 'com.example.ask', effect: 'approve' },
        { method: '*', collection: 'ai.languid.*', effect: 'allow' },
        { method: 'com.atproto.repo.listRecords', effect: 'allow' },
      ],
    },
  }
  const made = await run(`
    const a = await tools.com_atproto_repo_createRecord({ repo: 'self', collection: 'com.example.note', record: { text: 'one', $type: 'wrong' } })
    await tools.com_atproto_repo_putRecord({ repo: 'self', collection: 'com.example.note', rkey: 'fixed', record: { text: 'two' } })
    await tools.com_atproto_repo_putRecord({ repo: 'self', collection: 'com.example.note', rkey: 'fixed', record: { text: 'three' } })
    const got = await tools.com_atproto_repo_getRecord({ collection: 'com.example.note', rkey: 'fixed' })
    const listed = await tools.com_atproto_repo_listRecords({ collection: 'com.example.note' })
    return { a, got: got.value, n: listed.records.length }`)
  assert.equal(made.isError, false, made.text)
  assert.deepEqual(made.value.got, { text: 'three', $type: 'com.example.note' })
  assert.equal(made.value.n, 2)
  assert.match(made.value.a.uri, /com\.example\.note/)
  const reloaded = new Harness(state, entry, session, models)
  await reloaded.load()
  assert.equal((reloaded.spaceRecords().get('com.example.note') ?? []).length, 2, 'the writes are in the space')
  assert.equal((await run(`return await tools.com_atproto_repo_deleteRecord({ repo: 'self', collection: 'com.example.note', rkey: 'fixed' })`)).value.deleted, true)
  assert.equal((await run(`return await tools.com_atproto_repo_deleteRecord({ repo: 'self', collection: 'com.example.note', rkey: 'fixed' })`)).value.deleted, false)
  const dup = await run(`return await tools.com_atproto_repo_createRecord({ repo: 'self', collection: 'com.example.note', rkey: '${made.value.a.uri.split('/').pop()}', record: {} })`)
  assert.match(dup.text, /RecordAlreadyExists/)
  // Its own public repo, by handle or DID.
  const pubWrite = await run(`
    await tools.com_atproto_repo_putRecord({ repo: '${entry.agent.handle}', collection: 'com.example.note', rkey: 'pub', record: { text: 'hello' } })
    const back = await tools.com_atproto_repo_getRecord({ repo: '${entry.agent.did}', collection: 'com.example.note', rkey: 'pub' })
    await tools.com_atproto_repo_deleteRecord({ repo: '${entry.agent.did}', collection: 'com.example.note', rkey: 'pub' })
    return back.value`)
  assert.equal(pubWrite.isError, false, pubWrite.text)
  assert.equal(pubWrite.value.text, 'hello')
  // Blobs go to its public repo, and the ref drops straight into a record.
  fresh.config = { ...fresh.config, policy: { rules: [...fresh.config.policy!.rules, { method: 'com.atproto.repo.uploadBlob', effect: 'allow' }] } }
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5d6c1a50000000049454e44ae426082', 'hex')
  const up = await run(`
    const { blob } = await tools.com_atproto_repo_uploadBlob({ data: '${png.toString('base64')}', mimeType: 'image/png' })
    await tools.com_atproto_repo_putRecord({ repo: '${entry.agent.did}', collection: 'com.example.note', rkey: 'pic', record: { image: blob } })
    const back = await tools.com_atproto_repo_getRecord({ repo: '${entry.agent.did}', collection: 'com.example.note', rkey: 'pic' })
    await tools.com_atproto_repo_deleteRecord({ repo: '${entry.agent.did}', collection: 'com.example.note', rkey: 'pic' })
    return { blob, back: back.value.image }`)
  assert.equal(up.isError, false, up.text)
  assert.equal(up.value.blob.$type, 'blob')
  assert.equal(up.value.blob.mimeType, 'image/png')
  assert.equal(up.value.blob.size, png.length)
  assert.equal(up.value.back.ref.$link, up.value.blob.ref.$link)
  // (This policy's `*` rule decides every method, so the built-in getBlob read is named here.)
  fresh.config = { ...fresh.config, policy: { rules: [...fresh.config.policy!.rules, { method: 'com.atproto.sync.getBlob', effect: 'allow' }, { method: 'com.atproto.repo.*Record', collection: 'app.bsky.actor.profile', effect: 'allow' }] } }
  // An image the principal sent in chat becomes its avatar: its CID is in the message, getBlob reads it, uploadBlob and putRecord publish it.
  const picThread = await fresh.newThread('avatar')
  await fresh.persistUser(picThread.rkey, { role: 'user', content: [{ type: 'text', text: 'use this as your profile picture' }, { type: 'image', data: png.toString('base64'), mimeType: 'image/png' }], timestamp: Date.now() })
  const sent = fresh.messages.findLast((m) => m.value.thread === picThread.rkey)!.value.parts.find((p) => p.type === 'image')!
  const picCid = (sent as { image: { ref: { $link: string } } }).image.ref.$link
  const compiled = JSON.stringify(fresh.compileMessages(picThread.rkey).at(-1))
  assert.ok(compiled.includes(`[image blob ${picCid}, image/png, ${png.length} bytes]`), compiled.slice(0, 500))
  const avatar = await run(`
    const got = await tools.com_atproto_sync_getBlob({ cid: '${picCid}' })
    const { blob } = await tools.com_atproto_repo_uploadBlob({ data: got.data, mimeType: got.mimeType })
    await tools.com_atproto_repo_putRecord({ repo: '${entry.agent.did}', collection: 'app.bsky.actor.profile', rkey: 'self', record: { $type: 'app.bsky.actor.profile', displayName: 'x', avatar: blob } })
    const back = await tools.com_atproto_repo_getRecord({ repo: '${entry.agent.did}', collection: 'app.bsky.actor.profile', rkey: 'self' })
    const pub = await tools.com_atproto_sync_getBlob({ repo: '${entry.agent.did}', cid: back.value.avatar.ref.$link })
    return { got: { ...got, data: got.data.length }, avatar: back.value.avatar, pub: pub.data === got.data }`)
  assert.equal(avatar.isError, false, avatar.text)
  assert.deepEqual(avatar.value.got, { cid: picCid, mimeType: 'image/png', size: png.length, data: Math.ceil(png.length / 3) * 4 })
  assert.equal(avatar.value.avatar.ref.$link, picCid)
  assert.equal(avatar.value.pub, true)
  // Anyone's public blob, by repo; a missing one says so.
  const theirs = await run(`return await tools.com_atproto_sync_getBlob({ repo: '${entry.agent.handle}', cid: '${picCid}' })`)
  assert.equal(theirs.isError, false, theirs.text)
  assert.match((await run(`return await tools.com_atproto_sync_getBlob({ repo: '${state.owner!.did}', cid: '${picCid}' })`)).text, /BlobNotFound|no blob|not found/i)
  assert.match((await run(`return await tools.com_atproto_sync_getBlob({ cid: 'nope' })`)).text, /cid must be a blob CID/)
  await run(`await tools.com_atproto_repo_deleteRecord({ repo: '${entry.agent.did}', collection: 'app.bsky.actor.profile', rkey: 'self' })`)
  assert.match((await run(`return await tools.com_atproto_repo_uploadBlob({ data: 'aGk=', mimeType: 'image/*' })`)).text, /mimeType must be one type/)
  assert.match((await run(`return await tools.com_atproto_repo_uploadBlob({ data: '${'A'.repeat(1_500_000)}', mimeType: 'image/png' })`)).text, /at most 1048576/)

  // Someone else's repo only by a rule that asks or names other accounts (src/foreign-write.ts), and never languid's own records, whatever the rules say.
  const foreign = await run(`return await tools.com_atproto_repo_createRecord({ repo: '${state.owner!.did}', collection: 'com.example.note', record: {} })`)
  assert.match(foreign.text, /denied: .*no policy rule allows it/)
  const own = await run(`return await tools.com_atproto_repo_putRecord({ collection: '${NSID.agentConfig}', rkey: 'self', record: {} })`)
  assert.match(own.text, /denied: .*never allowed/)
  const ownPublic = await run(`return await tools.com_atproto_repo_deleteRecord({ repo: '${entry.agent.did}', collection: '${NSID.agentOwner}', rkey: 'self' })`)
  assert.match(ownPublic.text, /denied: .*never allowed/)
  // A rule naming a record key allows that key only.
  assert.equal((await run(`return await tools.com_atproto_repo_putRecord({ repo: 'self',  collection: 'com.example.pinned', rkey: 'only', record: {} })`)).isError, false)
  assert.match((await run(`return await tools.com_atproto_repo_putRecord({ repo: 'self',  collection: 'com.example.pinned', rkey: 'other', record: {} })`)).text, /no policy rule allows it/)
  // "approve" asks the owner through the run's approval hook, one question per write.
  const ask = (code: string) => runScript(fresh, code, undefined, undefined, xrpcCall.value.callId)
  const xrpcCall = fresh.calls.find((c) => c.value.tool === 'xrpc')!
  assert.match((await runScript(fresh, `return await tools.com_atproto_repo_createRecord({ repo: 'self',  collection: 'com.example.ask', record: {} })`)).text, /needs owner approval, which is not available in this session/)
  const asked: any[] = []
  fresh.hooks.approve = async (call) => (asked.push(call), asked.length === 1 ? true : 'not this one')
  const approved = await ask(`
    await tools.com_atproto_repo_createRecord({ repo: 'self',  collection: 'com.example.ask', record: { n: 1 } })
    return await tools.com_atproto_repo_createRecord({ repo: 'self',  collection: 'com.example.ask', record: { n: 2 } })`)
  assert.equal(approved.isError, true)
  assert.match(approved.text, /not approved: not this one/)
  assert.deepEqual(approved.calls.map((c) => c.status), ['ok', 'denied'])
  assert.deepEqual(asked.map((c) => c.callId), [`${xrpcCall.value.callId}.1`, `${xrpcCall.value.callId}.2`])
  assert.equal(asked[0].tool, 'com.atproto.repo.createRecord')
  assert.equal(JSON.parse(asked[0].argumentsJson).call_intention, 'create a com.example.ask record in the private space')
  // A script that stops while its question is open (its time limit, here a stop) aborts the wait, so
  // the question is withdrawn, and its output says the call didn't run and may be made again.
  // It stops once the question is open, not after a fixed delay: a slow machine may not have asked yet.
  let withdrawn = false
  const stop = new AbortController()
  fresh.hooks.approve = (_call, signal) =>
    new Promise((resolve) => {
      signal?.addEventListener('abort', () => ((withdrawn = true), resolve(false)), { once: true })
      setTimeout(() => stop.abort(), 10)
    })
  const stopped = await runScript(fresh, `return await tools.com_atproto_repo_createRecord({ repo: 'self',  collection: 'com.example.ask', record: { n: 3 } })`, stop.signal, undefined, xrpcCall.value.callId)
  assert.equal(stopped.isError, true)
  assert.equal(withdrawn, true)
  assert.match(stopped.text, /hadn't answered the approval for com\.atproto\.repo\.createRecord when the script stopped, so that call didn't run/)
  assert.match(stopped.text, /safe to make the call again later/)
  delete fresh.hooks.approve

  // Agents created before the xrpc tool have the block_load hint in their prompt; loading updates it.
  const repo = new SpaceRepo(session, entry.space)
  const cfg = (await repo.get(NSID.agentConfig, 'self'))!.value
  // Each earlier wording migrates, the block_load hint and the <blocks> intro alike.
  // Each ends at today's wording: the block sentences arrive at the files ones (2026-12-10).
  for (const [from] of PROMPT_MIGRATIONS) {
    await repo.put(NSID.agentConfig, 'self', { ...cfg, systemPrompt: `${cfg.systemPrompt}\n\n${from}` })
    const old = new Harness(state, entry, session, models)
    await old.load()
    assert.ok(!old.config.systemPrompt.includes(from), from)
    const stored = (await repo.get(NSID.agentConfig, 'self'))!.value
    assert.ok(stored.systemPrompt.includes(FILES_READ_HINT) && stored.systemPrompt.includes(FILES_INTRO))
    assert.ok(![BLOCK_READ_HINT, BLOCKS_INTRO, 'block_load', '<available_blocks>', 'in <blocks>', '<unpinned_blocks>'].some((x) => stored.systemPrompt.includes(x)))
  }
})
