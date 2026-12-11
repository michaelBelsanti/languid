// Copy lint: user-facing text never calls an agent or bot "it". Agents are named, called "your agent",
// or "they" (docs/design-system.md, Copy). This catches the common slips; it can't catch them all.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const root = path.resolve(import.meta.dirname, '..')

/** Files whose strings people read: pages, the chat, the docs index and the public docs. */
function files(): string[] {
  const src = fs.readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('-page.ts')).map((f) => `src/${f}`)
  const docs = fs.readdirSync(path.join(root, 'docs/site')).filter((f) => f.endsWith('.md')).map((f) => `docs/site/${f}`)
  return [
    ...src,
    'src/web.ts',
    'src/web-assets.ts',
    'src/web-scripts.ts',
    'src/agent-settings.ts',
    'src/computers.ts',
    'src/computer-risk.ts',
    'src/docs.ts',
    'src/machine-card.ts',
    'src/discord/page.ts',
    'src/telegram/page.ts',
    ...docs,
    'README.md',
  ].filter((f) => !PENDING.has(f) && fs.existsSync(path.join(root, f)))
}

/** Being rewritten in another change; take a file off this list once it passes. */
const PENDING = new Set<string>([])

/** Phrases that call an agent or bot "it". */
const RULES: { why: string; re: RegExp }[] = [
  { why: '"it" doing what only an agent does', re: /\b(it|it's)\s+(answers|talks|decides|thinks|knows|remembers|hears|replies|walks you|starts out knowing|has something to add)\b/i },
  { why: '"its" before something an agent has', re: /\bits\s+(owner|memory|instructions|handle|display name|threads|settings|model|blocks|persona|system prompt|own rules|profile|first thread|feedback tool|next turn|own space|own PDS|public repo)\b/i },
  { why: '"it" as the one you talk to', re: /\b(send it a|mention it|DM it|talk to it|chat with it)\b/i },
  { why: 'an agent or bot as "itself"', re: /\b(agent|bot)\b[^.?!\n]{0,20}\bitself\b/i },
]

test('user-facing copy never calls an agent or bot "it"', () => {
  const found: string[] = []
  for (const f of files()) {
    const lines = fs.readFileSync(path.join(root, f), 'utf8').split('\n')
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return // code comments aren't copy
      for (const r of RULES) {
        const m = line.match(r.re)
        if (m) found.push(`${f}:${i + 1}: ${r.why}: "${m[0]}"`)
      }
    })
  }
  assert.deepEqual(found, [], `Name the agent, say "your agent", or rephrase:\n${found.join('\n')}`)
})
