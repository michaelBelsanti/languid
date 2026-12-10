// Approval-with-evidence card for eval-verified change proposals (eval_propose / ai.languid.eval.proposeChange).
// Drawn as CardNode data (shared with machine-card.ts) so the server page, live chat (chat.js) and
// the Inbox (/inbox) all render the same service-verified proof and diff preview.

import type { RunEvidence } from './evals.ts'
import type { Scores } from './fix.ts'
import { toHtml, type CardNode } from './machine-card.ts'

/** The tool / method names whose approval is an eval-verified change card. */
export const CHANGE_CARD_TOOLS = new Set(['eval_propose', 'ai.languid.eval.proposeChange'])

export interface ChangeProposalArgs {
  kind: 'eval-change'
  run: string
  summary: string
  evidence: RunEvidence
  /** An instruction fix (src/fix.ts, proposed by the service): its lines, and the agent before and after on held-out and regression cases. */
  fix?: {
    key: string
    kind: 'append' | 'revert'
    lines: string[]
    scores: Scores
    checks: { id: string; description: string }[]
    sources: string[]
    /** One held-out test that failed before and passes with the fix: the agent's reply each time, clipped. */
    example?: { before: string; after: string }
  }
}

const h = (tag: string, attrs: Record<string, string | true | false | undefined> = {}, ...kids: (CardNode | false | undefined | null)[]): CardNode => {
  const clean: Record<string, string | true> = {}
  for (const [k, v] of Object.entries(attrs)) if (v !== false && v !== undefined) clean[k] = v
  return [tag, clean, ...(kids.filter((k) => k !== false && k !== undefined && k !== null) as CardNode[])]
}

const SVG_ATTRS = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }
// The Inbox glyph (web.ts ICON_INBOX), as every approval card's head: no question mark (Cameron, 2026-12-10).
const INBOX_GLYPH = h('svg', SVG_ATTRS, h('path', { d: 'M4.5 13.5 7 5.5h10l2.5 8V18a.5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5z' }), h('path', { d: 'M4.5 13.5H9l1 2h4l1-2h4.5' }))

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

/** Parse a change proposal payload from an approval request's arguments JSON, if it is one. */
export function parseChangeProposal(tool: string, argumentsJson: string): ChangeProposalArgs | undefined {
  if (!CHANGE_CARD_TOOLS.has(tool)) return undefined
  try {
    const parsed = JSON.parse(argumentsJson)
    if (parsed?.kind === 'eval-change' && parsed.evidence && typeof parsed.evidence === 'object' && typeof parsed.evidence.runKey === 'string') {
      return parsed as ChangeProposalArgs
    }
  } catch {
    return undefined
  }
  return undefined
}

const pct = (x: { passed: number; trials: number }) => (x.trials ? `${Math.round((100 * x.passed) / x.trials)}%` : '–')

const COUNT_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
const count = (n: number) => COUNT_WORDS[n] ?? String(n)

/** An instruction fix's headline: "One new habit for Blip", "Remove two habits from Blip". */
export function fixHeadline(kind: 'append' | 'revert', n: number, agentName?: string): string {
  const habits = `habit${n === 1 ? '' : 's'}`
  if (kind === 'revert') return `Remove ${count(n).toLowerCase()} ${habits}${agentName ? ` from ${agentName}` : ''}`
  return `${count(n)} new ${habits}${agentName ? ` for ${agentName}` : ''}`
}

/** A two-bar meter: the share of tests that passed before (muted) and after (ink). */
const meter = (before: number, after: number, of: number) => {
  const w = (n: number) => `width:${of ? Math.round((100 * n) / of) : 0}%`
  return h('div', { class: 'cc-meter', 'aria-hidden': 'true' }, h('span', { class: 'cc-bar cc-was', style: w(before) }), h('span', { class: 'cc-bar cc-now', style: w(after) }))
}

/**
 * An instruction fix's body: the headline, the lines (struck through when they come out), one figure (how many
 * held-out tests pass now and before), a warning when earlier tests now fail, one reply before and after, and
 * the rest in Details.
 */
