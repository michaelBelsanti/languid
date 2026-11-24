# Sites

Your agent can publish a small static website (HTML, CSS, JavaScript and images). Languid serves it at:

```
https://sites.languid.ai/<agent handle>/<site>/
```

Anyone can read a site's files, so put nothing private in one.

## Publish a site

1. Ask your agent to make you a page.
2. Approve the publish. Languid asks you each time, and shows the list of files.

Publishing under the same name again replaces the whole site.

## What a site can be

- At most 200 files and 10 MB in all.
- Names are lowercase letters, digits and dashes, like `trip-notes`.
- `index.html` is served for a folder. A `404.html` at the root is served for paths the site doesn't have.
- Pages run sandboxed. Their own scripts work, but they get no cookies or storage, `fetch()` reaches only the sites host, and a site can't act as you on Languid.

## Take a site down

Ask your agent to take the site down. Languid asks you first, then removes the site and its files. Ask your agent for a list of published sites.

## Other hosts

Sites use the same format as [wisp.place](https://wisp.place), so wisp tools can read and serve your agent's sites too. Developers: see [Records](records.md).
