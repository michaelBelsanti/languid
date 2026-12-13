/**
 * "Always allow, when you keep saying yes" (Cameron, 2026-12-13): a request whose always rule the owner has
 * allowed again and again offers Always allow first. The count is the owner's own answers (ai.languid.tool.approval,
 * approved) to earlier requests with the same rule on the agent: Auto's approvals, Allow all and standing rules
 * write no answer, so only the owner's yes counts. The service works it out; clients only draw it.
 */
import type { ApprovalRequest, AutoAsked, ToolApproval } from './records.ts'

type AlwaysRule = NonNullable<ApprovalRequest['always']>

/** From this many earlier yeses, Always allow is the card's first button. */
export const SUGGEST_ALWAYS_AFTER = 3
/** Yeses older than this don't count. */
export const ALLOWED_BEFORE_MS = 30 * 24 * 60 * 60_000

type Asked = { tool: string; computer?: string; always?: AlwaysRule }
type Rec<T> = { uri: string; rkey: string; value: T }

/** One key per rule Always allow would save: the same key, the same rule. Undefined when there's none to save. */
export function ruleKey(a: Asked): string | undefined {
  const r = a.always
  if (!r) return undefined
  if (r.xrpc) return `xrpc ${r.xrpc}`
  if (r.domain) return `domain ${r.domain}`
  if (r.service) return `service ${r.service}`
  if (r.mcp) return `mcp ${a.tool}`
  // A computer tool: the tool on that computer, and for bash its command's leading words.
  return a.computer ? `computer ${a.computer}\u0000${a.tool}\u0000${r.command ?? ''}` : undefined
}

/**
 * How many times, in the last 30 days, the owner (one of `owners`) said yes to a request with the same rule as `ask`.
 * Reads only what the store holds in memory: its requests and the approvers' answers.
 */
export function allowedBefore(ask: Asked, requests: readonly Rec<ApprovalRequest>[], answers: readonly Rec<ToolApproval>[], owners: readonly string[], at = Date.now()): number {
  const key = ruleKey(ask)
  if (!key) return 0
  const byRkey = new Map(requests.map((r) => [r.rkey, r]))
  let n = 0
  for (const a of answers) {
    if (!a.value.approved || !owners.includes(a.value.by) || a.value.elicitation) continue
    const t = Date.parse(a.value.createdAt)
    if (!(t <= at && at - t < ALLOWED_BEFORE_MS)) continue
    const req = byRkey.get(a.rkey)
    if (!req || a.value.request?.uri !== req.uri) continue
    if (ruleKey(req.value) === key) n++
  }
  return n
}

/** Whether a card offers Always allow first: it has a rule to save, and the owner has said yes to it often enough. */
export const suggestsAlways = (a: { allowedBefore?: number }, hasRule: boolean) => hasRule && (a.allowedBefore ?? 0) >= SUGGEST_ALWAYS_AFTER

/** The card's tag: "Allowed 4 times". */
export const allowedTag = (n: number) => `Allowed ${n} time${n === 1 ? '' : 's'}`

/** What a request keeps of Auto's verdict: names only, never the request or arguments. */
export function autoAsked(v: { reason: string; rule?: string; reversible?: string; covered?: string } | undefined): AutoAsked | undefined {
  if (!v) return undefined
  return { reason: v.reason, ...(v.rule ? { rule: v.rule } : {}), ...(v.reversible ? { reversible: v.reversible } : {}), ...(v.covered ? { covered: v.covered } : {}) }
}

/**
 * The ops line for the owner's answer to a request Auto sent them (kind auto_approval): the answer, the tool and
 * Auto's reason. "answered approved bash reason=hard_rule:install". Names only, as opsMessage in auto-approve.ts.
 */
export function autoAnswerLine(tool: string, auto: AutoAsked, approved: boolean, always = false): string {
  return [
    `answered ${approved ? 'approved' : 'denied'} ${tool}`,
    `reason=${auto.reason}${auto.rule ? `:${auto.rule}` : ''}`,
    ...(auto.reversible ? [`reversible=${auto.reversible}`] : []),
    ...(auto.covered ? [`covered=${auto.covered}`] : []),
    ...(always ? ['always'] : []),
  ].join(' ')
}
