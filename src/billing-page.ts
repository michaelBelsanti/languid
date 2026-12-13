// `/billing`: what an owner pays for. Model credit (packs through Stripe Checkout), and the monthly
// plans: a cloud sandbox, its volume included. Built on the page kit (src/ui-kit.ts): label/value rows,
// one next-step box when something needs paying, and payments as a log. Plain forms, no script.

import { INCLUDED, CREDIT_MAX, CREDIT_MIN, CREDIT_PACKS, FAMILIAR_CREDIT_USD, isActive, isComp, PLANS, supportCredit, type CreditGrant, type Plan, type Subscription } from './billing.ts'
import { shortWhen } from './activity-page.ts'
import { KIT_CSS, kv, section, tag } from './ui-kit.ts'
import { esc, toast, page, type Page } from './web.ts'

export interface BillingView {
  notice?: { text: string; error?: boolean }
  /** Stripe is configured: things can be bought. */
  stripe: boolean
  /** Monthly plans are on sale (billing.ts plansOpen); credit packs are either way. Unset counts as open. */
  plansOpen?: boolean
  tax: boolean
  /** Credit for owners with a budget; undefined means calls on Languid's keys aren't limited. */
  credit?: { left: number; budget: number; spent: number }
  markupPct: number
  grants: (CreditGrant & { id: string })[]
  /** Cloud sandboxes are offered (Modal is configured). */
  sandboxes: boolean
  sandbox?: Subscription & { hoursUsed: number; hoursIncluded: number; state: 'running' | 'starting' | 'asleep' }
  /** A volume subscription from before the sandbox included one. */
  volume?: Subscription
  /** Familiars: their subscription (seats), how many Familiars they have, and how many of those are free from before. */
  familiars?: { plan?: Subscription & { seats?: number }; used: number; free: number; paused?: string[] }
  /** Their supporter plan (/plans), live or ended. */
  support?: Subscription & { usd?: number }
  /** They've paid Stripe before, so the portal has a customer to show. */
  portal: boolean
  /** The viewer's time zone, for dates. */
  zone?: string
}

/** Credit under this many dollars is low enough to say so at the top. */
const LOW_CREDIT = 2

const CSS =
  '<style>' +
  '.bl-big{font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-size:var(--d-sm);line-height:1.1;font-variant-numeric:tabular-nums}' +
  '.k-kv dd form{gap:var(--s-2)}.bl-packs{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-2)}' +
  '.app-body>main .bl-packs input[type=number]{width:6rem}' +
  '.bl-meter{flex:1 1 100%;max-width:16rem;height:3px;background:var(--hair);border-radius:2px;overflow:hidden}.bl-meter i{display:block;height:100%;background:var(--fg)}' +
  '.k-kv+.k-log{border-top:0}.k-log .num{justify-self:end;font-variant-numeric:tabular-nums}.k-log>li.bl-pay{grid-template-columns:8rem minmax(0,1fr) auto}' +
  '@media(max-width:47.99rem){.k-log>li.bl-pay{grid-template-columns:6rem minmax(0,1fr) auto}}' +
  '</style>'

const money = (n: number) => `$${n.toFixed(2)}`
const form = (fields: Record<string, string>, label: string, cls = '') =>
  `<form method="post" action="/billing">${Object.entries(fields)
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
    .join('')}<button${cls ? ` class="${cls}"` : ''}>${label}</button></form>`

const note = (html: string) => `<span class="k-note">${html}</span>`

/** Each item's section in the docs. */
const DOCS: Record<Plan, string> = { sandbox: '/docs/computers#what-the-cloud-computer-includes', volume: '/docs/computers#keep-files-on-a-volume', familiar: '/docs/agents#agent-accounts', support: '/plans' }

/** A plan's row: its state (a tag only for a failed payment or an ending plan) and the one thing to do with it. */
function planRow(v: BillingView, which: Plan, live: Subscription | undefined, blocked?: string): string {
  const p = PLANS[which]
  const date = (iso?: string) => (iso ? shortWhen(iso, v.zone ?? 'UTC').replace(/,.*$/, '') : '')
  if (live && isComp(live) && isActive(live)) return `<span>Active</span>${note(live.id === INCLUDED ? 'With your supporter plan' : live.periodEnd ? `Given by Languid until ${esc(date(live.periodEnd))}` : 'Given by Languid')}`
  if (live && isActive(live)) {
    const state =
      live.status === 'past_due'
        ? tag('Payment failed', 'bad') + note('Stripe is retrying your card')
        : live.cancelAtPeriodEnd
          ? tag(`Ends ${date(live.periodEnd)}`)
          : `<span>$${p.usd} a month</span>${live.periodEnd ? note(`Renews ${date(live.periodEnd)}`) : ''}`
    return state + form({ action: live.cancelAtPeriodEnd ? 'resume' : 'cancel', plan: which }, live.cancelAtPeriodEnd ? 'Keep it' : 'Cancel', live.cancelAtPeriodEnd ? 'small' : 'k-quiet')
  }
  const what = `<span>$${p.usd} a month</span>${note(`${esc(p.description)}. <a href="${DOCS[which]}">Docs</a>`)}`
  if (blocked) return what + note(esc(blocked))
  if (!v.stripe) return what + note('Not on sale yet.')
  if (v.plansOpen === false) return ''
  return what + form({ action: 'subscribe', plan: which }, `Subscribe · $${p.usd}/month`, 'small')
}

