// The grader editor: a full-screen page like a document (Cameron, 2026-12-16: "a rubric editor that's like a
// fullscreen doc editor"). One eval (a group of graders, or one grader) is the document: its name as the title, each
// grader a line, and the focused line opens to what the judge is told besides it (where it comes up, what passes,
// what fails, notes, who judges, labelled replies). Under each line, how it has graded so far and the editor's hints
// (src/grader-help.ts). Check asks Jev about every line; Try runs the focused line on recent replies, in two choice
// orders, writing nothing. The page works as a plain form: Done saves without script; grader-editor-js.ts adds the
// rest by asking the service, which renders every fragment here.

import { CODE_GRADERS, scopeOf, type Grader, type GraderExample } from './graders.ts'
import type { DraftLine, Hint } from './grader-help.ts'
import { GRADER_EDITOR_JS_HREF } from './grader-editor-js.ts'
import { judgeOptions, type GraderPageView } from './eval-editor.ts'
import { KIT_CSS, segmented } from './ui-kit.ts'
import { agentBase, AGENT_HEAD, esc, page, toast, type Page } from './web.ts'

type Judges = NonNullable<GraderPageView['judges']>

/** How a grader has graded live replies, from the agent's grades. */
export interface GraderStat {
  pass: number
  fail: number
  na: number
}

/** A recent reply, offered as an example ("From a reply") and graded by Try. */
export interface RecentReply {
  uri: string
  cid: string
  message: string
  reply: string
  at: string
}

/** One line on the page: what was posted or stored, its key, its stats and hints. */
export interface EditorLine extends DraftLine {
  stat?: GraderStat
  hints: Hint[]
}

export interface EditorView {
  agent: string
  /** Where the form posts: this page. */
  self: string
  group: string
  lines: EditorLine[]
  /** The line to open first. */
  focus?: number
  /** Code checks (owner's page only): each live one, on or off. */
  codes?: { code: string; on: boolean }[]
  replies: RecentReply[]
  /** The judge's name, for the meta line. */
  judge: string
  /** The judge picker's choices (src/llm-judge.ts). */
  judges?: Judges
  heldOut?: boolean
  error?: string
  notice?: { text: string; error?: boolean }
}

const ICON_BACK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 7-5 5 5 5"/></svg>'
const ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>'
const ICON_PASS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>'
const ICON_FAIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>'
const ICON_NA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><path d="M7 12h10"/></svg>'

const pct = (n: number, of: number) => `${Math.round((n / of) * 100)}%`

/** A line's record of grading: pass share of those it came up in, and how often it was not applicable. */
export function statHtml(s?: GraderStat): string {
  const graded = s ? s.pass + s.fail : 0
  const all = s ? graded + s.na : 0
  if (!s || !all) return '<span class="ge-stat">Not graded yet</span>'
  return `<span class="ge-stat">${graded ? `${pct(s.pass, graded)} pass` : 'No pass or fail'} · ${pct(s.na, all)} n/a · ${all} graded</span>`
}

/** A line's hint tags; a structural one offers its code check. */
export function hintsHtml(hints: Hint[]): string {
  return hints
    .map((h) => {
      const code = h.code ? CODE_GRADERS.find((c) => c.code === h.code) : undefined
      return `<span class="ge-tag${h.checked ? ' checked' : ''}" data-hint="${esc(h.key)}"${h.note ? ` title="${esc(h.note)}"` : ''}>${esc(h.label)}</span>` + (code ? `<button type="button" class="ge-link" data-ge-use-code="${esc(code.code)}">Use code check</button>` : '') + (h.key === 'checks' ? '<button type="button" class="ge-link" data-ge-split>Split</button>' : '')
    })
    .join('')
}

const fieldName = (n: number | string, k: string) => `g.${n}.${k}`

