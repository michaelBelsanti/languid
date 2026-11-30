// Add a signing key for Languid's OAuth client (src/oauth.ts oauthKeysFromEnv): reads the current
// LANGUID_OAUTH_KEYS (a JSON list, or nothing) on stdin and prints the list with a new ES256 key first.
// Older keys stay, because sign-ins made with them still use them. Never prints anything but the list.
//   just secrets get LANGUID_OAUTH_KEYS | node scripts/oauth-key.ts | just secrets set LANGUID_OAUTH_KEYS
import { generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs'

const input = fs.readFileSync(0, 'utf8').trim()
const keys: Record<string, unknown>[] = input ? JSON.parse(input) : []
if (!Array.isArray(keys)) throw new Error('LANGUID_OAUTH_KEYS must be a JSON list')
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const jwk = privateKey.export({ format: 'jwk' }) as Record<string, unknown>
const kid = `k${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${Math.random().toString(36).slice(2, 6)}`
process.stdout.write(JSON.stringify([{ ...jwk, kid }, ...keys]))
