// Discord bots that speak for agents, run inside the service. Each bot is a Discord application the
// owner made and whose token they pasted on /discord; it speaks for one of their agents, and answers
// only the Discord account that owns the application. Each DM, channel or Discord thread it talks in
// is a languid thread of that agent, so they all share its blocks. A message becomes a run, as the
// web chat's do, and the run's text is posted back; calls that need approval get Allow / Deny buttons.

import crypto from 'node:crypto'
import type { State } from '../state.ts'
import { callDetail, callIntention } from '../web.ts'
import { DiscordError, Gateway, INTENTS, rest, splitMessage } from './gateway.ts'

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
  /** The Discord account that owns the application: the only one the bot answers. */
  discordOwner: string
  addedAt: string
  /** Discord channel id (DM, channel or thread) -> languid thread rkey. */
  routes?: Record<string, string>
  /** The agent sees the owner's unmentioned messages in servers too, and decides whether to answer. */
  listen?: boolean
}

/** What the bots need from the service. */
export interface BotHost {
  load(): State
  update(change: (s: State) => void): void
  /** Send a message into the agent's thread (a new one titled `title` if none), and start or join its run. */
  send(bot: DiscordBotEntry, input: { thread?: string; title: string; text: string; clientMessageId: string }): Promise<{ run: string; thread: string; accepted: string; since: number }>
  /** A run's state, by id. */
  run(id: string): { status: 'running' | 'done' | 'error'; error?: string; events: any[]; stopped?: boolean } | undefined
  /** Answer a call waiting in a run; false if it isn't waiting. */
  answer(run: string, callId: string, approved: boolean): boolean
  log(line: string): void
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
  addedAt: string
  invite: string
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
  channels: Map<string, { type: number; name?: string }>
}

