// A turn that came from a chat app (Bluesky, Discord, Telegram, Colibri), read back out of the text the
// agent got, for the chat page to draw as that app's post. The agent's text stays exactly as it was;
// this only reads the <channel_message> wrappers src/inbound/render.ts, src/bsky-listen.ts and
// src/colibri-context.ts write. What people wrote inside them is escaped, so no wrapper can be forged.

export interface ChannelAuthor {
  name: string
  handle?: string
}

export interface ChannelPost {
  /** bluesky, discord, telegram, colibri. */
  app: string
  author: ChannelAuthor
  text: string
  /** ISO time, when the wrapper has one. */
  at?: string
  /** The post's own page (Bluesky). */
  url?: string
  /** What came before it in the conversation, oldest first. */
  earlier: { author: ChannelAuthor; text: string }[]
}

/** Apps whose turns carry <channel_message> wrappers. */
export const CHANNEL_VIAS = new Set(['bluesky', 'delve', 'discord', 'telegram', 'colibri', 'tangled'])

const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of s.matchAll(/([a-z_]+)="([^"]*)"/g)) out[m[1]] = unesc(m[2])
  return out
}

/** "Wolf (@wolf)", "@wolf" or "Wolf". */
function person(from: string | undefined): ChannelAuthor {
  const f = (from ?? '').trim()
  const both = /^(.*) \(@([^)]+)\)$/.exec(f)
  if (both) return { name: both[1], handle: both[2] }
  if (f.startsWith('@')) return { name: f.slice(1), handle: f.slice(1) }
  return { name: f || 'Someone' }
}

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/

function one(head: string, body: string): { app?: string; author: ChannelAuthor; text: string; at?: string; url?: string } {
  const a = attrs(head)
  const at = a.at && ISO.test(a.at) ? a.at : undefined
  const text = /<text>([\s\S]*)<\/text>/.exec(body)
  if (text) {
    // The structured form: <author/>, <reply/>, <text>.
    const au = attrs(/<author ([^>]*)\/>/.exec(body)?.[1] ?? '')
    const handle = au.handle || undefined
    const author = { name: au.name || handle || 'Someone', ...(handle ? { handle } : {}) }
    return { ...(a.app ? { app: a.app } : {}), author, text: unesc(text[1]), ...(at ? { at } : {}), ...(a.url?.startsWith('https://') ? { url: a.url } : {}) }
  }
  return { ...(a.app ? { app: a.app } : {}), author: person(a.from), text: unesc(body), ...(at ? { at } : {}) }
}

/**
 * The post a channel turn is about, and the ones shown before it. The post is the last wrapper that
 * starts a line (a quoted reply sits mid-line; what was written just after it comes after a marker).
 * Undefined when the turn has none: the owner's own message, written plainly.
 */
export function channelPost(text: string, via: string | undefined): ChannelPost | undefined {
  if (!via || !CHANNEL_VIAS.has(via)) return undefined
  const cut = text.split('\n\nWritten here just after it:\n')[0]
  const found = [...cut.matchAll(/^<channel_message ([^>]*)>([\s\S]*?)<\/channel_message>$/gm)].map((m) => one(m[1], m[2]))
  const main = found.pop()
  if (!main) return undefined
  return {
    app: main.app ?? via,
    author: main.author,
    text: main.text,
    ...(main.at ? { at: main.at } : {}),
    ...(main.url ? { url: main.url } : {}),
    earlier: found.map((f) => ({ author: f.author, text: f.text })),
  }
}
