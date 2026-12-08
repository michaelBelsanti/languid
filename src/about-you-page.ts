// Settings, About you (/profile): the owner's answers from Getting to know you as facts, each with an Edit that opens
// its one question (/about?s=<step>&edit=1), and Share usage with Languid as a switch that saves on its own.

import { aboutFacts, aboutQuery, esc, page, toPds, type Page } from './web.ts'
import { aboutAnswers, type OwnerProfile } from './records.ts'
import { KIT_CSS, kv, notice } from './ui-kit.ts'

const CSS =
  '<style>' +
  '.ay-val{flex:1 1 12rem;min-width:0;overflow-wrap:anywhere;white-space:pre-wrap}.ay-val.none{color:var(--muted)}' +
  '.ay-edit{flex:none;margin-left:auto;font-size:var(--t-sm);color:var(--muted);text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:.2em}.ay-edit:hover{color:var(--fg);text-decoration-color:currentColor}' +
  '@media(max-width:47.99rem){.ay-edit{margin-left:0}}' +
  '</style>'

const section = (id: string, label: string, body: string, aside = '') => `<section class="k-sec" id="${id}"><header><h2>${esc(label)}</h2>${aside}</header>${body}</section>`

export function aboutYouPage(v: { current?: OwnerProfile; notice?: string; sharing?: boolean; origin?: string }): Page {
  const answers = aboutAnswers(v.current) ?? { picks: [] }
  const link = (step: string) => `/about?${new URLSearchParams([['s', step], ['edit', '1'], ['next', '/profile'], ...aboutQuery(answers)])}`
  const rows = aboutFacts(answers).map(({ label, value, step }): [string, string] => [
    label,
    `<span class="ay-val${value ? '' : ' none'}">${esc(value ?? 'Not answered')}</span>` +
      `<a class="ay-edit" href="${esc(link(step))}" aria-label="${esc(`${value ? 'Edit' : 'Add'} ${label.toLowerCase()}`)}">${value ? 'Edit' : 'Add'}</a>`,
  ])
  const none = !aboutAnswers(v.current)
  const all = `/about?${new URLSearchParams([['next', '/profile'], ...aboutQuery(answers)])}`
  const facts = section('answers', 'What your agents know', kv(rows), none ? `<a class="k-btn k-primary" href="${esc(all)}">Answer the questions</a>` : '')
  // Share usage with Languid (src/visits.ts, src/client-errors.ts): off until they turn it on. The switch posts at once.
  const on = !!v.sharing
  const sharing = section(
    'sharing',
    'Sharing',
    kv([
      [
        'Share usage with Languid',
        `<form method="post" action="/profile"><input type="hidden" name="action" value="telemetry"><input type="hidden" name="telemetry" value="${on ? 'off' : 'on'}">` +
          `<button class="k-sw" role="switch" aria-checked="${on}" aria-label="Share usage with Languid"><span class="track" aria-hidden="true"></span><span class="lbl">${on ? 'On' : 'Off'}</span></button></form>` +
          `<a class="ay-edit" href="/what-we-collect">What’s collected</a>`,
      ],
    ]),
  )
  return page(200, 'About you · Languid', `${KIT_CSS}${CSS}<div class="k-head"><div><h1>About you</h1></div></div>${notice(v.notice ? { text: v.notice } : undefined)}${facts}${sharing}`, {
    app: true,
    settings: true,
    ...(v.origin ? { formAction: toPds(v.origin) } : {}),
  })
}
