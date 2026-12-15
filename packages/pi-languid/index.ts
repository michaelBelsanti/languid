// pi-languid: attach pi to a languid agent.
//
//   languid serve                                  # the service, once
//   pi -e ./packages/pi-languid --languid scout     # or: bun run pi scout
//
// pi-languid is a thin client of the languid service. It holds no agent
// credentials and never touches the PDS. The service owns the agent's records
// and does the work:
//   - context_with_system: the request's transcript comes from the service,
//     compiled from the agent's records (system prompt, blocks, tools, thread).
//     pi's own session file is only a local cache.
//   - message_end: each user turn, assistant turn and tool result is sent to
//     the service, which records it and decides where tool calls run.
//   - model: pi calls the model through the service (provider "languid"), which
//     uses the model in the agent's config record and its own credentials. pi
//     needs no model keys; /model picks among the service's models and saves the
//     choice to the record.
//   - tools: block tools plus pi's own built-ins (read, bash, edit, write, grep,
//     find, ls) with one extra argument, `computer`. The service records each call
//     and a runner on that computer executes it with pi's implementation. Without
//     --languid, the built-ins run locally as usual.
//   - approval: pi asks before computer changes and individual XRPC methods that require approval,
//     unless the agent's permissions mode (/permissions, shared with the web chat) is Auto, where the
//     service's classifier approves what the owner asked for, or Allow all.
//   - compaction: the service compacts the thread (summary records) before model
//     calls that would overflow. pi's own compaction (/compact, its threshold and
//     overflow recovery) is routed to the service, so pi never summarizes its cache.

import fs from 'node:fs'
import path from 'node:path'
import { getAgentDir, keyHint, rawKeyHint, truncateToVisualLines, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent'
import { moveRules } from '../../src/approvals.ts'
import { SNAIL_BRAILLE } from '../../src/banner.ts'
import { LanguidClient, type ApprovalMode, type RecordedCall, type ServiceModel, type ThreadInfo } from '../../src/client.ts'
import { CONNECTION_IDS, connectDevice, connectHint, connectionId, connectionLine, KEY_PAGES } from '../../src/connect.ts'
import { createAssistantMessageEventStream, type AssistantMessageEventStream } from '@earendil-works/pi-ai'
import { formatApprovalPrompt, formatStreamToolApprovalPrompt, previewApprovalPrompt } from '../../src/pi-approval.ts'
import { allowedTag, suggestsAlways } from '../../src/always-suggest.ts'
import { recordWhenFree } from '../../src/pi-busy.ts'
import { WakeWatcher } from '../../src/pi-wake.ts'
import { languidFlag, saveModels, savedModels } from '../../src/pi-models.ts'
import { computerName, loadState, savedLogins, type State } from '../../src/state.ts'
import { agentLabel, allAgents, matchAgents } from '../../src/agent-directory.ts'
import { describeError } from '../../src/cli-errors.ts'
import { callIntention, PI_TOOLS, TOOL_SPECS, withoutIntention, type PiToolName } from '../../src/tools.ts'
import { footerLine, statusLine } from './status.ts'
import { agentSummary, type AgentSummary } from './agent-summary.ts'
import { registerToolIntentStatus } from './working-message.ts'
import { dropped } from '../../src/dropped.ts'
import { noop } from '../../src/noop.ts'

const THREAD_ENTRY = 'languid-thread'
/** How often the status line rechecks whether the agent's computers are online. */
const STATUS_POLL_MS = 15_000
/** How long attaching waits for the service before giving up, so a service that never answers can't hang startup. */
const ATTACH_TIMEOUT_MS = 15_000

/** Whether the owner picked a pi theme: --use-theme, or `theme` in their pi settings or the project's. */
function themeChosen(cwd: string): boolean {
  if (process.argv.includes('--use-theme')) return true
  return [path.join(getAgentDir(), 'settings.json'), path.join(cwd, '.pi', 'settings.json')].some((file) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))?.theme !== undefined
    } catch {
      return false
    }
  })
}

/** p, or an error once ms pass. (The request itself isn't cancelled; its answer is ignored.) */
function deadline<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} didn't answer within ${ms / 1000}s`)), ms)
  })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}
const LANGUID_TOOLS = TOOL_SPECS.map((s) => s.name)
const NOT_ATTACHED = 'languid: this chat isn\'t connected to an agent; start one with: languid chat <handle>'
const BLOCK_TOOLS = TOOL_SPECS.filter((s) => s.executor === 'harness').map((s) => s.name)

// Use the same account that opened this chat, even after a switch in another terminal.
function piClient(url: string, token: string, agent: string) {
  return new LanguidClient(url, token, agent)
}

// Never pass a model's control sequences through to the terminal, even inside a label.
const terminalText = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (ch) => `\\u{${ch.codePointAt(0)!.toString(16)}}`)

/** The account pinned by chat --as, including when the current sign-in changes in another terminal. */
function asAccount(state: State, env: NodeJS.ProcessEnv = process.env) {
  const as = env.LANGUID_AS
  if (!as || env.LANGUID_SERVER_TOKEN) return undefined
  const serverUrl = env.LANGUID_SERVER || undefined
  const matches = savedLogins(state).filter((a) => (a.did === as || a.handle === as) && (!serverUrl || a.url === serverUrl))
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) throw new Error(`multiple accounts match LANGUID_AS="${as}"; set LANGUID_SERVER too`)
  throw new Error(`no signed-in account matching LANGUID_AS="${as}"${serverUrl ? ` at ${serverUrl}` : ''}`)
}

/**
 * Build a LanguidClient for `agent` from local state and environment:
 * - Honors an explicitly set `LANGUID_SERVER_TOKEN` for backwards compatibility.
 * - Otherwise, when `LANGUID_AS` is set (by `languid --as <handle> chat`), resolves the matching
 *   signed-in account's token from `state.json` so raw bearer tokens aren't passed through child env.
 * - Otherwise falls back to `LanguidClient.fromState(state, agent)`.
 */
export function clientForAgent(state: State, agent: string, env: NodeJS.ProcessEnv = process.env) {
  if (env.LANGUID_SERVER_TOKEN) {
    const url = env.LANGUID_SERVER || state.server?.url
    if (!url) throw new Error('not signed in; run: languid login')
    return piClient(url, env.LANGUID_SERVER_TOKEN, agent)
  }
  const login = asAccount(state, env)
  if (login) return piClient(login.url, login.token, agent)
  const url = env.LANGUID_SERVER ?? state.server?.url
  const token = env.LANGUID_SERVER_TOKEN ?? state.server?.token
  if (!url || !token) throw new Error('not signed in; run: languid login')
  return piClient(url, token, agent)
}

/** The commands the chat header lists under the agent. */
export const HEADER_COMMANDS: [string, string][] = [
  ['/threads', 'switch conversations'],
  ['/agent', 'talk to another agent'],
  ['/model', 'choose a model'],
  ['/permissions', 'ask first, auto or allow all'],
  ['/approvals', 'what runs without asking'],
  ['/rex', 'open a job in Rex'],
]

/** Pads each command to the longest one plus two spaces, so a longer command can't run into its description. */
export function commandColumns(rows: [string, string][]): [string, string][] {
  const width = Math.max(...rows.map(([command]) => command.length)) + 2
  return rows.map(([command, description]) => [command.padEnd(width), description])
}

