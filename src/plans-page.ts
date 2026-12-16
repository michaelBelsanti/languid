// `/plans`: the supporter plans, $5, $10 and $20 (Cameron, 2026-12-09: "people have a way to support me"; $100 and $200
// dropped 2026-12-11). Public, so the launch post can link it: signed out, Choose goes through sign-in and back. Each tier
// says what it costs and the model credit it brings each month. Under them, the cloud sandbox as Billing sells it (2026-12-12,
// a visitor couldn't find it signed out): its button signs in on to Billing, or subscribes there. Plain forms, no script.

import { INCLUDED, isActive, isComp, PLANS, supportCredit, SUPPORT_AGENT_ACCOUNTS, SUPPORT_EARLY_FROM, SUPPORT_NO_MARKUP_FROM, SUPPORT_SANDBOX_FROM, SUPPORT_TIERS, type Subscription } from './billing.ts'
import { esc, toast, page, type Page } from './web.ts'

export interface PlansView {
  /** Stripe is configured: plans can be bought. */
  stripe: boolean
  /** Plans are on sale (billing.ts plansOpen). Unset counts as open. Paused, the page is its heading and a Possibly coming soon tag. */
  plansOpen?: boolean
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
  /** The cloud sandbox plan as Billing sells it: the hours it includes each month, and the owner's own. Unset when this service offers none. */
  sandbox?: { hours: number; live?: Subscription }
}

/** One thing a plan includes, with what each tier gets of it: a value, true for included, or false. */
type Perk = { label: string; sub: string; at: (usd: number) => string | boolean; soon?: boolean }

function perkRows(markupPct: number): Perk[] {
  return [
    { label: 'Model credit each month', sub: 'Languid’s model, web search and Auto', at: (usd) => dollars(supportCredit(usd)) },
    { label: 'Agent accounts', sub: 'Agents with their own handle', at: (usd) => (SUPPORT_AGENT_ACCOUNTS[usd] ? String(SUPPORT_AGENT_ACCOUNTS[usd]) : false) },
    { label: `No ${markupPct}% fee on credit`, sub: 'Credit costs what the provider charges', at: (usd) => usd >= SUPPORT_NO_MARKUP_FROM },
    { label: 'Early access', sub: 'New features before everyone else', at: (usd) => usd >= SUPPORT_EARLY_FROM },
    { label: 'Cloud sandbox', sub: 'A Linux computer with a volume for files', at: (usd) => usd >= SUPPORT_SANDBOX_FROM },
  ]
}

/** The icon set's check (monoline, 1.5px), and a dash for not included. */
const CHECK = '<svg class="pl-yes" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-label="Included"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>'
/** A perk on its way: in the plan, not open yet (Cameron, 2026-12-09: Training "is coming"). */
const SOON = ' <span class="pl-soon">Coming soon</span>'
const NO = '<span class="pl-no" aria-label="Not included">–</span>'
const cell = (v: string | boolean) => (v === true ? CHECK : v === false ? NO : `<span class="pl-val">${esc(v)}</span>`)

