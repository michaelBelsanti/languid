// `/plans`: the supporter plans (Cameron, 2026-12-09: "people have a way to support me … $5, $10, $20, $100, and
// $200 plans"). Public, so the launch post can link it: signed out, Choose goes through sign-in and back. Each tier
// says what it costs and the model credit it brings each month. Plain forms, no script.

import { isActive, supportCredit, SUPPORT_AGENT_ACCOUNTS, SUPPORT_CREDIT_SHARE, SUPPORT_EARLY_FROM, SUPPORT_NO_MARKUP_FROM, SUPPORT_SANDBOX_FROM, SUPPORT_TIERS, SUPPORT_TRAINING_FROM, type Subscription } from './billing.ts'
import { esc, page, type Page } from './web.ts'

export interface PlansView {
  /** Stripe is configured: plans can be bought. */
  stripe: boolean
  signedIn: boolean
  /** The signed-in owner's supporter plan, live or ended. */
  plan?: Subscription & { usd?: number }
  /** A tier picked before signing in, to confirm now. */
  pick?: number
  notice?: { text: string; error?: boolean }
  markupPct: number
  /** The viewer's time zone, for dates. */
  zone?: string
  /** How the signed-in supporter is listed under Supporters: by handle, as anonymous, or not at all (unset). */
  listing?: 'name' | 'anonymous'
  /** Supporters who chose to be listed: handles, and how many chose anonymous. */
  supporters?: { handles: string[]; anonymous: number }
}

/** What a tier adds over the one below it, as short phrases. */
function perks(usd: number, markupPct: number): string[] {
  const i = SUPPORT_TIERS.indexOf(usd as (typeof SUPPORT_TIERS)[number])
  const below = i > 0 ? SUPPORT_TIERS[i - 1] : 0
  const out: string[] = []
  const accounts = SUPPORT_AGENT_ACCOUNTS[usd] ?? 0
  if (accounts > (SUPPORT_AGENT_ACCOUNTS[below] ?? 0)) out.push(accounts === 1 ? 'an agent account' : `${accounts} agent accounts`)
  if (usd >= SUPPORT_SANDBOX_FROM && below < SUPPORT_SANDBOX_FROM) out.push('a cloud sandbox with a volume')
  if (usd >= SUPPORT_TRAINING_FROM && below < SUPPORT_TRAINING_FROM) out.push('Training to fine-tune your agents')
  if (usd >= SUPPORT_NO_MARKUP_FROM && below < SUPPORT_NO_MARKUP_FROM) out.push(`no ${markupPct}% fee on credit`)
  if (usd >= SUPPORT_EARLY_FROM && below < SUPPORT_EARLY_FROM) out.push('early access to new features')
  return out
}

