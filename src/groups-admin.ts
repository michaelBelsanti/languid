// Running Languid's own group host (docs/context/runbook.md#group-host): set up and look after a group as
// the installation's ops account, which founds Languid's groups. Run where the service's state is (on the
// host machine: fly ssh console -a languid-nimbus -C "node /app/src/groups-admin.ts <command>"), so the
// ops account's password never leaves it. Writes as the group use a group token from the group host
// (org.atgrp.internal.getGroupAuth: the admin's service auth and a DPoP key of this run's own).
//
//   create <handle> <display name> [open|approval|invite]   start a group
//   role <group> <role> [--bot]                              a role with no group-wide grants and no canAssign
//   space <group> <type> <skey> <role:rw|r>...               a space, its policy granting each role read (r) or read and write (rw)
//   invite <group> <did> [message]                           an invite into that account's inbox space
//   assign <group> <did> <role,role>                         set a member's roles
//   post <group> <space> <text>                              a message as the ops account, in its own repo
//   show <group>                                             the group as the ops account sees it
//   whois <text>                                             owners and agents whose handle or name has <text> (DIDs, handles)

import crypto from 'node:crypto'
import { Session, xrpc } from './atproto/xrpc.ts'
import { SpaceRepo } from './atproto/space.ts'
import { formatSpaceUri } from './space-uri.ts'
import { loadState } from './state.ts'
import { getEnv } from './config.ts'
import { selfHosted } from './selfhost.ts'

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')
type Answer = Record<string, unknown> & { error?: string; message?: string; accessJwt?: string }
type Call = (nsid: string, opts?: { params?: Record<string, unknown>; body?: unknown }) => Promise<{ token: string }>

/** Act as the group at its host: a group token for one space, then DPoP-bound calls (getGroupAuth needs a nonce). */
export async function asGroup(hostUrl: string, hostDid: string, adminCall: Call, group: string, space: string) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const { kty, crv, x, y } = publicKey.export({ format: 'jwk' })
  let nonce: string | undefined
  const proof = (method: string, url: string, token?: string) => {
    const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: { kty, crv, x, y } }
    const payload = { jti: crypto.randomUUID(), htm: method, htu: url, iat: Math.floor(Date.now() / 1000), ...(nonce ? { nonce } : {}), ...(token ? { ath: b64(crypto.createHash('sha256').update(token).digest()) } : {}) }
    const input = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(payload))}`
    return `${input}.${b64(crypto.sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' }))}`
  }
  const send = async (nsid: string, body: unknown, auth: (url: string) => Record<string, string>) => {
    const url = `${hostUrl}/xrpc/${nsid}`
    for (let i = 0; ; i++) {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...auth(url) }, body: JSON.stringify(body) })
      const n = res.headers.get('dpop-nonce')
      const data = (await res.json().catch(() => ({}))) as Answer
      if (n) nonce = n
      if (!res.ok && data.error === 'use_dpop_nonce' && i === 0) continue
      if (!res.ok) throw new Error(`${nsid}: ${res.status} ${data.error} ${data.message}`)
      return data
    }
  }
  const lxm = 'org.atgrp.internal.getGroupAuth'
  let accessJwt: string | undefined
  for (let i = 0; i < 2 && !accessJwt; i++) {
    const { token } = await adminCall('com.atproto.server.getServiceAuth', { params: { aud: hostDid, lxm } })
    try {
      accessJwt = (await send(lxm, { group, space }, (url) => ({ authorization: `Bearer ${token}`, dpop: proof('POST', url) }))).accessJwt
    } catch (e) {
      if (i === 1 || !/nonce/.test(String(e))) throw e
    }
  }
  return (nsid: string, body: Record<string, unknown>) => send(nsid, body, (url) => ({ authorization: `DPoP ${accessJwt}`, dpop: proof('POST', url, accessJwt) }))
}

