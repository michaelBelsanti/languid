# Example apps

Three small apps show Languid Analytics end to end: a web page that asks for consent, a Bluesky feed generator that sends events from a server, and a dashboard that reads counts and a funnel back. Each is a few files of plain JavaScript with no dependencies, for Node.js 18 or later.

The code is in the Languid repository, in [examples/analytics](https://tangled.org/cameron.stream/languid/tree/main/examples/analytics).

| App | What it shows |
|---|---|
| [Pebble's web page](#measure-a-web-page-with-consent) | The browser script, a consent banner, a usage event, an essential event and `identify`, with a panel that shows what Languid saved and why |
| [A Bluesky feed generator](#count-a-bluesky-feed-from-your-server) | The Node.js client in an atproto service: an event about nobody, sent for each page of a custom feed |
| [A dashboard](#read-counts-and-a-funnel-back) | The read API: daily counts, a breakdown and a sign-up funnel |

The apps share one project, for Pebble, a made-up calm Bluesky app.

## Set up the demo project

The setup script makes a project called Pebble demo and defines the events the three apps send.

1. Make a sign-in key on [Settings → API keys](/settings/api-keys). Anyone who has it can act as you, so keep it in your terminal and never put it in a page.
2. Get the code and run the script:

   ```sh
   git clone https://tangled.org/cameron.stream/languid
   cd languid/examples/analytics
   export LANGUID_API_KEY='paste-your-key-here'
   node setup.mjs
   ```

3. Copy the two `export` lines it prints, and run them:

   ```sh
   export LANGUID_PROJECT_ID=...
   export LANGUID_PROJECT_KEY=lpk_...
   ```

Running the script again finds the same project and defines the events again. It defines these, besides `$pageview`, which every project has:

| Event | When to save it | Who it's about | Properties |
|---|---|---|---|
| `cta_clicked` | With consent (usage) | A code for each person | `cta: enum hero, pricing, footer`, `plan: enum free, pro` |
| `signed_up` | Always (essential), once per person | A code for each person | `method: enum oauth, app_password`, `plan: enum free, pro` |
| `feed_served` | Always (essential) | Nobody | `feed: enum picks, quiet`, `paged: bool`, `items: int`, `latency: duration` |

## Measure a web page with consent

`web/index.html` is Pebble's landing page with the Languid snippet, a consent banner, sign-up buttons and a sign-up form. A panel beside the page lists each event the browser script sent and what Languid answered: **Saved**, or why it wasn't.

1. Serve the folder, and open the page with your project key:

   ```sh
   python3 -m http.server 8088 --directory web
   ```

   Then open `http://localhost:8088/?key=lpk_...` in a browser.

2. Choose **Go Pro** before you answer the banner. `cta_clicked` is a usage event, so the panel shows it wasn't saved: there's no consent yet.
3. Choose **Accept** on the banner. The script sends `$pageview` with `$consent: true`, and the panel shows **Saved**.
4. Choose **Get Pebble**, enter any handle and choose **Make account**. The page sends `signed_up`, then calls `languid.identify(handle)`, so later events use the handle as the ID. Languid saves a code made from it, never the handle itself.

`signed_up` goes out before `identify` on purpose. Languid doesn't link a person's anonymous ID to the ID you give `identify`, so sending it first keeps the page view, the click and the sign-up under one ID, and the [funnel](#read-counts-and-a-funnel-back) can follow them.

The code to copy into your own site is in the functions `startLanguid` and `wirePage`. [JavaScript (web)](analytics-js.md) lists every option and method.

## Count a Bluesky feed from your server

`feed/server.mjs` is a Bluesky feed generator with two feeds, `picks` and `quiet`, built from recent posts of a few accounts. Each time a Bluesky app asks for a page of a feed, the server sends `feed_served` with the feed's name, whether it was a later page, how many posts it returned and how long it took.

`feed_served` is about nobody: the server sends no ID for the person reading the feed. Counting a service needs no consent, and Languid keeps nothing about the reader.

1. Start the server. The first run downloads the [Node.js client](analytics-node.md) next to the code:

   ```sh
   node feed/server.mjs
   ```

2. In a second terminal, ask it for some pages of both feeds:

   ```sh
   node feed/simulate.mjs 25
   ```

3. Within 5 seconds the events show under **Latest events** on your project's page.

To serve the feeds to Bluesky for real, run the server on a public HTTPS address, set `FEED_HOSTNAME` to that host name and `FEED_PUBLISHER_DID` to your account's DID, and publish an `app.bsky.feed.generator` record for each feed. Bluesky's [custom feeds guide](https://docs.bsky.app/docs/starter-templates/custom-feeds) covers publishing.

## Read counts and a funnel back

`dashboard/server.mjs` reads the project with your sign-in key and shows a page of totals, daily counts for each event, `feed_served` split by feed, and the funnel `$pageview` → `cta_clicked` → `signed_up`.

```sh
node dashboard/server.mjs
```

Open `http://localhost:3001`. The page refreshes every 30 seconds.

The dashboard runs on your computer because the read API needs your sign-in key, and a key in a web page would let anyone act as you. The server calls the API and gives the page only the numbers. [HTTP API](analytics-api.md#read-counts-per-day) describes each call it makes.

## Settings the apps read

| Variable | What it holds | Used by |
|---|---|---|
| `LANGUID_API_KEY` | Your sign-in key | setup, dashboard |
| `LANGUID_PROJECT_ID` | The project's id | dashboard |
| `LANGUID_PROJECT_KEY` | The project key, `lpk_...` | feed generator |
| `LANGUID_HOST` | The Languid server, if not `https://languid.ai` | all |
| `PORT` | The port to listen on: 3000 for the feed generator, 3001 for the dashboard | feed generator, dashboard |
| `FEED_ACTORS` | Accounts whose posts fill the feeds, separated by commas | feed generator |
| `DAYS` | Days the dashboard shows, `14` unless set | dashboard |

The web page takes the project key from `?key=`, and a Languid server other than `https://languid.ai` from `&host=`.
