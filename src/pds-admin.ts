// The PDS admin password, which lets Languid make accounts on its PDS (agents, the ops account, sign-ups).
// Optional: a self-hosted install whose owner is on someone else's PDS, such as Bluesky's, has none, and
// makes no accounts; its agents run as accounts their owners sign in with.

import fs from 'node:fs'
import { getEnv } from './config.ts'

/** The admin password: LANGUID_PDS_ADMIN_PASSWORD, or the dev stack's (.dev/pds.env). Undefined without one. */
export function pdsAdminPassword(): string | undefined {
  const fromEnv = getEnv('LANGUID_PDS_ADMIN_PASSWORD')
  if (fromEnv) return fromEnv
  const env = new URL('../.dev/pds.env', import.meta.url)
  const m = fs.existsSync(env) && fs.readFileSync(env, 'utf8').match(/^PDS_ADMIN_PASSWORD=(\S+)$/m)
  return m ? m[1] : undefined
}

/** Whether this install can make accounts on its PDS. */
export const makesAccounts = () => pdsAdminPassword() !== undefined

export const NO_ADMIN_PASSWORD =
  'This Languid makes no accounts: it has no PDS admin password (LANGUID_PDS_ADMIN_PASSWORD). Make your agent on your own account or another account you own.'
