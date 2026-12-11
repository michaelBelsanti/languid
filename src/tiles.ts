// Web Tiles (https://webtil.es/, DASL; Cameron, 2026-12-10: prototype agents that build tiles and publish them to their own
// account). A tile is a small web app that carries all its files and is cut off from the network: an `ing.dasl.masl` record
// whose `tile` is a MASL manifest, each resource a blob in the same repo. Agents publish one through
// ai.languid.account.publishTile (src/methods.ts), which goes through the account's gates like any write; the chat draws an
// ing.dasl.masl URI alone on a line as the running tile, from what TileReader here hands it (the manifest and every
// resource's bytes, checked against their CIDs), so the page never talks to a PDS itself.
//
// The CIDs are computed here: raw (0x55) sha2-256 for each resource, and the DRISL (dag-cbor, 0x71) CID of the manifest,
// which is what a later version's `prev` names.

import crypto from 'node:crypto'
import { resolveRepo, xrpcUrl } from './atproto/identity.ts'
import { safeFetch } from './net-guard.ts'
import { filesOf, type BlobRef } from './sites.ts'

export const TILE_NSID = 'ing.dasl.masl'
/** Most files in one tile, and bytes in all of them: what the chat will fetch and hand to the page at once. */
export const MAX_TILE_FILES = 100
export const MAX_TILE_BYTES = 5 * 1024 * 1024
const MAX_NAME = 100
const MAX_DESCRIPTION = 300

// ---- CIDs and DRISL ----

const B32 = 'abcdefghijklmnopqrstuvwxyz234567'

function b32(buf: Uint8Array): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = ((value << 8) | byte) & 0xffff
    bits += 8
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}

function unb32(s: string): Buffer {
  const out: number[] = []
  let bits = 0
  let value = 0
  for (const c of s) {
    const i = B32.indexOf(c)
    if (i < 0) throw new Error(`not base32: ${JSON.stringify(c)}`)
    value = ((value << 5) | i) & 0xffff
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

const sha256 = (b: Uint8Array) => crypto.createHash('sha256').update(b).digest()

/** A resource's CID: v1, raw, sha2-256. */
export const rawCid = (bytes: Uint8Array) => `b${b32(Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), sha256(bytes)]))}`

/** A CID string's bytes (base32 CIDv1 only). */
export function cidBytes(cid: string): Buffer {
  if (!/^b[a-z2-7]+$/.test(cid)) throw new Error(`not a base32 CIDv1: ${cid.slice(0, 80)}`)
  return unb32(cid.slice(1))
}

const head = (major: number, n: number | bigint): Buffer => {
  const v = BigInt(n)
  if (v < 24n) return Buffer.from([(major << 5) | Number(v)])
  if (v < 0x100n) return Buffer.from([(major << 5) | 24, Number(v)])
  if (v < 0x10000n) {
    const b = Buffer.alloc(3)
    b[0] = (major << 5) | 25
    b.writeUInt16BE(Number(v), 1)
    return b
  }
  if (v < 0x100000000n) {
    const b = Buffer.alloc(5)
    b[0] = (major << 5) | 26
    b.writeUInt32BE(Number(v), 1)
    return b
  }
  const b = Buffer.alloc(9)
  b[0] = (major << 5) | 27
  b.writeBigUInt64BE(v, 1)
  return b
}

/**
 * DRISL (dag-cbor) bytes of a value in atproto's JSON form: `{ $link }` is a CID (tag 42), `{ $bytes }` a byte string.
 * Map keys sort shortest first, then bytewise; numbers must be integers (a tile's manifest has no others); undefined is left out.
 */
export function drisl(v: unknown): Buffer {
  if (v === null) return Buffer.from([0xf6])
  if (v === true) return Buffer.from([0xf5])
  if (v === false) return Buffer.from([0xf4])
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new Error(`DRISL here takes whole numbers only (got ${v})`)
    return v >= 0 ? head(0, v) : head(1, -1 - v)
  }
  if (typeof v === 'string') {
    const b = Buffer.from(v, 'utf8')
    return Buffer.concat([head(3, b.length), b])
  }
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), v])
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(drisl)])
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    const keys = Object.keys(o).filter((k) => o[k] !== undefined)
    if (keys.length === 1 && keys[0] === '$link' && typeof o.$link === 'string') {
      const cid = Buffer.concat([Buffer.from([0]), cidBytes(o.$link)])
      return Buffer.concat([Buffer.from([0xd8, 42]), head(2, cid.length), cid])
    }
    if (keys.length === 1 && keys[0] === '$bytes' && typeof o.$bytes === 'string') return drisl(Buffer.from(o.$bytes, 'base64'))
    const sorted = keys.map((k) => [k, Buffer.from(k, 'utf8')] as const).sort(([, a], [, b]) => a.length - b.length || Buffer.compare(a, b))
    return Buffer.concat([head(5, sorted.length), ...sorted.flatMap(([k, kb]) => [Buffer.concat([head(3, kb.length), kb]), drisl(o[k])])])
  }
  throw new Error(`DRISL can't hold ${typeof v}`)
}

