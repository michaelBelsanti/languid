// Getting to know you (/about): the owner's answers, screen by screen, carried in the form (no script needed).
import { ABOUT_FOLLOW, ABOUT_GOALS, ABOUT_LIMITS, ABOUT_PACE, ABOUT_TECH, type AboutGoal, type AboutPace, type AboutTech } from './records.ts'
import { DISPLAY, esc, LOGO, type Page, plainPageHeaders, welcomeHead } from './web.ts'

/** Getting to know you (/about): the answers so far, carried from screen to screen in the form (no script needed). */
export interface AboutState {
  goal?: AboutGoal
  picks: string[]
  text?: string
  tech?: AboutTech
  pace?: AboutPace
  more?: string
}
export const ABOUT_STEPS = ['goal', 'follow', 'tech', 'pace', 'more', 'review'] as const
export type AboutStep = (typeof ABOUT_STEPS)[number]

/** The answers in a form or a query: only known values, picks only from the goal's own question. */
export function aboutStateFrom(q: URLSearchParams): AboutState {
  const goal = q.get('goal')
  const g = goal && Object.hasOwn(ABOUT_GOALS, goal) ? (goal as AboutGoal) : undefined
  const allowed = g ? ABOUT_FOLLOW[g].picks : []
  const picks = [...new Set(q.getAll('pick').filter((x) => allowed.includes(x)))]
  const one = (k: string, n: number) => (q.get(k) ?? '').replace(/\s+/g, ' ').trim().slice(0, n) || undefined
  const tech = q.get('tech')
  const pace = q.get('pace')
  const text = g && ABOUT_FOLLOW[g].text ? one('text', ABOUT_LIMITS.text) : undefined
  const more = (q.get('more') ?? '').trim().slice(0, ABOUT_LIMITS.more) || undefined
  return {
    ...(g ? { goal: g } : {}),
    picks: g && !ABOUT_FOLLOW[g].multi ? picks.slice(0, 1) : picks,
    ...(text ? { text } : {}),
    ...(tech && Object.hasOwn(ABOUT_TECH, tech) ? { tech: tech as AboutTech } : {}),
    ...(pace && Object.hasOwn(ABOUT_PACE, pace) ? { pace: pace as AboutPace } : {}),
    ...(more ? { more } : {}),
  }
}

/** The answers as query or form fields, leaving out `except`. */
export function aboutQuery(st: AboutState, except: string[] = []): [string, string][] {
  const out: [string, string][] = []
  const add = (k: string, v: string | undefined) => v && !except.includes(k) && out.push([k, v])
  add('goal', st.goal)
  if (!except.includes('pick')) for (const p of st.picks) out.push(['pick', p])
  add('text', st.text)
  add('tech', st.tech)
  add('pace', st.pace)
  add('more', st.more)
  return out
}

/** What each goal's follow-up answer is called in About you and on the review screen. */
const FOLLOW_LABEL: Record<AboutGoal, string> = { job: 'Your work', biz: 'Stage', home: 'Help with', learn: 'Learning', look: 'Interested in' }

/**
 * The answers as facts, one per question, in the owner's own terms: a label, the answer (undefined when not given) and the
 * question that changes it. The agent-voice text agents read is ownerProfileMemory; this is what the owner sees.
 */
export function aboutFacts(st: AboutState): { label: string; value?: string; step: AboutStep }[] {
  const picks = st.picks.filter((x) => x !== 'Something else')
  const rows: { label: string; value?: string; step: AboutStep }[] = [{ label: 'Help first with', value: st.goal && ABOUT_GOALS[st.goal][0], step: 'goal' }]
  if (st.goal) {
    // A business's line of text is what it is; every other goal's text adds to its picks.
    const biz = st.goal === 'biz'
    const follow = [...picks, ...(st.text && !biz ? [st.text] : [])].join(', ')
    rows.push({ label: FOLLOW_LABEL[st.goal], value: follow || undefined, step: 'follow' })
    if (biz) rows.push({ label: 'Project', value: st.text, step: 'follow' })
  }
  rows.push(
    { label: 'How technical', value: st.tech && ABOUT_TECH[st.tech][0], step: 'tech' },
    { label: 'When to ask', value: st.pace && ABOUT_PACE[st.pace][0], step: 'pace' },
    { label: 'Anything else', value: st.more, step: 'more' },
  )
  return rows
}

