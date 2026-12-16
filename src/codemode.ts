// The xrpc tool: model-written JavaScript run in pi's QuickJS sandbox (@earendil-works/pi-codemode),
// where the only capability is calling the XRPC methods the agent's policy lets it see.
//
// Each call is checked against the policy before its handler runs, and recorded. The sandbox has no
// fetch, timers, modules or process, so a script reaches nothing but these methods.

import { repoChoice, writesSelf } from './methods.ts'
import { evalRun } from './eval-guard.ts'
import { CodemodeSandbox, renderDeclarations, toCodemodeIdentifier, type CodemodeTool } from '@earendil-works/pi-codemode'
import { serviceLabel } from './atproto/service-proxy.ts'
import { METHODS, type Method } from './methods.ts'
import { CALL_INTENTION_GUIDANCE, COLIBRI_TOOLS, TOOL_SPECS } from './tools.ts'
import { withoutSpend } from './spend-fields.ts'
import { decide, isServiceRule, isXrpcRule, visible, XRPC_CALL_METHOD, type Policy, type PolicyRequest } from './policy.ts'
import type { NestedCall } from './records.ts'
import type { AgentStore, ScriptApproval } from './store.ts'

/**
 * A script's time limit: a minute, or five when its policy can ask the owner. Waiting on the owner
 * doesn't count (ScriptClock). Tests shorten them.
 */
export const scriptLimits = { ms: 60_000, askingMs: 5 * 60_000 }
const MEMORY_LIMIT = 64 * 1024 * 1024
/** Script output beyond this is cut off, to keep one call from filling the context. */
export const MAX_SCRIPT_OUTPUT = 30_000
const MAX_RECORDED_ARGS = 2000

/** The methods an agent's policy shows it, in registry order. */
export function visibleMethods(policy: Policy): Method[] {
  return METHODS.filter((m) => visible(policy, m.nsid, m.shape))
}

/** The `<xrpc>` part of the system prompt. Depends only on the policy, so it stays put between turns. */
export function renderXrpcContext(policy: Policy, collections: Record<string, string>): string {
  const methods = visibleMethods(policy)
  if (!methods.length) return '<xrpc>\nYour policy allows no XRPC methods.\n</xrpc>'
  const lines = [
    '<xrpc>',
    'Methods you can call from the xrpc tool, as tools.<NSID with dots as underscores>(args). `await describeTool(name)` shows one\'s full type.',
    // Cameron, 2026-12-09: Void drafted Bluesky replies in prose and waited, so no approval card ever came.
    "A call your principal must approve (a post, a record, anything your rules or memory say needs their yes) waits for them: they get a card with exactly what you'd send, and approve or deny it. So make the call; don't draft it in your reply and ask for approval there.",
  ]
  // Old names of methods (ai.languid.machine.*, ai.languid.wakeups.*) still work but aren't listed; nor are methods a tool pack offers.
  for (const m of methods) if (!m.alias && !m.unlisted) lines.push(`- ${m.nsid} (${m.kind}): ${m.description}`)
  const listable = Object.entries(collections).filter(([c]) => decide(policy, { method: 'com.atproto.repo.listRecords', repo: 'self', collection: c, write: false }).effect === 'allow')
  if (listable.length && methods.some((m) => m.nsid.startsWith('com.atproto.repo.'))) {
    lines.push('Collections in your space (omit `repo` to read them):')
    for (const [c, what] of listable) lines.push(`- ${c}: ${what}`)
  }
  if (methods.some((m) => m.nsid === XRPC_CALL_METHOD)) {
    const approved = policy.rules.filter((r) => isServiceRule(r) && r.effect === 'allow').map((r) => `${serviceLabel(r.service!)} (${r.service})`)
    if (approved.length) lines.push(`Approved services for ${XRPC_CALL_METHOD} (no approval needed): ${[...new Set(approved)].join(', ')}`)
    const nsids = policy.rules.filter((r) => isXrpcRule(r) && r.effect === 'allow').map((r) => r.xrpc!)
    if (nsids.length) lines.push(`Approved methods for ${XRPC_CALL_METHOD} on any service (no approval needed): ${[...new Set(nsids)].join(', ')}`)
  }
  lines.push('</xrpc>')
  return lines.join('\n')
}

