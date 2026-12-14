// Evals written by hand on the Evals page (Cameron, 2026-12-14: "having the standards in the UI kind of communicates
// how simple they should feel"; card "Build it, grading-only Evals"): a name and a few one-line items. Each item is one
// pass / fail / not-applicable question when a reply is graded (src/grading.ts). They have no starting message, so
// they grade replies only and never run as a trial (evals.ts runnable).
//
// Saved as an ordinary ai.languid.eval.case: one step with no turns and one judgeCheck whose rubric is the items as a
// list (one item: the item alone), tagged `grading`. Reading one back splits the rubric the way grading does.

import { gradingOnly, MAX_GRADED } from './grading.ts'
import { rubricCriteria } from './decision-judge.ts'
import { NSID } from './records.ts'
import { KIT_CSS } from './ui-kit.ts'
import { AGENT_HEAD, agentBase, esc, page, toast, type Page } from './web.ts'

const DEFS = 'ai.languid.eval.defs'
/** The tag a hand-written, grading-only eval carries. */
export const GRADING_TAG = 'grading'
/** An eval's name, at most. */
export const MAX_NAME = 80
/** One item, at most: a line, not a paragraph. Past SOFT_ITEM the editor shows the count. */
export const MAX_ITEM = 300
export const SOFT_ITEM = 80

export { gradingOnly }

/** The rubric an eval's items are saved as: a list, or the one item alone. */
export const rubricOf = (items: string[]) => (items.length === 1 ? items[0] : items.map((i) => `- ${i}`).join('\n'))

/** A hand-written eval's name and items, from its case. */
export function evalItems(c: { name: string; steps?: { checks?: { grader?: Record<string, unknown> }[] }[] }): { name: string; items: string[] } {
  const rubric = c.steps?.[0]?.checks?.[0]?.grader?.rubric
  return { name: c.name, items: typeof rubric === 'string' ? rubricCriteria(rubric) : [] }
}

/** What the owner typed, cleaned: the name, and the non-empty items once each. Or what's wrong, as a sentence. */
export function parseEval(form: URLSearchParams): { name: string; items: string[] } | { error: string; name: string; items: string[] } {
  const name = (form.get('name') ?? '').replace(/\s+/g, ' ').trim()
  const seen = new Set<string>()
  const items = form
    .getAll('item')
    .map((i) => i.replace(/\s+/g, ' ').trim())
    .filter((i) => i && !seen.has(i.toLowerCase()) && seen.add(i.toLowerCase()))
  const err = (error: string) => ({ error, name, items })
  if (!name) return err('Give it a name.')
  if (name.length > MAX_NAME) return err(`Keep the name under ${MAX_NAME} characters.`)
  if (!items.length) return err('Add at least one item.')
  if (items.length > MAX_GRADED) return err(`Keep it to ${MAX_GRADED} items.`)
  const long = items.find((i) => i.length > MAX_ITEM)
  if (long) return err(`Keep each item under ${MAX_ITEM} characters.`)
  return { name, items }
}

/** The case record for a hand-written eval. */
export function gradingCase(e: { name: string; items: string[] }, createdAt: string): Record<string, unknown> {
  return {
    $type: NSID.evalCase,
    name: e.name,
    tags: [GRADING_TAG],
    steps: [{ checks: [{ id: 'items', description: e.name, grader: { $type: `${DEFS}#judgeCheck`, rubric: rubricOf(e.items) } }] }],
    createdAt,
  }
}

export interface EvalEditorView {
  agent: string
  handle: string
  /** Absent for a new eval. */
  rkey?: string
  name: string
  items: string[]
  error?: string
  notice?: { text: string; error?: boolean }
}

