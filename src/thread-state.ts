// Per-thread chat state the service keeps in memory beside its live runs (src/runs.ts): messages
// queued while a thread has a run, and the work going on for each thread right now (a send, a
// pickup after a restart, a task starting or delivering, an approval being answered or waited on). Keys are
// runKey(agent, thread) unless a field says otherwise. Nothing here is durable: the records are the
// truth, and a restart resumes from them.

/** Messages queued on threads with a run, oldest first, at most `max` a thread. */
export class MessageQueues<Q extends { id: string }> {
  private readonly byKey = new Map<string, Q[]>()
  readonly max: number

  constructor(max = 20) {
    this.max = max
  }

  /** Queue a message; false when the thread's queue is full. */
  add(key: string, m: Q): boolean {
    const q = this.byKey.get(key) ?? []
    if (q.length >= this.max) return false
    q.push(m)
    this.byKey.set(key, q)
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
  }

  /** Empty the thread's queue, returning what was in it. */
  drain(key: string): Q[] {
    const q = this.byKey.get(key) ?? []
    this.byKey.delete(key)
    return q
  }
}

/** Keys held while some work on them runs, so a second start of the same work can't begin. */
export class BusyKeys {
  private readonly held = new Set<string>()

  has(key: string): boolean {
    return this.held.has(key)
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
