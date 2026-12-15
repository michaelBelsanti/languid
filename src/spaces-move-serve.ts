// `languid serve` with LANGUID_SPACES_MOVE=export|import: the service doesn't start. It moves the
// installation's space data (src/spaces-move.ts) and then answers every request with a maintenance
// page (health checks pass), until the variable is removed and it starts again normally.
//
//   export: on the Spaces alpha PDS, read every space into <home>/spaces-move.
//   import: on the beta PDS (same accounts), make the spaces again and write the data back; rewrite
//           state.json's space URIs, the agents' public owner links, and drop the work index.
//
// Nothing else runs meanwhile, so nothing writes to the PDS and no OAuth token is refreshed twice.

import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { resolveRepo } from './atproto/identity.ts'
import { Session } from './atproto/xrpc.ts'
import { agentSpaceRef, knownAccounts } from './manager.ts'
import { atprotoProtocol, oauthKeysFromEnv, oauthOrigin, type OAuthProtocol } from './oauth.ts'
import { NSID, ownerSpaceRef } from './records.ts'
import { detectSpaceUriForm, isSpaceUri } from './space-uri.ts'
import { chatProof, chatProofSecret, validChatProof } from './chat-proof.ts'
import { exportSpaces, importSpaces, stateInNewForm, toNewForm, type MoveActor, type Resign } from './spaces-move.ts'
import { HostStore } from './host-store.ts'
import { home, loadState, previousSpacesOf, saveState, type State } from './state.ts'
import { getEnv } from './config.ts'

export const moveDir = () => path.join(home(), 'spaces-move')

/** Every account the installation acts as on its own PDS: password accounts, and OAuth sign-ins of owners and self agents. */
export async function moveActors(state: State, protocol: OAuthProtocol | undefined, log: (s: string) => void, missed: string[] = []): Promise<MoveActor[]> {
  const out: MoveActor[] = []
  const seen = new Set<string>()
  for (const a of knownAccounts(state)) {
    seen.add(a.did)
    try {
      out.push({ did: a.did, label: a.handle, session: await Session.login(state.pds, a.did, a.password) })
    } catch (e) {
      log(`can't sign in as ${a.handle}: ${e instanceof Error ? e.message : e}`)
    }
  }
  const signedIn = [
    ...Object.entries(state.owners ?? {}).map(([did, o]) => ({ did, label: o.handle })),
    ...Object.values(state.agents).filter((a) => a.self).map((a) => ({ did: a.agent.did, label: a.agent.handle })),
  ]
  const ours = new URL(state.pds).origin
  for (const { did, label } of signedIn) {
    if (seen.has(did)) continue
    seen.add(did)
    if (!protocol?.agent) {
      log(`no OAuth client: ${label} skipped`)
      continue
    }
    try {
      const at = await resolveRepo(did, state.pds)
      if (new URL(at.pds).origin !== ours) continue
      out.push({ did, label, session: await protocol.agent(did) })
    } catch (e) {
      log(`${label}: ${e instanceof Error ? e.message : e} (left for their next sign-in)`)
      missed.push(label)
    }
  }
  return out
}

/** The spaces the installation knows of, for accounts that can't list theirs: agents' (now, before and their eval holdouts) and owners'. */
export function knownSpaces(state: State): string[] {
  const out = new Set<string>()
  for (const e of [...Object.values(state.agents), ...Object.values(state.deletedAgents ?? {})]) {
    out.add(e.space)
    out.add(agentSpaceRef(e.owner, `${e.name}.holdout`))
  }
  for (const e of Object.values(state.agents)) for (const p of previousSpacesOf(e)) out.add(p)
  for (const did of [state.owner?.did, ...Object.keys(state.owners ?? {})]) if (did) out.add(ownerSpaceRef(did))
  return [...out].filter(isSpaceUri)
}

/**
 * Records the service signed bind their space URI and value in the proof: re-sign those whose proof
 * was valid in the alpha space (only those), for the agent whose space it is.
 */
export function resignFor(state: State): Resign {
  const secret = chatProofSecret(getEnv('LANGUID_SERVER_TOKEN') || state.serviceToken || '')
  const agentOf = new Map<string, string>()
  for (const e of [...Object.values(state.agents), ...Object.values(state.deletedAgents ?? {})]) agentOf.set(e.space, e.agent.did)
  return (old, next, collection, rkey) => {
    const agent = agentOf.get(old.space)
    if (!agent || !secret || typeof old.value.serviceProof !== 'string') return next.value
    if (!validChatProof(chatProof(secret, old.space, agent), collection, rkey, old.value)) return next.value
    const { serviceProof: _old, ...body } = next.value
    return { ...body, serviceProof: chatProof(secret, next.space, agent)(collection, rkey, body) }
  }
}

function protocolFor(state: State): OAuthProtocol | undefined {
  const url = getEnv('LANGUID_URL')
  const where = url ? oauthOrigin(url) : undefined
  if (!where || !('origin' in where)) return undefined
  return atprotoProtocol({
    origin: where.origin,
    loopback: where.loopback,
    dir: `${home()}/oauth`,
    resolver: state.pds,
    plc: getEnv('LANGUID_PLC'),
    allowHttp: state.pds.startsWith('http:'),
    keys: oauthKeysFromEnv(),
  })
}

