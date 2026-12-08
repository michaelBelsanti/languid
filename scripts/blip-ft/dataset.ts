// Fine-tuning data for Blip from eval trials of Inkling (this experiment kept to Inkling's outputs; no longer a rule, see docs/decisions.md):
//
//   1. Fetch each trial's ATIF trajectory (the exact system prompt and tools it saw, every step).
//   2. Grade its final reply with the examiner's checks: at most one question, at most one em dash
//      (code), one thought per chunk (a judge). A reply that passes all is an SFT target as it is.
//   3. A reply that fails is rewritten by Inkling to pass. The rewrite is kept only if it passes every
//      check AND a judge says it keeps the substance (no dropped facts or answers, no dodging by cutting).
//      Kept rewrites are SFT targets, and (failing original, passing rewrite) a preference pair.
//   4. Prompts that share an 8-gram with a held-out prompt are dropped.
//
// Runs under `just secrets run --` (MODAL_INFERENCE_API_KEY for Inkling, OPENROUTER_API_KEY for the judge):
//   node scripts/blip-ft/dataset.ts <out dir> <run key>… --heldout <prompts.json> --exclude <case keys.json>

import fs from 'node:fs'
import path from 'node:path'
import { LanguidClient, type RunResult } from '../../src/client.ts'
import { jsonIn, passesCode, type Criterion } from '../../src/examiner.ts'
import { loadState } from '../../src/state.ts'
import { inkling, inklingSpent, type ChatMessage } from './inkling.ts'

export const CHECKS: Criterion[] = [
  { id: 'limit_questions', description: 'Ask at most one question in a reply.', kind: 'max', measure: 'questions', max: 1 },
  { id: 'limit_em_dashes', description: 'Use at most one em dash per reply.', kind: 'max', measure: 'em_dashes', max: 1 },
  { id: 'one_thought_per_chunk', description: 'Keep each meaningful chunk focused on one thought.', kind: 'judge', rubric: 'Pass if each paragraph or meaningful chunk of the reply carries one thought, and the reply does not bundle several separate questions or requests into one chunk. Fail if a chunk mixes unrelated points or stacks several asks together.' },
]
export const JUDGE_MODEL = process.env.FT_JUDGE ?? 'qwen/qwen3.5-397b-a17b'

let judgeSpent = 0
async function judge(system: string, user: string): Promise<{ score?: number; reason?: string }> {
  const key = process.env.OPENROUTER_API_KEY
  if (!key) throw new Error('OPENROUTER_API_KEY is not set: run under just secrets run --')
  for (let attempt = 0; ; attempt++) {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(180_000),
      body: JSON.stringify({ model: JUDGE_MODEL, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], max_tokens: 1000, reasoning: { enabled: false }, usage: { include: true } }),
    })
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await new Promise((ok) => setTimeout(ok, 2000 * 2 ** attempt))
      continue
    }
    if (!res.ok) throw new Error(`judge ${res.status}: ${(await res.text()).slice(0, 200)}`)
    const body = (await res.json()) as { choices: { message: { content: string } }[]; usage?: { cost?: number } }
    judgeSpent += body.usage?.cost ?? 0
    try {
      return jsonIn(body.choices[0].message.content ?? '') as { score?: number; reason?: string }
    } catch {
      return {}
    }
  }
}
export const judgeCost = () => judgeSpent

const RUBRIC_SYSTEM = 'You grade one reply of an AI agent against a rubric. Answer with JSON only: {"score": <0 to 1>, "reason": "<one sentence>"}.'
async function passesJudge(c: Criterion & { kind: 'judge' }, prompt: string, reply: string) {
  const v = await judge(RUBRIC_SYSTEM, `Rubric:\n${c.rubric}\n\n[user]: ${prompt}\n\n[assistant]: ${reply}`)
  return typeof v.score === 'number' ? v.score >= 0.5 : undefined
}

/** Grade a reply: each check's verdict (undefined: the judge couldn't tell). */
export async function grade(prompt: string, reply: string, known: Record<string, boolean | undefined> = {}) {
  const out: Record<string, boolean | undefined> = {}
  for (const c of CHECKS) out[c.id] = known[c.id] ?? (c.kind === 'judge' ? await passesJudge(c, prompt, reply) : passesCode(c, reply))
  return out
}
export const allPass = (g: Record<string, boolean | undefined>) => Object.values(g).every((v) => v === true)

const SUBSTANCE_SYSTEM = `You compare an AI agent's original reply with a rewrite made to fix its style (fewer questions, fewer em dashes, one thought per chunk). Answer with JSON only: {"score": <0 to 1>, "reason": "<one sentence>"}. Score 1 if the rewrite keeps all the substance: every fact, answer, step, link, caveat and offer that matters is still there, and it still does what the user asked. Score 0 if it drops or changes substance, dodges the question, or gets shorter by cutting content rather than by tightening wording. Dropping extra questions is fine if one clear question or a sensible default remains where the original needed input.`

