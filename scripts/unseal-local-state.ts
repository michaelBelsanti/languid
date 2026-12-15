// Rewrites this computer's ~/.languid/state.json in plain text (mode 0600, as laptops keep it) when
// something sealed it, so the plain `languid` CLI opens it again ("state.json holds sealed secrets: set
// LANGUID_SECRET_KEY"). Tries the service's key (from `just secrets`, when there is one), then the
// fixed keys the tests use, which is what sealed it on 2026-12-08. Run it as `just unseal-local-state`.
// Never on the service host, whose state must stay sealed.

import { home, loadState, saveState, type State } from '../src/state.ts'
import { dropped } from '../src/dropped.ts'

if (process.env.FLY_APP_NAME || process.env.LANGUID_SELFHOST) {
  console.error('refusing: this looks like a service host, whose state.json stays sealed')
  process.exit(1)
}
const keys = [process.env.LANGUID_SECRET_KEY, ...[7, 9].map((b) => Buffer.alloc(32, b).toString('base64'))].filter(Boolean) as string[]
let state: State | undefined
for (const k of keys) {
  process.env.LANGUID_SECRET_KEY = k
  try {
    state = loadState()
    break
  } catch (e) {
    dropped('not this key: try the next', e)
  }
}
delete process.env.LANGUID_SECRET_KEY
if (!state) {
  console.error(`${home()}/state.json doesn't open with any key this script knows; sign in again with languid login`)
  process.exit(1)
}
saveState(state)
console.log(`${home()}/state.json is plain again`)