async function main(argv: string[]) {
  const [cmd, ...args] = argv
  const state = loadState()
  // languid.ai's group host by default; a self-hosted install names its own.
  const host = getEnv('LANGUID_GROUP_HOST')?.trim() || (selfHosted() ? '' : 'https://languid-groups.fly.dev')
  if (cmd === 'whois') {
    const q = (args[0] ?? '').toLowerCase()
    if (!q) throw new Error('whois <text>')
    for (const a of Object.values(state.agents)) {
      if (a.name.toLowerCase().includes(q) || a.agent.handle.toLowerCase().includes(q)) console.log(`agent ${a.name} ${a.agent.handle} ${a.agent.did} owner ${a.owner ?? state.owner?.did}`)
    }
    for (const [did, o] of Object.entries(state.owners ?? {})) {
      const handle = (o as { handle?: string }).handle ?? ''
      if (handle.toLowerCase().includes(q) || did.includes(q)) console.log(`owner ${handle} ${did}`)
    }
    return
  }
  if (!state.ops) throw new Error('this installation has no ops account')
  if (!host) throw new Error('set LANGUID_GROUP_HOST to your group host, like https://groups.example.com')
  const ops = await Session.login(state.pds, state.ops.did, state.ops.password)
  const opsCall: Call = (nsid, opts) => ops.call(nsid, opts)
  const described = await xrpc(host, 'com.atproto.server.describeServer')
  const hostDid = described.did as string
  const asMe = async (nsid: string, body?: unknown, params?: Record<string, string>) => {
    const { token } = await ops.call('com.atproto.server.getServiceAuth', { params: { aud: hostDid, lxm: nsid } })
    return xrpc(host, nsid, { headers: { authorization: `Bearer ${token}` }, ...(body !== undefined ? { body } : {}), ...(params ? { params } : {}) })
  }
  const members = (group: string) => formatSpaceUri({ spaceDid: group, spaceType: 'org.atgrp.members', skey: 'self' }, 'new')
  const now = () => new Date().toISOString()
  const out = (v: unknown) => console.log(JSON.stringify(v, null, 2))

  if (cmd === 'create') {
    const [handle, displayName, joinPolicy = 'approval'] = args
    if (!handle || !displayName) throw new Error('create <handle> <display name> [open|approval|invite]')
    return out(await asMe('org.atgrp.internal.createGroup', { handle, displayName, joinPolicy, metaPublicRead: true }))
  }
  const group = args[0]
  if (!group?.startsWith('did:')) throw new Error(`${cmd ?? '(none)'} needs the group's DID`)
  if (cmd === 'role') {
    const [, role, flag] = args
    const write = await asGroup(host, hostDid, opsCall, group, members(group))
    return out(await write('com.atproto.space.putRecord', { space: members(group), repo: group, collection: 'org.atgrp.role', rkey: role, record: { $type: 'org.atgrp.role', displayName: role.charAt(0).toUpperCase() + role.slice(1), ...(flag === '--bot' ? { bot: true } : {}), permissions: [], canAssign: [] } }))
  }
  if (cmd === 'space') {
    const [, spaceType, skey, ...grants] = args
    if (!spaceType || !skey || !grants.length) throw new Error('space <group> <type> <skey> <role:rw|r>...')
    const space = formatSpaceUri({ spaceDid: group, spaceType, skey }, 'new')
    const policy = { $type: 'org.atgrp.policy', grants: grants.map((g) => { const [role, access] = g.split(':'); return { role, read: true, write: access === 'rw' } }) }
    const write = await asGroup(host, hostDid, opsCall, group, space)
    return out(await write('com.atproto.space.createSpace', { spaceType, skey, policy }))
  }
  if (cmd === 'invite') {
    const [, did, ...message] = args
    const inbox = formatSpaceUri({ spaceDid: did, spaceType: 'org.atgrp.inbox', skey: 'self' }, 'new')
    const write = await asGroup(host, hostDid, opsCall, group, inbox)
    return out(await write('com.atproto.space.createRecord', { space: inbox, repo: group, collection: 'org.atgrp.invite', record: { $type: 'org.atgrp.invite', ...(message.length ? { message: message.join(' ') } : {}), createdAt: now() } }))
  }
  if (cmd === 'assign') {
    const [, did, roles] = args
    const write = await asGroup(host, hostDid, opsCall, group, members(group))
    return out(await write('com.atproto.space.putRecord', { space: members(group), repo: group, collection: 'org.atgrp.membership', rkey: did, record: { $type: 'org.atgrp.membership', roles: roles.split(','), createdAt: now() } }))
  }
  if (cmd === 'post') {
    const [, space, ...text] = args
    return out(await new SpaceRepo(ops, space).create('ai.languid.group.message', { text: text.join(' '), createdAt: now() }))
  }
  if (cmd === 'show') return out(await asMe('org.atgrp.internal.getGroup', undefined, { group }))
  throw new Error(`unknown command ${cmd}`)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
