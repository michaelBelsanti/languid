// Development PLC directory: the official did-plc server with its in-memory
// database, plus an append-only operation journal (JSON lines) so identities
// survive restarts. Not a production PLC.
//
// Each line holds an operation that was validated when it was added, with its
// CID and any CIDs it nullified, so a restart loads it straight into memory
// instead of re-verifying every signature (30k ops took minutes). A legacy
// plc-ops.json array is converted once.
const fs = require('node:fs')
const { CID } = require('multiformats/cid')
const { cidForCbor } = require('@atproto/common/dist/index.js')
const { PlcServer, Database } = require('@did-plc/server')

const journal = process.env.PLC_JOURNAL || '/state/plc-ops.jsonl'
const port = Number(process.env.PLC_PORT || 2582)

/** Put a journaled op into the mock database as-is. */
function load(db, { did, operation, cid, at, nullified }) {
  const ops = (db.contents[did] ??= [])
  if (nullified?.length) for (const op of ops) if (nullified.includes(op.cid.toString())) op.nullified = true
  ops.push({ did, operation, cid: CID.parse(cid), nullified: false, createdAt: new Date(at) })
}

/** Convert the old whole-file JSON journal to JSON lines (once). */
async function migrate() {
  const legacy = journal.replace(/\.jsonl$/, '.json')
  if (legacy === journal || fs.existsSync(journal) || !fs.existsSync(legacy)) return
  const at = fs.statSync(legacy).mtime.toISOString()
  const lines = []
  for (const { did, operation } of JSON.parse(fs.readFileSync(legacy, 'utf8'))) {
    lines.push(JSON.stringify({ did, operation, cid: (await cidForCbor(operation)).toString(), at }) + '\n')
  }
  fs.writeFileSync(journal + '.tmp', lines.join(''), { mode: 0o600 })
  fs.renameSync(journal + '.tmp', journal)
  fs.renameSync(legacy, legacy + '.migrated')
  console.log(`converted ${lines.length} ops from ${legacy}`)
}

async function main() {
  await migrate()
  const db = Database.mock()
  let loaded = 0
  if (fs.existsSync(journal)) {
    for (const line of fs.readFileSync(journal, 'utf8').split('\n')) {
      if (!line) continue
      try {
        load(db, JSON.parse(line))
        loaded++
      } catch {
        // A torn last line from a crash mid-write: drop it.
      }
    }
  }
  const fd = fs.openSync(journal, 'a', 0o600)
  const add = db.validateAndAddOp.bind(db)
  db.validateAndAddOp = async (did, operation) => {
    const cids = (o) => o.cid.toString()
    const before = new Set((db.contents[did] ?? []).filter((o) => o.nullified).map(cids))
    await add(did, operation)
    const ops = db.contents[did]
    const last = ops[ops.length - 1]
    const entry = { did, operation, cid: cids(last), at: last.createdAt.toISOString() }
    const nullified = ops.filter((o) => o.nullified && !before.has(cids(o))).map(cids)
    if (nullified.length) entry.nullified = nullified
    fs.writeSync(fd, JSON.stringify(entry) + '\n')
  }
  await PlcServer.create({ db, port }).start()
  console.log(`dev PLC listening on ${port} (${loaded} ops loaded)`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
