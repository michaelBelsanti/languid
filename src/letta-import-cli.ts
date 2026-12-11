// `languid import letta <id or folder> --agent <name>`: upload a Letta export (docs/site/import.md) into a Languid
// agent, making the agent first if it doesn't exist. Records go up in batches through
// ai.languid.agent.importRecords. The conversion is deterministic, so a progress file in the export
// folder lets a stopped import pick up at the batch it reached.

import { createReadStream, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { XrpcError } from './atproto/xrpc.ts'
import { ofTotal, type Progress } from './cli-progress.ts'
import { IMPORT_BATCH, LettaConverter, type ImportWrite, type LettaRow } from './letta-import.ts'

/** The parts of Letta's agent state the import reads. */
interface LettaAgent {
  id?: string
  name?: string
  system?: unknown
  model?: string
  llm_config?: { model?: string }
}

/** Bytes of JSON per batch: the service takes 16 MB per request. */
const BATCH_BYTES = 6 * 1024 * 1024

export interface ImportTarget {
  importRecords(writes: ImportWrite[], finish?: boolean): Promise<{ written: number; unchanged?: number }>
  describe(): Promise<{ did: string }>
}

async function* lines(path: string): AsyncGenerator<LettaRow> {
  if (!existsSync(path)) return
  const rl = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity })
  for await (const line of rl) if (line.trim()) yield JSON.parse(line)
}

export const readJson = (path: string, fallback: unknown) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback)

/** Every write for one export, in a fixed order: blocks, then history, then passages. */
export async function* exportWrites(dir: string, converter: LettaConverter, agent: LettaAgent, seen: { rows: number; passages: number } = { rows: 0, passages: 0 }): AsyncGenerator<ImportWrite> {
  yield* converter.blocks(readJson(join(dir, 'blocks.json'), []) as LettaRow[], typeof agent.system === 'string' ? agent.system : undefined)
  const titles = new Map<string, string>()
  for (const c of readJson(join(dir, 'conversations.json'), []) as { id?: string; name?: string; summary?: string }[]) if (c?.id) titles.set(String(c.id), String(c.name || c.summary || c.id).slice(0, 80))
  for await (const m of lines(join(dir, 'messages.jsonl'))) {
    seen.rows++
    yield* converter.add(m, titles)
  }
  yield* converter.finish()
  for await (const p of lines(join(dir, 'passages.jsonl'))) {
    seen.passages++
    yield* converter.passage(p)
  }
}

/** A time as HH:MM on this computer's clock. */
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

/**
 * Writes in importRecords batches, in order. The first `done` batches were sent by an earlier run (the conversion is
 * deterministic, so the same writes come in the same batches) and are skipped. Languid paces imports to a share of
 * the account's PDS write budget: a 429 is a wait for as long as it asks, never a failure.
 */
export class RecordSender {
  written = 0
  unchanged = 0
  batches = 0
  pausedUntil: number | undefined
  private batch: ImportWrite[] = []
  private bytes = 0
  private readonly target: ImportTarget | undefined
  private readonly progressPath: string | undefined
  private readonly done: number
  private readonly onSent: () => void
  private readonly sleep: (ms: number) => Promise<void>

  constructor(o: { target?: ImportTarget; progressPath?: string; restart?: boolean; onSent?: () => void; sleep?: (ms: number) => Promise<void> }) {
    this.target = o.target
    this.progressPath = o.progressPath
    this.done = o.restart || !o.progressPath ? 0 : (readJson(o.progressPath, { batches: 0 }) as { batches: number }).batches
    this.onSent = o.onSent ?? (() => undefined)
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  }

  /** Batches an earlier run sent, skipped this time. */
  get resumedFrom() {
    return this.done
  }

  get skipping() {
    return this.batches < this.done
  }

  async push(w: ImportWrite) {
    const size = JSON.stringify(w).length
    if (this.batch.length && (this.batch.length >= IMPORT_BATCH || this.bytes + size > BATCH_BYTES)) await this.flush(false)
    this.batch.push(w)
    this.bytes += size
  }