/** A manifest's CID: v1, DRISL (0x71), sha2-256 over its DRISL bytes. */
export const drislCid = (v: unknown) => `b${b32(Buffer.concat([Buffer.from([0x01, 0x71, 0x12, 0x20]), sha256(drisl(v))]))}`

// ---- building a tile ----

export interface TileSizing {
  width?: number
  height?: number
  minWidth?: number
  minHeight?: number
  maxWidth?: number
  maxHeight?: number
  fit?: 'none' | 'height' | 'width' | 'both'
}

export interface TileResource {
  src: BlobRef
  'content-type': string
}

/** The `tile` of an ing.dasl.masl record: a MASL manifest in bundle mode. */
export interface TileManifest {
  name: string
  description?: string
  icons?: { src: string }[]
  sizing?: TileSizing
  categories?: string[]
  prev?: { $link: string }
  resources: Record<string, TileResource>
}

export interface TileRecord {
  $type: typeof TILE_NSID
  cid: string
  tile: TileManifest
  createdAt: string
}

/** A file to publish: its tile path ("/" for index.html), bytes, content type and CID. */
export interface TileFile {
  path: string
  bytes: Buffer
  contentType: string
  cid: string
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const graphemes = (s: string) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)].length

const SIZE_KEYS = ['width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight'] as const

export function sizingOf(v: unknown): TileSizing | undefined {
  if (v === undefined || v === null) return undefined
  if (!isObj(v)) throw new Error('sizing must be an object: { width?, height?, fit? }')
  const out: TileSizing = {}
  for (const k of SIZE_KEYS) {
    const n = v[k]
    if (n === undefined) continue
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 48 || n > 4000) throw new Error(`sizing.${k} must be a number of CSS pixels, 48 to 4000`)
    out[k] = Math.round(n)
  }
  if (v.fit !== undefined) {
    if (v.fit !== 'none' && v.fit !== 'height' && v.fit !== 'width' && v.fit !== 'both') throw new Error('sizing.fit must be none, height, width or both')
    out.fit = v.fit
  }
  return Object.keys(out).length ? out : undefined
}

/** A tile's files, checked: index.html at the top becomes "/", every other file its own absolute path. */
export function tileFilesOf(value: unknown): TileFile[] {
  if (Array.isArray(value) && value.length > MAX_TILE_FILES) throw new Error(`a tile has at most ${MAX_TILE_FILES} files (got ${value.length})`)
  const files = filesOf(value).map((f) => {
    const joined = f.path.join('/')
    if (joined === 'manifest.json') throw new Error('manifest.json is not a file of the tile: give name, description and sizing instead')
    return { path: joined === 'index.html' ? '/' : `/${joined}`, bytes: f.bytes, contentType: f.mimeType, cid: rawCid(f.bytes) }
  })
  if (!files.some((f) => f.path === '/')) throw new Error('a tile needs an index.html at the top: it is what runs')
  const total = files.reduce((n, f) => n + f.bytes.length, 0)
  if (total > MAX_TILE_BYTES) throw new Error(`the files come to ${total} bytes; a tile has at most ${MAX_TILE_BYTES / 1024 / 1024} MB`)
  return files
}

/** The descriptive part of a manifest, checked: name, description, icon, sizing and categories. */
export function tileMetaOf(args: Record<string, unknown>, paths: string[]): Omit<TileManifest, 'resources'> {
  const name = typeof args.name === 'string' ? args.name.trim() : ''
  if (!name || graphemes(name) > MAX_NAME) throw new Error(`name is required, at most ${MAX_NAME} characters`)
  const description = typeof args.description === 'string' ? args.description.trim() : ''
  if (graphemes(description) > MAX_DESCRIPTION) throw new Error(`description is at most ${MAX_DESCRIPTION} characters`)
  let icons: { src: string }[] | undefined
  if (typeof args.icon === 'string' && args.icon) {
    const src = args.icon === 'index.html' ? '/' : `/${args.icon.replace(/^\.?\//, '')}`
    if (!paths.includes(src)) throw new Error(`icon ${args.icon} is not one of the files`)
    icons = [{ src }]
  }
  const sizing = sizingOf(args.sizing)
  let categories: string[] | undefined
  if (args.categories !== undefined) {
    if (!Array.isArray(args.categories) || args.categories.length > 8 || !args.categories.every((c) => typeof c === 'string' && c.length > 0 && c.length <= 40)) throw new Error('categories must be up to 8 short words')
    categories = args.categories as string[]
  }
  return { name, ...(description ? { description } : {}), ...(icons ? { icons } : {}), ...(sizing ? { sizing } : {}), ...(categories ? { categories } : {}) }
}

