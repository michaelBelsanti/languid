// Signing in to a remote MCP server with OAuth, as the MCP authorization spec lays out.
//
//   1. Discovery: the server's 401 names its Protected Resource Metadata (RFC 9728) in
//      WWW-Authenticate resource_metadata, or it's at the well-known path; that names the
//      authorization server, whose metadata comes from RFC 8414 or OpenID discovery. A server with
//      no resource metadata (older ones) is its own authorization server.
//   2. Client identity, in order: a Client ID Metadata Document (Languid's client_id is the URL of
//      the document it serves), Dynamic Client Registration (application_type "web"), or a client id
//      and secret the owner pastes in.
//   3. Authorization code with PKCE (S256), the resource indicator (RFC 8707) on every request, a
//      state the service ties to the signed-in owner, and the iss response parameter (RFC 9207)
//      checked when the server sends it or says it does.
//   4. Tokens are refreshed on the host when they expire or the server answers 401.
//
// Every metadata, registration and token request goes through the caller's fetch, which on the host
// is the SSRF-guarded one (src/mcp-net.ts). Nothing here stores tokens: src/mcp-host.ts seals them.

import crypto from 'node:crypto'
import type { McpFetch } from './mcp-client.ts'
import { fetchJson } from './mcp-net.ts'

export interface AuthServerMeta {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  registration_endpoint?: string
  code_challenge_methods_supported?: string[]
  client_id_metadata_document_supported?: boolean
  authorization_response_iss_parameter_supported?: boolean
  scopes_supported?: string[]
  token_endpoint_auth_methods_supported?: string[]
}

export interface Discovery {
  /** The resource the token is for (RFC 8707): the resource metadata's `resource`, else the server URL. */
  resource: string
  as: AuthServerMeta
  /** Scopes to ask for: the 401's scope, else what the resource metadata lists. */
  scope?: string
}

export class OAuthError extends Error {
  /** The OAuth error code the server answered with (invalid_grant…), when there was one: safe to log. */
  code?: string
}

