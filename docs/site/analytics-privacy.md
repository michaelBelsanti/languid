# Privacy and consent

Languid analytics saves only what you define, keeps people as codes, and saves usage events only for people who agreed. This page explains how to ask for consent, what's saved about each person, and how to tell your users.

## Ask people for consent

Each event you [define](analytics-events.md) is one of two kinds:

- **Usage events**, such as `$pageview`: how people use your app. Languid saves them only for people who agreed.
- **Essential events**: what your app needs to run, such as a sign-up or a failed payment. Languid always saves them.

In the browser, call `languid.opt_in_capturing()` when someone accepts your consent banner, and `languid.opt_out_capturing()` when they decline. Until they choose, usage events aren't saved, and nothing is kept in their browser. See [JavaScript (web)](analytics-js.md#how-consent-changes-whats-sent).

From a server or the HTTP API, add `"$consent": true` to an event's properties when the person agreed (`consent: true` in the [Node.js client](analytics-node.md)). Usage events without it answer `200` and aren't saved.

Whether to ask, and which events count as essential, depends on the laws that apply to your app. Languid gives you the switch; the decision is yours.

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

Each event type keeps its events for the days you set, 400 at most. After that, Languid deletes them once a day. Daily totals per event (counts, different people per day, and counts per property value) stay after the events go, and hold no codes once the day is two days old.

## Where events are kept and who can read them

Each project's events live in its own private space, owned by your Languid account. You and the people who run your Languid server can read it; nobody else can. Deleting the project in [Settings → Languid Analytics](/analytics) deletes the space and everything in it. See [Where your data lives](analytics.md#where-your-data-lives).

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

Run it on your server or at build time: it needs your sign-in key, which never goes in a web page. Each event's description is the sentence you wrote when you defined it, so write it for your users.
