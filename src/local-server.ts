// `languid server`: the whole Languid stack on this computer with no Docker. A supervisor process runs
// three children, all Node and all on 127.0.0.1:
//
//   PLC      dev/plc/plc.cjs, a private PLC directory (identities never leave this computer)   :2592
//   PDS      selfhost/pds/run.mjs, the Spaces PDS from npm, pinned to the Docker image's build  :2593
//   service  `languid serve`, with its own LANGUID_HOME                                          :2590
//
// Everything lives in <LANGUID_HOME>/server (~/.languid/server): secrets.env (generated, 0600),
// languid.env (models and options, for people to edit), the npm installs, each part's data, logs, and
// server.json, which the supervisor keeps current with its pid, its children's pids and its phase, so
// `start`, `stop`, `status` and the trays can read it. The PDS's and PLC's npm dependencies install on
// the first start, from lockfiles in the repo, so they never drift.
//
// On first start the supervisor makes the owner account (<user>.test) once the PDS answers, then
// points the PDS's lexicon resolution at that owner (PDS_LEXICON_AUTHORITY_DID, as in selfhost/) and
// restarts it before the service starts, so the service can publish the space types before anyone
// signs in. An Ollama on this computer is found by itself.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { home } from './state.ts'

export const PORTS = { service: 2590, pds: 2593, plc: 2592 } as const
export const SERVICE_URL = `http://127.0.0.1:${PORTS.service}`
const PDS_URL = `http://localhost:${PORTS.pds}`
const PLC_URL = `http://127.0.0.1:${PORTS.plc}`

const repo = fileURLToPath(new URL('..', import.meta.url))
const cli = path.join(repo, 'src', 'cli.ts')

export const serverDir = () => path.join(home(), 'server')
const p = (...parts: string[]) => path.join(serverDir(), ...parts)
/** The service's own LANGUID_HOME, apart from this computer's client state in ~/.languid. */
export const serviceHome = () => p('home')

export type Phase = 'installing' | 'starting' | 'creating the owner' | 'ready' | 'stopping' | 'failed'
export interface ServerInfo {
  pid: number
  phase: Phase
  error?: string
  children: Partial<Record<Part, number>>
  url: string
  startedAt: string
}
type Part = 'plc' | 'pds' | 'service'

// ---- files ------------------------------------------------------------------------------------------

/** KEY=value lines, ignoring blanks and # comments. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (!m || line.trimStart().startsWith('#')) continue
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return out
}
const readEnv = (file: string) => (fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : {})

const hex = () => crypto.randomBytes(32).toString('hex')

/** The installation's secrets, made on first use and kept in secrets.env (0600). */
export function secrets(): Record<string, string> {
  const file = p('secrets.env')
  const have = readEnv(file)
  const want = ['PDS_JWT_SECRET', 'PDS_ADMIN_PASSWORD', 'PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX', 'LANGUID_SERVER_TOKEN']
  if (want.every((k) => have[k])) return have
  for (const k of want) have[k] ||= hex()
  writeEnv(file, have, '# Made by `languid server`. These keys control every account on this computer\'s PDS: keep them private.')
  return have
}

function writeEnv(file: string, env: Record<string, string>, header: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const body = `${header}\n${Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n')}\n`
  fs.writeFileSync(file + '.tmp', body, { mode: 0o600 })
  fs.renameSync(file + '.tmp', file)
}

const LANGUID_ENV_TEMPLATE = `# Settings for the Languid service \`languid server\` runs. Restart after editing: languid server restart
#
# Models: an Ollama on this computer is found by itself, and the model logins pi has on this
# computer (pi /login: ChatGPT, Claude, Grok, ...) work as they are. Or add any provider key:
# OPENROUTER_API_KEY=
# ANTHROPIC_API_KEY=
# OPENAI_API_KEY=
#
# Another OpenAI-compatible server (vLLM, LM Studio, llama.cpp):
# LANGUID_OPENAI_BASE_URL=http://127.0.0.1:1234/v1
# LANGUID_OPENAI_MODELS=my-model
#
# The model new agents start on, as provider/model:
# LANGUID_DEFAULT_MODEL=
`

/** languid.env: what people edit. Made with comments only on first use. */
function userEnv(): Record<string, string> {
  const file = p('languid.env')
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, LANGUID_ENV_TEMPLATE, { mode: 0o600 })
  }
  return readEnv(file)
}

export function readInfo(): ServerInfo | undefined {
  try {
    return JSON.parse(fs.readFileSync(p('server.json'), 'utf8'))
  } catch {
    return undefined
  }
}
function writeInfo(info: ServerInfo) {
  fs.writeFileSync(p('server.json.tmp'), JSON.stringify(info, null, 2) + '\n', { mode: 0o600 })
  fs.renameSync(p('server.json.tmp'), p('server.json'))
}

