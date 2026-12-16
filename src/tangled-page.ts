// An agent's Apps → Tangled (src/tangled-listen.ts): whether Tangled wakes the agent, who may wake it by mentioning
// it, and the repos it watches. Built like the Bluesky page: kit rows, a switch
// that saves on press, a quiet menu that saves on change, a form to add to the Watch list.

import type { TangledWatch, TangledWho } from './tangled-listen.ts'
import { section } from './ui-kit.ts'
import { esc } from './web.ts'

export const TANGLED_PATH = '/settings/apps/tangled'

export interface TangledAgentView {
  name: string
  handle: string
  on: boolean
  who: TangledWho
  watch: TangledWatch[]
  /** Whether the account has a Tangled profile (src/tangled-profile.ts); undefined when it couldn't be read. */
  joined?: boolean
}

export const WHO_WORDS: Record<TangledWho, string> = { collaborators: 'Collaborators', anyone: 'Anyone', me: 'Only me' }

const CSS =
  '<style>' +
  '.t-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s-2) var(--s-3);min-height:3.5rem;padding:var(--s-2)}' +
  '.t-row .k-title{flex:1 1 10rem;min-width:0;font-size:var(--t-md);overflow-wrap:anywhere}' +
  '.t-row .k-sub{display:block;color:var(--muted);font-size:var(--t-sm)}' +
  '.t-row form{margin:0;flex:none}' +
  '.app-body>main select.t-menu{appearance:none;-webkit-appearance:none;width:auto;min-width:0;max-width:none;flex:none;field-sizing:content;height:var(--control-sm);margin:0;padding:0 1.6rem 0 var(--s-2);border:var(--hairline) solid transparent;border-radius:var(--r-sm,.5rem);background:transparent;color:var(--fg);font:inherit;font-size:var(--t-sm);cursor:pointer;' +
  'background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - .8rem) 55%,calc(100% - .5rem) 55%;background-size:.3rem .3rem;background-repeat:no-repeat}' +
  '.app-body>main select.t-menu:hover{border-color:var(--line)}.app-body>main select.t-menu:focus-visible{outline:var(--stroke) solid var(--fg);outline-offset:1px}' +
  '.t-menu-form noscript button{margin-left:var(--s-2)}' +
  '.t-row button.k-quiet{color:var(--muted)}.app-body>main .t-row button.k-quiet:hover{color:var(--fg)}' +
  '.t-add{display:flex;gap:var(--s-2);align-items:center;margin-top:var(--s-3)}.t-add input{flex:1 1 12rem;min-width:0}.t-add button{flex:none;white-space:nowrap}' +
  '@media(max-width:47.99rem){.t-row{padding-left:var(--s-1);padding-right:var(--s-1)}}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`
const row = (title: string, control: string, sub = '') =>
  `<li><div class="t-row"><span class="k-title">${esc(title)}${sub ? `<span class="k-sub">${esc(sub)}</span>` : ''}</span>${control}</div></li>`

function toggle(agent: string, on: boolean, label: string): string {
  return (
    `<form method="post" action="${TANGLED_PATH}">${hidden('agent', agent)}${hidden('on', on ? 'off' : 'on')}` +
    `<button type="submit" class="k-sw" role="switch" aria-checked="${on}" aria-label="${esc(label)}"><span class="lbl">${on ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>`
  )
}

function whoMenu(agent: string, who: TangledWho, label: string): string {
  return (
    `<form class="t-menu-form" method="post" action="${TANGLED_PATH}">${hidden('agent', agent)}` +
    `<select class="t-menu" name="who" data-submit aria-label="${esc(label)}">` +
    (Object.keys(WHO_WORDS) as TangledWho[]).map((w) => `<option value="${w}"${w === who ? ' selected' : ''}>${WHO_WORDS[w]}</option>`).join('') +
    `</select><noscript><button type="submit">Save</button></noscript></form>`
  )
}

const remove = (agent: string, w: TangledWatch, handle: string) =>
  `<form method="post" action="${TANGLED_PATH}">${hidden('agent', agent)}${hidden('unwatch', w.did)}<button class="small k-quiet" aria-label="${esc(`Stop ${handle} watching ${w.label}`)}">Remove</button></form>`

/** The account's Tangled profile: a link once it has one, else Join Tangled. */
function account(a: TangledAgentView): string {
  if (a.joined === undefined) return ''
  const url = `https://tangled.org/${a.handle}`
  const control = a.joined
    ? `<a href="${esc(url)}" target="_blank" rel="noopener">tangled.org/${esc(a.handle)}</a>`
    : `<form method="post" action="${TANGLED_PATH}">${hidden('agent', a.name)}${hidden('join', '1')}<button class="small">Join Tangled</button></form>`
  return section('Account', `<ul class="k-list">${row('Tangled profile', control)}</ul>`)
}

/** One agent's Tangled wakes and Watch list, for its page under the agent's Apps (src/account-apps-page.ts accountAppPage). */
export function tangledSections(a: TangledAgentView): string {
  return (
    CSS +
    account(a) +
    section(
      'Wakes on',
      `<ul class="k-list">` +
        row('Tangled', toggle(a.name, a.on, `${a.handle} wakes on Tangled`)) +
        row('Mentions from', whoMenu(a.name, a.who, `${a.handle}: mentions from`)) +
        `</ul>`,
    ) +
    section(
      'Watch',
      (a.watch.length ? `<ul class="k-list">${a.watch.map((w) => row(w.label, remove(a.name, w, a.handle), w.kind === 'owner' ? 'Every repository' : '')).join('')}</ul>` : '') +
        `<form method="post" action="${TANGLED_PATH}" class="t-add">${hidden('agent', a.name)}` +
        `<input name="watch" placeholder="owner/repository or handle" aria-label="${esc(`Repository or account for ${a.handle} to watch`)}" spellcheck="false" autocapitalize="off" autocomplete="off" required>` +
        `<button>Watch</button></form>`,
    )
  )
}
