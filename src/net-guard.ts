// Outbound requests to hosts nobody on the operator's side chose: a DID document's PDS, a handle's
// well-known file, a group host, a tile's blobs, a chat attachment's link. The address policy
// (isPrivateAddress: no private, loopback, link-local, tailnet, NAT64 or IPv4-mapped forms of those)
// is applied to the addresses the socket actually connects to, in the socket's own DNS lookup, so a
// name that answers with a public address for a check and a private one for the connection
// (DNS rebinding) can't get through. Redirects are handed back, or followed with every hop checked
// the same way. Origins the operator configured (`trusted`: the installation's own PDS and PLC, dev
// stacks, tests) skip the checks and go through the global fetch, as before.

import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { Readable } from 'node:stream'
import { isPrivateAddress } from './atproto/identity.ts'
import { dropped } from './dropped.ts'
import { allowsHost, allowsResolved, privateHint } from './private-hosts.ts'

/** A request refused by the address policy. */
export class UnsafeAddress extends Error {}

type MakeError = (message: string) => Error

const unsafe: MakeError = (m) => new UnsafeAddress(m)

/**
 * A `lookup` for net/http/https that resolves every address of a name and refuses the connection
 * when any of them is private, unless the operator allowed the name or those addresses
 * (LANGUID_PRIVATE_HOSTS, src/private-hosts.ts). `error` makes the refusal (each caller has its own error type).
 */
export function guardedLookup(error: MakeError = unsafe): net.LookupFunction {
  return (hostname, options, cb) => {
    dns.lookup(hostname, { ...options, all: true }, (err, list) => {
      if (err) return cb(err, '')
      if (!list.length) return cb(error(`cannot resolve ${hostname}`), '')
      const priv = list.filter((a) => isPrivateAddress(a.address)).map((a) => a.address)
      if (!allowsResolved(hostname, priv)) return cb(error(`refusing ${hostname}: it resolves to a private address${privateHint(hostname)}`), '')
      if (options.all) return cb(null, list)
      cb(null, list[0].address, list[0].family)
    })
  }
}

const defaultLookup = guardedLookup()
// Agents of their own, so a pooled socket was always opened through the guarded lookup.
const agents = { 'http:': new http.Agent({ keepAlive: true, lookup: defaultLookup }), 'https:': new https.Agent({ keepAlive: true, lookup: defaultLookup }) }

export interface SafeFetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string | Uint8Array<ArrayBuffer>
  signal?: AbortSignal
  /** Origins that skip the checks (operator-configured: the installation's own PDS and PLC, dev stacks, tests). */
  trusted?: string[]
  /** 'manual' (the default) returns a 3xx as it is; 'follow' follows up to `maxRedirects`, each hop checked. */
  redirect?: 'manual' | 'follow'
  maxRedirects?: number
  /** Allow http:// as well as https:// (web pages). */
  allowHttp?: boolean
  /** Makes the refusals; UnsafeAddress by default. */
  error?: MakeError
}

/** Throws unless `u` is a URL the policy lets the host call: https (or http with allowHttp), no credentials, no private address literal. */
export function checkUrl(u: URL, o: { allowHttp?: boolean; error?: MakeError } = {}) {
  const error = o.error ?? unsafe
  if (u.protocol !== 'https:' && !(o.allowHttp && u.protocol === 'http:')) throw error(`refusing ${u.origin}: only https hosts can be reached`)
  if (u.username || u.password) throw error(`refusing ${u.host}: the URL has a user name or password`)
  const host = u.hostname.replace(/^\[|\]$/g, '')
  // An address literal never goes through a lookup: check it here.
  if (net.isIP(host) && isPrivateAddress(host) && !allowsHost(host)) throw error(`refusing ${host}: it resolves to a private address${privateHint(host)}`)
  // Names only a local network or a cloud's private DNS answers (metadata.google.internal, Fly's .internal and
  // .flycast, localhost): refused by name too, whatever they resolve to, unless the operator allowed the name.
  if (!net.isIP(host) && isLocalName(host) && !allowsHost(host)) throw error(`refusing ${host}: a local name${privateHint(host)}`)
}

