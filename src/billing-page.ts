// `/billing`: what an owner pays for. Model credit (packs through Stripe Checkout), and the monthly
// plans: a cloud sandbox and a volume for it. Plain forms, no script.

import { CREDIT_MAX, CREDIT_MIN, CREDIT_PACKS, isActive, isComp, PLANS, type CreditGrant, type Plan, type Subscription } from './billing.ts'
import { esc, page, type Page } from './web.ts'

export interface BillingView {
  notice?: { text: string; error?: boolean }
  /** Stripe is configured: things can be bought. */
  stripe: boolean
  tax: boolean
  /** Credit for owners with a budget; undefined means calls on Languid's keys aren't limited. */
  credit?: { left: number; budget: number; spent: number }
  markupPct: number
  grants: (CreditGrant & { id: string })[]
  /** Cloud sandboxes are offered (Modal is configured). */
  sandboxes: boolean
  sandbox?: Subscription & { hoursUsed: number; hoursIncluded: number; state: 'running' | 'starting' | 'asleep' }
  volume?: Subscription
  /** They've paid Stripe before, so the portal has a customer to show. */
  portal: boolean
}

const CSS =
  '<style>' +
  '.billing{max-width:44rem}' +
  '.app-body>main .billing h2{margin:var(--s-7) 0 var(--s-4);padding-top:var(--s-3);border-top:var(--hairline) solid var(--fg);font-size:var(--d-sm);line-height:1.3;display:flex;align-items:baseline;justify-content:space-between;gap:var(--s-3)}' +
  '.app-body>main .billing h2 span{font-family:"Libre Franklin",system-ui,sans-serif;font-size:var(--t-xs);color:var(--muted)}' +
  '.billing .muted{color:var(--muted)}.billing .hint{font-size:var(--t-sm);color:var(--muted);margin:var(--s-2) 0 0}' +
  '.billing .notice{border-left:3px solid var(--fg);padding:.25rem .75rem;margin:var(--s-4) 0}.billing .notice.error{border-color:var(--red);color:var(--red)}' +
  '.billing .balance{display:flex;align-items:baseline;gap:var(--s-3);flex-wrap:wrap}' +
  '.billing .balance b{font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-size:var(--d-lg);font-weight:400;line-height:1.1;font-variant-numeric:tabular-nums}' +
  '.billing .packs{display:flex;gap:var(--s-2);flex-wrap:wrap;align-items:center;margin-top:var(--s-4)}.billing form{margin:0}' +
  '.billing .custom{display:flex;gap:var(--s-2);align-items:center}.app-body>main .billing .custom label{display:flex;align-items:center;gap:var(--s-1);margin:0;font-size:var(--t-sm)}' +
  '.billing .plan{display:grid;grid-template-columns:1fr auto;gap:var(--s-3) var(--s-4);align-items:baseline}' +
  '.billing .plan+.plan{margin-top:var(--s-5);padding-top:var(--s-5);border-top:var(--hairline) solid var(--hair)}' +
  '.billing .plan h3{margin:0;font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-size:var(--t-lg);font-weight:400}' +
  '.billing .plan .price{font-variant-numeric:tabular-nums;white-space:nowrap;text-align:right}.billing .plan .price b{font-weight:var(--w-medium)}' +
  '.billing .plan p{margin:var(--s-1) 0 0;font-size:var(--t-sm)}' +
  '.billing .plan .act{grid-column:1/-1;display:flex;align-items:center;gap:var(--s-2) var(--s-3);flex-wrap:wrap;font-size:var(--t-sm)}' +
  // One control: buttons, tags and the amount field share a height, pill, type size and padding.
  '.app-body>main .billing :is(button,.tag,input){box-sizing:border-box;height:var(--control);padding:0 var(--s-4);font-size:var(--t-sm);line-height:1;border-radius:var(--r-pill);margin:0;vertical-align:middle}' +
  '.app-body>main .billing input{padding:0 var(--s-3)}' +
  // Tags are filled and buttons outlined, so a state never reads as something to click.
  '.billing .tag{display:inline-flex;align-items:center;white-space:nowrap;border:var(--hairline) solid transparent;background:var(--hair);color:var(--muted);cursor:default}' +
  '.billing .tag.on{color:var(--fg)}' +
  '.billing .meter{height:3px;background:var(--hair);border-radius:2px;overflow:hidden;margin-top:var(--s-2)}.billing .usage{display:inline-flex;flex-direction:column;max-width:100%}.billing .meter i{display:block;height:100%;background:var(--fg)}' +
  '.billing button.quiet{background:transparent;color:var(--muted);border:var(--hairline) solid var(--line)}.billing button.quiet:hover{color:var(--fg);border-color:var(--fg)}' +
  '.billing table{width:100%;border-collapse:collapse;font-size:var(--t-sm)}.billing td{padding:var(--s-2) var(--s-3) var(--s-2) 0;border-top:var(--hairline) solid var(--hair)}' +
  '.billing td.num{text-align:right;font-variant-numeric:tabular-nums;padding-right:0}' +
  '</style>'

const money = (n: number) => `$${n.toFixed(2)}`
const date = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '')
const form = (fields: Record<string, string>, label: string, cls = '') =>
  `<form method="post" action="/billing">${Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
    .join('')}<button${cls ? ` class="${cls}"` : ''}>${label}</button></form>`

/** A subscription's state in a few words. */
function status(s: Subscription): string {
  if (s.status === 'past_due') return '<span class="tag on">Payment failed</span> <span class="muted">Stripe is retrying your card</span>'
  if (s.cancelAtPeriodEnd) return `<span class="tag">Ends ${date(s.periodEnd)}</span>`
  return `<span class="tag on">Active</span>${s.periodEnd ? ` <span class="muted">Renews ${date(s.periodEnd)}</span>` : ''}`
}

