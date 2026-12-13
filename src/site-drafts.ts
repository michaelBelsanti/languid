// Site drafts: what an agent asked to publish (ai.languid.site.publish), kept on the host's volume while the owner
// decides, so the approval card can link a preview (Cameron, 2026-12-13: "I can't actually see the site before it is
// published"). Drafts are never on the PDS and never public: the preview is served only to the agent's owner, after
// their web sign-in (server.ts /sites/preview/), then on the sites host with a short-lived signed cookie for that
// draft alone (SiteHost.serveDraft). Allow publishes from the call's own arguments and drops the draft; Deny drops it;
// anything left (a script stopped, a request never answered) goes after DRAFT_TTL_MS.
//
// A draft's id is a hash of the agent, the site name and the files, so asking again with the same files (a run resumed
// after a restart) finds the same draft, and the publish that follows the approval knows which one to drop.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from './durable.ts'
import { buildRoot, gzip, type BlobRef, type FileInput, type SiteDirectory } from './sites.ts'

export const DRAFT_TTL_MS = 7 * 24 * 60 * 60_000
/** Drafts kept per agent; the oldest goes first. */
export const MAX_DRAFTS_PER_AGENT = 20
const ID_RE = /^[a-f0-9]{32}$/
const SHA_RE = /^[a-f0-9]{64}$/

export interface DraftMeta {
  id: string
  agentDid: string
  site: string
  createdAt: string
  fileCount: number
  /** The draft's tree, as a site record's; each file's blob ref is the sha256 of its gzipped bytes. */
  root: SiteDirectory
}

/** The draft id for these files: the same agent, site and files always give the same id. */
export function draftId(agentDid: string, site: string, files: Pick<FileInput, 'path' | 'bytes' | 'mimeType'>[]): string {
  const h = crypto.createHash('sha256').update(`${agentDid}\n${site}\n`)
  for (const f of [...files].sort((a, b) => (a.path.join('/') < b.path.join('/') ? -1 : 1))) {
    h.update(`${f.path.join('/')}\n${f.mimeType}\n${f.bytes.length}\n`)
    h.update(f.bytes)
  }
  return h.digest('hex').slice(0, 32)
}

export class SiteDrafts {
  readonly dir: string
  constructor(dir: string) {
    this.dir = dir
  }

  private folder(id: string) {
    if (!ID_RE.test(id)) throw new Error('not a draft id')
    return path.join(this.dir, id)
  }

  /** Keep a draft of these files; the id it is under. Saving the same files again keeps the one draft. */
  save(agentDid: string, site: string, files: FileInput[], now = Date.now()): string {
    const id = draftId(agentDid, site, files)
    const dir = this.folder(id)
    if (this.meta(id)) return id
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const refs: { path: string[]; mimeType: string; blob: BlobRef }[] = []
    for (const f of files) {
      const gz = gzip(f.bytes)
      const sha = crypto.createHash('sha256').update(gz).digest('hex')
      const file = path.join(dir, `${sha}.gz`)
      if (!fs.existsSync(file)) writeFileAtomic(file, gz)
      refs.push({ path: f.path, mimeType: f.mimeType, blob: { $type: 'blob', ref: { $link: sha }, mimeType: 'application/octet-stream', size: gz.length } })
    }
    const meta: DraftMeta = { id, agentDid, site, createdAt: new Date(now).toISOString(), fileCount: files.length, root: buildRoot(refs) }
    // meta.json last: a draft without it is unfinished, and the sweep takes it.
    writeFileAtomic(path.join(dir, 'meta.json'), JSON.stringify(meta))
    this.trim(agentDid, id)
    return id
  }

  meta(id: string): DraftMeta | undefined {
    if (!ID_RE.test(id)) return undefined
    try {
      const m = JSON.parse(fs.readFileSync(path.join(this.dir, id, 'meta.json'), 'utf8')) as DraftMeta
      return m && m.id === id && m.root?.type === 'directory' ? m : undefined
    } catch {
      return undefined
    }
  }

  /** A draft file's gzipped bytes, by the sha256 in its blob ref. */
  file(id: string, sha: string): Buffer | undefined {
    if (!ID_RE.test(id) || !SHA_RE.test(sha)) return undefined
    try {
      return fs.readFileSync(path.join(this.dir, id, `${sha}.gz`))
    } catch {
      return undefined
    }
  }

