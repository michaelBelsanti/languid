# Project context

What Cameron (Languid's only maintainer) has decided, how he wants work done, and where things stand. It was written down by his coding agents as they worked; read it before starting a task so you don't re-ask settled questions or undo decisions.

Code and git history are the ground truth for *how* things work. These pages hold what code can't tell you: rules, decisions, the reasons behind them, and open threads. If a page disagrees with the code, trust the code and fix the page. If a page disagrees with something Cameron says now, Cameron wins: update the page.

## Pages

| Page | Read it when |
| --- | --- |
| [rules.md](rules.md) | Always. How to work in this repo: velocity, git, checks, deploys, money, secrets, showing results. |
| [architecture.md](architecture.md) | Touching data, storage, privacy, infra, the harness or the PDS, or anything a restart or deploy can break (files, shutdown, run recovery, integrations). |
| [spaces-compat.md](spaces-compat.md) | Bumping the PDS image, calling a Spaces method, or preparing for the Spaces beta. |
| [product.md](product.md) | Changing features: models and credit, tasks, routines, approvals, search, notifications, voice, inference API. |
| [onboarding.md](onboarding.md) | Changing sign-up, the welcome flow, Home or first-agent setup. |
| [analytics-dx.md](analytics-dx.md) | Changing Languid Analytics, product analytics for owners' apps (projects, capture API, browser script, the Languid Analytics docs pages): what mirrors PostHog and what differs. |
| [ops.md](ops.md) | Logging, telemetry, feedback, admin pages, problem reports, health. |
| [inbox.md](inbox.md) | Changing inbox messages: private messages through Spaces, who wakes the agent, dm_send and inbox_read. |
| [inbound.md](inbound.md) | Changing Discord, Telegram, Colibri or Tangled: the shared inbound path (access, guest limits, rendering, routing, approval buttons) and what's left to move. |
| [git.md](git.md) | Agents and git (knotless): the decision to go through knotless's own service, and how an agent can sign in. |
| [annotation.md](annotation.md) | Changing labels (annotation): tasks, items and answers people give an agent's replies, and what reads them (judge validation). |
| [computers.md](computers.md) | Desktop apps, the runner, Linux/Windows/Mac trays, connecting computers. |
| [copy.md](copy.md) | Writing any user-facing text: UI, docs, What's new, README, slides, marketing. |
| [brand.md](brand.md) | Logo, illustrations, social images. The design system itself is in [../design-system.md](../design-system.md). |
| [runbook.md](runbook.md) | Running checks, load tests, the dev stack, Modal, secrets. |
| [features.json](features.json) | Finding a page's code, test and `just see` seed. Made from the route table by `just features`. |
| [research.md](research.md) | Before researching something: earlier findings and decisions not yet made. |

This page is the one index of the internal docs.

## Other docs

| Page | Read it when |
| --- | --- |
| [../design.md](../design.md) | You need how Languid works: principles, accounts and Spaces, records, the service, context, memory, scripts, runners, how the code fits together. |
| [../decisions.md](../decisions.md) | You wonder why something is the way it is, or are about to change a past choice. Newest first. |
| [../development.md](../development.md) | Running Languid from a checkout: install, the dev stack, checks, the CLI, signing in, computers, permissions, client releases. |
| [../work.md](../work.md) | Changing how runs resume, step, lease or run on Modal workers (work items, remote steps and jobs, the work index). |
| [../agents.md](../agents.md) | Changing tasks: `task`, task threads and how a finished task wakes its thread. |
| [../routines.md](../routines.md) | Changing routines or the wakeup layer under them. |
| [../evals.md](../evals.md) | Changing evals, the examiner, the sleep-time pass, episodes or training data. Also the Evals for developers docs page. |
| [../eval-import.md](../eval-import.md) | Adding an importer for outside eval packs (Hugging Face, Inspect, lm-eval, BFCL, Julia code packs, live environments): the survey, the adapter interface and the order. |
| [../factory.md](../factory.md) | Running or changing the product factory (`just factory`): agents building a small product from a spec. |
| [../connectors.md](../connectors.md) | Connecting a new outside app. A 2026-11-14 proposal, partly built: each section says what exists. |
| [../skills.md](../skills.md) | Changing how runners find Agent Skills in `~/.agents/skills`. |
| [../payments.md](../payments.md) | Changing billing or the credit ledger. Written 2026-11-17; its plan sections are history, check `src/billing.ts`. |
| [../economics.md](../economics.md) | Deciding what hosted Languid charges for. A working position, not a price list. |
| [../provider-diagnostics.md](../provider-diagnostics.md) | A model sends malformed tool calls or control tokens: the 2026-11-20 Inkling incident and `LANGUID_PROVIDER_DIAGNOSTICS`. |
| [../design-system.md](../design-system.md) | Before changing anything a person sees. [../design-system.html](../design-system.html) shows it rendered. |
| [../self-hosting.md](../self-hosting.md) | Changing self-hosting. It's also the public Self-host docs page. |
| [../hosting.md](../hosting.md) | Changing how languid.ai runs on Fly.io. It's also the public Host on Fly.io docs page. |
| [../requests/](../requests/) | Picking up a scoped request from Cameron, such as [fine-tuning on Languid](../requests/fine-tuning-on-languid.md). |
| [../site/](../site/) | Changing the public docs at languid.ai/docs: one Markdown file per page, listed in `src/docs.ts`. |
| [../archive/](../archive/README.md) | Looking for history: the 2026-11-16 handoff, the December 1 release board and the 2026-11-14 roadmap. Kept as written; may be wrong. |

## Keeping it current

- One page per subject. Edit the page that covers a fact; don't add a dated log.
- When a change alters setup, deployment, the design or a decision, update the matching doc in the same commit.
- A doc that's no longer true goes to [../archive/](../archive/README.md) with `git mv`, after its still-true facts move to the page that covers them.
- Record decisions with who made them and when (`Cameron, 2026-11-20`), and mark anything undecided as **not decided**.
- Write down what Cameron says when he corrects how work is done, with the reason, in [rules.md](rules.md).
- This repo is public. Never write secrets, where secrets are stored, private account details, or personal information about anyone here.