/** One labelled example row: its verdict, the reply, the message it answered, why. */
export function exampleRow(n: number | string, m: number | string, e: Partial<GraderExample> = {}): string {
  const f = (k: string) => `g.${n}.ex.${m}.${k}`
  const v = e.verdict ?? 'pass'
  return (
    `<li class="ge-ex" data-ex="${esc(String(m))}">` +
    segmented({ name: f('verdict'), value: v, size: 'sm', label: 'Verdict', options: [['pass', `${ICON_PASS}<span class="ge-vh">Pass</span>`], ['fail', `${ICON_FAIL}<span class="ge-vh">Fail</span>`], ['not_applicable', `${ICON_NA}<span class="ge-vh">Not applicable</span>`]] }) +
    `<div class="ge-ex-body">` +
    `<textarea name="${f('message')}" rows="1" maxlength="500" placeholder="Message" aria-label="Message">${esc(e.message ?? '')}</textarea>` +
    `<textarea name="${f('reply')}" rows="2" maxlength="1000" placeholder="Reply" aria-label="Reply">${esc(e.reply ?? '')}</textarea>` +
    `<input name="${f('why')}" maxlength="200" placeholder="Why" aria-label="Why" value="${esc(e.why ?? '')}" autocomplete="off">` +
    `<input type="hidden" name="${f('uri')}" value="${esc(e.source?.uri ?? '')}"><input type="hidden" name="${f('cid')}" value="${esc(e.source?.cid ?? '')}">` +
    `</div><button type="button" class="ge-x" data-ge-ex-remove aria-label="Remove example" title="Remove">${ICON_X}</button></li>`
  )
}

/** One grader line: the text as an auto-growing area, its stats and hints, and its guidance (open when focused). */
export function lineHtml(n: number | string, l: Partial<EditorLine> = {}, o: { open?: boolean; number?: number; judges?: Judges } = {}): string {
  const f = (k: string) => fieldName(n, k)
  const id = (k: string) => `ge-${n}-${k}`
  // Shown as inferred until the owner picks one (graders.ts scopeOf); an inferred scope isn't saved.
  const scope = l.scope ?? scopeOf({ text: l.text ?? '', ...(l.when ? { when: l.when } : {}) })
  const area = (k: 'passWhen' | 'failWhen' | 'notes', label: string, max: number) =>
    `<div class="ge-f"><label class="ge-l" for="${id(k)}">${label}</label><textarea id="${id(k)}" name="${f(k)}" rows="1" maxlength="${max}">${esc(l[k] ?? '')}</textarea></div>`
  return (
    `<li class="ge-line${o.open ? ' open' : ''}" data-line="${esc(String(n))}">` +
    `<input type="hidden" name="${f('key')}" value="${esc(l.key ?? '')}">` +
    `<textarea class="ge-text" name="${f('text')}" rows="1" maxlength="1200" placeholder="A reply that passes does…" aria-label="Grader ${o.number ?? ''}">${esc(l.text ?? '')}</textarea>` +
    `<div class="ge-under">${statHtml(l.stat)}<span class="ge-tags" data-ge-tags>${hintsHtml(l.hints ?? [])}</span></div>` +
    `<div class="ge-more">` +
    `<div class="ge-f"><label class="ge-l" for="${id('title')}">Title</label><input id="${id('title')}" class="ge-short" name="${f('title')}" maxlength="40" value="${esc(l.title ?? '')}" autocomplete="off"></div>` +
    `<div class="ge-f"><span class="ge-l" id="${id('scope-l')}">Applies when</span>` +
    `<div class="ge-scope">${segmented({ name: f('scope'), value: scope, size: 'sm', labelledBy: id('scope-l'), options: [['always', 'Every reply'], ['when', 'When']] })}` +
    `<input type="hidden" name="${f('scopeSet')}" value="${l.scope ? '1' : ''}" data-ge-scope-set><span class="ge-inferred"${l.scope ? ' hidden' : ''}>Inferred</span></div>` +
    `<textarea class="ge-when" name="${f('when')}" rows="1" maxlength="600" aria-labelledby="${id('scope-l')}" placeholder="The situation">${esc(l.when ?? '')}</textarea></div>` +
    area('passWhen', 'Passes when', 600) +
    area('failWhen', 'Fails when', 600) +
    area('notes', 'Notes for the judge', 1000) +
    (o.judges ? `<div class="ge-f"><label class="ge-l" for="${id('judge')}">Judge</label><select id="${id('judge')}" class="ge-judge" name="${f('judge')}">${judgeOptions(o.judges, l.judge)}</select></div>` : '') +
    `<div class="ge-f"><span class="ge-l">Examples</span><ul class="ge-exs" data-ge-exs>${(l.examples ?? []).map((e, m) => exampleRow(n, m, e)).join('')}</ul>` +
    `<p class="ge-acts"><button type="button" class="small" data-ge-ex-add>Add example</button><button type="button" class="small" data-ge-from>From a reply</button></p></div>` +
    `<div class="ge-split" data-ge-split-out></div>` +
    `</div></li>`
  )
}

