// Free agents on Languid's PDS; agents whose accounts Languid doesn't host are free. Needs no dev stack.
// These tests run with one free agent; the service's default is 5 (Cameron, 2026-11-26) until he lowers it.
process.env.LANGUID_FREE_HOSTED_AGENTS = '1'

import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })

const entry = (name: string, owner: string, extra: { self?: true; linked?: true; pds?: string } = {}) => ({
  name,
  owner,
  agent: { handle: `${name}.test`, did: `did:plc:${name}`, password: 'x' },
  space: `at://${owner}/space/ai.languid.space.agent/${name}`,
  ...extra,
})

test('the free allowance counts only agents whose accounts Languid hosts', async () => {
  const { agentRefusal, hostedAgentsOf, hostedHere } = await import('../src/agent-tier.ts')
  const pds = 'https://pds.languid.ai'
  const state = {
    pds,
    agents: {
      made: entry('made', 'did:plc:carol'),
      own: entry('own', 'did:plc:carol', { self: true, pds: 'https://pds.languid.ai' }),
      linkedHere: entry('linkedHere', 'did:plc:carol', { self: true, linked: true, pds: 'https://pds.languid.ai/' }),
      linkedThere: entry('linkedThere', 'did:plc:carol', { self: true, linked: true, pds: 'https://carol.example' }),
      dave: entry('dave', 'did:plc:dave'),
    },
  }
  // Made by Languid, or an account they own on Languid's PDS: hosted. Their own account, or one elsewhere: not.
  assert.deepEqual(hostedAgentsOf(state, 'did:plc:carol'), ['made', 'linkedHere'])
  assert.equal(hostedHere(state.agents.own, pds), false)
  assert.equal(hostedHere(state.agents.linkedThere, pds), false)
  assert.deepEqual(hostedAgentsOf(state, 'did:plc:erin'), [])

  // A first agent is free; a second on this PDS is refused until paid agents open.
  assert.equal(agentRefusal({ hosted: 0, total: 0, free: 1, max: 5 }), undefined)
  const second = agentRefusal({ hosted: 1, total: 1, free: 1, max: 5 })
  assert.equal(second?.status, 402)
  assert.equal(second?.error, 'FreeAgentLimit')
  assert.match(second!.message, /first agent on Languid is free/)
  assert.doesNotMatch(second!.message, /\bits?\b/i, 'never calls an agent "it"')
  // An agent Languid won't host is never refused for the free count, only for the cap.
  assert.equal(agentRefusal({ hosted: 1, total: 1, free: 1, max: 5, hostedHere: false }), undefined)
  assert.equal(agentRefusal({ hosted: 1, total: 5, free: 1, max: 5, hostedHere: false })?.error, 'AgentLimit')
  // Agents elsewhere (total > hosted) don't use up the free one, but still count toward the cap.
  assert.equal(agentRefusal({ hosted: 0, total: 3, free: 1, max: 5 }), undefined)
  assert.equal(agentRefusal({ hosted: 0, total: 5, free: 1, max: 5 })?.error, 'AgentLimit')
  // A raised allowance (LANGUID_FREE_HOSTED_AGENTS) lets more through.
  assert.equal(agentRefusal({ hosted: 2, total: 2, free: 3, max: 5 }), undefined)
  assert.match(agentRefusal({ hosted: 3, total: 3, free: 3, max: 5 })!.message, /first 3 agents/)
})

test('a second agent on Languid is refused in the browser and over XRPC; existing ones stay', async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-tier-'))
  const { loadState, saveState } = await import('../src/state.ts')
  const { createService } = await import('../src/server.ts')
  const { hashToken } = await import('../src/hub.ts')

  const alice = { handle: 'alice.test', did: 'did:plc:alicealicealicealiceali' }
  const carol = { handle: 'carol.test', did: 'did:plc:carolcarolcarolcarolcar' }
  const dave = { handle: 'dave.test', did: 'did:plc:davedavedavedavedavedav' }
  const carolWeb = `lgs_${'c'.repeat(43)}`
  const carolCli = `lgs_${'C'.repeat(43)}`
  const daveCli = `lgs_${'d'.repeat(43)}`
  const session = (who: { did: string; handle: string }, kind?: 'web') => ({
    did: who.did,
    handle: who.handle,
    ...(kind ? { kind } : {}),
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })
  saveState({
    pds: 'http://127.0.0.1:9',
    owner: { ...alice, password: 'unused' },
    // Carol made two agents before the free tier: both stay hers.
    agents: { 'carol-one': entry('carol-one', carol.did), 'carol-two': entry('carol-two', carol.did) },
    // Dave deleted his only agent: deleted ones don't use up the free one.
    deletedAgents: {
      'dave-gone': { ...entry('dave-gone', dave.did), deletedAt: new Date().toISOString(), purgeAfter: new Date(Date.now() + 86_400_000).toISOString() },
    },
    sessions: {
      [hashToken(carolWeb)]: session(carol, 'web'),
      [hashToken(carolCli)]: session(carol),
      [hashToken(daveCli)]: session(dave),
    },
  } as never)

  const oauth = {
    metadata: () => ({ client_id: 'fake' }),
    authorize: async () => new URL('https://pds.invalid/'),
    callback: async () => ({ did: alice.did, state: null }),
    act: async () => async (nsid: string): Promise<never> => {
      throw new Error(`unexpected ${nsid}`)
    },
    forget: async () => undefined,
  }
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const svc = createService({ host: '127.0.0.1', port, token: 'install-token', url, oauth: oauth as never, limits: false })
  await svc.listen()
  t.after(async () => {
    await svc.close()
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })

  // CLI and MCP clients get 402 FreeAgentLimit, and the PDS is never asked.
  const create = (token: string, name: string) =>
    fetch(`${url}/xrpc/ai.languid.agent.create`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    })
  const refused = await create(carolCli, 'carol-three')
  assert.equal(refused.status, 402)
  const body = await refused.json()
  assert.equal(body.error, 'FreeAgentLimit')
  assert.match(body.message, /first agent on Languid is free/)
  assert.deepEqual(Object.keys(loadState().agents).sort(), ['carol-one', 'carol-two'], 'existing agents are kept')

  // Dave passes the free check: creation goes on to the PDS (unreachable here) and fails there, not on the limit.
  const daves = await create(daveCli, 'dave-new')
  assert.notEqual(daves.status, 402)
  assert.notEqual((await daves.json()).error, 'FreeAgentLimit')

  // The browser: New agent says so up front, with no form, and a POST lands back there with the reason.
  const cookie = `languid_session=${carolWeb}`
  const pageRes = await fetch(`${url}/agents/new`, { headers: { cookie } })
  assert.equal(pageRes.status, 200)
  const html = await pageRes.text()
  assert.match(html, /first agent on Languid is free/)
  assert.doesNotMatch(html, /id="new-agent"/)
  const post = await fetch(`${url}/agents/new`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie, origin: url, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'carol-three' }),
  })
  assert.equal(post.status, 303)
  assert.match(decodeURIComponent(post.headers.get('location') ?? ''), /first agent on Languid is free/)
})

