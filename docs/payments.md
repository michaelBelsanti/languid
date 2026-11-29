# Payments and credits

How people pay for inference and sandboxes on languid.ai. Written 2026-11-17, before the meetup demo. The pricing position is in [economics.md](economics.md); this is the mechanism.

## Recommendation

Take money with **Stripe Checkout** now, and keep the credit ledger provider-neutral so **atmosphere.money** can be a second rail once it leaves closed beta. Credits are prepaid US dollars. Inference draws them down at provider cost plus 5%. Sandboxes are a monthly Stripe subscription that grants an entitlement, not credits.

For tomorrow nothing new is needed to take payment: one room invite link with a $5 budget each, and, if anyone wants more, a Stripe Payment Link plus **Add** on /admin.

## How it works today

All of it lives in `state.json` on the host's volume (`src/owners.ts`, `src/admin.ts`).

- **Owners.** `state.owners[did]` is `{ budgetUsd?, spentUsd, providerCostUsd }`. No `budgetUsd` means unlimited. The installation owner has no entry and is unlimited.
- **Invites.** /admin makes a sign-up link carrying a budget (the form defaults to $5). Since 2026-11-17 one link can sign up a room: **People it signs up** on /admin, `--uses` on the CLI, at most 200. Each person gets the invite's budget.
- **Metering.** Every model call on the service's keys goes through `meteredModels`. Before the call, `budgetRefusal` refuses if the budget is spent, if a guest picks a model outside `LANGUID_GUEST_MODELS` (DeepSeek on OpenRouter in production), or if the model has no price. When the stream ends, success or not, it adds `cost × 1.05` to `spentUsd` and `cost` to `providerCostUsd`. The cost is what the provider bills (OpenRouter reports it), else the catalog price.
- **Own keys are free.** Calls on an owner's ChatGPT plan or their own API keys skip metering entirely.
- **Top-ups.** /admin has Add (budget += amount), Set, and Make unlimited. That is the whole payment system: a mutable number Cameron edits.

### Weak spots

1. **No ledger.** `budgetUsd` is overwritten, so there is no record of who paid what, when, or why. A refund or a dispute can't be reconciled.
2. **Overrun.** The check is before the call and the charge after. With up to 8 parallel streams per owner, an owner at $0.01 left can start 8 calls. On DeepSeek V4 Flash that's cents; on a frontier model it could be dollars.
3. **Disk on the hot path.** The service's `readState` is `loadState`: every metered call reads, parses and unseals the whole `state.json`, twice. Fine for 20 people, a cost that grows with sessions and owners at 100.
4. **Stripe fees beat the markup on small packs.** Card fees are 2.9% + $0.30. On a $5 top-up that's $0.45, while 5% of $5 of inference is $0.24. Small packs lose money unless the pack is $10 or more, or the fee is passed on.
5. **Sandboxes aren't metered at all.**

## atmosphere.money

Read 2026-11-17 from its docs; treat as a snapshot.

- **What it is.** A hosted checkout for atproto apps, by Welkin Labs PBC, with Stripe underneath. Closed beta: app registration is by invite, the SDK is `0.0.0-beta.3`, the live fee rate is "reviewed", not published.
- **Flow.** The app signs a service-auth JWT with its own DID key, calls `network.attested.payment.initiate`, redirects to ATM's hosted checkout, then polls `network.attested.payment.status` until `completed`. Events come by an XRPC receiver (`money.atmosphere.event.receiveEvent`) or signed HTTP webhooks, and are "wake-up, not payment truth": always re-check status.
- **Records.** A `network.attested.payment` record in the payer's repo and a public attestation in ATM's repo. Public records are **on by default**; you'd want them off for credit purchases.
- **Model.** Built for apps that take payments on behalf of creators: recipient approval, fee share in basis points, payout checks. Languid charging for itself is the degenerate case of that (the app is also the recipient).
- **Rails.** USD only: cards, Apple and Google Pay, US bank. No crypto.
- **Subscriptions.** `money.atmosphere.payment.listSubscriptions` and `cancelSubscription`, monthly cadence. Renewal and dunning details weren't in the pages read.
- **Not covered:** refund API, refund and chargeback terms, rate limits, SLA, fee numbers.

**Verdict.** The right shape for languid (DIDs, service auth, receipts as records) and worth adopting later, but not a dependency for a product that needs to take money this month: it needs an invite, its fees aren't public, and it runs on Stripe anyway. Keep the door open by making the ledger the thing that matters, and payment providers just sources of grants.

## Stripe Checkout

- **Credit packs:** `mode=payment` Checkout Sessions for fixed packs ($10, $25, $50), `client_reference_id` = the owner's DID, `metadata.kind = credits`.
- **Sandboxes:** `mode=subscription` on one monthly price. `invoice.paid` extends an entitlement to the end of the period; `customer.subscription.deleted` ends it.
- **Webhook:** `/stripe/webhook`, signature checked with the raw body, idempotent on the event's object id. Fulfill only from the webhook, never from the browser's return.
- **Refunds and disputes:** `charge.refunded` and `charge.dispute.created` write a negative grant for what's newly refunded or disputed.
- **Built (2026-11-17):** credit packs, the webhook (`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`, `charge.dispute.created`), and /settings/credits with history (`src/billing.ts`). Each owner is one Stripe Customer (`stripeCustomer` on their owner entry, kept from their first checkout). Every purchase gets a paid invoice, which Stripe emails as the receipt. Stripe Tax is behind `STRIPE_TAX=on`; credit is the pre-tax amount. Grants are in `state.creditGrants` for now. Sandbox subscriptions are not built.

### Usage-based billing, Tax and Invoicing

