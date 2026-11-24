// Summarize a .cpuprofile (src/boot-profile.ts): the longest stretches the event loop stayed busy,
// and for each, where the time went (self time by function, and the outermost app frames).
// Usage: node scripts/cpuprofile-top.ts boot-….cpuprofile [--min-ms 200]

import fs from 'node:fs'

const [file, ...rest] = process.argv.slice(2)
if (!file) throw new Error('usage: node scripts/cpuprofile-top.ts <file.cpuprofile> [--min-ms 200]')
const minMs = Number(rest[rest.indexOf('--min-ms') + 1] ?? 200) || 200
const p = JSON.parse(fs.readFileSync(file, 'utf8')) as {
  nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; children?: number[] }[]
  samples: number[]
  timeDeltas: number[]
}
const byId = new Map(p.nodes.map((n) => [n.id, n]))
const parent = new Map<number, number>()
for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
const name = (id: number) => {
  const f = byId.get(id)!.callFrame
  return `${f.functionName || '(anonymous)'} ${f.url.replace(/^.*\/(src|node_modules)\//, '$1/')}:${f.lineNumber + 1}`
}
const idle = (id: number) => ['(idle)', '(program)', '(root)'].includes(byId.get(id)!.callFrame.functionName)
const stack = (id: number) => {
  const out: number[] = []
  for (let x: number | undefined = id; x !== undefined; x = parent.get(x)) out.push(x)
  return out
}

// Busy stretches: consecutive samples not idle.
const runs: { start: number; ms: number; samples: { id: number; ms: number }[] }[] = []
let t = 0
let cur: (typeof runs)[number] | undefined
let total = 0
const self = new Map<string, number>()
p.samples.forEach((id, i) => {
  const dt = (p.timeDeltas[i + 1] ?? 0) / 1000
  t += (p.timeDeltas[i] ?? 0) / 1000
  if (idle(id)) {
    if (cur) runs.push(cur)
    cur = undefined
    return
  }
  total += dt
  self.set(name(id), (self.get(name(id)) ?? 0) + dt)
  cur ??= { start: t, ms: 0, samples: [] }
  cur.ms += dt
  cur.samples.push({ id, ms: dt })
})
if (cur) runs.push(cur)

const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `    ${v.toFixed(0).padStart(6)}ms  ${k}`).join('\n')
console.log(`busy ${total.toFixed(0)}ms over ${(t / 1000).toFixed(1)}s; self time:\n${top(self, 25)}\n`)
for (const r of runs.filter((r) => r.ms >= minMs).sort((a, b) => b.ms - a.ms).slice(0, 10)) {
  const s = new Map<string, number>()
  const outer = new Map<string, number>()
  for (const x of r.samples) {
    s.set(name(x.id), (s.get(name(x.id)) ?? 0) + x.ms)
    // The outermost frames from the app's own source.
    const app = stack(x.id).filter((y) => byId.get(y)!.callFrame.url.includes('/src/')).reverse().slice(0, 3).map(name).join(' > ')
    outer.set(app || '(none)', (outer.get(app || '(none)') ?? 0) + x.ms)
  }
  console.log(`busy ${r.ms.toFixed(0)}ms from ${(r.start / 1000).toFixed(2)}s\n  self:\n${top(s, 12)}\n  outer app frames:\n${top(outer, 8)}\n`)
}
