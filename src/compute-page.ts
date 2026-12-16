// Settings → Compute (/settings/compute): where an owner's agents can get a computer, built like Model connections
// (models-page.ts). One row per provider: the Languid sandbox (the monthly plan sold on Billing), and the owner's own
// Modal and Fly.io accounts by token. Each row opens its own page, /settings/compute/<id>. Pages carry only a token's
// last four characters (Cameron, 2026-12-16).

import { INCLUDED, isActive, isComp, SUPPORT_SANDBOX_FROM, type Subscription } from './billing.ts'
import type { KeyStatus } from './models-page.ts'
import { MODELS_CSS } from './models-page.ts'
import { KIT_CSS, kv, section, tag } from './ui-kit.ts'
import { esc, toast } from './web.ts'

export const COMPUTE_PATH = '/settings/compute'

/** The Languid sandbox as this owner sees it. */
export interface SandboxView {
  /** This service runs sandboxes (Modal is configured). */
  offered: boolean
  /** The plan can be bought here now: Stripe is set and plans aren't paused. */
  forSale: boolean
  usd: number
  /** Hours of running time a month. */
  hours: number
  /** Their sandbox subscription, live or ended. */
  live?: Subscription
  /** Hours used this month. */
  used?: number
  state?: 'running' | 'starting' | 'asleep'
  /** What their volume held when last measured. */
  volumeBytes?: number
}

export interface ComputeView {
  notice?: { text: string; error?: boolean }
  sandbox: SandboxView
  modal: KeyStatus
  fly: KeyStatus
}

/** The providers an owner connects with a token, each with its own page. */
export const TOKEN_PROVIDERS = {
  modal: { name: 'Modal', sub: 'Your Modal account', get: 'https://modal.com/settings/tokens' },
  fly: { name: 'Fly.io', sub: 'Your Fly.io account', get: 'https://fly.io/user/personal_access_tokens' },
} as const
export type TokenProvider = keyof typeof TOKEN_PROVIDERS

const CSS =
  '<style>' +
  '.cp-meter{flex:1 1 100%;max-width:16rem;height:3px;background:var(--hair);border-radius:2px;overflow:hidden}.cp-meter i{display:block;height:100%;background:var(--fg)}' +
  '.m-page .cp-buy{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-4);margin:var(--s-4) 0 0}.m-page .cp-buy a:not(.k-btn){font-size:var(--t-sm);color:var(--muted)}' +
  '</style>'

const ext = (href: string, text: string) => `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`
const alert = (error?: string) => (error ? `<p class="alert" role="alert">${esc(error)}</p>` : '')
const note = (html: string) => `<span class="k-note">${html}</span>`

function row(o: { id: string; title: string; sub: string; side: string }): string {
  return `<li id="${o.id}"><div class="k-row"><span class="k-main"><span class="k-title">${esc(o.title)}</span><span class="k-sub">${esc(o.sub)}</span></span>${o.side}</div></li>`
}

/** A token's row: Connected with its last four, or Connect. Either way the row's page holds the form. */
function tokenRow(id: TokenProvider, k: KeyStatus): string {
  const p = TOKEN_PROVIDERS[id]
  const href = `${COMPUTE_PATH}/${id}`
  const side = k.status === 'connected'
    ? `<span class="k-do"><a class="k-quiet" href="${href}">Edit</a>${tag(`Connected · …${k.hint}`, 'on')}</span>`
    : `<a class="k-btn" href="${href}">Connect</a>`
  return row({ id, title: p.name, sub: p.sub, side })
}

const sandboxOn = (s: SandboxView) => !!s.live && isActive(s.live)

/** The Languid sandbox's row: Active, or what it costs. */
function sandboxRow(s: SandboxView): string {
  const href = `${COMPUTE_PATH}/languid`
  const side = sandboxOn(s)
    ? `<span class="k-do"><a class="k-quiet" href="${href}">Details</a>${tag('Active', 'on')}</span>`
    : `<span class="k-do"><span class="k-meta">${s.forSale ? `$${s.usd} a month` : 'Not on sale'}</span><a class="k-btn" href="${href}">Details</a></span>`
  return row({ id: 'languid', title: 'Languid sandbox', sub: `Linux · ${s.hours} hours a month`, side })
}

/** The page's main column. */
export function computePage(v: ComputeView): string {
  const list = `<ul class="k-list">` +
    (v.sandbox.offered || sandboxOn(v.sandbox) ? sandboxRow(v.sandbox) : '') +
    tokenRow('modal', v.modal) +
    tokenRow('fly', v.fly) +
    `</ul>`
  return KIT_CSS + MODELS_CSS +
    `<div class="m-page">` +
    `<div class="k-head"><div><h1>Compute</h1></div><div class="k-acts"><a href="/docs/computers">Docs</a></div></div>` +
    toast(v.notice) +
    section('Providers', list) +
    `</div>`
}

