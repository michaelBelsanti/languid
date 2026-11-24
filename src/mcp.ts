// An MCP server for talking to your agents from other agents: Claude, ChatGPT, Claude Code, anything
// that speaks the Model Context Protocol. It serves the Streamable HTTP transport statelessly (every
// request is a JSON-RPC POST answered with JSON; no MCP session lives on the server), and is its own
// OAuth 2.1 authorization server for clients that sign in, with atproto sign-in as the login.
//
// This file is the protocol and the OAuth pieces that don't need the service; the tools themselves
// are in server.ts, over the same runs and records as every other client.

import crypto from 'node:crypto'
import { esc, page, shellGlyph } from './web.ts'
import type { Page } from './oauth.ts'
import type { DeepReadonly } from './state-access.ts'

/** Protocol versions this server answers in, newest first. */
export const MCP_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']

export interface McpTool<C> {
  name: string
  title?: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: Record<string, unknown>
  run(args: Record<string, unknown>, ctx: C): Promise<unknown>
}

/** A refusal a tool reports to the model as a tool error, not a protocol error. */
export class McpToolError extends Error {}

const INSTRUCTIONS =
  'Talk to Languid agents. list_agents shows the agents you can message. send_message sends text into a thread and waits up to wait_ms for the reply; ' +
  'if the reply is not ready, call get_reply with the message_id it returned. A wait running out never cancels a send, so never send the same text again ' +
  'to retry: poll get_reply instead. Reuse client_message_id only for an identical send.'

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any }

/**
 * Answer one JSON-RPC message or a batch. Returns undefined when nothing needs an answer
 * (notifications and responses), which the transport sends as 202.
 */
export async function answerRpc<C>(body: unknown, tools: McpTool<C>[], ctx: C, log: (s: string) => void): Promise<unknown> {
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => answerOne(m, tools, ctx, log)))).filter((r) => r !== undefined)
    return out.length ? out : undefined
  }
  return answerOne(body, tools, ctx, log)
}

async function answerOne<C>(msg: unknown, tools: McpTool<C>[], ctx: C, log: (s: string) => void): Promise<unknown> {
  const m = (msg && typeof msg === 'object' ? msg : {}) as Rpc
  const id = m.id ?? null
  const error = (code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })
  if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') {
    // A response from the client (to a request we never send) or junk: nothing to answer for the former.
    if (m.jsonrpc === '2.0' && m.id !== undefined && !('method' in m)) return undefined
    return error(-32600, 'invalid JSON-RPC request')
  }
  const notification = m.id === undefined
  if (notification) return undefined
  const result = (r: unknown) => ({ jsonrpc: '2.0', id, result: r })
  switch (m.method) {
    case 'initialize': {
      const asked = m.params?.protocolVersion
      return result({
        protocolVersion: MCP_VERSIONS.includes(asked) ? asked : MCP_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'languid', title: 'Languid', version: '1.0.0' },
        instructions: INSTRUCTIONS,
      })
    }
    case 'ping':
      return result({})
    case 'tools/list':
      return result({
        tools: tools.map((t) => ({
          name: t.name,
          ...(t.title ? { title: t.title } : {}),
          description: t.description,
          inputSchema: t.inputSchema,
          ...(t.annotations ? { annotations: t.annotations } : {}),
        })),
      })
    case 'tools/call': {
      const name = m.params?.name
      const tool = tools.find((t) => t.name === name)
      if (!tool) return error(-32602, `unknown tool: ${String(name)}`)
      const args = m.params?.arguments && typeof m.params.arguments === 'object' ? m.params.arguments : {}
      try {
        const out = await tool.run(args, ctx)
        return result({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false })
      } catch (e: any) {
        // Refusals the caller can act on go back to the model as a failed call, with the reason.
        const known = e instanceof McpToolError || typeof e?.status === 'number'
        if (!known) log(`mcp ${name} failed: ${e?.stack ?? e}`)
        const message = known ? e.message : `the call failed on the service: ${e?.message ?? e}`
        return result({ content: [{ type: 'text', text: message }], isError: true })
      }
    }
    case 'resources/list':
      return result({ resources: [] })
    case 'prompts/list':
      return result({ prompts: [] })
    default:
      return error(-32601, `method not found: ${m.method}`)
  }
}

// ---- argument checks --------------------------------------------------------