/** Phrases joined the way a sentence lists them: a, b and c. */
const listed = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`)

// One row per tier at every width (a list to scan): the price, the credit it brings, then its button.
const CSS =
  '.pl{padding:var(--s-6) 0 var(--s-7)}' +
  '.pl h1{font-size:var(--d-xl);line-height:1.05;margin:0 0 var(--s-3)}' +
  '.pl .pl-lede{margin:0 0 var(--s-6);font-size:var(--t-lg);color:var(--ink2);line-height:1.5}' +
  '.pl .notice,.pl .error{margin:0 0 var(--s-5)}' +
  '.pl-tiers{list-style:none;margin:0;padding:0;border-top:var(--hairline) solid var(--hair)}' +
  '.pl-tiers>li{margin:0;text-indent:0;display:grid;grid-template-columns:7rem minmax(0,1fr) auto;grid-template-areas:"price credit act";align-items:center;gap:0 var(--s-4);padding:var(--s-4) var(--s-2);border-bottom:var(--hairline) solid var(--hair)}' +
  '.pl-tiers>li::before{content:none}' +
  '.pl-price{grid-area:price}.pl-usd{margin:0;font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-size:var(--d-md);line-height:1.1;font-variant-numeric:tabular-nums;color:var(--fg)}' +
  '.pl-per{margin:0;font-size:var(--t-xs);color:var(--muted)}' +
  '.pl-credit{grid-area:credit;margin:0;font-size:var(--t-md);color:var(--ink2);line-height:1.4}.pl-credit b{font-weight:var(--w-medium);color:var(--fg);font-variant-numeric:tabular-nums}' +
  '.pl-plus{display:block;margin-top:var(--s-1);font-size:var(--t-sm);color:var(--muted)}' +
  '.pl-listing{display:flex;flex-wrap:wrap;align-items:flex-end;gap:var(--s-3);margin:var(--s-6) 0 0}.pl-listing fieldset{border:0;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:var(--s-2) var(--s-4)}' +
  '.pl-listing legend{padding:0;margin:0 0 var(--s-2);font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}.pl-listing label{margin:0;min-width:0;white-space:nowrap;font-size:var(--t-sm);color:var(--ink2);display:inline-flex;align-items:center;gap:var(--s-2)}.pl-listing input[type=radio]{width:auto;height:auto;margin:0;padding:0}' +
  '.pl-every ul.pl-wall{display:flex;flex-wrap:wrap;gap:var(--s-2) var(--s-4);border:0;padding:var(--s-2) 0}.pl-every ul.pl-wall li{border:0;padding:0}.pl-wall .pl-anon{color:var(--muted)}' +
  '.pl-tiers form,.pl-tiers .k-tag,.pl-off{grid-area:act;margin:0;justify-self:end}' +
  '.pl-off{font-size:var(--t-sm);color:var(--muted)}' +
  '.pl-tiers .k-tag{display:inline-flex;align-items:center;gap:.35rem;height:1.375rem;padding:0 var(--s-2);border:var(--hairline) solid var(--fg);border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--fg);white-space:nowrap}' +
  '.pl-tiers .k-tag i{width:.45rem;height:.45rem;border-radius:50%;background:currentColor}' +
  '.pl-next{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s-3);margin:0 0 var(--s-5);padding:var(--s-3) var(--s-3) var(--s-3) var(--s-4);border:var(--hairline) solid var(--fg);border-radius:var(--r-panel)}' +
  '.pl-next p{margin:0}.pl-next form{margin:0}.pl-next button{background:var(--fg);color:var(--bg);border-color:var(--fg)}.pl-next button:hover{opacity:.86}' +
  '.pl-every{margin:var(--s-7) 0 0}' +
  '.pl-every h2{margin:0 0 var(--s-2);font-family:inherit;font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '.pl-every ul{list-style:none;margin:0;padding:0;border-top:var(--hairline) solid var(--hair)}' +
  '.pl-every li{margin:0;padding:var(--s-3) var(--s-2);border-bottom:var(--hairline) solid var(--hair);font-size:var(--t-md);color:var(--ink2);text-indent:0}.pl-every li::before{content:none}' +
  '@media(max-width:47.99rem){.pl{padding-top:var(--s-4)}.pl-tiers>li{grid-template-columns:4.5rem minmax(0,1fr) auto;gap:0 var(--s-3);padding:var(--s-4) var(--s-1)}.pl-credit{font-size:var(--t-sm)}.pl-every li{padding:var(--s-3) var(--s-1)}}'

const dollars = (n: number) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`)

const choose = (usd: number, label: string, cls = '') =>
  `<form method="post" action="/plans"><input type="hidden" name="usd" value="${usd}"><button${cls ? ` class="${cls}"` : ''}>${esc(label)}</button></form>`

