// Static sites an agent publishes to its public repo, and the host that serves them.
//
// A site is one place.wisp.fs record (wisp.place's lexicon, https://docs.wisp.place/lexicons/place-wisp-fs/),
// so other wisp hosts and tools can read it: the record key is the site's name, and `root` is a tree
// of directories and files. Each file is gzipped and uploaded as a blob of type
// application/octet-stream; the file's own type is in the tree. The service serves sites at
// https://<LANGUID_SITES_HOST>/<handle or DID>/<site>/<path>, or at /_sites/ on a loopback service
// for development. That host has no cookies, no sign-in and no other routes, and every page runs
// sandboxed, so a site's scripts can't act as a signed-in owner on the main origin.

import type http from 'node:http'
import zlib from 'node:zlib'
import { safeFetch } from './net-guard.ts'
import { PREVIEW_COOKIE, PREVIEW_COOKIE_TTL_MS, PREVIEW_PARAM, previewToken, previewTokenOk, type SiteDrafts } from './site-drafts.ts'
import { getEnv } from './config.ts'

export const SITE_NSID = 'place.wisp.fs'

/** Files in one site; wisp's lexicon allows more, but the whole tree has to fit one record. */
export const MAX_SITE_FILES = 200
/** All of a site's files together, before compression. */
export const MAX_SITE_BYTES = 10 * 1024 * 1024
const MAX_NAME = 255
const MAX_DEPTH = 16
export const SITE_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

// ---- the record ------------------------------------------------------------------------------

export interface BlobRef {
  $type: 'blob'
  ref: { $link: string }
  mimeType: string
  size: number
}

export interface SiteFile {
  $type?: 'place.wisp.fs#file'
  type: 'file'
  blob: BlobRef
  encoding?: 'gzip'
  mimeType?: string
  /** The blob holds base64 text of the (maybe gzipped) bytes; some wisp clients wrote this. */
  base64?: boolean
}

export interface SiteDirectory {
  $type?: 'place.wisp.fs#directory'
  type: 'directory'
  entries: { name: string; node: SiteFile | SiteDirectory | { $type: string; type?: string } }[]
}

export interface SiteRecord {
  $type: typeof SITE_NSID
  site: string
  root: SiteDirectory
  fileCount: number
  createdAt: string
}

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json',
  map: 'application/json',
  webmanifest: 'application/manifest+json',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  xml: 'application/xml',
  csv: 'text/csv; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  webm: 'video/webm',
  pdf: 'application/pdf',
  wasm: 'application/wasm',
}

/** A file's content type from its name; application/octet-stream when the extension is unknown. */
export function mimeOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return (dot >= 0 && MIME[name.slice(dot + 1).toLowerCase()]) || 'application/octet-stream'
}

const MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(;\s*[a-z0-9-]+=[a-z0-9-]+)?$/i
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/

/** A site name: a lowercase slug, which is also the record key. */
export function siteNameOf(value: unknown): string {
  if (typeof value !== 'string' || !SITE_NAME_RE.test(value)) throw new Error('site must be a lowercase slug: a-z, 0-9 and dashes, at most 63, like "my-site"')
  return value
}