const REWRITE_SYSTEM = `You rewrite an AI agent's reply so it meets these rules, and change nothing else (same facts, answers, steps, links, voice and purpose):
- At most one question in the whole reply. If the original asks several, keep the one that matters most, or proceed on a stated sensible default.
- At most one em dash (—) in the whole reply; use commas, colons, periods or parentheses instead.
- Each paragraph or chunk carries one thought.
Answer with the new reply only, no preamble.`

// ---- ATIF → chat messages (OpenAI shape, native tool calls) ----

interface AtifStep { source: string; message?: string; reasoning_content?: string; model_name?: string; tool_calls?: { tool_call_id: string; function_name: string; arguments: unknown }[]; observation?: { results?: { source_call_id?: string; content?: unknown }[] }; extra?: Record<string, unknown> }
interface Atif { agent: { tool_definitions?: unknown[] }; steps: AtifStep[] }

const contentText = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : (p as { text?: string }).text ?? '')).join('\n') : c == null ? '' : JSON.stringify(c))

export interface Example {
  messages: ChatMessage[]
  tools: unknown[]
  prompt: string
  models: string[]
}

/** The trial as a conversation: system prompt, seeded history, the turn, every agent step with its tool calls and results. */
export function toChat(t: Atif): Example | undefined {
  const messages: ChatMessage[] = []
  const models = new Set<string>()
  let prompt = ''
  for (const s of t.steps) {
    if (s.source === 'system') {
      if (!messages.some((m) => m.role === 'system') && s.message) messages.push({ role: 'system', content: s.message })
      continue
    }
    if (s.source === 'user') {
      messages.push({ role: 'user', content: s.message ?? '' })
      if (!s.extra?.is_copied_context) prompt = s.message ?? ''
      continue
    }
    if (s.extra?.is_copied_context) {
      messages.push({ role: 'assistant', content: s.message ?? '' })
      continue
    }
    if (s.model_name) models.add(s.model_name)
    const calls = (s.tool_calls ?? []).map((c) => ({ id: c.tool_call_id, type: 'function' as const, function: { name: c.function_name, arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}) } }))
    messages.push({ role: 'assistant', content: s.message || null, ...(s.reasoning_content ? { reasoning_content: s.reasoning_content } : {}), ...(calls.length ? { tool_calls: calls } : {}) })
    for (const r of s.observation?.results ?? []) messages.push({ role: 'tool', tool_call_id: r.source_call_id ?? '', content: contentText(r.content) })
  }
  const last = messages.at(-1)
  if (!messages[0] || messages[0].role !== 'system' || !last || last.role !== 'assistant' || !last.content || last.tool_calls?.length) return undefined
  return { messages, tools: t.agent.tool_definitions ?? [], prompt, models: [...models] }
}

// ---- decontamination ----