/** Run one step of the move, then serve the maintenance page. */
export async function serveSpacesMove(mode: string, host: string, port: number) {
  const dir = moveDir()
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const lines: string[] = []
  const log = (s: string) => {
    const line = `${new Date().toISOString()} ${s}`
    lines.push(line)
    console.log(`spaces move: ${s}`)
    fs.appendFileSync(path.join(dir, 'log.txt'), `${line}\n`, { mode: 0o600 })
  }
  let status = 'running'
  const server = http.createServer((req, res) => {
    if (req.url === '/xrpc/_health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ maintenance: true, step: mode, status }))
    }
    res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'retry-after': '600' })
    res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Languid is being upgraded</title><body style="font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>Languid is being upgraded</h1><p>We’re moving to the atproto Spaces beta. Your agents and their memory are safe. Back in a few minutes.</p></body>')
  })
  server.listen(port, host)
  try {
    const state = loadState()
    const form = await detectSpaceUriForm(state.pds, { tries: 10 })
    const missed: string[] = []
    const actors = await moveActors(state, protocolFor(state), log, missed)
    log(`${mode}: ${actors.length} accounts, PDS ${state.pds} (${form})`)
    if (mode === 'export') {
      if (form !== 'alpha') throw new Error('the PDS is not a Spaces alpha: nothing to export')
      if (fs.existsSync(path.join(dir, 'imported.json'))) throw new Error(`${dir} was already imported; move it aside first`)
      const m = await exportSpaces(actors, dir, state.pds, log, knownSpaces(state))
      log(`exported ${m.spaces.length} spaces, ${m.repos.length} repos, ${m.repos.reduce((n, r) => n + r.records, 0)} records, ${Object.keys(m.blobTypes).length} blobs; skipped ${m.skipped.length} accounts`)
      // Their spaces would be lost with the alpha's tables: don't go on unless that's decided.
      const unread = [...missed, ...m.skipped.map((x) => x.label)]
      if (unread.length && getEnv('LANGUID_SPACES_MOVE_ALLOW_SKIP') !== '1') {
        throw new Error(`NOT SAFE TO MOVE THE PDS: ${unread.length} accounts couldn't be read (${unread.join(', ')}). Set LANGUID_SPACES_MOVE_ALLOW_SKIP=1 to accept losing their space data`)
      }
    } else if (mode === 'import') {
      if (form !== 'new') throw new Error('the PDS is not on the Spaces beta yet')
      // state.json as it was, for a rollback to the alpha.
      const before = path.join(dir, 'state.before-import.json')
      if (!fs.existsSync(before)) fs.copyFileSync(path.join(home(), 'state.json'), before)
      const report = await importSpaces(actors, dir, log, undefined, resignFor(state))
      log(`imported: ${JSON.stringify({ ...report, waiting: report.waiting.length, spacesWaiting: report.spacesWaiting.length })}`)
      // The agents' public owner links name their space.
      for (const entry of Object.values(state.agents)) {
        if (entry.self) continue
        const actor = actors.find((a) => a.did === entry.agent.did)
        if (!actor) continue
        const got = await actor.session.call('com.atproto.repo.getRecord', { params: { repo: entry.agent.did, collection: NSID.agentOwner, rkey: 'self' } }).catch((e) => {
          log(`spaces-move: getRecord agentOwner for ${entry.name} failed: ${e instanceof Error ? e.message : e}`)
          return undefined
        })
        const next = got && toNewForm(got.value)
        if (got && JSON.stringify(next) !== JSON.stringify(got.value)) {
          await actor.session.call('com.atproto.repo.putRecord', { body: { repo: entry.agent.did, collection: NSID.agentOwner, rkey: 'self', record: next } })
        }
      }
      // state.json, in the new form; chatAdmissions in host.sqlite too; the work index rebuilds itself.
      saveState(JSON.parse(stateInNewForm(JSON.stringify(loadState()))))
      const hostFile = path.join(home(), 'host.sqlite')
      if (fs.existsSync(hostFile)) {
        const hs = new HostStore(hostFile)
        try {
          hs.rewriteAdmissions((k, v) => [JSON.parse(stateInNewForm(JSON.stringify(k))), JSON.parse(stateInNewForm(JSON.stringify(v)))])
        } finally {
          hs.close()
        }
      }
      for (const f of ['work-index.sqlite', 'work-index.sqlite-wal', 'work-index.sqlite-shm']) fs.rmSync(path.join(home(), f), { force: true })
      fs.writeFileSync(path.join(dir, 'imported.json'), JSON.stringify({ at: new Date().toISOString(), ...report }, null, 1), { mode: 0o600 })
      log('state.json rewritten; remove LANGUID_SPACES_MOVE to start the service')
    } else {
      throw new Error(`LANGUID_SPACES_MOVE must be export or import, not ${mode}`)
    }
    status = 'done'
  } catch (e) {
    status = `failed: ${e instanceof Error ? e.message : e}`
    log(status)
  }
}