/** The parameters of a Bearer WWW-Authenticate header. */
export function parseWwwAuthenticate(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header) return out
  const re = /([a-zA-Z_][\w-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g
  for (let m: RegExpExecArray | null; (m = re.exec(header)); ) out[m[1].toLowerCase()] = (m[2] ?? m[3]).replace(/\\(.)/g, '$1')
  return out
}

/** The resource identifier for a server URL: no fragment, no query, no trailing slash on a bare host. */
export function canonicalResource(url: string): string {
  const u = new URL(url)
  u.hash = ''
  u.search = ''
  const s = u.toString()
  return u.pathname === '/' ? s.replace(/\/$/, '') : s
}

/** Well-known URLs to try, path-inserted first (RFC 8414 section 3.1 / RFC 9728 section 3.1). */
function wellKnown(base: string, suffix: string): string[] {
  const u = new URL(base)
  const path = u.pathname.replace(/\/$/, '')
  return [...new Set([...(path ? [`${u.origin}/.well-known/${suffix}${path}`] : []), `${u.origin}/.well-known/${suffix}`])]
}

/** The authorization server's metadata, checked: its issuer must be the one asked for. */
export async function authServerMeta(f: McpFetch, issuer: string): Promise<AuthServerMeta> {
  const u = new URL(issuer)
  const path = u.pathname.replace(/\/$/, '')
  const tries = [
    ...wellKnown(issuer, 'oauth-authorization-server'),
    ...(path ? [`${u.origin}/.well-known/openid-configuration${path}`, `${u.origin}${path}/.well-known/openid-configuration`] : [`${u.origin}/.well-known/openid-configuration`]),
  ]
  for (const url of tries) {
    const r = await fetchJson(f, url).catch((e) => {
      console.warn(`mcp-oauth: protected resource metadata ${url} failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    const m = r?.status === 200 ? r.json : undefined
    if (!m || typeof m !== 'object') continue
    if (typeof m.issuer !== 'string' || m.issuer.replace(/\/$/, '') !== issuer.replace(/\/$/, '')) throw new OAuthError(`the authorization server's metadata names a different issuer (${String(m.issuer).slice(0, 100)})`)
    if (typeof m.authorization_endpoint !== 'string' || typeof m.token_endpoint !== 'string') throw new OAuthError('the authorization server\'s metadata has no authorization or token endpoint')
    for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint'] as const) {
      if (m[k] !== undefined && !/^https:\/\//.test(String(m[k])) && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(String(m[k]))) throw new OAuthError(`the authorization server's ${k} is not https`)
    }
    return m as AuthServerMeta
  }
  throw new OAuthError(`couldn't find the authorization server's metadata at ${u.host}`)
}

/** Find the server's authorization server, from its 401's WWW-Authenticate header (if any). */
export async function discover(f: McpFetch, serverUrl: string, wwwAuthenticate?: string): Promise<Discovery> {
  const params = parseWwwAuthenticate(wwwAuthenticate)
  const tries = params.resource_metadata ? [params.resource_metadata] : wellKnown(serverUrl, 'oauth-protected-resource')
  let prm: any
  for (const url of tries) {
    const r = await fetchJson(f, url).catch((e) => {
      console.warn(`mcp-oauth: authorization server metadata ${url} failed: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    if (r?.status === 200 && r.json && typeof r.json === 'object') {
      prm = r.json
      break
    }
  }
  const fallback = canonicalResource(serverUrl)
  if (!prm) {
    // No resource metadata: the server's own origin is its authorization server (MCP 2025-03-26).
    const as = await authServerMeta(f, new URL(serverUrl).origin)
    return { resource: fallback, as, ...(params.scope ? { scope: params.scope } : {}) }
  }
  const resource = typeof prm.resource === 'string' ? prm.resource : fallback
  // The metadata must be about this server (RFC 9728 section 3.3).
  if (canonicalResource(resource) !== fallback && !fallback.startsWith(canonicalResource(resource))) throw new OAuthError(`the server's resource metadata is for ${String(resource).slice(0, 100)}, not this server`)
  const servers = Array.isArray(prm.authorization_servers) ? prm.authorization_servers.filter((s: unknown) => typeof s === 'string') : []
  if (!servers.length) throw new OAuthError('the server\'s resource metadata names no authorization server')
  const as = await authServerMeta(f, servers[0])
  const scope = params.scope ?? (Array.isArray(prm.scopes_supported) ? prm.scopes_supported.filter((s: unknown) => typeof s === 'string').join(' ') : undefined)
  return { resource, as, ...(scope ? { scope } : {}) }
}

export interface ClientIdentity {
  clientId: string
  clientSecret?: string
  /** How it was got. */
  via: 'cimd' | 'dcr' | 'manual'
}

/**
 * Languid's client id with this authorization server: its metadata document's URL if the server
 * takes those, else a registration. Undefined when neither works: the owner pastes one in.
 */
export async function clientFor(f: McpFetch, as: AuthServerMeta, o: { metadataUrl: string; redirectUri: string; name?: string }): Promise<ClientIdentity | undefined> {
  if (as.client_id_metadata_document_supported) return { clientId: o.metadataUrl, via: 'cimd' }
  if (!as.registration_endpoint) return undefined
  const r = await fetchJson(f, as.registration_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: o.name ?? 'Languid',
      redirect_uris: [o.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      application_type: 'web',
      client_uri: new URL(o.metadataUrl).origin,
    }),
  })
  if ((r.status !== 201 && r.status !== 200) || typeof r.json?.client_id !== 'string') {
    throw new OAuthError(`Languid couldn't register with the server's sign-in service (${r.status}${r.json?.error ? `: ${String(r.json.error_description ?? r.json.error).slice(0, 200)}` : ''})`)
  }
  return { clientId: r.json.client_id, ...(typeof r.json.client_secret === 'string' ? { clientSecret: r.json.client_secret } : {}), via: 'dcr' }
}

/** Languid's Client ID Metadata Document, served at `metadataUrl`. */
export function clientMetadataDocument(origin: string, metadataUrl: string, redirectUri: string) {
  return {
    client_id: metadataUrl,
    client_name: 'Languid',
    client_uri: origin,
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    application_type: 'web',
  }
}

const b64url = (b: Buffer) => b.toString('base64url')

/** A PKCE verifier and its S256 challenge. */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = b64url(crypto.randomBytes(32))
  return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) }
}

/** The URL the owner's browser goes to. */
export function authorizeUrl(as: AuthServerMeta, o: { clientId: string; redirectUri: string; challenge: string; state: string; resource: string; scope?: string }): string {
  if (as.code_challenge_methods_supported && !as.code_challenge_methods_supported.includes('S256')) throw new OAuthError('the authorization server does not support PKCE with S256')
  const u = new URL(as.authorization_endpoint)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('client_id', o.clientId)
  u.searchParams.set('redirect_uri', o.redirectUri)
  u.searchParams.set('code_challenge', o.challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  u.searchParams.set('state', o.state)
  u.searchParams.set('resource', o.resource)
  if (o.scope) u.searchParams.set('scope', o.scope)
  return u.toString()
}

/** Why a callback's `iss` doesn't fit the authorization server, if it doesn't (RFC 9207). */
export function issProblem(as: AuthServerMeta, iss: string | null | undefined): string | undefined {
  if (iss) return iss === as.issuer ? undefined : 'the sign-in came back from a different authorization server'
  if (as.authorization_response_iss_parameter_supported) return 'the sign-in came back without saying which authorization server sent it'
  return undefined
}

export interface Tokens {
  accessToken: string
  refreshToken?: string
  /** When the access token expires, in ms since the epoch. */
  expiresAt?: number
  scope?: string
}

async function tokenRequest(f: McpFetch, as: AuthServerMeta, form: Record<string, string>, client: { clientId: string; clientSecret?: string }): Promise<Tokens> {
  const body = new URLSearchParams(form)
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' }
  if (client.clientSecret) headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`).toString('base64')}`
  else body.set('client_id', client.clientId)
  const r = await fetchJson(f, as.token_endpoint, { method: 'POST', headers, body: body.toString() })
  if (r.status !== 200 || typeof r.json?.access_token !== 'string') {
    const e = new OAuthError(`the server's sign-in service returned an error (${r.status}${r.json?.error ? `: ${String(r.json.error_description ?? r.json.error).slice(0, 200)}` : ''})`)
    if (typeof r.json?.error === 'string' && /^[\w.-]{1,40}$/.test(r.json.error)) e.code = r.json.error
    throw e
  }
  const j = r.json
  if (j.token_type && String(j.token_type).toLowerCase() !== 'bearer') throw new OAuthError(`unsupported token type ${String(j.token_type).slice(0, 20)}`)
  return {
    accessToken: j.access_token,
    ...(typeof j.refresh_token === 'string' ? { refreshToken: j.refresh_token } : {}),
    ...(Number.isFinite(Number(j.expires_in)) && Number(j.expires_in) > 0 ? { expiresAt: Date.now() + Number(j.expires_in) * 1000 } : {}),
    ...(typeof j.scope === 'string' ? { scope: j.scope } : {}),
  }
}

/** Trade the callback's code for tokens. */
export function exchangeCode(f: McpFetch, as: AuthServerMeta, o: { code: string; verifier: string; clientId: string; clientSecret?: string; redirectUri: string; resource: string }): Promise<Tokens> {
  return tokenRequest(f, as, { grant_type: 'authorization_code', code: o.code, code_verifier: o.verifier, redirect_uri: o.redirectUri, resource: o.resource }, o)
}

/** New tokens from a refresh token; the old refresh token is kept when the server sends none. */
export async function refreshTokens(f: McpFetch, as: AuthServerMeta, o: { refreshToken: string; clientId: string; clientSecret?: string; resource: string }): Promise<Tokens> {
  const t = await tokenRequest(f, as, { grant_type: 'refresh_token', refresh_token: o.refreshToken, resource: o.resource }, o)
  return { ...t, refreshToken: t.refreshToken ?? o.refreshToken }
}