const ABOUT_STYLE = [
  '.ab{flex:1;display:flex;flex-direction:column;justify-content:center;width:100%;max-width:36rem;margin:0 auto;padding:1rem max(1.5rem,env(safe-area-inset-right)) 12vh max(1.5rem,env(safe-area-inset-left))}',
  '@media (max-width:47.99rem){.ab{justify-content:flex-start;padding-top:1.5rem}}',
  `.ab h1{font-family:${DISPLAY};font-weight:400;font-size:clamp(1.7rem,3.6vw,2.2rem);line-height:1.2;margin:0;text-wrap:balance}`,
  '.ab .sub{margin:.6rem 0 0;color:var(--muted)}',
  '.ab form{margin:1.6rem 0 0}',
  // Single-choice screens: a row per answer that sends on tap.
  '.ab .opts{display:grid;gap:.5rem}',
  'body .ab .opts button:not([data-control]):not([data-control]):not([data-control]){display:flex;flex-direction:column;align-items:flex-start;gap:.1rem;width:100%;height:auto;padding:.75rem 1rem;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--fg);text-align:left;font-size:var(--t-md);line-height:1.35;margin:0}',
  'body .ab .opts button:hover{border-color:var(--fg);background:var(--tint)}.ab .opts button.on{border-color:var(--fg)}',
  '.ab .opts button b{font-weight:500}.ab .opts button span{color:var(--muted);font-size:var(--t-sm)}',
  // Chips: checkboxes or radios that look like pills.
  '.ab .chips{display:flex;flex-wrap:wrap;gap:.5rem}',
  '.ab .chips label{position:relative;display:inline-flex;align-items:center;height:2.25rem;padding:0 1rem;border:1px solid var(--line);border-radius:var(--r-pill);font-size:var(--t-sm);cursor:pointer;user-select:none}',
  '.ab .chips label:hover{border-color:var(--fg)}.ab .chips input{position:absolute;opacity:0;pointer-events:none}',
  '.ab .chips label:has(input:checked){background:var(--fg);border-color:var(--fg);color:var(--bg)}.ab .chips label:has(input:focus-visible){outline:1.5px solid var(--fg);outline-offset:2px}',
  '.ab input[type=text],.ab textarea{display:block;width:100%;margin:1rem 0 0;font-size:1rem}.ab textarea{min-height:6rem;padding:.75rem 1rem;resize:vertical}',
  '.ab .row{display:flex;align-items:center;justify-content:space-between;gap:1rem;margin:1.6rem 0 0}',
  '.ab .row a{color:var(--muted);text-decoration:none;font-size:var(--t-sm)}.ab .row a:hover{color:var(--fg)}',
  'body .ab .row button:not([data-control]):not([data-control]){height:2.5rem;padding:0 1.5rem;border-radius:var(--r-pill);background:var(--fg);color:var(--bg);border-color:var(--fg);font-size:var(--t-md)}.ab .row button:hover{opacity:.86}',
  '.ab .facts{margin:1.4rem 0 0;border-top:1px solid var(--line)}.ab .facts>div{display:grid;grid-template-columns:9rem minmax(0,1fr);gap:.2rem 1rem;padding:.7rem 0;border-bottom:1px solid var(--line)}',
  '.ab .facts dt{color:var(--muted);font-size:var(--t-sm)}.ab .facts dd{margin:0;min-width:0;overflow-wrap:anywhere;white-space:pre-wrap}',
  '@media (max-width:30rem){.ab .facts>div{grid-template-columns:1fr}}',
  '.ab .empty{margin:1.4rem 0 0;color:var(--muted)}',
  '.ab .error{margin:1rem 0 0;color:var(--fg)}',
  '.ab .ab-note{font-size:var(--t-sm);margin:1rem 0 0}',
  '.ab .row a.ab-next{color:var(--fg)}',
  '.wl-top .ab-skip{margin:0}body .wl-top .ab-skip button:not([data-control]):not([data-control]){height:auto;padding:.3rem 0;border:0;background:none;color:var(--muted);font-size:.9rem}.wl-top .ab-skip button:hover{color:var(--fg)}',
  '.wl-steps.ab-dots i{width:.4rem;height:.4rem;border-radius:50%}',
].join('')

/**
 * Getting to know you (/about): one question per screen, full page with no sidebar, each screen a plain form (GET for the
 * questions, POST to save or skip), the answers so far carried in hidden fields. `agent` is the owner's agent's name, or
 * "your agent" before they have one. The last screen shows exactly what their agents will know.
 */
