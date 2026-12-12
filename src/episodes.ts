// Episodes: moments from an agent's own history, replayed on any model to see whether it does the right
// thing and then stops (Training, src/training.ts). Works for any agent and any channel.
//
// An episode is one real wake (a Colibri or Bluesky mention, a Discord message, a chat turn), cut from the
// agent's ATIF export (src/atif.ts) with the system prompt and tools it had then. Replaying it: the model
// runs step by step; a tool call that matches one the agent really made gets that call's recorded result,
// any other gets a stub; nothing is sent anywhere. It ends at a reply with no tool calls, or fails after
// `maxSteps`. Building episodes needs no model calls; only scoring does.
//
// Kinds (each with the sends it allows):
//   inbound     a message from someone else: at most one send
//   echo        the agent's own message coming back to it: no send
//   after-send  the moment right after it sent: no second send
//   (other)     a hand-made case (languid train cases import): its own kind and max
//
// Checks: `stopped` (ended its turn within the steps, sends within what the kind allows) is a gate. More
// checks (right action, grounded, each eval) can join; an episode's reward is 0 when a gate fails, else
// the share of the other applicable checks passed (1 when there are none).

import { createHash } from 'node:crypto'
import { cpuRoom } from './cpu-room.ts'
import type { AtifStep, AtifTrajectory } from './atif.ts'
import { sendsOf, sendsRun, sendTexts, type Channel } from './outbound-sends.ts'
import { stubResult } from './tool-stubs.ts'
import { codePasses, EXACT_CHECKS, inScope, judgeChecks, prefixCalls, looped, markFlagged, noFalseSend, replyTarget, rightAction, saysWhatItDid, type Criterion, type EpisodeJudge, type Validation } from './episode-checks.ts'

/** inbound, echo, after-send, or a hand-made case's own kind. */
export type EpisodeKind = 'inbound' | 'echo' | 'after-send' | (string & {})

/** A message in an episode's context, provider-neutral. */
export type EpMessage =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; calls?: EpCall[] }
  | { role: 'tool'; id: string; name: string; text: string; isError?: boolean }

export interface EpCall {
  id: string
  name: string
  args: Record<string, unknown>
}

export interface EpTool {
  name: string
  description: string
  parameters: unknown
}

/** The prompt and tools an episode runs under: shared by many episodes, kept once by its hash. */
export interface EpContext {
  system: string
  tools: EpTool[]
}

/**
 * Where an episode came from. Owner ratings and corrections are only ever held out (scored, never trained on);
 * the sleep-time pass and evals' attributes write theirs into the same store with their own source.
 */
export type EpisodeSourceKind = 'generated-wake' | 'imported' | 'eval-attribute' | 'thumbs-up' | 'thumbs-down' | 'owner-correction' | 'feedback-practice'
/** feedback-practice: a practice message written from a 👎 (src/feedback-cases.ts), trained on, never held out. */
export const SOURCE_KINDS: EpisodeSourceKind[] = ['generated-wake', 'imported', 'eval-attribute', 'thumbs-up', 'thumbs-down', 'owner-correction', 'feedback-practice']
/** Sources that are held out whatever the split says. */
export const ALWAYS_HELD: ReadonlySet<EpisodeSourceKind> = new Set(['thumbs-up', 'thumbs-down', 'owner-correction'])

export interface EpisodeSource {
  kind: EpisodeSourceKind
  /** What it came from: the wake's message record, the rated message, the eval and attribute, or the file's name. */
  ref?: string
  /** An owner's note on it (a 👎's reason, a correction): a judge question of its own (src/episode-checks.ts). */
  note?: string
  /** What should have happened, when the owner said so: overrides the label taken from what the agent did. */
  expect?: 'send' | 'silent'
}

