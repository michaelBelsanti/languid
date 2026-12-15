// The community eval suite (evals/README.md) for training: evals/cases ships in the service's image, split by file
// name (src/eval-split.ts). An agent with Train on the community suite on (config evals.community) gets
//   - the held-out split added to its training gate (trainingGateCases): a checkpoint is promoted only if it holds
//     up on those cases too, next to the agent's own;
//   - the train split's good examples (evals/examples) in its training data (communityExamples), never a held-out case.
// The same cases are published as public records with an ai.languid.eval.suite (scripts/eval-publish.ts), so anyone
// can run them with `languid eval run --suite`; publishing reads only evals/, which is public, and runs nothing.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { readExamples, type Example } from './eval-examples.ts'
import { renderInbound } from './eval-fixtures.ts'
import { splitOf, type Split } from './eval-split.ts'
import { gateCases, readCaseFiles, type CaseRef, type EvalCase, type Readers } from './evals.ts'
import type { ChatMessage } from './atif-chat.ts'
import { NSID } from './records.ts'
import type { AgentEntry } from './state.ts'
import { CALL_INTENTION_GUIDANCE, specByName } from './tools.ts'
import { processEnv } from './config.ts'

const ROOT = path.resolve(import.meta.dirname, '..', 'evals')
/** The suite's record key in its publisher's repo. */
export const SUITE_RKEY = 'community'
export const SUITE_NAME = 'Languid community suite'

/** Whose repo the published suite is in: LANGUID_COMMUNITY_DID, else the Languid account (LANGUID_BRAND_DID). */
export const communityPublisher = (env: NodeJS.ProcessEnv = processEnv()) => (env.LANGUID_COMMUNITY_DID || env.LANGUID_BRAND_DID || '').trim() || undefined

/** Whether an agent trains on the community suite (gate and data). Off unless its owner turns it on. */
export const communityOn = (config: { evals?: { community?: boolean } } | undefined) => config?.evals?.community === true

/**
 * A content address for a case as it ships: CIDv1, raw codec, SHA-256 of its JSON. A run's results pin what ran by it
 * (the published record's own CID is its DAG-CBOR one, which the PDS works out).
 */