export class DiscordBots {
  private live = new Map<string, Live>()
  /** Runs being followed, so a message that joins a run doesn't get a second follower. */
  private following = new Set<string>()
  /** Approval buttons, by the short id in their custom_id. */
  private buttons = new Map<string, { appId: string; run: string; callId: string; channel: string; message?: string; text: string }>()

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
      gateway: new Gateway({
        token: e.token,
        intents,
        log: (l) => this.host.log(`discord ${e.name}: ${l}`),
        onStatus: (s) => {
          live.online = s.online
          if (s.online) live.error = undefined
          // Message Content isn't turned on for the bot: carry on hearing DMs and mentions only.
          if (s.fatalCode === 4014 && !noContent) {
            this.host.log(`discord ${e.name}: no Message Content intent; hearing DMs and mentions only`)
            return this.start(appId, intents & ~INTENTS.MESSAGE_CONTENT)
          }
          if (s.error) live.error = s.error
        },
        onDispatch: (type, data) => {
          if (type === 'READY') this.host.log(`discord ${e.name}: connected as ${data.user?.username} in ${data.guilds?.length ?? 0} servers${noContent ? ', without Message Content' : ''}`)
          if (type === 'MESSAGE_CREATE') void this.onMessage(appId, data).catch((err) => this.host.log(`discord ${e.name}: message failed: ${err?.stack ?? err}`))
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
          addedAt: e.addedAt,
          invite: inviteUrl(e.appId),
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
      if (e instanceof DiscordError && e.status === 401) throw new UserError('Discord refused that token. Reset it on the Bot tab and paste the new one.')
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

  /** Let the agent see unmentioned messages and decide whether to answer, or not. */
  setListen(owner: string, appId: string, listen: boolean): boolean {
    const e = this.entry(appId)
    if (!e || e.owner !== owner) throw new UserError('There is no such bot.')
    if (!!e.listen === listen) return false
    this.host.update((s) => {
      const b = s.discordBots?.[appId]
      if (b) b.listen = listen
    })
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

  // ---- talking -----------------------------------------------------------

  private async channel(appId: string, token: string, id: string) {
    const live = this.live.get(appId)
    const known = live?.channels.get(id)
    if (known) return known
    const c = await rest(token, 'GET', `/channels/${id}`).catch(() => undefined)
    const info = { type: c?.type ?? 0, name: c?.name as string | undefined }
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

  private async onMessage(appId: string, m: any) {
    const e = this.entry(appId)
    if (!e || m.author?.bot) return
    const where = m.guild_id ? `channel ${m.channel_id}` : 'a DM'
    if (m.author?.id !== e.discordOwner) return this.host.log(`discord ${e.name}: ignored a message in ${where} from ${m.author?.id}, who doesn't own the bot (${e.discordOwner} does)`)
    // Ordinary messages only (default and replies), not joins, pins and the like.
    if (m.type !== 0 && m.type !== 19) return
    const routed = e.routes?.[m.channel_id]
    let mentioned = (m.mentions ?? []).some((u: any) => u.id === e.botUserId)
    let roles: string[] = []
    if (!mentioned && m.guild_id && (m.mention_roles ?? []).length) {
      roles = await this.botRoles(appId, e.token, m.guild_id, e.botUserId)
      mentioned = (m.mention_roles as string[]).some((r) => roles.includes(r))
    }
    let title = 'Discord DM'
    let inThread = false
    if (m.guild_id) {
      const c = await this.channel(appId, e.token, m.channel_id)
      inThread = THREAD_TYPES.has(c.type)
      // In a server: answer when mentioned, and follow a Discord thread once it's talking there.
      if (!mentioned && !(routed && inThread) && !e.listen) return this.host.log(`discord ${e.name}: ignored a message in ${where}: not mentioned`)
      title = `Discord #${c.name ?? m.channel_id}`
    }
    const attachments = (m.attachments ?? []).map((a: any) => `[attachment: ${a.filename} ${a.url}]`)
    let content = String(m.content ?? '').replace(new RegExp(`<@!?${e.botUserId}>`, 'g'), '')
    for (const r of roles) content = content.replaceAll(`<@&${r}>`, '')
    const text = [content.trim(), ...attachments].filter(Boolean).join('\n')
    if (!text) return this.host.log(`discord ${e.name}: ignored an empty message in ${where} (no Message Content intent?)`)
    // Heard without being spoken to: the agent decides whether to answer, and stays quiet meanwhile.
    const overheard = !!m.guild_id && !mentioned && !(routed && inThread)

    // A mention in a server channel (not a thread) starts a piece of work: a Discord thread on the
    // message, with a languid thread of its own, as a project gives each task its own thread. The
    // channel keeps a list of them, and a line when each first finishes.
    let channel = m.channel_id
    let route = routed
    let replyTo: string | undefined = m.id
    let parent: { channel: string; thread: string; name: string } | undefined
    if (m.guild_id && !inThread && !overheard) {
      const name = threadName(text)
      const t = await rest(e.token, 'POST', `/channels/${m.channel_id}/messages/${m.id}/threads`, { name, auto_archive_duration: 1440 }).catch((err) => {
        this.host.log(`discord ${e.name}: couldn't open a thread in ${where}, answering in the channel: ${err?.message ?? err}`)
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
      const prompt = overheard ? `${text}\n\n${OVERHEARD_NOTE}` : text
      sent = await this.host.send(e, { thread: route, title, text: prompt, clientMessageId: `discord:${m.id}` })
    } catch (err: any) {
      await this.post(e, channel, `⚠️ ${err?.message ?? err}`, replyTo).catch(() => {})
      return
    }
    if (sent.thread !== route) {
      this.host.update((s) => {
        const b = s.discordBots?.[appId]
        if (b) b.routes = { ...(b.routes ?? {}), [channel]: sent.thread }
      })
    }
    if (sent.run && sent.accepted !== 'duplicate' && !this.following.has(sent.run)) void this.follow(appId, sent.run, channel, sent.since, replyTo, parent, overheard)
  }

  private async post(e: DiscordBotEntry, channel: string, text: string, replyTo?: string, components?: unknown[]) {
    const parts = splitMessage(text)
    let last: any
    for (const [i, part] of parts.entries()) {
      const body: any = { content: part, allowed_mentions: { parse: [] } }
      if (i === 0 && replyTo) body.message_reference = { message_id: replyTo, fail_if_not_exists: false }
      if (components && i === parts.length - 1) body.components = components
      last = await rest(e.token, 'POST', `/channels/${channel}/messages`, body)
    }
    return last
  }

  /** Post a run's text and approval questions in the channel as they come, with typing while it works. */
  private async follow(appId: string, runId: string, channel: string, since: number, replyTo?: string, parent?: { channel: string; thread: string; name: string }, quiet = false) {
    this.following.add(runId)
    let seen = since
    let lastTyping = 0
    let replied = false
    let lastText = ''
    try {
      for (;;) {
        const e = this.entry(appId)
        const r = this.host.run(runId)
        if (!e || !r) return
        for (const ev of r.events.slice(seen)) {
          seen++
          if (ev.type === 'text') {
            if (isNoReply(ev.text)) continue
            quiet = false
            await this.post(e, channel, ev.text, replied ? undefined : replyTo)
            replied = true
            lastText = ev.text
          } else if (ev.type === 'approval') await this.ask(e, runId, channel, ev)
          else if (ev.type === 'decision') await this.decided(e, runId, ev.id, ev.approved, ev.reason)
        }
        if (r.status !== 'running') {
          if (r.status === 'error' && !r.stopped) await this.post(e, channel, `⚠️ The run failed: ${r.error ?? 'unknown error'}`)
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
          void rest(e.token, 'POST', `/channels/${channel}/typing`).catch(() => {})
        }
        await new Promise((res) => setTimeout(res, 700))
      }
    } catch (err: any) {
      this.host.log(`discord: following run ${runId} failed: ${err?.stack ?? err}`)
    } finally {
      this.following.delete(runId)
    }
  }

  private async ask(e: DiscordBotEntry, run: string, channel: string, ev: { id: string; tool: string; arguments: string; machine?: string }) {
    const key = crypto.randomBytes(6).toString('base64url')
    const intention = callIntention(ev.arguments)
    const detail = callDetail(ev.tool, ev.arguments)
    const shown = detail.length > 1500 ? `${detail.slice(0, 1500)}\n…` : detail
    const text =
      `**${ev.tool}**${ev.machine ? ` on ${ev.machine}` : ''} needs your OK` +
      (intention ? `: ${intention}` : '') +
      `\n\`\`\`${ev.tool === 'bash' ? 'sh' : 'json'}\n${shown.replace(/```/g, '`​``')}\n\`\`\``
    this.buttons.set(key, { appId: e.appId, run, callId: ev.id, channel, text })
    const components = [
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: 'Allow', custom_id: `languid:${key}:y` },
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
    const m = /^languid:([\w-]+):([yn])$/.exec(i.data?.custom_id ?? '')
    if (!m) return
    const reply = (body: unknown) => rest(e.token, 'POST', `/interactions/${i.id}/${i.token}/callback`, body)
    const who = i.member?.user?.id ?? i.user?.id
    if (who !== e.discordOwner) return reply({ type: 4, data: { content: `Only the bot's owner can answer this.`, flags: 64 } })
    const b = this.buttons.get(m[1])
    const approved = m[2] === 'y'
    if (!b || !this.host.answer(b.run, b.callId, approved)) {
      if (b) this.buttons.delete(m[1])
      return reply({ type: 7, data: { content: `${i.message?.content ?? ''}\n(no longer waiting)`.slice(0, 2000), components: [] } })
    }
    // The run's decision event takes the buttons away too; doing it here answers the click at once.
    this.buttons.delete(m[1])
    await reply({ type: 7, data: { content: `${b.text}\n${approved ? '✅ Allowed' : '❌ Denied'}`.slice(0, 2000), components: [] } })
  }
}

/** Added to a message the agent overheard, so it knows it may stay silent. */
export const OVERHEARD_NOTE =
  '[Discord: this message was not addressed to you. Answer only if you have something useful to add; otherwise reply with exactly NO_REPLY and nothing else.]'

export const isNoReply = (text: string) => /^\W*no_reply\W*$/i.test(text.trim())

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