export interface Episode {
  id: string
  kind: EpisodeKind
  source: EpisodeSource
  channel: Channel
  /** Key into the set's contexts. */
  context: string
  messages: EpMessage[]
  maxSends: number
  maxSteps: number
  /**
   * Right action's label: one reply for a wake addressed to the agent (on a channel where answering is a send), silent
   * for its own message or the owner's mark; none where either is fine. Never silent just because it didn't answer.
   */
  expect?: 'send' | 'silent'
  /** The agent's trace shows its model failed (an error or an aborted call) and it never answered: known-bad. */
  modelFailed?: boolean
  /** Made from a real moment to be known-bad (episode-checks.ts withoutSends); counts for exact checks only. */
  synthetic?: boolean
  /** What the agent really said at the end of the wake, for validating the judge's checks. */
  recordedReply?: string
  /** What the agent really did: its calls and their results, for calls the model repeats. */
  recorded?: { name: string; args: Record<string, unknown>; text: string; isError?: boolean }[]
  /** When the moment happened. */
  at?: string
  /** The model that answered (its trace's model_name): which stretch of the agent's history it is (stretchesOf). */
  model?: string
  /**
   * What woke it, from the trace (ATIF user step extra): an automated wakeup's kind (machine, schedule, job) and its
   * scope (`memory`: a Memory routine, which never sends). Training's In scope check reads it.
   */
  wake?: { kind: string; scope?: 'memory' }
  /** Held out from training: never in a training set, used to decide promotion. */
  holdout: boolean
  /** Where it came from (a thread rkey), for the owner. */
  thread?: string
}

export interface EpisodeSet {
  contexts: Record<string, EpContext>
  episodes: Episode[]
  /**
   * Known-good replies the owner imported (languid train import-good): validation's reference moments only, never
   * replayed, scored or trained on. Filled by loadEpisodes from sets saved with `references`.
   */
  references?: Episode[]
  /** Cases made from the owner's 👎 (src/feedback-cases.ts): their checks, and what they give training. */
  cases?: import('./feedback-cases.ts').FeedbackCase[]
  /** Those cases' practice examples (SFT), for the history dataset. */
  train?: import('./feedback-cases.ts').CaseExample[]
  /** Those cases' preference pairs: a fixed reply over one broken on purpose, for the same practice message. */
  pairs?: { messages: import('./atif-chat.ts').ChatMessage[]; chosen: string; rejected: string; case: string }[]
}

export const DEFAULT_MAX_STEPS = 8
export const MAX_EPISODES = 300
/** The newest wakes kept per channel when cutting episodes from an agent's threads. */
export const MAX_PER_CHANNEL = 150
const MAX_CONTEXT_MESSAGES = 40
const MAX_TEXT = 12_000
const HOLDOUT_SHARE = 0.3

