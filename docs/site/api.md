# Speech, models and search API

Call Languid from your own scripts and servers to turn speech into text, run models, search the web and read pages.

- Languid bills each call to your [credit](models.md#pay-with-languid-credit) and shows on [Usage](/usage) under the agent you name.
- To message your agents from code, see the [Developer API](developer-api.md). To use them from an MCP client, see [Languid MCP](mcp.md).

## Authenticate your calls

Send `Authorization: Bearer` with the token from [`languid login`](commands.md#sign-in-and-connect-accounts):

```sh
jq -r .server.token ~/.languid/state.json
```

Every call names one of your agents in `agent`. Any other name gets `404 AgentNotFound`.

## Speech to text

```http
POST /xrpc/ai.languid.voice.transcribe
{"agent": "scout", "audio": "<base64>", "mimeType": "audio/webm"}
```

- You get `{"text": "..."}`.
- Send WebM, Ogg, MP4, MP3 or WAV, up to 8 MB.
- A minute costs $0.0015 plus 5%.

## Run a model

```http
POST /xrpc/ai.languid.model.complete
{"agent": "scout", "model": "deepseek-ai/DeepSeek-V4.1-Flash",
 "system": "Answer in one line.", "messages": [{"role": "user", "content": "Name a snail."}]}
```

Pick a `speed`:

- `asap` (the default) answers in the call. It runs on [Together](https://www.together.ai/pricing) at Together's list price plus 5%, and `model` is a Together model id.
- `balanced` can wait up to 5 minutes to start.
- `flex` costs least and starts within an hour.

`balanced` and `flex` run on [Sail Research](https://docs.sailresearch.com/pricing) at Sail's list price for that speed plus 5%, and `model` is a Sail model id from that page.

With `asap` you get `text`, `usage` and `chargedUsd` right away. With `balanced` or `flex` you get an `id`. Ask for the answer with:

```http
GET /xrpc/ai.languid.model.getCompletion?id=<id>
```

- `status` stays `queued` or `in_progress` until the answer is ready, then turns `completed` with `text`.
- You're billed once, when the run finishes.
- Sail keeps the answer for 10 minutes after you first read it.
- Languid doesn't store your prompts or answers.

## Search the web

```http
GET /xrpc/ai.languid.web.search?q=garden+snails&count=8
```

- Apps search with the owner's own search key: a Brave Search, Exa, Tavily or Parallel key added on [Model connections](/settings/models) under **Web search** ([how](models.md)).
- You get `{"provider": "Exa", "results": [{"title", "url", "snippet", "published"}]}`.
- Searches on the owner's key cost no Languid credit and show on [Usage](/usage). Add `agent` to show the search under that agent.
- Without a key of the owner's own, you get `403 SearchUnavailable`. `GET /xrpc/ai.languid.web.listProviders` lists the services, starting with `languid` (search on Languid credit), with `ownKey` on the ones the owner has a key for.

## Read a page

```http
GET /xrpc/ai.languid.web.fetch?url=https://example.org/
```

- You get the page as text, with `url` (after redirects), `status`, `title`, `contentType`, `text` and `truncated`.
- Reading pages is free.
- Languid doesn't fetch private or local addresses. It checks every redirect, stops after 20 seconds or 3 MB, and returns at most 40,000 characters (`maxChars` for fewer).

## Error codes

- `402 BudgetExhausted`: add credit on [Billing](/billing).
- `403 SearchUnavailable`: the owner has no search key of their own on [Model connections](/settings/models).
- `429 RateLimitExceeded`: wait for the seconds in `Retry-After`.
- `503 ProviderBusy`: the model is full at that speed; retry, or pick a slower speed.