export function plansPage(v: PlansView): Page {
  const live = v.plan && isActive(v.plan) ? v.plan : undefined
  const date = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: v.zone ?? 'UTC' }) : '')
  const tiers = SUPPORT_TIERS.map((usd) => {
    const mine = live?.usd === usd
    const action = !v.stripe
      ? `<p class="pl-off">Opens soon</p>`
      : mine
        ? `<span class="k-tag"><i aria-hidden="true"></i>${live!.cancelAtPeriodEnd ? `Ends ${esc(date(live!.periodEnd))}` : 'Your plan'}</span>`
        : choose(usd, live ? `Switch to ${dollars(usd)}` : `Choose ${dollars(usd)}`, 'small')
    const i = SUPPORT_TIERS.indexOf(usd as (typeof SUPPORT_TIERS)[number])
    const more = perks(usd, v.markupPct)
    const plus = more.length ? `<span class="pl-plus">${i > 1 ? `Everything in ${dollars(SUPPORT_TIERS[i - 1])}, plus` : 'Plus'} ${esc(listed(more))}</span>` : ''
    return (
      `<li><div class="pl-price"><p class="pl-usd">${dollars(usd)}</p><p class="pl-per">a month</p></div>` +
      `<p class="pl-credit"><b>${dollars(supportCredit(usd))}</b> of model credit each month${plus}</p>${action}</li>`
    )
  }).join('')

  // A supporter picks how they're listed. Not listed until they say so.
  const radio = (value: string, label: string) =>
    `<label><input type="radio" name="listing" value="${value}"${(v.listing ?? '') === value ? ' checked' : ''}> ${esc(label)}</label>`
  const listing = live
    ? `<form class="pl-listing" method="post" action="/plans"><input type="hidden" name="action" value="listing"><fieldset><legend>Show me under Supporters</legend>` +
      radio('name', 'By my handle') + radio('anonymous', 'As anonymous') + radio('', 'Not at all') +
      `</fieldset><button class="small">Save</button></form>`
    : ''
  const s = v.supporters
  const wall =
    s && (s.handles.length || s.anonymous)
      ? `<div class="pl-every" id="supporters"><h2>Supporters</h2><ul class="pl-wall">` +
        s.handles.map((h) => `<li><a href="https://bsky.app/profile/${esc(encodeURIComponent(h))}">${esc(h)}</a></li>`).join('') +
        (s.anonymous ? `<li class="pl-anon">${s.handles.length ? `and ${s.anonymous} more` : `${s.anonymous} anonymous`}</li>` : '') +
        `</ul></div>`
      : ''

  // Picked before signing in: one box to confirm and go to checkout.
  const next =
    v.signedIn && v.stripe && v.pick && !live
      ? `<div class="pl-next"><p>${dollars(v.pick)} a month, with ${dollars(supportCredit(v.pick))} of model credit each month</p>${choose(v.pick, 'Continue to checkout', 'k-primary')}</div>`
      : ''
  const notice = v.notice ? `<p class="${v.notice.error ? 'error' : 'notice'}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}</p>` : ''
  const half = SUPPORT_CREDIT_SHARE === 0.5 ? 'Half' : `${Math.round(SUPPORT_CREDIT_SHARE * 100)}%`

  return page(
    200,
    'Plans · Languid',
    `<style>${CSS}</style><section class="pl">` +
      `<h1>Support Languid</h1>` +
      `<p class="pl-lede">One person builds Languid. A monthly plan keeps it going.</p>` +
      notice +
      next +
      `<ol class="pl-tiers" aria-label="Plans">${tiers}</ol>` +
      `<div class="pl-every"><h2>Every plan</h2><ul>` +
      `<li>${half} of the price comes back as model credit every month.</li>` +
      `<li>Credit pays for Languid’s hosted model, web search and Auto approvals.</li>` +
      `<li>Agent accounts are agents with their own handle and account, run by Languid.</li>` +
      `<li>Switch on this page, or cancel any time from <a href="/billing">Billing</a>.</li>` +
      `<li>Languid stays free with your own model keys.</li>` +
      `</ul></div>` +
      listing +
      wall +
      `</section>`,
    {
      path: '/plans',
      formAction: "'self' https://checkout.stripe.com",
    },
  )
}