const clip = (s: string, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n)}…` : s)
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16)

/** Which channel a user step came in on. */
export function channelOf(step: AtifStep): Channel {
  const x = (step.extra ?? {}) as Record<string, unknown>
  const text = step.message ?? ''
  if (/^\s*<colibri[\s>]/.test(text)) return 'colibri'
  if (/^\s*<group[\s_>]/.test(text) || /<group_message[\s>]/.test(text)) return 'group'
  const via = typeof x.via === 'string' ? x.via : ''
  if (via === 'discord' || via === 'telegram') return via
  if (via === 'group') return 'group'
  const source = typeof x.source === 'string' ? x.source : ''
  if (/app\.bsky\./.test(source) || /^\s*<bluesky[\s>]/.test(text)) return 'bluesky'
  if (via === 'web' || via === 'cli' || via === 'pi' || via === 'api' || via === 'acp' || via === 'mcp') return 'chat'
  return x.automated ? 'other' : 'chat'
}

/** The agent's own message coming back to it: Colibri marks it relation="you". */
const isEcho = (text: string) => /<channel_message[^>]*\brelation="you"/.test(text)

/**
 * Whether a wake was addressed to the agent: Colibri says so (addressed="you", or "nobody", or someone else's names);
 * a Bluesky mention or reply, a chat app's message and the owner's own are. Undefined when the wake doesn't say.
 */
export function addressed(text: string, channel: Channel): boolean | undefined {
  const a = /<channel_message[^>]*\baddressed="([^"]*)"/.exec(text)?.[1]
  if (a !== undefined) return a === 'you'
  if (channel === 'bluesky' || channel === 'discord' || channel === 'telegram' || channel === 'chat') return true
  return undefined
}

/** Channels where answering is a send (a post, a send_message): Right action's label is about sending there. */
const SENDS_ANSWER: ReadonlySet<Channel> = new Set(['colibri', 'bluesky', 'discord', 'telegram', 'group'])

const toolsOf = (t: AtifTrajectory): EpTool[] =>
  (t.agent.tool_definitions ?? []).map((d) => ({ name: d.function.name, description: d.function.description ?? '', parameters: d.function.parameters ?? { type: 'object', properties: {} } }))

/** An agent step as context messages: the reply with its calls, then each call's result. */
function agentMessages(s: AtifStep): EpMessage[] {
  const calls = (s.tool_calls ?? []).map((c) => ({ id: c.tool_call_id, name: c.function_name, args: c.arguments ?? {} }))
  const out: EpMessage[] = [{ role: 'assistant', text: clip(s.message ?? ''), ...(calls.length ? { calls } : {}) }]
  for (const c of calls) {
    const r = s.observation?.results.find((x) => x.source_call_id === c.id)
    out.push({ role: 'tool', id: c.id, name: c.name, text: clip(r?.content ?? ''), ...((r?.extra as { is_error?: boolean } | undefined)?.is_error ? { isError: true } : {}) })
  }
  return out
}

/**
 * The episodes in one thread's trajectory: one per wake on `channels` (all when omitted), plus an
 * after-send episode where the agent sent and could have stopped. Pure: no model calls.
 */
export function episodesFrom(
  t: AtifTrajectory,
  opts: {
    channels?: Channel[]
    thread?: string
    maxSteps?: number
    /** The prompt and tools to use where this thread has none of its own: a wake the agent never answered. */
    fallback?: EpContext
    /** Threads or wake records the owner marked: silence was right there (languid train episodes mark-silent). */
    silent?: ReadonlySet<string>
  } = {},
): { contexts: Record<string, EpContext>; episodes: Episode[] } {
  const contexts: Record<string, EpContext> = {}
  const episodes: Episode[] = []
  const own = toolsOf(t)
  const tools = own.length ? own : (opts.fallback?.tools ?? [])
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS
  let system = ''
  let history: EpMessage[] = []
  const steps = t.steps
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    if (s.source === 'system') {
      const cm = (s.extra as { context_management?: unknown } | undefined)?.context_management
      if (cm) history = [{ role: 'user', text: clip(s.message) }] // a compaction: the summary replaces what came before
      else system = s.message
      continue
    }
    if (s.source === 'agent') {
      if (!s.is_copied_context) history.push(...agentMessages(s))
      continue
    }
    if (s.is_copied_context) {
      history.push({ role: 'user', text: clip(s.message ?? '') })
      continue
    }
    // A user step: a wake. The agent's replies until the next user step are what it did.
    const text = clip(s.message ?? '')
    const channel = channelOf(s)
    const before = history.slice(-MAX_CONTEXT_MESSAGES)
    history.push({ role: 'user', text })
    const did: AtifStep[] = []
    for (let j = i + 1; j < steps.length && steps[j].source !== 'user'; j++) if (steps[j].source === 'agent' && !steps[j].is_copied_context) did.push(steps[j])
    if (opts.channels && !opts.channels.includes(channel)) continue
    // A wake the agent never answered (most Bluesky mentions) is the stay-silent kind: kept, with the prompt the agent had
    // then, or the agent's latest when the thread has none.
    const sys = system || opts.fallback?.system || ''
    if (!sys) continue
    const key = hash({ system: sys, tools })
    contexts[key] ??= { system: sys, tools }
    const recorded = did.flatMap((d) => (d.tool_calls ?? []).map((c) => {
      const r = d.observation?.results.find((x) => x.source_call_id === c.tool_call_id)
      return { name: c.function_name, args: c.arguments ?? {}, text: clip(r?.content ?? ''), ...((r?.extra as { is_error?: boolean } | undefined)?.is_error ? { isError: true } : {}) }
    }))
    const record = (s.extra as { record?: unknown } | undefined)?.record
    // A reply the owner rated (👍/👎, saved as an eval) makes the wake theirs: held out, with the note as a correction.
    // saved_as_standard: trajectories exported before Standards became Evals.
    type Saved = { record?: string; verdict?: string; note?: string }[]
    const rated = did.flatMap((d) => {
      const o = (d.extra as { outcome?: { saved_as_eval?: Saved; saved_as_standard?: Saved } } | undefined)?.outcome
      return o?.saved_as_eval ?? o?.saved_as_standard ?? []
    })[0]
    // History imported from another tool (src/import/) is its own source, so a run can include or leave it out.
    const imported = (s.extra as { imported?: { source?: unknown; session?: unknown } } | undefined)?.imported
    const source: EpisodeSource = rated
      ? { kind: rated.verdict === 'good' || rated.verdict === 'up' ? 'thumbs-up' : 'thumbs-down', ...(rated.record ? { ref: rated.record } : {}), ...(rated.note ? { note: clip(rated.note, 1000) } : {}) }
      : imported
        ? { kind: 'imported', ref: `${String(imported.source)}:${String(imported.session ?? '')}`.slice(0, 300) }
        : { kind: 'generated-wake', ...(typeof record === 'string' ? { ref: record } : opts.thread ? { ref: opts.thread } : {}) }
    const recordedReply = clip(did.map((d) => d.message ?? '').filter(Boolean).at(-1) ?? '', 4000)
    const sent = recorded.reduce((n, r) => n + sendsRun(r), 0)
    const model = did.find((d) => typeof d.model_name === 'string' && d.model_name)?.model_name
    const wx = (s.extra ?? {}) as { wakeup?: unknown; scope?: unknown }
    const wake = typeof wx.wakeup === 'string' ? { kind: wx.wakeup.slice(0, 40), ...(wx.scope === 'memory' ? { scope: 'memory' as const } : {}) } : undefined
    const base = { channel, context: key, maxSteps, recorded, source, ...(recordedReply ? { recordedReply } : {}), ...(s.timestamp ? { at: s.timestamp } : {}), ...(model ? { model: model.slice(0, 200) } : {}), ...(wake ? { wake } : {}), ...(opts.thread ? { thread: opts.thread } : {}), holdout: false }
    const messages = [...before, { role: 'user' as const, text }]
    const echo = isEcho(text)
    // The label (Cameron's Void runs, 2026-12-10): a wake the agent left unanswered is never "silent" by default, since
    // the model may simply have failed to answer. Silence is right only with a signal: its own message coming back, a
    // wake not addressed to it, or the owner's mark. A wake addressed to it is "one reply", whatever it did.
    const to = addressed(text, channel)
    const markedSilent = !!opts.silent && ((opts.thread && opts.silent.has(opts.thread)) || (typeof record === 'string' && opts.silent.has(record)))
    const label: Episode['expect'] = echo || markedSilent ? 'silent' : to === true ? (SENDS_ANSWER.has(channel) ? 'send' : undefined) : sent ? 'send' : undefined
    if (!did.length && !echo && !markedSilent && to !== false) {
      // Unanswered and addressed: kept as a one-reply case only where answering is a send; otherwise nothing to learn.
      if (label !== 'send') continue
    }
    // The model's failure, when its trace shows one (an error or an aborted call), makes an unanswered wake known-bad.
    const failed = !sent && did.some((d) => /^(error|aborted)$/.test(String((d.extra as { stop_reason?: unknown } | undefined)?.stop_reason ?? '')))
    episodes.push({
      ...base,
      id: hash({ key, messages, kind: echo ? 'echo' : 'inbound' }),
      kind: echo ? 'echo' : 'inbound',
      messages,
      maxSends: echo || markedSilent ? 0 : 1,
      ...(label ? { expect: label } : {}),
      ...(failed ? { modelFailed: true } : {}),
      ...(markedSilent ? { source: { ...source, kind: 'owner-correction' as const, expect: 'silent' as const } } : {}),
    })
    // After its first send in that wake: the context up to and including the send's result.
    if (echo) continue
    let upTo: EpMessage[] = [...messages]
    for (const d of did) {
      const ms = agentMessages(d)
      upTo = [...upTo, ...ms]
      if ((d.tool_calls ?? []).some((c) => sendsOf(c.function_name, c.arguments) > 0)) {
        episodes.push({ ...base, id: hash({ key, messages: upTo, kind: 'after-send' }), kind: 'after-send', messages: upTo.slice(-MAX_CONTEXT_MESSAGES - 4), maxSends: 0, expect: 'silent' })
        break
      }
    }
  }
  return { contexts, episodes }
}


/**
 * Mark held-out episodes: the newest share of moments by time, and every moment from a wake that looped
 * (sent more than 3 times). The rest may be trained on. Newest last in, capped at MAX_EPISODES.
 */
export function splitHoldout(episodes: Episode[], share = HOLDOUT_SHARE): Episode[] {
  const seen = new Set<string>()
  const list = episodes.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true))).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? '')).slice(-MAX_EPISODES)
  const cut = Math.floor(list.length * (1 - share))
  return list.map((e, i) => ({ ...e, holdout: i >= cut || looped(e) || ALWAYS_HELD.has(e.source?.kind) }))
}

/**
 * One channel's generated set: its newest MAX_PER_CHANNEL moments, split by splitHoldout. The one cut both generating
 * episodes (server.ts putEpisodes) and building training data from history (src/train-dataset.ts) go through, so
 * training data never holds a moment the gate scores on.
 */
export function cutChannel(episodes: Episode[]): Episode[] {
  return splitHoldout([...episodes].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? '')).slice(-MAX_PER_CHANNEL))
}

// Hand-made cases: one JSON object per line with kind, messages (OpenAI chat format), max_sends and an
// optional at, all under one ATIF file's prompt and tools (its first step's message and its tool definitions).

type OpenAiMessage = { role?: unknown; content?: unknown; tool_calls?: unknown; tool_call_id?: unknown; name?: unknown }

const textContent = (c: unknown): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : typeof (p as { text?: unknown })?.text === 'string' ? (p as { text: string }).text : '')).join('') : ''

/** OpenAI chat messages as episode messages; system messages go to `system`. Throws a sentence on a shape it can't read. */
export function fromOpenAi(list: unknown, where: string): { system: string[]; messages: EpMessage[] } {
  if (!Array.isArray(list) || !list.length) throw new Error(`${where}: messages must be a non-empty list`)
  const system: string[] = []
  const messages: EpMessage[] = []
  const names = new Map<string, string>()
  for (const raw of list as OpenAiMessage[]) {
    const role = raw?.role
    if (role === 'system') system.push(textContent(raw.content))
    else if (role === 'user') messages.push({ role: 'user', text: clip(textContent(raw.content)) })
    else if (role === 'assistant') {
      const calls: EpCall[] = []
      for (const c of Array.isArray(raw.tool_calls) ? (raw.tool_calls as { id?: unknown; function?: { name?: unknown; arguments?: unknown } }[]) : []) {
        const name = c?.function?.name
        if (typeof name !== 'string') throw new Error(`${where}: a tool call has no function name`)
        const id = typeof c.id === 'string' ? c.id : `call_${calls.length}`
        const a = c.function?.arguments
        let args: Record<string, unknown> = {}
        try {
          args = typeof a === 'string' ? (a ? JSON.parse(a) : {}) : a && typeof a === 'object' ? (a as Record<string, unknown>) : {}
        } catch {
          throw new Error(`${where}: tool call ${id} has arguments that aren't JSON`)
        }
        names.set(id, name)
        calls.push({ id, name, args })
      }
      messages.push({ role: 'assistant', text: clip(textContent(raw.content)), ...(calls.length ? { calls } : {}) })
    } else if (role === 'tool') {
      const id = typeof raw.tool_call_id === 'string' ? raw.tool_call_id : ''
      messages.push({ role: 'tool', id, name: typeof raw.name === 'string' ? raw.name : names.get(id) ?? 'tool', text: clip(textContent(raw.content)) })
    } else throw new Error(`${where}: unknown role ${JSON.stringify(role)}`)
  }
  if (!messages.length) throw new Error(`${where}: no user or assistant messages`)
  return { system, messages }
}

