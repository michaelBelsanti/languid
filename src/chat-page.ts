// Real-time chat page, transcript items, tool call summaries, approvals, and model picker HTML.

import { approvalModes } from './app-view.ts'
import { REX_DIALOG, REX_WARNING } from './rex-ui.ts'
import { SPEEDS_SHOWN } from './speed.ts'
import { diffLines, diffWordsWithSpace } from 'diff'
import { ATTACH_FILE, ATTACH_TRAY } from './attachments.ts'
import type { ChannelPost } from './channel-post.ts'
import { machineCardHtml, machineLineHtml, toHtml, type CardNode, type MachineCardContext, type MachineLine } from './machine-card.ts'
import { changeCardHtml } from './change-card.ts'
import { allowedTag, suggestsAlways } from './always-suggest.ts'
import { CONNECTION_SHOWN, CONNECTIONS, type Connection, HOUSE_LABEL, makerOf, RECENT_SHOWN } from './model-groups.ts'
import type { RunErrorView } from './run-error.ts'
import { cardOf, REQUEST_SCOPES, scopeChangeView, scopeQuestion } from './scope-change.ts'
import { errorHead } from './tool-failures.ts'
import { XRPC_CALL, xrpcCallView, xrpcCallWhere, type XrpcCallView } from './xrpc-view.ts'
import {
  AGENT_ONLY_OUTPUT,
  APP_AGENT,
  APP_LIST,
  APP_RAIL,
  ICON_ARCHIVE,
  ICON_CARET,
  ICON_CHECK,
  ICON_CHEVRON,
  ICON_COMPUTER,
  ICON_COPY,
  ICON_DOWN,
  ICON_FEEDBACK,
  ICON_IMAGE,
  ICON_INBOX,
  ICON_MIC,
  ICON_MODEL,
  ICON_PANEL,
  ICON_PLUS,
  ICON_RENAME,
  ICON_RUN_END,
  ICON_SEARCH,
  ICON_SENT,
  ICON_SHIELD,
  ICON_STOP,
  ICON_UP,
  NAV_GEAR,
  NAV_MENU,
  RULE_WORDS,
  TOOL_LABEL,
  VERDICT_ICONS,
  WORK_CHEVRON,
  WORK_ICON,
  agentAskLabel,
  agentBase,
  esc,
  feedbackHref,
  workingLabel,
  type Page,
  GRADE_ARC,
  GRADE_FAIL,
  GRADE_PASS,
} from './web-assets.ts'
import { channelIcon } from './channel-icons.ts'
import { CHAT_JS_HREF, } from './web-scripts.ts'
import { page } from './web.ts'

export { AGENT_ONLY_OUTPUT, ICON_ARCHIVE, TOOL_LABEL, VERDICT_ICONS }

// ---- chat ------------------------------------------------------------------

/** One tool call in a chat transcript, with its result once there is one. */
export interface ChatCall {
  id: string
  tool: string
  arguments: string
  computer?: string
  output?: string
  isError?: boolean
  activity?: 'running' | 'awaiting'
}

/** A thread as the chat page shows it: user turns, and assistant turns with their tool calls. */
export type ChatItem =
  | {
      role: 'user'
      text: string
      at: string
      from?: string
      /** URLs of the images sent with it. */
      images?: string[]
      /** A task's result, woken into the thread that started it (docs/agents.md). */
      task?: { thread: string; title: string; outcome: 'finished' | 'stopped' | 'failed'; reply: string; why?: string }
      /** It came from a chat app: the post, drawn as that app's post. */
      channel?: ChannelPost
    }
  | { role: 'assistant'; text: string; at: string; /** How the turn failed, in plain words (src/run-error.ts). */ error?: RunErrorView; calls: ChatCall[]; rkey?: string }

export interface ChatView {
  agent: string
  /** The signed-in account's DID the page was made for: its calls send it back, so a switch in another tab is caught. */
  viewer?: string
  /** It runs as the signed-in owner's own account (isOwnAccountAgent). */
  you?: boolean
  /** What it's called: its display name, or (unset) its name. */
  displayName?: string
  handle: string
  model: string
  /** Models the service can call, for the picker. */
  models: { provider: string; id: string; name: string; cost?: { input: number; output: number }; connection?: Connection; /** It takes images. */ image?: boolean; /** Reasoning levels it supports, for models that reason. */ levels?: string[]; /** Its price on Slow (src/speed.ts), when it can run slow. */ slow?: { input: number; output: number }; /** Languid's Slow pick: listed only on Slow. */ slowOnly?: boolean }[]
  /** How hard the shown model reasons in this thread (pi's thinking level). */
  reasoning?: string
  /** Languid's Slow picks (owners.ts SLOW_HOUSE), listed up top only under Slow. */
  slowPicks?: string[]
  /** Fast or Slow (src/speed.ts): the thread's, or on Home the agent's. */
  speed?: 'fast' | 'slow'
  /** A Slow turn waits at Sail for compute: what the thread shows (src/speed.ts WAITING_SHOWN). */
  waiting?: { label: string; tag: string }
  /** This owner's favorites, shared across agents and browsers. Values are provider/model IDs. */
  favoriteModels?: string[]
  /** The models Languid picks (LANGUID_HOUSE_MODELS), first in the picker. */
  houseModels?: string[]
  /** The service can transcribe speech, so the composer shows its mic. */
  voice?: boolean
  /** Auto approvals (src/auto-approve.ts): on, or off because the owner is out of credit. */
  autoApproval?: 'on' | 'no_credit'
  /** Someone outside Languid writes in this thread (src/thread-origin.ts): its runs never go on Allow all (Auto instead). */
  outside?: boolean
  /** Models this owner picked lately, newest first. Values are provider/model IDs. */
  recentModels?: string[]
  /** Tools that run on a computer without asking: its ai.languid.computer.permissions records. */
  alwaysAllowed?: { computer: string; tool: string }[]
  /** The agent's permissions mode (its config's approval); absent, ask. */
  approval?: 'ask' | 'allow' | 'auto'
  computers: { name: string; online: boolean }[]
  /** Owner only. An empty list can gain jobs after the next turn, without reloading. */
  rexJobs?: Array<{ job: string; computer: string; label: string; interactive: boolean; running: boolean }>
  messengerThreads?: { rkey: string; name: string; awaiting?: boolean; working: boolean }[]
  threads: { rkey: string; title: string; name: string; preview: string; updatedAt: string; awaiting?: boolean }[]
  /** No threads yet, even archived ones. A legacy welcome link may supply an unsent draft. */
  firstChat?: boolean
  firstDraft?: string
  /** The thread shown, or undefined for a new one. */
  thread?: string
  items: ChatItem[]
  /** Items left out from the start of a long thread. */
  hidden: number
  /** The thread's last run was cut off by a restart, with calls that never finished: chat.js can pick it up. 'pending': the service is about to resume it on its own. */
  interrupted?: boolean | 'pending'
  /** The final failed turn still has an unanswered message or unseen results. */
  retry?: boolean
  /** Tasks started in this thread whose results haven't come back yet: the page waits for them. */
  tasks?: number
  /** A run still going on this thread: render its calls and approvals, then poll from `since`. */
  run?: { id: string; since: number; calls?: ChatCall[]; approvals: { id: string; tool: string; arguments: string; computer?: string; always?: { command?: string; service?: string; domain?: string; mcp?: boolean }; mcp?: { server: string; tool: string; where: string; local?: boolean } }[] }
  /** Another run of this agent's, on another thread. */
  budget?: { budgetUsd: number; spentUsd: number }
  /** How Machine cards and lines show times, models and cost (src/machine-card.ts). */
  machineCard?: MachineCardContext
  /** Machines set up from this thread, each shown after the call it came from. */
  machineLines?: MachineLine[]
  /** What this thread's runs have cost in credit, for the details panel. */
  spentUsd?: number
  /** The agent's MCP servers, for the details panel: its name, and whether the owner needs to sign in to it. */
  tools?: { slug: string; name: string; signedOut?: boolean }[]
  /** Grading is on for this agent (src/grading.ts): each reply's results against its evals, by the reply's rkey. */
  grades?: ChatGrades
}

/** A thread's graded replies, by the reply's message rkey, and the reply still being graded. */
export interface ChatGrades {
  marks: Record<string, GradeMark>
  pending?: string
}

/** One reply graded: each grader by its one line, passed or not (src/grading.ts Grade). */
export interface GradeMark {
  /**
   * In the judge's order. `text`: the grader's whole line, on hover; `href`: its page. A grade from before graders
   * may carry `item`, one item of an eval graded item by item, shown under the eval's title.
   */
  results: { title: string; item?: string; passed: boolean; text?: string; href?: string }[]
  /** The graders that didn't come up in this turn: left out of the list and the score, counted in one line that opens. */
  na?: { title: string; text?: string; href?: string }[]
  /** Not graded, and why ("No graders on"): the service decides, the margin shows a quiet tag. `href`: where to fix it. */
  skipped?: string
  href?: string
  /** The words of `href`'s link ("New grader"), else `skipped`. */
  link?: string
  /**
   * "No graders on" with graders off (Cameron, 2026-12-16: "a little button to enable them in the thread view"): the
   * owner ticks which to turn on, all ticked, and posts them to `action` (the Evals page's form). `key`: "author:rkey".
   */
  enable?: { action: string; thread: string; graders: { key: string; title: string; text?: string }[] }
}

/** A grade's lines as drawn: a grader with its mark, or (an old grade) an eval's name over its items. */
export type GradeRow = { text: string; group: true } | { text: string; passed: boolean; item?: true; full?: string; href?: string }

/** The rows and score of a grade: what gradeHtml draws. */
export function gradeRows(mark: GradeMark): { rows: GradeRow[]; passed: number; of: number; pct?: number; failed: boolean; label: string; na: NonNullable<GradeMark['na']> } {
  const rows: GradeRow[] = []
  let group: string | undefined
  for (const r of mark.results) {
    if (!r.item) {
      group = undefined
      rows.push({ text: r.title, passed: r.passed, ...(r.text && r.text !== r.title ? { full: r.text } : {}), ...(r.href ? { href: r.href } : {}) })
      continue
    }
    if (group !== r.title) rows.push({ text: (group = r.title), group: true })
    rows.push({ text: r.item, passed: r.passed, item: true })
  }
  const of = mark.results.length
  const passed = mark.results.filter((r) => r.passed).length
  return {
    rows,
    passed,
    of,
    ...(of ? { pct: Math.round((100 * passed) / of) } : {}),
    failed: passed < of,
    label: of ? `Evals ${passed} of ${of} passed` : 'Evals: none applied',
    na: mark.na ?? [],
  }
}