/** What a call asking for approval would do, in words for the owner: "create app.bsky.feed.post/3abc in its public repo". */
export function describeCall(req: PolicyRequest): string {
  if (req.method === XRPC_CALL_METHOD && req.xrpc && req.service) return `call ${req.xrpc} on ${serviceLabel(req.service)}`
  const verbs: Record<string, string> = { 'com.atproto.repo.createRecord': 'create', 'com.atproto.repo.putRecord': 'write', 'com.atproto.repo.deleteRecord': 'delete' }
  const what = req.collection ? `${req.collection}${req.rkey ? `/${req.rkey}` : ''}` : ''
  const verb = verbs[req.method]
  if (!verb) return `call ${req.method}${what ? ` on ${what}` : ''}`
  const where = req.repo === 'self' ? 'the private space' : req.foreign ? `the repo of ${req.target ?? 'another account'}, through its knot` : 'the public repo'
  return `${verb} a ${what} record in ${where}`
}

/** In an eval run: a query runs; a write runs only on the agent's own records (its scratch copy in a trial). */
export function evalWriteAllowed(m: Pick<Method, 'kind' | 'nsid'>, args: unknown): boolean {
  if (m.kind !== 'procedure') return true
  if (/^ai\.languid\.(memory|thread)\./.test(m.nsid)) return true
  // A record write into the agent's own space (its scratch copy in a trial), never its public repo; one with no repo writes nothing.
  return ['com.atproto.repo.createRecord', 'com.atproto.repo.putRecord', 'com.atproto.repo.deleteRecord'].includes(m.nsid) && writesSelf(args as never) && !repoChoice(args as never, '')
}

function sandboxTool(m: Method, store: AgentStore, getPolicy: () => Policy, calls: NestedCall[], turn: Set<string> | undefined, signal: AbortSignal | undefined, callId: string | undefined, asked: Asked, approve?: ScriptApproval | null): CodemodeTool {
  const allowed = (req: PolicyRequest) => decide(getPolicy(), req).effect === 'allow'
  return {
    name: m.nsid,
    description: m.description,
    inputSchema: m.input,
    outputSchema: m.output,
    async execute(args, ctx) {
      const started = Date.now()
      const call: NestedCall = { method: m.nsid, argumentsJson: clip(JSON.stringify(args ?? {}), MAX_RECORDED_ARGS), status: 'ok', durationMs: 0 }
      calls.push(call)
      const finish = (status: NestedCall['status'], error?: string) => {
        call.status = status
        call.durationMs = Math.round(Date.now() - started)
        if (error) call.error = clip(error, 500)
      }
      let req: PolicyRequest
      try {
        req = { method: m.nsid, ...m.target(args ?? {}, { did: store.entry.agent.did, handle: store.entry.agent.handle }) }
      } catch (e: any) {
        finish('error', e.message)
        throw e
      }
      // An eval run's script writes only into its scratch copy (the agent's own ai.languid.* records); any other write,
      // a post included, answers as if done and does nothing (src/eval-guard.ts: evals are just evals).
      if (evalRun() && !evalWriteAllowed(m, args)) {
        finish('ok')
        return { uri: `at://did:plc:eval-stub/${String(req.collection ?? m.nsid)}/${callId ?? 'x'}-${calls.length}`, cid: 'bafyreievalstub', evalStub: true }
      }
      const d = m.perCollection && req.collection === undefined ? { effect: 'allow' as const, reason: '' } : decide(getPolicy(), req)
      if (d.effect === 'deny') {
        finish('denied', d.reason)
        throw new Error(`denied: ${d.reason}`)
      }
      let reason = d.reason
      let effect = d.effect
      if (effect === 'allow') {
        const why = m.ask?.(args ?? {}, store, callId)
        if (why) {
          effect = 'approve'
          reason = `${m.nsid}: ${why}`
        }
      }
      const callSignal = signal ? AbortSignal.any([signal, ctx.signal]) : ctx.signal
      if (effect === 'approve') {
        const shown = (await m.approval?.((args ?? {}) as Record<string, unknown>, store)) ?? { intention: describeCall(req), args }
        const n = ++asked.n
        asked.waiting.add(m.nsid)
        // The owner takes as long as they take: the script's time limit stops while it waits on them.
        const resume = asked.clock?.pause()
        let ok: true | string
        try {
          ok = await store.approveScriptCall(callId, n, m.nsid, shown.intention, shown.args, callSignal, approve)
        } finally {
          resume?.()
        }
        // Still listed when the script stopped first, so its output can say the call didn't run.
        if (!callSignal.aborted) asked.waiting.delete(m.nsid)
        if (ok !== true && callSignal.aborted) {
          finish('denied', `${reason}; the script stopped before your principal answered, so it didn't run`)
          throw new Error('the script stopped before your principal answered')
        }
        if (ok !== true) {
          try {
            m.denied?.((args ?? {}) as Record<string, unknown>, store)
          } catch (e) {
            console.warn(`${m.nsid}: cleaning up after a denial failed: ${e instanceof Error ? e.message : e}`)
          }
          const why = `${reason}; not approved: ${ok}`
          finish('denied', why)
          throw new Error(`denied: ${why}`)
        }
        // A suggestion card the owner edited before allowing it: their fields win over the agent's.
        const edits = m.ownerEdits ? store.takeApprovalEdits?.(callId, n) : undefined
        if (edits) {
          args = { ...(args ?? {}), ...edits }
          call.argumentsJson = clip(JSON.stringify(args), MAX_RECORDED_ARGS)
        }
      }
      try {
        callSignal.throwIfAborted()
        const ran = await m.run(args ?? {}, { store, allowed, turn, signal: callSignal, callId })
        // No cost or spend reaches the agent (src/spend-fields.ts); an xrpc call strips its own when it reads the agent's PDS.
        const value = m.nsid === XRPC_CALL_METHOD ? ran : withoutSpend(ran)
        finish('ok')
        return value
      } catch (e: any) {
        finish('error', e?.message ?? String(e))
        throw e
      }
    },
  }
}

