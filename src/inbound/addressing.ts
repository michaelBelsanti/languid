// Who a chat message is for, the same way in every app: a mention of this agent or a reply to it is
// its, even when others are mentioned too; one for another agent or bot is theirs; then a name in the
// text decides (anywhere on Discord, at the start on Colibri: "Void, …", "scout and Void: …").
// Several agents' accounts can sit in one conversation (Cameron, 2026-12-03: his reply to Void was
// answered by Blip), so each applies these rules to the same message and leaves others' to them.
// People count too (2026-12-11: Void answered a Colibri question meant for Cameron): a mention of or
// reply to someone else, or a message that opens with a person's name, is to that person ('person'),
// unless it names this agent somewhere in its text ("@alice what do you think, Void?"). Unlike one for
// another agent, it isn't dropped: where the agent listens to everything (All), it wakes knowing whom
// the message was for and may jump in or stay silent (Cameron: "sometimes we may want agents to jump in").

export interface Addressing {
  /** you: this agent; other: another agent or bot, not this one; person: one or more people, not this agent; none: nobody in particular. */
  to: 'you' | 'other' | 'person' | 'none'
  /** How it was addressed to this agent. */
  how?: 'mention' | 'reply' | 'name'
  /** The other agents or bots (or, for person, the people) it was addressed to, by name. */
  others: string[]
  /** person: inferred from the conversation (a "you" right after them), not a mention, reply or name. */
  guessed?: boolean
}

export interface AddressInput {
  /** This agent: its id in the app and the names people call it by. */
  me: { id: string; names: string[] }
  /** Other agents and bots by id, with the names people call each by (the first is how it's shown). */
  agents: Map<string, string[]>
  /** People (not agents) known in the conversation by id, with their names (the first is how it's shown). */
  people?: Map<string, string[]>
  /** The id of the message's author: a reply to their own message or a mention of themselves addresses nobody. */
  from?: string
  /** Ids mentioned in the message. */
  mentions: string[]
  /** Mentioned some other way that means this agent (a Discord role it has). */
  mentionsMe?: boolean
  /** The id of the author of the message this one replies to. */
  replyTo?: string
  text: string
  /** Where a name counts: anywhere in the text (Discord), or only at its start (Colibri). */
  byName: 'anywhere' | 'start'
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whether `name` (3 characters or more) is in `text` as a word, with or without an @. */
export function namesIn(text: string, name: string): boolean {
  const n = name.trim()
  if (n.length < 3) return false
  return new RegExp(`(^|[^\\p{L}\\p{N}_])@?${escapeRe(n)}(?=$|[^\\p{L}\\p{N}_])`, 'iu').test(text)
}

/** After a name: the end, a space or punctuation, but not more of a word or handle ("scout." ends it, "scout.x" doesn't). */
const NAME_END = /^($|[^\p{L}\p{N}_.@-]|\.(\s|$))/u

/**
 * The people a message opens by addressing: "Void, …", "@scout what…", "hey scout and Void: …".
 * Returns their ids, in order. Names under 3 characters never count.
 */
export function leadingNames(text: string, people: Map<string, string[]>): string[] {
  const names = [...people].flatMap(([id, ns]) => ns.map((n) => [id, n.trim()] as const)).filter(([, n]) => n.length >= 3)
  names.sort((a, b) => b[1].length - a[1].length)
  let t = text.replace(/^\s*(?:(?:hey|hi|hello|yo|ok|okay|so)\b[\s,!]*)?/i, '')
  const found: string[] = []
  for (;;) {
    t = t.replace(/^@/, '')
    const low = t.toLowerCase()
    const hit = names.find(([, n]) => low.startsWith(n.toLowerCase()) && NAME_END.test(t.slice(n.length)))
    if (!hit) break
    if (!found.includes(hit[0])) found.push(hit[0])
    t = t.slice(hit[1].length)
    const sep = /^\s*(?:,|&|\+|\/|\band\b)\s*/i.exec(t)
    if (!sep) break
    t = t.slice(sep[0].length)
  }
  return found
}

/** Who a message is for (see the top of this file). */
export function addressOf(i: AddressInput): Addressing {
  const { me } = i
  if (i.mentions.includes(me.id) || i.mentionsMe) return { to: 'you', how: 'mention', others: [] }
  if (i.replyTo === me.id) return { to: 'you', how: 'reply', others: [] }
  const people = i.people ?? new Map<string, string[]>()
  const shown = (id: string) => i.agents.get(id)?.[0] ?? people.get(id)?.[0] ?? id
  const others = new Set<string>()
  for (const id of i.mentions) if (id !== me.id && i.agents.has(id)) others.add(shown(id))
  if (i.replyTo && i.replyTo !== me.id && i.agents.has(i.replyTo)) others.add(shown(i.replyTo))
  if (others.size) return { to: 'other', others: [...others] }
  // This agent's name anywhere: a message that also mentions or answers a person may still be for it.
  const namedMe = me.names.some((n) => namesIn(i.text, n))
  if (i.byName === 'start') {
    const all = new Map([...people, ...i.agents])
    all.set(me.id, me.names)
    const named = leadingNames(i.text, all)
    if (named.includes(me.id)) return { to: 'you', how: 'name', others: [] }
    if (named.some((id) => i.agents.has(id))) return { to: 'other', others: named.filter((id) => i.agents.has(id)).map(shown) }
    if (named.length) return { to: 'person', others: named.map(shown) }
  } else {
    if (namedMe) return { to: 'you', how: 'name', others: [] }
    for (const [id, ns] of i.agents) if (id !== me.id && ns.some((n) => namesIn(i.text, n))) others.add(shown(id))
    if (others.size) return { to: 'other', others: [...others] }
  }
  // A person mentioned or replied to (not the author themselves).
  if (!namedMe) {
    for (const id of i.mentions) if (id !== me.id && id !== i.from) others.add(shown(id))
    if (i.replyTo && i.replyTo !== i.from) others.add(shown(i.replyTo))
    if (others.size) return { to: 'person', others: [...others] }
  }
  if (i.byName === 'start') return { to: 'none', others: [] }
  for (const id of leadingNames(i.text, people)) others.add(shown(id))
  return others.size ? { to: 'person', others: [...others] } : { to: 'none', others: [] }
}
