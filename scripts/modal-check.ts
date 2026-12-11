// `just check-modal`: run `just check` in a Modal sandbox instead of on this computer. Uploads the
// checkout as it is (tracked and untracked files, minus what .gitignore leaves out), runs
// scripts/modal-check.sh there and streams its output here. Exits with the check's status.
//
// `just eval-modal <model> [eval.ts args]` runs eval cases there instead (`--eval` first). The model
// providers' keys (`*_API_KEY` in this environment, from `just secrets run`) go along as an ephemeral
// Modal secret for that one sandbox; sign-in based providers (a ChatGPT plan) aren't available there.
//
// The sandbox is built on the dev PDS image (dev/compose.yaml), so it needs no Docker. It stops when
// the run ends and leaves nothing behind but the cached image. Needs MODAL_TOKEN_ID/MODAL_TOKEN_SECRET
// or ~/.modal.toml.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ModalClient } from 'modal'

const root = path.resolve(import.meta.dirname, '..')
const APP = 'languid-checks'
/** Reserved size; sandboxes burst above it. The tests run four files at a time. */
const CPU = 2
const MEMORY_MIB = 4096
const TIMEOUT_MS = 30 * 60_000

/** The PDS image dev/compose.yaml pins, so the sandbox runs the same PDS as a local stack. */
function pdsImage(): string {
  const m = fs.readFileSync(path.join(root, 'dev/compose.yaml'), 'utf8').match(/^x-pds-image: &pds-image (\S+)$/m)
  if (!m) throw new Error('no x-pds-image in dev/compose.yaml')
  return m[1]
}

/** The checkout as a .tar.gz: what git would commit, without asking git to commit it. */
function tarball(): Buffer {
  const files = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, maxBuffer: 64 * 1024 * 1024 })
  if (files.status !== 0) throw new Error(`git ls-files failed: ${files.stderr}`)
  // Deleted but not yet staged files are still listed: leave them out.
  const list = files.stdout.toString('utf8').split('\0').filter((f) => f && fs.existsSync(path.join(root, f)))
  const tar = spawnSync('tar', ['czf', '-', '--null', '-T', '-'], { cwd: root, input: list.join('\0'), maxBuffer: 512 * 1024 * 1024 })
  if (tar.status !== 0) throw new Error(`tar failed: ${tar.stderr}`)
  return tar.stdout
}

async function pump(stream: ReadableStream<Uint8Array>, out: NodeJS.WriteStream) {
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) out.write(chunk)
}

async function main() {
  const started = Date.now()
  const elapsed = () => `${Math.round((Date.now() - started) / 1000)}s`
  const bundle = tarball()
  console.log(`check-modal: uploading ${(bundle.length / 1024 / 1024).toFixed(1)} MB`)
  const modal = new ModalClient()
  const app = await modal.apps.fromName(APP, { createIfMissing: true })
  const image = await modal.images
    .fromRegistry(pdsImage())
    .dockerfileCommands([
      'ENTRYPOINT []',
      'RUN apk add --no-cache bash git curl openssl tar bubblewrap',
      'RUN corepack enable && corepack prepare pnpm@10.20.0 --activate',
    ])
    .build(app)
  const args = process.argv.slice(2)
  const keys = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => /^[A-Z0-9_]+_API_KEY$/.test(e[0]) && !!e[1]))
  if (args[0] === '--eval' && !Object.keys(keys).length) throw new Error('no *_API_KEY in the environment: run it as `just eval-modal`, which loads them')
  const secrets = args[0] === '--eval' ? [await modal.secrets.fromObject(keys)] : []
  const sb = await modal.sandboxes.create(app, image, { cpu: CPU, memoryMiB: MEMORY_MIB, timeoutMs: TIMEOUT_MS, secrets })
  console.log(`check-modal: sandbox ${sb.sandboxId} up after ${elapsed()}`)
  let code = 1
  try {
    const untar = await sb.exec(['sh', '-c', 'mkdir -p /repo && tar xzf - -C /repo'], { mode: 'binary' })
    await untar.stdin.writeBytes(new Uint8Array(bundle))
    await untar.stdin.close()
    if ((await untar.wait()) !== 0) throw new Error(`unpacking failed: ${await untar.stderr.readText().catch(() => '')}`)
    const run = await sb.exec(['bash', '/repo/scripts/modal-check.sh', ...args], { mode: 'binary', env: { CI: '1' } })
    await Promise.all([pump(run.stdout, process.stdout), pump(run.stderr, process.stderr)])
    code = await run.wait()
  } finally {
    await sb.terminate().catch((e) => console.error(`modal-check: sandbox terminate failed: ${e instanceof Error ? e.message : e}`))
  }
  console.log(`check-modal: ${code === 0 ? 'passed' : `failed (exit ${code})`} in ${elapsed()}`)
  process.exit(code)
}

await main()