/** Try's result for one line: each reply's verdict, a tally, and whether the verdicts held in another choice order. */
export interface TryRow {
  message: string
  reply: string
  verdict: 'pass' | 'fail' | 'na' | 'unclear'
  /** The verdict with the choices rotated. */
  rotated: 'pass' | 'fail' | 'na' | 'unclear'
  href?: string
}

const WORD = { pass: 'Pass', fail: 'Fail', na: 'Not applicable', unclear: 'No answer' } as const
const ICON = { pass: ICON_PASS, fail: ICON_FAIL, na: ICON_NA, unclear: ICON_NA } as const

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function tryHtml(rows: TryRow[] | { error: string }, text: string): string {
  if ('error' in rows) return `<p class="ge-err" role="alert">${esc(rows.error)}</p>`
  if (!rows.length) return '<p class="ge-muted">No recent replies to try.</p>'
  const n = (v: TryRow['verdict']) => rows.filter((r) => r.verdict === v).length
  const changed = rows.filter((r) => r.verdict !== r.rotated)
  return (
    `<p class="ge-try-line">${esc(short(text, 160))}</p>` +
    `<p class="ge-tally"><span>${n('pass')} pass</span><span>${n('fail')} fail</span><span>${n('na')} n/a</span>${n('unclear') ? `<span>${n('unclear')} no answer</span>` : ''}</p>` +
    `<p class="ge-order${changed.length ? ' bad' : ''}">${changed.length ? `${changed.length} of ${rows.length} changed with the options reordered` : 'Same verdict in any option order'}</p>` +
    `<ol class="ge-tries">${rows
      .map(
        (r) =>
          `<li class="v-${r.verdict}"><span class="ge-v" title="${WORD[r.verdict]}">${ICON[r.verdict]}<span class="ge-vh">${WORD[r.verdict]}</span></span><span class="ge-tm">` +
          `${r.message ? `<span class="ge-q">${esc(short(r.message, 140))}</span>` : ''}<span class="ge-a">${esc(short(r.reply, 280))}</span>` +
          `${r.verdict !== r.rotated ? `<span class="ge-flip">Reordered: ${WORD[r.rotated]}</span>` : ''}${r.href ? `<a href="${esc(r.href)}">Open</a>` : ''}</span></li>`,
      )
      .join('')}</ol>`
  )
}

/** Split's proposal: the parts to confirm, each editable, and the button that makes them. */
export function splitHtml(n: number | string, key: string | undefined, parts: string[]): string {
  if (!parts.length) return '<p class="ge-muted">No split found.</p>'
  return (
    `<div class="ge-split-box"><span class="ge-l">Split into</span><ol>${parts.map((p) => `<li><input name="split.part" value="${esc(p)}" maxlength="300" aria-label="Part" autocomplete="off"></li>`).join('')}</ol>` +
    `<p class="ge-acts"><button type="button" class="small" data-ge-split-go="${esc(String(n))}"${key ? '' : ' disabled title="Save first"'}>Split into ${parts.length}</button><button type="button" class="k-quiet small" data-ge-split-cancel>Cancel</button></p></div>`
  )
}