export function alive(pid: number | undefined): boolean {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The owner's handle, DID and password from the service's state, once made. */
export function owner(): { handle: string; did: string; password: string } | undefined {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(serviceHome(), 'state.json'), 'utf8'))
    return s.owner?.did ? { handle: s.owner.handle, did: s.owner.did, password: s.owner.password } : undefined
  } catch {
    return undefined
  }
}

// ---- npm installs -------------------------------------------------------------------------------------

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'

/**
 * Install a part's npm dependencies from its lockfile in the repo into server/<name>, unless the
 * same lockfile is installed already. Copies `files` too, so the part runs from there.
 */
export function install(name: string, from: string, files: string[], log: (s: string) => void) {
  const dir = p(name)
  const lock = fs.readFileSync(path.join(from, 'package-lock.json'))
  const stamp = crypto.createHash('sha256').update(fs.readFileSync(path.join(from, 'package.json'))).update(lock).digest('hex')
  fs.mkdirSync(dir, { recursive: true })
  for (const f of files) fs.copyFileSync(path.join(from, f), path.join(dir, f))
  const stampFile = path.join(dir, '.installed')
  if (fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === stamp && fs.existsSync(path.join(dir, 'node_modules'))) return
  for (const f of ['package.json', 'package-lock.json']) fs.copyFileSync(path.join(from, f), path.join(dir, f))
  log(`installing the ${name.toUpperCase()}'s dependencies (once)`)
  const r = spawnSync(npm, ['ci', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    shell: process.platform === 'win32',
    env: { ...process.env, NPM_CONFIG_UPDATE_NOTIFIER: 'false' },
  })
  if (r.status !== 0) throw new Error(`npm ci for the ${name.toUpperCase()} failed: ${(r.stderr || r.stdout || String(r.error ?? '')).trim().slice(-800)}`)
  fs.writeFileSync(stampFile, stamp)
}

// ---- health -----------------------------------------------------------------------------------------

export async function answers(url: string, ms = 1500): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(ms) })
    return res.ok
  } catch {
    return false
  }
}

/** Whether something already listens on 127.0.0.1:port. */
export function portTaken(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port })
    s.once('connect', () => (s.destroy(), resolve(true)))
    s.once('error', () => resolve(false))
    s.setTimeout(1000, () => (s.destroy(), resolve(false)))
  })
}

async function waitFor(url: string, child: () => ChildProcess | undefined, what: string, ms = 120_000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (await answers(url)) return
    const c = child()
    if (!c || c.exitCode !== null) throw new Error(`the ${what} stopped while starting; see ${p('logs', `${what.toLowerCase()}.log`)}`)
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`the ${what} didn't answer within ${ms / 1000} s; see ${p('logs')}`)
}

/** Ollama on this computer, as LANGUID_OPENAI_* settings, when it's running and has chat models. */
export async function findOllama(base = 'http://127.0.0.1:11434'): Promise<Record<string, string> | undefined> {
  try {
    const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(1500) })
    if (!res.ok) return undefined
    type Tag = { name: string; size?: number; details?: { family?: string; families?: string[] } }
    const body = (await res.json()) as { models?: Tag[] }
    const embedding = (m: Tag) => /embed/i.test(m.name) || [m.details?.family, ...(m.details?.families ?? [])].some((f) => /bert/i.test(f ?? ''))
    // First (the default for new agents): one already loaded, else the smallest, which loads and
    // answers fastest; a 27B model can take minutes to load on first use.
    const loaded = new Set(
      await fetch(`${base}/api/ps`, { signal: AbortSignal.timeout(1500) })
        .then((r) => r.json() as Promise<{ models?: { name: string }[] }>)
        .then((b) => (b.models ?? []).map((m) => m.name))
        .catch(() => [] as string[]),
    )
    const chat = (body.models ?? []).filter((m) => !embedding(m))
    chat.sort((a, b) => Number(loaded.has(b.name)) - Number(loaded.has(a.name)) || (a.size ?? Infinity) - (b.size ?? Infinity))
    const names = chat.map((m) => m.name)
    if (!names.length) return undefined
    return { LANGUID_OPENAI_BASE_URL: `${base}/v1`, LANGUID_OPENAI_MODELS: names.join(','), LANGUID_OPENAI_PROVIDER: 'ollama' }
  } catch {
    return undefined
  }
}

// ---- the supervisor ---------------------------------------------------------------------------------