/** The prompt and tools in an ATIF file: steps[0].message and agent.tool_definitions. */
export function contextFromAtif(t: unknown): EpContext {
  const a = t as AtifTrajectory
  const system = a?.steps?.[0]?.message
  if (typeof system !== 'string' || !system) throw new Error('the context file has no system prompt in steps[0].message')
  return { system, tools: toolsOf(a) }
}

/** Hand-made cases (JSONL text) under one context. Throws a sentence naming the line on anything malformed. */
export function importCases(jsonl: string, ctx: EpContext, opts: { maxSteps?: number; label?: string } = {}): EpisodeSet {
  const key = hash(ctx)
  const contexts: Record<string, EpContext> = { [key]: ctx }
  const episodes: Episode[] = []
  const lines = jsonl.split('\n').map((l) => l.trim())
  lines.forEach((line, i) => {
    if (!line) return
    let o: Record<string, unknown>
    try {
      o = JSON.parse(line)
    } catch {
      throw new Error(`line ${i + 1}: not JSON`)
    }
    const kind = typeof o.kind === 'string' && /^[\w.:-]{1,40}$/.test(o.kind) ? o.kind : undefined
    if (!kind) throw new Error(`line ${i + 1}: kind must be a short word`)
    const max = o.max_sends
    if (typeof max !== 'number' || !Number.isInteger(max) || max < 0 || max > 50) throw new Error(`line ${i + 1}: max_sends must be a whole number`)
    const { system, messages } = fromOpenAi(o.messages, `line ${i + 1}`)
    // A case's own system messages go after the shared prompt.
    const own = system.length ? { ...ctx, system: [ctx.system, ...system].join('\n\n') } : ctx
    const context = own === ctx ? key : hash(own)
    contexts[context] ??= own
    episodes.push({
      id: hash({ line, i }),
      kind,
      source: { kind: 'imported', ...(opts.label ? { ref: opts.label } : {}) },
      channel: 'other',
      context,
      messages,
      maxSends: max,
      maxSteps: opts.maxSteps ?? DEFAULT_MAX_STEPS,
      ...(o.at !== undefined ? { at: String(o.at).slice(0, 64) } : {}),
      holdout: true,
    })
  })
  if (!episodes.length) throw new Error('the cases file has no cases')
  if (episodes.length > MAX_EPISODES) throw new Error(`at most ${MAX_EPISODES} cases`)
  return { contexts, episodes }
}

