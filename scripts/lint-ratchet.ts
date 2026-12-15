// Biome lint ratchet. Runs `biome lint` and compares warning counts per rule with
// lint-baseline.json. Fails when any rule's total goes up; when a total goes down, asks
// you to tighten the baseline. Per-file counts are kept for information only, so moving
// code between files (splitting a module) never fails on its own.
//
//   node scripts/lint-ratchet.ts            # check (just lint)
//   node scripts/lint-ratchet.ts --update   # rewrite the baseline (just lint-baseline)

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pollLoops } from './poll-loop.ts'
import { codeOnly, silentCatches } from './silent-catch.ts'

type Counts = Record<string, number>
type Baseline = { rules: Counts; files: Record<string, Counts> }
type Diagnostic = { severity: string; category?: string; message?: string; location?: { path?: string; start?: { line: number; column: number } } }
type Warning = { rule: string; file: string; line: number; column: number; message: string }

const root = path.resolve(import.meta.dirname, '..')
const baselinePath = path.join(root, 'lint-baseline.json')
const biome = path.join(root, 'node_modules', '.bin', 'biome')

function run(): Baseline & { warnings: Warning[] } {
  const res = spawnSync(biome, ['lint', '--reporter=json', '--max-diagnostics=none'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  if (res.error) throw res.error
  let report: { summary: { errors: number }; diagnostics: Diagnostic[] }
  try {
    report = JSON.parse(res.stdout)
  } catch {
    process.stderr.write(res.stdout + res.stderr)
    throw new Error('biome did not print a JSON report')
  }
  const errors = report.diagnostics.filter((d) => d.severity === 'error')
  if (errors.length) {
    // Errors aren't ratcheted: biome.json makes a rule an error where its count is already zero (empty blocks in shipped code).
    for (const d of errors) console.error(`✗ ${d.location?.path ?? '?'}:${d.location?.start?.line ?? '?'}  ${d.category ?? 'error'}: ${d.message ?? ''}`)
    console.error(`\nBiome reported ${errors.length} error(s): fix them (an empty catch: dropped('why', e) from src/dropped.ts).`)
    process.exit(1)
  }
  const rules: Counts = {}
  const files: Record<string, Counts> = {}
  const warnings: Warning[] = []
  for (const d of report.diagnostics) {
    if (d.severity !== 'warning' || !d.category?.startsWith('lint/')) continue
    const rule = d.category.slice('lint/'.length)
    const file = d.location?.path ?? '?'
    rules[rule] = (rules[rule] ?? 0) + 1
    files[file] ??= {}
    files[file][rule] = (files[file][rule] ?? 0) + 1
    warnings.push({ rule, file, line: d.location?.start?.line ?? 0, column: d.location?.start?.column ?? 0, message: d.message ?? '' })
  }
  for (const w of ourRules()) {
    rules[w.rule] = (rules[w.rule] ?? 0) + 1
    files[w.file] ??= {}
    files[w.file][w.rule] = (files[w.file][w.rule] ?? 0) + 1
    warnings.push(w)
  }
  return { warnings, rules: sortKeys(rules), files: sortKeys(Object.fromEntries(Object.entries(files).map(([f, c]) => [f, sortKeys(c)]))) }
}

/** Files git tracks or would track, relative to the root. */
function listed(): string[] {
  return spawnSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout.split('\n').filter(Boolean)
}

const shipped = (f: string) =>
  /^(src|scripts|evals)\/.*\.ts$|^packages\/[^/]+\/(src\/.*|[^/]+)\.ts$/.test(f) && !/(^|\/)(node_modules|dist|build|vendor)\/|\.d\.ts$|\.generated\./.test(f)

/**
 * Our own rules, ratcheted like the Biome rules:
 *
 * - languid/silentCatch (scripts/silent-catch.ts): an empty or comment-only catch, or a .catch that returns
 *   nothing, in shipped TypeScript, swallows a failure without a word. Use dropped('why', e) or
 *   alreadyReported from src/dropped.ts, or handle it.
 * - languid/rawEnv: process.env in src/ outside src/config.ts, where every variable is listed with its kind and
 *   checked when the service starts.
 * - languid/pollLoop (scripts/poll-loop.ts): a test polling in its own loop, by a count of tries or a Date.now()
 *   deadline; CI's slower runner kept running them out. waitFor in test/wait.ts waits by a scaled deadline.
 * - languid/rawStackSkip: a test that skips on its own check of the dev PDS (`skip: !up && …`) skips
 *   quietly even under LANGUID_REQUIRE_STACK=1, so `just check` and CI can pass without running it.
 *   Use skipWithoutStack(up) from test/stack.ts.
 */
const OUR_RULES: { rule: string; files: (f: string) => boolean; find: (text: string) => number[]; message: string }[] = [
  {
    rule: 'languid/silentCatch',
    files: (f) => shipped(f) && f !== 'scripts/silent-catch.ts',
    find: (text) => silentCatches(text).map((c) => c.index),
    message: "a failure swallowed without a word: dropped('why', e) from src/dropped.ts, or handle it",
  },
  {
    rule: 'languid/rawEnv',
    files: (f) => /^src\/.*\.ts$/.test(f) && f !== 'src/config.ts',
    find: (text) => [...codeOnly(text).code.matchAll(/\bprocess\.env\b/g)].map((m) => m.index),
    message: "process.env outside src/config.ts: getEnv('NAME') (listed in ENV there), setEnv or processEnv()",
  },
  {
    rule: 'languid/pollLoop',
    files: (f) => /^test\/.*\.ts$/.test(f) && f !== 'test/wait.ts',
    find: pollLoops,
    message: 'a hand-rolled polling loop (tries counted, or a Date.now() deadline): waitFor from test/wait.ts',
  },
  {
    rule: 'languid/rawStackSkip',
    files: (f) => /^test\/.*\.ts$/.test(f) && f !== 'test/stack.ts',
    find: (text) => [...text.matchAll(/skip:\s*\(?\s*!\s*(?:up|stackUp|pdsUp)\b|'dev PDS not running'/g)].map((m) => m.index),
    message: 'a stack test skipping on its own check: use skipWithoutStack(up) from test/stack.ts',
  },
]

function ourRules(): Warning[] {
  const out: Warning[] = []
  const files = listed()
  for (const { rule, files: matches, find, message } of OUR_RULES) {
    for (const file of files.filter(matches)) {
      let text: string
      try {
        text = fs.readFileSync(path.join(root, file), 'utf8')
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue // listed but deleted in the working tree
        throw e
      }
      for (const at of find(text)) {
        const before = text.slice(0, at)
        const line = before.split('\n').length
        out.push({ rule, file, line, column: at - before.lastIndexOf('\n'), message })
      }
    }
  }
  return out
}

/**
 * Lines added or changed since the commit that last wrote lint-baseline.json, working tree
 * included, per file. 'all' marks a file that is new since then (or untracked).
 */
function changedSinceBaseline(): Map<string, Set<number> | 'all'> {
  const out = new Map<string, Set<number> | 'all'>()
  const git = (args: string[]) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  const since = git(['log', '-1', '--format=%H', '--', 'lint-baseline.json']).stdout.trim()
  if (!since) return out
  let file = ''
  for (const line of git(['diff', '-U0', '--no-renames', since]).stdout.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line.startsWith('+++ b/') ? line.slice(6) : ''
      continue
    }
    if (line.startsWith('--- /dev/null')) {
      file = ''
      continue
    }
    const m = /^@@ -(\S+) \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!m || !file) continue
    if (m[1] === '0,0') {
      out.set(file, 'all')
      continue
    }
    const lines = out.get(file) ?? new Set<number>()
    if (lines === 'all') continue
    for (let i = 0, n = m[3] === undefined ? 1 : Number(m[3]); i < n; i++) lines.add(Number(m[2]) + i)
    out.set(file, lines)
  }
  for (const f of git(['ls-files', '--others', '--exclude-standard']).stdout.split('\n')) if (f) out.set(f, 'all')
  return out
}

function sortKeys<T>(o: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)))
}

