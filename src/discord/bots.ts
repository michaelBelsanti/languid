// Discord bots that speak for agents, run inside the service. Each bot is a Discord application the
// owner made and whose token they pasted on /discord; it speaks for one of their agents, and answers
// only the Discord account that owns the application. Each DM, channel or Discord thread it talks in
// is a languid thread of that agent, so they all share its blocks. A message becomes a run, as the
// web chat's do, and the run's text is posted back; calls that need approval get Allow / Deny buttons.

import crypto from 'node:crypto'
import type { State } from '../state.ts'
import type { MessageAttachment } from '../store.ts'
import { callDetail, callIntention } from '../web.ts'
import { DiscordError, Gateway, INTENTS, rest, splitMessage } from './gateway.ts'
import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES } from '../images.ts'
import { isTransientModelError } from '../harness.ts'
import { addressingOf, conversationContext, HISTORY_MESSAGES, messageTime, type DiscordMessage } from './context.ts'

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
}

/** What the bots need from the service. */
export interface BotHost {
  load(): State
  update(change: (s: State) => void): void
  /** Resolve/create the thread, call beforeRun with it, then start or join its run. */
  send(bot: DiscordBotEntry, input: { thread?: string; title: string; text: string; clientMessageId: string; place?: string; guest?: string; images?: { data: string; mimeType: string }[] }, beforeRun?: (thread: string) => void): Promise<{ run: string; thread: string; accepted: string; since: number }>
  /** A run's state, by id. */
  run(id: string): { status: 'running' | 'done' | 'error'; error?: string; events: any[]; stopped?: boolean } | undefined
  /** Answer a call waiting in a run; false if it isn't waiting. */
  /** Answer a waiting call; `always` also saves the rule its approval offers. False if it isn't waiting. */
  answer(run: string, callId: string, approved: boolean, always?: boolean): Promise<boolean>
  log(line: string): void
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
  channels: Map<string, { type: number; name?: string; guild?: string; owner?: string }>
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
  /** Runs being followed, so a message that joins a run doesn't get a second follower. */
  private following = new Set<string>()
  /** Approval buttons, by the short id in their custom_id. */
  private buttons = new Map<string, { appId: string; run: string; callId: string; channel: string; message?: string; text: string }>()
  /** The last message each bot passed to its agent, by `${appId} ${channel}`: earlier ones aren't repeated as context. */
  private delivered = new Map<string, string>()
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
  async detail(owner: string, appId: string): Promise<{ bot: BotRow; servers: { id: string; name: string }[]; routes: RouteRow[]; activity: Activity[] } | undefined> {
    const e = this.entry(appId)
    if (!e || e.owner !== owner) return undefined
    const bot = this.list(owner).find((b) => b.appId === appId)!
    const live = this.live.get(appId)
    const routes: RouteRow[] = []
    for (const [channel, thread] of Object.entries(e.routes ?? {})) {
      const c = await this.channel(appId, e.token, channel)
      const kind = THREAD_TYPES.has(c.type) ? 'thread' : c.type === 1 ? 'dm' : 'channel'
      const guild = c.guild ? live?.guilds.get(c.guild) : undefined
      routes.push({ channel, thread, kind, name: kind === 'dm' ? 'Direct messages' : c.name ? (kind === 'thread' ? c.name : `#${c.name}`) : channel, ...(guild ? { guild } : {}) })
    }
    return { bot, servers: [...(live?.guilds ?? new Map())].map(([id, name]) => ({ id, name })), routes, activity: this.activity.get(appId) ?? [] }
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
      const c = await rest(e.token, 'GET', `/channels/${id}`).catch(() => undefined)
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
  private readonly channelNames = new Map<string, string>()
  private async channelName(e: DiscordBotEntry, id: string): Promise<string | undefined> {
    const known = this.channelNames.get(id)
    if (known) return known
    const c = await rest(e.token, 'GET', `/channels/${id}`).catch(() => undefined)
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
      const active: any = await rest(e.token, 'GET', `/guilds/${gid}/threads/active`).catch(() => undefined)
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
      const own = Object.entries(b.routes ?? {}).find(([c, t]) => t === thread && c !== place!.id)?.[0]
      if (own && /^dm$/i.test(to.trim())) {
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
      lines.push(`Bot ${b.name}:`, '- dm: direct messages with your owner')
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
    const c = await rest(token, 'GET', `/channels/${id}`).catch(() => undefined)
    const info: { type: number; name?: string; guild?: string; owner?: string } = { type: c?.type ?? 0, name: c?.name, ...(c?.guild_id ? { guild: c.guild_id } : {}), ...(c?.owner_id ? { owner: String(c.owner_id) } : {}) }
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
  private seenBots = new Map<string, string>()

  /** The messages before `before` in a channel, newest first as Discord gives them; none when it won't say. */
  private async history(e: DiscordBotEntry, channel: string, before: string): Promise<DiscordMessage[]> {
    const list = await rest(e.token, 'GET', `/channels/${channel}/messages?before=${before}&limit=${HISTORY_MESSAGES}`).catch(() => undefined)
    if (!Array.isArray(list)) return []
    for (const h of list) if (h?.author?.bot && h.author.id) this.seenBots.set(String(h.author.id), String(h.author.global_name ?? h.author.username ?? h.author.id))
    return list
  }

  private async onMessage(appId: string, m: any) {
    const receivedAt = Date.now()
    const e = this.entry(appId)
    if (m.author?.bot && m.author.id) this.seenBots.set(String(m.author.id), String(m.author.global_name ?? m.author.username ?? m.author.id))
    if (!e || m.author?.bot) return
    let where = m.guild_id ? `channel ${m.channel_id}` : 'a DM'
    // Someone else: only in a server, when the bot is set to answer anyone, and then only when mentioned (below).
    const sender = m.author?.id === e.discordOwner ? undefined : String(m.author?.global_name ?? m.author?.username ?? m.author?.id ?? 'someone')
    if (sender && !(m.guild_id && e.anyone)) return this.host.log(`discord ${e.name}: ignored a message in ${where} from someone other than its owner`)
    // Ordinary messages only (default and replies), not joins, pins and the like.
    if (m.type !== 0 && m.type !== 19) return
    let routed = e.routes?.[m.channel_id]
    // A DM that shares its thread with a server conversation (as replies sent "to dm" once made it)
    // starts its own: the two are different conversations (Cameron, 2026-12-03).
    if (!m.guild_id && routed && Object.entries(e.routes ?? {}).some(([c, t]) => c !== m.channel_id && t === routed)) routed = undefined
    let roles: string[] = []
    if (m.guild_id && (m.mention_roles ?? []).length) roles = await this.botRoles(appId, e.token, m.guild_id, e.botUserId)
    // Who it's for. A mention of, or reply to, another bot is that bot's: this one doesn't answer
    // or even overhear it (Cameron, 2026-12-03: his reply to Void was answered by Blip).
    const bots = this.otherBots(e)
    const addressing = addressingOf(m, { id: e.botUserId, name: e.name, roles }, bots)
    if (addressing.to === 'other') return this.host.log(`discord ${e.name}: left a message in ${where} to ${addressing.others.join(', ')}`)
    const mentioned = addressing.to === 'you'
    let title = 'Discord DM'
    let inThread = false
    // A Discord thread is this bot's conversation once it was spoken to there, unless another
    // agent's bot opened it (an older route made by overhearing doesn't count).
    let ownThread = false
    if (m.guild_id) {
      const c = await this.channel(appId, e.token, m.channel_id)
      inThread = THREAD_TYPES.has(c.type)
      ownThread = !!routed && inThread && !(e.overheard ?? []).includes(m.channel_id) && !(c.owner && c.owner !== e.botUserId && bots.has(c.owner))
      // In a server: answer when mentioned, and follow a Discord thread once it's talking there.
      if (sender && !mentioned) return
      if (!mentioned && !ownThread && !e.listen) return this.host.log(`discord ${e.name}: ignored a message in ${where}: not mentioned`)
      where = `#${c.name ?? m.channel_id}`
      title = `Discord #${c.name ?? m.channel_id}`
    }
    // Images go to the model as images (up to MAX_IMAGES, each up to MAX_IMAGE_BYTES); anything else as a link.
    const images: { data: string; mimeType: string }[] = []
    const attachments: string[] = []
    for (const a of m.attachments ?? []) {
      const type = String(a.content_type ?? '').split(';')[0]
      if (IMAGE_TYPES.has(type) && a.size <= MAX_IMAGE_BYTES && images.length < MAX_IMAGES) {
        const bytes = await fetch(a.url).then((r) => (r.ok ? r.arrayBuffer() : undefined)).catch(() => undefined)
        if (bytes && bytes.byteLength <= MAX_IMAGE_BYTES) {
          images.push({ data: Buffer.from(bytes).toString('base64'), mimeType: type })
          attachments.push(`[image: ${a.filename}]`)
          continue
        }
      }
      attachments.push(`[attachment: ${a.filename} ${a.url}]`)
    }
    let content = String(m.content ?? '').replace(new RegExp(`<@!?${e.botUserId}>`, 'g'), '')
    for (const r of roles) content = content.replaceAll(`<@&${r}>`, '')
    const said = [content.trim(), ...attachments].filter(Boolean).join('\n')
    const text = said && sender ? `${sender}${m.author?.username && m.author.username !== sender ? ` (@${m.author.username})` : ''}: ${said}` : said
    const noContent = !!this.live.get(appId)?.noContent
    if (!text) {
      const why = m.sticker_items?.length ? ' (a sticker)' : noContent ? (mentioned ? ": it was a reply to the bot, and without Discord's Message Content intent the bot can't read it" : ' (no Message Content intent)') : ''
      return this.note(appId, `ignored a message in ${where} with no text${why}`, mentioned && noContent)
    }
    // Heard without being spoken to: the agent decides whether to answer, and stays quiet meanwhile.
    const overheard = !!m.guild_id && !mentioned && !ownThread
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

    // A mention in a server channel (not a thread) starts a piece of work: a Discord thread on the
    // message, with a languid thread of its own, as a project gives each task its own thread. The
    // channel keeps a list of them, and a line when each first finishes.
    let channel = m.channel_id
    let route = routed
    let replyTo: string | undefined = m.id
    let parent: { channel: string; thread: string; name: string } | undefined
    if (m.guild_id && !inThread && !overheard && e.threads !== false) {
      const name = threadName(text)
      const t = await rest(e.token, 'POST', `/channels/${m.channel_id}/messages/${m.id}/threads`, { name, auto_archive_duration: 1440 }).catch((err) => {
        this.note(appId, `couldn't open a thread in ${where} (does the bot have Create Public Threads?), answering in the channel: ${err?.message ?? err}`, true)
        return undefined
      })
      if (t?.id) {
        this.live.get(appId)?.channels.set(t.id, { type: 11, name })
        channel = t.id
        route = undefined
        replyTo = undefined
        title = name
        parent = { channel: m.channel_id, thread: t.id, name }
      }
    }
    let sent
    try {
      const told = context ? `${context}\n${text}` : text
      const prompt = overheard ? `${told}\n\n${OVERHEARD_NOTE}` : told
      // Where this was written, in words, so the agent knows where an answer without `to` lands.
      const server = m.guild_id ? this.live.get(appId)?.guilds.get(m.guild_id) : undefined
      const inServer = server ? ` in the ${server} server` : ''
      const place = !m.guild_id
        ? 'Discord DM with your owner'
        : parent
          ? `Discord thread #${parent.name}, opened for this message in ${where}${inServer}`
          : `Discord ${inThread ? 'thread' : 'channel'} ${where}${inServer}`
      sent = await this.host.send(e, { thread: route, title, text: prompt, clientMessageId: `discord:${m.id}`, place, ...(sender ? { guest: guestName(sender, m.author?.username, 'Discord') } : {}), ...(images.length ? { images } : {}) }, (thread) => {
        // Tool selection and default reply delivery need this route before the run starts.
        this.host.update((s) => {
          const b = s.discordBots?.[appId]
          if (!b) return
          // Overhearing makes a route but not a conversation of the bot's; being spoken to does.
          const others = (b.overheard ?? []).filter((c) => c !== channel)
          const onlyOverheard = overheard && (!b.routes?.[channel] || (b.overheard ?? []).includes(channel))
          if (onlyOverheard) others.push(channel)
          if (others.length) b.overheard = others
          else delete b.overheard
          b.routes = { ...(b.routes ?? {}), [channel]: thread }
        })
      })
      this.delivered.set(`${appId} ${m.channel_id}`, m.id)
    } catch (err: any) {
      this.note(appId, `couldn't send a message from ${where} to the agent: ${err?.message ?? err}`, true)
      await this.post(e, channel, `⚠️ ${err?.message ?? err}`, replyTo).catch(() => {})
      return
    }
    this.note(appId, `${overheard ? 'overheard' : 'got'} a message in ${parent ? `#${parent.name}` : where}`)
    // How long the person waits: from arrival to the run, then to typing or a reply (follow).
    const lag = Date.parse(m.timestamp ?? '')
    const timing = { receivedAt, runStartMs: Date.now() - receivedAt, ...(Number.isFinite(lag) ? { lagMs: Math.max(0, receivedAt - lag) } : {}) }
    if (sent.run && sent.accepted !== 'duplicate' && !this.following.has(sent.run)) void this.follow(appId, sent.run, channel, sent.since, { replyTo, parent, quiet: overheard, thread: sent.thread, title, about: text, timing })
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
      last = await rest(e.token, 'POST', `/channels/${channel}/messages`, payload)
    }
    return last
  }

  /** Post a run's text and approval questions in the channel as they come, with typing while it works. */
  private async follow(
    appId: string,
    runId: string,
    channel: string,
    since: number,
    o: {
      replyTo?: string
      parent?: { channel: string; thread: string; name: string }
      /** Overheard, not addressed: it may end in silence, and shows no typing meanwhile. */
      quiet?: boolean
      thread: string
      title: string
      /** The message being answered, for the reminder. */
      about: string
      /** This run is the reminder. */
      reminded?: boolean
      /** When the message arrived and its run started, until its first typing or reply is timed. */
      timing?: { receivedAt: number; runStartMs: number; lagMs?: number }
    },
  ) {
    const { parent } = o
    let quiet = !!o.quiet
    this.following.add(runId)
    let seen = since
    let lastTyping = 0
    let replied = false
    let lastText = ''
    const pendingReplies = new Map<string, string>()
    const addressed = !quiet
    let timing = o.timing
    const answering = () => {
      if (!timing) return
      this.host.replied?.(this.entry(appId)?.name ?? appId, Date.now() - timing.receivedAt, timing.runStartMs, timing.lagMs)
      timing = undefined
    }
    try {
      for (;;) {
        const e = this.entry(appId)
        const r = this.host.run(runId)
        if (!e || !r) return
        // The agent's plain text is private notes: only send_message reaches Discord, and it posts
        // as it's called (see deliver). Here a send or a dismiss only counts as an answer.
        for (const ev of r.events.slice(seen)) {
          seen++
          if (ev.type === 'tool_call' && ev.tool === 'send_message') {
            pendingReplies.set(ev.id, parseText(ev.arguments) ?? '')
          } else if (ev.type === 'tool_result' && ev.tool === 'send_message' && pendingReplies.has(ev.id)) {
            const caption = pendingReplies.get(ev.id)!
            pendingReplies.delete(ev.id)
            if (!ev.isError) {
              replied = true
              quiet = false
              lastText = caption || 'sent an attachment'
              answering()
            }
          } else if (ev.type === 'tool_call' && ev.tool === 'dismiss') {
            replied = true
            let reason = ''
            try {
              reason = String(JSON.parse(ev.arguments)?.reason ?? '')
            } catch {}
            this.note(appId, `chose not to answer${reason ? `: ${reason}` : ''}`)
          } else if (ev.type === 'approval') {
            // Never in a server, where others can read it: in the owner's DMs, unless approvals on Discord are off.
            if (e.approvals !== false) {
              const dm = await this.resolve(e, 'dm').catch(() => undefined)
              // One question Discord refuses still waits in the Inbox; following goes on.
              if (dm) await this.ask(e, runId, dm.id, ev, dm.id === channel ? undefined : o.title).catch((err) => this.note(appId, `couldn't post an approval question in the owner's DMs; it waits in the Inbox: ${err?.message ?? err}`, true))
            }
          }
          else if (ev.type === 'decision') await this.decided(e, runId, ev.id, ev.approved, ev.reason)
        }
        if (r.status !== 'running') {
          // Spoken to, the agent must answer (send_message) or say it won't (dismiss). A turn that
          // does neither gets one reminder turn, as the unanswered-messages mod does; after that,
          // silence, noted on the bot's page. Overheard messages may end in silence: that's passing.
          if (!replied && addressed && r.status === 'done' && !r.stopped) {
            if (!o.reminded) {
              const reminder = await this.host
                .send(e, { thread: o.thread, title: o.title, text: reminderText(o.about), clientMessageId: `discord:remind:${runId}` })
                .catch((err) => (this.note(appId, `couldn't remind the agent: ${err?.message ?? err}`, true), undefined))
              if (reminder?.run && !this.following.has(reminder.run)) {
                this.note(appId, 'the agent ended a turn without answering, so Languid sent one reminder')
                this.following.delete(runId)
                return void this.follow(appId, reminder.run, channel, reminder.since, { ...o, reminded: true, timing })
              }
            } else this.note(appId, 'the agent neither answered nor dismissed, even after a reminder', true)
          } else if (!replied && !addressed) this.note(appId, 'stayed quiet')
          // The full error goes on the bot's page; the channel gets a short line without it.
          if (r.status === 'error' && !r.stopped) {
            this.note(appId, `the run failed: ${r.error ?? 'unknown error'}`, true)
            await this.post(e, channel, isTransientModelError(r.error) ? "⚠️ The model provider is busy right now, even after a few tries. Try again in a few minutes." : '⚠️ Something went wrong answering that. Try again, or see the bot\'s page on Languid.')
          }
          // The thread's first answer, in a line in the channel it came from.
          if (parent) {
            const line = r.status === 'done' && !r.stopped ? `✅ <#${parent.thread}>: ${summaryLine(lastText) || 'done'}` : `⚠️ <#${parent.thread}> stopped`
            await this.post(e, parent.channel, line).catch(() => {})
          }
          return
        }
        const waiting = [...this.buttons.values()].some((b) => b.run === runId)
        if (!waiting && !quiet && Date.now() - lastTyping > 8000) {
          lastTyping = Date.now()
          void rest(e.token, 'POST', `/channels/${channel}/typing`).then(answering, () => {})
        }
        await new Promise((res) => setTimeout(res, 700))
      }
    } catch (err: any) {
      this.note(appId, `couldn't post the agent's answer (does the bot have Send Messages there?): ${err?.message ?? err}`, true)
    } finally {
      this.following.delete(runId)
    }
  }

  private async ask(e: DiscordBotEntry, run: string, channel: string, ev: { id: string; tool: string; arguments: string; machine?: string; always?: { command?: string; service?: string; xrpc?: string; domain?: string } }, from?: string) {
    const key = crypto.randomBytes(6).toString('base64url')
    const intention = callIntention(ev.arguments)
    const detail = callDetail(ev.tool, ev.arguments)
    const shown = detail.length > 1500 ? `${detail.slice(0, 1500)}\n…` : detail
    const text =
      (from ? `${from}: ` : '') +
      `**${ev.tool}**${ev.machine ? ` on ${ev.machine}` : ''} needs your OK` +
      (intention ? `: ${intention}` : '') +
      `\n\`\`\`${ev.tool === 'bash' ? 'sh' : 'json'}\n${shown.replace(/```/g, '`​``')}\n\`\`\``
    this.buttons.set(key, { appId: e.appId, run, callId: ev.id, channel, text })
    const components = [
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: 'Allow', custom_id: `languid:${key}:y` },
          // Saves a rule (see the agent's settings page), so it says exactly what it will allow.
          ...(ev.always && (ev.machine || ev.always.service || ev.always.xrpc || ev.always.domain) ? [{ type: 2, style: 2, label: alwaysLabel(ev.tool, ev.machine, ev.always.command, ev.always.xrpc ?? ev.always.service ?? ev.always.domain), custom_id: `languid:${key}:a` }] : []),
          { type: 2, style: 4, label: 'Deny', custom_id: `languid:${key}:n` },
        ],
      },
    ]
    const m = await this.post(e, channel, text, undefined, components)
    const b = this.buttons.get(key)
    if (b) b.message = m?.id
  }

  /** A call was answered (here, on the web, or by the timeout): take its buttons away. */
  private async decided(e: DiscordBotEntry, run: string, callId: string, approved: boolean, reason?: string) {
    for (const [key, b] of this.buttons) {
      if (b.run !== run || b.callId !== callId) continue
      this.buttons.delete(key)
      if (b.message) {
        const note = approved ? '✅ Allowed' : `❌ Denied${reason ? ` (${reason})` : ''}`
        await rest(e.token, 'PATCH', `/channels/${b.channel}/messages/${b.message}`, { content: `${b.text}\n${note}`.slice(0, 2000), components: [] }).catch(() => {})
      }
    }
  }

  private async onInteraction(appId: string, i: any) {
    const e = this.entry(appId)
    if (!e || i.type !== 3) return
    const m = /^languid:([\w-]+):([yna])$/.exec(i.data?.custom_id ?? '')
    if (!m) return
    const reply = (body: unknown) => rest(e.token, 'POST', `/interactions/${i.id}/${i.token}/callback`, body)
    const who = i.member?.user?.id ?? i.user?.id
    if (who !== e.discordOwner) return reply({ type: 4, data: { content: `Only the agent's owner can answer this.`, flags: 64 } })
    const b = this.buttons.get(m[1])
    const approved = m[2] !== 'n'
    const always = m[2] === 'a'
    let waiting = false
    if (b) {
      try {
        waiting = await this.host.answer(b.run, b.callId, approved, always)
      } catch (err: any) {
        return reply({ type: 4, data: { content: `Couldn't answer: ${err?.message ?? err}`, flags: 64 } })
      }
    }
    if (!b || !waiting) {
      if (b) this.buttons.delete(m[1])
      return reply({ type: 7, data: { content: `${i.message?.content ?? ''}\n(Already answered.)`.slice(0, 2000), components: [] } })
    }
    // The run's decision event takes the buttons away too; doing it here answers the click at once.
    this.buttons.delete(m[1])
    const note = always ? "✅ Always allowed. Change this in the agent's settings on Languid." : approved ? '✅ Allowed' : '❌ Denied'
    await reply({ type: 7, data: { content: `${b.text}\n${note}`.slice(0, 2000), components: [] } })
  }
}

