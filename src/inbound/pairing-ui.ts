// The DMs setting, pairing requests and paired senders on a Discord or Telegram bot's page.

import { esc } from '../web.ts'
import { section } from '../ui-kit.ts'
import { DM_LABEL, DM_POLICIES, type DmPolicy, type PairedSender, type PairingRow } from './pairing.ts'

const hidden = (name: string, value: string) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`

/** The DMs row's control: four choices, a menu (they don't fit a phone as a segmented control). */
export function dmControl(action: string, dm: DmPolicy): string {
  return (
    `<form method="post" action="${esc(action)}">${hidden('action', 'dm')}` +
    `<select name="dm" aria-label="DMs">${DM_POLICIES.map((p) => `<option value="${p}"${p === dm ? ' selected' : ''}>${DM_LABEL[p]}</option>`).join('')}</select>` +
    `<button class="small">Save</button></form>`
  )
}

const who = (x: { name: string; handle?: string }) => `${esc(x.name)}${x.handle && x.handle !== x.name ? ` <span class="k-sub">@${esc(x.handle)}</span>` : ''}`

/** Waiting requests (Approve / Deny) and paired senders (Remove). Empty when there are neither. */
export function pairingSection(action: string, v: { pairing: PairingRow[]; paired: PairedSender[] }): string {
  const button = (act: string, fields: Record<string, string>, label: string, cls: string) =>
    `<form method="post" action="${esc(action)}">${hidden('action', act)}${Object.entries(fields).map(([k, x]) => hidden(k, x)).join('')}<button class="${cls}">${label}</button></form>`
  const requests = v.pairing
    .map(
      (r) =>
        `<li><div class="k-row"><span class="k-main"><span class="k-title">${who(r)}</span><span class="k-sub">Code ${esc(r.code)}</span></span>` +
        button('pair-approve', { code: r.code }, 'Approve', 'small') +
        button('pair-deny', { code: r.code }, 'Deny', 'k-quiet') +
        `</div></li>`,
    )
    .join('')
  const paired = v.paired
    .map((p) => `<li><div class="k-row"><span class="k-main"><span class="k-title">${who(p)}</span></span>${button('unpair', { id: p.id }, 'Remove', 'k-quiet')}</div></li>`)
    .join('')
  return (v.pairing.length ? section('Pairing requests', `<ul class="k-list">${requests}</ul>`) : '') + (v.paired.length ? section('Paired', `<ul class="k-list">${paired}</ul>`) : '')
}
