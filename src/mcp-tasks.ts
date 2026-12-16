// MCP calls parked on a server (docs/site/tools.md#long-running-tools): a task still going, or
// questions the server asks the owner (elicitation, docs/site/tools.md#questions-from-a-server).
//
// A remote server may answer a tools/call with a task, or with input_required: questions for the
// owner before it goes on. The call waits on a task for a while (TASK_INLINE_MS); a task still going
// after that, or any question, parks: the model is told the result will come to its thread, and its
// run ends. Each question becomes an approval request in the owner's Inbox. This watcher polls tasks
// on the service's wakeup tick, sends the owner's answers back (tasks/update for a task, the same
// tools/call again with inputResponses otherwise), and when the call ends puts its result into the
// thread as a new message that wakes the agent, the way `task` delivers a child thread's result.
//
// Only pointers are kept (state.mcpTasks): which server, task id, thread, call and approval
// requests, plus the server's opaque requestState. Questions and answers live in the agent's space
// as approval records; results go straight into the thread.

import { formatResult, McpError, taskDone, type McpInputRequired, type McpResult, type McpTaskState } from './mcp-client.ts'
import { readElicitation, type ElicitAction, type Elicitation } from './mcp-elicit.ts'
import type { McpParkedTask } from './mcp-host.ts'

/** A cancel that fails changes nothing: the task is dropped either way. */
const ignore = () => undefined

/** One parked call, kept in host state until its result is delivered. */
export interface ParkedMcpTask {
  agent: string
  owner: string
  /** Whose sign-in the call used (mcpPrincipal): the owner's when absent. */
  principal?: string
  thread: string
  /** The tool call's record key. */
  call: string
  slug: string
  url: string
  tool: string
  where: string
  /** The server's task, once there is one. */
  taskId?: string
  /** input_required on the call itself: echoed back when the owner's answers are sent. */
  requestState?: string
  /** Questions waiting on the owner: the server's key and the approval request's record key. */
  asks?: { key: string; request: string }[]
  /** Every question key already asked, so a task's repeated snapshot isn't asked twice. */
  asked?: string[]
  /** The parking run's approval mode and client label, for the run its result starts. */
  approval: 'deny' | 'allow' | 'ask' | 'auto'
  via: string
  startedAt: string
  nextPollAt: string
  pollMs: number
}

/** The owner's answer to one question, as the server gets it. */
export interface ElicitAnswer {
  action: ElicitAction
  content?: Record<string, unknown>
}

/** Polls start this far apart (or the server's pollIntervalMs, if longer) and grow to MAX_POLL_MS. */
export const MIN_POLL_MS = 15_000
export const MAX_POLL_MS = 5 * 60_000
/** A task still going after this long is cancelled and reported as given up. */
export const MAX_TASK_AGE_MS = 24 * 60 * 60_000
/** Parked calls one owner may have at once. */
export const MAX_PARKED_PER_OWNER = 20
/** Questions one call may ask over its life. */
export const MAX_ASKS_PER_CALL = 10
/** Polls one tick makes, at most: the tick runs on the host's shared CPU. */
const POLLS_PER_TICK = 20

export interface McpTaskWatchDeps {
  list(): readonly ParkedMcpTask[]
  /** Change the list (read-modify-write of host state). */
  update(change: (list: ParkedMcpTask[]) => ParkedMcpTask[]): void
  poll(t: ParkedMcpTask, signal: AbortSignal): Promise<McpTaskState>
  cancel(t: ParkedMcpTask, signal: AbortSignal): Promise<void>
  /** Put `text` in the thread and wake the agent. Throws to try again next tick. */
  deliver(t: ParkedMcpTask, text: string): Promise<void>
  /** Whether the thread is still there; a deleted thread's task is cancelled and dropped. */
  threadExists(t: ParkedMcpTask): Promise<boolean>
  /** Ask the owner one question (an approval request in their Inbox). Returns the request's record key. */
  ask(t: ParkedMcpTask, key: string, e: Elicitation): Promise<string>
  /** The owner's answer to a request: undefined while it's open; cancel once it expired unanswered. */
  answer(t: ParkedMcpTask, request: string): Promise<ElicitAnswer | undefined>
  /** Send the answers for a task's questions (tasks/update). */
  respond(t: ParkedMcpTask, answers: Record<string, ElicitAnswer>, signal: AbortSignal): Promise<void>
  /** The same tools/call again, with the answers and requestState. */
  retry(t: ParkedMcpTask, answers: Record<string, ElicitAnswer>, signal: AbortSignal): Promise<{ result: McpResult } | { task: McpTaskState } | { input: McpInputRequired }>
  log(s: string): void
  now?: () => number
}

