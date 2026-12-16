// MCP server HTTP/JSON-RPC endpoints, memory-file MCP tools, and OAuth web/device login routes.

import crypto from 'node:crypto'
import http from 'node:http'
import { saveState, } from '../state.ts'
import { hashToken, } from '../hub.ts'
import { ACCOUNTS_COOKIE, cookie, LoginError, Logins, type OAuthProtocol, type Page, } from '../oauth.ts'
import { landingPage, simplePage, } from '../web.ts'
import {
  ACCESS_TTL_MS,
  answerRpc,
  headerMismatch,
  httpStatusFor,
  INSTRUCTIONS,
  FILES_INSTRUCTIONS,
  FILES_SCOPE,
  scopesOf,
  type McpTasks,
  AuthCodes,
  authorizationServerMetadata,
  authRedirect,
  MAX_MCP_CLIENTS,
  MCP_SCOPE,
  mcpConsentPage,
  mcpErrorPage,
  mcpSignInPage,
  MCP_JS,
  MCP_JS_PATH,
  McpToolError,
  OAuthError,
  parseAuthRequest,
  protectedResourceMetadata,
  REFRESH_TTL_MS,
  registerClient,
  type McpTool,
} from '../mcp.ts'
import { XrpcHttpError } from '../xrpc-error.ts'
import { FILE_ROOT, shown } from '../files.ts'
import type { Where as FileWhere } from '../file-index.ts'
import { errMsg, errNum, errStack, type PageCtx } from './ctx.ts'
import { isAdmin } from '../admins.ts'

import type { Harness } from '../harness.ts'
import type { Caller, TypeaheadActor } from '../server.ts'

export type McpCtx = { caller: Caller; signal: AbortSignal }

export interface McpOauthDeps {
  mcpCodes: AuthCodes
  mcpTools: () => McpTool<McpCtx>[]
  mcpTasks: McpTasks<McpCtx>
  authenticate: (header: string | undefined, req: http.IncomingMessage, route?: 'xrpc' | 'mcp') => Caller | 'token-elsewhere' | undefined
  runsAsAgent: (did: string) => boolean
  protocol?: OAuthProtocol
  serviceOrigin: () => string
  where: { origin: string; loopback: boolean } | { reason: string }
  clientIpHeader?: string
  avatarReady: (did: string, ms: number) => Promise<void>
  expandHandle: (raw: string) => Promise<string>
  typeahead: (raw: string) => Promise<TypeaheadActor[]>
  otherAccounts: (cookieHeader: string | undefined) => NonNullable<ReturnType<PageCtx['webSession']>>[]
  accountCookies: (active: NonNullable<ReturnType<PageCtx['webSession']>> | undefined, others: { token: string }[]) => string[]
  signInLinksOn: () => boolean
  signInLinks: Map<string, { did: string; handle: string; expires: number }>
  sessionTtlMs: number
}

const withRetry = (p: Page, retry: number): Page => ({ ...p, headers: { ...p.headers, 'retry-after': String(retry) } })

/** CORS for the MCP endpoint and the OAuth metadata: tokens are bearer tokens, never cookies, so any origin may call. */
const MCP_CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name, last-event-id',
  'access-control-expose-headers': 'www-authenticate, mcp-session-id',
  'access-control-max-age': '86400',
}
export const MCP_PATHS = new Set([
  '/mcp',
  '/mcp/files',
  '/.well-known/oauth-protected-resource/mcp/files',
  MCP_JS_PATH,
  '/mcp/register',
  '/mcp/token',
  '/mcp/revoke',
  '/mcp/authorize',
  '/.well-known/oauth-protected-resource',
  '/.well-known/oauth-protected-resource/mcp',
  '/.well-known/oauth-authorization-server',
])


