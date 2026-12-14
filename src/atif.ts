// A thread as an ATIF trajectory (Harbor's Agent Trajectory Interchange Format, v1.8:
// https://github.com/harbor-framework/harbor/blob/main/rfcs/0001-trajectory-format.md), for
// training and analysis tools that read Harbor trajectories. Pure: the caller gathers the records
// and the snapshot blobs (store.ts trajectorySource) and this turns them into JSON.
//
// One assistant message record is one model call, so it is one agent step. Its tool calls and
// their results are the step's tool_calls and observation. The system prompt and tools are the
// ones that call saw (src/trace.ts), emitted as a system step at the start and again whenever
// they change; a message from before snapshots were kept gets today's prompt, marked
// extra.reconstructed. A compaction is a system step carrying the summary, marked
// extra.context_management {type: compaction, boundary: replace}, followed by copies of the
// messages it kept (is_copied_context), so each segment from a boundary on is the exact context.
// Task threads are embedded as subagent_trajectories, linked from the task call's result.
// Everything Languid knows beyond ATIF (decisions, approvals, runs, cost charged, hashes, env)
// goes in `extra`.

import { redactDeep } from './redact.ts'
import { withoutRubric } from './graders.ts'
import type { ApprovalRequest, Message, Summary, Thread, ToolApproval, ToolCall, ToolResult, Wakeup } from './records.ts'
import type { RunRecord } from './runs.ts'
import type { SpaceRecord } from './atproto/space.ts'
import { transcriptKey } from './work.ts'

export const ATIF_VERSION = 'ATIF-v1.8'

type Rec<T> = SpaceRecord<T>
type StepBody = Omit<AtifStep, 'step_id'>

/** Everything a trajectory is made from. Lists may hold other threads' records too. */
export interface AtifSource {
  agent: { name: string; did?: string; version?: string }
  threads: Rec<Thread>[]
  messages: Rec<Message>[]
  calls: Rec<ToolCall>[]
  results: Rec<ToolResult>[]
  summaries: Rec<Summary>[]
  wakeups?: Rec<Wakeup>[]
  runs?: Rec<RunRecord>[]
  approvalRequests?: Rec<ApprovalRequest>[]
  approvals?: Rec<ToolApproval>[]
  /** ai.languid.eval.case records: those saved from a reply ("Send feedback") are joined to it. */
  evalCases?: Rec<{ origin?: { message?: { uri?: string }; verdict?: string; note?: string } }>[]
  /** Snapshot blobs by CID, parsed: { kind, value }. */
  snapshots: Map<string, { kind?: string; value?: unknown }>
  /** Today's system prompt, for messages from before snapshots were kept. */
  reconstructedSystem?: string
  /** Message rkeys that were copied in rather than produced (an eval trial's seed): marked is_copied_context. */
  copied?: Set<string>
}

export interface AtifToolCall {
  tool_call_id: string
  function_name: string
  arguments: Record<string, unknown>
  extra?: Record<string, unknown>
}

export interface AtifStep {
  step_id: number
  source: 'system' | 'user' | 'agent'
  message: string
  timestamp?: string
  model_name?: string
  reasoning_effort?: string
  reasoning_content?: string
  tool_calls?: AtifToolCall[]
  observation?: { results: { source_call_id?: string; content?: string; subagent_trajectory_ref?: { trajectory_id: string; session_id?: string }[]; extra?: Record<string, unknown> }[] }
  metrics?: { prompt_tokens?: number; completion_tokens?: number; cached_tokens?: number; cost_usd?: number; extra?: Record<string, unknown> }
  llm_call_count?: number
  is_copied_context?: boolean
  extra?: Record<string, unknown>
}

export interface AtifTrajectory {
  schema_version: string
  session_id?: string
  trajectory_id?: string
  agent: { name: string; version: string; model_name?: string; tool_definitions?: { type: 'function'; function: { name: string; description: string; parameters: unknown } }[]; extra?: Record<string, unknown> }
  steps: AtifStep[]
  notes?: string
  final_metrics?: { total_prompt_tokens: number; total_completion_tokens: number; total_cached_tokens: number; total_cost_usd: number; total_steps: number; extra?: Record<string, unknown> }
  subagent_trajectories?: AtifTrajectory[]
  extra?: Record<string, unknown>
}

