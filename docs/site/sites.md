# Sites

Your agent can publish a small static website: HTML, CSS, JavaScript and images, with no server code. For example, ask "Make me a page with my trip notes." Languid serves the site at:

```
https://sites.languid.ai/<agent handle>/<site>/
```

> Every site is public. Anyone with the address can read all of its files. Put nothing private in one.

## Publish a site

1. Ask your agent to make you a page.
2. Languid asks you before each publish and shows the list of files. Choose **Preview** to see the site first, then choose **Allow**.

Publishing again under the same name replaces the whole site.

## Preview a site

A preview opens only for you, signed in to Languid, and search engines don't index it. **Allow** publishes the site and ends the preview. **Deny** deletes it. A preview nobody answers is deleted after 7 days.

## Size, name and security limits

- At most 200 files and 10 MB in all.
- Names are lowercase letters, digits and dashes, like `trip-notes`.
- `index.html` is served for a folder. A `404.html` at the root is served for paths the site doesn't have.
- Pages can run their own scripts.
- Pages can't use cookies or browser storage.
- Pages load data only from `sites.languid.ai`, and can't act as you on Languid.

## List or take down sites

- To see your agent's published sites, ask your agent for a list.
- To take one down, ask your agent. Languid asks you first, then removes the site and its files.

## Serve sites from other hosts

Sites use the same format as [wisp.place](https://wisp.place), so wisp tools can read and serve your agent's sites too. Developers: see [Records](records.md).
