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
  importRecords(writes: ImportWrite[], finish?: boolean): Promise<{ written: number }>
  describe(): Promise<{ did: string }>
}

async function* lines(path: string): AsyncGenerator<LettaRow> {
  if (!existsSync(path)) return
  const rl = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity })
  for await (const line of rl) if (line.trim()) yield JSON.parse(line)
}

const readJson = (path: string, fallback: unknown) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback)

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

async function send(target: ImportTarget, writes: ImportWrite[], finish: boolean) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await target.importRecords(writes, finish)
    } catch (e) {
      const retry = !(e instanceof XrpcError) || e.status === 429 || e.status >= 500
      if (!retry || attempt >= 6) throw e
      await new Promise((r) => setTimeout(r, Math.min(60_000, 1000 * 2 ** attempt)))
    }
  }
}

export async function importLetta(dir: string, target: ImportTarget, print: ((line: string) => void) | Progress, opts: { agentName: string; restart?: boolean }) {
  const p: Progress = typeof print === 'function' ? { step: () => undefined, line: print, done: () => undefined } : print
  const manifest = readJson(join(dir, 'manifest.json'), undefined) as { format?: string; messages?: number; passages?: number } | undefined
  if (!manifest || !String(manifest.format ?? '').startsWith('letta-export/')) throw new Error(`${dir} is not a Letta export (no manifest.json with format letta-export/1)`)
  const agent = readJson(join(dir, 'agent.json'), {}) as LettaAgent
  const did = (await target.describe()).did
  const converter = new LettaConverter({ id: String(agent.id ?? 'unknown'), name: agent.name, model: agent.llm_config?.model ?? agent.model }, { owner: '', agent: did })
  const progressPath = join(dir, `.languid-import-${opts.agentName}.json`)
  const done: number = opts.restart ? 0 : (readJson(progressPath, { batches: 0 }) as { batches: number }).batches
  if (done) p.line(`resuming: the first ${done.toLocaleString('en-US')} batches were sent before`)
  const seen = { rows: 0, passages: 0 }
  const s = converter.stats
  const where = () =>
    seen.passages
      ? `archival memory ${ofTotal(seen.passages, manifest.passages)}`
      : `messages ${ofTotal(seen.rows, manifest.messages)}: ${s.threads.toLocaleString('en-US')} threads, ${s.messages.toLocaleString('en-US')} messages, ${s.calls.toLocaleString('en-US')} tool calls`
  let batch: ImportWrite[] = []
  let bytes = 0
  let n = 0
  let written = 0
  const started = Date.now()
  const flush = async (finish: boolean) => {
    n++
    if (n > done || finish) {
      written += (await send(target, n > done ? batch : [], finish)).written
      writeFileSync(progressPath, JSON.stringify({ batches: n, at: new Date().toISOString() }) + '\n')
      p.step(`writing to ${opts.agentName}: ${where()} (${written.toLocaleString('en-US')} saved, ${Math.round((Date.now() - started) / 1000)}s)`)
    } else p.step(`skipping what was sent before: ${where()}`)
    batch = []
    bytes = 0
  }
  p.step(`writing to ${opts.agentName}: memory blocks`)
  for await (const w of exportWrites(dir, converter, agent, seen)) {
    const size = JSON.stringify(w).length
    if (batch.length && (batch.length >= IMPORT_BATCH || bytes + size > BATCH_BYTES)) await flush(false)
    batch.push(w)
    bytes += size
  }
  p.step(`writing to ${opts.agentName}: finishing`)
  await flush(true)
  p.done()
  return { written, stats: converter.stats }
}