/** A file's path as its segments: no leading slash, no "." or "..", no empty parts. */
export function pathOf(value: unknown): string[] {
  if (typeof value !== 'string' || !value) throw new Error('each file needs a path, like "index.html" or "css/site.css"')
  const parts = value.replace(/^\.?\//, '').split('/')
  for (const p of parts) {
    if (!p || p === '.' || p === '..') throw new Error(`path ${JSON.stringify(value)} has an empty, "." or ".." part`)
    if (p.length > MAX_NAME) throw new Error(`path ${JSON.stringify(value)} has a part over ${MAX_NAME} characters`)
    if (/[\u0000-\u001f\u007f\\]/.test(p)) throw new Error(`path ${JSON.stringify(value)} has a control character or backslash`)
  }
  if (parts.length > MAX_DEPTH) throw new Error(`path ${JSON.stringify(value)} is more than ${MAX_DEPTH} levels deep`)
  return parts
}

export interface FileInput {
  path: string[]
  bytes: Buffer
  mimeType: string
}

/**
 * The files of a publish call, checked: each `{ path, data, encoding?, mimeType? }`, where data is
 * text (encoding "utf8", the default) or base64. Throws, naming the file, on anything off.
 */
export function filesOf(value: unknown): FileInput[] {
  if (!Array.isArray(value) || !value.length) throw new Error('files is required: a list of { path, data, encoding?, mimeType? }')
  if (value.length > MAX_SITE_FILES) throw new Error(`a site has at most ${MAX_SITE_FILES} files (got ${value.length})`)
  const out: FileInput[] = []
  const seen = new Set<string>()
  let total = 0
  for (const f of value) {
    if (!f || typeof f !== 'object') throw new Error('each file must be an object: { path, data, encoding?, mimeType? }')
    const path = pathOf(f.path)
    const key = path.join('/')
    if (seen.has(key)) throw new Error(`${key} is listed twice`)
    seen.add(key)
    if (typeof f.data !== 'string') throw new Error(`${key}: data is required (a string)`)
    const encoding = f.encoding ?? 'utf8'
    let bytes: Buffer
    if (encoding === 'utf8') bytes = Buffer.from(f.data, 'utf8')
    else if (encoding === 'base64') {
      const data = f.data.replace(/^data:[^,]*;base64,/i, '').replace(/\s+/g, '')
      if (!BASE64_RE.test(data)) throw new Error(`${key}: data isn't base64`)
      bytes = Buffer.from(data, 'base64')
    } else throw new Error(`${key}: encoding must be "utf8" or "base64"`)
    let mimeType = typeof f.mimeType === 'string' && f.mimeType.trim() ? f.mimeType.trim() : mimeOf(path[path.length - 1])
    if (!MIME_RE.test(mimeType)) throw new Error(`${key}: mimeType must be one type, like text/html (got ${JSON.stringify(mimeType)})`)
    if (/^text\/|javascript|json|xml|svg/i.test(mimeType) && !/charset=/i.test(mimeType) && encoding === 'utf8') mimeType = `${mimeType}; charset=utf-8`
    total += bytes.length
    if (total > MAX_SITE_BYTES) throw new Error(`the files come to over ${MAX_SITE_BYTES / 1024 / 1024} MB; at most that much per site`)
    out.push({ path, bytes, mimeType })
  }
  // A name can't be both a file and a directory.
  for (const k of seen) {
    const parts = k.split('/')
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      if (seen.has(dir)) throw new Error(`${dir} is both a file and a directory`)
    }
  }
  return out
}

/** Gzip, the same way every time, so publishing unchanged files uploads the same blobs. */
export const gzip = (bytes: Buffer) => zlib.gzipSync(bytes, { level: 9 })

/** The tree for a site, from its files and the blob each was uploaded as. */
export function buildRoot(files: { path: string[]; mimeType: string; blob: BlobRef }[]): SiteDirectory {
  const root: SiteDirectory = { type: 'directory', entries: [] }
  for (const f of files) {
    let dir = root
    for (const name of f.path.slice(0, -1)) {
      let next = dir.entries.find((e) => e.name === name)?.node as SiteDirectory | undefined
      if (!next) {
        next = { $type: 'place.wisp.fs#directory', type: 'directory', entries: [] }
        dir.entries.push({ name, node: next })
      }
      dir = next
    }
    dir.entries.push({ name: f.path[f.path.length - 1], node: { $type: 'place.wisp.fs#file', type: 'file', blob: f.blob, encoding: 'gzip', mimeType: f.mimeType } })
  }
  const sort = (d: SiteDirectory) => {
    d.entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const e of d.entries) if (e.node.type === 'directory') sort(e.node as SiteDirectory)
  }
  sort(root)
  return root
}

/** Where a site is served. LANGUID_SITES_HOST names the sites host; without it, the service's own /_sites/. */
export function siteUrl(handle: string, site: string, serviceUrl?: string): string {
  return `${sitesBase(serviceUrl)}/${handle}/${site}/`
}

export function sitesBase(serviceUrl?: string): string {
  const host = getEnv('LANGUID_SITES_HOST')?.trim()
  if (host) return host.includes('://') ? host.replace(/\/+$/, '') : `https://${host}`
  return `${(serviceUrl ?? '').replace(/\/+$/, '')}/_sites`
}

/** The sites host's name (no port), when one is configured. */
export function sitesHostname(): string | undefined {
  const host = getEnv('LANGUID_SITES_HOST')?.trim()
  if (!host) return undefined
  try {
    return new URL(host.includes('://') ? host : `https://${host}`).hostname.toLowerCase()
  } catch {
    return undefined
  }
}

