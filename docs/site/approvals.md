# Approvals for apps

The four XRPC methods an app uses to run your agent and answer what your agent asks. For a runnable script, see the [Developer API](developer-api.md).

## How approvals work

These calls ask first, unless a saved rule allows or denies them.

| Call | Rule that decides first |
|---|---|
| `bash`, `edit`, `write` on a computer | [Settings → Computers](/agent/settings?tab=computers#rules) ([What runs without asking](computers.md#choose-what-runs-without-asking)) |
| [MCP tools](tools.md) set to ask | [Settings → Tools](/agent/settings?tab=tools#mcp) |
| Record writes and service calls from your agent's scripts | [Settings → Records](/agent/settings?tab=records#writes): Record writes, [Authenticated services](/agent/settings?tab=records#services) |
| `web.fetch` of a URL no search or owner message gave (a site you named, such as delve.town, opens its front page without asking) | none |
| Sharing an error report | none |

- **Approve:** the call runs and the run goes on.
- **Deny:** your agent gets an error result saying you denied the call.
- **No answer yet:** the call waits in your Inbox, however long it takes. Nothing times out, and a restart doesn't end the wait.

The question is an `ai.languid.approval.request` record ([lexicon](../../lexicons/ai.languid.approval.request.json)); the answer is an `ai.languid.tool.approval` ([lexicon](../../lexicons/ai.languid.tool.approval.json)) under the same record key, so one answer at most ([Records](records.md)). A waiting tool call survives a restart under a new run; a script's own question ends as interrupted.

## Sign people in with OAuth

1. Sign people in with [atproto OAuth](https://atproto.com/specs/oauth).
2. Ask for one [`rpc` permission](https://atproto.com/specs/permission) per method, with Languid as the audience:

   ```
   rpc:ai.languid.agent.run?aud=did:web:languid.ai%23languid
   rpc:ai.languid.agent.getRun?aud=did:web:languid.ai%23languid
   rpc:ai.languid.approval.list?aud=did:web:languid.ai%23languid
   rpc:ai.languid.approval.answer?aud=did:web:languid.ai%23languid
   ```

3. Send each call to the person's PDS with this [proxy header](https://atproto.com/specs/xrpc#service-proxying):

   ```http
   atproto-proxy: did:web:languid.ai#languid
   ```

| App limit | Otherwise |
|---|---|
| These four methods only | `MethodNotAllowed` |
| The signed-in person's own agents only | `404 AgentNotFound` |
| `approval` is `"ask"` or `"deny"` | `403 OwnerSessionRequired` |
| Requests from Languid's runs only | Pi's own requests are hidden; answering one gets `403 OwnerSessionRequired`. Answer them in Pi or the [Inbox](/inbox). |

Scripts you run yourself send `Authorization: Bearer` with the token from [`languid login`](commands.md#sign-in-and-connect-accounts):

```sh
jq -r .server.token ~/.languid/state.json
```

## Start a run that asks

```http
POST /xrpc/ai.languid.agent.run
{ "agent": "scout", "prompt": "Tidy the notes folder", "thread": "3n2js7khmj2aq", "approval": "ask" }
```

| Field | Meaning |
|---|---|
| `agent` | Your agent's name. Required. |
| `prompt` | The message. May be empty with images. |
| `approval` | What calls that ask do (below). |
| `thread` | The thread to continue. Or `continue: true` for the latest; neither starts a new one. |
| `computer` | The computer for tools. |
| `via` | Your app's name. |
| `clientMessageId` | Your key for the message, so a resend is recorded once. |
| `images` | Up to four `{ data, mimeType }`: base64 with no data-URL prefix; PNG, JPEG, GIF or WebP; 5 MB each. Kept as private blobs. |

The response is `{ run, thread, accepted, since, message }`. `accepted` is `"started"`, `"queued"` (your message joined the thread's run: follow it from `since`) or `"duplicate"` (`run` may be empty).

| `approval` | Calls that ask |
|---|---|
| `"ask"` | Wait for your answer. |
| `"allow"` | Run. Sharing an error report is refused. |
| `"auto"` | Run when a classifier model finds them reversible and covered by your latest message; otherwise wait for you ([Auto](computers.md#let-a-model-approve-safe-calls-auto)). MCP tools always wait. |
| `"deny"` | Refused with "no one was asked: this run was started with changes denied". |

With no `approval`, `approveWrites: true` means `"allow"`, and anything else `"deny"`. A queued message goes by its run's mode.

## Follow the run

```http
GET /xrpc/ai.languid.agent.getRun?run=<run>&since=<next>
```

The response is `{ run, thread, status, events, next, … }`, with `status` `running`, `done` or `error`. Poll with `since` set to the last `next`.

```json
{ "seq": 4, "type": "approval", "id": "toolu_01…", "tool": "bash", "arguments": "{\"call_intention\":\"Delete old drafts\",\"command\":\"rm drafts/*.md\"}", "computer": "laptop", "always": { "command": "rm" }, "request": "at://did:plc:…/ai.languid.approval.request/3n2mivd4nlscu" }
{ "seq": 5, "type": "decision", "id": "toolu_01…", "approved": true }
```

| Event | Meaning |
|---|---|
| `text`, `tool_call`, `tool_result` | Reply text, a call, its output. |
| `approval` | A call is waiting: answer with its `request`. `arguments` is a JSON string whose `call_intention` is your agent's reason. For a script's write, `tool` is the XRPC method (such as `com.atproto.repo.putRecord`). |
| `decision` | The call was answered. `reason` appears when no person answered: `"no answer in time"`, `"the run was stopped"`, `"approved by Auto"` (with no `approval` event first), or the rule an Always allow saved. |

## List what's waiting

```http
GET /xrpc/ai.languid.approval.list?agent=scout&thread=3n2js7khmj2aq
```

Call this on page load. `thread` is optional. You get open requests, newest first ([lexicon](../../lexicons/ai.languid.approval.list.json)):

```json
{ "approvals": [{
  "uri": "at://did:plc:…/ai.languid.approval.request/3n2mivd4nlscu",
  "cid": "bafyrei…",
  "thread": "3n2js7khmj2aq",
  "call": { "uri": "at://…/ai.languid.tool.call/3n2mivcwwy2cu", "cid": "bafyrei…" },
  "tool": "bash",
  "arguments": "{\"call_intention\":\"Delete old drafts\",\"command\":\"rm drafts/*.md\"}",
  "intention": "Delete old drafts",
  "computer": "laptop",
  "always": { "command": "rm" },
  "expiresAt": "2026-11-18T21:35:00.000Z",
  "createdAt": "2026-11-18T21:30:00.000Z",
  "run": "a04b7288-9a98-43e5-927d-37e65d054fa0"
}] }
```

`intention`, `computer`, `always` and `run` appear when they apply; a script's write adds `n` (which of its questions) and `method`. Follow `run` with `getRun` after you answer.

A request with `elicitation` is an MCP server's question ([Questions from a server](tools.md#questions-from-a-server)): `mode` is `form` (fields in `schema`, as JSON) or `url` (a link in `url`). `approved: true` answers a `url` question as done; a form needs its fields, sent from the [Inbox](/inbox). `approved: false` declines.

## Answer a request

```http
POST /xrpc/ai.languid.approval.answer
{ "agent": "scout", "request": "at://did:plc:…/ai.languid.approval.request/3n2mivd4nlscu", "approved": true, "via": "my-app" }
```

The response is `{}`, or `{ "rule": … }` when you send `always: true` ([lexicon](../../lexicons/ai.languid.approval.answer.json)).

| Field or status | Meaning |
|---|---|
| `via` | Your app's name in the approval record, 1 to 64 characters. Default `"xrpc"`. |
| `409 NotWaiting` | Unknown, answered, expired, or nothing waits on it. Drop it. |
| `400` | `approved` isn't a boolean, `always` comes with `approved: false`, or the request has no rule to save. |

### Save an Always allow rule

Offer it only when the request has `always`. `always: true` approves and saves a rule:

| Request's `always` | Runs without asking from now on | Response `rule` |
|---|---|---|
| `{ "command": "rm" }` (bash) | That command's leading words, on that computer | `{ computer, tool, command }` |
| `{}` (`edit`, `write`) | The whole tool, on that computer | `{ computer, tool }` |
| `{ "mcp": true }` | That MCP tool | `{ tool, mcp: true }` |
| `{ "service": … }` | Your agent's authenticated calls to that service | `{ tool, service }` |

The rule also approves the run's other waiting calls it covers. Record writes have no `always`: set them in [Settings → Records](/agent/settings?tab=records#writes).

## Build a page that answers approvals

1. Start runs with `approval: "ask"`.
2. On load, call `approval.list`. Add a card per `approval` event; remove it on the matching `decision`.
3. Head each card with the intention, then the tool, computer and command (or record).
4. Offer **Allow**, **Deny**, and **Always allow** when `always` is present ("Always allow `rm` on laptop"). Show the time left until `expiresAt`.
5. Answer from your server, so the token stays there. On a 409, drop the card.