// A computer gets one table: tiers across, what they include down, so a perk reads along its row. A phone gets one
// block per tier listing what it includes. Ink and paper: hairlines only, the viewer's own plan gets an ink edge.
const CSS =
  '.pl{padding:var(--s-6) 0 var(--s-7)}' +
  '.pl h1{font-size:var(--d-xl);line-height:1.05;margin:0 0 var(--s-3)}' +
  '.pl .pl-lede{margin:0 0 var(--s-6);font-size:var(--t-lg);color:var(--ink2);line-height:1.5;max-width:40rem}' +
  '.pl .notice,.pl .error{margin:0 0 var(--s-5)}' +
  // The table breaks out of the reading column to fit the tiers.
  '.pl-grid{width:100%;margin-top:var(--s-5);border-collapse:collapse;table-layout:fixed}' +
  '.pl-grid th,.pl-grid td{padding:var(--s-3) var(--s-3);border-bottom:var(--hairline) solid var(--hair);text-align:center;vertical-align:middle;font-weight:var(--w-regular)}' +
  '.pl-grid col.pl-lab{width:21rem}.pl-grid th[scope=row]{text-align:left;padding-left:0}' +
  '.pl-grid th[scope=row] b{display:block;font-weight:var(--w-medium);font-size:var(--t-md);line-height:1.5rem;color:var(--fg)}' +
  // Every row the same height, its values centred in it (Cameron, 2026-12-10: "the numbers should be centered").
  '.pl-grid tbody tr{height:4.5rem}.pl-grid tbody th,.pl-grid tbody td{padding-top:var(--s-3);padding-bottom:var(--s-3)}.pl-grid th[scope=row]>span{display:block;margin-top:2px;font-size:var(--t-sm);color:var(--muted);line-height:1.35}' +
  '.pl-grid thead th{vertical-align:bottom;padding-top:0;padding-bottom:var(--s-4)}' +
  '.pl-grid tfoot td,.pl-grid tfoot th{border-bottom:0;padding-top:var(--s-4)}' +
  '.pl-usd{display:block;font-family:Comfortaa,"Libre Franklin",system-ui,sans-serif;font-size:var(--d-lg);line-height:1;font-variant-numeric:tabular-nums;color:var(--fg)}' +
  '.pl-per{display:block;margin-top:var(--s-1);font-size:var(--t-sm);color:var(--muted)}' +
  '.pl-val{font-size:var(--t-md);color:var(--fg);font-variant-numeric:tabular-nums;font-weight:var(--w-medium)}' +
  '.pl-yes{display:inline-block;vertical-align:middle;color:var(--fg)}.pl-no{color:var(--faint)}' +
  '.pl-grid .pl-mine{box-shadow:inset 1px 0 var(--fg),inset -1px 0 var(--fg)}.pl-grid thead .pl-mine{box-shadow:inset 1px 0 var(--fg),inset -1px 0 var(--fg),inset 0 1px var(--fg)}.pl-grid tfoot .pl-mine{box-shadow:inset 1px 0 var(--fg),inset -1px 0 var(--fg),inset 0 -1px var(--fg)}' +
  '.pl-grid thead th.pl-mine{padding-top:var(--s-3)}' +
  '.pl-act form{margin:0}.pl-act button{width:100%;justify-content:center;white-space:nowrap;padding:0 var(--s-2)}' +
  '.pl .k-tag{display:inline-flex;align-items:center;gap:.35rem;height:1.375rem;padding:0 var(--s-2);border:var(--hairline) solid var(--fg);border-radius:var(--r-pill);font-size:var(--t-xs);color:var(--fg);white-space:nowrap}' +
  '.pl .k-tag i{width:.45rem;height:.45rem;border-radius:50%;background:currentColor}' +
  '.pl-off{font-size:var(--t-sm);color:var(--muted)}' +
  '.pl .pl-paused{margin-left:0;height:var(--control-sm);padding:0 var(--s-3);font-size:var(--t-sm)}.pl-paused-row{display:flex;flex-wrap:wrap;align-items:center;gap:var(--s-3);margin:0}' +
  '.pl-soon{display:inline-flex;align-items:center;height:1.375rem;margin-left:var(--s-2);padding:0 var(--s-2);border:var(--hairline) solid var(--line);border-radius:var(--r-pill);font-size:var(--t-xs);font-weight:var(--w-regular);color:var(--muted);white-space:nowrap;vertical-align:middle}' +
  // Phone: a block per tier.
  '.pl-cards{display:none;list-style:none;margin:0;padding:0;border-top:var(--hairline) solid var(--hair)}' +
  '.pl-cards>li{margin:0;padding:var(--s-5) var(--s-1);border-bottom:var(--hairline) solid var(--hair);text-indent:0}.pl-cards>li::before{content:none}' +
  '.pl-cards .pl-head{display:flex;align-items:center;justify-content:space-between;gap:var(--s-3);margin:0 0 var(--s-3)}.pl-cards .pl-head form{margin:0}' +
  '.pl-cards .pl-usd{display:inline;font-size:var(--d-md)}.pl-cards .pl-per{display:inline;margin-left:var(--s-1)}' +
  '.pl-cards ul{list-style:none;margin:0;padding:0;display:grid;gap:var(--s-2)}.pl-cards ul li{margin:0;padding:0;text-indent:0;display:flex;align-items:center;gap:var(--s-2);font-size:var(--t-md);color:var(--ink2)}.pl-cards ul li::before{content:none}' +
  '.pl-cards ul li svg{flex:none}' +
  '.pl-listing{display:flex;flex-wrap:wrap;align-items:flex-end;gap:var(--s-3);margin:var(--s-6) 0 0}.pl-listing fieldset{border:0;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:var(--s-2) var(--s-4)}' +
  '.pl-listing legend{padding:0;margin:0 0 var(--s-2);font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}.pl-listing label{margin:0;min-width:0;white-space:nowrap;font-size:var(--t-sm);color:var(--ink2);display:inline-flex;align-items:center;gap:var(--s-2)}.pl-listing input[type=radio]{width:auto;height:auto;margin:0;padding:0}' +
  '.pl-next{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--s-3);margin:0 0 var(--s-5);padding:var(--s-3) var(--s-3) var(--s-3) var(--s-4);border:var(--hairline) solid var(--fg);border-radius:var(--r-panel)}' +
  '.pl-next p{margin:0}.pl-next form{margin:0}.pl-next button{background:var(--fg);color:var(--bg);border-color:var(--fg)}.pl-next button:hover{opacity:.86}' +
  '.pl-every,.pl-listing{max-width:40rem}.pl-every{margin:var(--s-7) 0 0}' +
  '.pl-every h2{margin:0 0 var(--s-2);font-family:inherit;font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '.pl-every ul{list-style:none;margin:0;padding:0;border-top:var(--hairline) solid var(--hair)}' +
  '.pl-every li{margin:0;padding:var(--s-3) var(--s-2);border-bottom:var(--hairline) solid var(--hair);font-size:var(--t-md);color:var(--ink2);text-indent:0}.pl-every li::before{content:none}' +
  '.pl-every ul.pl-wall{display:flex;flex-wrap:wrap;gap:var(--s-2) var(--s-4);border:0;padding:var(--s-2) 0}.pl-every ul.pl-wall li{border:0;padding:0}.pl-wall .pl-anon{color:var(--muted)}' +
  // The cloud sandbox: one row under the tiers, price, what it includes, and its button.
  '.pl-sbx{margin:var(--s-7) 0 0}' +
  '.pl-sbx h2{margin:0 0 var(--s-2);font-family:inherit;font-size:var(--t-xs);font-weight:var(--w-medium);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}' +
  '.pl-sbx-row{display:grid;grid-template-columns:10rem minmax(0,1fr) auto;align-items:center;gap:var(--s-4) var(--s-5);padding:var(--s-5) var(--s-3);border-top:var(--hairline) solid var(--hair);border-bottom:var(--hairline) solid var(--hair)}.pl-sbx-row>p{margin:0}' +
  '.pl-sbx-row.pl-mine{box-shadow:inset 0 0 0 1px var(--fg);border-color:transparent}' +
  '.pl-sbx ul{list-style:none;margin:0;padding:0;display:grid;gap:var(--s-2)}.pl-sbx ul li{margin:0;padding:0;text-indent:0;display:flex;align-items:center;gap:var(--s-2);font-size:var(--t-md);color:var(--ink2)}.pl-sbx ul li::before{content:none}.pl-sbx ul li svg{flex:none}' +
  '.pl-sbx-act{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:var(--s-3)}.pl-sbx-act form{margin:0}' +
  // A link that looks like the small buttons beside it.
  '.pl a.pl-btn{display:inline-flex;align-items:center;justify-content:center;height:var(--control-sm);padding:0 var(--s-3);border:1px solid var(--muted);border-radius:var(--r-pill);color:var(--fg);font-size:var(--t-sm);line-height:1;text-decoration:none;white-space:nowrap}.pl a.pl-btn:hover{border-color:var(--fg)}' +
  '@media(max-width:69.99rem){.pl-grid col.pl-lab{width:18.5rem}}' +
  '@media(max-width:55.99rem){.pl-sbx-row{grid-template-columns:minmax(0,1fr);gap:var(--s-3);padding:var(--s-5) var(--s-1)}.pl-sbx .pl-usd{display:inline;font-size:var(--d-md)}.pl-sbx .pl-per{display:inline;margin-left:var(--s-1)}.pl-sbx-act{justify-content:flex-start}.pl{padding-top:var(--s-4)}.pl-grid{display:none}.pl-cards{display:block}.pl-every li{padding:var(--s-3) var(--s-1)}}'

