// Secrets at rest in state.json: account passwords, Discord bot tokens, the installation token.
// With LANGUID_SECRET_KEY set (32 bytes, base64; a Fly secret on the hosted service), each is kept
// sealed with AES-256-GCM, so a copy of the file or a volume snapshot alone gives none of them away.
// Without a key (dev stacks, laptops) they stay as they are; a sealed value then can't be opened.

import crypto from 'node:crypto'

const PREFIX = 'enc:v1:'

/** The key, or undefined when none is set. A malformed key is an error, never a silent fallback. */
function key(): Buffer | undefined {
  const raw = process.env.LANGUID_SECRET_KEY
  if (!raw) return undefined
  const k = Buffer.from(raw, 'base64')
  if (k.length !== 32) throw new Error('LANGUID_SECRET_KEY must be 32 bytes, base64 (make one with: openssl rand -base64 32)')
  return k
}

export const isSealed = (v: string) => v.startsWith(PREFIX)

/** Whether this process has a key, so secrets it saves are sealed rather than kept in plain text. */
export const canSeal = () => key() !== undefined

/** Seal a secret, if there's a key; one already sealed stays as it is. */
export function seal(plain: string): string {
  const k = key()
  if (!k || isSealed(plain)) return plain
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', k, iv)
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final(), c.getAuthTag()])
  return `${PREFIX}${iv.toString('base64')}:${body.toString('base64')}`
}

/** Open a sealed secret; a plain one is returned as it is. */
export function unseal(value: string): string {
  if (!isSealed(value)) return value
  const k = key()
  if (!k) throw new Error('state.json holds sealed secrets: set LANGUID_SECRET_KEY to the key they were sealed with')
  const [ivB64, bodyB64] = value.slice(PREFIX.length).split(':')
  const body = Buffer.from(bodyB64 ?? '', 'base64')
  const d = crypto.createDecipheriv('aes-256-gcm', k, Buffer.from(ivB64 ?? '', 'base64'))
  d.setAuthTag(body.subarray(body.length - 16))
  try {
    return Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]).toString('utf8')
  } catch {
    throw new Error('a sealed secret in state.json does not open with LANGUID_SECRET_KEY: wrong key?')
  }
}
