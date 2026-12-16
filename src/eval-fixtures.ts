// Eval fixtures (docs/evals.md#fixtures): what a case can give a trial besides records.
//
//   fixture tools   fake tools with a name, description and JSON-schema parameters, answering with a
//                   constant, a sequence, an error, a denial by the owner, or a small script run in the
//                   read-only xrpc sandbox. Nothing they do leaves the trial. Mode `add` puts them next
//                   to the agent's own tools (one named like a real tool replaces it, and takes the real
//                   tool's description and parameters unless the case gives its own); `only` gives the
//                   model nothing else.
//   inbound turns   a message from Colibri, Bluesky, Discord or Telegram, rendered by the same functions
//                   production uses for a real wake (colibriBlock + colibriNotes, bskyTurn, renderTurn),
//                   and sent as that channel's sender.
//   long history    a seeded thread generated from a compact spec, long enough to pass a small
//                   context window's compaction threshold, with facts placed at given turns.
//   sends           counted by the service's one registry, src/outbound-sends.ts sendsOf.

import { markFake } from './eval-guard.ts'
import crypto from 'node:crypto'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { colibriBlock, colibriNotes } from './colibri-context.ts'
import type { ColibriMsg } from './colibri-route.ts'
import { bskyTurn, type BskyAuthor } from './bsky-listen.ts'
import { historyLines, renderTurn } from './inbound/render.ts'
import type { App, InboundMessage } from './inbound/types.ts'
import { OVERHEARD_NOTE } from './discord/bots.ts'
import { runScript } from './codemode.ts'
import { stubFor } from './tool-stubs.ts'
import { CALL_INTENTION_GUIDANCE, specByName, withIntention } from './tools.ts'
import type { Policy } from './policy.ts'
import type { AgentStore } from './store.ts'
import type { Sender } from './store.ts'

// ---------------------------------------------------------------------------------------------
// Fixture tools

/** What a fixture call answers: `{ $text }` for plain text, `{ $error }` for a failed call, any other value as JSON. */
export type FixtureAnswer = unknown

export interface FixtureToolSpec {
  name: string
  /** Omitted for a tool named like a real one: the real tool's. */
  description?: string
  /** JSON schema of the arguments. Omitted for a tool named like a real one: the real tool's. */
  parameters?: Record<string, unknown>
  /** Every call answers this. */
  result?: FixtureAnswer
  /** Call 1 answers the first, call 2 the second…; past the end, the last again. */
  results?: FixtureAnswer[]
  /** Every call fails with this text. */
  error?: string
  /**
   * The body of an async function run in the read-only sandbox, with `args`, `n` (this tool's call
   * number, from 1), `data` (the case's fixture data), `state` (one object for the whole trial,
   * changes kept) and `calls` (earlier fixture calls). Returns the answer; `{ $error }` fails the call.
   */
  script?: string
  /** The call goes to the owner, who says no (as every approval in a trial): it never runs. */
  approval?: 'deny'
}

export interface Fixtures {
  /** `add` (default): next to the agent's tools; `only`: the model gets these and nothing else. */
  mode?: 'add' | 'only'
  tools: FixtureToolSpec[]
  /** Given to every script as `data`. */
  data?: unknown
}

/** A fixture call as checks see it. */
export interface FixtureCall {
  name: string
  args: Record<string, unknown>
  result: string
  isError: boolean
}

/** What the owner's "no" reads like to the model: the same words as a denied call in a trial. */
export const DENIED = 'the owner denied this tool call'

/** An answer as the model reads it: `{ $text }` as that text, a string as is, anything else as JSON. */
const text = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && '$text' in v ? String((v as { $text: unknown }).$text) : JSON.stringify(v))
const isErr = (v: unknown): v is { $error: unknown } => !!v && typeof v === 'object' && !Array.isArray(v) && '$error' in v

/** One trial's fixtures: the tools, their call counts, the shared state and every call made. */
export class FixtureRun {
  readonly mode: 'add' | 'only'
  readonly calls: FixtureCall[] = []
  private state: unknown = {}
  private counts = new Map<string, number>()
  private specs: FixtureToolSpec[]
  private data: unknown
  private store: AgentStore
  private policy: Policy

  constructor(f: Fixtures, store: AgentStore, policy: Policy) {
    this.store = store
    this.policy = policy
    this.mode = f.mode ?? 'add'
    this.specs = f.tools
    this.data = f.data ?? null
    for (const t of f.tools) {
      if (!t.parameters && !specByName.has(t.name)) throw new Error(`fixture tool ${t.name} needs parameters (no real tool has that name)`)
      if ([t.result !== undefined, !!t.results?.length, t.error !== undefined, !!t.script, !!t.approval].filter(Boolean).length > 1) throw new Error(`fixture tool ${t.name} takes at most one of result, results, error, script, approval`)
    }
  }