// ---- serving ---------------------------------------------------------------------------------

const RECORD_TTL_MS = 60_000
const MAX_RECORDS = 1000
const MAX_CACHED_BYTES = 64 * 1024 * 1024
/** Largest blob the host will fetch; sites from other wisp tools may have bigger files than ours. */
const MAX_FETCH_BYTES = 8 * 1024 * 1024

/**
 * Headers on everything the sites host sends. The CSP's sandbox gives each page an opaque origin,
 * so it can't read or send the main origin's cookies (sites.<domain> is same-site with it) and
 * connect-src keeps its fetches to the sites host. Scripts and styles of its own still run.
 */
export const SITE_HEADERS: Record<string, string> = {
  'content-security-policy': [
    "default-src 'self' data: blob:",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    "font-src 'self' data: https:",
    "connect-src 'self'",
    "form-action 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads',
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  // A sandboxed page's own fetches come from an opaque origin; public files, never with credentials.
  'access-control-allow-origin': '*',
  'cross-origin-resource-policy': 'cross-origin',
}

/** The sites host's origin (https://sites.example), when one is configured. */
export function sitesOrigin(): string | undefined {
  const host = getEnv('LANGUID_SITES_HOST')?.trim()
  if (!host) return undefined
  try {
    return new URL(host.includes('://') ? host : `https://${host}`).origin
  } catch {
    return undefined
  }
}

/**
 * SITE_HEADERS, with the sites host's origin named in connect-src. The sandbox gives a page an opaque origin, and
 * WebKit matches 'self' against that, so a page's fetch of its own files was refused in Safari while Chromium let it
 * through (cameron-stream, 2026-12-13). Naming the origin lets both reach the sites host, and nothing else.
 */
export function siteHeaders(origin = sitesOrigin()): Record<string, string> {
  if (!origin) return SITE_HEADERS
  return { ...SITE_HEADERS, 'content-security-policy': SITE_HEADERS['content-security-policy'].replace("connect-src 'self'", `connect-src 'self' ${origin}`) }
}

/** A draft preview's headers: a site's sandbox, but not public (no CORS) and never in a frame. */
export function draftHeaders(origin = sitesOrigin()): Record<string, string> {
  return {
    'content-security-policy': `${siteHeaders(origin)['content-security-policy']}; frame-ancestors 'none'`,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
  }
}

/** One cookie's value from a Cookie header. */
function cookieOf(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').slice(0, 8192).split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim()
  }
  return undefined
}

export interface SitesOptions {
  /** The installation's PDS, where sites live unless `pdsFor` names another. */
  pds: () => string
  /** The PDS an agent's repo lives on, when it isn't the installation's (an account signed in from bsky.social, say). */
  pdsFor?: (did: string) => string | undefined
  /** The DID of an agent of this service, by handle or DID; undefined for anyone else. */
  lookup: (handleOrDid: string) => string | undefined
  log?: (s: string) => void
  fetch?: typeof fetch
  /** Drafts waiting on an owner's answer (src/site-drafts.ts), served at /_preview/<id>/ to their owner only. */
  drafts?: () => SiteDrafts | undefined
  /** The service's own origin, where a preview without its cookie goes to sign in. */
  serviceUrl?: () => string | undefined
}

class Lru<V> {
  private map = new Map<string, { value: V; size: number }>()
  private bytes = 0
  private maxBytes: number
  private maxItems: number
  constructor(maxBytes: number, maxItems: number) {
    this.maxBytes = maxBytes
    this.maxItems = maxItems
  }
  get(key: string): V | undefined {
    const hit = this.map.get(key)
    if (!hit) return undefined
    this.map.delete(key)
    this.map.set(key, hit)
    return hit.value
  }
  set(key: string, value: V, size: number) {
    const old = this.map.get(key)
    if (old) {
      this.bytes -= old.size
      this.map.delete(key)
    }
    if (size > this.maxBytes) return
    this.map.set(key, { value, size })
    this.bytes += size
    while (this.bytes > this.maxBytes || this.map.size > this.maxItems) {
      const [k, v] = this.map.entries().next().value!
      this.map.delete(k)
      this.bytes -= v.size
    }
  }
  delete(key: string) {
    const old = this.map.get(key)
    if (!old) return
    this.bytes -= old.size
    this.map.delete(key)
  }
}