export function aboutFlowPage(v: { step: AboutStep; state: AboutState; agent: string; next: string; error?: string }): Page {
  const st = v.state
  let step: AboutStep = v.step
  // Every question is optional: with no goal there's no follow-up to ask.
  if (step === 'follow' && !st.goal) step = 'tech'
  const at = ABOUT_STEPS.indexOf(step)
  const hidden = (fields: [string, string][]) => fields.map(([k, val]) => `<input type="hidden" name="${esc(k)}" value="${esc(val)}">`).join('')
  const nextField: [string, string][] = v.next !== '/' ? [['next', v.next]] : []
  const back = (to: AboutStep) => `/about?${new URLSearchParams([['s', to], ...aboutQuery(st), ...nextField])}`
  const prev = at > 0 ? (ABOUT_STEPS[at - 1] === 'follow' && !st.goal ? 'goal' : ABOUT_STEPS[at - 1]) : undefined
  const backLink = prev ? `<a href="${esc(back(prev))}">Back</a>` : '<span></span>'
  const dots = `<span class="wl-steps ab-dots" aria-label="Question ${at + 1} of ${ABOUT_STEPS.length}">${ABOUT_STEPS.map((_, i) => `<i${i <= at ? ' class="on"' : ''}></i>`).join('')}</span>`
  const top =
    `<header class="wl-top"><a class="mark" href="/">${LOGO}<b>Languid</b></a>${dots}` +
    `<form class="ab-skip" method="post" action="/about"><input type="hidden" name="action" value="skip">${hidden(nextField)}<button>Skip</button></form></header>`
  const err = v.error ? `<p class="error" role="alert">${esc(v.error)}</p>` : ''
  // A tap on an answer sends it; Next goes on without one (every question is optional).
  const opts = (key: string, list: Record<string, readonly [string, string]>, current: string | undefined, to: AboutStep, except: string[], foot = '') =>
    `<form method="get" action="/about">${hidden([['s', to], ...aboutQuery(st, [key, ...except]), ...nextField])}<div class="opts">` +
    Object.entries(list)
      .map(([k, [label, line]]) => `<button name="${key}" value="${k}"${k === current ? ' class="on"' : ''}><b>${esc(label)}</b><span>${esc(line)}</span></button>`)
      .join('') +
    `</div>${foot}<div class="row">${backLink}<a class="ab-next" href="${esc(`/about?${new URLSearchParams([['s', to], ...aboutQuery(st), ...nextField])}`)}">Next</a></div></form>`
  let body: string
  if (step === 'goal') {
    body =
      `<h1>What do you want help with first?</h1>${err}` +
      opts('goal', ABOUT_GOALS, st.goal, 'follow', ['pick', 'text'])
  } else if (step === 'follow') {
    const f = ABOUT_FOLLOW[st.goal!]
    body =
      `<h1>${esc(f.q)}</h1>${f.multi ? '<p class="sub">Pick any that fit.</p>' : ''}${err}` +
      `<form method="get" action="/about">${hidden([['s', 'tech'], ...aboutQuery(st, ['pick', 'text']), ...nextField])}<div class="chips">` +
      f.picks.map((p) => `<label><input type="${f.multi ? 'checkbox' : 'radio'}" name="pick" value="${esc(p)}"${st.picks.includes(p) ? ' checked' : ''}>${esc(p)}</label>`).join('') +
      `</div>` +
      (f.text ? `<input type="text" name="text" aria-label="${esc(f.text)}" placeholder="${esc(f.text)}" maxlength="${ABOUT_LIMITS.text}" value="${esc(st.text ?? '')}" autocomplete="off">` : '') +
      `<div class="row">${backLink}<button>Next</button></div></form>`
  } else if (step === 'tech') {
    body = `<h1>How technical should ${esc(v.agent)} be with you?</h1>${err}` + opts('tech', ABOUT_TECH, st.tech, 'pace', [])
  } else if (step === 'pace') {
    body =
      `<h1>When should ${esc(v.agent)} ask first?</h1>${err}` +
      opts('pace', ABOUT_PACE, st.pace, 'more', [])
  } else if (step === 'more') {
    body =
      `<h1>Anything else ${esc(v.agent)} should know?</h1>${err}` +
      `<form method="get" action="/about">${hidden([['s', 'review'], ...aboutQuery(st, ['more']), ...nextField])}` +
      `<textarea name="more" aria-label="Anything else" placeholder="Your name, your time zone, a project, how you like to work" maxlength="${ABOUT_LIMITS.more}">${esc(st.more ?? '')}</textarea>` +
      `<div class="row">${backLink}<button>Next</button></div></form>`
  } else {
    const facts = aboutFacts(st).filter((f) => f.value)
    body =
      `<h1>Here’s what ${esc(v.agent)} will know.</h1>${err}` +
      (facts.length ? `<dl class="facts">${facts.map((f) => `<div><dt>${esc(f.label)}</dt><dd>${esc(f.value!)}</dd></div>`).join('')}</dl>` : '<p class="empty">Nothing yet.</p>') +
      `<form method="post" action="/about">${hidden([['action', 'save'], ...aboutQuery(st), ...nextField])}` +
      `<div class="row"><a href="${esc(back('goal'))}">Change answers</a><button>Looks right</button></div></form>`
  }
  const head = welcomeHead('Getting to know you · Languid', ABOUT_STYLE)
  return { status: v.error ? 400 : 200, headers: plainPageHeaders(), body: head + top + `<main class="ab">${body}</main></html>` }
}