export function str(args: Record<string, unknown>, key: string, opts: { required?: boolean; max?: number } = {}): string | undefined {
  const v = args[key]
  if (v === undefined || v === null || v === '') {
    if (opts.required) throw new McpToolError(`${key} is required`)
    return undefined
  }
  if (typeof v !== 'string') throw new McpToolError(`${key} must be a string`)
  if (opts.max && v.length > opts.max) throw new McpToolError(`${key} is at most ${opts.max} characters`)
  return v
}

export function int(args: Record<string, unknown>, key: string, min: number, max: number, fallback: number): number {
  const v = args[key]
  if (v === undefined || v === null) return fallback
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) throw new McpToolError(`${key} must be a whole number from ${min} to ${max}`)
  return n
}

// ---- OAuth: the authorization server for MCP clients ------------------------

/** A client that registered itself (RFC 7591). Public clients only: PKCE, no secret. */
export interface McpClient {
  name: string
  redirectUris: string[]
  createdAt: string
}

/** Scope MCP tokens carry. One for now: talk to your own agents. */
export const MCP_SCOPE = 'agents'

export const ACCESS_TTL_MS = 24 * 60 * 60_000
export const REFRESH_TTL_MS = 90 * 24 * 60 * 60_000
const CODE_TTL_MS = 10 * 60_000
export const MAX_MCP_CLIENTS = 2000

export const protectedResourceMetadata = (origin: string) => ({
  resource: `${origin}/mcp`,
  authorization_servers: [origin],
  scopes_supported: [MCP_SCOPE],
  bearer_methods_supported: ['header'],
  resource_name: 'Languid',
})

