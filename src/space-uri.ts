// Space URIs, in both forms atproto has used:
//   alpha: at://<space DID>/space/<space type>/<skey>[/<author DID>/<collection>/<rkey>]
//   new:   at:space/<space DID>/<space type>/<skey>[/<author DID>/<collection>/<rkey>]
// Our pinned PDS still speaks the alpha form, so that is what we write (SPACE_URI_FORM). Everything
// that reads a space URI goes through parseSpaceUri, which takes either, so flipping the constant is
// the whole switch on our side.

export type SpaceUriForm = 'alpha' | 'new'

/** The form new space URIs are written in. Flip to 'new' once the PDS image speaks `at:space/`. */
export const SPACE_URI_FORM: SpaceUriForm = 'alpha'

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

/** A space URI in the given form (SPACE_URI_FORM by default). */
export function formatSpaceUri(p: SpaceUriParts, form: SpaceUriForm = SPACE_URI_FORM): string {
  const head = form === 'new' ? `${NEW_PREFIX}${p.spaceDid}/${p.spaceType}/${p.skey}` : `at://${p.spaceDid}/space/${p.spaceType}/${p.skey}`
  if (!p.authorDid) return head
  if (!p.collection) return `${head}/${p.authorDid}`
  return p.rkey ? `${head}/${p.authorDid}/${p.collection}/${p.rkey}` : `${head}/${p.authorDid}/${p.collection}`
}

/** The space a space URI is in, in the given form, or undefined if it isn't a space URI. */
export function spaceRefOf(s: unknown, form: SpaceUriForm = SPACE_URI_FORM): string | undefined {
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
