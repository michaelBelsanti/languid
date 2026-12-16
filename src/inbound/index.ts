// The one inbound path for chat apps (Discord, Telegram, Colibri: docs/context/inbound.md).
// Each app turns what it hears into an InboundMessage and gives an Outlet to answer in; receive()
// takes it from there:
//
//   dedupe on the message id, before anything happens
//   -> access: the bot's policy (DM owner/pairing/anyone/off; place off/mentions/anytime; guests)
//   -> loop guard: bots ignored unless allowed, and at most MAX_BOT_HOPS bot turns in a row per place
//   -> guest limits: per sender and per agent, apart from the owner's own rate limit; none after
//      the owner runs out of credit, until the owner writes
//   -> the app's own side effects (prepare: a Discord thread for a mention)
//   -> render: one escaped <channel_message> for the message and the history shown with it
//   -> route: one key per place (a guest's DM never shares the owner's thread)
//   -> start or join the run, with the guest named on the message record
//   -> follow: approvals to the owner, typing, one reminder, errors
//
// Replies go out through the outbox (src/inbound/outbox.ts).

import { decide } from './access.ts'
import { buttonsFor, callToken, offersAlways, type WaitingCall } from './buttons.ts'
import { follow } from './follow.ts'
import { GuestLimits, isCreditError, LoopGuard, Lru, Seen, type GuestKey } from './guard.ts'
import { channelMessage, relationWord, renderTurn, senderWords } from './render.ts'
import { Bursts } from './debounce.ts'
import { placeKey, routeKey, type RouteStore } from './route.ts'
import { sendText } from './outbox.ts'
import type { App, ApprovalEvent, Asked, InboundMessage, Outlet, Place, Policy, Relation, RunView, Started, StartInput } from './types.ts'

export type { InboundMessage, Outlet, Place, Policy } from './types.ts'

/** What the inbound path needs from the service. */
export interface InboundHost<E> {
  /** Resolve or make the thread, call beforeRun with it, then start or join its run. */
  send(entry: E, input: StartInput, beforeRun?: (thread: string) => void): Promise<Started>
  run(id: string): RunView | undefined
  /** Answer a waiting call; `always` also saves the rule its question offered. False if it isn't waiting. */
  answer(run: string, callId: string, approved: boolean, always?: boolean): Promise<boolean>
  /** The waiting call a button's token names, among the agent's running runs (after a deploy too). */
  waiting?(agent: string, token: string): WaitingCall | undefined
  /** A message that should have started a run couldn't: for the ops log (never the owner's Inbox). */
  failed?(f: { app: App; agent: string; error: string }): void
  /** Whether the agent's owner turned Limit guests on (off by default): guests' turn and spend caps apply. */
  limitGuests?(agent: string): boolean | Promise<boolean>
  log(line: string): void
}

/** What an app gives receive() for one message. */
export interface ReceiveContext<E> {
  entry: E
  policy: Policy
  routes: RouteStore
  outlet: Outlet
  /** The Languid thread's title, when a new one is made. */
  title: string
  /** Where it was written, in words, for the message's envelope. */
  placeWords: string
  /** Who the agent's conversation here is with and what came before, already rendered (render.ts). */
  context?: string
  /** The whole message as the agent reads it, in place of the shared wrapper (Colibri's <colibri> block); notes still follow. */
  render?(m: InboundMessage): string
  /** Wait for quiet (src/inbound/debounce.ts): how long the place must be quiet before a run starts; 0 or absent doesn't wait. */
  quietMs?: number
  /** The context already shows the place's latest messages (Discord): a burst's earlier messages aren't repeated. */
  historyShown?: boolean
  /** Added when the message was only overheard. */
  overheardNote?: string
  /** Added after every message: how to answer, where that isn't obvious (Colibri). */
  instructions?: string
  /** The agent answers only if it's worth it, and failures aren't posted in the place (Colibri): no typing, no reminder, no notice. */
  silent?: boolean
  /** The app's side effects once a message is taken; may move it (a Discord thread opened for a mention). */
  prepare?(a: { overheard: boolean }): Promise<{ place?: Place; title?: string; placeWords?: string; replyTo?: string; fresh?: boolean } | undefined>
  /** The reminder turn's text. */
  reminder(about: string): string
  /** The notice posted when the run fails. */
  errorText(error: string | undefined): string
  /** The app's tag in button data ("l" on Telegram, "languid" on Discord). */
  buttonPrefix: string
  /** The app's id of the message a notice replies to. */
  replyTo?: string
  /** The conversation's name for an approval question asked from it. */
  questionFrom?: string
  note(text: string, error?: boolean): void
  started?(sent: Started, place: Place): void
  answering?(): void
  ended?(r: RunView, lastText: string, place: Place): Promise<void>
  typingMs?: number
  /** Stop following (the bot is gone). */
  gone?(): boolean
}

