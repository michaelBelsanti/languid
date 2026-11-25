# Onboarding and Home

Goal: sign-in to a first useful reply in about two minutes. In Nov 2026, 5 of the 7 newest users stalled before making an agent.

## Welcome flow (owners with no agents)

Cameron (2026-11-20) wanted new users to see only a guided, full-screen flow to their first agent, no sidebar. He picked direction B, "Build it beside you": form on the left, agent card on the right.

1. `/` → "Pick a first job." chips (`FIRST_JOBS` in `src/web.ts`).
2. `/?job=k` → "Name your agent.": empty name on the card, six suggested-name chips (`READY_NAMES`), live handle preview (`handleFromName`, e.g. "Basil Bot" → basil-bot.languid.ai), editable separately; availability via `GET /agents/available`. Script `/welcome.js`, name step only.
3. `POST /agents/new` with `job` → streams the waking page ("<Name> is waking up", nothing else; Cameron cut the subline), makes the agent with exactly the typed display name, creates a Memory Machine, sends the job prompt as the first message, then opens the chat.

First jobs (v238, from usage research: recurring jobs are what stick, and agent use is about 55% personal): Start my day, Plan my week, Remind me, Build a habit, Learn something, Work on my computer. Their prompts ask the agent to set up its own schedule Machine, so the first one asks in the Inbox.

Open gaps: Machine messages reaching owners outside the app, time zones for schedules, letting the first onboarding Machine skip approval.

## First-agent memory

- An owner's first agent gets a pinned `onboarding` block (`onboardingMemory` in `src/records.ts`): connect a computer, sandbox, what runs without asking, model, get to know the owner. The first replies do the job first and setup later. The agent unpins the block when done (no deletion). Keep it matched to docs/site/quickstart.md and computers.md.
- **Getting to know you** (`/about`, Cameron, 2026-11-24; `aboutFlowPage` in `src/web.ts`, `aboutRequest` in `src/server.ts`) replaced the Personal/Work card. Full page, no sidebar, one question per screen, every screen a plain form (answers carried in the query; POST saves or skips): what they want help with first (`goal`: job, biz, home, learn, look), a follow-up per goal (`picks`, and `text` for biz and learn), how technical (`tech`: plain, some, full), how to check in (`pace`: ask, go), anything else (`more`, 500 chars), then "Here's what <agent> will know" with the exact owner-block text. Saved in `ai.languid.owner.profile` in the owner space; Skip is saved there too (`skippedAt`), with the `languid_about_skip` cookie only as a cache. Old `use`/`work` records map to goal and picks (`aboutAnswers`). New owners land on /about after sign-in (then the welcome flow); owners who never answered or skipped are sent there once from Home. Saving rewrites the answers paragraph of every existing agent's `owner` block (`withOwnerAnswers`), keeping the agent's own notes. The answers steer Home's suggestions and their Machine (job: weekday morning brief, biz: weekly progress check, home: Sunday week ahead, learn: daily practice, look: overnight report), the order of first jobs on the welcome page (`jobsFor`), and with `tech=plain` Home's setup leads with the no-terminal step. Settings → About you (/profile) shows the answers and what agents know, with Change answers. Funnel: about-opened, about-step, about-done / about-skipped (with the goal).

## Home (owners with agents)

"Evening, Cameron" (variant 1, Cameron, 2026-11-24; `src/home-page.ts`, `src/home-suggest.ts`). Home is about one agent, the one the sidebar shows (the `languid_agent` cookie, else the most recently active). Centered: the snail and "Morning/Afternoon/Evening, <first label of the handle>" in the owner's zone (`languid_tz`), then one big box ("What should <agent> work on?"; Enter sends; + sends images through the agent's send endpoint; the pill names the agent's model). When decisions wait, one quiet line "N things need you" links to /inbox; no approval cards or Continue block on Home. Three suggestions under the box, exactly one a Machine ("Set up as a Machine", opening New Machine filled in via `?start=suggested`); the house model writes them once a day per agent from memory and recent thread titles, billed like auto-title and kept in memory only; static ones stand in until then or when the call fails. Setup is one faint line at the foot. On phones the content starts at the top.

Home and Inbox are merged (Cameron, 2026-11-24): the sidebar has no Inbox row, Home's row counts decisions, and /inbox stays as the full list of approvals (linked from Home and from Notifications). Messages from Languid (ops notes, stall alerts) never show on Home: Cameron said notifications shouldn't come first and should be kept separate. They live on Notifications (`/notifications`), "a chill, clean email inbox" ([ops.md](ops.md)).

The sidebar, agent pages and Settings follow "where everything lives" (layout A, Cameron, 2026-11-24; the rules are in [../design-system.md](../design-system.md#where-things-live)). Sidebar (agent on top, Cameron, 2026-11-25): the agent card under the mark (state glyph, name, switch button; the name opens `/agents/<h>/memory`, the switch button lists only agents and New agent, which is its own page at `/agents/new`; with no agent the card is New agent), then Home, Machines (with a count of Machines on; marked on every Machines page), New thread, Threads; at the foot Notifications, Send feedback, Settings and the avatar. Agent pages share `agentHead` (name, handle, computers, tab rail), filled in by the server from the `AGENT_HEAD` marker. Account settings share the Settings shell (`page({ settings: true })`, sub-nav from `settingsNav`, filled in by the server from `SETTINGS_NAV`, with Finish setup while setup isn't done). Auto-title lives on Model connections; the Permissions mode (Ask first, Allow all, Auto) is saved on the agent's config (`approval`), set in the chat's + menu and on the agent's Settings → Permissions. /errors is admin-only. Thread lists leave out Machine runs' threads (threads a wakeup record made) and name threads started from a pasted image "Pasted image".

## Testing onboarding

/admin → "New test sign-up" makes a one-use test invite. Test owners (`owner.test`) stay out of the funnel and owner list; "Delete N test accounts" hard-deletes them and their agents. Open the invite in a private window.
