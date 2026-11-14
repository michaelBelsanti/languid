// Background jobs on a runner, without a service: bash calls that finish in time return as usual,
// long ones yield a job id and keep running, and a job's end is recorded on disk even across a
// runner restart (a new JobManager on the same directory).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { JobManager } from '../src/jobs.ts'
import { execute } from '../src/runner.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (fn: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out')
    await sleep(50)
  }
}
// Match src/jobs.ts: EPERM counts as alive. On macOS a group whose leader is an unreaped zombie
// answers EPERM, and the manager rightly still sees it as running until it is reaped.
const alive = (pgid: number) => {
  try {
    process.kill(-pgid, 0)
    return true
  } catch (e: any) {
    return e.code === 'EPERM'
  }
}

test('background jobs', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'languid-jobs-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const jobs = new JobManager(dir, { yieldMs: 300 })
  const bash = (command: string, extra: Record<string, unknown> = {}, signal?: AbortSignal) =>
    execute({ tool: 'bash', args: { command, ...extra }, cwd: dir, origin: { agent: 'scout', call: 'c1' } }, signal, jobs)

  await t.test('a quick command returns its output like pi’s bash', async () => {
    const r = await bash('echo hello; echo oops >&2')
    assert.equal(r.isError, false)
    assert.match(r.output, /hello/)
    assert.match(r.output, /oops/)
    assert.equal((r.details as any)?.job, undefined)
    const failed = await bash('echo nope; exit 3')
    assert.equal(failed.isError, true)
    assert.match(failed.output, /Command exited with code 3/)
    assert.equal(jobs.unreported().length, 0, 'foreground commands are never reported')
  })

  await t.test('a long command yields a job and finishes in the background', async () => {
    const r = await bash('echo started; sleep 1; echo finished')
    assert.equal(r.isError, false)
    const job = (r.details as any).job
    assert.match(job.id, /^job_[0-9a-f]+$/)
    assert.match(r.output, /started/)
    assert.match(r.output, new RegExp(`background job ${job.id}`))
    assert.equal(job.logPath, jobs.logPath(job.id))
    assert.equal(jobs.get(job.id)?.status, 'running')

    await until(() => jobs.unreported().some((m) => m.id === job.id))
    const meta = jobs.get(job.id)!
    assert.equal(meta.status, 'exited')
    assert.equal(meta.exitCode, 0)
    const report = jobs.report(meta)
    assert.equal(report.tail, 'started\nfinished')
    assert.deepEqual(report.origin, { agent: 'scout', call: 'c1' })
    jobs.update(job.id, { reported: true })
    assert.equal(jobs.unreported().length, 0)
  })

  await t.test('a job outlives its runner: a new manager on the same directory sees it end', async () => {
    const r = await bash('sleep 1; exit 7')
    const id = (r.details as any).job.id
    const after = new JobManager(dir)
    await until(() => after.unreported().some((m) => m.id === id))
    assert.equal(after.get(id)?.exitCode, 7)
    after.update(id, { reported: true })
  })

  await t.test('job_stop kills the whole process group and needs no report', async () => {
    const r = await bash('sleep 60 & sleep 60; echo never')
    const id = (r.details as any).job.id
    const { pgid } = jobs.get(id)!
    assert.equal(alive(pgid), true)
    const stopped = await execute({ tool: 'job_stop', args: { job: id } }, undefined, jobs)
    assert.equal(stopped.isError, false)
    assert.equal((stopped.details as any).job.status, 'killed')
    await until(() => !alive(pgid))
    assert.equal(jobs.get(id)?.status, 'killed')
    assert.equal(jobs.unreported().length, 0)
    const again = await execute({ tool: 'job_stop', args: { job: id } }, undefined, jobs)
    assert.match(again.output, /already was stopped/)
    assert.equal((await execute({ tool: 'job_stop', args: { job: 'job_ffff' } }, undefined, jobs)).isError, true)
    assert.equal((await execute({ tool: 'job_stop', args: { job: '../etc' } }, undefined, jobs)).isError, true)
  })

  await t.test('a timeout applies in the foreground and in the background', async () => {
    const fg = new JobManager(dir, { yieldMs: 5_000 })
    const r = await execute({ tool: 'bash', args: { command: 'sleep 30', timeout: 1 }, cwd: dir }, undefined, fg)
    assert.equal(r.isError, true)
    assert.match(r.output, /timed out after 1 seconds/)

    const bg = await bash('sleep 30', { timeout: 1 })
    const id = (bg.details as any).job.id
    await until(() => jobs.unreported().some((m) => m.id === id))
    assert.equal(jobs.get(id)?.status, 'timeout')
    jobs.update(id, { reported: true })
  })

  await t.test('aborting a call kills a command that has not yielded yet', async () => {
    const ctl = new AbortController()
    const p = bash('sleep 30', {}, ctl.signal)
    await sleep(100)
    ctl.abort()
    const r = await p
    assert.equal(r.isError, true)
    assert.match(r.output, /aborted/)
    assert.equal(jobs.unreported().length, 0)
  })

  await t.test('finished, reported jobs are pruned; running and unreported ones are kept', async () => {
    const running = (await bash('sleep 60')).details as any
    const before = jobs.list().length
    jobs.prune(0)
    const left = jobs.list()
    assert.ok(left.length < before)
    assert.ok(left.every((m) => m.status === 'running' || !m.reported))
    assert.ok(left.some((m) => m.id === running.job.id))
    jobs.kill(running.job.id)
    jobs.update(running.job.id, { reported: true })
  })

  await t.test('a job whose process vanished without an exit code is lost', async () => {
    const r = await bash('sleep 60')
    const id = (r.details as any).job.id
    const { pgid } = jobs.get(id)!
    process.kill(-pgid, 'SIGKILL')
    await until(() => !alive(pgid))
    // On macOS the killed group answers EPERM (not ESRCH) until node reaps it, and the manager
    // counts EPERM as alive, so it may take another check or two to see the job gone.
    await until(() => jobs.check(id)?.status !== 'running')
    assert.equal(jobs.get(id)?.status, 'lost')
    jobs.update(id, { reported: true })
  })
})
