// Training data from an agent's own history (Training > New run, "History"): its threads as chat examples for
// copying good replies (scripts/blip-ft/tinker_sft.py's format: OpenAI messages with native tool calls, and the tools).
// Built on the service, for any agent; `languid train work` downloads it. Pure here: server.ts reads the threads.
//
// What never goes in:
//   - anything the gate scores on: the held-out moments of the agent's episodes (src/episodes.ts cutChannel, the
//     same cut generating episodes makes, and the stored sets' own), every owner 👍/👎 and correction, looped wakes,
//     and on each channel everything from its newest held-out moment's time on;
//   - moments the owner marked, replies aimed at the wrong post, wakes that sent more than they may, and anything
//     from an eval-leak window;
//   - turns whose model failed, and channels whose terms forbid training (Discord);
//   - turns calling a tool no definition is found for (the thread's own, else the nearest-in-time thread's), and turns
//     with a call whose result is missing: the example would teach calls without their tools or results.
// A thread is cut at its first held-out or marked turn: what comes after would carry it as context. Examples end at
// the agent's final reply; a long thread becomes several examples, each under the trainer's context.

import { createHash } from 'node:crypto'
import type { AtifStep, AtifTrajectory } from './atif.ts'
import type { ChatMessage } from './atif-chat.ts'
import { looped, replyTarget } from './episode-checks.ts'
import { ALWAYS_HELD, channelOf, contextFromAtif, cutChannel, episodesFrom, type EpContext, type Episode } from './episodes.ts'
import { sendsRun, type Channel } from './outbound-sends.ts'

/** A stretch of an agent's history never trained on (its settings' evals.excluded): eval trials that posted for real, or anything the owner flags. */
export type Excluded = { from: string; to: string; why?: string }
/** Channels whose terms forbid training on their messages. */
export const NO_TRAINING_CHANNELS: ReadonlySet<Channel> = new Set(['discord'])
/** The newest threads generating episodes reads (server.ts putEpisodes): the split is made over these. */
export const EPISODE_THREADS = 80
/** Most threads a dataset reads. */
export const MAX_THREADS = 400
/** An example's budget in tokens (the trainer's context is 65,536), prompt and tools included. */
export const MAX_EXAMPLE_TOKENS = 60_000

/** Why a turn was left out. Cut: it and the rest of its thread. Skip: only it. */
export type Exclusion = 'held-out' | 'rated' | 'looped' | 'marked' | 'eval-leak' | 'reply-target' | 'over-sent' | 'after-held-out' | 'failed' | 'channel' | 'too-long' | 'no-prompt' | 'no-tool-definition' | 'no-tool-result'
const SKIPS: ReadonlySet<Exclusion> = new Set(['failed', 'channel', 'too-long', 'no-prompt', 'no-tool-definition', 'no-tool-result'])
/** Order when a turn has several reasons: a cut beats a skip. */
const RANK: Exclusion[] = ['eval-leak', 'rated', 'marked', 'looped', 'held-out', 'reply-target', 'over-sent', 'failed', 'channel']

export interface SftExample {
  messages: ChatMessage[]
  tools: unknown[]
  /** The thread and the wakes (their times) it holds, to check it against the held-out ones. */
  thread: string
  wakes: string[]
}

export interface DatasetStats {
  threads: number
  examples: number
  /** Turns in the examples. */
  turns: number
  /** Turns left out because the gate scores on them or they come after one that it does. */
  heldOut: number
  /** Examples from the community suite's train split (src/community-suite.ts), when the agent trains on it. */
  community?: number
  excluded: Partial<Record<Exclusion, number>>
  /** About how many tokens, at four characters a token. */
  tokens: number
}

export interface Dataset {
  examples: SftExample[]
  stats: DatasetStats
  /** Each thread read, by key, with a digest of its trajectory: what the examples came from, to tell later whether it changed. */
  sources?: DatasetSource[]
}

/** A thread the examples came from: its key and a digest of its records as exported (sourceDigest). */
export interface DatasetSource {
  thread: string
  digest: string
}

/** A thread's trajectory digest: its steps as exported, so an edited, added or deleted record changes it. */
export const sourceDigest = (t: AtifTrajectory) => createHash('sha256').update(JSON.stringify(t.steps)).digest('hex').slice(0, 24)

