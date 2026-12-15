// Settings → Layout: how the app's pages are laid out for this owner. One switch for now: Messenger, a column of every agent
// beside the rail (Cameron, 2026-12-15: "Let's make it a toggle in the settings"). Labels and controls only.
import { KIT_CSS, section } from './ui-kit.ts'
import { esc, page, type Page } from './web.ts'

export const LAYOUT_PATH = '/settings/layout'

const CSS = '<style>.k-row .k-main{flex:1}.k-row form{margin:0;flex:none}</style>'

/** The Layout page: the Messenger layout switch, a one-button form that flips it. */
export function layoutPage(o: { messenger: boolean }): Page {
  const on = o.messenger
  const sw =
    `<form method="post" action="${LAYOUT_PATH}"><input type="hidden" name="messenger" value="${on ? 'off' : 'on'}">` +
    `<button class="k-sw" role="switch" aria-checked="${on}" aria-label="Messenger layout"><span class="lbl">${on ? 'On' : 'Off'}</span><span class="track" aria-hidden="true"></span></button></form>`
  const body = section('Layout', `<ul class="k-list"><li><div class="k-row"><span class="k-main"><span class="k-title">${esc('Messenger layout')}</span></span>${sw}</div></li></ul>`)
  return page(200, 'Layout · Languid', KIT_CSS + CSS + `<h1>Layout</h1>` + body, { path: LAYOUT_PATH, app: true, settings: true })
}