export const authorizationServerMetadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/mcp/authorize`,
  token_endpoint: `${origin}/mcp/token`,
  registration_endpoint: `${origin}/mcp/register`,
  revocation_endpoint: `${origin}/mcp/revoke`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  scopes_supported: [MCP_SCOPE],
})

/** The OAuth error shape (RFC 6749 §5.2), with a status. */
export class OAuthError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** A redirect URI a client may register: HTTPS anywhere, or plain HTTP on loopback (native apps, Claude Code). */
export function redirectAllowed(uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > 2000) return false
  let u: URL
  try {
    u = new URL(uri)
  } catch {
    return false
  }
  if (u.hash) return false
  if (u.protocol === 'https:') return true
  return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]')
}

/** Check a registration request (RFC 7591) and make the client's record. */
export function registerClient(body: any): { id: string; client: McpClient } {
  const uris = body?.redirect_uris
  if (!Array.isArray(uris) || !uris.length || uris.length > 10) throw new OAuthError(400, 'invalid_redirect_uri', 'redirect_uris must list 1 to 10 URIs')
  if (!uris.every(redirectAllowed)) throw new OAuthError(400, 'invalid_redirect_uri', 'redirect URIs must be https, or http on localhost')
  const method = body?.token_endpoint_auth_method
  if (method !== undefined && method !== 'none') throw new OAuthError(400, 'invalid_client_metadata', 'only public clients (token_endpoint_auth_method "none") are supported')
  const raw = typeof body?.client_name === 'string' ? body.client_name.replace(/\s+/g, ' ').trim() : ''
  const name = raw.slice(0, 80) || new URL(uris[0]).hostname
  return { id: `mcp_${crypto.randomBytes(16).toString('base64url')}`, client: { name, redirectUris: uris, createdAt: new Date().toISOString() } }
}

export interface AuthRequest {
  clientId: string
  redirectUri: string
  state?: string
  codeChallenge: string
  scope: string
  resource?: string
}

/**
 * Check an authorization request. Errors about the client or its redirect URI can't be sent to that
 * URI (it isn't trusted yet): they're shown on the page. Everything after that goes back to the client.
 */
export function parseAuthRequest(params: URLSearchParams, clients: Readonly<Record<string, DeepReadonly<McpClient>>> | undefined): { ok: AuthRequest } | { page: string } | { redirect: string } {
  const clientId = params.get('client_id') ?? ''
  const client = clients && Object.hasOwn(clients, clientId) ? clients[clientId] : undefined
  if (!client) return { page: "This app isn't registered with Languid. Add the connector again from the app." }
  const redirectUri = params.get('redirect_uri') ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : '')
  if (!client.redirectUris.includes(redirectUri)) return { page: "The app asked to send you back to an address it didn't register." }
  const state = params.get('state') ?? undefined
  const back = (error: string, description: string) => {
    const u = new URL(redirectUri)
    u.searchParams.set('error', error)
    u.searchParams.set('error_description', description)
    if (state) u.searchParams.set('state', state)
    return { redirect: u.toString() }
  }
  if (params.get('response_type') !== 'code') return back('unsupported_response_type', 'only response_type=code is supported')
  const codeChallenge = params.get('code_challenge') ?? ''
  if (params.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(codeChallenge)) {
    return back('invalid_request', 'PKCE with code_challenge_method=S256 is required')
  }
  const scope = params.get('scope')
  if (scope && !scope.split(' ').every((s) => s === MCP_SCOPE || s === '')) return back('invalid_scope', `the only scope is "${MCP_SCOPE}"`)
  const resource = params.get('resource') ?? undefined
  return { ok: { clientId, redirectUri, state, codeChallenge, scope: MCP_SCOPE, ...(resource ? { resource } : {}) } }
}

/** Where an approved or denied request goes back to. */
export function authRedirect(req: AuthRequest, issuer: string, outcome: { code: string } | { error: string; description: string }): string {
  const u = new URL(req.redirectUri)
  if ('code' in outcome) u.searchParams.set('code', outcome.code)
  else {
    u.searchParams.set('error', outcome.error)
    u.searchParams.set('error_description', outcome.description)
  }
  if (req.state) u.searchParams.set('state', req.state)
  u.searchParams.set('iss', issuer)
  return u.toString()
}

/** One-time authorization codes, in memory: a restart only means signing in again. */
export class AuthCodes {
  private codes = new Map<string, AuthRequest & { did: string; handle: string; expiresAt: number }>()

  issue(req: AuthRequest, who: { did: string; handle: string }): string {
    const now = Date.now()
    for (const [k, v] of this.codes) if (v.expiresAt <= now) this.codes.delete(k)
    if (this.codes.size > 10_000) throw new OAuthError(503, 'temporarily_unavailable', 'too many sign-ins in progress; try again shortly')
    const code = crypto.randomBytes(32).toString('base64url')
    this.codes.set(code, { ...req, ...who, expiresAt: now + CODE_TTL_MS })
    return code
  }

  /** Exchange a code: it works once, for the client and redirect URI it was issued to, with the matching PKCE verifier. */
  redeem(code: unknown, clientId: unknown, redirectUri: unknown, verifier: unknown): { did: string; handle: string; clientId: string } {
    const c = typeof code === 'string' ? this.codes.get(code) : undefined
    if (typeof code === 'string') this.codes.delete(code)
    if (!c || c.expiresAt <= Date.now()) throw new OAuthError(400, 'invalid_grant', 'the authorization code is unknown, used or expired')
    if (c.clientId !== clientId) throw new OAuthError(400, 'invalid_grant', 'the code was issued to another client')
    if (redirectUri !== undefined && redirectUri !== c.redirectUri) throw new OAuthError(400, 'invalid_grant', 'redirect_uri does not match the authorization request')
    if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new OAuthError(400, 'invalid_grant', 'code_verifier is missing or malformed')
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    if (challenge !== c.codeChallenge) throw new OAuthError(400, 'invalid_grant', 'code_verifier does not match the code challenge')
    return { did: c.did, handle: c.handle, clientId: c.clientId }
  }
}

// ---- pages ------------------------------------------------------------------

const PDS_FORMS = (origin: string) => (origin.startsWith('http:') ? "'self' https: http:" : "'self' https:")

/** Sign in first: the browser has no Languid session. Comes back to the same request afterwards. */
export function mcpSignInPage(client: DeepReadonly<McpClient>, next: string, origin: string): Page {
  return page(
    200,
    'Languid',
    `<h2>Connect ${esc(client.name)}</h2>` +
      `<p><b>${esc(client.name)}</b> wants to message your Languid agents as you. Sign in to continue.</p>` +
      `<section class="box"><div class="box-title">Sign in</div>` +
      `<form class="signin" method="post" action="/oauth/web/start"><input type="hidden" name="next" value="${esc(next)}">` +
      `<input name="handle" aria-label="Your atproto handle" placeholder="you.bsky.social" autocomplete="username" autocapitalize="none" spellcheck="false" required>` +
      `<button>Sign in</button></form></section>`,
    { formAction: PDS_FORMS(origin), path: '/mcp/authorize' },
  )
}

/** Approve or deny an app, as the signed-in owner. The form posts the request back with the decision. */
export function mcpConsentPage(client: DeepReadonly<McpClient>, req: AuthRequest, who: { handle: string }): Page {
  const hidden = (name: string, value: string | undefined) => (value === undefined ? '' : `<input type="hidden" name="${name}" value="${esc(value)}">`)
  const redirectHost = new URL(req.redirectUri).host
  return page(
    200,
    'Languid',
    `<h2>Connect ${esc(client.name)}</h2>` +
      `<p><b>${esc(client.name)}</b> wants to message your agents as <b>${esc(who.handle)}</b>: send them messages, read their replies and see their threads.</p>` +
      `<p class="muted">It can't change their settings or memory, and anything that needs your approval on a computer is refused. It sends you back to ${esc(redirectHost)}.</p>` +
      `<form method="post" action="/mcp/authorize" data-no-busy>` +
      hidden('client_id', req.clientId) +
      hidden('redirect_uri', req.redirectUri) +
      hidden('state', req.state) +
      hidden('code_challenge', req.codeChallenge) +
      hidden('code_challenge_method', 'S256') +
      hidden('response_type', 'code') +
      hidden('scope', req.scope) +
      hidden('resource', req.resource) +
      `<div class="mcp-decide"><button name="decision" value="allow">Allow</button><button name="decision" value="deny">Deny</button></div></form>` +
      // Shown by MCP_JS once a button is pressed. The app's own page can take a while to load (it
      // finishes signing in first), so this page says what's happening meanwhile.
      `<p class="mcp-pending" role="status" aria-live="polite" hidden style="align-items:center;gap:.5em">` +
      `${shellGlyph('running')}<span data-allow="Connecting ${esc(client.name)}…" data-deny="Telling ${esc(client.name)} no…" ` +
      `data-done="Approved. Go back to ${esc(client.name)}; you can close this tab." data-denied="Denied. You can close this tab."></span></p>` +
      `<script src="${MCP_JS_HREF}" defer></script>`,
    // The form's answer redirects to the app, which the form-action policy has to allow.
    { formAction: `'self' ${new URL(req.redirectUri).origin}`, path: '/mcp/authorize', script: true },
  )
}

