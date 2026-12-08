// Git objects and packs (src/git-objects.ts), and knotless's record keys (src/knotless.ts), checked
// against real git: packs git writes (with deltas) read back, and packs written here index in git.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { applyDelta, encodeCommit, encodeTree, hashObject, parseCommit, parseTree, readPacks, writePack } from '../src/git-objects.ts'
import { applyEdits, buildTree, claimRkey, flatten, refHash, refRkey, validName, validPath } from '../src/knotless.ts'

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'])
    return true
  } catch {
    return false
  }
})()

function git(dir: string, args: string[], input?: Buffer | string): Buffer {
  return execFileSync('git', args, { cwd: dir, input, env: { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@x', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@x', GIT_CONFIG_NOSYSTEM: '1', HOME: dir } })
}

test('ref keys are knotless’s: base32 SHA-256, 26 symbols', () => {
  // From a live knotless repository's records.
  assert.equal(refHash('refs/heads/forge/mentions'), 'zpwmcj65tnxl57wnbit6wjpscn')
  assert.equal(refHash('refs/tags/v0.1.1'), 'ynvfkzww4n2o5md2hxjrxha6qu')
  assert.equal(refRkey('3myg5zr2qubsd', 'refs/tags/v0.1.1'), '3myg5zr2qubsd.ynvfkzww4n2o5md2hxjrxha6qu')
  assert.equal(claimRkey('3k', 'refs/tags/v0.1.1', 4), '3k.ynvfkzww4n2o5md2hxjrxha6qu.4')
  assert.ok(validName('my-project_v2.0~x'))
  for (const bad of ['', '.', '..', 'a/b', 'sp ace', 'é', 'a'.repeat(101)]) assert.ok(!validName(bad), bad)
  assert.ok(validPath('src/a.ts'))
  for (const bad of ['', '/a', 'a//b', 'a/./b', '../a', '.git/config', 'a/.GIT/x', 'a\nb']) assert.ok(!validPath(bad), bad)
})

test('edits replace text that is there exactly once', () => {
  assert.equal(applyEdits('f', 'a b c', [{ old: 'b', new: 'B' }, { old: 'c', new: '$&' }]), 'a B $&')
  assert.throws(() => applyEdits('f', 'a a', [{ old: 'a', new: 'b' }]), /2 times/)
  assert.throws(() => applyEdits('f', 'a', [{ old: 'z', new: 'b' }]), /isn't in the file/)
  assert.throws(() => applyEdits('f', 'a', [{ old: '', new: 'b' }]), /empty/)
})

test('delta copy and insert', () => {
  const base = Buffer.from('hello world')
  // src 11, dst 16; copy 0..5, insert ", big", copy 5..11
  const delta = Buffer.from([11, 16, 0x90, 5, 5, ...Buffer.from(', big'), 0x91, 5, 6])
  assert.equal(applyDelta(base, delta).toString(), 'hello, big world')
  assert.throws(() => applyDelta(Buffer.from('x'), delta), /base size/)
})

test('objects, trees and packs match real git', { skip: hasGit ? false : 'git is not installed' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-git-'))
  try {
    git(dir, ['init', '-q', '-b', 'main'])
    // Files that delta well, in several directories, edited over a few commits.
    const big = Array.from({ length: 400 }, (_, i) => `line ${i} of a file that git will delta against its last version`).join('\n')
    fs.mkdirSync(path.join(dir, 'src/lib'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'src/lib/a.txt'), big)
    fs.writeFileSync(path.join(dir, 'README'), 'hi\n')
    fs.writeFileSync(path.join(dir, 'run.sh'), '#!/bin/sh\necho hi\n', { mode: 0o755 })
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-q', '-m', 'one'])
    fs.writeFileSync(path.join(dir, 'src/lib/a.txt'), `${big}\nand one more line`)
    fs.writeFileSync(path.join(dir, 'src/b.txt'), 'b\n')
    git(dir, ['add', '-A'])
    git(dir, ['commit', '-q', '-m', 'two\n\nwith a body'])
    const head = git(dir, ['rev-parse', 'HEAD']).toString().trim()

    // A full pack with deltas reads back to every object git has, byte for byte.
    const pack = git(dir, ['pack-objects', '--revs', '--stdout', '-q'], `${head}\n`)
    const objects = readPacks([pack])
    const all = git(dir, ['rev-list', '--objects', '--all']).toString().trim().split('\n').map((l) => l.split(' ')[0])
    assert.equal(objects.size, all.length)
    for (const sha of all) {
      const type = git(dir, ['cat-file', '-t', sha]).toString().trim()
      const body = git(dir, ['cat-file', type, sha])
      assert.equal(objects.get(sha)?.type, type)
      assert.ok(objects.get(sha)!.data.equals(body), `${sha} differs`)
      assert.equal(hashObject(type as 'blob', body), sha)
    }

    // A thin pack of the second commit only: its deltas name objects from the first pack.
    const first = git(dir, ['rev-parse', 'HEAD~1']).toString().trim()
    const firstPack = git(dir, ['pack-objects', '--revs', '--stdout', '-q'], `${first}\n`)
    const thin = git(dir, ['pack-objects', '--revs', '--thin', '--stdout', '-q'], `${head}\n^${first}\n`)
    const both = readPacks([thin, firstPack])
    assert.equal(both.size, all.length)

    // Trees and commits parse and encode back to the same bytes.
    const commit = parseCommit(objects.get(head)!.data)
    assert.equal(commit.parents[0], first)
    assert.equal(commit.message, 'two\n\nwith a body\n')
    assert.ok(encodeCommit(commit).equals(objects.get(head)!.data))
    const root = objects.get(commit.tree)!.data
    assert.ok(encodeTree(parseTree(root)).equals(root))

    // Trees built from a flat list are git's: the same root SHA.
    const files = flatten(objects, commit.tree)
    assert.equal(files.get('run.sh')?.mode, '100755')
    assert.equal(buildTree(files, new Map()), commit.tree)

    // A pack written here indexes in git, and git reads the commit.
    const blob = Buffer.from('new file\n')
    const add = new Map()
    const blobSha = hashObject('blob', blob)
    files.set('new.txt', { mode: '100644', sha: blobSha })
    const tree = buildTree(files, add)
    const person = { name: 'agent.test', email: 'did:plc:x@knotless.invalid', time: 1_700_000_000, tz: '+0000' }
    const data = encodeCommit({ tree, parents: [head], author: person, committer: person, message: 'three' })
    const sha = hashObject('commit', data)
    const ours = writePack([{ type: 'blob', data: blob }, ...[...add.values()].filter((o) => !objects.has(hashObject(o.type, o.data))), { type: 'commit', data }])
    git(dir, ['index-pack', '--stdin', '--fix-thin'], ours)
    assert.equal(git(dir, ['cat-file', '-p', `${sha}:new.txt`]).toString(), 'new file\n')
    assert.match(git(dir, ['log', '--format=%an <%ae> %s', '-1', sha]).toString(), /^agent\.test <did:plc:x@knotless\.invalid> three/)
    git(dir, ['fsck', '--no-dangling', sha])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
