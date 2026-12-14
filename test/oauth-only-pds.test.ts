// A PDS that takes only OAuth (vlpds): it refuses createSession for the owner (401 OAuthRequired) and every password
// session on a space method (403 InsufficientScope). The installation owner is bound with no password, the service
// acts as them only through their OAuth sign-in, and an agent account Languid makes there fails with the PDS's own error.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const OWNER = { did: 'did:plc:oauthowner000000000000000', handle: 'owner.test' }
const AGENT_DID = 'did:plc:madeagent0000000000000000'
/** The agent space URI the service expects back from createSpace (set once manager.ts is loaded). */
let spaceRef: (did: string, name: string) => string = () => ''

/** The mock PDS: each call it answered, by method and the credential it came with. */
function oauthOnlyPds() {
  const calls: { nsid: string; auth: string; body?: Record<string, string> }[] = []
  const spaces = new Set<string>()
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const nsid = url.pathname.replace(/^\/xrpc\//, '')
    let text = ''
    for await (const chunk of req) text += chunk
    const body = text ? JSON.parse(text) : undefined
    const auth = req.headers.authorization ?? ''
    calls.push({ nsid, auth, body })
    const send = (status: number, out: object) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(out))
    }
    const password = auth === 'Bearer password-session'
    const oauth = auth === 'Bearer oauth'
    switch (nsid) {
      case 'com.atproto.server.describeServer':
        return send(200, { availableUserDomains: ['.test'] })
      case 'com.atproto.identity.resolveHandle':
        return url.searchParams.get('handle') === OWNER.handle ? send(200, { did: OWNER.did }) : send(400, { error: 'InvalidRequest', message: 'Unable to resolve handle' })
      case 'com.atproto.repo.describeRepo':
        return url.searchParams.get('repo') === OWNER.did ? send(200, { did: OWNER.did, handle: OWNER.handle, handleIsCorrect: true }) : send(400, { error: 'RepoNotFound' })
      case 'com.atproto.server.createSession':
        if (body?.identifier === OWNER.did || body?.identifier === OWNER.handle) return send(401, { error: 'OAuthRequired', message: 'This account signs in with OAuth only' })
        return send(200, { did: body.identifier, handle: 'made.test', accessJwt: 'password-session', refreshJwt: 'refresh' })
      case 'com.atproto.server.createInviteCode':
        return send(200, { code: 'invite' })
      case 'com.atproto.server.createAccount':
        return send(200, { did: AGENT_DID, handle: body.handle })
      case 'com.atproto.admin.deleteAccount':
        return send(200, {})
      default:
        if (nsid.startsWith('com.atproto.space.') || nsid.startsWith('com.atproto.memberspace.')) {
          if (password) return send(403, { error: 'InsufficientScope', message: 'space data needs an OAuth session' })
          if (!oauth) return send(401, { error: 'AuthRequired' })
          const space = url.searchParams.get('space') ?? body?.space
          if (nsid === 'com.atproto.space.getSpace') return spaces.has(space) ? send(200, { space }) : send(400, { error: 'SpaceNotFound', message: 'no such space' })
          if (nsid === 'com.atproto.space.createSpace') {
            const made = spaceRef(OWNER.did, body.skey)
            spaces.add(made)
            return send(200, { space: made })
          }
          return send(200, {})
        }
        return send(501, { error: 'MethodNotImplemented' })
    }
  })
  return { server, calls }
}

