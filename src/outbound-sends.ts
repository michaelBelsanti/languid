// What counts as a send: an agent saying something somewhere outside its own thread (a post, a channel
// message, a reply relayed to a chat app, a message to another agent). One registry for the whole service,
// used to count a run's sends (runs.ts, an ops event when a run sends a lot) and to score training
// episodes (src/episodes.ts, src/tool-stubs.ts: did the agent stop after saying its piece?).
//
// Every channel takes its sends through tools: Colibri and Bluesky posts, group posts, send_message on
// Discord and Telegram (src/inbound/follow.ts: only send_message reaches the app; the agent's plain text
// there is private notes). A run's final text reply reaches only the owner's own chat.

/** Where an agent's turn came from, and so where its sends go. */
export type Channel = 'colibri' | 'bluesky' | 'discord' | 'telegram' | 'group' | 'chat' | 'other'
export const CHANNELS: Channel[] = ['colibri', 'bluesky', 'discord', 'telegram', 'group', 'chat', 'other']

/** Channels whose final text reply is passed on to people outside Languid: none today (see above). */
export const REPLY_IS_SEND: ReadonlySet<Channel> = new Set()

/** Record collections that publish to people when created (through the xrpc tool or any other). */
export const OUTBOUND_COLLECTIONS: { collection: RegExp; channel: Channel }[] = [
  { collection: /^app\.bsky\.feed\.post$/, channel: 'bluesky' },
  { collection: /^social\.colibri\.[\w.]*message$/i, channel: 'colibri' },
]

/** Tools whose call sends, and how many sends a call is. */
const SEND_TOOLS: Record<string, { channel: Channel; sends: (args: Record<string, unknown>) => number }> = {
  colibri_send: { channel: 'colibri', sends: (a) => (a.action === 'post' || a.action === 'thread' ? 1 : 0) },
  // Discord or Telegram, by where it answers; text-less calls with images still post.
  send_message: { channel: 'discord', sends: () => 1 },
  group_post: { channel: 'group', sends: () => 1 },
  message_agent: { channel: 'other', sends: () => 1 },
}

/** The xrpc tool's script: each createRecord/putRecord of an outbound collection it names is a send. */
function xrpcSends(code: string): number {
  const writes = code.match(/com[._]atproto[._]repo[._](?:createRecord|putRecord|applyWrites)/g)?.length ?? 0
  if (!writes) return 0
  const outbound = OUTBOUND_COLLECTIONS.reduce((n, o) => n + (code.match(new RegExp(`['"\`]${o.collection.source.slice(1, -1)}['"\`]`, 'g'))?.length ?? 0), 0)
  return Math.min(writes, outbound)
}

/** A tool result that says the call never ran: its arguments failed validation, or were cut off (src/harness.ts runCalls). Such a call sent nothing. */
export const NOT_RUN = /^(Validation failed for tool|Tool call "[^"]*" was not executed)/

/** Sends a recorded call made: none when its result says it never ran. */
export const sendsRun = (c: { name: string; args: Record<string, unknown> | string | undefined; text?: string; isError?: boolean }) => (c.isError && NOT_RUN.test(c.text ?? '') ? 0 : sendsOf(c.name, c.args))

/** How many sends one tool call is (0 for anything that doesn't reach people). */
export function sendsOf(tool: string, args: Record<string, unknown> | string | undefined): number {
  const a: Record<string, unknown> = typeof args === 'string' ? parse(args) : (args ?? {})
  if (tool === 'xrpc') return typeof a.code === 'string' ? xrpcSends(a.code) : 0
  return SEND_TOOLS[tool]?.sends(a) ?? 0
}

/** The send tools an agent has, by name, among its tool definitions. */
export const sendTools = (names: string[]) => names.filter((n) => n === 'xrpc' || n in SEND_TOOLS)

/** A run sends more than this many times: worth a look (an ops event, never a limit). */
export const MANY_SENDS = 3

function parse(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s)
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

/** A send's reply target, when it names one: Bluesky's reply.parent and reply.root in an xrpc createRecord script. */
export function replyTargetOfCall(tool: string, args: Record<string, unknown> | undefined): { root?: string; parent?: string } | undefined {
  const code = typeof args?.code === 'string' ? args.code : ''
  if (tool !== 'xrpc' || !/\breply\s*["']?\s*:/.test(code)) return undefined
  const uri = (key: string) => new RegExp(`\\b${key}\\s*["']?\\s*:\\s*\\{[^{}]*?["']?uri["']?\\s*:\\s*["'\`]([^"'\`]+)`).exec(code)?.[1]
  const root = uri('root')
  const parent = uri('parent')
  return root || parent ? { ...(root ? { root } : {}), ...(parent ? { parent } : {}) } : undefined
}
