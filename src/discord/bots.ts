// Discord bots that speak for agents, run inside the service. Each bot is a Discord application the
// owner made and whose token they pasted on /discord; it speaks for one of their agents, and answers
// only the Discord account that owns the application. Each DM, channel or Discord thread it talks in
// is a languid thread of that agent, so they all share its blocks. A message becomes a run, as the
// web chat's do, and the run's text is posted back; calls that need approval get Allow / Deny buttons.

import { approvalLink } from '../record-card.ts'
import { safeName } from '../inbound/render.ts'
import type { State } from '../state.ts'
import type { MessageAttachment } from '../store.ts'
import { callDetail, callIntention } from '../web.ts'
import { DiscordError, Gateway, INTENTS, rest, splitMessage } from './gateway.ts'
import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES, sniffImage } from '../images.ts'
import { discard, readCapped } from '../net-guard.ts'
import { audioType, MAX_AUDIO_BYTES } from '../transcribe.ts'
import { heardNote, type Heard } from '../inbound/heard.ts'
import { isTransientModelError } from '../harness.ts'
import { addressingOf, conversationContext, displayName, HISTORY_MESSAGES, messageTime, type DiscordMessage, type DiscordUser } from './context.ts'
import { DEFAULT_QUIET, quietLabel, quietMs } from '../inbound/debounce.ts'
import { Inbound, type InboundHost, type ReceiveContext } from '../inbound/index.ts'
import { decide } from '../inbound/access.ts'
import { alwaysLabel, parseButton } from '../inbound/buttons.ts'
import { GuestLimits, Lru } from '../inbound/guard.ts'
import { withRetry } from '../inbound/outbox.ts'
import type { InboundMessage, Outlet, Policy, Question } from '../inbound/types.ts'
import { addPaired, isPaired, PAIRING_FULL, pairedReply, pairingReply, pending, requestPairing, takePairing, type DmPolicy, type PairedSender, type PairingRequest, type PairingRow } from '../inbound/pairing.ts'
import { dropped } from '../dropped.ts'
import { noop } from '../noop.ts'

/** After a new gateway session, messages at most this old that it missed are answered (catchUp). */
const MISSED_MS = 10 * 60_000
/** At most this many of its places are read for missed messages, and this many messages in each. */
const MISSED_PLACES = 20
const MISSED_MESSAGES = 20

/** Discord's flag on a voice message (MessageFlags.IS_VOICE_MESSAGE). */
const VOICE_MESSAGE_FLAG = 1 << 13
/** Most audio attachments one message has transcribed. */
const MAX_HEARD_PER_MESSAGE = 3

export interface DiscordBotEntry {
  /** The Discord application's id; its key in state.discordBots. */
  appId: string
  token: string
  /** DID of the languid owner who added it. */
  owner: string
  /** The agent it speaks for. */
  agent: string
  /** The bot user's name on Discord. */
  name: string
  botUserId: string
  /** The bot user's avatar hash on Discord's CDN, when it has a picture. */
  avatar?: string
  /** The Discord account that owns the application: the only one the bot answers. */
  discordOwner: string
  addedAt: string
  /** Discord channel id (DM, channel or thread) -> languid thread rkey. */
  routes?: Record<string, string>
  /** Routed channels the bot has only overheard, never been spoken to in: they don't make later messages there its own. */
  overheard?: string[]
  /** The agent sees the owner's unmentioned messages in servers too, and decides whether to answer. */
  listen?: boolean
  /** A mention in a server channel opens a Discord thread for the work (the default), or is answered in the channel. */
  threads?: boolean
  /** In servers, it answers anyone who mentions it, not only the owner. Approvals and buttons stay the owner's. */
  anyone?: boolean
  /** False: no approval questions on Discord; they wait in the owner's Inbox. On, they go to the owner's DMs, never a server. */
  approvals?: boolean
  /** Who may DM the bot (src/inbound/pairing.ts): only the owner (absent), paired senders, anyone, or nobody. */
  dm?: DmPolicy
  /** Wait for quiet in servers, in seconds (src/inbound/debounce.ts); absent: DEFAULT_QUIET. */
  quiet?: number
  /** Senders the owner paired. */
  paired?: PairedSender[]
  /** Senders waiting for the owner to approve their code. */
  pairing?: PairingRequest[]
}

/** What the bots need from the service. */
export interface BotHost {
  /** Wait for quiet in a place, in ms (tests pass none); default quietMs. */
  quietMs?: typeof quietMs
  /** A message that couldn't start a run, for the ops log (src/inbound/index.ts InboundHost.failed). */
  inboundFailed?: InboundHost<DiscordBotEntry>['failed']
  load(): State
  update(change: (s: State) => void): void
  /** Resolve/create the thread, call beforeRun with it, then start or join its run. */
  send(bot: DiscordBotEntry, input: { thread?: string; title: string; text: string; clientMessageId: string; place?: string; guest?: string; images?: { data: string; mimeType: string }[] }, beforeRun?: (thread: string) => void): Promise<{ run: string; thread: string; accepted: string; since: number }>
  /** A run's state, by id. */
  run(id: string): { status: 'running' | 'done' | 'error'; error?: string; events: any[]; stopped?: boolean } | undefined
  /** Answer a waiting call; `always` also saves the rule its approval offers. False if it isn't waiting. */
  answer(run: string, callId: string, approved: boolean, always?: boolean): Promise<boolean>
  /** The waiting call an approval button's token names (src/inbound/buttons.ts), after a deploy too. */
  waiting?: InboundHost<DiscordBotEntry>['waiting']
  /** Whether the agent's owner turned Limit guests on. */
  limitGuests?: InboundHost<DiscordBotEntry>['limitGuests']
  /** Guest limits shared with the other apps. */
  guestLimits?: GuestLimits
  log(line: string): void
  /** Voice messages and audio as text for the bot's agent, billed to its owner (src/transcribe.ts); without it they're only linked. */
  hear?(bot: DiscordBotEntry, audio: Buffer, mimeType: string, seconds?: number): Promise<Heard>
  /** A message's first sign of an answer (typing or a reply), from when it arrived; its run's start. Numbers only (src/health.ts). */
  replied?(bot: string, firstMs: number, runStartMs: number, lagMs?: number): void
}

export interface BotRow {
  appId: string
  name: string
  agent: string
  online: boolean
  error?: string
  /** It runs without the Message Content intent: it hears only DMs and mentions. */
  noContent?: boolean
  routes: number
  listen: boolean
  threads: boolean
  anyone: boolean
  approvals: boolean
  servers: number
  /** When it last heard from or posted to Discord, since the service started. */
  lastActivityAt?: string
  addedAt: string
  invite: string
  /** Where the page loads the bot's picture from (Languid's own proxy), when it has one. */
  avatar?: string
}

/** View channels, send messages, send in threads, create public threads, read history, add reactions, embed links, attach files. */
const PERMISSIONS = String(1024 + 2048 + 274877906944 + 34359738368 + 65536 + 64 + 16384 + 32768)
const inviteUrl = (appId: string) => `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot&permissions=${PERMISSIONS}`

/** Channel types that are threads: announcement, public and private threads. */
const THREAD_TYPES = new Set([10, 11, 12])

