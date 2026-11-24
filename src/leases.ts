// Leases on work items (docs/work.md, docs/decisions.md): the service hands an item to one worker
// at a time, for a while. A lease that lapses frees the item for another worker. That's safe for
// model steps, since a step's output is written only when it completes, so running one twice costs
// time and never a wrong write. Leases live in the service's memory, never in the PDS: the Spaces
// alpha has no compare-and-swap for workers to race on, and the service is the only writer.

import crypto from 'node:crypto'

export interface Lease {
  id: string
  /** The item: agent and thread. */
  key: string
  worker: string
  /** The newest record the worker saw when it claimed: completing against a newer head is refused. */
  head: string
  expiresAt: number
}

export type CompleteRefusal = 'unknown' | 'expired' | 'moved'

export class Leases {
  private byKey = new Map<string, Lease>()
  private byId = new Map<string, Lease>()
  private now: () => number
  constructor(now: () => number = Date.now) {
    this.now = now
  }

  /** Lease the item to `worker` for `ttlMs`, unless someone holds a live lease on it. */
  claim(key: string, worker: string, head: string, ttlMs: number): Lease | undefined {
    const held = this.byKey.get(key)
    if (held && held.expiresAt > this.now()) return undefined
    if (held) this.drop(held)
    const lease: Lease = { id: crypto.randomUUID(), key, worker, head, expiresAt: this.now() + ttlMs }
    this.byKey.set(key, lease)
    this.byId.set(lease.id, lease)
    return lease
  }

  /** Whether a live lease covers the item. */
  held(key: string): boolean {
    const l = this.byKey.get(key)
    return !!l && l.expiresAt > this.now()
  }

  /** Extend a live lease (a long step reporting in). */
  renew(id: string, ttlMs: number): boolean {
    const l = this.byId.get(id)
    if (!l || l.expiresAt <= this.now()) return false
    l.expiresAt = this.now() + ttlMs
    return true
  }

  /**
   * End a lease to commit its output. Refused if the lease is gone or lapsed, or if the item's head
   * moved since the claim (a new message arrived): the worker's output is dropped and the item runs again.
   */
  complete(id: string, currentHead: string): Lease | CompleteRefusal {
    const l = this.byId.get(id)
    if (!l) return 'unknown'
    this.drop(l)
    if (l.expiresAt <= this.now()) return 'expired'
    if (l.head !== currentHead) return 'moved'
    return l
  }

  /** Give the item up without output (the worker failed). */
  release(id: string) {
    const l = this.byId.get(id)
    if (l) this.drop(l)
  }

  private drop(l: Lease) {
    this.byId.delete(l.id)
    if (this.byKey.get(l.key) === l) this.byKey.delete(l.key)
  }
}
