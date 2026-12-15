// Partition tests into PDS-backed (stack) and standalone (unit) pools so both run in parallel
// at appropriate concurrencies without starving pure unit tests behind the Docker PDS.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const TEST_DIR = path.join(ROOT, 'test')
const ENV_FILE = path.join(ROOT, '.dev/stack.env')

// Test files' seconds on Tangled CI (median of a day's runs, 2026-12-15), for sharding and for running the slowest
// first, so a pool's last minutes aren't one long file alone. A file not listed counts as TIMING_DEFAULT. Refresh
// from a CI run's "slowest test files" lines when the balance drifts.
const TIMINGS: Record<string, number> = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/timings.json'), 'utf8'))
const TIMING_DEFAULT = { stack: 8, unit: 1 }
const timeOf = (f: string, pool: 'stack' | 'unit' = 'stack') => TIMINGS[f] ?? TIMING_DEFAULT[pool]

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
  // --shard=k/n: CI's k-th of n containers (.tangled/workflows/ci*.yaml), running its share of the stack files and of
  // the unit files by their measured time (test/timings.json).
  const shardArg = /^--shard=(\d+)\/(\d+)$/.exec(argv.find((a) => a.startsWith('--shard=')) ?? '')
  const shard = shardArg ? { k: Number(shardArg[1]), n: Number(shardArg[2]) } : { k: 1, n: 1 }
  // Longest first, each to the shard with the least time so far: the shards finish together.
  const mine = (files: string[], pool: 'stack' | 'unit') => {
    const load = Array.from({ length: shard.n }, () => 0)
    const out: string[] = []
    for (const f of [...files].sort((a, b) => timeOf(b, pool) - timeOf(a, pool) || a.localeCompare(b))) {
      const k = load.indexOf(Math.min(...load))
      load[k] += timeOf(f, pool)
      if (k === shard.k - 1) out.push(f)
    }
    return out
  }

  if (explicit.length > 0) {
    const res = await spawnPool('explicit', explicit, poolConcurrency('LANGUID_STACK_CONCURRENCY', 5), false)
    process.exit(res.code)
  }

  const all = fs.readdirSync(TEST_DIR)
    .filter((f) => f.endsWith('.test.ts'))
    .sort()
    .map((f) => `test/${f}`)

  const allStack = all.filter(isStackTest).sort((a, b) => timeOf(b) - timeOf(a) || a.localeCompare(b))
  const stackSet = new Set(allStack)
  const stack = mine(allStack, 'stack')
  const allUnit = orderFiles(all.filter((f) => !stackSet.has(f)), HEAVY_UNIT)
  const unit = shardArg ? mine(allUnit, 'unit') : allUnit
  if (shard.n > 1) console.log(`shard ${shard.k} of ${shard.n}: ${stack.length} of ${allStack.length} stack files, ${unit.length} of ${allUnit.length} unit files`)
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

  // In a CI shard the unit files (Chrome among them) run first, then the stack files: run side by side, chromium and
  // eight unit workers took the CPU the dev PDS needed, and stack files ran 4 to 8 times slower (2026-12-15).
  const [unitRes, stackRes] = shardArg
    ? [await spawnPool('unit', unit, unitConc, true), await spawnPool('stack', stack, stackConc, false)]
    : await Promise.all([spawnPool('unit', unit, unitConc, true), spawnPool('stack', stack, stackConc, false)])
  if (unitRes.output) {
    process.stdout.write(`\n--- unit pool (${unit.length} files, exit ${unitRes.code}) ---\n${unitRes.output}`)
  }
  process.exit(stackRes.code !== 0 ? stackRes.code : unitRes.code)
}

await main()