function fixBody(p: ChangeProposalArgs & { fix: NonNullable<ChangeProposalArgs['fix']> }, base: string, agentName?: string): CardNode[] {
  const f = p.fix
  const { before, after } = f.scores
  const of = after.heldout.trials
  const broke = before.regression.passed - after.regression.passed
  const fact = (dt: string, ...dd: (CardNode | false | undefined | null)[]) => h('div', {}, h('dt', {}, dt), h('dd', {}, ...dd))
  const ex = f.example
  return [
    h('p', { class: 'cc-head' }, fixHeadline(f.kind, f.lines.length, agentName)),
    h('ul', { class: 'cc-habits' }, ...f.lines.map((l) => h('li', f.kind === 'revert' ? { class: 'cc-out' } : {}, l))),
    of
      ? h('div', { class: 'cc-score' },
          h('p', { class: 'cc-pass' }, h('strong', {}, `${after.heldout.passed} of ${of}`), ' tests pass', h('span', { class: 'cc-was-n' }, `was ${before.heldout.passed}`)),
          meter(before.heldout.passed, after.heldout.passed, of),
        )
      : false,
    broke > 0 ? h('p', { class: 'cc-broke' }, `${count(broke)} earlier test${broke === 1 ? '' : 's'} now fail${broke === 1 ? 's' : ''}`) : false,
    ex
      ? h('div', { class: 'cc-example' },
          h('div', {}, h('p', { class: 'cc-ex-label' }, 'Before'), h('p', { class: 'cc-ex' }, clip(ex.before, 280))),
          h('div', {}, h('p', { class: 'cc-ex-label' }, 'After'), h('p', { class: 'cc-ex' }, clip(ex.after, 280))),
        )
      : false,
    h('details', { class: 'cc-more' },
      h('summary', {}, 'Details'),
      h('dl', { class: 'cc-facts' },
        fact('Held-out', h('span', { class: 'cc-meta' }, `${pct(before.heldout)} → `), h('strong', {}, pct(after.heldout)), h('span', { class: 'cc-meta' }, `${of} tests`)),
        fact('Regression', h('span', { class: 'cc-meta' }, `${before.regression.passed} → `), h('strong', {}, String(after.regression.passed)), h('span', { class: 'cc-meta' }, `of ${after.regression.trials}`)),
        fact('Test run', h('a', { href: `${base}/evals?run=${encodeURIComponent(p.evidence.runKey)}` }, p.evidence.runKey)),
        fact('Evals', h('a', { href: `${base}/evals` }, 'Open Evals')),
      ),
    ),
  ].filter(Boolean) as CardNode[]
}

