// Telegram bots that speak for agents, run inside the service. Two kinds, handled the same way:
// - Languid's own bot (TELEGRAM_BOT_TOKEN on the host). An owner links their Telegram account to one
//   of their agents with a one-time code, and that account then talks to that agent there.
// - An owner's own bot, made with BotFather, whose token they pasted on /telegram. It speaks for one
//   agent under its own name, and answers only the Telegram account that claimed it with a code.
// Telegram calls the service on a webhook, so nothing polls. Each DM, group or forum topic is a
// languid thread of the agent. A message becomes a run, as the web chat's do; the agent answers with
// send_message, and calls that need approval get Allow / Deny buttons.

import crypto from 'node:crypto'
import type { State } from '../state.ts'
import type { MessageAttachment } from '../store.ts'
import { callDetail, callIntention } from '../web.ts'
import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES } from '../images.ts'
import { isTransientModelError } from '../harness.ts'
import { alwaysLabel, guestName, UserError } from '../discord/bots.ts'
import { splitMessage } from '../discord/gateway.ts'

/** The key of Languid's own bot in webhook paths and link codes. */
export const SHARED = 'languid'
const SHARED_PREFIX = `${SHARED}:`

export interface TelegramEntry {
  /** Its key in state.telegramBots: an own bot's numeric id, or `languid:<Telegram user id>` for a link to Languid's bot. */
  key: string
  /** An own bot's token (sealed at rest); none for Languid's bot. */
  token?: string
  /** An own bot's webhook secret (sealed at rest). */
  secret?: string
  /** DID of the languid owner. */
  owner: string
  /** The agent it speaks for. */
  agent: string
  /** The bot's username, without the @. */
  username: string
  /** The bot's display name. */
  name: string
  botId: number
  /** The only Telegram account it answers: set when the owner sends the link code. */
  user?: number
  /** That account's name, for the page. */
  userName?: string
  addedAt: string
  /** Telegram place (`<chat id>`, or `<chat id>:<topic id>` in a forum) -> languid thread rkey. */
  routes?: Record<string, string>
  /** Place titles, by place key. */
  chats?: Record<string, string>
  /** False: a DM is one thread whatever topic a message is in (threads as topics is on by default). */
  topics?: boolean
  /** An own bot in a group answers anyone who mentions or replies to it, not only the linked account. Approvals stay with the linked account. */
  groupsAnyone?: boolean
  /** False: no approval questions on Telegram at all; they wait in the owner's Inbox. */
  approvals?: boolean
}

/** What the bots need from the service. */
export interface TelegramHost {
  load(): State
  update(change: (s: State) => void): void
  /** Resolve/create the thread, call beforeRun with it, then start or join its run. */
  send(e: TelegramEntry, input: { thread?: string; title: string; text: string; clientMessageId: string; place?: string; guest?: string; images?: { data: string; mimeType: string }[] }, beforeRun?: (thread: string) => void): Promise<{ run: string; thread: string; accepted: string; since: number }>
  run(id: string): { status: 'running' | 'done' | 'error'; error?: string; events: any[]; stopped?: boolean } | undefined
  /** Answer a waiting call; `always` also saves the rule its approval offers. False if it isn't waiting. */
  answer(run: string, callId: string, approved: boolean, always?: boolean): Promise<boolean>
  /** Stop a running run, as the web chat's Stop does. False if it isn't running. */
  stop?(run: string): Promise<boolean>
  /** The owner's agents, with the names people see. */
  agents(owner: string): { name: string; label: string }[]
  log(line: string): void
  /** This service's public origin, such as https://languid.ai: webhooks and links point here. */
  origin(): string
  /** Languid's own bot's token, when this service has one. */
  sharedToken?: () => string | undefined
  fetch?: typeof fetch
}

export interface TelegramRow {
  key: string
  shared: boolean
  username: string
  name: string
  agent: string
  linked: boolean
  userName?: string
  routes: number
  error?: string
  lastActivityAt?: string
  addedAt: string
  /** Threads as topics in DMs. */
  topics: boolean
  /** In groups, it answers anyone, not only the linked account (own bots only). */
  groupsAnyone: boolean
  /** Approval questions come to Telegram (always to the linked account's DM, never a group). */
  approvals: boolean
}

export interface Activity {
  at: string
  text: string
  error?: boolean
}

export interface PlaceRow {
  place: string
  name: string
  thread: string
}

/** Where a message goes: a chat, and a forum topic in it. */
interface Place {
  chat: number
  topic?: number
}

const placeKey = (p: Place) => (p.topic ? `${p.chat}:${p.topic}` : String(p.chat))
const parsePlace = (key: string): Place => {
  const [chat, topic] = key.split(':').map(Number)
  return { chat, ...(topic ? { topic } : {}) }
}

export class TelegramError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Telegram's limit on one message's text. */
const MAX_TEXT = 4096
/** How long a link code works. */
const CODE_TTL = 15 * 60_000

export class TelegramBots {
  private readonly host: TelegramHost
  private readonly f: typeof fetch
  /** Languid's own bot, once getMe has answered. */
  private shared?: { id: number; username: string; name: string }
  /** Runs being followed, so a message that joins a run doesn't get a second follower. */
  private following = new Set<string>()
  /** The run each chat is waiting on, by `<entry key>|<place key>`, for /stop. */
  private current = new Map<string, string>()
  /** `<entry key>|<thread>` -> the place its latest message came from: where a reply without `to` goes when several places share the thread. */
  private lastIn = new Map<string, string>()
  /** Approval buttons, by the short id in their callback data. */
  private buttons = new Map<string, { key: string; run: string; callId: string; place: Place; message?: number; html: string }>()
  /** What each bot did lately, newest first, since the service started. */
  private activity = new Map<string, Activity[]>()
  /** The last webhook error, by bot ('languid' or an own bot's key). */
  private errors = new Map<string, string>()

  constructor(host: TelegramHost) {
    this.host = host
    this.f = host.fetch ?? fetch
  }

  private note(key: string, text: string, error = false) {
    const e = this.entry(key)
    this.host.log(`telegram ${e ? `${e.username}${e.key.startsWith(SHARED_PREFIX) ? ` (${e.userName ?? 'linked account'})` : ''}` : key}: ${text}`)
    const list = this.activity.get(key) ?? []
    list.unshift({ at: new Date().toISOString(), text, ...(error ? { error: true } : {}) })
    this.activity.set(key, list.slice(0, 30))
  }

  private entries(): Record<string, TelegramEntry> {
    return this.host.load().telegramBots ?? {}
  }

  private entry(key: string): TelegramEntry | undefined {
    return this.entries()[key]
  }

