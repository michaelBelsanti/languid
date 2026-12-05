// Ids made from someone else's input: a Colibri message URI, a Discord or Telegram message id, a
// caller's clientMessageId, a model's name for something. Wherever one becomes a record key, a run's
// clientMessageId or any other id with a limit, it goes through boundedId first, so a long or odd
// input can never make the write (or the run) fail. From v596 every Colibri wake failed, silently,
// for about nine hours, because a Colibri message id was too long for startRun's limit.
//
// Short, clean input comes back unchanged, so existing ids keep working. Anything else keeps a
// readable start and ends in "~" and a hash of the whole input: the same input always gives the
// same id (dedupe still works), and different inputs don't collide.

import { createHash } from 'node:crypto'

/** atproto record keys: 1 to 512 of these characters, never "." or "..". */
export const RKEY_MAX = 512
const RKEY_CHAR = /[A-Za-z0-9._:~-]/
const RKEY_CHARS = /^[A-Za-z0-9._:~-]+$/
/** "~" and 22 base64url characters (132 bits of SHA-256): only record-key characters. */
const HASH_LEN = 23

export interface BoundedIdOptions {
  /** The most characters (UTF-16 units, as String.length counts) the id may have. Default 512. At least 24. */
  max?: number
  /** Only record-key characters (A-Z a-z 0-9 . _ : ~ -). Default true; false keeps any character. */
  rkey?: boolean
}

/** Whether `s` is a valid atproto record key. */
export function isRkey(s: string): boolean {
  return s.length >= 1 && s.length <= RKEY_MAX && RKEY_CHARS.test(s) && s !== '.' && s !== '..'
}

/**
 * `raw` itself when it already fits (length, and characters when `rkey`), otherwise a readable
 * prefix of it plus "~" and a hash of all of it, never longer than `max`. Deterministic.
 */
export function boundedId(raw: string, opts: BoundedIdOptions = {}): string {
  const max = opts.max ?? RKEY_MAX
  const rkey = opts.rkey ?? true
  if (max < HASH_LEN + 1) throw new Error(`boundedId: max must be at least ${HASH_LEN + 1}`)
  if (rkey && max > RKEY_MAX) throw new Error(`boundedId: a record key is at most ${RKEY_MAX} characters`)
  const fits = raw.length >= 1 && raw.length <= max && (!rkey || isRkey(raw))
  if (fits) return raw
  const hash = '~' + createHash('sha256').update(raw).digest('base64url').slice(0, HASH_LEN - 1)
  let head = rkey ? Array.from(raw, (c) => (RKEY_CHAR.test(c) ? c : '_')).join('') : raw
  head = head.slice(0, max - HASH_LEN)
  // Never leave half of a surrogate pair at the cut.
  const last = head.charCodeAt(head.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1)
  return head + hash
}
