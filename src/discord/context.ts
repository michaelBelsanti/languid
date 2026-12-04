// Who a Discord message is for, and the conversation around it as the agent reads it. Pure
// functions over Discord's message objects, so the rules can be tested without a gateway.
//
// Several agents' bots can sit in one channel (Cameron, 2026-12-03: in a thread Void opened, his
// reply to Void was answered by Blip, and Void, answering 12 hours late, read the silence as his).
// So each message says who wrote it and when, how long after the one before, who else is there,
// and who it was addressed to; a message for another bot is left to that bot.

import { channelMessage, DATA_NOTE, safeName } from '../inbound/render.ts'

/** A Discord user as messages carry it. */
export interface DiscordUser {
  id: string
  username?: string
  global_name?: string | null
  bot?: boolean
}

/** The parts of a Discord message these rules read. */
export interface DiscordMessage {
  id: string
  type?: number
  content?: string
  timestamp?: string
  author?: DiscordUser
  member?: { nick?: string | null }
  mentions?: DiscordUser[]
  mention_roles?: string[]
  message_reference?: { message_id?: string }
  referenced_message?: DiscordMessage | null
}

export interface Addressing {
  /** you: this bot; other: another bot or agent, not this one; none: nobody in particular. */
  to: 'you' | 'other' | 'none'
  /** How it was addressed to this bot. */
  how?: 'mention' | 'reply' | 'name'
  /** The other bots it was addressed to, by name. */
  others: string[]
}

/** Discord's epoch: a snowflake's time is its top bits in ms since 2015. */
export function snowflakeTime(id: string): number {
  try {
    return Number(BigInt(id) >> 22n) + 1420070400000
  } catch {
    return NaN
  }
}

/** When a message was written: its timestamp, or its id's. */
export function messageTime(m: DiscordMessage): number {
  const t = Date.parse(m.timestamp ?? '')
  return Number.isFinite(t) ? t : snowflakeTime(m.id)
}

/** A person's name as Discord shows it: server nickname, display name, then username. */
export function displayName(u: DiscordUser | undefined, member?: { nick?: string | null }): string {
  // People choose these: one line, no brackets or tags, so a name can't pass for Languid's notes.
  return safeName(member?.nick || u?.global_name || u?.username || u?.id)
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** A name said as a word in text ("thanks Void", "void, look"), not inside another word. */
export function namesIn(text: string, name: string): boolean {
  const n = name.trim()
  if (n.length < 3) return false
  return new RegExp(`(^|[^\\p{L}\\p{N}_])@?${escapeRe(n)}(?=$|[^\\p{L}\\p{N}_])`, 'iu').test(text)
}

/**
 * Who a message is for. `me` is this bot (its user id, name and the server roles Discord made
 * for it); `bots` are the other bots it knows by user id (Languid's, and any seen in the
 * conversation), with their names. A mention of or reply to this bot is for it, even when others
 * are mentioned too; one for another bot is theirs; then a name in the text decides.
 */
export function addressingOf(m: DiscordMessage, me: { id: string; name: string; roles?: string[] }, bots: Map<string, string>): Addressing {
  const mentions = m.mentions ?? []
  const roles = me.roles ?? []
  const replyTo = m.referenced_message?.author
  if (mentions.some((u) => u.id === me.id) || (m.mention_roles ?? []).some((r) => roles.includes(r))) return { to: 'you', how: 'mention', others: [] }
  if (replyTo?.id === me.id) return { to: 'you', how: 'reply', others: [] }
  const others = new Set<string>()
  for (const u of mentions) if (u.bot || bots.has(u.id)) others.add(bots.get(u.id) ?? displayName(u))
  if (replyTo && (replyTo.bot || bots.has(replyTo.id))) others.add(bots.get(replyTo.id) ?? displayName(replyTo))
  if (others.size) return { to: 'other', others: [...others] }
  const text = m.content ?? ''
  if (namesIn(text, me.name)) return { to: 'you', how: 'name', others: [] }
  for (const [id, name] of bots) if (id !== me.id && namesIn(text, name)) others.add(name)
  return others.size ? { to: 'other', others: [...others] } : { to: 'none', others: [] }
}

/** A gap in words: "40s", "12m", "3h 5m", "2d 4h". */
export function formatGap(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`
}

/** A time the agent can compare: "2026-12-03 17:23 UTC". */
export function formatTime(ms: number): string {
  return Number.isFinite(ms) ? `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'unknown time'
}

/** At most this many earlier messages, and this many characters of each. */
export const HISTORY_MESSAGES = 10
const HISTORY_CHARS = 280

export interface ContextInput {
  /** This bot. */
  me: { id: string; name: string }
  /** The Discord account of the agent's owner. */
  owner: string
  /** The message being delivered. */
  message: DiscordMessage
  /** Messages before it, any order; the newest HISTORY_MESSAGES are shown. */
  history: DiscordMessage[]
  /** Messages at or before this id were already delivered to the agent here; only the one before this message is repeated from them. */
  seenThrough?: string
  addressing: Addressing
  /** Other bots by user id (Languid agents' bots among them), with their names. */
  bots: Map<string, string>
  /** Languid agents' bots, by user id. */
  agents: Set<string>
  /** The bot can't read others' text (no Message Content intent). */
  noContent?: boolean
}

const cut = (s: string) => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > HISTORY_CHARS ? `${one.slice(0, HISTORY_CHARS - 1)}…` : one
}