export function mcpFileTools(deps: { reads: PageCtx["reads"]; store: (agent: unknown, owner: string | null) => Promise<Harness>; withLock: <T>(agent: string, fn: () => Promise<T>) => Promise<T>; mcpAgent: (ref: unknown, caller: Caller) => { name: string }; agentsOf: (state: ReturnType<PageCtx['reads']['view']>, owner: string) => string[]; readOnly: { readOnlyHint: boolean; openWorldHint: boolean } }): McpTool<McpCtx>[] {
  const { reads, store, withLock, mcpAgent, agentsOf, readOnly } = deps
    const fileAgent = { type: 'string', description: 'The agent whose files: its name, handle or DID from list_agents. Leave it out when you have one agent.' } as const
    const ownStore = async (args: Record<string, unknown>, caller: Caller) => {
      let ref = args.agent
      if (ref === undefined || ref === '') {
        const mine = agentsOf(reads.view(), caller.did)
        if (mine.length !== 1) throw new McpToolError(mine.length ? `you have ${mine.length} agents: name one in agent (${mine.slice(0, 10).join(', ')})` : 'you have no agents yet')
        ref = mine[0]
      }
      const entry = mcpAgent(ref, caller)
      return store(entry.name, caller.did)
    }
    const how = (caller: Caller) => ({ by: caller.did, via: 'api' as const })
    const wrap = async <T,>(fn: () => Promise<T> | T): Promise<T> => {
      try {
        return await fn()
      } catch (e) {
        if (e instanceof McpToolError) throw e
        throw new McpToolError(e instanceof Error ? e.message : String(e))
      }
    }
    return [
      {
        name: 'memory',
        scope: 'files',
        title: 'Memory files',
        description: `An agent's memory files, under ${FILE_ROOT}/. view: a file with line numbers, or a folder. create: write a whole file (replaces one that exists). str_replace: replace text that occurs once. insert: add text after a line (0 is the top). delete: a file or folder. rename: move one. Each file starts with frontmatter between --- lines (description, pinned, subject, your own keys). Every change keeps the text before it.`,
        inputSchema: {
          type: 'object',
          properties: {
            agent: fileAgent,
            command: { type: 'string', enum: ['view', 'create', 'str_replace', 'insert', 'delete', 'rename'] },
            path: { type: 'string', description: `A file or folder, e.g. ${FILE_ROOT}/notes.md` },
            view_range: { type: 'array', items: { type: 'integer' }, description: 'view: [first, last] line, e.g. [1, 40]; -1 or an end past the file shows to the end' },
            file_text: { type: 'string', description: 'create: the whole file' },
            old_str: { type: 'string', description: 'str_replace: text that occurs exactly once' },
            new_str: { type: 'string', description: 'str_replace: what replaces it' },
            insert_line: { type: 'integer', minimum: 0, description: 'insert: the line to insert after' },
            insert_text: { type: 'string', description: 'insert: the text' },
            old_path: { type: 'string', description: 'rename: from' },
            new_path: { type: 'string', description: 'rename: to' },
          },
          required: ['command'],
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        run: async (args, { caller }) => {
          const h = await ownStore(args, caller)
          const { agent: _a, ...rest } = args
          return wrap(async () => ({ agent: h.entry.name, result: args.command === 'view' ? await h.memoryTool(rest) : await withLock(h.entry.name, () => h.exclusive(() => h.memoryTool(rest, how(caller)))) }))
        },
      },
      {
        name: 'memory_search',
        scope: 'files',
        title: 'Search memory',
        description: "Search an agent's memory files and archived passages by words, best first, with the lines around them.",
        inputSchema: { type: 'object', properties: { agent: fileAgent, query: { type: 'string', description: 'Words to look for' }, path: { type: 'string', description: 'Optional: only this folder' }, limit: { type: 'integer', minimum: 1, maximum: 50 } }, required: ['query'] },
        annotations: readOnly,
        run: async (args, { caller }) => {
          const h = await ownStore(args, caller)
          return wrap(() => {
            const r = h.searchMemory(args.query as string, { path: args.path, limit: typeof args.limit === 'number' ? args.limit : undefined })
            return { agent: h.entry.name, hits: r.hits.map((x) => ({ ...x, path: shown(x.path) })), ...(r.indexing ? { indexing: true } : {}) }
          })
        },
      },
      {
        name: 'memory_query',
        scope: 'files',
        title: 'Query memory',
        description: 'Files in a folder whose frontmatter matches, with their frontmatter, like rows of a table. where: { key: value } or { key: { gt, gte, lt, lte, ne, contains } }; sort: a key, "-key" or "path".',
        inputSchema: { type: 'object', properties: { agent: fileAgent, path: { type: 'string', description: 'The folder' }, where: { type: 'object' }, sort: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 200 }, cursor: { type: 'string' } }, required: ['path'] },
        annotations: readOnly,
        run: async (args, { caller }) => {
          const h = await ownStore(args, caller)
          return wrap(() => {
            const key = typeof args.sort === 'string' ? args.sort : undefined
            const r = h.queryMemory(args.path, { ...(args.where !== undefined ? { where: args.where as FileWhere } : {}), ...(key ? { sort: key.replace(/^-/, ''), desc: key.startsWith('-') } : {}), ...(typeof args.limit === 'number' ? { limit: args.limit } : {}), ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}) })
            return { agent: h.entry.name, files: r.rows.map((f) => ({ ...f, path: shown(f.path) })), ...(r.cursor ? { next_cursor: r.cursor } : {}) }
          })
        },
      },
      {
        name: 'list_revisions',
        scope: 'files',
        title: 'File history',
        description: "A memory file's earlier versions, newest first (a deleted file's too, by its path): key, who changed it, how, when.",
        inputSchema: { type: 'object', properties: { agent: fileAgent, path: { type: 'string' } }, required: ['path'] },
        annotations: readOnly,
        run: async (args, { caller }) => {
          const h = await ownStore(args, caller)
          return wrap(async () => ({ agent: h.entry.name, revisions: (await h.listRevisions(args.path as string)).map((r) => ({ ...r, path: shown(r.path) })) }))
        },
      },
      {
        name: 'restore_revision',
        scope: 'files',
        title: 'Undo a change',
        description: 'Put a memory file back as one revision kept it (rkey from list_revisions). The text it replaces is kept as a revision too.',
        inputSchema: { type: 'object', properties: { agent: fileAgent, rkey: { type: 'string' } }, required: ['rkey'] },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        run: async (args, { caller }) => {
          const h = await ownStore(args, caller)
          if (typeof args.rkey !== 'string' || !args.rkey) throw new McpToolError('rkey is required')
          return wrap(async () => {
            const r = await withLock(h.entry.name, () => h.exclusive(() => h.restoreRevision(args.rkey as string, how(caller))))
            return { agent: h.entry.name, path: shown(r.value.path) }
          })
        },
      },
    ]
  }