/** Hosts in this process, told when a site changes so they don't serve its old record for a minute. */
const hosts = new Set<SiteHost>()
export const siteChanged = (did: string, site: string) => hosts.forEach((h) => h.forget(did, site))

/** The origin of the service's own PDS, the one place site fetches skip the guard. */
function trustedOrigin(pds: string): string[] {
  try {
    return [new URL(pds).origin]
  } catch {
    return []
  }
}

type Send = (status: number, headers: Record<string, string>, body?: Buffer | string) => void

export class SiteHost {
  private records = new Lru<{ at: number; record: SiteRecord | null }>(Infinity, MAX_RECORDS)
  private blobs = new Lru<Buffer>(MAX_CACHED_BYTES, 10_000)
  private fetch: typeof fetch
  private opts: SitesOptions
  constructor(opts: SitesOptions) {
    this.opts = opts
    // An owner's agent may live on their own PDS: what it answers is outside input. Every fetch is
    // guarded except to this service's own PDS. A PDS can hand a blob off to object storage;
    // safeFetch checks each hop. Record lookups still don't follow redirects.
    this.fetch = opts.fetch ?? (((u: string | URL, init?: RequestInit) => safeFetch(u, {
      trusted: trustedOrigin(opts.pds()), signal: init?.signal ?? undefined,
      redirect: init?.redirect === 'follow' ? 'follow' : 'manual', maxRedirects: 3,
    })) as typeof fetch)
    hosts.add(this)
  }

  close() {
    hosts.delete(this)
  }

  /** Forget a site's cached record, after its agent publishes or deletes it here. */
  forget(did: string, site: string) {
    this.records.delete(`${did}/${site}`)
  }

  private pdsOf(did: string): string {
    return this.opts.pdsFor?.(did) ?? this.opts.pds()
  }

  private async record(did: string, site: string): Promise<SiteRecord | null> {
    const key = `${did}/${site}`
    const hit = this.records.get(key)
    if (hit && Date.now() - hit.at < RECORD_TTL_MS) return hit.record
    const u = new URL('/xrpc/com.atproto.repo.getRecord', this.pdsOf(did))
    u.search = new URLSearchParams({ repo: did, collection: SITE_NSID, rkey: site }).toString()
    const res = await this.fetch(u, { signal: AbortSignal.timeout(10_000) })
    let record: SiteRecord | null = null
    if (res.ok) {
      const body: any = await res.json()
      const v = body?.value
      record = v && typeof v === 'object' && v.root?.type === 'directory' && Array.isArray(v.root.entries) ? v : null
    } else if (res.status !== 400 && res.status !== 404) {
      throw new Error(`the PDS answered ${res.status} for ${key}`)
    } else await res.body?.cancel()
    this.records.set(key, { at: Date.now(), record }, 0)
    return record
  }

  private async blob(did: string, cid: string): Promise<Buffer> {
    // Keyed by whose blob it is: another site naming the same CID gets its own PDS's bytes, never these.
    const key = `${did}/${cid}`
    const hit = this.blobs.get(key)
    if (hit) return hit
    const u = new URL('/xrpc/com.atproto.sync.getBlob', this.pdsOf(did))
    u.search = new URLSearchParams({ did, cid }).toString()
    const res = await this.fetch(u, { signal: AbortSignal.timeout(20_000), redirect: 'follow' })
    if (!res.ok || !res.body) {
      await res.body?.cancel()
      throw Object.assign(new Error(`the PDS answered ${res.status} for blob ${cid}`), { status: res.status })
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength
      if (size > MAX_FETCH_BYTES) throw new Error(`blob ${cid} is over ${MAX_FETCH_BYTES} bytes`)
      chunks.push(Buffer.from(chunk))
    }
    const data = Buffer.concat(chunks)
    this.blobs.set(key, data, data.length)
    return data
  }

