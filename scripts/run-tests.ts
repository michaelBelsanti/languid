// Partition tests into PDS-backed (stack) and standalone (unit) pools so both run in parallel
// at appropriate concurrencies without starving pure unit tests behind the Docker PDS.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const TEST_DIR = path.join(ROOT, 'test')
const ENV_FILE = path.join(ROOT, '.dev/stack.env')

// Slowest first, so the pool's last minutes aren't one long file alone: Tangled CI's per-file times, 2026-12-15
// (scripts/test-timing-reporter.ts prints them at the end of every run).
const HEAVY_STACK = [
  'test/agents.test.ts',
  'test/approval-records.test.ts',
  'test/resume-after-restart.test.ts',
  'test/wakeups-e2e.test.ts',
  'test/machine-turn.test.ts',
  'test/chat.test.ts',
  'test/agent-settings.test.ts',
  'test/server.test.ts',
  'test/stub-service.test.ts',
  'test/memory-files.test.ts',
  'test/letta-import.test.ts',
  'test/telemetry.test.ts',
  'test/link-agent.test.ts',
  'test/messaging-e2e.test.ts',
  'test/computers.test.ts',
  'test/grading-e2e.test.ts',
  'test/authority.test.ts',
  'test/routine-pause-server.test.ts',
  'test/evals.test.ts',
  'test/wakeups-server.test.ts',
  'test/compaction.test.ts',
  'test/oauth.test.ts',
]

const HEAVY_UNIT = [
  'test/eval-fixtures.test.ts',
  'test/letta-import.test.ts',
  'test/remote-jobs.test.ts',
  'test/mcp.test.ts',
  'test/docs-links.test.ts',
  'test/desktop.test.ts',
  'test/import-jobs.test.ts',
  'test/import-sync.test.ts',
  'test/training.test.ts',
]

function orderFiles(files: string[], priority: string[]): string[] {
  const rank = new Map(priority.map((f, i) => [f, i]))
  return [...files].sort((a, b) => {
    const ra = rank.get(a) ?? Number.MAX_SAFE_INTEGER
    const rb = rank.get(b) ?? Number.MAX_SAFE_INTEGER
    return ra !== rb ? ra - rb : a.localeCompare(b)
  })
}

function isStackTest(rel: string): boolean {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  return /skipWithoutStack|LANGUID_PDS|dev PDS/.test(src)
}

/**
 * How many CPUs this process may really use: a container's cgroup quota (cpu.max, or cfs_quota_us on cgroup v1),
 * which nproc and os.availableParallelism() don't see, else the CPUs it can run on. Tangled CI's runner shows
 * 20 CPUs, but at 5 stack and 8 unit files at once every test ran about 4 times slower (2026-12-15).
 */
function cpuBudget(): { cpus: number; from: string } {
  const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '')
  const quota = (q: number, p: number) => (q > 0 && p > 0 ? Math.max(1, Math.floor(q / p)) : undefined)
  const [q2, p2] = read('/sys/fs/cgroup/cpu.max').split(/\s+/)
  const v2 = q2 && q2 !== 'max' ? quota(Number(q2), Number(p2)) : undefined
  if (v2) return { cpus: v2, from: 'cgroup cpu.max' }
  const v1 = quota(Number(read('/sys/fs/cgroup/cpu/cpu.cfs_quota_us')), Number(read('/sys/fs/cgroup/cpu/cpu.cfs_period_us')))
  if (v1) return { cpus: v1, from: 'cgroup cfs quota' }
  return { cpus: os.availableParallelism(), from: 'available CPUs' }
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

function poolConcurrency(envName: string, fallback: number): number {
  const raw = Number(process.env[envName])
  return Number.isInteger(raw) && raw > 0 ? raw : fallback
}

