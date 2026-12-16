# Quick start: your first event

Make a project, add the snippet to a page, and see your first page view in Languid. It takes about five minutes.

You need:

- a [Languid account](quickstart.md)
- a web page you can edit, even a local HTML file

## Make a project and see a page view

1. Open [Languid Analytics](/analytics) at `/analytics`. Type a name for your project and choose **Make project**.
2. On the project's page, copy the snippet under **Add to your site**. It looks like this, with your project key in place of `lpk_...`:

   ```html
   <script>
   !function(w,d){if(w.languid)return;var q=[],l=w.languid={_q:q};['init','capture','identify','reset','opt_in_capturing','opt_out_capturing'].forEach(function(m){l[m]=function(){q.push([m].concat([].slice.call(arguments)))}});var s=d.createElement('script');s.async=1;s.src='@SERVICE@/static/analytics.js';d.head.appendChild(s)}(window,document);
   languid.init('lpk_...', { api_host: '@SERVICE@' })
   </script>
   ```

3. Paste it before `</head>` on every page of your site.
4. Open your page in a browser, open the developer console, and run:

   ```js
   languid.opt_in_capturing()
   ```

   This stands in for the **Accept** button on your consent banner. Page views are usage events, so Languid saves them only for people who agreed. See [Privacy and consent](analytics-privacy.md).
5. Back on your project's page in Languid, choose **Reload** next to **Latest events**. You see `$pageview` · Saved, with the page's pattern, device, browser and operating system.

Your site now sends a page view each time someone who agreed opens a page. Page changes in single-page apps count too. **Counts per day** shows them within 30 seconds of a reload.

## Send a test event from a terminal

Replace `lpk_...` with your project key:

```sh
curl -X POST @SERVICE@/i/v0/e/ \
  -H 'Content-Type: application/json' \
  -d '{"api_key":"lpk_...","event":"$pageview","distinct_id":"test-user","properties":{"$pathname":"/welcome","$consent":true}}'
```

The response is `{"status":"Ok","accepted":1}`, and the event shows under **Latest events**. `"$consent": true` says the person agreed to usage events.

## Send an event of your own

1. On your project's page, open **Define an event** and fill it in:
   - **Name:** `signed_up`
   - **What it means:** `Made an account.`
   - **When to save it:** **Always (essential)**
   - **Properties:** `plan: enum free, pro`

   Then choose **Save event**.
2. Call it from your sign-up code:

   ```js
   languid.identify(user.id)
   languid.capture('signed_up', { plan: 'pro' })
   ```

The event shows under **Latest events**. If Languid doesn't save it, for example because of a property you haven't defined, the browser console shows why.

## Next steps

- [Your project page](analytics-project.md): read live events, daily counts and funnels, and ask your agent about your numbers.
- [Define events](analytics-events.md): every option, and the list of events your site sent that you haven't defined yet.
- [JavaScript (web)](analytics-js.md): all init options and methods.
- [Node.js](analytics-node.md) and [HTTP API](analytics-api.md): send events from your server.
- Ask your agent: "How many people signed up this week?"
