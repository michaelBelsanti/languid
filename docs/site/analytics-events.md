# Define events

A project saves only the events you define, with only the properties you list for each. For example, `signed_up` with the property `plan: enum free, pro`. Define events on your project's page in [Settings → Languid Analytics](/analytics), under **Define an event**, or with the [HTTP API](analytics-api.md#define-events-over-http).

## Define an event

1. Open your project's page and choose **Define an event**.
2. Fill in the form:

   | Field | What to enter |
   |---|---|
   | **Name** | Lowercase words joined by `_` or `.`, such as `signed_up` or `plan.upgraded`, at most 64 characters. |
   | **What it means** | One sentence, such as `Made an account.` You can show it to your users. |
   | **When to save it** | **Only for people who agreed (usage)**, or **Always (essential)** for events your app needs to run. See [Privacy and consent](analytics-privacy.md). |
   | **Who it's about** | **A code for each person**, made from the `distinct_id`; or **Nobody**, for a count only. |
   | **Properties** | One per line, such as `plan: enum free, pro`. At most 8. |
   | **Days to keep each event** | 1 to 400. Daily counts stay after events are deleted. |
   | **Once per person** | Save only the first time each person does it, such as a first purchase. |

3. Choose **Save event**.

The project saves the event from then on. Languid doesn't keep events sent before you defined it.

## Property types

There's no free-text type, so nothing a person types can be saved.

| Type | Holds | Example line |
|---|---|---|
| `enum` | One word from your list, lowercase, up to 50 words | `plan: enum free, pro, team` |
| `int` | A whole number | `seats: int` |
| `bool` | `true` or `false` | `trial: bool` |
| `route` | A page as a pattern, such as `/blog/:id` | `page: route` |
| `duration` | Milliseconds, 0 or more | `load_time: duration` |
| `version` | A release or commit, such as `2.4.1` | `app_version: version` |

Property names are short lowercase words, with `_` or capitals between words: `plan`, `signup_method`, `appVersion`.

For `route` properties, Languid keeps short lowercase words from the path and turns everything else into `:id`. Names and IDs in addresses aren't saved.

## Built-in events

Every project has `$pageview`, which the [browser script](analytics-js.md) sends. It's a usage event about a person, kept 90 days. Its properties are `pathname` (a route) and the enums `device_type`, `browser` and `os`. You can't change or remove it.

## Find events your site sends that you haven't defined

When your site sends an event the project doesn't have, Languid doesn't save it, and the response says so. Your project's page lists these under **Sent but not defined**, with how many were sent and the property names they had. Choose one to open **Define an event** with its name and properties filled in.

## Change or stop an event

- To change an event, define it again with the same name. Languid checks new events against the new definition.
- To stop saving an event, choose **Stop saving** next to it under **Events this project saves**. Its saved events and daily counts stay until they're past their days to keep.