/** Item titles under the Cloud sandbox heading, so the heading doesn't repeat. */
const TITLES: Record<Plan, string> = { sandbox: 'Computer', volume: 'Volume' }
/** Each item's section in the docs. */
const DOCS: Record<Plan, string> = { sandbox: '/docs/computers#computer', volume: '/docs/computers#volume' }

function plan(v: BillingView, which: Plan, details: string, live: (Subscription & object) | undefined, blocked?: string): string {
  const p = PLANS[which]
  const head = `<div><h3>${TITLES[which]}</h3><p class="muted">${esc(p.description)}. <a href="${DOCS[which]}">Docs</a></p>${details}</div><div class="price"><b>$${p.usd}</b> <span class="muted">/ month</span></div>`
  let act: string
  if (live && isComp(live) && isActive(live)) act = '<span class="tag on">Active</span> <span class="muted">Given by Languid</span>'
  else if (live && isActive(live)) act = status(live) + form({ action: live.cancelAtPeriodEnd ? 'resume' : 'cancel', plan: which }, live.cancelAtPeriodEnd ? 'Keep it' : 'Cancel', 'quiet')
  else if (blocked) act = `<span class="muted">${esc(blocked)}</span>`
  else if (!v.stripe) act = `<span class="muted">Not on sale yet.</span>`
  else act = form({ action: 'subscribe', plan: which }, `Subscribe · $${p.usd}/month`) + `<span class="muted">Paid monthly by card${v.tax ? ', plus any sales tax' : ''}. Cancel any time.</span>`
  return `<div class="plan">${head}<div class="act">${act}</div></div>`
}

export function billingPage(v: BillingView): Page {
  const notice = v.notice ? `<p class="notice${v.notice.error ? ' error' : ''}" role="${v.notice.error ? 'alert' : 'status'}">${esc(v.notice.text)}</p>` : ''

  // Credit.
  let credit = `<h2>Model credit<span>Provider price + ${v.markupPct}%</span></h2>`
  if (!v.credit) credit += `<p class="muted">Your calls on this service's keys aren't metered.</p>`
  else {
    credit += `<div class="balance"><b>${money(v.credit.left)}</b><span class="muted">left of ${money(v.credit.budget)} · ${money(v.credit.spent)} spent · <a href="/usage">Usage</a></span></div>`
    if (v.stripe) credit += `<div class="packs">${CREDIT_PACKS.map((usd) => form({ action: 'credit', usd: String(usd) }, `Add ${money(usd)}`)).join('')}<form method="post" action="/billing" class="custom"><input type="hidden" name="action" value="credit"><label>$<input type="number" name="usd" min="${CREDIT_MIN}" max="${CREDIT_MAX}" step="1" required placeholder="Other" aria-label="Other amount in dollars"></label><button>Add</button></form></div><p class="hint">Paid once by card${v.tax ? ', plus any sales tax' : ''}. Any whole amount from $${CREDIT_MIN} to $${CREDIT_MAX}.</p>`
    else credit += `<p class="hint">Buying credit isn't open yet.</p>`
  }

  // Plans.
  let plans = `<h2>Cloud sandbox<span>Monthly</span></h2>`
  if (!v.sandboxes) plans += `<p class="muted">Cloud sandboxes aren't offered on this service.</p>`
  else {
    const s = v.sandbox
    const used = s && isActive(s)
      ? `<div class="usage"><p><b>languid-cloud</b> · ${s.state === 'running' ? 'Running' : s.state === 'starting' ? 'Starting' : 'Asleep'} · ${s.hoursUsed.toFixed(1)} of ${s.hoursIncluded} hours this month</p><div class="meter"><i style="width:${Math.min(100, (s.hoursUsed / s.hoursIncluded) * 100).toFixed(1)}%"></i></div></div>`
      : `<p>${100} hours a month. Sleeps after 5 idle minutes.</p>`
    plans += plan(v, 'sandbox', used, s)
    const vol = v.volume && isActive(v.volume) ? '' : '<p>Without one, files go when the sandbox sleeps.</p>'
    plans += plan(v, 'volume', vol, v.volume, s && isActive(s) ? undefined : 'Needs a cloud sandbox.')
  }

  // History.
  const label = { stripe: 'Payment', admin: 'Added by Languid', invite: 'Invite' } as const
  const history = v.grants.length
    ? `<h2>Credit history</h2><table class="grants">${v.grants
        .map((g) => `<tr><td>${esc(g.at.slice(0, 10))}</td><td>${g.usd < 0 ? (g.id.startsWith('stripe-dispute:') ? 'Dispute' : 'Refund') : label[g.source]}</td><td class="num">${g.usd < 0 ? '−' : ''}${money(Math.abs(g.usd))}</td></tr>`)
        .join('')}</table>`
    : ''

  return page(200, 'Billing · Languid', CSS + `<div class="billing"><h1>Billing</h1>${notice}${credit}${plans}${history}${v.stripe && v.portal ? `<h2>Payment<span>Card and invoices</span></h2>${form({ action: 'portal' }, 'Manage payment method', 'quiet')}<p class="hint">Opens Stripe. Change your card, see invoices, or cancel.</p>` : ''}<p class="hint">Stripe emails a receipt for every payment.</p></div>`, {
    path: '/billing',
    app: true,
    settings: true,
    formAction: "'self' https://checkout.stripe.com https://billing.stripe.com",
  })
}
