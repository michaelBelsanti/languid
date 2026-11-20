import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { discoverSkills, sanitizeSkills, skillsContext } from '../src/skills.ts'
import { RunnerHub, hashToken } from '../src/hub.ts'
import { AgentStore } from '../src/store.ts'

test('discover standard installed skills without loading bodies, running scripts or recursing projects', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'languid-skills-'))
  t.after(() => fs.rm(home, { recursive: true, force: true }))
  const put = async (name: string, content: string) => {
    const dir = path.join(home, '.agents/skills', name)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'SKILL.md'), content)
  }
  assert.deepEqual(await discoverSkills(home), [])
  await put('rex', '---\nname: rex\ndescription: >-\n  Use Rex to work\n  with terminals.\n---\nPRIVATE BODY NOT IN CONTEXT\n')
  await put('broken', '---\nname: broken\ndescription: [unterminated\n---\n')
  await put('hidden', '---\nname: hidden\ndescription: Hidden\ndisable-model-invocation: true\n---\n')
  await put('missing', '# Not a skill')
  await put('oversize', '---\nname: oversize\ndescription: '+ 'x'.repeat(20_000) + '\n---\n')
  const external = path.join(home, 'external')
  await fs.mkdir(external)
  await fs.writeFile(path.join(external, 'SKILL.md'), '---\nname: linked\ndescription: Linked installation\n---\n')
  await fs.symlink(external, path.join(home, '.agents/skills/linked'))
  const found = await discoverSkills(home)
  assert.deepEqual(found.map((s) => s.name), ['linked', 'rex'])
  assert.equal(found[1].description, 'Use Rex to work with terminals.')
  assert.equal(found[1].path, path.join(home, '.agents/skills/rex/SKILL.md'))
  assert.ok(!JSON.stringify(found).includes('PRIVATE BODY'))
})

test('index validation, bounds and escaped computer-specific context', () => {
  const skill = { name: 'rex', description: 'Read <guidance> & references', path: '/home/x/SKILL.md' }
  assert.deepEqual(sanitizeSkills([skill, null, 1, {}, { ...skill, path: 'relative' }, { ...skill, name: '</skill>' }, { ...skill, path: '/bad\npath' }, { ...skill, description: ' ' }, { ...skill, description: 'x'.repeat(1025) }]), [skill])
  assert.deepEqual(sanitizeSkills({ skills: [skill] }), [])
  assert.equal(sanitizeSkills([{ ...skill, path: 'C:\\skills\\rex\\SKILL.md' }]).length, 1)
  assert.equal(sanitizeSkills(Array(200).fill(skill)).length, 100)
  assert.ok(JSON.stringify(sanitizeSkills(Array(100).fill({ ...skill, description: 'x'.repeat(1024) }))).length < 30_000)
  const context = skillsContext(['allowed<box>'], () => [skill])
  assert.match(context, /<computer>allowed&lt;box&gt;<\/computer>/)
  assert.match(context, /Read &lt;guidance&gt; &amp; references/)
  assert.match(context, /explicitly use the read tool/)
  assert.match(context, /does not grant tools/)
  assert.equal(skillsContext([], () => [skill]), '')
  const multiple = skillsContext(['one', 'two'], () => [skill])
  assert.match(multiple, /<computer>one<\/computer>/)
  assert.match(multiple, /<computer>two<\/computer>/)
  assert.equal((multiple.match(/<name>rex<\/name>/g) ?? []).length, 2)
})

test('compiled agent context only indexes attached computers and preserves policy', () => {
  const store = new AgentStore({} as any, { name: 'scout', owner: 'did:owner', agent: { did: 'did:scout', handle: 'scout.test' }, space: 'at://owner/space/scout' } as any, {} as any)
  store.config = { systemPrompt: 'Test agent' } as any
  store.computers.set('allowed', { value: { hostname: 'box', os: 'linux', capabilities: [] } } as any)
  store.runners = {
    has: () => true, online: () => true,
    dispatch: async () => { throw new Error('discovery must not dispatch tools') },
    skills: (computer) => [{ name: 'rex', description: `Guidance for ${computer}`, path: `/${computer}/SKILL.md` }],
  }
  const before = store.policy()
  const context = store.renderSystemPrompt()
  assert.match(context, /<computer>allowed<\/computer>/)
  assert.match(context, /<location>\/allowed\/SKILL.md<\/location>/)
  assert.deepEqual(store.policy(), before)
  assert.ok(!store.renderSystemPrompt({ machine: { policy: before } } as any).includes('<available_skills>'))
  store.computers.clear()
  assert.ok(!store.renderSystemPrompt().includes('<available_skills>'))
})

test('runner skill indexes are owner-scoped, removed with runner, and clear for old clients', async (t) => {
  const runners = {
    a: { name: 'box', owner: 'alice', tokenHash: hashToken('a'), registeredAt: '' },
    b: { name: 'box', owner: 'bob', tokenHash: hashToken('b'), registeredAt: '' },
  }
  const hub = new RunnerHub(() => runners)
  t.after(() => hub.close())
  const skill = { name: 'rex', description: 'Rex terminals', path: '/alice/.agents/skills/rex/SKILL.md' }
  await hub.poll('a', '1', [], new AbortController().signal, [skill])
  const alice = hub.forOwner('alice', (r) => r.owner!)
  const bob = hub.forOwner('bob', (r) => r.owner!)
  assert.deepEqual(alice.skills?.('box'), [skill])
  assert.deepEqual(bob.skills?.('box'), [])
  assert.equal(skillsContext(['other-computer'], (name) => alice.skills?.(name) ?? []), '')
  await hub.poll('a', '2', [], new AbortController().signal)
  assert.deepEqual(alice.skills?.('box'), [])
  await hub.poll('a', '3', [], new AbortController().signal, [skill])
  hub.forget('a')
  assert.deepEqual(alice.skills?.('box'), [])
})