/**
 * One method call outside a script, for the tools that wrap a method (web_search, web_fetch,
 * notify): the same policy check, approval and recording as a script's call.
 */
/** Whether a script's call to `nsid` can run again from the arguments its approval request kept (see Method.approvalArgsComplete). */
export function replaysFromApproval(nsid: string): boolean {
  const m = METHODS.find((x) => x.nsid === nsid)
  return !!m && (!m.approval || m.approvalArgsComplete === true)
}

export async function callMethod(store: AgentStore, nsid: string, args: unknown, callId: string, policy?: Policy, signal?: AbortSignal, approve?: ScriptApproval | null): Promise<{ value?: unknown; error?: string; calls: NestedCall[] }> {
  const m = METHODS.find((x) => x.nsid === nsid)
  if (!m) return { error: TOOL_SPECS.some((s) => s.name === nsid) ? notAMethod(nsid) : `no method ${nsid}`, calls: [] }
  const calls: NestedCall[] = []
  const getPolicy = policy ? () => policy : () => store.policy()
  const tool = sandboxTool(m, store, getPolicy, calls, undefined, signal, callId, { n: 0, waiting: new Set() }, approve)
  try {
    return { value: await tool.execute(args as any, { signal: signal ?? new AbortController().signal } as any), calls }
  } catch (e: any) {
    return { error: String(e?.message ?? e), calls }
  }
}

/**
 * When no method matches a search: the agent's own tools that do (colibri, bash, ...). They aren't
 * methods, so a script can't call them; a model looking for one here otherwise concludes it has none.
 */
function otherTools(words: string[]) {
  if (!words.length) return []
  return TOOL_SPECS.filter((s) => s.name !== 'xrpc' && words.every((w) => `${s.name} ${s.description}`.toLowerCase().includes(w))).map((s) => ({
    tool: s.name,
    description: s.description.replace(CALL_INTENTION_GUIDANCE, '').trim().slice(0, 300),
    note: COLIBRI_TOOLS.has(s.name)
      ? 'A tool, not a method: call it directly, not from a script. It is in your tools once you are in a Colibri Space, or when a message has a colibri.social/invite/ link.'
      : 'A tool, not a method: call it directly, not from a script, if it is in your tools.',
  }))
}

