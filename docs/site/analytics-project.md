# Your project page

Each analytics project has a page in [Settings → Languid Analytics](/analytics) where you copy your snippet, inspect incoming events, read daily counts and funnels, and manage the events the project saves.

## Create and open a project

1. Open [Settings → Languid Analytics](/analytics).
2. Under **New project**, enter a name (up to 60 characters) and choose **Make project**.

Languid creates a private space for the project, generates a public project key starting with `lpk_`, and opens the project's page. You can keep up to 20 projects per account.

Your project's 10-character ID sits at the end of its page address (`/analytics/<id>`). You pass that ID to the [HTTP API](analytics-api.md#read-counts-per-day) when reading counts or defining events from code.

## Copy your snippet and project key

The top of the project page shows your `lpk_` project key. This key can only send events to this project, so it is safe to put in web pages.

Under **Add to your site**, you get two ready-to-copy blocks:

- **[The browser snippet](analytics-js.md)** with your project key filled in, ready to paste before `</head>` on every page.
- **A `curl` test command** that sends one `$pageview` event with `"$consent": true`, so you can verify the project from a terminal.

## Check incoming events in Latest events

**Latest events** shows the 20 most recent events Languid received for this project, newest first, with the UTC time, event name, outcome, and any saved properties. Choose **Reload** to check for new events.

| Status | What happened |
|---|---|
| **Saved** | Languid checked the event and saved it to your project's space. |
| **Not saved: no consent** | The event is a usage event and arrived without `"$consent": true` (or before `languid.opt_in_capturing()`). |
| **Not saved: already counted once for this person** | The event has **Once per person** turned on, and this person already triggered it earlier. |
| **Not saved: a PostHog event Languid doesn't keep** | A PostHog `$` event, such as `$autocapture` or `$pageleave`. Languid answered `200` and discarded it. |
| **Not saved: \<reason\>** | Languid dropped the event and returned `400`. The message names what to fix, such as an undefined event, an unknown property, a value that doesn't match the property's type, or a missing `distinct_id`. |

Languid keeps **Latest events** in server memory (up to 50 events, showing the newest 20) and never displays property values from failed events. The list clears when the Languid server restarts; your saved events and daily counts stay in your project's space.

## Define events from Sent but not defined

When your app sends a valid event name that your project hasn't defined yet, Languid lists it under **Sent but not defined** with the number of dropped events and the property names they carried. Languid never displays property values here.

1. Select an event row under **Sent but not defined**.
2. Review the pre-filled **Name** and **Properties** in **Define an event**, add **What it means**, and adjust each property type.
3. Choose **Save event**.

Languid saves matching events from then on, and doesn't save events sent before you defined the event. Like **Latest events**, this list lives in server memory (up to 50 event names) and clears on server restart. See [Define events](analytics-events.md) for every field and property type.

## Read daily counts and property splits

**Counts per day** shows daily totals for one event, newest UTC day first:

1. Pick an **Event**.
2. Optionally pick a property in **Split by**. You can split by `enum`, `bool`, `route` and `version` properties. **Split by** leaves out numeric properties (`int` and `duration`).
3. Pick **Days** (`7`, `30` or `90`) and choose **Show**.

Each row shows **Day (UTC)**, total **Events** with a bar scaled to the highest day in the window, unique **People** (distinct codes that day), and up to five columns for the top values when **Split by** is set.

Languid updates daily counts when you load the page, at most once every 30 seconds per project. Wait up to 30 seconds and reload to see new events. To read up to 400 days or every split value, use the [HTTP API](analytics-api.md#read-counts-per-day).

## Check conversion with Funnel

**Funnel** counts how many people completed a sequence of events in order within a window:

1. Check two or more events (up to 10).
2. Pick **Days** (`7`, `30` or `90`) and choose **Show**.

A person counts at a step after completing every checked step before it, in order, within the chosen window. Each row shows the **Step**, how many **People** reached it, and **Of the step before** (the conversion rate from the previous step).

Two things to keep in mind when reading funnels:

- **Step order follows the checkbox list.** The page checks steps in the order the checkboxes appear (`$pageview` first, then your events in order). To run steps in another order, ask your agent or call the [funnel HTTP API](analytics-api.md#read-a-funnel).
- **Send sign-up events before `languid.identify()`.** Languid keeps anonymous browser IDs separate from the ID you pass to `identify()`. To follow someone from `$pageview` to `signed_up`, capture `signed_up` first and call `identify()` right after, as shown in the [example web app](analytics-examples.md#measure-a-web-page-with-consent).

## Manage events this project saves

**Events this project saves** lists `$pageview` (**Built in**) and every event you defined, along with:

- Whether the event **Needs consent** (usage) or is **Always saved** (essential).
- Its description, properties, retention days, and total count over the window selected in **Counts per day**.
- **Stop saving** on custom events. Choosing **Stop saving** stops Languid from saving new events with that name while keeping already-saved events and daily counts until their retention days pass.

Open **Define an event** under the list to add a new event or update an existing one by saving with the same name ([Define events](analytics-events.md)).

## Ask your agent about your analytics

Once you have at least one project, every agent you own can read your Languid Analytics projects automatically. You can ask your agent in any thread:

- "How many people viewed `/pricing` this week?"
- "Split `signed_up` by `plan` over the last 30 days in My app."
- "Show the funnel from `$pageview` to `cta_clicked` to `signed_up` over the last 14 days."

Your agent can list your projects and event totals, read daily counts and unique people with any property split, and run funnels in any step order up to 90 days. Pair this with a [Routine](routines.md) to get a weekly summary through [Notifications](notifications.md).

Your agent's access is read-only. Your agent can read counts, funnels and event definitions, and can never create, edit or delete projects or events. Because projects save only pseudonymous codes and closed property values, your agent sees no personal user details.

## Delete a project

> Deleting a project permanently removes its private space, all saved events and daily counts, and stops its `lpk_` project key from working immediately.

1. Scroll to the bottom of the project page and open **Delete this project**.
2. Choose **Delete \<project name\>**.
