# Languid Analytics example apps

Three small apps for [Languid Analytics](https://languid.ai/docs/analytics), in plain JavaScript with no dependencies (Node.js 18 or later). The walkthrough is at [languid.ai/docs/analytics/examples](https://languid.ai/docs/analytics/examples).

| Folder | What it shows |
|---|---|
| `web/` | The browser script on a landing page with a consent banner, a usage event, an essential event and `identify`. A panel shows what Languid saved, and why not when it didn't. |
| `feed/` | A Bluesky feed generator that sends `feed_served` from the server with the Node.js client, about nobody. |
| `dashboard/` | Daily counts, a breakdown and a sign-up funnel from the read API. |

```sh
export LANGUID_API_KEY='paste-your-key-here'   # Settings → API keys
node setup.mjs                                  # makes "Pebble demo" and defines its events
export LANGUID_PROJECT_ID=... LANGUID_PROJECT_KEY=lpk_...   # as setup.mjs prints

python3 -m http.server 8088 --directory web     # open http://localhost:8088/?key=lpk_...
node feed/server.mjs                            # then: node feed/simulate.mjs 25
node dashboard/server.mjs                       # open http://localhost:3001
```

Set `LANGUID_HOST` to use a Languid server other than https://languid.ai.