export function billingPage(v: BillingView): Page {
  const zone = v.zone ?? 'UTC'
  const s = v.sandbox
  const sandboxOn = !!s && isActive(s)

  // The one thing to do next, if anything: a failed payment, then credit running out.
  const failed = [s, v.volume].find((x) => x && isActive(x) && !isComp(x) && x.status === 'past_due')
  const low = v.credit && v.stripe && v.credit.left < LOW_CREDIT
  const next =
    failed && v.stripe && v.portal
      ? `<div class="k-next"><p><b>A payment failed</b><span>Stripe is retrying your card. Update it to keep your cloud sandbox.</span></p>${form({ action: 'portal' }, 'Update card', 'k-primary')}</div>`
      : low
        ? `<div class="k-next"><p><b>${v.credit!.left <= 0 ? 'Your credit has run out' : 'Your credit is running low'}</b><span>${money(v.credit!.left)} left. Your agents stop on Languid’s models at $0.</span></p>${form({ action: 'credit', usd: String(CREDIT_PACKS[0]) }, `Add ${money(CREDIT_PACKS[0])}`, 'k-primary')}</div>`
        : ''

  // Credit.
  const credit = !v.credit
    ? `<p class="k-empty">Your calls on this service's keys aren't metered.</p>`
    : kv([
        ['Left', `<span class="bl-big">${money(v.credit.left)}</span>${note(`of ${money(v.credit.budget)}`)}`],
        ['Spent', `<span>${money(v.credit.spent)}</span><a class="k-note" href="/usage">See what spent it</a>`],
        [
          'Add credit',
          v.stripe
            ? `<div class="bl-packs">${CREDIT_PACKS.filter((usd, i) => !(low && i === 0)).map((usd) => form({ action: 'credit', usd: String(usd) }, `Add ${money(usd)}`, 'small')).join('')}` +
              `<form method="post" action="/billing"><input type="hidden" name="action" value="credit"><input type="number" name="usd" min="${CREDIT_MIN}" max="${CREDIT_MAX}" step="1" required placeholder="Other" aria-label="Other amount in dollars" title="$${CREDIT_MIN} to $${CREDIT_MAX}"><button class="small">Add</button></form></div>`
            : note('Buying credit isn’t open yet.'),
        ],
      ]) + (v.stripe ? `<p class="k-tip">Paid once by card${v.tax ? ', plus any sales tax' : ''}.</p>` : '')

  // Cloud sandbox.
  const plans = !v.sandboxes
    ? `<p class="k-empty">Cloud sandboxes aren't offered on this service.</p>`
    : kv([
        ['Computer', planRow(v, 'sandbox', s)],
        ...(sandboxOn
          ? ([
              [
                'This month',
                `<span>${s!.hoursUsed.toFixed(1)} of ${s!.hoursIncluded} hours</span>${note(`languid-cloud · ${s!.state === 'running' ? 'Running' : s!.state === 'starting' ? 'Starting' : 'Asleep'}`)}` +
                  `<span class="bl-meter" aria-hidden="true"><i style="width:${Math.min(100, (s!.hoursUsed / s!.hoursIncluded) * 100).toFixed(1)}%"></i></span>`,
              ],
            ] as [string, string][])
          : []),
        ...(sandboxOn
          ? ([['Volume', `<span>10 GB</span>${note('Included')}`]] as [string, string][])
          : v.volume && isActive(v.volume)
            ? ([['Volume', planRow(v, 'volume', v.volume)]] as [string, string][])
            : []),
      ]) + `<p class="k-tip">${s?.hoursIncluded ?? 100} hours a month.</p>`

  // Familiars: seats on one subscription, each with its monthly credit. Shown once there's something to show.
  const f = v.familiars
  const fp = f?.plan && isActive(f.plan) ? f.plan : undefined
  const seats = fp ? (fp.seats ?? 1) : 0
  const unused = fp && !isComp(fp) ? Math.max(0, seats - Math.max(0, f!.used - f!.free)) : 0
  const familiars =
    f && (fp || f.used > 0)
      ? kv([
          ['Agent accounts', `<span>${f.used}</span>${f.free ? note(`${Math.min(f.free, f.used)} free`) : ''}`],
          ...(f.paused?.length
            ? ([
                [
                  'Paused',
                  `<span>${f.paused.map(esc).join(', ')}</span>${note('Their plan ended')}` +
                    (v.stripe && v.plansOpen !== false ? form({ action: 'subscribe', plan: 'familiar' }, `Start again · $${PLANS.familiar.usd * f.paused.length}/month`, 'small') : ''),
                ],
              ] as [string, string][])
            : []),
          ...(fp
            ? ([
                ['Paid seats', `<span>${seats}</span>${note(`$${PLANS.familiar.usd * seats} a month, $${FAMILIAR_CREDIT_USD * seats} of credit each month`)}` + (unused ? form({ action: 'seats', plan: 'familiar', seats: String(seats - 1) }, 'Remove an unused seat', 'k-quiet') : '')],
                ['Plan', planRow(v, 'familiar', fp)],
              ] as [string, string][])
            : []),
        ]) + (v.plansOpen === false ? '' : `<p class="k-tip">Each new agent account takes a seat. <a href="/agents/new?where=new">New agent</a></p>`)
      : ''

  // Supporter plan: its tier and credit, and the one thing to do with it. Picking or switching a tier happens on /plans.
  const sp = v.support && isActive(v.support) ? v.support : undefined
  const spDate = (iso?: string) => (iso ? shortWhen(iso, zone).replace(/,.*$/, '') : '')
  const support = sp
    ? kv([
        [
          'Plan',
          (isComp(sp)
            ? `<span>Active</span>${note('Given by Languid')}`
            : sp.status === 'past_due'
              ? tag('Payment failed', 'bad') + note('Stripe is retrying your card')
              : sp.cancelAtPeriodEnd
                ? `<span>$${sp.usd ?? '?'} a month</span>` + tag(`Ends ${spDate(sp.periodEnd)}`)
                : `<span>$${sp.usd ?? '?'} a month</span>${sp.periodEnd ? note(`Renews ${spDate(sp.periodEnd)}`) : ''}`) +
            (isComp(sp) ? '' : `<a class="k-note" href="/plans">Switch</a>` + form({ action: sp.cancelAtPeriodEnd ? 'resume' : 'cancel', plan: 'support' }, sp.cancelAtPeriodEnd ? 'Keep it' : 'Cancel', sp.cancelAtPeriodEnd ? 'small' : 'k-quiet')),
        ],
        ...(sp.usd ? ([['Credit', `<span>${money(supportCredit(sp.usd))} each month</span>`]] as [string, string][]) : []),
      ])
    : ''

  // Payments and credit changes, newest first.
  const label = { stripe: 'Payment', admin: 'Added by Languid', invite: 'Invite', familiar: 'Agent account credit', support: 'Supporter credit' } as const
  const history = v.grants.length
    ? `<ul class="k-log">${v.grants
        .map(
          (g) =>
            `<li class="bl-pay"><time datetime="${esc(g.at)}">${esc(shortWhen(g.at, zone).replace(/,\s[\d:]+\s?[AP]M$/, ''))}</time>` +
            `<span>${g.usd < 0 ? (g.id.startsWith('stripe-dispute:') ? 'Dispute' : 'Refund') : label[g.source]}</span><span class="num">${g.usd < 0 ? '−' : ''}${money(Math.abs(g.usd))}</span></li>`,
        )
        .join('')}</ul>`
    : ''
  const payment =
    v.stripe && v.portal
      ? kv([['Card and invoices', form({ action: 'portal' }, 'Manage payment method', 'small') + note('Opens Stripe')]])
      : ''

  return page(
    200,
    'Billing · Languid',
    KIT_CSS +
      CSS +
      `<div class="k-head"><div><h1>Billing</h1></div></div>` +
      toast(v.notice) +
      next +
      section('Model credit', credit, `<span>Provider price + ${v.markupPct}%</span>`) +
      (support ? section('Supporter plan', support) : v.stripe && v.plansOpen !== false ? section('Supporter plan', `<p class="k-empty">Support Languid from $5 a month, with half back as credit. <a href="/plans">See plans</a></p>`) : '') +
      (familiars ? section('Agent accounts', familiars, v.plansOpen === false ? '' : `<span>$${PLANS.familiar.usd} a month each</span>`) : '') +
      // Plans paused: the sandbox shows only to an owner who has one.
      (v.plansOpen === false && !sandboxOn && !(v.volume && isActive(v.volume)) ? '' : section('Cloud sandbox', plans, '<span>Monthly</span>')) +
      (payment || history ? section('Payments', payment + history) : ''),
    {
      path: '/billing',
      app: true,
      settings: true,
      formAction: "'self' https://checkout.stripe.com https://billing.stripe.com",
    },
  )
}