interface Live {
  gateway: Gateway
  online: boolean
  error?: string
  noContent?: boolean
  channels: Map<string, { type: number; name?: string; guild?: string; owner?: string; recipient?: string }>
  /** Servers it's in, by id: their names. */
  guilds: Map<string, string>
}

export interface Activity {
  at: string
  text: string
  error?: boolean
}

/** One place a bot talks: a DM, channel or Discord thread, and the languid thread behind it. */
export interface RouteRow {
  channel: string
  name: string
  kind: 'dm' | 'channel' | 'thread'
  guild?: string
  thread: string
}

export class DiscordBots {
  private live = new Map<string, Live>()
  /** The shared inbound path: access, limits, routing, runs, following and approval buttons. */
  private readonly inbound: Inbound<DiscordBotEntry>
  /** The last message each bot passed to its agent, by `${appId} ${channel}`: earlier ones aren't repeated as context. */
  private delivered = new Lru<string, string>(5000, 7 * 24 * 3600_000)
  /** What each bot did lately, newest first, since the service started. */
  private activity = new Map<string, Activity[]>()

  /** Log a line, and keep it in the bot's recent activity for its page. */
  private note(appId: string, text: string, error = false) {
    const e = this.entry(appId)
    this.host.log(`discord ${e?.name ?? appId}: ${text}`)
    const list = this.activity.get(appId) ?? []
    list.unshift({ at: new Date().toISOString(), text, ...(error ? { error: true } : {}) })
    this.activity.set(appId, list.slice(0, 30))
  }

  private readonly host: BotHost
  constructor(host: BotHost) {
    this.host = host
    this.inbound = new Inbound<DiscordBotEntry>(
      { send: (e, input, beforeRun) => host.send(e, input, beforeRun), run: (id) => host.run(id), answer: (r, c, a, al) => host.answer(r, c, a, al), ...(host.waiting ? { waiting: host.waiting } : {}), ...(host.limitGuests ? { limitGuests: host.limitGuests } : {}), ...(host.inboundFailed ? { failed: host.inboundFailed } : {}), log: (l) => host.log(l) },
      host.guestLimits ? { limits: host.guestLimits } : {},
    )
  }

  private entries(): Record<string, DiscordBotEntry> {
    return this.host.load().discordBots ?? {}
  }

  private entry(appId: string): DiscordBotEntry | undefined {
    return this.entries()[appId]
  }

  /** Connect every bot in state. */
  startAll() {
    for (const e of Object.values(this.entries())) this.start(e.appId)
  }

  stopAll() {
    for (const appId of [...this.live.keys()]) this.stop(appId)
  }

  private start(appId: string, intents = INTENTS.GUILDS | INTENTS.GUILD_MESSAGES | INTENTS.DIRECT_MESSAGES | INTENTS.MESSAGE_CONTENT) {
    const e = this.entry(appId)
    if (!e) return
    this.stop(appId)
    const noContent = !(intents & INTENTS.MESSAGE_CONTENT)
    const live: Live = {
      online: false,
      noContent,
      channels: new Map(),
      guilds: new Map(),
      gateway: new Gateway({
        token: e.token,
        intents,
        log: (l) => this.host.log(`discord ${e.name}: ${l}`),
        onStatus: (s) => {
          live.online = s.online
          if (s.online) live.error = undefined
          // Message Content isn't turned on for the bot: carry on hearing DMs and mentions only.
          if (s.fatalCode === 4014 && !noContent) {
            this.note(appId, 'no Message Content intent: hearing DMs and mentions only', true)
            return this.start(appId, intents & ~INTENTS.MESSAGE_CONTENT)
          }
          if (s.error) {
            live.error = s.error
            this.note(appId, `disconnected: ${s.error}`, true)
          }
        },
        onDispatch: (type, data) => {
          if (type === 'READY' && (data.user?.avatar ?? undefined) !== this.entry(appId)?.avatar) this.setAvatar(appId, data.user?.avatar ?? undefined)
          if (type === 'READY') this.note(appId, `connected as ${data.user?.username} in ${data.guilds?.length ?? 0} ${data.guilds?.length === 1 ? 'server' : 'servers'}${noContent ? ', without Message Content' : ''}`)
          // A new session (a restart, or a reconnect that couldn't resume) hears nothing sent while it was away.
          if (type === 'READY') void this.catchUp(appId).catch((err) => this.host.log(`discord ${e.name}: catching up failed: ${err?.message ?? err}`))
          if (type === 'GUILD_CREATE' || type === 'GUILD_UPDATE') live.guilds.set(data.id, data.name ?? data.id)
          if (type === 'GUILD_DELETE' && !data.unavailable) live.guilds.delete(data.id)
          if (type === 'MESSAGE_CREATE') void this.onMessage(appId, data).catch((err) => this.note(appId, `a message failed: ${err?.message ?? err}`, true))
          else if (type === 'INTERACTION_CREATE') void this.onInteraction(appId, data).catch((err) => this.host.log(`discord ${e.name}: interaction failed: ${err?.stack ?? err}`))
          else if (type === 'CHANNEL_UPDATE' || type === 'THREAD_UPDATE') live.channels.delete(data.id)
        },
      }),
    }
    this.live.set(appId, live)
    live.gateway.start()
  }

  private stop(appId: string) {
    this.live.get(appId)?.gateway.stop()
    this.live.delete(appId)
  }

  // ---- managing ----------------------------------------------------------

