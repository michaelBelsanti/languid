import { createHash } from 'node:crypto'

// Failed tool calls in one run: what went wrong, said so the model can fix it; a tally that warns
// the model on the second identical failure (same tool, same arguments, same error) and stops the run on the third, so a model that keeps
// making the same bad call doesn't spend the owner's credit until the step limit. Ops hear of each
// failure by tool and kind only (no arguments, no content).

/** The second identical failure in a run gets a warning in its result; the third stops the run. */
export const REPEAT_WARN = 2
export const REPEAT_STOP = 3

/** What kind of failure a call had, for ops. */
export type FailureKind = 'invalid' | 'unknown-tool' | 'blocked' | 'error' | 'truncated' | 'aborted'

/** A failed call, as ops see it. `fields` names the arguments validation rejected (schema names, never values). */
export interface ToolFailure {
  thread: string
  tool: string
  kind: FailureKind
  /** How many times in a row this call failed this way in the run. */
  repeat: number
  fields?: string[]
  /** What broke, as a fixed word (errorCause), for an `error`: never the error's own text. */
  cause?: string
  provider?: string
  model?: string
}

/**
 * A failed call's error as one fixed word for ops, so /admin/logs?kind=tool says why without carrying
 * the error's text (which can quote paths, URLs or output): an HTTP status, or timeout, network,
 * not-found, denied, rate-limited, too-large; undefined when nothing fits.
 */
export function errorCause(error: string): string | undefined {
  const e = errorHead(error).slice(0, 2000)
  // A call waiting on its owner's yes (a routine run asks in the Inbox and goes on) or with no one to ask: not a refusal.
  if (/your owner was (already )?asked/i.test(e)) return 'owner-asked'
  if (/no one was asked|this run can't ask|not available in this session/i.test(e)) return 'no-one-to-ask'
  if (/\b429\b|rate.?limit|too many requests/i.test(e)) return 'rate-limited'
  if (/timed? ?out|timeout|deadline exceeded/i.test(e)) return 'timeout'
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|socket hang up|fetch failed|network error/i.test(e)) return 'network'
  const status = /\b(?:HTTP|status(?: code)?|error)[ :]*\(?([45]\d\d)\b|\(([45]\d\d)\)|^([45]\d\d)\b/i.exec(e)
  if (status) return `http-${status[1] ?? status[2] ?? status[3]}`
  if (/too large|too long|exceeds? (the )?(max|limit)|payload/i.test(e)) return 'too-large'
  if (/not found|no such file|ENOENT|does not exist|unknown (record|thread|agent)/i.test(e)) return 'not-found'
  if (/permission|denied|forbidden|unauthori[sz]ed|EACCES|not allowed/i.test(e)) return 'denied'
  if (/exit(ed)? (with )?code [1-9]|exit status [1-9]/i.test(e)) return 'nonzero-exit'
  return undefined
}

/** A run stopped because one call kept failing the same way. */
export interface ToolLoop {
  thread: string
  tool: string
  count: number
  /** What went wrong, without the arguments the model sent. */
  error: string
  /** The last failing call's arguments (the model's content: shown only to the agent's own owner). */
  args?: unknown
  kind?: FailureKind
  cause?: string
  provider?: string
  model?: string
}

/** A validation error's text without the "Received arguments" pi-ai adds (those are the model's content). */
export const errorHead = (error: string) => error.split(/\n\s*Received arguments:/)[0].trim()

/** The arguments a validation error names: "  - to: missing" gives "to". */
export const invalidFields = (error: string) => [...errorHead(error).matchAll(/^\s*-\s*([\w./[\]-]+):/gm)].map((m) => m[1])

/**
 * A failed call's error, said so the model can fix it: a validation error lists each argument it
 * missed with what that argument is for, and says to call again with it.
 */
export function explainToolError(tool: { name: string; parameters?: any }, error: string, context: { routed?: boolean } = {}): string {
  if (!/^Validation failed/i.test(error)) return error
  const props = tool.parameters?.properties ?? {}
  const missing = [...errorHead(error).matchAll(/^\s*-\s*([\w-]+):\s*missing/gm)].map((m) => m[1])
  const lines = [errorHead(error)]
  for (const name of missing) {
    const d = props[name]?.description
    if (d) lines.push(`\`${name}\` is required here: ${d}`)
  }
  // A thread that no longer talks on Discord or Telegram (its channel moved to another thread):
  // there's nowhere to post without `to`, and plain text is what the owner sees.
  if (tool.name === 'send_message' && missing.includes('to') && !context.routed) {
    lines.push('This conversation is not connected to a Discord or Telegram chat right now, so there is nowhere to send without `to`. Your plain text reply is shown here. To post on Discord or Telegram, give `to` (discord_channels lists the places).')
  }
  lines.push(missing.length ? 'Call it again with every required argument, or answer in plain text.' : 'Fix the arguments and call it again, or answer in plain text.')
  return lines.join('\n')
}

/** The note added to a result that failed the same way twice in a run. */
export const repeatWarning = (tool: string, n: number) =>
  `\n\n${tool} has now failed ${n} times in a row with this same error. Change the arguments or stop calling it: one more identical failure stops this turn.`

/** What the owner sees on a run stopped by a repeating failure. */
export const loopStopText = (tool: string, count: number, error: string) => {
  const first = errorHead(error).replace(/\s+/g, ' ').slice(0, 200)
  return `Stopped this turn: ${tool} failed ${count} times in a row with the same error, so the agent was not asked again. Last error: ${first}`
}

/** Text with URLs, emails, host names and paths taken out, for a note about someone else's agent. */
export function scrubText(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`)\]]+/gi, '<url>')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
    .replace(/(^|[\s(='"])(?:~|\.{1,2})?\/[\w.@%+-]+(?:\/[\w.@%+-]*)+/g, '$1<path>')
    .replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi, (m) => (/^ai\.languid\./i.test(m) ? m : '<host>'))
}

/** An argument's shape without its value: "url: text, 48 characters". */
function argShape(name: string, v: unknown): string {
  if (typeof v === 'string') return `${name}: text, ${v.length} character${v.length === 1 ? '' : 's'}`
  if (Array.isArray(v)) return `${name}: list of ${v.length}`
  if (v && typeof v === 'object') return `${name}: object`
  return `${name}: ${v === null ? 'null' : typeof v}`
}

/** Arguments as JSON with long strings cut, for the agent's own owner. */
function argsJson(args: unknown): string {
  const cut = (v: unknown): unknown => (typeof v === 'string' ? (v.length > 300 ? `${v.slice(0, 300)}…` : v) : Array.isArray(v) ? v.slice(0, 20).map(cut) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).slice(0, 30).map(([k, x]) => [k, cut(x)])) : v)
  const s = JSON.stringify(cut(args), null, 2) ?? ''
  return s.length > 1500 ? `${s.slice(0, 1500)}…` : s
}

export interface ToolLoopNoteInput extends Omit<ToolLoop, 'provider' | 'model'> {
  agent: string
  /** The agent owner's handle (or DID). */
  owner: string
  /** The agent belongs to the person reading the note: its error, arguments and thread are theirs to see. */
  own: boolean
  model: string
  /** The service's origin, for links. */
  origin: string
  /** The agent's base path (/agents/<handle>). */
  agentPath: string
}

/** The ops note about a run stopped on a repeating tool failure, in Markdown. */
export function toolLoopNote(v: ToolLoopNoteInput): { title: string; body: string } {
  const error = errorHead(v.error).replace(/\s+/g, ' ').trim()
  const shownError = (v.own ? error : scrubText(error)).slice(0, 600)
  const args = v.args && typeof v.args === 'object' && !Array.isArray(v.args) ? (v.args as Record<string, unknown>) : undefined
  const code = (s: string) => `\`${s.replace(/`/g, "'")}\``
  const lines = [
    `**${v.agent}** (owner ${v.owner}): ${code(v.tool)} failed ${v.count} times in a row the same way on ${v.model}, so the run was stopped.`,
    '',
    `- Kind: ${v.kind ?? 'error'}${v.cause ? `, ${v.cause}` : ''}`,
    `- Error${v.own ? '' : ' (URLs, hosts and paths removed)'}:`,
    '',
    '```',
    shownError.replace(/```/g, "'''"),
    '```',
    '',
  ]
  if (args && Object.keys(args).length) {
    if (v.own) lines.push('- Arguments:', '', '```json', argsJson(args).replace(/```/g, "'''"), '```', '')
    else lines.push(`- Arguments (values withheld): ${Object.entries(args).slice(0, 20).map(([k, x]) => argShape(k, x)).join('; ')}`)
  }
  const logs = `${v.origin}/admin/logs?kind=tool&subject=${encodeURIComponent(v.agent)}`
  lines.push(v.own ? `- [Open the thread](${v.origin}${v.agentPath}?thread=${encodeURIComponent(v.thread)})` : `- Thread ${code(v.thread)}: in its owner's private space.`)
  lines.push(`- [${v.agent}'s failed tool calls](${logs})`)
  return { title: `${v.agent}: ${v.tool} failed ${v.count} times, run stopped`, body: lines.join('\n') }
}

/**
 * The fingerprint of a call's arguments: a sha256 of their canonical JSON (keys sorted at every
 * level), so the same arguments in another key order match and no value is kept. call_intention is
 * left out: it is only what the owner is shown, not what the tool runs.
 */
export function argsKey(args: unknown): string {
  const canon = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v
  const a = args && typeof args === 'object' && !Array.isArray(args) ? Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'call_intention')) : args
  return createHash('sha256').update(JSON.stringify(canon(a ?? null)) ?? 'null').digest('base64url')
}