const textOf = (parts: Message['parts']) => parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n')
const micros = (n: number | undefined) => (n ? n / 1_000_000 : 0)
/** Where an imported message came from (src/import/), for training and evals to include or leave out. */
const importedOf = (v: Message) => (v.imported ? prune({ source: v.imported.source, session: v.imported.session ?? v.imported.agent, id: v.imported.id }) : undefined)
const parseArgs = (json: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(json)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : { value: v }
  } catch {
    return { _unparsed: json }
  }
}
const prune = <T extends Record<string, unknown>>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length))) as T

/** The OpenAI function shape ATIF uses for tool definitions. */
export const openAiTool = (t: { name: string; description?: string; parameters?: unknown }) => ({ type: 'function' as const, function: { name: t.name, description: t.description ?? '', parameters: t.parameters ?? { type: 'object', properties: {} } } })

/**
 * The thread `thread` (an rkey) as a trajectory, with its task threads embedded. Throws if the
 * thread isn't in `src`.
 */
export function toAtif(src: AtifSource, thread: string): AtifTrajectory {
  const root = build(src, thread, new Set())
  // Task threads, at any depth, go in the root's list (trajectory_id is unique there).
  const flat: AtifTrajectory[] = []
  const walk = (t: AtifTrajectory) => {
    for (const c of t.subagent_trajectories ?? []) {
      flat.push(c)
      walk(c)
    }
    delete t.subagent_trajectories
  }
  walk(root)
  if (flat.length) root.subagent_trajectories = flat
  // Trajectories leave the owner's space (exports, training datasets sent to a trainer, eval
  // cases): no key pasted into a chat or echoed by a tool goes with them (src/redact.ts), and no rubric block a
  // rubric-aware agent was shown, so training sees behavior, never the rubric (src/graders.ts stripRubric).
  return withoutRubric(redactDeep(root))
}