const EDITOR_CSS =
  '<style>' +
  '.ee-head{margin:0 0 var(--s-5);max-width:42rem}.app-body>main .ee-head h2{margin:0;font-size:var(--d-sm)}' +
  '.ee-form{max-width:42rem;margin:0;display:grid;gap:var(--s-5)}.ee-f{display:grid;gap:var(--s-2);margin:0;min-width:0}' +
  '.ee-l{margin:0;font-size:var(--t-sm);color:var(--muted);line-height:1.2}' +
  '.app-body>main .ee-form input[name=name]{width:100%;max-width:none}' +
  '.ee-items{list-style:none;margin:0;padding:0;display:grid;gap:var(--s-2)}' +
  '.ee-items li{display:flex;align-items:center;gap:var(--s-2);margin:0;padding:0;text-indent:0}.ee-items li::before{content:none}' +
  '.app-body>main .ee-items input{flex:1;min-width:0;width:auto;max-width:none;margin:0}' +
  '.ee-count{flex:none;display:inline-flex;align-items:center;height:22px;padding:0 8px;border:var(--hairline) solid var(--line);border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--muted);font-variant-numeric:tabular-nums}' +
  '.ee-count[hidden]{display:none}' +
  '.app-body>main .ee-items .ee-x{flex:none;display:grid;place-items:center;width:var(--control);height:var(--control);padding:0;border:0;border-radius:var(--r-pill);background:transparent;color:var(--muted)}' +
  '.app-body>main .ee-items .ee-x:hover{background:var(--tint);color:var(--fg)}.ee-x svg{width:16px;height:16px}' +
  '.ee-acts{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-3);margin:0}' +
  '.ee-err{color:var(--red);font-size:var(--t-sm)}' +
  '.ee-del{margin:var(--s-6) 0 0;max-width:42rem}' +
  '</style>'

const ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>'

/** One item's row: its line, its count once it runs long, and remove. forms.js adds and removes rows. */
export function itemRow(value: string, n: number): string {
  const long = value.length > SOFT_ITEM
  return (
    `<li><input name="item" maxlength="${MAX_ITEM}" value="${esc(value)}" aria-label="Item ${n}" autocomplete="off" data-soft="${SOFT_ITEM}">` +
    `<span class="ee-count"${long ? '' : ' hidden'}>${value.length}</span>` +
    `<button type="button" class="ee-x" data-item-remove aria-label="Remove item ${n}" title="Remove">${ICON_X}</button></li>`
  )
}

/** New or edit, on its own page (no forms that open in place); saving goes back to the Evals list. */
export function evalEditorPage(v: EvalEditorView): Page {
  const list = `${agentBase(v.agent)}/evals`
  const action = v.rkey ? `${list}/${encodeURIComponent(v.rkey)}/edit` : `${list}/new`
  // Room to type: the items so far and one empty line (three on a new eval).
  const rows = [...v.items, ...Array.from({ length: v.items.length ? 1 : 3 }, () => '')]
  const hidden = (n: string, val: string) => `<input type="hidden" name="${n}" value="${esc(val)}">`
  return page(
    v.error ? 400 : 200,
    `${v.rkey ? 'Edit eval' : 'New eval'} · Languid`,
    KIT_CSS +
      EDITOR_CSS +
      AGENT_HEAD('evals') +
      toast(v.notice) +
      `<p class="k-crumb"><a href="${list}">Evals</a></p>` +
      `<div class="ee-head"><h2>${v.rkey ? 'Edit eval' : 'New eval'}</h2></div>` +
      `<form class="ee-form" method="post" action="${action}">${hidden('action', 'save')}` +
      `<div class="ee-f"><label class="ee-l" for="ee-name">Name</label><input id="ee-name" name="name" required maxlength="${MAX_NAME}" value="${esc(v.name)}" autocomplete="off"></div>` +
      `<div class="ee-f"><span class="ee-l" id="ee-items-l">Items</span><ul class="ee-items" aria-labelledby="ee-items-l" data-items data-max="${MAX_GRADED}">${rows.map((r, i) => itemRow(r, i + 1)).join('')}</ul>` +
      `<p class="ee-acts"><button type="button" class="small" data-item-add>Add item</button></p></div>` +
      `<p class="ee-acts"><button class="k-primary">${v.rkey ? 'Save' : 'Add eval'}</button>${v.error ? `<span class="ee-err" role="alert">${esc(v.error)}</span>` : ''}</p>` +
      `</form>` +
      (v.rkey
        ? `<form class="ee-del" method="post" action="${action}">${hidden('action', 'delete')}<button class="small k-danger-go">Delete eval</button></form>`
        : ''),
    { path: list, app: true, script: true },
  )
}