/** The "Always allow" button's label: what it will let run without asking (a service, or a web fetch's site, as `service`). Discord caps labels at 80 characters. */
export function alwaysLabel(tool: string, computer?: string, command?: string, service?: string): string {
  if (service) {
    const label = service === 'pds' ? "your agent's account" : service.startsWith('did:web:') ? service.slice('did:web:'.length) : service
    return `Always allow ${label}`.slice(0, 80)
  }
  const what = command ? (command.length > 40 ? `${command.slice(0, 39)}…` : command) : tool
  return `Always allow ${what} on ${computer}`.slice(0, 80)
}

/** Added to a message the agent overheard, so it knows it may stay silent. */
export const OVERHEARD_NOTE =
  "[Discord: this message was not addressed to you. Call send_message only if you have something useful to add; otherwise don't, and nothing is posted.]"

/** The one reminder an agent gets when it ends a turn without answering a message addressed to it. */
export function reminderText(about: string): string {
  const first = about.replace(/\s+/g, ' ').trim()
  return `[Discord: you ended your turn without answering this message: "${first.length > 120 ? `${first.slice(0, 119)}…` : first}". Your plain text isn't shown on Discord. Answer with send_message, or call dismiss if no answer is needed.]`
}

const parseText = (args: string): string | undefined => {
  try {
    const t = JSON.parse(args)?.text
    return typeof t === 'string' && t.trim() ? t : undefined
  } catch {
    return undefined
  }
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

/** Who a guest (someone other than the owner, answered under an "anyone" switch) is, for their turn's envelope: "Wolf (@wolf) on Discord". */
export function guestName(name: string, username: string | undefined, app: string): string {
  const handle = username && username !== name && `@${username}` !== name ? ` (@${username})` : ''
  return `${name}${handle} on ${app}`.slice(0, 200)
}

/** A refusal to show the owner as is. */
export class UserError extends Error {}