  discard(id: string): boolean {
    if (!ID_RE.test(id)) return false
    const dir = path.join(this.dir, id)
    if (!fs.existsSync(dir)) return false
    fs.rmSync(dir, { recursive: true, force: true })
    return true
  }

  private list(): { id: string; meta?: DraftMeta; mtime: number }[] {
    let names: string[]
    try {
      names = fs.readdirSync(this.dir)
    } catch {
      return []
    }
    return names
      .filter((n) => ID_RE.test(n))
      .map((id) => {
        // Gone meanwhile (another sweep): 0, so it counts as old.
        const mtime = fs.statSync(path.join(this.dir, id), { throwIfNoEntry: false })?.mtimeMs ?? 0
        return { id, meta: this.meta(id), mtime }
      })
  }

  /** Keep at most MAX_DRAFTS_PER_AGENT of an agent's drafts, never dropping `keep`. */
  private trim(agentDid: string, keep: string) {
    const mine = this.list()
      .filter((d) => d.meta?.agentDid === agentDid && d.id !== keep)
      .sort((a, b) => Date.parse(b.meta!.createdAt) - Date.parse(a.meta!.createdAt))
    for (const d of mine.slice(MAX_DRAFTS_PER_AGENT - 1)) this.discard(d.id)
  }

  /** Drop drafts older than the TTL, and unfinished ones (no meta) over an hour old. How many went. */
  sweep(now = Date.now()): number {
    let n = 0
    for (const d of this.list()) {
      const at = d.meta ? Date.parse(d.meta.createdAt) : d.mtime
      const ttl = d.meta ? DRAFT_TTL_MS : 60 * 60_000
      if (!(now - at < ttl) && this.discard(d.id)) n++
    }
    return n
  }
}

let current: { drafts: SiteDrafts; origin: () => string } | undefined
/** The service's drafts, once server.ts has set them up; undefined elsewhere (the CLI, tests without a service). */
export const siteDrafts = () => current?.drafts
/** Where a draft's preview opens: the service's public origin (state.server.url is the local client address). */
export const previewUrl = (id: string) => (current ? `${current.origin().replace(/\/+$/, '')}/sites/preview/${id}/` : undefined)
export function useSiteDrafts(d: { drafts: SiteDrafts; origin: () => string } | undefined) {
  current = d
}

// ---- the preview's sign-in handoff ---------------------------------------------------------------
// The sites host has no sign-in of its own. The main origin checks the owner's session, then sends the browser to the
// draft on the sites host with a handoff token (two minutes); the sites host trades it for a cookie on that draft's
// path alone (an hour). Both are HMACs under a key made per process: a restart only means signing through again.

const PREVIEW_KEY = crypto.randomBytes(32)
export const HANDOFF_TTL_MS = 2 * 60_000
export const PREVIEW_COOKIE_TTL_MS = 60 * 60_000
export const PREVIEW_COOKIE = 'languid_preview'
export const PREVIEW_PARAM = 'languid_preview'

const mac = (kind: string, id: string, exp: number) => crypto.createHmac('sha256', PREVIEW_KEY).update(`${kind}|${id}|${exp}`).digest('base64url')

/** A token for one draft, `handoff` (in the URL, short) or `cookie` (longer, on the draft's path). */
export function previewToken(kind: 'handoff' | 'cookie', id: string, now = Date.now()): string {
  const exp = now + (kind === 'handoff' ? HANDOFF_TTL_MS : PREVIEW_COOKIE_TTL_MS)
  return `${exp}.${mac(kind, id, exp)}`
}

export function previewTokenOk(kind: 'handoff' | 'cookie', id: string, token: string | undefined, now = Date.now()): boolean {
  const m = /^(\d{1,15})\.([A-Za-z0-9_-]{43})$/.exec(token ?? '')
  if (!m) return false
  const exp = Number(m[1])
  if (!(exp > now)) return false
  const want = Buffer.from(mac(kind, id, exp))
  const got = Buffer.from(m[2])
  return want.length === got.length && crypto.timingSafeEqual(want, got)
}