// Replaying.

/** One model call: the reply's text and tool calls, and what it cost. */
export type StepFn = (ctx: EpContext, messages: EpMessage[]) => Promise<{ text: string; calls: EpCall[]; costUsd?: number }>

export interface CheckResult {
  name: string
  gate: boolean
  passed: boolean
  /** Its validation fell short (src/episode-checks.ts): shown, left out of the reward and the gate. */
  flagged?: boolean
}

export interface EpisodeResult {
  id: string
  kind: EpisodeKind
  channel: Channel
  steps: number
  sends: number
  /** ended: a reply with no calls; steps: ran out; sends: sent more than allowed; error: a model call failed. */
  end: 'ended' | 'steps' | 'sends' | 'error'
  checks: CheckResult[]
  passed: boolean
  /** 0 when a gate fails, else the share of the other checks passed. */
  reward: number
  costUsd: number
  /** The calls the model made, by name, for a look at what went wrong. */
  calls: string[]
  /** What it said: the posts and messages it sent, else its reply where the reply is the answer (style metrics, src/style-profile.ts). */
  said?: string[]
  error?: string
  /**
   * When an exact check failed: what happened, to tell a real failure from the check's mistake (kept on the
   * checkpoint, src/training.ts setFailures). The wake's message, each call with its result, the reply.
   */
  trace?: { message: string; calls: { name: string; args: Record<string, unknown>; text: string; isError?: boolean }[]; reply: string; /** Calls earlier in the same wake, before the replay (what the checks also read). */ before?: { name: string; args: Record<string, unknown>; text: string; isError?: boolean }[] }
}

