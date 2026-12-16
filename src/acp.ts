// `languid acp <handle>`: one of the owner's agents as an Agent Client Protocol agent over stdio, for any
// ACP client: editors, terminal apps, phone and chat bridges, orchestrators and other agents, with or
// without a UI or a folder of their own. It runs no model here: each prompt is an
// ai.languid.agent.run on the service, followed with getRun, so ACP threads are ordinary threads in the
// web chat, Inbox and history. Tools run where they always run (the agent's computer, its sandbox);
// the client's fs/* and terminal/* are not used. stdout is the protocol: log to stderr only.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import {
  agent as acpAgent,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type AgentContext,
  type AnyMessage,
  type AuthMethod,
  type ContentBlock,
  type PermissionOption,
  type SessionConfigOption,
  type SessionModeState,
  type SessionUpdate,
  type StopReason,
  type Stream,
  type ToolCallContent,
  type ToolCallLocation,
  type ToolKind,
} from '@agentclientprotocol/sdk'
import type { AgentInfo, ApprovalMode, LanguidClient, RunEvent, RunStatus } from './client.ts'
import { callIntention, callSummary } from './web.ts'
import { getEnv } from './config.ts'

/** What `languid acp` asks of the service: the LanguidClient methods it uses (a fake in tests). */
export type AcpClient = Pick<
  LanguidClient,
  'describe' | 'listModels' | 'modelPicker' | 'setModel' | 'setReasoning' | 'setApproval' | 'run' | 'getRun' | 'stopRun' | 'listApprovals' | 'answerApproval' | 'compact' | 'getContext' | 'listThreads'
>

/** The agent a session speaks for, and this machine's computer name when the agent has it. */
export interface AcpTarget {
  client: AcpClient
  /** The agent's name, when the owner picks among their agents (AcpOptions.agents). */
  agent?: string
  /** This machine, when it has joined as one of the agent's computers: tools then run here, in the session's folder. */
  computer?: string
}

/** Thrown by AcpOptions.connect when this computer isn't signed in: the client offers `languid login`. */
export class SignInNeeded extends Error {}

/** One of the owner's agents, for the Agent picker. */
export interface AcpAgentChoice {
  name: string
  handle: string
}

export interface AcpOptions {
  /**
   * Signs in and finds an agent: the named one, or with no name the one sessions start with. Called again after
   * `authenticate` (a `languid login` may have changed the sign-in).
   */
  connect: (agent?: string) => Promise<AcpTarget>
  /** The owner's agents. Given, each session has an Agent picker; without it, every session is connect()'s agent. */
  agents?: () => Promise<AcpAgentChoice[]>
  log?: (line: string) => void
  /** How often a prompt reads its run's new events. */
  pollMs?: number
  version?: string
  /** Reads a file on this machine before a write changes it, for the diff. */
  readFile?: (file: string) => string | undefined
}

interface AcpSession {
  id: string
  cwd: string
  /** The agent the session speaks for. */
  target: AcpTarget
  /** The Languid thread, made by the first prompt (a new session that is never used leaves none behind). */
  thread?: string
  mode: ApprovalMode
  /** The run the current prompt follows. */
  run?: string
  cancelled: boolean
  /** Open permission dialogs, by tool call id: aborting one withdraws it. */
  asking: Map<string, AbortController>
}

const MODES: { id: ApprovalMode; name: string; description: string }[] = [
  { id: 'ask', name: 'Ask first', description: 'Commands and file changes wait for your OK.' },
  { id: 'auto', name: 'Auto', description: 'A quick check runs the steps you asked for. Deleting, pushing, sending and spending still ask.' },
  { id: 'allow', name: 'Allow all', description: 'Commands and file changes run without asking.' },
]

/** Names for the reasoning levels the service lists (pi's thinking levels); an unknown one shows as itself. */
const LEVEL_NAMES: Record<string, string> = { off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-high', max: 'Max' }

const COMMANDS = [{ name: 'compact', description: 'Summarize the older messages in this conversation to free up context', input: { hint: 'what to keep (optional)' } }]

/** Longest tool output sent to the client in one update. */
const MAX_OUTPUT = 20_000

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true })
  })