const CSS =
  '<style>' +
  // A layer over the app shell: no rail, no app bar, the page's own bar on top.
  'body:has(.ge) .app-nav,body:has(.ge) .app-top,body:has(.ge) .foot{display:none}' +
  '.ge{position:fixed;inset:0;z-index:40;display:flex;flex-direction:column;background:var(--bg);color:var(--fg)}' +
  '.ge-bar{flex:none;display:flex;align-items:center;gap:var(--s-3);height:64px;padding:0 var(--s-5);border-bottom:var(--hairline) solid var(--hair);box-sizing:border-box}' +
  '.ge-bar .ge-back{display:inline-flex;align-items:center;gap:var(--s-1);height:var(--control);padding:0 var(--s-2) 0 var(--s-1);margin-left:calc(-1 * var(--s-2));border-radius:var(--r-pill);color:var(--fg);text-decoration:none;font-size:var(--t-md)}' +
  '.ge-bar .ge-back:hover{background:var(--tint)}.ge-back svg{width:20px;height:20px}' +
  '.ge-state{font-size:var(--t-sm);color:var(--muted);white-space:nowrap}.ge-state.dirty{color:var(--fg)}' +
  '.ge-sp{flex:1}' +
  '.app-body>main .ge-bar button{margin:0}' +
  '.ge-try-open{display:none}' +
  '.ge-body{flex:1;min-height:0;display:flex}' +
  '.ge-doc{flex:1;min-width:0;overflow-y:auto;padding:var(--s-7) var(--s-5) 30vh}' +
  '.app-body>main .ge .ge-doc>*{max-width:44rem;margin-left:auto;margin-right:auto}' +
  '.app-body>main .ge textarea.ge-title{padding:0;margin:0 auto var(--s-2);max-width:44rem;border:0;background:transparent;font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-weight:400;font-size:var(--d-lg);line-height:1.15;outline:0;min-height:1.15em}' +
  '.ge-title::placeholder{color:var(--faint)}' +
  '.ge-meta{margin-top:0;margin-bottom:var(--s-6);font-size:var(--t-sm);color:var(--muted)}' +
  '.ge-err{color:var(--red);font-size:var(--t-sm)}.ge-muted{color:var(--muted);font-size:var(--t-sm);margin:0}' +
  '.ge-lines{list-style:none;margin:0 auto;padding:0;counter-reset:ge}' +
  '.ge-line{position:relative;margin:0;padding:var(--s-3) 0 var(--s-3);text-indent:0;border-bottom:var(--hairline) solid var(--hair);counter-increment:ge}.ge-line::before{content:none}' +
  '.ge-line::after{content:counter(ge);position:absolute;left:-2.25rem;top:calc(var(--s-3) + .2rem);width:1.5rem;text-align:right;font-size:var(--t-sm);color:var(--faint);font-variant-numeric:tabular-nums}' +
  '.app-body>main .ge textarea{display:block;width:100%;max-width:none;margin:0;resize:none;overflow:hidden;box-sizing:border-box;font:inherit;color:var(--fg)}' +
  '.app-body>main .ge textarea.ge-text{padding:0;border:0;background:transparent;font-size:var(--t-lg);line-height:1.45;outline:0;min-height:1.45em}' +
  '.ge-text::placeholder{color:var(--faint)}' +
  '.ge-under{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-1) var(--s-2);min-height:22px;margin-top:var(--s-1)}' +
  '.ge-stat{font-size:var(--t-xs);color:var(--muted);font-variant-numeric:tabular-nums}' +
  '.ge-tags{display:contents}' +
  '.ge-tag{display:inline-flex;align-items:center;height:22px;padding:0 8px;border:var(--hairline) solid var(--line);border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--fg);white-space:nowrap}' +
  '.ge-tag.checked{border-color:var(--amber);color:var(--fg)}' +
  '.app-body>main .ge button.ge-link{height:22px;padding:0 var(--s-1);border:0;background:transparent;color:var(--muted);font-size:var(--t-xs);text-decoration:underline;text-underline-offset:2px}' +
  '.app-body>main .ge button.ge-link:hover{color:var(--fg);background:transparent}' +
  // The focused line opens to its guidance; without script every line is open.
  '.ge-more{display:grid;gap:var(--s-4);margin:var(--s-4) 0 var(--s-2)}' +
  '.ge.js .ge-line:not(.open) .ge-more{display:none}' +
  '.ge-f{display:grid;gap:var(--s-2);min-width:0}' +
  '.ge-l{font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}' +
  '.app-body>main .ge .ge-f textarea,.app-body>main .ge .ge-ex-body textarea{padding:var(--s-2) var(--s-3);border:var(--hairline) solid var(--line);border-radius:var(--r-block);background:transparent;font-size:var(--t-md);line-height:1.45}' +
  '.app-body>main .ge .ge-f textarea:focus,.app-body>main .ge .ge-ex-body :is(textarea,input):focus{outline:0;border-color:var(--fg)}' +
  // A When grader names its situation; Every reply needs none.
  '.ge-f:has(input[value=always]:checked) .ge-when{display:none}' +
  '.ge-scope{display:flex;align-items:center;gap:var(--s-2)}.ge-inferred{font-size:var(--t-xs);color:var(--muted)}.ge-inferred[hidden]{display:none}' +
  '.app-body>main .ge select.ge-judge{width:auto;max-width:20rem;margin:0}' +
  '.app-body>main .ge input.ge-short{width:100%;max-width:20rem;height:var(--control-sm);margin:0;padding:0 var(--s-3);border:var(--hairline) solid var(--line);border-radius:var(--r-pill);background:transparent;font-size:var(--t-sm)}' +
  '.app-body>main .ge input.ge-short:focus{outline:0;border-color:var(--fg)}' +
    '.ge-exs{list-style:none;margin:0;padding:0;display:grid;gap:var(--s-3)}' +
  '.ge-ex{display:flex;align-items:flex-start;gap:var(--s-2);margin:0;padding:0;text-indent:0}.ge-ex::before{content:none}' +
  '.ge-ex-body{flex:1;min-width:0;display:grid;gap:var(--s-1)}' +
  '.app-body>main .ge .ge-ex-body input{width:100%;max-width:none;height:var(--control-sm);margin:0;padding:0 var(--s-3);border:var(--hairline) solid var(--line);border-radius:var(--r-pill);background:transparent;font-size:var(--t-sm)}' +
  '.ge-ex .k-seg svg,.ge-v svg{width:16px;height:16px}' +
  '.ge-vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}' +
  '.app-body>main .ge .ge-x{flex:none;display:grid;place-items:center;width:var(--control-sm);height:var(--control-sm);padding:0;border:0;border-radius:var(--r-pill);background:transparent;color:var(--muted)}' +
  '.app-body>main .ge .ge-x:hover{background:var(--tint);color:var(--fg)}.ge-x svg{width:16px;height:16px}' +
  '.ge-acts{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2);margin:0}' +
  '.ge-split-box{display:grid;gap:var(--s-2);padding:var(--s-3);border:var(--hairline) solid var(--line);border-radius:var(--r-panel)}' +
  '.ge-split-box ol{margin:0;padding-left:1.25rem;display:grid;gap:var(--s-1)}.app-body>main .ge .ge-split-box input{width:100%;max-width:none;margin:0}' +
  '.ge-add{margin:var(--s-4) auto var(--s-7)}' +
  // Code checks: a switch a row.
  '.ge-codes{list-style:none;margin:0 auto;padding:0;border-top:var(--hairline) solid var(--hair)}' +
  '.ge-codes li{margin:0;padding:0;text-indent:0;border-bottom:var(--hairline) solid var(--hair)}.ge-codes li::before{content:none}' +
  '.app-body>main .ge-codes label{display:flex;align-items:center;gap:var(--s-3);min-height:3.5rem;padding:var(--s-2) 0;font-size:var(--t-md);cursor:pointer}' +
  '.ge-codes .ge-cm{flex:1;min-width:0}.ge-codes small{display:block;color:var(--muted);font-size:var(--t-sm)}' +
  '.ge-codes input{position:absolute;opacity:0;width:1px;height:1px}' +
  '.ge-sw{position:relative;flex:none;width:2.25rem;height:1.25rem;border-radius:var(--r-pill);border:var(--hairline) solid var(--fg);transition:background var(--fast)}' +
  '.ge-sw::after{content:"";position:absolute;top:50%;left:.2rem;width:.8rem;height:.8rem;margin-top:-.4rem;border-radius:50%;background:var(--fg);transition:left var(--fast),background var(--fast)}' +
  '.ge-codes input:checked+.ge-sw{background:var(--fg)}.ge-codes input:checked+.ge-sw::after{left:calc(100% - 1rem);background:var(--bg)}' +
  '.ge-codes input:focus-visible+.ge-sw{outline:2px solid var(--fg);outline-offset:2px}' +
  '.ge-sec{margin:0 auto var(--s-2);font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  // Try: a side panel beside the document, a sheet on a phone.
  '.ge-try{display:none;flex:none;width:24rem;overflow-y:auto;padding:var(--s-5);border-left:var(--hairline) solid var(--hair);box-sizing:border-box}' +
  '.ge[data-mode=try] .ge-try{display:block}' +
  '.ge-try h2{margin:0 0 var(--s-3);font-size:var(--d-sm)}' +
  '.ge-try-line{margin:0 0 var(--s-3);font-size:var(--t-md)}' +
  '.ge-tally{display:flex;flex-wrap:wrap;gap:var(--s-3);margin:0 0 var(--s-1);font-size:var(--t-sm);font-variant-numeric:tabular-nums}' +
  '.ge-order{margin:0 0 var(--s-4);font-size:var(--t-sm);color:var(--muted)}.ge-order.bad{color:var(--red)}' +
  '.ge-tries{list-style:none;margin:0;padding:0;border-top:var(--hairline) solid var(--hair)}' +
  '.ge-tries li{display:flex;gap:var(--s-2);margin:0;padding:var(--s-3) 0;text-indent:0;border-bottom:var(--hairline) solid var(--hair)}.ge-tries li::before{content:none}' +
  '.ge-v{flex:none;display:grid;place-items:center;width:22px;height:22px;border-radius:50%;border:var(--hairline) solid var(--line)}' +
  '.v-pass .ge-v{color:var(--green);border-color:var(--green)}.v-fail .ge-v{color:var(--red);border-color:var(--red)}' +
  '.ge-tm{flex:1;min-width:0;display:grid;gap:2px;font-size:var(--t-sm);overflow-wrap:anywhere}.ge-q{color:var(--muted)}.ge-flip{color:var(--red)}' +
  '.ge-picks{list-style:none;margin:0;padding:0;display:grid;gap:var(--s-1)}.ge-picks li{margin:0;padding:0;text-indent:0}.ge-picks li::before{content:none}' +
  '.app-body>main .ge .ge-picks button{display:block;width:100%;height:auto;padding:var(--s-2) var(--s-3);border:var(--hairline) solid var(--line);border-radius:var(--r-panel);background:transparent;text-align:left;font-size:var(--t-sm);line-height:1.4;white-space:normal;color:var(--fg)}' +
  '.app-body>main .ge .ge-picks button:hover{background:var(--tint)}.ge-picks .ge-q{display:block}' +
  '.ge-scrim{display:none}' +
  '@media (max-width:47.99rem){' +
  '.ge-bar{gap:var(--s-2);padding:0 var(--s-4)}.ge-bar .k-seg{display:none}.ge-try-open{display:inline-flex}.ge-bar .ge-state{display:none}' +
  '.ge-doc{padding:var(--s-5) var(--s-4) 40vh}.ge-line::after{content:none}' +
  '.ge-try{position:fixed;left:0;right:0;bottom:0;z-index:2;width:auto;max-height:75vh;border-left:0;border-top:var(--hairline) solid var(--line);border-radius:var(--r-panel) var(--r-panel) 0 0;background:var(--bg);box-shadow:var(--shadow)}' +
  '.ge[data-mode=try] .ge-scrim{display:block;position:fixed;inset:0;z-index:1;background:rgba(0,0,0,.25)}' +
  '.ge-ex{flex-wrap:wrap}.ge-ex .k-seg{order:0}.ge-ex-body{order:2;flex-basis:100%}' +
  '}' +
  '</style>'