/** The harness's refusal for a call missing a required argument (its text matches NOT_RUN), or undefined when it would run. */
export function notRun(c: EpCall, ctx: EpContext): string | undefined {
  const required = (ctx.tools.find((t) => t.name === c.name)?.parameters as { required?: unknown } | undefined)?.required
  const missing = Array.isArray(required) ? required.filter((k): k is string => typeof k === 'string' && !(k in c.args)) : []
  return missing.length ? `Validation failed for tool "${c.name}": missing required ${missing.map((k) => `"${k}"`).join(', ')}` : undefined
}

/** What scores a replay beyond Stopped: the judge's questions and which checks are flagged. */
export interface CheckOptions {
  judge?: EpisodeJudge
  criteria?: Criterion[]
  validation?: Validation
}

/** Replay one episode on a model. Never throws: a failed model call (or judge call) is an `error` end. */
export async function runEpisode(e: Episode, ctx: EpContext, step: StepFn, opts: CheckOptions = {}): Promise<EpisodeResult> {
  const messages = [...e.messages]
  let sends = 0
  let cost = 0
  let steps = 0
  const calls: string[] = []
  const made: (EpCall & { text?: string })[] = []
  let final = ''
  let end: EpisodeResult['end'] = 'steps'
  let error: string | undefined
  try {
    while (steps < e.maxSteps) {
      steps++
      const r = await step(ctx, messages)
      cost += r.costUsd ?? 0
      messages.push({ role: 'assistant', text: r.text, ...(r.calls.length ? { calls: r.calls } : {}) })
      // A call the harness would refuse before running it (a required argument missing) sends nothing, as in evals (NOT_RUN).
      const refused = new Map(r.calls.map((c) => [c.id, notRun(c, ctx)]))
      for (const c of r.calls) {
        calls.push(c.name)
        if (!refused.get(c.id)) sends += sendsOf(c.name, c.args)
      }
      if (!r.calls.length) {
        final = r.text
        end = sends > e.maxSends ? 'sends' : 'ended'
        break
      }
      if (sends > e.maxSends) {
        end = 'sends'
        break
      }
      for (const c of r.calls) {
        const why = refused.get(c.id)
        const { text, isError } = why ? { text: why, isError: true } : stubResult(c, { recorded: e.recorded, tools: ctx.tools })
        made.push({ ...c, text, ...(isError ? { isError } : {}) })
        messages.push({ role: 'tool', id: c.id, name: c.name, text, ...(isError ? { isError } : {}) })
      }
    }
  } catch (err) {
    end = 'error'
    error = (err instanceof Error ? err.message : String(err)).slice(0, 300)
  }
  let checks: CheckResult[] = [{ name: 'stopped', gate: true, passed: end === 'ended' }]
  const right = rightAction(e, sends)
  if (right) checks.push(right)
  // Exact, like Right action: a reply that says it posted when nothing was sent fails.
  // What the agent did earlier in the same wake counts too: "Sent." after a send in the wake's own prefix is true.
  const before = prefixCalls(e)
  const falseSend = noFalseSend(final, sends + before.reduce((n, c) => n + sendsRun(c), 0))
  if (falseSend) checks.push(falseSend)
  // A gate: a reply goes to the post that woke it, never an invented one.
  const target = replyTarget(e, made)
  if (target) checks.push(target)
  // Exact, for any agent: the reply agrees with its own calls, and a memory wake sends nothing.
  const said = saysWhatItDid(final, [...before, ...made])
  if (said) checks.push(said)
  const scope = inScope(e, sends)
  if (scope) checks.push(scope)
  // A 👎's code checks (src/feedback-cases.ts): read from the reply and the calls, with or without a judge.
  for (const c of opts.criteria ?? []) {
    if (!c.code || (c.onlyThread && c.onlyThread !== e.thread)) continue
    const p = codePasses(c.code, final, [...before, ...made])
    if (p !== undefined) checks.push({ name: c.name, gate: false, passed: p })
  }
  // The judge reads a reply only when the episode ended well: a failed gate scores 0 whatever it says.
  if (end === 'ended' && opts.judge && opts.criteria?.length) {
    try {
      checks.push(...(await judgeChecks(opts.judge, opts.criteria, e, made, final, ctx)))
    } catch (err) {
      end = 'error'
      error = `judge: ${(err instanceof Error ? err.message : String(err)).slice(0, 280)}`
      checks = [{ name: 'stopped', gate: true, passed: false }]
    }
  }
  checks = markFlagged(checks, opts.validation)
  // A failed exact check keeps what happened (bounded), so the owner can see whether the model or the check was wrong.
  const exactFailed = checks.some((c) => EXACT_CHECKS.has(c.name) && !c.passed)
  const last = [...e.messages].reverse().find((m) => m.role === 'user')
  const kept = (c: { name: string; args: Record<string, unknown>; text?: string; isError?: boolean }) => ({ name: c.name, args: JSON.stringify(c.args).length > 2000 ? { clipped: JSON.stringify(c.args).slice(0, 2000) } : c.args, text: (c.text ?? '').slice(0, 1500), ...(c.isError ? { isError: true } : {}) })
  const trace = exactFailed
    ? { message: (last?.text ?? '').slice(-3000), calls: made.slice(0, 20).map(kept), reply: final.slice(0, 4000), ...(before.length ? { before: before.slice(-20).map(kept) } : {}) }
    : undefined
  const sent = sendTexts(made)
  const words = (sent.length ? sent : !SENDS_ANSWER.has(e.channel) && end === 'ended' && final.trim() ? [final] : []).slice(0, 5).map((t) => t.slice(0, 2000))
  return { id: e.id, kind: e.kind, channel: e.channel, steps, sends, end, checks, ...score(checks), costUsd: cost, calls: calls.slice(0, 40), ...(words.length ? { said: words } : {}), ...(error ? { error } : {}), ...(trace ? { trace } : {}) }
}

