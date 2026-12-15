// Optional, local-only Rex integration. Only our own saved full IDs are targets.
// No capture, input, client actions, remote host selection or fallback to bash.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fsyncDir, writeFileAtomic } from './durable.ts'
import type { JobManager } from './jobs.ts'
import { type Binding, digest, full, isJob, metadata, type Origin, privateDir, readJson, type Ref, reference, waitJson } from './rex-files.ts'
import type { RunRequest, RunResponse } from './runner.ts'
import { dropped } from './dropped.ts'
import { processEnv } from './config.ts'

export type RexStatus = 'missing' | 'off' | 'ready'
const supported = process.platform === 'darwin' || process.platform === 'linux'
const setting = (root: string) => path.join(root, '.rex.json')

// Never search an arbitrary working directory or run anything to answer a poll.
// On case-insensitive macOS, Rex.app/Contents/MacOS/rex would launch the GUI.
function executable() {
  for (const dir of [path.join(os.homedir(), '.local/bin'), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin']) {
    const file = path.join(dir, 'rex')
    try {
      const st = fs.statSync(file)
      if (!st.isFile() || (st.uid !== process.getuid?.() && st.uid !== 0) || (st.mode & 0o002)) continue
      fs.accessSync(file, fs.constants.X_OK)
      return file
    } catch (e) {
      dropped('Try the next installation location', e)
    }
  }
}

export function rexStatus(jobs: JobManager): RexStatus | undefined {
  if (!supported) return undefined
  if (!executable()) return 'missing'
  try {
    const root = privateDir(jobs.dir)
    const flag = readJson<{ enabled: boolean; scope: string }>(setting(root))
    if (flag?.enabled === true && flag.scope === digest(root)) return 'ready'
  } catch (e) {
    dropped('Missing, unsafe or unreadable state never enables Rex', e)
  }
  return 'off'
}

export function setRexEnabled(jobs: JobManager, enabled: boolean): RexStatus {
  if (!supported) throw Error('Rex jobs need macOS or Linux.')
  if (typeof enabled !== 'boolean') throw Error('Choose whether to enable Rex.')
  if (enabled && !executable()) throw Error('Install the Rex CLI on this computer first.')
  const root = privateDir(jobs.dir)
  writeFileAtomic(setting(root), JSON.stringify({ enabled, scope: digest(root) }))
  return rexStatus(jobs)!
}

class RexError extends Error {}

const exec = promisify(execFile)
function api(jobs: JobManager, signal?: AbortSignal) {
  return async <T>(method: 'list' | 'create' | 'new_window' | 'list_blocks' | 'focus_block', params: object): Promise<T> => {
    signal?.throwIfAborted()
    const cli = executable()
    if (!cli || rexStatus(jobs) !== 'ready') throw new RexError('Rex is off or unavailable on this computer.')
    // In particular, don't inherit REX_SERVER, REX_CLIENT, REX_SESSION, runner
    // credentials or shell startup hooks. The server starts the terminal program.
    const { HOME, PATH, USER, TMPDIR, XDG_RUNTIME_DIR, XDG_DATA_HOME, XDG_CONFIG_HOME, XDG_STATE_HOME } = processEnv()
    const { stdout } = await exec(cli, ['api', 'call', `session.${method}`, JSON.stringify(params)], {
      env: { HOME, PATH, USER, TMPDIR, XDG_RUNTIME_DIR, XDG_DATA_HOME, XDG_CONFIG_HOME, XDG_STATE_HOME },
      encoding: 'utf8', timeout: 6000, killSignal: 'SIGKILL', signal,
    })
    return JSON.parse(stdout)
  }
}

type Session = { session_id: string; label: string }
type Window = { block_ids: string[] }
type Block = { block_id: string; placement: string }
const noPane = () => new RexError('The original Rex pane is unavailable. The command wasn’t run again.')

// One runner serves the account. Serialize creation and double-clicks per thread.
// A label is for the owner to select, never authority to use an existing session.
const pending = new Map<string, Promise<void>>()
async function inWorkspace<T>(key: string, run: () => Promise<T>) {
  const result = (pending.get(key) ?? Promise.resolve()).then(run)
  const done = result.then(() => undefined, () => undefined)
  pending.set(key, done)
  try {
    return await result
  } finally {
    if (pending.get(key) === done) pending.delete(key)
  }
}

async function workspace(root: string, key: string, call: ReturnType<typeof api>) {
  const label = `languid-${key.slice(0, 12)}`
  const file = path.join(root, `.${label}.json`)
  const saved = readJson<{ key: string; session: string }>(file)
  if (saved) {
    if (saved.key !== key) throw Error('Unverified workspace')
    full('session', saved.session)
  }
  const { sessions } = await call<{ sessions: Session[] | null }>('list', {})
  const list = sessions === null ? [] : sessions
  if (list.some(s => s.label === label && s.session_id !== saved?.session)) throw new RexError('Another Rex session has this name. Rename it in Rex first.')
  const existing = saved && list.find(s => s.session_id === saved.session)
  if (existing && existing.label !== label) throw new RexError(`The Rex session was renamed. Restore its name to ${label} to use it here.`)
  const session = existing?.session_id

  async function confirmed(ref: Ref, binding: Binding, signal?: AbortSignal) {
    const ready = await waitJson<Binding & { pgid?: number }>(path.join(ref.dir, 'rex-ready.json'), signal, b => b.block === binding.block)
    if (ready.session !== binding.session || ready.stamp !== ref.stamp) throw Error('Unverified terminal')
    return ready
  }

  async function launch(ref: Ref, interactive: boolean, signal?: AbortSignal) {
    const window = {
      window_label: ref.id,
      layout: { block: {
        label: interactive ? 'Interactive job' : 'Job output', flavor: 'com.superlogical.terminal.shell',
        // Rex preview.21's login wrapper can swallow a nonzero exit code.
        options: { shell: 'none', login: false, exit: { on_completion: false }, cwd: os.homedir(),
          command: [process.execPath, path.join(import.meta.dirname, 'rex-pty.ts'), interactive ? 'run' : 'view', JSON.stringify(ref)] },
      } },
    }
    let id = session, created: Window
    if (id) {
      created = await call<Window>('new_window', { session_id: id, focus: !interactive, ...window })
    } else {
      const made = await call<{ session_id: string; initial_windows: Window[] }>('create', { label, initial_windows: [window] })
      id = full('session', made.session_id)
      writeFileAtomic(file, JSON.stringify({ key, session: id }))
      created = made.initial_windows[0]
    }
    const block = full('block', created.block_ids[0])
    const binding: Binding = { session: id, block, stamp: ref.stamp }
    writeFileAtomic(path.join(ref.dir, 'rex.json'), JSON.stringify(binding))
    return confirmed(ref, binding, signal)
  }

  async function reveal(ref: Ref, interactive: boolean, signal?: AbortSignal) {
    const binding = readJson<Binding>(path.join(ref.dir, 'rex.json'))
    if (binding) {
      if (binding.stamp !== ref.stamp) throw Error('Unverified job')
      full('session', binding.session)
    }
    if (binding && session && binding.session === session) {
      const block = full('block', binding.block)
      const { blocks } = await call<{ blocks: Block[] | null }>('list_blocks', { session_id: session })
      const found = (blocks === null ? [] : blocks).find(b => b.block_id === block)
      if (found) {
        if (found.placement !== 'placed') throw noPane()
        await confirmed(ref, binding, signal)
        await call('focus_block', { session_id: session, block_id: block })
        return
      }
    }
    if (interactive) throw noPane()
    await launch(ref, false, signal)
  }
  return { label, launch, reveal }
}

function checkOrigin(origin?: Record<string, string>): Origin {
  const { agent, thread, call } = origin ?? {}
  if (![agent, thread, call].every(s => typeof s === 'string' && s.trim() && s.length <= 512 && !/[\p{Cc}\p{Cf}]/u.test(s))) {
    throw new RexError('This job needs an agent, thread and call.')
  }
  return { agent, thread, call }
}

export async function runRex(jobs: JobManager, req: RunRequest, cwd: string, signal?: AbortSignal): Promise<RunResponse> {
  const { args, tool } = req
  try {
    signal?.throwIfAborted()
    if (tool === 'rex_config') {
      if (req.origin || typeof args?.enabled !== 'boolean' || Object.keys(args).length !== 1) throw new RexError('Invalid Rex setting.')
      if (args.enabled && rexStatus(jobs) === 'missing') throw new RexError('Install the Rex CLI on this computer first.')
      const rex = setRexEnabled(jobs, args.enabled)
      return { isError: false, output: `Rex is ${rex === 'ready' ? 'enabled' : 'disabled'} on this computer.`, details: { rex } }
    }
    if (rexStatus(jobs) !== 'ready') throw new RexError('Rex is off or unavailable on this computer.')
    const root = privateDir(jobs.dir)
    const origin = checkOrigin(req.origin)
    const key = digest(root, origin.agent, origin.thread)
    return await inWorkspace(key, async () => {
      const apiCall = api(jobs, signal)
      if (tool === 'rex_open') {
        if (!isJob(args?.job) || Object.keys(args).length !== 1) throw new RexError('Choose an existing job on this computer.')
        const m = metadata(root, args.job)
        if (m.origin?.agent !== origin.agent || m.origin.thread !== origin.thread || m.origin.call !== origin.call) throw new RexError('No matching job in this thread.')
        const ref = reference(root, args.job, m)
        const ws = await workspace(root, key, apiCall)
        await ws.reveal(ref, !!m.interactive, signal)
        const output = `In Rex, select ${ws.label} on this computer for ${m.interactive ? 'the original terminal' : 'read-only output'} of ${ref.id}.`
        return { isError: false, output, details: { session: ws.label } }
      }
      const { command, timeout } = args ?? {}
      if (tool !== 'rex_run' || typeof command !== 'string' || !command.trim() || command.includes('\0') || Buffer.byteLength(command) > 128_000 ||
          (timeout !== undefined && (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0 || timeout > Number.MAX_SAFE_INTEGER / 2000)) ||
          Object.keys(args).some(k => !['command', 'timeout'].includes(k))) throw new RexError('Expected a command and an optional timeout in seconds.')
      // A lost RPC reply or restart is never permission to replay the command.
      const claim = path.join(root, `.rex-run-${digest(key, origin.call)}`)
      const duplicate = () => new RexError('This call already requested a Rex job. Check it before starting another.')
      if (fs.existsSync(claim)) throw duplicate()
      const ws = await workspace(root, key, apiCall)
      const job = await jobs.startInteractive(command, cwd, { origin, timeoutS: timeout }, async id => {
        try {
          fs.writeFileSync(claim, id, { mode: 0o600, flag: 'wx', flush: true })
          fsyncDir(root)
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw duplicate()
          throw e
        }
        const ref = reference(root, id, { origin, command, cwd, interactive: true, startedAt: '' })
        const ready = await ws.launch(ref, true, signal)
        if (!ready.pgid || rexStatus(jobs) !== 'ready') throw Error('Unverified terminal')
        return ready.pgid
      })
      const output = `Started background job ${job.id}. Select ${ws.label} in Rex on this computer, then the ${job.id} tab. Terminal input and output stay in Rex. Use job_stop to stop it.`
      return { isError: false, output, content: [{ type: 'text' as const, text: output }],
        details: { session: ws.label, job: { id: job.id, command, startedAt: job.startedAt, logPath: jobs.logPath(job.id), interactive: true } } }
    })
  } catch (e) {
    // execFile errors include argv, stdout and stderr. Never send them to the service.
    const output = e instanceof RexError ? e.message : tool === 'rex_run' ? 'Couldn’t confirm the Rex job. Check Rex and the job list before trying again.' :
      tool === 'rex_open' ? 'Couldn’t open this job. Check the job and the Rex server on this computer.' : 'Couldn’t save the Rex setting on this computer.'
    return { isError: true, output }
  }
}
