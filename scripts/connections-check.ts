// Checks each Connection's MCP server (src/connections.ts) against the internet: it answers `initialize`, and
// its sign-in is the one the catalog says. `oauth` needs a 401 whose authorization server takes a Client ID
// Metadata Document or dynamic registration; `none` answers without one; `token` turns us away (401).
// Run before adding or changing an entry: `just connections-check`. Exits 1 if any entry disagrees.

import { CONNECTIONS } from '../src/connections.ts'

const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'languid-connections-check', version: '1' } } }
const json = (u: string) =>
  fetch(u, { signal: AbortSignal.timeout(10_000) })
    .then((r) => (r.ok ? (r.json() as Promise<Record<string, unknown>>) : undefined))
    .catch((e: unknown) => {
      // Metadata that isn't there is an answer here: the next place is tried.
      console.log(`     (${u}: ${e instanceof Error ? e.message : e})`)
      return undefined
    })

async function signIn(url: string, www: string): Promise<{ dcr: boolean; cimd: boolean }> {
  const u = new URL(url)
  const named = /resource_metadata="([^"]+)"/.exec(www)?.[1]
  const pr = (named && (await json(named))) || (await json(new URL(`/.well-known/oauth-protected-resource${u.pathname.replace(/\/$/, '')}`, u).href)) || (await json(new URL('/.well-known/oauth-protected-resource', u).href))
  const servers = pr?.authorization_servers
  const as = new URL(Array.isArray(servers) && typeof servers[0] === 'string' ? servers[0] : u.origin)
  const path = as.pathname === '/' ? '' : as.pathname
  const meta = (await json(`${as.origin}/.well-known/oauth-authorization-server${path}`)) ?? (await json(`${as.origin}/.well-known/openid-configuration${path}`))
  return { dcr: !!meta?.registration_endpoint, cimd: meta?.client_id_metadata_document_supported === true }
}

let bad = 0
for (const c of CONNECTIONS) {
  if (c.kind !== 'mcp' || !c.url) continue
  let line: string
  let ok: boolean
  try {
    const r = await fetch(c.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify(INIT),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    })
    await r.body?.cancel()
    if (r.status === 401) {
      const s = await signIn(c.url, r.headers.get('www-authenticate') ?? '')
      line = `401, ${s.cimd ? 'CIMD' : s.dcr ? 'DCR' : 'no automatic registration'}`
      ok = c.auth === 'oauth' ? s.cimd || s.dcr : c.auth === 'token'
    } else {
      line = `${r.status}`
      ok = r.ok && c.auth === 'none'
    }
  } catch (e) {
    line = `no answer: ${e instanceof Error ? e.message : e}`
    ok = false
  }
  if (!ok) bad++
  console.log(`${ok ? 'ok  ' : 'BAD '} ${c.id.padEnd(12)} ${c.auth.padEnd(6)} ${line}`)
}
if (bad) {
  console.log(`${bad} Connection${bad === 1 ? '' : 's'} disagree with the catalog.`)
  process.exit(1)
}