/** The record for a tile whose files are uploaded: `blobs` holds each file's blob ref, by path. */
export function tileRecord(meta: Omit<TileManifest, 'resources'>, files: TileFile[], blobs: Map<string, BlobRef>, prev?: string): TileRecord {
  const resources: Record<string, TileResource> = {}
  for (const f of files) {
    const src = blobs.get(f.path)
    if (!src) throw new Error(`${f.path} was not uploaded`)
    resources[f.path] = { src, 'content-type': f.contentType }
  }
  const tile: TileManifest = { ...meta, ...(prev ? { prev: { $link: prev } } : {}), resources }
  return { $type: TILE_NSID, cid: drislCid(tile), tile, createdAt: new Date().toISOString() }
}

/** Upload each file as application/octet-stream and check the PDS kept exactly those bytes. */
export async function uploadTileFiles(files: TileFile[], upload: (bytes: Buffer) => Promise<{ blob: BlobRef }>, signal?: AbortSignal): Promise<Map<string, BlobRef>> {
  const out = new Map<string, BlobRef>()
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(4, files.length) }, async () => {
      while (next < files.length) {
        const f = files[next++]
        signal?.throwIfAborted()
        const { blob } = await upload(f.bytes)
        if (blob?.ref?.$link !== f.cid || blob.size !== f.bytes.length) throw new Error(`the PDS stored ${f.path} as ${blob?.ref?.$link} (${blob?.size} bytes), not ${f.cid} (${f.bytes.length} bytes)`)
        out.set(f.path, blob)
      }
    }),
  )
  return out
}

/** Where a published tile runs for anyone: its page on appmosphe.re, the tiles index. */
export const tilePageUrl = (did: string, rkey: string) => `https://appmosphe.re/@${did}/${rkey}`

// ---- reading a tile for the chat ----

const TILE_URI = /^at:\/\/(did:[a-z]+:[a-zA-Z0-9._:%-]{1,200})\/ing\.dasl\.masl\/([A-Za-z0-9._:~-]{1,512})$/

/** The DID and record key of a tile's at:// URI, or undefined. */
export function parseTileUri(uri: string): { did: string; rkey: string } | undefined {
  const m = TILE_URI.exec(uri.trim())
  return m && m[2] !== '.' && m[2] !== '..' ? { did: m[1], rkey: m[2] } : undefined
}

/** A tile as the chat runs it: its manifest and every resource's bytes. */
export interface TileView {
  uri: string
  cid: string
  name: string
  description?: string
  sizing?: TileSizing
  /** Where it runs on the web. */
  page: string
  resources: Record<string, { contentType: string; data: string }>
}

const MIME_OK = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(;\s*[a-z0-9-]+=[a-z0-9-]+)*$/i

/** A record's `tile`, checked enough to run: a name, a "/" resource, and each resource a blob with its content type. */
export function manifestOf(record: unknown): { name: string; description?: string; sizing?: TileSizing; resources: { path: string; cid: string; size: number; contentType: string }[] } {
  if (!isObj(record) || !isObj(record.tile)) throw new Error('not a tile record')
  const t = record.tile
  const name = typeof t.name === 'string' ? t.name.slice(0, 200) : ''
  if (!name) throw new Error('the tile has no name')
  if (!isObj(t.resources)) throw new Error('the tile has no resources')
  const resources = Object.entries(t.resources).map(([path, r]) => {
    if (!path.startsWith('/') || path.length > 512) throw new Error(`bad resource path ${path.slice(0, 80)}`)
    if (!isObj(r) || !isObj(r.src) || !isObj(r.src.ref) || typeof r.src.ref.$link !== 'string') throw new Error(`${path} has no blob`)
    const size = r.src.size
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new Error(`${path} has no size`)
    const contentType = typeof r['content-type'] === 'string' && MIME_OK.test(r['content-type']) ? r['content-type'] : 'application/octet-stream'
    return { path, cid: r.src.ref.$link, size, contentType }
  })
  if (resources.length > MAX_TILE_FILES) throw new Error(`the tile has over ${MAX_TILE_FILES} resources`)
  if (!resources.some((r) => r.path === '/')) throw new Error('the tile has no "/" resource')
  if (resources.reduce((n, r) => n + r.size, 0) > MAX_TILE_BYTES) throw new Error(`the tile is over ${MAX_TILE_BYTES / 1024 / 1024} MB`)
  let sizing: TileSizing | undefined
  try {
    sizing = sizingOf(t.sizing)
  } catch {
    sizing = undefined
  }
  const description = typeof t.description === 'string' ? t.description.slice(0, 600) : undefined
  return { name, ...(description ? { description } : {}), ...(sizing ? { sizing } : {}), resources }
}