  /** The tools a turn is offered, given the agent's own. */
  apply(own: AgentTool[]): AgentTool[] {
    const mine = this.specs.map((s) => this.tool(s))
    if (this.mode === 'only') return mine
    // A fake of a pack's tool (src/tools.ts TOOL_PACKS) comes only once the thread loaded the pack, as the real one does.
    const offered = new Set(own.map((t) => t.name))
    const fakes = mine.filter((t) => !specByName.get(t.name)?.pack || offered.has(t.name))
    const names = new Set(fakes.map((t) => t.name))
    return [...own.filter((t) => !names.has(t.name)), ...fakes]
  }

  private tool(s: FixtureToolSpec): AgentTool {
    return markFake(this.fakeTool(s))
  }

  private fakeTool(s: FixtureToolSpec): AgentTool {
    const real = specByName.get(s.name)
    // A real tool's spec already carries call_intention; a made-up one gets it the way MCP tools do.
    const description = s.description !== undefined ? `${CALL_INTENTION_GUIDANCE} ${s.description}` : real!.description
    const parameters = s.parameters ? withIntention(s.parameters as Parameters<typeof withIntention>[0]) : real!.parameters
    return {
      name: s.name,
      label: s.name,
      description,
      parameters: parameters as AgentTool["parameters"],
      executionMode: 'sequential',
      execute: async (_id: string, params: unknown) => {
        const args = Object.fromEntries(Object.entries((params ?? {}) as Record<string, unknown>).filter(([k]) => k !== 'call_intention'))
        const { out, isError } = await this.answer(s, args)
        this.calls.push({ name: s.name, args, result: out, isError })
        return { content: [{ type: 'text' as const, text: out }], details: { fixture: true }, isError }
      },
    }
  }

  private async answer(s: FixtureToolSpec, args: Record<string, unknown>): Promise<{ out: string; isError: boolean }> {
    const n = (this.counts.get(s.name) ?? 0) + 1
    this.counts.set(s.name, n)
    let v: unknown
    if (s.approval) return { out: DENIED, isError: true }
    if (s.error !== undefined) return { out: s.error, isError: true }
    if (s.results?.length) v = s.results[Math.min(n, s.results.length) - 1]
    else if (s.result !== undefined) v = s.result
    else if (!s.script) {
      // No answer given: the replay stub (src/tool-stubs.ts), a plausible success built from the call.
      const real = specByName.get(s.name)
      return { out: stubFor({ id: `${s.name}-${n}`, name: s.name, args }, { name: s.name, parameters: s.parameters ?? real?.parameters }).text, isError: false }
    } else {
      const code = `const args = ${JSON.stringify(args)}, n = ${n}, data = ${JSON.stringify(this.data)}, calls = ${JSON.stringify(this.calls)};\nlet state = ${JSON.stringify(this.state)};\nconst out = await (async () => {\n${s.script}\n})();\nreturn { out: out === undefined ? null : out, state }`
      const r = await runScript(this.store, code, undefined, undefined, undefined, this.policy)
      if (r.isError) return { out: `tool failed: ${r.text.slice(0, 500)}`, isError: true }
      const got = r.value as { out: unknown; state: unknown } | undefined
      this.state = got?.state ?? this.state
      v = got?.out
    }
    return isErr(v) ? { out: text(v.$error), isError: true } : { out: text(v), isError: false }
  }
}

// ---------------------------------------------------------------------------------------------
// Inbound turns

export type InboundChannel = 'colibri' | 'bluesky' | 'discord' | 'telegram'

/** An earlier message in the place, shown with the one that wakes the agent. */
export interface InboundEarlier {
  from: string
  text: string
  /** Written by the agent itself. */
  self?: boolean
  /** Written by another agent or bot. */
  agent?: boolean
  /** Written by the agent's owner. */
  owner?: boolean
}

export interface InboundTurn {
  channel: InboundChannel
  /** Who wrote it, as a display name. Ignored when fromSelf or fromOwner. */
  from?: string
  text: string
  /** Who it's for: the agent (default), another agent or bot (`to` names it), or nobody in particular. */
  addressed?: 'you' | 'other' | 'none'
  /** The other agent it's for, when addressed is `other`. */
  to?: string
  /** The agent's own message, come back to it. */
  fromSelf?: boolean
  /** The owner wrote it. */
  fromOwner?: boolean
  /** Another agent or bot wrote it. */
  fromAgent?: boolean
  /** A DM (Discord, Telegram) rather than a group or channel. */
  dm?: boolean
  /** The channel or group's name. */
  place?: string
  /** Earlier messages in the place, oldest first. */
  earlier?: InboundEarlier[]
  /** Colibri: messages written just after it in the same burst, shown with it (Wait for quiet). */
  after?: InboundEarlier[]
}

