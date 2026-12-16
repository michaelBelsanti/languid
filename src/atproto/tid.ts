// atproto TID: 64-bit (53-bit microsecond timestamp + 10-bit clock id),
// encoded as 13 chars of base32-sortable. Monotonic within this process.

import { hasExplicitSlur } from './explicit-slurs.ts'

const S32 = '234567abcdefghijklmnopqrstuvwxyz'
const clockId = BigInt(Math.floor(Math.random() * 1024))
let last = 0n

/** A TID for this microsecond, or the next one that spells nothing the PDS refuses as a record key. */
export function tid(): string {
  let now = BigInt(Date.now()) * 1000n
  if (now <= last) now = last + 1n
  const t = cleanTid(now, clockId)
  last = t.micros
  return t.key
}

/**
 * The TID for `micros` and `clock`, or for the first microsecond after it whose key the PDS doesn't refuse as a slur
 * (src/atproto/explicit-slurs.ts): the key, and the microsecond it used, for callers that keep keys increasing. The
 * one TID encoder: every key Languid writes goes through it.
 */
export function cleanTid(micros: bigint, clock: bigint): { key: string; micros: bigint } {
  for (let m = micros < 0n ? 0n : micros; ; m++) {
    const key = encode(m, clock & 1023n)
    if (!hasExplicitSlur(key)) return { key, micros: m }
  }
}

function encode(micros: bigint, clock: bigint): string {
  let n = (micros << 10n) | clock
  let out = ''
  for (let i = 0; i < 13; i++) {
    out = S32[Number(n & 31n)] + out
    n >>= 5n
  }
  return out
}

/** The time a TID key was made for, in ms; undefined when it isn't a TID. */
export function tidMs(key: string): number | undefined {
  if (!/^[2-7a-z]{13}$/.test(key)) return undefined
  let n = 0n
  for (const ch of key) n = n * 32n + BigInt(S32.indexOf(ch))
  return Number((n >> 10n) / 1000n)
}
