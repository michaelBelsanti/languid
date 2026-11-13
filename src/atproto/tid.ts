// atproto TID: 64-bit (53-bit microsecond timestamp + 10-bit clock id),
// encoded as 13 chars of base32-sortable. Monotonic within this process.

const S32 = '234567abcdefghijklmnopqrstuvwxyz'
const clockId = BigInt(Math.floor(Math.random() * 1024))
let last = 0n

export function tid(): string {
  let now = BigInt(Date.now()) * 1000n
  if (now <= last) now = last + 1n
  last = now
  let n = (now << 10n) | clockId
  let out = ''
  for (let i = 0; i < 13; i++) {
    out = S32[Number(n & 31n)] + out
    n >>= 5n
  }
  return out
}
