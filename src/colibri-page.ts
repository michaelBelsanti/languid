// An agent's Colibri settings (`/agents/<name>/apps/colibri`): for each Space it's in, how it takes part (Off,
// Mentions, All) by channel and for new channels, Threads for work, Typing and Instructions; and whether
// it may join Spaces from invite links or leave them. The settings decide; nobody is asked (src/colibri.ts colibriCheck).
// Each control is a form of its own: a press saves. No helper sentences (Cameron's copy rule): labels and tags only.

import { CHEVRON, KIT_CSS, section, tag } from './ui-kit.ts'
import { MAX_INSTRUCTIONS } from './colibri.ts'
import { quietControl } from './inbound/debounce.ts'
import type { ColibriLevel } from './records.ts'
import { esc, toast, page, type Page } from './web.ts'

export const LEVEL_WORD: Record<ColibriLevel, string> = { off: 'Off', mentions: 'Mentions', all: 'All' }

export interface ColibriPageView {
  /** The agent's name as shown. */
  agent: string
  /** The agent's base path (/agents/<handle>). */
  base: string
  spaces: {
    did: string
    name: string
    handle?: string
    /** Level for channels without their own. */
    default: ColibriLevel
    channels: { space: string; name: string; level?: ColibriLevel }[]
    threads: boolean
    typing: boolean
    instructions: string
    /** Wait for quiet, in seconds. */
    quiet?: number
  }[]
  join: boolean
  leave: boolean
  /** An agent on its owner's account whose sign-in lacks some of Colibri's access: a Sign in again row. */
  signIn?: boolean
  /**
   * An agent on its owner's own account: whether that account carries the bot self-label, so it listens. Absent for an
   * agent with an account of its own, which always may.
   */
  botLabel?: boolean
  /** The account's handle, for the bot-label confirm. */
  handle?: string
  /** Colibri didn't answer: why, in a line. */
  unreachable?: string
  notice?: { text: string; error?: boolean }
}

const CSS =
  '<style>' +
  '.c-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s-2) var(--s-3);min-height:3.5rem;padding:var(--s-2)}' +
  '.c-row .k-title{flex:1 1 10rem;min-width:0;font-size:var(--t-md);overflow-wrap:anywhere}.c-row .k-title.dim{color:var(--muted)}' +
  '.c-row form{margin:0;flex:none}' +
  // One quiet menu per row: text until hovered, a small chevron; a dot and ink when it listens, muted when Off.
  '.app-body>main select.c-menu{appearance:none;-webkit-appearance:none;width:auto;min-width:0;max-width:none;flex:none;field-sizing:content;height:var(--control-sm);margin:0;padding:0 1.6rem 0 var(--s-2);border:var(--hairline) solid transparent;border-radius:var(--r-sm,.5rem);background:transparent;color:var(--fg);font:inherit;font-size:var(--t-sm);cursor:pointer;' +
  'background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - .8rem) 55%,calc(100% - .5rem) 55%;background-size:.3rem .3rem;background-repeat:no-repeat}' +
  '.app-body>main select.c-menu:hover{border-color:var(--line)}.app-body>main select.c-menu:focus-visible{outline:var(--stroke) solid var(--fg);outline-offset:1px}' +
  '.c-row.off .k-title,.app-body>main .c-row.off select.c-menu{color:var(--muted)}' +
  '.c-dot{display:inline-block;width:.45rem;height:.45rem;margin-right:var(--s-2);border-radius:50%;background:currentColor;vertical-align:.1em}' +
  '.c-lv noscript button{margin-left:var(--s-2)}' +
  '.c-acc{display:inline-flex;align-items:center;gap:var(--s-3)}.c-acc form{margin:0}' +
  // Signing in: the busy button reads as muted text.
  '.app-body>main .c-acc button[aria-busy=true]{background:none;border-color:transparent;color:var(--muted);padding:0}' +
  '.c-ins{padding:var(--s-2)}.c-ins label{display:block;font-size:var(--t-md);margin-bottom:var(--s-2)}.c-ins form{margin:0}.c-ins textarea{display:block;width:100%;box-sizing:border-box;min-height:5.5rem;font:inherit;font-size:var(--t-sm)}.c-ins .c-save{display:flex;justify-content:flex-end;margin-top:var(--s-2)}' +
  '.app-body>main form.c-join{display:flex;gap:var(--s-2);flex:1 1 18rem;min-width:0;margin:0}.app-body>main .c-join input{flex:1 1 auto;width:auto;min-width:0;max-width:none;margin:0}.c-join button{flex:none}' +
  '@media(max-width:47.99rem){.c-row,.c-ins{padding-left:var(--s-1);padding-right:var(--s-1)}}' +
  '</style>'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

