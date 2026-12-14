// Per-thread chat state the service keeps in memory beside its live runs (src/runs.ts): messages
// queued while a thread has a run, and the work going on for each thread right now (a send, a
// pickup after a restart, a task starting or delivering, an approval being answered or waited on). Keys are
// runKey(agent, thread) unless a field says otherwise. Only the queues are kept (in the host store, by
// the service): for the rest the records are the truth, and a restart resumes from them.

/** Messages queued on threads with a run, oldest first, at most `max` a thread. */
export class MessageQueues<Q extends { id: string }> {
  private readonly byKey = new Map<string, Q[]>()
  private onChange?: (key: string, items: readonly Q[]) => void
  readonly max: number

  constructor(max = 20) {
    this.max = max
  }

  /** Persist queue changes by key (e.g., to HostStore). Passing undefined clears persistence. */
  setPersistence(fn?: (key: string, items: readonly Q[]) => void) {
    this.onChange = fn
  }

  /** Load previously persisted queues at boot without triggering persistence writes. */
  restore(entries: Record<string, Q[]>) {
    for (const [k, items] of Object.entries(entries)) {
      if (Array.isArray(items) && items.length) this.byKey.set(k, [...items])
    }
  }

  /** Every thread key currently holding queued messages. */
  keys(): string[] {
    return [...this.byKey.keys()]
  }

  /** Notify persistence after an in-place edit to a queued message. */
  touch(key: string) {
    this.onChange?.(key, this.byKey.get(key) ?? [])
  }

  /** Queue a message; false when the thread's queue is full. */
  add(key: string, m: Q): boolean {
    const q = this.byKey.get(key) ?? []
    if (q.length >= this.max) return false
    q.push(m)
    this.byKey.set(key, q)
    this.onChange?.(key, q)
    return true
  }

  /** The thread's queued messages, oldest first. */
  list(key: string): readonly Q[] {
    return this.byKey.get(key) ?? []
  }

  /** How many messages wait on the thread. */
  count(key: string): number {
    return this.byKey.get(key)?.length ?? 0
  }

  /** The oldest message waiting on the thread. */
  first(key: string): Q | undefined {
    return this.byKey.get(key)?.[0]
  }

  find(key: string, id: string): Q | undefined {
    return this.byKey.get(key)?.find((m) => m.id === id)
  }

  /** Take one message off the queue (sent, or removed by its sender); no-op if it's gone already. */
  remove(key: string, m: Q) {
    const q = this.byKey.get(key)
    const i = q?.indexOf(m) ?? -1
    if (!q || i < 0) return
    q.splice(i, 1)
    if (!q.length) this.byKey.delete(key)
    this.onChange?.(key, this.byKey.get(key) ?? [])
  }

  /** Empty the thread's queue, returning what was in it. */
  drain(key: string): Q[] {
    const q = this.byKey.get(key) ?? []
    this.byKey.delete(key)
    if (q.length) this.onChange?.(key, [])
    return q
  }
}

/** Keys held while some work on them runs, so a second start of the same work can't begin. */
export class BusyKeys {
  private readonly held = new Set<string>()

  has(key: string): boolean {
    return this.held.has(key)
  }

  some(fn: (key: string) => boolean): boolean {
    for (const k of this.held) if (fn(k)) return true
    return false
  }

  /** Hold a key; false when it was held already (it stays held). */
  claim(key: string): boolean {
    if (this.held.has(key)) return false
    this.held.add(key)
    return true
  }

  release(key: string) {
    this.held.delete(key)
  }

  /** Hold the key while `fn` runs, and let it go however that ends. */
  async during<T>(key: string, fn: () => Promise<T>): Promise<T> {
    this.held.add(key)
    try {
      return await fn()
    } finally {
      this.held.delete(key)
    }
  }
}

/** The run and call that wait on an approval request. */
export interface RunWaiter {
  run: string
  callId: string
}

/**
 * Who waits on each open approval request, by request URI: a run's call, or a live external tool
 * stream (an app running a recorded call). The records are the truth; this only wakes the waiter.
 */
export class ApprovalWaiters {
  private readonly runs = new Map<string, RunWaiter>()
  private readonly streams = new Map<string, (approved: boolean) => void>()

  /** A run's call waits on the request. */
  addRun(uri: string, waiter: RunWaiter) {
    this.runs.set(uri, waiter)
  }

  /** The run's call waiting on the request. */
  run(uri: string): RunWaiter | undefined {
    return this.runs.get(uri)
  }

  dropRun(uri: string) {
    this.runs.delete(uri)
  }

  /** A live external tool stream waits on the request; `wake` hands it the answer. */
  addStream(uri: string, wake: (approved: boolean) => void) {
    this.streams.set(uri, wake)
  }

  /** What wakes the external tool stream waiting on the request. */
  stream(uri: string): ((approved: boolean) => void) | undefined {
    return this.streams.get(uri)
  }

