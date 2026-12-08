// Git repositories for agents (src/knotless.ts, src/knotless-methods.ts), against the dev stack: an
// agent creates a repository, commits, edits and deletes files, reads them back, and real git
// reads the packs it wrote. A private repository lives in a space of its own.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { skipWithoutStack } from './stack.ts'

const pds = process.env.LANGUID_PDS ?? 'http://127.0.0.1:2583'
const up = await fetch(`${pds}/xrpc/_health`).then((r) => r.ok).catch(() => false)
/** What the git methods answer, loosely: each test reads the fields its method returns. */
interface Out {
  sha: string
  parent?: string
  changed: boolean
  branch: string
  private: boolean
  url: string
  content: string
  patch: string
  files: unknown
  branches: { name: string; sha: string }[]
  entries: { path: string; executable?: boolean }[]
  commits: { message: string; author: string }[]
  repos: { name: string; private: boolean }[]
}
type Ran = { text: string; isError: boolean; value?: Out }

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'])
    return true
  } catch {
    return false
  }
})()

test('an agent keeps a git repository: create, commit, edit, delete, read, and git reads it', { skip: skipWithoutStack(up) }, async (t) => {
  process.env.LANGUID_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-test-'))
  const { loadState } = await import('../src/state.ts')
  const { createAgent, ensureOwner, agentSession, deleteAccount } = await import('../src/manager.ts')
  const { Harness } = await import('../src/harness.ts')
  const { runScript } = await import('../src/codemode.ts')
  const { KNOTLESS, refRkey, ownPublic, openRepo, commit } = await import('../src/knotless.ts')
  const { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } = await import('@earendil-works/pi-ai')

  const sfx = crypto.randomBytes(3).toString('hex')
  const state = loadState()
  await ensureOwner(state, `owner${sfx}.test`)
  const faux = fauxProvider()
  const entry = await createAgent(state, `g${sfx}`, { model: { provider: faux.getModel().provider, model: faux.getModel().id } })
  t.after(async () => {
    for (const did of [entry.agent.did, ...Object.values(state.authorities ?? {}).map((a) => a.did), state.owner!.did]) await deleteAccount(pds, did)
    fs.rmSync(process.env.LANGUID_HOME!, { recursive: true, force: true })
  })
  const session = await agentSession(state, entry)
  const models = createModels()
  models.setProvider(faux.provider)
  faux.setResponses([fauxAssistantMessage([fauxToolCall('xrpc', { call_intention: 'Look', code: 'return 1' })], { stopReason: 'toolUse' }), fauxAssistantMessage([fauxText('ok')])])
  const h = new Harness(state, entry, session, models)
  await h.load()
  const thread = await h.newThread('git')
  await h.prompt(thread.rkey, 'hi')
  const callId = h.calls.find((c) => c.value.tool === 'xrpc')!.value.callId
  const asked: Record<string, string>[] = []
  h.hooks.approve = async (call) => (asked.push(JSON.parse(call.argumentsJson)), true)
  const run = async (code: string) => {
    const r = (await runScript(h, code, undefined, undefined, callId)) as Ran
    assert.equal(r.isError, false, r.text)
    return r.value!
  }

  // The prompt lists the methods on one line.
  const { renderXrpcContext } = await import('../src/codemode.ts')
  const { DEFAULT_POLICY, withBuiltins } = await import('../src/policy.ts')
  assert.match(renderXrpcContext(withBuiltins(DEFAULT_POLICY), {}), /- ai\.languid\.git\.\{createRepo,commit,listRepos,listRefs,getTree,getFile,log,diff\}: Git repositories/)

  const made = await run(`return await tools.ai_languid_git_createRepo({ name: 'scripts', description: 'Things I run' })`)
  assert.equal(made.private, false)
  assert.equal(made.url, `https://knotless.dev/${entry.agent.handle}/scripts`)
  assert.equal(asked.at(-1)?.call_intention, 'create the git repository "scripts"')
  await assert.rejects(runScript(h, `return await tools.ai_languid_git_createRepo({ name: 'scripts' })`, undefined, undefined, callId).then((r) => r as Ran).then((r) => (r.isError ? Promise.reject(new Error(r.text)) : r)), /already have a repository named scripts/)

  const first = await run(`return await tools.ai_languid_git_commit({ repo: 'scripts', message: 'First', changes: [
    { path: 'hello.sh', content: '#!/bin/sh\\necho hello\\n', executable: true },
    { path: 'lib/util.ts', content: 'export const one = 1\\n' },
    { path: 'notes/todo.md', content: '- a\\n' },
  ] })`)
  assert.equal(first.changed, true)
  assert.equal(first.branch, 'main')
  assert.equal(first.parent, undefined)
  assert.match(asked.at(-1)?.call_intention ?? '', /^commit "First" to the git repository scripts: 3 files$/)

  const second = await run(`return await tools.ai_languid_git_commit({ repo: 'scripts', message: 'Second', base: '${first.sha}', changes: [
    { path: 'lib/util.ts', edits: [{ old: 'one = 1', new: 'one = 1\\nexport const two = 2' }] },
    { path: 'notes', delete: true },
  ] })`)
  assert.equal(second.parent, first.sha)

  // Nothing to change: no commit.
  const same = await run(`return await tools.ai_languid_git_commit({ repo: 'scripts', message: 'Again', changes: [{ path: 'hello.sh', content: '#!/bin/sh\\necho hello\\n', executable: true }] })`)
  assert.deepEqual([same.changed, same.sha], [false, second.sha])

  // A commit made against the first that touches a path changed since is a conflict.
  const stale = (await runScript(h, `return await tools.ai_languid_git_commit({ repo: 'scripts', message: 'Late', base: '${first.sha}', changes: [{ path: 'lib/util.ts', content: 'x' }] })`, undefined, undefined, callId)) as Ran
  assert.equal(stale.isError, true)
  assert.match(stale.text, /conflict: lib\/util\.ts changed on main/)

  const n = asked.length
  const refs = await run(`return await tools.ai_languid_git_listRefs({ repo: 'scripts' })`)
  assert.deepEqual(refs.branches.map((b) => [b.name, b.sha]), [['main', second.sha]])
  const tree = await run(`return await tools.ai_languid_git_getTree({ repo: 'scripts', recursive: true })`)
  assert.deepEqual(tree.entries.map((e) => [e.path, e.executable ?? false]), [['hello.sh', true], ['lib/util.ts', false]])
  const file = await run(`return await tools.ai_languid_git_getFile({ repo: '${entry.agent.handle}/scripts', path: 'lib/util.ts' })`)
  assert.equal(file.content, 'export const one = 1\nexport const two = 2\n')
  const old = await run(`return await tools.ai_languid_git_getFile({ repo: 'scripts', path: 'notes/todo.md', rev: 'main~1' })`)
  assert.equal(old.content, '- a\n')
  const log = await run(`return await tools.ai_languid_git_log({ repo: 'scripts' })`)
  assert.deepEqual(log.commits.map((c) => c.message), ['Second', 'First'])
  assert.equal(log.commits[0].author, `${entry.agent.handle} <${entry.agent.did}@knotless.invalid>`)
  const onlyNotes = await run(`return await tools.ai_languid_git_log({ repo: 'scripts', path: 'notes' })`)
  assert.deepEqual(onlyNotes.commits.map((c) => c.message), ['Second', 'First'])
  const onlyHello = await run(`return await tools.ai_languid_git_log({ repo: 'scripts', path: 'hello.sh' })`)
  assert.deepEqual(onlyHello.commits.map((c) => c.message), ['First'])
  const diff = await run(`return await tools.ai_languid_git_diff({ repo: 'scripts' })`)
  assert.deepEqual(diff.files, [{ path: 'lib/util.ts', status: 'modified' }, { path: 'notes/todo.md', status: 'deleted' }])
  assert.match(diff.patch, /\+export const two = 2/)
  const listed = await run(`return await tools.ai_languid_git_listRepos({})`)
  assert.deepEqual(listed.repos.map((r) => [r.name, r.private]), [['scripts', false]])
  assert.equal(asked.length, n, 'reads ask nothing')

  // The records are knotless's: a ref at the commit, a claim for each move, packs inline.
  const repo = (await openRepo(ownPublic(session), 'scripts'))!
  const ref = await session.call('com.atproto.repo.getRecord', { params: { repo: entry.agent.did, collection: KNOTLESS.ref, rkey: refRkey(repo.key, 'refs/heads/main') } })
  assert.equal(ref.value.target, second.sha)
  assert.equal(ref.value.name, 'refs/heads/main')
  const claims = await session.call('com.atproto.repo.listRecords', { params: { repo: entry.agent.did, collection: KNOTLESS.claim } })
  assert.equal(claims.records.length, 1)
  assert.deepEqual([claims.records[0].value.from, claims.records[0].value.to], [first.sha, second.sha])
  const packs = await session.call('com.atproto.repo.listRecords', { params: { repo: entry.agent.did, collection: KNOTLESS.pack } })
  assert.equal(packs.records.length, 2)

  // Two writers racing on one branch: the loser replays onto the winner's commit.
  const author = { name: 'x', email: 'x@knotless.invalid' }
  const store = ownPublic(session)
  const [a, b] = await Promise.all([
    commit(store, 'scripts', { branch: 'main', message: 'A', changes: [{ path: 'a.txt', put: Buffer.from('a') }], author }),
    commit(store, 'scripts', { branch: 'main', message: 'B', changes: [{ path: 'b.txt', put: Buffer.from('b') }], author }),
  ])
  assert.ok(a.parent === b.sha || b.parent === a.sha, 'one built on the other')
  const both = await run(`return await tools.ai_languid_git_getTree({ repo: 'scripts' })`)
  assert.deepEqual(both.entries.map((e) => e.path).sort(), ['a.txt', 'b.txt', 'hello.sh', 'lib'])

  if (hasGit) {
    // git itself reads the packs: index them into a bare repository and walk the history.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-knotless-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    execFileSync('git', ['init', '-q', '--bare', dir])
    const all = await session.call('com.atproto.repo.listRecords', { params: { repo: entry.agent.did, collection: KNOTLESS.pack } })
    for (const p of all.records) execFileSync('git', ['index-pack', '--stdin', '--fix-thin'], { cwd: dir, input: Buffer.from(p.value.data.$bytes, 'base64') })
    const tip = (await run(`return await tools.ai_languid_git_listRefs({ repo: 'scripts' })`)).branches[0].sha
    execFileSync('git', ['fsck', '--no-dangling', tip], { cwd: dir })
    const subjects = execFileSync('git', ['log', '--format=%s', tip], { cwd: dir }).toString().trim().split('\n')
    assert.equal(subjects.length, 4)
    assert.deepEqual(subjects.slice(2), ['Second', 'First'])
    assert.equal(execFileSync('git', ['show', `${tip}:lib/util.ts`], { cwd: dir }).toString(), 'export const one = 1\nexport const two = 2\n')
    assert.equal(execFileSync('git', ['ls-tree', tip, 'hello.sh'], { cwd: dir }).toString().split(' ')[0], '100755')
  }

  // A private repository: its records in a space of its own, none in public.
  const hidden = await run(`return await tools.ai_languid_git_createRepo({ name: 'secret', private: true })`)
  assert.equal(hidden.private, true)
  assert.equal(asked.at(-1)?.call_intention, 'create the private git repository "secret"')
  const p1 = await run(`return await tools.ai_languid_git_commit({ repo: 'secret', message: 'Hidden', changes: [{ path: 'key.txt', content: 'shh' }] })`)
  const p2 = await run(`return await tools.ai_languid_git_commit({ repo: 'secret', message: 'More', changes: [{ path: 'key.txt', edits: [{ old: 'shh', new: 'shhh' }] }] })`)
  assert.equal(p2.parent, p1.sha)
  const secret = await run(`return await tools.ai_languid_git_getFile({ repo: 'secret', path: 'key.txt' })`)
  assert.equal(secret.content, 'shhh')
  const refs2 = await run(`return await tools.ai_languid_git_listRefs({ repo: 'secret' })`)
  assert.equal(refs2.private, true)
  const mine = await run(`return await tools.ai_languid_git_listRepos({})`)
  assert.deepEqual(mine.repos.map((r) => [r.name, r.private]).sort(), [['scripts', false], ['secret', true]])
  await assert.rejects(session.call('com.atproto.repo.getRecord', { params: { repo: entry.agent.did, collection: KNOTLESS.repo, rkey: 'secret' } }), /RecordNotFound|not found/i)
})
