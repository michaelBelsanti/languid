// Images sent with a user turn. New ones are blobs in the agent's space (see AgentStore.persistUser);
// this file sets their limits and reads the older ones, whose records name them by sha256 and whose
// bytes the service kept under its home, sealed like its other secrets when LANGUID_SECRET_KEY is set.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { home } from './state.ts'
import { seal, unseal } from './secrets.ts'
import { writeFileAtomic } from './durable.ts'

export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
/** Largest image kept, in bytes: what providers accept comfortably. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
/** Most images one message may carry. */
export const MAX_IMAGES = 4

const dir = () => path.join(home(), 'images')

/** Keep an image's bytes, and return what the message record says about it. */
export function saveImage(data: Buffer, mimeType: string): { sha256: string; size: number } {
  if (!IMAGE_TYPES.has(mimeType)) throw new Error(`images must be PNG, JPEG, GIF or WebP, not ${mimeType}`)
  if (data.length > MAX_IMAGE_BYTES) throw new Error(`an image is at most ${MAX_IMAGE_BYTES / 1024 / 1024} MB`)
  const sha256 = crypto.createHash('sha256').update(data).digest('hex')
  const file = path.join(dir(), sha256)
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dir(), { recursive: true, mode: 0o700 })
    writeFileAtomic(file, seal(data.toString('base64')))
  }
  return { sha256, size: data.length }
}

/** An image's bytes as base64, or undefined if this service doesn't have them. */
export function loadImage(sha256: string): string | undefined {
  if (!/^[0-9a-f]{64}$/.test(sha256)) return undefined
  try {
    return unseal(fs.readFileSync(path.join(dir(), sha256), 'utf8'))
  } catch (e: any) {
    if (e.code === 'ENOENT') return undefined
    throw e
  }
}

/** An image's type from its first bytes: png, jpeg, gif or webp. */
export function sniffImage(b: Uint8Array): string | undefined {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  return undefined
}