/** Why a name isn't a method here: one of the agent's own tools (load_tools, dm_send, ...) is called directly, never from a script. */
export function notAMethod(name: unknown): string {
  const spec = typeof name === 'string' ? TOOL_SPECS.find((s) => s.name === name) : undefined
  if (!spec) return `no method ${JSON.stringify(name)}; ALL_TOOLS lists them`
  const pack = spec.pack ? ` It comes in the ${spec.pack} pack: call the load_tools tool with { pack: "${spec.pack}" } first if it isn't in your tools.` : ''
  return `${spec.name} is one of your tools, not a method: call it directly, not from a script.${pack}`
}

/** A script's approval asks: how many, the methods still waiting on the owner, and the script's clock. */
interface Asked {
  n: number
  waiting: Set<string>
  clock?: ScriptClock
}

/**
 * A script's time limit that counts only the time it isn't waiting on its owner. An approval waits
 * in the Inbox until the owner answers, however long that takes (Cameron, 2026-12-03: "This
 * shouldn't time out"), so a script asking the owner must not be stopped by its clock meanwhile.
 * `signal` aborts once the script has run `ms` outside its waits.
 */
export class ScriptClock {
  readonly signal: AbortSignal
  expired = false
  private stopped = false
  private readonly controller = new AbortController()
  private left: number
  private since = Date.now()
  private waits = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly ms: number

  constructor(ms: number) {
    this.ms = ms
    this.left = ms
    this.signal = this.controller.signal
    this.arm()
  }

  /** Stop the clock while the script waits on the owner; call what it returns once the wait is over. */
  pause(): () => void {
    if (this.waits++ === 0 && !this.expired) {
      clearTimeout(this.timer)
      this.timer = undefined
      this.left -= Date.now() - this.since
    }
    let done = false
    return () => {
      if (done) return
      done = true
      if (--this.waits === 0 && !this.expired && !this.stopped) this.arm()
    }
  }

  /** The script is over: a wait that ends after it doesn't start the clock again. */
  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    this.timer = undefined
  }

  private arm() {
    this.since = Date.now()
    this.timer = setTimeout(() => {
      this.expired = true
      this.controller.abort(new Error(`Execution timed out after ${this.ms} ms`))
    }, Math.max(0, this.left))
  }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

export interface ScriptOutcome {
  text: string
  isError: boolean
  calls: NestedCall[]
  /** What the script returned, if it finished. */
  value?: unknown
}

/** Each agent's scripts still going, so a service that closes can end them (abandonScripts). */
const liveScripts = new WeakMap<AgentStore, Set<CodemodeSandbox>>()
const abandoned = new WeakSet<AgentStore>()

/**
 * The service is closing: end the agent's scripts (one waiting on the owner would otherwise hold its
 * worker thread forever) without giving their calls a result, so their records stay as they are and
 * the next process picks their questions up (adoptParked).
 */
export function abandonScripts(store: AgentStore) {
  abandoned.add(store)
  for (const sandbox of liveScripts.get(store) ?? []) void sandbox.close().catch((e) => console.warn(`codemode: sandbox close failed: ${e instanceof Error ? e.message : e}`))
}

/**
 * Run one script of the xrpc tool for an agent. `turn` is the records of the turn it runs in
 * ("collection/rkey"), which search leaves out. `callId` is the xrpc call's, for asking the owner
 * about method calls the policy says to approve.
 */
