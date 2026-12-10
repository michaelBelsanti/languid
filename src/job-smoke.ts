// One eval trial through the job worker's code (src/job-worker.ts runTrialJob) on a stand-in model: the agent
// appends to a block, then answers; the case checks the block. No service and no network. Run by the job image's
// smoke function (infra/modal/jobs.py) and by test/remote-jobs.test.ts.

import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai'
import { runTrialJob, type TrialPayload } from './job-worker.ts'

const DEFS = 'ai.languid.eval.defs'
const OWNER = 'did:plc:smokeowner'
const AGENT = 'did:plc:smokeagent'
export const SMOKE_SPACE = `at://${OWNER}/space/ai.languid.space.agent/smoke.eval.x`
export const SMOKE_MODEL: Model<Api> = { id: 'smoke-1', name: 'Smoke', api: 'openai-completions', provider: 'smoke', baseUrl: 'http://127.0.0.1:9', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 4096 } as Model<Api>

const reply = (content: AssistantMessage['content'], stopReason: AssistantMessage['stopReason']): AssistantMessage => ({
  role: 'assistant',
  content,
  api: SMOKE_MODEL.api,
  provider: SMOKE_MODEL.provider,
  model: SMOKE_MODEL.id,
  stopReason,
  usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  timestamp: Date.now(),
})

export function smokePayload(): TrialPayload {
  const at = '2026-12-10T00:00:00.000Z'
  return {
    entry: { name: 'smoke', owner: OWNER, space: SMOKE_SPACE, agent: { did: AGENT, handle: 'smoke.test', password: '' } },
    pds: 'http://127.0.0.1:9',
    records: [
      { collection: 'ai.languid.agent.config', rkey: 'self', value: { $type: 'ai.languid.agent.config', provider: SMOKE_MODEL.provider, model: SMOKE_MODEL.id, systemPrompt: 'You are a test agent.', createdAt: at } },
      { collection: 'ai.languid.memory.block', rkey: 'notes', value: { $type: 'ai.languid.memory.block', label: 'notes', description: 'Notes', value: '', limit: 5000, readOnly: false, pinned: true, updatedAt: at } },
    ],
    case: {
      name: 'smoke',
      steps: [
        {
          turns: ['Note that the sky is green.'],
          checks: [{ id: 'noted', grader: { $type: `${DEFS}#recordCheck`, collection: 'ai.languid.memory.block', rkey: 'notes', path: '/value', op: 'contains', text: 'green' } }],
        },
      ],
      createdAt: at,
    } as never,
    models: [SMOKE_MODEL],
  }
}

/** A stand-in for the service's side of the job's calls: two replies, a block_append and then text. */
export function smokeHost() {
  let n = 0
  const seen: string[] = []
  const call = async (op: string, args: unknown) => {
    seen.push(op)
    if (op !== 'model') throw new Error(`unexpected call ${op}`)
    const a = args as { model: { provider: string; id: string } }
    if (a.model.provider !== SMOKE_MODEL.provider) throw new Error(`unexpected model ${a.model.provider}`)
    n++
    if (n === 1) return reply([{ type: 'toolCall', id: 'c1', name: 'block_append', arguments: { call_intention: 'note it', label: 'notes', text: 'The sky is green.' } }], 'toolUse')
    return reply([{ type: 'text', text: 'Noted.' }], 'stop')
  }
  return { call, seen }
}

if (import.meta.main) {
  const host = smokeHost()
  const outcome = await runTrialJob(smokePayload(), host.call)
  console.log(JSON.stringify({ status: outcome.status, passed: outcome.passed, checks: outcome.checks.map((c) => `${c.id}:${c.verdict}`), calls: host.seen.length, node: process.version }))
  if (!outcome.passed) process.exit(1)
}
