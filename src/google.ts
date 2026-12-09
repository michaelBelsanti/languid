// Owner-scoped Google API keys: the Gemini and Vertex AI connections on the Model connections page.
//
// Google bans using Antigravity's or the Gemini CLI's sign-in in third-party apps (Antigravity terms §6;
// see docs/decisions.md), so there is no Google account login here. An owner brings a key instead,
// billed to their own Google account: a Gemini API key from AI Studio (pi's `google` provider), or a
// Vertex AI API key from Google Cloud (pi's `google-vertex`, which with a key needs no project or
// region). Keys are sealed and held exactly like Claude's (model-keys.ts). To use an Antigravity plan,
// an agent runs Google's own `agy` CLI on a computer where the owner signed in (docs/site/antigravity.md).

import { type KeyCheck, KeyConnections } from './model-keys.ts'

export const GOOGLE = 'google'
export const GOOGLE_VERTEX = 'google-vertex'

/**
 * Call Google with the key and read the verdict. Google answers a bad key with 400 API_KEY_INVALID, not 401, and an
 * unknown or disabled key with 401 or 403.
 */
async function checkGoogle(url: string, init: RequestInit, fetcher: typeof fetch): Promise<KeyCheck> {
  try {
    const res = await fetcher(url, { ...init, signal: AbortSignal.timeout(10_000) })
    if (res.ok) return 'ok'
    // Small error bodies only: the reason is in the JSON.
    const text = await res.text().catch(() => '')
    if (res.status === 401 || res.status === 403) return 'invalid'
    if (res.status === 400 && /API_KEY_INVALID|API key not valid|API key expired/i.test(text)) return 'invalid'
    return 'unreachable'
  } catch {
    return 'unreachable'
  }
}

/** Ask the Gemini API whether a key works: list one model, which costs nothing. */
export const checkGeminiKey = (key: string, fetcher: typeof fetch = fetch) =>
  checkGoogle('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { headers: { 'x-goog-api-key': key } }, fetcher)

/** Ask Vertex AI whether a key works: count the tokens in "hi" on the global endpoint, which is free. */
export const checkVertexKey = (key: string, fetcher: typeof fetch = fetch) =>
  checkGoogle(
    'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:countTokens',
    { method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }) },
    fetcher,
  )

type Opts = { dir?: (did: string) => string; check?: (key: string) => Promise<KeyCheck>; fetcher?: typeof fetch }

/** Gemini API keys (AI Studio): an owner's key serves every `google` model for them. */
export class GeminiConnections extends KeyConnections {
  constructor(opts: Opts = {}) {
    super({ provider: GOOGLE, vendor: 'Gemini', prefix: 'AIza', pattern: /^AIza[A-Za-z0-9_-]{30,60}$/, check: (k) => checkGeminiKey(k, opts.fetcher) }, opts)
  }
}

/** Vertex AI API keys (Google Cloud): an owner's key serves every `google-vertex` model for them. */
export class VertexConnections extends KeyConnections {
  constructor(opts: Opts = {}) {
    super({ provider: GOOGLE_VERTEX, vendor: 'Vertex AI', pattern: /^[A-Za-z0-9._-]{30,250}$/, check: (k) => checkVertexKey(k, opts.fetcher) }, opts)
  }
}
