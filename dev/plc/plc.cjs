// Development PLC directory: the official did-plc server with its in-memory
// database, plus a JSON operation journal so identities survive restarts.
// Not a production PLC.
const fs = require('node:fs')
const { PlcServer, Database } = require('@did-plc/server')

const journal = process.env.PLC_JOURNAL || '/state/plc-ops.json'
const port = Number(process.env.PLC_PORT || 2582)

async function main() {
  const db = Database.mock()
  const ops = fs.existsSync(journal) ? JSON.parse(fs.readFileSync(journal, 'utf8')) : []
  for (const { did, operation } of ops) await db.validateAndAddOp(did, operation)
  const add = db.validateAndAddOp.bind(db)
  db.validateAndAddOp = async (did, operation) => {
    await add(did, operation)
    ops.push({ did, operation })
    fs.writeFileSync(journal + '.tmp', JSON.stringify(ops), { mode: 0o600 })
    fs.renameSync(journal + '.tmp', journal)
  }
  await PlcServer.create({ db, port }).start()
  console.log(`dev PLC listening on ${port} (${ops.length} ops replayed)`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
