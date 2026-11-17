const fs = require('node:fs')
const args = process.argv.slice(2)
let top = 10
const i = args.indexOf('--top')
if (i >= 0) top = Number(args.splice(i, 2)[1])
let text
try {
  text = fs.readFileSync(args[0], 'utf8')
} catch (e) {
  console.error(`wordfreq: ${e.message}`)
  process.exit(1)
}
const counts = new Map()
for (const w of text.toLowerCase().match(/[a-z']+/g) ?? []) counts.set(w, (counts.get(w) ?? 0) + 1)
const rows = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, top)
for (const [w, n] of rows) console.log(`${n} ${w}`)
