# Privacy and consent

Languid Analytics saves only the events you define. It keeps people as codes, and saves usage events only for people who agreed. This page explains how to ask for consent, what Languid saves about each person, and how to tell your users.

## Ask people for consent

Each event you [define](analytics-events.md) is one of two kinds:

- **Usage events**, such as `$pageview`: how people use your app. Languid saves them only for people who agreed.
- **Essential events**: what your app needs to run, such as a sign-up or a failed payment. Languid always saves them.

In the browser, call `languid.opt_in_capturing()` when someone accepts your consent banner. Call `languid.opt_out_capturing()` when they decline. Until they choose, Languid saves no usage events, and the script keeps nothing in their browser. See [JavaScript (web)](analytics-js.md#how-consent-changes-whats-sent).

From a server or the HTTP API, add `"$consent": true` to an event's properties when the person agreed. In the [Node.js client](analytics-node.md), pass `consent: true`. Usage events without it get a `200` answer, and Languid doesn't save them.

The laws that apply to your app decide whether to ask, and which events count as essential. You make that decision, and Languid follows the switch.

## What Languid saves about each person

| Saved | Never saved |
|---|---|
| A code made from their `distinct_id` with a secret key that only Languid holds | The `distinct_id` itself |
| The event's name and time | IP addresses and user agent strings |
| The properties you defined, as checked values | Full addresses, query strings and fragments |
| | `$set`, `$set_once` and other person properties |
| | Any property you didn't define |

Each project has its own key for codes, so the same person has different codes in different projects. Deleting the project makes the codes meaningless.

## How long events are kept

Each event type keeps its events for the days you set, 400 at most. After that, Languid deletes them in a daily sweep.

Daily totals per event stay after the events go: counts, different people per day, and counts per property value. Once a day is two days old, its totals hold no codes.

## Where events are kept and who can read them

Each project's events live in its own private space, owned by your Languid account. Only you and the people who run your Languid server can read it. Deleting the project in [Settings → Languid Analytics](/analytics) deletes the space and everything in it. See [Where your data lives](analytics.md#where-your-data-lives).

## Tell your users what you collect

Languid lists every event it saves about its own users at [What we collect](/what-we-collect). You can publish the same kind of page for your app from your project's event list:

```js
const res = await fetch('@SERVICE@/api/analytics/projects/<project id>/event-types', {
  headers: { Authorization: `Bearer ${process.env.LANGUID_API_KEY}` },
})
const { results } = await res.json()
const rows = results.map((t) =>
  `<tr><td>${t.name}</td><td>${t.description}</td><td>${t.class === 'usage' ? 'Only if you agree' : 'Always'}</td><td>${t.retentionDays} days</td></tr>`)
```

Run it on your server or at build time. It needs your sign-in key, which must never go in a web page. Each event's description is the sentence you wrote when you defined it, so write it for your users.
