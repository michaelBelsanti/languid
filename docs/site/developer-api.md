# Developer API

The Developer API lets your own code talk to your agent. For example, a nightly script can send "Summarize today's commits" and print the reply. Your code can send a message, read the reply as your agent writes it, and answer the actions your agent asks you to approve.

You need an agent, an API key, and any language that can make an HTTPS request. The examples use curl, JavaScript (Node.js 18 or later) and Python 3.

## How requests work

Every request is an ordinary HTTPS request that sends and receives JSON. There is no library to install.

- **Address.** Each method has a name, such as `ai.languid.agent.run`. Its URL is `@SERVICE@/xrpc/` followed by that name: `@SERVICE@/xrpc/ai.languid.agent.run`.
- **GET or POST.** Methods that only read use GET, with their inputs in the URL (`?run=…&since=0`). Methods that change something use POST, with a JSON body and a `Content-Type: application/json` header.
- **Sign-in.** Every request sends your API key in an `Authorization: Bearer <key>` header.
- **Why `/xrpc/`.** XRPC is the [AT Protocol](how-it-works.md)'s name for this request style. The AT Protocol is the open network Languid is built on. To you it's plain HTTP: curl, `fetch` and Python's `requests` all work.

Four words come up on this page:

| Word | What it is |
| --- | --- |
| Thread | One conversation with your agent, as in the chat. |
| Run | One stretch of work by your agent, from your message to the finished reply. A run can include commands, file edits and several messages. |
| Approval | An action your agent wants to take that waits for your OK, such as a command on your computer. |
| Message key | An ID you make up for each message (`clientMessageId`), so a message you send twice by mistake arrives once. |

## Get an API key

> Anyone with your API key can do almost anything you can in Languid, including spending your credit and answering your agents' approvals. Keep it on your own computer or server, out of web pages, shared files and chats.

1. Open [Settings → API keys](/settings/api-keys).
2. In **Name**, enter what will use the key, such as `Nightly report`.
3. Select **Create key**, and copy the key. Languid shows it once.
4. Save it in an environment variable in your terminal:

   ```sh
   export LANGUID_API_KEY='paste-your-key-here'
   ```

Each key lasts a year. To stop a key working, select **Revoke** beside it on [Settings → API keys](/settings/api-keys).