/**
 * The conversation around a message in a server, in words for the agent: who is here, the earlier
 * messages it hasn't seen (with times, its own labelled as its own), and who this one is from,
 * when, how long after the last, and who it's for. Undefined when there is nothing to add: a DM
 * without news or a long pause, or a first message between just the sender and this bot.
 */
export function conversationContext(c: ContextInput, server: boolean): string | undefined {
  const { me, owner, message } = c
  const label = (u: DiscordUser | undefined, member?: { nick?: string | null }) => {
    if (!u) return 'someone'
    if (u.id === me.id) return `you (${safeName(me.name)})`
    return displayName(u, member)
  }
  /** The relation a wrapped message's author has. */
  const relation = (u: DiscordUser | undefined) => (!u ? 'person' : u.id === me.id ? 'you' : u.id === owner ? 'owner' : c.agents.has(u.id) ? 'agent' : u.bot ? 'bot' : 'person')
  const kind = (u: DiscordUser) =>
    u.id === me.id ? 'you' : u.id === owner ? 'your owner' : c.agents.has(u.id) ? 'another Languid agent' : u.bot ? 'a bot' : 'a person'
  const now = messageTime(message)
  const before = c.history.filter((m) => m.id !== message.id && messageTime(m) <= now).sort((a, b) => messageTime(a) - messageTime(b))
  const previous = before.at(-1)
  const seen = c.seenThrough ? snowflakeTime(c.seenThrough) : undefined
  // Shown: what the agent hasn't seen here, and always the message just before this one.
  const shown = before.filter((m) => m === previous || seen === undefined || snowflakeTime(m.id) > seen || m.author?.id === me.id).slice(-HISTORY_MESSAGES)
  const gap = previous ? now - messageTime(previous) : undefined

  // In a DM with nothing new and no long pause, the envelope's time says enough.
  if (!server && !shown.some((m) => m !== previous) && (gap === undefined || gap < 60 * 60 * 1000)) return undefined

  const people = new Map<string, string>()
  const meet = (u: DiscordUser | undefined, member?: { nick?: string | null }) => {
    if (u?.id && !people.has(u.id)) people.set(u.id, `${u.id === me.id ? safeName(me.name) : displayName(u, member)} (${kind(u)})`)
  }
  meet(message.author, message.member)
  for (const m of before.slice(-HISTORY_MESSAGES * 2)) {
    meet(m.author, m.member)
    for (const u of m.mentions ?? []) meet(u)
  }
  for (const u of message.mentions ?? []) meet(u)
  // You last.
  people.delete(me.id)
  meet({ id: me.id, username: me.name, bot: true })

  // Just the sender and this bot, with nothing said before: the envelope says enough.
  if (!shown.length && people.size <= 2) return undefined

  const lines: string[] = ['[Discord: the conversation around this message.']
  if (server) lines.push(`In this conversation: ${[...people.values()].join(', ')}.`)
  if (shown.length) {
    lines.push(`${shown.length < before.length ? 'Earlier messages (the latest; older ones are in your thread or not shown)' : 'Earlier messages'}. ${DATA_NOTE}`)
    for (const m of shown) {
      const text = cut(m.content ?? '')
      const body = text || ((m.mentions ?? []).length || m.author?.id === me.id || !c.noContent ? '(no text)' : "(text not visible: this bot can't read messages that don't mention it)")
      lines.push(channelMessage('discord', { from: label(m.author, m.member), relation: relation(m.author), at: messageTime(m), text: body, ...(m.referenced_message?.author ? { replyTo: label(m.referenced_message.author) } : {}) }))
    }
  } else if (server) lines.push('No earlier messages here.')
  const a = c.addressing
  const to =
    a.to === 'you'
      ? `to you (${a.how === 'reply' ? 'a reply to your message' : a.how === 'name' ? 'you were named' : 'you were mentioned'})`
      : a.to === 'other'
        ? `to ${a.others.map((n) => safeName(n)).join(' and ')}, not you`
        : 'to nobody in particular'
  const after = gap === undefined ? '' : `, ${formatGap(gap)} after the previous message (by ${label(previous!.author, previous!.member)})`
  const replyTo = message.referenced_message
  // The quoted text is someone's words: escaped, in the same wrapper.
  const quoting = replyTo?.author ? `, replying to ${label(replyTo.author)}${replyTo.content ? `: ${channelMessage('discord', { from: label(replyTo.author), relation: relation(replyTo.author), at: messageTime(replyTo), text: cut(replyTo.content).slice(0, 120) })}` : ''}` : ''
  lines.push(`This message: from ${label(message.author, message.member)} at ${formatTime(now)}${after}${quoting}; addressed ${to}.]`)
  return lines.join('\n')
}
