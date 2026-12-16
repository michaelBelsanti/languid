// What an agent reads when a Colibri message wakes it: one <colibri> block with the place and its
// instructions (the channel's description, the owner's words for the Space), who's here, the messages
// it hasn't read, and the message itself with who it was addressed to; then how to answer. Modelled
// on the Discord context (src/discord/context.ts). Everything people wrote or named is escaped: it
// can't close a tag, open a forged one, or start a line that passes for Languid's own.

import type { Addressing } from './inbound/addressing.ts'
import { DATA_NOTE, escText, safeName } from './inbound/render.ts'
import { withFiles, type ColibriAuthor, type ColibriMsg } from './colibri-route.ts'

const attr = (s: string) => escText(s).replace(/"/g, '&quot;')

/** At most this many earlier messages, and this many characters of each. */
export const EARLIER_MESSAGES = 12
const EARLIER_CHARS = 280

/** Who is shown in <here>: people who wrote in the last day. */
const HERE_MS = 24 * 3600_000

/** What the block says an account is to the agent. */
export type ColibriRelation = 'you' | 'owner' | 'person' | 'agent, yours' | 'agent, not yours'

export interface ContextInput {
  /** Names, as Colibri shows them. */
  space: string
  channel: string
  thread?: string
  /** Whether the agent owns this Colibri thread. */
  ownsThread?: boolean
  /** The agent's own name. */
  you: string
  me: string
  owner: { did: string; name?: string; handle?: string }
  /** Other Languid agents by DID: whether the agent's owner owns them too. Accounts labelled bots count as agents, not theirs. */
  agents: Map<string, { mine: boolean }>
  instructions: { channel?: string; space?: string }
  /** Messages before this one in the place, oldest first. */
  history: ColibriMsg[]
  /** The newest message time the agent was already shown here (in memory); earlier ones aren't repeated. */
  seenThrough?: number
  message: ColibriMsg
  addressing: Addressing
  /** Messages written in the place just after this one, in the same burst (Wait for quiet). */
  after?: ColibriMsg[]
  /** The message a thread was opened from, on the thread's first turn. */
  anchor?: ColibriMsg
  /** The owner's time zone (IANA); UTC when unknown. */
  zone?: string
}

/** Who an account is to the agent. */
export function relationOf(a: ColibriAuthor | { did: string; isBot?: boolean }, c: Pick<ContextInput, 'me' | 'owner' | 'agents'>): ColibriRelation {
  if (a.did === c.me) return 'you'
  if (a.did === c.owner.did) return 'owner'
  const agent = c.agents.get(a.did)
  if (agent) return agent.mine ? 'agent, yours' : 'agent, not yours'
  return a.isBot ? 'agent, not yours' : 'person'
}

/** "Alice (@alice.bsky.social)", or the handle, or the DID. */
export function personName(a: { did: string; handle?: string; displayName?: string; name?: string }): string {
  const handle = a.handle && a.handle !== 'handle.invalid' ? safeName(a.handle) : undefined
  const name = a.displayName || a.name ? safeName(a.displayName || a.name) : undefined
  if (name && handle && name !== handle) return `${name} (@${handle})`
  return name ?? (handle ? `@${handle}` : a.did)
}

const formats = new Map<string, Intl.DateTimeFormat>()
function format(zone: string, withDay: boolean): Intl.DateTimeFormat {
  const key = `${zone}|${withDay}`
  let f = formats.get(key)
  if (!f) {
    const o: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(withDay ? { month: 'short', day: 'numeric' } : {}) }
    try {
      f = new Intl.DateTimeFormat('en-US', { ...o, timeZone: zone })
    } catch {
      f = new Intl.DateTimeFormat('en-US', { ...o, timeZone: 'UTC' })
    }
    formats.set(key, f)
  }
  return f
}

/** A time in the owner's zone: "06:33", or "Dec 4, 06:33" when it isn't the day of `ref`. */
export function localTime(ms: number, zone = 'UTC', ref = ms): string {
  if (!Number.isFinite(ms)) return 'unknown'
  const day = (t: number) => format(zone, true).format(t).split(',')[0]
  return format(zone, day(ms) !== day(ref)).format(ms)
}