function spawnPool(name: string, files: string[], concurrency: number, buffered: boolean): Promise<{ code: number; output: string }> {
  if (!files.length) return Promise.resolve({ code: 0, output: '' })
  const args = [
    ...(fs.existsSync(ENV_FILE) ? [`--env-file-if-exists=${ENV_FILE}`] : []),
    // Each test process gets a LANGUID_HOME of its own unless the test sets one (test/setup-home.ts).
    `--import=${path.join(ROOT, 'test/setup-home.ts')}`,
    '--test',
    `--test-concurrency=${concurrency}`,
    // The usual spec output, and each file's time at the end (scripts/test-timing-reporter.ts).
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    `--test-reporter=${path.join(ROOT, 'scripts/test-timing-reporter.ts')}`,
    '--test-reporter-destination=stdout',
    ...files,
  ]
  const started = Date.now()
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', buffered ? 'pipe' : 'inherit', buffered ? 'pipe' : 'inherit'],
    })
    const chunks: Buffer[] = []
    if (buffered) {
      child.stdout?.on('data', (d: Buffer) => chunks.push(d))
      child.stderr?.on('data', (d: Buffer) => chunks.push(d))
    }
    child.on('error', (err) => {
      resolve({ code: 1, output: `[${name}] failed to spawn: ${err.message}\n` })
    })
    child.on('close', (code) => {
      const took = `[${name}] ${files.length} files at concurrency ${concurrency}: ${((Date.now() - started) / 1000).toFixed(0)}s\n`
      if (!buffered) process.stdout.write(took)
      resolve({ code: code ?? 1, output: buffered ? Buffer.concat(chunks).toString('utf8') + took : '' })
    })
  })
}

async function main() {
  const argv = process.argv.slice(2)
  const unitOnly = argv.includes('--unit')
  const explicit = argv.filter((a) => !a.startsWith('--'))
  // --shard=k/n: CI's k-th of n containers (.tangled/workflows/ci*.yaml). The stack files are dealt out slowest
  // first, back and forth, so each shard gets a like share of the slow ones; unit files run in shard 1 only.
  const shardArg = /^--shard=(\d+)\/(\d+)$/.exec(argv.find((a) => a.startsWith('--shard=')) ?? '')
  const shard = shardArg ? { k: Number(shardArg[1]), n: Number(shardArg[2]) } : { k: 1, n: 1 }
  const mine = (files: string[]) => files.filter((_, i) => {
    const round = Math.floor(i / shard.n)
    const seat = i % shard.n
    return (round % 2 === 0 ? seat : shard.n - 1 - seat) === shard.k - 1
  })

  if (explicit.length > 0) {
    const res = await spawnPool('explicit', explicit, poolConcurrency('LANGUID_STACK_CONCURRENCY', 5), false)
    process.exit(res.code)
  }

  const all = fs.readdirSync(TEST_DIR)
    .filter((f) => f.endsWith('.test.ts'))
    .sort()
    .map((f) => `test/${f}`)

  const allStack = orderFiles(all.filter(isStackTest), HEAVY_STACK)
  const stackSet = new Set(allStack)
  const stack = mine(allStack)
  const unit = shard.k === 1 ? orderFiles(all.filter((f) => !stackSet.has(f)), HEAVY_UNIT) : []
  if (shard.n > 1) console.log(`shard ${shard.k} of ${shard.n}: ${stack.length} of ${allStack.length} stack files${unit.length ? ', and the unit files' : ''}`)
  if (argv.includes('--list')) {
    for (const f of stack) console.log(`stack ${f}`)
    for (const f of unit) console.log(`unit  ${f}`)
    process.exit(0)
  }

  if (unitOnly) {
    const res = await spawnPool('unit', unit, poolConcurrency('LANGUID_UNIT_CONCURRENCY', 8), false)
    process.exit(res.code)
  }

  // Both pools share the CPUs with the dev PDS: about a third to stack files (each boots a service and drives the
  // PDS), the rest to unit files, one left for the PDS.
  const budget = cpuBudget()
  const stackConc = poolConcurrency('LANGUID_STACK_CONCURRENCY', clamp(Math.floor(budget.cpus / 3), 2, 5))
  const unitConc = poolConcurrency('LANGUID_UNIT_CONCURRENCY', clamp(budget.cpus - stackConc - 1, 2, 8))
  console.log(`running ${unit.length} unit files (concurrency ${unitConc}) + ${stack.length} stack files (concurrency ${stackConc}) on ${budget.cpus} CPUs (${budget.from})`)

  const [unitRes, stackRes] = await Promise.all([
    spawnPool('unit', unit, unitConc, true),
    spawnPool('stack', stack, stackConc, false),
  ])
  if (unitRes.output) {
    process.stdout.write(`\n--- unit pool (${unit.length} files, exit ${unitRes.code}) ---\n${unitRes.output}`)
  }
  process.exit(stackRes.code !== 0 ? stackRes.code : unitRes.code)
}

await main()