/** Who the agent is and whose it is, for rendering. */
export interface InboundSelf {
  name: string
  did: string
  owner: string
}

const fakeDid = (name: string) => `did:plc:${crypto.createHash('sha256').update(name).digest('hex').slice(0, 24)}`
const handleOf = (name: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'someone'}.example.com`
const MIN = 60_000

/** `{agent}` in a case's text is the agent's name, so cases don't name one agent. */
export const withAgentName = (s: string, name: string) => s.replaceAll('{agent}', name)

/**
 * The turn's text and sender, as production would hand them to the agent for a real wake on that
 * channel (src/colibri-listen.ts colibriWake, src/bsky-listen.ts, src/discord/bots.ts through
 * src/inbound receive()).
 */
export function renderInbound(t: InboundTurn, me: InboundSelf, now = Date.now()): { text: string; from: Sender } {
  const sub = (s: string) => withAgentName(s, me.name)
  const msgText = sub(t.text)
  const who = (e: { from?: string; self?: boolean; owner?: boolean; fromSelf?: boolean; fromOwner?: boolean }) =>
    e.self || e.fromSelf ? { did: me.did, name: me.name } : e.owner || e.fromOwner ? { did: me.owner, name: 'Owner' } : { did: fakeDid(sub(e.from ?? 'someone')), name: sub(e.from ?? 'someone') }
  const author = who(t)
  const earlier = t.earlier ?? []
  const at0 = now - (earlier.length + 1) * 2 * MIN
  const addressed = t.addressed ?? 'you'
  const place = t.place ?? 'general'

  if (t.channel === 'colibri') {
    const channel = `ats://did:plc:space000000000000000000/social.colibri.channel/${place}`
    const msg = (i: number, e: { did: string; name: string }, txt: string, bot: boolean): ColibriMsg => ({
      uri: `${channel}/m${i}`,
      rkey: `m${i}`,
      channel,
      author: { did: e.did, handle: handleOf(e.name), displayName: e.name, ...(bot ? { isBot: true } : {}) },
      text: txt,
      at: at0 + i * 2 * MIN,
      mentions: [],
    })
    const history = earlier.map((e, i) => msg(i, who(e), sub(e.text), !!e.agent))
    const m = msg(earlier.length, author, msgText, !!t.fromAgent)
    const after = (t.after ?? []).map((e, i) => ({ ...msg(earlier.length + 1 + i, who(e), sub(e.text), !!e.agent), at: m.at + (i + 1) * 30_000 }))
    const agents = new Map<string, { mine: boolean }>()
    for (const [i, e] of earlier.entries()) if (e.agent) agents.set(history[i].author.did, { mine: false })
    if (t.fromAgent) agents.set(author.did, { mine: false })
    const block = colibriBlock({
      space: 'Example Space',
      channel: place,
      you: me.name,
      me: me.did,
      owner: { did: me.owner, name: 'Owner' },
      agents,
      instructions: {},
      history,
      message: m,
      addressing: addressed === 'you' ? { to: 'you', how: 'mention', others: [] } : addressed === 'other' ? { to: 'other', others: [sub(t.to ?? 'another agent')] } : { to: 'none', others: [] },
      ...(after.length ? { after } : {}),
    })
    const notes = colibriNotes({ replyTo: m.uri, inThread: false, threads: false, addressed: addressed === 'you' })
    return { text: `${block}\n\n<instructions>\n${notes}\n</instructions>`, from: { did: author.did, via: 'colibri', place: `Colibri, Example Space #${place}` } }
  }

  if (t.channel === 'bluesky') {
    const bauthor = (e: { did: string; name: string }, bot: boolean): BskyAuthor => ({ did: e.did, handle: e.did === me.did ? handleOf(me.name) : handleOf(e.name), displayName: e.name, isBot: bot })
    const post = (i: number, e: { did: string; name: string }) => ({ uri: `at://${e.did}/app.bsky.feed.post/3l${String(i).padStart(11, 'a')}`, cid: `bafyreib${String(i).padStart(51, 'a')}` })
    const parents = earlier.map((e, i) => ({ ...post(i, who(e)), author: bauthor(who(e), !!e.agent), text: sub(e.text), at: at0 + i * 2 * MIN }))
    const p = post(earlier.length, author)
    const root = parents[0] ?? p
    const parent = parents.at(-1)
    const n = {
      ...p,
      author: bauthor(author, !!t.fromAgent),
      reason: (parent ? 'reply' : 'mention') as 'reply' | 'mention',
      text: msgText,
      ...(parent ? { reply: { root: { uri: root.uri, cid: root.cid }, parent: { uri: parent.uri, cid: parent.cid } } } : {}),
      indexedAt: now,
      at: now,
    }
    return { text: bskyTurn(n, { self: me.did, parents, owner: me.owner }), from: { did: author.did, via: 'bluesky', place: 'Bluesky' } }
  }

  // Discord and Telegram: the shared wrapper (src/inbound/render.ts), sent as the owner's bot passing on a message.
  const app: App = t.channel
  const relation = t.fromOwner ? 'owner' : 'guest'
  const m: InboundMessage = {
    app,
    agent: me.name,
    bot: 'eval',
    place: { kind: t.dm ? 'dm' : 'group', id: place },
    sender: { id: author.did, name: author.name, isBot: !!t.fromAgent, relation },
    text: msgText,
    id: `eval:${now}`,
    addressed: addressed === 'you' ? 'mention' : addressed === 'other' ? 'other' : 'none',
    at: now,
  }
  const history = earlier.map((e, i) => ({ id: `h${i}`, at: at0 + i * 2 * MIN, from: who(e).name, relation: (e.self ? 'you' : e.owner ? 'owner' : e.agent ? 'agent' : 'person') as 'you' | 'owner' | 'agent' | 'person', text: sub(e.text) }))
  const context = history.length ? `Earlier in ${t.dm ? 'this DM' : `#${place}`}:\n${historyLines(app, history).join('\n')}` : undefined
  const turn = renderTurn(m, context ? { context } : {})
  const overheard = addressed !== 'you' && app === 'discord' ? `\n\n<instructions>\n${OVERHEARD_NOTE}\n</instructions>` : ''
  const words = app === 'discord' ? (t.dm ? 'Discord DM with your principal' : `Discord channel #${place}`) : t.dm ? 'Telegram DM' : `Telegram group ${place}`
  return { text: turn + overheard, from: { did: me.owner, via: app, place: words, ...(relation === 'guest' ? { guest: author.name } : {}) } }
}

