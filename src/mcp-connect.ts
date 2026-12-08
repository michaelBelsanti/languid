// Connecting an agent's own account to an app's MCP server (Connect knotless on an agent's settings).
//
// The app signs in to the agent's account with atproto OAuth, as it would anyone's: the app's MCP sign-in
// page asks for a handle, then sends the browser to the account's PDS to sign in and approve. An agent
// that is its owner's own account signs in in the browser like anyone else. A hosted agent's account is on
// Languid's PDS with a password only the service holds, so the owner can't sign in as it. Instead the
// service walks the same pages itself, after the owner approves the app and the permissions on a Languid
// page: it submits the handle on the app's page, opens the PDS's authorization page (whose own data names
// the client and the scope it asked for), signs in and consents through the PDS's own API, and follows
// the redirects back to the service's MCP callback. The password never leaves the service.
//
// Guards: only apps in CONNECT_APPS, only an authorization page on the service's own PDS, only a client
// whose id is on the app's own origin, and only for the agent's own account. The owner sees the client and
// every scope before anything is signed. Nothing here logs a token, a password or a code.

import crypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import type { McpFetch } from './mcp-client.ts'

export interface ConnectApp {
  id: string
  /** As people know it: "knotless". */
  name: string
  /** The MCP server. */
  url: string
  /** Origins a client id from this app may be on. */
  clientOrigins: string[]
}

export const CONNECT_APPS: ConnectApp[] = [{ id: 'knotless', name: 'knotless', url: 'https://knotless.dev/mcp', clientOrigins: ['https://knotless.dev'] }]
export const connectApp = (id: string | null | undefined) => CONNECT_APPS.find((a) => a.id === id)
export const connectAppFor = (url: string | undefined) => CONNECT_APPS.find((a) => a.url === url)

/** Cookies for one walk through the pages, by origin: what a browser would keep. */
export class CookieJar {
  private jar = new Map<string, Map<string, string>>()
  take(url: string, res: Response) {
    const origin = new URL(url).origin
    const lines = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
    for (const line of lines) {
      const [pair] = line.split(';')
      const eq = pair.indexOf('=')
      if (eq <= 0) continue
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      let m = this.jar.get(origin)
      if (!m) this.jar.set(origin, (m = new Map()))
      if (/;\s*max-age=0/i.test(line) || /;\s*expires=Thu, 01 Jan 1970/i.test(line)) m.delete(name)
      else m.set(name, value)
    }
  }
  header(url: string): string | undefined {
    const m = this.jar.get(new URL(url).origin)
    return m && m.size ? [...m].map(([k, v]) => `${k}=${v}`).join('; ') : undefined
  }
  get(url: string, name: string) {
    return this.jar.get(new URL(url).origin)?.get(name)
  }
}

export class ConnectError extends Error {}

/**
 * Requests to the service's own PDS, by node:http rather than fetch: fetch sets Sec-Fetch-Mode to "cors"
 * itself, and the PDS's authorization page and API check that header. Redirects are handed back.
 */
export const pdsFetch: McpFetch = (url, init) =>
  new Promise((resolve, reject) => {
    const u = new URL(url)
    const req = (u.protocol === 'https:' ? https : http).request(u, { method: init.method, headers: { ...init.headers, ...(init.body !== undefined ? { 'content-length': String(Buffer.byteLength(init.body)) } : {}) }, signal: init.signal }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > 4 * 1024 * 1024) return req.destroy(new ConnectError('the PDS answered with too much'))
        chunks.push(c)
      })
      res.on('end', () => {
        const headers = new Headers()
        for (const [k, v] of Object.entries(res.headers)) for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) headers.append(k, x)
        const status = res.statusCode ?? 502
        resolve(new Response(status === 204 || status === 304 ? null : Buffer.concat(chunks), { status, headers }))
      })
      res.on('error', reject)
    })
    req.on('error', reject)
    if (init.body !== undefined) req.write(init.body)
    req.end()
  })

/** One request with the jar's cookies. `fetchFn` hands redirects back (the guarded fetch, mcp-net.ts; plain fetch with redirect: manual for the service's own PDS). */
async function step(fetchFn: McpFetch, jar: CookieJar, url: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {}): Promise<Response> {
  const headers: Record<string, string> = { ...init.headers, 'user-agent': 'Languid (+https://languid.ai)' }
  const cookie = jar.header(url)
  if (cookie) headers.cookie = cookie
  const res = await fetchFn(url, { method: init.method ?? 'GET', headers, ...(init.body !== undefined ? { body: init.body } : {}), signal: init.signal ?? AbortSignal.timeout(20_000) })
  jar.take(url, res)
  return res
}

const location = (res: Response, base: string) => {
  const to = res.headers.get('location')
  if (!to || res.status < 300 || res.status >= 400) return undefined
  return new URL(to, base).toString()
}

const decodeEntities = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/**
 * The app's MCP sign-in page (knotless's /mcp/authorize): fill in the handle, and return where the app
 * sends the browser next, which must be an authorization page on `pds`.
 */