  /** Stop waiting on the request's stream; false if nothing waited (answered already). */
  dropStream(uri: string): boolean {
    return this.streams.delete(uri)
  }

  /** Whether a run or a stream waits on the request. */
  waiting(uri: string): boolean {
    return this.runs.has(uri) || this.streams.has(uri)
  }
}

/**
 * Threads a client (pi, the desktop app) is driving a turn in right now: it records each message itself
 * (ai.languid.message.record), and between its user message and its last reply no service-side run may
 * start there, or the client's next write is refused as ThreadBusy. A turn is open after a user message
 * or a reply that asks for tools, and ends with any other reply, or after `idleMs` without a write from
 * the client (it went away mid-turn). Automatic wakes (a task's result, say) wait for it to end; a message
 * someone sends meanwhile is queued, goes into the turn at its next model call, or starts a run once it ends.
 */
export class ClientTurns {
  private readonly turns = new Map<string, number>()
  private readonly waiters = new Map<string, Set<() => void>>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  readonly idleMs: number
  private readonly now: () => number

  constructor(idleMs = 10 * 60_000, now: () => number = Date.now) {
    this.idleMs = idleMs
    this.now = now
  }

  /** The client wrote to the thread: its turn is open (`open`), or it just ended. `at` is when (a restart's guess from records). */
  note(key: string, open: boolean, at = this.now()) {
    if (!open) return this.end(key)
    if (this.now() - at >= this.idleMs) return
    this.turns.set(key, Math.max(at, this.turns.get(key) ?? 0))
    this.arm(key)
  }

  /** The client is still at it (a model call or a tool run for its open turn): keep the turn open. */
  touch(key: string) {
    if (this.active(key)) this.note(key, true)
  }

  active(key: string): boolean {
    const at = this.turns.get(key)
    if (at === undefined) return false
    if (this.now() - at < this.idleMs) return true
    this.end(key)
    return false
  }

  some(fn: (key: string) => boolean): boolean {
    for (const k of [...this.turns.keys()]) if (fn(k) && this.active(k)) return true
    return false
  }

  /** Resolves once no client turn is open in the thread (at once if none is); rejects if `signal` aborts. */
  idle(key: string, signal?: AbortSignal): Promise<void> {
    if (!this.active(key)) return Promise.resolve()
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('aborted'))
      const done = () => {
        signal?.removeEventListener('abort', abort)
        resolve()
      }
      const abort = () => {
        this.waiters.get(key)?.delete(done)
        reject(new Error('aborted'))
      }
      signal?.addEventListener('abort', abort, { once: true })
      let set = this.waiters.get(key)
      if (!set) this.waiters.set(key, (set = new Set()))
      set.add(done)
    })
  }

  private arm(key: string) {
    const old = this.timers.get(key)
    if (old) clearTimeout(old)
    const at = this.turns.get(key) ?? this.now()
    const t = setTimeout(() => this.active(key), Math.max(0, at + this.idleMs - this.now()) + 5)
    t.unref?.()
    this.timers.set(key, t)
  }

  private end(key: string) {
    this.turns.delete(key)
    const t = this.timers.get(key)
    if (t) clearTimeout(t)
    this.timers.delete(key)
    const set = this.waiters.get(key)
    this.waiters.delete(key)
    for (const w of set ?? []) w()
  }
}

/** A thread's in-memory chat state beside its live run (src/runs.ts). */
export class ThreadState<Q extends { id: string }> {
  /** Messages queued on a thread with a run. */
  readonly queues = new MessageQueues<Q>(20)
  /** Client message keys being written right now, so two sends of one key can't both start turns. */
  readonly sending = new BusyKeys()
  /** Threads whose cut-off run is being picked up after a restart, by runKey. */
  readonly pickingUp = new BusyKeys()
  /** Tasks being started right now (waiting for a run slot), by runKey. */
  readonly drivingTasks = new BusyKeys()
  /** Tasks whose result is being delivered right now, by runKey. */
  readonly deliveringTasks = new BusyKeys()
  /** Threads a client is driving a turn in, by runKey: automatic wakes wait for it to end. */
  readonly clientTurns = new ClientTurns()
  /** Approval requests being answered right now, by URI, so two answers can't both be written. */
  readonly answering = new BusyKeys()
  /** Who waits on each open approval request. */
  readonly approvalWaiters = new ApprovalWaiters()
  /** Recorded tool calls an external stream is running right now, by call URI. */
  readonly externalToolCalls = new BusyKeys()
  /** Set while a stop waits for the runs going to finish (drain): no new Machine wakeups start. Runs still finish and retire normally. */
  draining = false
  /** Set when the service starts stopping: runs cut off then are picked up, not reported as ended. */
  shuttingDown = false
  /** Set when the service closes: chat recovery after a restart stops sweeping. */
  closing = false

  /** Stopping or closing: no new runs start, and none is picked up or retired. */
  get stopping(): boolean {
    return this.shuttingDown || this.closing
  }
}