/**
 * Run the stack in this process until SIGINT/SIGTERM (or `languid server stop`): install, start the
 * PLC, the PDS and the service, make the owner on first start, and restart a child that dies.
 */
export async function supervise(opts: { ownerName?: string; log?: (s: string) => void } = {}) {
  const log = opts.log ?? ((s: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${s}`))
  fs.mkdirSync(p('logs'), { recursive: true })
  const info: ServerInfo = { pid: process.pid, phase: 'installing', children: {}, url: SERVICE_URL, startedAt: new Date().toISOString() }
  const running = readInfo()
  if (running && running.pid !== process.pid && alive(running.pid)) throw new Error(`languid server is already running (pid ${running.pid})`)
  writeInfo(info)
  const phase = (ph: Phase, error?: string) => {
    info.phase = ph
    if (error) info.error = error
    else delete info.error
    writeInfo(info)
    log(error ? `${ph}: ${error}` : ph)
  }

  const children: Partial<Record<Part, ChildProcess>> = {}
  let stopping = false
  const stopAll = async () => {
    if (stopping) return
    stopping = true
    phase('stopping')
    // The service first, so it can note interrupted runs while the PDS still answers.
    for (const part of ['service', 'pds', 'plc'] as Part[]) await stopChild(children[part])
    try {
      fs.rmSync(p('server.json'))
    } catch { /* already gone, or nothing to do */ }
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(sig, () => void stopAll().finally(() => process.exit(0)))

  try {
    for (const [, port] of Object.entries(PORTS)) {
      if (await portTaken(port)) throw new Error(`port ${port} on 127.0.0.1 is in use: stop whatever runs there (another languid serve, or the Docker install from selfhost/) and start again`)
    }
    install('plc', path.join(repo, 'dev', 'plc'), ['plc.cjs'], log)
    install('pds', path.join(repo, 'selfhost', 'pds'), ['run.mjs'], log)
    fs.copyFileSync(path.join(repo, 'selfhost', 'loopback.cjs'), p('loopback.cjs'))
    phase('starting')
    const keys = secrets()
    for (const d of ['plc-data', 'pds-data/blocks', 'home']) fs.mkdirSync(p(d), { recursive: true })

    const pdsEnv = () => ({
      PDS_HOSTNAME: 'localhost',
      PDS_PORT: String(PORTS.pds),
      PDS_DEV_MODE: 'true',
      PDS_DATA_DIRECTORY: p('pds-data'),
      PDS_BLOBSTORE_DISK_LOCATION: p('pds-data', 'blocks'),
      PDS_DID_PLC_URL: PLC_URL,
      PDS_SERVICE_HANDLE_DOMAINS: '.test',
      PDS_INVITE_REQUIRED: 'true',
      PDS_CRAWLERS: '',
      LOG_ENABLED: 'true',
      LOG_LEVEL: 'warn',
      PDS_JWT_SECRET: keys.PDS_JWT_SECRET,
      PDS_ADMIN_PASSWORD: keys.PDS_ADMIN_PASSWORD,
      PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX: keys.PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX,
      ...(owner() ? { PDS_LEXICON_AUTHORITY_DID: owner()!.did } : {}),
    })
    const base = {
      LANGUID_PDS: PDS_URL,
      LANGUID_PLC: PLC_URL,
      LANGUID_PDS_ADMIN_PASSWORD: keys.PDS_ADMIN_PASSWORD,
      LANGUID_SERVER_TOKEN: keys.LANGUID_SERVER_TOKEN,
      LANGUID_HOME: serviceHome(),
      LANGUID_NO_UPDATE_CHECK: '1',
    }
    const specs: Record<Part, () => { args: string[]; cwd: string; env: Record<string, string>; health: string }> = {
      plc: () => ({ args: ['--require', p('loopback.cjs'), 'plc.cjs'], cwd: p('plc'), env: { PLC_PORT: String(PORTS.plc), PLC_JOURNAL: p('plc-data', 'plc-ops.jsonl') }, health: `${PLC_URL}/_health` }),
      pds: () => ({ args: ['--require', p('loopback.cjs'), 'run.mjs'], cwd: p('pds'), env: pdsEnv(), health: `${PDS_URL}/xrpc/_health` }),
      service: () => ({ args: [cli, 'serve', '--host', '127.0.0.1', '--port', String(PORTS.service)], cwd: repo, env: serviceEnv, health: `${SERVICE_URL}/xrpc/_health` }),
    }
    let serviceEnv: Record<string, string> = {}
    const restarts: Partial<Record<Part, number>> = {}

    const launch = (part: Part) => {
      const s = specs[part]()
      rotate(p('logs', `${part}.log`))
      const out = fs.openSync(p('logs', `${part}.log`), 'a', 0o600)
      // Only what each part needs: the service gets model keys, the PDS and PLC don't.
      const inherit = part === 'service' ? process.env : pick(process.env, ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'NODE_EXTRA_CA_CERTS'])
      const child = spawn(process.execPath, s.args, { cwd: s.cwd, env: { ...inherit, ...s.env }, stdio: ['ignore', out, out], windowsHide: true })
      fs.closeSync(out)
      children[part] = child
      info.children[part] = child.pid
      writeInfo(info)
      child.once('exit', (code, signal) => {
        if (info.children[part] === child.pid) delete info.children[part]
        if (stopping || children[part] !== child) return
        writeInfo(info)
        log(`${part} exited (${signal ?? code}); restarting`)
        const n = (restarts[part] = (restarts[part] ?? 0) + 1)
        setTimeout(() => !stopping && children[part] === child && launch(part), Math.min(30_000, 1000 * 2 ** Math.min(n, 5))).unref()
      })
      return s.health
    }
    const restart = async (part: Part) => {
      const old = children[part]
      delete children[part]
      await stopChild(old)
      return launch(part)
    }

    await waitFor(launch('plc'), () => children.plc, 'PLC')
    await waitFor(launch('pds'), () => children.pds, 'PDS')

    if (!owner()) {
      phase('creating the owner')
      const name = (opts.ownerName ?? os.userInfo().username).toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/^-+/, '') || 'owner'
      const r = spawnSync(process.execPath, [cli, 'init', `${name}.test`], { cwd: repo, env: { ...process.env, ...base }, encoding: 'utf8' })
      if (r.status !== 0 || !owner()) throw new Error(`couldn't make the owner account: ${(r.stderr || r.stdout).trim().slice(-500)}`)
      log(`owner ${owner()!.handle}`)
      // Sign-in resolves the space types from the owner's repo from now on (see the top of this file).
      await waitFor(await restart('pds'), () => children.pds, 'PDS')
    }

    serviceEnv = { ...base, LANGUID_URL: SERVICE_URL, LANGUID_SELFHOST: '1', ...userEnv() }
    if (!serviceEnv.LANGUID_OPENAI_BASE_URL) {
      const ollama = await findOllama()
      if (ollama) {
        Object.assign(serviceEnv, ollama)
        log(`found Ollama: ${ollama.LANGUID_OPENAI_MODELS}`)
      }
    }
    // New agents start on the local model unless languid.env names a default or a provider key:
    // a login pi has on this computer may have lapsed, and a local model always answers.
    const keyed = Object.keys(serviceEnv).some((k) => /_API_KEY$/.test(k) && serviceEnv[k])
    if (!serviceEnv.LANGUID_DEFAULT_MODEL && !keyed && serviceEnv.LANGUID_OPENAI_BASE_URL && serviceEnv.LANGUID_OPENAI_MODELS) {
      serviceEnv.LANGUID_DEFAULT_MODEL = `${serviceEnv.LANGUID_OPENAI_PROVIDER || 'local'}/${serviceEnv.LANGUID_OPENAI_MODELS.split(',')[0].trim()}`
    }
    // A first agent for a new owner, made before the service starts (it reads state.json at start).
    if (!fs.existsSync(p('.first-agent'))) {
      const model = serviceEnv.LANGUID_DEFAULT_MODEL
      const r = spawnSync(process.execPath, [cli, 'agent', 'create', 'scout', ...(model ? ['--model', model] : [])], { cwd: repo, env: { ...process.env, ...serviceEnv }, encoding: 'utf8' })
      if (r.status === 0) log(`made a first agent, scout${model ? `, on ${model}` : ''}`)
      else log(`no first agent yet (${(r.stderr || r.stdout).trim().split('\n').pop()}); make one on Home`)
      fs.writeFileSync(p('.first-agent'), new Date().toISOString())
    }
    await waitFor(launch('service'), () => children.service, 'service', 180_000)
    phase('ready')
    log(`Languid is running at ${SERVICE_URL}`)
  } catch (e) {
    phase('failed', e instanceof Error ? e.message : String(e))
    for (const part of ['service', 'pds', 'plc'] as Part[]) await stopChild(children[part])
    throw e
  }
  // Children keep this process alive; signals end it.
}

