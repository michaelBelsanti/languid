# Approvals for apps

Build an app that sends your agent work and lets you approve or deny the actions your agent asks about. For example, your app shows "Read https://example.com/pricing" with **Allow** and **Deny**. This page covers the four methods an app can use. For a script you can run right away, see the [Developer API](developer-api.md).

## Which actions wait for an answer

These actions wait for your answer, unless a rule you saved already allows or blocks them. For example, your agent runs `rm drafts/*.md` on your laptop, and the command waits until you answer.

| Action | Rule that decides first |
|---|---|
| `bash`, `edit`, `write` on a computer | [Settings → Computers](/agent/settings?tab=computers#rules) ([What runs without asking](computers.md#choose-what-runs-without-asking)) |
| [MCP tools](tools.md) set to ask | [Settings → Tools](/agent/settings?tab=tools#mcp) |
| Data your agent's scripts save to your account, and their requests to other services | [Settings → Permissions → More rules](/agent/settings?tab=permissions#more): **Data scripts can save** and **Calls your agent makes without asking** |
| Reading a web page that no search found and you didn't send (the front page of a site you named, such as delve.town, opens without asking) | [Settings → Permissions → More rules](/agent/settings?tab=permissions#more): **Sites your agent reads without asking** ([Web search](agents.md#web-search)) |
| Sharing an error report | none |

- **Approve:** the action runs and your agent carries on.
- **Deny:** the action doesn't run, and your agent sees that you said no.
- **No answer yet:** the action waits in your Inbox for as long as it takes. It never times out, and a restart doesn't end the wait.

Each request can be answered once. Developers can read how requests and answers are stored in [Records](records.md).

### Restarts, stopped runs and routines

- **Languid restarts while an action waits:** your agent carries on in a new run once you answer.
- **A script's question across a restart:** the rest of the script stopped at the restart. The action you allowed runs on its own, and your agent sees what it did.
- **A run is stopped while it waits:** its question leaves your Inbox, and the action doesn't happen.
- **A script's question in a [routine](routines.md) run:** the call fails right away. The question stays in your Inbox, once per routine and call (or site). **Always allow** lets later runs make the call.
- **Bluesky's public AppView:** requests your agent's scripts make to `public.api.bsky.app` or `api.bsky.app` without signing in never ask. Nothing about your agent goes with them, and nothing is written.

## Sign people in with OAuth

1. Sign people in with [atproto OAuth](https://atproto.com/specs/oauth).
2. Ask for one [`rpc` permission](https://atproto.com/specs/permission) per method, with Languid as the audience:

   ```
   rpc:ai.languid.agent.run?aud=did:web:languid.ai%23languid
   rpc:ai.languid.agent.getRun?aud=did:web:languid.ai%23languid
   rpc:ai.languid.approval.list?aud=did:web:languid.ai%23languid
   rpc:ai.languid.approval.answer?aud=did:web:languid.ai%23languid
   ```

3. Send each request to the person's own account server (their PDS) with this [proxy header](https://atproto.com/specs/xrpc#service-proxying), so it reaches Languid as them:

   ```http
   atproto-proxy: did:web:languid.ai#languid
   ```

| An app can only | If it tries anything else, it gets |
|---|---|
| These four methods only | `MethodNotAllowed` |
| The signed-in person's own agents only | `404 AgentNotFound` |
| Start runs with `approval` set to `"ask"` or `"deny"` | `403 OwnerSessionRequired` |
| See requests from runs on Languid | Requests from pi are hidden from apps, and answering one gets `403 OwnerSessionRequired`. Answer those in pi or the [Inbox](/inbox). |
| Approve reading a web page, data your agent's scripts save, their requests to other services, and sharing an error report | `403 OwnerSessionRequired` |
| Answer without `always` | `403 OwnerSessionRequired` |

An app can deny any request. Some requests only you can approve, in your [Inbox](/inbox):

- commands, file edits and other actions on a computer
- [MCP tools](tools.md)
- questions from a [routine](routines.md) run
- requests for more access, and messages from people your agent doesn't know yet
- changes your agent proposes to their own instructions
- any **Always allow**

When an app approves one of these, the answer isn't saved. The request keeps waiting in your Inbox.

Scripts you run yourself send `Authorization: Bearer` with an API key from [Settings → API keys](/settings/api-keys) ([Get an API key](developer-api.md#get-an-api-key)). A script with your API key can approve all of these.

## Start a run that asks

```http
POST /xrpc/ai.languid.agent.run
{ "agent": "scout", "prompt": "Tidy the notes folder", "thread": "3n2js7khmj2aq", "approval": "ask" }
```

| Field | Meaning |
|---|---|
| `agent` | Your agent's name. Required. |
| `prompt` | The message. May be empty with images. |
| `approval` | What happens to actions that would ask you (below). |
| `thread` | The thread to continue. Or `continue: true` for the latest; neither starts a new one. |
| `computer` | The computer for tools. |
| `via` | Your app's name. |
| `clientMessageId` | Your own unique key for the message. If you send it again with the same key, Languid keeps only one copy. |
| `images` | Up to four `{ data, mimeType }`: base64 with no data-URL prefix; PNG, JPEG, GIF or WebP; 5 MB each. Only you and your agent can see them. |

The response is `{ run, thread, accepted, since, message }`. `accepted` is `"started"`, `"queued"` (your message joined the thread's run: follow it from `since`) or `"duplicate"` (`run` may be empty).

| `approval` | Actions that would ask you |
|---|---|
| `"ask"` | Wait for your answer. |
| `"allow"` | Run without asking. Sharing an error report never runs in this mode. |
| `"auto"` | Run when a small AI model judges them reversible and covered by your recent messages; otherwise wait for you ([Auto](computers.md#let-a-model-approve-safe-actions-auto)). MCP tools always wait. |
| `"deny"` | Don't run. Your agent sees "no one was asked: this run was started with changes denied". |

With no `approval`, the run uses your agent's own Permissions setting, the one in the chat's Permissions menu. From an app, a setting past Ask first runs as `"ask"`.

`approveWrites: true` means `"allow"`, and `approveWrites: false` means `"deny"`. A queued message goes by its run's mode.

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
| `text`, `tool_call`, `tool_result` | Reply text, an action your agent takes, and what it returned. |
| `approval` | An action is waiting for an answer: answer with its `request`. `arguments` is a JSON string whose `call_intention` is your agent's reason. For a script's write, `tool` is the XRPC method (such as `com.atproto.repo.putRecord`). `allowedBefore` is how many times in the last 30 days you said yes to a request with the same `always` rule; from 3, Languid's own cards put Always allow first. |
| `decision` | The action was answered. `reason` appears when no person answered: `"no answer in time"`, `"the run was stopped"`, `"approved by Auto"` (with no `approval` event first), or the rule an Always allow saved. |

## List what's waiting

```http
GET /xrpc/ai.languid.approval.list?agent=scout&thread=3n2js7khmj2aq
```

Call this on page load. `thread` is optional. You get the requests still waiting, newest first ([full schema](../../lexicons/ai.languid.approval.list.json)):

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

| Field | Meaning |
|---|---|
| `allowedBefore` | How many times in the last 30 days you said yes to a request with the same `always` rule on this agent. Absent when none. From 3, Languid's own cards put Always allow first. |
| `auto` | [Auto](computers.md#let-a-model-approve-safe-actions-auto) sent this action to you: `reason` is `hard_rule` (with `rule`, such as `install`), `classifier` (with `reversible` and `covered`: `yes`, `no` or `unclear`), `error` or `no_credit`. |

A request with `elicitation` is an MCP server's question ([Questions from a server](tools.md#questions-from-a-server)): `mode` is `form` (fields in `schema`, as JSON) or `url` (a link in `url`). `approved: true` answers a `url` question as done; a form needs its fields, sent from the [Inbox](/inbox). `approved: false` answers no.

## Answer a request

```http
POST /xrpc/ai.languid.approval.answer
{ "agent": "scout", "request": "at://did:plc:…/ai.languid.approval.request/3n2mivd4nlscu", "approved": true, "via": "my-app" }
```

The response is `{}`, or `{ "rule": … }` when you send `always: true` ([full schema](../../lexicons/ai.languid.approval.answer.json)).

| Field or status | Meaning |
|---|---|
| `via` | Your app's name, saved with the answer so you can see later which app gave it. 1 to 64 characters. Default `"xrpc"`. |
| `409 NotWaiting` | Unknown, answered, expired, or nothing waits on it. Drop it. |
| `400` | `approved` isn't a boolean, `always` comes with `approved: false`, or the request has no rule to save. |
| `403 SignInAgain` | Languid can't save the answer in your account: your sign-in lapsed, or it's from before Languid asked to save answers. Sign in again. |

An answer is a record in your own account, so you can also give it without Languid's methods ([Answer by writing a record](#answer-by-writing-a-record)).

### Save an Always allow rule

Offer it only when the request has `always`, and only in a script with an [API key](developer-api.md#get-an-api-key). An app signed in with OAuth gets `403 OwnerSessionRequired`. `always: true` approves and saves a rule:

| Request's `always` | Runs without asking from now on | Response `rule` |
|---|---|---|
| `{ "command": "rm" }` (bash) | That command's leading words, on that computer | `{ computer, tool, command }` |
| `{}` (`edit`, `write`) | The whole tool, on that computer | `{ computer, tool }` |
| `{ "mcp": true }` | That MCP tool | `{ tool, mcp: true }` |
| `{ "xrpc": "app.bsky.feed.getActorLikes" }` | That call, on any service | `{ tool, xrpc }` |
| `{ "service": … }` | Every call to that service (requests from before December 3) | `{ tool, service }` |

The rule also approves any other waiting actions in the run that it covers. Data your agent's scripts save has no `always`: allow it under **Data scripts can save** in [Settings → Permissions → More rules](/agent/settings?tab=permissions#more).

## Answer by writing a record

An answer is an `ai.languid.tool.approval` record that you write, in your own repo of your agent's space. Your agent goes by that record, whatever wrote it: Languid's Inbox, Discord, Telegram, `approval.answer`, or any app of yours that can write to your account.

A record in any other repo answers nothing, your agent's own included. So your agent can't answer for you.

Write it with your own atproto session. An app that signs people in needs this permission for it:

```
space:ai.languid.space.agent?collection=ai.languid.tool.approval&action=create
```

> An app with this permission can approve anything your agent asks, including commands on your computers. The limits on [apps that answer through Languid](#sign-people-in-with-oauth) don't apply to a record the app writes itself. Grant it only to apps you'd trust with your Inbox.

What happens to an answer written outside Languid:

- **The record answers that one request.** A yes runs the action, and a no stops it.
- **It never saves a rule.** `"always": true` in the record is ignored, so the next request like it asks you again. Save Always allow in the Inbox.
- **It's marked.** The chat shows "answered outside Languid", with the app's name as the record gives it, and **Threads** → [Runs](/agent/activity) counts it on the run.
- **A command on a computer notifies you.** When such a record approves a command, Languid tells you on your [notification channels](/settings/notifications).
- **The sign-in page warns you.** When an app asks pds.languid.ai for this permission, its consent page says the app can approve anything your agent asks. On your own PDS, granting it stays your choice.

Languid signs every answer it writes itself, so it can tell them apart. Apps should answer through `ai.languid.approval.answer` instead. No permission set Languid publishes includes this collection.

```http
POST /xrpc/com.atproto.space.putRecord   (to your PDS, as you)
{
  "space": "at://did:plc:you/space/ai.languid.space.agent/scout",
  "repo": "did:plc:you",
  "collection": "ai.languid.tool.approval",
  "rkey": "3n2mivd4nlscu",
  "record": {
    "$type": "ai.languid.tool.approval",
    "request": { "uri": "at://…/ai.languid.approval.request/3n2mivd4nlscu", "cid": "bafy…" },
    "call": { "uri": "at://…/ai.languid.tool.call/3n2mivd4nlr2k", "cid": "bafy…" },
    "approved": true,
    "by": "did:plc:you",
    "via": "my-app",
    "createdAt": "2026-11-30T19:00:00.000Z"
  }
}
```

| Field | What to put |
|---|---|
| `rkey` | The request's record key: the last part of its URI. |
| `request` | The request's `uri` and `cid`, from `approval.list`. The `uri` must match. |
| `call` | The request's `call`. |
| `approved` | `true` to allow, `false` to deny. |
| `always` | Optional. With `approved: true`, also saves the request's [Always allow rule](#save-an-always-allow-rule). |
| `by`, `via`, `createdAt` | Your DID, your app's name, and the time. |

Languid reads the record within a few seconds while a run waits on it, and within about 30 seconds otherwise. A request has one answer: the first record under its key.

If your app holds only a Languid key, `ai.languid.space.putRecord` writes the same record for you, as you ([schema](../../lexicons/ai.languid.space.putRecord.json)). Languid fills in `call`, `by` and `createdAt`:

```http
POST /xrpc/ai.languid.space.putRecord
{ "agent": "scout", "collection": "ai.languid.tool.approval", "rkey": "3n2mivd4nlscu",
  "record": { "request": { "uri": "at://…/ai.languid.approval.request/3n2mivd4nlscu" }, "approved": true, "via": "my-app" } }
```

The response has the record's `uri` and `cid`, or the same errors as `approval.answer`.

## Build a page that answers approvals

1. Start runs with `approval: "ask"`.
2. On load, call `approval.list`. Add a card per `approval` event; remove it on the matching `decision`.
3. Head each card with your agent's reason (`intention`), then the tool, the computer and the command or data.
4. Offer **Allow** and **Deny**. Show the time left until `expiresAt`. If **Allow** gets `403 OwnerSessionRequired`, the request is one only the person can approve ([above](#sign-people-in-with-oauth)): show a link to their [Inbox](/inbox) in its place.
5. Answer from your server, so the token stays there. On a 409, drop the card.
