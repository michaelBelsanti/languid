# Copy, docs and voice

## Copy rules (Cameron, 2026-11-19)

- **No contrastive language** ("Yours, not an app's", "X, not Y", "instead of", "rather than") in public copy or UI.
- Don't mention "records" or atproto internals in user-facing copy. atproto is a useful backend nobody cares about. Developer pages (How it works, Turn, Records) may mention records.
- Active voice, addressed to the reader.
- Never call an agent or bot "it"/"its" in anything a person reads (UI, bot messages, emails, CLI, installers, docs): name the agent, say "your agent", or "they". Bot and notification system messages use a neutral system voice with no first person or persona; only the agent's own messages speak as the agent (Cameron, 2026-11-24). `test/copy-lint.test.ts` enforces the common cases. Full rules: docs/design-system.md, Copy (Cameron, 2026-11-24).
- Product name: **Languid**. No "@" on handles in UI chrome, and agent-name headings have no leading @.
- Model spend is **credit**, never "budget".
- Landing: no hero subhead (removed at Cameron's request). The "Own your data" section uses Cameron's verbatim copy; don't edit it.
- UI copy: cut sentences the reader lacks the context to care about.
- README and list links (Cameron, 2026-11-24): put the link on a relevant word or phrase inside the bold lead-in (**[Memory](...) you own.**), never as a trailing link at the end of the item.

## Docs rule

Every page has one intended audience and one purpose. Every piece of text answers only what that reader came for; anything else is cut or becomes a link. No filler, marketing ledes or asides. Before editing a page, name its audience and intent and check each sentence against them. /docs/models is titled "Models"; /docs/mcp is "Languid MCP" (Claude and ChatGPT are only example clients).

Scannable and linked (Cameron, 2026-11-24): short sections, bullets, tables and numbered steps over paragraphs, and every page links each page, setting and concept it names the first time it names it. Link settings as [Settings → Tools](/agent/settings?tab=tools#mcp): `/agent/<page>` sends the reader to the agent they last opened. `test/docs-links.test.ts` fails on any docs link, or /docs link in `src/`, that lands on no page or heading.

Docs structure (Cameron, 2026-11-24): sections Get started, Your agent, Computers and tools, Talk to your agent, Accounts and services, Developers (`DOC_PAGES` in `src/docs.ts`). `/docs` is an Overview that routes to each section; Quick start is `/docs/quickstart`. Pages that name internals (records, DIDs, lexicons) go in Developers.

## What's new

Add an entry for every user-facing change at the top of `NEWS` in `src/news-page.ts` (next `n`, YYYY-MM-DD date). Every entry needs an `href` to a docs section or app page ("all of these need links out", 2026-11-20); if no docs section fits, write one. A test checks docs anchors. Seen state is a browser cookie only.

## Voice and marketing

- The voice source for public copy is Cameron's intro post; ask him for it if you're writing something long.
- Brand energy: playful, open, approachable, low-flash, slow and unobtrusive; the opposite of slick "god machine" AI marketing. The snail is the AI: the tortoise and the hare, but a snail that just keeps working. The passage of time (the sun's path) is a good motif.
- Don't lead with memory ("agents that remember" reads as Letta). Statefulness gets a mention lower down. Don't oversell the atproto angle.
- Leave out "asks before running commands" (table stakes).
- Cameron wants key points agreed before a first paragraph is written.

## Slides

One thing per slide: one sentence of plain, concrete text, a word, a graph or a picture. **Never** add a subtitle or caption line under it ("Please don't ever do those subtitles"). Black (ink) background, paper occasionally for emphasis, in the design system.