/** Off / Mentions / All as one menu: a change saves (data-submit), or Save without scripts. */
function levels(action: string, fields: Record<string, string>, current: ColibriLevel, label: string): string {
  return (
    `<form class="c-lv" method="post" action="${esc(action)}">${Object.entries(fields).map(([k, v]) => hidden(k, v)).join('')}` +
    `<select class="c-menu" name="level" data-submit aria-label="${esc(label)}">` +
    (['off', 'mentions', 'all'] as const).map((l) => `<option value="${l}"${l === current ? ' selected' : ''}>${LEVEL_WORD[l]}</option>`).join('') +
    `</select><noscript><button type="submit">Save</button></noscript></form>`
  )
}

function toggle(action: string, name: string, on: boolean, label: string, space?: string): string {
  return (
    `<form method="post" action="${esc(action)}">${space ? hidden('space', space) : ''}${hidden('toggle', name)}${hidden('value', on ? 'off' : 'on')}` +
    `<button type="submit" class="k-sw" role="switch" aria-checked="${on}" aria-label="${esc(label)}"><span class="lbl">${on ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>`
  )
}

/** A Space's page address: /agents/<handle>/apps/colibri/<community DID>. */
export const colibriSpacePath = (base: string, did: string) => `${base}/apps/colibri/${encodeURIComponent(did)}`

/** How many of a Space's channels the agent takes part in, in a word or two: "Off", "1 channel", "3 channels". */
export function spaceSummary(sp: ColibriPageView['spaces'][number]): string {
  const on = sp.channels.filter((c) => (c.level ?? sp.default) !== 'off').length
  return on ? `${on} channel${on === 1 ? '' : 's'}` : 'Off'
}

const row = (title: string, control: string, dim = false) => `<li><div class="c-row"><span class="k-title${dim ? ' dim' : ''}">${title}</span>${control}</div></li>`

/** The Colibri overview: Access when a sign-in is needed, a row per Space to open, and joining and leaving. */
export function colibriSettingsPage(v: ColibriPageView): Page {
  const action = `${v.base}/apps/colibri`
  const spaces = v.spaces.length
    ? section(
        'Spaces',
        `<ul class="k-list">${v.spaces
          .map((sp) => `<li><a class="k-row" href="${esc(colibriSpacePath(v.base, sp.did))}"><span class="k-main"><span class="k-title">${esc(sp.name)}</span></span><span class="k-meta">${esc(spaceSummary(sp))}</span>${CHEVRON}</a></li>`)
          .join('')}</ul>`,
      )
    : ''
  const empty = v.unreachable ? `<p class="k-empty">${esc(v.unreachable)}</p>` : ''
  // On the owner's own account the agent hears nothing until that account is labelled as a bot (src/colibri-listen.ts).
  const listening =
    v.botLabel === undefined
      ? ''
      : section(
          'Listening',
          `<ul class="k-list">${row(
            v.handle ? `@${esc(v.handle)}` : esc(v.agent),
            `<span class="c-acc">${v.botLabel ? tag('On', 'on') : tag('Off · Not labelled as a bot')}` +
              `<form method="post" action="${esc(action)}">${hidden('action', 'bot-label')}${hidden('value', v.botLabel ? 'off' : 'on')}` +
              (v.botLabel ? `<button type="submit" class="k-quiet">Remove bot label</button>` : `<button type="submit" class="k-primary">Label as bot</button>`) +
              `</form></span>`,
          )}</ul>`,
        )
  // Joining a Space from an invite link, as the agent: the same join as colibri_send's.
  const join = section(
    v.spaces.length ? 'Join another Space' : 'Join a Space',
    `<ul class="k-list"><li><div class="c-row"><form class="c-join" method="post" action="${esc(action)}">${hidden('action', 'join')}` +
      `<input name="invite" type="url" inputmode="url" required placeholder="https://colibri.social/invite/…" aria-label="Invite link" autocomplete="off" spellcheck="false" maxlength="512">` +
      `<button type="submit"${v.spaces.length ? '' : ' class="k-primary"'}>Join</button></form></div></li></ul>`,
  )
  // The agent's sign-in lacks Colibri's newer access (threads, reactions): signing in again asks for all of it.
  const access = v.signIn
    ? section(
        'Access',
        `<ul class="k-list">${row(
          'Colibri',
          `<span class="c-acc"><form method="post" action="${esc(v.base)}/settings">${hidden('action', 'grant-access')}${hidden('scope', 'colibri')}<button type="submit" class="k-primary">Sign in again</button></form></span>`,
        )}</ul>`,
      )
    : ''
  const joining = section('Joining', `<ul class="k-list">${row('Join from invite links', toggle(action, 'join', v.join, 'Join from invite links'))}${row('Leave Spaces', toggle(action, 'leave', v.leave, 'Leave Spaces'))}</ul>`)
  return page(
    200,
    `Colibri · ${v.agent} · Languid`,
    KIT_CSS +
      CSS +
      `<p class="k-crumb"><a href="${esc(v.base)}/settings">Settings</a> / <a href="${esc(v.base)}/apps">Apps</a></p>` +
      `<div class="k-head"><div><h1>Colibri</h1></div></div>` +
      toast(v.notice) +
      access +
      listening +
      empty +
      spaces +
      join +
      joining,
    { path: action, app: true },
  )
}

