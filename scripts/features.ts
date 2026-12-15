// docs/context/features.json: every page a person reaches, where its code and test are, and the seed
// `just see <name>` uses for it. Made from the route table: the paths src/routes/*.ts match on, plus the
// pages still in server.ts's if-chain (EXTRA below). test/routes-dispatch.test.ts fails when the file is
// out of date; `just features` writes it again, keeping each entry's seed and test.
//
//   node scripts/features.ts          write docs/context/features.json
//   node scripts/features.ts --check  exit 1 when it's out of date
//   node scripts/features.ts --list   name and route, one per line

import fs from 'node:fs'
import path from 'node:path'

/** query: kept by hand, added to the route by `just see` ({agent} and {thread} filled in). */
export type Feature = { name: string; route: string; query?: string; module: string; seed: 'owner' | 'thread' | 'approval'; test: string }

const root = path.resolve(import.meta.dirname, '..')
const file = path.join(root, 'docs/context/features.json')

/** Pages served from server.ts's if-chain, not src/routes/. */
const EXTRA: Feature[] = [
  { name: 'home', route: '/', module: 'src/server.ts', seed: 'owner', test: 'test/home-page.test.ts' },
  { name: 'chat', route: '/agents/{agent}?thread={thread}', module: 'src/chat-page.ts', seed: 'thread', test: 'test/chat.test.ts' },
  { name: 'chat-approval', route: '/agents/{agent}?thread={thread}', module: 'src/chat-page.ts', seed: 'approval', test: 'test/approval-records.test.ts' },
  { name: 'memory', route: '/agents/{agent}/memory', module: 'src/memory-page.ts', seed: 'owner', test: 'test/memory-page.test.ts' },
  { name: 'routines', route: '/agents/{agent}/routines', module: 'src/machines-page.ts', seed: 'owner', test: 'test/routines-page.test.ts' },
]

/** The paths src/routes/*.ts match on: string literals in each `match:`, with `${X}` constants resolved. */
export function routeModulePaths(): { file: string; path: string; prefix: boolean }[] {
  const dir = path.join(root, 'src', 'routes')
  const constants = new Map<string, string>()
  for (const f of fs.readdirSync(path.join(root, 'src'), { recursive: true }) as string[]) {
    if (!f.endsWith('.ts')) continue
    for (const m of fs.readFileSync(path.join(root, 'src', f), 'utf8').matchAll(/export const ([A-Z_]+_PATH) = '([^']+)'/g)) constants.set(m[1], m[2])
  }
  const out: { file: string; path: string; prefix: boolean }[] = []
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).sort()) {
    for (const line of fs.readFileSync(path.join(dir, name), 'utf8').split('\n')) {
      if (!/\bmatch: \(url(?:, req)?\) =>/.test(line)) continue
      for (const m of line.matchAll(/url\.pathname(?: === |\.startsWith\()(?:'([^']+)'|`([^`]+)`|([A-Z_]+_PATH))/g)) {
        const raw = m[1] ?? m[2] ?? `\${${m[3]}}`
        const resolved = raw.replace(/\$\{([A-Z_]+_PATH)\}/g, (_, c: string) => {
          const v = constants.get(c)
          if (!v) throw new Error(`${name}: unknown ${c}`)
          return v
        })
        out.push({ file: name, path: resolved, prefix: m[0].includes('startsWith') })
      }
    }
  }
  return out
}

const nameOf = (p: string) => p.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'home'

/** The features the route table has now, keeping seed and test from `kept`. */
export function features(kept: Feature[] = []): Feature[] {
  const old = new Map(kept.map((f) => [f.name, f]))
  const seen = new Set<string>()
  const out: Feature[] = []
  for (const f of EXTRA) {
    seen.add(f.name)
    out.push({ ...f, ...(old.get(f.name) ? { seed: old.get(f.name)!.seed, test: old.get(f.name)!.test } : {}) })
  }
  for (const r of routeModulePaths()) {
    if (r.prefix && !r.path.endsWith('/')) continue // a family of paths (/static…), not a page
    const name = nameOf(r.path) + (r.prefix ? '-item' : '')
    if (seen.has(name)) continue
    seen.add(name)
    const base = r.file.replace(/\.ts$/, '')
    const guess = [`test/${base}-page.test.ts`, `test/${base}.test.ts`, `test/${base}-routes.test.ts`].find((t) => fs.existsSync(path.join(root, t))) ?? 'test/routes-dispatch.test.ts'
    const prev = old.get(name)
    out.push({ name, route: r.prefix ? `${r.path}{id}` : r.path, ...(prev?.query ? { query: prev.query } : {}), module: `src/routes/${r.file}`, seed: prev?.seed ?? 'owner', test: prev?.test ?? guess })
  }
  return out
}

export function render(list: Feature[]): string {
  const about = 'Pages, their code, test and `just see` seed. Made by scripts/features.ts from the route table: run `just features` after adding a route.'
  return `{\n  "about": ${JSON.stringify(about)},\n  "features": [\n${list.map((f) => `    ${JSON.stringify(f)}`).join(',\n')}\n  ]\n}\n`
}

function read(): Feature[] {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')).features
  } catch {
    return []
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const now = render(features(read()))
  if (process.argv.includes('--list')) {
    for (const f of features(read())) console.log(`${f.name.padEnd(28)} ${f.route}`)
  } else if (process.argv.includes('--check')) {
    const on = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    if (on !== now) {
      console.error('docs/context/features.json is out of date: run just features')
      process.exit(1)
    }
  } else {
    fs.writeFileSync(file, now)
    console.log(`docs/context/features.json: ${features(read()).length} features`)
  }
}
