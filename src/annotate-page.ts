// Labels under Training (src/annotate-service.ts): an agent's annotation tasks, and one task an item at a time.
// One question at a time: plain forms whose answer buttons save and go on; annotate.js adds keys (p, f, n; a, b, t;
// s or → skips, ← goes back).

import crypto from 'node:crypto'
import { AnnotateError, type AnnotateService } from './annotate-service.ts'
import { checkName, TRAINING_PATH } from './training.ts'
import { CHEVRON, KIT_CSS, section, tag } from './ui-kit.ts'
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
  '.an-q{max-width:46rem;margin:var(--s-5) 0 0;padding:var(--s-4) 0 0;border-top:var(--hairline) solid var(--hair)}' +
  '.an-q h2{margin:0 0 var(--s-1);font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-weight:var(--w-regular);font-size:var(--d-sm);line-height:1.3}' +
  '.an-q p{margin:0 0 var(--s-4);color:var(--ink2);font-size:var(--t-md);white-space:pre-wrap;overflow-wrap:anywhere}' +
  '.an-vals{display:grid;grid-template-columns:repeat(auto-fit,minmax(6rem,1fr));gap:var(--s-2);margin:0}' +
  '.app-body>main .an-vals button{height:calc(var(--control) + var(--s-4));padding:0 var(--s-4);border:var(--hairline) solid var(--muted);border-radius:var(--r-pill);background:transparent;color:var(--fg);font-size:var(--t-md);cursor:pointer}' +
  '.app-body>main .an-vals button:hover{border-color:var(--fg);background:var(--tint2)}' +
  '.app-body>main .an-vals button[aria-pressed=true]{background:var(--fg);border-color:var(--fg);color:var(--bg)}' +
  '.an-vals kbd{margin-left:var(--s-2);font:inherit;font-size:var(--t-xs);color:var(--muted)}.an-vals button[aria-pressed=true] kbd{color:inherit}' +
  '@media(pointer:coarse){.an-vals kbd{display:none}}' +
  '.an-nav{display:flex;justify-content:space-between;align-items:center;gap:var(--s-3);max-width:46rem;margin:var(--s-4) 0 var(--s-6);font-size:var(--t-sm);color:var(--muted)}' +
  '.an-bar{height:2px;max-width:46rem;margin:0 0 var(--s-5);background:var(--hair)}.an-bar i{display:block;height:100%;background:var(--fg)}' +
  '</style>'

export const ANNOTATE_JS = `(()=>{if(window.__languidAnnotate)window.__languidAnnotate.abort();const life=new AbortController();window.__languidAnnotate=life;const f=document.querySelector('form[data-annotate]');if(!f)return;
const keys={p:'pass',f:'fail',n:'na',a:'a',b:'b',t:'tie'};const go=s=>{const a=document.querySelector(s);if(a){location.href=a.href;return true}return false};
f.addEventListener('submit',()=>f.querySelectorAll('button').forEach(b=>{b.disabled=true}));
document.addEventListener('keydown',e=>{if(e.metaKey||e.ctrlKey||e.altKey||e.repeat)return;const t=e.target;if(t&&(t.tagName==='INPUT'||t.tagName==='TEXTAREA'||t.isContentEditable))return;
const k=e.key.toLowerCase();if((k==='s'||k==='arrowright')&&go('[data-skip]')){e.preventDefault();return}
if(k==='arrowleft'&&go('[data-back]')){e.preventDefault();return}
const v=keys[k];const b=v&&f.querySelector('button[value="'+v+'"]');if(b){e.preventDefault();b.click()}},{signal:life.signal});})();`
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