export type Received = { taken: false; why: string } | { taken: true; sent: Started; overheard: boolean; place: Place }

const APP_NAMES: Record<App, string> = { discord: 'Discord', telegram: 'Telegram', colibri: 'Colibri', bluesky: 'Bluesky', delve: 'Delvetown', tangled: 'Tangled' }

/** Who a guest is, for their turn's record: "Wolf (@wolf) on Discord". */
export const guestWords = (m: InboundMessage) => `${senderWords(m)} on ${APP_NAMES[m.app]}`.slice(0, 200)

export class Inbound<E> {
  private readonly host: InboundHost<E>
  private readonly seen = new Seen()
  private readonly loops = new LoopGuard()
  readonly limits: GuestLimits
  /** Runs being followed, so a message that joins a run doesn't get a second follower. */
  private readonly following = new Set<string>()
  /** `<agent>|<thread>` -> who wrote the turn that last started or joined its run. */
  private readonly startedBy = new Lru<string, Relation>(5000, 7 * 24 * 3600_000)
  /** Questions posted, by `<agent>|<call id>`, to edit once answered. */
  private readonly asked = new Lru<string, Asked>(2000, 24 * 3600_000)
  /** Calls by button token, for hosts that can't look them up (tests, older hosts). */
  private readonly tokens = new Lru<string, WaitingCall>(2000, 24 * 3600_000)
  /** Messages waiting for their place to be quiet. */
  private readonly bursts = new Bursts<{ m: InboundMessage; overheard: boolean }>()
  /** Questions open now: button token -> run. */
  private readonly open = new Map<string, string>()

  constructor(host: InboundHost<E>, o: { limits?: GuestLimits } = {}) {
    this.host = host
    this.limits = o.limits ?? new GuestLimits()
  }

