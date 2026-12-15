// Space URIs, in both forms atproto has used:
//   alpha: at://<space DID>/space/<space type>/<skey>[/<author DID>/<collection>/<rkey>]
//   new:   at:space/<space DID>/<space type>/<skey>[/<author DID>/<collection>/<rkey>]
// The Spaces beta (PDS 0.4.600, Dec 2026) speaks only the new form; the alpha only the old one. New
// URIs are written in the form of the installation's PDS (spaceUriForm): the service asks its PDS at
// start (detectSpaceUriForm). Everything that reads a space URI goes through parseSpaceUri, which takes
// either, and calls to com.atproto.space.* / memberspace.* send their `space` in the current form.

import { dropped } from './dropped.ts'
import { getEnv } from './config.ts'

export type SpaceUriForm = 'alpha' | 'new'

const envForm = getEnv('LANGUID_SPACE_URI_FORM')
let current: SpaceUriForm = envForm === 'alpha' || envForm === 'new' ? envForm : 'new'

/** The form new space URIs are written in: the installation PDS's (`new` unless it is a Spaces alpha). */
export const spaceUriForm = (): SpaceUriForm => current

export function setSpaceUriForm(form: SpaceUriForm) {
  current = form
}

/**
 * Which form a PDS speaks. Only the beta (and later) has com.atproto.server.reserveKemKey; the alpha
 * says it has no such method ("No service configured"). A GET reserves nothing: the beta refuses the
 * method. Unreachable: the current form, unchanged.
 */
export async function detectSpaceUriForm(pds: string, opts: { tries?: number; timeoutMs?: number } = {}): Promise<SpaceUriForm> {
  if (envForm === 'alpha' || envForm === 'new') return envForm
  const tries = opts.tries ?? 1
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, 2000))
    try {
      const res = await fetch(new URL('/xrpc/com.atproto.server.reserveKemKey', pds), { signal: AbortSignal.timeout(opts.timeoutMs ?? 3000) })
      const body = await res.text()
      if (res.status >= 500 && res.status !== 501) continue
      current = res.status === 501 || /No service configured|MethodNotImplemented/.test(body) ? 'alpha' : 'new'
      return current
    } catch (e) {
      dropped('unreachable: try again, or keep the current form', e)
    }
  }
  return current
}

/** `opts` with a `space` param or body field put in the current form, for a call to `nsid`. */
export function spaceArgsInForm<O extends { params?: Record<string, unknown>; body?: unknown }>(nsid: string, opts: O): O {
  if (!nsid.startsWith('com.atproto.space.') && !nsid.startsWith('com.atproto.memberspace.')) return opts
  const fix = <T>(o: T): T => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return o
    const space = (o as Record<string, unknown>).space
    const ref = typeof space === 'string' ? formatIfSpace(space) : undefined
    return ref && ref !== space ? { ...o, space: ref } : o
  }
  const params = fix(opts.params)
  const body = fix(opts.body)
  if (params === opts.params && body === opts.body) return opts
  return { ...opts, ...(opts.params !== undefined ? { params } : {}), ...(opts.body !== undefined ? { body } : {}) }
}

function formatIfSpace(s: string): string | undefined {
  const p = parseSpaceUri(s)
  return p ? formatSpaceUri(p) : undefined
}

export interface SpaceUriParts {
  spaceDid: string
  spaceType: string
  skey: string
  /** The member repo: a DID, or a handle where a person typed one. */
  authorDid?: string
  collection?: string
  rkey?: string
}

const NEW_PREFIX = 'at:space/'
const ALPHA = /^at:\/\/([^/?#]+)\/space\/(.*)$/

/** The parts of a space URI (a space, a member repo, a collection or a record), or undefined if it isn't one. */
export function parseSpaceUri(s: unknown): SpaceUriParts | undefined {
  if (typeof s !== 'string') return undefined
  let did: string
  let rest: string
  if (s.startsWith(NEW_PREFIX)) {
    const tail = s.slice(NEW_PREFIX.length)
    const i = tail.indexOf('/')
    if (i <= 0) return undefined
    did = tail.slice(0, i)
    rest = tail.slice(i + 1)
  } else {
    const m = ALPHA.exec(s)
    if (!m) return undefined
    did = m[1]
    rest = m[2]
  }
  if (!did.startsWith('did:')) return undefined
  const segs = rest.replace(/\/$/, '').split('/')
  if (segs.length < 2 || segs.length > 5 || segs.some((p) => !p || /[?#\s]/.test(p))) return undefined
  const [spaceType, skey, authorDid, collection, rkey] = segs
  return {
    spaceDid: did,
    spaceType,
    skey,
    ...(authorDid !== undefined ? { authorDid } : {}),
    ...(collection !== undefined ? { collection } : {}),
    ...(rkey !== undefined ? { rkey } : {}),
  }
}

export const isSpaceUri = (s: unknown): s is string => parseSpaceUri(s) !== undefined

/** A space URI in the given form (spaceUriForm() by default). */
export function formatSpaceUri(p: SpaceUriParts, form: SpaceUriForm = current): string {
  const head = form === 'new' ? `${NEW_PREFIX}${p.spaceDid}/${p.spaceType}/${p.skey}` : `at://${p.spaceDid}/space/${p.spaceType}/${p.skey}`
  if (!p.authorDid) return head
  if (!p.collection) return `${head}/${p.authorDid}`
  return p.rkey ? `${head}/${p.authorDid}/${p.collection}/${p.rkey}` : `${head}/${p.authorDid}/${p.collection}`
}

/** The space a space URI is in, in the given form, or undefined if it isn't a space URI. */
export function spaceRefOf(s: unknown, form: SpaceUriForm = current): string | undefined {
  const p = parseSpaceUri(s)
  return p ? formatSpaceUri({ spaceDid: p.spaceDid, spaceType: p.spaceType, skey: p.skey }, form) : undefined
}

/** The DID whose space this is. */
export const spaceDidOf = (s: unknown): string | undefined => parseSpaceUri(s)?.spaceDid

/** Whether two strings name the same space (or the same record in it), whichever form each is in. */
export function sameSpaceUri(a: unknown, b: unknown): boolean {
  const pa = parseSpaceUri(a)
  const pb = parseSpaceUri(b)
  if (!pa || !pb) return a === b
  return formatSpaceUri(pa, 'new') === formatSpaceUri(pb, 'new')
}

/** Whether `uri` is the space `space` itself or something inside it, whichever form each is in. */
export function inSpace(space: string, uri: string): boolean {
  const ps = parseSpaceUri(space)
  const pu = parseSpaceUri(uri)
  return !!ps && !!pu && ps.spaceDid === pu.spaceDid && ps.spaceType === pu.spaceType && ps.skey === pu.skey
}