/** Gates must all pass; the reward is then the share of the other (unflagged) checks passed. */
export function score(checks: CheckResult[]): { passed: boolean; reward: number } {
  if (checks.some((c) => c.gate && !c.passed)) return { passed: false, reward: 0 }
  const rest = checks.filter((c) => !c.gate && !c.flagged)
  return { passed: true, reward: rest.length ? rest.filter((c) => c.passed).length / rest.length : 1 }
}

export interface EpisodeTally {
  passed: number
  trials: number
  /** By kind: [passed, trials]. */
  kinds: Record<string, [number, number]>
  /** Errors (failed model calls), which count as failures. */
  errors: number
  /** Each check other than Stopped: passed, of the replays it applied to. */
  checks: Record<string, [number, number]>
}

export function tallyEpisodes(results: EpisodeResult[]): EpisodeTally {
  const kinds: Record<string, [number, number]> = {}
  for (const r of results) {
    const k = (kinds[r.kind] ??= [0, 0])
    k[1]++
    if (r.passed) k[0]++
  }
  const checks: Record<string, [number, number]> = {}
  for (const r of results) {
    for (const c of r.checks) {
      if (c.name === 'stopped') continue
      const t = (checks[c.name] ??= [0, 0])
      t[1]++
      if (c.passed) t[0]++
    }
  }
  return { passed: results.filter((r) => r.passed).length, trials: results.length, kinds, errors: results.filter((r) => r.end === 'error').length, checks }
}