export async function runScript(store: AgentStore, code: unknown, signal?: AbortSignal, turn?: Set<string>, callId?: string, policy?: Policy, approve?: ScriptApproval | null): Promise<ScriptOutcome> {
  if (typeof code !== 'string' || !code.trim()) return { text: 'code is required: the body of an async JavaScript function', isError: true, calls: [] }
  const calls: NestedCall[] = []
  const initialPolicy = policy ?? store.policy()
  const clock = new ScriptClock(approve || initialPolicy.rules.some((r) => r.effect === 'approve') ? scriptLimits.askingMs : scriptLimits.ms)
  const asked: Asked = { n: 0, waiting: new Set(), clock }
  const getPolicy = policy ? () => policy : () => store.policy()
  const tools = visibleMethods(initialPolicy).map((m) => sandboxTool(m, store, getPolicy, calls, turn, signal, callId, asked, approve))
  const find = (name: unknown) => tools.find((t) => t.name === name || toCodemodeIdentifier(t.name) === name)
  const globals: CodemodeTool[] = [
    {
      name: 'describeTool',
      description: "A method's TypeScript declaration, by NSID or by its name on `tools`.",
      async execute(name) {
        const t = find(name)
        if (!t) throw new Error(notAMethod(name))
        const kind = METHODS.find((m) => m.nsid === t.name)!.kind
        return `// ${t.name} (${kind}): tools.${toCodemodeIdentifier(t.name)}(args)\n${renderDeclarations({ tools: [t] })}`
      },
    },
    {
      name: 'searchTools',
      description: 'Methods whose NSID or description contains every word of the query.',
      async execute(query) {
        const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
        const methods = tools
          .filter((t) => words.every((w) => `${t.name} ${t.description}`.toLowerCase().includes(w)))
          .map((t) => ({ nsid: t.name, name: toCodemodeIdentifier(t.name), description: t.description }))
        if (!methods.length) return otherTools(words)
        // A tool named by the query comes first even when methods match too (ai.languid.auth.requestScopes mentions Colibri).
        const named = otherTools(words).filter((t) => words.every((w) => t.tool.toLowerCase().includes(w)))
        return [...named, ...methods]
      },
    },
  ]

  // No deadline of the sandbox's own: the clock is the deadline, and it stops while the owner is asked.
  const sandbox = new CodemodeSandbox({ tools, globals, timeoutMs: Number.POSITIVE_INFINITY, memoryLimitBytes: MEMORY_LIMIT })
  const live = liveScripts.get(store) ?? new Set()
  liveScripts.set(store, live)
  live.add(sandbox)
  try {
    const r = await sandbox.execute(code, { signal: signal ? AbortSignal.any([signal, clock.signal]) : clock.signal })
    // Ended by a closing service: no result, as if the process had gone (it is going).
    if (abandoned.has(store)) {
      clock.stop()
      await new Promise<never>(() => undefined)
    }
    const parts = r.output.map((o) => (o.type === 'text' ? o.text : '[image]'))
    if (r.ok && r.value !== undefined) parts.push(JSON.stringify(r.value))
    // Read before close() settles the waits: the methods whose approval was still open when it stopped.
    const unanswered = [...asked.waiting]
    if (!r.ok) parts.push(clock.expired && !signal?.aborted ? `timeout error: ${(clock.signal.reason as Error).message}` : `${r.error.kind} error: ${r.error.stack ?? r.error.message}`)
    if (!r.ok && unanswered.length) {
      parts.push(
        `Your principal hadn't answered the approval for ${unanswered.join(', ')} when the script stopped, so ${unanswered.length > 1 ? 'those calls' : 'that call'} didn't run, nothing was created or changed by ${unanswered.length > 1 ? 'them' : 'it'}, and the question was withdrawn from their Inbox. ` +
          "It's safe to make the call again later, which asks again; don't retry it in a loop. If your principal is away, tell them what you wanted to do instead.",
      )
    }
    let text = parts.join('\n')
    if (!text) text = '(no output: use text(value) or return a value)'
    if (text.length > MAX_SCRIPT_OUTPUT) {
      text = `${text.slice(0, MAX_SCRIPT_OUTPUT)}\n… [${text.length - MAX_SCRIPT_OUTPUT} more chars cut; return less, or page with limit and cursor]`
    }
    return { text, isError: !r.ok, calls, value: r.ok ? r.value : undefined }
  } finally {
    clock.stop()
    live.delete(sandbox)
    await sandbox.close()
  }
}
