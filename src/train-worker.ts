// `languid train work`: the computer that trains (src/training.ts). It claims the owner's queued runs one at a
// time, runs scripts/blip-ft/tinker_sft.py on Tinker with the key in TINKER_API_KEY, and reports steps,
// loss and checkpoints back. A run stopped on the page stops here at the next report.
//
// Python comes from LANGUID_TRAIN_PYTHON (a venv with tinker, tinker-cookbook and tml-renderers;
// scripts/blip-ft/tinker_sft.py says which versions), else python3.

import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Report, TrainRun } from './training.ts'
import { getEnv, processEnv } from './config.ts'

export interface WorkerClient {
  trainClaim: (worker: string) => Promise<{ key?: string; run?: TrainRun }>
  trainReport: (key: string, report: Report) => Promise<{ status: string }>
  /** A history run's examples, built on the service (src/train-dataset.ts). */
  trainGetDataset?: (key: string) => Promise<{ examples: { messages: unknown[]; tools: unknown[] }[] }>
  /** The same, streamed into a file (undefined from a service without the stream). */
  trainStreamDataset?: (key: string, file: string) => Promise<{ examples: number; drift?: { changed: number; missing: number } } | undefined>
}

/** Between asks while the service builds a run's data again (40 asks: about 20 minutes). */
export let DATASET_WAIT_MS = 30_000
export const setDatasetWait = (ms: number) => void (DATASET_WAIT_MS = ms)

/** A history run's examples as the trainer's JSONL file, in a temporary folder; undefined for a run that names its file. */
export async function datasetFile(client: WorkerClient, key: string, run: TrainRun): Promise<string | undefined> {
  if (run.data.source !== 'history') return undefined
  if (!client.trainGetDataset) throw new Error('this languid is too old to train on history: update it')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'languid-train-'))
  const file = path.join(dir, `${key}.jsonl`)
  // Streamed into the file when the service can (never the whole set in memory), waiting while it builds it again.
  if (client.trainStreamDataset) {
    for (let i = 0; ; i++) {
      try {
        const got = await client.trainStreamDataset(key, file)
        if (!got) break
        if (!got.examples) throw new Error('the run has no training examples')
        if (got.drift && (got.drift.changed || got.drift.missing)) console.error(`training data: built again; since the first build ${got.drift.changed} threads changed and ${got.drift.missing} are gone`)
        return file
      } catch (e) {
        if (i >= 40 || !/DatasetBuilding|being built again/.test(e instanceof Error ? e.message : String(e))) throw e
        await new Promise((ok) => setTimeout(ok, DATASET_WAIT_MS))
      }
    }
  }
  // The service builds the data again from the agent's records when its cache doesn't have it: wait for that.
  let got: { examples: { messages: unknown[]; tools: unknown[] }[] } | undefined
  for (let i = 0; !got; i++) {
    try {
      got = await client.trainGetDataset(key)
    } catch (e) {
      if (i >= 40 || !/DatasetBuilding|being built again/.test(e instanceof Error ? e.message : String(e))) throw e
      await new Promise((ok) => setTimeout(ok, DATASET_WAIT_MS))
    }
  }
  const { examples } = got
  if (!examples.length) throw new Error('the run has no training examples')
  await fs.writeFile(file, examples.map((e) => JSON.stringify({ messages: e.messages, tools: e.tools })).join('\n') + '\n', { mode: 0o600 })
  return file
}

const TRAINER = fileURLToPath(new URL('../scripts/blip-ft/tinker_sft.py', import.meta.url))

/** One line of the trainer's output, as a report (or nothing). */
export function parseTrainerLine(line: string): (Report & { done?: true }) | undefined {
  const step = /step (\d+)\/(\d+) loss ([\d.eE+-]+|nan)/.exec(line)
  if (step) {
    const loss = Number(step[3])
    return { step: Number(step[1]), steps: Number(step[2]), ...(Number.isFinite(loss) ? { loss: [[Number(step[1]), loss]] } : {}) }
  }
  if (!line.startsWith('{')) return undefined
  try {
    const j = JSON.parse(line)
    // A probe samples a temporary sampler to check the evals mid-run: not a checkpoint.
    if (j.probe !== undefined || j.kind === 'probe' || j.type === 'probe') return undefined
    if (typeof j.checkpoint === 'string' && Number.isInteger(j.step)) return { checkpoint: { step: j.step, sampler: j.checkpoint } }
    if (typeof j.sampler === 'string') return { checkpoint: { step: Number.isInteger(j.step) ? j.step : 0, sampler: j.sampler }, done: true }
  } catch {
    return undefined
  }
  return undefined
}