/** What changed since a dataset was built: threads whose records changed, and threads gone. */
export function sourceDrift(was: DatasetSource[] | undefined, now: DatasetSource[]): { changed: string[]; missing: string[] } | undefined {
  if (!was?.length) return undefined
  const cur = new Map(now.map((s) => [s.thread, s.digest]))
  const changed = was.filter((s) => cur.has(s.thread) && cur.get(s.thread) !== s.digest).map((s) => s.thread)
  const missing = was.filter((s) => !cur.has(s.thread)).map((s) => s.thread)
  return { changed, missing }
}

/** A wake's key: its thread and time, as episodes carry them. */
export const wakeKey = (thread: string, at: string | undefined) => `${thread}@${at ?? ''}`

interface Wake {
  key: string
  at: string
  channel: Channel
  record?: string
}

/** A thread as what a trainer sees, in order. */
type Item =
  | { kind: 'system'; text: string }
  | { kind: 'reset'; summary: string }
  | { kind: 'context'; messages: ChatMessage[] }
  | { kind: 'turn'; wakes: Wake[]; messages: ChatMessage[]; failed: boolean; tokens: number; calls: string[]; missingResult: boolean }

const tokensOf = (v: unknown) => Math.ceil((typeof v === 'string' ? v.length : JSON.stringify(v).length) / 4)
const contentText = (c: unknown): string => (typeof c === 'string' ? c : c == null ? '' : JSON.stringify(c))

/** An agent step as the assistant message and its tools' results. */
function agentChat(s: AtifStep): { messages: ChatMessage[]; missing: boolean } {
  const calls = (s.tool_calls ?? []).map((c) => ({ id: c.tool_call_id, type: 'function' as const, function: { name: c.function_name, arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}) } }))
  const out: ChatMessage[] = [{ role: 'assistant', content: s.message || null, ...(s.reasoning_content ? { reasoning_content: s.reasoning_content } : {}), ...(calls.length ? { tool_calls: calls } : {}) }]
  let missing = false
  for (const c of calls) {
    const r = s.observation?.results.find((x) => x.source_call_id === c.id)
    if (!r) missing = true
    out.push({ role: 'tool', tool_call_id: c.id, content: contentText(r?.content) })
  }
  return { messages: out, missing }
}

/** The names a tools list defines. */
export const toolNames = (tools: unknown[]) => new Set(tools.map((t) => (t as { function?: { name?: unknown }; name?: unknown })?.function?.name ?? (t as { name?: unknown })?.name).filter((n): n is string => typeof n === 'string'))

const stopReason = (s: AtifStep) => String((s.extra as { stop_reason?: unknown } | undefined)?.stop_reason ?? '')

/** A thread's trajectory as items: prompts, compactions, copied context and turns (user steps, then the agent's). */
export function itemsOf(t: AtifTrajectory, thread: string): Item[] {
  const items: Item[] = []
  let users: AtifStep[] = []
  let agents: AtifStep[] = []
  const close = () => {
    if (!agents.length) return
    const chats = agents.map(agentChat)
    const messages: ChatMessage[] = [...users.map((u) => ({ role: 'user' as const, content: u.message ?? '' })), ...chats.flatMap((c) => c.messages)]
    const calls = agents.flatMap((a) => (a.tool_calls ?? []).map((c) => c.function_name))
    const last = agents.at(-1)!
    const wakes = users.map((u) => {
      const record = (u.extra as { record?: unknown } | undefined)?.record
      return { key: wakeKey(thread, u.timestamp), at: u.timestamp ?? '', channel: channelOf(u), ...(typeof record === 'string' ? { record } : {}) }
    })
    items.push({ kind: 'turn', wakes, messages, failed: /^(error|aborted)$/.test(stopReason(last)) || (!last.message && !last.tool_calls?.length), tokens: tokensOf(messages), calls, missingResult: chats.some((c) => c.missing) })
    users = []
    agents = []
  }
  for (const s of t.steps) {
    if (s.source === 'system') {
      close()
      const cm = (s.extra as { context_management?: unknown } | undefined)?.context_management
      items.push(cm ? { kind: 'reset', summary: s.message } : { kind: 'system', text: s.message })
    } else if (s.is_copied_context) {
      close()
      items.push({ kind: 'context', messages: [{ role: s.source === 'user' ? 'user' : 'assistant', content: s.message ?? '' }] })
    } else if (s.source === 'user') {
      if (agents.length) close()
      users.push(s)
    } else agents.push(s)
  }
  close()
  return items
}

