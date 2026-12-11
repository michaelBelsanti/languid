# Node.js

Send events to Languid Analytics from your server with a one-file client for Node.js 18 or later. The client batches events and sends them to your project's `/batch/` address.

The client isn't on npm yet. Download the file and keep it with your code.

## Send your first event from a server

You need a project key from [Settings → Languid Analytics](/analytics) and an event [defined](analytics-events.md) in that project, such as `signed_up` with a `plan` property.

1. Download the client:

   ```sh
   curl -o languid-analytics.mjs @SERVICE@/static/analytics-node.mjs
   ```

2. Import it and send an event:

   ```js
   import { Languid } from './languid-analytics.mjs'

   const languid = new Languid('lpk_...', { host: '@SERVICE@' })

   languid.capture({ distinctId: user.id, event: 'signed_up', properties: { plan: 'pro' } })

   await languid.shutdown()
   ```

The event shows under **Latest events** on your project's page.

## Constructor options

`new Languid(projectKey, options)`:

| Option | What it does | Default |
|---|---|---|
| `host` | The Languid server | `https://languid.ai` |
| `flushAt` | Send once this many events wait | `20` |
| `flushInterval` | Send waiting events after this many milliseconds | `10000` |
| `maxQueueSize` | Events kept while sending fails; the oldest go first | `10000` |
| `onError` | A function called with an `Error` for each event not saved, or a failed send | Logs a warning |

## Methods

| Method | What it does |
|---|---|
| `capture({ distinctId, event, properties, timestamp, consent })` | Queue an event. `timestamp` is a `Date` or an ISO string within the last 31 days. Set `consent: true` when the person agreed to usage events. Without it, Languid doesn't save usage events. |
| `flush()` | Send everything waiting. Returns a promise that never rejects. |
| `shutdown()` | Send everything waiting. Call it before your process exits, or the last events are lost. |

## Send events from serverless functions

A serverless function can stop right after returning its response, before a batch goes out. Call `await languid.flush()` before you return, or create the client with `flushAt: 1`.
