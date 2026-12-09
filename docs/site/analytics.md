# Languid Analytics

Languid counts what people do in your own app or site: page views, sign-ups, upgrades, or any event you define. The API follows PostHog's, so `capture`, `identify`, `/i/v0/e/` and `/batch/` work the way you expect. Your agents can read the numbers and answer questions about them.

New here? The [Quick start](analytics-quickstart.md) gets your first event saved in five minutes, and the [example apps](analytics-examples.md) show a web page, a Bluesky feed generator and a dashboard working together.

## What you get

- **A browser script** you paste into your pages. It sends page views on its own and gives you `languid.capture()` for everything else. See [JavaScript (web)](analytics-js.md).
- **A Node.js client** in one file, for events from your server. See [Node.js](analytics-node.md).
- **An HTTP API** for sending events from any language, and for reading counts and funnels. See [HTTP API](analytics-api.md).
- **A page for each project** in [Settings → Languid Analytics](/analytics): your project key and snippet, the latest events with what happened to each, counts per day, funnels, and the events the project saves.
- **Answers from your agent.** While you have a project, your agents can read its counts and funnels. Ask "how many people signed up this week?" in any thread.

## Rules every project follows

- **You define each event first.** A project saves only the events and properties you've defined. Anything else gets an error that says what to define. See [Define events](analytics-events.md).
- **Properties hold closed values only:** a word from a list you set, a whole number, true or false, a page pattern such as `/blog/:id`, a duration or a version. There's no free-text type, so a name, an email or a message can't end up in your analytics.
- **Usage events need consent.** Page views and other usage events are saved only for people who agreed. Essential events, which your app needs to run, are always saved. See [Privacy and consent](analytics-privacy.md).
- **People are codes.** Languid turns each distinct ID into a code with a secret key, and saves only the code.
- **Counts and funnels only.** There's no session replay, heatmaps, feature flags or person profiles.

## Where your data lives

Each project has its own private space, owned by your Languid account. Languid's service writes your project's events into it, and keeps daily counts beside them. You and the people who run your Languid server can read it; nobody else can. Deleting the project deletes the space.

For developers: the space is an atproto permissioned space at `at://<your DID>/space/ai.languid.space.analytics/<project id>`, and the event types, events and daily counts are records in Languid's `ai.languid.analytics.*` collections. See [How it works](how-it-works.md) for spaces in general.

## Coming from PostHog?

Most of your code stays the same. [Coming from PostHog](analytics-posthog.md) lists what to change.
