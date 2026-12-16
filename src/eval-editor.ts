// Graders written by hand on the Evals page (Cameron, 2026-12-14: "having the standards in the UI kind of communicates
// how simple they should feel"; then "Grader: a reusable definition of what constitutes good behavior"). New grader
// takes one-line items, each its own grader (src/graders.ts), optionally under a group's name, or one of the code
// checks; a grader's own page edits its line and group, turns live grading on or off, and retires it.

import type { ReviewFinding } from './eval-review.ts'
import { CODE_GRADERS, LIVE_CODE, type Grader } from './graders.ts'
import { MAX_GRADED } from './grading.ts'
import { KIT_CSS, section, segmented } from './ui-kit.ts'
import { AGENT_HEAD, agentBase, esc, page, toast, type Page } from './web.ts'

/** A group's name, at most. */
export const MAX_NAME = 80
/** One item, at most: a line, not a paragraph. Past SOFT_ITEM the editor shows the count. */
export const MAX_ITEM = 300
export const SOFT_ITEM = 80

export type NewGraders = { kind: 'judge'; group: string; items: string[] } | { kind: 'code'; code: string; group: string; items: string[] }

/** What the owner typed, cleaned: judge items once each with an optional group, or one code check. Or what's wrong. */
export function parseGraders(form: URLSearchParams): NewGraders | { error: string; kind: 'judge' | 'code'; group: string; items: string[]; code?: string } {
  const group = (form.get('group') ?? form.get('name') ?? '').replace(/\s+/g, ' ').trim()
  const seen = new Set<string>()
  const items = form
    .getAll('item')
    .map((i) => i.replace(/\s+/g, ' ').trim())
    .filter((i) => i && !seen.has(i.toLowerCase()) && seen.add(i.toLowerCase()))
  const kind: 'judge' | 'code' = form.get('kind') === 'code' ? 'code' : 'judge'
  const code = form.get('code') ?? ''
  const err = (error: string) => ({ error, kind, group, items, ...(code ? { code } : {}) })
  if (group.length > MAX_NAME) return err(`Keep the group under ${MAX_NAME} characters.`)
  if (kind === 'code') return LIVE_CODE.has(code) ? { kind, code, group, items: [] } : err('Pick a check.')
  if (!items.length) return err('Write at least one line.')
  if (items.length > MAX_GRADED) return err(`Keep it to ${MAX_GRADED} lines at a time.`)
  if (items.some((i) => i.length > MAX_ITEM)) return err(`Keep each line under ${MAX_ITEM} characters.`)
  return { kind, group, items }
}

const EDITOR_CSS =
  '<style>' +
  '.ee-head{margin:0 0 var(--s-5);max-width:42rem}.app-body>main .ee-head h2{margin:0;font-size:var(--d-sm);overflow-wrap:anywhere}' +
  '.ee-form{max-width:42rem;margin:0;display:grid;gap:var(--s-5)}.ee-f{display:grid;gap:var(--s-2);margin:0;min-width:0}' +
  '.ee-l{margin:0;font-size:var(--t-sm);color:var(--muted);line-height:1.2}' +
  '.app-body>main .ee-form input:is([name=group],[name=text],[name=title]){width:100%;max-width:none}' +
  '.ee-items{list-style:none;margin:0;padding:0;display:grid;gap:var(--s-2)}' +
  '.ee-items li{display:flex;align-items:center;gap:var(--s-2);margin:0;padding:0;text-indent:0}.ee-items li::before{content:none}' +
  '.app-body>main .ee-items input{flex:1;min-width:0;width:auto;max-width:none;margin:0}' +
  '.ee-count{flex:none;display:inline-flex;align-items:center;height:22px;padding:0 8px;border:var(--hairline) solid var(--line);border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--muted);font-variant-numeric:tabular-nums}' +
  '.ee-count[hidden]{display:none}' +
  '.app-body>main .ee-items .ee-x{flex:none;display:grid;place-items:center;width:var(--control);height:var(--control);padding:0;border:0;border-radius:var(--r-pill);background:transparent;color:var(--muted)}' +
  '.app-body>main .ee-items .ee-x:hover{background:var(--tint);color:var(--fg)}.ee-x svg{width:16px;height:16px}' +
  '.ee-acts{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-3);margin:0}' +
  '.ee-err{color:var(--red);font-size:var(--t-sm)}' +
  '.ee-codes{list-style:none;margin:0;padding:0;display:grid;gap:var(--s-2)}.ee-codes li{margin:0;padding:0}.ee-codes li::before{content:none}' +
  '.app-body>main .ee-codes label{display:flex;align-items:baseline;gap:var(--s-2);font-size:var(--t-md)}.ee-codes small{display:block;color:var(--muted);font-size:var(--t-sm)}' +
  // Judge lines or a code check, by the kind picked; both are in the page, so it works without script too.
  '.ee-form:has(input[name=kind][value=code]:checked) .ee-judge,.ee-form:has(input[name=kind][value=judge]:checked) .ee-code{display:none}' +
  '.ee-del{margin:var(--s-6) 0 0;max-width:42rem;display:flex;flex-wrap:wrap;gap:var(--s-3);align-items:center}' +
  '.ee-text{margin:0 0 var(--s-5);max-width:42rem;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--muted);font-size:var(--t-sm)}' +
  '</style>'

const ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>'

/** One item's row: its line, its count once it runs long, and remove. forms.js adds and removes rows. */
export function itemRow(value: string, n: number): string {
  const long = value.length > SOFT_ITEM
  return (
    `<li><input name="item" maxlength="${MAX_ITEM}" value="${esc(value)}" aria-label="Line ${n}" autocomplete="off" data-soft="${SOFT_ITEM}">` +
    `<span class="ee-count"${long ? '' : ' hidden'}>${value.length}</span>` +
    `<button type="button" class="ee-x" data-item-remove aria-label="Remove line ${n}" title="Remove">${ICON_X}</button></li>`
  )
}

const hidden = (n: string, val: string) => `<input type="hidden" name="${n}" value="${esc(val)}">`

export interface NewGraderView {
  agent: string
  handle: string
  kind: 'judge' | 'code'
  group: string
  items: string[]
  code?: string
  error?: string
  notice?: { text: string; error?: boolean }
}

/** New grader, on its own page: one-line items (each a judge grader) under an optional group, or a code check. */
export function newGraderPage(v: NewGraderView): Page {
  const list = `${agentBase(v.agent)}/evals`
  const rows = [...v.items, ...Array.from({ length: v.items.length ? 1 : 3 }, () => '')]
  const codes = CODE_GRADERS.filter((c) => c.live)
    .map((c, i) => `<li><label><input type="radio" name="code" value="${esc(c.code)}"${v.code === c.code || (!v.code && i === 0) ? ' checked' : ''}><span>${esc(c.name)}<small>${esc(c.text)}</small></span></label></li>`)
    .join('')
  return page(
    v.error ? 400 : 200,
    'New grader · Languid',
    KIT_CSS +
      EDITOR_CSS +
      AGENT_HEAD('evals') +
      toast(v.notice) +
      `<p class="k-crumb"><a href="${list}">Evals</a></p>` +
      `<div class="ee-head"><h2>New grader</h2></div>` +
      `<form class="ee-form" method="post" action="${list}/new">${hidden('action', 'save')}` +
      `<div class="ee-f"><span class="ee-l" id="ee-kind-l">Kind</span>${segmented({ name: 'kind', value: v.kind, options: [['judge', 'Judged line'], ['code', 'Built-in check']], labelledBy: 'ee-kind-l' })}</div>` +
      `<div class="ee-f ee-judge"><span class="ee-l" id="ee-items-l">Lines</span><ul class="ee-items" aria-labelledby="ee-items-l" data-items data-max="${MAX_GRADED}">${rows.map((r, i) => itemRow(r, i + 1)).join('')}</ul>` +
      `<p class="ee-acts"><button type="button" class="small" data-item-add>Add line</button></p></div>` +
      `<div class="ee-f ee-judge"><label class="ee-l" for="ee-group">Group</label><input id="ee-group" name="group" maxlength="${MAX_NAME}" value="${esc(v.group)}" autocomplete="off"></div>` +
      `<div class="ee-f ee-code"><span class="ee-l" id="ee-code-l">Built-in check</span><ul class="ee-codes" role="radiogroup" aria-labelledby="ee-code-l">${codes}</ul></div>` +
      `<p class="ee-acts"><button class="k-primary">Add</button>${v.error ? `<span class="ee-err" role="alert">${esc(v.error)}</span>` : ''}</p>` +
      `</form>`,
    { path: list, app: true, script: true },
  )
}

