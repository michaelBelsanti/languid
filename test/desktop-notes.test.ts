import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { releaseNotes, releaseTag } from '../scripts/desktop-notes.ts'

const version = '0.0.10'
const commit = 'a'.repeat(40)
const changes = `# Desktop\n\n## ${version}\n\nToday\n\n- Send a follow-up.\n\n## 0.0.1\n\n- First build.\n`

test('each Desktop version gets its own section and a stable Tangled link', () => {
  const notes = releaseNotes(version, commit, changes.replaceAll('\n', '\r\n'))
  assert.equal(notes.tag, 'desktop-v0.0.10')
  assert.equal(notes.url, `https://tangled.org/cameron.stream/languid/blob/${commit}/desktop/CHANGELOG.md#0010`)
  assert.equal(notes.message, `Languid Desktop ${version}\n\nToday\n\n- Send a follow-up.\n\n${notes.url}`)
  for (const bad of ['0.0.2', '0.0.01', '0.0.10/other']) assert.throws(() => releaseNotes(bad, commit, changes))
  assert.throws(() => releaseNotes(version, 'main', changes))
  assert.throws(() => releaseNotes(version, commit, changes + changes), /exactly one/)
  assert.throws(() => releaseNotes(version, commit, changes.replace('- Send', 'Send')), /at least one/)
  const current = readFileSync('desktop/Cargo.toml', 'utf8').match(/^version = "([^"]+)"$/m)![1]
  releaseNotes(current, commit, readFileSync('desktop/CHANGELOG.md', 'utf8'))
})

test('tag only the build, retry without moving it, reject a conflicting target, message or lightweight tag', t => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-tags-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const origin = join(dir, 'bare'), a = join(dir, 'build'), b = join(dir, 'verify')
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git(dir, 'init', '-q', '--bare', origin)
  for (const cwd of [a, b]) {
    git(dir, 'init', '-q', cwd)
    git(cwd, 'config', 'user.name', 'Desktop tests')
    git(cwd, 'config', 'user.email', 'desktop@example.invalid')
    git(cwd, 'remote', 'add', 'origin', origin)
  }
  const create = () => {
    git(a, 'commit', '-qm', 'test', '--allow-empty', '--no-gpg-sign')
    return git(a, 'rev-parse', 'HEAD')
  }
  const build = create(), later = create()
  const notes = releaseNotes(version, later, changes)
  const remote = () => git(origin, 'rev-parse', `refs/tags/${notes.tag}`)
  releaseTag(notes, build, 'check', a)
  assert.equal(git(origin, 'tag', '-l'), '')
  assert.throws(() => releaseTag(notes, build, 'verify', a), /missing/)
  releaseTag(notes, build, 'publish', a)
  const id = remote()
  assert.equal(git(origin, 'rev-parse', `${notes.tag}^{commit}`), build)
  assert.equal(git(origin, 'for-each-ref', '--format=%(contents)', `refs/tags/${notes.tag}`), notes.message)
  releaseTag(notes, build, 'verify', a)
  releaseTag(notes, build, 'publish', b)
  assert.throws(() => releaseTag(notes, later, 'publish', a), /never move/)
  assert.throws(() => releaseTag({ ...notes, message: 'different' }, build, 'publish', b), /never move/)
  const older = releaseNotes('0.0.1', later, changes)
  git(a, 'tag', '--no-sign', older.tag, build)
  assert.throws(() => releaseTag(older, build, 'publish', a), /annotated tag/)
  assert.equal(remote(), id)
  assert.equal(git(origin, 'tag', '-l'), notes.tag)
})
