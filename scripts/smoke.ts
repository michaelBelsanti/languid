// After a deploy: is the service up, running the commit just deployed, and serving signed-out pages?
// Runs src/smoke.ts's checks, retrying for up to two minutes while the new machine takes over, and
// exits non-zero, loudly, when they still fail. `just deploy-host` runs it last.
//
//   node scripts/smoke.ts [https://languid.ai] [--version <commit>]

import { smoke } from '../src/smoke.ts'

const args = process.argv.slice(2)
const at = args.indexOf('--version')
const version = at >= 0 ? args[at + 1] : undefined
const base = args.find((a, i) => !a.startsWith('--') && (at < 0 || i !== at + 1)) ?? 'https://languid.ai'
const deadline = Date.now() + 120_000

let failures: string[] = []
for (let attempt = 1; ; attempt++) {
  failures = await smoke(base, { ...(version ? { version } : {}) })
  if (!failures.length || Date.now() > deadline) break
  console.error(`smoke: ${failures.length} check(s) failing, trying again (${attempt})`)
  await new Promise((r) => setTimeout(r, 10_000))
}
if (failures.length) {
  console.error(`\n✗ SMOKE CHECK FAILED on ${base}${version ? ` (expected ${version})` : ''}:`)
  for (const f of failures) console.error(`    ${f}`)
  console.error('\nThe deploy went out but the service is not healthy. Look now: just logs, fly releases -a languid-nimbus --image')
  process.exit(1)
}
console.log(`smoke: ${base}${version ? ` runs ${version} and` : ''} passes every check`)
