// Space authorities: an agent's space belongs to its owner's own DID, and an old-layout agent (an
// authority account of its own, skey "self") moves there. Against the dev stack (./dev/stack up).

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

test('agents get spaces under their owner\'s own DID; old-layout agents migrate', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-authority-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const m = await import('../src/manager.ts')
  const { migrateAuthority } = await import('../src/migrate.ts')
  const { Harness } = await import('../src/harness.ts')
  const { SpaceRepo } = await import('../src/atproto/space.ts')
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { inProcessRunner } = await import('../src/hub.ts')
  const { NSID, now } = await import('../src/records.ts')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  const owner = await m.ensureOwner(state, `ow${sfx}.test`)
  const made: string[] = [owner.did]
  t.after(async () => {
    for (const did of made) await m.deleteAccount(pds, did).catch(() => {})
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  // --- New agents: the owner is the authority, skey = agent name. No extra accounts.
  const faux = fauxProvider()
  const model = { provider: faux.getModel().provider, model: faux.getModel().id }
  const a1 = await m.createAgent(state, `a${sfx}`, { model })
  made.push(a1.agent.did)
  assert.equal(state.authorities, undefined, 'no authority account is made')
  assert.equal(a1.authority, undefined)
  assert.equal(a1.space, `at:space/${owner.did}/${NSID.spaceAgent}/a${sfx}`)
  const a2 = await m.createAgent(state, `b${sfx}`, { model })
  made.push(a2.agent.did)
  assert.equal(a2.space, `at:space/${owner.did}/${NSID.spaceAgent}/b${sfx}`)
  assert.equal(loadState().agents[`b${sfx}`].space, a2.space, 'the agent is saved')
  await assert.rejects(m.createAgent(state, `a${sfx}`, { model }), /already exists/)
  // The owner governs the space.
  const ownerSession = await Session.login(pds, owner.did, owner.password)
  const members = await ownerSession.call('com.atproto.memberspace.listMembers', { params: { space: a1.space } })
  assert.deepEqual(members.members.map((x: any) => x.did).sort(), [owner.did, a1.agent.did].sort())

  const s1 = await m.agentSession(state, a1)
  assert.ok(await new SpaceRepo(s1, a1.space).get(NSID.agentConfig, 'self'), 'config written into the new space')
  const pub = await s1.call('com.atproto.repo.getRecord', { params: { repo: a1.agent.did, collection: NSID.agentOwner, rkey: 'self' } })
  assert.equal(pub.value.space, a1.space)

  // --- An agent made the old way: its own "-space" authority and a space with skey "self".
  const name = `o${sfx}`
  const agent = await m.createAccount(pds, `${name}.test`)
  const oldAuth = await m.createAccount(pds, `${name}-space.test`)
  made.push(agent.did, oldAuth.did)
  const authSession = await Session.login(pds, oldAuth.handle, oldAuth.password)
  const { space: oldSpace } = await authSession.call('com.atproto.space.createSpace', {
    body: { spaceType: NSID.spaceAgent, skey: 'self', policy: { $type: 'com.atproto.memberspace.policy' } },
  })
  await authSession.call('com.atproto.memberspace.putMembers', {
    body: { space: oldSpace, members: [owner.did, agent.did].map((did) => ({ did, read: true, write: true })) },
  })
  const legacy = { name, agent, authority: oldAuth, owner: owner.did, space: oldSpace }
  state.agents[name] = { ...legacy }
  saveState(state)
  const agentSession = await Session.login(pds, agent.handle, agent.password)
  await agentSession.call('com.atproto.repo.putRecord', {
    body: { repo: agent.did, collection: NSID.agentOwner, rkey: 'self', record: { $type: NSID.agentOwner, owner: owner.did, space: oldSpace, createdAt: now() } },
  })
  const oldRepo = new SpaceRepo(agentSession, oldSpace)
  const t0 = now()
  await oldRepo.put(NSID.agentConfig, 'self', { ...model, systemPrompt: 'test', createdAt: t0, updatedAt: t0 })
  await oldRepo.put(NSID.block, 'notes', { label: 'notes', description: 'n', value: `my space is ${oldSpace}`, limit: 5000, readOnly: false, inContext: true, updatedAt: t0 })
  await oldRepo.put(NSID.computer, 'testbox', { name: 'testbox', hostname: 'x', os: 'test', capabilities: ['posix-shell'], createdAt: t0, lastSeenAt: t0 })

  // A real turn, so there are threads, messages, a tool call and its result.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-ls-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'hello.txt'), 'hi')
  faux.setResponses([
    fauxAssistantMessage([fauxText('Looking.'), fauxToolCall('ls', { call_intention: 'Test the tool', path: dir })], { stopReason: 'toolUse' }),
    fauxAssistantMessage([fauxText('One file.')]),
  ])
  const models = createModels()
  models.setProvider(faux.provider)
  const h = new Harness(state, state.agents[name], agentSession, models)
  h.runners = inProcessRunner('testbox')
  await h.load()
  const thread = await h.newThread('before')
  await h.prompt(thread.rkey, 'what is in the dir?')
  const before = await oldRepo.list()
  const beforeMessages = h.messages.map((r) => r.rkey)
  assert.ok(beforeMessages.length >= 3)

  // Dry run: reports, changes nothing.
  const dry = await migrateAuthority(state, name, false)
  assert.equal(dry.applied, false)
  assert.equal(dry.newSpace, `at:space/${owner.did}/${NSID.spaceAgent}/${name}`)
  assert.equal(dry.authority.did, owner.did)
  assert.equal(dry.repos.length, 1, 'only the agent has records')
  assert.equal(dry.repos[0].counts[NSID.message], beforeMessages.length)
  // The notes block, and the file it became when the agent opened.
  const notesFile = before.find((x) => x.collection === NSID.file && (x.value as { block?: string }).block === 'notes')!
  assert.deepEqual([...dry.rewritten].sort(), [`agent ${NSID.block}/notes`, `agent ${NSID.file}/${notesFile.rkey}`].sort())
  assert.deepEqual(dry.publicRewritten, [`${NSID.agentOwner}/self`])
  assert.equal(loadState().agents[name].space, oldSpace)

  // Apply.
  const r = await migrateAuthority(state, name, true)
  assert.equal(r.applied, true)
  const newSpace = r.newSpace
  assert.equal(newSpace, dry.newSpace)
  assert.deepEqual(r.repos[0].copied, r.repos[0].counts)
  const saved = loadState().agents[name]
  assert.equal(saved.space, newSpace)
  assert.deepEqual(saved.previousSpaces, [oldSpace])
  assert.equal(saved.authority!.did, oldAuth.did, 'the old authority stays known')
  assert.equal(state.agents[name].space, newSpace)

  // Every record, same collection, rkey and value (space ref rewritten); the old space is untouched.
  const after = await new SpaceRepo(agentSession, newSpace).list()
  const byKey = (rs: typeof before) => new Map(rs.map((x) => [`${x.collection}/${x.rkey}`, x.value]))
  const want = byKey(before)
  want.get(`${NSID.block}/notes`)!.value = `my space is ${newSpace}`
  want.get(`${NSID.file}/${notesFile.rkey}`)!.text = `my space is ${newSpace}`
  assert.deepEqual(byKey(after), want)
  assert.equal((await oldRepo.list()).length, before.length)
  const pub2 = await agentSession.call('com.atproto.repo.getRecord', { params: { repo: agent.did, collection: NSID.agentOwner, rkey: 'self' } })
  assert.equal(pub2.value.space, newSpace)
  assert.ok(!(await m.findOrphans(state)).some((o) => o.did === oldAuth.did), 'prune keeps the old authority')
  assert.ok(r.leftovers.some((l) => l.includes(oldSpace)) && r.leftovers.some((l) => l.includes(oldAuth.did)))

  // A re-run after an interrupted switch (state still on the old space) reopens the new space and
  // copies only what's missing.
  state.agents[name] = { ...legacy }
  saveState(state)
  await oldRepo.put(NSID.block, 'late', { label: 'late', description: 'l', value: 'written later', limit: 100, readOnly: false, inContext: false, updatedAt: now() })
  const again = await migrateAuthority(state, name, true)
  assert.equal(again.newSpace, newSpace)
  assert.equal(again.repos[0].copied![NSID.block], 2)
  assert.equal((await new SpaceRepo(agentSession, newSpace).get(NSID.block, 'late'))!.value.value, 'written later')

  // The agent works in its new space: same thread and order, and a new turn lands there.
  faux.setResponses([fauxAssistantMessage([fauxText('ok')])])
  const h2 = new Harness(state, state.agents[name], agentSession, models)
  h2.runners = inProcessRunner('testbox')
  await h2.load()
  assert.deepEqual(h2.messages.map((x) => x.rkey), beforeMessages)
  assert.equal(h2.compileMessages(thread.rkey).length, h.compileMessages(thread.rkey).length)
  await h2.prompt(thread.rkey, 'reply with ok')
  assert.equal((await new SpaceRepo(agentSession, newSpace).list(NSID.message)).length, beforeMessages.length + 2)
  assert.equal((await oldRepo.list(NSID.message)).length, beforeMessages.length)

  // Already migrated: refused.
  await assert.rejects(migrateAuthority(state, name, false), /already belongs/)

  // Once the new space has moved on, pointing state back at the old one and re-running is refused.
  state.agents[name] = { ...legacy }
  saveState(state)
  await assert.rejects(migrateAuthority(state, name, true), /records the old one doesn't/)
  assert.equal(loadState().agents[name].space, oldSpace, 'a failed migration leaves state alone')
})
