// An ai.languid.xrpc.call approval in words: the method, the service, and its parameters as
// "name: value" lines. The web chat card, the Inbox, pi and Discord/Telegram show this instead of the
// raw arguments. chat.js in web.ts has the same (xrpcView). No imports: pi loads this file too.

/** The approval method for authenticated XRPC calls (policy.ts XRPC_CALL_METHOD). */
export const XRPC_CALL = 'ai.languid.xrpc.call'

export interface XrpcCallView {
  /** The method NSID: app.bsky.feed.getActorLikes. */
  nsid: string
  /** The service's host (api.bsky.app), or '' for the agent's own account (its PDS). */
  host: string
  /** A POST: it may change something. */
  write: boolean
  /** auth "none": no identity goes with it. */
  signedOut: boolean
  /** The agent's own words for why (call_intention), on one line. */
  intention?: string
  /** Parameters and body, one "name: value" per line. */
  lines: string
}

/** Control and formatting characters as visible escapes, so a value can't break a line or disguise a terminal prompt. `keep` lets newlines through. */
const visible = (t: string, keep = false) => t.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (ch) => (keep && ch === '\n' ? ch : `\\u{${ch.codePointAt(0)!.toString(16)}}`))
const value = (v: unknown): string => (Array.isArray(v) ? v.map(value).join(', ') : visible(v && typeof v === 'object' ? JSON.stringify(v) : String(v)))

/** The call an xrpc.call approval's arguments describe; undefined when they aren't one. */
export function xrpcCallView(argumentsJson: string): XrpcCallView | undefined {
  let a: { nsid?: unknown; service?: unknown; params?: unknown; body?: unknown; call_intention?: unknown; method?: unknown; auth?: unknown }
  try {
    a = JSON.parse(argumentsJson)
  } catch {
    return undefined
  }
  if (!a || typeof a !== 'object' || Array.isArray(a) || typeof a.nsid !== 'string' || !a.nsid) return undefined
  const service = typeof a.service === 'string' && a.service && a.service !== 'pds' ? visible(a.service.replace(/^did:web:/, '').replace(/#.*$/, '')) : ''
  const lines: string[] = []
  if (a.params && typeof a.params === 'object' && !Array.isArray(a.params)) {
    for (const [k, v] of Object.entries(a.params)) if (v !== undefined && v !== null) lines.push(`${visible(k)}: ${value(v)}`)
  }
  // Pretty JSON's own newlines are its layout: the ones inside its strings come escaped.
  if (a.body !== undefined) lines.push(`body: ${typeof a.body === 'string' ? visible(a.body) : visible(JSON.stringify(a.body, null, 2), true)}`)
  const said = typeof a.call_intention === 'string' ? visible(a.call_intention.replace(/\s+/g, ' ').trim()) : ''
  return { nsid: visible(a.nsid), host: service, write: a.method === 'POST' || a.body !== undefined, signedOut: a.auth === 'none', ...(said ? { intention: said } : {}), lines: lines.join('\n') }
}

/** Where it goes and how, for the line under the question: "api.bsky.app", "api.bsky.app · without signing in", "own account · makes a change". */
export function xrpcCallWhere(v: XrpcCallView): string {
  return [v.host || 'own account', ...(v.signedOut ? ['without signing in'] : []), ...(v.write ? ['makes a change'] : [])].join(' · ')
}
