// Labels under Training (src/annotate-service.ts): an agent's annotation tasks, and one task an item at a time.
// Plain forms; annotate.js adds keys (p, f, n; a, b, t; s to skip).

import crypto from 'node:crypto'
import { AnnotateError, type AnnotateService } from './annotate-service.ts'
import { checkName, TRAINING_PATH } from './training.ts'
import { CHEVRON, KIT_CSS, section, segmented, tag } from './ui-kit.ts'
import { esc, page, toast, type Page } from './web.ts'

type List = Awaited<ReturnType<AnnotateService['list']>>
type One = Awaited<ReturnType<AnnotateService['item']>>
type Notice = { text: string; error?: boolean }

export const labelsPath = (agent: string, task?: string) => `${TRAINING_PATH}/${encodeURIComponent(agent)}/labels${task ? `/${encodeURIComponent(task)}` : ''}`

const CSS =
  '<style>' +
  '.an-ctx{max-width:46rem;margin:0 0 var(--s-5)}.an-ctx .earlier{margin:0 0 var(--s-2);padding:0;list-style:none;color:var(--muted);font-size:var(--t-sm)}' +
  '.an-ctx .earlier li{margin:0 0 var(--s-1);padding:0;text-indent:0;white-space:pre-wrap;overflow-wrap:anywhere}.an-ctx .earlier li::before{content:none}' +
  '.an-ctx .who{display:block;font-size:var(--t-xs);color:var(--muted);margin:0 0 var(--s-1)}' +
  '.an-msg{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:var(--t-md)}' +
  '.an-cands{display:grid;grid-template-columns:repeat(auto-fit,minmax(16rem,1fr));gap:var(--s-4);max-width:46rem;margin:0 0 var(--s-5)}' +
  '.an-cand{padding:var(--s-3) 0 0;border-top:var(--hairline) solid var(--fg)}.an-cand h3{margin:0 0 var(--s-2);font-family:inherit;font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '.an-cand p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:var(--t-md)}.an-cand .calls{margin:var(--s-2) 0 0;font-size:var(--t-xs);color:var(--muted)}' +
  '.an-qs{list-style:none;margin:0;padding:0;max-width:46rem;border-top:var(--hairline) solid var(--hair)}' +
  '.an-qs>li{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s-2) var(--s-4);margin:0;padding:var(--s-3) var(--s-2);text-indent:0;border-bottom:var(--hairline) solid var(--hair)}.an-qs>li::before{content:none}' +
  '.an-qs .q{flex:1 1 18rem;min-width:0;font-size:var(--t-sm)}.an-qs .q b{display:block;font-weight:var(--w-medium);font-size:var(--t-sm)}.an-qs .q span{color:var(--muted)}' +
  '.an-go{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:var(--s-3);max-width:46rem;padding-top:var(--s-4)}.an-go input{flex:1 1 14rem;min-width:0}' +
  '.an-table{width:100%;max-width:46rem;border-collapse:collapse;font-size:var(--t-sm)}.an-table th{font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);text-align:left;padding:var(--s-2)}' +
  '.an-table td{padding:var(--s-2);border-top:var(--hairline) solid var(--hair)}.an-table .n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}' +
  '.an-table td:first-child{width:100%;max-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
  '@media(max-width:47.99rem){.an-table .opt{display:none}}' +
  '</style>'

export const ANNOTATE_JS = `(()=>{const f=document.querySelector('form[data-annotate]');if(!f)return;
const keys={p:'pass',f:'fail',n:'na',a:'a',b:'b',t:'tie'};
document.addEventListener('keydown',e=>{if(e.metaKey||e.ctrlKey||e.altKey)return;const t=e.target;if(t&&(t.tagName==='INPUT'&&t.type==='text'||t.tagName==='TEXTAREA'))return;
const k=e.key.toLowerCase();if(k==='s'){const s=document.querySelector('[data-skip]');if(s){e.preventDefault();location.href=s.href}return}
if(k==='enter'){e.preventDefault();f.requestSubmit();return}
const v=keys[k];if(!v)return;const groups=[...f.querySelectorAll('[role=radiogroup]')];
const g=groups.find(x=>!x.querySelector('input:checked')&&x.querySelector('input[value="'+v+'"]'))||groups.find(x=>x.contains(document.activeElement)&&x.querySelector('input[value="'+v+'"]'));
const i=g&&g.querySelector('input[value="'+v+'"]');if(i){e.preventDefault();i.checked=true;i.focus()}});})();`
export const ANNOTATE_JS_HREF = `/annotate.js?v=${crypto.createHash('sha256').update(ANNOTATE_JS).digest('hex').slice(0, 10)}`

