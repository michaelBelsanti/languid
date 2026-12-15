// Tangled CI's verdict on one commit, for the deploy gate (`just deploy-host` runs it first).
//
//   node scripts/ci-status.ts <sha> [--wait <seconds>]
//
// Exits 0 when the commit's pipeline passed, 1 when it failed or timed out, 2 when there's no
// verdict (no pipeline for the commit yet, still running, or Tangled unreachable) after waiting.
// Tangled has no JSON API for pipelines, so this reads the repo's /pipelines page: one card per
// pipeline, with the commit it ran on and a title such as "1/1 passed" or "1/1 failed".

import fs from 'node:fs'
import path from 'node:path'

export type Verdict = 'passed' | 'failed' | 'running' | 'missing'

/** The pipelines page's verdict for `sha` (the newest pipeline on it wins). */
export function verdictOf(html: string, sha: string): { verdict: Verdict; title?: string } {
  for (const card of html.split('tngl-card').slice(1)) {
    const commit = /\/commit\/([0-9a-f]{40})"/.exec(card)?.[1]
    if (!commit || !commit.startsWith(sha.toLowerCase())) continue
    const title = /title="(\d+\/\d+ [^"]+)"/.exec(card)?.[1]
    if (!title) return { verdict: 'running' }
    const m = /^(\d+)\/(\d+) (.+)$/.exec(title)
    if (m && m[1] === m[2] && m[3] === 'passed') return { verdict: 'passed', title }
    if (/failed|timed out|cancelled|canceled|error/i.test(title)) return { verdict: 'failed', title }
    return { verdict: 'running', title }
  }
  return { verdict: 'missing' }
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
  const page = `${repoUrl(path.resolve(import.meta.dirname, '..'))}/pipelines`
  let said = ''
  for (;;) {
    let result: { verdict: Verdict; title?: string }
    try {
      const res = await fetch(page, { signal: AbortSignal.timeout(20_000) })
      if (!res.ok) throw new Error(`${page}: status ${res.status}`)
      result = verdictOf(await res.text(), sha)
    } catch (e) {
      result = { verdict: 'missing', title: `Tangled unreachable: ${e instanceof Error ? e.message : String(e)}` }
    }
    const short = sha.slice(0, 8)
    if (result.verdict === 'passed') {
      console.log(`CI passed for ${short} (${result.title}): ${page}`)
      process.exit(0)
    }
    if (result.verdict === 'failed') {
      console.error(`CI ${result.title?.replace(/^\d+\/\d+ /, '')} for ${short}: ${page}`)
      process.exit(1)
    }
    const line = result.verdict === 'running' ? `CI is still running for ${short}` : `no CI verdict for ${short} yet${result.title ? ` (${result.title})` : ''}`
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