export interface GraderPageView {
  agent: string
  handle: string
  rkey: string
  author: 'owner' | 'agent' | 'holdout'
  grader: Grader
  /** The cases that name it: title and link. */
  cases: { name: string; href: string }[]
  /** What the review's rules found (src/eval-review.ts), problems first. */
  review?: ReviewFinding[]
  /** For the judge picker: the agent's grading judge by name, models and the owner's other agents. */
  judges?: { default: string; models: { value: string; name: string }[]; agents: { value: string; name: string }[] }
  error?: string
  notice?: { text: string; error?: boolean }
}

/** A grader's judge picker: the agent's own judge (default), models, the owner's other agents. */
export function judgeOptions(j: NonNullable<GraderPageView['judges']>, picked?: string): string {
  const opt = (m: { value: string; name: string }) => `<option value="${esc(m.value)}"${m.value === picked ? ' selected' : ''}>${esc(m.name)}</option>`
  const known = [...j.models, ...j.agents].some((m) => m.value === picked)
  return (
    `<option value=""${picked ? '' : ' selected'}>${esc(j.default)} (default)</option>` +
    (picked && !known ? opt({ value: picked, name: picked }) : '') +
    (j.agents.length ? `<optgroup label="Models">${j.models.map(opt).join('')}</optgroup><optgroup label="Your agents">${j.agents.map(opt).join('')}</optgroup>` : j.models.map(opt).join(''))
  )
}

const LEVEL: Record<ReviewFinding['level'], string> = { problem: 'Will grade wrongly', warning: 'May grade wrongly', tip: 'Could be better' }

/**
 * The review's findings as a section: each what's wrong, where, and what to write instead, linked to the guide. Empty
 * when there is nothing worth saying. Shared by the grader and case pages.
 */
export function reviewSection(findings: ReviewFinding[] | undefined, o: { tips?: boolean } = {}): string {
  const shown = (findings ?? []).filter((f) => o.tips || f.level !== 'tip')
  if (!shown.length) return ''
  const rows = shown
    .map(
      (f) =>
        `<li><div class="k-row"><span class="k-main"><span class="k-sub">${esc(LEVEL[f.level])}${f.where && f.where !== 'line' && f.where !== 'case' && f.where !== 'grader' ? ` · ${esc(f.where)}` : ''}</span>` +
        `<span class="k-title">${esc(f.message)}${f.quote && !f.message.includes(f.quote) ? ` <q>${esc(f.quote)}</q>` : ''}</span><span class="k-sub">${esc(f.fix)}</span></span></div></li>`,
    )
    .join('')
  return section('Before you rely on it', `<ul class="k-list">${rows}</ul><p class="ee-text"><a href="/docs/evals#writing-a-good-eval">How to write an eval</a></p>`, `<span>${shown.length}</span>`)
}

const BY: Record<string, string> = { owner: 'You', sleep: 'Proposed from your ratings', examiner: 'Proposed by the examiner', agent: 'Written by the agent', feedback: 'From a 👎', migration: 'You', import: 'Imported' }

