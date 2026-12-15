// Cloud sandboxes on Modal: a Linux computer for an owner's agents that starts when they use it and
// stops when it's been idle.
//
// The sandbox is an ordinary computer to the rest of languid: a runner registered under
// SANDBOX_COMPUTER for its owner. It isn't kept running. When a tool call is sent to it while it's
// offline, the hub asks the service to wake it (hub.ts, Waker); the service gives its runner a fresh
// token and starts a Modal Sandbox that runs `languid computer run`. The token goes in on the
// sandbox's stdin, never its environment: the entrypoint puts it in a file only the runner's user can
// read, and the runner deletes the file once it has read it. The runner, and so every tool call, runs
// as an unprivileged user (AGENT_USER), not root. The runner stops itself after IDLE_EXIT_S with
// nothing to do, and the sandbox ends with it. RUN_LIMIT_MS caps one run.
//
// A sandbox's files are gone when it stops, unless its owner has a volume: a Modal Volume (VolumeFS
// v2) mounted at /workspace, synced every minute and when the runner stops.
//
// Needs MODAL_TOKEN_ID and MODAL_TOKEN_SECRET on the host. Without them, sandboxes aren't offered.

import crypto from 'node:crypto'
import { ModalClient, NotFoundError, type App, type Image } from 'modal'
import { SANDBOX_COMPUTER_NAME } from './meter.ts'
import { dropped } from './dropped.ts'
import { noop } from './noop.ts'
import { processEnv } from './config.ts'

/** The computer's name, the same for every owner. */
export const SANDBOX_COMPUTER = SANDBOX_COMPUTER_NAME
export const MODAL_APP = 'languid-sandboxes'
export const WORKSPACE = '/workspace'
/** The user tools run as, and its uid: not root. */
export const AGENT_USER = 'agent'
export const AGENT_UID = 10001
/** Where the entrypoint leaves the runner token for the runner, which deletes it after reading. */
export const TOKEN_FILE = '/run/languid/runner-token'
/** Where languid is installed in the image: readable by AGENT_USER (root's home isn't). */
const APP_DIR = '/opt/languid'
/** Minutes with no tool calls before a sandbox stops. */
export const IDLE_EXIT_S = 5 * 60
/** The longest one run may last. */
export const RUN_LIMIT_MS = 6 * 3600_000
/** Hours of running time a sandbox subscription includes each month. */
export const INCLUDED_HOURS = 100
/** What the sandbox's volume holds at most, in bytes (10 GB, as billing.ts sells it). */
export const VOLUME_LIMIT_BYTES = 10e9
/** Reserved size: a quarter of a physical core and 1 GiB. Sandboxes burst above it. */
const CPU = 0.25
const MEMORY_MIB = 1024

export function modalConfigured(env: NodeJS.ProcessEnv = processEnv()) {
  return !!(env.MODAL_TOKEN_ID?.trim() && env.MODAL_TOKEN_SECRET?.trim())
}

/** Modal names for an owner's sandbox and volume: derived from their DID, so nothing about them is in the name. */
export const sandboxName = (did: string) => `owner-${crypto.createHash('sha256').update(did).digest('hex').slice(0, 20)}`
export const volumeName = (did: string) => `languid-vol-${crypto.createHash('sha256').update(did).digest('hex').slice(0, 20)}`

export interface StartOptions {
  did: string
  serviceUrl: string
  token: string
  volume: boolean
}

/** A sandbox that's running: when it started, and a promise that settles when it stops. */
export interface Run {
  startedAt: number
  done: Promise<void>
}

/** The parts of Modal the service uses, so tests can stand in for it. */
export interface SandboxProvider {
  start(opts: StartOptions): Promise<Run>
  stop(did: string): Promise<void>
  deleteVolume(did: string): Promise<void>
  /** Bytes the owner's volume holds; undefined when it doesn't exist yet. */
  volumeBytes?(did: string): Promise<number | undefined>
}