const dollars = (n: number) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`)

const choose = (usd: number, label: string, cls = '') =>
  `<form method="post" action="/plans"><input type="hidden" name="usd" value="${usd}"><button${cls ? ` class="${cls}"` : ''}>${esc(label)}</button></form>`

export function plansPage(v: PlansView): Page {
  if (v.plansOpen === false)
    return page(
      200,
      'Plans · Languid',
      `<style>${CSS}</style><section class="pl"><h1>Plans</h1>${toast(v.notice)}<p class="pl-paused-row"><span class="pl-soon pl-paused">Possibly coming soon</span><a class="pl-btn" href="/docs/self-host">Host Languid yourself</a></p></section>`,
      { path: '/plans' },
    )
  const live = v.plan && isActive(v.plan) ? v.plan : undefined
  const date = (iso?: string) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: v.zone ?? 'UTC' }) : '')
  const rows = perkRows(v.markupPct)
  const action = (usd: number) =>
    !v.stripe
      ? `<span class="pl-off">Opens soon</span>`
      : live?.usd === usd
        ? `<span class="k-tag"><i aria-hidden="true"></i>${live.cancelAtPeriodEnd ? `Ends ${esc(date(live.periodEnd))}` : 'Your plan'}</span>`
        : choose(usd, live ? 'Switch' : `Choose ${dollars(usd)}`, 'small')
  const mine = (usd: number) => (live?.usd === usd ? ' class="pl-mine"' : '')
  const price = (usd: number) => `<span class="pl-usd">${dollars(usd)}</span><span class="pl-per">a month</span>`

  // A computer: the table.
  const grid =
    `<table class="pl-grid" aria-label="Plans"><colgroup><col class="pl-lab">${SUPPORT_TIERS.map(() => '<col>').join('')}</colgroup>` +
    `<thead><tr><td></td>${SUPPORT_TIERS.map((usd) => `<th scope="col"${mine(usd)}>${price(usd)}</th>`).join('')}</tr></thead>` +
    `<tbody>${rows.map((r) => `<tr><th scope="row"><b>${esc(r.label)}${r.soon ? SOON : ''}</b><span>${esc(r.sub)}</span></th>${SUPPORT_TIERS.map((usd) => `<td${mine(usd)}>${cell(r.at(usd))}</td>`).join('')}</tr>`).join('')}</tbody>` +
    `<tfoot><tr><td></td>${SUPPORT_TIERS.map((usd) => `<td${mine(usd) ? ' class="pl-mine pl-act"' : ' class="pl-act"'}>${action(usd)}</td>`).join('')}</tr></tfoot></table>`

  // A phone: a block per tier, with only what it includes.
  const cards =
    `<ol class="pl-cards" aria-label="Plans">` +
    SUPPORT_TIERS.map((usd) => {
      const has = rows.flatMap((r) => {
        const x = r.at(usd)
        if (x === false) return []
        const text = r.label === 'Model credit each month' ? `${x} of model credit each month` : r.label === 'Agent accounts' ? `${x} agent ${x === '1' ? 'account' : 'accounts'}` : r.label
        return [`<li>${CHECK}${esc(text)}${r.soon ? SOON : ''}</li>`]
      })
      return `<li><div class="pl-head"><p>${price(usd)}</p>${action(usd)}</div><ul>${has.join('')}</ul></li>`
    }).join('') +
    `</ol>`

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

  // The cloud sandbox, named and priced as on Billing (PLANS, INCLUDED_HOURS) and bought there: signed out, through sign-in.
  const sb = v.sandbox
  const sbLive = sb?.live && isActive(sb.live) ? sb.live : undefined
  const sbAction = !v.stripe
    ? `<span class="pl-off">Opens soon</span>`
    : !v.signedIn
      ? `<a class="pl-btn" href="/?${esc(new URLSearchParams({ next: '/billing' }).toString())}#sign-in">Sign in to subscribe</a>`
      : sbLive
        ? `<span class="k-tag"><i aria-hidden="true"></i>${isComp(sbLive) && sbLive.id === INCLUDED ? 'With your supporter plan' : sbLive.cancelAtPeriodEnd ? `Ends ${esc(date(sbLive.periodEnd))}` : 'Your plan'}</span><a class="pl-btn" href="/billing">Manage</a>`
        : `<form method="post" action="/billing"><input type="hidden" name="action" value="subscribe"><input type="hidden" name="plan" value="sandbox"><button class="small">Subscribe · ${dollars(PLANS.sandbox.usd)}/month</button></form>`
  const sandbox = sb
    ? `<section class="pl-sbx" id="sandbox" aria-label="Cloud sandbox"><h2>Cloud sandbox</h2><div class="pl-sbx-row${sbLive ? ' pl-mine' : ''}">` +
      `<p>${price(PLANS.sandbox.usd)}</p><ul>` +
      ['A Linux computer for your agents', `${sb.hours} hours a month`, '10 GB volume that keeps your files', `Included with the ${dollars(SUPPORT_SANDBOX_FROM)} plan`].map((t) => `<li>${CHECK}${esc(t)}</li>`).join('') +
      `</ul><div class="pl-sbx-act">${sbAction}</div></div></section>`
    : ''

  // Picked before signing in: one box to confirm and go to checkout.
  const next =
    v.signedIn && v.stripe && v.pick && !live
      ? `<div class="pl-next"><p>${dollars(v.pick)} a month, with ${dollars(supportCredit(v.pick))} of model credit each month</p>${choose(v.pick, 'Continue to checkout', 'k-primary')}</div>`
      : ''
  const notice = toast(v.notice)

  return page(
    200,
    'Plans · Languid',
    `<style>${CSS}</style><section class="pl">` +
      (v.signedIn ? `<p class="k-crumb"><a href="/billing">Billing</a></p>` : '') +
      `<h1>Support Languid</h1>` +
      `<p class="pl-lede">Languid offers plans designed to support development of the project.</p>` +
      notice +
      next +
      grid +
      cards +
      sandbox +
      `<div class="pl-every"><h2>Every plan</h2><ul>` +
      `<li>Switch plans here, or cancel any time from <a href="/billing">Billing</a>.</li>` +
      `<li>Credit you don’t use carries over.</li>` +
      `<li>Languid stays free with your own model keys.</li>` +
      `</ul></div>` +
      listing +
      wall +
      `</section>`,
    // Signed in, Plans is a page of Settings under Billing (2026-12-16); signed out, a page of the site, wider than the
    // reading column so five tiers fit side by side.
    v.signedIn
      ? { path: '/plans', app: true, settings: true, formAction: "'self' https://checkout.stripe.com" }
      : { path: '/plans', bodyClass: 'plans', style: 'body.plans{max-width:60rem}', formAction: "'self' https://checkout.stripe.com" },
  )
}