/** Which wakes are held out or otherwise left out, from the agent's episodes (fresh and stored) and its marks. */
export interface Verdicts {
  reasons: Map<string, Exclusion[]>
  /** Per channel: the time of its oldest moment held out by time. Everything from then on is held out. */
  cutoff: Map<Channel, string>
  marks: ReadonlySet<string>
  /** The agent's own excluded stretches. */
  excluded?: readonly Excluded[]
}

export function verdictsOf(o: { split: Episode[]; all: Episode[]; stored: Episode[]; marks: ReadonlySet<string>; excluded?: readonly Excluded[] }): Verdicts {
  const reasons = new Map<string, Exclusion[]>()
  const cutoff = new Map<Channel, string>()
  const add = (e: Episode, r: Exclusion) => {
    if (!e.thread || !e.at) return
    const k = wakeKey(e.thread, e.at)
    const list = reasons.get(k) ?? []
    if (!list.includes(r)) list.push(r)
    reasons.set(k, list)
  }
  for (const e of [...o.split, ...o.stored]) {
    if (!e.holdout) continue
    if (ALWAYS_HELD.has(e.source?.kind)) add(e, 'rated')
    else if (looped(e)) add(e, 'looped')
    else {
      add(e, 'held-out')
      if (e.at && (!cutoff.has(e.channel) || Date.parse(e.at) < Date.parse(cutoff.get(e.channel)!))) cutoff.set(e.channel, e.at)
    }
  }
  for (const e of o.all) {
    if (ALWAYS_HELD.has(e.source?.kind)) add(e, 'rated')
    if (o.marks.has(e.id)) add(e, 'marked')
    if (e.modelFailed) add(e, 'failed')
    if (e.kind === 'inbound' && replyTarget(e, e.recorded ?? [])?.passed === false) add(e, 'reply-target')
    if (e.kind === 'inbound' || e.kind === 'echo') {
      const sent = (e.recorded ?? []).reduce((n, r) => n + sendsRun(r), 0)
      if (sent > 3) add(e, 'looped')
      else if (sent > e.maxSends) add(e, 'over-sent')
    }
  }
  return { reasons, cutoff, marks: o.marks, ...(o.excluded?.length ? { excluded: o.excluded } : {}) }
}

export const inLeak = (excluded: readonly Excluded[] | undefined, at: string) => {
  const t = Date.parse(at)
  return Number.isFinite(t) && (excluded ?? []).some((w) => t >= Date.parse(w.from) && t <= Date.parse(w.to))
}

/** Why a wake is left out, if it is. */
export function verdict(v: Verdicts, thread: string, w: Wake): Exclusion | undefined {
  const found: Exclusion[] = [...(v.reasons.get(w.key) ?? [])]
  if (inLeak(v.excluded, w.at)) found.push('eval-leak')
  if (v.marks.has(thread) || (w.record && v.marks.has(w.record))) found.push('marked')
  const cut = v.cutoff.get(w.channel)
  // A wake without a readable time can't be shown older than the cut: held out.
  if (cut && !(Date.parse(w.at) < Date.parse(cut))) found.push('held-out')
  if (NO_TRAINING_CHANNELS.has(w.channel)) found.push('channel')
  return RANK.find((r) => found.includes(r))
}

