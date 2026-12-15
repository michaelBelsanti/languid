// Tokens for remote workers (step-worker.ts, job-worker.ts on Modal). The service mints one for each worker it
// spawns and passes it as the spawn's argument; the worker sends it back as its bearer. The signing secret
// (LANGUID_STEP_SECRET) stays on the service, so nothing outside it holds a credential that outlives one worker:
// a token names its kind (a step worker's can't claim jobs) and expires a little after the longest a worker runs.
// It is signed, not stored, so a restart of the service doesn't cut off the workers it spawned.

import crypto from 'node:crypto'

export type WorkerKind = 'step' | 'job'

/** A worker runs at most 30 minutes (timeout in infra/modal/steps.py and jobs.py); its token lasts a little longer. */
export const WORKER_TOKEN_MS = 35 * 60_000

const PREFIX = 'lwt1'

function mac(secret: string, body: string): Buffer {
  return crypto.createHmac('sha256', `languid-worker-token:${secret}`).update(body).digest()
}

/** A new token for one worker of `kind`, good for `ttl` from `now`. */
export function mintWorkerToken(secret: string, kind: WorkerKind, now = Date.now(), ttl = WORKER_TOKEN_MS): string {
  const body = Buffer.from(JSON.stringify({ k: kind, w: crypto.randomBytes(12).toString('base64url'), e: now + ttl })).toString('base64url')
  return `${PREFIX}.${body}.${mac(secret, body).toString('base64url')}`
}

/** Whether an Authorization header carries a live token of `kind` signed with `secret`. */
export function workerTokenValid(header: string | undefined, secret: string | undefined, kind: WorkerKind, now = Date.now()): boolean {
  if (!secret) return false
  const [prefix, body, sig, extra] = (header ?? '').replace(/^Bearer /, '').split('.')
  if (prefix !== PREFIX || !body || !sig || extra !== undefined) return false
  const got = Buffer.from(sig, 'base64url')
  const want = mac(secret, body)
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return false
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    return c?.k === kind && typeof c?.e === 'number' && now < c.e
  } catch {
    return false
  }
}