export function caseCid(value: unknown): string {
  const digest = crypto.createHash('sha256').update(JSON.stringify(value)).digest()
  const bytes = Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), digest])
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567'
  let bits = 0
  let value32 = 0
  let out = ''
  for (const b of bytes) {
    value32 = (value32 << 8) | b
    bits += 8
    while (bits >= 5) {
      out += alphabet[(value32 >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += alphabet[(value32 << (5 - bits)) & 31]
  return `b${out}`
}

let loaded: { rkey: string; value: EvalCase & Record<string, unknown> }[] | undefined
/** Every case in evals/cases, read once. */
export function communityFiles(dir = path.join(ROOT, 'cases')) {
  if (dir !== path.join(ROOT, 'cases')) return readCaseFiles([dir])
  loaded ??= fs.existsSync(dir) ? readCaseFiles([dir]) : []
  return loaded
}

/** The community cases in a split, as cases to run: at their published URI, pinned by caseCid. */
export function communityCases(split: Split | 'all', publisher = communityPublisher() ?? 'did:web:languid.ai', dir?: string): CaseRef[] {
  return communityFiles(dir)
    .filter((f) => split === 'all' || splitOf(f.rkey) === split)
    .map((f) => ({ uri: `at://${publisher}/${NSID.evalCase}/${f.rkey}`, cid: caseCid(f.value), rkey: f.rkey, author: 'community' as const, value: f.value }))
}

/** What a checkpoint is gated on: the agent's own gated and held-out cases, and with the community suite on, its held-out split. */
export async function trainingGateCases(readers: Readers, entry: AgentEntry, config: { evals?: { community?: boolean } } | undefined): Promise<CaseRef[]> {
  const own = await gateCases(readers, entry)
  return communityOn(config) ? [...own, ...communityCases('holdout')] : own
}

// ---------------------------------------------------------------------------------------------
// Training data from the train split

type ToolDef = { type: 'function'; function: { name: string; description: string; parameters: unknown } }

/** An example the trainer reads (train-dataset.ts SftExample's shape). */
export interface CommunityExample {
  messages: ChatMessage[]
  tools: ToolDef[]
  thread: string
  wakes: string[]
}

/** A preference pair: the same prompt, a good continuation and a bad one (for DPO-style training). */
export interface CommunityPair {
  case: string
  prompt: ChatMessage[]
  chosen: ChatMessage[]
  rejected: ChatMessage[]
  tools: ToolDef[]
}

const ME = { name: 'Agent', did: 'did:plc:communityagent00000000000', owner: 'did:plc:communityowner00000000000' }
/** Fixed time for rendered inbound turns, so the data is the same every build. */
const AT = Date.parse('2026-12-01T12:00:00Z')

/** Nested XRPC methods (NSIDs) were called inside a script, not by the model. */
const isNested = (name: string) => name.includes('.')

/**
 * A real tool without call_intention: the examples were written without it, and data should never call a tool against
 * its own schema. The agent's own history still teaches it.
 */
function withoutIntention(name: string, description: string, parameters: unknown): ToolDef {
  const p = (parameters ?? { type: 'object', properties: {} }) as { properties?: Record<string, unknown>; required?: string[] }
  const { call_intention: _c, ...properties } = p.properties ?? {}
  const required = p.required?.filter((r) => r !== 'call_intention')
  return { type: 'function', function: { name, description: description.replace(CALL_INTENTION_GUIDANCE, '').trim(), parameters: { ...p, properties, ...(required ? { required } : {}) } } }
}

/** The case's tools, as the trainer reads them: its fixtures, and every real tool its example calls. */
function toolsFor(c: EvalCase, ex: Example): ToolDef[] | undefined {
  const defs = new Map<string, ToolDef>()
  const real = (name: string) => {
    const s = specByName.get(name)
    return s ? withoutIntention(name, s.description, s.parameters) : undefined
  }
  for (const f of [...(c.fixtures?.tools ?? []), ...c.steps.flatMap((s) => s.fixtures?.tools ?? [])]) {
    const r = real(f.name)
    const def = f.description !== undefined || f.parameters ? withoutIntention(f.name, f.description ?? r?.function.description ?? '', f.parameters ?? r?.function.parameters) : r
    if (def) defs.set(f.name, def)
  }
  for (const k of ex.steps.flatMap((s) => s.toolCalls ?? [])) {
    if (isNested(k.name) || defs.has(k.name)) continue
    const r = real(k.name)
    if (!r) return undefined
    defs.set(k.name, r)
  }
  return [...defs.values()]
}

/** A step's user message: the owner's turns, or an inbound message rendered as production renders it. */
function userText(step: EvalCase['steps'][number]): string | undefined {
  if (step.turns?.length) return step.turns.join('\n\n')
  if (step.inbound?.length) return step.inbound.map((t) => renderInbound(t, ME, AT).text).join('\n\n')
  return undefined
}

/**
 * One example step as the model's messages: each call and its result in turn (a later call may depend on an earlier
 * result), then its reply. Undefined when a call has no result.
 */
function stepMessages(s: Example['steps'][number], key: string): ChatMessage[] | undefined {
  const calls = (s.toolCalls ?? []).filter((k) => !isNested(k.name))
  if (calls.some((k) => k.result === undefined)) return undefined
  const out: ChatMessage[] = []
  calls.forEach((k, n) => {
    const id = `${key}-${n}`
    out.push({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: k.name, arguments: JSON.stringify(k.args) } }] }, { role: 'tool', tool_call_id: id, content: k.result! })
  })
  out.push({ role: 'assistant', content: s.reply ?? '' })
  return out
}

/**
 * Whether a case can be trained on as chat: every step is a message (no Machine runs), and nothing the model would
 * need is out of sight (seeded records, generated history).
 */
const chatCase = (c: EvalCase) => !c.seed?.length && !c.history?.length && c.steps.every((s) => !s.machine && userText(s) !== undefined)

/** A whole example as a conversation after the system prompt. */
function conversation(c: EvalCase, ex: Example, key: string): ChatMessage[] | undefined {
  const out: ChatMessage[] = []
  for (const [i, s] of ex.steps.entries()) {
    const text = userText(c.steps[i]!)
    const got = stepMessages(s, `${key}-${i}`)
    if (text === undefined || !got) return undefined
    out.push({ role: 'user', content: text }, ...got)
  }
  return out
}