/** Run one claimed run to its end; answers with how it ended. */
export async function trainOne(client: WorkerClient, key: string, run: TrainRun, log: (s: string) => void): Promise<'done' | 'failed' | 'stopped'> {
  if (!getEnv('TINKER_API_KEY')) {
    await client.trainReport(key, { status: 'failed', error: 'TINKER_API_KEY is not set on the computer that trains.' })
    return 'failed'
  }
  let fetched: string | undefined
  try {
    fetched = await datasetFile(client, key, run)
  } catch (e) {
    await client.trainReport(key, { status: 'failed', error: `Training data: ${e instanceof Error ? e.message : e}`.slice(0, 500) })
    return 'failed'
  }
  try {
    return await trainFile(client, key, run, fetched ?? (run.data.file ?? '').replace(/^~(?=\/)/, os.homedir()), log)
  } finally {
    if (fetched) await fs.rm(path.dirname(fetched), { recursive: true, force: true })
  }
}

async function trainFile(client: WorkerClient, key: string, run: TrainRun, file: string, log: (s: string) => void): Promise<'done' | 'failed' | 'stopped'> {
  const python = getEnv('LANGUID_TRAIN_PYTHON') || 'python3'
  const args = [
    TRAINER, path.resolve(file), '--name', `${run.name}`.replace(/[^\w.-]/g, '-'), '--base', run.base,
    '--rank', String(run.settings.rank), '--batch', String(run.settings.batch), '--lr', String(run.settings.learningRate), '--epochs', String(run.settings.epochs),
    ...(run.checkEvery ? ['--save-every', String(run.checkEvery)] : []),
  ]
  log(`training ${run.name}: ${python} ${args.slice(1).join(' ')}`)
  const child = spawn(python, args, { stdio: ['ignore', 'pipe', 'pipe'], env: processEnv() })
  let pending: Report = {}
  let lastSent = 0
  let stopped = false
  let finalSampler: string | undefined
  let tail = ''
  const flush = async (force = false) => {
    if (!force && Date.now() - lastSent < 15_000 && !pending.checkpoint) return
    const report = pending
    pending = {}
    lastSent = Date.now()
    try {
      const { status } = await client.trainReport(key, report)
      if (status === 'stopped' && !stopped) {
        stopped = true
        log(`training ${run.name}: stopped from the page`)
        child.kill('SIGTERM')
      }
    } catch (e) {
      log(`training ${run.name}: report failed: ${e instanceof Error ? e.message : e}`)
      // Keep what wasn't sent for the next report.
      pending = { ...report, ...pending, loss: [...(report.loss ?? []), ...(pending.loss ?? [])] }
    }
  }
  let queue = Promise.resolve()
  const onLine = (line: string) => {
    const r = parseTrainerLine(line)
    if (!r) return
    if (r.done) finalSampler = r.checkpoint?.sampler
    pending = {
      ...pending,
      ...(r.step !== undefined ? { step: r.step } : {}),
      ...(r.steps !== undefined ? { steps: r.steps } : {}),
      ...(r.loss ? { loss: [...(pending.loss ?? []), ...r.loss] } : {}),
      ...(r.checkpoint ? { checkpoint: r.done ? { ...r.checkpoint, step: pending.step ?? r.checkpoint.step } : r.checkpoint } : {}),
    }
    queue = queue.then(() => flush())
  }
  let buf = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    buf += chunk
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (line) {
        log(line)
        onLine(line)
      }
    }
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    tail = (tail + chunk).slice(-2000)
  })
  const code = await new Promise<number | null>((ok) => child.on('close', ok))
  if (buf.trim()) onLine(buf.trim())
  await queue
  if (stopped) {
    await flush(true)
    return 'stopped'
  }
  if (code === 0 && finalSampler) {
    pending.status = 'done'
    await flush(true)
    return 'done'
  }
  const why = tail.trim().split('\n').filter(Boolean).pop() ?? `the trainer exited with ${code}`
  pending = { ...pending, status: 'failed', error: why.slice(0, 500) }
  await flush(true)
  return 'failed'
}

/** Claim and train runs until there are none (once) or forever, checking every 30 seconds. */
export async function work(client: WorkerClient, opts: { once?: boolean; log: (s: string) => void }) {
  const worker = os.hostname().replace(/\.local$/, '')
  for (;;) {
    const got = await client.trainClaim(worker)
    if (got.key && got.run) {
      const end = await trainOne(client, got.key, got.run, opts.log)
      opts.log(`training ${got.run.name}: ${end}`)
      continue
    }
    if (opts.once) return
    await new Promise((r) => setTimeout(r, 30_000))
  }
}