/** A grader's line in a list: its mark and its name, linked to its page, the whole line on hover. */
function graderLi(r: Extract<GradeRow, { passed: boolean }>): string {
  const name = r.href ? `<a class="g-name" href="${esc(r.href)}">${esc(r.text)}</a>` : `<span class="g-name">${esc(r.text)}</span>`
  return `<li class="${r.passed ? 'pass' : 'fail'}${r.item ? ' g-item' : ''}" title="${esc(r.full ?? r.text)}"><span class="g-mark" role="img" aria-label="${r.passed ? 'passed' : 'failed'}">${r.passed ? GRADE_PASS : GRADE_FAIL}</span>${name}</li>`
}

/** "N checks not applicable", opening to the graders it counts. */
function naHtml(na: NonNullable<GradeMark['na']>): string {
  if (!na.length) return ''
  const li = na.map((x) => `<li title="${esc(x.text ?? x.title)}">${x.href ? `<a class="g-name" href="${esc(x.href)}">${esc(x.title)}</a>` : `<span class="g-name">${esc(x.title)}</span>`}</li>`).join('')
  return `<details class="g-na"><summary>${na.length} ${na.length === 1 ? 'check' : 'checks'} not applicable</summary><ul>${li}</ul></details>`
}

/**
 * A reply's grade, for its feedback row (Cameron, 2026-12-14): beside the reply on a wide screen, the margin list
 * (each grader on one line with its mark, the whole line on hover, "N checks not applicable" opening to them); in the
 * row otherwise, a tag with the share passed ("67%") that opens the same list, a popover anchored to it, a sheet on a
 * phone. Pending: an arc. The chat puts this markup in as the service draws it (gradeView), as it comes.
 */
/** "Turn on N graders": the off graders, each ticked, and the one filled button. */
const turnOnLabel = (n: number) => `Turn on ${n} ${n === 1 ? 'grader' : 'graders'}`
function enableForm(e: NonNullable<GradeMark['enable']>): string {
  const li = e.graders.map((g) => `<li title="${esc(g.text ?? g.title)}"><label><input type="checkbox" name="grader" value="${esc(g.key)}" checked><span class="g-name">${esc(g.title)}</span></label></li>`).join('')
  return (
    `<form method="post" action="${esc(e.action)}" class="g-enable">` +
    `<input type="hidden" name="action" value="graders-on"><input type="hidden" name="thread" value="${esc(e.thread)}">` +
    `<ul>${li}</ul><button type="submit" class="k-primary small">Turn on</button></form>`
  )
}

export function gradeHtml(mark: GradeMark | 'pending'): string {
  if (mark === 'pending') return `<span class="grade-pop"><span class="grade-tag pending" aria-hidden="true">${GRADE_ARC}</span></span>`
  if (mark.enable?.graders.length) {
    const label = turnOnLabel(mark.enable.graders.length)
    return (
      `<span class="grade-pop">` +
      `<button type="button" class="grade-tag" aria-haspopup="dialog" aria-expanded="false" data-grade-open>${label}</button>` +
      `<span class="grade-panel" role="dialog" aria-label="${esc(label)}" tabindex="-1" hidden>` +
      `<span class="gp-head"><span class="g-label">Not graded</span>` +
      `<button type="button" class="gp-x" data-grade-close aria-label="Close">${GRADE_FAIL}</button></span>` +
      `<span class="grades gp-list">${enableForm(mark.enable)}</span>` +
      `</span></span>`
    )
  }
  if (mark.skipped && mark.href && mark.link) return `<span class="grade-pop"><a class="grade-tag skipped" href="${esc(mark.href)}" title="${esc(mark.skipped)}">${esc(mark.link)}</a></span>`
  if (mark.skipped) return `<span class="grade-pop"><span class="grade-tag skipped" title="${esc(mark.skipped)}">Not graded</span></span>`
  const { passed, of, failed, label, na, pct, rows } = gradeRows(mark)
  const score = of ? `${pct}%` : 'n/a'
  return (
    `<span class="grade-pop">` +
    `<button type="button" class="grade-tag${failed ? ' some-failed' : ''}" aria-label="${esc(label)}" aria-haspopup="dialog" aria-expanded="false" data-grade-open>${of ? (failed ? GRADE_FAIL : GRADE_PASS) : ''}${score}</button>` +
    `<span class="grade-panel" role="dialog" aria-label="Evals" tabindex="-1" hidden>` +
    `<span class="gp-head"><span class="g-label">Evals</span><span class="gp-score">${of ? `${passed} of ${of} passed` : 'None applied'}</span>` +
    `<button type="button" class="gp-x" data-grade-close aria-label="Close">${GRADE_FAIL}</button></span>` +
    `<span class="grades gp-list">${listHtml(rows, na)}</span>` +
    `</span></span>`
  )
}

const listHtml = (rows: GradeRow[], na: NonNullable<GradeMark['na']>) => {
  const lis = rows.map((r) => ('group' in r ? `<li class="g-group" title="${esc(r.text)}">${esc(r.text)}</li>` : graderLi(r))).join('')
  return (lis ? `<ul>${lis}</ul>` : '') + naHtml(na)
}

/**
 * A reply's grade in the right margin on a wide screen, its top at the reply's first line (Cameron, 2026-12-14: "make
 * the evals box top align with the text"): put just before the reply, taking no room in the column.
 */
export function gradeMarginHtml(message: string, mark: GradeMark | 'pending'): string {
  const at = (inner: string) => `<div class="grade-at" data-message="${esc(message)}">${inner}</div>`
  if (mark === 'pending') return at(`<div class="grades pending" role="status" aria-label="Grading against evals"><div class="g-head"><span class="g-label">Evals</span>${GRADE_ARC}</div></div>`)
  if (mark.enable?.graders.length)
    return at(`<div class="grades skipped"><div class="g-head"><span class="g-label">Not graded</span></div><details class="g-on"><summary>${turnOnLabel(mark.enable.graders.length)}</summary>${enableForm(mark.enable)}</details></div>`)
  if (mark.skipped) return at(`<div class="grades skipped"><div class="g-head"><span class="g-label">Evals</span></div><p class="g-skip">${mark.href ? `<a href="${esc(mark.href)}">${esc(mark.link ?? mark.skipped)}</a>` : esc(mark.skipped)}</p></div>`)
  const { of, label, na, pct, rows } = gradeRows(mark)
  return at(`<div class="grades" aria-label="${esc(label)}"><div class="g-head"><span class="g-label">Evals</span><span class="g-score">${of ? `${pct}%` : 'n/a'}</span></div>${listHtml(rows, na)}</div>`)
}

/**
 * A reply's grade for apps (ai.languid.thread.getItems): the rows and words the web's margin draws, as data, so an app
 * only lays them out. `label` is the tag ("67%", "Not graded", or the arc while `pending`).
 */
export interface AppGrade {
  pending?: true
  label: string
  /** Every grader passed (a check), or one failed (an X); absent when nothing was graded. */
  passed?: boolean
  /** The list's head: "2 of 3 passed", "None applied", or why it wasn't graded. */
  head?: string
  rows?: ({ text: string; passed: boolean; item?: true } | { text: string; group: true })[]
  /** "2 checks not applicable", and the graders it counts. */
  na?: { label: string; titles: string[] }
}

export function appGrade(mark: GradeMark | 'pending'): AppGrade {
  if (mark === 'pending') return { pending: true, label: 'Evals' }
  if (mark.skipped) return { label: 'Not graded', head: mark.enable?.graders.length ? turnOnLabel(mark.enable.graders.length) : (mark.link ?? mark.skipped) }
  const { passed, of, failed, na, pct, rows } = gradeRows(mark)
  return {
    label: of ? `${pct}%` : 'n/a',
    ...(of ? { passed: !failed } : {}),
    head: of ? `${passed} of ${of} passed` : 'None applied',
    rows: rows.map((r) => ('group' in r ? { text: r.text, group: true as const } : { text: r.text, passed: r.passed, ...(r.item ? { item: true as const } : {}) })),
    ...(na.length ? { na: { label: `${na.length} ${na.length === 1 ? 'check' : 'checks'} not applicable`, titles: na.map((x) => x.title) } } : {}),
  }
}

/** A reply's grade for the chat to put in as it comes: the reply, and the service's markup (thin clients). */
export function gradeView(message: string, mark: GradeMark | 'pending') {
  return { message, html: gradeHtml(mark), margin: gradeMarginHtml(message, mark), ...(mark === 'pending' ? { pending: true } : {}) }
}

