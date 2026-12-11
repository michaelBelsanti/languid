// The shared shape of a message from a chat app (Discord, Telegram, later Colibri), and what each
// app gives the inbound path to answer it. Pure types; see src/inbound/index.ts for the pipeline.

export type App = 'discord' | 'telegram' | 'colibri' | 'bluesky' | 'delve' | 'tangled'

/** Who wrote it, as the agent's owner sees them: the owner, one of the agent's members (trusted like the owner), an account the owner paired, or a guest. */
export type Relation = 'owner' | 'member' | 'paired' | 'guest'

/** Where a message was written. */
export interface Place {
  kind: 'dm' | 'group' | 'thread'
  /** The app's id for it: a Discord channel or thread id, a Telegram `<chat>` or `<chat>:<topic>`, a Colibri space ref. */
  id: string
  /** The channel a thread is in. */
  parent?: string
}

export interface InboundSender {
  /** The app's id for the account. */
  id: string
  /** Its display name. */
  name: string
  /** Its handle (@username), when it has one. */
  handle?: string
  isBot: boolean
  relation: Relation
}

/** How it was addressed: to this agent (mention, reply to its message, its name in the text), to another agent or bot, or to nobody. */
export type Addressed = 'mention' | 'reply' | 'name' | 'other' | 'none'

export interface InboundImage {
  data: string
  mimeType: string
}

/** One earlier message, for context only: history never starts a turn. */
export interface HistoryItem {
  id: string
  at: number
  /** Who wrote it, in words (a sanitised display name). */
  from: string
  /** you (this agent), owner, agent (another Languid agent), bot, person. */
  relation: 'you' | 'owner' | 'agent' | 'bot' | 'person'
  text: string
  /** Who it replied to, in words. */
  replyTo?: string
}

export interface InboundMessage {
  app: App
  /** The agent it may reach. */
  agent: string
  /** The bot or link that heard it (Discord application id, Telegram entry key): dedupe and loop guard keys are per bot. */
  bot: string
  place: Place
  sender: InboundSender
  /** What they wrote, with the bot's own mention taken out, plus notes for attachments. */
  text: string
  /** The app's stable id for this message: the dedupe key, and the run's clientMessageId. */
  id: string
  /** The message it replies to, by the app's id. */
  replyTo?: string
  addressed: Addressed
  /** A place that is already this agent's conversation (a Discord thread it was spoken to in): the owner's messages there count as addressed. */
  ownPlace?: boolean
  images?: InboundImage[]
  /** When it was written (ms). */
  at: number
}

/**
 * Who may start a turn, per bot. The Discord "Anyone in servers" and Telegram "Anyone in groups"
 * switches are `guests`; Discord's "listen" is place `anytime`; Colibri's per-channel Off / Mentions /
 * Anytime is `place`.
 */
export interface Policy {
  /** In a DM: only the owner, the owner and paired accounts, anyone, or nobody. */
  dm: 'owner' | 'pairing' | 'anyone' | 'off'
  /** In groups and threads: nothing, what's addressed to the agent (a reply to it counts), or anything the owner writes (unaddressed ones are overheard). */
  place: 'off' | 'mentions' | 'anytime'
  /** Guests may start turns in groups and threads, when they address the agent. */
  guests: boolean
  /** Other bots may start turns (the loop guard still caps them). Off by default. */
  bots?: boolean
  /** The app already decided this agent answers (Colibri's routing, src/colibri-route.ts): taken unless the place is off; unaddressed is overheard. */
  decided?: boolean
}

/** An approval question for the owner, with the buttons to answer it. */
export interface Question {
  /** The run's approval event. */
  event: ApprovalEvent
  /** The conversation it came from, in words, when that isn't the owner's DM. */
  from?: string
  /** Buttons, by what they do, with the data each carries (it survives a deploy). */
  buttons: { choice: 'y' | 'n' | 'a'; label: string; data: string }[]
}

export interface ApprovalEvent {
  id: string
  tool: string
  arguments: string
  machine?: string
  computer?: string
  always?: { command?: string; service?: string; xrpc?: string; domain?: string }
}

/** A posted question: edit it once it's answered. */
export interface Asked {
  edit(note: string): Promise<void>
}

/** What each app gives the inbound path to answer in it. */
export interface Outlet {
  /** Its longest message, and how Markdown becomes its format (none: sent as written). */
  limits: { maxLen: number; format?: (markdown: string) => string; split: (text: string, max: number) => string[] }
  /** Post one message (already formatted, or plain when `formatted` is false). Throws an error with `status` on refusal. */
  post(place: Place, text: string, o: { replyTo?: string; formatted: boolean }): Promise<{ id?: string } | undefined>
  /** Ask the owner, in their DM only. Undefined when approvals in this app are off. */
  askOwner(q: Question): Promise<Asked | undefined>
  typing?(place: Place): void
}

/** The parts of a run event the inbound path reads. */
export interface RunEventLike {
  type: string
  id?: string
  tool?: string
  arguments?: string
  isError?: boolean
  approved?: boolean
  reason?: string
  machine?: string
  computer?: string
  always?: ApprovalEvent['always']
}

/** A run as the inbound path follows it. */
export interface RunView {
  status: 'running' | 'done' | 'error'
  error?: string
  events: RunEventLike[]
  stopped?: boolean
  /** What it has cost so far (USD), when the host says. */
  usd?: number
}

export interface Started {
  run: string
  thread: string
  accepted: string
  since: number
}

/** A run's start, as the host takes it. */
export interface StartInput {
  thread?: string
  title: string
  text: string
  clientMessageId: string
  place?: string
  /** Someone other than the owner: who, in words (the message record's guest). */
  guest?: string
  images?: InboundImage[]
}