const parse = (args: string): Record<string, unknown> | undefined => {
  try {
    const v: unknown = JSON.parse(args)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * The folder a session works in on this machine: the client's cwd when it is an absolute path to a folder
 * here, else the folder `languid acp` started in. Headless clients often send "" or a path from elsewhere.
 */
export function workdir(cwd: unknown, fallback = process.cwd()): string {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return fallback
  try {
    return fs.statSync(cwd).isDirectory() ? cwd : fallback
  } catch {
    return fallback
  }
}

/** The ACP kind of a Languid tool, so the client picks its icon. */
export function toolKind(tool: string): ToolKind {
  if (tool === 'read' || tool === 'ls') return 'read'
  if (tool === 'find' || tool === 'grep' || tool === 'web_search') return 'search'
  if (tool === 'edit' || tool === 'write') return 'edit'
  if (tool === 'bash') return 'execute'
  if (tool === 'web_fetch') return 'fetch'
  return 'other'
}

/** An edit call's replacements, read as leniently as pi's edit tool reads them. */
function replacements(a: Record<string, unknown>): { oldText: string; newText: string }[] {
  let e: unknown = a.edits
  if (typeof e === 'string') e = parse(`{"e":${e}}`)?.e
  const list = (Array.isArray(e) ? e : e && typeof e === 'object' ? [e] : []).filter(
    (x): x is { oldText: string; newText: string } => !!x && typeof x.oldText === 'string' && typeof x.newText === 'string',
  )
  if (typeof a.oldText === 'string' && typeof a.newText === 'string') list.push({ oldText: a.oldText, newText: a.newText })
  return list
}

/** A prompt's text and images, for ai.languid.agent.run. Files the client attached become text in the message. */
export function promptInput(blocks: ContentBlock[]): { text: string; images: { data: string; mimeType: string }[] } {
  const parts: string[] = []
  const images: { data: string; mimeType: string }[] = []
  for (const b of blocks) {
    if (b.type === 'text') parts.push(b.text)
    else if (b.type === 'image') images.push({ data: b.data, mimeType: b.mimeType })
    else if (b.type === 'resource_link') parts.push(`[${b.title ?? b.name}](${b.uri})`)
    else if (b.type === 'resource') {
      const r = b.resource
      if ('text' in r) parts.push(`<file uri="${r.uri}">\n${r.text}\n</file>`)
      else if (r.mimeType?.startsWith('image/')) images.push({ data: r.blob, mimeType: r.mimeType })
      else parts.push(`[attached ${r.uri}, not text]`)
    }
  }
  return { text: parts.join('\n\n').trim(), images }
}

/** Serve ACP on a stream (stdio for `languid acp`, an in-process pair in tests). Resolves when the client goes. */
export function serveAcp(stream: Stream, opts: AcpOptions): Promise<void> {
  const log = opts.log ?? (() => undefined)
  const pollMs = opts.pollMs ?? 250
  const readFile = opts.readFile ?? ((f: string) => {
    try {
      return fs.readFileSync(f, 'utf8')
    } catch {
      return undefined
    }
  })
  const sessions = new Map<string, AcpSession>()
  /** Signed-in agents, by name ('' for the one sessions start with). */
  let targets = new Map<string, Promise<AcpTarget>>()
  let terminalAuth = false

  const connect = async (agent = '') => {
    let t = targets.get(agent)
    if (!t) {
      t = opts.connect(agent || undefined)
      targets.set(agent, t)
      // A failed sign-in is tried again next time.
      t.catch(() => targets.get(agent) === t && targets.delete(agent))
    }
    try {
      return await t
    } catch (e) {
      if (e instanceof SignInNeeded) throw RequestError.authRequired(undefined, e.message)
      // The client shows the message itself (an unknown LANGUID_AGENT, no agents yet), not "Internal error".
      if (e instanceof RequestError) throw e
      throw new RequestError(-32603, errorText(e))
    }
  }
  const session = (id: string) => {
    const s = sessions.get(id)
    if (!s) throw RequestError.sessionNotFound(id)
    return s
  }
  const update = (client: AgentContext, sessionId: string, u: SessionUpdate) => client.notify('session/update', { sessionId, update: u })

  const modeState = (mode: ApprovalMode): SessionModeState => ({ currentModeId: mode, availableModes: MODES })

  /**
   * The Agent picker (with AcpOptions.agents), the model picker when the service lists models, and the reasoning
   * picker when the agent's model has levels (the service's model picker says which, and the saved level).
   */
  const configOptions = async (t: AcpTarget, info: AgentInfo): Promise<SessionConfigOption[]> => {
    const [agents, models, picker] = await Promise.all([
      opts.agents?.().catch((e) => {
        log(`acp: couldn't list agents: ${errorText(e)}`)
        return []
      }) ?? [],
      t.client.listModels().catch((e) => {
        log(`acp: couldn't list models: ${errorText(e)}`)
        return []
      }),
      Promise.resolve()
        .then(() => t.client.modelPicker())
        .catch((e) => {
          log(`acp: couldn't read the model's reasoning levels: ${errorText(e)}`)
          return undefined
        }),
    ])
    const out: SessionConfigOption[] = []
    if (agents.length && t.agent) {
      const options = agents.map((a) => ({ value: a.name, name: a.handle }))
      if (!options.some((o) => o.value === t.agent)) options.unshift({ value: t.agent, name: info.handle || t.agent })
      out.push({ id: 'agent', name: 'Agent', description: 'Changing it starts a new conversation', type: 'select', currentValue: t.agent, options })
    }
    if (models.length) {
      const current = `${info.model.provider}/${info.model.id}`
      const options = models.map((m) => ({ value: `${m.provider}/${m.id}`, name: m.name || m.id, description: m.provider }))
      if (!options.some((o) => o.value === current)) options.unshift({ value: current, name: info.model.id, description: info.model.provider })
      out.push({ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: current, options })
    }
    const levels = picker?.current.levels ?? []
    if (levels.length) {
      const options = levels.map((l) => ({ value: l, name: LEVEL_NAMES[l] ?? l }))
      const current = picker!.current.reasoning
      if (current && !levels.includes(current)) options.unshift({ value: current, name: LEVEL_NAMES[current] ?? current })
      out.push({ id: 'reasoning', name: 'Reasoning', description: 'How hard the model thinks', category: 'thought_level', type: 'select', currentValue: current || levels[0]!, options })
    }
    return out
  }

  /** Open a session (new or loaded), with the agent's saved permissions mode and its model. */
  const open = async (id: string, cwd: unknown, thread?: string) => {
    const t = await connect()
    const info = await t.client.describe()
    const s: AcpSession = { id, target: t, cwd: workdir(cwd), thread, mode: info.approval ?? 'ask', cancelled: false, asking: new Map() }
    sessions.set(id, s)
    return { s, t, modes: modeState(s.mode), configOptions: await configOptions(t, info) }
  }

  /** Updates sent after a response (the command list): the connection stays open for them. */
  let notesDue = 0
  const announceCommands = (client: AgentContext, sessionId: string) => {
    notesDue++
    // After the response, so the client knows the session first.
    setTimeout(() => {
      void update(client, sessionId, { sessionUpdate: 'available_commands_update', availableCommands: COMMANDS })
        .catch((e) => log(`acp: couldn't send commands: ${errorText(e)}`))
        .finally(() => notesDue--)
    }, 0)
  }

  /** Where a call's path points, when it is a file on this machine. */
  const locate = (s: AcpSession, t: AcpTarget, computer: string | undefined, args: Record<string, unknown> | undefined): string | undefined => {
    const p = args?.path
    if (typeof p !== 'string' || !p) return undefined
    const local = !!t.computer && (computer ?? t.computer) === t.computer
    if (!local) return undefined
    return path.resolve(s.cwd, p.replace(/^~(?=$|\/)/, getEnv('HOME') ?? '~'))
  }

  /** A tool call as ACP shows it: its intention (or the tool and its target), kind, input and file. */
  const describeCall = (s: AcpSession, t: AcpTarget, e: { id: string; tool: string; arguments: string; computer?: string }) => {
    const args = parse(e.arguments)
    const intention = callIntention(e.arguments)
    const file = locate(s, t, e.computer, args)
    const locations: ToolCallLocation[] = file ? [{ path: file }] : []
    return {
      toolCallId: e.id,
      title: intention ?? `${e.tool} ${callSummary(e.tool, e.arguments)}`.trim(),
      kind: toolKind(e.tool),
      rawInput: args ?? e.arguments,
      locations,
      file,
    }
  }

  /** Follow one run until it ends, sending its text, tool calls and approvals to the client. */
  const follow = async (client: AgentContext, s: AcpSession, t: AcpTarget, run: string, since: number, signal: AbortSignal): Promise<StopReason> => {
    /** What of the current answer the client has: the run's `partial` grows, and its `text` event ends it. */
    let streamed = ''
    const announced = new Set<string>()
    /** Each write's file before it, for the diff. */
    const before = new Map<string, string | undefined>()
    const calls = new Map<string, { tool: string; arguments: string; file?: string }>()
    const answering: Promise<void>[] = []
    const say = (text: string) => (text ? update(client, s.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }) : Promise.resolve())

    const announce = async (e: { id: string; tool: string; arguments: string; computer?: string }) => {
      if (announced.has(e.id)) return
      announced.add(e.id)
      const d = describeCall(s, t, e)
      calls.set(e.id, { tool: e.tool, arguments: e.arguments, file: d.file })
      if (e.tool === 'write' && d.file) before.set(e.id, readFile(d.file))
      await update(client, s.id, { sessionUpdate: 'tool_call', toolCallId: d.toolCallId, title: d.title, kind: d.kind, status: 'in_progress', rawInput: d.rawInput, locations: d.locations })
    }

    /** What a finished edit or write changed, as diffs; nothing for other tools. */
    const diffs = (id: string): ToolCallContent[] => {
      const call = calls.get(id)
      if (!call) return []
      const args = parse(call.arguments)
      const file = call.file ?? (typeof args?.path === 'string' ? args.path : undefined)
      if (!args || !file) return []
      if (call.tool === 'edit') return replacements(args).map((r) => ({ type: 'diff', path: file, oldText: r.oldText, newText: r.newText }))
      if (call.tool === 'write' && typeof args.content === 'string') {
        const old = before.get(id)
        return [{ type: 'diff', path: file, oldText: old === args.content ? undefined : old, newText: args.content }]
      }
      return []
    }

    const ask = async (e: Extract<RunEvent, { type: 'approval' }>) => {
      const ac = new AbortController()
      s.asking.set(e.id, ac)
      try {
        let request = e.request
        let always = !!e.always
        if (!request) {
          const found = (await t.client.listApprovals(s.thread)).find((r) => r.run === run && r.tool === e.tool && r.arguments === e.arguments)
          request = found?.uri
          always ||= !!found?.always
        }
        if (!request) return log(`acp: no approval request found for ${e.tool} (${e.id}); answer it in the Inbox`)
        const d = describeCall(s, t, e)
        const options: PermissionOption[] = [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          ...(always ? [{ optionId: 'always', name: 'Always allow', kind: 'allow_always' as const }] : []),
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
        ]
        const content = diffs(e.id)
        let choice: string
        try {
          const res = await client.request(
            'session/request_permission',
            { sessionId: s.id, toolCall: { toolCallId: e.id, title: d.title, kind: d.kind, status: 'pending', rawInput: d.rawInput, locations: d.locations, ...(content.length ? { content } : {}) }, options },
            { cancellationSignal: ac.signal, stopWaitingOnCancel: true },
          )
          choice = res.outcome.outcome === 'selected' ? res.outcome.optionId : 'cancelled'
        } catch (err) {
          // Withdrawn: answered in the Inbox, web or Telegram first, or the prompt was cancelled.
          if (ac.signal.aborted) return
          // A client that can't ask (no permission handler): the request waits in the owner's Inbox.
          return log(`acp: the client couldn't ask about ${e.tool} (${errorText(err)}); it waits in the Inbox`)
        }
        if (ac.signal.aborted || s.cancelled) return
        // Dismissed without a choice (a client with nobody to ask): nothing runs, and the request waits in the Inbox.
        if (choice !== 'allow' && choice !== 'always' && choice !== 'deny') return log(`acp: ${e.tool} (${e.id}) not answered in the client; it waits in the Inbox`)
        const approved = choice === 'allow' || choice === 'always'
        await t.client.answerApproval(request, approved, { always: choice === 'always', via: 'acp' }).catch((err) => {
          // NotWaiting: someone answered first, or it expired. The run's decision event says which.
          log(`acp: answering ${e.tool} (${e.id}): ${errorText(err)}`)
        })
      } finally {
        s.asking.delete(e.id)
      }
    }

    const handle = async (e: RunEvent) => {
      if (e.type === 'text') {
        // The saved answer: send what the stream hasn't.
        const done = streamed.trim()
        if (!done) await say(e.text)
        else if (e.text.startsWith(done)) await say(e.text.slice(done.length))
        streamed = ''
      } else if (e.type === 'tool_call') await announce(e)
      else if (e.type === 'approval') {
        await announce(e)
        answering.push(ask(e).catch((err) => log(`acp: approval for ${e.tool}: ${errorText(err)}`)))
      } else if (e.type === 'decision') s.asking.get(e.id)?.abort()
      else if (e.type === 'tool_result') {
        const output = e.output.length > MAX_OUTPUT ? `${e.output.slice(0, MAX_OUTPUT)}\n… (${e.output.length - MAX_OUTPUT} more characters)` : e.output
        const content: ToolCallContent[] = [...(e.isError ? [] : diffs(e.id)), ...(output ? [{ type: 'content' as const, content: { type: 'text' as const, text: output } }] : [])]
        await update(client, s.id, { sessionUpdate: 'tool_call_update', toolCallId: e.id, status: e.isError ? 'failed' : 'completed', content, rawOutput: e.output })
      }
    }

    let st: RunStatus
    for (;;) {
      st = await t.client.getRun(run, since)
      for (const e of st.events) await handle(e)
      since = st.next
      if (st.status !== 'running') break
      const partial = st.partial ?? ''
      if (partial.startsWith(streamed) && partial.length > streamed.length) {
        await say(partial.slice(streamed.length))
        streamed = partial
      }
      if (signal.aborted) {
        // The client went away: the run goes on, and its thread shows the rest.
        for (const ac of s.asking.values()) ac.abort()
        return 'cancelled'
      }
      await sleep(pollMs, signal)
    }
    for (const ac of s.asking.values()) ac.abort()
    await Promise.all(answering)
    if (s.cancelled || st.stopped) return 'cancelled'
    if (st.status === 'error') throw new RequestError(-32603, st.error ?? 'the run failed')
    return 'end_turn'
  }

  /** /compact [what to keep]: summarize the thread's older messages now. */
  const compact = async (client: AgentContext, s: AcpSession, t: AcpTarget, instructions: string): Promise<StopReason> => {
    const say = (text: string) => update(client, s.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
    if (!s.thread) {
      await say('Nothing to compact yet.')
      return 'end_turn'
    }
    const r = await t.client.compact(s.thread, { force: true, ...(instructions ? { instructions } : {}) })
    await say(r.compacted ? `Compacted${r.tokensBefore && r.tokensAfter ? `: about ${r.tokensBefore.toLocaleString('en-US')} tokens down to ${r.tokensAfter.toLocaleString('en-US')}` : ''}.` : `Not compacted${r.reason ? `: ${r.reason}` : ''}.`)
    return 'end_turn'
  }

  /** Replay a thread as session updates: its messages, and each tool call with its result. */
  const replay = async (client: AgentContext, s: AcpSession, t: AcpTarget) => {
    const messages = await t.client.getContext(s.thread!)
    const calls = new Map<string, { tool: string; arguments: string }>()
    for (const m of messages) {
      if (m.role === 'user') {
        const blocks = typeof m.content === 'string' ? [{ type: 'text' as const, text: m.content }] : m.content
        for (const b of blocks) {
          if (b.type === 'text' && b.text) await update(client, s.id, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: b.text } })
          else if (b.type === 'image') await update(client, s.id, { sessionUpdate: 'user_message_chunk', content: { type: 'image', data: b.data, mimeType: b.mimeType } })
        }
      } else if (m.role === 'assistant') {
        for (const b of m.content) {
          if (b.type === 'text' && b.text) await update(client, s.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: b.text } })
          else if (b.type === 'thinking' && b.thinking) await update(client, s.id, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: b.thinking } })
          else if (b.type === 'toolCall') {
            const args = JSON.stringify(b.arguments ?? {})
            calls.set(b.id, { tool: b.name, arguments: args })
            const d = describeCall(s, t, { id: b.id, tool: b.name, arguments: args })
            await update(client, s.id, { sessionUpdate: 'tool_call', toolCallId: d.toolCallId, title: d.title, kind: d.kind, status: 'in_progress', rawInput: d.rawInput, locations: d.locations })
          }
        }
      } else if (m.role === 'toolResult') {
        const text = m.content.map((c) => (c.type === 'text' ? c.text : '')).join('')
        const shown = text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n…` : text
        await update(client, s.id, {
          sessionUpdate: 'tool_call_update',
          toolCallId: m.toolCallId,
          status: m.isError ? 'failed' : 'completed',
          ...(shown ? { content: [{ type: 'content', content: { type: 'text', text: shown } }] } : {}),
        })
      }
    }
  }

  const app = acpAgent({ name: 'languid' })
    .onRequest('initialize', ({ params }) => {
      terminalAuth = params.clientCapabilities?.auth?.terminal === true
      const login: AuthMethod = terminalAuth
        ? { type: 'terminal', id: 'languid-login', name: 'Sign in to Languid', description: 'Runs languid login, which opens your browser', args: ['login'] }
        : { id: 'languid-login', name: 'Sign in to Languid', description: 'Run languid login in a terminal, then try again' }
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, embeddedContext: true },
          sessionCapabilities: { list: {} },
        },
        authMethods: [login],
        agentInfo: { name: 'languid', title: 'Languid', version: opts.version ?? '0' },
      }
    })
    .onRequest('authenticate', async () => {
      // `languid login` ran (Terminal Auth) or the person ran it: sign in again from what it saved.
      targets = new Map()
      await connect()
      return {}
    })
    .onRequest('session/new', async ({ params, client }) => {
      const id = crypto.randomUUID()
      const { modes, configOptions } = await open(id, params.cwd)
      announceCommands(client, id)
      return { sessionId: id, modes, configOptions }
    })
    .onRequest('session/load', async ({ params, client }) => {
      const { s, t, modes, configOptions } = await open(params.sessionId, params.cwd, params.sessionId)
      try {
        await replay(client, s, t)
      } catch (e) {
        sessions.delete(s.id)
        throw e
      }
      announceCommands(client, s.id)
      return { modes, configOptions }
    })
    .onRequest('session/list', async ({ params }) => {
      const t = await connect()
      const threads = await t.client.listThreads()
      return { sessions: threads.map((th) => ({ sessionId: th.rkey, cwd: workdir(params.cwd), title: th.name, updatedAt: th.updatedAt })) }
    })
    .onRequest('session/set_mode', async ({ params, client }) => {
      const s = session(params.sessionId)
      const mode = MODES.find((m) => m.id === params.modeId)?.id
      if (!mode) throw RequestError.invalidParams(undefined, `unknown mode ${params.modeId}; one of ${MODES.map((m) => m.id).join(', ')}`)
      await s.target.client.setApproval(mode)
      s.mode = mode
      await update(client, s.id, { sessionUpdate: 'current_mode_update', currentModeId: mode })
      return {}
    })
    .onRequest('session/set_config_option', async ({ params, client }) => {
      const s = session(params.sessionId)
      if (typeof params.value !== 'string') throw RequestError.invalidParams(undefined, `unknown option ${params.configId}`)
      if (params.configId === 'agent' && opts.agents) {
        if (s.run) throw RequestError.invalidParams(undefined, 'wait for the reply, or cancel it, before changing the agent')
        const agents = await opts.agents()
        if (!agents.some((a) => a.name === params.value)) throw RequestError.invalidParams(undefined, `you have no agent ${params.value}; yours: ${agents.map((a) => a.handle).join(', ')}`)
        const t = await connect(params.value)
        const info = await t.client.describe()
        // Another agent's conversation: the next prompt starts a new thread with it.
        if (t.agent !== s.target.agent) s.thread = undefined
        s.target = t
        s.mode = info.approval ?? 'ask'
        await update(client, s.id, { sessionUpdate: 'current_mode_update', currentModeId: s.mode })
        return { configOptions: await configOptions(t, info) }
      }
      if (params.configId === 'reasoning') {
        const t = s.target
        await t.client.setReasoning(params.value)
        return { configOptions: await configOptions(t, await t.client.describe()) }
      }
      if (params.configId !== 'model') throw RequestError.invalidParams(undefined, `unknown option ${params.configId}`)
      const slash = params.value.indexOf('/')
      if (slash < 1) throw RequestError.invalidParams(undefined, `model must be provider/id, not ${params.value}`)
      const t = s.target
      await t.client.setModel(params.value.slice(0, slash), params.value.slice(slash + 1))
      return { configOptions: await configOptions(t, await t.client.describe()) }
    })
    .onRequest('session/prompt', async ({ params, client, signal }) => {
      const s = session(params.sessionId)
      const t = s.target
      s.cancelled = false
      const { text, images } = promptInput(params.prompt)
      const slash = /^\/compact(?:\s+([\s\S]*))?$/.exec(text)
      if (slash) return { stopReason: await compact(client, s, t, slash[1]?.trim() ?? '') }
      if (!text && !images.length) return { stopReason: 'end_turn' }
      const started = await t.client.run(text || 'See the attached image.', {
        thread: s.thread,
        computer: t.computer,
        // Relative paths resolve in the session's folder when the tools run on this machine.
        cwd: t.computer ? s.cwd : undefined,
        approval: s.mode,
        clientMessageId: crypto.randomUUID(),
        ...(images.length ? { images } : {}),
      })
      s.thread ??= started.thread
      if (!started.run) return { stopReason: 'end_turn' }
      s.run = started.run
      try {
        return { stopReason: await follow(client, s, t, started.run, started.since ?? 0, signal) }
      } catch (e) {
        if (s.cancelled) return { stopReason: 'cancelled' }
        throw e
      } finally {
        s.run = undefined
      }
    })
    .onNotification('session/cancel', async ({ params }) => {
      const s = sessions.get(params.sessionId)
      if (!s) return
      s.cancelled = true
      for (const ac of s.asking.values()) ac.abort()
      const run = s.run
      if (!run) return
      await s.target.client.stopRun(run).catch((e) => log(`acp: couldn't stop run ${run}: ${errorText(e)}`))
    })

  // A script that writes its messages and closes stdin (printf … | languid acp) still gets every answer:
  // the end of the input waits until each request it sent has its response, a prompt's whole run included.
  let unanswered = 0
  const isRequest = (m: AnyMessage) => 'method' in m && 'id' in m && m.id !== undefined && m.id !== null
  const isResponse = (m: AnyMessage) => !('method' in m) && 'id' in m
  const out = new TransformStream<AnyMessage, AnyMessage>({
    transform(m, c) {
      if (isResponse(m)) unanswered--
      c.enqueue(m)
    },
  })
  void out.readable.pipeTo(stream.writable).catch((e) => log(`acp: output closed: ${errorText(e)}`))
  const input = stream.readable.pipeThrough(
    new TransformStream<AnyMessage, AnyMessage>({
      transform(m, c) {
        if (isRequest(m)) unanswered++
        c.enqueue(m)
      },
      async flush() {
        do await sleep(20)
        while (unanswered > 0 || notesDue > 0)
      },
    }),
  )
  const conn = app.connect({ readable: input, writable: out.writable })
  return conn.closed
}

/** `languid acp`: serve on this process's stdin and stdout. */
export function serveAcpStdio(opts: AcpOptions): Promise<void> {
  const output = Writable.toWeb(process.stdout) as WritableStream<Uint8Array>
  const input = Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>
  return serveAcp(ndJsonStream(output, input), opts)
}