/** One grader: its line to edit (a judged one), its group, live grading on or off, the cases that use it, Retire. */
export function graderPage(v: GraderPageView): Page {
  const list = `${agentBase(v.agent)}/evals`
  const g = v.grader
  const by = v.author === 'owner' ? '' : `?by=${v.author}`
  const self = `${list}/graders/${encodeURIComponent(v.rkey)}${by}`
  const mine = v.author !== 'agent'
  const back = hidden('grader', v.rkey) + hidden('by', v.author) + hidden('back', 'grader')
  // The owner turns any grader on or off, the agent's proposals too.
  const sw = g.kind !== 'style'
    ? `<form method="post" action="${list}">${hidden('action', 'grader-enable')}${back}${hidden('value', g.enabled ? 'off' : 'on')}` +
      `<button type="submit" class="k-sw" role="switch" aria-checked="${g.enabled && !g.retired}"${g.retired ? ' disabled' : ''} aria-label="Grade live replies on it"><span class="lbl">${g.enabled && !g.retired ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>`
    : ''
  const kind = g.kind === 'code' ? 'Code' : g.kind === 'style' ? 'Style' : 'Judged'
  const sub = [kind, BY[g.provenance?.by ?? 'owner'] ?? '', v.author === 'holdout' ? 'Held out' : '', g.version > 1 ? `Version ${g.version}` : ''].filter(Boolean).join(' · ')
  const live = `<ul class="k-list"><li><div class="k-row"><span class="k-main"><span class="k-title">Grade live replies</span><span class="k-sub">${esc(sub)}</span></span><span class="k-do">${sw}</span></div></li></ul>`
  const edit =
    mine && g.kind === 'judge' && !g.retired
      ? `<form class="ee-form" method="post" action="${self}">${hidden('action', 'save')}` +
        `<div class="ee-f"><label class="ee-l" for="ee-title">Title</label><input id="ee-title" name="title" maxlength="40" value="${esc(g.title ?? '')}" autocomplete="off"></div>` +
        `<div class="ee-f"><label class="ee-l" for="ee-text">Line</label><input id="ee-text" name="text" required maxlength="${MAX_ITEM}" value="${esc(g.text)}" autocomplete="off"></div>` +
        `<div class="ee-f"><label class="ee-l" for="ee-group">Group</label><input id="ee-group" name="group" maxlength="${MAX_NAME}" value="${esc(g.group ?? '')}" autocomplete="off"></div>` +
        (v.judges ? `<div class="ee-f"><label class="ee-l" for="ee-judge">Judge</label><select id="ee-judge" name="judge">${judgeOptions(v.judges, g.judge)}</select></div>` : '') +
        `<p class="ee-acts"><button class="k-primary">Save</button>${v.error ? `<span class="ee-err" role="alert">${esc(v.error)}</span>` : ''}</p></form>`
      : `<p class="ee-text">${esc(g.text)}</p>`
  const cases = v.cases.length ? section('Cases', `<ul class="k-list">${v.cases.map((c) => `<li><a class="k-row" href="${esc(c.href)}"><span class="k-main"><span class="k-title">${esc(c.name)}</span></span></a></li>`).join('')}</ul>`, `<span>${v.cases.length}</span>`) : ''
  const retire = mine
    ? `<form class="ee-del" method="post" action="${list}">${hidden('action', 'grader-retire')}${back}${hidden('value', g.retired ? 'off' : 'on')}<button class="${g.retired ? 'small' : 'k-quiet'}">${g.retired ? 'Restore' : 'Retire grader'}</button></form>`
    : ''
  return page(
    v.error ? 400 : 200,
    `${g.title?.trim() || g.name} · Languid`,
    KIT_CSS +
      EDITOR_CSS +
      AGENT_HEAD('evals') +
      toast(v.notice) +
      `<p class="k-crumb"><a href="${list}">Evals</a></p>` +
      `<div class="ee-head"><h2>${esc(g.title?.trim() || g.name)}</h2>${g.title?.trim() ? `<p class="ee-text">${esc(g.name)}</p>` : ''}${g.retired ? '<p class="ee-text">Retired</p>' : ''}${g.when ? `<p class="ee-text">When: ${esc(g.when)}</p>` : ''}</div>` +
      live +
      edit +
      reviewSection(v.review, { tips: true }) +
      cases +
      retire,
    { path: list, app: true },
  )
}