const TTL_MS = 10 * 60_000
const MAX_KEPT = 50
const TIMEOUT_MS = 10_000

const readers = new Set<TileReader>()

/** A tile was published or replaced: the chat reads it afresh. */
export function tileChanged(uri: string) {
  for (const r of readers) r.forget(uri)
}

/** Reads tiles for the chat from their authors' PDSes, keeping a few for a while. */
export class TileReader {
  private readonly kept = new Map<string, { at: number; v: Promise<TileView | undefined> }>()
  private readonly localPds: () => string
  /** Tests' own fetch; otherwise safeFetch, which checks each address as it connects. */
  private readonly fetcher?: typeof fetch
  private readonly log: (line: string) => void

  constructor(o: { localPds: () => string; fetch?: typeof fetch; log?: (line: string) => void }) {
    this.localPds = o.localPds
    this.fetcher = o.fetch
    this.log = o.log ?? (() => undefined)
    readers.add(this)
  }

  get(uri: string, now = Date.now()): Promise<TileView | undefined> {
    const p = parseTileUri(uri)
    if (!p) return Promise.resolve(undefined)
    const key = `${p.did}/${p.rkey}`
    const hit = this.kept.get(key)
    if (hit && now - hit.at < TTL_MS) return hit.v
    const v = this.load(p).catch((e: unknown) => {
      this.log(`tile ${key}: not read: ${e instanceof Error ? e.message : e}`)
      return undefined
    })
    this.kept.delete(key)
    this.kept.set(key, { at: now, v })
    while (this.kept.size > MAX_KEPT) this.kept.delete(this.kept.keys().next().value as string)
    return v
  }

  /** Forget a tile, so the next read sees its new version. */
  forget(uri: string) {
    const p = parseTileUri(uri)
    if (p) this.kept.delete(`${p.did}/${p.rkey}`)
  }

  private async bytes(url: string, trusted: string[], max: number): Promise<Buffer> {
    const u = new URL(url)
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    const res = this.fetcher ? await this.fetcher(u, { redirect: 'manual', signal }) : await safeFetch(u, { trusted, signal })
    if (!res.ok || !res.body) throw new Error(`${u.pathname}: ${res.status}`)
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) {
        await reader.cancel()
        throw new Error(`${u.pathname}: over ${max} bytes`)
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  }

  private async load(p: { did: string; rkey: string }): Promise<TileView | undefined> {
    const local = this.localPds()
    const { pds } = await resolveRepo(p.did, local)
    const trusted = [new URL(local).origin]
    const rec = JSON.parse((await this.bytes(xrpcUrl(pds, 'com.atproto.repo.getRecord', { repo: p.did, collection: TILE_NSID, rkey: p.rkey }), trusted, 256 * 1024)).toString('utf8')) as { cid?: string; value?: unknown }
    const m = manifestOf(rec.value)
    const resources: TileView['resources'] = {}
    let next = 0
    await Promise.all(
      Array.from({ length: Math.min(4, m.resources.length) }, async () => {
        while (next < m.resources.length) {
          const r = m.resources[next++]
          const data = await this.bytes(xrpcUrl(pds, 'com.atproto.sync.getBlob', { did: p.did, cid: r.cid }), trusted, r.size)
          // Content addressing: the bytes must be the ones the manifest names.
          if (r.cid.startsWith('bafkrei') && rawCid(data) !== r.cid) throw new Error(`${r.path}: the blob's bytes don't match its CID`)
          resources[r.path] = { contentType: r.contentType, data: data.toString('base64') }
        }
      }),
    )
    const uri = `at://${p.did}/${TILE_NSID}/${p.rkey}`
    return { uri, cid: typeof rec.cid === 'string' ? rec.cid : '', name: m.name, ...(m.description ? { description: m.description } : {}), ...(m.sizing ? { sizing: m.sizing } : {}), page: tilePageUrl(p.did, p.rkey), resources }
  }
}

/**
 * Ask appmosphe.re to index an account now, so a tile's page opens right after it is published instead of after the
 * next relay sweep (2026-12-10: Void's first tile 404'd there). The tile is public already; only its DID goes. Best
 * effort, a few seconds at most: a failure is logged and the publish still stands.
 */
export async function requestTileIndex(did: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const r = await fetcher('https://appmosphe.re/api/index', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actor: did }), signal: AbortSignal.timeout(5000) })
    if (!r.ok) console.warn(`appmosphe.re index for ${did}: ${r.status}`)
    return r.ok
  } catch (e: unknown) {
    console.warn(`appmosphe.re index for ${did}: ${e instanceof Error ? e.message : e}`)
    return false
  }
}
