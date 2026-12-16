// Profile pictures for the account menu, served from this service at
// /avatar/<did> (src/routes/avatars.ts). The account's PDS is the source of truth: its DID resolves to a PDS, the
// profile record (app.bsky.actor.profile/self) names the avatar blob's cid, and com.atproto.sync.getBlob gives the
// bytes. This is a derived cache of that, on disk so a deploy or restart doesn't drop every picture to an initial
// (Cameron, 2026-12-11: "profile images are regularly broken here and not caching"): deleting the folder only costs
// a refetch. A page never waits for it: it emits /avatar/<did>?v=<cid> when the cid is known (served immutable), or
// /avatar/<did> when not yet, and the route resolves it.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { guardedFetch, IdentityError, PLC_URL, resolveRepo, xrpcUrl } from './atproto/identity.ts'
import { discard, readCapped, safeFetch } from './net-guard.ts'

/** DIDs whose pictures are served: plc and web only, nothing a path or a lookup could be tricked with. */
export const AVATAR_DID = /^did:(plc:[a-z2-7]{24}|web:[a-zA-Z0-9.-]{1,253})$/
/** A blob cid as PDSes write them (CIDv1, base32). */
export const AVATAR_CID = /^b[a-z2-7]{20,120}$/
/** The largest picture fetched or served. */
export const AVATAR_MAX_BYTES = 1_000_000
/** How long a looked-up profile counts as current, and how long a failed lookup waits before the next try. */
const FRESH_MS = 6 * 3_600_000
const RETRY_MS = 10 * 60_000
/** Accounts kept; past it, the least recently looked up go, picture and all. */
const MAX_ENTRIES = 2000
const PROFILE = 'app.bsky.actor.profile'

interface Entry {
  /** The avatar blob's cid; absent when the profile has none (or nothing has been fetched yet). */
  cid?: string
  /** Its content type, from its bytes. */
  type?: string
  /** When it was last looked up. */
  at: number
  /** The last lookup failed: the picture (if any) is the one from before. */
  failed?: boolean
}

export interface Avatar {
  cid: string
  type: string
  body: Buffer
}

/** The image type `b` is, from its first bytes; only raster types a page can show, never SVG (it can carry script). */
export function imageType(b: Uint8Array): string | undefined {
  const s = (i: number, n: number) => Buffer.from(b.subarray(i, i + n)).toString('latin1')
  if (b.length >= 8 && b[0] === 0x89 && s(1, 3) === 'PNG') return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6 && /^GIF8[79]a$/.test(s(0, 6))) return 'image/gif'
  if (b.length >= 12 && s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP') return 'image/webp'
  if (b.length >= 12 && s(4, 4) === 'ftyp' && /^avi[fs]$/.test(s(8, 4))) return 'image/avif'
  return undefined
}

/** The avatar blob's cid in a profile record's value, if it has a valid one. */
function avatarCid(value: unknown): string | undefined {
  const avatar = (value as { avatar?: { ref?: { $link?: unknown }; cid?: unknown } } | undefined)?.avatar
  const cid = avatar?.ref?.$link ?? avatar?.cid
  return typeof cid === 'string' && AVATAR_CID.test(cid) ? cid : undefined
}

export class Avatars {
  private readonly dir: string
  private readonly localPds: () => string
  private readonly log: (line: string) => void
  private readonly background: boolean
  private readonly index = new Map<string, Entry>()
  private readonly pending = new Map<string, Promise<void>>()
  private saveTimer: NodeJS.Timeout | undefined