/**
 * One run's failed calls. A streak is one tool called with exactly the same arguments failing with
 * the same error, call after call: a call to that tool with other arguments, another error, or a
 * success ends it. Other tools' calls in between don't (parallel calls interleave).
 */
export class FailureTally {
  private counts = new Map<string, number>()
  /** Notes a call's outcome; returns how many times in a row this call has failed this way (0 for a success). */
  note(tool: string, isError: boolean, error = '', args?: unknown): number {
    const prefix = `${tool}\n`
    if (!isError) {
      for (const k of [...this.counts.keys()]) if (k.startsWith(prefix)) this.counts.delete(k)
      return 0
    }
    const key = `${prefix}${argsKey(args)}\n${errorHead(error).slice(0, 500)}`
    const n = (this.counts.get(key) ?? 0) + 1
    for (const k of [...this.counts.keys()]) if (k.startsWith(prefix)) this.counts.delete(k)
    this.counts.set(key, n)
    return n
  }
}

/** Thrown inside a turn's loop to end the run: one call failed REPEAT_STOP times the same way. */
export class ToolLoopError extends Error {
  readonly loop: Omit<ToolLoop, 'thread' | 'provider' | 'model'>
  constructor(loop: Omit<ToolLoop, 'thread' | 'provider' | 'model'>) {
    super(loopStopText(loop.tool, loop.count, loop.error))
    this.name = 'ToolLoopError'
    this.loop = loop
  }
}