/** One Space: its channels (Off, Mentions, All), New channels, the switches and Instructions. */
export function colibriSpacePage(v: { agent: string; base: string; space: ColibriPageView['spaces'][number]; notice?: { text: string; error?: boolean } }): Page {
  const action = `${v.base}/apps/colibri`
  const sp = v.space
  // A channel row: a dot when the agent listens there, muted when Off.
  const levelRow = (title: string, level: ColibriLevel, control: string) =>
    `<li><div class="c-row${level === 'off' ? ' off' : ''}"><span class="k-title">${level === 'off' ? '' : '<span class="c-dot" aria-hidden="true"></span>'}${title}</span>${control}</div></li>`
  const channels = section(
    'Channels',
    `<ul class="k-list">` +
      sp.channels.map((c) => levelRow(`#${esc(c.name)}`, c.level ?? sp.default, levels(action, { space: sp.did, channel: c.space }, c.level ?? sp.default, `#${c.name}`))).join('') +
      levelRow('New channels', sp.default, levels(action, { space: sp.did }, sp.default, 'New channels')) +
      `</ul>`,
  )
  const work = section(
    'Work',
    `<ul class="k-list">` +
      row('Threads for work', toggle(action, 'threads', sp.threads, 'Threads for work', sp.did)) +
      row('Typing', toggle(action, 'typing', sp.typing, 'Typing', sp.did)) +
      row('Wait for quiet', quietControl(action, sp.quiet, { space: sp.did }).replace('<select name="quiet"', '<select class="c-menu" name="quiet"')) +
      `<li><div class="c-ins"><form method="post" action="${esc(action)}">${hidden('space', sp.did)}` +
      `<label for="ins">Instructions</label>` +
      `<textarea id="ins" name="instructions" rows="3" maxlength="${MAX_INSTRUCTIONS}">${esc(sp.instructions)}</textarea>` +
      `<div class="c-save"><button type="submit">Save</button></div></form></div></li>` +
      `</ul>`,
  )
  return page(
    200,
    `${sp.name} · Colibri · ${v.agent} · Languid`,
    KIT_CSS +
      CSS +
      `<p class="k-crumb"><a href="${esc(v.base)}/settings">Settings</a> / <a href="${esc(v.base)}/apps">Apps</a> / <a href="${esc(action)}">Colibri</a></p>` +
      `<div class="k-head"><div><h1>${esc(sp.name)}</h1></div></div>` +
      toast(v.notice) +
      channels +
      work,
    { path: action, app: true },
  )
}

/** The confirm before the owner's own profile gains or loses the bot self-label: it shows on their public profile. */
export function colibriBotLabelPage(v: { agent: string; base: string; handle: string; on: boolean }): Page {
  const action = `${v.base}/apps/colibri`
  return page(
    200,
    `${v.on ? 'Label as bot' : 'Remove bot label'} · Colibri · ${v.agent} · Languid`,
    KIT_CSS +
      CSS +
      `<p class="k-crumb"><a href="${esc(v.base)}/settings">Settings</a> / <a href="${esc(v.base)}/apps">Apps</a> / <a href="${esc(action)}">Colibri</a></p>` +
      `<div class="k-head"><div><h1>${v.on ? `Label @${esc(v.handle)} as a bot?` : `Remove the bot label from @${esc(v.handle)}?`}</h1></div></div>` +
      section('Profile', `<ul class="k-list">${row('Bluesky and Colibri', tag(v.on ? 'Bot' : 'Person'))}</ul>`) +
      `<form method="post" action="${esc(action)}" class="c-acc">${hidden('action', 'bot-label')}${hidden('value', v.on ? 'on' : 'off')}${hidden('confirm', '1')}` +
      `<button type="submit" class="k-primary">${v.on ? 'Label as bot' : 'Remove bot label'}</button><a class="k-btn" href="${esc(action)}">Cancel</a></form>`,
    { path: action, app: true },
  )
}