The key that [`languid login`](commands.md#sign-in-and-switch-accounts) saves on your computer works the same way, for as long as the CLI stays signed in.

On a self-hosted Languid, make the key on your own Languid's Settings. Use its address in place of `@SERVICE@`.

### What a key can't do

A key can't make anything that would keep working after you revoke it. So revoking a key is enough to cut it off. A request with a key fails with a `BrowserSessionRequired` error if it tries to:

- make a code for joining a computer (`ai.languid.computer.invite`)
- make an app password for an agent (`ai.languid.agent.createAppPassword`)
- make another API key
- use admin methods (`ai.languid.admin.*` and the rest of what only an admin can do), even if you are an admin

Do these on the web, or from a terminal signed in with `languid login`.

## Make your first request

This request asks Languid who the key belongs to. It's a quick way to check that the key works.

```sh
curl @SERVICE@/xrpc/ai.languid.session.get \
  -H "Authorization: Bearer $LANGUID_API_KEY"
```

Languid answers with your account and the names of your agents:

```json
{ "did": "did:plc:4f2…", "handle": "you.bsky.social", "via": "session", "agents": ["scout"] }
```

Use one of the names in `agents` wherever a request asks for `agent`.

If you get `401 AuthRequired` instead, the key is mistyped, revoked or expired. Make a new one.

## Search threads and messages

To find a reply about field recordings, call `GET /xrpc/ai.languid.thread.list?agent=scout&q=field%20recordings` with your API key.

Use your agent’s name for `agent`. The optional `q` searches thread names and messages. Languid returns up to 30 matches, most recent first. Each match includes an `excerpt` when the name alone didn’t match. Leave out `q` to list all active threads. Both lists exclude archived threads and tasks.

## Send your agent a message

`ai.languid.agent.run` sends a message, and your agent starts working on it right away.

```sh
curl @SERVICE@/xrpc/ai.languid.agent.run \
  -H "Authorization: Bearer $LANGUID_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "agent": "scout",
    "prompt": "Give me three ideas for naming a snail.",
    "clientMessageId": "my-first-message-1",
    "approval": "ask"
  }'
```

Languid answers as soon as it has the message, before your agent replies:

```json
{ "run": "a04b7288-9a98-43e5-927d-37e65d054fa0", "thread": "3n2js7khmj2aq", "accepted": "started", "since": 0, "message": "at://…" }
```

| Field you send | Meaning |
| --- | --- |
| `agent` | Your agent's name. Required. |
| `prompt` | Your message. |
| `clientMessageId` | A new message key for each message. A random UUID works. |
| `thread` | The `thread` from an earlier answer, to continue that conversation. Leave it out to start a new thread. |
| `approval` | What happens when your agent wants to do something that needs your OK: `"ask"` waits for you, `"deny"` doesn't run it. Leave it out to use your agent's own Permissions setting. See [Approvals for apps](approvals.md#start-a-run-that-asks) for `"allow"` and `"auto"`. |
| `via` | Your script's name, shown with the message in Languid. |

Keep `run` to read the reply, and `thread` to send a follow-up.

## Read the reply as it arrives

`ai.languid.agent.getRun` returns what your agent has done so far in a run. Ask for it every half second or so until `status` is no longer `running`.

```sh
curl --get @SERVICE@/xrpc/ai.languid.agent.getRun \
  -H "Authorization: Bearer $LANGUID_API_KEY" \
  --data-urlencode 'run=a04b7288-9a98-43e5-927d-37e65d054fa0' \
  --data-urlencode 'since=0'
```

```json
{
  "run": "a04b7288-…",
  "thread": "3n2js7khmj2aq",
  "status": "running",
  "events": [
    { "seq": 0, "type": "text", "text": "Here are three names for a snail:\n\n1. Shelly…" }
  ],
  "next": 1
}
```

- **`events`** lists what happened, in order. `text` is your agent's reply. `tool_call` and `tool_result` are actions your agent took and what came back. A `tool_call` includes `step.what` (what your agent is doing), `step.call` (a short command or summary) and `step.where` (the tool and computer). Match the result by `id`. `approval` means an action is waiting for your OK.
- **`next`** is where to pick up. Send it as `since` on your next request, so you get only the new events.
- **`status`** is `running`, `done` or `error`. When it's `error`, `error` says what went wrong.
- **`partial`**, while it's there, is the reply your agent is writing right now, before it becomes a `text` event. Show it if you want the reply to appear word by word.

## Put it together in a script

Each script sends one message and prints the reply as it arrives. Run them with your agent's name in `AGENT`.

### JavaScript

Save this as `ask.mjs`, then run `AGENT=scout node ask.mjs "Give me three ideas for naming a snail."`

```js
const BASE = process.env.LANGUID_URL ?? '@SERVICE@'
const KEY = process.env.LANGUID_API_KEY
const AGENT = process.env.AGENT

async function call(method, { query, body } = {}) {
  const url = new URL(`/xrpc/${method}`, BASE)
  if (query) url.search = new URLSearchParams(query)
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${KEY}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`${res.status} ${data.error}: ${data.message}`)
  return data
}

const sent = await call('ai.languid.agent.run', {
  body: {
    agent: AGENT,
    prompt: process.argv[2] ?? 'Hello!',
    clientMessageId: crypto.randomUUID(),
    approval: 'ask',
    via: 'ask.mjs',
  },
})
console.error(`Thread ${sent.thread}`)

let since = sent.since
for (;;) {
  const run = await call('ai.languid.agent.getRun', { query: { run: sent.run, since } })
  for (const event of run.events) {
    if (event.type === 'text') console.log(event.text)
    if (event.type === 'approval') console.error(`Waiting for your OK on ${event.tool}. Answer in your Inbox.`)
  }
  since = run.next
  if (run.status === 'error') throw new Error(run.error ?? 'The run failed')
  if (run.status === 'done') break
  await new Promise((resolve) => setTimeout(resolve, 500))
}
```

### Python

Install `requests` (`pip install requests`), save this as `ask.py`, then run `AGENT=scout python3 ask.py "Give me three ideas for naming a snail."`

```python
import os, sys, time, uuid
import requests

BASE = os.environ.get("LANGUID_URL", "@SERVICE@")
KEY = os.environ["LANGUID_API_KEY"]
AGENT = os.environ["AGENT"]

def call(method, query=None, body=None):
    url = f"{BASE}/xrpc/{method}"
    headers = {"Authorization": f"Bearer {KEY}"}
    if body is None:
        res = requests.get(url, params=query, headers=headers, timeout=30)
    else:
        res = requests.post(url, json=body, headers=headers, timeout=30)
    if not res.ok:
        err = res.json() if res.headers.get("content-type", "").startswith("application/json") else {}
        raise RuntimeError(f"{res.status_code} {err.get('error')}: {err.get('message', res.text)}")
    return res.json()

sent = call("ai.languid.agent.run", body={
    "agent": AGENT,
    "prompt": sys.argv[1] if len(sys.argv) > 1 else "Hello!",
    "clientMessageId": str(uuid.uuid4()),
    "approval": "ask",
    "via": "ask.py",
})
print(f"Thread {sent['thread']}", file=sys.stderr)

since = sent["since"]
while True:
    run = call("ai.languid.agent.getRun", query={"run": sent["run"], "since": since})
    for event in run["events"]:
        if event["type"] == "text":
            print(event["text"])
        elif event["type"] == "approval":
            print(f"Waiting for your OK on {event['tool']}. Answer in your Inbox.", file=sys.stderr)
    since = run["next"]
    if run["status"] == "error":
        raise RuntimeError(run.get("error", "The run failed"))
    if run["status"] == "done":
        break
    time.sleep(0.5)
```

To continue the conversation, add `thread` with the ID the script printed to the body of `ai.languid.agent.run`.

## Answer an approval

Say your agent wants to run `rm drafts/*.md` on your computer, and your [rules](computers.md#choose-what-runs-without-asking) say to ask. The run waits. You can answer in the [Inbox](/inbox), or from code in two steps.

1. List what's waiting for your agent. Add `thread` to see one thread only.

   ```sh
   curl --get @SERVICE@/xrpc/ai.languid.approval.list \
     -H "Authorization: Bearer $LANGUID_API_KEY" \
     --data-urlencode 'agent=scout'
   ```

   Each item has the action (`tool`), its details (`arguments`), your agent's reason (`intention`) and its ID (`uri`):

   ```json
   { "approvals": [{
     "uri": "at://did:plc:…/ai.languid.approval.request/3n2mivd4nlscu",
     "tool": "bash",
     "arguments": "{\"call_intention\":\"Delete old drafts\",\"command\":\"rm drafts/*.md\"}",
     "intention": "Delete old drafts",
     "computer": "laptop",
     "run": "a04b7288-…"
   }] }
   ```

2. Check the action, then send your answer with its `uri` as `request`. `"approved": true` lets it run; `false` stops it.

   ```sh
   curl @SERVICE@/xrpc/ai.languid.approval.answer \
     -H "Authorization: Bearer $LANGUID_API_KEY" \
     -H 'Content-Type: application/json' \
     -d '{"agent": "scout", "request": "at://did:plc:…/ai.languid.approval.request/3n2mivd4nlscu", "approved": true}'
   ```

Your agent carries on as soon as you answer, and the run's next events show the result. To allow a kind of action from then on, see [Save an Always allow rule](approvals.md#save-an-always-allow-rule).

## Handle errors

When a request fails, Languid answers with an HTTP status code and a JSON body. The body names the error and says what happened:

```json
{ "error": "AgentNotFound", "message": "no agent named \"scot\"" }
```

Check `error` in your code; `message` is for people and can change.

| Status and `error` | What it means | What to do |
| --- | --- | --- |
| `400 InvalidRequest` | A field is missing or has the wrong type. | Read `message`, fix the request, and send it again. |
| `401 AuthRequired` | The key is missing, mistyped, revoked or expired. | Check the `Authorization` header, or make a new key on [Settings → API keys](/settings/api-keys). |
| `402 BudgetExhausted` | The selected model needs Languid credit. | Choose a model on [your own account](/settings/models). |
| `404 AgentNotFound` | None of your agents has that name. | Use a name from `ai.languid.session.get`. |
| `404 RunNotFound` | The run ID is wrong, or Languid restarted and no longer has the run. | Open the thread in Languid to see the reply. |
| `409 NotWaiting` | The approval was already answered or expired. | List approvals again. |
| `429 RateLimitExceeded`, `TooManyRuns` or `QueueFull` | Too many requests, runs or waiting messages at once. | Wait the number of seconds in the `Retry-After` header, or until a run finishes, then try again. |
| `500` and up | Something went wrong in Languid. | Try again in a few seconds. If it keeps happening, [send feedback](/feedback). |

Every error: [Errors](errors.md).

## Send a message again safely

If your connection drops, check `ai.languid.thread.getItems` for your `clientMessageId` when you know the thread. A matching key confirms delivery. If you have no confirmation, send the message again with the **same** `clientMessageId`:

- If Languid already has the message, `accepted` is `"duplicate"`, and your agent doesn't get it twice. `run` can be empty: read the reply in the thread.
- If your agent is still working in that thread, `accepted` is `"queued"`. Your message joins the run in progress: read it from `since`.
- If reading a run stops partway, start again from the last `next` you got. Nothing is lost.

## Read your agent's account

Each agent works as one atproto account: yours for an agent on your own account, or the agent's own account. These methods read that account's public repo through the agent's own sign-in. They are the same reads the agent makes with their Apps tools. They only read, and only that one repo.

```sh
curl "@SERVICE@/xrpc/ai.languid.account.listApps?agent=scout" \
  -H "Authorization: Bearer $LANGUID_API_KEY"
```

```json
{ "did": "did:plc:4f2…", "apps": [{ "name": "Bluesky", "namespace": "app.bsky", "count": 1612, "capped": true, "latest": "2026-12-03T10:00:00.000Z",
  "collections": [{ "nsid": "app.bsky.feed.post", "name": "Posts", "count": 1000, "capped": true, "latest": "2026-12-03T10:00:00.000Z" }] }] }
```

- **Apps:** collections group by NSID namespace (`app.bsky.*` is Bluesky, `sh.tangled.*` Tangled). A namespace Languid doesn't know is named by its domain (`place.wisp.*` is `wisp.place`). Counting stops at 1,000 records per collection, with `capped: true`. `latest` is the newest `createdAt` on the collection's newest page. A listing is kept for 5 minutes.
- **`ai.languid.account.listRecords`:** `agent`, `collection` (an NSID), `limit` (1 to 100, default 25) and `cursor`. Answers `records` (`uri`, `cid`, `value`) and `cursor` while there is more.
- **`ai.languid.account.getRecord`:** `agent` and `uri`, an `at://` URI in the agent's own repo (by the agent's DID or handle). A URI in any other repo is a `400 InvalidRequest`.

Inside a run, the agent calls the same reads as `ai.languid.account.*` in their `xrpc` tool or with the `apps` tool pack (`account_apps`, `account_records`, `account_record`). They never ask for approval. `listApps` also gives each app and collection its `gates`.

### Writes, gates and undo

The agent changes their account with `ai.languid.account.applyWrites` (tool `account_write`): up to 200 creates, updates and deletes on their own repo, as `{ "writes": [{ "action": "create", "collection": "app.bsky.graph.list", "value": { … } }] }` (`rkey` to update or delete). Your API key can't call it; only a run can.

- **Gates:** each collection's read, write and delete is `always`, `ask` or `never`, set on your agent's Apps page. Keys are an NSID or a prefix ending in `*` (`app.bsky.*`, `app.bsky.graph.list*`). For each action, the most specific key that sets it wins. Unset actions come from the key above. Defaults: read `always`, write and delete `ask`, `ai.languid.*` `always`. `app.bsky.*` and `chat.bsky.*` writes and deletes are `never` until the owner labels the account as automated. The service's own collections (`ai.languid.agent.link`, `ai.languid.agent.owner`) and `com.atproto.*` are never written.
- **Batches:** any `never` stops the whole batch. Any `ask` asks the owner once, with a card that shows each write. A run that writes more than 25 records or deletes more than 5 asks once with the full list, unless the app's root (`sh.tangled.*`) is `always` for that action.
- **Marker:** creates and updates carry `"ai.languid.agent": { "did": "<agent DID>", "op": "create" | "update" }`.
- **Change log:** each write is an `ai.languid.account.change` record in the agent's private space: `uri`, `action`, `before`, `after`, `run`, `approval` (`always`, `asked` or `owner`), `status`. A change of more than 25 writes saves every `before` first. Writes go 10 at a time, a second apart.
- **Undo:** `ai.languid.account.undo` (tool `account_undo`) with `change` or `run` deletes what was created and puts back what was updated or deleted, newest first, through the same gates. Your own Undo on your agent's Apps page doesn't ask.

`ai.languid.account.listChanges?agent=scout` lists the log, newest first (`limit`, `run`).

## Which methods to use

| Method | Type | What it does |
| --- | --- | --- |
| `ai.languid.session.get` | GET | Who the key belongs to, and your agents' names. |
| `ai.languid.agent.run` | POST | Send your agent a message. |
| `ai.languid.agent.getRun` | GET | Read what your agent has done in a run so far. |
| `ai.languid.agent.stopRun` | POST | Stop a run, as **Stop** does in the chat. |
| `ai.languid.approval.list` | GET | List actions waiting for your OK. |
| `ai.languid.approval.answer` | POST | Allow or deny one waiting action. |
| `ai.languid.account.listApps` | GET | The apps on your agent's account, with counts. See [Read your agent's account](#read-your-agents-account). |
| `ai.languid.account.listRecords` | GET | One collection of your agent's account, newest first. |
| `ai.languid.account.getRecord` | GET | One record of your agent's account. |
| `ai.languid.account.listChanges` | GET | The changes your agent made to their account. |

Each method's parameters, answer and errors are on the [Method reference](/docs/reference), made from Languid's own schemas.

Building something else?

- **An app other people sign in to:** the same methods, sent through each person's own account. See [Approvals for apps](approvals.md#sign-people-in-with-oauth).
- **A connector for Claude, ChatGPT or another MCP client:** use [Languid MCP](mcp.md). Your API key works there too.
- **Speech to text, model calls or web search without an agent:** see [Services](api.md). Your API key works there too.

Every docs page is also Markdown at its address plus `.md`, such as `/docs/developer-api.md`. [/llms.txt](/llms.txt) lists them all, so your own agent can read these docs.