/** The editor page. */
export function editorPage(v: EditorView): Page {
  const list = `${agentBase(v.agent)}/evals`
  const lines = v.lines.length ? v.lines : [{ text: '', examples: [], hints: [] }]
  const focus = v.focus ?? 0
  const count = v.lines.filter((l) => l.text).length
  const meta = [`${count} grader${count === 1 ? '' : 's'}`, `Judge: ${v.judge}`, v.heldOut ? 'Held out' : ''].filter(Boolean).join(' · ')
  const codes = v.codes
    ? `<input type="hidden" name="codes" value="1"><p class="ge-sec">Code checks</p><ul class="ge-codes">${CODE_GRADERS.filter((c) => c.live)
        .map((c) => {
          const on = v.codes!.find((x) => x.code === c.code)?.on
          return `<li><label><span class="ge-cm">${esc(c.name)}<small>${esc(c.text)}</small></span><input type="checkbox" name="code" value="${esc(c.code)}"${on ? ' checked' : ''}><span class="ge-sw" aria-hidden="true"></span></label></li>`
        })
        .join('')}</ul>`
    : ''
  const picks = v.replies.length
    ? `<ul class="ge-picks">${v.replies
        .map((r, i) => `<li><button type="button" data-ge-pick="${i}" data-message="${esc(r.message.slice(0, 500))}" data-reply="${esc(r.reply.slice(0, 1000))}" data-uri="${esc(r.uri)}" data-cid="${esc(r.cid)}">${r.message ? `<span class="ge-q">${esc(short(r.message, 100))}</span>` : ''}${esc(short(r.reply, 200))}</button></li>`)
        .join('')}</ul>`
    : '<p class="ge-muted">No recent replies.</p>'
  return page(
    v.error ? 400 : 200,
    `${v.group || 'New eval'} · Languid`,
    KIT_CSS +
      CSS +
      AGENT_HEAD('evals') +
      toast(v.notice) +
      `<div class="ge" data-ge data-mode="write" data-self="${esc(v.self)}" data-list="${esc(list)}">` +
      `<header class="ge-bar"><a class="ge-back" href="${esc(list)}">${ICON_BACK}<span>Evals</span></a><span class="ge-state" data-ge-state role="status">${v.error ? 'Not saved' : 'Saved'}</span><span class="ge-sp"></span>` +
      segmented({ name: 'ge-mode', value: 'write', size: 'sm', label: 'Mode', options: [['write', 'Write'], ['try', 'Try']] }) +
      `<button type="button" class="small" data-ge-check>Check</button><span class="ge-try-open"><button type="button" class="small" data-ge-try-open>Try</button></span>` +
      `<button form="ge-form" class="k-primary small" name="done" value="1">Done</button></header>` +
      `<div class="ge-body">` +
      `<form id="ge-form" class="ge-doc" method="post" action="${esc(v.self)}"><input type="hidden" name="action" value="save">` +
      `<textarea class="ge-title" name="group" rows="1" maxlength="80" placeholder="Untitled eval" aria-label="Name">${esc(v.group)}</textarea>` +
      `<p class="ge-meta" data-ge-meta>${esc(meta)}</p>` +
      (v.error ? `<p class="ge-err" role="alert">${esc(v.error)}</p>` : '') +
      `<ol class="ge-lines" data-ge-lines data-next="${lines.length}">${lines.map((l, i) => lineHtml(i, l, { open: i === focus, number: i + 1, ...(v.judges ? { judges: v.judges } : {}) })).join('')}</ol>` +
      `<p class="ge-add"><button type="button" class="small" data-ge-add>Add grader</button></p>` +
      codes +
      `</form>` +
      `<div class="ge-scrim" data-ge-try-close></div>` +
      `<aside class="ge-try" aria-label="Try"><h2>Try</h2><p class="ge-acts"><button type="button" class="small" data-ge-try>Run on recent replies</button></p><div data-ge-try-out></div></aside>` +
      `</div>` +
      `<template data-ge-line-tpl>${lineHtml('__N__', {}, { open: true, ...(v.judges ? { judges: v.judges } : {}) })}</template>` +
      `<template data-ge-ex-tpl>${exampleRow('__N__', '__M__')}</template>` +
      `<template data-ge-picks-tpl><div class="ge-f ge-from"><span class="ge-l">From a reply</span>${picks}</div></template>` +
      `</div>` +
      `<script src="${GRADER_EDITOR_JS_HREF}" defer data-rerun></script>`,
    { path: list, app: true, script: true },
  )
}

/** A stored grader as an editor line. */
export function lineOf(key: string, g: Grader, stat: GraderStat | undefined, hints: Hint[]): EditorLine {
  return {
    key,
    text: g.text,
    ...(g.title ? { title: g.title } : {}),
    ...(g.scope ? { scope: g.scope } : {}),
    ...(g.when ? { when: g.when } : {}),
    ...(g.passWhen ? { passWhen: g.passWhen } : {}),
    ...(g.failWhen ? { failWhen: g.failWhen } : {}),
    ...(g.notes ? { notes: g.notes } : {}),
    ...(g.judge ? { judge: g.judge } : {}),
    examples: g.examples ?? [],
    ...(stat ? { stat } : {}),
    hints,
  }
}
