# Services

Use Languid's services on their own, from your own scripts and servers, without going through an agent. Each one has its own page:

- **[Speech to text](speech-to-text.md):** send audio, get back the words. $0.0015 a minute, plus 5%.
- **[Run a model](model-api.md):** send a prompt to an open model and get its answer, right away or later for less. The provider's price, plus 5%.
- **[Search the web](web-search-api.md):** get search results from Brave Search, Exa, Tavily, Parallel or Kagi, on your own search key.
- **[Read a page](read-a-page.md):** get any public web page as plain text. Free.

Languid also offers a [cloud computer](computers.md#rent-a-cloud-computer-from-languid) for your agents and [sites](sites.md) your agent publishes. To message your agents from code, see the [Developer API](developer-api.md).

## Sign in

Every request sends an API key in an `Authorization: Bearer` header. Make one on [Settings → API keys](/settings/api-keys) ([Get an API key](developer-api.md#get-an-api-key)):

```sh
curl @SERVICE@/xrpc/ai.languid.session.get -H "Authorization: Bearer $LANGUID_API_KEY"
```

> Anyone with this key can do anything you can. Keep it on your server and out of shared files.

## Send a request

- Each method is a URL under `/xrpc/`, such as `@SERVICE@/xrpc/ai.languid.voice.transcribe`.
- Methods that only read use GET with URL parameters. Methods that send data use POST with a JSON body.
- Most requests name one of your agents in `agent`. A name that isn't one of your agents gets `404 AgentNotFound`.

## Pay for requests

- Hosted model and speech requests use [Languid credit](models.md#pay-with-languid-credit). Web search uses your own search key.
- [Usage](/usage) lists every request under the agent you named.

## Error codes

| Code | What it means | What to do |
| --- | --- | --- |
| `402 BudgetExhausted` | This service needs Languid credit. | Check [Usage](/usage). Connecting a chat model does not fund this request. |
| `403 SearchUnavailable` | You have no search key of your own. | Add one on [Model connections](/settings/models). |
| `429 RateLimitExceeded` | Too many requests at once. | Wait the number of seconds in the `Retry-After` header, then try again. |
| `404 CompletionNotFound` | Languid has no request of yours under that `id`, or its answer expired 10 minutes after you first read it. | Send the request again. |
| `502 InferenceFailed`, `SearchFailed`, `FetchFailed`, `TranscriptionFailed` | The model, search service, page or speech service failed. | Try again. |
| `503 ProviderBusy` | At `balanced` or `flex`, the model is full. | Try again, or pick a slower speed. |

Every error: [Errors](errors.md).