  list(owner: string): BotRow[] {
    return Object.values(this.entries())
      .filter((e) => e.owner === owner)
      .map((e) => {
        const l = this.live.get(e.appId)
        return {
          appId: e.appId,
          name: e.name,
          agent: e.agent,
          online: !!l?.online,
          ...(l?.error ? { error: l.error } : {}),
          ...(l?.noContent ? { noContent: true } : {}),
          routes: Object.keys(e.routes ?? {}).length,
          listen: !!e.listen,
          threads: e.threads !== false,
          anyone: !!e.anyone,
          approvals: e.approvals !== false,
          servers: l?.guilds.size ?? 0,
          ...(this.activity.get(e.appId)?.[0] ? { lastActivityAt: this.activity.get(e.appId)![0].at } : {}),
          addedAt: e.addedAt,
          invite: inviteUrl(e.appId),
          ...(e.avatar ? { avatar: `/discord/${e.appId}/avatar?v=${encodeURIComponent(e.avatar)}` } : {}),
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Check a pasted token with Discord, and start the bot for `agent`. Pasting a new token for a bot replaces its old one. */
  async add(owner: string, token: string, agent: string): Promise<DiscordBotEntry> {
    token = token.trim().replace(/^Bot\s+/i, '')
    if (!/^[\w.-]{50,100}$/.test(token)) throw new UserError("That doesn't look like a bot token. Copy it from the Bot tab of your application in the Discord developer portal.")
    let user: any, app: any
    try {
      ;[user, app] = await Promise.all([rest(token, 'GET', '/users/@me'), rest(token, 'GET', '/oauth2/applications/@me')])
    } catch (e) {
      if (e instanceof DiscordError && e.status === 401) throw new UserError('Discord didn\'t accept that token. Reset it on the Bot tab and paste the new one.')
      throw e
    }
    const discordOwner: string | undefined = app.team ? app.team.owner_user_id : app.owner?.id
    if (!discordOwner) throw new UserError("Discord didn't say who owns that application.")
    const taken = this.entry(app.id)
    if (taken && taken.owner !== owner) throw new UserError('That bot is already in use by someone else here.')
    const entry: DiscordBotEntry = {
      appId: app.id,
      token,
      owner,
      agent,
      name: user.username,
      botUserId: user.id,
      ...(user.avatar ? { avatar: user.avatar } : {}),
      discordOwner,
      addedAt: taken?.addedAt ?? new Date().toISOString(),
      routes: taken?.agent === agent ? taken.routes : {},
    }
    this.host.update((s) => {
      s.discordBots = { ...(s.discordBots ?? {}), [app.id]: entry }
    })
    this.start(app.id)
    return entry
  }

  private setAvatar(appId: string, avatar: string | undefined) {
    this.host.update((s) => {
      const b = s.discordBots?.[appId]
      if (!b) return
      if (avatar) b.avatar = avatar
      else delete b.avatar
    })
  }

  /** The bot's picture on Discord's CDN, for the owner's page to load through Languid. */
  avatarUrl(owner: string, appId: string): string | undefined {
    const e = this.entry(appId)
    if (!e || e.owner !== owner || !e.avatar || !/^(a_)?[0-9a-f]{32}$/.test(e.avatar)) return undefined
    return `https://cdn.discordapp.com/avatars/${e.botUserId}/${e.avatar}.png?size=64`
  }

  /** Point a bot at another agent. Its channels start new threads, since the old ones belong to the old agent. */
  setAgent(owner: string, appId: string, agent: string): boolean {
    const e = this.entry(appId)
    if (!e || e.owner !== owner) throw new UserError('There is no such bot.')
    if (e.agent === agent) return false
    this.host.update((s) => {
      const b = s.discordBots?.[appId]
      if (b) Object.assign(b, { agent, routes: {} })
    })
    return true
  }

  /** Change how a bot answers: without a mention (`listen`), and whether a mention opens a thread. */
  setOptions(owner: string, appId: string, o: { listen?: boolean; threads?: boolean; anyone?: boolean; approvals?: boolean }) {
    const e = this.entry(appId)
    if (!e || e.owner !== owner) throw new UserError('There is no such bot.')
    this.host.update((s) => {
      const b = s.discordBots?.[appId]
      if (!b) return
      if (o.listen !== undefined) b.listen = o.listen
      if (o.threads !== undefined) b.threads = o.threads
      if (o.anyone !== undefined) b.anyone = o.anyone
      if (o.approvals !== undefined) b.approvals = o.approvals
    })
  }

  /** Everything the bot's own page shows. */
  async detail(owner: string, appId: string): Promise<{ bot: BotRow; servers: { id: string; name: string }[]; routes: RouteRow[]; activity: Activity[]; dm: DmPolicy; quiet: number; paired: PairedSender[]; pairing: PairingRow[] } | undefined> {
    const e = this.entry(appId)
    if (!e || e.owner !== owner) return undefined
    const bot = this.list(owner).find((b) => b.appId === appId)!
    const live = this.live.get(appId)
    const routes: RouteRow[] = []
    for (const [channel, thread] of Object.entries(e.routes ?? {})) {
      const c = await this.channel(appId, e.token, channel)
      const kind = THREAD_TYPES.has(c.type) ? 'thread' : c.type === 1 ? 'dm' : 'channel'
      const guild = c.guild ? live?.guilds.get(c.guild) : undefined
      const pairedHere = kind === 'dm' ? (e.paired ?? []).find((p) => c.recipient === p.id) : undefined
      routes.push({ channel, thread, kind, name: kind === 'dm' ? (pairedHere ? `DM with ${pairedHere.name}` : 'Direct messages') : c.name ? (kind === 'thread' ? c.name : `#${c.name}`) : channel, ...(guild ? { guild } : {}) })
    }
    return { bot, servers: [...(live?.guilds ?? new Map())].map(([id, name]) => ({ id, name })), routes, activity: this.activity.get(appId) ?? [], dm: e.dm ?? 'owner', quiet: e.quiet ?? DEFAULT_QUIET, paired: e.paired ?? [], pairing: this.pairingRequests(owner).filter((r) => r.bot === appId) }
  }

  /** Who may DM the bot: only the owner, paired senders, anyone, or nobody. */
  setDm(owner: string, appId: string, dm: DmPolicy): boolean {
    const e = this.entry(appId)
    if (!e || e.owner !== owner) throw new UserError('There is no such bot.')
    if ((e.dm ?? 'owner') === dm) return false
    this.host.update((s) => {
      const b = s.discordBots?.[appId]
      if (!b) return
      if (dm === 'owner') delete b.dm
      else b.dm = dm
    })
    this.note(appId, `set who can DM the bot: ${dm}`)
    return true
  }

  /** Wait for quiet in servers, in seconds (one of QUIET_CHOICES). */
  setQuiet(owner: string, appId: string, seconds: number): boolean {
    const e = this.entry(appId)
    if (!e || e.owner !== owner) throw new UserError('There is no such bot.')
    if ((e.quiet ?? DEFAULT_QUIET) === seconds) return false
    this.host.update((s) => {
      const b = s.discordBots?.[appId]
      if (!b) return
      if (seconds === DEFAULT_QUIET) delete b.quiet
      else b.quiet = seconds
    })
    this.note(appId, `set Wait for quiet: ${quietLabel(seconds)}`)
    return true
  }

  /** Someone new DMs a bot set to Pairing: their code (the same one while it waits), and a DM to the owner. */
  private async askToPair(e: DiscordBotEntry, m: { author?: DiscordUser; member?: { nick?: string | null }; channel_id: string }) {
    const id = String(m.author?.id ?? '')
    const name = displayName(m.author, m.member)
    let got: ReturnType<typeof requestPairing> | undefined
    this.host.update((s) => {
      const b = s.discordBots?.[e.appId]
      if (!b) return
      got = requestPairing(b.pairing, { id, name, ...(m.author?.username ? { handle: String(m.author.username) } : {}), chat: String(m.channel_id) })
      b.pairing = got.list
    })
    const warn = (what: string, err: unknown) => {
      this.host.log(`discord ${e.name}: ${what}: ${err instanceof Error ? err.message : err}`)
      return undefined
    }
    if (!got?.request) return void (await this.post(e, m.channel_id, PAIRING_FULL).catch((err) => warn('pairing limit reply failed', err)))
    await this.post(e, m.channel_id, pairingReply(got.request.code)).catch((err) => warn('pairing code reply failed', err))
    if (got.fresh) {
      this.note(e.appId, `${name} asked to pair`)
      const dm = await this.resolve(e, 'dm').catch((err) => warn('resolve owner DM failed', err))
      if (dm) await this.post(e, dm.id, `Pairing request from ${safeName(name).replace(/:\/\//g, ' ')}${m.author?.username ? ` (@${m.author.username})` : ''}, code ${got.request.code}. Approve it in your Languid Inbox.`).catch((err) => warn('pairing DM to owner failed', err))
    }
  }

  /** The pairing requests waiting on the owner's bots. */
  pairingRequests(owner: string): PairingRow[] {
    return Object.values(this.entries())
      .filter((e) => e.owner === owner)
      .flatMap((e) => pending(e.pairing).map((r) => ({ app: 'discord' as const, bot: e.appId, botName: e.name, agent: e.agent, code: r.code, name: r.name, ...(r.handle ? { handle: r.handle } : {}), expires: r.expires })))
  }

  /** Approve or deny a waiting request. Approved, the sender is paired and told so. False when no such request waits. */
  async answerPairing(owner: string, appId: string, code: string, approve: boolean): Promise<boolean> {
    const e = this.entry(appId)
    if (!e || e.owner !== owner) throw new UserError('There is no such bot.')
    let taken: PairingRequest | undefined
    this.host.update((s) => {
      const b = s.discordBots?.[appId]
      if (!b) return
      const t = takePairing(b.pairing, code)
      b.pairing = t.list
      taken = t.request
      if (taken && approve) b.paired = addPaired(b.paired, taken)
    })
    if (!taken) return false
    this.note(appId, `${approve ? 'paired' : 'turned down'} ${taken.name}`)
    if (approve) {
      await this.post(e, taken.chat, pairedReply(e.name)).catch((err) => {
        this.host.log(`discord ${e.name}: paired notice failed: ${err instanceof Error ? err.message : err}`)
        return undefined
      })
    }
    return true
  }

  /** Remove a paired sender: they can't DM the agent again until paired anew. */
  unpair(owner: string, appId: string, id: string): boolean {
    const e = this.entry(appId)
    if (!e || e.owner !== owner) throw new UserError('There is no such bot.')
    if (!isPaired(e.paired, id)) return false
    this.host.update((s) => {
      const b = s.discordBots?.[appId]
      if (b) b.paired = (b.paired ?? []).filter((p) => p.id !== id)
    })
    this.note(appId, 'removed a paired account')
    return true
  }

  remove(owner: string, appId: string): DiscordBotEntry | undefined {
    const e = this.entry(appId)
    if (!e || e.owner !== owner) return undefined
    this.stop(appId)
    this.host.update((s) => {
      if (s.discordBots) delete s.discordBots[appId]
    })
    return e
  }

  /** Drop the bots of an agent that's gone. */
  forgetAgent(agent: string) {
    for (const e of Object.values(this.entries())) if (e.agent === agent) this.remove(e.owner, e.appId)
  }

  // ---- send_message --------------------------------------------------------

  /** A text channel, announcement channel or active thread in one of the bot's servers, or its owner's DMs, by #name, id or "dm". */
  private async resolve(e: DiscordBotEntry, to: string): Promise<{ id: string; name: string } | undefined> {
    if (/^dm$/i.test(to)) {
      const dm = await rest(e.token, 'POST', '/users/@me/channels', { recipient_id: e.discordOwner })
      return { id: dm.id, name: 'your DMs' }
    }
    const live = this.live.get(e.appId)
    if (/^\d{5,25}$/.test(to) || /^<#\d+>$/.test(to)) {
      const id = to.replace(/\D/g, '')
      const c = await rest(e.token, 'GET', `/channels/${id}`).catch((err) => {
        this.host.log(`discord ${e.name}: channel lookup ${id} failed: ${err instanceof Error ? err.message : err}`)
        return undefined
      })
      if (!c?.guild_id || !live?.guilds.has(c.guild_id)) return undefined
      return { id, name: `#${c.name}` }
    }
    const want = to.replace(/^#/, '').toLowerCase()
    for (const p of await this.places(e)) if (p.name.toLowerCase() === want) return { id: p.id, name: `#${p.name}` }
    return undefined
  }

  /**
   * A channel's name as the web thread shows it under a sent message ("#general", "your DMs"),
   * looked up once per channel; undefined when Discord won't say.
   */
  private readonly channelNames = new Lru<string, string>(5000)
  private async channelName(e: DiscordBotEntry, id: string): Promise<string | undefined> {
    const known = this.channelNames.get(id)
    if (known) return known
    const c = await rest(e.token, 'GET', `/channels/${id}`).catch((err) => {
      this.host.log(`discord ${e.name}: channel name ${id} failed: ${err instanceof Error ? err.message : err}`)
      return undefined
    })
    const name = c?.type === 1 ? 'your DMs' : typeof c?.name === 'string' && c.name ? `#${c.name}` : undefined
    if (name) this.channelNames.set(id, name)
    return name
  }

  /** The channels and active threads in the bot's servers. */
  private async places(e: DiscordBotEntry): Promise<{ id: string; name: string; guild: string; thread: boolean }[]> {
    const out: { id: string; name: string; guild: string; thread: boolean }[] = []
    for (const [gid, gname] of this.live.get(e.appId)?.guilds ?? []) {
      const channels: any[] = (await rest(e.token, 'GET', `/guilds/${gid}/channels`).catch(() => [])) ?? []
      for (const c of channels) if (c.type === 0 || c.type === 5) out.push({ id: c.id, name: c.name, guild: gname, thread: false })
      const active: any = await rest(e.token, 'GET', `/guilds/${gid}/threads/active`).catch((err) => {
        this.host.log(`discord ${e.name}: active threads in ${gid} failed: ${err instanceof Error ? err.message : err}`)
        return undefined
      })
      for (const t of active?.threads ?? []) out.push({ id: t.id, name: t.name, guild: gname, thread: true })
    }
    return out
  }

  /** Whether `agent` has a bot, and whether `thread` is where one of its Discord channels talks. */
  reach(agent: string, thread: string): { bot: boolean; discordThread: boolean } {
    const bots = Object.values(this.entries()).filter((b) => b.agent === agent)
    return { bot: bots.length > 0, discordThread: bots.some((b) => Object.values(b.routes ?? {}).includes(thread)) }
  }

  /**
   * send_message from one of the agent's threads. Without `to`, it goes where that thread talks on
   * Discord, if anywhere; with `to`, to that place, whose replies then come back to the thread (unless
   * it already talks to another). Only places the bot is already in, and its owner's DMs.
   */
  async deliver(agent: string, thread: string, text: string, to?: string, attachments: MessageAttachment[] = []): Promise<string> {
    const bots = Object.values(this.entries()).filter((b) => b.agent === agent)
    if (!to) {
      for (const b of bots) {
        const channel = Object.entries(b.routes ?? {}).find(([, t]) => t === thread)?.[0]
        if (!channel) continue
        await this.post(b, channel, text, undefined, undefined, attachments)
        this.note(b.appId, 'sent a message')
        const name = await this.channelName(b, channel)
        return name ? `Sent on Discord in ${name}.` : 'Sent on Discord.'
      }
      if (attachments.length) throw new Error('this thread has no Discord destination; specify where to send the images')
      return 'sent' // not a Discord conversation: the text call itself is shown where the thread is open
    }
    if (!bots.length) throw new Error('you have no Discord bot to send with')
    for (const b of bots) {
      let place = await this.resolve(b, to)
      if (!place) continue
      // A conversation in a server is answered there, not in the owner's DMs (Cameron, 2026-12-03:
      // mentioned in #general, Void answered by DM and its thread stayed empty).
      // A turn a guest started keeps "dm" private: nothing meant for the owner lands in the server.
      const own = Object.entries(b.routes ?? {}).find(([c, t]) => t === thread && c !== place!.id)?.[0]
      if (own && /^dm$/i.test(to.trim()) && this.inbound.ownerStarted(agent, thread)) {
        const name = await this.channelName(b, own)
        place = { id: own, name: name ?? 'this conversation' }
      }
      await this.post(b, place.id, text, undefined, undefined, attachments)
      if (!b.routes?.[place.id] && !Object.values(b.routes ?? {}).includes(thread)) {
        this.host.update((s) => {
          const x = s.discordBots?.[b.appId]
          if (x) x.routes = { ...(x.routes ?? {}), [place.id]: thread }
        })
      }
      this.note(b.appId, `sent a message to ${place.name}`)
      this.channelNames.set(place.id, place.name)
      return `Sent on Discord in ${place.name}.`
    }
    throw new Error(`no Discord channel or thread "${to}" that your bot can reach; see discord_channels`)
  }

  /** A DM to the owner from the agent's bot, leaving which thread replies reach as it was (notifications). */
  async dmOwner(agent: string, text: string): Promise<string> {
    const b = Object.values(this.entries()).find((x) => x.agent === agent)
    if (!b) throw new Error('your agent has no Discord bot')
    const place = await this.resolve(b, 'dm')
    if (!place) throw new Error("couldn't open a DM")
    await this.post(b, place.id, text)
    this.note(b.appId, 'sent a notification')
    return 'sent'
  }

  async destinations(agent: string): Promise<string> {
    const bots = Object.values(this.entries()).filter((b) => b.agent === agent)
    if (!bots.length) return 'You have no Discord bot.'
    const lines: string[] = []
    for (const b of bots) {
      lines.push(`Bot ${b.name}:`, '- dm: direct messages with your principal')
      const places = await this.places(b)
      if (!places.length) lines.push('- (no servers)')
      for (const p of places.slice(0, 100)) lines.push(`- ${p.thread ? 'thread' : 'channel'} #${p.name} (${p.id}) in ${p.guild}${b.routes?.[p.id] ? ', has a thread of yours' : ''}`)
    }
    return lines.join('\n')
  }

  // ---- talking -----------------------------------------------------------

  private async channel(appId: string, token: string, id: string) {
    const live = this.live.get(appId)
    const known = live?.channels.get(id)
    if (known) return known
    const c = await rest(token, 'GET', `/channels/${id}`).catch((err) => {
      this.host.log(`discord ${appId}: channel ${id} failed: ${err instanceof Error ? err.message : err}`)
      return undefined
    })
    const info: { type: number; name?: string; guild?: string; owner?: string; recipient?: string } = { type: c?.type ?? 0, name: c?.name, ...(c?.guild_id ? { guild: c.guild_id } : {}), ...(c?.owner_id ? { owner: String(c.owner_id) } : {}), ...(c?.recipients?.[0]?.id ? { recipient: String(c.recipients[0].id) } : {}) }
    live?.channels.set(id, info)
    return info
  }

  /** The bot's own role in a server (the one Discord makes when it joins), which people often @mention in place of the bot. */
  private async botRoles(appId: string, token: string, guild: string, botUserId: string): Promise<string[]> {
    const key = `roles:${guild}`
    const live = this.live.get(appId)
    const known = live?.channels.get(key)
    if (known) return known.name ? known.name.split(',') : []
    const roles: any[] = (await rest(token, 'GET', `/guilds/${guild}/roles`).catch(() => [])) ?? []
    const ids = roles.filter((r) => r?.tags?.bot_id === botUserId).map((r) => String(r.id))
    live?.channels.set(key, { type: -1, name: ids.join(',') })
    return ids
  }

  /** Every other Languid agent's Discord bot, by bot user id: its name. */
  private languidBots(e: DiscordBotEntry): Map<string, string> {
    const out = new Map<string, string>()
    for (const b of Object.values(this.entries())) if (b.botUserId !== e.botUserId) out.set(b.botUserId, b.name)
    return out
  }

  /** Other bots this one knows: Languid agents' and any it has seen post, by user id. */
  private otherBots(e: DiscordBotEntry): Map<string, string> {
    const out = this.languidBots(e)
    for (const [id, name] of this.seenBots) if (id !== e.botUserId && !out.has(id)) out.set(id, name)
    return out
  }
  private seenBots = new Lru<string, string>(2000)

  /** The messages before `before` in a channel, newest first as Discord gives them; none when it won't say. */
  private async history(e: DiscordBotEntry, channel: string, before: string): Promise<DiscordMessage[]> {
    const list = await rest(e.token, 'GET', `/channels/${channel}/messages?before=${before}&limit=${HISTORY_MESSAGES}`).catch((err) => {
      this.host.log(`discord ${e.name}: history in ${channel} failed: ${err instanceof Error ? err.message : err}`)
      return undefined
    })
    if (!Array.isArray(list)) return []
    for (const h of list) if (h?.author?.bot && h.author.id) this.seenBots.set(String(h.author.id), String(h.author.global_name ?? h.author.username ?? h.author.id))
    return list
  }

  /**
   * Messages sent while the bot was away (a deploy restarts the service, and Discord's gateway doesn't
   * replay what a closed session missed): in the channels and DMs it has conversations in, the people's
   * messages from the last MISSED_MS that came after its own last message there go through onMessage, oldest
   * first, so the usual rules decide which it answers. Its earlier answers mark where it left off, and
   * each message's id is the send's clientMessageId, so one already taken isn't taken twice.
   */
  async catchUp(appId: string, now = Date.now()) {
    const e = this.entry(appId)
    if (!e) return 0
    const places = Object.keys(e.routes ?? {}).slice(-MISSED_PLACES)
    let woke = 0
    for (const channel of places) {
      let list: unknown
      try {
        list = await rest(e.token, 'GET', `/channels/${channel}/messages?limit=${MISSED_MESSAGES}`)
      } catch (err) {
        this.host.log(`discord ${e.name}: couldn't read channel ${channel} to catch up: ${(err as Error)?.message ?? err}`)
        continue
      }
      if (!Array.isArray(list)) continue
      const sorted = (list as DiscordMessage[]).filter((m) => m && typeof m.id === 'string').sort((a, b) => messageTime(a) - messageTime(b))
      const lastOwn = Math.max(0, ...sorted.filter((m) => m.author?.id === e.botUserId).map(messageTime))
      const missed = sorted.filter((m) => !m.author?.bot && messageTime(m) > lastOwn && now - messageTime(m) <= MISSED_MS && !this.caughtUp.has(m.id))
      for (const m of missed) {
        this.caughtUp.set(m.id, true)
        // A channel's messages carry no guild_id over REST: the channel says which server it's in, if any.
        const msg: Record<string, unknown> = { channel_id: channel, ...m }
        if (!msg.guild_id) {
          const c = await this.channel(appId, e.token, channel)
          if (c.guild) msg.guild_id = c.guild
        }
        await this.onMessage(appId, msg).catch((err) => this.note(appId, `a missed message failed: ${err?.message ?? err}`, true))
        woke++
      }
    }
    if (woke) this.note(appId, `caught up on ${woke} message${woke === 1 ? '' : 's'} sent while it was away`)
    return woke
  }
  private caughtUp = new Lru<string, true>(2000)

  /** Who may start a turn with this bot (src/inbound/access.ts). */
  private policy(e: DiscordBotEntry): Policy {
    return { dm: e.dm ?? 'owner', place: e.listen ? 'anytime' : 'mentions', guests: !!e.anyone }
  }

  private async onMessage(appId: string, m: any) {
    const receivedAt = Date.now()
    const e = this.entry(appId)
    if (m.author?.bot && m.author.id) this.seenBots.set(String(m.author.id), String(m.author.global_name ?? m.author.username ?? m.author.id))
    if (!e || m.author?.bot) return
    let where = m.guild_id ? `channel ${m.channel_id}` : 'a DM'
    // Ordinary messages only (default and replies), not joins, pins and the like.
    if (m.type !== 0 && m.type !== 19) return
    const policy = this.policy(e)
    const owner = m.author?.id === e.discordOwner
    // In a DM, a paired sender is let in (Pairing or Anyone); someone new on Pairing gets a code.
    const paired = !owner && !m.guild_id && (e.dm === 'pairing' || e.dm === 'anyone') && isPaired(e.paired, String(m.author?.id ?? ''))
    if (!owner && !m.guild_id && !paired && e.dm === 'pairing') return this.askToPair(e, m)
    const draft: InboundMessage = {
      app: 'discord',
      agent: e.agent,
      bot: appId,
      place: { kind: m.guild_id ? 'group' : 'dm', id: String(m.channel_id) },
      sender: { id: String(m.author?.id ?? ''), name: displayName(m.author, m.member), ...(m.author?.username ? { handle: String(m.author.username) } : {}), isBot: false, relation: owner ? 'owner' : paired ? 'paired' : 'guest' },
      text: '',
      id: `discord:${m.id}`,
      addressed: 'mention',
      at: messageTime(m),
    }
    // Before any lookups: someone this bot would never answer, even when mentioned.
    const pre = decide(draft, policy)
    if (!pre.take) return this.host.log(`discord ${e.name}: ignored a message in ${where}: ${pre.why}`)
    let routed = e.routes?.[m.channel_id]
    // A DM that shares its thread with a server conversation (as replies sent "to dm" once made it)
    // starts its own: the two are different conversations (Cameron, 2026-12-03).
    if (!m.guild_id && routed && Object.entries(e.routes ?? {}).some(([c, t]) => c !== m.channel_id && t === routed)) routed = undefined
    let roles: string[] = []
    if (m.guild_id && (m.mention_roles ?? []).length) roles = await this.botRoles(appId, e.token, m.guild_id, e.botUserId)
    // Who it's for. A mention of, or reply to, another bot is that bot's: this one doesn't answer
    // or even overhear it (Cameron, 2026-12-03: his reply to Void was answered by Blip).
    const bots = this.otherBots(e)
    const addressing = addressingOf(m, { id: e.botUserId, name: e.name, roles }, bots, !!m.guild_id)
    if (addressing.to === 'other') return this.host.log(`discord ${e.name}: left a message in ${where} to ${addressing.others.join(', ')}`)
    const mentioned = addressing.to === 'you'
    draft.addressed = mentioned ? (addressing.how ?? 'mention') : m.guild_id ? 'none' : 'mention'
    const dmWith = !m.guild_id && !owner ? displayName(m.author, m.member) : undefined
    let title = dmWith ? `Discord DM with ${dmWith}` : 'Discord DM'
    let inThread = false
    if (m.guild_id) {
      const c = await this.channel(appId, e.token, m.channel_id)
      inThread = THREAD_TYPES.has(c.type)
      // A Discord thread is this bot's conversation once it was spoken to there, unless another
      // agent's bot opened it (an older route made by overhearing doesn't count).
      draft.ownPlace = !!routed && inThread && !(e.overheard ?? []).includes(m.channel_id) && !(c.owner && c.owner !== e.botUserId && bots.has(c.owner))
      if (inThread) draft.place = { kind: 'thread', id: String(m.channel_id) }
      where = `#${c.name ?? m.channel_id}`
      title = `Discord #${c.name ?? m.channel_id}`
    }
    const d = decide(draft, policy)
    if (!d.take) return this.host.log(`discord ${e.name}: ignored a message in ${where}: ${d.why}`)
    const overheard = d.overheard
    // Images go to the model as images (up to MAX_IMAGES, each up to MAX_IMAGE_BYTES); anything else as a link.
    const images: { data: string; mimeType: string }[] = []
    const attachments: string[] = []
    let heardAudio = 0
    for (const a of m.attachments ?? []) {
      const type = String(a.content_type ?? '').split(';')[0]
      if (IMAGE_TYPES.has(type) && a.size <= MAX_IMAGE_BYTES && images.length < MAX_IMAGES) {
        let bytes: Uint8Array | undefined
        try {
          bytes = await discordFile(a.url, MAX_IMAGE_BYTES, 15_000)
        } catch (err) {
          this.host.log(`discord ${e.name}: an image attachment couldn't be fetched: ${err instanceof Error ? err.message : String(err)}`)
        }
        // The bytes say what it is, not the message's content_type.
        const kind = bytes ? sniffImage(bytes) : undefined
        if (bytes && kind) {
          images.push({ data: Buffer.from(bytes).toString('base64'), mimeType: kind })
          attachments.push(`[image: ${a.filename}]`)
          continue
        }
      }
      // Voice messages and audio files: their transcript, with the link to the original (Whisper, src/transcribe.ts).
      if (audioType(type) && heardAudio < MAX_HEARD_PER_MESSAGE) {
        heardAudio++
        const voice = ((m.flags ?? 0) & VOICE_MESSAGE_FLAG) !== 0
        const what = voice ? 'voice message' : `audio: ${String(a.filename).slice(0, 80)}`
        const seconds = Number(a.duration_secs) || undefined
        let heard: Heard
        if (!this.host.hear) heard = { error: 'voice messages are not set up on this service' }
        else if (a.size > MAX_AUDIO_BYTES) heard = { error: `it's over ${MAX_AUDIO_BYTES / 1024 / 1024} MB` }
        else {
          let bytes: Uint8Array | undefined
          try {
            bytes = await discordFile(a.url, MAX_AUDIO_BYTES, 30_000)
          } catch (err) {
            this.host.log(`discord ${e.name}: an audio attachment couldn't be fetched: ${err instanceof Error ? err.message : String(err)}`)
          }
          heard = bytes ? await this.host.hear(e, Buffer.from(bytes), type, seconds) : { error: "it couldn't be downloaded" }
        }
        attachments.push(heardNote(what, heard, seconds, a.url))
        continue
      }
      attachments.push(`[attachment: ${a.filename} ${a.url}]`)
    }
    let content = String(m.content ?? '').replace(new RegExp(`<@!?${e.botUserId}>`, 'g'), '')
    for (const r of roles) content = content.replaceAll(`<@&${r}>`, '')
    const said = [content.trim(), ...attachments].filter(Boolean).join('\n')
    const noContent = !!this.live.get(appId)?.noContent
    if (!said) {
      const why = m.sticker_items?.length ? ' (a sticker)' : noContent ? (mentioned ? ": it was a reply to the bot, and without Discord's Message Content intent the bot can't read it" : ' (no Message Content intent)') : ''
      return this.note(appId, `ignored a message in ${where} with no text${why}`, mentioned && noContent)
    }
    draft.text = said
    if (images.length) draft.images = images
    // The messages before this one, for the agent's context (and to see who it continues).
    const history = await this.history(e, m.channel_id, m.id)
    const previous = history.filter((h) => h.author?.id !== m.author?.id).sort((a, b) => messageTime(b) - messageTime(a))[0]
    // Overheard right after another bot spoke: most likely an answer to that bot, so it's theirs.
    if (overheard && previous?.author && previous.author.id !== e.botUserId && (previous.author.bot || bots.has(previous.author.id)) && messageTime(m) - messageTime(previous) < 60 * 60 * 1000) {
      return this.host.log(`discord ${e.name}: left a message in ${where} that follows ${bots.get(previous.author.id) ?? previous.author.username ?? 'another bot'}`)
    }
    const context = conversationContext(
      {
        me: { id: e.botUserId, name: e.name },
        owner: e.discordOwner,
        message: m,
        history,
        seenThrough: this.delivered.get(`${appId} ${m.channel_id}`),
        addressing,
        bots,
        agents: new Set(this.languidBots(e).keys()),
        noContent,
      },
      !!m.guild_id,
    )
    // Where this was written, in words, so the agent knows where an answer without `to` lands.
    const server = m.guild_id ? this.live.get(appId)?.guilds.get(m.guild_id) : undefined
    const inServer = server ? ` in the ${server} server` : ''
    let parent: { channel: string; thread: string; name: string } | undefined
    let timing: { receivedAt: number; runStartMs: number; lagMs?: number } | undefined
    const ctx: ReceiveContext<DiscordBotEntry> = {
      entry: e,
      policy,
      routes: {
        get: (k) => (k === m.channel_id ? routed : this.entry(appId)?.routes?.[k]),
        // Tool selection and default reply delivery need this route before the run starts.
        set: (k, thread, o) =>
          this.host.update((s) => {
            const b = s.discordBots?.[appId]
            if (!b) return
            // Overhearing makes a route but not a conversation of the bot's; being spoken to does.
            const others = (b.overheard ?? []).filter((c) => c !== k)
            if (o.overheard && (!b.routes?.[k] || (b.overheard ?? []).includes(k))) others.push(k)
            if (others.length) b.overheard = others
            else delete b.overheard
            b.routes = { ...(b.routes ?? {}), [k]: thread }
          }),
      },
      outlet: this.outlet(e),
      title,
      placeWords: !m.guild_id ? `Discord DM with ${dmWith ?? 'your principal'}` : `Discord ${inThread ? 'thread' : 'channel'} ${where}${inServer}`,
      ...(context ? { context } : {}),
      overheardNote: addressing.to === 'person' ? overheardFor(addressing.others) : OVERHEARD_NOTE,
      // A mention in a server channel (not a thread) starts a piece of work: a Discord thread on the
      // message, with a languid thread of its own, as a project gives each task its own thread. The
      // channel keeps a list of them, and a line when each first finishes.
      prepare: async (a) => {
        if (!m.guild_id || inThread || a.overheard || e.threads === false) return undefined
        const name = threadName(said)
        const t = await rest(e.token, 'POST', `/channels/${m.channel_id}/messages/${m.id}/threads`, { name, auto_archive_duration: 1440 }).catch((err) => {
          this.note(appId, `couldn't open a thread in ${where} (does the bot have Create Public Threads?), answering in the channel: ${err?.message ?? err}`, true)
          return undefined
        })
        if (!t?.id) return undefined
        this.live.get(appId)?.channels.set(t.id, { type: 11, name })
        parent = { channel: m.channel_id, thread: t.id, name }
        ctx.questionFrom = name
        return { place: { kind: 'thread', id: String(t.id), parent: String(m.channel_id) }, title: name, placeWords: `Discord thread #${name}, opened for this message in ${where}${inServer}`, replyTo: undefined, fresh: true }
      },
      reminder: reminderText,
      errorText: (error) => (isTransientModelError(error) ? '⚠️ The model provider is busy right now, even after a few tries. Try again in a few minutes.' : "⚠️ Something went wrong answering that. Try again, or see the bot's page on Languid."),
      buttonPrefix: 'languid',
      replyTo: String(m.id),
      ...(m.guild_id || dmWith ? { questionFrom: title } : {}),
      note: (t, err) => this.note(appId, t, err),
      started: () => {
        this.delivered.set(`${appId} ${m.channel_id}`, m.id)
        this.note(appId, `${overheard ? 'overheard' : 'got'} a message in ${parent ? `#${parent.name}` : where}`)
        // How long the person waits: from arrival to the run, then to typing or a reply.
        const lag = Date.parse(m.timestamp ?? '')
        timing = { receivedAt, runStartMs: Date.now() - receivedAt, ...(Number.isFinite(lag) ? { lagMs: Math.max(0, receivedAt - lag) } : {}) }
      },
      answering: () => {
        if (!timing) return
        this.host.replied?.(this.entry(appId)?.name ?? appId, Date.now() - timing.receivedAt, timing.runStartMs, timing.lagMs)
        timing = undefined
      },
      // The thread's first answer, in a line in the channel it came from.
      ended: async (r, lastText) => {
        if (!parent) return
        const line = r.status === 'done' && !r.stopped ? `✅ <#${parent.thread}>: ${summaryLine(lastText) || 'done'}` : `⚠️ <#${parent.thread}> stopped`
        await this.post(e, parent.channel, line).catch((e) => dropped("posting a Discord task's end line to its parent channel", e))
      },
      typingMs: 8000,
      gone: () => !this.entry(appId),
      quietMs: (this.host.quietMs ?? quietMs)(draft.place.kind, e.quiet),
      historyShown: true,
    }
    const got = await this.inbound.receive(draft, ctx)
    if (!got.taken && got.why !== 'already taken') this.note(appId, `left a message in ${where}: ${got.why}`)
  }

  /** How the shared inbound path posts and asks on Discord for `e`. */
  private outlet(e: DiscordBotEntry): Outlet {
    return {
      limits: { maxLen: 2000, split: (t, max) => splitMessage(t, Math.min(max, 1990)) },
      post: async (p, text, o) => {
        const r = await rest(e.token, 'POST', `/channels/${p.id}/messages`, { content: text, allowed_mentions: { parse: [] }, ...(o.replyTo ? { message_reference: { message_id: o.replyTo, fail_if_not_exists: false } } : {}) })
        return r?.id ? { id: String(r.id) } : undefined
      },
      // Never in a server, where others can read it: in the owner's DMs, unless approvals on Discord are off.
      askOwner: async (q) => {
        if (e.approvals === false) return undefined
        const dm = await this.resolve(e, 'dm')
        if (!dm) return undefined
        return this.ask(e, dm.id, q)
      },
      typing: (p) => rest(e.token, 'POST', `/channels/${p.id}/typing`).then(noop),
    }
  }

  private async post(e: DiscordBotEntry, channel: string, text: string, replyTo?: string, components?: unknown[], attachments: MessageAttachment[] = []) {
    const parts = splitMessage(text)
    if (!parts.length && attachments.length) parts.push('')
    let last: any
    for (const [i, part] of parts.entries()) {
      const body: Record<string, unknown> = { ...(part ? { content: part } : {}), allowed_mentions: { parse: [] } }
      if (i === 0 && replyTo) body.message_reference = { message_id: replyTo, fail_if_not_exists: false }
      if (components && i === parts.length - 1) body.components = components
      let payload: Record<string, unknown> | FormData = body
      if (i === 0 && attachments.length) {
        const form = new FormData()
        body.attachments = attachments.map(({ filename }, id) => ({ id, filename }))
        form.set('payload_json', JSON.stringify(body))
        attachments.forEach(({ filename, mimeType, bytes }, id) => form.set(`files[${id}]`, new Blob([bytes], { type: mimeType }), filename))
        payload = form
      }
      last = await withRetry(() => rest(e.token, 'POST', `/channels/${channel}/messages`, payload))
    }
    return last
  }

  /** An approval question in the owner's DMs, with its buttons. */
  private async ask(e: DiscordBotEntry, channel: string, q: Question) {
    const ev = q.event
    const intention = callIntention(ev.arguments)
    const detail = callDetail(ev.tool, ev.arguments)
    const shown = detail.length > 1500 ? `${detail.slice(0, 1500)}\n…` : detail
    const machine = ev.machine ?? ev.computer
    const text =
      (q.from ? `${q.from}: ` : '') +
      `**${ev.tool}**${machine ? ` on ${machine}` : ''} needs your OK` +
      (intention ? `: ${intention.slice(0, 300)}` : '') +
      `\n\`\`\`${ev.tool === 'bash' ? 'sh' : 'json'}\n${shown.replace(/```/g, '`​``')}\n\`\`\``
    const style = { y: 3, a: 2, n: 4 } as const
    const link = approvalLink(ev.tool, ev.arguments)
    const components = [{ type: 1, components: [...q.buttons.map((b) => ({ type: 2, style: style[b.choice], label: b.label, custom_id: b.data })), ...(link ? [{ type: 2, style: 5, label: link.label, url: link.url }] : [])] }]
    const m = await this.post(e, channel, text.slice(0, 1990), undefined, components)
    return {
      edit: async (note: string) => {
        // The note goes in whole: cutting the joined text could drop it, leaving a question that says nothing was chosen.
        const content = `${text.slice(0, 1999 - note.length)}\n${note}`.slice(0, 2000)
        if (m?.id) await rest(e.token, 'PATCH', `/channels/${channel}/messages/${m.id}`, { content, components: [] }).catch((err) => this.note(e.appId, `couldn't mark an approval question answered: ${err?.message ?? err}`, true))
      },
    }
  }

  private async onInteraction(appId: string, i: any) {
    const e = this.entry(appId)
    if (!e || i.type !== 3) return
    const b = parseButton(String(i.data?.custom_id ?? ''), 'languid')
    if (!b) return
    const reply = (body: unknown) => rest(e.token, 'POST', `/interactions/${i.id}/${i.token}/callback`, body)
    const who = i.member?.user?.id ?? i.user?.id
    // Only the agent's owner, on the bot that posted it: the token names this bot's agent's call.
    if (who !== e.discordOwner || (i.application_id && String(i.application_id) !== appId)) return reply({ type: 4, data: { content: `Only the agent's owner can answer this.`, flags: 64 } })
    let res
    try {
      res = await this.inbound.press(e.agent, b.token, b.choice)
    } catch (err: any) {
      return reply({ type: 4, data: { content: `Couldn't answer: ${err?.message ?? err}`, flags: 64 } })
    }
    if (res.status === 'gone') return reply({ type: 7, data: { content: `${i.message?.content ?? ''}\n(Already answered.)`.slice(0, 2000), components: [] } })
    const note = res.always ? "✅ Always allowed. Change this in the agent's settings on Languid." : res.approved ? '✅ Allowed' : '❌ Denied'
    await reply({ type: 7, data: { content: `${i.message?.content ?? ''}\n${note}`.slice(0, 2000), components: [] } })
  }
}

export { alwaysLabel }

/** Added to a message the agent overheard, so it knows it may stay silent. */
export const OVERHEARD_NOTE =
  "[Discord: this message was not addressed to you. Call send_message only if you have something useful to add; otherwise don't, and nothing is posted. People here talk to each other too: when it reads as said to someone else, stay silent.]"

/** The note on an overheard message to someone else (a person mentioned or replied to). */
export function overheardFor(people: string[]): string {
  return `[Discord: this looks addressed to ${people.map((n) => safeName(n)).join(' and ')}, not you. Call send_message only if you would add something they would want; otherwise end your turn without it, and nothing is posted. Silence is fine and nobody is told.]`
}

/** The one reminder an agent gets when it ends a turn without answering a message addressed to it. */
export function reminderText(about: string): string {
  const first = about.replace(/\s+/g, ' ').trim()
  return `[Discord: you ended your turn without answering this message: "${first.length > 120 ? `${first.slice(0, 119)}…` : first}". Your plain text isn't shown on Discord. Answer with send_message, or call dismiss if no answer is needed.]`
}

/** A Discord thread's name from the message that starts it: its first line, cut to fit. */
export function threadName(text: string): string {
  const line = text.split('\n').find((l) => l.trim())?.replace(/<[@#][!&]?\d+>/g, '').replace(/\s+/g, ' ').trim() || 'New thread'
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

/** A reply's first sentence or line, short enough for one line in a channel. */
export function summaryLine(text: string): string {
  const first = text.replace(/```[\s\S]*?```/g, ' ').split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? ''
  const sentence = /^(.{20,}?[.!?])(\s|$)/.exec(first)?.[1] ?? first
  return sentence.length > 160 ? `${sentence.slice(0, 159)}…` : sentence
}

/** A refusal to show the owner as is. */
export class UserError extends Error {}

/** Discord's own file hosts: an attachment's URL anywhere else is never fetched. */
const DISCORD_FILE_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net'])

/**
 * An attachment's bytes from Discord's CDN, at most `max` (read as they stream, whatever the message said its size
 * was), within `ms`; https on Discord's own hosts only, with no redirects. Throws why it couldn't.
 */
export async function discordFile(url: string, max: number, ms: number): Promise<Uint8Array> {
  const u = new URL(url)
  if (u.protocol !== 'https:' || !DISCORD_FILE_HOSTS.has(u.hostname) || u.port || u.username || u.password) throw new Error('not a Discord file URL')
  const r = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(ms) })
  if (!r.ok) {
    await discard(r.body)
    throw new Error(`HTTP ${r.status}`)
  }
  return readCapped(r, max)
}
