import fs from 'node:fs'
const file = process.env.TODO_FILE || 'todos.json'
const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { next: 1, items: [] })
const fail = (m) => (console.error(`todo: ${m}`), process.exit(1))
const [cmd, ...rest] = process.argv.slice(2)
const db = load()
const find = () => {
  const n = Number(rest[0])
  const it = db.items.find((x) => x.n === n)
  if (!rest[0] || !it) fail(`no item ${rest[0] ?? ''}`)
  return it
}
if (cmd === 'add') {
  if (!rest.length) fail('add needs text')
  db.items.push({ n: db.next, text: rest.join(' '), done: false })
  console.log(`added ${db.next++}`)
} else if (cmd === 'list') {
  for (const it of db.items) console.log(`[${it.done ? 'x' : ' '}] ${it.n} ${it.text}`)
} else if (cmd === 'done') find().done = true
else if (cmd === 'rm') {
  const it = find()
  db.items = db.items.filter((x) => x !== it)
} else fail(`unknown command ${cmd ?? ''}`)
if (cmd !== 'list') fs.writeFileSync(file, JSON.stringify(db))