/**
 * The approval page's script: pressing Allow or Deny shows at once that it's working, and can't be
 * pressed twice. If the app's page hasn't replaced this one after a few seconds, it says to go back
 * to the app. Without it the form still works.
 */
export const MCP_JS = String.raw`(() => {
  'use strict'
  const form = document.querySelector('form[action="/mcp/authorize"]')
  const pending = document.querySelector('.mcp-pending')
  if (!form || !pending) return
  const say = pending.querySelector('span')
  const buttons = form.querySelectorAll('button')
  let sent = false
  let timer
  form.addEventListener('submit', (e) => {
    if (sent) return e.preventDefault()
    sent = true
    const allow = !e.submitter || e.submitter.value === 'allow'
    // Not disabled: a disabled submitter drops its value from the form.
    for (const b of buttons) b.setAttribute('aria-disabled', 'true'), (b.style.opacity = b === e.submitter ? '1' : '.4'), (b.style.pointerEvents = 'none')
    say.textContent = allow ? say.dataset.allow : say.dataset.deny
    pending.hidden = false
    pending.style.display = 'flex'
    timer = setTimeout(() => {
      say.textContent = allow ? say.dataset.done : say.dataset.denied
      const glyph = pending.querySelector('svg')
      if (glyph) glyph.style.display = 'none'
    }, 6000)
  })
  // Back to this page from the app (the back/forward cache): ready to answer again.
  addEventListener('pageshow', (e) => {
    if (!e.persisted) return
    sent = false
    clearTimeout(timer)
    pending.hidden = true
    pending.style.display = ''
    const glyph = pending.querySelector('svg')
    if (glyph) glyph.style.display = ''
    for (const b of buttons) b.removeAttribute('aria-disabled'), (b.style.opacity = ''), (b.style.pointerEvents = '')
  })
})()
`

export const MCP_JS_PATH = '/mcp/authorize.js'
const MCP_JS_HREF = `${MCP_JS_PATH}?v=${crypto.createHash('sha256').update(MCP_JS).digest('hex').slice(0, 10)}`

export function mcpErrorPage(message: string, status = 400): Page {
  return page(status, 'Languid', `<h2>Can't connect this app</h2><p>${esc(message)}</p>`, { path: '/mcp/authorize' })
}
