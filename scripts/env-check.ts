// The deploy gate's check of deploy/fly/host.toml's [env] against src/config.ts (`just deploy-host` runs it in
// _preflight): a value languid serve would refuse at boot fails the deploy before it starts. Fly secrets aren't
// read here; their kinds are mostly secrets, which aren't checked.
//
//   node scripts/env-check.ts [deploy/fly/host.toml]

import fs from 'node:fs'
import path from 'node:path'
import { checkEnv, ENV } from '../src/config.ts'

const file = process.argv[2] ?? path.join(import.meta.dirname, '..', 'deploy/fly/host.toml')
const toml = fs.readFileSync(file, 'utf8')
const section = /^\[env\]\n([\s\S]*?)(?=^\[)/m.exec(toml)?.[1] ?? ''
const env: Record<string, string> = {}
for (const m of section.matchAll(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*"((?:[^"\\]|\\.)*)"/gm)) env[m[1]] = m[2]
const problems = checkEnv(env)
const unknown = Object.keys(env).filter((n) => n.startsWith('LANGUID_') && !(n in ENV))
if (unknown.length) console.log(`env-check: ${unknown.join(', ')} in ${path.basename(file)} but not read by the code (src/config.ts)`)
if (problems.length) {
  console.error(`env-check: ${path.basename(file)} sets values languid serve refuses:\n  ${problems.join('\n  ')}`)
  process.exit(1)
}
console.log(`env-check: ${Object.keys(env).length} variables in ${path.basename(file)} pass`)
