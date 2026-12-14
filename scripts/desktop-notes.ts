// One changelog supplies both the text in the Git tag and the link in software.release.version.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

export const versionPattern = /^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,3})){2}$/
const objectId = /^[a-f0-9]{40}$/
const file = 'desktop/CHANGELOG.md'

export function changelogUrl(version: string, commit: string) {
  assert(versionPattern.test(version) && objectId.test(commit), 'expected a Desktop version and full commit ID')
  // Tangled drops punctuation in heading IDs. Use the release commit, never a moving branch.
  return `https://tangled.org/cameron.stream/languid/blob/${commit}/${file}#${version.replaceAll('.', '')}`
}

export function releaseNotes(version: string, commit: string, markdown?: string) {
  const url = changelogUrl(version, commit)
  const text = markdown ?? execFileSync('git', ['show', `${commit}:${file}`], { encoding: 'utf8' })
  const sections = text.replaceAll('\r\n', '\n').split(/^## /m).slice(1)
  const matches = sections.filter(s => s.split('\n', 1)[0].trim() === version)
  assert.equal(matches.length, 1, `expected exactly one ## ${version} in ${file}`)
  const body = matches[0].slice(matches[0].indexOf('\n') + 1).trim()
  assert(/^- \S/m.test(body), `add at least one change for ${version} in ${file}`)
  return { version, url, tag: `desktop-v${version}`, message: `Languid Desktop ${version}\n\n${body}\n\n${url}` }
}

// Never move a tag. A retry after a lost push receipt checks the actual remote object,
// including its message, even if this checkout has no local tag or a different tagger date.
export function releaseTag(notes: ReturnType<typeof releaseNotes>, build: string, mode: 'check' | 'publish' | 'verify', cwd = process.cwd()) {
  const { tag, message, version } = notes
  assert(versionPattern.test(version) && tag === `desktop-v${version}` && objectId.test(build))
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trimEnd()
  const ref = `refs/tags/${tag}`
  const check = (id: string) => {
    assert(objectId.test(id) && git('cat-file', '-t', id) === 'tag', `${tag} must be an annotated tag`)
    const raw = git('cat-file', 'tag', id)
    assert(raw.startsWith(`object ${build}\ntype commit\ntag ${tag}\n`) && raw.slice(raw.indexOf('\n\n') + 2) === message,
      `${tag} names another build or different notes; never move it`)
  }
  const remote = () => git('ls-remote', '--refs', 'origin', ref).split('\t')[0]
  const local = git('for-each-ref', '--format=%(objectname)', ref)
  if (local) check(local)
  const existing = remote()
  if (existing) {
    if (existing !== local) git('fetch', '--no-tags', '--no-write-fetch-head', 'origin', ref)
    check(existing)
    return
  }
  assert(mode !== 'verify', `${tag} missing from origin`)
  if (mode === 'check') return
  if (!local) git('tag', '-a', '--no-sign', '--cleanup=verbatim', '-m', message, tag, build)
  const id = git('rev-parse', ref)
  check(id)
  git('push', '--no-follow-tags', 'origin', `${id}:${ref}`)
  assert.equal(remote(), id, `could not verify ${tag} on origin`)
}