export function mcpOauthHandlers(ctx: PageCtx, deps: McpOauthDeps) {
  const { readState, reads, log, logins, signIn, webSession, limit, tooMany, readText, readJson, maxBody, writePage, seeOther } = ctx
  const {
    mcpCodes, mcpTools: getMcpTools, mcpTasks, authenticate, runsAsAgent,
    protocol, where, avatarReady, expandHandle, typeahead,
    otherAccounts, accountCookies, signInLinksOn, signInLinks, sessionTtlMs: SESSION_TTL_MS,
  } = deps

  /** Mint an MCP access token and its refresh token, for one app. */
  function mintMcpTokens(did: string, handle: string, client: string, scope: string = MCP_SCOPE) {
    const access = `lgs_${crypto.randomBytes(32).toString('base64url')}`
    const refresh = `lgs_${crypto.randomBytes(32).toString('base64url')}`
    const st = readState()
    const now = Date.now()
    const live = Object.fromEntries(Object.entries(st.sessions ?? {}).filter(([, v]) => Date.parse(v.expiresAt) > now))
    const created = new Date(now).toISOString()
    st.sessions = {
      ...live,
      [hashToken(access)]: { did, handle, createdAt: created, expiresAt: new Date(now + ACCESS_TTL_MS).toISOString(), kind: 'mcp', client, scope },
      [hashToken(refresh)]: { did, handle, createdAt: created, expiresAt: new Date(now + REFRESH_TTL_MS).toISOString(), kind: 'mcp-refresh', client, scope },
    }
    saveState(st)
    return { access_token: access, token_type: 'Bearer', expires_in: Math.floor(ACCESS_TTL_MS / 1000), refresh_token: refresh, scope }
  }

  /** `/mcp` and the OAuth pieces MCP apps sign in with. */
  async function mcpRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const json = (status: number, body: unknown, extra: Record<string, string> = {}) => {
      if (res.headersSent || res.destroyed) return
      res.writeHead(status, { 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', ...MCP_CORS, ...extra })
      res.end(JSON.stringify(body))
    }
    const origin = 'origin' in signIn ? signIn.origin : undefined
    const p = url.pathname
    if (req.method === 'OPTIONS' && p !== '/mcp/authorize') {
      res.writeHead(204, MCP_CORS)
      return res.end()
    }
    const oauthError = (e: OAuthError) => json(e.status, { error: e.code, error_description: e.message })

    if (p === MCP_JS_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' })
      return res.end(req.method === 'HEAD' ? undefined : MCP_JS)
    }

    if (p.startsWith('/.well-known/')) {
      if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' })
      if (!origin) return json(404, { error: 'not_found', error_description: 'sign-in is off on this service; use a bearer token' })
      return json(200, p === '/.well-known/oauth-authorization-server' ? authorizationServerMetadata(origin) : protectedResourceMetadata(origin, p.endsWith('/mcp/files')))
    }

    if (p === '/mcp' || p === '/mcp/files') {
      // /mcp/files is the same server; its sign-in asks for the files scope by default (mcp.ts defaultScope).
      const resourceMetadata = origin ? `${origin}/.well-known/oauth-protected-resource${p}` : undefined
      const challenge = { 'www-authenticate': `Bearer${resourceMetadata ? ` resource_metadata="${resourceMetadata}"` : ''}` }
      if (req.method !== 'POST') {
        // Stateless: no server-sent stream to open (GET) and no session to end (DELETE).
        return json(405, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'this server answers POST only' } }, { allow: 'POST, OPTIONS' })
      }
      const caller = authenticate(req.headers.authorization, req, 'mcp')
      if (!caller || caller === 'token-elsewhere') {
        if (req.headers.authorization) limit('authFailures', ip)
        return json(401, { error: 'invalid_token', error_description: caller === 'token-elsewhere' ? 'the installation token works only from the service host' : 'sign in, or send a bearer token from languid login' }, challenge)
      }
      const retry = limit('owner', caller.did)
      if (retry) return tooMany(res, retry)
      let body
      try {
        body = await readJson(req, 1024 * 1024)
      } catch (e: unknown) {
        return json(errNum(e, 'status') ?? 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: errMsg(e) || 'parse error' } })
      }
      const abort = new AbortController()
      res.on('close', () => abort.abort())
      const mismatch = headerMismatch(body, (n) => {
        const v = req.headers[n]
        return Array.isArray(v) ? v[0] : v
      })
      if (mismatch) return json(400, { jsonrpc: '2.0', id: (body as { id?: unknown })?.id ?? null, error: { code: -32020, message: mismatch } })
      // A token sees the tools its scopes cover; a CLI token or API key, all of them.
      const scopes = caller.scope === undefined ? undefined : scopesOf(caller.scope)
      const toolList = getMcpTools()
      const tools = scopes ? toolList.filter((t) => scopes.has(t.scope ?? MCP_SCOPE)) : toolList
      const instructions = scopes && !scopes.has(MCP_SCOPE) ? FILES_INSTRUCTIONS : scopes && !scopes.has(FILES_SCOPE) ? INSTRUCTIONS : `${INSTRUCTIONS} ${FILES_INSTRUCTIONS}`
      const answer = await answerRpc(body, tools, { caller, signal: abort.signal }, log, { instructions, tasks: mcpTasks })
      if (answer === undefined) {
        res.writeHead(202, MCP_CORS)
        return res.end()
      }
      return json(httpStatusFor(answer), answer)
    }

    // The rest is the authorization server, which needs sign-in.
    if (!origin) return json(404, { error: 'not_found', error_description: 'sign-in is off on this service; use a bearer token' })
    const retry = limit(p === '/mcp/register' ? 'register' : 'oauth', ip)
    if (retry) return tooMany(res, retry)
    try {
      if (p === '/mcp/register') {
        if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
        const { id, client } = registerClient(await readJson(req, maxBody.register))
        const st = readState()
        const clients = Object.entries(st.mcpClients ?? {})
        // Registration is open, so the list is capped: the oldest registrations go first.
        st.mcpClients = Object.fromEntries([...clients.slice(Math.max(0, clients.length - MAX_MCP_CLIENTS + 1)), [id, client]])
        saveState(st)
        log(`mcp client registered: ${client.name} (${id})`)
        return json(201, {
          client_id: id,
          client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000),
          client_name: client.name,
          redirect_uris: client.redirectUris,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        })
      }
      if (p === '/mcp/token') {
        if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
        const raw = await readText(req, maxBody.register)
        const form: Record<string, string> = (req.headers['content-type'] ?? '').includes('json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw))
        if (form.grant_type === 'authorization_code') {
          const got = mcpCodes.redeem(form.code, form.client_id, form.redirect_uri, form.code_verifier)
          const mcpClients = reads.view().mcpClients
          if (!mcpClients || !Object.hasOwn(mcpClients, got.clientId)) throw new OAuthError(400, 'invalid_client', 'unknown client')
          log(`mcp sign-in: ${got.handle} (${got.did}) for ${mcpClients[got.clientId].name}`)
          return json(200, mintMcpTokens(got.did, got.handle, got.clientId, got.scope))
        }
        if (form.grant_type === 'refresh_token') {
          const key = typeof form.refresh_token === 'string' ? hashToken(form.refresh_token) : ''
          const st = readState()
          const s = st.sessions?.[key]
          if (!s || s.kind !== 'mcp-refresh' || Date.parse(s.expiresAt) <= Date.now() || (form.client_id && form.client_id !== s.client)) {
            throw new OAuthError(400, 'invalid_grant', 'the refresh token is unknown, expired or revoked')
          }
          // Refresh tokens are used once: each refresh replaces it.
          delete st.sessions![key]
          saveState(st)
          return json(200, mintMcpTokens(s.did, s.handle, s.client!, s.scope))
        }
        throw new OAuthError(400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token')
      }
      if (p === '/mcp/revoke') {
        if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
        const form = Object.fromEntries(new URLSearchParams(await readText(req, maxBody.register)))
        const key = form.token ? hashToken(form.token) : ''
        const st = readState()
        const s = st.sessions?.[key]
        if (s && (s.kind === 'mcp' || s.kind === 'mcp-refresh')) {
          // Revoking either token ends the app's sign-in: both go.
          for (const [k, v] of Object.entries(st.sessions!)) if (v.client === s.client && v.did === s.did && (v.kind === 'mcp' || v.kind === 'mcp-refresh')) delete st.sessions![k]
          saveState(st)
        }
        return json(200, {})
      }
      if (p === '/mcp/authorize') {
        const params = req.method === 'POST' ? new URLSearchParams(await readText(req, maxBody.register)) : url.searchParams
        if (req.method !== 'GET' && req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
        const clients = reads.view().mcpClients
        const parsed = parseAuthRequest(params, clients)
        if ('page' in parsed) return writePage(req, res, mcpErrorPage(parsed.page))
        if ('redirect' in parsed) {
          return seeOther(res, parsed.redirect)
        }
        const ar = parsed.ok
        const client = clients![ar.clientId]
        const who = webSession(req.headers.cookie)
        if (req.method === 'GET') {
          if (!who) return writePage(req, res, mcpSignInPage(client, `${p}${url.search}`, origin))
          return writePage(req, res, mcpConsentPage(client, ar, who))
        }
        // The decision: from this service's own page, by a signed-in browser.
        if (!logins?.sameOrigin(req.headers.origin)) return writePage(req, res, mcpErrorPage("This approval didn't come from Languid's own page.", 403))
        if (!who) return writePage(req, res, mcpSignInPage(client, `${p}?${params}`, origin))
        const to =
          params.get('decision') === 'allow'
            ? authRedirect(ar, origin, { code: mcpCodes.issue(ar, { did: who.did, handle: who.handle }) })
            : authRedirect(ar, origin, { error: 'access_denied', description: 'the owner said no' })
        if (params.get('decision') === 'allow') log(`mcp app approved: ${client.name} (${ar.clientId}) by ${who.handle}`)
        return seeOther(res, to)
      }
      return json(404, { error: 'not_found' })
    } catch (e: unknown) {
      if (e instanceof OAuthError) return oauthError(e)
      if (e instanceof XrpcHttpError) return json(e.status, { error: 'invalid_request', error_description: e.message })
      if (e instanceof SyntaxError) return json(400, { error: 'invalid_request', error_description: 'the body is not valid JSON' })
      log(`${p} failed: ${errStack(e)}`)
      return json(500, { error: 'server_error', error_description: 'the request failed on the service; see its log' })
    }
  }

  /** The sign-in pages and the CLI's side of a login. None of it needs a token. */
  async function oauthRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, send: (status: number, body: unknown) => void, ip: string) {
    if (!logins) return send(404, { error: 'SignInUnavailable', message: `this service doesn't offer sign-in: ${'reason' in where ? where.reason : ''}` })
    const page = (p: Page) => writePage(req, res, p)
    const browser = url.pathname === '/oauth/login' || url.pathname === '/oauth/callback' || url.pathname === '/oauth/login/decide' || url.pathname === '/oauth/login/handle' || url.pathname.startsWith('/oauth/web/')
    // Client metadata is fetched by authorization servers, often, for every sign-in: not limited.
    if (!(req.method === 'GET' && (url.pathname === '/oauth/client-metadata.json' || url.pathname === '/oauth/jwks.json'))) {
      const starting = req.method === 'POST' && (url.pathname === '/oauth/login/start' || url.pathname === '/oauth/web/start' || url.pathname === '/oauth/web/create' || url.pathname === '/oauth/login/handle')
      const retry = limit(starting ? 'signIn' : 'oauth', ip)
      if (retry) {
        const message = `too many sign-in attempts from this address; try again in ${retry}s`
        if (url.pathname === '/oauth/web/start' || url.pathname === '/oauth/web/create') return page(withRetry(landingPage(signIn, { error: message, status: 429 }), retry))
        if (url.pathname === '/oauth/typeahead') return send(200, { actors: [] })
        if (browser) return page(withRetry(Logins.errorPage(new LoginError(429, message)), retry))
        return tooMany(res, retry, message)
      }
    }
    try {
      if (req.method === 'POST' && url.pathname === '/oauth/web/start') {
        const form = new URLSearchParams(await readText(req, maxBody.register))
        const typed = form.get('handle') ?? ''
        try {
          // A server's address instead of a handle: the person picks their account at that server.
          if (/^[a-z]+:\/\//i.test(typed.trim())) return page(await logins.startServer(typed, req.headers.origin, false, form.get('next') ?? undefined, ip))
          const handle = await expandHandle(typed)
          return page(await logins.startWeb(handle, req.headers.origin, form.get('next') ?? undefined, undefined, undefined, undefined, undefined, undefined, undefined, ip))
        } catch (e) {
          // Back to the form, with the reason and what was typed.
          if (e instanceof LoginError) return page(landingPage(signIn, { error: e.message, handle: typed, status: e.status, notInvited: e.code === 'not-invited' }))
          throw e
        }
      }
      if (req.method === 'POST' && url.pathname === '/oauth/web/create') {
        // A new atproto account, made at the server the person picks (Bluesky's by default), then straight back here signed in.
        const server = new URLSearchParams(await readText(req, maxBody.register)).get('server') || 'bsky.social'
        try {
          return page(await logins.startServer(server, req.headers.origin, true, undefined, ip))
        } catch (e) {
          if (e instanceof LoginError) return page(landingPage(signIn, { error: e.message, status: e.status }))
          throw e
        }
      }
      if (req.method === 'GET' && url.pathname === '/oauth/typeahead') return send(200, { actors: await typeahead(url.searchParams.get('q') ?? '') })
      // A one-time sign-in link (ai.languid.admin.signInLink). Opening it shows a button that posts the token, so a
      // link preview can't use it up. Its Referer stays on this site (no-referrer would make the form's Origin null).
      if (url.pathname === '/oauth/web/link' && signInLinksOn()) {
        const retry = limit('pages', ip)
        if (retry) return tooMany(res, retry)
        if (req.method === 'GET') {
          const t = url.searchParams.get('t') ?? ''
          if (!/^[A-Za-z0-9_-]{43}$/.test(t)) return page(simplePage(404, 'Not a sign-in link', '<p>Copy the whole link again.</p>', { 'cache-control': 'no-store' }))
          return page(simplePage(200, 'Sign in to Languid', `<form method="post" action="/oauth/web/link"><input type="hidden" name="t" value="${t}"><p>This link signs you in on this browser once, within ten minutes of being made.</p><button class="k-primary">Sign in</button></form>`, { 'cache-control': 'no-store', 'referrer-policy': 'same-origin' }, { ping: false }))
        }
        if (req.method === 'POST') {
          if (!logins.sameOrigin(req.headers.origin)) return page(simplePage(403, 'Not from here', "<p>This request didn't come from this service's own page.</p>"))
          const t = new URLSearchParams(await readText(req, 4096)).get('t') ?? ''
          const key = /^[A-Za-z0-9_-]{43}$/.test(t) ? hashToken(t) : ''
          const link = key ? signInLinks.get(key) : undefined
          if (key) signInLinks.delete(key)
          if (!link || link.expires <= Date.now() || !isAdmin(link.did, reads.installOwner())) {
            log(`sign-in link refused from ${ip}`)
            return page(simplePage(403, 'Link used or expired', '<p>Each sign-in link works once, for ten minutes. Make another with <code>languid admin sign-in-link</code> on the server.</p>'))
          }
          log(`sign-in (link): ${link.handle} (${link.did}) from ${ip}`)
          res.writeHead(303, { location: '/', 'set-cookie': logins.linkSession(link.did, link.handle, SESSION_TTL_MS / 1000), 'cache-control': 'no-store' })
          return res.end()
        }
      }
      if (req.method === 'POST' && url.pathname === '/oauth/web/logout') {
        if (!logins.sameOrigin(req.headers.origin)) throw new LoginError(403, "this sign-out didn't come from this service's own page")
        const who = webSession(req.headers.cookie)
        const others = otherAccounts(req.headers.cookie)
        if (who) {
          const state = readState()
          delete state.sessions?.[who.key]
          saveState(state)
          log(`sign-out (web): ${who.handle} (${who.did})`)
          const now = Date.now()
          // An account that runs as an agent keeps its grant: the agent works on while nobody's signed in.
          if (!Object.values(state.sessions ?? {}).some((v) => v.did === who.did && Date.parse(v.expiresAt) > now) && !runsAsAgent(who.did)) {
            await protocol?.forget(who.did)
          }
        }
        // Signs out the account in use; the browser's next signed-in account (if any) takes its place.
        const [next, ...rest] = others
        const setCookie = next || cookie(req.headers.cookie, ACCOUNTS_COOKIE) !== undefined ? accountCookies(next, rest) : logins.sessionCookie('', 0)
        res.writeHead(303, { location: '/', 'set-cookie': setCookie, 'cache-control': 'no-store' })
        return res.end()
      }
      if (req.method === 'POST' && url.pathname === '/oauth/web/switch') {
        // To another account this browser is signed in as, from the account menu.
        if (!logins.sameOrigin(req.headers.origin)) throw new LoginError(403, "this switch didn't come from this service's own page")
        const did = new URLSearchParams(await readText(req, maxBody.register)).get('did')
        const who = webSession(req.headers.cookie)
        const others = otherAccounts(req.headers.cookie)
        const to = others.find((s) => s.did === did)
        if (!to) {
          return seeOther(res, '/')
        }
        log(`switch account (web): ${who?.handle ?? 'none'} to ${to.handle} (${to.did})`)
        // The next page shows its avatar: wait a moment if it isn't cached yet.
        await avatarReady(to.did, 1500)
        res.writeHead(303, { location: '/', 'set-cookie': accountCookies(to, [...(who ? [who] : []), ...others.filter((s) => s !== to)]), 'cache-control': 'no-store' })
        return res.end()
      }
      if (req.method === 'GET' && url.pathname === '/oauth/client-metadata.json') return send(200, logins.metadata())
      // The public halves of the client's signing keys, which authorization servers check its token requests against.
      if (req.method === 'GET' && url.pathname === '/oauth/jwks.json') return send(200, protocol?.jwks?.() ?? { keys: [] })
      if (req.method === 'POST' && url.pathname === '/oauth/login/start') {
        // Untrusted hint for the browser's wording only. Desktop uses the same approval as the CLI.
        const desktop = req.headers['user-agent']?.startsWith('languid-desktop/') ?? false
        return send(200, logins.start((await readJson(req, maxBody.register)).handle, ip, desktop))
      }
      if (req.method === 'POST' && url.pathname === '/oauth/login/poll') {
        const { login, secret } = await readJson(req, maxBody.register)
        return send(200, logins.poll(login, secret))
      }
      if (req.method === 'GET' && url.pathname === '/oauth/login') {
        // A browser already signed in here can approve a terminal as itself, without going to its PDS again.
        const session = webSession(req.headers.cookie)
        return page(await logins.browse(url.searchParams.get('flow'), session && { did: session.did, handle: session.handle }))
      }
      if (req.method === 'POST' && url.pathname === '/oauth/login/handle') {
        const form = new URLSearchParams(await readText(req, maxBody.register))
        const typed = form.get('handle')
        if (typed) form.set('handle', await expandHandle(typed))
        return page(await logins.chooseHandle(form, req.headers.cookie, req.headers.origin))
      }
      if (req.method === 'GET' && url.pathname === '/oauth/callback') return page(await logins.callback(url.searchParams, req.headers.cookie, webSession(req.headers.cookie)?.did))
      if (req.method === 'POST' && url.pathname === '/oauth/login/decide') {
        const form = new URLSearchParams(await readText(req, maxBody.register))
        return page(logins.decide(form, req.headers.cookie, req.headers.origin))
      }
      return send(404, { error: 'NotFound', message: `${req.method} ${url.pathname}` })
    } catch (e: unknown) {
      const err = e instanceof LoginError ? e : e instanceof XrpcHttpError ? new LoginError(e.status, e.message) : undefined
      if (!err) log(`${url.pathname} failed: ${errStack(e)}`)
      const shown = err ?? new LoginError(500, 'sign-in failed on the service; see its log')
      // Back from the PDS: cancelling there returns to the landing page with a neutral note, and any
      // other failure shows on the landing page, ready to sign in again.
      if (url.pathname === '/oauth/callback' && 'origin' in signIn) {
        if (shown.code === 'cancelled') return seeOther(res, '/?signin=cancelled')
        return page(landingPage(signIn, { error: err ? shown.message : "sign-in didn't finish because of a problem on Languid's side. Try again in a minute.", status: shown.status }))
      }
      return browser ? page(Logins.errorPage(shown)) : send(shown.status, { error: 'LoginFailed', message: shown.message })
    }
  }

  return { mintMcpTokens, mcpRequest, oauthRequest }
}
