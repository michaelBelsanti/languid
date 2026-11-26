# Developer API

Message your agent, follow the run, and answer an approval from your own code. Methods are [XRPC](https://atproto.com/specs/xrpc) paths under `/xrpc/`: GET for queries, POST with JSON for procedures.

## Choose how to connect

| You're building | Use |
| --- | --- |
| A script for your own agents | XRPC with your [`languid login`](commands.md#sign-in-and-connect-accounts) token (this page). |
| An app for signed-in people | XRPC through each person's PDS, with [OAuth scopes](approvals.md#sign-people-in-with-oauth) for four methods: run, follow, list approvals, answer. |
| A connector for an MCP client | [Languid MCP](mcp.md). It refuses tool calls that need an approval answered. |
| Speech to text, model calls or web search | [Speech, models and search API](api.md). |

## Send a message and follow the run

You need:

- an agent and a [signed-in CLI](quickstart.md)
- Node.js 22 or later, and [`jq`](https://jqlang.org)
- for a self-hosted service, its URL and a session token for it

**Keep the session token private:** it carries your owner permissions. Use a private terminal with shell tracing off.

1. Save this as `follow.mjs`:

   ```js
   import { setTimeout as sleep } from 'node:timers/promises'

   const { LANGUID_URL, LANGUID_TOKEN, AGENT } = process.env
   const [clientMessageId, prompt, thread] = process.argv.slice(2)
   if (!LANGUID_URL || !LANGUID_TOKEN || !AGENT || !clientMessageId || !prompt) {
     throw new Error('Set LANGUID_URL, LANGUID_TOKEN and AGENT. Pass a message key, a prompt, and optionally a thread ID.')
   }

   async function xrpc(method, { query, body } = {}) {
     const url = new URL(`/xrpc/${method}`, LANGUID_URL)
     if (query) url.search = new URLSearchParams(query).toString()
     const headers = { Authorization: `Bearer ${LANGUID_TOKEN}` }
     if (body) headers['Content-Type'] = 'application/json'
     const response = await fetch(url, {
       method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
       signal: AbortSignal.timeout(15_000),
     })
     if (!response.ok) {
       const retryAfter = response.headers.get('Retry-After')
       throw new Error(`HTTP ${response.status}: ${await response.text()}` +
         (retryAfter ? ` (Retry-After: ${retryAfter})` : ''))
     }
     return response.json()
   }

   const receipt = await xrpc('ai.languid.agent.run', {
     body: { agent: AGENT, prompt, thread, clientMessageId, approval: 'ask', via: 'example-script' },
   })
   console.error(JSON.stringify(receipt))
   if (!receipt.run) {
     throw new Error('The message already exists. Open its thread to check the reply.')
   }

   let since = receipt.since
   for (;;) {
     const state = await xrpc('ai.languid.agent.getRun', { query: { run: receipt.run, since } })
     for (const event of state.events) {
       if (event.type === 'text') console.log(event.text)
       if (event.type === 'approval') console.error('Approval:', event.tool, event.request ?? '(list pending approvals)')
     }
     since = state.next
     if (state.status !== 'running') {
       if (state.stopped || state.status === 'error') throw new Error(state.error ?? 'Run stopped or failed')
       break
     }
     await sleep(500)
   }
   ```

2. Run it with your CLI sign-in's token (default state directory, plain token). Replace `scout` with your agent's name.

   ```sh
   export LANGUID_URL=@SERVICE@
   export AGENT=scout
   state_file="${LANGUID_HOME:-$HOME/.languid}/state.json"
   message_key="$(node -e 'console.log(require("node:crypto").randomUUID())')"
   LANGUID_TOKEN="$(jq -er '.server.token' "$state_file")" \
     node follow.mjs "$message_key" 'Give me three ideas for naming a snail.'
   ```

3. The receipt has the `thread`, `message` and `run` IDs. To follow up, pass a new message key and the `thread` ID as the third argument.

## Answer an approval

Answer in the [Inbox](/inbox), or from a second terminal:

1. Send a task that needs a tool your [rules](computers.md#choose-what-runs-without-asking) ask about, such as writing a note to a new file in a scratch directory on a connected computer.
2. In a second terminal, list what's waiting, with the `thread` from the receipt:

   ```sh
   LANGUID_URL=@SERVICE@
   AGENT=scout
   THREAD='paste-thread-id'
   state_file="${LANGUID_HOME:-$HOME/.languid}/state.json"
   TOKEN="$(jq -er '.server.token' "$state_file")"
   curl -fsS --get "$LANGUID_URL/xrpc/ai.languid.approval.list" \
     -H "Authorization: Bearer $TOKEN" \
     --data-urlencode "agent=$AGENT" --data-urlencode "thread=$THREAD" | jq .
   ```

3. Check the tool and arguments, and paste the matching `uri` into `REQUEST`. This **denies** the call; set `approved` to `true` to run it.

   ```sh
   REQUEST='paste-approval-request-uri'
   jq -n --arg agent "$AGENT" --arg request "$REQUEST" \
     '{agent: $agent, request: $request, approved: false}' |
     curl -fsS "$LANGUID_URL/xrpc/ai.languid.approval.answer" \
       -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
       --data-binary @-
   ```

The run continues after your answer. On `409 NotWaiting`, list again. Expiry and Always allow are in [Approvals for apps](approvals.md).

## Resume polling and retry safely

| If | Do |
| --- | --- |
| The send times out | Resend with the same `clientMessageId`. If already recorded, `accepted` is `duplicate` and `run` may be empty. |
| `accepted` is `queued` | Follow the returned run from `since`. Other messages share it; your message ID marks yours. |
| Polling stops | Resume from the last `next`. On `404 RunNotFound`, check the thread in Languid. |
| You get `429` | Wait for `Retry-After`, and keep the same key on a resend. |

To look up a reply by message, use [Languid MCP](mcp.md#tools-a-client-can-call): keep the `message_id` from `send_message` and call `get_reply`. Request fields, events and approval modes are in [Approvals for apps](approvals.md#start-a-run-that-asks).
