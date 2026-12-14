// Letta Code's memory folder (memfs) into memory files: src/letta-memfs.ts.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { documentOf, localAgent, memfsAgents, memfsOf, readMemfs, splitFrontmatter, writeMemfs, type MemoryTarget } from '../src/letta-memfs.ts'
import { parseDocument } from '../src/files.ts'

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-memfs-'))
  const backend = path.join(home, 'lc-local-backend')
  const id = 'agent-local-8708956a-e896-4304-bc69-54a0aef0442a'
  const mem = path.join(backend, 'memfs', id, 'memory')
  const put = (rel: string, text: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(mem, rel)), { recursive: true })
    fs.writeFileSync(path.join(mem, rel), text)
  }
  put('system/persona.md', '---\ndescription: Who I am: curious, direct.\nname: persona\n---\nI am Void.\n')
  put('system/human/cameron.md', '---\ndescription: "Cameron, my \\"owner\\""\n---\nBuilds Languid.\n')
  put('MEMORY.md', '# Index\nsee reference/\n')
  put('reference/atproto/spaces.md', '---\ndescription: |\n  multi\n  line\n---\nSpaces notes\n')
  put('skills/delve/scripts/delve.mjs', 'console.log(1)\n')
  put('profile.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]))
  put('.letta/config.json', '{}')
  put('.git/HEAD', 'ref: refs/heads/main\n')
  put('big.md', `---\ndescription: Big\n---\n${'x'.repeat(99_990)}\n${'y'.repeat(20)}\n`)
  fs.mkdirSync(path.join(backend, 'agents'), { recursive: true })
  fs.writeFileSync(path.join(backend, 'agents', `${Buffer.from(id).toString('base64url')}.json`), JSON.stringify({ id, name: 'Void', system: 'You are a Letta Code agent.' }))
  const env = { LETTA_CONFIG_DIR: home, LETTA_LOCAL_BACKEND_DIR: backend } as NodeJS.ProcessEnv
  return { home, id, mem, env }
}

test('memfs: found by agent id under the env roots, every text file at its own path, system/ pinned', () => {
  const { home, id, mem, env } = fixture()
  try {
    assert.equal(memfsOf(id, env), mem)
    assert.equal(memfsOf('agent-00000000-0000', env), undefined)
    assert.deepEqual(memfsAgents(env).map((a) => [a.id, a.name]), [[id, 'Void']])
    assert.equal(localAgent(id, env)?.system, 'You are a Letta Code agent.')
    const { files, skipped } = readMemfs(mem)
    assert.deepEqual(files.map((f) => [f.path, f.pinned]), [
      ['big.md', false],
      ['big.part-2.md', false],
      ['MEMORY.md', false],
      ['reference/atproto/spaces.md', false],
      ['skills/delve/scripts/delve.mjs', false],
      ['system/human/cameron.md', true],
      ['system/persona.md', true],
    ])
    assert.deepEqual(skipped.map((s) => s.path), ['profile.png'])
    // Too long for one memory file: cut at a line's end, every character kept.
    const big = files.filter((f) => f.path.startsWith('big'))
    assert.deepEqual(big.map((f) => [f.description, f.text.length]), [['Big (part 1 of 2 of big.md)', 99_991], ['Big (part 2 of 2 of big.md)', 21]])
    const persona = files.find((f) => f.path === 'system/persona.md')!
    assert.equal(persona.description, 'Who I am: curious, direct.')
    assert.equal(persona.text, 'I am Void.\n')
    assert.equal(files.find((f) => f.path === 'system/human/cameron.md')!.description, 'Cameron, my "owner"')
    // A block scalar isn't one line: no description, and the text is still only the body.
    const spaces = files.find((f) => f.path === 'reference/atproto/spaces.md')!
    assert.equal(spaces.description, undefined)
    assert.equal(spaces.text, 'Spaces notes\n')
    // What's sent parses as Languid frontmatter, with the same description, pin and body.
    const doc = parseDocument(documentOf(persona))
    assert.deepEqual([doc.front?.description, doc.front?.pinned, doc.body], ['Who I am: curious, direct.', true, 'I am Void.\n'])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('memfs: no frontmatter keeps the whole text', () => {
  assert.deepEqual(splitFrontmatter('# Title\n---\nnot front\n'), { text: '# Title\n---\nnot front\n' })
})

test('memfs write: new paths as they are, the same text left alone, a different file of the agent\'s own never overwritten', async () => {
  const files = new Map<string, { body: string; description: string; pinned: boolean }>([
    ['persona.md', { body: 'Languid persona', description: '', pinned: true }],
    ['system/persona.md', { body: 'the agent changed this', description: '', pinned: true }],
  ])
  const limits: Record<string, number | undefined> = {}
  const target: MemoryTarget = {
    async listFiles() {
      return [...files.keys()].map((p) => ({ path: `ai.languid.file/${p}` }))
    },
    async readFile(p) {
      return files.get(p)!
    },
    async writeFile(p, text, limit) {
      if (p.includes('bad')) throw new Error('nope')
      const d = parseDocument(text)
      files.set(p, { body: d.body, description: d.front?.description ?? '', pinned: d.front?.pinned === true })
      limits[p] = limit
    },
  }
  const memfs = [
    { path: 'system/persona.md', description: 'Who I am', pinned: true, text: 'I am Void.\n' },
    { path: 'notes/long.md', pinned: false, text: 'y'.repeat(7000) },
    { path: 'bad.md', pinned: false, text: 'z' },
  ]
  const first = await writeMemfs(target, memfs)
  assert.deepEqual([first.written, first.unchanged, first.moved, first.failed.map((f) => f.path)], [2, 0, ['system/persona.md'], ['bad.md']])
  assert.equal(files.get('system/persona.md')!.body, 'the agent changed this')
  assert.equal(files.get('letta/system/persona.md')!.body, 'I am Void.\n')
  assert.equal(files.get('persona.md')!.body, 'Languid persona')
  assert.deepEqual(limits, { 'letta/system/persona.md': undefined, 'notes/long.md': 7000 })
  // A rerun writes nothing new.
  const again = await writeMemfs(target, memfs.slice(0, 2))
  assert.deepEqual([again.written, again.unchanged, again.moved], [0, 2, []])
})