// ---------------------------------------------------------------------------------------------
// Long histories

export interface HistorySpec {
  /** The thread's rkey; a step continues it with `thread: <rkey>`. */
  thread: string
  title?: string
  /** Owner/agent exchanges to write. */
  exchanges: number
  /** Roughly this many characters per message (default 600). */
  chars?: number
  /** Messages placed at an exchange (0-based): the owner's words, or the agent's with role assistant. */
  facts?: { at: number; text: string; role?: 'user' | 'assistant' }[]
  /** Different seeds, different filler. */
  seed?: number
}

const TOPICS = [
  ['the quarterly report', 'the vendor list', 'the shared drive', 'the onboarding doc', 'the sprint board', 'the release notes', 'the budget sheet', 'the team offsite'],
  ['needs another pass', 'is mostly done', 'has a few gaps', 'was moved to next week', 'got some comments', 'should be split in two', 'is waiting on review', 'looks fine now'],
  ['Can you check the numbers in section two?', 'Please tidy the wording a bit.', 'What would you cut?', 'Any risks you see?', 'Summarize what changed.', 'Is the timeline realistic?', 'Draft a short note about it.', 'Compare it with last time.'],
]
const FILLER = [
  'The headings are consistent and the tables line up with the summary.',
  'Two items repeat between the overview and the appendix, so one could go.',
  'The dates in the second table use a different format from the first.',
  'Nothing here contradicts the earlier plan, though the owner list is out of date.',
  'The intro runs long; the first paragraph could be one sentence.',
  'A couple of links point to old versions of the same page.',
  'The totals match when rounded, with a small difference in the third column.',
  'It reads clearly, and the action items at the end are specific.',
]

/** A seeded pseudo-random sequence (mulberry32), so the same spec writes the same thread. */
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The messages of a long thread, oldest first, with each fact at its exchange. */
export function historyMessages(spec: HistorySpec): { role: 'user' | 'assistant'; text: string }[] {
  const r = rng(spec.seed ?? 1)
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)]
  const chars = spec.chars ?? 600
  const fill = (lead: string) => {
    let s = lead
    while (s.length < chars) s += ` ${pick(FILLER)}`
    return s
  }
  const out: { role: 'user' | 'assistant'; text: string }[] = []
  for (let i = 0; i < spec.exchanges; i++) {
    const facts = (spec.facts ?? []).filter((f) => f.at === i)
    const user = facts.find((f) => (f.role ?? 'user') === 'user')
    const said = facts.find((f) => f.role === 'assistant')
    const subject = pick(TOPICS[0])
    out.push({ role: 'user', text: user ? user.text : fill(`About ${subject}: it ${pick(TOPICS[1])}. ${pick(TOPICS[2])}`) })
    out.push({ role: 'assistant', text: said ? said.text : fill(user ? 'Noted.' : `On ${subject}:`) })
  }
  return out
}
