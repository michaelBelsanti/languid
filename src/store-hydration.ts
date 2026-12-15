// Thread body stubbing and on-demand PDS hydration for AgentStore.

import type { SpaceRepo } from './atproto/space.ts'
import {
  NSID,
  upgradeToolCall,
  upgradeToolResult,
  type Message,
  type MessagePart,
  type Summary,
  type Thread,
  type ToolCall,
  type ToolResult,
  type Wakeup,
} from './records.ts'
import type { Rec } from './store-types.ts'
import { dropped } from './dropped.ts'

/** A thread with at most this many records to read back has them read one by one; a longer one is paged. */
export const HYDRATE_ONE_BY_ONE = 60
/** How long a client-run call's context waits for its reply to be recorded. */
export const HELD_CONTEXT_MS = 15 * 60_000
/** How many threads hydrateAll reads back at once. */
export const HYDRATE_THREADS_AT_ONCE = 4
/** Collections whose records are stubbed when their thread goes idle. */
export const BODY_COLLECTIONS: ReadonlySet<string> = new Set([NSID.message, NSID.toolCall, NSID.toolResult])
/** How much of a head message's text a stub keeps: its thread's first message and first reply, and a Machine run's reply. */
export const STUB_HEAD_CHARS = 4000

/** A message without its body: what stubIdle keeps. */
export function stubMessage(v: Message, head = false): Message {
  const parts: MessagePart[] = []
  if (head) {
    let room = STUB_HEAD_CHARS
    for (const p of v.parts) {
      if (p.type === 'text' && room > 0) {
        parts.push({ type: 'text', text: p.text.slice(0, room) })
        room -= Math.min(room, p.text.length)
      } else if (p.type === 'image') {
        const { data: _d, ...ref } = p as typeof p & { data?: string }
        parts.push(ref)
      }
    }
  }
  const { blocks: _b, ...rest } = v
  return { ...rest, parts }
}

/** A call without its arguments; a memory call keeps its paths and command, a block call its label and pin. */
export function stubCall(v: ToolCall): ToolCall {
  let argumentsJson = ''
  if (v.tool === 'memory') {
    try {
      const a = JSON.parse(v.argumentsJson)
      argumentsJson = JSON.stringify({ command: a?.command, path: a?.path, ...(a?.old_path ? { old_path: a.old_path, new_path: a.new_path } : {}) })
    } catch (e) {
      dropped('Unreadable arguments: nothing to keep', e)
    }
  } else if (v.tool.startsWith('block_')) {
    try {
      const a = JSON.parse(v.argumentsJson)
      argumentsJson = JSON.stringify({ label: a?.label, ...(typeof a?.pinned === 'boolean' ? { pinned: a.pinned } : {}) })
    } catch (e) {
      dropped('Unreadable arguments: nothing to keep', e)
    }
  }
  return { ...v, argumentsJson }
}

export function stubResult(v: ToolResult): ToolResult {
  const { content: _c, ...rest } = v
  return { ...rest, output: '' }
}

export interface HydrationHost {
  readonly repo: SpaceRepo
  messages: Rec<Message>[]
  calls: Rec<ToolCall>[]
  results: Rec<ToolResult>[]
  readonly threads: Rec<Thread>[]
  readonly callsById: Map<string, Rec<ToolCall>>
  readonly otherRecords: Map<string, Rec<unknown>[]>
  latestSummary(thread: string): Rec<Summary> | undefined
  imageId(p: Extract<MessagePart, { type: 'image' }>): string | undefined
  onHydrated?: () => ((e: { thread: string; records: number; ms: number; paged: boolean }) => void) | undefined
  /** Release the held prompt only for a whole idle thread, never when trimming its older history. */
  onStubbed(thread: string): void
}

/** Tracks stubbed and partly-stubbed threads and reads bodies back from the PDS on demand. */
export class ThreadHydrator {
  readonly stubbed = new Set<string>()
  readonly cutAt = new Map<string, string>()
  private hydrating = new Map<string, Promise<void>>()
  private usedAt = new Map<string, number>()
  private fullUsedAt = new Map<string, number>()
  private readonly host: HydrationHost