test('the CLI shows the free agent limit as its sentence', async () => {
  const { describeError } = await import('../src/cli-errors.ts')
  const { XrpcError } = await import('../src/atproto/xrpc.ts')
  const text = 'Your first agent on Languid is free. More agents will be paid, and that isn’t open yet.'
  assert.equal(describeError(new XrpcError('ai.languid.agent.create', 402, 'FreeAgentLimit', text)), text)
})

test('Familiars: where they are paid, a new one needs a free one from before or a seat', async () => {
  const { agentRefusal, grandfatherFamiliars } = await import('../src/agent-tier.ts')
  // New owner, no seats: refused with the price, whatever the free count says.
  const none = agentRefusal({ hosted: 0, total: 0, free: 5, max: 5, familiars: { free: 0, seats: 0 } })
  assert.equal(none?.error, 'FamiliarPlan')
  assert.equal(none?.status, 402)
  assert.match(none!.message, /\$10 a month/)
  assert.equal(agentRefusal({ hosted: 0, total: 0, free: 5, max: 5, familiars: { free: 0, seats: 1 } }), undefined)
  assert.equal(agentRefusal({ hosted: 2, total: 2, free: 5, max: 5, familiars: { free: 2, seats: 1 } }), undefined)
  assert.equal(agentRefusal({ hosted: 3, total: 3, free: 5, max: 5, familiars: { free: 2, seats: 1 } })?.error, 'FamiliarPlan')
  // Their own account is never a Familiar; the cap still holds.
  assert.equal(agentRefusal({ hosted: 0, total: 0, free: 0, max: 5, hostedHere: false, familiars: { free: 0, seats: 0 } }), undefined)
  assert.equal(agentRefusal({ hosted: 0, total: 5, free: 0, max: 5, familiars: { free: 0, seats: 9 } })?.error, 'AgentLimit')

  // Once: owners keep the Familiars they have free.
  const pds = 'https://pds.languid.ai'
  const state = {
    pds,
    agents: { a: entry('a', 'did:plc:carol'), b: entry('b', 'did:plc:carol'), own: entry('own', 'did:plc:dave', { self: true, pds }) } as Record<string, ReturnType<typeof entry>>,
    owners: { 'did:plc:carol': {}, 'did:plc:dave': {}, 'did:plc:erin': {} } as Record<string, { freeFamiliars?: number }>,
    familiarsFrom: undefined as string | undefined,
  }
  assert.equal(grandfatherFamiliars(state, new Date('2026-12-03T21:00:00Z')), true)
  assert.equal(state.owners['did:plc:carol'].freeFamiliars, 2)
  assert.equal(state.owners['did:plc:dave'].freeFamiliars, undefined)
  assert.equal(state.familiarsFrom, '2026-12-03T21:00:00.000Z')
  state.agents.c = entry('c', 'did:plc:carol')
  assert.equal(grandfatherFamiliars(state), false)
  assert.equal(state.owners['did:plc:carol'].freeFamiliars, 2)
})

test('a Familiar plan that ended pauses the Familiars beyond the free ones, newest first', async () => {
  const { pausedFamiliars } = await import('../src/agent-tier.ts')
  const pds = 'https://pds.languid.ai'
  const state = {
    pds,
    agents: { old: entry('old', 'did:plc:carol'), own: entry('own', 'did:plc:carol', { self: true, pds }), paid1: entry('paid1', 'did:plc:carol'), paid2: entry('paid2', 'did:plc:carol') } as Record<string, ReturnType<typeof entry>>,
  }
  assert.deepEqual(pausedFamiliars(state, 'did:plc:carol', { free: 1, seats: 0 }), ['paid1', 'paid2'])
  assert.deepEqual(pausedFamiliars(state, 'did:plc:carol', { free: 1, seats: 1 }), ['paid2'])
  assert.deepEqual(pausedFamiliars(state, 'did:plc:carol', { free: 1, seats: 2 }), [])
  // Their own account never pauses.
  assert.deepEqual(pausedFamiliars(state, 'did:plc:carol', { free: 0, seats: 0 }), ['old', 'paid1', 'paid2'])
})