const same = (a: ParkedMcpTask, b: { agent: string; thread: string; call: string }) => a.agent === b.agent && a.thread === b.thread && a.call === b.call

export class McpTaskWatch {
  private d: McpTaskWatchDeps
  private ticking?: Promise<void>
  private again = false

  constructor(d: McpTaskWatchDeps) {
    this.d = d
  }

  private now() {
    return this.d.now?.() ?? Date.now()
  }

  /**
   * Park a call on a server's task or questions. Returns the tool result the model gets now. Refused
   * (the task cancelled) when the owner already has the most parked calls.
   */
  async park(base: Pick<ParkedMcpTask, 'agent' | 'owner' | 'thread' | 'call' | 'approval' | 'via'>, p: McpParkedTask): Promise<string> {
    const now = this.now()
    const pollMs = Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, p.task?.pollIntervalMs ?? 0))
    const entry: ParkedMcpTask = {
      ...base,
      ...(p.principal && p.principal !== base.owner ? { principal: p.principal } : {}),
      slug: p.slug,
      url: p.url,
      tool: p.tool,
      where: p.where,
      ...(p.task ? { taskId: p.task.taskId } : {}),
      ...(p.input?.requestState !== undefined ? { requestState: p.input.requestState } : {}),
      startedAt: new Date(now).toISOString(),
      nextPollAt: new Date(now + pollMs).toISOString(),
      pollMs,
    }
    if (this.d.list().filter((t) => t.owner === base.owner).length >= MAX_PARKED_PER_OWNER) {
      if (entry.taskId) await this.d.cancel(entry, AbortSignal.timeout(10_000)).catch(ignore)
      return `${p.tool} on ${p.where} needs to wait on the server, but your principal already has ${MAX_PARKED_PER_OWNER} calls waiting, so Languid stopped it. Try again once others finish.`
    }
    this.d.update((list) => [...list.filter((t) => !same(t, entry)), entry])
    this.d.log(`mcp call parked: ${base.agent} ${p.slug}/${p.tool} on ${base.thread} (${p.task ? `task ${p.task.status}` : 'questions'})`)
    const questions = p.input?.inputRequests ?? (p.task?.status === 'input_required' ? p.task.inputRequests : undefined)
    if (questions) {
      const problem = await this.askAll(entry, questions)
      if (problem) {
        this.drop(entry)
        if (entry.taskId) await this.d.cancel(entry, AbortSignal.timeout(10_000)).catch(ignore)
        return `${p.tool} on ${p.where} asked for more input, but ${problem}. Nothing more will come from this call.`
      }
      return (
        `${p.tool} on ${p.where} asked your principal for more input first. Languid put the question in their Inbox. ` +
        'When they answer, the server goes on, and its result comes to this thread as a new message, so don\'t call it again. Carry on with other work, or end your turn.'
      )
    }
    return (
      `${p.tool} on ${p.where} is running as a task on the server${p.task?.statusMessage ? ` (${p.task.statusMessage.slice(0, 200)})` : ''}. ` +
      'Languid checks on it and sends its result to this thread as a new message when it finishes, so don\'t call it again. Carry on with other work, or end your turn.'
    )
  }

  /** Poll the tasks that are due, and deliver the ones that ended. One tick at a time. */
  tick(): Promise<void> {
    if (this.ticking) {
      this.again = true
      return this.ticking
    }
    this.ticking = this.sweep().finally(() => {
      this.ticking = undefined
      if (this.again) {
        this.again = false
        void this.tick()
      }
    })
    return this.ticking
  }

  /** The owner answered a question about one of the agent's calls: check it now. */
  wake(agent: string) {
    const at = new Date(this.now()).toISOString()
    this.d.update((list) => list.map((t) => (t.agent === agent && t.asks?.length ? { ...t, nextPollAt: at } : t)))
    void this.tick()
  }

  private async sweep() {
    const now = this.now()
    const due = this.d
      .list()
      .filter((t) => Date.parse(t.nextPollAt) <= now)
      .slice(0, POLLS_PER_TICK)
    for (const t of due) {
      try {
        await this.check(t)
      } catch (e) {
        this.d.log(`mcp task ${t.agent} ${t.slug}/${t.tool}: ${e instanceof Error ? e.message : String(e)}`)
        this.later(t)
      }
    }
  }

  private current(t: ParkedMcpTask): ParkedMcpTask | undefined {
    return this.d.list().find((x) => same(x, t))
  }

  private async check(t: ParkedMcpTask) {
    const now = this.now()
    if (!(await this.d.threadExists(t))) {
      this.drop(t)
      if (t.taskId) await this.d.cancel(t, AbortSignal.timeout(10_000)).catch(ignore)
      return
    }
    const head = `Your call to ${t.tool} on ${t.where} (call ${t.call})`
    const old = now - Date.parse(t.startedAt) > MAX_TASK_AGE_MS
    if (!t.taskId) {
      if (old) return this.finish(t, `${head} waited on your principal for more than 24 hours, so Languid stopped it.`, 'expired')
      // Questions to send back, or (only requestState) a retry the server said may come at once.
      if (t.asks?.length || t.requestState !== undefined) return this.sendAnswers(t, head)
      return this.drop(t)
    }
    if (t.asks?.length) return this.sendAnswers(t, head)
    let state: McpTaskState | undefined
    let gone: string | undefined
    try {
      state = await this.d.poll(t, AbortSignal.timeout(30_000))
    } catch (e) {
      // The server forgot the task (expired, or restarted without it): nothing more will come.
      if (e instanceof McpError && (e as McpError & { code?: number }).code === -32602) gone = e.message
      else if (!old) return this.later(t)
    }
    if (state && taskDone(state)) return this.finish(t, `${head} ran as a task on the server. ${outcome(t, state)}`, state.status)
    if (gone !== undefined) return this.finish(t, `${head} ran as a task on the server. The server no longer knows the task (${gone.slice(0, 200)}), so its result is lost. Call the tool again if you still need it.`, 'gone')
    if (old) {
      await this.d.cancel(t, AbortSignal.timeout(10_000)).catch(ignore)
      return this.finish(t, `${head} ran as a task on the server. It was still going after 24 hours, so Languid cancelled it.`, 'expired')
    }
    if (state?.status === 'input_required' && state.inputRequests) {
      const problem = await this.askAll(t, state.inputRequests)
      if (problem) {
        await this.d.cancel(t, AbortSignal.timeout(10_000)).catch(ignore)
        return this.finish(t, `${head} ran as a task on the server. It asked for more input, but ${problem}, so Languid cancelled it.`, 'refused')
      }
      if (this.current(t)?.asks?.length) return
    }
    this.later(t, state?.pollIntervalMs)
  }

  /** Every question answered: send the answers back, and carry on with what the server says. */
  private async sendAnswers(t: ParkedMcpTask, head: string) {
    const answers: Record<string, ElicitAnswer> = {}
    for (const a of t.asks ?? []) {
      const r = await this.d.answer(t, a.request)
      if (!r) return this.later(t)
      answers[a.key] = r
    }
    const signal = AbortSignal.timeout(60_000)
    if (t.taskId) {
      await this.d.respond(t, answers, signal)
      this.set(t, { asks: undefined, nextPollAt: new Date(this.now() + MIN_POLL_MS).toISOString(), pollMs: MIN_POLL_MS })
      return
    }
    const out = await this.d.retry(t, answers, signal)
    if ('result' in out) {
      const r = formatResult(t.slug, out.result)
      return this.finish(t, `${head} asked your principal for more input, and they answered. ${r.isError ? 'It ended with an error' : 'It finished'}. Its result:\n\n${r.text}`, 'answered')
    }
    if ('task' in out) {
      this.set(t, { asks: undefined, requestState: undefined, taskId: out.task.taskId, nextPollAt: new Date(this.now() + MIN_POLL_MS).toISOString(), pollMs: MIN_POLL_MS })
      return
    }
    // More questions (or only new state): ask again, with the state this answer returned.
    this.set(t, { asks: undefined, requestState: out.input.requestState })
    const problem = await this.askAll({ ...t, asks: undefined, requestState: out.input.requestState }, out.input.inputRequests)
    if (problem) return this.finish(t, `${head} asked your principal for more input, but ${problem}. Nothing more will come from this call.`, 'refused')
    if (!this.current(t)?.asks?.length) this.set(t, { nextPollAt: new Date(this.now()).toISOString() })
  }

  /** Ask the owner each new question. Returns why it can't, if one is something Languid won't ask. */
  private async askAll(t: ParkedMcpTask, requests: Record<string, unknown>): Promise<string | undefined> {
    const known = new Set(this.current(t)?.asked ?? t.asked ?? [])
    const fresh = Object.entries(requests).filter(([k]) => !known.has(k))
    if (!fresh.length) return undefined
    if (known.size + fresh.length > MAX_ASKS_PER_CALL) return `it asked more than ${MAX_ASKS_PER_CALL} questions`
    const read = fresh.map(([key, req]) => ({ key, e: readElicitation(req) }))
    const bad = read.find((x) => 'problem' in x.e)
    if (bad) return (bad.e as { problem: string }).problem
    const asks = [...(this.current(t)?.asks ?? [])]
    for (const { key, e } of read) asks.push({ key, request: await this.d.ask(t, key, e as Elicitation) })
    this.set(t, { asks, asked: [...known, ...fresh.map(([k]) => k)] })
    this.d.log(`mcp call asks the owner: ${t.agent} ${t.slug}/${t.tool} (${fresh.length})`)
    return undefined
  }

  private async finish(t: ParkedMcpTask, text: string, how: string) {
    await this.d.deliver(t, text)
    this.drop(t)
    this.d.log(`mcp call delivered: ${t.agent} ${t.slug}/${t.tool} ${how}`)
  }

  private later(t: ParkedMcpTask, serverPollMs?: number) {
    const now = this.current(t) ?? t
    const pollMs = Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, Math.round(now.pollMs * 1.5), serverPollMs ?? 0))
    this.set(t, { pollMs, nextPollAt: new Date(this.now() + pollMs).toISOString() })
  }

  private set(t: ParkedMcpTask, change: Partial<ParkedMcpTask>) {
    this.d.update((list) =>
      list.map((x) => {
        if (!same(x, t)) return x
        const next = { ...x, ...change }
        for (const k of Object.keys(change) as (keyof ParkedMcpTask)[]) if (change[k] === undefined) delete next[k]
        return next
      }),
    )
  }

  private drop(t: ParkedMcpTask) {
    this.d.update((list) => list.filter((x) => !same(x, t)))
  }
}

/** What a finished task says, for the model: its result, wrapped as the server's untrusted output. */
function outcome(t: ParkedMcpTask, s: McpTaskState): string {
  if (s.status === 'failed') return `It failed on the server: ${s.error?.message ?? s.statusMessage ?? 'no reason given'}.`
  if (s.status === 'cancelled') return `It was cancelled before it finished${s.statusMessage ? `: ${s.statusMessage.slice(0, 200)}` : ''}.`
  const r = formatResult(t.slug, s.result ?? { content: [] })
  return `It finished${r.isError ? ' with an error' : ''}. Its result:\n\n${r.text}`
}
