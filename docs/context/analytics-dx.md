# Languid Analytics (product analytics for owners' apps): the PostHog comparison

Cameron, 2026-11-27: "a new tab on the docs for using Languid for product analytics… figure out PostHog's API and developer experience, we want to basically copy from them." Audience: developers. The vision: Languid is agents that understand product analytics.

Code: `src/analytics-projects.ts` (projects, capture checks, reads), `src/routes/product-analytics.ts` (capture, read API, static files, pages), `src/product-analytics-pages.ts`, `src/analytics-sdk/` (browser script, Node client), the `product_analytics` agent tool. Built on `src/analytics/` (the registry, batching client and rollups Languid uses for itself). Public docs: the **Product analytics** and **Analytics reference** sections of the docs (`docs/site/analytics*.md`).

## What we mirror as-is

PostHog docs read 2026-11-27 (product analytics install, posthog-js, posthog-node, capture API, API keys, identify, privacy).

- **Capture API:** `POST /i/v0/e/` and `POST /batch/` (also `/e/`, `/capture/`), body `{api_key, event, distinct_id, properties, timestamp}` and `{api_key, batch: [...]}`, `distinct_id` also read from `properties`. Success `{"status":"Ok"}`. Errors in PostHog's shape `{type, code, detail, attr}` (`validation_error`, `authentication_error`, `invalid_api_key`, `invalid_payload`). CORS open, text/plain bodies accepted (sendBeacon).
- **Keys:** a public write-only project key (`lpk_…`, like PostHog's `phc_`) that goes in pages; reads use the owner's personal credential (the Languid sign-in key, PostHog's `phx_` personal key) or the browser session.
- **Browser API names:** `init(key, {api_host, capture_pageview, persistence, loaded, debug})`, `capture(event, props, {send_instantly})`, `identify(id)`, `reset()`, `get_distinct_id()`, `opt_in_capturing()`, `opt_out_capturing()`, `has_opted_in_capturing()`, `has_opted_out_capturing()`. A stub snippet that queues calls until the script loads. `$pageview` on load and on history changes (PostHog's `capture_pageview: 'history_change'`), batching, `sendBeacon` on `pagehide`/hidden.
- **Node API:** `new Languid(key, {host, flushAt: 20, flushInterval, maxQueueSize})`, `capture({distinctId, event, properties, timestamp})`, `flush()`, `shutdown()`.
- **Names:** `$pageview`, `$pathname`, `$current_url`, `$device_type`, `$browser`, `$os`, `$lib`, `$lib_version`. `$x` props map to the type's `x` prop.
- **Docs IA:** overview, quick start, per-library reference (JS, Node), HTTP API, privacy, and a migration page.

## What differs, and why

- **Where events live:** each project is its own private space owned by the owner (`at://<owner>/space/ai.languid.space.analytics/<id>`); the ops account is a write member and writes events, the registry and rollups into its repo there. Never the Languid ops space. Pointers (owner, name, key, space) are in the ops space (`ai.languid.analytics.project`), so the list rebuilds from the PDS. The owner and the operator can read a project; nobody else.
- **Registry first, closed types:** events and props must be defined (enum, int, bool, route, duration, version). No free text. Unknown events get `400 unknown_event`; unknown props `400 invalid_property`. PostHog accepts anything.
- **Event definition:** decided 2026-11-27 (this task): define from the project page or `POST /api/analytics/projects/<id>/event-types`. No auto-registration: refused events show in an in-memory **Sent but not defined** list (names and prop names only, never values) with a prefilled Define form. Safer than first-seen auto-registration, which would accept whatever an attacker or a buggy page sends.
- **Consent:** usage events need `properties.$consent === true`; essential events always save. The script sends `$consent` only after `opt_in_capturing()` (or `opt_in_by_default`). Until then it keeps nothing in the browser (anonymous ID in memory). PostHog's nearest is `opt_out_capturing_by_default: true`.
- **Pseudonymous subjects:** `distinct_id` becomes HMAC-SHA256 with a per-project key (service secret + project id); the ID is never saved. `identify` switches the ID going forward, with no person merge, no `$identify` event, no `$anon_distinct_id`.
- **Route props** are reduced to templates server-side (`routeOf`: words kept, other segments `:id`, no query/fragment).
- **Ignored, accepted with 200:** PostHog's own `$` events (`$autocapture`, `$pageleave`, `$identify`, …) and person props (`$set`, `$set_once`, `$unset`, `$groups`).
- **Timestamps** within the last 31 days.
- **Not built:** autocapture, session replay, heatmaps, feature flags, experiments, surveys, groups, `alias`, `register` (super props would fail strict registries), person profiles, HogQL. posthog-js can't point at Languid (compressed bodies, `/flags`).
- **Read API:** REST under `/api/analytics/projects/<id>/{trends,funnel,event-types}`. Trends from daily rollups (refreshed at read time, at most every 30 s per project); funnels from raw events in the window (90 days max), any events in order.
- **Node client** is one file served at `/static/analytics-node.mjs`; publishing to npm is **not approved**.

## Example apps

`examples/analytics/` (2026-12-09, for recruiting Atmosphere testers): `setup.mjs` makes "Pebble demo" and defines its events over the API; `web/` a landing page with consent banner and a panel showing what was saved; `feed/` a Bluesky feed generator sending `feed_served` (subject none) with the Node client; `dashboard/` a local server reading trends and a funnel. Docs page: /docs/analytics/examples (`docs/site/analytics-examples.md`). Zero dependencies; tested against the real routes with in-memory spaces, not yet against prod.

Capture answers now list `skipped: [{index, reason: no_consent|once}]` for events taken but not saved, so callers can tell (the demo's panel needs it).

Gaps found building them (not fixed, **not decided**):

- `identify` doesn't link the anonymous ID, so a sign-up funnel breaks at sign-in unless the conversion event is sent before `identify` (the demo does that).
- Reads need the full-power sign-in key, and the read API has no CORS: no read-only or per-project key, so any dashboard needs a server.
- The browser script reports refusals only as console warnings: no `on_error`/result callback.
- No find-or-create for projects by name; trends take one event per call; there's no API for the Sent but not defined list.

## Open questions

- **Not decided:** an analytics account separate from the ops account; per-project rate limits beyond the shared buckets; an npm package; a hosted "what we collect" page per project.
- Funnels and the Sent but not defined list read raw batches and in-memory state; fine at current volume, revisit when a project sends more than a few thousand events a day.