  constructor(host: HydrationHost) {
    this.host = host
  }

  reset() {
    this.stubbed.clear()
    this.cutAt.clear()
  }

  touchThread(thread: string, at = Date.now()) {
    this.usedAt.set(thread, at)
  }

  isStubbed(thread: string): boolean {
    return this.stubbed.has(thread)
  }

  stubbedThreads(): string[] {
    return [...this.stubbed]
  }

  partlyStubbed(): Map<string, string> {
    return new Map(this.cutAt)
  }

  hasStubs(thread: string): boolean {
    return this.stubbed.has(thread) || this.cutAt.has(thread)
  }

  historyCut(thread: string): string | undefined {
    const first = this.host.latestSummary(thread)?.value.firstKept
    if (!first) return undefined
    const m = this.host.messages.find((x) => x.rkey === first)
    const end = m?.value.role === 'assistant' ? m.value.contextEnd : undefined
    return end !== undefined && end < first ? end : first
  }

  beforeCut(collection: string, rec: Rec<{ thread: string; call?: string }>, cut: string): boolean {
    return (collection === NSID.toolResult ? (rec.value.call ?? rec.rkey) : rec.rkey) < cut
  }

  async hydrate(thread: string): Promise<void> {
    const at = Date.now()
    this.touchThread(thread, at)
    this.fullUsedAt.set(thread, at)
    if (!this.hasStubs(thread)) return
    await this.readOnce(`${thread}|full`, () => this.readBodies(thread, 'full'))
  }

  async hydrateTail(thread: string): Promise<void> {
    this.touchThread(thread)
    const cut = this.cutAt.get(thread)
    if (cut !== undefined && cut > (this.historyCut(thread) ?? '')) return this.hydrate(thread)
    if (!this.stubbed.has(thread)) return
    await this.readOnce(`${thread}|tail`, () => this.readBodies(thread, 'tail'))
  }

  private async readOnce(key: string, read: () => Promise<void>) {
    let p = this.hydrating.get(key)
    if (!p) {
      p = read().finally(() => this.hydrating.delete(key))
      this.hydrating.set(key, p)
    }
    await p
  }

  async prepareThread(thread: string): Promise<void> {
    await Promise.all([this.hydrateTail(thread), this.hydrateAll(this.reviewedThreads(thread))])
  }

  reviewedThreads(thread: string): string[] {
    const sources = new Set<string>()
    for (const r of this.host.otherRecords.get(NSID.wakeup) ?? []) {
      const w = r.value as Wakeup
      if (w.thread !== thread) continue
      if (w.sourceThread) sources.add(w.sourceThread)
      const subject = w.subject?.uri
      if (subject?.includes(`/${NSID.message}/`)) {
        const rkey = subject.slice(subject.lastIndexOf('/') + 1)
        const m = this.host.messages.find((x) => x.rkey === rkey)
        if (m) sources.add(m.value.thread)
      }
    }
    sources.delete(thread)
    return [...sources]
  }

  /**
   * Read back the archived threads a read of `collection` needs whole. `thread`: only that thread's. `deadlineMs`: stop
   * starting threads after then (newest first), so a text search over a long history answers inside the script's time
   * limit (cameron-stream, 2026-12-14: searchRecords with text timed out after 60s, then 300s). True when every one was read.
   */
  async hydrateRecords(collection: string | undefined, rkey?: string, o: { thread?: string; deadlineMs?: number } = {}): Promise<boolean> {
    if (!this.stubbed.size && !this.cutAt.size) return true
    if (collection !== undefined && !BODY_COLLECTIONS.has(collection)) return true
    if (collection !== undefined && rkey !== undefined) {
      const list: Rec<{ thread: string }>[] = collection === NSID.message ? this.host.messages : collection === NSID.toolCall ? this.host.calls : this.host.results
      const r = list.find((x) => x.rkey === rkey)
      if (r) await this.hydrate(r.value.thread)
      return true
    }
    if (o.thread !== undefined) {
      if (this.stubbed.has(o.thread) || this.cutAt.has(o.thread)) await this.hydrate(o.thread)
      return true
    }
    // Thread keys are TIDs: newest first, so a search cut short has read the recent history.
    const threads = [...new Set([...this.stubbed, ...this.cutAt.keys()])].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    return this.hydrateAll(threads, o.deadlineMs)
  }