/** A provider's own page: a crumb back to Compute, its name, and the page's action at the right. */
function head(title: string, side = ''): string {
  return `<p class="k-crumb"><a href="${COMPUTE_PATH}">Compute</a></p><div class="k-head"><div><h1>${esc(title)}</h1></div>${side ? `<div class="k-acts">${side}</div>` : ''}</div>`
}

/** A token provider's page: the token, Save and Cancel, then Remove once one is saved. */
export function tokenPage(id: TokenProvider, k: KeyStatus, error?: string): string {
  const p = TOKEN_PROVIDERS[id]
  const action = `${COMPUTE_PATH}/${id}`
  const saved = k.status === 'connected'
  const fields = id === 'modal'
    ? `<label for="modal-id">Token ID</label><input id="modal-id" name="tokenId" autocomplete="off" spellcheck="false" placeholder="ak-…" required autofocus>` +
      `<label for="modal-secret">Token secret</label><input id="modal-secret" type="password" name="tokenSecret" autocomplete="off" spellcheck="false" placeholder="as-…" required>`
    : `<label for="fly-token">API token</label><input id="fly-token" type="password" name="token" autocomplete="off" spellcheck="false" placeholder="FlyV1 fm2_…" required autofocus>`
  const current = saved ? kv([['Token', `<span>…${esc(k.hint)}</span>${tag('Connected', 'on')}`]]) : ''
  const form = `<form method="post" action="${action}" class="k-form"><input type="hidden" name="action" value="save">${fields}` +
    `<div class="acts"><button class="k-primary">Save</button><a href="${COMPUTE_PATH}">Cancel</a></div></form>`
  const remove = saved ? `<form method="post" action="${action}" class="m-remove"><input type="hidden" name="action" value="remove"><button class="k-quiet">Remove token</button></form>` : ''
  return KIT_CSS + MODELS_CSS + `<div class="m-page">` + head(p.name, ext(p.get, 'Get a token')) + alert(error) + current + form + remove + `</div>`
}

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(bytes < 1e9 ? 2 : 1)} GB`

/** The Languid sandbox's page: the computer, its hours and volume when the owner has one, else what it includes and where to buy it. */
export function sandboxPage(s: SandboxView): string {
  const on = sandboxOn(s)
  const live = s.live
  let body: string
  if (on && live) {
    const used = s.used ?? 0
    const plan = isComp(live)
      ? `<span>Active</span>${note(live.id === INCLUDED ? 'With your supporter plan' : 'Given by Languid')}`
      : live.status === 'past_due'
        ? tag('Payment failed', 'bad')
        : `<span>$${s.usd} a month</span>${live.cancelAtPeriodEnd ? tag('Ending') : ''}`
    body = kv([
      ['Computer', `<span>languid-cloud</span>${note(s.state === 'running' ? 'Running' : s.state === 'starting' ? 'Starting' : 'Asleep')}`],
      ['This month', `<span>${used.toFixed(1)} of ${s.hours} hours</span><span class="cp-meter" aria-hidden="true"><i style="width:${Math.min(100, (used / s.hours) * 100).toFixed(1)}%"></i></span>`],
      ['Volume', `<span>10 GB at <code>/workspace</code></span>${s.volumeBytes === undefined ? '' : note(`${gb(s.volumeBytes)} used`)}`],
      ['Plan', `${plan}<a class="k-note" href="/billing">Billing</a>`],
    ])
  } else {
    body = kv([
      ['Computer', '<span>Linux</span>'],
      ['Hours', `<span>${s.hours} a month</span>`],
      ['Volume', '<span>10 GB at <code>/workspace</code></span>'],
      ['Price', `<span>$${s.usd} a month</span>${note(`Included with the $${SUPPORT_SANDBOX_FROM} supporter plan`)}`],
    ]) +
      (s.offered && s.forSale
        ? `<div class="cp-buy"><a class="k-btn k-primary" href="/billing">Subscribe on Billing</a><a href="/plans">Plans</a></div>`
        : `<p class="k-tip">Not on sale right now.</p>`)
  }
  return KIT_CSS + MODELS_CSS + CSS + `<div class="m-page">` + head('Languid sandbox', '<a href="/docs/computers#rent-a-cloud-computer-from-languid">Docs</a>') + body + `</div>`
}