function pick(env: NodeJS.ProcessEnv, keys: string[]): Record<string, string> {
  return Object.fromEntries(keys.filter((k) => env[k] !== undefined).map((k) => [k, env[k]!]))
}

/** Start a fresh log once one passes 10 MB, keeping the last as .1. */
function rotate(file: string) {
  try {
    if (fs.statSync(file).size > 10 * 1024 * 1024) fs.renameSync(file, file + '.1')
  } catch { /* already gone, or nothing to do */ }
}

function stopChild(child: ChildProcess | undefined, ms = 10_000): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch { /* already gone, or nothing to do */ }
    }, ms)
    child.once('exit', () => (clearTimeout(timer), resolve()))
    try {
      child.kill('SIGTERM')
    } catch {
      clearTimeout(timer)
      resolve()
    }
  })
}

// ---- the commands -----------------------------------------------------------------------------------

/** Whether the server runs: its supervisor is alive. */
export function running(): ServerInfo | undefined {
  const info = readInfo()
  return info && alive(info.pid) ? info : undefined
}

/**
 * Start the supervisor in the background (detached, logging to logs/server.log) and wait until the
 * service answers or it fails. Resolves with the info it ended on.
 */
export async function start(opts: { ownerName?: string; onPhase?: (phase: Phase) => void; timeoutMs?: number } = {}): Promise<ServerInfo> {
  const now = running()
  if (now?.phase === 'ready') return now
  if (!now) {
    fs.mkdirSync(p('logs'), { recursive: true })
    try {
      fs.rmSync(p('server.json'))
    } catch { /* already gone, or nothing to do */ }
    rotate(p('logs', 'server.log'))
    const out = fs.openSync(p('logs', 'server.log'), 'a', 0o600)
    const args = [cli, 'server', 'run', ...(opts.ownerName ? ['--name', opts.ownerName] : [])]
    const child = spawn(process.execPath, args, { cwd: repo, detached: true, stdio: ['ignore', out, out], windowsHide: true, env: process.env })
    fs.closeSync(out)
    child.unref()
  }
  const until = Date.now() + (opts.timeoutMs ?? 10 * 60_000)
  let last: Phase | undefined
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 400))
    const info = readInfo()
    if (info && info.phase !== last) opts.onPhase?.((last = info.phase))
    if (info?.phase === 'ready' || info?.phase === 'failed') return info
    if (info && !alive(info.pid)) return { ...info, phase: 'failed', error: info.error ?? `the server stopped; see ${p('logs', 'server.log')}` }
  }
  throw new Error(`languid server didn't start within ${Math.round((opts.timeoutMs ?? 600_000) / 60_000)} minutes; see ${p('logs')}`)
}

