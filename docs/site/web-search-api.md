# Search the web

Get web search results from your own code, through the search service you picked for your agents.

- **Price:** free from Languid. Searches go through your own Brave Search, Exa, Tavily, Parallel or Kagi key. That service bills you.
- **Setup:** add your key on [Model connections](/settings/models) under **Web search** ([how](models.md#choose-a-web-search-service)).
- **Sign-in:** your sign-in key, as on [Services](api.md#sign-in).

## Search

```http
GET /xrpc/ai.languid.web.search?q=garden+snails&count=8
```

You get the service that answered and a list of results:

```json
{"provider": "Exa", "results": [{"title": "…", "url": "…", "snippet": "…", "published": "…"}]}
```

Add `agent=<name>` to list the search under that agent on [Usage](/usage).

## If you have no search key

The request fails with `403 SearchUnavailable`. Add a key on [Model connections](/settings/models).

To see which services you can use, call `GET /xrpc/ai.languid.web.listProviders`. The list starts with `languid`, the search your agents use, paid with Languid credit. Each service you have a key for is marked `ownKey`.
