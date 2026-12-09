// Rollouts for training runs (src/training.ts): eval trials of the agent's cases, sampled k at a time on
// some model, whose run and result records go into the training run's own space instead of the agent's
// (evalAgent's `sink`). Each result keeps its checks, score and ATIF trajectory, so the run's space
// holds everything a trainer needs: passing trials as examples to copy, pass/fail pairs of one case for
// preferences, and every trial's score for learning from scores.
//
// Rollouts never touch production: each trial runs in a scratch fork of the agent that is deleted
// afterwards, and held-out cases are refused, so the holdout never reaches a training space. A run's
// `data.from` cites the results it trained on; only results in the owner's own training spaces count.

import { type Atif, type ChatMessage, toChat } from './atif-chat.ts'
import { SpaceRepo } from './atproto/space.ts'
import { type CorpusLine, type CorpusPair, corpusOf } from './evals.ts'
import { NSID } from './records.ts'
import type { AgentEntry } from './state.ts'
import { parseSpaceUri } from './space-uri.ts'

/** Most trials of one case a sample call starts. */
export const MAX_K = 16
/** Most examples one data call returns. */
export const MAX_EXAMPLES = 2000

export type Ref = { uri: string; cid: string }

/**
 * The refs a run may cite as its training data, checked: each an eval result in one of this owner's
 * training spaces. Anything else (the holdout space, the agent's own space, someone else's run) is refused.
 */
export function checkSources(input: unknown, trainingDid: string, ownerKeys: readonly string[]): Ref[] {
  if (input === undefined) return []
  if (!Array.isArray(input) || input.length > 5000) throw new Error('from is a list of up to 5,000 result refs')
  return input.map((x) => {
    const r = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
    const uri = typeof r.uri === 'string' ? r.uri : ''
    const cid = typeof r.cid === 'string' && /^[a-z0-9]{20,100}$/.test(r.cid) ? r.cid : ''
    const p = parseSpaceUri(uri)
    if (!p || !cid) throw new Error('each source is a result ref with a uri and a cid')
    if (p.spaceType === NSID.spaceAgent && p.skey.endsWith('.holdout')) throw new Error('held-out results never go into training data')
    if (p.spaceType !== NSID.spaceTrain || p.spaceDid !== trainingDid || !ownerKeys.includes(p.skey) || p.collection !== NSID.evalResult) {
      throw new Error(`${uri.slice(0, 200)} isn't a rollout in one of your training runs`)
    }
    return { uri, cid }
  })
}

/** An eval run or result record, as far as rollouts read it. */
interface EvalRecord {
  run?: string
  passed?: boolean
  status?: string
  target?: { model?: string }
  createdAt?: string
  [k: string]: unknown
}

/** The rollouts in a run's space: its eval runs, newest first, and their results. */
export async function rollouts(repo: SpaceRepo) {
  const [runs, results] = await Promise.all([repo.list<EvalRecord>(NSID.evalRun), repo.list<EvalRecord>(NSID.evalResult)])
  runs.sort((a, b) => (a.rkey < b.rkey ? 1 : -1))
  return { runs, results }
}

/** A short view of each rollout batch, for the run page and the CLI. */
export function rolloutSummary(all: Awaited<ReturnType<typeof rollouts>>) {
  return all.runs.map((r) => {
    const mine = all.results.filter((x) => x.value.run === r.uri)
    return {
      uri: r.uri,
      model: String(r.value.target?.model ?? ''),
      status: String(r.value.status ?? ''),
      trials: mine.length,
      passed: mine.filter((x) => x.value.passed === true).length,
      createdAt: String(r.value.createdAt ?? ''),
    }
  })
}

export interface Example {
  messages: ChatMessage[]
  tools: unknown[]
  /** The result it came from. */
  result: Ref
  score?: number
}
export interface Pair {
  /** The conversation up to the reply: the same for both. */
  prompt: ChatMessage[]
  chosen: ChatMessage[]
  rejected: ChatMessage[]
  tools: unknown[]
  results: [Ref, Ref]
}

const blobCid = (b: unknown): string | undefined => {
  const ref = (b as { ref?: unknown } | undefined)?.ref
  return typeof ref === 'string' ? ref : typeof (ref as { $link?: unknown })?.$link === 'string' ? (ref as { $link: string }).$link : undefined
}

/** The longest shared start of two conversations, ending before an assistant turn. */
function sharedPrompt(a: ChatMessage[], b: ChatMessage[]): number {
  let i = 0
  while (i < a.length && i < b.length && JSON.stringify(a[i]) === JSON.stringify(b[i])) i++
  while (i > 0 && a[i - 1].role === 'assistant') i--
  return i
}

/**
 * A run's rollouts as training data, in tinker_sft.py's format: each passing trial as an example
 * (`sft`), or a passing and a failing trial of one case as a preference pair (`pairs`). `from` lists
 * every result used, for the run's data.from.
 */
export async function trainingData(repo: SpaceRepo, entry: AgentEntry, opts: { pairs?: boolean; run?: string } = {}) {
  const all = await rollouts(repo)
  const cids = new Map(all.results.map((r) => [r.uri, r.cid]))
  const conversation = new Map<string, ReturnType<typeof toChat> | null>()
  const chatOf = async (line: { result: string; trajectory?: unknown }) => {
    if (conversation.has(line.result)) return conversation.get(line.result) ?? undefined
    const cid = blobCid(line.trajectory)
    let chat: ReturnType<typeof toChat> | null = null
    if (cid) {
      const t = await repo.session.call<Atif>('com.atproto.space.getBlob', { params: { space: repo.space, repo: repo.repo, cid } }).catch((e: unknown) => {
        // A trial without its trajectory just isn't an example.
        console.error(`couldn't read the trajectory of ${line.result}: ${e instanceof Error ? e.message : e}`)
        return undefined
      })
      chat = (t && toChat(t)) ?? null
    }
    conversation.set(line.result, chat)
    return chat ?? undefined
  }
  const ref = (uri: string): Ref => ({ uri, cid: cids.get(uri) ?? '' })
  const lines = corpusOf(all, entry, { run: opts.run }) as CorpusLine[]
  const byUri = new Map(lines.map((l) => [l.result, l]))
  if (opts.pairs) {
    const pairs: Pair[] = []
    for (const p of corpusOf(all, entry, { run: opts.run, pairs: true }) as CorpusPair[]) {
      if (pairs.length >= MAX_EXAMPLES) break
      const good = await chatOf(byUri.get(p.chosenResult) ?? { result: p.chosenResult })
      const bad = await chatOf(byUri.get(p.rejectedResult) ?? { result: p.rejectedResult })
      if (!good || !bad) continue
      const n = sharedPrompt(good.messages, bad.messages)
      if (!n) continue
      pairs.push({ prompt: good.messages.slice(0, n), chosen: good.messages.slice(n), rejected: bad.messages.slice(n), tools: good.tools, results: [ref(p.chosenResult), ref(p.rejectedResult)] })
    }
    return { pairs, from: pairs.flatMap((p) => p.results) }
  }
  const sft: Example[] = []
  for (const l of lines) {
    if (sft.length >= MAX_EXAMPLES) break
    if (!l.passed) continue
    const chat = await chatOf(l)
    if (chat) sft.push({ messages: chat.messages, tools: chat.tools, result: ref(l.result), ...(l.score !== undefined ? { score: l.score } : {}) })
  }
  return { sft, from: sft.map((e) => e.result) }
}