function build(src: AtifSource, thread: string, seen: Set<string>): AtifTrajectory {
  seen.add(thread)
  const th = src.threads.find((t) => t.rkey === thread)
  if (!th) throw new Error(`no thread ${thread}`)
  const messages = src.messages
    .filter((m) => m.value.thread === thread)
    .map((m) => ({ m, key: transcriptKey(m) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((x) => x.m)
  const summaries = src.summaries.filter((s) => s.value.thread === thread).sort((a, b) => a.value.createdAt.localeCompare(b.value.createdAt))
  const wakeups = (src.wakeups ?? []).filter((w) => w.value.thread === thread).sort((a, b) => a.value.createdAt.localeCompare(b.value.createdAt))
  const runs = (src.runs ?? []).filter((r) => r.value.thread === thread)
  const callsOf = (rkey: string) => src.calls.filter((c) => c.value.message === rkey).sort((a, b) => a.value.index - b.value.index)
  const resultOf = (call: Rec<ToolCall>) => src.results.find((r) => r.value.call === call.rkey) ?? src.results.find((r) => r.value.thread === thread && r.value.callId === call.value.callId)
  const children = src.threads.filter((t) => t.value.parent?.thread === thread && !seen.has(t.rkey))
  const snap = (cid: string | undefined) => (cid ? src.snapshots.get(cid)?.value : undefined)

  const steps: AtifStep[] = []
  const subagents: AtifTrajectory[] = []
  const emitted = new Map<string, AtifStep>()
  const toolSnapshots: Record<string, unknown> = {}
  const permissionSnapshots: Record<string, unknown> = {}
  let systemSha: string | undefined
  let toolDefinitions: AtifTrajectory['agent']['tool_definitions']
  let model: string | undefined
  const push = (s: StepBody) => {
    const step = { step_id: steps.length + 1, ...s } as AtifStep
    steps.push(step)
    return step
  }

  const systemStep = (m: Rec<Message> | undefined, timestamp?: string) => {
    const c = m?.value.context
    const text = snap(c?.system?.blob.ref.$link)
    if (c?.system && typeof text === 'string') {
      if (c.system.sha256 === systemSha) return
      systemSha = c.system.sha256
      push(prune({ source: 'system' as const, message: text, timestamp, extra: prune({ system_sha256: c.system.sha256, tools_sha256: c.tools?.sha256 }) }))
      return
    }
    if (systemSha !== undefined || steps.some((s) => s.source === 'system')) return
    // Imported history (src/import/): the prompt it ran with when the source kept one, never today's Languid prompt.
    if (th.value.imported) {
      systemSha = 'imported'
      if (th.value.imported.system) push({ source: 'system', message: th.value.imported.system, ...(timestamp ? { timestamp } : {}), extra: { imported: true } })
      return
    }
    if (src.reconstructedSystem === undefined) return
    systemSha = 'reconstructed'
    push({ source: 'system', message: src.reconstructedSystem, ...(timestamp ? { timestamp } : {}), extra: { reconstructed: true } })
  }

  const noteTools = (m: Rec<Message>) => {
    const c = m.value.context
    const tools = snap(c?.tools?.blob.ref.$link)
    if (c?.tools && Array.isArray(tools)) {
      toolSnapshots[c.tools.sha256] ??= tools.map(openAiTool)
      toolDefinitions ??= toolSnapshots[c.tools.sha256] as AtifTrajectory['agent']['tool_definitions']
    }
    const perms = snap(c?.permissions?.blob.ref.$link)
    if (c?.permissions && perms !== undefined) permissionSnapshots[c.permissions.sha256] ??= perms
  }

  const runOf = (at: string) => runs.find((r) => r.value.startedAt <= at && at <= r.value.finishedAt)

  const agentStep = (m: Rec<Message>, copied: boolean): StepBody => {
    const v = m.value
    const thinking = v.parts.flatMap((p) => (p.type === 'thinking' && !p.redacted ? [p.thinking] : [])).join('\n')
    const calls = v.stopReason === 'error' || v.stopReason === 'aborted' ? [] : callsOf(m.rkey)
    const results: NonNullable<AtifStep['observation']>['results'] = []
    const toolCalls: AtifToolCall[] = calls.map((c) => {
      const request = (src.approvalRequests ?? []).find((r) => r.value.call.uri === c.uri && r.value.n === undefined)
      const answer = request && (src.approvals ?? []).find((a) => a.value.request.uri === request.uri)
      const r = resultOf(c)
      const child = children.find((t) => t.value.parent?.call === c.rkey)
      if (r || child) {
        const childId = child?.rkey
        results.push(prune({
          source_call_id: c.value.callId,
          content: r ? r.value.output : undefined,
          subagent_trajectory_ref: childId ? [{ trajectory_id: childId, session_id: childId }] : undefined,
          extra: r ? prune({ is_error: r.value.isError, started_at: r.value.startedAt, finished_at: r.value.finishedAt, computer: r.value.computer, decision: r.value.decision, nested_calls: r.value.nestedCalls?.length || undefined, record: r.uri }) : undefined,
        }))
      }
      return prune({
        tool_call_id: c.value.callId,
        function_name: c.value.tool,
        arguments: parseArgs(c.value.argumentsJson),
        extra: prune({
          record: c.uri,
          computer: c.value.assignedComputer,
          decision: r?.value.decision,
          approval: request ? prune({ asked_at: request.value.createdAt, approved: answer?.value.approved, by: answer?.value.by, via: answer?.value.via, answered_at: answer?.value.createdAt, always: answer?.value.always }) : undefined,
        }),
      })
    })
    const u = v.usage
    const stopped = v.stopReason === 'aborted'
    const run = runOf(v.createdAt)
    const cases = (src.evalCases ?? []).filter((e) => e.value?.origin?.message?.uri === m.uri)
    const name = v.provider && v.model ? `${v.provider}/${v.model}` : v.model
    if (name && !copied) model = name
    const extra = prune({
      record: m.uri,
      imported: importedOf(v),
      stop_reason: v.stopReason,
      error: v.errorMessage,
      request_started_at: v.requestStartedAt,
      latency_ms: v.latencyMs,
      system_sha256: v.context?.system?.sha256,
      tools_sha256: v.context?.tools?.sha256,
      permissions_sha256: v.context?.permissions?.sha256,
      env: v.context?.env,
      wakeup: v.wakeup?.uri,
      run: run ? prune({ record: run.uri, kind: run.value.kind, via: run.value.via, machine: run.value.machine, status: run.value.status }) : undefined,
      outcome: stopped || v.stopReason === 'error' || cases.length
        ? prune({ stopped: stopped || undefined, error: v.stopReason === 'error' || undefined, saved_as_eval: cases.length ? cases.map((e) => prune({ record: e.uri, verdict: e.value.origin?.verdict, note: e.value.origin?.note })) : undefined })
        : undefined,
    })
    return prune({
      source: 'agent' as const,
      message: textOf(v.parts),
      timestamp: v.createdAt,
      model_name: name,
      reasoning_effort: v.reasoningEffort && v.reasoningEffort !== 'off' ? v.reasoningEffort : undefined,
      reasoning_content: thinking || undefined,
      tool_calls: toolCalls.length ? toolCalls : undefined,
      observation: results.length ? { results } : undefined,
      metrics: copied || !u ? undefined : prune({
        prompt_tokens: u.input + u.cacheRead + u.cacheWrite,
        completion_tokens: u.output,
        cached_tokens: u.cacheRead,
        cost_usd: v.costUsdMicros !== undefined ? micros(v.costUsdMicros) : undefined,
        extra: prune({ cache_creation_input_tokens: u.cacheWrite || undefined, charged_usd: v.chargedUsdMicros !== undefined ? micros(v.chargedUsdMicros) : undefined }),
      }),
      llm_call_count: copied ? undefined : 1,
      is_copied_context: copied || undefined,
      extra,
    }) as StepBody
  }

  const userStep = (m: Rec<Message>, copied: boolean): StepBody => {
    const v = m.value
    const images = v.parts.filter((p) => p.type === 'image').length
    return prune({
      source: 'user' as const,
      message: textOf(v.parts),
      timestamp: v.createdAt,
      is_copied_context: copied || undefined,
      extra: prune({ record: m.uri, author: v.author, via: v.via, images: images || undefined, task_result: v.task, wakeup: v.wakeup?.uri, imported: importedOf(v) }),
    }) as StepBody
  }

  const stepFor = (m: Rec<Message>, copied: boolean) => (m.value.role === 'assistant' ? agentStep(m, copied) : userStep(m, copied))

  // The system prompt the first call saw, before anything else.
  const firstReply = messages.find((m) => m.value.role === 'assistant' && m.value.context?.system) ?? messages.find((m) => m.value.role === 'assistant')
  systemStep(firstReply, th.value.createdAt)
  let w = 0
  let s = 0
  const flushBefore = (at: string | undefined) => {
    for (; w < wakeups.length && (at === undefined || wakeups[w].value.createdAt <= at); w++) {
      const x = wakeups[w].value
      push(prune({ source: 'user' as const, message: x.prompt, timestamp: x.createdAt, extra: prune({ record: wakeups[w].uri, wakeup: x.kind, scope: x.scope, source: x.source.uri, subject: x.subject?.uri, automated: true }) }))
    }
    for (; s < summaries.length && (at === undefined || summaries[s].value.createdAt <= at); s++) {
      const x = summaries[s]
      push({
        source: 'system',
        message: x.value.summary,
        timestamp: x.value.createdAt,
        extra: { record: x.uri, context_management: prune({ type: 'compaction', boundary: 'replace', trigger: x.value.trigger, first_kept: x.value.firstKept, message_count: x.value.messageCount, tokens_before: x.value.tokensBefore, model: `${x.value.provider}/${x.value.model}` }) },
      })
      // What the summary kept verbatim, copied after it: the context from this boundary on is complete.
      for (const m of messages) {
        if (m.rkey < x.value.firstKept || !emitted.has(m.rkey) || m.value.stopReason === 'error' || m.value.stopReason === 'aborted') continue
        push(stepFor(m, true))
      }
    }
  }
  for (const m of messages) {
    flushBefore(m.value.createdAt)
    if (m.value.role === 'assistant') {
      systemStep(m, m.value.requestStartedAt ?? m.value.createdAt)
      noteTools(m)
      // The context update its request sent last (src/prompt-context.ts): a user turn from languid, right before the reply.
      const update = m.value.context?.update
      if (update && src.copied?.has(m.rkey) !== true) push(prune({ source: 'user' as const, message: update, timestamp: m.value.requestStartedAt ?? m.value.createdAt, extra: { context_update: true, automated: true } }))
    }
    const step = push(stepFor(m, src.copied?.has(m.rkey) === true))
    emitted.set(m.rkey, step)
  }
  flushBefore(undefined)

  for (const c of children) subagents.push(build(src, c.rkey, seen))

  const own = steps.filter((x) => x.source === 'agent' && !x.is_copied_context)
  const sum = (f: (x: AtifStep) => number | undefined) => own.reduce((a, x) => a + (f(x) ?? 0), 0)
  const charged = messages.reduce((a, m) => a + (m.value.chargedUsdMicros ?? 0), 0)
  return prune({
    schema_version: ATIF_VERSION,
    session_id: thread,
    trajectory_id: thread,
    agent: prune({
      name: 'languid',
      version: src.agent.version ?? 'unknown',
      model_name: model,
      tool_definitions: toolDefinitions,
      extra: prune({ agent: src.agent.name, did: src.agent.did }),
    }),
    steps,
    final_metrics: {
      total_prompt_tokens: sum((x) => x.metrics?.prompt_tokens),
      total_completion_tokens: sum((x) => x.metrics?.completion_tokens),
      total_cached_tokens: sum((x) => x.metrics?.cached_tokens),
      total_cost_usd: Math.round(sum((x) => x.metrics?.cost_usd) * 1_000_000) / 1_000_000,
      total_steps: steps.length,
      extra: prune({ total_charged_usd: charged ? micros(charged) : undefined, llm_calls: own.length }),
    },
    subagent_trajectories: subagents.length ? subagents : undefined,
    extra: prune({
      thread: prune({ record: th.uri, title: th.value.title, parent: th.value.parent, created_at: th.value.createdAt }),
      imported: th.value.imported ? prune({ ...th.value.imported, system: undefined }) : undefined,
      tool_snapshots: Object.keys(toolSnapshots).length > 1 ? toolSnapshots : undefined,
      permission_snapshots: Object.keys(permissionSnapshots).length ? permissionSnapshots : undefined,
      runs: runs.length ? runs.map((r) => prune({ record: r.uri, kind: r.value.kind, via: r.value.via, machine: r.value.machine, status: r.value.status, error: r.value.error, started_at: r.value.startedAt, finished_at: r.value.finishedAt, cost_usd: micros(r.value.costUsdMicros), charged_usd: micros(r.value.chargedUsdMicros), approvals: r.value.approvals })) : undefined,
    }),
  }) as AtifTrajectory
}

/**
 * Problems with a trajectory against ATIF's required fields and rules (step ids from 1 in order,
 * sources, agent-only fields, results naming a call of their step, subagent refs that resolve).
 * Empty when it passes. Not Harbor's validator, but the rules it checks that we can get wrong.
 */
export function atifProblems(t: AtifTrajectory, embedded = false, known?: Set<string | undefined>): string[] {
  const out: string[] = []
  if (!/^ATIF-v1\.[0-8]$/.test(t.schema_version)) out.push(`schema_version ${t.schema_version}`)
  if (!t.agent?.name || !t.agent?.version) out.push('agent.name and agent.version are required')
  if (embedded && !t.trajectory_id) out.push('an embedded trajectory needs trajectory_id')
  if (!Array.isArray(t.steps)) return [...out, 'steps is required']
  const ids = known ?? new Set((t.subagent_trajectories ?? []).map((s) => s.trajectory_id))
  if (!known && ids.size !== (t.subagent_trajectories ?? []).length) out.push('subagent trajectory_id values must be unique')
  t.steps.forEach((s, i) => {
    const at = `step ${i + 1}`
    if (s.step_id !== i + 1) out.push(`${at}: step_id ${s.step_id}`)
    if (!['system', 'user', 'agent'].includes(s.source)) out.push(`${at}: source ${s.source}`)
    if (typeof s.message !== 'string') out.push(`${at}: message must be a string`)
    if (s.timestamp && Number.isNaN(Date.parse(s.timestamp))) out.push(`${at}: timestamp`)
    if (s.source !== 'agent') for (const f of ['model_name', 'reasoning_effort', 'reasoning_content', 'tool_calls', 'metrics', 'llm_call_count'] as const) if (s[f] !== undefined) out.push(`${at}: ${f} is for agent steps`)
    const callIds = new Set((s.tool_calls ?? []).map((c) => c.tool_call_id))
    for (const c of s.tool_calls ?? []) if (!c.tool_call_id || !c.function_name || typeof c.arguments !== 'object') out.push(`${at}: tool call fields`)
    for (const r of s.observation?.results ?? []) {
      if (r.source_call_id !== undefined && !callIds.has(r.source_call_id)) out.push(`${at}: result for unknown call ${r.source_call_id}`)
      for (const ref of r.subagent_trajectory_ref ?? []) if (!ids.has(ref.trajectory_id)) out.push(`${at}: subagent ${ref.trajectory_id} is not embedded`)
    }
  })
  for (const sub of t.subagent_trajectories ?? []) out.push(...atifProblems(sub, true, ids).map((p) => `${sub.trajectory_id}: ${p}`))
  return out
}
