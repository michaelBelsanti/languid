# Coming from PostHog

Languid's analytics API follows PostHog's, so most of your code stays the same. This page lists what to change to move a site or server from PostHog to Languid.

## Swap the snippet

Put the snippet from your project's page in [Settings → Languid Analytics](/analytics) where PostHog's was. Your calls stay the same:

| PostHog | Languid |
|---|---|
| `posthog.init('phc_...', { api_host })` | `languid.init('lpk_...', { api_host: '@SERVICE@' })` |
| `posthog.capture(event, properties)` | `languid.capture(event, properties)` |
| `posthog.identify(id)` | `languid.identify(id)` |
| `posthog.reset()` | `languid.reset()` |
| `posthog.get_distinct_id()` | `languid.get_distinct_id()` |
| `posthog.opt_in_capturing()`, `opt_out_capturing()` | The same names |
| `capture_pageview` | The same option |
| `new PostHog(key, { host })` in posthog-node | `new Languid(key, { host })` from the [Node.js client](analytics-node.md) |
| `client.capture({ distinctId, event, properties })` | The same call |
| `POST /i/v0/e/` and `/batch/` with `api_key` | The same, on `@SERVICE@` ([HTTP API](analytics-api.md)) |

Event and property names carry over: `$pageview`, `$pathname`, `$device_type`, `$browser` and `$os` mean what they mean in PostHog. Errors have PostHog's `type`, `code` and `detail` fields.

## Change these

1. **Define your events.** List each event you send, with its properties and their types, on your project's page. Until you do, Languid doesn't save those events. **Sent but not defined** lists what your site sends. See [Define events](analytics-events.md).
2. **Make free-text properties closed.** Properties hold a word from a list, a number, true or false, a page pattern, a duration or a version. Replace a property like `button_text` with an `enum` of the buttons you have.
3. **Ask for consent.** Languid saves page views and other usage events only after `opt_in_capturing()`. PostHog behaves this way with `opt_out_capturing_by_default: true`. Set `opt_in_by_default: true` if your app doesn't need to ask. See [Privacy and consent](analytics-privacy.md).
4. **Drop person properties.** `$set`, `$set_once` and the second and third arguments of `identify` are ignored.
5. **Use Languid's script.** posthog-js itself can't send to Languid: its requests use formats Languid doesn't read.

## Languid works differently here

- `identify` switches the ID that later events use. Earlier anonymous events stay under the anonymous ID. Languid doesn't merge people.
- Languid saves a code made from each `distinct_id`, never the ID itself.
- `$pageview` saves the page as a pattern (`/u/:id/settings`), never the full address.
- Read counts and funnels with the [read API](analytics-api.md#read-counts-per-day). There's no SQL.

## Not available

Autocapture, session replay, heatmaps, feature flags, experiments, surveys, groups, `alias`, super properties (`register`), person profiles and cohorts. PostHog's own events, such as `$autocapture` and `$pageleave`, answer `200` and aren't saved.