  private tokenOf(e: TelegramEntry): string {
    const t = e.key.startsWith(SHARED_PREFIX) ? this.host.sharedToken?.() : e.token
    if (!t) throw new Error("Languid's Telegram bot isn't set up on this service")
    return t
  }

  // ---- the Bot API ---------------------------------------------------------

  /** Call a Bot API method. Never logs or throws the URL: it holds the token. */
  async api(token: string, method: string, body?: Record<string, unknown> | FormData): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      let res: Response
      try {
        res = await this.f(`https://api.telegram.org/bot${token}/${method}`, {
          method: 'POST',
          ...(body instanceof FormData ? { body } : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
          signal: AbortSignal.timeout(30_000),
        })
      } catch {
        throw new TelegramError(0, "couldn't reach Telegram")
      }
      const j: any = await res.json().catch(() => ({}))
      if (j?.ok) return j.result
      const retry = Number(j?.parameters?.retry_after)
      if (res.status === 429 && retry > 0 && retry <= 10 && attempt < 2) {
        await new Promise((r) => setTimeout(r, retry * 1000))
        continue
      }
      throw new TelegramError(res.status, String(j?.description ?? `HTTP ${res.status}`))
    }
  }

  /** The secret Telegram sends back on every webhook call, so nobody else can post updates. */
  private secretOf(bot: string): string | undefined {
    if (bot === SHARED) {
      const t = this.host.sharedToken?.()
      return t ? crypto.createHmac('sha256', t).update('languid-telegram-webhook').digest('hex') : undefined
    }
    return this.entry(bot)?.secret
  }

  private hookUrl(bot: string) {
    return `${this.host.origin()}/telegram/hook/${bot}`
  }

  private async setWebhook(bot: string, token: string) {
    const origin = this.host.origin()
    if (!origin.startsWith('https://')) {
      this.errors.set(bot, 'this service has no public https address for Telegram to call')
      return
    }
    try {
      await this.api(token, 'setWebhook', { url: this.hookUrl(bot), secret_token: this.secretOf(bot), allowed_updates: ['message', 'callback_query'], max_connections: 10 })
      this.errors.delete(bot)
    } catch (err: any) {
      this.errors.set(bot, err?.message ?? String(err))
      this.host.log(`telegram ${bot}: couldn't set the webhook: ${err?.message ?? err}`)
    }
  }

  /**
   * What BotFather would otherwise have to be told by hand: groups allowed, privacy mode on (in a group
   * the bot sees only what's addressed to it), and topics in private chats, listed in a sidebar, so each
   * Languid thread can be its own topic in the DM. Older Bot APIs refuse it; that's fine.
   */
  private async configure(bot: string, token: string, topics = true) {
    await this.api(token, 'setMyCommands', { commands: COMMANDS }).catch(() => {})
    await this.api(token, 'setMySettings', { can_join_groups: true, can_read_all_group_messages: false, ...topicSettings(topics) }).catch((err) =>
      this.host.log(`telegram ${bot}: couldn't apply the bot settings: ${err?.message ?? err}`),
    )
  }

  /** Point every bot's webhook here, and learn Languid's own bot's name. Webhooks persist on Telegram's side, so this is cheap. */
  async startAll() {
    const sharedToken = this.host.sharedToken?.()
    if (sharedToken) {
      try {
        const me = await this.api(sharedToken, 'getMe')
        this.shared = { id: me.id, username: me.username, name: me.first_name ?? me.username }
        await this.setWebhook(SHARED, sharedToken)
        await this.configure(SHARED, sharedToken)
      } catch (err: any) {
        this.errors.set(SHARED, err?.message ?? String(err))
        this.host.log(`telegram: Languid's bot didn't start: ${err?.message ?? err}`)
      }
    }
    // A DM that send_message routed into a group's thread (before each chat kept its own thread) gets its own again.
    const dmInGroupThread = (b: TelegramEntry) => {
      const dm = b.user ? String(b.user) : ''
      const t = b.routes?.[dm]
      return !!t && Object.entries(b.routes!).some(([p, x]) => p !== dm && x === t && parsePlace(p).chat < 0)
    }
    if (Object.values(this.entries()).some(dmInGroupThread)) this.host.update((s) => {
      for (const b of Object.values(s.telegramBots ?? {})) if (dmInGroupThread(b)) delete b.routes![String(b.user)]
    })
    for (const e of Object.values(this.entries())) {
      if (!e.token) continue
      await this.setWebhook(e.key, e.token)
      await this.configure(e.key, e.token, e.topics !== false)
    }
  }

  /** Languid's own bot, if this service has one. */
  sharedBot(): { username: string; name: string } | undefined {
    return this.shared ? { username: this.shared.username, name: this.shared.name } : undefined
  }

  // ---- managing ----------------------------------------------------------

  list(owner: string): TelegramRow[] {
    return Object.values(this.entries())
      .filter((e) => e.owner === owner)
      .map((e) => {
        const shared = e.key.startsWith(SHARED_PREFIX)
        const error = this.errors.get(shared ? SHARED : e.key)
        const last = this.activity.get(e.key)?.[0]
        return {
          key: e.key,
          shared,
          username: e.username,
          name: e.name,
          agent: e.agent,
          linked: !!e.user,
          ...(e.userName ? { userName: e.userName } : {}),
          routes: Object.keys(e.routes ?? {}).length,
          ...(error ? { error } : {}),
          ...(last ? { lastActivityAt: last.at } : {}),
          addedAt: e.addedAt,
          topics: e.topics !== false,
          groupsAnyone: !shared && !!e.groupsAnyone,
          approvals: e.approvals !== false,
        }
      })
      .sort((a, b) => Number(b.shared) - Number(a.shared) || a.username.localeCompare(b.username))
  }

  /** A t.me link that links the Telegram account that opens it: to `agent` on Languid's bot, or to the owner's own bot `key`. */
  linkUrl(owner: string, agent: string, key?: string): string {
    let username: string
    let bot: string
    if (key) {
      const e = this.entry(key)
      if (!e || e.owner !== owner || !e.token) throw new UserError('There is no such bot.')
      username = e.username
      bot = key
      agent = e.agent
    } else {
      if (!this.shared) throw new UserError("Languid's Telegram bot isn't available right now. Add your own bot below instead.")
      username = this.shared.username
      bot = SHARED
    }
    const now = Date.now()
    const code = crypto.randomBytes(12).toString('base64url')
    // Kept in state, by hash, so a deploy between this and pressing Start doesn't lose it.
    this.host.update((s) => {
      const codes = Object.fromEntries(Object.entries(s.telegramCodes ?? {}).filter(([, v]) => v.expires > now))
      codes[codeHash(code)] = { owner, agent, bot, expires: now + CODE_TTL }
      s.telegramCodes = codes
    })
    return `https://t.me/${username}?start=${code}`
  }

  /** Check a pasted BotFather token with Telegram, and set the bot up for `agent`. Pasting a new token for a bot replaces its old one. */
  async add(owner: string, token: string, agent: string): Promise<TelegramEntry> {
    token = token.trim()
    if (!/^\d{5,15}:[\w-]{30,60}$/.test(token)) throw new UserError("That doesn't look like a bot token. BotFather sends one when you make a bot, like 123456789:AA…")
    let me: any
    try {
      me = await this.api(token, 'getMe')
    } catch (err) {
      if (err instanceof TelegramError && (err.status === 401 || err.status === 404)) throw new UserError('Telegram didn\'t accept that token. Send /token to BotFather for a fresh one.')
      throw err
    }
    if (this.shared && me.id === this.shared.id) throw new UserError("That's Languid's own bot.")
    const key = String(me.id)
    const taken = this.entry(key)
    if (taken && taken.owner !== owner) throw new UserError(`@${me.username} is already connected to someone else's Languid account.`)
    const entry: TelegramEntry = {
      key,
      token,
      secret: taken?.secret ?? crypto.randomBytes(24).toString('hex'),
      owner,
      agent,
      username: me.username,
      name: me.first_name ?? me.username,
      botId: me.id,
      ...(taken?.user ? { user: taken.user, userName: taken.userName } : {}),
      addedAt: taken?.addedAt ?? new Date().toISOString(),
      routes: taken?.agent === agent ? (taken.routes ?? {}) : {},
      chats: taken?.agent === agent ? (taken.chats ?? {}) : {},
      ...(taken?.topics === false ? { topics: false } : {}),
    }
    this.host.update((s) => {
      s.telegramBots = { ...(s.telegramBots ?? {}), [key]: entry }
    })
    await this.setWebhook(key, token)
    await this.configure(key, token, entry.topics !== false)
    this.note(key, `You added ${entry.name || entry.username} for ${this.agentLabel(entry)}.`)
    return entry
  }

  /** Point a bot or link at another agent. Its chats start new threads, since the old ones belong to the old agent. */
  setAgent(owner: string, key: string, agent: string): boolean {
    const e = this.entry(key)
    if (!e || e.owner !== owner) throw new UserError('There is no such bot.')
    if (e.agent === agent) return false
    this.host.update((s) => {
      const b = s.telegramBots?.[key]
      if (b) Object.assign(b, { agent, routes: {}, chats: {} })
    })
    return true
  }

  /**
   * Threads as topics, on or off. An own bot's DMs get or lose topics and their sidebar on Telegram;
   * Languid's bot keeps them for everyone, so a link that turns them off just keeps its DM one thread.
   */
  async setTopics(owner: string, key: string, on: boolean): Promise<boolean> {
    const e = this.entry(key)
    if (!e || e.owner !== owner) throw new UserError('There is no such bot.')
    if ((e.topics !== false) === on) return false
    if (e.token) {
      try {
        await this.api(e.token, 'setMySettings', topicSettings(on))
      } catch (err: any) {
        this.host.log(`telegram ${key}: couldn't change topics: ${err?.message ?? err}`)
        throw new UserError(`Telegram didn't accept the change for @${e.username}. Try again in a minute.`)
      }
    }
    this.host.update((s) => {
      const b = s.telegramBots?.[key]
      if (!b) return
      if (on) delete b.topics
      else b.topics = false
    })
    this.note(key, on ? 'You turned on threads as topics.' : 'You turned off threads as topics.')
    return true
  }

  /** Who an own bot answers in a group: anyone, or only the linked account. */
  setGroupsAnyone(owner: string, key: string, on: boolean): boolean {
    const e = this.entry(key)
    if (!e || e.owner !== owner || key.startsWith(SHARED_PREFIX)) throw new UserError('There is no such bot.')
    if (!!e.groupsAnyone === on) return false
    this.host.update((s) => {
      const b = s.telegramBots?.[key]
      if (!b) return
      if (on) b.groupsAnyone = true
      else delete b.groupsAnyone
    })
    this.note(key, on ? 'In groups, the bot now answers anyone.' : 'In groups, the bot now answers only you.')
    return true
  }

  /** Approval questions on Telegram, on or off. Off, they wait in the owner's Inbox. */
  setApprovals(owner: string, key: string, on: boolean): boolean {
    const e = this.entry(key)
    if (!e || e.owner !== owner) throw new UserError('There is no such bot.')
    if ((e.approvals !== false) === on) return false
    this.host.update((s) => {
      const b = s.telegramBots?.[key]
      if (!b) return
      if (on) delete b.approvals
      else b.approvals = false
    })
    this.note(key, on ? 'You turned on approvals in Telegram.' : 'You turned off approvals in Telegram.')
    return true
  }

  remove(owner: string, key: string): TelegramEntry | undefined {
    const e = this.entry(key)
    if (!e || e.owner !== owner) return undefined
    if (e.token) void this.api(e.token, 'deleteWebhook').catch(() => {})
    this.host.update((s) => {
      if (s.telegramBots) delete s.telegramBots[key]
    })
    this.errors.delete(key)
    this.activity.delete(key)
    return e
  }

  /** Drop the bots and links of an agent that's gone. */
  forgetAgent(agent: string) {
    for (const e of Object.values(this.entries())) if (e.agent === agent) this.remove(e.owner, e.key)
  }

  detail(owner: string, key: string): { bot: TelegramRow; places: PlaceRow[]; activity: Activity[] } | undefined {
    const e = this.entry(key)
    if (!e || e.owner !== owner) return undefined
    const bot = this.list(owner).find((b) => b.key === key)!
    const places = Object.entries(e.routes ?? {}).map(([place, thread]) => ({ place, thread, name: e.chats?.[place] ?? (parsePlace(place).chat > 0 ? 'Direct messages' : place) }))
    return { bot, places, activity: this.activity.get(key) ?? [] }
  }

  // ---- send_message and notifications ---------------------------------------

  /** Whether `agent` has a linked Telegram bot, and whether `thread` is where one of its chats talks. */
  reach(agent: string, thread: string): { bot: boolean; thread: boolean } {
    const mine = Object.values(this.entries()).filter((e) => e.agent === agent && e.user)
    return { bot: mine.length > 0, thread: !!thread && mine.some((e) => Object.values(e.routes ?? {}).includes(thread)) }
  }

  /** Whether `to` names a Telegram place: "telegram" (a DM to the owner) or "telegram:<place>". */
  static names(to: string): boolean {
    return /^telegram(:|$)/i.test(to.trim())
  }

  /**
   * send_message from one of the agent's threads. Without `to`, it goes where that thread talks on
   * Telegram. With `to`: "telegram" is a DM to the owner, "telegram:<place>" a chat it already talks
   * in; replies there then come back to this thread, unless that chat already talks to another or this
   * thread already talks in a chat of its own: each chat or topic is one thread, and a thread one chat.
   */
  async deliver(agent: string, thread: string, text: string, to?: string, attachments: MessageAttachment[] = []): Promise<string> {
    const mine = Object.values(this.entries()).filter((e) => e.agent === agent && e.user)
    if (!to) {
      for (const e of mine) {
        // Places that share a thread (from before each chat kept its own): answer where the latest
        // message came from. Object key order would put a DM first.
        const places = Object.entries(e.routes ?? {}).filter(([, t]) => t === thread).map(([p]) => p)
        const last = this.lastIn.get(`${e.key}|${thread}`)
        const place = last && places.includes(last) ? last : places[0]
        if (!place) continue
        await this.post(e, parsePlace(place), text, undefined, undefined, attachments)
        this.note(e.key, `${this.agentLabel(e)} sent a message in ${e.chats?.[place] ?? 'a chat'}.`)
        return sentOnTelegram(e.chats?.[place], parsePlace(place).chat > 0)
      }
      return 'sent'
    }
    if (!mine.length) throw new Error('you have no Telegram bot to send with')
    const want = to.trim().replace(/^telegram:?/i, '')
    for (const e of mine) {
      let key = !want || /^dm$/i.test(want) ? String(e.user) : want
      if (key !== String(e.user) && !e.routes?.[key] && !e.chats?.[key]) continue
      // A conversation in a group is answered there, not in the owner's DMs.
      const own = Object.entries(e.routes ?? {}).find(([p, t]) => t === thread && parsePlace(p).chat < 0)?.[0]
      if (own && key === String(e.user)) key = own
      await this.post(e, parsePlace(key), text, undefined, undefined, attachments)
      if (!e.routes?.[key] && !Object.values(e.routes ?? {}).includes(thread)) {
        this.host.update((s) => {
          const x = s.telegramBots?.[e.key]
          if (x) {
            x.routes = { ...(x.routes ?? {}), [key]: thread }
            if (key === String(e.user)) x.chats = { ...(x.chats ?? {}), [key]: 'Direct messages' }
          }
        })
      }
      this.note(e.key, `${this.agentLabel(e)} sent a message in ${key === String(e.user) ? 'your direct messages' : (e.chats?.[key] ?? 'a chat')}.`)
      return key === String(e.user) ? sentOnTelegram(undefined, true) : sentOnTelegram(e.chats?.[key] ?? key, false)
    }
    throw new Error(`no Telegram chat "${to}" that your bot talks in; see discord_channels`)
  }

  async destinations(agent: string): Promise<string> {
    const mine = Object.values(this.entries()).filter((e) => e.agent === agent && e.user)
    if (!mine.length) return 'You have no Telegram bot.'
    const lines: string[] = []
    for (const e of mine) {
      lines.push(`Telegram bot @${e.username}:`, '- telegram: direct messages with your owner')
      for (const [place, t] of Object.entries(e.routes ?? {})) if (place !== String(e.user)) lines.push(`- telegram:${place}: ${e.chats?.[place] ?? 'a chat'}${t ? ', has a thread of yours' : ''}`)
    }
    return lines.join('\n')
  }

  /** Whether a notification for `agent` (owned by `owner`) can reach its owner on Telegram. */
  canNotify(owner: string, agent: string): boolean {
    return !!this.notifyEntry(owner, agent)
  }

  /** The agent's own linked bot, else the owner's link to Languid's bot (whichever agent it talks to). */
  private notifyEntry(owner: string, agent: string): TelegramEntry | undefined {
    const all = Object.values(this.entries()).filter((e) => e.owner === owner && e.user)
    return all.find((e) => e.agent === agent) ?? all.find((e) => e.key.startsWith(SHARED_PREFIX) && (!!this.shared || !!this.host.sharedToken?.()))
  }

  /** A DM to the owner, leaving which thread replies reach as it was (notifications). */
  async dmOwner(owner: string, agent: string, from: string, title: string, text: string): Promise<string> {
    const e = this.notifyEntry(owner, agent)
    if (!e) throw new Error('no linked Telegram account')
    const head = e.agent === agent ? title : `${from}: ${title}`
    await this.post(e, { chat: e.user! }, `**${head}**\n${text}`)
    this.note(e.key, `${this.agentLabel(e)} sent you a notification.`)
    return 'sent'
  }

  // ---- the webhook ---------------------------------------------------------

  /** An update from Telegram for `bot` ('languid' or an own bot's key). False if the secret is wrong. Handles it in the background. */
  hook(bot: string, secret: string | undefined, body: string): boolean {
    const want = this.secretOf(bot)
    if (!want || !secret || want.length !== secret.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(secret))) return false
    let update: any
    try {
      update = JSON.parse(body)
    } catch {
      return true
    }
    const run = update?.callback_query ? this.onCallback(bot, update.callback_query) : update?.message ? this.onMessage(bot, update.message) : undefined
    void run?.catch((err) => this.host.log(`telegram ${bot}: an update failed: ${err?.stack ?? err}`))
    return true
  }

  private botToken(bot: string): string | undefined {
    return bot === SHARED ? this.host.sharedToken?.() : this.entry(bot)?.token
  }

  private botInfo(bot: string): { id: number; username: string } | undefined {
    if (bot === SHARED) return this.shared
    const e = this.entry(bot)
    return e ? { id: e.botId, username: e.username } : undefined
  }

  /** The entry a Telegram account talks to on `bot`, if it's linked. */
  private entryFor(bot: string, user: number): TelegramEntry | undefined {
    if (bot === SHARED) return this.entry(`${SHARED_PREFIX}${user}`)
    const e = this.entry(bot)
    return e && e.user === user ? e : undefined
  }

  /** What a bot says to a Telegram account it doesn't answer yet: who it is, and where its owner links it. */
  private hello(bot: string): string {
    if (bot === SHARED) return `This bot answers only linked Languid accounts. Link yours at ${this.host.origin()}/telegram.`
    return `This bot answers only a linked Telegram account. The bot's owner links one at ${this.host.origin()}${botPath(bot)}.`
  }

  /** A plain reply from a bot that may not be linked yet. */
  private async say(bot: string, chat: number, text: string) {
    const token = this.botToken(bot)
    if (!token) return this.host.log(`telegram ${bot}: no token to reply with`)
    await this.api(token, 'sendMessage', { chat_id: chat, text, link_preview_options: { is_disabled: true } }).catch((err) => this.host.log(`telegram ${bot}: couldn't reply: ${err?.message ?? err}`))
  }

  private async onMessage(bot: string, m: any) {
    const from = m.from
    const chat = m.chat
    if (!from || from.is_bot || !chat) return
    const info = this.botInfo(bot)
    if (!info) return
    const priv = chat.type === 'private'
    let text = String(m.text ?? m.caption ?? '')
    const command = /^\/(\w+)(?:@(\w+))?(?:\s+(.*))?$/s.exec(text.trim())
    // A command for another bot in a group.
    if (command?.[2] && command[2].toLowerCase() !== info.username.toLowerCase()) return
    if (priv && command?.[1] === 'start' && command[3]?.trim()) {
      return this.claim(bot, command[3].trim(), from, chat.id).catch(async (err) => {
        this.host.log(`telegram ${bot}: linking failed: ${err?.stack ?? err}`)
        await this.say(bot, chat.id, "Linking failed. Tap Link Telegram on Languid and try again.")
      })
    }

    // In a group, an own bot set to answer anyone takes others' messages too, as its linked account's.
    const own = this.entryFor(bot, from.id)
    const open = !own && !priv && bot !== SHARED ? this.entry(bot) : undefined
    const e = own ?? (open?.user && open.groupsAnyone ? open : undefined)
    if (!e) {
      if (priv) await this.say(bot, chat.id, this.hello(bot))
      return
    }
    // Someone other than the linked account: their name goes with the message, and only /help works.
    const sender = own ? undefined : [from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? `@${from.username}` : `Telegram user ${from.id}`)
    // With threads as topics off, a DM is one thread whichever topic it's written in.
    const topics = !priv || e.topics !== false
    const place: Place = { chat: chat.id, ...(topics && m.is_topic_message && m.message_thread_id ? { topic: m.message_thread_id } : {}) }
    const key = placeKey(place)

    // In a group, answer only what's addressed to the bot: a mention, a reply to it, or its command.
    if (!priv) {
      const mention = new RegExp(`@${info.username}\\b`, 'i')
      const addressed = mention.test(text) || m.reply_to_message?.from?.id === info.id || !!command
      if (!addressed) return
      // A bare mention ("@bot") is still a message: keep it rather than skip it as empty.
      text = text.replace(new RegExp(`@${info.username}\\b`, 'gi'), '').trim() || text.trim()
    }

    // A topic's name, from the service message that opened it (the first message in a topic replies to it).
    const topicName: string | undefined = m.forum_topic_created?.name ?? m.forum_topic_edited?.name ?? m.reply_to_message?.forum_topic_created?.name
    if (m.forum_topic_created || m.forum_topic_edited) {
      if (topicName && e.routes?.[key]) this.host.update((s) => {
        const b = s.telegramBots?.[e.key]
        if (b) b.chats = { ...(b.chats ?? {}), [key]: priv ? topicName : `${chat.title ?? 'Group'}: ${topicName}` }
      })
      return
    }

    if (command) {
      const name = command[1].toLowerCase()
      if (sender && name !== 'start' && name !== 'help') return
      if (name === 'start' || name === 'help') return this.post(e, place, HELP(this.agentLabel(e), e.key.startsWith(SHARED_PREFIX), topics))
      if (name === 'new') return this.newThread(e, place, priv && topics)
      if (name === 'stop') return this.stopHere(e, place)
      if (name === 'agent') return this.chooseAgent(e, place)
    }

    // Images go to the model as images (up to MAX_IMAGES, each up to MAX_IMAGE_BYTES); other files are named only.
    const images: { data: string; mimeType: string }[] = []
    const notes: string[] = []
    const token = this.tokenOf(e)
    const photo = Array.isArray(m.photo) ? [...m.photo].filter((p: any) => !p.file_size || p.file_size <= MAX_IMAGE_BYTES).sort((a: any, b: any) => (b.file_size ?? 0) - (a.file_size ?? 0))[0] : undefined
    const doc = m.document && IMAGE_TYPES.has(String(m.document.mime_type)) && (m.document.file_size ?? 0) <= MAX_IMAGE_BYTES ? m.document : undefined
    for (const [file, mimeType, label] of [
      ...(photo ? [[photo, 'image/jpeg', 'photo']] : []),
      ...(doc ? [[doc, String(doc.mime_type), doc.file_name ?? 'image']] : []),
    ] as [any, string, string][]) {
      if (images.length >= MAX_IMAGES) break
      const bytes = await this.download(token, file.file_id)
      if (bytes) {
        images.push({ data: bytes.toString('base64'), mimeType })
        notes.push(`[image: ${label}]`)
      } else notes.push(`[an image that couldn't be downloaded: ${label}]`)
    }
    if (m.document && !doc) notes.push(`[file: ${m.document.file_name ?? 'a file'}, not readable here]`)
    if (m.voice || m.audio) notes.push('[a voice message or audio, not readable here]')
    if (m.video || m.video_note) notes.push('[a video, not readable here]')
    const said = [text.trim(), ...notes].filter(Boolean).join('\n')
    const body = said && sender ? `${sender}${from.username && !sender.startsWith('@') ? ` (@${from.username})` : ''}: ${said}` : said
    if (!body) return this.note(e.key, `Skipped a message with no text${m.sticker ? ' (a sticker)' : ''}.`)

    const known = e.chats?.[key]
    const topic = place.topic ? (topicName ?? (known && known !== 'Direct messages' ? known.replace(/^[^:]*: /, '') : undefined) ?? 'Topic') : undefined
    const title = priv ? (topic ? `Telegram: ${topic}` : 'Telegram DM') : `Telegram ${chat.title ?? 'group'}${topic ? `: ${topic}` : ''}`
    const placeName = priv ? (topic ?? 'Direct messages') : `${chat.title ?? 'Group'}${topic ? `: ${topic}` : ''}`
    let sent
    try {
      const place = priv ? `Telegram DM with your owner${topic ? `, topic ${topic}` : ''}` : `Telegram group ${placeName}`
      sent = await this.host.send(e, { thread: e.routes?.[key], title, text: body, clientMessageId: `telegram:${e.botId}:${chat.id}:${m.message_id}`, place, ...(sender ? { guest: guestName(sender, from.username, 'Telegram') } : {}), ...(images.length ? { images } : {}) }, (thread) => {
        // Tool selection and default reply delivery need this route before the run starts.
        this.host.update((s) => {
          const b = s.telegramBots?.[e.key]
          if (!b) return
          b.routes = { ...(b.routes ?? {}), [key]: thread }
          b.chats = { ...(b.chats ?? {}), [key]: placeName }
        })
      })
    } catch (err: any) {
      this.note(e.key, `Couldn't pass your message to ${this.agentLabel(e)}: ${err?.message ?? err}`, true)
      await this.post(e, place, `⚠️ ${err?.message ?? err}`, m.message_id).catch(() => {})
      return
    }
    this.note(e.key, `${sender ?? 'You'} sent a message in ${placeName}.`)
    if (sent.thread) this.lastIn.set(`${e.key}|${sent.thread}`, key)
    if (sent.run) this.current.set(`${e.key}|${key}`, sent.run)
    if (sent.run && sent.accepted !== 'duplicate' && !this.following.has(sent.run)) void this.follow(e.key, sent.run, place, sent.since, { thread: sent.thread, title, about: body })
  }

  /** A file's bytes, if Telegram serves it and it fits. */
  private async download(token: string, fileId: string): Promise<Buffer | undefined> {
    try {
      const file = await this.api(token, 'getFile', { file_id: fileId })
      if (!file?.file_path || (file.file_size ?? 0) > MAX_IMAGE_BYTES) return undefined
      const res = await this.f(`https://api.telegram.org/file/bot${token}/${file.file_path}`, { signal: AbortSignal.timeout(30_000) })
      if (!res.ok) return undefined
      const bytes = Buffer.from(await res.arrayBuffer())
      return bytes.byteLength <= MAX_IMAGE_BYTES ? bytes : undefined
    } catch {
      return undefined
    }
  }

  private agentLabel(e: TelegramEntry): string {
    return this.host.agents(e.owner).find((a) => a.name === e.agent)?.label ?? e.agent
  }

  /** /start <code>: link the Telegram account that sent it. */
  private async claim(bot: string, code: string, from: any, chat: number) {
    if (bot === SHARED && !this.shared) return this.say(bot, chat, "Languid is starting up. Tap Start again in a minute.")
    const hash = codeHash(code)
    const c = this.host.load().telegramCodes?.[hash]
    if (c) this.host.update((s) => {
      if (s.telegramCodes) delete s.telegramCodes[hash]
    })
    if (!c || c.expires < Date.now() || c.bot !== bot) return this.say(bot, chat, `Link expired. Make a new one at ${this.host.origin()}${bot === SHARED ? '/telegram' : botPath(bot)}.`)
    const userName = [from.first_name, from.last_name].filter(Boolean).join(' ') || (from.username ? `@${from.username}` : String(from.id))
    let key: string
    if (bot === SHARED && this.shared) {
      key = `${SHARED_PREFIX}${from.id}`
      const old = this.entry(key)
      const same = old?.owner === c.owner && old.agent === c.agent
      const entry: TelegramEntry = {
        key,
        owner: c.owner,
        agent: c.agent,
        username: this.shared.username,
        name: this.shared.name,
        botId: this.shared.id,
        user: from.id,
        userName,
        addedAt: same ? old!.addedAt : new Date().toISOString(),
        routes: same ? (old!.routes ?? {}) : {},
        chats: same ? (old!.chats ?? {}) : {},
      }
      this.host.update((s) => {
        s.telegramBots = { ...(s.telegramBots ?? {}), [key]: entry }
      })
    } else {
      key = bot
      const e = this.entry(key)
      if (!e || e.owner !== c.owner) return this.say(bot, chat, `Link expired. Make a new one at ${this.host.origin()}${botPath(bot)}.`)
      const same = e.user === from.id
      this.host.update((s) => {
        const b = s.telegramBots?.[key]
        if (b) Object.assign(b, { user: from.id, userName, ...(same ? {} : { routes: {}, chats: {} }) })
      })
    }
    const e = this.entry(key)!
    this.note(key, `Linked to ${userName} on Telegram.`)
    await this.post(e, { chat }, `Linked to ${this.agentLabel(e)}. Send a message to start.\n\n${commandHelp(bot === SHARED)}`)
  }

  /** /new: in a DM, a new topic (its own thread, in the sidebar); elsewhere, the next message starts a new thread here. */
  private async newThread(e: TelegramEntry, place: Place, priv: boolean) {
    if (priv) {
      const topic = await this.api(this.tokenOf(e), 'createForumTopic', { chat_id: place.chat, name: 'New thread' }).catch(() => undefined)
      if (topic?.message_thread_id) {
        const at = { chat: place.chat, topic: topic.message_thread_id as number }
        this.host.update((s) => {
          const b = s.telegramBots?.[e.key]
          if (b) b.chats = { ...(b.chats ?? {}), [placeKey(at)]: 'New thread' }
        })
        return this.post(e, at, 'New thread started.')
      }
    }
    this.host.update((s) => {
      const b = s.telegramBots?.[e.key]
      if (b?.routes) delete b.routes[placeKey(place)]
    })
    return this.post(e, place, 'New thread started. Your next message begins it.')
  }

  /** /stop: stop the run this chat is waiting on, as the web chat's Stop does. */
  private async stopHere(e: TelegramEntry, place: Place) {
    const here = `${e.key}|${placeKey(place)}`
    const run = this.current.get(here)
    const stopped = run && this.host.stop ? await this.host.stop(run).catch(() => false) : false
    if (stopped) {
      this.current.delete(here)
      this.note(e.key, `You stopped ${this.agentLabel(e)}.`)
    }
    return this.post(e, place, stopped ? 'Stopped.' : 'Nothing is running here.')
  }

  /** /agent: buttons to switch which agent this link talks to (Languid's bot only; an own bot is one agent). */
  private async chooseAgent(e: TelegramEntry, place: Place) {
    if (!e.key.startsWith(SHARED_PREFIX)) return this.post(e, place, `@${e.username} talks to ${this.agentLabel(e)}. Pick another agent at ${this.host.origin()}${botPath(e.key)}.`)
    const agents = this.host.agents(e.owner).slice(0, 20)
    if (agents.length < 2) return this.post(e, place, `${this.agentLabel(e)} is your only agent.`)
    const rows = agents.map((a, i) => [{ text: `${a.name === e.agent ? '✓ ' : ''}${a.label}`.slice(0, 60), callback_data: `g:${i}:${crypto.createHash('sha256').update(a.name).digest('base64url').slice(0, 10)}` }])
    await this.api(this.tokenOf(e), 'sendMessage', { chat_id: place.chat, ...(place.topic ? { message_thread_id: place.topic } : {}), text: 'Pick an agent:', reply_markup: { inline_keyboard: rows } })
  }

  // ---- talking -----------------------------------------------------------

  private async post(e: TelegramEntry, place: Place, text: string, replyTo?: number, keyboard?: unknown, attachments: MessageAttachment[] = []): Promise<any> {
    const token = this.tokenOf(e)
    const where = { chat_id: place.chat, ...(place.topic ? { message_thread_id: place.topic } : {}) }
    let last: any
    const parts = splitText(text)
    for (const [i, part] of parts.entries()) {
      const base: Record<string, unknown> = {
        ...where,
        link_preview_options: { is_disabled: true },
        ...(i === 0 && replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
        ...(keyboard && i === parts.length - 1 && !attachments.length ? { reply_markup: keyboard } : {}),
      }
      // Markdown as Telegram HTML; if Telegram can't parse it, the plain text.
      last = await this.api(token, 'sendMessage', { ...base, text: markdownToHtml(part), parse_mode: 'HTML' }).catch((err) => {
        if (err instanceof TelegramError && err.status === 400 && /parse|entit/i.test(err.message)) return this.api(token, 'sendMessage', { ...base, text: part })
        throw err
      })
    }
    for (const a of attachments) {
      const form = new FormData()
      for (const [k, v] of Object.entries(where)) form.set(k, String(v))
      const photo = IMAGE_TYPES.has(a.mimeType) && a.mimeType !== 'image/gif'
      form.set(photo ? 'photo' : 'document', new Blob([a.bytes], { type: a.mimeType }), a.filename)
      last = await this.api(token, photo ? 'sendPhoto' : 'sendDocument', form)
    }
    return last
  }

  /** Post a run's approval questions as they come, with typing while it works; remind an agent that forgets to answer once. */
  private async follow(key: string, runId: string, place: Place, since: number, o: { thread: string; title: string; about: string; reminded?: boolean }) {
    this.following.add(runId)
    let seen = since
    let lastTyping = 0
    let replied = false
    const pending = new Set<string>()
    try {
      for (;;) {
        const e = this.entry(key)
        const r = this.host.run(runId)
        if (!e || !r) return
        for (const ev of r.events.slice(seen)) {
          seen++
          if (ev.type === 'tool_call' && ev.tool === 'send_message') pending.add(ev.id)
          else if (ev.type === 'tool_result' && ev.tool === 'send_message' && pending.has(ev.id)) {
            pending.delete(ev.id)
            if (!ev.isError) replied = true
          } else if (ev.type === 'tool_call' && ev.tool === 'dismiss') {
            replied = true
            this.note(key, `${this.agentLabel(e)} chose not to answer.`)
          } else if (ev.type === 'approval') {
            // Never in a group, where anyone can read it: in the linked account's DM, unless approvals on Telegram are off.
            // One question Telegram refuses (too long, rate limited) still waits in the Inbox; following goes on.
            if (e.approvals !== false && e.user) await this.ask(e, runId, place, ev).catch((err) => this.note(key, `Couldn't post an approval question on Telegram; it waits in your Inbox: ${err?.message ?? err}`, true))
          }
          else if (ev.type === 'decision') await this.decided(e, runId, ev.id, ev.approved, ev.reason)
        }
        if (r.status !== 'running') {
          if (!replied && r.status === 'done' && !r.stopped) {
            if (!o.reminded) {
              const reminder = await this.host
                .send(e, { thread: o.thread, title: o.title, text: reminderText(o.about), clientMessageId: `telegram:remind:${runId}` })
                .catch((err) => (this.note(key, `Couldn't remind ${this.agentLabel(e)} to answer: ${err?.message ?? err}`, true), undefined))
              if (reminder?.run && !this.following.has(reminder.run)) {
                this.note(key, `${this.agentLabel(e)} finished without answering and got one reminder.`)
                this.following.delete(runId)
                return void this.follow(key, reminder.run, place, reminder.since, { ...o, reminded: true })
              }
            } else this.note(key, `${this.agentLabel(e)} didn't answer, even after a reminder.`, true)
          }
          if (r.status === 'error' && !r.stopped) {
            this.note(key, `${this.agentLabel(e)} couldn't answer: ${r.error ?? 'unknown error'}`, true)
            await this.post(e, place, isTransientModelError(r.error) ? `⚠️ ${this.agentLabel(e)}'s model provider is busy, even after a few tries. Try again in a few minutes.` : `⚠️ ${this.agentLabel(e)} couldn't answer. Try again, or check ${this.host.origin()}${e.key.startsWith(SHARED_PREFIX) ? '/telegram' : botPath(e.key)}.`)
          }
          return
        }
        const waiting = [...this.buttons.values()].some((b) => b.run === runId)
        if (!waiting && Date.now() - lastTyping > 4500) {
          lastTyping = Date.now()
          void this.api(this.tokenOf(e), 'sendChatAction', { chat_id: place.chat, ...(place.topic ? { message_thread_id: place.topic } : {}), action: 'typing' }).catch(() => {})
        }
        await new Promise((res) => setTimeout(res, 700))
      }
    } catch (err: any) {
      this.note(key, `Couldn't post an answer on Telegram: ${err?.message ?? err}`, true)
    } finally {
      this.following.delete(runId)
      const here = `${key}|${placeKey(place)}`
      if (this.current.get(here) === runId) this.current.delete(here)
    }
  }

  private async ask(e: TelegramEntry, run: string, from: Place, ev: { id: string; tool: string; arguments: string; machine?: string; always?: { command?: string; service?: string; xrpc?: string; domain?: string } }) {
    const id = crypto.randomBytes(6).toString('base64url')
    const intention = callIntention(ev.arguments)
    const detail = callDetail(ev.tool, ev.arguments)
    const shown = detail.length > 1500 ? `${detail.slice(0, 1500)}\n…` : detail
    const place: Place = { chat: e.user! }
    const where = from.chat === e.user ? '' : `${escHtml(e.chats?.[placeKey(from)] ?? 'A group')}: `
    const html = `${where}Approval needed: <b>${escHtml(ev.tool)}</b>${ev.machine ? ` on ${escHtml(ev.machine)}` : ''}${intention ? `. ${escHtml(intention)}` : ''}\n<pre>${escHtml(shown)}</pre>`
    this.buttons.set(id, { key: e.key, run, callId: ev.id, place, html })
    const row = [
      { text: 'Allow', callback_data: `l:${id}:y` },
      // Saves a rule (see the agent's settings page), so it says exactly what it will allow.
      ...(ev.always && (ev.machine || ev.always.service || ev.always.xrpc || ev.always.domain) ? [{ text: alwaysLabel(ev.tool, ev.machine, ev.always.command, ev.always.xrpc ?? ev.always.service ?? ev.always.domain), callback_data: `l:${id}:a` }] : []),
      { text: 'Deny', callback_data: `l:${id}:n` },
    ]
    const m = await this.api(this.tokenOf(e), 'sendMessage', { chat_id: place.chat, ...(place.topic ? { message_thread_id: place.topic } : {}), text: html, parse_mode: 'HTML', reply_markup: { inline_keyboard: row.length > 2 ? [[row[0], row[2]], [row[1]]] : [row] } })
    const b = this.buttons.get(id)
    if (b) b.message = m?.message_id
  }

  /** A call was answered (here, on the web, or by the timeout): take its buttons away. */
  private async decided(e: TelegramEntry, run: string, callId: string, approved: boolean, reason?: string) {
    for (const [id, b] of this.buttons) {
      if (b.run !== run || b.callId !== callId) continue
      this.buttons.delete(id)
      if (b.message) await this.edit(e, b.place, b.message, `${b.html}\n${approved ? '✅ Allowed' : `❌ Denied${reason ? ` (${escHtml(reason)})` : ''}`}`)
    }
  }

  private edit(e: TelegramEntry, place: Place, message: number, html: string) {
    return this.api(this.tokenOf(e), 'editMessageText', { chat_id: place.chat, message_id: message, text: html.slice(0, MAX_TEXT), parse_mode: 'HTML' }).catch(() => {})
  }

  private async onCallback(bot: string, q: any) {
    const token = this.botToken(bot)
    if (!token) return
    const reply = (text?: string) => this.api(token, 'answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text } : {}) }).catch(() => {})
    const e = this.entryFor(bot, q.from?.id)
    const data = String(q.data ?? '')
    const agentPick = /^g:(\d+):([\w-]+)$/.exec(data)
    if (agentPick) {
      if (!e || !e.key.startsWith(SHARED_PREFIX)) return reply('Only the linked account can switch agents.')
      const a = this.host.agents(e.owner)[Number(agentPick[1])]
      if (!a || crypto.createHash('sha256').update(a.name).digest('base64url').slice(0, 10) !== agentPick[2]) return reply('That list is out of date. Send /agent again.')
      const changed = this.setAgent(e.owner, e.key, a.name)
      await reply()
      if (q.message) await this.api(token, 'editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id, text: changed ? `Switched to ${a.label}. The next message starts a new thread.` : `Already talking to ${a.label}.` }).catch(() => {})
      return
    }
    const m = /^l:([\w-]+):([yna])$/.exec(data)
    if (!m) return reply()
    const b = this.buttons.get(m[1])
    // Only the account the button's bot answers, on the same bot that asked.
    if (!e || (b && b.key !== e.key)) return reply('Only the linked account can answer this.')
    const approved = m[2] !== 'n'
    const always = m[2] === 'a'
    let waiting = false
    if (b) {
      try {
        waiting = await this.host.answer(b.run, b.callId, approved, always)
      } catch (err: any) {
        return reply(`Couldn't answer: ${err?.message ?? err}`.slice(0, 200))
      }
    }
    if (!b || !waiting) {
      if (b) this.buttons.delete(m[1])
      await reply('This was already answered.')
      if (q.message) await this.api(token, 'editMessageReplyMarkup', { chat_id: q.message.chat.id, message_id: q.message.message_id }).catch(() => {})
      return
    }
    this.buttons.delete(m[1])
    await reply()
    if (b.message) await this.edit(e, b.place, b.message, `${b.html}\n${always ? "✅ Always allowed. Change this in the agent's settings on Languid." : approved ? '✅ Allowed' : '❌ Denied'}`)
  }
}

const COMMANDS = [
  { command: 'new', description: 'Start a new thread' },
  { command: 'stop', description: 'Stop the current run' },
  { command: 'agent', description: 'Switch which agent you talk to' },
  { command: 'help', description: 'Show the commands' },
]

/** How a link code is kept: only its hash, so state never holds a code someone could use. */
const codeHash = (code: string) => crypto.createHash('sha256').update(code).digest('base64url')

/** An own bot's page on Languid. */
const botPath = (key: string) => `/telegram/${key}`

const commandHelp = (shared: boolean) => `/new starts a new thread. /stop stops the current run.${shared ? ' /agent switches agents.' : ''}`

const HELP = (agent: string, shared: boolean, topics = true) =>
  `Talking to ${agent}. ${topics ? 'Each topic here is a separate thread' : 'This chat is one thread'}, also on Languid. Text and images work. Add this bot to a group to talk there too.\n\n${commandHelp(shared)}`

/** Topics in private chats, and their sidebar, on or off (setMySettings). */
const topicSettings = (on: boolean) => ({ has_topics_enabled: on, allows_users_to_create_topics: on, has_topic_sidebar: on })

/** The one reminder an agent gets when it ends a turn without answering a message addressed to it. */
export function reminderText(about: string): string {
  const first = about.replace(/\s+/g, ' ').trim()
  return `[Telegram: you ended your turn without answering this message: "${first.length > 120 ? `${first.slice(0, 119)}…` : first}". Your plain text isn't shown on Telegram. Answer with send_message, or call dismiss if no answer is needed.]`
}

export const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Markdown's common marks as Telegram HTML: code blocks, inline code, bold, italics, links. Everything else stays text. */
export function markdownToHtml(md: string): string {
  const out: string[] = []
  const fence = /```[\w+-]*\n?([\s\S]*?)```/g
  let at = 0
  for (let m; (m = fence.exec(md)); ) {
    out.push(inline(md.slice(at, m.index)), `<pre>${escHtml(m[1].replace(/\n$/, ''))}</pre>`)
    at = m.index + m[0].length
  }
  out.push(inline(md.slice(at)))
  return out.join('')
}

function inline(s: string): string {
  const codes: string[] = []
  let t = s.replace(/`([^`\n]+)`/g, (_, c) => `\u0000${codes.push(`<code>${escHtml(c)}</code>`) - 1}\u0000`)
  t = escHtml(t)
  t = t.replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>')
  t = t.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
  t = t.replace(/(^|[^\w*])\*([^*\n]+)\*(?=[^\w*]|$)/g, '$1<i>$2</i>')
  t = t.replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1<i>$2</i>')
  t = t.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => `<a href="${url.replace(/"/g, '&quot;')}">${label}</a>`)
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)])
}

/** Text in pieces Telegram takes (code fences kept balanced), with room left for HTML marks. */
export const splitText = (text: string, max = 3800): string[] => splitMessage(text.trim(), max).filter((p) => p.trim())

/** send_message's result, which the web thread also reads to say where a message went (sentPlace in web.ts). */
function sentOnTelegram(chat: string | undefined, dm: boolean): string {
  if (chat && chat !== 'Direct messages') return `Sent on Telegram in ${chat}.`
  return dm ? 'Sent on Telegram in your direct messages.' : 'Sent on Telegram.'
}