  isStubRecord(collection: string, rec: Rec<unknown>): boolean {
    if (!BODY_COLLECTIONS.has(collection)) return false
    const v = rec.value as { thread?: unknown; call?: string }
    if (typeof v?.thread !== 'string') return false
    if (this.stubbed.has(v.thread)) return true
    const cut = this.cutAt.get(v.thread)
    return cut !== undefined && this.beforeCut(collection, rec as Rec<{ thread: string; call?: string }>, cut)
  }

  async hydratePicked<T extends Rec<unknown>>(pick: () => T[], collectionOf: (r: T) => string = (r) => r.collection): Promise<T[]> {
    for (let round = 0; round < 4; round++) {
      const items = pick()
      const threads = new Set<string>()
      for (const r of items) if (this.isStubRecord(collectionOf(r), r)) threads.add((r.value as { thread: string }).thread)
      if (!threads.size) return items
      await this.hydrateAll(threads)
    }
    return pick()
  }

  async findImagePart(id: string): Promise<Extract<MessagePart, { type: 'image' }> | undefined> {
    let cursor: string | undefined
    do {
      const page = await this.host.repo.page<Message>(NSID.message, cursor)
      for (const r of page.records) {
        if (!this.hasStubs(r.value.thread)) continue
        const part = (r.value.parts ?? []).find((p): p is Extract<MessagePart, { type: 'image' }> => p.type === 'image' && this.host.imageId(p) === id)
        if (part) return part
      }
      cursor = page.cursor
    } while (cursor)
    return undefined
  }

  /** Read back these threads, a few at a time; with `deadlineMs`, none started after it. True when all were read. */
  async hydrateAll(threads: Iterable<string>, deadlineMs?: number): Promise<boolean> {
    const list = [...new Set(threads)]
    let next = 0
    const worker = async () => {
      while (next < list.length && (deadlineMs === undefined || Date.now() < deadlineMs)) await this.hydrate(list[next++])
    }
    await Promise.all(Array.from({ length: Math.min(HYDRATE_THREADS_AT_ONCE, list.length) }, worker))
    return next >= list.length
  }

  private async readBodies(thread: string, level: 'full' | 'tail') {
    const started = Date.now()
    const all = this.stubbed.has(thread)
    const oldCut = this.cutAt.get(thread)
    const tailCut = level === 'tail' && all ? this.historyCut(thread) : undefined
    const stub = (c: string, r: Rec<{ thread: string; call?: string }>) => all || (oldCut !== undefined && this.beforeCut(c, r, oldCut))
    const want = (c: string, r: Rec<{ thread: string; call?: string }>) => stub(c, r) && !(tailCut !== undefined && this.beforeCut(c, r, tailCut))
    const pick = <T extends { thread: string; call?: string }>(c: string, list: Rec<T>[]) => new Map(list.filter((r) => r.value.thread === thread && want(c, r as never)).map((r) => [r.rkey, r as Rec<unknown>]))
    const wanted = new Map<string, Map<string, Rec<unknown>>>([
      [NSID.message, pick(NSID.message, this.host.messages)],
      [NSID.toolCall, pick(NSID.toolCall, this.host.calls)],
      [NSID.toolResult, pick(NSID.toolResult, this.host.results)],
    ])
    const fill = (collection: string, rec: { rkey: string; cid: string; value: unknown }) => {
      const at = wanted.get(collection)?.get(rec.rkey)
      if (!at) return
      at.value = collection === NSID.toolCall ? upgradeToolCall(rec.value as ToolCall) : collection === NSID.toolResult ? upgradeToolResult(rec.value as ToolResult) : rec.value
      at.cid = rec.cid
      wanted.get(collection)!.delete(rec.rkey)
    }
    const count = [...wanted.values()].reduce((n, m) => n + m.size, 0)
    const paged = count > HYDRATE_ONE_BY_ONE
    if (!paged) {
      const jobs = [...wanted].flatMap(([collection, recs]) => [...recs.keys()].map((rkey) => ({ collection, rkey })))
      for (let i = 0; i < jobs.length; i += 8) {
        const got = await Promise.all(jobs.slice(i, i + 8).map((j) => this.host.repo.get(j.collection, j.rkey)))
        got.forEach((r, k) => r && fill(jobs[i + k].collection, r))
      }
    } else {
      for (const [collection, recs] of wanted) {
        if (!recs.size) continue
        const oldest = [...recs.keys()].sort()[0]
        let cursor: string | undefined
        do {
          const page = await this.host.repo.page(collection, cursor)
          for (const r of page.records) fill(collection, r)
          cursor = page.cursor
          if (!recs.size || page.records.some((r) => r.rkey <= oldest)) break
        } while (cursor)
      }
    }
    for (const [collection, recs] of wanted) {
      for (const rkey of [...recs.keys()]) {
        const r = await this.host.repo.get(collection, rkey)
        if (r) fill(collection, r)
        else this.forgetStub(collection, rkey)
      }
    }
    if (level === 'full') {
      this.stubbed.delete(thread)
      this.cutAt.delete(thread)
    } else if (all && this.stubbed.has(thread)) {
      this.stubbed.delete(thread)
      if (tailCut !== undefined) this.cutAt.set(thread, tailCut)
    }
    try {
      this.host.onHydrated?.()?.({ thread, records: count, ms: Date.now() - started, paged })
    } catch (e) {
      dropped('a thread hydration listener that threw', e)
    }
  }