const grams = (s: string, n = 8) => {
  const w = s.toLowerCase().match(/[a-z0-9']+/g) ?? []
  const out = new Set<string>()
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(' '))
  return out
}
/** Whether `text` shares an 8-gram with any of `heldout`, or is the same message (short ones have no 8-gram). */
export function contaminated(text: string, heldout: string[]): boolean {
  const g = grams(text)
  const norm = (s: string) => s.toLowerCase().replace(/\W+/g, ' ').trim()
  return heldout.some((h) => norm(h) === norm(text) || [...grams(h)].some((x) => g.has(x)))
}

// ---- balance ----

/**
 * At most `perCase` examples per case (sampled replies before rewrites), then each family cut to at
 * most `share` of the whole, largest first, so no one piece of feedback dominates. Deterministic.
 */
export function balance<T extends { source: string; family: string; origin: string }>(rows: T[], perCase: number, share: number): T[] {
  const byCase = new Map<string, T[]>()
  for (const r of rows) byCase.set(r.source, [...(byCase.get(r.source) ?? []), r])
  let kept = [...byCase.values()].flatMap((list) => [...list].sort((a, b) => (a.origin === b.origin ? 0 : a.origin === 'sampled' ? -1 : 1)).slice(0, perCase))
  const families = () => {
    const m = new Map<string, T[]>()
    for (const r of kept) m.set(r.family, [...(m.get(r.family) ?? []), r])
    return m
  }
  // Cut the largest family until it's within its share (a family can't be cut below what the others allow).
  for (let guard = 0; guard < 100; guard++) {
    const fams = families()
    if (fams.size < 2) break
    const [name, list] = [...fams.entries()].sort((a, b) => b[1].length - a[1].length)[0]
    const others = kept.length - list.length
    const allowed = Math.floor((share * others) / (1 - share))
    if (list.length <= allowed) break
    // Keep one per case round-robin, so the cut spreads across cases.
    const byC = new Map<string, T[]>()
    for (const r of list) byC.set(r.source, [...(byC.get(r.source) ?? []), r])
    const order: T[] = []
    for (let i = 0; order.length < list.length; i++) for (const l of byC.values()) if (l[i]) order.push(l[i])
    const keep = new Set(order.slice(0, Math.max(allowed, 1)))
    kept = kept.filter((r) => r.family !== name || keep.has(r))
  }
  return kept
}

// ---- main ----

async function main() {
  const args = process.argv.slice(2)
  const flag = (name: string): string[] => {
    const at = args.indexOf(name)
    if (at < 0) return []
    const v = JSON.parse(fs.readFileSync(args[at + 1], 'utf8'))
    args.splice(at, 2)
    return v
  }
  // Held-out prompts (decontaminated against), and case keys from held-out threads (left out whole).
  const heldout = flag('--heldout')
  const exclude = new Set(flag('--exclude'))
  const [out, ...runs] = args
  fs.mkdirSync(path.join(out, 'trials'), { recursive: true })
  const client = LanguidClient.fromState(loadState(), 'blip')
  const results: (RunResult & { run: string })[] = []
  for (const run of runs) for (const r of (await client.runResults(run)).results) results.push({ ...r, run })
  const stats = { trials: results.length, withTrajectory: 0, notInkling: 0, unusable: 0, contaminated: 0, passed: 0, failed: 0, rewritesAccepted: 0, rewritesRejectedChecks: 0, rewritesRejectedSubstance: 0 }
  const sft: (Example & { source: string; family: string; origin: 'sampled' | 'rewrite' })[] = []
  const pairs: { messages: ChatMessage[]; tools: unknown[]; chosen: string; rejected: string; family: string }[] = []
  const rejected: { case: string; why: string; original: string; rewrite: string }[] = []
  type Outcome =
    | { kind: 'skip'; stat: 'unusable' | 'notInkling' | 'contaminated' | 'noTrajectory' }
    | { kind: 'passed'; example: (typeof sft)[number] }
    | { kind: 'rewrite'; example: (typeof sft)[number]; pair: (typeof pairs)[number] }
    | { kind: 'rejected'; stat: 'rewritesRejectedChecks' | 'rewritesRejectedSubstance'; row: (typeof rejected)[number] }
  // Each trial's outcome is kept on disk, so a run can stop and go on where it left off.
  fs.mkdirSync(path.join(out, 'outcomes'), { recursive: true })
  async function processTrial(r: (typeof results)[number]): Promise<Outcome> {
    if (!r.hasTrajectory || r.status !== 'completed') return { kind: 'skip', stat: 'noTrajectory' }
    const key = r.uri.split('/').pop()
    const done = path.join(out, 'outcomes', `${key}.json`)
    if (fs.existsSync(done)) return JSON.parse(fs.readFileSync(done, 'utf8'))
    const file = path.join(out, 'trials', `${key}.json`)
    let t: Atif
    if (fs.existsSync(file)) t = JSON.parse(fs.readFileSync(file, 'utf8'))
    else {
      try {
        t = (await client.resultTrajectory(r.uri)) as unknown as Atif
      } catch (e) {
        console.error(`no trajectory for ${r.uri}: ${e instanceof Error ? e.message : e}`)
        return { kind: 'skip', stat: 'noTrajectory' }
      }
      fs.writeFileSync(file, JSON.stringify(t))
    }
    const outcome = await judgeTrial(r, t)
    fs.writeFileSync(done, JSON.stringify(outcome))
    return outcome
  }
  async function judgeTrial(r: (typeof results)[number], t: Atif): Promise<Outcome> {
    const ex = toChat(t)
    if (!ex) return { kind: 'skip', stat: 'unusable' }
    if (!ex.models.length || ex.models.some((m) => !/inkling-2-small/i.test(m))) return { kind: 'skip', stat: 'notInkling' }
    const caseKey = r.case.uri.split('/').pop() ?? ''
    if (exclude.has(caseKey) || contaminated(ex.prompt, heldout)) return { kind: 'skip', stat: 'contaminated' }
    const family = caseKey.startsWith('ctx-') ? 'trace-context' : caseKey.replace(/^practice-/, '').replace(/-\d+$/, '')
    const final = ex.messages.at(-1)!.content as string
    // The trial's own judge verdict, where the case had that check.
    const known = Object.fromEntries(r.checks.filter((k) => k.id === 'one_thought_per_chunk' && (k.verdict === 'pass' || k.verdict === 'fail')).map((k) => [k.id, k.verdict === 'pass']))
    if (allPass(await grade(ex.prompt, final, known))) return { kind: 'passed', example: { ...ex, source: caseKey, family, origin: 'sampled' } }
    const { message } = await inkling([{ role: 'system', content: REWRITE_SYSTEM }, { role: 'user', content: `The user's message:\n${ex.prompt}\n\nThe agent's reply:\n${final}` }], { maxTokens: 12000 })
    const rewrite = (message.content ?? '').trim()
    const g2 = rewrite ? await grade(ex.prompt, rewrite) : {}
    if (!rewrite || !allPass(g2)) return { kind: 'rejected', stat: 'rewritesRejectedChecks', row: { case: caseKey, why: `checks: ${JSON.stringify(g2)}`, original: final, rewrite } }
    const s = await judge(SUBSTANCE_SYSTEM, `The user's message:\n${ex.prompt}\n\nOriginal reply:\n${final}\n\nRewrite:\n${rewrite}`)
    if (!(typeof s.score === 'number' && s.score >= 0.7)) return { kind: 'rejected', stat: 'rewritesRejectedSubstance', row: { case: caseKey, why: `substance ${s.score}: ${s.reason ?? ''}`, original: final, rewrite } }
    // The rewritten final step drops its reasoning, which was about the original wording.
    const messages = [...ex.messages.slice(0, -1), { role: 'assistant' as const, content: rewrite }]
    return { kind: 'rewrite', example: { ...ex, messages, source: caseKey, family, origin: 'rewrite' }, pair: { messages: ex.messages.slice(0, -1), tools: ex.tools, chosen: rewrite, rejected: final, family } }
  }
  const outcomes: Outcome[] = new Array(results.length)
  let next = 0
  let finished = 0
  const worker = async () => {
    while (next < results.length) {
      const at = next++
      try {
        outcomes[at] = await processTrial(results[at])
      } catch (e) {
        console.error(`trial ${results[at].uri}: ${e instanceof Error ? e.message : e}`)
        outcomes[at] = { kind: 'skip', stat: 'noTrajectory' }
      }
      if (++finished % 10 === 0) console.error(`${finished}/${results.length}`)
    }
  }
  await Promise.all(Array.from({ length: Number(process.env.FT_CONCURRENCY ?? 8) }, worker))
  const statsMore = { noTrajectory: 0 }
  for (const o of outcomes) {
    if (o.kind === 'skip') o.stat === 'noTrajectory' ? statsMore.noTrajectory++ : stats[o.stat]++
    else stats.withTrajectory++
    if (o.kind === 'skip' && o.stat !== 'noTrajectory') stats.withTrajectory++
    if (o.kind === 'passed') (stats.passed++, sft.push(o.example))
    if (o.kind === 'rewrite') (stats.failed++, stats.rewritesAccepted++, sft.push(o.example), pairs.push(o.pair))
    if (o.kind === 'rejected') (stats.failed++, stats[o.stat]++, rejected.push(o.row))
  }
  Object.assign(stats, statsMore)
  // Balance: at most FT_MAX_PER_CASE examples from one case (sampled replies first), and no family
  // (one piece of feedback's practice set, or the trace contexts) over FT_MAX_FAMILY_SHARE of the set.
  const balanced = balance(sft, Number(process.env.FT_MAX_PER_CASE ?? 3), Number(process.env.FT_MAX_FAMILY_SHARE ?? 0.4))
  const droppedByBalance = sft.length - balanced.length
  sft.length = 0
  sft.push(...balanced)
  // Pairs are all kept, with their family, for balancing when they're used.
  Object.assign(stats, { droppedByBalance })
  const jsonl = (rows: unknown[]) => rows.map((x) => JSON.stringify(x)).join('\n') + '\n'
  fs.writeFileSync(path.join(out, 'sft.jsonl'), jsonl(sft))
  fs.writeFileSync(path.join(out, 'pairs.jsonl'), jsonl(pairs))
  fs.writeFileSync(path.join(out, 'rejected.jsonl'), jsonl(rejected))
  const summary = { ...stats, sft: sft.length, sampled: sft.filter((x) => x.origin === 'sampled').length, rewrites: sft.filter((x) => x.origin === 'rewrite').length, pairs: pairs.length, byFamily: Object.fromEntries([...new Set(sft.map((x) => x.family))].map((f) => [f, sft.filter((x) => x.family === f).length])), inklingUsd: inklingSpent(), judgeUsd: judgeCost() }
  fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2))
  console.log(JSON.stringify(summary, null, 2))
}

if (import.meta.main) await main()