/** Validate that a service URL is a clean http(s):// URL with no shell metacharacters. */
function safeServiceUrl(serviceUrl: string): string {
  if (typeof serviceUrl !== 'string' || !serviceUrl || /[\s'"`$\\;|&<>()!*?{}[\]\x00-\x1f\x7f]/.test(serviceUrl)) {
    throw new Error(`invalid sandbox serviceUrl: ${JSON.stringify(serviceUrl)}`)
  }
  let u: URL
  try {
    u = new URL(serviceUrl)
  } catch {
    throw new Error(`invalid sandbox serviceUrl: ${JSON.stringify(serviceUrl)}`)
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`sandbox serviceUrl must be http(s): ${serviceUrl}`)
  if (u.username || u.password || u.search || u.hash) throw new Error(`sandbox serviceUrl must not contain credentials, query or fragment: ${serviceUrl}`)
  return serviceUrl.replace(/\/+$/, '')
}

/**
 * The image: Node, the tools agents reach for, and languid installed from this service's own
 * /install. `rev` changes when the service is redeployed, so the next sandbox gets the new code.
 */
export function imageCommands(serviceUrl: string, rev: string) {
  const url = safeServiceUrl(serviceUrl)
  return [
    'RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git ripgrep fd-find python3 python3-pip build-essential && rm -rf /var/lib/apt/lists/*',
    `ENV LANGUID_REV=${rev.replace(/[^A-Za-z0-9._:/-]/g, '')}`,
    `RUN useradd --uid ${AGENT_UID} --user-group --no-create-home --home-dir ${WORKSPACE} --shell /bin/bash ${AGENT_USER}`,
    `RUN curl -fsSL '${url}/install' | LANGUID_NO_LOGIN=1 LANGUID_SERVER='${url}' LANGUID_APP_DIR=${APP_DIR} LANGUID_BIN_DIR=/usr/local/bin sh`,
    // The installer keeps its folder private; AGENT_USER reads it, and can't change it.
    `RUN chmod 755 ${APP_DIR.slice(0, APP_DIR.lastIndexOf('/'))} && chmod -R a+rX ${APP_DIR}`,
  ]
}

/**
 * The sandbox's main process, as root: read the runner token from stdin into a file only AGENT_USER
 * can read, give AGENT_USER the workspace (a volume's files from before were root's), then run the
 * runner as AGENT_USER, with the volume synced while it runs and when it stops.
 */
export function command(volume: boolean, run = 'languid computer run'): string[] {
  const sync = volume ? `(while sleep 60; do sync ${WORKSPACE}; done) & ` : ''
  const after = volume ? `; sync ${WORKSPACE}` : ''
  const dir = TOKEN_FILE.slice(0, TOKEN_FILE.lastIndexOf('/'))
  const script = [
    'set -e',
    'umask 077',
    `mkdir -p ${dir} ${WORKSPACE}`,
    `chown ${AGENT_UID}:${AGENT_UID} ${dir}`,
    // One line on stdin: the token. It stays in this shell's memory and the file, never an environment.
    'IFS= read -r token',
    `printf %s "$token" > ${TOKEN_FILE}`,
    'token=',
    `chown ${AGENT_UID}:${AGENT_UID} ${TOKEN_FILE}`,
    // The workspace may be a link to the volume's mount: look at, and change, what it points to.
    `[ "$(stat -L -c %u ${WORKSPACE})" = ${AGENT_UID} ] || chown -R ${AGENT_UID}:${AGENT_UID} ${WORKSPACE}/`,
    `cd ${WORKSPACE}`,
    // Files the tools make get the usual permissions.
    'umask 022',
    'set +e',
    `${sync}setpriv --reuid=${AGENT_UID} --regid=${AGENT_UID} --clear-groups --inh-caps=-all --bounding-set=-all --no-new-privs ${run}${after}`,
  ].join('\n')
  return ['sh', '-c', script]
}

export class ModalSandboxes implements SandboxProvider {
  private client = new ModalClient()
  private app?: Promise<App>
  private image?: Promise<Image>

  private serviceUrl: string
  private rev: string
  private log: (s: string) => void

  constructor(serviceUrl: string, rev: string, log: (s: string) => void = noop) {
    this.serviceUrl = serviceUrl
    this.rev = rev
    this.log = log
  }

  private getApp() {
    return (this.app ??= this.client.apps.fromName(MODAL_APP, { createIfMissing: true }))
  }

  /** Build the image ahead of the first sandbox (the first build takes a few minutes). */
  prewarm() {
    this.image ??= (async () => {
      const t = Date.now()
      const image = await this.client.images.fromRegistry('node:22-slim').dockerfileCommands(imageCommands(this.serviceUrl, this.rev)).build(await this.getApp())
      this.log(`sandbox image ready in ${Math.round((Date.now() - t) / 1000)}s`)
      return image
    })()
    this.image.catch((e) => {
      this.log(`sandbox image build failed: ${e?.message ?? e}`)
      this.image = undefined
    })
    return this.image
  }

  async start(opts: StartOptions): Promise<Run> {
    const app = await this.getApp()
    const image = await this.prewarm()
    const name = sandboxName(opts.did)
    // One sandbox per owner: a leftover one (from before a service restart) is stopped first.
    await this.stop(opts.did)
    const volumes = opts.volume ? { [WORKSPACE]: await this.client.volumes.fromName(volumeName(opts.did), { createIfMissing: true, version: 2 }) } : undefined
    const sb = await this.client.sandboxes.create(app, image, {
      name,
      cpu: CPU,
      memoryMiB: MEMORY_MIB,
      timeoutMs: RUN_LIMIT_MS,
      workdir: WORKSPACE,
      command: command(opts.volume),
      env: {
        // The agent's tools start in its home: make that the workspace, which a volume keeps.
        HOME: WORKSPACE,
        LANGUID_HOME: `${WORKSPACE}/.languid`,
        LANGUID_SERVICE_URL: opts.serviceUrl,
        LANGUID_RUNNER_TOKEN_FILE: TOKEN_FILE,
        LANGUID_RUNNER_NAME: SANDBOX_COMPUTER,
        LANGUID_RUNNER_IDLE_EXIT: String(IDLE_EXIT_S),
      },
      ...(volumes ? { volumes } : {}),
    })
    // The token, on stdin (see command()).
    try {
      await sb.stdin.writeText(`${opts.token}\n`)
      await sb.stdin.close()
    } catch (e) {
      await sb.terminate().catch((err) => this.log(`sandbox terminate cleanup failed: ${err instanceof Error ? err.message : err}`))
      throw e
    }
    const startedAt = Date.now()
    const done = sb.wait().then(
      noop,
      (e) => dropped('a sandbox that ended with an error: the run reports how it ended', e),
    )
    return { startedAt, done }
  }

  async stop(did: string) {
    try {
      const sb = await this.client.sandboxes.fromName(MODAL_APP, sandboxName(did))
      await sb.terminate()
      await sb.wait().catch((e) => dropped('waiting for a stopped Modal sandbox', e))
    } catch (e) {
      dropped('no Modal sandbox running to stop', e)
    } // none running
  }

  async deleteVolume(did: string) {
    await this.client.volumes.delete(volumeName(did), { allowMissing: true })
  }

  async volumeBytes(did: string) {
    let volumeId: string
    try {
      volumeId = (await this.client.volumes.fromName(volumeName(did), { version: 2 })).volumeId
    } catch (e) {
      if (e instanceof NotFoundError) return undefined
      throw e
    }
    // The SDK has no usage call: add up the files, as `modal volume ls` lists them.
    let bytes = 0
    for await (const page of this.client.cpClient.volumeListFiles2({ volumeId, path: '/', recursive: true })) {
      for (const f of page.entries) if (f.type === FILE_ENTRY) bytes += Number(f.size)
    }
    return bytes
  }
}

/** FileEntry_FileType.FILE in Modal's protocol (the enum isn't exported). */
const FILE_ENTRY = 1