/** One task, one question at a time: the item, its question, big answer buttons that save and go on; Back and Skip. */
export function labelTaskPage(v: { agent: string; one: One; summary?: List['tasks'][number]; notice?: Notice }): Page {
  const { one } = v
  const t = one.task
  const path = labelsPath(v.agent, t.key)
  const pct = one.steps ? Math.round((1000 * one.answered) / one.steps) / 10 : 0
  const sub = esc([`${one.answered} of ${one.steps}`, t.blind ? 'Sources hidden' : ''].filter(Boolean).join(' · '))
  const acts = `<a class="k-btn" href="${path}.json" download>Export</a>`
  let body = `<div class="an-bar" role="progressbar" aria-label="Answered" aria-valuemin="0" aria-valuemax="${one.steps}" aria-valuenow="${one.answered}"><i style="width:${pct}%"></i></div>`
  const item = one.item
  const q = one.question
  if (item && q && one.at) {
    const c = item.context
    const ctx =
      `<div class="an-ctx">${c.earlier?.length ? `<ul class="earlier">${c.earlier.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}` +
      `${c.from || c.channel ? `<span class="who">${esc([c.from, c.channel].filter(Boolean).join(' · '))}</span>` : ''}<p class="an-msg">${esc(c.message)}</p></div>`
    const names = item.candidates.length > 1 ? ['A', 'B'] : ['Reply']
    const cands = `<div class="an-cands">${item.candidates
      .map((k, i) => `<div class="an-cand"><h3>${names[i]}${k.source ? ` · ${esc(k.source)}` : ''}</h3><p>${esc(k.text)}</p>${k.calls?.length ? `<p class="calls">${esc(k.calls.join(' · '))}</p>` : ''}</div>`)
      .join('')}</div>`
    const options: [string, string, string][] = q.kind === 'pick' ? [['a', 'A', 'a'], ['b', 'B', 'b'], ['tie', 'Tie', 't']] : [['pass', 'Pass', 'p'], ['fail', 'Fail', 'f'], ...(q.allowNa ? [['na', 'N/A', 'n'] as [string, string, string]] : [])]
    const title = q.title && q.title !== q.text ? q.title : ''
    const form =
      `<form class="an-q" method="post" action="${path}" data-annotate><input type="hidden" name="action" value="answer"><input type="hidden" name="item" value="${esc(item.key)}"><input type="hidden" name="question" value="${esc(q.id)}">` +
      `<h2>${esc(title || q.text)}</h2>${title ? `<p>${esc(q.text)}</p>` : ''}` +
      `<div class="an-vals">${options.map(([val, label, key]) => `<button name="value" value="${val}" aria-pressed="${one.value === val}">${label}<kbd aria-hidden="true">${key}</kbd></button>`).join('')}</div></form>`
    const back = one.at > 1 ? `<a data-back href="${path}?at=${one.at - 1}">Back</a>` : '<span></span>'
    const skip = one.at < one.steps ? `<a data-skip href="${path}?at=${one.at + 1}">Skip</a>` : '<span></span>'
    body += section(`Reply ${item.index} of ${t.count} · question ${((one.at - 1) % t.questions) + 1} of ${t.questions}`, ctx + cands + form) + `<nav class="an-nav">${back}<span>${one.at} of ${one.steps}</span>${skip}</nav><script src="${ANNOTATE_JS_HREF}" defer data-rerun></script>`
  } else body += `<p class="k-empty">Every question has your answers. <a href="${path}?at=1">Start over</a></p>`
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

/** A labeling form's answer: its question, and the value of the button pressed. */
export function answersFromForm(form: URLSearchParams): { question: string; value: string }[] {
  const q = form.get('question')
  const v = form.get('value')
  return q && v ? [{ question: q, value: v }] : []
}

/** A sentence for an error on the Labels pages; undefined for a task or item that isn't there (a 404). */
export function annotateErrorText(e: unknown): string | undefined {
  if (e instanceof AnnotateError && e.status === 404) return undefined
  const m = e instanceof Error ? e.message : ''
  // Plain text: the toast and the page escape it.
  return m ? m.charAt(0).toUpperCase() + m.slice(1).replace(/([^.!?])$/, '$1.') : 'That failed. Try again.'
}