const head = (agent: string, who: string, title: string, sub: string, acts = '', trail = '') =>
  `${KIT_CSS}${CSS}<p class="k-crumb"><a href="${TRAINING_PATH}">Training</a> · ${esc(who)}${trail}</p><div class="k-head"><div><h1>${esc(title)}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${acts ? `<div class="k-acts">${acts}</div>` : ''}</div>`

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** An agent's tasks: each opens its labeling; Add replies makes one from the newest replies. */
export function labelsPage(v: { agent: string; list: List; notice?: Notice }): Page {
  const base = labelsPath(v.agent)
  const row = (t: List['tasks'][number]) =>
    `<li><a class="k-row" href="${labelsPath(v.agent, t.key)}"><span class="k-main"><span class="k-title">${esc(t.name)}</span>` +
    `<span class="k-sub">${esc(`${plural(t.count, t.itemKind === 'pair' ? 'pair' : 'reply', t.itemKind === 'pair' ? 'pairs' : 'replies')} · ${plural(t.questions.length, 'question')}`)}</span></span>` +
    `${t.answered >= t.count ? tag('Done', 'on') : ''}<span class="k-meta">${t.answered} of ${t.count}</span>${CHEVRON}</a></li>`
  const acts =
    (v.list.tasks.length ? `<a class="k-btn" href="${base}.json" download>Export</a>` : '') +
    `<form method="post" action="${base}"><input type="hidden" name="action" value="replies"><button class="k-primary">Add replies</button></form>`
  const body = v.list.tasks.length ? section('Tasks', `<ul class="k-list">${v.list.tasks.map(row).join('')}</ul>`) : `<p class="k-empty">No tasks yet.</p>`
  return page(200, `Labels · ${v.list.agent} · Training · Languid`, `${head(v.agent, v.list.agent, 'Labels', '', acts)}${toast(v.notice)}${body}`, { path: TRAINING_PATH, app: true })
}

/** What each question got, and how often the agent's judge agreed with the owner on it. */
function answersTable(questions: List['tasks'][number]['questions']): string {
  if (!questions.length) return ''
  const n = (x?: number) => `${x ?? 0}`
  const rows = questions
    .map((q) => {
      const c = q.counts
      const counts = q.kind === 'pick' ? `A ${n(c.a)} · B ${n(c.b)} · tie ${n(c.tie)}` : `${n(c.pass)} · ${n(c.fail)}${q.allowNa ? ` · ${n(c.na)}` : ''}`
      const agree = q.agreement ? `${q.agreement.agreed}/${q.agreement.of}${q.agreement.validated ? '' : ` ${tag('Not validated', 'bad')}`}` : ''
      return `<tr><td title="${esc(q.text)}">${esc(q.title ?? (q.check ? checkName(q.check) : q.text))}</td><td class="n">${counts}</td><td class="n opt">${agree}</td></tr>`
    })
    .join('')
  return section('Answers', `<table class="an-table"><thead><tr><th>Question</th><th class="n">Pass · fail · n/a</th><th class="n opt">Judge</th></tr></thead><tbody>${rows}</tbody></table>`)
}