  /**
   * Answer one request on the sites host. `path` is the URL path below the host (or below /_sites/),
   * starting with "/"; `prefix` is what comes before it, for redirects.
   */
  async serve(req: http.IncomingMessage, res: http.ServerResponse, path: string, prefix = '') {
    const head = req.method === 'HEAD'
    const send: Send = (status, headers, body) => {
      res.writeHead(status, { ...siteHeaders(), ...headers })
      res.end(head ? undefined : body)
    }
    const notFound = (what = 'Nothing here.') =>
      send(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60' }, notFoundPage(what))
    if (req.method !== 'GET' && !head) return send(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' }, 'Only GET and HEAD.\n')
    if (path === '/' || path === '') return send(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' }, indexPage())
    let parts: string[]
    try {
      parts = path.split('/').slice(1).map((p) => decodeURIComponent(p))
    } catch {
      return notFound()
    }
    const [who, site, ...rest] = parts
    if (who === '_preview' && site !== undefined) return this.serveDraft(req, res, site, rest, prefix)
    if (!who || site === undefined) return notFound()
    if (!SITE_NAME_RE.test(site)) return notFound()
    const did = this.opts.lookup(who)
    if (!did) return notFound('No agent here by that name.')
    // /<agent>/<site> → /<agent>/<site>/, so the site's relative links resolve inside it.
    if (!rest.length) return send(301, { location: `${prefix}/${encodeURIComponent(who)}/${site}/`, 'cache-control': 'public, max-age=300' })
    if (rest.some((p) => p === '..' || p === '.' || p.includes('\0'))) return notFound()

    let record: SiteRecord | null
    try {
      record = await this.record(did, site)
    } catch (e: any) {
      this.opts.log?.(`sites: ${who}/${site}: ${e?.message ?? e}`)
      return send(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }, "Couldn't reach this site's records. Try again shortly.\n")
    }
    if (!record) return notFound('No site here by that name.')
    return this.walk(req, record.root, rest, (cid) => this.blob(did, cid), send, notFound)
  }

  /**
   * A draft's preview, at /_preview/<id>/<path>: only with this draft's cookie, or the handoff token the service's
   * /sites/preview/<id>/ gave after checking the owner's sign-in (which it trades for the cookie). Anyone else goes
   * there to sign in. Never cached, never indexed, never framed, and no CORS: it is not public.
   */
  private async serveDraft(req: http.IncomingMessage, res: http.ServerResponse, id: string, rest: string[], prefix: string) {
    const head = req.method === 'HEAD'
    const extra: Record<string, string> = {}
    const send: Send = (status, headers, body) => {
      res.writeHead(status, { ...draftHeaders(), ...headers, ...extra, 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow' })
      res.end(head ? undefined : body)
    }
    const notFound = (what = 'This preview is gone: the site was published, or the request was denied or expired.') => send(404, { 'content-type': 'text/html; charset=utf-8' }, notFoundPage(what))
    if (!/^[a-f0-9]{32}$/.test(id) || rest.some((p) => p === '..' || p === '.' || p.includes('\0'))) return notFound('Nothing here.')
    const url = new URL(req.url ?? '/', 'http://x')
    const handoff = url.searchParams.get(PREVIEW_PARAM) ?? undefined
    const signed = previewTokenOk('cookie', id, cookieOf(req.headers.cookie, PREVIEW_COOKIE))
    if (!signed && !previewTokenOk('handoff', id, handoff)) {
      const back = `${(this.opts.serviceUrl?.() ?? '').replace(/\/+$/, '')}/sites/preview/${id}/${rest.map(encodeURIComponent).join('/')}`
      return send(303, { location: back })
    }
    if (!signed) {
      const secure = (this.opts.serviceUrl?.() ?? '').startsWith('https:') || req.headers['x-forwarded-proto'] === 'https'
      // SameSite=None so the draft's own images and styles carry it: its sandboxed page has an opaque origin.
      extra['set-cookie'] = `${PREVIEW_COOKIE}=${previewToken('cookie', id)}; Path=${prefix}/_preview/${id}/; Max-Age=${PREVIEW_COOKIE_TTL_MS / 1000}; HttpOnly; ${secure ? 'SameSite=None; Secure' : 'SameSite=Lax'}`
    }
    if (!rest.length) return send(301, { location: `${prefix}/_preview/${id}/${url.search}` })
    const meta = this.opts.drafts?.()?.meta(id)
    if (!meta) return notFound()
    const drafts = this.opts.drafts!()!
    const blob = async (sha: string) => {
      const b = drafts.file(id, sha)
      if (!b) throw Object.assign(new Error(`draft ${id} has no file ${sha}`), { status: 404 })
      return b
    }
    return this.walk(req, meta.root, rest, blob, send, () => notFound('Nothing here.'))
  }

  /** Serve the file `rest` names in a site's tree: a directory's index.html, the site's 404.html for a missing path. */
  private async walk(req: http.IncomingMessage, root: SiteDirectory, rest: string[], blob: (cid: string) => Promise<Buffer>, send: Send, notFound: () => void) {
    // Walk the tree. A trailing slash (an empty last part) means the directory's index.html.
    let node: SiteFile | SiteDirectory = root
    const names = rest[rest.length - 1] === '' ? rest.slice(0, -1) : rest
    for (const name of names) {
      if (node.type !== 'directory') return this.missing(root, blob, send, notFound)
      const next: any = (node as SiteDirectory).entries.find((e) => e.name === name)?.node
      if (!next || (next.type !== 'file' && next.type !== 'directory')) return this.missing(root, blob, send, notFound)
      node = next
    }
    if (node.type === 'directory') {
      if (rest[rest.length - 1] !== '') {
        const url = new URL(req.url ?? '/', 'http://x')
        return send(301, { location: `${url.pathname}/${url.search}`, 'cache-control': 'public, max-age=300' })
      }
      const index: any = (node as SiteDirectory).entries.find((e) => e.name === 'index.html')?.node
      if (index?.type !== 'file') return this.missing(root, blob, send, notFound)
      node = index
    }
    return this.file(req, blob, node as SiteFile, 200, send)
  }

  /** A path the site doesn't have: its own 404.html at the root if it has one, else ours. */
  private async missing(root: SiteDirectory, blob: (cid: string) => Promise<Buffer>, send: Send, notFound: () => void) {
    const page: any = root.entries.find((e) => e.name === '404.html')?.node
    if (page?.type === 'file') return this.file(undefined, blob, page, 404, send)
    return notFound()
  }

  private async file(req: http.IncomingMessage | undefined, blob: (cid: string) => Promise<Buffer>, f: SiteFile, status: number, send: Send) {
    const cid = f.blob?.ref?.$link ?? (f.blob as any)?.cid
    if (typeof cid !== 'string' || !/^[a-z0-9]+$/i.test(cid)) return send(404, { 'content-type': 'text/plain; charset=utf-8' }, 'Not found.\n')
    const etag = `"${cid}"`
    const type = typeof f.mimeType === 'string' && MIME_RE.test(f.mimeType) ? f.mimeType : 'application/octet-stream'
    const headers: Record<string, string> = { 'content-type': type, etag, 'cache-control': 'public, max-age=60', vary: 'Accept-Encoding' }
    if (status === 200 && req?.headers['if-none-match'] === etag) return send(304, headers)
    let data: Buffer
    try {
      data = await blob(cid)
    } catch (e: any) {
      this.opts.log?.(`sites: blob ${cid}: ${e?.message ?? e}`)
      if (e?.status === 400 || e?.status === 404) return send(404, { 'content-type': 'text/plain; charset=utf-8' }, 'Not found.\n')
      return send(502, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }, "Couldn't fetch this file. Try again shortly.\n")
    }
    if (f.base64) data = Buffer.from(data.toString('latin1').replace(/\s+/g, ''), 'base64')
    if (f.encoding === 'gzip') {
      if (/\bgzip\b/.test(String(req?.headers['accept-encoding'] ?? ''))) return send(status, { ...headers, 'content-encoding': 'gzip' }, data)
      try {
        data = zlib.gunzipSync(data, { maxOutputLength: MAX_SITE_BYTES })
      } catch {
        return send(502, { 'content-type': 'text/plain; charset=utf-8' }, "This file isn't valid gzip.\n")
      }
    }
    return send(status, headers, data)
  }
}

const page = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>` +
  `<style>body{font:16px/1.5 system-ui,sans-serif;max-width:36rem;margin:15vh auto;padding:0 16px;color:#000;background:#fff}@media(prefers-color-scheme:dark){body{color:#fff;background:#000}}</style>${body}\n`

const notFoundPage = (what: string) => page('Not found', `<h1>Not found</h1><p>${what}</p>`)
const indexPage = () => page('Languid sites', '<h1>Languid sites</h1><p>Static sites published by Languid agents, at /&lt;agent&gt;/&lt;site&gt;/.</p>')
