// Thread marks live in the owner's holdout. Only the owner API sees them, never the
// agent's context, a judge, or the ATIF passed to a trainer by the harness.
import type { Actor, SpaceRecord } from './atproto/space.ts'
import type { AtifTrajectory } from './atif.ts'
import { holdoutSpace, openHoldout } from './evals.ts'
import type { Harness } from './harness.ts'
import type { Message } from './records.ts'
import { redactSecrets } from './redact.ts'
import { sameSpaceUri } from './space-uri.ts'
import { getTraceMark, setTraceMark, type TraceMark } from './train-marks.ts'
import { transcriptKey } from './work.ts'
import { invalid, XrpcHttpError } from './xrpc-error.ts'

export type ThreadMarkChange = { good: true; message: string; note?: string } | { good: false; through: string }
export type ThreadMarkStatus = { thread: string; marked: boolean; message?: string; through?: string }

export function latestReply(messages: SpaceRecord<Message>[], thread: string) {
  let last: SpaceRecord<Message> | undefined
  for (const m of messages) {
    const v = m.value
    if (v.thread !== thread || v.role !== 'assistant' || (v.stopReason && v.stopReason !== 'stop') || v.errorMessage) continue
    if (!v.parts.some((p) => p.type === 'text' && p.text.trim())) continue
    if (!last || transcriptKey(m) > transcriptKey(last)) last = m
  }
  return last
}

export async function threadMark(owner: Actor, h: Harness, thread: string, input: Record<string, unknown>): Promise<ThreadMarkStatus> {
  const { good, message, through, note } = input
  if (good !== undefined && typeof good !== 'boolean') throw invalid('good must be true or false')
  if (note !== undefined && (good !== true || typeof note !== 'string' || note.length > 500)) throw invalid('a note needs a good mark and can be up to 500 characters')
  await h.hydrate(thread)
  const last = latestReply(h.messages, thread)
  const status = (key?: string) => ({ thread, marked: !!key, ...(last ? { message: last.rkey } : {}), ...(key ? { through: key } : {}) })
  const stale = () => new XrpcHttpError(409, 'ThreadChanged', 'This thread changed. Open the menu again.')
  if (good === true) {
    if (!last) throw invalid('This thread has no completed reply yet.')
    if (typeof message !== 'string' || !message) throw invalid('message is required')
    if (last.rkey !== message) throw stale()
    const space = await openHoldout(owner, h.entry)
    await setTraceMark(owner, space, thread, { uri: last.uri, cid: last.cid }, note ? redactSecrets(note.trim()) : undefined)
    return status(last.rkey)
  }
  const space = holdoutSpace(h.entry)
  const mark = await getTraceMark(owner, space, thread)
  const key = mark?.through.uri.split('/').pop()
  if (good === undefined) return status(key)
  if (typeof through !== 'string' || !through) throw invalid('through is required')
  if (key && key !== through) throw stale()
  if (mark) await setTraceMark(owner, space, thread, null)
  return status()
}

export async function markExport(owner: Actor, h: Harness, thread: string, trajectory: AtifTrajectory) {
  const mark = await getTraceMark(owner, holdoutSpace(h.entry), thread)
  if (mark) attachMark(trajectory, h.messages, mark)
}

export function attachMark(trajectory: AtifTrajectory, messages: SpaceRecord<Message>[], mark: TraceMark) {
  const { uri, cid } = mark.through
  if (!messages.some((m) => m.value.thread === mark.ref && m.value.role === 'assistant' && m.cid === cid && sameSpaceUri(m.uri, uri))) return
  const step = trajectory.steps.find((s) => s.source === 'agent' && !s.is_copied_context && sameSpaceUri(s.extra?.record, uri))
  if (!step) return
  trajectory.extra ??= {}
  trajectory.extra.trace_mark = { kind: 'good', at: mark.at, through: { uri, cid }, through_step_id: step.step_id, ...(mark.note ? { note: redactSecrets(mark.note) } : {}) }
}