/** Shared body nodes for a change proposal: summary, service-verified proof, and change previews. */
function proposalBody(p: ChangeProposalArgs, base: string, agentName?: string): CardNode[] {
  if (p.fix) return fixBody(p as ChangeProposalArgs & { fix: NonNullable<ChangeProposalArgs['fix']> }, base, agentName)
  const ev = p.evidence
  const runHref = `${base}/evals?run=${encodeURIComponent(ev.runKey)}`
  const s = ev.summary
  const held = ev.holdout
  const gateBadge = ev.gate
    ? h('span', { class: ev.gatePassed ? 'badge cc-ok' : 'badge cc-warn' }, ev.gatePassed ? '✓ Gate passed' : '✗ Gate failed')
    : h('span', { class: 'badge' }, 'Eval run')
  const visibleText = s ? `${s.passedCases} of ${s.cases} passed every trial (${ev.trials} trial${ev.trials === 1 ? '' : 's'} each)` : 'Completed'
  const heldText = held ? `${held.passedCases} of ${held.cases} held-out passed` : undefined
  const fact = (dt: string, ...dd: (CardNode | false | undefined | null)[]) => h('div', {}, h('dt', {}, dt), h('dd', {}, ...dd))

  const previews: CardNode[] = []
  if (ev.changes.model) {
    previews.push(h('p', { class: 'cc-item' }, h('strong', {}, 'Model: '), `${ev.currentModel} → ${ev.changes.model}`))
  }
  if (ev.changes.reasoning) {
    previews.push(h('p', { class: 'cc-item' }, h('strong', {}, 'Reasoning: '), ev.changes.reasoning))
  }
  if (ev.changes.systemPrompt !== undefined) {
    previews.push(
      h('details', { class: 'cc-diff' },
        h('summary', {}, `Instructions (${ev.changes.systemPrompt.length.toLocaleString('en-US')} characters)`),
        h('pre', {}, clip(ev.changes.systemPrompt, 2400)),
      ),
    )
  }
  for (const b of ev.changes.blocks ?? []) {
    previews.push(
      h('details', { class: 'cc-diff' },
        h('summary', {}, `Memory block ${b.label}${b.pinned !== undefined ? (b.pinned ? ' (pinned)' : ' (unpinned)') : ''}`),
        h('pre', {}, clip(b.value, 2000)),
      ),
    )
  }
  for (const m of ev.changes.machines ?? []) {
    const parts: string[] = []
    if (m.goal !== undefined) parts.push(`Goal:\n${clip(m.goal, 1800)}`)
    if (m.model !== undefined) parts.push(`Model: ${m.model === null ? 'agent default' : `${m.model.provider}/${m.model.id}`}`)
    if (m.permissions !== undefined) parts.push(`Permissions: ${m.permissions === null ? 'none' : JSON.stringify(m.permissions.rules)}`)
    previews.push(
      h('details', { class: 'cc-diff' },
        h('summary', {}, `Routine ${m.rkey}`),
        h('pre', {}, parts.join('\n\n') || '(no changes)'),
      ),
    )
  }

  return [
    p.summary ? h('p', { class: 'cc-summary' }, p.summary) : false,
    h('dl', { class: 'cc-facts' },
      fact('Changes', ...ev.changeLabels.map((l) => h('span', { class: 'badge' }, l))),
      fact('Proof', gateBadge, h('span', { class: 'cc-meta' }, visibleText), heldText ? h('span', { class: 'cc-meta' }, `· ${heldText}`) : false),
      fact('Model tested', ev.model),
      fact('Run', h('a', { href: runHref }, `Inspect run ${ev.runKey}`)),
    ),
    ev.configDrifted ? h('p', { class: 'cc-drift' }, 'Settings changed since this run finished. Re-run evals before applying if you edited them recently.') : false,
    previews.length ? h('div', { class: 'cc-previews' }, ...previews) : false,
  ].filter(Boolean) as CardNode[]
}

/** Chat approval card for an eval-verified change proposal, as CardNode data. */
export function changeCard(run: string, base: string, a: { id: string; tool: string; arguments: string }): CardNode | undefined {
  const p = parseChangeProposal(a.tool, a.arguments)
  if (!p) return undefined
  return h('div', { class: 'approval ccard', 'data-id': a.id, 'data-run': run, 'data-change': p.evidence.runKey },
    h('p', { class: 'need' }, INBOX_GLYPH, p.fix ? 'Instructions' : 'Proposed change'),
    ...proposalBody(p, base),
    h('div', { class: 'buttons' },
      h('button', { type: 'button', class: 'yes', 'data-approve': 'yes' }, p.fix ? 'Approve' : 'Apply change'),
      h('button', { type: 'button', 'data-approve': 'no' }, p.fix ? 'Skip' : 'Decline'),
    ),
  )
}

/** Chat approval card as HTML, for server-rendered pages. */
export function changeCardHtml(run: string, base: string, a: { id: string; tool: string; arguments: string }): string | undefined {
  const card = changeCard(run, base, a)
  return card && toHtml(card)
}

/** Whether a waiting call is an instruction fix (Approve / Skip, and its own heading). */
export function isFixProposal(tool: string, argumentsJson: string): boolean {
  return !!parseChangeProposal(tool, argumentsJson)?.fix
}

/** Evidence section HTML for the Inbox (/inbox) approval row. */
export function changeEvidenceHtml(tool: string, argumentsJson: string, base: string, agentName?: string): string | undefined {
  const p = parseChangeProposal(tool, argumentsJson)
  if (!p) return undefined
  return `<div class="ccard-inbox">${proposalBody(p, base, agentName).map(toHtml).join('')}</div>`
}

