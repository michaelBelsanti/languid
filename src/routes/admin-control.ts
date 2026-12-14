// The installation owner's control room, /admin/control: aggregate numbers only (src/control-room.ts).
import fs from 'node:fs'
import type http from 'node:http'
import { controlRoomPage } from '../control-room.ts'
import type { Health } from '../health.ts'
import type { RunnerHub } from '../hub.ts'
import type { OpsLog } from '../ops.ts'
import type { Runs } from '../runs.ts'
import { SANDBOX_COMPUTER } from '../sandboxes.ts'
import { languidVersion } from '../telemetry.ts'
import { notFoundPage, simplePage } from '../web.ts'
import type { PageCtx, Route } from './ctx.ts'
import { isAdmin } from '../admins.ts'
import { allUsage } from '../usage.ts'
import { hostStore } from '../host-store.ts'
import { home } from '../state.ts'

/** What a kept run shows the control room. */
interface ControlRoomRun {
  id: string
  agent: string
  thread: string
  status: 'running' | 'done' | 'error'
  startedAt: string
  finishedAt?: string
  stopped?: boolean
  resumed?: boolean
  pickup?: { via?: string }
}

/** Used and total bytes of the disk holding `dir`; undefined when it can't be read. */
export async function diskOf(dir: string): Promise<{ usedBytes: number; totalBytes: number } | undefined> {
  try {
    const s = await fs.promises.statfs(dir)
    return { usedBytes: (s.blocks - s.bfree) * s.bsize, totalBytes: s.blocks * s.bsize }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}

/** What /admin/control needs from createService besides PageCtx. */
export interface AdminControlDeps {
  /** Read only: the control room counts runs, it never starts or stops one. */
  runs: Pick<Runs<ControlRoomRun>, 'list' | 'active' | 'activeCount' | 'approvalsWaiting'>
  hub: RunnerHub
  health: Health
  ops: OpsLog
  /** When this process started. */
  bootedAt: number
}

export function adminControlRoutes(ctx: PageCtx, deps: AdminControlDeps): Route[] {
  const { peekState, reads, webSession, pageLimit, tooMany, writePage } = ctx
  const { runs, hub, health, ops, bootedAt } = deps

  /** `/admin/control`: the control room. Installation owner only; everyone else gets not-found. */
  async function adminControlRequest(url: URL, req: http.IncomingMessage, res: http.ServerResponse, ip: string) {
    const who = ctx.logins ? webSession(req.headers.cookie) : undefined
    const retry = pageLimit(ip, who)
    if (retry) return tooMany(res, retry)
    const install = reads.installOwner()
    if (!who || !isAdmin(who.did, install)) return writePage(req, res, notFoundPage(url.pathname))
    if (req.method !== 'GET' && req.method !== 'HEAD') return writePage(req, res, simplePage(405, 'Method not allowed', '<p>This page only shows numbers.</p>'))
    const state = peekState()
    const { events, fromMemory } = await ops.list()
    const registered = Object.keys(state.runners ?? {}).filter((k) => state.runners[k]?.tokenHash)
    const cloudKeys = registered.filter((k) => state.runners[k]?.name === SANDBOX_COMPUTER)
    const keys = registered.filter((k) => !cloudKeys.includes(k))
    const disk = await diskOf(home())
    let approvalsWaiting = 0
    for (const c of runs.active()) approvalsWaiting += runs.approvalsWaiting(c.id)
    return writePage(
      req,
      res,
      controlRoomPage({
        usage: allUsage(state),
        events,
        eventsFromMemory: fromMemory,
        runs: runs.list().map((r) => ({ status: r.status, startedAt: r.startedAt, ...(r.finishedAt ? { finishedAt: r.finishedAt } : {}), ...(r.stopped ? { stopped: true } : {}), ...(r.resumed ? { resumed: true } : {}), ...(r.pickup?.via ? { via: r.pickup.via } : {}) })),
        live: {
          activeRuns: runs.activeCount,
          approvalsWaiting,
          computersOnline: keys.filter((k) => hub.online(k)).length,
          computers: keys.length,
          cloud: cloudKeys.length,
          cloudAwake: cloudKeys.filter((k) => hub.online(k)).length,
          tasks: hostStore() ? Object.keys(hostStore()!.allKv('tasks')).length : (state.tasks?.length ?? 0),
          version: languidVersion(),
          bootedAt,
          ...(disk ? { disk } : {}),
        },
        window: Number(url.searchParams.get('days')) || 7,
        health: { minutes: health.minutes(), current: health.current(), recent: health.recent(), thresholds: health.t },
      }),
    )
  }

  return [{ match: (url) => url.pathname === '/admin/control', handle: adminControlRequest }]
}