export async function submitHandle(fetchFn: McpFetch, jar: CookieJar, authorizeUrl: string, handle: string, pds: string): Promise<string> {
  const page = await step(fetchFn, jar, authorizeUrl)
  const html = await page.text()
  if (!page.ok) throw new ConnectError(`${new URL(authorizeUrl).host} answered ${page.status}`)
  const formTag = /<form[^>]*method=["']?post["']?[^>]*>/i.exec(html)
  const ask = /<input[^>]*name=["']?ask["']?[^>]*value=["']?([^"'\s>]+)["']?/i.exec(html) ?? /<input[^>]*value=["']?([^"'\s>]+)["']?[^>]*name=["']?ask["']?/i.exec(html)
  if (!formTag || !ask) throw new ConnectError(`${new URL(authorizeUrl).host}'s sign-in page has no handle form`)
  const action = /action=["']?([^"'\s>]+)/i.exec(formTag[0])?.[1] ?? new URL(authorizeUrl).pathname
  const target = new URL(decodeEntities(action), authorizeUrl)
  if (target.origin !== new URL(authorizeUrl).origin) throw new ConnectError('the sign-in form posts elsewhere')
  const res = await step(fetchFn, jar, target.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: target.origin, referer: authorizeUrl },
    body: new URLSearchParams({ ask: decodeEntities(ask[1]), handle }).toString(),
  })
  const next = location(res, target.toString())
  if (!next) throw new ConnectError(`${target.host} didn't send the sign-in on to the account's server (${res.status})`)
  const u = new URL(next)
  if (u.origin !== new URL(pds).origin || u.pathname !== '/oauth/authorize') throw new ConnectError(`the sign-in went to ${u.host}, not ${new URL(pds).host}`)
  return next
}

export interface AuthorizeData {
  requestUri: string
  clientId: string
  clientName?: string
  clientUri?: string
  scope: string
  loginHint?: string
  /** Permission sets the scope includes, by NSID: their title and detail, as the PDS shows them. */
  permissionSets: Record<string, { title?: string; detail?: string }>
}

/** The data an oauth-provider authorization page hydrates with (window.__authorizeData). */
export function authorizeDataOf(html: string): AuthorizeData | undefined {
  const m = /window\["__authorizeData"\]=JSON\.parse\(("(?:[^"\\]|\\.)*")\)/.exec(html)
  if (!m) return undefined
  type Raw = { requestUri?: unknown; clientId?: unknown; clientMetadata?: { client_name?: unknown; client_uri?: unknown }; scope?: unknown; loginHint?: unknown; permissionSets?: Record<string, { title?: unknown; detail?: unknown }> }
  let d: Raw
  try {
    d = JSON.parse(JSON.parse(m[1]))
  } catch {
    return undefined
  }
  if (typeof d?.requestUri !== 'string' || typeof d?.clientId !== 'string') return undefined
  const sets: AuthorizeData['permissionSets'] = {}
  // A permission set's title and detail: a string, or one per language.
  const text = (x: unknown) => {
    const v = typeof x === 'string' ? x : typeof (x as { en?: unknown })?.en === 'string' ? (x as { en: string }).en : undefined
    return v?.slice(0, 500)
  }
  for (const [k, v] of Object.entries(d.permissionSets ?? {})) {
    sets[k] = { ...(text(v?.title) ? { title: text(v?.title) } : {}), ...(text(v?.detail) ? { detail: text(v?.detail) } : {}) }
  }
  return {
    requestUri: d.requestUri,
    clientId: d.clientId,
    ...(typeof d.clientMetadata?.client_name === 'string' ? { clientName: d.clientMetadata.client_name.slice(0, 100) } : {}),
    ...(typeof d.clientMetadata?.client_uri === 'string' ? { clientUri: d.clientMetadata.client_uri.slice(0, 300) } : {}),
    scope: typeof d.scope === 'string' ? d.scope : '',
    ...(typeof d.loginHint === 'string' ? { loginHint: d.loginHint } : {}),
    permissionSets: sets,
  }
}

/** Open the PDS's authorization page as a browser would (its cookie check included) and read what it asks. */
export async function openAuthorize(fetchFn: McpFetch, jar: CookieJar, url: string): Promise<{ pageUrl: string; data: AuthorizeData }> {
  let at = url
  for (let hops = 0; hops < 5; hops++) {
    const res = await step(fetchFn, jar, at, { headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' } })
    const next = location(res, at)
    if (next) {
      // Only the PDS's own cookie check redirects within it; anything else ends the walk.
      if (new URL(next).origin !== new URL(url).origin || new URL(next).pathname !== '/oauth/authorize') throw new ConnectError(`the authorization page sent the sign-in to ${new URL(next).host}`)
      at = next
      continue
    }
    const html = await res.text()
    const data = res.ok ? authorizeDataOf(html) : undefined
    if (!data) throw new ConnectError(`${new URL(url).host}'s authorization page couldn't be read (${res.status})`)
    return { pageUrl: at, data }
  }
  throw new ConnectError('the authorization page kept redirecting')
}

/** Whether the client asking is the app's own: its id (a metadata URL) on one of the app's origins. */
export function clientMatches(app: ConnectApp, clientId: string): boolean {
  try {
    const u = new URL(clientId)
    return u.protocol === 'https:' && app.clientOrigins.includes(u.origin)
  } catch {
    return false
  }
}

const API = '/@atproto/oauth-provider/~api'

/**
 * Sign in as the account and consent to the scope the page asked for, through the PDS's own API, then
 * follow the redirects: to the app's callback, and from there to `stopAt` (the service's MCP callback),
 * which is returned with its code instead of being fetched.
 */
export async function consent(
  fetchFn: McpFetch,
  jar: CookieJar,
  o: { pageUrl: string; did: string; identifier: string; password: string; scope: string; stopAt: string; appOrigins: string[] },
): Promise<string> {
  const origin = new URL(o.pageUrl).origin
  const csrf = jar.get(o.pageUrl, 'csrf-token')
  if (!csrf) throw new ConnectError("the authorization page didn't set its CSRF cookie")
  const api = (path: string, body: unknown, bearer?: string) =>
    step(fetchFn, jar, `${origin}${API}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin,
        referer: o.pageUrl,
        'sec-fetch-mode': 'same-origin',
        'sec-fetch-site': 'same-origin',
        'x-csrf-token': csrf,
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify(body),
    })
  const signIn = await api('/sign-in', { locale: 'en', identifier: o.identifier, password: o.password, remember: false })
  const signed = (await signIn.json().catch(() => ({}))) as { account?: { did?: string; sub?: string }; ephemeralToken?: string; error?: string }
  if (!signIn.ok) throw new ConnectError(`${new URL(origin).host} refused the sign-in (${signed.error ?? signIn.status})`)
  if ((signed.account?.did ?? signed.account?.sub) !== o.did) throw new ConnectError('the sign-in was for another account')
  const ok = await api('/consent', { did: o.did, scope: o.scope }, signed.ephemeralToken)
  const out = (await ok.json().catch(() => ({}))) as { url?: string; error?: string }
  if (!ok.ok || typeof out.url !== 'string') throw new ConnectError(`${new URL(origin).host} didn't take the approval (${out.error ?? ok.status})`)
  // The PDS's redirect endpoint only turns its parameters into the client's redirect: do that here.
  const r = new URL(out.url, origin)
  if (r.origin !== origin || r.pathname !== '/oauth/authorize/redirect' || r.searchParams.get('redirect_mode') !== 'query') throw new ConnectError("the approval didn't come back as a redirect to the app")
  const back = new URL(r.searchParams.get('redirect_uri') ?? '')
  if (!o.appOrigins.includes(back.origin)) throw new ConnectError(`the approval went to ${back.host}`)
  for (const [k, v] of r.searchParams) if (k !== 'redirect_mode' && k !== 'redirect_uri') back.searchParams.set(k, v)
  if (back.searchParams.get('error')) throw new ConnectError(`${new URL(origin).host} refused: ${String(back.searchParams.get('error_description') ?? back.searchParams.get('error')).slice(0, 200)}`)
  // The app's callback sends the browser on to the service's MCP callback with the app's own code.
  let at = back.toString()
  for (let hops = 0; hops < 3; hops++) {
    if (at.startsWith(o.stopAt)) return at
    const res = await step(fetchFn, jar, at, { headers: { accept: 'text/html' } })
    const next = location(res, at)
    if (!next) throw new ConnectError(`${new URL(at).host} didn't send the sign-in back (${res.status})`)
    if (next.startsWith(o.stopAt)) return next
    if (!o.appOrigins.includes(new URL(next).origin)) throw new ConnectError(`the sign-in went on to ${new URL(next).host}`)
    at = next
  }
  throw new ConnectError('the sign-in kept redirecting')
}

/** A walk waiting on the owner's approval: kept in memory for ten minutes, for one owner. */
export interface PendingConnect {
  id: string
  owner: string
  agent: string
  slug: string
  app: ConnectApp
  jar: CookieJar
  pageUrl: string
  data: AuthorizeData
  expires: number
}

export class PendingConnects {
  private m = new Map<string, PendingConnect>()
  add(p: Omit<PendingConnect, 'id' | 'expires'>): PendingConnect {
    const now = Date.now()
    for (const [k, v] of this.m) if (v.expires < now) this.m.delete(k)
    while (this.m.size >= 100) this.m.delete(this.m.keys().next().value!)
    const id = crypto.randomBytes(18).toString('base64url')
    const full = { ...p, id, expires: now + 10 * 60_000 }
    this.m.set(id, full)
    return full
  }
  /** The walk, for its owner only; undefined once it expired or was used. */
  get(id: string, owner: string, agent: string): PendingConnect | undefined {
    const p = this.m.get(id)
    if (!p || p.expires < Date.now() || p.owner !== owner || p.agent !== agent) return undefined
    return p
  }
  take(id: string, owner: string, agent: string): PendingConnect | undefined {
    const p = this.get(id, owner, agent)
    if (p) this.m.delete(id)
    return p
  }
}