/** Styles for the change proposal card, following Foot and shell (ink and paper). */
export const CHANGE_CARD_CSS = [
  '.approval.ccard .need{color:var(--fg)}.approval.ccard .need svg{width:16px;height:16px;margin:0}',
  '.cc-summary{margin:var(--s-1) 0 0;color:var(--fg);line-height:1.5;overflow-wrap:anywhere}',
  '.cc-facts{display:grid;grid-template-columns:auto 1fr;gap:var(--s-2) var(--s-4);margin:var(--s-3) 0 0;font-size:var(--t-sm);line-height:1.4}',
  '.cc-facts>div{display:contents}.cc-facts dt{color:var(--muted)}.cc-facts dd{margin:0;min-width:0;color:var(--fg);display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-1) var(--s-2)}',
  '.cc-facts a{color:var(--fg);text-underline-offset:3px}',
  '.cc-meta{color:var(--ink2);font-variant-numeric:tabular-nums}',
  '.cc-ok{border-color:var(--fg);color:var(--fg);font-weight:var(--w-medium)}',
  '.cc-warn{border-color:var(--red);color:var(--red);font-weight:var(--w-medium)}',
  '.cc-drift{margin:var(--s-2) 0 0;font-size:var(--t-sm);color:var(--red)}',
  '.cc-previews{margin:var(--s-3) 0 0;display:grid;gap:var(--s-2)}',
  '.cc-item{margin:0;font-size:var(--t-sm);color:var(--ink2)}',
  '.cc-diff{border-top:var(--hairline) solid var(--hair);padding-top:var(--s-2);font-size:var(--t-sm)}',
  '.cc-diff summary{cursor:pointer;color:var(--fg);font-weight:var(--w-medium)}',
  '.cc-diff pre{margin:var(--s-2) 0 0;padding:var(--s-3);border-radius:var(--r-block);background:var(--code);white-space:pre-wrap;overflow-wrap:anywhere;font-size:var(--t-xs);line-height:1.5}',
  '.ccard .buttons{margin-top:var(--s-4)}',
  '.ccard-inbox{margin:var(--s-2) 0 var(--s-3)}',
  // An instruction fix (Cameron, 2026-12-03, "A"): headline, the habits as plain lines, one figure, Details.
  '.cc-head{margin:0;font-size:var(--t-lg);line-height:1.35;color:var(--fg);font-weight:var(--w-medium)}',
  '.cc-habits{list-style:none;margin:var(--s-2) 0 0;padding:0;display:grid;gap:var(--s-1);font-size:var(--t-md);line-height:1.5;color:var(--ink2)}',
  '.cc-habits li{margin:0;padding:0;text-indent:0;overflow-wrap:anywhere}.cc-habits li::before{content:none}',
  '.cc-habits .cc-out{color:var(--muted);text-decoration:line-through}',
  '.cc-score{margin:var(--s-4) 0 0;max-width:20rem}',
  '.cc-pass{margin:0;font-size:var(--t-sm);color:var(--ink2);font-variant-numeric:tabular-nums}.cc-pass strong{color:var(--fg)}',
  '.cc-was-n{margin-left:var(--s-2);color:var(--muted)}',
  '.cc-meter{display:grid;gap:3px;margin:var(--s-2) 0 0}',
  '.cc-bar{display:block;height:4px;min-width:4px;border-radius:var(--r-pill)}.cc-was{background:var(--line)}.cc-now{background:var(--fg)}',
  '.cc-broke{margin:var(--s-3) 0 0;font-size:var(--t-sm);color:var(--red)}',
  '.cc-example{display:grid;grid-template-columns:1fr 1fr;gap:var(--s-4);margin:var(--s-4) 0 0}',
  '@media(max-width:47.99rem){.cc-example{grid-template-columns:1fr;gap:var(--s-3)}}',
  '.cc-ex-label{margin:0 0 var(--s-1);font-size:var(--t-xs);color:var(--muted)}',
  '.cc-ex{margin:0;padding-left:var(--s-3);border-left:var(--hairline) solid var(--line);font-size:var(--t-sm);line-height:1.5;color:var(--ink2);overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-clamp:2;overflow:hidden}',
  '.cc-more{margin:var(--s-4) 0 0;font-size:var(--t-sm)}',
  '.cc-more summary{cursor:pointer;width:fit-content;color:var(--muted)}.cc-more summary:hover{color:var(--fg)}',
  '.cc-more .cc-facts{margin-top:var(--s-2)}',
].join('')
