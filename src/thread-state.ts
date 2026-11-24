// Per-thread chat state the service keeps in memory beside its live runs (src/runs.ts): messages
// queued while a thread has a run. Keys are runKey(agent, thread). Nothing here is durable: a
// restart notes what it must (the pickups in state) and the records are the truth.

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
