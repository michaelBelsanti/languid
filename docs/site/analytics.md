# Languid Analytics

Languid Analytics counts what people do in your own app or site: page views, sign-ups, upgrades, and any event you define. Each project lives in a private space owned by your Languid account, and your agents can read its counts and funnels.

With Languid Analytics, you can:

- **[Send events from your site](analytics-js.md)** with a browser script that counts page views and gives you `languid.capture()` for custom events.
- **[Send events from your server](analytics-node.md)** with a one-file Node.js client, or from any language through the [HTTP API](analytics-api.md).
- **[Read live events, counts and funnels](analytics-project.md)** on your project's page in [Settings → Languid Analytics](/analytics), or over the HTTP API.
- **[Ask your agent about your numbers](analytics-project.md#ask-your-agent-about-your-analytics)** in any thread or on a schedule with a [Routine](routines.md).
- **[Copy a working setup](analytics-examples.md)** from three small example apps: a web page with a consent banner, a Bluesky feed generator, and a local dashboard.

## Get started

1. Follow the [Quick start](analytics-quickstart.md) to make a project, add the snippet, and see your first event in five minutes.
2. [Define the events](analytics-events.md) your app sends and the properties each event carries.
3. Connect your consent banner using [Privacy and consent](analytics-privacy.md).
4. Inspect live events, daily counts and funnels on [your project page](analytics-project.md).

Moving from PostHog? Languid uses the same capture calls and URL paths; [Coming from PostHog](analytics-posthog.md) lists what to change.

## How every project protects user privacy

- **[Define each event first.](analytics-events.md)** Languid saves only the events and properties you define for a project. Anything else returns an error naming what to define.
- **Properties hold closed values only.** Each property is a word from a list you set, a whole number, true or false, a page pattern such as `/blog/:id`, a duration, or a version. Because there is no free-text type, names, emails and messages stay out of your analytics.
- **[Usage events require consent.](analytics-privacy.md)** Languid saves page views and other usage events only for people who agreed. Languid always saves essential events, which your app needs to run.
- **People stay pseudonymous.** When you pass a `distinct_id` (your own ID for a person), Languid turns it into a code with a secret key for that project and saves only the code.
- **Counts and funnels only.** Languid collects event counts and conversion funnels, with no session replay, heatmaps, feature flags or person profiles.

## Where your data lives

Each project has its own private space, owned by your Languid account. Languid writes your project's events and daily counts into that space. You and the people who run your Languid server can read it; nobody else can. Deleting the project deletes the space and all of its data.

For developers: the space is an atproto permissioned space at `at://<your DID>/space/ai.languid.space.analytics/<project id>`, and Languid stores event types, events and daily counts under the `ai.languid.analytics.*` collections. See [How it works](how-it-works.md) for spaces in general.