  async finish() {
    await this.flush(true)
  }

  private async flush(finish: boolean) {
    this.batches++
    const fresh = this.batches > this.done
    if ((fresh || finish) && this.target) {
      const r = await this.send(fresh ? this.batch : [], finish)
      this.written += r.written
      this.unchanged += r.unchanged ?? 0
      if (this.progressPath) writeFileSync(this.progressPath, JSON.stringify({ batches: this.batches, at: new Date().toISOString() }) + '\n')
    }
    this.batch = []
    this.bytes = 0
    this.onSent()
  }

  private async send(writes: ImportWrite[], finish: boolean) {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await this.target!.importRecords(writes, finish)
        this.pausedUntil = undefined
        return r
      } catch (e) {
        if (e instanceof XrpcError && e.status === 429) {
          // Paced: as long as Languid asks, however long that is. Stopping here loses nothing.
          const ms = e.retryAfterMs ?? 60_000
          this.pausedUntil = Date.now() + ms
          this.onSent()
          await this.sleep(ms)
          attempt = -1
          continue
        }
        const retry = !(e instanceof XrpcError) || e.status >= 500
        if (!retry || attempt >= 6) throw e
        await this.sleep(Math.min(60_000, 1000 * 2 ** attempt))
      }
    }
  }

  /** "paused for the PDS rate limit until 14:05", while it is. */
  paused(): string {
    return this.pausedUntil && this.pausedUntil > Date.now() ? `, paused for the PDS rate limit until ${hhmm(this.pausedUntil)}` : ''
  }
}

export async function importLetta(dir: string, target: ImportTarget, print: ((line: string) => void) | Progress, opts: { agentName: string; restart?: boolean }) {
  const p: Progress = typeof print === 'function' ? { step: () => undefined, line: print, done: () => undefined } : print
  const manifest = readJson(join(dir, 'manifest.json'), undefined) as { format?: string; messages?: number; passages?: number } | undefined
  if (!manifest || !String(manifest.format ?? '').startsWith('letta-export/')) throw new Error(`${dir} is not a Letta export (no manifest.json with format letta-export/1)`)
  const agent = readJson(join(dir, 'agent.json'), {}) as LettaAgent
  const did = (await target.describe()).did
  const converter = new LettaConverter({ id: String(agent.id ?? 'unknown'), name: agent.name, model: agent.llm_config?.model ?? agent.model }, { owner: '', agent: did })
  const seen = { rows: 0, passages: 0 }
  const s = converter.stats
  const where = () =>
    seen.passages
      ? `archival memory ${ofTotal(seen.passages, manifest.passages)}`
      : `messages ${ofTotal(seen.rows, manifest.messages)}: ${plural(s.threads, 'thread')}, ${plural(s.messages, 'message')}, ${plural(s.calls, 'tool call')}`
  const started = Date.now()
  const sender: RecordSender = new RecordSender({
    target,
    progressPath: join(dir, `.languid-import-${opts.agentName}.json`),
    restart: opts.restart,
    onSent: () => p.step(sender.skipping ? `skipping what was sent before: ${where()}` : `writing to ${opts.agentName}: ${where()} (${sender.written.toLocaleString('en-US')} saved, ${Math.round((Date.now() - started) / 1000)}s${sender.paused()})`),
  })
  if (sender.resumedFrom) p.line(`resuming: the first ${plural(sender.resumedFrom, 'batch', 'batches')} were sent before`)
  p.step(`writing to ${opts.agentName}: memory blocks`)
  for await (const w of exportWrites(dir, converter, agent, seen)) await sender.push(w)
  p.step(`writing to ${opts.agentName}: finishing`)
  await sender.finish()
  p.done()
  return { written: sender.written, unchanged: sender.unchanged, stats: converter.stats }
}

/** "1 thread", "2 threads". */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`
