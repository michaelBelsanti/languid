import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { agentLabel, allAgents, matchAgents, type AccountAgent } from '../src/agent-directory.ts'
import type { SavedLogin } from '../src/state.ts'

const login = (handle: string, did: string, url = 'https://languid.example'): SavedLogin => ({ handle, did, url, token: `tok-${did}` }) as SavedLogin
const me = login('cameron.stream', 'did:plc:me')
const voidAccount = login('void.comind.network', 'did:plc:void')
const agents: AccountAgent[] = [
  { name: 'me', handle: 'cameron.stream', login: me },
  { name: 'scout', handle: 'scout.languid.ai', login: me },
  { name: 'void', handle: 'void.comind.network', login: voidAccount },
  { name: 'scribe', handle: 'scout.example.org', login: voidAccount },
]

test('an agent is found by its full handle, an @handle, its name, or its handle\'s first word', () => {
  assert.deepEqual(matchAgents(agents, 'void.comind.network').map((a) => a.name), ['void'])
  assert.deepEqual(matchAgents(agents, '@Void.Comind.Network').map((a) => a.name), ['void'])
  assert.deepEqual(matchAgents(agents, 'void').map((a) => a.name), ['void'])
  assert.deepEqual(matchAgents(agents, 'scribe').map((a) => a.name), ['scribe'])
  assert.deepEqual(matchAgents(agents, 'nobody'), [])
})

test('a first word two agents share matches both, and an exact handle wins over first words', () => {
  assert.deepEqual(matchAgents(agents, 'scout').map((a) => a.handle), ['scout.languid.ai'])
  const noName = agents.map((a) => (a.name === 'scout' ? { ...a, name: 'scout-1' } : a))
  assert.deepEqual(matchAgents(noName, 'scout').map((a) => a.handle), ['scout.languid.ai', 'scout.example.org'])
})

test('the label names the account only when the agent is not the account itself', () => {
  assert.equal(agentLabel(agents[0]), 'cameron.stream')
  assert.equal(agentLabel(agents[3]), 'scout.example.org (void.comind.network)')
})

test('every signed-in account\'s agents, the current account first; one that does not answer is named, not fatal', async () => {
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization
    if (auth === 'Bearer tok-did:plc:me') return res.end(JSON.stringify({ agents: ['me', 'scout'], agentHandles: { me: 'cameron.stream', scout: 'scout.languid.ai' } }))
    if (auth === 'Bearer tok-did:plc:void') return res.end(JSON.stringify({ agents: ['void'] }))
    res.statusCode = 401
    res.end(JSON.stringify({ error: 'AuthRequired' }))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const a = login('cameron.stream', 'did:plc:me', url)
    const b = login('void.comind.network', 'did:plc:void', url)
    const lapsed = login('old.example', 'did:plc:old', url)
    const r = await allAgents([lapsed, a, b], b)
    // An older service without agentHandles: the name stands in for the handle.
    assert.deepEqual(r.agents.map((x) => `${x.login.handle}:${x.handle}`), ['void.comind.network:void', 'cameron.stream:cameron.stream', 'cameron.stream:scout.languid.ai'])
    assert.deepEqual(r.unreachable.map((l) => l.handle), ['old.example'])
  } finally {
    server.close()
  }
})