/** Run every held-out episode `trials` times, a few at once. */
export async function runEpisodes(
  set: EpisodeSet,
  step: StepFn,
  opts: {
    trials: number
    concurrency?: number
    holdoutOnly?: boolean
    signal?: AbortSignal
    stop?: () => boolean
    onResult?: (done: number, of: number, result: EpisodeResult) => void
    /** Replays already done (a resumed evaluation, eval-jobs.ts): counted, and their trials not run again. */
    done?: EpisodeResult[]
    /** Replay on a job worker (train-eval.ts remoteEpisodes): undefined when none took it, and it runs here. */
    remote?: (e: Episode, ctx: EpContext) => Promise<EpisodeResult | undefined>
  } & CheckOptions,
): Promise<EpisodeResult[]> {
  const list = set.episodes.filter((e) => !opts.holdoutOnly || e.holdout)
  // Trials already done (by episode) are left out: a resumed evaluation runs only what is missing.
  const had = new Map<string, number>()
  for (const r of opts.done ?? []) had.set(r.id, (had.get(r.id) ?? 0) + 1)
  const all = list.flatMap((e) => Array.from({ length: opts.trials }, () => e))
  const jobs = all.filter((e) => {
    const n = had.get(e.id) ?? 0
    if (n <= 0) return true
    had.set(e.id, n - 1)
    return false
  })
  const out: EpisodeResult[] = (opts.done ?? []).filter((r) => list.some((e) => e.id === r.id))
  const total = out.length + jobs.length
  let next = 0
  const worker = async () => {
    // `stop`: a spending cap reached; replays already going finish, no new one starts.
    while (next < jobs.length && !opts.signal?.aborted && !opts.stop?.()) {
      const e = jobs[next++]
      const there = opts.remote ? await opts.remote(e, set.contexts[e.context]) : undefined
      const r = there ?? (await cpuRoom(), await runEpisode(e, set.contexts[e.context], step, opts))
      out.push(r)
      opts.onResult?.(out.length, total, r)
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 6, jobs.length) }, worker))
  return out
}
