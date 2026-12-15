// Partition tests into PDS-backed (stack) and standalone (unit) pools so both run in parallel
// at appropriate concurrencies without starving pure unit tests behind the Docker PDS.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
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

function poolConcurrency(envName: string, fallback: number): number {
  const raw = Number(process.env[envName])
  return Number.isInteger(raw) && raw > 0 ? raw : fallback
}

function spawnPool(name: string, files: string[], concurrency: number, buffered: boolean): Promise<{ code: number; output: string }> {
  if (!files.length) return Promise.resolve({ code: 0, output: '' })
  const args = [
    ...(fs.existsSync(ENV_FILE) ? [`--env-file-if-exists=${ENV_FILE}`] : []),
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

  if (explicit.length > 0) {
    const res = await spawnPool('explicit', explicit, poolConcurrency('LANGUID_STACK_CONCURRENCY', 5), false)
    process.exit(res.code)
  }

  const all = fs.readdirSync(TEST_DIR)
    .filter((f) => f.endsWith('.test.ts'))
    .sort()
    .map((f) => `test/${f}`)

  const stack = orderFiles(all.filter(isStackTest), HEAVY_STACK)
  const stackSet = new Set(stack)
  const unit = orderFiles(all.filter((f) => !stackSet.has(f)), HEAVY_UNIT)

  if (unitOnly) {
    const res = await spawnPool('unit', unit, poolConcurrency('LANGUID_UNIT_CONCURRENCY', 8), false)
    process.exit(res.code)
  }

  const unitConc = poolConcurrency('LANGUID_UNIT_CONCURRENCY', 8)
  const stackConc = poolConcurrency('LANGUID_STACK_CONCURRENCY', 5)
  console.log(`running ${unit.length} unit files (concurrency ${unitConc}) + ${stack.length} stack files (concurrency ${stackConc})`)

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