  constructor(o: { dir: string; localPds: () => string; log?: (line: string) => void; /** Look up stale entries when a page asks (off under tests). */ background?: boolean }) {
    this.dir = o.dir
    this.localPds = o.localPds
    this.log = o.log ?? (() => undefined)
    this.background = o.background ?? true
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8')) as Record<string, Entry>
      for (const [did, e] of Object.entries(saved)) {
        if (AVATAR_DID.test(did) && typeof e?.at === 'number' && (e.cid === undefined || AVATAR_CID.test(e.cid))) this.index.set(did, { at: e.at, ...(e.cid ? { cid: e.cid, type: e.type } : {}), ...(e.failed ? { failed: true } : {}) })
      }
    } catch (e) {
      // None yet, or unreadable: it's a cache, start empty.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.log(`avatars: index unreadable, starting empty: ${e instanceof Error ? e.message : e}`)
    }
  }

  /**
   * The address a page shows `did`'s picture at, right away: versioned by its cid when known, unversioned when not
   * looked up yet, undefined when the profile has no picture (the initial alone). A stale entry is looked up in the
   * background for the next page.
   */
  src(did: string | undefined): string | undefined {
    if (!did || !AVATAR_DID.test(did)) return undefined
    const e = this.index.get(did)
    if (this.background && this.stale(e)) this.refresh(did)
    if (!e) return `/avatar/${did}`
    return e.cid ? `/avatar/${did}?v=${e.cid}` : e.failed ? `/avatar/${did}` : undefined
  }

  /** Looks up `did` if it's stale, waiting at most `ms`: before a redirect to a page that shows it. */
  async ready(did: string, ms: number): Promise<void> {
    if (!AVATAR_DID.test(did) || !this.stale(this.index.get(did))) return
    await Promise.race([this.refresh(did), new Promise((r) => setTimeout(r, ms).unref())])
  }

  /**
   * `did`'s picture for the route. A cached one is served at once (a stale one is refreshed behind it); with none,
   * and `fetch` allowed, it's looked up first. Undefined when there's none to show.
   */
  async get(did: string, o: { fetch: boolean }): Promise<Avatar | undefined> {
    let e = this.index.get(did)
    if (o.fetch && this.stale(e)) {
      const p = this.refresh(did)
      if (!e?.cid) {
        await p
        e = this.index.get(did)
      }
    }
    if (!e?.cid || !e.type) return undefined
    try {
      return { cid: e.cid, type: e.type, body: await fs.promises.readFile(this.file(did)) }
    } catch (err) {
      // The file went (a cleared cache): look it up again next time.
      this.log(`avatars: ${did}'s picture is missing on disk: ${err instanceof Error ? err.message : err}`)
      this.index.delete(did)
      return undefined
    }
  }

  /** The current entry, for tests and the route's 304s. */
  entry(did: string): Readonly<Entry> | undefined {
    return this.index.get(did)
  }

  /** Writes the index now (tests, shutdown). */
  flush() {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    this.save()
  }

  private stale(e: Entry | undefined): boolean {
    return !e || Date.now() - e.at > (e.failed ? RETRY_MS : FRESH_MS)
  }

  private file(did: string): string {
    return path.join(this.dir, 'blobs', crypto.createHash('sha256').update(did).digest('hex').slice(0, 40))
  }

  /** One lookup of `did` at a time; it never rejects. */
  private refresh(did: string): Promise<void> {
    return this.pending.get(did) ?? this.enqueue(did)
  }

  /** A committed profile write supersedes even a fresh negative cache entry. Serialize with any
   * older lookup: it may already be writing the same blob file, but must not get the last word. */
  profileChanged(did: string): Promise<void> {
    if (!AVATAR_DID.test(did)) return Promise.resolve()
    this.index.delete(did)
    return this.enqueue(did, this.pending.get(did))
  }

  private enqueue(did: string, previous?: Promise<void>): Promise<void> {
    const next = async () => {
      if (previous) {
        await previous
        this.index.delete(did)
      }
      await this.lookup(did)
    }
    const p = next().finally(() => {
      if (this.pending.get(did) === p) this.pending.delete(did)
    })
    this.pending.set(did, p)
    return p
  }

  private async lookup(did: string): Promise<void> {
    const prev = this.index.get(did)
    try {
      const local = this.localPds()
      const trusted = [new URL(local).origin, new URL(PLC_URL()).origin]
      const signal = AbortSignal.timeout(8000)
      const { pds } = await resolveRepo(did, local, signal)
      let cid: string | undefined
      try {
        const r = await guardedFetch(xrpcUrl(pds, 'com.atproto.repo.getRecord', { repo: did, collection: PROFILE, rkey: 'self' }), trusted, signal)
        cid = avatarCid(r?.value)
      } catch (e) {
        // No profile record is no picture; anything else is a failed lookup.
        if (!(e instanceof IdentityError && /RecordNotFound|: 404\b/.test(e.message))) throw e
      }
      if (!cid) {
        this.set(did, { at: Date.now() })
        return
      }
      if (prev?.cid === cid && prev.type && fs.existsSync(this.file(did))) {
        this.set(did, { cid, type: prev.type, at: Date.now() })
        return
      }
      const res = await safeFetch(xrpcUrl(pds, 'com.atproto.sync.getBlob', { did, cid }), { trusted, signal, redirect: 'follow', maxRedirects: 3, headers: { accept: 'image/*' } })
      if (!res.ok) {
        await discard(res.body)
        throw new Error(`getBlob answered ${res.status}`)
      }
      const body = Buffer.from(await readCapped(res, AVATAR_MAX_BYTES))
      const type = imageType(body)
      if (!type) throw new Error('the blob is not a PNG, JPEG, GIF, WebP or AVIF image')
      const file = this.file(did)
      await fs.promises.mkdir(path.dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      await fs.promises.writeFile(tmp, body)
      await fs.promises.rename(tmp, file)
      this.set(did, { cid, type, at: Date.now() })
    } catch (e) {
      this.log(`avatars: ${did}: ${e instanceof Error ? e.message : e}`)
      // Keep the last picture; try again after RETRY_MS.
      this.set(did, { ...(prev?.cid ? { cid: prev.cid, type: prev.type } : {}), at: Date.now(), failed: true })
    }
  }

  private set(did: string, e: Entry) {
    if (!e.cid) this.remove(did)
    this.index.delete(did)
    this.index.set(did, e)
    // Oldest first in insertion order: each set moves its DID to the end.
    while (this.index.size > MAX_ENTRIES) {
      const oldest = this.index.keys().next().value as string
      this.index.delete(oldest)
      this.remove(oldest)
    }
    if (!this.saveTimer) this.saveTimer = setTimeout(() => this.flush(), 1000).unref()
  }

  private remove(did: string) {
    fs.rm(this.file(did), { force: true }, (err) => {
      if (err) this.log(`avatars: ${did}'s picture not removed: ${err.message}`)
    })
  }

  private save() {
    try {
      fs.mkdirSync(this.dir, { recursive: true })
      const tmp = path.join(this.dir, `index.json.${process.pid}.tmp`)
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.index)))
      fs.renameSync(tmp, path.join(this.dir, 'index.json'))
    } catch (e) {
      this.log(`avatars: index not saved: ${e instanceof Error ? e.message : e}`)
    }
  }
}
