// One-off, for moving a PDS from the Spaces alpha image to the beta (docs/context/spaces-compat.md).
// The beta reuses the alpha's migration numbers, so on alpha data it would never build its own spaces
// tables. This drops the alpha's spaces tables and their migration rows from the account DB and every
// actor store, so the beta's migrations run. Accounts, keys, public repos, blobs and OAuth state stay.
// Space DATA is lost: export it first (LANGUID_SPACES_MOVE=export on the Languid host).
//
// Run before every start (pds-beta.Dockerfile): on a new or beta PDS it does nothing; on alpha data it
// refuses to start unless PDS_DROP_ALPHA_SPACES=1, then drops once and leaves a marker:
// node pds-drop-alpha-spaces.mjs <data dir>

import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const dir = process.argv[2] ?? process.env.PDS_DATA_DIRECTORY ?? '/pds'
const marker = path.join(dir, 'alpha-spaces-dropped')
if (fs.existsSync(marker)) process.exit(0)
const require = createRequire(fs.existsSync('/app/package.json') ? '/app/package.json' : import.meta.url)
let Database
try {
  Database = require('better-sqlite3')
} catch {
  Database = createRequire(require.resolve('@atproto/pds'))('better-sqlite3')
}

const ACCOUNT_TABLES = ['revoked_space_credential', 'space_notification_lease', 'space_notification_retry', 'kem_key_backfill_lease', 'space_deleted_notification_retry', 'space_status_notification_retry', 'space_syncer_notification_retry']
// Every actor-store table the alpha made after 001 (the beta's 001 makes the same base tables).
const KEEP = new Set(['account_pref', 'backlink', 'blob', 'record', 'record_blob', 'repo_block', 'repo_root', 'kysely_migration', 'kysely_migration_lock', 'sqlite_sequence'])

const tables = (db) => db.prepare("select name from sqlite_master where type = 'table'").all().map((r) => r.name)
const migrations = (db) => db.prepare('select name from kysely_migration order by name').all().map((r) => r.name)

const accountDb = path.join(dir, 'account.sqlite')
// A new PDS, or one already on the beta: nothing to do.
if (!fs.existsSync(accountDb)) process.exit(0)
const account = new Database(accountDb)
const names = tables(account)
const done = names.includes('kysely_migration') ? migrations(account) : []
// Alpha-shaped: the alpha's last migration ran, and the beta's spaces-migration table isn't there.
if (!done.includes('012') || names.includes('spaces_migration_state')) process.exit(0)
if (process.env.PDS_DROP_ALPHA_SPACES !== '1') {
  console.error('alpha spaces: this is Spaces alpha data, which the beta would half-migrate. Export the space data first, then start with PDS_DROP_ALPHA_SPACES=1 (docs/context/spaces-compat.md). Not starting.')
  process.exit(1)
}
account.transaction(() => {
  for (const t of ACCOUNT_TABLES) account.exec(`drop table if exists "${t}"`)
  account.prepare("delete from kysely_migration where name in ('008', '009', '010', '011', '012')").run()
  // The alpha's 011 is the beta's 008 (account_email_auth_factor): already there, so mark it done.
  account.prepare("insert into kysely_migration (name, timestamp) values ('008', ?)").run(new Date().toISOString())
})()
account.close()
console.log('alpha spaces: account DB done')

let stores = 0
let skipped = 0
const actors = path.join(dir, 'actors')
for (const shard of fs.existsSync(actors) ? fs.readdirSync(actors) : []) {
  for (const did of fs.readdirSync(path.join(actors, shard))) {
    const file = path.join(actors, shard, did, 'store.sqlite')
    if (!fs.existsSync(file)) continue
    const db = new Database(file)
    try {
      const names = migrations(db)
      if (!names.some((n) => n > '002') && !tables(db).includes('space_policy')) {
        skipped++
        continue
      }
      db.transaction(() => {
        for (const t of tables(db)) if (!KEEP.has(t)) db.exec(`drop table if exists "${t}"`)
        db.prepare("delete from kysely_migration where name > '001'").run()
      })()
      stores++
    } finally {
      db.close()
    }
  }
}
fs.writeFileSync(marker, `${new Date().toISOString()} ${stores} actor stores\n`)
console.log(`alpha spaces: ${stores} actor stores done, ${skipped} without alpha spaces tables`)