export default function languid(pi: ExtensionAPI) {
  pi.registerFlag('languid', { description: 'Attach to a languid agent by name', type: 'string' })
  pi.registerFlag('computer', { description: 'languid: the computer the agent works on (a computer name)', type: 'string' })
  pi.registerFlag('languid-yes', {
    description: 'Run languid computer tools without asking, for this session (Allow all; /permissions saves a mode)',
    type: 'boolean',
    default: false,
  })
  pi.registerFlag('languid-local', {
    description: "languid: run this session's turns on a model from pi's own models.json (provider/id), not the service's",
    type: 'string',
  })

  let client: ReturnType<typeof piClient> | undefined
  /** A failure in plain words, with what to do next (src/cli-errors.ts). */
  const errorText = (e: unknown) => describeError(e, { service: client?.url })
  registerToolIntentStatus(pi, () => !!client)
  let agent: string | undefined
  let selectedAgent: AgentSummary | undefined
  /** The languid thread; undefined until the first message, so a session nobody types in leaves no empty thread. */
  let thread: string | undefined
  let creatingThread: Promise<string> | undefined
  let computer: string | undefined
  /** pi's working directory, sent to the service when the session's computer is the one pi runs on. */
  let cwd: string | undefined
  /** The agent's model as its config record names it, "provider/id". */
  let agentModel: string | undefined
  /**
   * A model outside the service that the owner picked for this session ("provider/id"), and its window.
   * pi calls it directly; context and records still go through the service. Never saved to the config.
   */
  let localModel: { id: string; contextWindow: number } | undefined
  const session = () => ({ computer, cwd, ...(localModel ? { contextWindow: localModel.contextWindow } : {}) })
  /** Calls from the latest recorded assistant messages, as the service placed them. */
  const calls = new Map<string, RecordedCall>()
  const approved = new Set<string>()
  /** "computer tool" pairs the owner allowed for this pi session. */
  const sessionAllowed = new Set<string>()
  /** Newly saved rules also cover calls already queued in this session. */
  const alwaysHere = new Set<string>()
  const pairKey = (computer: string, tool: string) => `${computer} ${tool}`
  /** Approval questions are asked one at a time, so an answer can cover the calls queued behind it. */
  let asking: Promise<unknown> = Promise.resolve()
  /** Set while pi's thinking level is being set to the agent's, so that isn't saved back as a choice. */
  let applyingReasoning = false
  /** pi's thinking level, set to how hard the agent's model reasons (its config); pi clamps it to what the model supports. */
  function applyReasoning(level: string | undefined) {
    if (!level) return
    applyingReasoning = true
    try {
      pi.setThinkingLevel(level as Parameters<typeof pi.setThinkingLevel>[0])
    } finally {
      applyingReasoning = false
    }
  }
  /** The session's permissions mode: the agent's saved one, or Allow all with --languid-yes. */
  let approvalMode: ApprovalMode = 'ask'

  /** The status line's inputs: the agent's computers, and the current thread as the service lists it. */
  let agentComputers: string[] = []
  let threadInfo: ThreadInfo | undefined
  /** Set when the thread's listing may have changed (a new thread gets its preview from the first user message). */
  let threadStale = false
  let statusTimer: ReturnType<typeof setInterval> | undefined
  let refreshing = false
  /** Shows what the agent answers in this thread while pi is idle (a finished task waking it, say). */
  let watcher: WakeWatcher | undefined

  /** The agent's answer from a service-side run, shown in the transcript as its message (labelled with its name). */
  function showReply(text: string) {
    if (!text) return
    // A custom message: shown at once while idle (after the turn while one runs), and never recorded,
    // since message_end only records user, assistant and tool messages. The model's context comes from
    // the service, which already holds this answer.
    pi.sendMessage({ customType: agent ?? 'languid', content: text, display: true }, { triggerTurn: false })
  }

  async function refreshStatus(ctx: ExtensionContext) {
    const c = client
    if (!c || !agent || !ctx.hasUI || refreshing) return
    refreshing = true
    try {
      let runners
      try {
        const listThreads = threadStale && thread ? c.listThreads() : undefined
        runners = await deadline(c.listComputers(), STATUS_POLL_MS, 'the languid service')
        if (listThreads) {
          threadInfo = (await deadline(listThreads, STATUS_POLL_MS, 'the languid service')).find((t) => t.rkey === thread) ?? threadInfo
          threadStale = !threadInfo?.preview
        }
      } catch {
        runners = undefined
      }
      if (client !== c) return // detached or reattached while waiting
      const theme = ctx.ui.theme
      // A thread that doesn't exist yet is created by the first message.
      const shown = thread ? threadInfo : { title: '', name: '', named: false, preview: '', messages: 0 }
      ctx.ui.setStatus(
        'languid',
        statusLine({ agent, computer, computers: agentComputers, runners, thread: shown, local: localModel?.id, approval: approvalMode }, (color, text) => theme.fg(color, text)),
      )
    } finally {
      refreshing = false
    }
  }

  /** The thread, created on first use. Concurrent callers share one creation. */
  function ensureThread(ctx: ExtensionContext): Promise<string> {
    if (thread) return Promise.resolve(thread)
    const c = client
    const name = agent
    if (!c || !name) return Promise.reject(new Error('not attached to a languid agent'))
    creatingThread ??= c
      .createThread(`pi ${new Date().toISOString().slice(0, 16)}`)
      .then((t) => {
        if (client !== c) throw new Error('detached while starting the thread')
        thread = t
        threadStale = true
        pi.appendEntry(THREAD_ENTRY, { agent: name, thread: t })
        void refreshStatus(ctx)
        return t
      })
      .finally(() => {
        creatingThread = undefined
      })
    return creatingThread
  }

  for (const spec of TOOL_SPECS) {
    // Computer tools take pi's built-in names: pi keeps its renderers for them, and its prompt text comes along here.
    const builtin = PI_TOOLS[spec.name as PiToolName]?.create(process.cwd())
    pi.registerTool({
      name: spec.name,
      label: builtin?.label ?? spec.name,
      description: spec.description,
      promptSnippet: builtin?.promptSnippet ?? spec.description,
      promptGuidelines: builtin?.promptGuidelines,
      parameters: spec.parameters as any,
      async execute(toolCallId, params, signal, onUpdate, ctx) {
        if (!client) {
          if (!builtin) throw new Error('not attached to a languid agent (start pi with --languid <agent>)')
          const { computer: _c, ...args } = withoutIntention(params) as any
          const local: any = PI_TOOLS[spec.name as PiToolName].create(ctx.cwd)
          return local.execute(toolCallId, args, signal, onUpdate, ctx)
        }
        const c = client
        const who = agent
        const recorded = calls.get(toolCallId)?.ref
        const r = await (ctx.mode === 'tui' && recorded
          ? c.streamTool(toolCallId, recorded, (question, waiting) => {
              const turn = asking.then(async () => {
                if (waiting.aborted || c !== client) return false
                // JSON escapes terminal control characters except some Unicode formatting controls.
                // Escape those too, so model-supplied arguments cannot disguise the question.
                const args = terminalText(question.arguments)
                // An XRPC call: Always lets the agent call that method without asking. Older services offered its service.
                const nsid = question.always?.xrpc
                const service = question.always?.service
                const serviceName = service ? (service === 'pds' ? 'its PDS' : service.startsWith('did:web:') ? service.slice('did:web:'.length) : service) : undefined
                // A web page: Always adds the site to the agent's sites it reads without asking (the owner's own answer).
                const site = question.always?.domain
                const offered = nsid ? `Always allow ${nsid}` : serviceName ? `Always allow ${serviceName}` : site ? `Always allow ${site}` : undefined
                // Said yes to this rule a few times already (the service's count): Always allow comes before Allow once, with the tag.
                const suggest = suggestsAlways(question, !!offered)
                const alwaysChoice = offered && suggest ? `${offered} · ${allowedTag(question.allowedBefore!)}` : offered
                const choices = alwaysChoice ? (suggest ? ['Deny', alwaysChoice, 'Allow once'] : ['Deny', 'Allow once', alwaysChoice]) : ['Deny', 'Allow once']
                // Long arguments: the first rows here, and a choice that shows them all (answered here or in the Inbox, whichever is first).
                const prompt = formatStreamToolApprovalPrompt({ agent: who, tool: question.tool, args })
                const preview = previewApprovalPrompt(prompt, { width: (process.stdout.columns || 100) - 4 })
                let full = false
                let picked: string | undefined
                for (;;) {
                  const timeout = Date.parse(question.expiresAt) - Date.now()
                  if (timeout <= 0 || waiting.aborted) return undefined
                  const toggle = preview.hidden ? (full ? 'Show less' : `Show all arguments (${preview.hidden} more line${preview.hidden === 1 ? '' : 's'})`) : undefined
                  picked = await ctx.ui.select(full ? prompt : preview.text, toggle ? [...choices, toggle] : choices, { blockedKind: 'permission', signal: waiting, ...(timeout < 2 ** 31 - 1 ? { timeout } : {}) })
                  if (!toggle || picked !== toggle) break
                  full = !full
                }
                if (alwaysChoice && picked === alwaysChoice) return { approved: true, always: true }
                return picked === 'Allow once'
              })
              asking = turn.catch((e) => dropped('an approval prompt that failed: the next one still opens', e))
              return turn
            }, signal)
          : c.executeTool(toolCallId, spec.name, params, approved.has(toolCallId))).finally(() => {
            calls.delete(toolCallId)
            approved.delete(toolCallId)
          })
        const content = r.content?.length ? r.content : [{ type: 'text', text: r.output }]
        const details = r.details && typeof r.details === 'object' ? { ...r.details, computer: r.computer } : { computer: r.computer }
        return { content: content as any, details, isError: r.isError }
      },
    })
  }

  const detach = () => {
    if (client) pi.unregisterProvider('languid')
    client = undefined
    agent = undefined
    selectedAgent = undefined
    thread = undefined
    creatingThread = undefined
    computer = undefined
    cwd = undefined
    agentModel = undefined
    localModel = undefined
    calls.clear()
    approved.clear()
    sessionAllowed.clear()
    alwaysHere.clear()
    approvalMode = 'ask'
    clearInterval(statusTimer)
    statusTimer = undefined
    watcher?.stop()
    watcher = undefined
    agentComputers = []
    threadInfo = undefined
    threadStale = false
  }
  // Ordinary sessions keep pi's built-ins (which run locally then) and drop the block tools.
  const disableTools = () => pi.setActiveTools(pi.getActiveTools().filter((t) => !BLOCK_TOOLS.includes(t)))

  function showLanguidHeader(name: string, ctx: ExtensionContext) {
    if (ctx.mode !== 'tui') return
    ctx.ui.setHeader((_tui, theme) => {
      let expanded = false
      return {
        setExpanded(value: boolean) { expanded = value },
        invalidate: noop,
        render(width: number) {
          // Pi resets the title after session_start; reapply it when the header renders.
          const sessionName = pi.getSessionName()
          ctx.ui.setTitle(['languid', name, sessionName, path.basename(ctx.cwd)].filter(Boolean).join(' - '))
          const commands = commandColumns(HEADER_COMMANDS).map(([command, description]) =>
            theme.fg('text', command) + theme.fg('muted', description),
          ).join('\n')
          const hints = expanded ? [
            keyHint('app.interrupt', 'interrupt'),
            keyHint('app.clear', 'clear; press twice to exit'),
            keyHint('app.exit', 'exit (empty input)'),
            keyHint('app.thinking.cycle', 'change thinking level'),
            keyHint('app.editor.external', 'open external editor'),
            keyHint('app.message.followUp', 'queue a follow-up'),
            rawKeyHint('/', 'all commands'),
            rawKeyHint('!', 'run a shell command'),
          ].join('\n') : [
            keyHint('app.interrupt', 'interrupt'),
            keyHint('app.tools.expand', 'help'),
          ].join(theme.fg('muted', ' · '))
          const brand = theme.bold(theme.fg('accent', 'Languid'))
          const site = theme.fg('dim', 'languid.ai')
          // Keep the name and site beside the snail; the composer is the invitation to type.
          const beside = ['', '', brand, site, '', '']
          const top = width < 40
            ? [`${brand}  ${site}`]
            : ['', ...SNAIL_BRAILLE.map((row, i) => `${theme.fg('accent', row)}   ${beside[i]}`.trimEnd())]
          const summary = selectedAgent ? agentSummary(selectedAgent) : undefined
          const identity = summary ? [
            `${theme.bold(theme.fg('text', summary.name))}  ${theme.fg('muted', summary.handle)}`,
            theme.fg('muted', summary.details),
            '',
          ] : []
          const text = [
            ...top,
            '',
            ...identity,
            commands,
            '',
            hints,
          ].join('\n')
          return truncateToVisualLines(text, Number.MAX_SAFE_INTEGER, width, 1).visualLines
        },
      }
    })
  }

  // The package ships languid-dark and languid-light (package.json "pi.themes"), in the website
  // palette: paper, ink, and lilac. A languid session wears them unless the owner chose a theme.
  // Passing the Theme object, not its name, keeps it to this session: pi saves a theme chosen by
  // name to the owner's settings.
  function applyLanguidTheme(ctx: ExtensionContext) {
    if (ctx.mode !== 'tui' || themeChosen(ctx.cwd)) return
    const theme = ctx.ui.getTheme(ctx.ui.theme.appearance === 'light' ? 'languid-light' : 'languid-dark')
    if (theme) ctx.ui.setTheme(theme)
  }

  // pi's footer shows the working directory, the context meter and the model's provider. Here the
  // directory belongs to whichever computer the agent works on, the service compacts on its own, and
  // the provider is always languid; so one line: the agent's status, and the model.
  function showLanguidFooter(ctx: ExtensionContext) {
    if (ctx.mode !== 'tui') return
    ctx.ui.setFooter((_tui, theme, footerData) => ({
      invalidate: noop,
      render(width: number) {
        const statuses = [...footerData.getExtensionStatuses().entries()]
        // Ours first; other extensions' statuses still show, after it.
        const left = [...statuses.filter(([k]) => k === 'languid'), ...statuses.filter(([k]) => k !== 'languid')]
          .map(([, text]) => text.replace(/[\r\n\t]+/g, ' ').trim())
          .filter(Boolean)
          .join('  ')
        const model = ctx.model
        const right = model ? theme.fg('muted', [model.id, model.reasoning ? pi.getThinkingLevel() : undefined].filter(Boolean).join(' · ')) : ''
        const line = footerLine(left, right, width)
        return truncateToVisualLines(line, 1, width, 0, 'start').visualLines
      },
    }))
  }

  /**
   * Always-allow rules this client saved in its state.json before they were records (Nov 14): move
   * them into the agent's space, where pi and the web chat both read them, then drop them here. A
   * rule for a computer the agent no longer has (or "?", no computer) is dropped; anything else that
   * fails stays for the next attach.
   */
  async function importLocalApprovals(c: LanguidClient, name: string, ctx: ExtensionContext) {
    const allow = async (computer: string, tool: string) => {
      if (computer === '?') return 'dropped' as const
      try {
        await c.allowTool(computer, tool)
        return 'saved' as const
      } catch (e: any) {
        if (/UnknownComputer|doesn't ask/.test(e.message)) return 'dropped' as const
        throw e
      }
    }
    try {
      const moved = await moveRules(name, allow)
      if (moved) ctx.ui.notify(`languid: moved ${moved} saved approval${moved === 1 ? '' : 's'} into ${name}'s space, shared with the web chat (/approvals lists them)`, 'info')
    } catch (e: any) {
      const reason = /MethodNotImplemented/.test(e.message)
        ? 'The service does not support shared tool approvals yet. Update the service, then reattach to retry.'
        : `Could not sync saved tool approvals to the service. Reattach to retry. (${e.message})`
      ctx.ui.notify(`languid: ${reason} Your saved approvals are still stored locally, but those tools will ask for permission until syncing succeeds.`, 'warning')
    }
  }

  /**
   * Model calls go through the service: its models, as provider "languid". A model error that a sign-in
   * would fix (an expired ChatGPT login, say) gets the command that fixes it.
   */
  function registerLanguidProvider(baseUrl: string, models: ServiceModel[]) {
    pi.registerProvider('languid', {
      name: 'languid',
      baseUrl,
      apiKey: 'languid', // unused: the service authenticates with the owner token and calls the model with its own keys
      api: 'languid' as any,
      streamSimple: (model, _context, options) => {
        if (!client || !thread) throw new Error('not attached to a languid agent')
        const upstream = client.streamModel(model, thread, { ...session(), tools: LANGUID_TOOLS, reasoning: options?.reasoning, identity: options?.identity, signal: options?.signal })
        return withConnectHints(upstream, model.id)
      },
      models: models.map((m) => ({
        id: `${m.provider}/${m.id}`,
        name: `${m.name} (languid)`,
        reasoning: m.reasoning,
        ...(m.thinkingLevelMap ? { thinkingLevelMap: m.thinkingLevelMap } : {}),
        input: m.input,
        cost: m.cost,
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
      })),
    })
  }

  // pi picks a model before session_start attaches, and warns "No models available" when it finds
  // none: with no local sign-in, that's every Languid session. A stand-in model until attach
  // registers the service's quiets it; attach then selects the agent's model. The agent's models from
  // its last attach come too, so a resumed session gets its model back (src/pi-models.ts).
  const flagAgent = languidFlag(process.argv)
  if (flagAgent !== undefined) {
    registerLanguidProvider('http://localhost', [{
      provider: 'languid', id: 'connecting', name: 'Languid', reasoning: false, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200_000, maxTokens: 32_000,
    } as ServiceModel, ...(flagAgent ? savedModels(flagAgent) : [])])
  }

  /** The owner's model connections, refreshed into the model list once one changes. */
  async function refreshModels() {
    if (!client) return
    registerLanguidProvider(client.url, await client.listModels())
  }

  /**
   * /connect: sign in to a model account on the service (src/connect.ts), the one the agent's model
   * calls use, not pi's own on this computer.
   */
  async function connectFlow(args: string, ctx: ExtensionContext) {
    if (!client) return ctx.ui.notify(NOT_ATTACHED, 'info')
    const c = client
    const all = await c.listConnections()
    let id = args.trim() ? connectionId(args) : undefined
    if (args.trim() && !id) return ctx.ui.notify(`languid: no account called "${args.trim()}"; use ${CONNECTION_IDS.join(', ')}`, 'warning')
    if (!id) {
      const options = all.map((x) => connectionLine(x))
      const picked = await ctx.ui.select('Connect a model account for your agents (on Languid, not pi on this computer)', options)
      if (picked === undefined) return
      id = all[options.indexOf(picked)]?.id
      if (!id) return
    }
    const current = all.find((x) => x.id === id)!
    if (current.kind === 'device') {
      if (current.status === 'connected' && !(await ctx.ui.confirm(`${current.name} is connected`, 'Sign in again? This replaces the current sign-in.'))) return
      const controller = new AbortController()
      try {
        const conn = await connectDevice(c, id, (code, url) => {
          ctx.ui.notify(`languid: open ${url} and enter ${code}`, 'info')
          if (ctx.hasUI) ctx.ui.setStatus('languid-connect', ctx.ui.theme.fg('accent', `${current.name}: enter ${code} at ${url}`))
        }, { signal: controller.signal })
        if (conn.status === 'connected') {
          await refreshModels().catch((e) => console.warn(`languid: model list refresh failed: ${e instanceof Error ? e.message : e}`))
          return ctx.ui.notify(`languid: connected ${conn.name}. /model lists its models.`, 'info')
        }
        if (conn.status === 'error') return ctx.ui.notify(`languid: ${conn.name} didn't connect. The code may have expired${id === 'chatgpt' ? ', or device-code sign-in is off in ChatGPT\'s security settings' : ', or the sign-in was declined'}.`, 'error')
        return ctx.ui.notify(`languid: ${conn.name} is not connected (timed out)`, 'warning')
      } finally {
        if (ctx.hasUI) ctx.ui.setStatus('languid-connect', undefined)
      }
    }
    const key = await ctx.ui.input(`Paste your ${current.name} API key (from ${KEY_PAGES[id]}). It's kept on Languid, not in this chat.`, '')
    if (!key?.trim()) return
    try {
      const conn = await c.setConnectionKey(id, key.trim())
      await refreshModels().catch((e) => console.warn(`languid: model list refresh failed: ${e instanceof Error ? e.message : e}`))
      ctx.ui.notify(`languid: connected ${conn.name}${conn.hint ? ` with the key ending ${conn.hint}` : ''}. /model lists its models.`, 'info')
    } catch (e) {
      ctx.ui.notify(`languid: ${current.name} didn't connect: ${errorText(e)}`, 'error')
    }
  }

  pi.registerCommand('connect', {
    description: 'languid: connect ChatGPT, Grok, Claude or OpenRouter for your agents',
    getArgumentCompletions: (prefix: string) => {
      const items = CONNECTION_IDS.filter((id) => id.startsWith(prefix.trim().toLowerCase())).map((id) => ({ value: id, label: id }))
      return items.length ? items : null
    },
    handler: (args, ctx) => connectFlow(args, ctx),
  })

  // pi's own /login signs in pi on this computer. In a Languid session the agent's model calls go
  // through the service and never see that sign-in, so /login there runs /connect instead. pi
  // handles /login before extension commands, so it's caught at the Enter key.
  let unsubscribeLogin: (() => void) | undefined
  function interceptLogin(ctx: ExtensionContext) {
    unsubscribeLogin?.()
    unsubscribeLogin = undefined
    if (!ctx.hasUI || typeof ctx.ui.onTerminalInput !== 'function') return
    unsubscribeLogin = ctx.ui.onTerminalInput((data) => {
      if (data !== '\r' || !client || localModel) return undefined
      const m = /^\/login(?:\s+(.*))?$/.exec(ctx.ui.getEditorText().trim())
      if (!m) return undefined
      ctx.ui.setEditorText('')
      void connectFlow(m[1] ?? '', ctx).catch((e) => ctx.ui.notify(`languid: ${errorText(e)}`, 'error'))
      return { consume: true }
    })
  }

  async function attach(name: string, ctx: ExtensionContext) {
    const state = loadState()
    const c = clientForAgent(state, name)
    c.via = 'pi'
    // Independent requests, made together: attaching costs one round trip, not several.
    const [info, models] = await deadline(Promise.all([c.describe(), c.listModels()]), ATTACH_TIMEOUT_MS, new URL(c.url).host)
    const wanted = pi.getFlag('computer')
    if (typeof wanted === 'string' && wanted && !info.computers.includes(wanted)) {
      throw new Error(`no computer named "${wanted}"; ${name} has: ${info.computers.join(', ') || 'none'}`)
    }

    // One languid thread per pi session: reuse it when the session is resumed. A new session's
    // thread is created by its first message (ensureThread).
    let t: string | undefined
    for (const e of ctx.sessionManager.getEntries()) {
      if (e.type === 'custom' && e.customType === THREAD_ENTRY && (e.data as any)?.agent === name) t = (e.data as any).thread
    }
    client = c
    agent = name
    selectedAgent = info
    approvalMode = pi.getFlag('languid-yes') ? 'allow' : (info.approval ?? 'ask')
    await importLocalApprovals(c, name, ctx)
    thread = t && info.threads.some((th) => th.rkey === t) ? t : undefined
    computer = typeof wanted === 'string' && wanted ? wanted : undefined
    // pi's directory only means something on the computer pi runs on.
    cwd = computer && computer === computerName(state, asAccount(state)) ? ctx.cwd : undefined
    pi.setActiveTools(LANGUID_TOOLS)

    // Model calls go through the service: offer its models as provider "languid" and select the agent's.
    registerLanguidProvider(c.url, models)
    saveModels(name, models)
    agentModel = `${info.model.provider}/${info.model.id}`
    const local = pi.getFlag('languid-local')
    if (typeof local === 'string' && local) {
      // --languid-local: this session's turns run on a model from pi's own config (Ollama, say).
      const slash = local.indexOf('/')
      const model = slash > 0 ? ctx.modelRegistry.find(local.slice(0, slash), local.slice(slash + 1)) : undefined
      if (!model) throw new Error(`no model ${local} in pi's models (use provider/id, as pi --list-models shows it)`)
      if (model.provider === 'languid') throw new Error(`${local} is a service model; --languid-local takes one from pi's own config`)
      await pi.setModel(model)
    } else {
      const model = ctx.modelRegistry.find('languid', agentModel)
      if (!model) ctx.ui.notify(`languid: the service can't call ${agentModel} (no credentials for ${info.model.provider} there); pick another with /model`, 'warning')
      else {
        await pi.setModel(model)
        // After the model: pi sets a level of its own when the model changes.
        applyReasoning(info.model.reasoning)
      }
    }

    agentComputers = info.computers
    threadStale = true
    if (ctx.hasUI) {
      // Not awaited: pi takes messages as soon as this returns, and "connecting…" stays up until the status arrives.
      void refreshStatus(ctx)
      statusTimer = setInterval(() => void refreshStatus(ctx), STATUS_POLL_MS)
      statusTimer.unref()
    }
    watcher = new WakeWatcher({
      thread: () => thread,
      resumed: thread,
      activity: (th) => c.threadActivity(th),
      getRun: (run, since) => c.getRun(run, since),
      idle: () => ctx.isIdle(),
      show: (text) => {
        if (client === c) showReply(text)
      },
      // A Slow turn waiting at Sail: one line under the editor while it waits, gone when the reply comes.
      waiting: (w) => {
        if (client === c && ctx.hasUI) ctx.ui.setStatus('languid-slow', w ? ctx.ui.theme.fg('muted', `${w.label} · ${w.tag}`) : undefined)
      },
    })
    watcher.start()
  }

  // A turn that ends may have started a task: watch for its result closely for a while.
  pi.on('agent_end', async () => {
    watcher?.kick()
  })

  pi.on('session_start', async (_event, ctx) => {
    detach()
    const name = pi.getFlag('languid')
    if (typeof name !== 'string' || !name) return disableTools() // keep languid tools out of ordinary sessions
    applyLanguidTheme(ctx)
    showLanguidHeader(name, ctx)
    showLanguidFooter(ctx)
    // pi holds back messages until this handler returns; say why it isn't ready yet.
    if (ctx.hasUI) ctx.ui.setStatus('languid', ctx.ui.theme.fg('muted', `connecting to ${name}…`))
    try {
      await attach(name, ctx)
      interceptLogin(ctx)
    } catch (e: any) {
      detach()
      disableTools()
      // The notice scrolls away; the status line keeps saying this session isn't the agent.
      if (ctx.hasUI) ctx.ui.setStatus('languid', `${name}${ctx.ui.theme.fg('muted', ' | ')}${ctx.ui.theme.fg('error', `not attached: ${errorText(e)}`)}`)
      ctx.ui.notify(`languid: could not attach to "${name}": ${errorText(e)}. This chat isn't connected to your agent; quit and run languid chat again to retry.`, 'error')
    }
  })

  pi.on('session_shutdown', async () => {
    unsubscribeLogin?.()
    unsubscribeLogin = undefined
    detach()
  })

  // The agent's model is its config record. Choosing a languid/* model saves it there. Choosing a
  // model from pi's own config (/model, Ctrl+P, --languid-local) runs this session's turns on it,
  // locally, without touching the config. pi restoring a model by itself is not a choice: that is
  // how it once fell back to its own model silently, so switch back to the agent's.
  pi.on('model_select', async (event, ctx) => {
    if (!client) return
    if (event.model.provider !== 'languid') {
      if (event.source === 'restore') {
        const back = agentModel && ctx.modelRegistry.find('languid', agentModel)
        if (back) await pi.setModel(back)
        return
      }
      const id = `${event.model.provider}/${event.model.id}`
      localModel = { id, contextWindow: event.model.contextWindow }
      ctx.ui.notify(
        `languid: this session's turns run on ${id}, on this computer. ${agent}'s context and records still come from the service, and its model stays ${agentModel}.`,
        'info',
      )
      void refreshStatus(ctx)
      return
    }
    if (localModel) {
      localModel = undefined
      void refreshStatus(ctx)
    }
    if (event.model.id === agentModel) return
    const slash = event.model.id.indexOf('/')
    try {
      await client.setModel(event.model.id.slice(0, slash), event.model.id.slice(slash + 1))
      agentModel = event.model.id
    } catch (e: any) {
      ctx.ui.notify(`languid: could not save model: ${errorText(e)}`, 'error')
    }
  })

  // Choosing a thinking level (Shift+Tab, /settings) saves it as how hard the agent's model reasons,
  // as the web chat's reasoning menu does. A session on a local model keeps its level to itself.
  pi.on('thinking_level_select', async (event, ctx) => {
    if (!client || applyingReasoning || localModel || ctx.model?.provider !== 'languid' || !ctx.model.reasoning) return
    const c = client
    try {
      await c.setReasoning(event.level)
    } catch (e) {
      ctx.ui.notify(`languid: could not save the reasoning level: ${errorText(e)}`, 'error')
    }
  })

  // The model sees the agent's records, compiled by the service.
  // (The service compiles the context again for the model call itself; this keeps pi's view the same.)
  pi.on('context_with_system', async (_event, ctx) => {
    if (!client) return
    return { messages: (await client.getContext(await ensureThread(ctx), session())) as any }
  })

  // Compaction happens in the service, on the agent's records. pi's own entry only mirrors it so its
  // token accounting resets; the next context still comes from the service.
  pi.on('session_before_compact', async (event, ctx) => {
    if (!client) return
    if (!thread) return { cancel: true } // no thread yet, so nothing to compact
    try {
      const r = await client.compact(thread, {
        instructions: event.customInstructions,
        force: event.reason !== 'threshold',
        trigger: event.reason,
        contextWindow: localModel?.contextWindow,
      })
      if (!r.compacted || !r.summary) {
        if (event.reason === 'manual') ctx.ui.notify(`languid: nothing to compact (${r.reason ?? 'unknown'})`, 'info')
        return { cancel: true }
      }
      return {
        compaction: {
          summary: r.summary,
          firstKeptEntryId: event.preparation.firstKeptEntryId,
          tokensBefore: r.tokensBefore ?? event.preparation.tokensBefore,
        },
      }
    } catch (e: any) {
      ctx.ui.notify(`languid: compaction failed: ${errorText(e)}`, 'error')
      return { cancel: true }
    }
  })

  pi.on('message_end', async (event, ctx) => {
    if (!client) return
    const msg = event.message as any
    if (msg.role !== 'user' && msg.role !== 'assistant' && msg.role !== 'toolResult') return
    try {
      const c = client
      const th = await ensureThread(ctx)
      let waitedRun: string | undefined
      // A run on the service (a finished task's result being answered) may hold the thread: wait for it
      // instead of dropping what was typed (src/pi-busy.ts). Only user turns wait; pi's own turns can't race.
      const res = msg.role !== 'user'
        ? await c.recordMessage(th, msg, session(), approvalMode)
        : await recordWhenFree(() => c.recordMessage(th, msg, session(), approvalMode), {
            getRun: (run, since) => c.getRun(run, since),
            onWait: (run) => {
              // Claimed here, the idle watcher won't show this run's answer too (or already is).
              waitedRun = run && watcher ? (watcher.claim(run) ? run : '') : run
              if (ctx.hasUI) ctx.ui.setStatus('languid-wait', ctx.ui.theme.fg('muted', `${agent ?? 'your agent'} is answering something else in this thread; your message goes next…`))
            },
            onRunEnd: (st, text) => {
              if (ctx.hasUI) ctx.ui.setStatus('languid-wait', undefined)
              // pi's own turn has started, so a message would land after its answer: say it here, now.
              if (text && st.run === waitedRun) ctx.ui.notify(`languid: ${agent ?? 'your agent'} answered first (a finished task, most likely):\n${text.length > 1200 ? text.slice(0, 1200) + '…' : text}`, 'info')
            },
          }).finally(() => { if (ctx.hasUI) ctx.ui.setStatus('languid-wait', undefined) })
      for (const call of res.calls ?? []) calls.set(call.callId, call)
      if (msg.role === 'user' && !threadInfo?.preview) {
        threadStale = true
        void refreshStatus(ctx)
      }
    } catch (e: any) {
      ctx.ui.notify(`languid: failed to record ${msg.role} message: ${errorText(e)}`, 'error')
    }
  })

  pi.on('tool_call', async (event, ctx) => {
    if (!client || !LANGUID_TOOLS.includes(event.toolName)) return
    const call = calls.get(event.toolCallId)
    if (!call) return { block: true, reason: 'this tool call was not recorded by the languid service' }
    if (call.blocked) return { block: true, reason: call.blocked }
    if (event.toolName === 'rex_run') {
      // A live terminal always needs the owner's explicit yes for this exact command.
      if (!ctx.hasUI || call.tool !== event.toolName || !call.computer || typeof event.input.command !== 'string') {
        return { block: true, reason: 'Interactive Rex jobs need approval in an interactive chat.' }
      }
      const c = client
      const intention = terminalText(callIntention(event.input) ?? '')
      const what = `Anyone with access to this Rex server can see and type in the terminal.\n${terminalText(event.input.command)}`
      const prompt = formatApprovalPrompt({ agent, tool: 'Rex', computer: call.computer, intention, what })
      const current = () => client === c && calls.get(event.toolCallId) === call
      const turn = asking.then(async () => current() && (await ctx.ui.select(prompt, ['Deny', 'Allow once'], { blockedKind: 'permission' })) === 'Allow once')
      asking = turn.catch((e) => dropped('The caller sees the error. The next approval can still open', e))
      if (!(await turn) || !current()) return { block: true, reason: 'The owner did not approve this Rex job.' }
      approved.add(event.toolCallId)
      return
    }
    // The service applied Auto or Allow all when it recorded the call (needsApproval is then false).
    if (!call.needsApproval || (approvalMode === 'allow' && event.toolName !== 'feedback_share')) {
      approved.add(event.toolCallId)
      return
    }
    const tool = event.toolName
    const input = event.input as any
    // The intention is the agent's own words: shown as the question's heading, never instead of the command.
    const intention = callIntention(input)
    if (tool === 'feedback_share') {
      if (!ctx.hasUI) return { block: true, reason: 'only your owner can agree to share' }
      const turn = asking.then(async () => {
        const picked = await ctx.ui.select(formatApprovalPrompt({ agent, tool, intention }), ['Yes', 'No'], { blockedKind: 'permission' })
        return picked === 'Yes'
      })
      asking = turn.catch((e) => dropped('an approval prompt that failed: the next one still opens', e))
      if (!(await turn)) return { block: true, reason: 'the owner did not agree to share' }
      approved.add(event.toolCallId)
      return
    }
    const computer = call.computer ?? '?'
    const allowed = () => sessionAllowed.has(pairKey(computer, tool)) || alwaysHere.has(pairKey(computer, tool))
    if (allowed()) {
      approved.add(event.toolCallId)
      return
    }
    if (!ctx.hasUI) return { block: true, reason: 'needs approval; rerun with --languid-yes, or allow it in an interactive session' }
    const what = String(tool === 'bash' ? input.command : input.path) + autoNote(call)
    const turn = asking.then(async () => {
      if (allowed()) return true // an earlier answer covered this call
      const ONCE = 'Yes'
      const SESSION = `Yes, and allow ${tool} on ${computer} for this session`
      const ALWAYS = `Yes, and always allow ${tool} on ${computer}`
      const NO = 'No'
      // A call with no computer has nothing to save a rule for.
      const options = call.computer ? [ONCE, SESSION, ALWAYS, NO] : [ONCE, SESSION, NO]
      const picked = await ctx.ui.select(formatApprovalPrompt({ agent, tool, computer, intention, what }), options, { blockedKind: 'permission' })
      if (picked === SESSION) sessionAllowed.add(pairKey(computer, tool))
      if (picked === ALWAYS && client) {
        try {
          await client.allowTool(computer, tool)
          alwaysHere.add(pairKey(computer, tool))
          ctx.ui.notify(`languid: ${tool} on ${computer} now runs without asking, from pi or the web (/approvals to undo)`, 'info')
        } catch (e: any) {
          sessionAllowed.add(pairKey(computer, tool))
          ctx.ui.notify(`languid: could not save the rule (${errorText(e)}); allowed for this session`, 'warning')
        }
      }
      return picked === ONCE || picked === SESSION || picked === ALWAYS
    })
    asking = turn.catch((e) => dropped('an approval prompt that failed: the next one still opens', e))
    if (!(await turn)) return { block: true, reason: 'the owner denied this tool call' }
    approved.add(event.toolCallId)
  })

  /** Save the agent's permissions mode, shared with the web chat, and use it from the next call. */
  async function setMode(mode: ApprovalMode, ctx: ExtensionContext) {
    if (!client || !agent) return ctx.ui.notify(NOT_ATTACHED, 'info')
    const c = client
    try {
      await c.setApproval(mode)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      const reason = /MethodNotImplemented|not implemented/i.test(message) ? 'the service needs an update for this' : errorText(e)
      return ctx.ui.notify(`languid: could not change permissions: ${reason}`, 'error')
    }
    if (client !== c) return
    approvalMode = mode
    void refreshStatus(ctx)
    ctx.ui.notify(`languid: ${agent} ${MODE_HELP[mode]} Saved on ${agent}, so the web chat uses it too.`, 'info')
  }

  pi.registerCommand('permissions', {
    description: 'languid: Ask first, Auto or Allow all, for commands and file changes',
    getArgumentCompletions: (prefix: string) => {
      const items = MODES.filter((m) => m.startsWith(prefix.trim().toLowerCase())).map((m) => ({ value: m, label: m }))
      return items.length ? items : null
    },
    handler: async (args, ctx) => {
      if (!client || !agent) return ctx.ui.notify(NOT_ATTACHED, 'info')
      const typed = args.trim().toLowerCase()
      if (typed) {
        const mode = typed === 'allow all' ? 'allow' : (MODES as readonly string[]).includes(typed) ? (typed as ApprovalMode) : undefined
        if (!mode) return ctx.ui.notify(`languid: use ${MODES.join(', ')}`, 'warning')
        return setMode(mode, ctx)
      }
      const options = MODES.map((m) => `${MODE_LABEL[m]}${m === approvalMode ? '  ← now' : ''}: ${agent} ${MODE_HELP[m]}`)
      const picked = await ctx.ui.select(`Permissions for ${agent}: commands and file changes`, options)
      const mode = picked === undefined ? undefined : MODES[options.indexOf(picked)]
      if (mode && mode !== approvalMode) await setMode(mode, ctx)
    },
  })

  pi.registerCommand('auto', {
    description: 'languid: turn Auto permissions on ("/auto off" goes back to asking first)',
    handler: async (args, ctx) => setMode(/^(off|no|ask)$/i.test(args.trim()) ? 'ask' : 'auto', ctx),
  })

  pi.registerCommand('approvals', {
    description: 'languid: show or remove tool approvals (which computer tools run without asking)',
    handler: async (_args, ctx) => {
      if (!agent || !client) return ctx.ui.notify(NOT_ATTACHED, 'info')
      const name = agent
      const c = client
      for (;;) {
        // Always-allow rules live in the agent's space, shared with the web chat.
        const saved = await c.listPermissions()
        const session = [...sessionAllowed]
        if (!saved.length && !session.length) {
          return ctx.ui.notify(`languid: no approvals for ${name}; pi asks before bash, edit and write`, 'info')
        }
        const options = [
          ...saved.map((r) => `always: ${r.tool} on ${r.computer}`),
          ...session.map((k) => `this session: ${k.split(' ')[1]} on ${k.split(' ')[0]}`),
          'remove all',
          'done',
        ]
        const picked = await ctx.ui.select(`${name}: approvals (pick one to remove)`, options)
        if (!picked || picked === 'done') return
        if (picked === 'remove all') {
          for (const computer of new Set(saved.map((r) => r.computer))) await c.revokeTool(computer)
          sessionAllowed.clear()
          alwaysHere.clear()
          return ctx.ui.notify('languid: removed all approvals; pi asks again', 'info')
        }
        const m = picked.match(/^(always|this session): (\S+) on (\S+)$/)
        if (!m) return
        if (m[1] === 'always') {
          await c.revokeTool(m[3], m[2])
          alwaysHere.delete(pairKey(m[3], m[2]))
        } else sessionAllowed.delete(pairKey(m[3], m[2]))
      }
    },
  })

  pi.registerCommand('rex', {
    description: 'languid: open a job from this thread in Rex',
    async handler(_args, ctx) {
      if (!client || !agent) return ctx.ui.notify(NOT_ATTACHED, 'info')
      if (!thread) return ctx.ui.notify('No jobs yet. Send a message to start this thread.', 'info')
      if (!ctx.hasUI) return
      const c = client
      const key = thread
      const current = () => client === c && thread === key
      try {
        const view = await c.threadItems(key)
        if (!current()) return
        const jobs = view.rexJobs
        if (!jobs?.length) return ctx.ui.notify('No jobs to open in this thread. Check Rex in Settings → Computers.', 'info')
        // Number the rows: a label can repeat. Only a job returned for this thread can be chosen.
        const rows = jobs.map((j, i) => `${i + 1}. ${terminalText(j.computer)} · ${j.interactive ? 'Interactive' : 'Output'} · ${j.running ? 'Running' : 'Ended'} · ${terminalText(j.label)}`)
        const picked = await ctx.ui.select('Open in Rex', rows)
        const job = picked === undefined ? undefined : jobs[rows.indexOf(picked)]
        if (!job || !current()) return
        const result = await c.openRex(key, job.job)
        if (current()) ctx.ui.notify(terminalText(result.message), 'info')
      } catch (e) {
        if (current()) ctx.ui.notify(`Rex: ${terminalText(errorText(e))}`, 'error')
      }
    },
  })

  // Threads live in the agent's records, so any computer can pick one up. pi's /resume only knows
  // this computer's session files; /threads opens a fresh pi session seeded from the service.
  pi.registerCommand('threads', {
    description: 'languid: switch to another of the agent\'s threads ("new" starts one)',
    handler: async (args, ctx) => {
      if (!client || !agent) return ctx.ui.notify(NOT_ATTACHED, 'info')
      const c = client
      const name = agent
      if (args.trim() === 'new') return void (await ctx.newSession())
      const threads = await c.listThreads()
      const label = (t: ThreadInfo) =>
        `${t.updatedAt.slice(0, 16).replace('T', ' ')}  ${t.name}  (${t.messages} message${t.messages === 1 ? '' : 's'})` +
        (t.rkey === thread ? '  ← current' : '')
      // Labels are what the picker returns, so make each one unique.
      const options = threads.map((t, i) => `${i + 1}. ${label(t)}`)
      const picked = await ctx.ui.select(`${name}: threads`, options)
      const target = picked === undefined ? undefined : threads[options.indexOf(picked)]
      if (!target || target.rkey === thread) return
      await ctx.waitForIdle()
      const messages = (await c.getContext(target.rkey)).filter((m) => m.role !== 'system')
      await ctx.newSession({
        setup: async (sm) => {
          // attach() finds this entry and reuses the thread instead of creating one.
          sm.appendCustomEntry(THREAD_ENTRY, { agent: name, thread: target.rkey })
          for (const m of messages) sm.appendMessage(m as any)
        },
      })
    },
  })

  // Switching agents (and maybe accounts) reopens the chat: languid chat waits for pi, reads the
  // agent from LANGUID_SWITCH_FILE and opens it, as `languid chat <handle>` would.
  pi.registerCommand('agent', {
    description: 'languid: talk to another of your agents',
    handler: async (args, ctx) => {
      const file = process.env.LANGUID_SWITCH_FILE
      if (!file) return ctx.ui.notify('languid: open another agent with: languid chat <handle>', 'info')
      const state = loadState()
      const only = asAccount(state)
      const current = only ?? savedLogins(state).find((l) => (!client || l.url === client.url) && l.did === state.login?.did)
      const { agents, unreachable } = await allAgents(only ? [only] : savedLogins(state), current)
      const isHere = (a: (typeof agents)[number]) => a.name === agent && (!client || a.login.url === client.url)
      let target: (typeof agents)[number] | undefined
      const typed = args.trim()
      if (typed) {
        const hits = matchAgents(agents, typed)
        target = hits.length === 1 ? hits[0] : hits.find((h) => current && h.login.did === current.did && h.login.url === current.url)
        if (!target) {
          const down = unreachable.length ? `; couldn't check ${unreachable.map((l) => l.handle).join(', ')}` : ''
          return ctx.ui.notify(
            hits.length ? `languid: "${typed}" could be ${hits.map(agentLabel).join(' or ')}; use the full handle` : `languid: no agent "${typed}"; yours: ${agents.map(agentLabel).join(', ') || 'none'}${down}`,
            'warning',
          )
        }
      } else {
        if (!agents.length) return ctx.ui.notify(`languid: couldn't list your agents${unreachable.length ? `; sign in again with: languid login ${unreachable[0].handle}` : ''}`, 'warning')
        const options = agents.map((a, i) => `${i + 1}. ${agentLabel(a)}${isHere(a) ? '  ← current' : ''}`)
        const picked = await ctx.ui.select('Talk to which agent?', options)
        target = picked === undefined ? undefined : agents[options.indexOf(picked)]
      }
      if (!target || isHere(target)) return
      await ctx.waitForIdle()
      fs.writeFileSync(file, target.handle, { mode: 0o600 })
      ctx.ui.notify(`languid: opening ${agentLabel(target)}…`, 'info')
      ctx.shutdown()
    },
  })

  // The thread's title is a record field, so it follows the thread to every computer and client.
  // pi's own /name renames its local session file; this names the languid thread.
  pi.registerCommand('rename', {
    description: "languid: name this thread (shows in /threads and the web picker)",
    handler: async (args, ctx) => {
      if (!client || !agent) return ctx.ui.notify(NOT_ATTACHED, 'info')
      const c = client
      if (!thread) return ctx.ui.notify('languid: this thread starts with your first message; send one, then rename it', 'info')
      const current = threadInfo?.title ?? ''
      const typed = args.trim() || (await ctx.ui.input('Name this thread', current))
      if (typed === undefined) return
      const title = typed.replace(/\s+/g, ' ').trim()
      if (!title) return ctx.ui.notify('languid: a thread name cannot be empty', 'warning')
      try {
        const saved = await c.renameThread(thread, title)
        if (client !== c) return
        threadInfo = {
          ...(threadInfo ?? { rkey: thread, title: '', name: '', named: false, preview: '', messages: 0, createdAt: '', updatedAt: '' }),
          title: saved.title,
          name: saved.title,
          named: true,
        }
        void refreshStatus(ctx)
        ctx.ui.notify(`languid: named this thread "${saved.title}"`, 'info')
      } catch (e: any) {
        ctx.ui.notify(`languid: could not rename the thread: ${errorText(e)}`, 'error')
      }
    },
  })

  pi.registerCommand('languid', {
    description: 'languid agent: status, or "blocks" to show its blocks',
    handler: async (args, ctx) => {
      if (!client) return ctx.ui.notify(NOT_ATTACHED, 'info')
      const info = await client.describe()
      if (args.trim() === 'blocks') {
        const text = info.blocks
          .map((b) => `## ${b.label}${b.pinned ? '' : ' (unpinned)'}\n${b.value || '(empty)'}`)
          .join('\n\n')
        return ctx.ui.notify(text, 'info')
      }
      ctx.ui.notify(
        `agent ${info.name} (${info.did})\nspace ${info.space}\nthread ${thread ?? '(starts with your first message)'}\ncomputer ${computer ?? '(any)'}${cwd ? ` in ${cwd}` : ''}\n` +
          `model ${info.model.provider}/${info.model.id}\ncomputers ${info.computers.join(', ') || 'none'}`,
        'info',
      )
    },
  })
}

const MODES = ['ask', 'auto', 'allow'] as const satisfies readonly ApprovalMode[]
const MODE_LABEL: Record<ApprovalMode, string> = { ask: 'Ask first', auto: 'Auto', allow: 'Allow all' }
const MODE_HELP: Record<ApprovalMode, string> = {
  ask: 'asks you every time.',
  auto: 'goes ahead with steps you asked for that are easy to undo, and asks you before spending money, posting, deleting, sending messages or touching secrets. Each check uses a little credit.',
  allow: 'never asks.',
}

/** Why Auto asked about a call anyway, as a line under the question. */
function autoNote(call: RecordedCall): string {
  const a = call.auto
  if (!a || a.approved) return ''
  if (a.reason === 'no_credit') return '\n(Auto needs credit; add more on Billing)'
  if (a.reason === 'hard_rule') return '\n(Auto always asks about this)'
  if (a.reason === 'error') return "\n(Auto couldn't check this one)"
  return '\n(Auto left this one to you)'
}

/** `upstream` with a model error that a sign-in would fix pointing at the command (src/connect.ts). */
function withConnectHints(upstream: AssistantMessageEventStream, modelId: string): AssistantMessageEventStream {
  const out = createAssistantMessageEventStream()
  const provider = modelId.split('/')[0]
  void (async () => {
    try {
      for await (const e of upstream) {
        const hint = e.type === 'error' ? connectHint(e.error.errorMessage ?? '', provider) : undefined
        out.push(e.type === 'error' && hint && !(e.error.errorMessage ?? '').includes(hint)
          ? { ...e, error: { ...e.error, errorMessage: `${e.error.errorMessage} Run ${hint} to sign in again.` } }
          : e)
      }
    } finally {
      out.end()
    }
  })()
  return out
}
