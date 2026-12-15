// A node:test reporter that prints each test file's time, slowest first, when the run ends: how CI finds where
// its minutes go. scripts/run-tests.ts adds it beside the usual spec reporter.
import path from 'node:path'

type Event = { type: string; data: { file?: string; nesting?: number; details?: { duration_ms?: number } } }

export default async function* timings(source: AsyncIterable<Event>): AsyncGenerator<string> {
  const byFile = new Map<string, number>()
  for await (const e of source) {
    if ((e.type === 'test:pass' || e.type === 'test:fail') && e.data.nesting === 0 && e.data.file) {
      const f = path.relative(process.cwd(), e.data.file)
      byFile.set(f, (byFile.get(f) ?? 0) + (e.data.details?.duration_ms ?? 0))
    }
  }
  const rows = [...byFile].sort((a, b) => b[1] - a[1])
  const top = Number(process.env.LANGUID_TEST_TIMINGS) || 25
  yield `\n-- slowest test files (of ${rows.length}, summed test time) --\n`
  for (const [f, ms] of rows.slice(0, top)) yield `${(ms / 1000).toFixed(1).padStart(7)}s  ${f}\n`
}