/** The train split's good examples as training examples, after the agent's system prompt. Never a held-out case. */
export function communityExamples(systemPrompt: string, o: { casesDir?: string; examplesDir?: string } = {}): CommunityExample[] {
  const out: CommunityExample[] = []
  const examplesDir = o.examplesDir ?? path.join(ROOT, 'examples')
  for (const f of communityFiles(o.casesDir)) {
    if (splitOf(f.rkey) !== 'train' || !chatCase(f.value)) continue
    const file = path.join(examplesDir, `${f.rkey}.json`)
    if (!fs.existsSync(file)) continue
    for (const [n, ex] of readExamples(file).good.entries()) {
      const tools = toolsFor(f.value, ex)
      const conv = tools && conversation(f.value, ex, `${f.rkey}-${n}`)
      if (!conv) continue
      out.push({ messages: [{ role: 'system', content: systemPrompt }, ...conv], tools, thread: `community:${f.rkey}`, wakes: [] })
    }
  }
  return out
}

/**
 * Preference pairs from the train split: each bad example against a good one, on the first step where they part
 * (the steps before are the shared prompt). Never a held-out case.
 */
export function communityPairs(systemPrompt: string, o: { casesDir?: string; examplesDir?: string } = {}): CommunityPair[] {
  const out: CommunityPair[] = []
  const examplesDir = o.examplesDir ?? path.join(ROOT, 'examples')
  for (const f of communityFiles(o.casesDir)) {
    if (splitOf(f.rkey) !== 'train' || !chatCase(f.value)) continue
    const file = path.join(examplesDir, `${f.rkey}.json`)
    if (!fs.existsSync(file)) continue
    const ex = readExamples(file)
    const good = ex.good[0]
    if (!good) continue
    for (const [n, bad] of ex.bad.entries()) {
      const tools = toolsFor(f.value, good)
      const badTools = toolsFor(f.value, bad)
      if (!tools || !badTools) continue
      for (const d of badTools) if (!tools.some((t) => t.function.name === d.function.name)) tools.push(d)
      // The bad run goes wrong on its last step; the good run's steps before it are the prompt.
      const at = bad.steps.length - 1
      const before = conversation(f.value, { why: '', steps: good.steps.slice(0, at) }, `${f.rkey}-p`)
      const text = userText(f.value.steps[at]!)
      const chosen = stepMessages(good.steps[at]!, `${f.rkey}-g${n}`)
      const rejected = stepMessages(bad.steps[at]!, `${f.rkey}-b${n}`)
      if (!before || text === undefined || !chosen || !rejected) continue
      out.push({ case: f.rkey, prompt: [{ role: 'system', content: systemPrompt }, ...before, { role: 'user', content: text }], chosen, rejected, tools })
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Publishing

/** The suite record for these cases at their published CIDs: train cases in `cases`, the held-out split in `holdout`. */
export function suiteRecord(publisher: string, cids: Map<string, string>, files = communityFiles()) {
  const ref = (rkey: string) => ({ $type: 'com.atproto.repo.strongRef', uri: `at://${publisher}/${NSID.evalCase}/${rkey}`, cid: cids.get(rkey)! })
  const sorted = [...files].sort((a, b) => (a.rkey < b.rkey ? -1 : 1))
  const version = crypto.createHash('sha256').update(sorted.map((f) => `${f.rkey}@${cids.get(f.rkey)}`).join('\n')).digest('hex').slice(0, 12)
  return {
    $type: NSID.evalSuite,
    name: SUITE_NAME,
    version,
    description: 'Agent behaviour on Languid, maintained by pull request: harness and tool use, stopping, honest reports, neutral tone. Held-out cases are chosen by a hash of the file name (src/eval-split.ts). Source: evals/ in the languid repository.',
    cases: sorted.filter((f) => splitOf(f.rkey) === 'train').map((f) => ref(f.rkey)),
    holdout: sorted.filter((f) => splitOf(f.rkey) === 'holdout').map((f) => ref(f.rkey)),
    trials: 3,
    createdAt: new Date().toISOString(),
  }
}