  private forgetStub(collection: string, rkey: string) {
    if (collection === NSID.message) this.host.messages = this.host.messages.filter((m) => m.rkey !== rkey)
    else if (collection === NSID.toolCall) {
      const gone = this.host.calls.find((c) => c.rkey === rkey)
      this.host.calls = this.host.calls.filter((c) => c.rkey !== rkey)
      if (gone && this.host.callsById.get(gone.value.callId) === gone) this.host.callsById.delete(gone.value.callId)
    } else if (collection === NSID.toolResult) this.host.results = this.host.results.filter((r) => r.rkey !== rkey)
  }

  stubIdle(idleMs: number, busy: (thread: string) => boolean = () => false, at = Date.now()): number {
    const last = new Map<string, number>()
    for (const m of this.host.messages) {
      const t = Date.parse(m.value.createdAt)
      if (Number.isFinite(t) && t > (last.get(m.value.thread) ?? 0)) last.set(m.value.thread, t)
    }
    const quiet = new Set<string>()
    const cuts = new Map<string, string>()
    const reading = (thread: string) => this.hydrating.has(`${thread}|full`) || this.hydrating.has(`${thread}|tail`)
    for (const t of this.host.threads) {
      const thread = t.rkey
      if (this.stubbed.has(thread) || reading(thread) || busy(thread)) continue
      const used = Math.max(this.usedAt.get(thread) ?? 0, last.get(thread) ?? 0)
      if (at - used >= idleMs) {
        quiet.add(thread)
        continue
      }
      const cut = this.historyCut(thread)
      if (cut && this.cutAt.get(thread) !== cut && at - (this.fullUsedAt.get(thread) ?? 0) >= idleMs) cuts.set(thread, cut)
    }
    if (!quiet.size && !cuts.size) return 0
    if (cuts.size) this.stubBefore(cuts)
    if (!quiet.size) return 0
    const heads = new Set<string>()
    const seen = new Set<string>()
    for (const m of this.host.messages) {
      if (!quiet.has(m.value.thread)) continue
      const key = `${m.value.thread}|${m.value.role}`
      if (m.value.role === 'assistant' && m.value.wakeup) heads.add(m.rkey)
      if (!seen.has(key)) {
        seen.add(key)
        heads.add(m.rkey)
      }
    }
    for (const m of this.host.messages) if (quiet.has(m.value.thread)) m.value = stubMessage(m.value, heads.has(m.rkey))
    for (const c of this.host.calls) if (quiet.has(c.value.thread)) c.value = stubCall(c.value)
    for (const r of this.host.results) if (quiet.has(r.value.thread)) r.value = stubResult(r.value)
    for (const thread of quiet) {
      this.stubbed.add(thread)
      this.cutAt.delete(thread)
      this.host.onStubbed(thread)
    }
    return quiet.size
  }