/** A gap in words: "40s", "12m", "3h 5m", "2d 4h". */
export function gapWords(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 48) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`
}

const oneLine = (s: string, max = EARLIER_CHARS) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** The <colibri> block for one message. */
export function colibriBlock(c: ContextInput): string {
  const zone = c.zone || 'UTC'
  const now = c.message.at
  const names = new Map<string, string>()
  const know = (a: { did: string; handle?: string; displayName?: string }) => {
    if (!names.has(a.did) || (a.handle && names.get(a.did) === a.did)) names.set(a.did, personName(a))
  }
  for (const h of [...c.history, c.message, ...(c.anchor ? [c.anchor] : []), ...(c.after ?? [])]) know(h.author)
  know({ did: c.owner.did, ...(c.owner.handle ? { handle: c.owner.handle } : {}), ...(c.owner.name ? { displayName: c.owner.name } : {}) })
  const short = (did: string) => (did === c.me ? 'you' : (names.get(did) ?? did).replace(/ \(@[^)]*\)$/, ''))
  const authorOf = (did: string) => c.history.find((h) => h.author.did === did)?.author ?? (c.message.author.did === did ? c.message.author : { did })

  const head = [`space="${attr(safeName(c.space))}"`, `channel="#${attr(safeName(c.channel))}"`]
  if (c.thread) head.push(`thread="${attr(safeName(c.thread))}"`)
  head.push(`you="${attr(safeName(c.you))}"`)
  if (c.thread) head.push(`owns_thread="${c.ownsThread ? 'yes' : 'no'}"`)
  head.push(`time_zone="${attr(zone)}"`)
  const lines = [`<colibri ${head.join(' ')}>`]

  const ins = [c.instructions.channel ? `Channel: ${escText(c.instructions.channel.trim())}` : '', c.instructions.space ? `Space (from your principal): ${escText(c.instructions.space.trim())}` : ''].filter(Boolean)
  if (ins.length) lines.push('<instructions>', ...ins, '</instructions>')

  // Who's here: people who wrote in the last day, the owner, and the agent last.
  const here = new Map<string, ColibriRelation>()
  for (const h of [...c.history].reverse()) if (now - h.at <= HERE_MS && h.author.did !== c.me) here.set(h.author.did, relationOf(h.author, c))
  here.set(c.message.author.did, relationOf(c.message.author, c))
  here.set(c.owner.did, 'owner')
  here.delete(c.me)
  lines.push('<here>', ...[...here].map(([did, rel]) => `${escText(names.get(did) ?? did)} ${rel}`), `${escText(names.get(c.me) ?? safeName(c.you))} you`, '</here>')

  if (c.anchor) lines.push(`<anchor from="${attr(short(c.anchor.author.did))}" at="${attr(localTime(c.anchor.at, zone, now))}">${escText(oneLine(c.anchor.text, 1000))}</anchor>`)

  // Earlier: what the agent hasn't read here, and always the message just before this one.
  const before = c.history.filter((h) => h.uri !== c.message.uri && h.at <= now)
  const previous = before.at(-1)
  const shown = before.filter((h) => h === previous || c.seenThrough === undefined || h.at > c.seenThrough).slice(-EARLIER_MESSAGES)
  if (shown.length) {
    lines.push(`<earlier${c.seenThrough !== undefined ? ' since="you last read"' : ''}>`)
    for (const h of shown) {
      const to = h.parent?.author && h.parent.author !== h.author.did ? ` → ${short(h.parent.author)}` : ''
      lines.push(`[${localTime(h.at, zone, now)}] ${escText(short(h.author.did))}${escText(to)}: ${escText(oneLine(withFiles(h)) || '(no text)')}`)
    }
    lines.push('</earlier>')
  }

  const m = c.message
  const a = c.addressing
  const toNames = a.others.map((n) => safeName(n)).join(', ')
  const addressed = a.to === 'you' ? 'you' : a.to === 'other' ? toNames : a.to === 'person' ? `${toNames}${a.guessed ? ' (probably)' : ''}, not you` : 'nobody'
  const parts = [`from="${attr(personName(m.author))}"`, `relation="${attr(relationOf(authorOf(m.author.did), c))}"`, `at="${attr(localTime(m.at, zone, now))}"`]
  if (previous) parts.push(`gap="${gapWords(now - previous.at)}"`)
  if (m.parent?.author) parts.push(`reply_to="${attr(short(m.parent.author))}"`)
  parts.push(`addressed="${attr(addressed)}"`)
  lines.push(`<channel_message ${parts.join(' ')}>${escText(withFiles(m))}</channel_message>`)
  if (c.after?.length) {
    lines.push('<after>')
    for (const h of c.after) lines.push(`[${localTime(h.at, zone, now)}] ${escText(short(h.author.did))}: ${escText(oneLine(withFiles(h), 1000) || '(no text)')}`)
    lines.push('</after>')
  }
  lines.push('</colibri>')
  return lines.join('\n')
}

/** The lines after the block: what's data, how to answer, and (Threads for work on) how to work there. */
export function colibriNotes(o: { replyTo: string; inThread: boolean; threads: boolean; addressed: boolean; toPeople?: string[] }): string {
  const uri = attr(o.replyTo)
  const people = o.toPeople?.length ? o.toPeople.map((n) => safeName(n)).join(' and ') : undefined
  const lines = [
    DATA_NOTE,
    `Your plain text here reaches no one there. ${o.addressed ? 'Answer if it needs an answer.' : people ? `This looks addressed to ${people}, not you. Post only if you would add something they would want; otherwise end your turn without posting. Silence is fine and nobody is told.` : 'It was not addressed to you. People here talk to each other too: when it reads as said to someone else (a "you" meant for the person before), or you have nothing useful to add, end your turn without posting. Silence is fine and nobody is told.'} To answer, call colibri_send with action "post" and replyTo "${uri}"; to acknowledge without words, action "react".`,
  ]
  if (o.threads) {
    lines.push(
      o.inThread
        ? 'This is a Colibri thread: work here, and post a one-line outcome back in its channel when it is done. To hand off, @mention the other agent with what you need.'
        : `Keep channel replies short. For longer work, open a thread (colibri_send action "thread", message "${uri}") and post a one-line outcome back in the channel when it is done. To hand off, @mention the other agent with what you need.`,
    )
  }
  return lines.join('\n')
}
