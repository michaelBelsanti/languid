// Tool results for replays: when a model is run on a recorded moment (training episodes, eval cases with
// stubbed tools), its tool calls never run. A call that matches one the agent really made gets that
// call's recorded result; any other gets a stub: a plausible success built from the call and the tool's
// input schema. Nothing is sent, written or fetched. No dependencies beyond the send registry.

import { createHash } from 'node:crypto'
import { sendsOf } from './outbound-sends.ts'

export interface StubCall {
  id: string
  name: string
  args: Record<string, unknown>
}

/** A call the agent really made, with what it got back. */
export interface RecordedCall {
  name: string
  args: Record<string, unknown>
  text: string
  isError?: boolean
}

/** A tool's definition, as a model sees it. */
export interface StubTool {
  name: string
  parameters?: unknown
}

export interface StubResult {
  text: string
  isError?: boolean
  /** recorded: the agent's real result for the same call; stub: made up here. */
  from: 'recorded' | 'stub'
}

/** JSON with object keys sorted, so two argument objects compare by content. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v) ?? 'null'
}

/** The recorded result of the same call (same tool, same arguments), if the agent made it. */
export function recordedResult(call: StubCall, recorded: RecordedCall[] = []): StubResult | undefined {
  const key = canonical(call.args)
  const r = recorded.find((x) => x.name === call.name && canonical(x.args) === key)
  return r ? { text: r.text, ...(r.isError ? { isError: true } : {}), from: 'recorded' } : undefined
}

const short = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 13)

/**
 * A made-up success for a call. Sends answer with a URI for what they "posted"; other calls answer
 * `ok`, echoing back the identifiers the schema says the call names (uri, id, space, channel…), so a
 * model that checks its own result sees the thing it asked about.
 */
export function stubFor(call: StubCall, tool?: StubTool): StubResult {
  const out: Record<string, unknown> = { ok: true }
  if (sendsOf(call.name, call.args) > 0) out.uri = `at://did:plc:replay/${call.name}/${short(call.id || canonical(call.args))}`
  const props = (tool?.parameters as { properties?: Record<string, unknown> } | undefined)?.properties ?? {}
  for (const k of Object.keys(props)) {
    if (!/^(uri|id|space|channel|thread|group|to|label|name|rkey|collection)$/i.test(k)) continue
    const v = call.args[k]
    if (typeof v === 'string' && v.length <= 300) out[k] = v
  }
  return { text: JSON.stringify(out), from: 'stub' }
}

/** A replayed call's result: the recorded one when there is one, else a stub. */
export function stubResult(call: StubCall, opts: { recorded?: RecordedCall[]; tools?: StubTool[] } = {}): StubResult {
  return recordedResult(call, opts.recorded) ?? stubFor(call, opts.tools?.find((t) => t.name === call.name))
}