/** One thread's examples, and what was left out of it. */
export function examplesOf(thread: string, items: Item[], tools: unknown[], v: Verdicts): { examples: SftExample[]; turns: number; excluded: Partial<Record<Exclusion, number>> } {
  const examples: SftExample[] = []
  const excluded: Partial<Record<Exclusion, number>> = {}
  const count = (r: Exclusion) => (excluded[r] = (excluded[r] ?? 0) + 1)
  const toolTokens = tokensOf(tools)
  const defined = toolNames(tools)
  // Undefined until a prompt is seen; imported history without one has '' (no system message).
  let system: string | undefined
  let cur: ChatMessage[] = []
  let wakes: string[] = []
  let curTokens = 0
  let turns = 0
  let stopped = false
  const flush = () => {
    let end = cur.length
    while (end > 0 && !(cur[end - 1].role === 'assistant' && cur[end - 1].content && !cur[end - 1].tool_calls?.length)) end--
    if (end > 0 && system !== undefined && wakes.length) examples.push({ messages: [...(system ? [{ role: 'system' as const, content: system }] : []), ...cur.slice(0, end)], tools, thread, wakes })
    cur = []
    wakes = []
    curTokens = 0
  }
  for (const it of items) {
    if (stopped) {
      if (it.kind === 'turn') count('after-held-out')
      continue
    }
    if (it.kind === 'system') system = it.text
    else if (it.kind === 'reset') {
      flush()
      cur = [{ role: 'user', content: it.summary }]
      curTokens = tokensOf(it.summary)
    } else if (it.kind === 'context') {
      cur.push(...it.messages)
      curTokens += tokensOf(it.messages)
    } else {
      const why = it.wakes.map((w) => verdict(v, thread, w)).filter((r): r is Exclusion => !!r).sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b))[0] ?? (it.failed ? 'failed' : undefined)
      if (why && !SKIPS.has(why)) {
        count(why)
        flush()
        stopped = true
        continue
      }
      if (why) {
        count(why)
        continue
      }
      if (system === undefined) {
        count('no-prompt')
        continue
      }
      // Cut before a turn that can't be shown whole, so no example carries it as context either.
      const broken = it.calls.some((c) => !defined.has(c)) ? 'no-tool-definition' : it.missingResult ? 'no-tool-result' : undefined
      if (broken) {
        count(broken)
        flush()
        continue
      }
      const base = tokensOf(system ?? '') + toolTokens
      if (base + it.tokens > MAX_EXAMPLE_TOKENS) {
        count('too-long')
        flush()
        continue
      }
      if (base + curTokens + it.tokens > MAX_EXAMPLE_TOKENS) flush()
      cur.push(...it.messages)
      curTokens += it.tokens
      wakes.push(...it.wakes.map((w) => w.at))
      turns++
    }
  }
  flush()
  return { examples, turns, excluded }
}

/** What reading the agent's threads needs. */
export interface BuildInput {
  /** The agent's threads by key, newest first (store threadList with runs and archived). */
  threads: string[]
  load: (thread: string) => Promise<AtifTrajectory | undefined>
  /** The episodes stored in the agent's holdout space (src/train-eval.ts loadEpisodes). */
  stored: Episode[]
  /** The agent's excluded stretches (its settings' evals.excluded): left out. */
  excluded?: readonly Excluded[]
  /** The owner's marks (src/train-eval.ts loadMarks). */
  marks: { ref: string; kind?: string }[]
  progress?: (s: string) => void
}

/**
 * Tool definitions for imported history, which kept its calls but not the tools' schemas: each tool by name, its
 * parameters the argument names its calls used.
 */
export function toolsFromCalls(t: AtifTrajectory): { type: 'function'; function: { name: string; description: string; parameters: unknown } }[] {
  const props = new Map<string, Set<string>>()
  for (const s of [t, ...(t.subagent_trajectories ?? [])].flatMap((x) => x.steps)) {
    for (const c of s.tool_calls ?? []) {
      const p = props.get(c.function_name) ?? new Set<string>()
      for (const k of Object.keys(c.arguments ?? {})) p.add(k)
      props.set(c.function_name, p)
    }
  }
  return [...props].map(([name, keys]) => ({ type: 'function' as const, function: { name, description: '', parameters: { type: 'object', properties: Object.fromEntries([...keys].map((k) => [k, {}])) } } }))
}

