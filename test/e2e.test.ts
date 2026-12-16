// End-to-end against the local dev stack (./dev/stack up): real accounts,
// space, runner and records; a scripted faux model instead of a real one.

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

test('agent turn loop writes its trajectory as space records', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { inProcessRunner } = await import('../src/hub.ts')
  const { NSID, now } = await import('../src/records.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const model = faux.getModel()
  const entry = await createAgent(state, `t${sfx}`, { model: { provider: model.provider, model: model.id } })
  // Leave no accounts behind on the dev PDS.
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
    fs.rmSync(dir, { recursive: true, force: true })
  })

  // A computer record whose tools run in this process.
  const session = await agentSession(state, entry)
  const repo = new SpaceRepo(session, entry.space)
  await repo.put(NSID.computer, 'testbox', {
    name: 'testbox', hostname: os.hostname(), os: 'test',
    capabilities: ['posix-shell'], createdAt: now(), lastSeenAt: now(),
  })

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-ls-'))
  fs.writeFileSync(path.join(dir, 'hello.txt'), 'hi')

  faux.setResponses([
    fauxAssistantMessage([fauxText('Looking.'), fauxToolCall('ls', { call_intention: 'Test the tool', path: dir })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxToolCall('block_append', { call_intention: 'Test the tool', label: 'notes', text: 'saw hello.txt' })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxText('There is one file, hello.txt.')]),
  ])
  const models = createModels()
  models.setProvider(faux.provider)
  const h = new Harness(state, entry, session, models)
  h.runners = inProcessRunner('testbox')
  await h.load()
  const thread = await h.newThread('test')
  await h.prompt(thread.rkey, 'what is in the dir?')

  // Re-read everything from the PDS, not the harness cache.
  const fresh = new Harness(state, entry, session, models)
  await fresh.load()
  const msgs = fresh.messages.filter((m) => m.value.thread === thread.rkey)
  assert.deepEqual(msgs.map((m) => m.value.role), ['user', 'assistant', 'assistant', 'assistant'])
  assert.equal(fresh.calls.length, 2)
  assert.equal(fresh.calls[0].value.assignedComputer, 'testbox')
  const ls = fresh.results.find((r) => r.value.tool === 'ls')!
  assert.equal(ls.value.isError, false)
  assert.match(ls.value.output, /hello\.txt/)
  assert.equal(fresh.blocks.get('notes')!.value.value, 'saw hello.txt')

  // Compiled context round-trips: assistant tool calls are followed by their results.
  const ctx = fresh.compileMessages(thread.rkey)
  assert.deepEqual(ctx.map((m) => m.role), ['user', 'assistant', 'toolResult', 'assistant', 'toolResult', 'assistant'])
  assert.match(fresh.renderSystemPrompt(), /<files>[\s\S]*ai\.languid\.file\/notes\.md/)
  assert.equal(msgs[0].value.author, state.owner!.did)
  assert.equal(msgs[0].value.via, 'cli')
  // The model sees who sent each user turn, with the owner's verified handle.
  const owner = state.owner!
  assert.equal(
    ctx[0].content,
    `<message from="${owner.handle}" did="${owner.did}" relation="owner" via="cli" at="${msgs[0].value.createdAt}" uri="${msgs[0].uri}" cid="${msgs[0].cid}">\nwhat is in the dir?\n</message>`,
  )
  const system = fresh.renderSystemPrompt()
  assert.ok(system.includes(`you: ${entry.name} (${entry.agent.handle}, ${entry.agent.did})`))
  assert.ok(system.includes(`your principal: ${owner.handle} (${owner.did})`))
  assert.match(system, /<messages>[\s\S]*relation[\s\S]*<\/messages>/)

  // Blocks tied to an account carry its DID, current handle and relation; new agents keep no handle copies.
  assert.equal(fresh.blocks.get('owner')!.value.subject, owner.did)
  assert.equal(fresh.blocks.get('owner')!.value.value, '')
  assert.equal(fresh.blocks.get('persona')!.value.subject, entry.agent.did)
  assert.ok(system.includes(`<file path="ai.languid.file/owner.md" description="What you know about your principal: preferences, projects, context." subject="${owner.did}" handle="${owner.handle}" relation="owner" chars=`))
  await fresh.createBlock('about-me', 'test', 'x', false, owner.handle)
  assert.equal(fresh.blocks.get('about-me')!.value.subject, owner.did)
  assert.ok(fresh.renderSystemPrompt().includes(`ai.languid.file/about-me.md (1 chars, about ${owner.handle} (owner)): test`))
  // An older agent's owner block (from before files), with a stale handle copy: it becomes owner.md, tied to the owner's DID, the copy dropped.
  const dropFile = async (p: string) => repo.delete(NSID.file, fresh.files.get(p)!.rkey)
  await dropFile('owner.md')
  await repo.put(NSID.block, 'owner', { ...fresh.blocks.get('owner')!.value, subject: undefined, value: "My owner's handle is old.pds.example.\nLikes tea." })
  const migrated = new Harness(state, entry, session, models)
  await migrated.load()
  assert.equal(migrated.blocks.get('owner')!.value.value, 'Likes tea.')
  assert.equal(migrated.blocks.get('owner')!.value.subject, owner.did)
  assert.equal(migrated.files.get('owner.md')!.value.block, 'owner')
  // Blocks from before the rename carry inContext; the file made from one is pinned.
  await dropFile('notes.md')
  await repo.put(NSID.block, 'notes', (({ pinned, ...b }) => ({ ...b, inContext: true }))(migrated.blocks.get('notes')!.value as any))
  const renamed = new Harness(state, entry, session, models)
  await renamed.load()
  assert.equal(renamed.files.get('notes.md')!.value.pinned, true)
  assert.equal(renamed.blocks.get('notes')!.value.value, 'saw hello.txt')
  assert.equal(fresh.compileTranscript(thread.rkey)[0].role, 'system')

  // Steering, a denied shell call, and a call pinned to a computer that doesn't exist.
  const marker = path.join(dir, 'should-not-exist')
  faux.setResponses([
    fauxAssistantMessage(
      [fauxToolCall('bash', { call_intention: 'Test the tool', command: `touch ${marker}` }), fauxToolCall('ls', { call_intention: 'Test the tool', path: dir, computer: 'ghost' })],
      { stopReason: 'toolUse' },
    ),
    fauxAssistantMessage([fauxText('Stopping.')]),
  ])
  const h2: InstanceType<typeof Harness> = new Harness(state, entry, session, models, {
    approve: async () => false,
    onToolCall: (call) => {
      if (call.index === 0) void h2.steer(call.thread, 'never mind, stop')
    },
  })
  h2.runners = inProcessRunner('testbox')
  await h2.load()
  const t2 = await h2.newThread('steer')
  await h2.prompt(t2.rkey, 'touch a file')
  assert.equal(fs.existsSync(marker), false, 'denied shell call must not run')

  const again = new Harness(state, entry, session, models)
  await again.load()
  const m2 = again.messages.filter((m) => m.value.thread === t2.rkey)
  assert.deepEqual(m2.map((m) => m.value.role), ['user', 'assistant', 'user', 'assistant'])
  assert.equal(m2[2].value.parts[0].type === 'text' && m2[2].value.parts[0].text, 'never mind, stop')
  const r2 = again.results.filter((r) => r.value.thread === t2.rkey)
  const shell = r2.find((r) => r.value.tool === 'bash')!
  assert.equal(shell.value.isError, true)
  assert.match(shell.value.output, /denied/)
  const ghost = r2.find((r) => r.value.tool === 'ls')!
  assert.equal(ghost.value.isError, true)
  assert.match(ghost.value.output, /ghost/)
  assert.deepEqual(again.compileMessages(t2.rkey).map((m) => m.role), ['user', 'assistant', 'toolResult', 'toolResult', 'user', 'assistant'])
})