/** Stop the supervisor and every child it left. Resolves once they're gone. */
export async function stop(): Promise<boolean> {
  const info = readInfo()
  if (!info) return false
  const pids = [info.pid, ...Object.values(info.children)].filter((pid): pid is number => !!pid && alive(pid))
  if (!pids.length) {
    try {
      fs.rmSync(p('server.json'))
    } catch { /* already gone, or nothing to do */ }
    return false
  }
  // The supervisor stops its children in order; on Windows signals can't be caught, so stop each one.
  const kill = (pid: number, sig: NodeJS.Signals) => {
    try {
      process.kill(pid, sig)
    } catch { /* already gone, or nothing to do */ }
  }
  if (process.platform === 'win32') for (const pid of pids) kill(pid, 'SIGTERM')
  else kill(info.pid, 'SIGTERM')
  const until = Date.now() + 20_000
  while (Date.now() < until && pids.some(alive)) await new Promise((r) => setTimeout(r, 250))
  for (const pid of pids.filter(alive)) kill(pid, 'SIGKILL')
  try {
    fs.rmSync(p('server.json'))
  } catch { /* already gone, or nothing to do */ }
  return true
}

/** The server as the trays show it: undefined until it has been started once. */
export function view(): { phase: Phase | 'stopped'; error?: string; url: string; log: string } | undefined {
  if (!fs.existsSync(p('secrets.env'))) return undefined
  const info = readInfo()
  const log = p('logs', 'server.log')
  if (info && alive(info.pid)) return { phase: info.phase, ...(info.error ? { error: info.error } : {}), url: SERVICE_URL, log }
  if (info?.phase === 'failed') return { phase: 'failed', ...(info.error ? { error: info.error } : {}), url: SERVICE_URL, log }
  return { phase: 'stopped', url: SERVICE_URL, log }
}

/** The last lines of each log, for `languid server logs`. */
export function logs(lines = 40): string {
  const out: string[] = []
  for (const part of ['server', 'plc', 'pds', 'service']) {
    const file = p('logs', `${part}.log`)
    if (!fs.existsSync(file)) continue
    const text = fs.readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines).join('\n')
    out.push(`==> ${file} <==\n${text}`)
  }
  return out.join('\n\n')
}
