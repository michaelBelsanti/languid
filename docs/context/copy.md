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

## Docs style guide

Cameron, 2026-11-26: "All documentation has to be extremely clear." A reader who skims one heading and its first sentence must come away with the right answer. These rules adapt the [Google](https://developers.google.com/style) and [Microsoft](https://learn.microsoft.com/style-guide/) developer style guides and [Diátaxis](https://diataxis.fr) to Languid. The copy rules above still apply to every docs page.

### Before you write

- **Name the reader and the job.** Each page is one Diátaxis type: a *tutorial* (Quick start, Windows: one guided path), a *how-to* (most pages: get a task done), *reference* (Commands, Records, API tables: look something up) or *explanation* (How it works, A turn: understand why). Don't mix them on one page: link out instead.
- **Answer the reader's real question.** Write down what they would type into a search box ("who can see the files my agent reads?") and make sure the page answers it in plain words near the top of a section.

### Headings

- **A heading says what the section answers or lets you do, on its own.** Someone reading only the table of contents must know what is there. Use a task ("Add another computer", "Cancel a cloud subscription") or the reader's question in statement form ("Who can read what your agents do"). Never a bare noun that could mean several things ("Settings", "Privacy", "Cost", "Limits", "Auto") or a vague phrase whose subject is missing ("What gets saved": saved where, by whom, and why would I care?).
- Name the feature as the UI does, and add what it does when the name alone doesn't say: "Let a model approve safe calls (Auto)".
- Sentence case, no ending punctuation, no "the" at the start unless needed, no links in headings.
- Renaming a heading changes its anchor. Fix every link to it: `just test test/docs-links.test.ts` lists the broken ones in the docs and in `src/`.

### Sentences and paragraphs

- **Subject and consequence first.** Lead with who does what and what it means for the reader, then the detail. "Languid keeps a copy of every command your agent runs, and Languid can read it" beats "Your agent's private space, shared only with you, saves every tool call."
- **Say who.** Avoid agentless passives ("is saved", "is sent", "gets checked") unless the actor truly doesn't matter. Name Languid, your agent, your computer, the runner, or the model provider.
- **Say where.** When something is stored or sent, name the place (your agent's private space, your computer, the model provider) and who can read it there.
- **Spell out risk plainly.** If a setting can expose data or cost money, the first sentence says so, and the next says what to do about it.
- **Define a term the first time a page uses it**, in the same sentence or the next: "the runner, a small program Languid installs on your computer". Use one name per thing across all pages (credit, not budget; computer, not machine or node; thread, not conversation or chat session). A Languid feature name (Routine, Standard, Auto, pi) is defined or linked on first use on every page.
- **One idea per paragraph**, two or three sentences at most. Short sentences: aim for under 25 words. Cut asides in parentheses unless they define something.
- **Concrete over abstract.** Use the real number, path, button label or command: "sleeps after 5 idle minutes", **Pause**, `~/.languid/mcp.json`.
- Present tense, second person ("you"), active voice. Avoid "simply", "just", "easy", "please", and "may" when you mean "can".

### Clear sentences (Cameron, 2026-12-11)

Cameron found the docs "a little unclear" and approved a writing-style pass. These rules apply to every docs page.

- **One claim per sentence, under 20 words.** Split sentences that stack clauses with commas and "and".
- **Say what happens and where, not what it feels like.** Replace vague phrases ("keeps working when you close the tab", "wake up on their own", "remember you") with the mechanism: "keeps working on Languid's servers after you close the browser", "a routine sends your agent a message on a schedule", "keeps notes about you in memory files".
- **Open each section with one real example** (a real routine message, command or request) before the rules.
- **Put the task before any tour of the screen** (where buttons are, what switches do).
- **Put edge cases at the end of a section** under their own heading, or cut them.

### Plain words (Cameron, 2026-11-26)

Cameron has corrected jargon in the docs many times ("'It refuses' is also jargon … the docs are littered with garbage like that"). He doesn't want a linter for this; the writer is responsible. Every sentence a person reads, in the docs or the app, must pass this section, developer pages included.

**Say what happens, then what the reader does.** Describe the outcome the reader sees, in the words they'd use to describe it to a friend. If something doesn't work, say what doesn't happen and what to do about it.

**Software doesn't have feelings or intentions.** Don't give Languid, a server, a client, a rule or a model human verbs: *refuses*, *declines*, *insists*, *hears*, *is told*, *wants*, *knows*, *complains*, *is happy to*. Say what actually happens: the command doesn't run, the request fails with an error, the message isn't sent. (Your agent is the exception: agents do think, decide and answer, and are "they".)

**Use the reader's words, never ours.** Words from the code, the protocol or the AI field don't appear in user copy: *classifier*, *procedure*, *query* (as an API term), *record*, *lexicon*, *DID*, *PDS*, *XRPC*, *payload*, *invoke*, *instantiate*, *idempotent*, *endpoint*, *scope*, *truncated*, *cache*, *surface*, *tool call*, *run* (as a noun, without defining it), *context* (say "what the model can read at once"), *token* (say "sign-in key", or define it). On Developers pages, a protocol term may appear when the reader has to type it (a header name, a method path), and is explained in plain words the first time.

**State facts** (Cameron, 2026-11-27: "'What they think with' is more garbage doc slop"). Describe what a thing is or does in concrete terms: names, numbers, places. No cute or poetic phrasing about agents or features ("what they think with", "what they keep across threads", "work they do on their own", "the brain behind"). Agents may be "they", but a description still states facts: "Model: Inkling, or your ChatGPT, Grok, Claude or OpenRouter account"; "Memory: text blocks your agent reads and edits"; "Routines: your agent starts on a schedule or when something changes".

**Overviews stay plain and linear** (Cameron, 2026-11-27: the card-grid Overview was "too flashy"). A page that introduces the product reads top to bottom in short sections with plain headings and links out. No card grids, maps or decoration on docs pages unless they explain something words can't.

**Name the thing, not the category.** "Commands, file edits and screenshots" beats "tool calls". "The model that checks each action" beats "a classifier".

| Before (don't) | After (do) |
| --- | --- |
| Languid MCP refuses tool calls that need an approval answered. | From an MCP client, actions that need your OK don't run. Allow them ahead of time in Languid, or use Languid itself. |
| `languid run` refuses `bash`, `edit` and `write` unless you add `--yes`. | `languid run` can't stop to ask you, so commands and file changes don't run unless you add `--yes`. |
| A small classifier model approves calls that can be undone. | A small AI model checks each action, and lets it run when it can be undone and matches what you asked for. |
| Methods are XRPC paths under `/xrpc/`: GET for queries, POST with JSON for procedures. | Each method is a URL under `/xrpc/`. Methods that only read use GET; methods that change something use POST with a JSON body. |
| The call is refused, and your agent is told. | The command doesn't run. Your agent sees that you said no. |
| If OpenAI refuses, turn on device code authorization. | If OpenAI shows an error, turn on device code authorization. |
| A server hears you dismissed it. | Languid tells the server you dismissed it. |
| What gets saved | Who can read what your agents do on a computer |
| The bot hears only DMs and mentions | The bot answers DMs and mentions only |
| Model: what they think with | Model: Inkling, or your ChatGPT, Grok, Claude or OpenRouter account |
| Languid is an open agent platform. Each agent you make has a name, a memory and a model, keeps everything in your own account, and keeps working when you close the tab. | Languid runs AI agents that work for you in the background. Each agent has a name, a memory and a model you choose. Languid stores their threads and memory in your own account. Agents keep working on Languid's servers after you close the browser. |
| A routine is a message your agent gets on its own, at a time you choose or when something changes. Your agent reads the message and does their usual work, in a thread of their own, with no one chatting. | A routine sends your agent a message on a schedule, when something changes, or when another service sends a request to its link. For example: every day at 8:00, "Summarize what changed in my notes since yesterday." Your agent answers in a new thread. |
| An agent is an AI assistant with an account and handle of their own, like `scout.languid.ai`, and a memory that carries across every conversation. You can reach the same agent, with the same memory and settings, from pi (the terminal chat), the browser chat, Discord, Telegram and `languid run`. | An agent is an AI assistant with their own handle, such as `scout.languid.ai`. Your agent keeps one memory across all threads. You can talk to the same agent in the browser, a terminal, Discord or Telegram. |

### Before you ship any copy

Read every changed sentence once, slowly, as a new user who has never seen the code, and check:

1. **Could a new user explain this sentence back to you?** If a word would need explaining, replace it or define it right there.
2. **Does it say what the reader sees and what they should do?** Not what the code does internally.
3. **Does any software "refuse", "decline", "hear", "insist", "want" or "know"?** Rewrite it as what happens.
4. **Is there a word from the code, the protocol or AI research?** (See the list above.) Replace it.
5. **Does every heading make sense alone in the table of contents?**
6. **Is the subject named?** No "is saved", "is sent" without saying by whom and where.
7. **Is any description a metaphor instead of a fact?** Replace it with what the thing is.
8. **Is the agent ever "it"?** Use their name, "your agent" or "they".
9. **Is there a contrast ("X, not Y", "instead of", "rather than")?** Say the positive thing only.

If a sentence fails any check, rewrite it before you commit. When Cameron corrects a phrase, add it to the before/after table.

### Steps and lists

- Steps go in a numbered list, one action per step, in the order the reader does them. Start each step with the verb, and put where before what: "On [Billing](/billing), choose **Cancel**."
- Put prerequisites ("You need:") before the first step, and the result ("Your agent can now…") after the last.
- Use bullets for unordered facts and tables for anything compared along the same columns. Keep list items parallel in grammar.
- UI labels are **bold**, exactly as the UI spells them. Commands, paths, flags and values are `code`.
- A warning is a `>` quote placed before the step it applies to, never after.

### Links and checks

- Link each page, setting and concept the first time a page names it. Put the link on the words that name it, never "click here" or a bare URL.
- Developer-only internals (records, DIDs, lexicons, XRPC) stay on the Developers pages.
- `test/docs-links.test.ts` must pass. Read the rendered page at phone width after a big edit.

### Overview and landing pages (Cameron, 2026-11-27)

These apply to /docs and every other page that introduces a product or a tab. They come from a [survey of docs front pages](https://claude.ai/artifact/AZhyST51MoqsY7PQQeEpbC) modeled on Modal, Cloudflare Workers, Bun, Obsidian Help and Linear's Concepts page.

- **Open with one sentence that says what the thing is.** "Languid runs AI agents for you." Nothing else shares the first paragraph except, at most, one more sentence of the same kind.
- **List capabilities as one short list of verbs.** Four or five bullets, one line each, each linking the page that explains it, with the link on the verb phrase.
- **Let order carry meaning.** Number steps in the order a new reader does them. When a page explains several concepts, order them so each builds on the last.
- **Keep reference facts off overview pages.** Limits, prices, model names and provider lists live one click down, on the page that owns them.
- **Fit on one screen.** An overview ends within about 800 px at desktop width and hands off with a single Next link. A page that short gets no in-page headings in the sidebar (the sidebar lists a page's headings only when it has two or more).
- **No decoration.** No hero, illustration, icon grid, card grid or logo wall. Plain headings, bullets and numbered lists.

Every docs page starts like an overview: its first sentence says what the page's subject is or does, and its first screen tells the reader whether they are on the right page.

### Every page

Every page has one intended audience and one purpose. Every piece of text answers only what that reader came for; anything else is cut or becomes a link. No filler, marketing ledes or asides. Before editing a page, name its audience and intent and check each sentence against them. /docs/models is titled "Models"; /docs/mcp is "Languid MCP" (Claude and ChatGPT are only example clients).

Scannable and linked (Cameron, 2026-11-24): short sections, bullets, tables and numbered steps over paragraphs, and every page links each page, setting and concept it names the first time it names it. Link settings as [Settings → Tools](/agent/settings?tab=tools#mcp): `/agent/<page>` sends the reader to the agent they last opened. `test/docs-links.test.ts` fails on any docs link, or /docs link in `src/`, that lands on no page or heading.

Docs structure (Cameron, 2026-11-24): sections Get started, Your agent, Computers and tools, Talk to your agent, Accounts and services, Services (one page per standalone service, Cameron 2026-11-27), Developers (`DOC_PAGES` in `src/docs.ts`). `/docs` is a one-screen Overview: what Languid is, what your agent can do, and four steps to get started (see Overview and landing pages above); Quick start is `/docs/quickstart`. Pages that name internals (records, DIDs, lexicons) go in Developers.

## What's new

Add an entry for every user-facing change at the top of `NEWS` in `src/news-page.ts` (next `n`, YYYY-MM-DD date). Every entry needs an `href` to a docs section or app page ("all of these need links out", 2026-11-20); if no docs section fits, write one. A test checks docs anchors. Seen state is a browser cookie only.

## The front page and quiet pages

Cameron, 2026-12-01, on the Atmosphere sign-in ("too loud and ugly"):

- **No atproto on the front page; name Bluesky and the Atmosphere at sign-in only.** People don't know what atproto is. The headline and lede say what Languid does for the person ("Your agent, everywhere.", "AI at a human pace"). The sign-in box names the account people already have (Cameron, 2026-12-11, after the launch post: make it clear any Bluesky account already works): the label "Sign in with your Bluesky or Atmosphere account" and the placeholder `you.bsky.social`. Never PDS, DID or records there.
- **Keep pages quiet.** No helper text under fields, no shadow text explaining what a control does. A handle field and its button need nothing else; extra paths (a server address, another host) work without being announced.
- **Don't add UI text when changing a page.** Cut text rather than pile it on. A new path gets one plain control (a secondary button), not a sentence and a disclosure.
- **No explanatory sentences where UI can show it** (Cameron, 2026-12-01: "Each run works in a thread of its own while you're away" on Machines, now Routines, was "meaningless copy"). Treat any sentence that explains how something works as a placeholder: work out what it means, then show it with a status tag, a last-run or next-run value, a link to the thing, a label, a count or an empty state with one action, or delete it. Page heads get no subtitle that restates the title. Don't replace prose with other prose. Keep short sentences that state a cost or a risk the reader must see before acting.
- **Fix what you find on any page you touch** (Cameron, 2026-12-04, on Settings → Tools: "every page is just littered with this shit"). Helper sentences that describe what you're supposed to know ("None yet.", "Run `languid mcp add` … on a computer. Keys stay there.", "Your agents act as you there.") read as the model not knowing how to design the element. When you change a page, sweep the whole page, not only your part: take the concept each such sentence carries and express it with standard UI (labels, structure, values, a command block with a Copy button, an empty state), or delete it. Don't leave one for later.

## Voice and marketing

- The voice source for public copy is Cameron's intro post; ask him for it if you're writing something long.
- Brand energy: playful, open, approachable, low-flash, slow and unobtrusive; the opposite of slick "god machine" AI marketing. The snail is the AI: the tortoise and the hare, but a snail that just keeps working. The passage of time (the sun's path) is a good motif.
- Don't lead with memory ("agents that remember" reads as Letta). Statefulness gets a mention lower down. Don't oversell the atproto angle.
- Leave out "asks before running commands" (table stakes).
- Cameron wants key points agreed before a first paragraph is written.

## Slides

One thing per slide: one sentence of plain, concrete text, a word, a graph or a picture. **Never** add a subtitle or caption line under it ("Please don't ever do those subtitles"). Black (ink) background, paper occasionally for emphasis, in the design system.