/** pi's thinking levels, as the model picker names them. */
const REASONING_LABEL: Record<string, string> = { off: 'Off', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-high', max: 'Max' }
const REASONING_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** Clamp a thinking level to the buttons the picker renders for a model (e.g. gpt-6.3-astra has no Off). */
function clampShownReasoning(levels: string[] | undefined, level: string | undefined): string {
  const shown = (levels ?? []).filter((l) => l in REASONING_LABEL)
  if (!shown.length) return 'off'
  const want = level ?? 'off'
  if (shown.includes(want)) return want
  const at = REASONING_ORDER.indexOf(want)
  return (at >= 0 ? REASONING_ORDER.slice(at).find((l) => shown.includes(l)) ?? REASONING_ORDER.slice(0, at).reverse().find((l) => shown.includes(l)) : undefined) ?? shown[0]
}

/** Tool output shown in a transcript is cut to this many characters. */
const OUTPUT_SHOWN = 4000

/** Longest intention a call's label shows. */
const INTENTION_SHOWN = 160

const parseArgs = (args: string): Record<string, unknown> | undefined => {
  try {
    const a = JSON.parse(args)
    return a && typeof a === 'object' && !Array.isArray(a) ? a : undefined
  } catch {
    return undefined
  }
}

/**
 * The call_intention a call states (see tools.ts), on one line and cut to length; undefined for
 * calls without one, such as those recorded before tools had it. It's the agent's own words: shown
 * as a label, never in place of what the call does.
 */
export function callIntention(args: string): string | undefined {
  const v = parseArgs(args)?.call_intention
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  if (!t) return undefined
  return t.length > INTENTION_SHOWN ? `${t.slice(0, INTENTION_SHOWN - 1)}…` : t
}

/**
 * The methods an xrpc script calls, by NSID, in order and each once: `tools.app_bsky_actor_getProfile(`
 * reads as app.bsky.actor.getProfile, and a general call names its method in `nsid`. chat.js has the same.
 */
export function scriptMethods(code: string): string[] {
  const out: string[] = []
  for (const m of code.matchAll(/tools\.([a-z][a-z0-9-]*(?:_[a-zA-Z0-9-]+){2,})\s*\(|\bnsid\s*:\s*['"`]([a-zA-Z0-9.-]+)['"`]/g)) {
    const nsid = m[1] ? m[1].replace(/_/g, '.') : m[2]
    if (nsid === 'ai.languid.xrpc.call' || out.includes(nsid)) continue
    out.push(nsid)
  }
  return out
}

/** A tool call's arguments in one line: the command for bash, the path for file tools, else the JSON. */
export function callSummary(tool: string, args: string): string {
  let shown = args
  const a = parseArgs(args)
  if (a) {
    const { call_intention: _i, ...rest } = a
    if ((tool === 'bash' || tool === 'rex_run') && typeof a.command === 'string') shown = a.command
    else if (tool === 'send_message' && typeof a.text === 'string') shown = a.text
    else if (tool === 'feedback' && typeof a.text === 'string') shown = a.text
    else if (tool === 'feedback_share') shown = 'Share error reports and feedback with the Languid maintainer'
    else if (typeof a.path === 'string') shown = a.path
    else if (typeof a.label === 'string') shown = a.label
    else if (typeof a.query === 'string') shown = a.query
    else if (typeof a.url === 'string') shown = a.url
    else if ((tool === 'task' || tool === 'notify') && typeof a.title === 'string') shown = a.title
    else if (tool === 'xrpc' && typeof a.code === 'string') shown = scriptMethods(a.code).join(', ') || a.code
    else shown = JSON.stringify(rest)
  }
  shown = shown.replace(/\s+/g, ' ').trim()
  return shown.length > 120 ? `${shown.slice(0, 119)}…` : shown
}

/** What a call does, in full: the whole command for bash, else its arguments but the intention, indented. */
export function callDetail(tool: string, args: string): string {
  const a = parseArgs(args)
  if (!a) return args
  if ((tool === 'bash' || tool === 'rex_run') && typeof a.command === 'string') return a.command
  if (tool === 'send_message' && typeof a.text === 'string') return a.text
  if (tool === 'feedback' && typeof a.text === 'string') return a.text
  if (tool === 'xrpc' && typeof a.code === 'string') return a.code
  const card = tool === REQUEST_SCOPES ? cardOf(args) : undefined
  if (card) return [card.q, ...card.what, card.next, '', ...card.details].join('\n')
  const sc = tool === REQUEST_SCOPES ? scopeChangeView(args) : undefined
  if (sc) return `${sc.lines.join('\n')}${sc.reason ? `\n\nWhy: ${sc.reason}` : ''}\n\n${sc.scopes.join('\n')}`
  const x = tool === XRPC_CALL ? xrpcCallView(args) : undefined
  if (x) return `${x.nsid} · ${xrpcCallWhere(x)}${x.lines ? `\n${x.lines}` : ''}`
  if (tool === 'feedback_share') return 'Lets the Languid maintainer read this agent\'s error reports and feedback. Memory and messages stay private. Stop sharing any time in the agent\'s settings.'
  const { call_intention: _i, ...rest } = a
  // A Machine question's card fields are for the chat's card; elsewhere it reads as words.
  if (rest.kind === 'machine') {
    delete rest.kind
    delete rest.fields
  }
  // Plain values read as themselves: one alone (a URL), or one "name: value" per line. Anything nested stays JSON.
  const keys = Object.keys(rest)
  if (keys.length && keys.every((k) => ['string', 'number', 'boolean'].includes(typeof rest[k]))) {
    return keys.length === 1 ? String(rest[keys[0]]) : keys.map((k) => `${k}: ${rest[k]}`).join('\n')
  }
  return JSON.stringify(rest, null, 2)
}

const clip = (s: string) => (s.length > OUTPUT_SHOWN ? `${s.slice(0, OUTPUT_SHOWN)}\n… (${s.length - OUTPUT_SHOWN} more characters)` : s)

// ---- diffs -----------------------------------------------------------------

/**
 * One line of a diff: unchanged (' '), added ('+') or removed ('-'), as spans of text with the
 * changed words marked; or a fold ('…') standing for that many unchanged lines.
 */
export type DiffLine = [' ' | '+' | '-', [text: string, changed: boolean][]] | ['…', number]

/** What a call would do to a file, as a diff: one hunk per replacement. */
export interface FileChange {
  path: string
  hunks: DiffLine[][]
  added: number
  removed: number
}

/** Unchanged lines kept next to a change; longer runs fold. */
const DIFF_CONTEXT = 3
/** Lines longer than this aren't compared word by word. */
const WORD_DIFF_MAX = 2000

/** A removed line and the added line in its place, with the changed words marked, if enough stayed the same to be worth it. */
function wordPair(del: string, add: string): [DiffLine, DiffLine] {
  const plain: [DiffLine, DiffLine] = [['-', [[del, false]]], ['+', [[add, false]]]]
  if (del.length > WORD_DIFF_MAX || add.length > WORD_DIFF_MAX) return plain
  const parts = diffWordsWithSpace(del, add)
  const same = parts.reduce((n, p) => (p.added || p.removed ? n : n + p.value.length), 0)
  if (same < 0.4 * Math.max(del.length, add.length)) return plain
  return [
    ['-', parts.filter((p) => !p.added).map((p) => [p.value, !!p.removed])],
    ['+', parts.filter((p) => !p.removed).map((p) => [p.value, !!p.added])],
  ]
}

/** Long runs of unchanged lines fold, keeping DIFF_CONTEXT lines next to each change. */
function fold(lines: DiffLine[]): DiffLine[] {
  const out: DiffLine[] = []
  for (let i = 0; i < lines.length; ) {
    if (lines[i][0] !== ' ') {
      out.push(lines[i++])
      continue
    }
    let j = i
    while (j < lines.length && lines[j][0] === ' ') j++
    const head = i > 0 ? DIFF_CONTEXT : 0
    const tail = j < lines.length ? DIFF_CONTEXT : 0
    const hidden = j - i - head - tail
    if (hidden >= 2) out.push(...lines.slice(i, i + head), ['…', hidden], ...lines.slice(j - tail, j))
    else out.push(...lines.slice(i, j))
    i = j
  }
  return out
}

/** The lines of a text, without a split-off empty last line. */
const linesOf = (s: string) => s.replace(/\n$/, '').split('\n')

/** A line diff of two texts, removed lines before added ones, changed words marked where lines pair up. */
export function diffText(before: string, after: string): DiffLine[] {
  // Both end in a newline, so a last line without one still compares equal to itself.
  const parts = diffLines(`${before}\n`, `${after}\n`, { timeout: 200 }) ?? [
    { value: `${before}\n`, removed: true, added: false, count: 0 },
    { value: `${after}\n`, added: true, removed: false, count: 0 },
  ]
  const out: DiffLine[] = []
  let dels: string[] = []
  let adds: string[] = []
  const flush = () => {
    const pairs = dels.map((d, i) => (i < adds.length ? wordPair(d, adds[i]) : undefined))
    for (let i = 0; i < dels.length; i++) out.push(pairs[i]?.[0] ?? ['-', [[dels[i], false]]])
    for (let i = 0; i < adds.length; i++) out.push(pairs[i]?.[1] ?? ['+', [[adds[i], false]]])
    dels = []
    adds = []
  }
  for (const p of parts) {
    const lines = linesOf(p.value)
    if (p.removed) dels.push(...lines)
    else if (p.added) adds.push(...lines)
    else {
      flush()
      for (const l of lines) out.push([' ', [[l, false]]])
    }
  }
  flush()
  return fold(out)
}

/** An edit call's replacements, read as leniently as pi's edit tool reads them (a JSON string, a lone object, or legacy oldText/newText). */
function replacements(a: Record<string, unknown>): { oldText: string; newText: string }[] {
  let e: unknown = a.edits
  if (typeof e === 'string') {
    try {
      e = JSON.parse(e)
    } catch {
      e = undefined
    }
  }
  const list = (Array.isArray(e) ? e : e && typeof e === 'object' ? [e] : []).filter(
    (x): x is { oldText: string; newText: string } => !!x && typeof x.oldText === 'string' && typeof x.newText === 'string',
  )
  if (typeof a.oldText === 'string' && typeof a.newText === 'string') list.push({ oldText: a.oldText, newText: a.newText })
  return list
}

/**
 * What a file-changing call would do, as a diff: edit (and block_replace) as each replacement's
 * before and after, write as its whole content added. Undefined for other calls, and for
 * arguments that don't parse.
 */
export function callChange(tool: string, args: string): FileChange | undefined {
  const a = parseArgs(args)
  if (!a) return undefined
  let path: unknown
  let hunks: DiffLine[][]
  if (tool === 'write' && typeof a.content === 'string') {
    path = a.path
    hunks = [linesOf(a.content).map((l): DiffLine => ['+', [[l, false]]])]
  } else if (tool === 'edit' || tool === 'block_replace') {
    path = tool === 'edit' ? a.path : typeof a.label === 'string' ? `block ${a.label}` : undefined
    hunks = replacements(a).map((r) => diffText(r.oldText, r.newText))
  } else return undefined
  if (typeof path !== 'string' || !hunks.length) return undefined
  const count = (k: string) => hunks.reduce((n, h) => n + h.filter((l) => l[0] === k).length, 0)
  return { path, hunks, added: count('+'), removed: count('-') }
}

const DIFF_KIND = { ' ': 'ctx', '+': 'add', '-': 'del' } as const

/** A change as markup: the file and its counts, then each hunk's lines. chat.js builds the same in changeNode. */
export function changeHtml(c: FileChange): string {
  const cut = c.path.lastIndexOf('/') + 1
  const line = (l: DiffLine) =>
    l[0] === '…'
      ? `<div class="dl fold"><span class="dg"></span><span class="dt">${l[1]} unchanged lines</span></div>`
      : `<div class="dl ${DIFF_KIND[l[0]]}"><span class="dg">${l[0]}</span><span class="dt">${l[1].map(([t, ch]) => (ch ? `<mark>${esc(t)}</mark>` : esc(t))).join('')}</span></div>`
  return (
    `<div class="diff"><div class="diff-head"><span class="diff-path"><span class="dir">${esc(c.path.slice(0, cut))}</span>${esc(c.path.slice(cut))}</span>` +
    `<span class="diff-n"><span class="a">+${c.added}</span> <span class="r">−${c.removed}</span></span></div>` +
    c.hunks.map((h) => `<div class="diff-hunk">${h.map(line).join('')}</div>`).join('') +
    `</div>`
  )
}

/**
 * A call's one-line label: its intention, then the tool and computer; a call without an intention
 * shows the tool and its arguments instead. chat.js builds the same markup.
 */
/** "List the files" as it reads after "scout would like to": a leading capital lowered, unless it starts an acronym. */
export const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s)

/**
 * A call's one-line label: its intention, then the tool and computer; a call without an intention
 * shows its arguments instead. A dot before it shows its state. chat.js builds the same markup.
 */
function callLabel(tool: string, args: string, computer?: string, state = 'running', why?: string): string {
  const intention = callIntention(args)
  const shown = intention ? '' : callSummary(tool, args)
  const where = computer ? ` · ${esc(computer)}` : ''
  return (
    `<span class="dot" role="img" aria-label="${state}"></span>` +
    (intention ? `<span class="what">${esc(intention)}</span>` : `<span class="what">${shown ? `<code>${esc(shown)}</code>` : ''}</span>`) +
    ` <span class="tool-name">${toolLabel(tool)}${where}${why ? ` · <span class="why">${esc(why)}</span>` : ''}${(state === 'running' || state === 'needs approval') ? '<span class="call-running" aria-hidden="true"> · Running</span>' : ''}</span>`
  )
}


const shownOutput = (tool: string, output: string | undefined, isError?: boolean) => (output === undefined || (AGENT_ONLY_OUTPUT.has(tool) && !isError) ? '' : output)
const toolLabel = (tool: string) => (tool === 'rex_run' ? 'Rex' : TOOL_LABEL[tool] ? esc(TOOL_LABEL[tool]) : `<code>${esc(tool)}</code>`)

/** Why a call failed, in one short line, for its folded line. chat.js has the same. */
export function failReason(output?: string): string {
  const t = errorHead(output ?? '').split('\n')[0].replace(/^Error:\s*/i, '').trim()
  return t.length > 60 ? `${t.slice(0, 59)}…` : t
}

/** Web addresses in a question, without the scheme and cut short: the full address is in the detail under it. chat.js has the same. */
export const clipUrls = (s: string) => s.replace(/https?:\/\/(\S+)/g, (_, rest: string) => (rest.length > 48 ? `${rest.slice(0, 47)}…` : rest))

/** What a call does: a diff for calls that change a file, else its detail. */
export function argsHtml(tool: string, args: string, cls?: string): string {
  const change = callChange(tool, args)
  return change ? changeHtml(change) : `<pre${cls ? ` class="${cls}"` : ''}>${esc(callDetail(tool, args))}</pre>`
}

const callState = (c: ChatCall) => (c.activity === 'awaiting' ? ' awaiting' : c.activity === 'running' ? ' live' : c.output === undefined ? '' : c.isError ? ' err' : ' ok')
const callStateLabel = (c: ChatCall) => (c.activity === 'awaiting' ? 'needs approval' : c.activity === 'running' ? 'running' : c.output === undefined ? 'no result' : c.isError ? 'failed' : 'done')

/** A `task` call's thread, from its result (docs/agents.md; "Helper thread" before v210). chat.js finds it the same way. */
export const taskThread = (tool: string, output?: string) => (tool === 'task' ? /(?:^|\n)(?:Task|Helper) thread: ([a-z0-9]+)\s*$/.exec(output ?? '')?.[1] : undefined)

function callHtml(c: ChatCall): string {
  const task = taskThread(c.tool, c.output)
  return (
    `<details class="tool${callState(c)}" data-id="${esc(c.id)}"><summary>${callLabel(c.tool, c.arguments, c.computer, callStateLabel(c), c.isError && c.output !== undefined && !c.activity ? failReason(c.output) : undefined)}</summary>` +
    `<div class="io">${argsHtml(c.tool, c.arguments, 'args')}<pre class="out">${esc(clip(shownOutput(c.tool, c.output, c.isError)))}</pre>` +
    (task ? `<p class="task-link"><a href="?thread=${esc(task)}">Open thread</a></p>` : '') +
    `</div></details>`
  )
}

/** Calls in a row of one tool that failed with the same error, as runs (each run one or more calls). */
export function repeatedFailures(calls: ChatCall[]): ChatCall[][] {
  const runs: ChatCall[][] = []
  const key = (c: ChatCall) => (c.isError && c.output !== undefined && !c.activity ? `${c.tool}\n${errorHead(c.output)}` : undefined)
  for (const c of calls) {
    const prev = runs[runs.length - 1]
    const k = key(c)
    if (prev && k && key(prev[0]) === k) prev.push(c)
    else runs.push([c])
  }
  return runs
}

/** A run of calls that failed the same way: one line, "failed N times", that opens to each call. */
function repeatHtml(run: ChatCall[]): string {
  if (run.length === 1) return callHtml(run[0])
  const last = run[run.length - 1]
  return (
    `<details class="calls err repeat"><summary><span class="latest">${callLabel(last.tool, last.arguments, last.computer, 'failed', failReason(last.output))}</span>` +
    `<span class="count"><span class="fails">failed ${run.length} times</span></span></summary><div class="list">${run.map(callHtml).join('')}</div></details>`
  )
}

/** The question about one call: the agent's intention in its own words, where it runs, and the exact command. chat.js renders the same markup. */
/** "Always allow": this call, and from now on the rule it offers (a bash command, tool on a computer, or ATProto service). */
const serviceDisplay = (s: string) => (s === 'pds' ? 'your agent’s own account' : s.startsWith('did:web:') ? s.slice('did:web:'.length) : s)
const alwaysButton = (agent: string, tool: string, computer: string | undefined, always: { command?: string; service?: string; xrpc?: string; domain?: string; mcp?: boolean }, first = false) =>
  first ? alwaysButtonOf(agent, tool, computer, always).replace('<button type="button"', '<button type="button" class="yes"') : alwaysButtonOf(agent, tool, computer, always)
const alwaysButtonOf = (agent: string, tool: string, computer: string | undefined, always: { command?: string; service?: string; xrpc?: string; domain?: string; mcp?: boolean }) => {
  if (always.xrpc) return `<button type="button" data-approve="always" title="${esc(`Allow, and from now on let ${agent} call ${always.xrpc} without asking`)}">Always allow <code>${esc(always.xrpc)}</code></button>`
  if (always.mcp) return `<button type="button" data-approve="always" title="${esc(`Allow, and from now on let ${agent} run ${tool} without asking`)}">Always allow</button>`
  if (always.service) {
    const label = serviceDisplay(always.service)
    return `<button type="button" data-approve="always" title="${esc(`Allow, and from now on let ${agent} make authenticated XRPC calls to ${label} without asking`)}">Always allow <code>${esc(label)}</code></button>`
  }
  if (always.domain) return `<button type="button" data-approve="always" title="${esc(`Allow, and from now on let ${agent} read ${always.domain} without asking`)}">Always allow <code>${esc(always.domain)}</code></button>`
  const command = always.command
  return `<button type="button" data-approve="always" title="${esc(`Allow, and from now on let ${agent} run ${command ? `“${command}”` : tool} on ${computer} without asking`)}">${command ? `Always allow <code>${esc(command)}</code>` : 'Always allow'}</button>`
}

/** More access for an agent on its owner's account (scope-change.ts): each request in words, the reason, then the scopes themselves. The Inbox shows the same. */
export function scopeQuestionHtml(who: string, args: string): string | undefined {
  // The card the service wrote (scope-change.ts accessCard): the question, what it lets the agent do, what happens next.
  const c = cardOf(args)
  if (c) {
    return (
      `<p class="q">${esc(c.q)}</p>` +
      (c.what.length ? `<ul class="what">${c.what.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '') +
      `<p class="next">${esc(c.next)}</p>` +
      (c.details.length ? `<details class="raw"><summary>Details</summary><p class="scopes">${c.details.map((x) => (x.startsWith('Why: ') ? esc(x) : `<code>${esc(x)}</code>`)).join('<br>')}</p></details>` : '')
    )
  }
  const v = scopeChangeView(args)
  if (!v) return undefined
  const { q, sub } = scopeQuestion(who, v.ask)
  return (
    `<p class="q">${esc(q)}</p>` +
    `<p class="sub">${esc(sub)}</p>` +
    (v.reason ? `<p class="said">${esc(v.reason)}</p>` : '') +
    `<pre>${esc(v.lines.join('\n'))}</pre>` +
    `<details class="raw"><summary>Details</summary><p class="sub scopes">${v.scopes.map((x) => `<code>${esc(x.replace(/%23/g, '#'))}</code>`).join('<br>')}</p></details>`
  )
}

/** An XRPC call's question: "cameron.stream would like to call app.bsky.feed.getActorLikes", where, the agent's reason, then its parameters. The Inbox shows the same. */
export function xrpcQuestionHtml(who: string, x: XrpcCallView): string {
  const said = x.intention && x.intention.length > INTENTION_SHOWN ? `${x.intention.slice(0, INTENTION_SHOWN - 1)}…` : x.intention
  return (
    `<p class="q">${esc(who)} would like to call <code>${esc(x.nsid)}</code></p>` +
    `<p class="sub">${esc(xrpcCallWhere(x))}</p>` +
    (said ? `<p class="said">${esc(said)}</p>` : '') +
    (x.lines ? `<pre>${esc(x.lines)}</pre>` : '')
  )
}

/** What an MCP call's card says under the question: the server, the tool, and who it acts as. */
export const mcpSub = (m: { server: string; tool: string; where: string; local?: boolean }) =>
  m.local ? `${esc(m.tool)} · MCP server ${esc(m.where)}` : `${esc(m.server)} · ${esc(m.tool)} · acts as you on ${esc(m.where)}`

export function approvalHtml(run: string, agent: string, a: { id: string; tool: string; arguments: string; record?: CardNode; computer?: string; always?: { command?: string; service?: string; xrpc?: string; domain?: string; mcp?: boolean }; mcp?: { server: string; tool: string; where: string; local?: boolean }; allowedBefore?: number }, machine?: MachineCardContext, base?: string): string {
  // An agent's Machine create or update is a Machine card (src/machine-card.ts).
  const card = machine && machineCardHtml(run, a, machine)
  if (card) return card
  // An eval-verified change proposal is a Change card with service-verified proof (src/change-card.ts).
  const change = changeCardHtml(run, base ?? agentBase(agent), a)
  if (change) return change
  const intention = callIntention(a.arguments)
  // An XRPC call: the method it calls, where, the agent's reason, and its parameters (xrpcQuestionHtml).
  const xrpc = a.tool === XRPC_CALL ? xrpcCallView(a.arguments) : undefined
  const scopes = a.record ? toHtml(a.record) : a.tool === REQUEST_SCOPES ? scopeQuestionHtml(agent, a.arguments) : undefined
  const always = a.always && (a.computer || a.always.service || a.always.xrpc || a.always.domain || a.always.mcp) ? a.always : undefined
  // Said yes to this rule a few times already: Always allow comes first, filled (src/always-suggest.ts). chat.js does the same.
  const suggest = suggestsAlways(a, !!always)
  return (
    `<div class="approval" data-id="${esc(a.id)}" data-run="${esc(run)}"><p class="need">${ICON_INBOX}Approval request${suggest ? `<span class="k-tag">${esc(allowedTag(a.allowedBefore!))}</span>` : ''}</p>` +
    (scopes ??
      (xrpc
      ? xrpcQuestionHtml(agent, xrpc)
      : `<p class="q">${esc(agent)} would like to ${intention ? esc(clipUrls(lowerFirst(intention))) : `run ${esc(a.tool)}`}</p>` +
        `<p class="sub">${a.mcp ? mcpSub(a.mcp) : `${esc(a.tool === 'rex_run' ? 'Rex' : TOOL_LABEL[a.tool] ?? a.tool)}${a.computer ? ` on ${esc(a.computer)}` : ''}`}</p>` +
        (a.tool === 'rex_run' ? `<p class="said">${esc(REX_WARNING)}</p>` : '') +
        argsHtml(a.tool, a.arguments))) +
    `<div class="buttons">` +
    (suggest && always ? `${alwaysButton(agent, a.tool, a.computer, always, true)}<button type="button" data-approve="yes">Allow</button>` : `<button type="button" class="yes" data-approve="yes">Allow</button>${always ? alwaysButton(agent, a.tool, a.computer, always) : ''}`) +
    `<button type="button" data-approve="no">Deny</button></div></div>`
  )
}

/**
 * A thread a restart cut off. The service resumes such runs on its own after a restart ('pending'),
 * and chat.js asks for it straight away (POST resume) so the page follows along; otherwise a quiet
 * Continue does it. chat.js makes the same.
 */

/**
 * How a reply ended when it failed: one quiet row in the trail's own size and rhythm (Cameron, 2026-12-11: the raw
 * "UND_ERR_SOCKET error" pills were loud). Red only when the owner has to fix something (sign in, credit), with
 * where; the stored error goes in the tooltip. chat.js makes the same from a run's error, errorTone and errorLink.
 */
export function runEndHtml(e: RunErrorView, retry = false): string {
  return (
    `<div class="run-end ${e.tone}${retry ? ' resume' : ''}"${e.detail ? ` title="${esc(e.detail)}"` : ''}>${ICON_RUN_END}<span class="what">${esc(e.label)}</span>` +
    (e.link ? `<a href="${esc(e.link.href)}"${e.link.href.startsWith('https://') ? ' target="_blank" rel="noopener noreferrer"' : ''}>${esc(e.link.text)}</a>` : '') +
    (retry && e.switchModel ? '<button type="button" data-switch-model>Switch model</button>' : '') +
    (retry ? '<button type="button" data-resume>Retry</button>' : '') +
    '</div>'
  )
}

/** A Slow turn waiting at Sail (src/speed.ts): the words and the tag the service gives, and no timer. */
const waitingHtml = (w: { label: string; tag: string }) =>
  `<div class="run-end waiting" role="status"><span class="what">${esc(w.label)}</span><span class="speed-tag">${esc(w.tag)}</span></div>`

const resumeHtml = (agent: string, pending: boolean) =>
  pending
    ? `<div class="resume" data-pending><p>Languid restarted. ${esc(agent)} is picking up from there.</p></div>`
    : `<div class="resume"><p>${esc(agent)} stopped when Languid restarted.</p><button type="button" data-resume>Continue</button></div>`


/** 👍/👎 under a reply: either one saves this moment as an eval case (docs/evals.md). Then copy, for the reply's text. chat.js makes the same for live replies. */
export function feedbackHtml(rkey: string, grade?: GradeMark | 'pending'): string {
  return (
    `<div class="feedback" data-message="${esc(rkey)}">` +
    `<button type="button" data-verdict="good" aria-label="Good reply" title="Good reply">${ICON_UP}</button>` +
    `<button type="button" data-verdict="bad" aria-label="Bad reply" title="Bad reply">${ICON_DOWN}</button>` +
    `<button type="button" data-copy aria-label="Copy reply" title="Copy">${ICON_COPY}</button>` +
    `<button type="button" data-correct aria-label="Correct reply" title="Correct">${ICON_RENAME}</button>${grade ? gradeHtml(grade) : ''}</div>`
  )
}

/**
 * A task's result as it woke this thread: one line saying how it ended, with its thread, opening to
 * its reply. The agent answers it in its next message. chat.js shows nothing of its own: the page
 * reloads when a result comes in.
 */
export function taskResultHtml(t: { thread: string; title: string; outcome: 'finished' | 'stopped' | 'failed'; reply: string; why?: string }): string {
  const state = t.outcome === 'finished' ? 'ok' : 'err'
  const said = t.outcome === 'finished' ? 'Task finished' : t.outcome === 'stopped' ? 'Task stopped' : 'Task failed'
  const label = t.outcome === 'finished' ? 'done' : 'failed'
  return (
    `<details class="tool task-result ${state}" data-task="${esc(t.thread)}"><summary><span class="dot" role="img" aria-label="${label}"></span>` +
    `<span class="what">${said}: ${esc(t.title)}</span> <a class="task-open" href="?thread=${esc(t.thread)}">Open thread</a></summary>` +
    `<div class="io">${t.why ? `<p class="why">${esc(t.why)}</p>` : ''}${t.reply ? `<div class="msg assistant">${esc(t.reply)}</div>` : '<p class="why">No reply.</p>'}</div></details>`
  )
}


/**
 * Where send_message says a message went, for the line over it: "Discord · #general", "Telegram · your
 * direct messages", or just "Sent" (a result from before results said where). chat.js has the same.
 */
export function sentPlace(output: string): string {
  const t = output.trim()
  const m = /^Sent on (Discord|Telegram)(?: in (.+?))?\.$/.exec(t)
  if (m) return m[2] ? `${m[1]} · ${m[2]}` : m[1]
  const old = /^sent to (.+)$/.exec(t)
  if (!old) return 'Sent'
  if (old[1] === 'your owner on Telegram') return 'Telegram · your direct messages'
  return old[1].startsWith('#') || old[1] === 'your DMs' ? `Discord · ${old[1]}` : old[1]
}


const CHANNEL_APPS: Record<string, string> = { bluesky: 'Bluesky', discord: 'Discord', telegram: 'Telegram', colibri: 'Colibri', tangled: 'Tangled', inbox: 'Direct message' }

/** A post's time, in UTC until the page puts it in the viewer's zone. */
const postTime = (iso: string) => `<time datetime="${esc(iso)}">${esc(iso.slice(0, 16).replace('T', ' '))} UTC</time>`

/** A turn that came from a chat app, drawn as that app's post: where it came from, who wrote it, when, and what came before it. */
export function channelPostHtml(p: ChannelPost): string {
  const name = (a: ChannelPost['author']) => `<span class="ch-name">${esc(a.name)}</span>`
  const earlier = p.earlier.length
    ? `<details class="ch-earlier"><summary>${p.earlier.length} earlier</summary>${p.earlier.map((e) => `<p class="ch-row">${name(e.author)}${esc(e.text)}</p>`).join('')}</details>`
    : ''
  const handle = p.author.handle && p.author.handle !== p.author.name ? `<span class="ch-handle">@${esc(p.author.handle)}</span>` : ''
  const time = p.at ? (p.url ? `<a class="ch-time" href="${esc(p.url)}" target="_blank" rel="noopener">${postTime(p.at)}</a>` : `<span class="ch-time">${postTime(p.at)}</span>`) : ''
  return (
    `<div class="ch-post"><p class="sent-to">${channelIcon(p.app)}<span>${esc(CHANNEL_APPS[p.app] ?? p.app)}</span></p>` +
    `<div class="ch-card">${earlier}<p class="ch-by">${name(p.author)}${handle}${time}</p><p class="ch-text">${esc(p.text)}</p></div></div>`
  )
}

/** A message the agent sent on Discord or Telegram, shown as a reply with where it went over it. chat.js builds the same. */
export function sentHtml(c: ChatCall): string {
  if (c.tool !== 'send_message' || c.output === undefined || c.isError) return ''
  const text = parseArgs(c.arguments)?.text
  if (typeof text !== 'string' || !text.trim()) return ''
  return `<div class="sent-msg" data-id="${esc(c.id)}"><p class="sent-to">${ICON_SENT}<span>${esc(sentPlace(c.output))}</span></p><div class="msg assistant">${esc(text)}</div></div>`
}


/** A step in a turn's work: something the agent said on the way, or calls made in a row. */
type WorkStep = { text: string } | { calls: ChatCall[] }

/** What a call is for, in its folded line's words. */
const callWhat = (c: ChatCall) => callIntention(c.arguments) ?? callSummary(c.tool, c.arguments)

/**
 * A turn's work, folded into one line: while it runs, the step running now, else the latest one (Working
 * before the first); after, "Done" and how
 * many steps. Open, what it said on the way and every call hang off a hairline. chat.js keeps it current
 * (refreshWork). No clock: Languid never adds time pressure.
 */
function workHtml(steps: WorkStep[], working: string, live: boolean): string {
  const calls = steps.flatMap((s) => ('calls' in s ? s.calls : []))
  const fails = calls.filter((c) => c.isError).length
  const running = calls.findLast((c) => c.activity === 'running')
  const latest = calls.at(-1)
  // Done, it names the work by its latest step, in the agent's own words (Cameron, 2026-12-05: a plain summary, not "Done").
  const what = live ? (running ? callWhat(running) : calls.some((c) => c.activity === 'awaiting') ? 'Waiting for you' : latest ? callWhat(latest) : working) : latest ? callWhat(latest) : 'Done'
  const state = live ? 'live' : 'ok'
  const label = live ? 'running' : 'done'
  const trail = steps.map((s) => ('calls' in s ? repeatedFailures(s.calls).map(repeatHtml).join('') : `<div class="msg assistant note">${esc(s.text)}</div>`)).join('')
  return (
    `<details class="work ${state}"><summary><span class="dot" role="img" aria-label="${label}">${WORK_ICON}</span>` +
    `<span class="what">${esc(what)}</span><span class="count">${calls.length} ${calls.length === 1 ? 'step' : 'steps'}${fails ? ` · <span class="fails">${fails} failed</span>` : ''}</span>${WORK_CHEVRON}</summary>` +
    `<div class="trail">${trail}</div></details>`
  )
}

/**
 * A transcript, turn by turn. Each turn's work (everything up to its last call) folds into one line; what
 * the agent said after its last call is the reply, the only thing with 👍/👎 and copy. Failures happen
 * all the time: the fold counts them and stays closed (Cameron, 2026-11-27).
 */
function itemsHtml(items: ChatItem[], live: ChatCall[] = [], after: (call: string) => string = () => '', working = workingLabel('Your agent'), active = false, grades?: ChatGrades, retry = false): string {
  const gradeOf = (rkey: string) => grades?.marks[rkey] ?? (grades?.pending === rkey ? ('pending' as const) : undefined)
  const running = new Map(live.map((c) => [c.id, c]))
  let html = ''
  let steps: (WorkStep & { rkey?: string })[] = []
  let endError: RunErrorView | undefined
  const pushCalls = (calls: ChatCall[]) => {
    const prev = steps[steps.length - 1]
    if (prev && 'calls' in prev) prev.calls.push(...calls)
    else steps.push({ calls: [...calls] })
  }
  const flushTurn = (last: boolean) => {
    // The active run is authoritative. A running call may be outside the saved transcript window.
    if (last && running.size) pushCalls([...running.values()])
    const liveTurn = last && active
    const lastCall = steps.findLastIndex((s) => 'calls' in s)
    const work = steps.slice(0, lastCall + 1)
    const said = steps.slice(lastCall + 1) as { text: string; rkey?: string }[]
    // Each run of calls folds into one line; what the agent said between them stays out, between the folds (Cameron,
    // 2026-12-03: "useful information that was hidden in the work block"). Only the last fold of a live turn is live.
    work.forEach((s, i) => {
      if (!('calls' in s)) {
        html += `<div class="msg assistant">${esc(s.text)}</div>`
        return
      }
      // A Machine set up from one of these calls follows its fold (machineLineHtml).
      // Messages sent on Discord or Telegram read as replies after it, with where they went.
      html += workHtml([s], working, liveTurn && i === lastCall) + s.calls.map(sentHtml).join('') + s.calls.map((c) => after(c.id)).join('')
    })
    said.forEach((s, i) => {
      const graded = i === said.length - 1 && s.rkey ? gradeOf(s.rkey) : undefined
      html += (graded && s.rkey ? gradeMarginHtml(s.rkey, graded) : '') + `<div class="msg assistant">${esc(s.text)}</div>` + (i === said.length - 1 && s.rkey ? feedbackHtml(s.rkey, graded) : '')
    })
    if (endError && !liveTurn) html += runEndHtml(endError, last && retry && endError.kind !== 'stopped')
    steps = []
    endError = undefined
  }
  for (const item of items) {
    if (item.role === 'user') {
      flushTurn(false)
      if (item.task) {
        html += taskResultHtml(item.task)
        continue
      }
      if (item.images?.length) html += `<div class="pics">${item.images.map((src) => `<img src="${esc(src)}" alt="Image sent with the message" loading="lazy">`).join('')}</div>`
      if (item.channel) html += channelPostHtml(item.channel)
      else if (item.text) html += `<div class="msg user"><span class="who">${esc(item.from ?? 'You')}</span>${esc(item.text)}</div>`
      continue
    }
    if (item.text) steps.push({ text: item.text, rkey: item.rkey })
    // A retry leaves the failed attempt in history. Only the last assistant step ends the turn.
    endError = item.error
    const calls = item.calls.map((c) => {
      const now = running.get(c.id) ?? c
      running.delete(c.id)
      return now
    })
    if (calls.length) pushCalls(calls)
  }
  flushTurn(true)
  return html
}


export const plainCaseName = (name: string) => name.replace(/^\s*(👍|👎)\s*/u, '')


/** How long ago, as the thread panel shows it: "now", "5m", "3h", "2d", then the date. */
export function ago(iso: string, now = Date.now()): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const s = Math.max(0, (now - t) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`
  const d = new Date(t)
  const sameYear = d.getUTCFullYear() === new Date(now).getUTCFullYear()
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' })
}

type MenuModel = ChatView['models'][number]
const menuValue = (m: MenuModel) => `${m.provider}/${m.id}`
const menuUsd = (n: number) => `$${Number(n.toFixed(2))}`
function menuOption(value: string, label: string, selected: boolean, lead: string, note: string, image = false) {
  return `<button type="button" role="option" class="opt" data-value="${esc(value)}" data-label="${esc(label)}"${image ? ' data-image' : ''} aria-selected="${selected}">` +
    `${lead}<span class="opt-name">${esc(label)}</span>${note ? `<span class="opt-note">${esc(note)}</span>` : ''}${ICON_CHECK}</button>`
}
/** One model in the menu: the choice, its price, and its favorite star. `extra` rows wait behind Show all. */
function modelRowHtml(m: MenuModel, current: string, favorites: ReadonlySet<string>, extra = false, speed: 'fast' | 'slow' = 'fast') {
  const value = menuValue(m)
  const favorite = favorites.has(value)
  const cost = m.cost && (m.cost.input || m.cost.output) ? `${menuUsd(m.cost.input)} / ${menuUsd(m.cost.output)}` : ''
  // Slow (src/speed.ts): its slow price, which the menu shows in place of the fast one while Slow is picked. A model
  // that can't run at the picked speed is left out (model-picker.ts filter does the same as the speed changes).
  const slowCost = m.slow ? `${menuUsd(m.slow.input)} / ${menuUsd(m.slow.output)}` : ''
  const slow = m.slow ? ` data-slow="${esc(slowCost)}" data-fast="${esc(cost)}"${m.slowOnly ? ' data-slow-only' : ''}` : ''
  const out = speed === 'slow' ? !m.slow : !!m.slowOnly
  return `<div class="model-row" data-maker="${esc(makerOf(m))}"${m.levels ? ` data-levels="${esc(m.levels.join(' '))}"` : ''}${slow}${extra ? ' data-extra' : ''}${out ? ' hidden' : ''}>` +
    menuOption(value, m.name, value === current, '', speed === 'slow' && m.slow ? slowCost : cost, !!m.image) +
    `<button type="button" class="model-favorite" data-value="${esc(value)}" aria-pressed="${favorite}" aria-label="${favorite ? 'Remove' : 'Add'} ${esc(m.name)} ${favorite ? 'from' : 'to'} favorites" title="${favorite ? 'Remove from' : 'Add to'} favorites">${favorite ? '★' : '☆'}</button></div>`
}
/**
 * The models the menu lists (the current one too, even if the service can no longer call it) and how many
 * of each connection show before Show all: every one when there are few; none of Languid's own catalog
 * when Languid's picks lead the menu; otherwise the first few.
 */
function modelMenuModels(v: Pick<ChatView, 'models' | 'model' | 'houseModels' | 'recentModels'>) {
  const current = v.model
  const options: MenuModel[] = v.models.some((m) => menuValue(m) === current)
    ? v.models
    : [{ provider: current.split('/')[0], id: current.slice(current.indexOf('/') + 1), name: current }, ...v.models]
  const byValue = new Map(options.map((m) => [menuValue(m), m]))
  const few = options.length <= 8
  const house = (v.houseModels ?? []).filter((x) => byValue.has(x))
  const cap = (connection: string, n: number) => (few ? n : connection === 'languid' && house.length ? 0 : CONNECTION_SHOWN)
  // Recent choices up top, after Languid's picks (the current model among them).
  const recent = (v.recentModels ?? []).filter((x) => byValue.has(x))
  if (!recent.includes(current) && byValue.has(current)) recent.unshift(current)
  const recentTop = recent.filter((x) => !house.includes(x)).slice(0, RECENT_SHOWN)
  // A connection's models, less Languid's picks and the recent ones: each model is listed once.
  const picked = new Set([...house, ...recentTop])
  const inConnection = (connection: string) => options.filter((m) => (m.connection ?? 'languid') === connection && !picked.has(menuValue(m)))
  return { options, byValue, few, house, recentTop, cap, inConnection }
}
/**
 * The rows behind each connection's Show all, by connection id. The chat page leaves them out (Languid's
 * catalog alone runs to hundreds) and chat.js fetches them when the menu first opens.
 */
export function modelMenuRest(v: Pick<ChatView, 'models' | 'model' | 'houseModels' | 'favoriteModels' | 'recentModels' | 'speed'>): Record<string, string> {
  const { cap, inConnection } = modelMenuModels(v)
  const favorites = new Set(v.favoriteModels ?? [])
  const out: Record<string, string> = {}
  for (const c of CONNECTIONS) {
    const models = inConnection(c.id)
    const rows = models.slice(cap(c.id, models.length)).map((m) => modelRowHtml(m, v.model, favorites, true, v.speed)).join('')
    if (rows) out[c.id] = rows
  }
  return out
}

/** What the model picker shows: the models this owner can pick for this agent, and the choices around them. */
export type ModelPickerView = Pick<ChatView, 'models' | 'model' | 'houseModels' | 'favoriteModels' | 'recentModels' | 'reasoning' | 'speed' | 'slowPicks'>

/**
 * The model picker: its pill and its menu, the same on the chat and on Home (setupModelMenu in model-picker.ts runs it).
 * `base` is the agent's address, for the rows behind Show all.
 */
export function modelPickerHtml(v: ModelPickerView, base: string, o: { title?: string } = {}) {
  // The agent's model. The menu opens short: Languid's picks, recent choices and favorites, then the
  // first few models of each account the owner connected. Everything else (all of Languid's catalog)
  // is a search away, or a "Show all" under its group. The page script saves a choice (setupModelMenu).
  // The current model is listed even if the service can no longer call it, so the pill shows the truth.
  const current = v.model
  const { options, byValue, few, house, recentTop, cap, inConnection } = modelMenuModels(v)
  const valueOf = menuValue
  const currentName = byValue.get(current)?.name ?? current
  const currentLevels = byValue.get(current)?.levels
  const currentReasoning = clampShownReasoning(currentLevels, v.reasoning)
  // Fast or Slow (src/speed.ts): a row above Reasoning when any model here can run slow.
  const speed = v.speed ?? 'fast'
  const canSlow = options.some((m) => m.slow)
  // The model, computer and permissions are rows in the + menu, each opening its own menu. A row's first
  // span is its current choice (chat.js's setChoice writes it).
  // A row of the + menu, on the chat and on Home: Model, then the current choice at the right.
  const modelPill =
    `<button type="button" role="menuitem" class="row" id="model" aria-haspopup="listbox" aria-expanded="false" aria-controls="model-menu" data-value="${esc(current)}"${byValue.get(current)?.image ? ' data-image' : ''} ` +
    `data-reasoning="${esc(currentReasoning)}" data-speed="${speed}" title="${esc(o.title ?? 'Model')}">${ICON_MODEL}<b>Model</b><span>${esc(currentName)}</span>` +
    `<span class="pill-note"${currentLevels && currentReasoning !== 'off' ? '' : ' hidden'}>${esc(REASONING_LABEL[currentReasoning] ?? '')}</span>` +
    `<span class="pill-note speed-note"${speed === 'slow' ? '' : ' hidden'}>${esc(SPEEDS_SHOWN.slow.label)}</span>${ICON_CHEVRON}</button>`
  const favorites = new Set(v.favoriteModels ?? [])
  const modelRow = (m: MenuModel) => modelRowHtml(m, current, favorites, false, speed)
  const group = (label: string, rows: string, attrs: string, more = '') =>
    `<div role="group" aria-label="${esc(label)}" ${attrs}${rows || more ? '' : ' hidden'}><div class="menu-label">${esc(label)}</div>${rows}${more}</div>`
  // Up top, each model once: Languid's picks, then recent and favorites that aren't among them.
  const upTop = new Set([...house, ...recentTop])
  const favoriteRows = options.filter((m) => favorites.has(valueOf(m)) && !upTop.has(valueOf(m))).map((m) => modelRow(m)).join('')
  // Languid's Slow picks list under Slow only, at their slow price, whoever's key runs them.
  const slowPicks = new Set(v.slowPicks ?? [])
  const houseRows = house.map((x) => modelRow(slowPicks.has(x) ? { ...byValue.get(x)!, slowOnly: true } : byValue.get(x)!)).join('')
  const recentRows = recentTop.map((x) => modelRow(byValue.get(x)!)).join('')
  // Every model under the account that pays for it, its first few here (modelMenuModels); the rest
  // (modelMenuRest) chat.js fetches from data-rest when the menu first opens.
  let rest = false
  const connectionGroups = CONNECTIONS.map((c) => {
    const models = inConnection(c.id)
    const shown = cap(c.id, models.length)
    if (models.length > shown) rest = true
    const more = models.length > shown
      ? `<button type="button" class="menu-more" aria-expanded="false">Show all ${models.length}</button>`
      : ''
    return group(c.label, models.slice(0, shown).map(modelRow).join(''), `data-connection="${c.id}"`, more)
  }).join('')
  const modelMenu =
    `<div class="menu" id="model-menu" role="listbox" aria-label="Model"${rest ? ` data-rest="${esc(base)}/model-rows"` : ''} hidden${speed === 'slow' ? ' data-speed="slow"' : ''}>` +
    `<div class="menu-head"><b>Model</b><span>$ per million tokens, in / out</span></div>` +
    // The search box only when there are enough models to search (chat.js reads it, so it's hidden rather than left out).
    `<input type="search" class="menu-search" aria-label="Search models" placeholder="Search ${options.length} models…" autocomplete="off"${few ? ' hidden' : ''}>` +
    (canSlow
      ? `<div class="menu-speed"><span class="lab"><span>Speed</span><span class="speed-expect">${esc(SPEEDS_SHOWN[speed].expect)}</span></span>` +
        `<span class="k-seg sm speeds" role="group" aria-label="Speed">` +
        (['fast', 'slow'] as const).map((k) => `<button type="button" class="speed" data-speed="${k}" data-expect="${esc(SPEEDS_SHOWN[k].expect)}" aria-pressed="${k === speed}" title="${esc(SPEEDS_SHOWN[k].expect)}">${esc(SPEEDS_SHOWN[k].label)}</button>`).join('') +
        `</span></div>`
      : '') +
    `<div class="menu-reasoning"${currentLevels ? '' : ' hidden'}><span>Reasoning</span><span class="k-seg sm levels" role="group" aria-label="Reasoning">` +
    Object.entries(REASONING_LABEL).map(([k, label]) => {
      const on = (currentLevels ?? []).includes(k)
      return `<button type="button" class="level" data-level="${k}" aria-pressed="${k === currentReasoning}"${on ? '' : ' hidden'}>${label}</button>`
    }).join('') +
    `</span></div>` +
    // The models scroll under a header that stays: the speed, the reasoning and the search.
    `<div class="menu-list">` +
    `<div class="menu-empty" role="status" hidden>No models found.</div>` +
    (houseRows ? `<div role="group" aria-label="${esc(HOUSE_LABEL)}" class="house" data-top data-house><div class="menu-label">${esc(HOUSE_LABEL)}</div>${houseRows}</div>` : '') +
    group('Recent', recentRows, 'data-top data-recent') +
    group('Favorites', favoriteRows, 'data-top data-favorites') +
    connectionGroups +
    // Last, quietly: where plans and keys are connected for more models.
    `<a class="menu-connect" href="/settings/models">Connect models</a>` +
    `</div>` +
    `</div>`
  return { pill: modelPill, menu: modelMenu, currentName, byValue }
}

const STARTERS = [
  'Find something interesting in my Bluesky feed.',
  'Suggest three things you could help me with.',
  'Build me something small.',
]

function startersHtml(draft?: string) {
  const arrow = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 12 4 4m0 7V4h7"/></svg>'
  return `<div class="starters"${draft ? ` data-draft="${esc(draft)}"` : ''}>` +
    `<p>Or pick a message to edit</p>` +
    STARTERS.map((text) => `<button type="button" class="starter">${esc(text)}${arrow}</button>`).join('') + `</div>`
}

/** The chat page: an agent's threads, the one being shown, and a box to talk in. */
export function chatPage(v: ChatView): Page {
  const shown = v.displayName || v.agent
  const base = agentBase(v.agent)
  // The rail (appRail), which the server fills in; the threads are a palette away (⌘K), not a list down the side.
  const panel = `<aside class="app-nav rail" aria-label="Languid">${APP_RAIL}</aside>${APP_LIST}`
  const threadName = v.threads.find((t) => t.rkey === v.thread)?.name ?? (v.thread ? 'Thread' : 'New thread')
  const fresh = !v.items.length && !v.hidden && !v.run
  const firstChat = fresh && v.firstChat && !v.thread
  const greeting = firstChat ? '<h2>What’s on your mind?</h2>' : `<h2>${esc(shown)}</h2><p class="handle">${esc(v.handle)}</p>`
  const welcome = `<section class="empty" aria-label="New thread">${greeting}</section>`
  const log =
    (v.hidden ? `<p class="muted">${v.hidden} earlier messages aren't shown.</p>` : '') +
    (fresh ? welcome : itemsHtml(v.items, v.run?.calls, (call) => (v.machineLines ?? []).filter((m) => m.call === call).map((m) => machineLineHtml(m, base, v.machineCard?.zone ?? 'UTC', v.machineCard?.now ?? Date.now())).join(''), workingLabel(shown, v.you), !!v.run, v.grades, v.retry && !v.interrupted && !v.waiting)) +
    (v.run ? v.run.approvals.map((a) => approvalHtml(v.run!.id, agentAskLabel({ name: shown, handle: v.handle, you: v.you }), a, v.machineCard, base)).join('') : '') +
    (v.interrupted ? resumeHtml(shown, v.interrupted === 'pending') : '') +
    (v.waiting ? waitingHtml(v.waiting) : '')
  const current = v.model
  const { pill: modelPill, menu: modelMenu, currentName, byValue } = modelPickerHtml(v, base)
  const option = menuOption
  // Where computer tools run: "any" lets the service place each call; chat.js remembers the choice per agent.
  const computerPill = v.computers.length
    ? `<button type="button" role="menuitem" class="row" id="computer" aria-haspopup="listbox" aria-expanded="false" aria-controls="computer-menu" data-value="" ` +
      `title="Where tools run">${ICON_COMPUTER}<b>Computer</b><span>Any computer</span>${ICON_CHEVRON}</button>`
    : ''
  const computerMenu = v.computers.length
    ? `<div class="menu" id="computer-menu" role="listbox" aria-label="Works on" hidden>` +
      `<div class="menu-head"><b>Works on</b><span>where tools run</span></div>` +
      option('', 'Any computer', true, '<span class="mdot on"></span>', 'the service picks') +
      v.computers.map((m) => option(m.name, m.name, false, `<span class="mdot${m.online ? ' on' : ''}"></span>`, m.online ? '' : 'offline')).join('') +
      `</div>`
    : ''
  // Whether computer tools that change things ask first or just run: the agent's own setting (its config), which chat.js
  // saves when it changes, and sends with each message so it applies to the next run. Only computers run them.
  // A thread someone outside writes in never runs on Allow all: it runs on Auto (src/thread-origin.ts).
  const mode = v.outside && v.approval === 'allow' ? 'auto' : (v.approval ?? 'ask')
  const modeLabel = approvalModes(false).find((m) => m.value === mode)?.label ?? 'Ask first'
  const approvalPill = v.computers.length
    ? `<button type="button" role="menuitem" class="row" id="approval" aria-haspopup="listbox" aria-expanded="false" aria-controls="approval-menu" data-value="${mode}"${v.outside ? ' data-outside="1"' : ''} ` +
      `title="Whether ${esc(shown)} asks before bash, edit and write">${ICON_SHIELD}<b>Permissions</b><span>${modeLabel}</span>${ICON_CHEVRON}</button>`
    : ''
  const rules = v.alwaysAllowed ?? []
  // A saved rule, as chat.js's ruleNode draws one: what it lets run, in words, and where.
  const ruleRow = (r: { computer: string; tool: string }) =>
    `<div class="rule" data-computer="${esc(r.computer)}" data-tool="${esc(r.tool)}"><span>${esc(RULE_WORDS[r.tool] ?? r.tool)} on ${esc(r.computer)}</span>` +
    `<button type="button" class="rule-remove" aria-label="${esc(`Ask before ${r.tool} on ${r.computer} again`)}">Ask again</button></div>`
  const approvalMenu = v.computers.length
    ? `<div class="menu" id="approval-menu" role="listbox" aria-label="Permissions" hidden>` +
      `<div class="menu-head"><b>Permissions</b><span>commands and file changes</span></div>` +
      approvalModes(v.autoApproval === 'no_credit').filter((m) => !(v.outside && m.value === 'allow')).map((m) => option(m.value, m.label, mode === m.value, '', m.note)).join('') +
      (v.outside ? `<p class="menu-note">Someone outside Languid wrote in this thread, so Allow all isn't offered here. Auto checks each step against what you asked.</p>` : '') +
      (v.autoApproval === 'no_credit' ? `<p class="menu-note">Auto needs Languid credit. For now, ${esc(shown)} asks you every time.</p>` : '') +
      `<div class="rules" data-rules${rules.length ? '' : ' hidden'}><div class="menu-label">Runs without asking</div>${rules.map(ruleRow).join('')}</div>` +
      `</div>`
    : ''
  // Who the owner talks to, as the header and the composer name them: the handle for their own account.
  const who = v.you ? v.handle : shown
  const rexButton = (menu: boolean) => v.rexJobs === undefined ? '' :
    `<button type="button"${menu ? ' role="menuitem" class="act"' : ''} data-rex aria-haspopup="dialog" aria-controls="rex-jobs"${v.thread && v.rexJobs.length ? '' : ' hidden'}>${menu ? ICON_COMPUTER : ''}Open in Rex</button>`
  // Keep the open thread even if it is older than the recent window. A first send fills this row in place.
  const threadPicker = v.messengerThreads ? (
    `<a role="menuitem" class="act" href="${base}?new" data-nav="new-thread">${ICON_PLUS}New thread</a>` +
    `<span class="tp-label" role="presentation">Recent threads</span>` +
    `<a role="menuitem" class="act tp-row" aria-current="page" href="${base}?thread=${encodeURIComponent(v.thread ?? '')}"${v.thread ? '' : ' hidden'}>${ICON_CHECK}<span>${esc(threadName)}</span><small></small></a>` +
    v.messengerThreads.map((t) =>
      `<a role="menuitem" class="act tp-row" href="${base}?thread=${encodeURIComponent(t.rkey)}"><span>${esc(t.name)}</span>` +
      (t.awaiting ? '<small>Needs you</small>' : t.working ? '<small>Working</small>' : '') + `</a>`
    ).join('') +
    `<a role="menuitem" class="act" href="${base}/threads">${ICON_SEARCH}View all threads</a><span class="tp-rule" role="separator"></span>`
  ) : ''
  // The header (Cameron, 2026-12-05, "Rail + Trail"): agent / thread as one button that opens the thread's menu, then ⌘K
  // Threads, the details toggle and the one filled pill, New thread. On a phone: menu, the title over the agent, and +.
  const head =
    `<header class="rt-head">` +
    `<label for="nav-open" class="nav-toggle" role="button" tabindex="0" aria-label="Menu" aria-expanded="false">${NAV_MENU}</label>` +
    `<div class="crumb">${APP_AGENT}` +
    `<button type="button" class="crumb-btn" id="thread-menu-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="thread-menu">` +
    `<span class="title-edit" data-thread="${esc(v.thread ?? '')}" data-name="${esc(threadName)}">${esc(threadName)}</span>${ICON_CARET.replace('<svg ', '<svg class="caret" ')}</button>` +
    `<div class="menu thread-menu" id="thread-menu" role="menu" aria-label="Thread" hidden>` +
    threadPicker +
    `<button type="button" role="menuitem" class="act" data-rename${v.thread ? '' : ' hidden'}>${ICON_RENAME}Rename</button>` +
    `<button type="button" role="menuitem" class="act" data-archive${v.thread ? '' : ' hidden'}>${ICON_ARCHIVE}Archive</button>` +
    `<button type="button" role="menuitem" class="act" data-mark hidden disabled>${ICON_UP}<span aria-live="polite">Mark as good</span></button>` +
    rexButton(true) +
    `<a role="menuitem" class="act" href="${base}/settings">${NAV_GEAR}Agent settings</a>` +
    // On a phone, where the header has no room for the megaphone, Send feedback is here instead.
    `<a role="menuitem" class="act fb-menu" href="${esc(feedbackHref(base))}" data-feedback aria-haspopup="dialog" aria-expanded="false">${ICON_FEEDBACK}Send feedback</a>` +
    `</div></div>` +
    `<div class="head-acts">` +
    `<a class="k-chip" href="${esc(feedbackHref(base))}" data-feedback aria-haspopup="dialog" aria-expanded="false" aria-label="Send feedback" title="Send feedback">${ICON_FEEDBACK}</a>` +
    `<a class="k-chip" href="${base}?find" data-find data-base="${esc(base)}" aria-haspopup="dialog" aria-label="Search threads" title="Search threads (⌘K)">${ICON_SEARCH}</a>` +
    // The agent's Settings, as on its other pages (agentGear).
    `<a class="k-chip" href="${base}/settings" data-nav="agent-settings" aria-label="Settings" title="Settings">${NAV_GEAR}</a>` +
    `<button type="button" class="details-toggle" id="details-toggle" aria-pressed="false" aria-controls="details" aria-label="Thread details" title="Thread details">${ICON_PANEL}</button>` +
    `<a class="new-pill" href="${base}?new" data-nav="new-thread" aria-label="New thread"><span>New thread</span>${ICON_PLUS}</a>` +
    `</div></header>`
  // Thread details, at the right when the header's toggle is pressed (chat.js remembers it): rows and labels, no sentences.
  const row = (label: string, value: string, attr = '') => `<div class="kv"><dt>${esc(label)}</dt><dd${attr}>${value}</dd></div>`
  const currentReasoning = clampShownReasoning(byValue.get(current)?.levels, v.reasoning)
  const reasoningShown = byValue.get(current)?.levels && currentReasoning !== 'off' ? ` · ${esc(REASONING_LABEL[currentReasoning] ?? '')}` : ''
  const memory = [...new Set(v.items.flatMap((i) => (i.role === 'assistant' ? i.calls : [])).filter((c) => c.tool === 'memory' || c.tool.startsWith('block_')).map((c) => { const a = parseArgs(c.arguments) as Record<string, unknown> | undefined; const p = a?.path ?? a?.new_path; return c.tool === 'memory' ? (typeof p === 'string' ? p.replace(/^\/?ai\.languid\.file\//, '') : undefined) : a?.label }).filter((l): l is string => typeof l === 'string' && !!l.trim()))].slice(0, 12)
  const tools = v.tools ?? []
  const details =
    `<aside class="rt-details" id="details" aria-label="Thread details" hidden>` +
    `<section><h2 class="rt-lab">This thread</h2><dl>` +
    row('Model', `${esc(currentName)}${reasoningShown}`, ' data-detail="model"') +
    (v.computers.length ? row('Computer', 'Any computer', ' data-detail="computer"') + row('Approvals', esc(modeLabel)) : '') +
    (v.spentUsd !== undefined ? row('Spent', `$${v.spentUsd.toFixed(2)}`) : '') +
    `</dl>${rexButton(false)}</section>` +
    (tools.length
      ? `<section><h2 class="rt-lab">Tools</h2><ul class="rows">` +
        tools.map((t) => `<li><span>${esc(t.name)}</span>${t.signedOut ? '<span class="badge">Signed out</span>' : ''}</li>`).join('') +
        `</ul>` +
        tools.filter((t) => t.signedOut).map((t) => `<form method="post" action="${base}/settings"><input type="hidden" name="action" value="mcp-signin"><input type="hidden" name="slug" value="${esc(t.slug)}"><button class="sign-in">Sign in to ${esc(t.name)}</button></form>`).join('') +
        `</section>`
      : '') +
    (memory.length ? `<section><h2 class="rt-lab">Memory used</h2><ul class="rows">${memory.map((l) => `<li><span>${esc(l)}</span></li>`).join('')}</ul></section>` : '') +
    `</aside>`
  return page(
    200,
    v.you ? (v.thread ? `${threadName} · Languid` : 'Languid') : `${shown} · Languid`,
    `<input type="checkbox" id="nav-open" class="nav-state" aria-hidden="true">` +
      panel +
      `<label for="nav-open" class="nav-scrim" aria-hidden="true"></label>` +
      head +
      `<div class="rt-cols">` +
      `<div id="chat" data-agent="${esc(v.agent)}" data-base="${esc(base)}" data-name="${esc(shown)}" data-handle="${esc(v.handle)}" data-who="${esc(who)}"${v.you ? ' data-you' : ''} data-thread="${esc(v.thread ?? '')}"` +
      (v.run ? ` data-run="${esc(v.run.id)}" data-since="${v.run.since}"` : '') +
      (v.tasks ? ` data-tasks="${v.tasks}"` : '') +
      (v.waiting ? ' data-waiting' : '') +
      (v.viewer ? ` data-viewer="${esc(v.viewer)}"` : '') +
      (v.grades ? ' data-grading' : '') +
      `><div id="log">${log}</div><div id="queued" aria-label="Queued messages" hidden></div>` +
      `<form class="composer" id="composer"><div class="activity"><span id="status" role="status"></span></div>` +
      // As in the desktop app: images waiting above the box, then one row: +, the text, the mic, and Send once there is
      // something to send, or Stop while a run goes. The model, computer and permissions are rows of the + menu.
      `<div class="wrap">${ATTACH_TRAY}` +
      `<div class="card" id="card">` +
      `<button type="button" class="plus" id="plus" aria-haspopup="menu" aria-expanded="false" aria-controls="plus-menu" aria-label="${PLUS_TITLE}" title="${PLUS_TITLE}">${ICON_PLUS}</button>${ATTACH_FILE}` +
      `<textarea name="text" rows="1" aria-label="Message" placeholder="Message ${esc(who)}" required></textarea>` +
      (v.voice ? `<button type="button" id="mic" class="mic" aria-label="Speak" aria-pressed="false" title="Speak, then click again to turn it into text" hidden>${ICON_MIC}${ICON_STOP}</button>` : '') +
      `<button type="submit" class="send" title="Send (Enter). Shift+Enter starts a new line." hidden>Send</button>` +
      `<button type="button" id="stop" class="send stop" title="Stop the run (Esc)" hidden>Stop</button></div>` +
      `<div class="menu plus-menu" id="plus-menu" role="menu" aria-label="Add and choose" hidden>` +
      `<button type="button" role="menuitem" class="row" id="attach" title="You can also paste or drop images">${ICON_IMAGE}<b>Add image</b></button>` +
      `<hr>${modelPill}${computerPill}${approvalPill}</div>` +
      `${modelMenu}${computerMenu}${approvalMenu}</div></form>` +
      (firstChat ? startersHtml(v.firstDraft) : '') +
      `</div>` +
      details +
      `</div>` +
      (v.rexJobs === undefined ? '' : REX_DIALOG) +
      `<noscript><p class="error">The chat needs JavaScript. <code>languid chat ${esc(v.handle)}</code> works from a terminal.</p></noscript>` +
      `<script src="${CHAT_JS_HREF}" defer></script>`,
    // The details panel's Sign in goes on to the MCP server's own sign-in page.
    { path: base, script: true, microphone: true, bodyClass: 'rt', header: '', footer: false, formAction: "'self' https:" },
  )
}

/** What + says on hover, and what chat.js puts back when Allow all is turned off. */
const PLUS_TITLE = 'Add an image and more'