  /** The pipeline. See the top of this file. */
  async receive(m: InboundMessage, ctx: ReceiveContext<E>): Promise<Received> {
    const dedupe = `${m.app}:${m.bot}:${m.id}`
    if (!this.seen.first(dedupe)) return { taken: false, why: 'already taken' }
    // A person writing anywhere in the place resets the bots' count there, taken or not.
    if (!m.sender.isBot) this.loops.allow(placeKey(m), false)
    const d = decide(m, ctx.policy)
    if (!d.take) return { taken: false, why: d.why }
    if (m.sender.isBot && !this.loops.allow(placeKey(m), true)) return { taken: false, why: 'bots have taken too many turns in a row here' }
    // Anyone but the owner and the agent's members (a guest or a paired sender) is named on the record, never taken for the owner.
    const guest = (m.sender.relation !== 'owner' && m.sender.relation !== 'member') || m.sender.isBot
    const sender = { agent: m.agent, app: m.app, sender: m.sender.id, place: m.place.id }
    if (guest) {
      if (this.limits.paused(m.agent)) return { taken: false, why: "guest limit: the agent's owner is out of credit" }
      const why = (await this.host.limitGuests?.(m.agent)) ? this.limits.check(sender) : undefined
      if (why) return { taken: false, why: `guest limit: ${why}` }
    } else if (m.sender.relation === 'owner') this.limits.ownerWrote(m.agent)

    // Wait for quiet: one run for a burst, started by its latest addressed message (else its latest), the rest shown with it.
    let overheard = d.overheard
    let before: InboundMessage[] = []
    let after: InboundMessage[] = []
    if ((ctx.quietMs ?? 0) > 0) {
      const burst = await this.bursts.add(placeKey(m), { m, overheard: d.overheard }, ctx.quietMs!)
      const lead = [...burst].reverse().find((b) => !b.overheard) ?? burst[burst.length - 1]
      if (lead.m !== m) return { taken: false, why: 'started with a later message in the same burst' }
      overheard = lead.overheard
      const i = burst.indexOf(lead)
      before = ctx.historyShown ? [] : burst.slice(0, i).map((b) => b.m)
      after = burst.slice(i + 1).map((b) => b.m)
    }
    const prep = (await ctx.prepare?.({ overheard })) ?? {}
    const place = prep.place ?? m.place
    const key = routeKey({ place, sender: m.sender })
    const route = prep.fresh ? undefined : ctx.routes.get(key)
    const notes = [overheard ? ctx.overheardNote : undefined, ctx.instructions].filter(Boolean).join('\n\n')
    const note = notes ? `<instructions>\n${notes}\n</instructions>` : ''
    const wrap = (xs: InboundMessage[]) => xs.map((x) => channelMessage(x.app, { from: senderWords(x), relation: relationWord(x), at: x.at, text: x.text })).join('\n')
    const turn = ctx.render ? ctx.render(m) : renderTurn(m, ctx.context ? { context: ctx.context } : {})
    const text = [before.length ? `Written here just before it:\n${wrap(before)}` : '', turn, after.length ? `Written here just after it:\n${wrap(after)}` : '', note].filter(Boolean).join('\n\n')
    const title = prep.title ?? ctx.title
    let sent: Started
    try {
      sent = await this.host.send(
        ctx.entry,
        { thread: route, title, text, clientMessageId: m.id, place: prep.placeWords ?? ctx.placeWords, ...(guest ? { guest: guestWords(m) } : {}), ...(m.images?.length ? { images: m.images } : {}) },
        (thread) => ctx.routes.set(key, thread, { overheard: overheard }),
      )
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err)
      if (guest && isCreditError(err)) this.limits.outOfCredit(m.agent)
      // Nothing started: the same message, delivered again (a catch-up, a retry), may try again.
      this.seen.forget(dedupe)
      ctx.note(`couldn't pass a message to the agent: ${why}`, true)
      // Out of credit and rate limits are the owner's, not the service's: everything else is ops'.
      if (!isCreditError(err) && !/^rate limited/.test(why)) this.host.failed?.({ app: m.app, agent: m.agent, error: why })
      if (ctx.silent) return { taken: false, why: `couldn't start: ${why}` }
      // A guest hears only that it failed, not why (the owner's credit, their limits).
      const replyTo = 'replyTo' in prep ? prep.replyTo : ctx.replyTo
      await sendText(ctx.outlet, place, guest ? '⚠️ That message could not be passed on.' : `⚠️ ${why}`, replyTo ? { replyTo } : {}).catch((e) => {
        this.host.log?.(`inbound: failure notice send failed: ${e instanceof Error ? e.message : e}`)
      })
      return { taken: false, why: `couldn't start: ${why}` }
    }
    if (guest) this.limits.took(sender)
    this.startedBy.set(`${m.agent}|${sent.thread}`, m.sender.relation)
    ctx.started?.(sent, place)
    if (sent.run && sent.accepted !== 'duplicate' && !this.following.has(sent.run)) void this.follow(m, ctx, place, sent, overheard, guest ? sender : undefined)
    return { taken: true, sent, overheard: overheard, place }
  }

  /** Whether the latest turn in an agent's thread was its owner's (unknown counts as the owner's). */
  ownerStarted(agent: string, thread: string): boolean {
    const r = this.startedBy.get(`${agent}|${thread}`)
    return r === undefined || r === 'owner'
  }

  private async follow(m: InboundMessage, ctx: ReceiveContext<E>, place: Place, sent: Started, overheard: boolean, guest: GuestKey | undefined) {
    const runs = new Set<string>([sent.run])
    for (const r of runs) this.following.add(r)
    try {
      const res = await follow(
        {
          run: (id) => this.host.run(id),
          ask: (run, ev) => this.ask(m.agent, ctx, run, ev),
          decided: async (_run, ev) => {
            this.forget(callToken(m.agent, ev.id))
            const k = `${m.agent}|${ev.id}`
            const a = this.asked.get(k)
            this.asked.delete(k)
            if (a) await a.edit(ev.approved ? '✅ Allowed' : `❌ Denied${ev.reason ? ` (${ev.reason})` : ''}`)
          },
          asking: (run) => [...this.open.values()].includes(run),
          ...(ctx.outlet.typing ? { typing: () => ctx.outlet.typing!(place) } : {}),
          remind: async (run) => {
            const next = await this.host.send(ctx.entry, { thread: sent.thread, title: ctx.title, text: ctx.reminder(m.text), clientMessageId: `${m.app}:remind:${run}` })
            if (next?.run) {
              runs.add(next.run)
              this.following.add(next.run)
            }
            return next
          },
          failed: (error) => (ctx.silent ? Promise.resolve() : sendText(ctx.outlet, place, ctx.errorText(error)).then(() => undefined)),
          note: (t, e) => ctx.note(t, e),
          ...(ctx.answering ? { answering: ctx.answering } : {}),
          ended: async (r, lastText) => {
            await ctx.ended?.(r, lastText, place)
          },
          ...(ctx.gone ? { gone: ctx.gone } : {}),
        },
        sent,
        { quiet: overheard || !!ctx.silent, ...(ctx.typingMs ? { typingMs: ctx.typingMs } : {}) },
      )
      if (guest) this.limits.spent(guest, res.usd)
    } catch (err) {
      ctx.note(`couldn't follow the agent's answer: ${err instanceof Error ? err.message : err}`, true)
    } finally {
      for (const r of runs) this.following.delete(r)
    }
  }

  private async ask(agent: string, ctx: ReceiveContext<E>, run: string, ev: ApprovalEvent) {
    const buttons = buttonsFor(agent, ev, ctx.buttonPrefix)
    const token = callToken(agent, ev.id)
    this.tokens.set(token, { run, callId: ev.id, event: ev })
    this.open.set(token, run)
    while (this.open.size > 500) this.open.delete(this.open.keys().next().value as string)
    const asked = await ctx.outlet.askOwner({ event: ev, ...(ctx.questionFrom ? { from: ctx.questionFrom } : {}), buttons })
    if (asked) this.asked.set(`${agent}|${ev.id}`, asked)
  }

  /**
   * A button press by the agent's approver on that app (the app checks who pressed). Answers the call
   * its token names, in memory or, after a deploy, among the agent's running runs.
   */
  async press(agent: string, token: string, choice: 'y' | 'n' | 'a'): Promise<{ status: 'answered'; approved: boolean; always: boolean; asked?: Asked } | { status: 'gone' }> {
    const w = this.host.waiting?.(agent, token) ?? this.tokens.get(token)
    if (!w) return { status: 'gone' }
    this.forget(token)
    // "Always allow" only where the question offered it.
    const always = choice === 'a' && offersAlways(w.event)
    const approved = choice !== 'n'
    const waiting = await this.host.answer(w.run, w.callId, approved, always)
    const asked = this.asked.get(`${agent}|${w.callId}`)
    this.asked.delete(`${agent}|${w.callId}`)
    return waiting ? { status: 'answered', approved, always, ...(asked ? { asked } : {}) } : { status: 'gone' }
  }

  private forget(token: string) {
    this.tokens.delete(token)
    this.open.delete(token)
  }
}