/** The agent's history as training examples. */
export async function buildDataset(i: BuildInput): Promise<Dataset> {
  const threads = i.threads.slice(0, MAX_THREADS)
  const cache = new Map<string, AtifTrajectory | undefined>()
  const sources: DatasetSource[] = []
  // The prompt and tools for wakes the agent never answered: the newest thread that has them, as generating does.
  let fallback: EpContext | undefined
  for (const t of threads.slice(0, 10)) {
    const x = await i.load(t)
    cache.set(t, x)
    if (x?.steps[0]?.source === 'system' && x.agent.tool_definitions?.length) {
      fallback = contextFromAtif(x)
      break
    }
  }
  const silent = new Set(i.marks.filter((m) => m.kind === 'silent').map((m) => m.ref))
  const marks = new Set(i.marks.filter((m) => m.kind !== 'silent').map((m) => m.ref))
  const split: Episode[] = []
  const all: Episode[] = []
  const read: { thread: string; items: Item[]; tools: unknown[]; at: number; imported: boolean }[] = []
  for (const [n, t] of threads.entries()) {
    i.progress?.(`${n + 1}/${threads.length} threads`)
    const traj = cache.has(t) ? cache.get(t) : await i.load(t)
    cache.delete(t)
    if (!traj) continue
    sources.push({ thread: t, digest: sourceDigest(traj) })
    const got = episodesFrom(traj, { thread: t, ...(fallback ? { fallback } : {}), silent })
    all.push(...got.episodes)
    if (n < EPISODE_THREADS) split.push(...got.episodes)
    const at = Date.parse(traj.steps.find((s) => s.timestamp)?.timestamp ?? '')
    // History imported from another tool (src/import/) ran with that tool's prompt and tools: its own prompt or none,
    // and its tools as its calls show them. It never lends them to the agent's own threads.
    const imported = !!(traj.extra as { imported?: unknown } | undefined)?.imported
    const items = itemsOf(traj, t)
    if (imported && items[0]?.kind !== 'system') items.unshift({ kind: 'system', text: '' })
    read.push({ thread: t, items, tools: traj.agent.tool_definitions ?? (imported ? toolsFromCalls(traj) : []), at, imported })
  }
  // A thread without its own tool definitions takes the nearest-in-time thread's that has a prompt and tools.
  const withTools = read.filter((r) => !r.imported && r.tools.length && Number.isFinite(r.at) && r.items[0]?.kind === 'system')
  // Without a time, the newest (threads come newest first). Never episodes' fallback: its tools aren't in the trainer's shape.
  const near = (at: number) => (!withTools.length ? [] : Number.isFinite(at) ? withTools.reduce((a, b) => (Math.abs(b.at - at) < Math.abs(a.at - at) ? b : a)).tools : withTools[0].tools)
  const byChannel = new Map<Channel, Episode[]>()
  for (const e of split) byChannel.set(e.channel, [...(byChannel.get(e.channel) ?? []), e])
  const v = verdictsOf({ split: [...byChannel.values()].flatMap(cutChannel), all, stored: i.stored, marks, ...(i.excluded?.length ? { excluded: i.excluded } : {}) })
  const examples: SftExample[] = []
  const excluded: Partial<Record<Exclusion, number>> = {}
  let turns = 0
  for (const r of read) {
    const got = examplesOf(r.thread, r.items, r.tools.length || r.imported ? r.tools : near(r.at), v)
    examples.push(...got.examples)
    turns += got.turns
    for (const [k, n] of Object.entries(got.excluded)) excluded[k as Exclusion] = (excluded[k as Exclusion] ?? 0) + n
  }
  const heldOut = Object.entries(excluded).filter(([k]) => !SKIPS.has(k as Exclusion)).reduce((s, [, n]) => s + n, 0)
  return { examples, sources, stats: { threads: read.length, examples: examples.length, turns, heldOut, excluded, tokens: examples.reduce((s, e) => s + tokensOf(e.messages) + tokensOf(e.tools), 0) } }
}

/** A few words on an example, for checking a dataset by eye. */
export function describe(e: SftExample) {
  const users = e.messages.filter((m) => m.role === 'user')
  const calls = e.messages.flatMap((m) => m.tool_calls ?? [])
  const last = [...e.messages].reverse().find((m) => m.role === 'assistant' && m.content)
  return {
    thread: e.thread,
    messages: e.messages.length,
    turns: e.wakes.length,
    tools: e.tools.length,
    calls: [...new Set(calls.map((c) => c.function.name))],
    system: e.messages[0]?.role === 'system' ? (e.messages[0].content ?? '').length : 0,
    first: (users[0]?.content ?? '').slice(0, 160),
    reply: (last?.content ?? '').slice(0, 160),
  }
}

/** As the trainer reads it: one example a line, messages and tools only. */
export const toJsonl = (examples: SftExample[]) => examples.map((e) => JSON.stringify({ messages: e.messages, tools: e.tools })).join('\n') + (examples.length ? '\n' : '')
