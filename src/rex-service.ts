// Rex stays on the computer. Browsers and apps can name only a job in the owner's thread.
import type { AgentStore } from './store.ts'
import { JOB_ID_RE } from './store-types.ts'
import { callIntention } from './tools.ts'
import { XrpcHttpError } from './xrpc-error.ts'
import { dropped } from './dropped.ts'

type Host = Pick<AgentStore, 'entry' | 'jobs' | 'getCall' | 'computers' | 'runners'>

function binding(h: Host, thread: string, job: string) {
  const j = h.jobs.get(job)?.value
  if (!j || j.thread !== thread || typeof j.interactive !== 'boolean' || !h.computers.has(j.computer)) return
  if (h.runners.rex?.(j.computer) !== 'ready') return
  const call = h.getCall(j.callId)
  if (!call || call.rkey !== j.call || call.value.thread !== thread || call.value.assignedComputer !== j.computer || call.value.tool !== (j.interactive ? 'rex_run' : 'bash')) return
  return { j, call }
}

/** Service-supplied labels only, never the command, log path or a terminal address. */
export function rexJobs(h: Host, thread: string) {
  return [...h.jobs.values()].flatMap(({ rkey }) => {
    const match = binding(h, thread, rkey)
    if (!match) return []
    const { j, call } = match
    let intention: string | undefined
    try {
      intention = callIntention(JSON.parse(call.value.argumentsJson))
    } catch (e) {
      dropped('Compacted calls may have only their headers', e)
    }
    const label = intention?.replace(/\s+/g, ' ').slice(0, 96) || (j.interactive ? 'Interactive job' : 'Background job')
    return [{ job: rkey, computer: j.computer, label, interactive: j.interactive === true, running: j.status === 'running', at: j.startedAt }]
  }).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50).map(({ at: _at, ...view }) => view)
}

/** The caller has already checked ownership of the agent and the thread. The runner independently checks the binding. */
export async function openRex(h: Host, thread: string, job: unknown) {
  if (typeof job !== 'string' || job.length > 128 || !JOB_ID_RE.test(job)) throw new XrpcHttpError(400, 'InvalidRequest', 'Choose a job from this thread.')
  const match = binding(h, thread, job)
  if (!match) throw new XrpcHttpError(404, 'JobNotFound', 'This job is unavailable. Check the computer and Rex in Computers.')
  const { computer, call } = match.j
  const res = await h.runners.dispatch(computer, { tool: 'rex_open', args: { job }, origin: { agent: h.entry.name, thread, call } })
  const session = (res.details as { session?: unknown } | undefined)?.session
  if (res.isError || typeof session !== 'string' || !/^languid-[a-z0-9-]{4,64}$/i.test(session)) {
    throw new XrpcHttpError(409, 'RexUnavailable', `Could not open the job on ${computer}. Check that Rex is running and the job is still available.`)
  }
  return { computer, session, message: `In Rex on ${computer}, select ${session}.` }
}
