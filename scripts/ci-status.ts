// Tangled CI's verdict on one commit, for the deploy gate (`just deploy-host` runs it first).
//
//   node scripts/ci-status.ts <sha> [--wait <seconds>]
//
// Exits 0 when the commit's pipeline passed, 1 when it failed or timed out, 2 when there's no
// verdict (no pipeline for the commit yet, still running, or Tangled unreachable) after waiting.
// A commit whose run was cancelled (our spindle cancels a main run that a newer push supersedes,
// deploy/spindle) has no verdict of its own: it passes when a newer commit on origin/main that
// contains it passed, and waits for one otherwise.
// Tangled has no JSON API for pipelines, so this reads the repo's /pipelines page: one card per
// pipeline, with the commit it ran on and a title such as "1/1 passed" or "1/1 failed".

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export type Verdict = 'passed' | 'failed' | 'cancelled' | 'running' | 'missing'

/** The pipelines page's verdict for `sha` (the newest pipeline on it wins). */
export function verdictOf(html: string, sha: string): { verdict: Verdict; title?: string } {
  for (const card of html.split('tngl-card').slice(1)) {
    const commit = /\/commit\/([0-9a-f]{40})"/.exec(card)?.[1]
    if (!commit || !commit.startsWith(sha.toLowerCase())) continue
    const title = /title="(\d+\/\d+ [^"]+)"/.exec(card)?.[1]
    if (!title) return { verdict: 'running' }
    const m = /^(\d+)\/(\d+) (.+)$/.exec(title)
    if (m && m[1] === m[2] && m[3] === 'passed') return { verdict: 'passed', title }
    if (/failed|timed out|error/i.test(title)) return { verdict: 'failed', title }
    // Cancelled and nothing still going: superseded (or stopped by hand), so no verdict on this commit.
    if (/cancel+ed/i.test(title) && !/running|pending/i.test(title)) return { verdict: 'cancelled', title }
    return { verdict: 'running', title }
  }
  return { verdict: 'missing' }
}

/** Commits whose newest pipeline passed, newest first. */
export function passedCommits(html: string): string[] {
  const seen = new Set<string>()
  const passed: string[] = []
  for (const card of html.split('tngl-card').slice(1)) {
    const commit = /\/commit\/([0-9a-f]{40})"/.exec(card)?.[1]
    if (!commit || seen.has(commit)) continue
    seen.add(commit)
    if (verdictOf('tngl-card' + card, commit).verdict === 'passed') passed.push(commit)
  }
  return passed
}

/** True when `later` contains `sha` and is on origin/main (fetched first). */
function containsOnMain(root: string, sha: string, later: string): boolean {
  const git = (...args: string[]) => {
    try {
      execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  }
  if (!git('cat-file', '-e', `${later}^{commit}`)) git('fetch', '--quiet', 'origin', 'main')
  return git('merge-base', '--is-ancestor', sha, later) && git('merge-base', '--is-ancestor', later, 'origin/main')
}

/** https://tangled.org/<owner>/<repo>, from package.json's repository. */
export function repoUrl(root: string): string {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  return String(pkg.repository?.url ?? '').replace(/\.git$/, '').replace(/\/$/, '')
}

async function main() {
  const args = process.argv.slice(2)
  const sha = args.find((a) => /^[0-9a-f]{7,40}$/i.test(a))
  if (!sha) {
    console.error('usage: node scripts/ci-status.ts <sha> [--wait <seconds>]')
    process.exit(2)
  }
  const w = args.indexOf('--wait')
  const deadline = Date.now() + (w >= 0 ? Number(args[w + 1]) || 0 : 0) * 1000
  const root = path.resolve(import.meta.dirname, '..')
  const page = `${repoUrl(root)}/pipelines`
  let said = ''
  for (;;) {
    let result: { verdict: Verdict; title?: string }
    let html = ''
    try {
      const res = await fetch(page, { signal: AbortSignal.timeout(20_000) })
      if (!res.ok) throw new Error(`${page}: status ${res.status}`)
      html = await res.text()
      result = verdictOf(html, sha)
    } catch (e) {
      result = { verdict: 'missing', title: `Tangled unreachable: ${e instanceof Error ? e.message : String(e)}` }
    }
    const short = sha.slice(0, 8)
    if (result.verdict === 'passed') {
      console.log(`CI passed for ${short} (${result.title}): ${page}`)
      process.exit(0)
    }
    if (result.verdict === 'cancelled') {
      const newer = passedCommits(html).find((c) => !c.startsWith(sha.toLowerCase()) && containsOnMain(root, sha, c))
      if (newer) {
        console.log(`CI skipped ${short} (${result.title}): ${newer.slice(0, 8)}, a newer main commit that contains it, passed: ${page}`)
        process.exit(0)
      }
    }
    if (result.verdict === 'failed') {
      console.error(`CI ${result.title?.replace(/^\d+\/\d+ /, '')} for ${short}: ${page}`)
      process.exit(1)
    }
    const line =
      result.verdict === 'running' ? `CI is still running for ${short}`
      : result.verdict === 'cancelled' ? `CI was cancelled for ${short} (${result.title}), superseded by a newer push; no newer main commit containing it has passed yet`
      : `no CI verdict for ${short} yet${result.title ? ` (${result.title})` : ''}`
    if (Date.now() >= deadline) {
      console.error(`${line}, and the wait ran out: ${page}`)
      process.exit(2)
    }
    if (line !== said) console.log(`${line}; waiting (up to ${Math.ceil((deadline - Date.now()) / 60_000)} min)`)
    said = line
    await new Promise((r) => setTimeout(r, 20_000))
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) await main()
