// Tasks the agent's MCP calls parked on (the Tasks extension, docs/site/tools.md#long-running-tools).
//
// A remote server may answer a tools/call with a task. The call waits on it for a while
// (TASK_INLINE_MS); a task still going after that parks: the model is told the result will come to
// its thread, the run ends, and this watcher polls the server on the service's wakeup tick. When the
// task ends, its result goes into the thread as a new message and wakes the agent, the same way
// `task` delivers a child thread's result.
//
// Only pointers are kept (state.mcpTasks): which server, which task id, which thread and call.
// The result itself is never stored here; it goes straight into the thread.

import { formatResult, McpError, taskDone, type McpTaskState } from './mcp-client.ts'
import type { McpParkedTask } from './mcp-host.ts'

/** A cancel that fails changes nothing: the task is dropped either way. */
const ignore = () => undefined

/** One parked call, kept in host state until its result is delivered. */
export interface ParkedMcpTask {
  agent: string
  owner: string
  thread: string
  /** The tool call's record key. */
  call: string
  slug: string
  url: string
  tool: string
  where: string
  taskId: string
  /** The parking run's approval mode and client label, for the run its result starts. */
  approval: 'deny' | 'allow' | 'ask' | 'auto'
  via: string
  startedAt: string
  nextPollAt: string
  pollMs: number
}

/** Polls start this far apart (or the server's pollIntervalMs, if longer) and grow to MAX_POLL_MS. */
export const MIN_POLL_MS = 15_000
export const MAX_POLL_MS = 5 * 60_000
/** A task still going after this long is cancelled and reported as given up. */
export const MAX_TASK_AGE_MS = 24 * 60 * 60_000
/** Parked tasks one owner may have at once. */
export const MAX_PARKED_PER_OWNER = 20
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
  log(s: string): void
  now?: () => number
}

const sameTask = (a: ParkedMcpTask, b: ParkedMcpTask) => a.agent === b.agent && a.taskId === b.taskId && a.url === b.url

export class McpTaskWatch {
  private d: McpTaskWatchDeps
  private ticking?: Promise<void>

  constructor(d: McpTaskWatchDeps) {
    this.d = d
  }

  private now() {
    return this.d.now?.() ?? Date.now()
  }

  /**
   * Park a call on a task that is still going. Returns the tool result the model gets now. Refused
   * (an error result, and the task cancelled) when the owner already has the most parked tasks.
   */
  async park(base: Omit<ParkedMcpTask, 'slug' | 'url' | 'tool' | 'where' | 'taskId' | 'startedAt' | 'nextPollAt' | 'pollMs'>, p: McpParkedTask): Promise<string> {
    const now = this.now()
    if (this.d.list().filter((t) => t.owner === base.owner).length >= MAX_PARKED_PER_OWNER) {
      await this.d.cancel({ ...base, ...this.fields(p, now) }, AbortSignal.timeout(10_000)).catch(ignore)
      return `${p.tool} on ${p.where} started a long-running task, but your owner already has ${MAX_PARKED_PER_OWNER} waiting, so Languid cancelled it. Try again once others finish.`
    }
    const entry: ParkedMcpTask = { ...base, ...this.fields(p, now) }
    this.d.update((list) => [...list.filter((t) => !sameTask(t, entry)), entry])
    this.d.log(`mcp task parked: ${base.agent} ${p.slug}/${p.tool} on ${base.thread}`)
    return (
      `${p.tool} on ${p.where} is running as a task on the server${p.task.statusMessage ? ` (${p.task.statusMessage.slice(0, 200)})` : ''}. ` +
      'Languid checks on it and sends its result to this thread as a new message when it finishes, so don\'t call it again. Carry on with other work, or end your turn.'
    )
  }

  private fields(p: McpParkedTask, now: number) {
    const pollMs = Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, p.task.pollIntervalMs ?? 0))
    return { slug: p.slug, url: p.url, tool: p.tool, where: p.where, taskId: p.task.taskId, startedAt: new Date(now).toISOString(), nextPollAt: new Date(now + pollMs).toISOString(), pollMs }
  }

  /** Poll the tasks that are due, and deliver the ones that ended. One tick at a time. */
  tick(): Promise<void> {
    this.ticking ??= this.sweep().finally(() => (this.ticking = undefined))
    return this.ticking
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
      }
    }
  }

  private async check(t: ParkedMcpTask) {
    const now = this.now()
    if (!(await this.d.threadExists(t))) {
      this.drop(t)
      await this.d.cancel(t, AbortSignal.timeout(10_000)).catch(ignore)
      return
    }
    const old = now - Date.parse(t.startedAt) > MAX_TASK_AGE_MS
    let state: McpTaskState | undefined
    let gone: string | undefined
    try {
      state = await this.d.poll(t, AbortSignal.timeout(30_000))
    } catch (e) {
      // The server forgot the task (expired, or restarted without it): nothing more will come.
      if (e instanceof McpError && (e as McpError & { code?: number }).code === -32602) gone = e.message
      else if (!old) return this.later(t)
    }
    let text: string
    const head = `Your call to ${t.tool} on ${t.where} (call ${t.call}) ran as a task on the server.`
    if (state && taskDone(state)) text = `${head} ${outcome(t, state)}`
    else if (gone !== undefined) text = `${head} The server no longer knows the task (${gone.slice(0, 200)}), so its result is lost. Call the tool again if you still need it.`
    else if (state?.status === 'input_required') {
      // Step 3 answers these through the owner's Inbox; until then the task can't go on.
      await this.d.cancel(t, AbortSignal.timeout(10_000)).catch(ignore)
      text = `${head} It asked for more input from your owner, which Languid can't pass on, so Languid cancelled it.`
    } else if (old) {
      await this.d.cancel(t, AbortSignal.timeout(10_000)).catch(ignore)
      text = `${head} It was still going after 24 hours, so Languid cancelled it.`
    } else return this.later(t, state?.pollIntervalMs)
    await this.d.deliver(t, text)
    this.drop(t)
    this.d.log(`mcp task delivered: ${t.agent} ${t.slug}/${t.tool} ${state?.status ?? 'gone'}`)
  }

  private later(t: ParkedMcpTask, serverPollMs?: number) {
    const pollMs = Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, Math.round(t.pollMs * 1.5), serverPollMs ?? 0))
    const next = new Date(this.now() + pollMs).toISOString()
    this.d.update((list) => list.map((x) => (sameTask(x, t) ? { ...x, pollMs, nextPollAt: next } : x)))
  }

  private drop(t: ParkedMcpTask) {
    this.d.update((list) => list.filter((x) => !sameTask(x, t)))
  }
}

/** What a finished task says, for the model: its result, wrapped as the server's untrusted output. */
function outcome(t: ParkedMcpTask, s: McpTaskState): string {
  if (s.status === 'failed') return `It failed on the server: ${s.error?.message ?? s.statusMessage ?? 'no reason given'}.`
  if (s.status === 'cancelled') return `It was cancelled before it finished${s.statusMessage ? `: ${s.statusMessage.slice(0, 200)}` : ''}.`
  const r = formatResult(t.slug, s.result ?? { content: [] })
  return `It finished${r.isError ? ' with an error' : ''}. Its result:\n\n${r.text}`
}
