# Read a page

Get any public web page as plain text, with its title, from your own code. For example, send a URL such as `https://example.org/` and get back the page's text.

- **Price:** free.
- **Limits:** Languid stops after 20 seconds or 3 MB, and returns at most 40,000 characters. Set `maxChars` for fewer.
- **Safety:** Languid doesn't fetch private or local addresses, and checks every redirect.
- **Sign-in:** your sign-in key, as on [Services](api.md#sign-in).

## Read a page

```http
GET /xrpc/ai.languid.web.fetch?url=https://example.org/
```

The response has:

| Field | What it holds |
| --- | --- |
| `url` | The page's address after any redirects |
| `status` | The HTTP status the site returned |
| `title` | The page's title |
| `contentType` | The page's type, such as `text/html` |
| `text` | The page as plain text |
| `truncated` | `true` when the page was longer than the limit and was cut short |
