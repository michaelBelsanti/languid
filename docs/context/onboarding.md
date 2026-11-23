# Onboarding and Home

Goal: sign-in to a first useful reply in about two minutes. In Nov 2026, 5 of the 7 newest users stalled before making an agent.

## Welcome flow (owners with no agents)

Cameron (2026-11-20) wanted new users to see only a guided, full-screen flow to their first agent, no sidebar. He picked direction B, "Build it beside you": form on the left, agent card on the right.

1. `/` → "Pick a first job." chips (`FIRST_JOBS` in `src/web.ts`).
2. `/?job=k` → "Name your agent.": empty name on the card, six suggested-name chips (`READY_NAMES`), live handle preview (`handleFromName`, e.g. "Basil Bot" → basil-bot.languid.ai), editable separately; availability via `GET /agents/available`. Script `/welcome.js`, name step only.
3. `POST /agents/new` with `job` → streams the waking page ("<Name> is waking up", nothing else; Cameron cut the subline), makes the agent with exactly the typed display name, creates a Memory keeper Machine, sends the job prompt as the first message, then opens the chat.

First jobs (v238, from usage research: recurring jobs are what stick, and agent use is about 55% personal): Start my day, Plan my week, Remind me, Build a habit, Learn something, Work on my computer. Their prompts ask the agent to set up its own schedule Machine, so the first one asks in the Inbox.

Open gaps: Machine messages reaching owners outside the app, time zones for schedules, letting the first onboarding Machine skip approval.

## First-agent memory

- An owner's first agent gets a pinned `onboarding` block (`onboardingMemory` in `src/records.ts`): connect a computer, sandbox, what runs without asking, model, get to know the owner. The first replies do the job first and setup later. The agent unpins the block when done (no deletion). Keep it matched to docs/site/quickstart.md and computers.md.
- "About you" (Personal/Work, kind of work) lives at /profile and is saved as `ai.languid.owner.profile` in the owner's repo; it seeds new agents' `owner` block. It no longer shows for owners with no agents.

## Home (owners with agents)

"Setup, then today" (direction A, live v245, `src/home-page.ts`): a Setup card (connect this computer, connect your tools, give an agent a job) that hides at 3/3 or via Hide; then Needs you (top approvals), a composer that starts a thread, Continue, Jobs (Machines), Today (24 h runs), and a foot line.

## Testing onboarding

/admin → "New test sign-up" makes a one-use test invite. Test owners (`owner.test`) stay out of the funnel and owner list; "Delete N test accounts" hard-deletes them and their agents. Open the invite in a private window.