test('an OAuth-only PDS: the owner is bound without a password, acted for by OAuth, and a made agent fails with the PDS error', async (t) => {
  const { server, calls } = oauthOnlyPds()
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const pds = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-oauth-only-'))
  const saved = { home: process.env.LANGUID_HOME, admin: process.env.LANGUID_PDS_ADMIN_PASSWORD }
  process.env.LANGUID_HOME = home
  process.env.LANGUID_PDS_ADMIN_PASSWORD = 'admin'
  t.after(() => {
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
    for (const [k, v] of [['LANGUID_HOME', saved.home], ['LANGUID_PDS_ADMIN_PASSWORD', saved.admin]] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })
  const { loadState } = await import('../src/state.ts')
  const m = await import('../src/manager.ts')
  spaceRef = m.agentSpaceRef
  const { xrpc } = await import('../src/atproto/xrpc.ts')
  const state = loadState()
  state.pds = pds

  // `languid init --existing` with no password: no createSession, and no password kept.
  const owner = await m.bindOwner(state, `@${OWNER.handle.toUpperCase()}`)
  assert.deepEqual(owner, OWNER)
  assert.equal(loadState().owner?.password, undefined, 'no password is saved')
  assert.equal(calls.filter((c) => c.nsid === 'com.atproto.server.createSession').length, 0)
  await assert.rejects(m.bindOwner(state, 'someone-else.test'), /already has owner owner\.test/)
  // The password path is refused by this PDS, with its own error.
  await assert.rejects(m.adoptOwner({ ...state, owner: undefined }, OWNER.handle, 'hunter2'), /OAuthRequired.*OAuth only/s)

  const afterPassword = calls.length
  // Without the service's sign-in, there is no way to act as the owner, and the message says where to go.
  m.setOwnerSignIn(undefined)
  await assert.rejects(m.installationAuthority(state), /owner\.test signs in with OAuth/)
  // With it, the owner acts through OAuth, never a password.
  const asked: string[] = []
  m.setOwnerSignIn(async (did) => {
    asked.push(did)
    return (nsid, opts = {}) => xrpc(pds, nsid, { ...opts, headers: { authorization: 'Bearer oauth' } })
  })
  t.after(() => m.setOwnerSignIn(undefined))
  const authority = await m.installationAuthority(state)
  assert.equal(authority.did, OWNER.did)
  assert.deepEqual(asked, [OWNER.did])
  assert.ok(!m.knownAccounts(state).some((a) => a.did === OWNER.did), "an OAuth owner's account isn't one this installation made")

  // An agent account made on this PDS can't use Spaces with its password: refused before the agent is saved,
  // with the PDS's own error, and the account is deleted again.
  await assert.rejects(m.createAgent(state, 'scout', { model: { provider: 'faux', model: 'faux' } }), (e: Error) => {
    assert.match(e.message, /refused the new agent's password sign-in for Spaces/)
    assert.match(e.message, /InsufficientScope space data needs an OAuth session/)
    assert.match(e.message, /Your account or Another account/)
    return true
  })
  assert.equal(loadState().agents.scout, undefined, 'no agent is saved')
  assert.ok(calls.some((c) => c.nsid === 'com.atproto.admin.deleteAccount' && c.body?.did === AGENT_DID), 'the account is deleted')
  assert.ok(calls.some((c) => c.nsid === 'com.atproto.space.createSpace' && c.auth === 'Bearer oauth'), 'the space was made through OAuth')
  assert.ok(!calls.slice(afterPassword).some((c) => c.nsid === 'com.atproto.server.createSession' && (c.body?.identifier === OWNER.did || c.body?.identifier === OWNER.handle)), 'never a password sign-in as the owner')
})

test('refusesPasswordSessions: only the PDS answers that mean OAuth only', async () => {
  const { XrpcError } = await import('../src/atproto/xrpc.ts')
  const { refusesPasswordSessions } = await import('../src/manager.ts')
  assert.equal(refusesPasswordSessions(new XrpcError('com.atproto.space.getSpace', 403, 'InsufficientScope', 'x')), true)
  assert.equal(refusesPasswordSessions(new XrpcError('com.atproto.server.createSession', 401, 'OAuthRequired', 'x')), true)
  assert.equal(refusesPasswordSessions(new XrpcError('com.atproto.space.getSpace', 400, 'SpaceNotFound', 'x')), false)
  assert.equal(refusesPasswordSessions(new XrpcError('com.atproto.space.getSpace', 403, 'Forbidden', 'x')), false)
  assert.equal(refusesPasswordSessions(new Error('InsufficientScope')), false)
})

test('an OAuth-only PDS refuses the ops account: the ops space says so once, then fails fast and quietly', async (t) => {
  const { server, calls } = oauthOnlyPds()
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const pds = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const { Session } = await import('../src/atproto/xrpc.ts')
  const { OpsLog, OpsSpace, opsSpaceOff } = await import('../src/ops.ts')
  const { SiteVisitors } = await import('../src/site-traffic.ts')
  const { SystemNote } = await import('../src/system-note.ts')

  // The ops account is one Languid made, signed in with its password (manager.ts opsAuthority).
  const lines: string[] = []
  const log = (line: string) => lines.push(line)
  const space = new OpsSpace({ account: async () => new Session(pds, { did: 'did:plc:ops', handle: 'ops.test', accessJwt: 'password-session', refreshJwt: '' }), readers: () => [], log })
  const ops = new OpsLog(() => space.open(), log)
  const traffic = new SiteVisitors({ store: () => space.open(), log })
  const note = new SystemNote(() => space.open(), () => 'built in', log)

  for (let minute = 0; minute < 5; minute++) {
    ops.event({ level: 'error', kind: 'other', message: `tick ${minute}` })
    await ops.flush()
    await traffic.flush()
    await note.load(true)
  }
  await assert.rejects(space.open(), (e: unknown) => opsSpaceOff(e) && /InsufficientScope/.test((e as Error).message))
  assert.equal(calls.filter((c) => c.nsid === 'com.atproto.space.getSpace').length, 1, 'the PDS is asked once, not every flush')
  assert.equal(lines.length, 1, `one line, not one a minute: ${lines.join(' | ')}`)
  assert.match(lines[0], /ops space is off: the PDS refuses the ops account's password sign-in for Spaces/)
})
