# HTTP API

Send events to Languid Analytics from any language, and read your projects' counts and funnels. Sending events follows [PostHog's capture API](https://posthog.com/docs/api/capture): the same addresses, the same JSON and the same error shape.

All URLs below are on `@SERVICE@`.

## Send one event

`POST /i/v0/e/` with a JSON body:

```sh
curl -X POST @SERVICE@/i/v0/e/ \
  -H 'Content-Type: application/json' \
  -d '{"api_key":"lpk_...","event":"signed_up","distinct_id":"user-42","properties":{"plan":"pro"}}'
```

| Field | What it holds |
|---|---|
| `api_key` | Your project key, from [Settings → Languid Analytics](/analytics). |
| `event` | An event you've [defined](analytics-events.md) in the project. |
| `distinct_id` | Who did it: your own ID for the person, 1 to 200 characters. Languid saves only a code made from it. You can put it in `properties` instead. Events about nobody don't need one. |
| `properties` | The event's properties, each one you defined. Add `"$consent": true` when the person agreed to usage events. |
| `timestamp` | When it happened, as an ISO 8601 date within the last 31 days. Now, if you leave it out. |

A saved event answers `200` with `{"status":"Ok","accepted":1}`.

Two kinds of event also answer `200` but aren't saved: a usage event sent without `$consent`, and a second `once` event for the same person. The answer lists them under `skipped`, by their place in the request:

```json
{ "status": "Ok", "accepted": 1, "skipped": [{ "index": 0, "reason": "no_consent" }] }
```

`reason` is `no_consent` or `once`. Your project's page shows what happened to each event under **Latest events**.

Languid also takes the same body at `/e/`, `/capture/` and `/xrpc/ai.languid.analytics.capture`.

## Send many events at once

`POST /batch/` takes up to 1,000 events and 1 MB:

```json
{
  "api_key": "lpk_...",
  "batch": [
    { "event": "$pageview", "distinct_id": "user-42", "properties": { "$pathname": "/pricing", "$consent": true } },
    { "event": "signed_up", "distinct_id": "user-42", "properties": { "plan": "pro" }, "timestamp": "2026-11-27T10:00:00Z" }
  ]
}
```

Languid checks each event on its own and saves the ones that pass. When some aren't saved, the response is `400` with `accepted` and a `rejected` list:

```json
{ "type": "validation_error", "code": "some_events_rejected", "accepted": 1,
  "rejected": [{ "index": 1, "error": { "type": "validation_error", "code": "invalid_property", "detail": "signed_up.plan must be one of free, pro" } }] }
```

## Which properties Languid keeps

- Properties you defined are kept, after their values are checked.
- Properties starting with `$`, such as `$browser`, are kept without the `$` when the event has a property of that name. Otherwise they're dropped.
- `$current_url` fills in `pathname` for `$pageview` when you don't send `$pathname`.
- Page properties (type `route`) are saved as patterns: `/u/Robin/settings?tab=2` becomes `/u/:id/settings`.
- `$set`, `$set_once`, `$unset` and `$groups` are ignored, because Languid keeps no person profiles.
- Events whose names start with `$` that Languid doesn't have, such as PostHog's `$autocapture`, answer `200` with `ignored` and aren't saved.

## Errors

Errors use PostHog's shape: `{"type": ..., "code": ..., "detail": ..., "attr": ...}`. `detail` says what to fix.

| Status | `code` | What happened |
|---|---|---|
| 400 | `unknown_event` | The project has no event of that name. [Define it](analytics-events.md) first. |
| 400 | `invalid_property` | A property isn't defined for the event, or its value doesn't fit. |
| 400 | `missing_distinct_id` | The event is about a person, and has no `distinct_id`. |
| 400 | `invalid_payload` | The body isn't a JSON object, `event` is missing, or `timestamp` isn't a date in the last 31 days. |
| 401 | `invalid_api_key` | `api_key` is missing, or no project has it. |
| 413 | `invalid_payload` | The body is over 1 MB. |
| 429 | | Too many requests. Wait the seconds in the `Retry-After` header. |

Each IP address can send 240 requests a minute. Each project takes 6,000 requests a minute from all senders together. Browsers can call these URLs from any site.

## Sign in to read your projects

Reading counts and funnels, and defining events, needs a Languid API key in an `Authorization: Bearer` header. Make one on [Settings → API keys](/settings/api-keys) ([Get an API key](developer-api.md#get-an-api-key)). In a browser signed in to Languid, these URLs work without the header.

```sh
export LANGUID_API_KEY='paste-your-key-here'
curl -H "Authorization: Bearer $LANGUID_API_KEY" @SERVICE@/api/analytics/projects
```

> Keep your sign-in key private. Anyone who has it can do anything you can. The project key is the only key that goes in a web page.

## List your projects

`GET /api/analytics/projects` answers `{"results": [{"id", "name", "api_key", "created_at"}]}`. `POST` to the same URL with `{"name": "My app"}` makes a project.

`GET /api/analytics/projects/<id>` adds `event_types`, every event the project saves.

## Read counts per day

`GET /api/analytics/projects/<id>/trends?event=signed_up&days=30&breakdown=plan`

| Parameter | What it does | Default |
|---|---|---|
| `event` | The event to count | The project's first event |
| `days` | Days back, up to today (UTC), at most 400 | `30` |
| `breakdown` | A property to split counts by | none |

```json
{ "event": "signed_up", "days": 30, "breakdown": "plan",
  "results": [{ "day": "2026-11-27", "count": 12, "people": 11, "breakdown": { "pro": 4, "free": 8 } }],
  "totals": { "signed_up": 12, "$pageview": 340 } }
```

`people` counts different people that day. Counts include events from up to 30 seconds before you ask.

## Read a funnel

`GET /api/analytics/projects/<id>/funnel?steps=$pageview,signed_up,plan_upgraded&days=30`

A person counts at a step after doing every step before it, in order, within `days` (at most 90).

```json
{ "days": 30, "results": [
  { "event": "$pageview", "order": 0, "count": 340 },
  { "event": "signed_up", "order": 1, "count": 12, "conversion_from_previous": 0.035 },
  { "event": "plan_upgraded", "order": 2, "count": 3, "conversion_from_previous": 0.25 } ] }
```

## Define events over HTTP

`POST /api/analytics/projects/<id>/event-types` defines an event, or changes one with the same name:

```json
{ "name": "signed_up", "description": "Made an account.", "class": "essential", "subject": "pseudonym",
  "properties": { "plan": { "type": "enum", "values": ["free", "pro"] }, "seats": "int" },
  "retention_days": 90, "once": true }
```

`DELETE /api/analytics/projects/<id>/event-types/<name>` stops saving an event. Its saved events and counts stay. [Define events](analytics-events.md) explains each field.
