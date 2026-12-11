# JavaScript (web)

The browser script sends events from your web pages to a Languid Analytics project. Add it with the snippet from your project's page in [Settings → Languid Analytics](/analytics). The [Quick start](analytics-quickstart.md) walks through it.

## Add the script

Paste this before `</head>` on every page, with your project key in place of `lpk_...`:

```html
<script>
!function(w,d){if(w.languid)return;var q=[],l=w.languid={_q:q};['init','capture','identify','reset','opt_in_capturing','opt_out_capturing'].forEach(function(m){l[m]=function(){q.push([m].concat([].slice.call(arguments)))}});var s=d.createElement('script');s.async=1;s.src='@SERVICE@/static/analytics.js';d.head.appendChild(s)}(window,document);
languid.init('lpk_...', { api_host: '@SERVICE@' })
</script>
```

The snippet loads `@SERVICE@/static/analytics.js` without blocking your page. Calls you make before it loads wait in a list and run once it has. The project key is safe to put in a page, because it can only send events to its project.

If your site sends a Content Security Policy, allow `@SERVICE@` in `script-src` and `connect-src`.

## Choose init options

`languid.init(key, options)` takes these options:

| Option | What it does | Default |
|---|---|---|
| `api_host` | The Languid server to send events to | Where the script loaded from |
| `capture_pageview` | Send `$pageview` when a page opens, and when a single-page app changes the address | `true` |
| `opt_in_by_default` | Treat everyone as agreed to usage events until they opt out | `false` |
| `persistence` | `localStorage` keeps a person's ID and choice across visits once they opt in; `memory` keeps nothing | `localStorage` |
| `debug` | Log more to the browser console | `false` |
| `loaded` | A function that runs once the script is ready, with `languid` as its argument | none |

## Methods

| Method | What it does |
|---|---|
| `languid.capture(event, properties)` | Send an event you've [defined](analytics-events.md), with its properties. Add `{ send_instantly: true }` as a third argument to send it right away. |
| `languid.identify(distinctId)` | Use your own ID for this person from now on, such as your user's ID after they sign in. |
| `languid.reset()` | Start a new anonymous ID, such as when someone signs out. |
| `languid.get_distinct_id()` | The ID events are sent with now. |
| `languid.opt_in_capturing()` | The person agreed to usage events: send them from now on, and keep their ID and choice in their browser. |
| `languid.opt_out_capturing()` | The person said no: stop sending usage events, and remember that choice. |
| `languid.has_opted_in_capturing()` | Whether they agreed. |
| `languid.has_opted_out_capturing()` | Whether they said no. |
| `languid.flush()` | Send waiting events now. |

## How consent changes what's sent

| The person has | Usage events, such as `$pageview` | Essential events | Kept in their browser |
|---|---|---|---|
| Not chosen yet | Not saved | Saved | Nothing; the anonymous ID is new on each page load |
| Agreed (`opt_in_capturing`) | Saved | Saved | Their ID and choice |
| Said no (`opt_out_capturing`) | Not sent | Saved | Their choice only |

Essential events are the ones your app needs to run. You decide which events are essential when you [define them](analytics-events.md). [Privacy and consent](analytics-privacy.md) explains the rules.

## What a page view holds

Each `$pageview` saves the page as a pattern, the kind of device (`desktop`, `mobile` or `tablet`), the browser and the operating system. The pattern keeps short lowercase words from the address and turns everything else into `:id`. So `/u/Robin/settings?tab=2` is saved as `/u/:id/settings`. Query strings, fragments and full addresses aren't saved.

## How events are sent

The script sends events in batches to `@SERVICE@/batch/`, every 2 seconds or as soon as 20 are waiting. When someone leaves the page or switches tabs, the script sends what's waiting with `navigator.sendBeacon`, so the last events arrive.

## When an event isn't saved

If Languid doesn't save an event, the browser console shows a warning with the reason, such as `[languid] event not saved: signed_up has no property email`. Your project's page lists the same events under **Latest events**, and events you haven't defined under **Sent but not defined**.
