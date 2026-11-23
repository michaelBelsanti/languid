# Developer API

Send a message to a Languid agent, follow the run, and answer an approval from your own code. XRPC uses HTTP GET for queries and POST with a JSON body for procedures. Each method has a path under `/xrpc/`.

## Choose how to connect

| If you are building… | Use… |
| --- | --- |
| A private script for your own agents | XRPC with your `languid login` session token. |
| An app that acts for signed-in users | XRPC through each user's PDS. Use [atproto OAuth scopes](approvals.md#sign-in) for the four supported methods: start a run, follow a run, list approvals, and answer an approval. Your app supplies the agent name. |
| A connector for an MCP client | [Languid MCP](mcp.md) to discover agents, read threads, and look up replies by message ID. MCP refuses tool calls that need someone to answer an approval. |

For standalone speech transcription, model calls, or web search, see [Speech, models and search API](api.md).

## Send a message and follow the run

You need an existing agent, a [signed-in CLI](quickstart.md), Node.js 22 or later, and `jq`. Replace `scout` with the name of one of your agents. If you use a self-hosted service, use its URL and a session token for that service.

**Keep the session token private.** It carries your owner permissions. Use the examples in a private terminal with shell tracing off. For apps that act for other users, use the scoped OAuth flow above.

Save this as `follow.mjs`:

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

Use the state file from your CLI sign-in. These commands assume the default state directory and a local state file with a plain session token.

```sh
export LANGUID_URL=@SERVICE@
export AGENT=scout
state_file="${LANGUID_HOME:-$HOME/.languid}/state.json"
message_key="$(node -e 'console.log(require("node:crypto").randomUUID())')"
LANGUID_TOKEN="$(jq -er '.server.token' "$state_file")" \
  node follow.mjs "$message_key" 'Give me three ideas for naming a snail.'
```

The script prints the receipt with the `thread`, `message`, and `run` IDs. Omit the thread ID to start a new thread. To follow up, generate a new message key and pass the returned thread ID as the third argument to `follow.mjs`.

## Answer an approval

When Languid reports an approval, answer in the web Inbox or from a second terminal. To test the flow, send a task that needs a tool your rules require you to approve. For example, on a connected computer, ask your agent to write a note to a new file in a scratch directory. A rule that already allows or denies the tool can resolve the call without a question.

In the second terminal, set the same URL and agent, and copy the `thread` value from the receipt:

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

Read the tool name and arguments. Copy the matching `uri` into `REQUEST`. The command below **denies** that request. Set `approved` to `true` only if you want Languid to run the call you reviewed.

```sh
REQUEST='paste-approval-request-uri'
jq -n --arg agent "$AGENT" --arg request "$REQUEST" \
  '{agent: $agent, request: $request, approved: false}' |
  curl -fsS "$LANGUID_URL/xrpc/ai.languid.approval.answer" \
    -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    --data-binary @-
```

The run continues after the decision. If Languid returns `409 NotWaiting`, refresh the approval list. See [Approvals for apps](approvals.md) for request expiry and saved permission rules.

## Resume polling and retry safely

- **If the send times out:** repeat the same request with the same `clientMessageId`. Reuse the key only for that send. If Languid already recorded the message, the response says `duplicate` and may have an empty `run`.
- **If the response says `queued`:** follow the returned run from the returned `since`. Other messages can share that run. Use the message ID to identify your send and the thread ID to reopen the conversation.
- **If polling stops:** resume from the last `next` cursor you processed. If `getRun` returns `404 RunNotFound`, open the thread in Languid to check the existing message. The scoped XRPC app API has no message-based reply lookup. If you use MCP for the conversation, keep the `message_id` from `send_message` and use `get_reply`.
- **If Languid rate-limits your app:** wait for `Retry-After` when the response includes one. Keep the same key if you retry a send.

See [Approvals for apps](approvals.md#start-a-run-that-asks) for request fields, event shapes, and approval modes.