/** A name only a local network or a cloud's private DNS answers: dotless, localhost, .internal, .flycast, .local, .home.arpa. */
export function isLocalName(host: string): boolean {
  return !host.includes('.') || /(^|\.)(localhost|internal|flycast|local|home\.arpa)\.?$/i.test(host)
}

/** One request, through the guarded lookup and agent, as a Response whose body streams. */
function requestOnce(u: URL, init: { method: string; headers: Record<string, string>; body?: string | Uint8Array<ArrayBuffer>; signal?: AbortSignal }, lookup: net.LookupFunction): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http
    const headers = { ...init.headers }
    if (init.body !== undefined) headers['content-length'] = String(Buffer.byteLength(init.body))
    const req = mod.request(
      u,
      {
        method: init.method,
        headers,
        lookup,
        // The shared agent when its lookup is the one asked for; otherwise one connection of its own.
        agent: lookup === defaultLookup ? agents[u.protocol as 'http:' | 'https:'] : false,
        signal: init.signal,
      },
      (res) => {
        const out = new Headers()
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue
          for (const x of Array.isArray(v) ? v : [v]) out.append(k, x)
        }
        const status = res.statusCode ?? 0
        const noBody = status === 204 || status === 205 || status === 304 || init.method === 'HEAD'
        if (noBody) res.resume()
        resolve(new Response(noBody ? null : (Readable.toWeb(res) as ReadableStream), { status: status < 200 || status > 599 ? 502 : status, headers: out }))
      },
    )
    req.on('error', reject)
    if (init.body !== undefined) req.write(init.body)
    req.end()
  })
}

/**
 * fetch for a URL from outside: every connection checked as it is made (see the top of this file),
 * redirects returned or followed with each hop checked. Trusted origins use the global fetch.
 */
export async function safeFetch(input: string | URL, init: SafeFetchInit = {}): Promise<Response> {
  const error = init.error ?? unsafe
  const lookup = init.error ? guardedLookup(init.error) : defaultLookup
  const trusted = init.trusted ?? []
  const max = init.redirect === 'follow' ? (init.maxRedirects ?? 5) : 0
  let u = new URL(input)
  let method = (init.method ?? 'GET').toUpperCase()
  let body = init.body
  let headers = { ...init.headers }
  // A trusted origin is trusted only when reached from the start or from another trusted hop: an
  // outside server can't redirect the service into its own PDS (with the PDS's bypass key attached).
  let fromTrusted = true
  for (let hop = 0; ; hop++) {
    let res: Response
    const isTrusted: boolean = fromTrusted && trusted.includes(u.origin)
    fromTrusted = isTrusted
    if (isTrusted) {
      res = await fetch(u, { method, headers, body, signal: init.signal, redirect: 'manual' })
    } else {
      checkUrl(u, { allowHttp: init.allowHttp, error })
      res = await requestOnce(u, { method, headers, body, signal: init.signal }, lookup)
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (init.redirect !== 'follow' || !location) return res
    await res.body?.cancel()
    if (hop >= max) throw error(`more than ${max} redirects`)
    const next = new URL(location, u)
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      method = method === 'HEAD' ? 'HEAD' : 'GET'
      body = undefined
      headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !/^content-/i.test(k)))
    }
    // Credentials meant for one origin never go to another.
    if (next.origin !== u.origin) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !/^(authorization|cookie|proxy-authorization)$/i.test(k)))
    u = next
  }
}

export class TooBig extends Error {}

/** Stop reading a body nobody will read: a failure doing so (the body already errored) changes nothing. */
export async function discard(body: ReadableStream | ReadableStreamDefaultReader | null | undefined) {
  try {
    await body?.cancel()
  } catch (e) {
    dropped('Already closed or errored: nothing left to stop', e)
  }
}

/**
 * A response's body, read as it streams, refused (TooBig, the rest cancelled) once it passes `max` bytes: a declared
 * Content-Length over it is refused before reading, and a body that lies about its length stops at the cap.
 */
export async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  if (Number(res.headers.get('content-length') ?? 0) > max) {
    await discard(res.body)
    throw new TooBig('too big')
  }
  if (!res.body) return new Uint8Array(0)
  const reader = res.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await discard(reader)
      throw new TooBig('too big')
    }
    parts.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}