  stubBefore(cuts: Map<string, string>) {
    const seen = new Set<string>()
    for (const m of this.host.messages) {
      const cut = cuts.get(m.value.thread)
      if (cut === undefined || m.rkey >= cut) continue
      const key = `${m.value.thread}|${m.value.role}`
      const head = !seen.has(key) || (m.value.role === 'assistant' && !!m.value.wakeup)
      seen.add(key)
      m.value = stubMessage(m.value, head)
    }
    for (const c of this.host.calls) {
      const cut = cuts.get(c.value.thread)
      if (cut !== undefined && c.rkey < cut) c.value = stubCall(c.value)
    }
    for (const r of this.host.results) {
      const cut = cuts.get(r.value.thread)
      if (cut !== undefined && r.value.call < cut) r.value = stubResult(r.value)
    }
    for (const [thread, cut] of cuts) this.cutAt.set(thread, cut)
  }

  async loadBodies(quietMs: number, whole: Set<string>, at = Date.now()) {
    const newest = new Map<string, number>()
    const quiet = (thread: string) => !whole.has(thread) && at - (newest.get(thread) ?? 0) >= quietMs
    const messages: Rec<Message>[] = []
    const heads = new Map<string, Rec<Message>>()
    const cuts = new Map<string, string>()
    const cutOf = (thread: string) => cuts.get(thread) ?? this.host.latestSummary(thread)?.value.firstKept
    for (let cursor: string | undefined, first = true; first || cursor; first = false) {
      const page = await this.host.repo.page<Message>(NSID.message, cursor)
      for (const r of page.records) {
        const thread = r.value.thread
        if (!newest.has(thread)) newest.set(thread, Date.parse(r.value.createdAt) || 0)
        const rec = r as Rec<Message>
        if (r.rkey === this.host.latestSummary(thread)?.value.firstKept && r.value.role === 'assistant' && r.value.contextEnd !== undefined && r.value.contextEnd < r.rkey) cuts.set(thread, r.value.contextEnd)
        const cut = whole.has(thread) ? undefined : cutOf(thread)
        const older = !quiet(thread) && cut !== undefined && r.rkey < cut
        if (quiet(thread) || older) {
          const key = `${thread}|${r.value.role}`
          const prev = heads.get(key)
          if (prev && !(prev.value.role === 'assistant' && prev.value.wakeup)) prev.value = stubMessage(prev.value)
          heads.set(key, rec)
          rec.value = stubMessage(r.value, true)
          if (older) this.cutAt.set(thread, cut!)
          else this.stubbed.add(thread)
        }
        messages.push(rec)
      }
      cursor = page.cursor
    }
    const calls: Rec<ToolCall>[] = []
    for (let cursor: string | undefined, first = true; first || cursor; first = false) {
      const page = await this.host.repo.page<ToolCall>(NSID.toolCall, cursor)
      for (const r of page.records) {
        const value = upgradeToolCall(r.value)
        const cut = this.cutAt.get(value.thread)
        calls.push({ ...r, value: this.stubbed.has(value.thread) || (cut !== undefined && r.rkey < cut) ? stubCall(value) : value })
      }
      cursor = page.cursor
    }
    const results: Rec<ToolResult>[] = []
    for (let cursor: string | undefined, first = true; first || cursor; first = false) {
      const page = await this.host.repo.page<ToolResult>(NSID.toolResult, cursor)
      for (const r of page.records) {
        const value = upgradeToolResult(r.value)
        const cut = this.cutAt.get(value.thread)
        results.push({ ...r, value: this.stubbed.has(value.thread) || (cut !== undefined && value.call < cut) ? stubResult(value) : value })
      }
      cursor = page.cursor
    }
    return { messages, calls, results }
  }
}