- **Usage stays prepaid and metered here**, not with Stripe Billing meters. Meters bill in arrears, so a stranger could run up a bill and never pay it, and they can't stop a call when the money runs out. The service already meters every call against the owner's credit in real time. Stripe meters (`billing/meter_events`, one event per owner per hour) are worth adding only for a postpaid plan for people Cameron trusts, or for sandbox compute on a subscription.
- **Tax:** set up Stripe Tax in the dashboard first (origin address, registrations), then add `STRIPE_TAX=on` to the host's env. Prices are tax-exclusive, the tax code is `txcd_10000000` (electronically supplied services), and Checkout collects a billing address.
- **Invoicing:** off on one-off credit checkouts (`invoice_creation` omitted so Stripe's 0.4% invoicing fee isn't charged; Stripe's free payment receipt emails handle receipts). Monthly subscriptions still generate Stripe invoices.

### Turning it on

Both secrets must be set, or `/billing` says buying isn't open and the webhook answers 404. Like every Fly secret, they live in the secrets source ([hosting.md](hosting.md#secrets)).

1. In the Stripe dashboard, Developers → API keys: make a **restricted key** with `Checkout Sessions: Write`, `Subscriptions: Write`, `Customer Portal: Write` (and `Webhook Endpoints: Write` if creating the webhook via CLI). Test mode first, then live mode. Set it with `just secrets set STRIPE_SECRET_KEY`.
2. Make the webhook endpoint for `https://languid.ai/stripe/webhook` with all 7 events (`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded`, `charge.dispute.created`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`), and set it with `just secrets set STRIPE_WEBHOOK_SECRET`. If a Stripe sandbox also sends to this URL, set its endpoint's signing secret with `just secrets set STRIPE_WEBHOOK_SECRET_TEST`: the webhook then answers its events with 200 and ignores them, so the sandbox never grants credit or changes plans in production. Without it, sandbox deliveries fail the signature check (400) and Stripe emails about them; deleting the sandbox endpoint works too.
3. `just secrets host languid-nimbus` stages every host key, Stripe's included, for the next deploy (`fly secrets deploy -a languid-nimbus` applies them now, restarting the app).
4. Buy a $10 pack on /settings/credits with card `4242 4242 4242 4242`, and check the grant appears. Then repeat with live-mode values.

## The credit system

### Ledger, not a balance

Replace the mutable `budgetUsd` with grants and spend:

- **Grant**: `{ id, did, usd, source: 'invite' | 'admin' | 'stripe' | 'atm', ref, at }`. `ref` is the Stripe session or ATM payment URI, and `id` is derived from it, so a redelivered webhook is a no-op.
- **Spend**: unchanged per call, but aggregated: a running total in memory, flushed every few seconds and on shutdown, plus one daily spend row per owner.
- **Balance** = sum(grants) − spend. "Unlimited" becomes a flag, not a missing number.

Where it lives follows the scaling plan (PDS is the source of truth, a SQLite or Turso index is derived):

- Grants are records in the **service's own repo** (`ai.languid.billing.grant`), not the owner's, since an owner must not be able to write their own credit. One record per payment is a handful of writes a day.
- Daily spend is one record per owner per day (`ai.languid.billing.usage`), so the index can always be rebuilt from records.
- The index holds the balance for the hot path, kept in memory in the one process.

### Bounding overrun

At call start, reserve the most the call can cost (`max_tokens × output price + input × input price`), refuse if the reservation doesn't fit, and settle to the real cost at the end. Overrun goes to zero and the parallel-stream case is handled.

### Sandboxes

A sandbox subscription is an entitlement with an end date. While it's live, the owner's always-on sandbox runs (Modal, scaled to zero when idle, per the scaling plan); when it lapses, the sandbox stops and its disk is kept 14 days. Price it flat per month with a fair-use compute cap, metered the same way so the cap can be enforced and shown.

## Capacity

Target 20 concurrent people tomorrow, designed for 100.

- **The host** is one process; load tests reached about 5,300 requests per second in bursts. Chat traffic from 100 people is far below that. The limit is the model provider.
- **Model concurrency.** 8 streams per owner. 20 people at a few streams each is 40 to 60 concurrent OpenRouter calls on one key, well within OpenRouter's limits for a funded account.
- **Money at risk.** 20 people × $5 = $100 of worst-case spend on Cameron's OpenRouter balance; on DeepSeek V4 Flash a demo's real use will be a few dollars.
- **Sign-up from one Wi-Fi.** Fixed today: sign-up and computer join were 10 at once then 2 a minute per address, which would have turned away the eleventh person in the room. Now 40 at once, 20 a minute.
- **For 100:** take `state.json` off the metered path (the in-memory balance above) before anything else.

## Plan

### Before tomorrow

- [x] One invite link for the room (`--uses`, /admin "People it signs up"). Deployed.
- [x] Per-address sign-up limits sized for one Wi-Fi. Deployed.
- [ ] Cameron: on /admin, make one invite with budget $5, 25 people, good for 1 day; show it as a QR code.
- [ ] Cameron: check the OpenRouter balance covers $100.
- [ ] Optional, no code: a Stripe Payment Link for "$10 of Languid credit". Whoever pays, Cameron clicks Add on /admin.

### After

1. **Ledger.** Started: Stripe payments, refunds, /admin's Add and invites are recorded as grants, alongside the budget they add to. Left: make the balance the sum of grants rather than `budgetUsd`, move grants to records in the service's repo, and write daily spend records.
2. **In-memory balance and reservations**, which removes the disk read from every model call.
3. **Stripe Checkout for credit packs.** Built; on once Cameron sets the two secrets (see Turning it on).
4. **Sandbox subscriptions** on Stripe, with Modal sandboxes.
5. **atmosphere.money** as a second rail when it opens up: the same grant, `source: 'atm'`, public records off.
6. **Turso index** when the scaling plan starts.
