// Outbound requests to remote MCP servers and their OAuth servers, from the host. Every URL goes
// through the same SSRF checks as ai.languid.xrpc.call (src/atproto/service-proxy.ts): HTTPS only,
// no user name or password in the URL, no local names, every address the name resolves to public
// (checked as the socket connects, so DNS rebinding can't get past it), never Languid's own origin,
// and redirects are handed back to the caller rather than followed.

import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { Readable } from 'node:stream'
import { isPrivateAddress } from './atproto/identity.ts'
import type { McpFetch } from './mcp-client.ts'
import { guardedLookup, readCapped, TooBig } from './net-guard.ts'
import { allowsHost, privateHosts } from './private-hosts.ts'

export class UnsafeUrl extends Error {}

export interface GuardOptions {
  /** Languid's own origins: never called. */
  selfOrigins?: string[]
  /** Origins allowed without the checks (tests and dev stacks only). */
  trusted?: string[]
}

/** The URL, if it's one the host may call; throws UnsafeUrl saying why not. */
export function checkMcpUrl(raw: unknown, o: GuardOptions = {}): URL {
  if (typeof raw !== 'string' || !raw.trim()) throw new UnsafeUrl('give the server\'s URL')
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    throw new UnsafeUrl(`${String(raw).slice(0, 200)} is not a URL`)
  }
  if (o.trusted?.includes(u.origin)) return u
  const host = u.hostname.replace(/^\[|\]$/g, '')
  // A host the operator allowed (LANGUID_PRIVATE_HOSTS, self-hosting only) may be on plain http: tailnet and LAN services often have no certificate.
  const allowed = allowsHost(host)
  const instead = privateHosts().hint ? `; add ${host} to LANGUID_PRIVATE_HOSTS to allow it` : '; run a local server through a computer instead'
  if (u.protocol !== 'https:' && !(allowed && u.protocol === 'http:')) throw new UnsafeUrl(`only https:// servers can be added here${instead}`)
  if (u.username || u.password) throw new UnsafeUrl('leave the user name and password out of the URL')
  if (net.isIP(host) && isPrivateAddress(host) && !allowed) throw new UnsafeUrl(`${host} is a private address${privateHosts().hint ? instead : ''}`)
  if (!allowed && (/^(localhost|.*\.localhost|.*\.internal|.*\.local|.*\.ts\.net)$/i.test(host) || !host.includes('.'))) throw new UnsafeUrl(`${host} is a local name${instead}`)
  if (o.selfOrigins?.some((s) => sameOrigin(s, u))) throw new UnsafeUrl('that is Languid itself')
  return u
}

const sameOrigin = (s: string, u: URL) => {
  try {
    return new URL(s).origin === u.origin
  } catch {
    return false
  }
}

const lookup = guardedLookup((m) => new UnsafeUrl(m))

/**
 * A fetch for MCP servers and OAuth endpoints with the checks above. Responses stream (event
 * streams work); a 3xx comes back as it is, never followed.
 */
export function guardedMcpFetch(o: GuardOptions = {}): McpFetch {
  return (raw, init) => {
    let u: URL
    try {
      u = checkMcpUrl(raw, o)
    } catch (e) {
      return Promise.reject(e)
    }
    const trusted = o.trusted?.includes(u.origin)
    return new Promise<Response>((resolve, reject) => {
      const mod = u.protocol === 'https:' ? https : http
      const req = mod.request(
        u,
        {
          method: init.method,
          headers: { 'user-agent': 'Languid-MCP/1 (+https://languid.ai)', ...init.headers, ...(init.body !== undefined ? { 'content-length': String(Buffer.byteLength(init.body)) } : {}) },
          ...(trusted ? {} : { lookup }),
          signal: init.signal,
        },
        (res) => {
          const headers = new Headers()
          for (const [k, v] of Object.entries(res.headers)) {
            if (v === undefined) continue
            for (const x of Array.isArray(v) ? v : [v]) headers.append(k, x)
          }
          const status = res.statusCode ?? 0
          const noBody = status === 204 || status === 304 || init.method === 'HEAD'
          if (noBody) res.resume()
          resolve(new Response(noBody ? null : (Readable.toWeb(res) as ReadableStream), { status: status < 200 || status > 599 ? 502 : status, headers }))
        },
      )
      req.on('error', reject)
      if (init.body !== undefined) req.write(init.body)
      req.end()
    })
  }
}

/** A GET or form POST to an OAuth endpoint through `f`, as JSON. */
export async function fetchJson(f: McpFetch, url: string, init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } = {}): Promise<{ status: number; json: any; headers: Headers }> {
  const res = await f(url, { method: init.method ?? 'GET', headers: { accept: 'application/json', ...init.headers }, body: init.body, signal: init.signal ?? AbortSignal.timeout(15_000) })
  // Read as it streams, stopping at 1 MB: an endpoint that sends more never fills memory.
  let text = ''
  try {
    text = new TextDecoder().decode(await readCapped(res, 1_000_000))
  } catch (e) {
    if (e instanceof TooBig) throw new Error(`${new URL(url).host} sent too much`)
  }
  let json: any
  try {
    json = text ? JSON.parse(text) : undefined
  } catch {
    json = undefined
  }
  return { status: res.status, json, headers: res.headers }
}
