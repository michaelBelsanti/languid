# Foot and shell

The design system for Languid's interface and copy. Read it before you change anything a person sees: a page, a control, an icon, a sentence of UI or docs copy.

The tokens live in `src/web.ts` (`SCALE`, `TOKENS_LIGHT`, `TOKENS_DARK`, `FOOT_AND_SHELL`). Every page shares them, in one stylesheet (`STYLE`) that pages link from `/static/app.<hash>.css` rather than inline (`src/static-css.ts`); a page's own CSS goes inline after it; use the variables, never raw values. The visual reference with live components is [design-system.html](design-system.html) (open it in a browser; also published as the [Foot and shell artifact](https://claude.ai/artifact/PtrhkQKbnw2vQnkG6AkrFd)). Where it and the code differ, this page says which one wins.

## Four rules

1. **The shell is state.** An agent's state is drawn with the snail's shell, never with colour. Idle is the spiral, faint and still. Running turns the whole spiral steadily about its own centre; with reduced motion it stands still. Done is the whole shell. Needs you is the shell with its head up. Failed or stopped is a plain X.
2. **The Inbox means you.** Anything waiting on the owner (an approval request card, the Inbox count, Home's approvals, the message box when the agent is asking) shows the Inbox icon (`ICON_INBOX`, the rail's Inbox), never a question mark (Cameron, 2026-12-10: the question-mark glyph left every approval card). In a list of agents, the one waiting shows its shell with the head up. Neither is ever red.
3. **Ink and paper.** No colour (save the docs' code highlighting), no shadows, no tinted cards, no gradients. Space separates things; hairlines divide rows. The only filled surface is the block under code, commands and diffs.
4. **Fast.** The name is slow; the interface isn't. Every transition is 120ms ease-out or less. Hovers are instant and never change an element's size. Nothing fades, pulses or lingers, with one exception: new chat messages fade in. What arrives in a chat while you watch (a reply, a step, an approval, your own message) rises 4px into place over 200ms ease-out (120ms for your own); nothing in history on load, nothing with reduced motion (Cameron, 2026-12-05). The running spiral is the only loop.

## Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#faf9f6` | `#131210` | Paper: the page. |
| `--fg` | `#1c1a17` | `#ece8e1` | Ink: text, the agent's replies, glyphs, the one filled button. |
| `--ink2` | `#2f2c28` | `#ece8e1` | Body copy and descriptions. In dark it is ink itself (Cameron, 2026-12-08: body text "should be like the color that says Morning, Void"). |
| `--muted` | `#59544d` | `#aba59b` | Meta, times, labels, control outlines. |
| `--faint` | `#7a746b` | `#706b64` | The idle shell. |
| `--line` | `#d6d0c5` | `#3a3631` | Control and field edges. |
| `--hair` | `#e9e5de` | `#2a2724` | Hairlines between rows. |
| `--box` / `--code` | `#f1eee8` | `#1d1b18` | The fill under code and commands, only. |
| `--tint` / `--tint2` | ink at 4% / 7% | ink at 5% / 9% | Hover and current-item backgrounds in nav. |
| `--red` | `#8f2d1f` | `#d98b7a` | Errors only (a failed form, a broken payment). Never agent state. |

Dark ink is near white on warm black (about 15:1), and replies in a chat are full ink, not `--ink2` (Cameron, 2026-12-08: grey reply text was "so dark, it's really hard to read"). The artifact's paper (`#0d0c0a`) is darker than the code's; the code wins. `--green` and `--amber` are legacy names that now resolve to ink: don't use them in new code.

## Type

- **Comfortaa**, regular (400), for headings, page titles, tab labels, the wordmark and agent names (`DISPLAY`).
- **Libre Franklin** for all other text (`SANS`). Both are served from `src/fonts`; Inter remains as a fallback.
- **System monospace** for code (`MONO`).

| Token | Size | Use |
|---|---|---|
| `--t-xs` | 12px | Labels, meta, badges. |
| `--t-sm` | 14px | Controls, nav, help text. |
| `--t-md` | 16px | Reading. |
| `--t-lg` | 18px | Ledes. |
| `--d-sm` · `--d-md` | 20 · 24px | Comfortaa: tabs and agent names; section headings. |
| `--d-lg` · `--d-xl` | 40 · 36–52px | Comfortaa: display numbers; page titles. |

Three weights: `--w-regular` 400, `--w-medium` 500 for labels and emphasis, `--w-strong` 600 for a word or two (500 in dark mode, where 600 glares).

Section labels, table heads and eyebrows: `--t-xs`, medium, uppercase, 0.08em tracking, muted.

## Space, shape, size

- Spacing steps `--s-1` … `--s-7`: 4 · 8 · 12 · 16 · 24 · 32 · 48px. Rows pad `--s-3`; sections open with `--s-7`.
- Chat: the message box grows with its text to five lines, then scrolls, the top line fading once there is more above (Cameron, 2026-12-08).
- Chat: a 40rem column (`body.wide` 43rem with `--s-5` gutters) centered in the space right of the rail; the top bar has no hairline under it, only its paper background (Cameron, 2026-11-24). Turns are `--s-4` apart, with `--s-2` more where the speaker changes; paragraphs and lists `--s-3`. Reactions are `--control-sm` pills `--s-1` apart, `--s-2` under their reply, icons on the text edge. The composer's controls are `--control` tall inside `--s-1` of padding, `--s-3` above it and `--s-5` below. The box is a Field: a 1px `--muted` outline that turns ink while you type, no fill and no fade behind it (Cameron, 2026-11-27).
- Radii: `--r-pill` (999px) for controls, badges and nav items; `--r-block` (12px) for code and diffs; `--r-panel` (18px) for the message box, menus and the owner's own messages.
- Every button, input and select is `--control` (32px) or `--control-sm` (28px) tall, in `--t-sm`. On a touch screen (`pointer:coarse`) the same tokens are 44px and 40px, so every kit control, field, pill and chip is finger-sized with the same radius and alignment; desktop is unchanged (Cameron, 2026-11-30). Size controls with the tokens, never fixed pixels, so they follow.
- On a touch screen (`pointer:coarse`) a control smaller than that (a text button, a switch, a composer pill) keeps its look but gets a finger-sized hit area, from padding and an equal negative margin or an `::after` overlay (2026-11-30).
- Phone pages never widen past the screen: a phone zooms the whole page out to fit. Long names in table cells truncate (`width:100%;max-width:0` on the cell) and code in running text breaks (`overflow-wrap:break-word`). `test/chat-mobile-layout.test.ts` checks `innerWidth` stays the device width.
- A menu with a search box doesn't focus it on a touch screen, so the keyboard stays down until they tap it.
- Strokes: `--hairline` (1px) for dividers and control edges; `--stroke` (1.5px) for icons, glyphs and focus rings.

## Components

Everything in the app is one of these.

- **Control.** A pill at control height with a 1px `--muted` outline, ink on hover. The main action in a place is the one filled pill (ink background, paper text; hover drops opacity to .86). Secondary actions are outlines; the rest are text.
- **Field.** A pill input with a `--muted` outline that turns ink on focus. Focus rings everywhere: 1.5px ink, 3px offset.
- **Row.** Lists and tables: `--s-3` padding, a hairline under each, `--t-md` text with `--t-sm` meta in muted.
- **Label.** The uppercase style above.
- **Segmented control.** One of a few options, side by side: a single pill at control height with one 1px `--muted` outline and 3px inside it (2px at `.sm`). The chosen segment is a filled ink pill, so its curve sits inside the outer one; the others are muted text that turns ink on a `--box` hover. No line between segments and no outline per segment (Cameron, 2026-12-10: Training's "History | File" looked like two buttons glued together). It is `.k-seg` in the shared stylesheet (src/web.ts `SEG_CSS`) and `segmented()` in src/ui-kit.ts; segments are labels around radios, links with `aria-current` or buttons with `aria-pressed`. `.sm` is the small height, `.fill` spreads it across its row, and `--seg-px` / `--seg-fs` tune a segment's padding and text size. Focus ring: 1.5px ink, 2px out. Never draw one per page.
- **Badge.** A 22px pill, 1px line, `--t-xs` text, a gap after what it describes.
- **Block.** Code, commands and diffs: `--code` fill and `--r-block`. Preformatted blocks get a copy button: the copy icon plus the word "Copy", which becomes the check plus "Copied".
- **Code in replies.** A quiet row above the code holds the language when given, Wrap for long lines, and Copy. Wrapping changes only the display. Chat tables span the reading column with small-caps headings, hairlines between rows and the alignment specified in the reply. Wide tables and unwrapped code scroll within the column and take keyboard focus only when they overflow.
- **Tool line.** A folded tool call in the chat is one muted line with no fill: the check (or X, or an empty ring while running), the command in `--t-xs` monospace, then the tool and computer. Opening it shows the call and its output as a Block (Cameron, 2026-11-27). Inside a turn's opened work, each step is two lines: a 4px dot beside its full title in muted, wrapping with no ellipsis, then the tool and computer in `--t-xs` faint under the title, never a chip at the right (Cameron, 2026-12-12).
- **Folded turn.** A turn's calls fold into one line; what the agent says between calls stays out, full ink, between folds, so a turn can have several (Cameron, 2026-12-03: "useful information that was hidden in the work block"). Each fold is one line: the turning shell and what the agent is doing now while it runs ("Waiting for you" while a question is open), then the latest step with the step count. The native desktop app shows the same titles, with no success claim since steps can precede progress or a failure (Cameron, 2026-12-14). The service supplies the reason a reply stopped, shown beside an X. Open, the steps hang off a hairline, the words in `--ink2` a size down. What the agent says after its last call is the reply: full ink, outside the fold, and the only thing with 👍/👎 and copy. The fold stays closed when steps fail; it only counts them (Cameron, 2026-11-27: "Failures happen all the time, it's okay if they hide"). A failed call's line says why; tools with internal names show plain words (Web page, ATProto); a call with no stated intention shows what it does (the command, the address, the methods a script calls). An answered question leaves the log, and its call's line says "you allowed" or "you denied" (Cameron, 2026-11-27, "C").
- **Glyph.** Shell states, the Inbox icon, check, X and the icon set.

Tabs are Comfortaa labels over a hairline rail; the chosen tab gets a 2px ink underline. On a phone the rail scrolls sideways; it never wraps. Switches are a thin pill with a round knob.

## Where things live

Everything is sorted by whom it's about: you, your agent, or Languid (Cameron, 2026-11-24, "layout A").

- **Rail**, on every app page (Cameron, "Rail + Trail": the chat 2026-12-05, every page 2026-12-07): a 64px column of 40px icon buttons (76px on Mac for the window controls), the current one on `--tint2`. **Show labels** at the top of the bottom group opens the column to 192px on desktop and web (Cameron, 2026-12-15). The icons stay put; names appear beside them and counts move to the right. **Hide labels** restores the icons alone. Remember the choice locally. Top to bottom: the snail (the only one on the screen), Home, Inbox (a count of what waits on the owner and unread Updates), then the current agent's pages (2026-12-16: the rail holds them, no tab row): Threads (⌘K and the chat header's search stay the palette, Cameron 2026-12-09), Memory, Routines, Evals (Apps is a row of the agent's Settings); then Bluesky (the owner's own account, `/bluesky`, 2026-12-14), Training (some accounts), the agent's groups, and Analytics once the owner has a project; at the foot Settings (with What's new's dot) and the account icon, whose menu holds the credit, Send feedback, Docs and Source, then switch account, add an account, sign out. With no agent, a New agent circle sits under the snail. No agent circle otherwise: the agent is named once, in the header (Cameron, 2026-12-08: two avatar cells for one account was confusing). On a phone the rail is the sheet the menu button opens, each button named.
- **Page header**: 64px, the page's name and its actions at the right, no sentences. On an agent's pages and Home it starts with the **agent switcher**: the agent's name in Comfortaa and a caret, no avatar (Cameron, 2026-12-08), opening only agents, Needs you on one that waits, then New agent; a slash, then the page's name. A gear at the right of an agent page's header (and among the chat header's actions) opens the agent's Settings (2026-12-16). On the chat it's agent switcher / thread (which opens the thread's menu), ⌘K Threads, the details toggle and New thread; on a phone the thread's title sits over the switcher. Account pages (Inbox, Settings) have no switcher.
- **An agent's page** has no head or tab row of its own (2026-12-16): its pages are in the rail and the header names the agent. A page with views of itself puts a segmented control of links under its heading (Threads | Runs, Inbox's Waiting | Updates). Deeper pages add a small trail and a title. No footer link rows.
- **The ladder** (Cameron, 2026-12-16: owners have one agent or thousands). You (`/settings/…`) → Agents (`/agents`, a table: search, filters for state, model and group, sortable columns, 100 rows a page, a bulk bar for Change model, Pause, Resume and Add to group; everything else in bulk, and anything that deletes, is the CLI's) → one agent (`/agents/<a>/settings`, an index: a row per section with its current value) → one thing (the section's own page, saving back to the index). Never a row of agent pills, a list of agents in a nav, or a page with one form per agent. Account pages that span agents use an Agent column and a Filter by agent box. A page that acts on one agent uses the current one. The header's switcher has a search, the eight most recent agents and All agents; the Messenger column draws at most 50 rows. Setup instructions go at the top of a page, then its list.
- **Settings** (`/settings`) is one page for the account, with a sub-nav in groups: Account, Connections, Money, Languid. Existing addresses (`/usage`, `/billing`, `/computers`, …) render inside it. On a computer the groups are a column at the left of the page, beside the rail; on a phone they sit over the page as a sideways pill rail (2026-12-07).
- **The account button** shows Profile. The account menu's rows show each account's profile picture over its initial (the initial shows when there's none or it fails, never a broken image). Pictures come from this service at `/avatar/<did>?v=<cid>` (src/avatars.ts): looked up on the account's own PDS, kept on disk so deploys don't drop them, served immutable. Agents get no picture anywhere.
- The top bar names the page and nothing else.

## Page patterns

Settings and app pages are lists to scan. Each fact gets a row; words go only where a row needs them. If a page reads like a paragraph, turn it into rows. The pieces live in `src/ui-kit.ts` (`KIT_CSS`, `tag()`, `section()`, `kv()`, `notice()`); build new pages from them.

- **Head.** The title and the page's own actions on the right; under the title, at most one muted line of facts (a status, an OS, a count), never a sentence explaining the page. A crumb above it on detail pages.
- **No explaining.** A sentence that says how something works is a placeholder for UI: a tag, a value, a link, a label, a count or an empty state. Show the meaning that way or cut the sentence ([copy.md](context/copy.md#the-front-page-and-quiet-pages)).
- **One row of tabs on a phone.** A page's own sections become a pill menu that names the current section and lists the rest (2026-11-30). Agent Settings is one page in groups (Model, Profile, Instructions, Threads, Computers, Tools, Permissions, Advanced) with an index column at the left that marks the group in view; on a phone the index is that pill menu (Cameron, 2026-12-09, direction A).
- **Section.** A small uppercase label with an optional link or note at its right end. No intro paragraphs; one muted tip under the list if needed.
- **List row.** Hairlines between rows, 56px tall: an initial or icon, a title, one muted line under it, meta on the right, then a chevron when the row opens something. The whole row is one link. Empty lists say so in one short line.
- **Label/value list.** A 10rem muted label and its value; a value can hold a small inline form. Stacks on phones.
- **Status tag.** A small pill with a shape: a filled dot for on, a ring for off, a cross in red text for broken. Never colour alone. Show a tag only when the state needs the owner; a healthy row needs none. The exception is a list whose rows are mostly about presence (Computers): there Online gets its own on tag, so online and offline rows line up.
- **Next step.** One ink-outlined box with one line and its filled button, for the single thing the owner should do next (link an account, sign in).
- **Option tiles.** Two ways to do one thing, side by side, each with a Comfortaa title, one line and its control. A lone option has no tile around it. Setup steps never sit in a bordered box (Cameron, 2026-11-26).
- **A form gets its own page.** A row's Connect, Add or Edit links to a page of its own (`/settings/models/claude`, `/settings/models/own-server/<id>`) with a crumb back, the form, its filled button and Cancel; saving returns to the list, and an error stays on that page. Never unfold a connect or add form inside a list (Cameron, 2026-12-10: "This should not open an accordion, it should be a separate page. Progressive disclosure!").
- **Fold-away steps.** Setup that most people skip sits in a `<details>`, as numbered steps with a short form at the end.
- **Notice.** One sentence in a hairline chip that hugs it (`--r-panel`), the check in front. An error gets the X and red text and edge. One shared rule in `src/web.ts` styles every `p.notice`, `p.error` and kit `notice()`; pages set only its margin (Cameron, 2026-12-03, replacing the left border). What an action just did (a redirect's `?done=`, `?error=` or `?deleted=`) is a **toast** (`toast()` in `src/web.ts`), not a notice above the page (Cameron, 2026-12-09): the same chip on paper, bottom right, bottom centre on a phone, above a docked composer, with a close button. A success goes after 6 seconds (held while hovered or focused); an error, or one with a control in it (Undo), stays until closed. No countdown bar. forms.js stacks them and takes the parameter out of the address. Kit `notice()` stays for states that belong on the page (a read failed, a run failed).
- **Actions stay in place** (Cameron, 2026-12-16: toggles and buttons reloaded the page and jumped to the top "all over the place"). forms.js posts every same-origin POST form with fetch; the service answers its redirect as `204` + `x-languid-location` (`src/inplace.ts`), and a redirect back to the same page swaps `<main>` keeping scroll, open `<details id>`, focus and toasts. A redirect elsewhere goes there. A page script marked `data-rerun` runs again on the new `<main>` (it must undo its own window and document listeners first: memory, notifications, the grader editor, labels). A card that runs its own script keeps its old copy (its `<script>` must sit in an element with an id). Any other page script can take the refresh from the cancelable `languid:inplace` event (detail: the form and the fetched page); unhandled, the page reloads at the same scroll. A page script that finishes something itself refreshes with `languidRefresh(address)` (push notifications' Turn on and Turn off here). The chat page has no forms.js: its margin's Turn on posts by fetch with `x-languid-inplace` and asks for the grades again. The rail's counts and the toasts follow either way. `data-navigate` on a form opts it out. Handlers stay plain post-then-303.
- **Activity log.** Time, then what happened. Errors alone use red text.
- **Danger.** Remove and unlink sit last, under a hairline, as a quiet text button.
- **Row actions.** At the row's right end, on one line: quiet text actions first, the main one last, so the main action is always in the same place (`.k-do` in `src/ui-kit.ts`). A confirm replaces the row's line and actions in place: the question, then Cancel (or Keep), then the action (`.k-ask`, `data-ask`/`data-cancel`). Never Delete before Cancel (Cameron, 2026-11-26: "buttons here are inconsistently placed").
- **Control rows.** A pill beside a field is the field's height (`--control`), never the small height.
- **Remove and delete** (Cameron, 2026-11-26): quiet text (`k-quiet`) wherever they appear. The last step of a delete, after the question, is the one red filled button (`k-danger-go`). Red is never an outline.
- **One title per page** (Cameron, 2026-11-26): a page heading that says what the top bar says is the title on a computer (the top bar's name hides), and the top bar's name is the title on a phone (the heading stays for screen readers). `page()` marks it (`h1.dup`, `.app-top.titled`). Page titles are one size, `--d-lg`.
- **Sub-nav.** Sections inside a page (account Settings, an agent's Settings) are pills, never a second underlined rail. A rail that scrolls sideways shows the current item and fades at an edge with more past it.
- **Pages across agents** (Cameron, 2026-12-16: owners may have thousands of agents): an account page that spans agents (Usage, the Inbox) names each row's agent (an Agent column on Usage, with the handle under the name) and filters with one search box, "Filter by agent" (`agentFilter` in `src/ui-kit.ts`, a GET `?agent=` matched on name, handle and display name, filtered on the service). Never a row of agent pills or a menu that lists every agent.
- **One composer** (Cameron, 2026-11-26; the desktop app's shape on the web too, 2026-12-14): Home, the chat and the desktop app use the same box: one row in a `--tint2` box with no border and a 24px radius, + at the left, the text growing to five lines, then Mic and Send. + and Mic are bare 32px icons, a soft round tint on hover. Send is a filled text pill that shows only when there's something to send; while a run goes and the box is empty, an outlined Stop pill takes its place. Images wait above the box as 56px thumbnails. Nothing sits under the box: + opens Add image, then the model, the computer (in a chat, when the owner has computers) and permissions, each opening its own menu.
- **Native desktop composer** (Cameron, 2026-12-13): a quiet `--tint2` pill, + at the left, mic at the right. Show Send only when the draft has nonblank text. No settings row. Model and permissions live in the header’s agent menu.
- **Docs steps.** A numbered list in the docs is a sequence, drawn by `article.docs>ol` in `src/web.ts`: each number in a hairline ring in Comfortaa, a short drop with one small loop under it and then a hairline down to the next ring, the step's first line on the ring's centre, and its commands at full text width under it. Write steps as a plain Markdown numbered list; use one only for a real sequence.
- **Docs tables.** No frame: a small-caps head and hairlines between rows, the first column in ink and as narrow as it can be. On a phone each row folds (`src/docs.ts` picks how): three columns with a short last one (option, what it does, example) put the option and example on one line and the description under them; two columns with a short first one stay side by side; anything else stacks its cells.

One filled button per page.

## Icons

**Navigation** (Cameron, 2026-12-13): the whole snail links to the site. Home uses Hearth, Inbox uses Letter, Threads uses Loop, Memory uses Fold, Routines uses Return, Settings uses Cog and Account uses Profile. Keep the same paths in the rail, phone menu, search and native apps. The same envelope marks approvals.

Drawn for Languid on a 24px grid: monoline, 1.5px round strokes and joins, `currentColor`, no fills except dots (`ICON_NAV` and `icon()` in `src/web.ts`). Show them at 16, 20 or 24px. Draw new icons in the same hand; don't pull in an icon library. Keep the shell for agent state.

## The logo

- The snail is one line: a spiral shell, a foot and two stalks. It has **no tail**; never draw it back in.
- Use the mark whole, at its own weight (stroke 14% of its height, `stroke-width="5.5"` on the 64 grid). Never cut it up for decoration; only the shell and the raised head are used as glyphs.
- Lockup: snail, then "Languid" in Comfortaa regular. The snail is 0.75 of the font size, sits on the baseline, with a gap of half its height. Snail first, always.
- Clear space: the snail's height on every side. Smallest lockup 15px type; below that, the snail alone, down to 12px.
- Ink on paper or paper on ink. No outlines, shadows, gradients or tints.

## Naming and chrome

- The product is **Languid**, capital L, in all UI and copy; never "languid.ai" or "languid". Handles and URLs keep the domain.
- No "@" before handles in UI chrome, and no leading "@" on agent name headings.
- Agent names are set in Comfortaa.

## Copy

- Active voice, addressed to the reader ("you", "your agent").
- Never call an agent or a bot "it" or "its", anywhere a person reads: pages, settings, bot messages, emails, notifications, the CLI, installers and docs. Use the agent's name or handle where the page knows it ("Where Scout may run commands"), "your agent" where it doesn't, and "they" when a pronoun reads better.
- Bot and notification system messages use a neutral system voice: no first person, no persona ("Linked to scout.", "Link expired. Make a new one at …"). Only the agent's own messages speak as the agent (Cameron, 2026-11-24).
- `test/copy-lint.test.ts` fails on the common slips ("it answers", "its owner", "send it a message"). Fix the copy; don't widen the exceptions.
- Plain, short sentences. Headings and labels are ordinary words a person would say ("Chats", "Answering a mention"), never stilted status phrases ("Where it talks").
- Notices say what changed in a full sentence ("Saved. New threads use scout."), never "Saved: it's …".
- No contrastive constructions ("X, not Y", "Yours, not an app's").
- Don't mention records, atproto, PDSes, DIDs, lexicons or other internals in user-facing copy. They are the backend; nobody came for them.
- Cut every sentence the reader lacks the context to care about. No filler.
- Product updates get an entry on the What's new page (`src/news-page.ts`).

## Docs

Every page has one intended reader and one purpose. Each piece of text answers only what that reader came for; link out for anything else.

**The docs shell** ("Classic", Cameron, 2026-12-05; `docsPage` in `src/docs.ts`, `DOCS_CSS` in `src/web.ts`):

- One bar across the top: the mark ("Languid docs", the page's only snail) over a 264px sidebar, then Search (⌘K), Markdown, and the one filled pill into the app. No tabs or breadcrumb; the section name sits small above the page title.
- The sidebar opens with the products (**Languid** and **Analytics**), Comfortaa pill rows, the current one tinted, a hairline under the pair (Cameron, 2026-12-10, direction D). Under it, the current product's pages under small-caps section labels; the current page is the tinted pill. Previous and Next stay within the current product.
- The page reads in a column of about 660px. "On this page" sits at the right from 1200px, the section in view in ink with a dot. Previous and Next close every page.
- Text is ink. The paragraph under the title is body text, not gray (Cameron, 2026-12-08: the gray lede was "really ugly"). Links are ink with a `--faint` underline, which turns ink on hover (Cameron, 2026-12-08: `--line` underlines were too dark to see).
- Code sits on the code fill with no border. The docs are the one place code takes colour (`--syn-k` lilac for flags and keywords, `--syn-s` clay for strings, the command in ink); a one-line shell command shows a faint `$` that Copy leaves out.
- Search (⌘K, Ctrl+K or /) finds pages, headings and `languid` commands from `/docs/search.json`; Enter on a command copies it.
- A link to another docs page opens it in place (docs.js swaps the page, its sections and the sidebar's marks, and pushes the address): the sidebar keeps its scroll, Back and Forward work the same way, and a full load puts the sidebar back where it was left (Cameron, 2026-12-16: a click reloaded the page and sent the sidebar to the top).
- On a phone the bar is menu, mark and search; the products and pages are a sheet, the sections a row under the bar, and nothing sticks.

## Slides

One thing per slide, in one sentence of plain text. No subtitles or secondary lines. Black background, paper for emphasis, set in Foot and shell.

## Left out on purpose

- **No cards.** Panels, tiles and shadows go; space separates things. (Some older settings pages still use bordered cards; replace them when you touch those pages.)
- **No colour for state.** The shell, the Inbox icon, the check and the X replace green, amber and red, and read the same in both themes.
- **No snail decoration.** The mark appears whole, as the logo or an empty state.
- **No slow motion.** Changes land in 120ms. New chat messages fading in is the one exception (see Fast).
- **No time pressure.** No elapsed timers, countdowns or "worked for 1m 12s" on agent work. Say what the agent is doing, never how long it's taking (Cameron, 2026-11-27: "We never add time pressure").