const current = run()

if (process.argv.includes('--update')) {
  fs.writeFileSync(baselinePath, JSON.stringify({ rules: current.rules, files: current.files }, null, 2) + '\n')
  const total = Object.values(current.rules).reduce((a, b) => a + b, 0)
  console.log(`lint-baseline.json: ${total} warnings`)
  for (const [rule, n] of Object.entries(current.rules)) console.log(`  ${rule}: ${n}`)
  process.exit(0)
}

const baseline: Baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
const rules = new Set([...Object.keys(baseline.rules), ...Object.keys(current.rules)])
let worse = false
let better = false
let changes: Map<string, Set<number> | 'all'> | undefined
for (const rule of [...rules].sort()) {
  const was = baseline.rules[rule] ?? 0
  const now = current.rules[rule] ?? 0
  if (now > was) {
    worse = true
    console.error(`✗ ${rule}: ${was} → ${now} (+${now - was})`)
    const changed = (changes ??= changedSinceBaseline())
    const isNew = (w: Warning) => {
      const lines = changed.get(w.file)
      return lines === 'all' || (lines?.has(w.line) ?? false)
    }
    const show = (ws: Warning[]) => {
      for (const w of ws.slice(0, 20)) console.error(`      ${w.file}:${w.line}:${w.column}  ${w.message}`)
      if (ws.length > 20) console.error(`      … and ${ws.length - 20} more`)
    }
    const ofRule = current.warnings.filter((w) => w.rule === rule).sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column)
    const rose = new Set<string>()
    for (const [file, counts] of Object.entries(current.files)) {
      const fileWas = baseline.files[file]?.[rule] ?? 0
      const fileNow = counts[rule] ?? 0
      if (fileNow <= fileWas) continue
      rose.add(file)
      console.error(`    ${file}: ${fileWas} → ${fileNow}`)
      const all = ofRule.filter((w) => w.file === file)
      const fresh = all.filter(isNew)
      show(fresh.length ? fresh : all)
    }
    // Code moved between files (a module split) can hide a new warning in a file whose count
    // fell, so also list this rule's warnings on changed lines anywhere else.
    const elsewhere = ofRule.filter((w) => !rose.has(w.file) && isNew(w))
    if (elsewhere.length) {
      console.error('    on lines changed since the baseline, in other files:')
      show(elsewhere)
    }
  } else if (now < was) {
    better = true
    console.log(`✓ ${rule}: ${was} → ${now} (-${was - now})`)
  }
}

if (worse) {
  console.error('\nLint warnings went up (npx biome lint <file> shows them in context).')
  console.error('Run `just lint` before merging; fix new warnings or they block `just check` for everyone.')
  process.exit(1)
}
if (better) console.log('\nLint warnings went down. Tighten the baseline: just lint-baseline')
else console.log('lint: no new warnings')