/** One task: the next item to answer (or the one asked for), the answers so far, export and delete. */
export function labelTaskPage(v: { agent: string; one: One; summary?: List['tasks'][number]; notice?: Notice }): Page {
  const { one } = v
  const t = one.task as { key: string; name: string; itemKind: 'reply' | 'pair'; questions: { id: string; text: string; kind: 'passFail' | 'pick'; allowNa?: boolean; title?: string; check?: string }[]; count: number; blind: boolean }
  const path = labelsPath(v.agent, t.key)
  const item = one.item as undefined | { key: string; index: number; context: { message: string; from?: string; earlier?: string[]; channel?: string }; candidates: { text: string; calls?: string[]; source?: string }[] }
  const had = new Map(((one.answer as { answers?: { question: string; value: string }[] } | undefined)?.answers ?? []).map((a) => [a.question, a.value]))
  const note = (one.answer as { note?: string } | undefined)?.note ?? ''
  const sub = esc([`${one.answered} of ${t.count}`, t.blind ? 'Sources hidden' : ''].filter(Boolean).join(' · '))
  const acts = `<a class="k-btn" href="${path}.json" download>Export</a>`
  let body = ''
  if (item) {
    const c = item.context
    const ctx =
      `<div class="an-ctx">${c.earlier?.length ? `<ul class="earlier">${c.earlier.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}` +
      `${c.from || c.channel ? `<span class="who">${esc([c.from, c.channel].filter(Boolean).join(' · '))}</span>` : ''}<p class="an-msg">${esc(c.message)}</p></div>`
    const names = item.candidates.length > 1 ? ['A', 'B'] : ['Reply']
    const cands = `<div class="an-cands">${item.candidates
      .map((k, i) => `<div class="an-cand"><h3>${names[i]}${k.source ? ` · ${esc(k.source)}` : ''}</h3><p>${esc(k.text)}</p>${k.calls?.length ? `<p class="calls">${esc(k.calls.join(' · '))}</p>` : ''}</div>`)
      .join('')}</div>`
    const qs = t.questions
      .map((q, i) => {
        const id = `an-q${i}`
        const options: [string, string][] = q.kind === 'pick' ? [['a', 'A'], ['b', 'B'], ['tie', 'Tie']] : [['pass', 'Pass'], ['fail', 'Fail'], ...(q.allowNa ? [['na', 'N/A'] as [string, string]] : [])]
        const title = q.title && q.title !== q.text ? `<b>${esc(q.title)}</b>` : ''
        return `<li><span class="q" id="${id}">${title}<span>${esc(q.text)}</span></span><input type="hidden" name="q" value="${esc(q.id)}">${segmented({ name: `v:${q.id}`, value: had.get(q.id) ?? '', options, labelledBy: id, size: 'sm' })}</li>`
      })
      .join('')
    const form =
      `<form method="post" action="${path}" data-annotate><input type="hidden" name="action" value="answer"><input type="hidden" name="item" value="${esc(item.key)}">` +
      `<ul class="an-qs">${qs}</ul><div class="an-go"><input name="note" value="${esc(note)}" maxlength="500" placeholder="Note" aria-label="Note">` +
      `<a class="k-btn" data-skip href="${path}?after=${encodeURIComponent(item.key)}">Skip</a><button class="k-primary">Save</button></div></form>`
    body = section(`${item.index} of ${t.count}`, ctx + cands + form) + `<script src="${ANNOTATE_JS_HREF}" defer></script>`
  } else body = `<p class="k-empty">Every item has your answers.</p>`
  const del =
    `<div class="k-danger"><details><summary class="k-quiet">Delete task</summary><form method="post" action="${path}" class="k-inline"><input type="hidden" name="action" value="delete">` +
    `<span>${esc(`Delete ${t.name} and every answer?`)}</span><a class="k-btn" href="${path}">Keep</a><button class="k-danger-go">Delete</button></form></details></div>`
  return page(
    200,
    `${t.name} · Labels · Training · Languid`,
    `${head(v.agent, one.agent, t.name, sub, acts, ` · <a href="${labelsPath(v.agent)}">Labels</a>`)}${toast(v.notice)}${body}${v.summary ? answersTable(v.summary.questions) : ''}${del}`,
    { path: TRAINING_PATH, app: true },
  )
}

/** A labeling form's answers: one per question with a value; the questions come from hidden `q` fields. */
export function answersFromForm(form: URLSearchParams): { question: string; value: string }[] {
  return form
    .getAll('q')
    .map((q) => ({ question: q, value: form.get(`v:${q}`) ?? '' }))
    .filter((a) => a.value)
}

/** A sentence for an error on the Labels pages; undefined for a task or item that isn't there (a 404). */
export function annotateErrorText(e: unknown): string | undefined {
  if (e instanceof AnnotateError && e.status === 404) return undefined
  const m = e instanceof Error ? e.message : ''
  return esc(m ? m.charAt(0).toUpperCase() + m.slice(1).replace(/([^.!?])$/, '$1.') : 'That failed. Try again.')
}
