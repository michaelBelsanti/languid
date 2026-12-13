// What each model call saw, kept with its reply so a thread can be exported as a trajectory
// (src/atif.ts) with the exact system prompt, tools and permissions of each step rather than
// today's. Snapshots are private blobs in the agent's space, referenced from the assistant
// message: the bytes are canonical JSON, so the same prompt always has the same sha256 and blob
// CID, and a step that saw what the last one saw uploads nothing (SnapshotCache).

import crypto from 'node:crypto'
import type { BlobRef, StrongRef } from './records.ts'

/** One snapshot: the sha256 (hex) of its canonical JSON, and the private blob holding it. */
export interface Snapshot {
  sha256: string
  blob: BlobRef
}

/** Values that shaped a request besides the prompt, tools and permissions. No secrets. */
export interface StepEnv {
  /** When the request started (also the date the prompt told the model). */
  date?: string
  /** The service build that made the request. */
  harness?: string
  /** The client the turn came through (web, cli, pi, api, discord…). */
  via?: string
  /** The computer the session works on, and its working directory. */
  computer?: string
  cwd?: string
  /** The Machine whose run this is, pinned to the version that ran. */
  machine?: StrongRef
  /** The inference lane that answered (src/step.ts). */
  lane?: string
  /** The model asked for, as provider/id, when the answer names another (an alias). */
  requested?: string
  /** The run's approval mode: ask, auto, allow or deny. */
  approval?: string
}

/** What one model call saw. */
export interface StepContext {
  system?: Snapshot
  tools?: Snapshot
  permissions?: Snapshot
  env?: StepEnv
  /** The context update the request sent last, right before this reply (src/prompt-context.ts). */
  update?: string
  /** The held prompt after the request: whether it started a new base, each section's key=hash, and any tools added mid-transcript. */
  prompt?: { base: boolean; sections: string[]; toolsAdded?: string[] }
}

/** Who decided whether a tool call ran, and how. */
export interface CallOutcome {
  /** owner: they answered. auto: the Auto classifier approved it. rule: the owner's standing rules or an MCP tool's mode. mode: the run's mode (allow all, or nobody to ask). */
  by: 'owner' | 'auto' | 'rule' | 'mode'
  approved: boolean
  /** Why, in a few words (a rule's reason, the owner's refusal, "no answer in time"). */
  reason?: string
  /** The Auto judge's verdict when it looked at the call, even if the owner then decided. */
  auto?: { decision: string; reason: string; rule?: string; reversible?: string; covered?: string }
}

/** JSON with object keys sorted, so the same value always has the same bytes. */
export function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x))
}

export type SnapshotKind = 'system' | 'tools' | 'permissions'

/** The bytes a snapshot is stored as, and their sha256 (hex). */
export function snapshotBytes(kind: SnapshotKind, value: unknown): { sha256: string; bytes: Buffer } {
  const bytes = Buffer.from(canonical({ kind, value }), 'utf8')
  return { sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes }
}

/** A tool as offered to the model: name, description and JSON schema, nothing executable. */
export const toolDeclaration = (t: { name: string; description?: string; parameters?: unknown }) => ({ name: t.name, description: t.description ?? '', parameters: JSON.parse(JSON.stringify(t.parameters ?? {})) })

/** Recently stored snapshots by sha256, so a repeat costs no upload. Newest last. */
export class SnapshotCache {
  private map = new Map<string, BlobRef>()
  private cap: number
  constructor(cap = 64) {
    this.cap = cap
  }
  get(sha256: string): BlobRef | undefined {
    const b = this.map.get(sha256)
    if (b) {
      this.map.delete(sha256)
      this.map.set(sha256, b)
    }
    return b
  }
  set(sha256: string, blob: BlobRef) {
    this.map.delete(sha256)
    this.map.set(sha256, blob)
    while (this.map.size > this.cap) this.map.delete(this.map.keys().next().value as string)
  }
  get size() {
    return this.map.size
  }
}

/** Whole millionths of a dollar: the atproto data model has no floats. */
export const usdMicros = (usd: unknown) => (typeof usd === 'number' && Number.isFinite(usd) && usd > 0 ? Math.round(usd * 1_000_000) : 0)
