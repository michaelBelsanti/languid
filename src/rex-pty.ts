// This process runs *in* the new Rex terminal, never in an existing shell. Rex
// owns stdin/out; the only communication with the runner is through job receipts.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { setTimeout as sleep } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { writeFileAtomic } from './durable.ts'
import { gateText, redactSecrets } from './redact.ts'
import { type Binding, full, isJob, openFile, pinned, privateDir, type Ref, waitJson } from './rex-files.ts'
import { getEnv, processEnv } from './config.ts'

// Process whole lines so a split token, UTF-8 sequence or terminal control
// doesn't straddle a redaction boundary. Suppress multiline private keys too.
export function logFilter() {
  const decoder = new StringDecoder('utf8')
  let partial = '', oversized = false, key = false
  return (chunk?: Buffer) => {
    const lines = (partial + (chunk ? decoder.write(chunk) : decoder.end())).split('\n')
    partial = chunk ? lines.pop()! : ''
    const out: string[] = []
    for (const raw of lines) {
      const plain = stripVTControlCharacters(raw).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
      const start = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(plain)
      if (start) key = true
      if (key) {
        if (start) out.push('[private key removed]')
        if (/-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(plain)) key = false
      } else if (oversized || raw.length > 16384) out.push('[long line omitted]')
      else if (chunk || raw) out.push(redactSecrets(gateText(plain)))
      oversized = false
    }
    if (partial.length > 16384 || oversized) {
      if (partial.includes('PRIVATE KEY-----') && partial.includes('-----BEGIN ')) key = true
      oversized = true
      partial = ''
    }
    return out
  }
}

function status(state: 'working' | 'done' | 'idle' | 'error', label: string) {
  process.stdout.write(`\x1b]7501;state=${state}:app=languid:msg=${Buffer.from(label).toString('base64')}\x1b\\`)
}

async function view(ref: Ref, binding: Binding) {
  const fd = openFile(path.join(ref.dir, 'output.log'))
  try {
    if (pinned(ref, fd).interactive) throw Error('Wrong job type')
    writeFileAtomic(path.join(ref.dir, 'rex-ready.json'), JSON.stringify(binding))
    const filter = logFilter()
    const buffer = Buffer.alloc(32768)
    const print = (lines: string[]) => { if (lines.length) console.log(lines.map(l => '  ' + l).join('\n')) }
    console.log(`\x1b[1m  Languid   /   Job output\x1b[0m\n  ${ref.id}   ·   Read only\n  Close this pane to stop watching.\n`)
    status('working', 'Watching a job')
    for (;;) {
      const m = pinned(ref, fd)
      if (m.interactive) throw Error('Wrong job type')
      const n = fs.readSync(fd, buffer)
      if (n) print(filter(buffer.subarray(0, n)))
      else if (m.status !== 'running') {
        print(filter())
        const ended = m.status === 'exited' && Number.isInteger(m.exitCode)
        const code = ended ? m.exitCode! : 125
        const result = ended ? `Exit ${code}` : m.status === 'killed' ? 'Stopped' : m.status === 'timeout' ? 'Timed out' : 'Job lost'
        console.log(`\n  \x1b[1m${result}\x1b[0m`)
        status(code === 0 ? 'done' : m.status === 'killed' ? 'idle' : 'error', result)
        return code
      }
      await sleep(n === buffer.length ? 12 : 180)
    }
  } finally {
    fs.closeSync(fd)
  }
}

async function run(ref: Ref, binding: Binding) {
  const group = execFileSync('/bin/ps', ['-o', 'pgid=', '-o', 'tpgid=', '-p', String(process.pid)], { encoding: 'utf8', timeout: 2000 })
  const [pgid, foreground] = group.trim().split(/\s+/).map(Number)
  if (pgid !== process.pid || pgid !== foreground || pgid <= 1) throw Error('Rex did not isolate this terminal')
  // A server restore or pane restart must never re-execute the program.
  fs.mkdirSync(path.join(ref.dir, 'rex-claimed'), { mode: 0o700 })
  writeFileAtomic(path.join(ref.dir, 'rex-ready.json'), JSON.stringify({ ...binding, pgid }))
  await waitJson(path.join(ref.dir, 'meta.json'))
  const m = pinned(ref)
  if (!m.interactive || m.pgid !== pgid || m.status !== 'running') throw Error('Inactive job')
  const exit = path.join(ref.dir, 'exit')
  const stop = () => process.kill(-pgid, 'SIGKILL')
  process.on('SIGHUP', stop).on('SIGTERM', stop).on('SIGINT', () => { /* The foreground program receives Ctrl+C too. */ })
  let timer: NodeJS.Timeout | undefined
  function checkTime() {
    if (!m.deadline) return
    const left = m.deadline - Date.now()
    if (left > 0) timer = setTimeout(checkTime, Math.min(left, 2_147_483_647))
    else {
      try { writeFileAtomic(exit, 'timeout') } finally { stop() }
    }
  }
  checkTime()
  const env = { ...processEnv() }
  for (const key of Object.keys(env)) if (key.startsWith('LANGUID_')) delete env[key]
  status('working', 'Interactive job')
  const child = spawn('/bin/bash', ['-c', m.command], { cwd: m.cwd, env, stdio: 'inherit' })
  const code = await new Promise<number>(resolve => {
    child.once('error', () => resolve(127))
    child.once('exit', (n, sig) => resolve(n ?? (sig ? 128 + os.constants.signals[sig] : 125)))
  })
  clearTimeout(timer)
  writeFileAtomic(exit, String(code))
  status(code === 0 ? 'done' : 'error', `Exit ${code}`)
  return code
}

async function main(role: string, ref: Ref) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !isJob(ref.id) || path.basename(ref.dir) !== ref.id ||
      privateDir(path.dirname(ref.dir)) !== path.dirname(ref.dir) || privateDir(ref.dir) !== ref.dir) throw Error('Invalid PTY job')
  // Rex 1.0.1 exports only REX_BLOCK. Its full ID identifies the pane across all
  // sessions. The runner pins the session and block together from the create reply.
  const block = full('block', getEnv('REX_BLOCK'))
  const binding = await waitJson<Binding>(path.join(ref.dir, 'rex.json'), undefined, b => b.block === block)
  const session = full('session', binding.session)
  if ((getEnv('REX_SESSION') !== undefined && getEnv('REX_SESSION') !== session) || binding.stamp !== ref.stamp) throw Error('Mismatched terminal')
  if (role === 'view') return view(ref, binding)
  if (role === 'run') return run(ref, binding)
  throw Error('Unknown Rex action')
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv[2], JSON.parse(process.argv[3]))
  } catch {
    console.error('Languid couldn’t verify this job. Check its status before trying again.')
    process.exitCode = 125
  }
}
