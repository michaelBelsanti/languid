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
| [inbound.md](inbound.md) | Changing Discord, Telegram, Colibri or Tangled: the shared inbound path (access, guest limits, rendering, routing, approval buttons) and what's left to move. |
| [git.md](git.md) | Agents and git (knotless): the decision to go through knotless's own service, and how an agent can sign in. |
| [computers.md](computers.md) | Desktop apps, the runner, Linux/Windows/Mac trays, connecting computers. |
| [copy.md](copy.md) | Writing any user-facing text: UI, docs, What's new, README, slides, marketing. |
| [brand.md](brand.md) | Logo, illustrations, social images. The design system itself is in [../design-system.md](../design-system.md). |
| [runbook.md](runbook.md) | Running checks, load tests, the dev stack, Modal, secrets. |
| [research.md](research.md) | Before researching something: earlier findings and decisions not yet made. |

Other docs: [../design.md](../design.md) (system design), [../decisions.md](../decisions.md) (why), [../development.md](../development.md), [../hosting.md](../hosting.md), and the public docs in [../site/](../site/).

## Keeping it current

- One page per subject. Edit the page that covers a fact; don't add a dated log.
- Record decisions with who made them and when (`Cameron, 2026-11-20`), and mark anything undecided as **not decided**.
- Write down what Cameron says when he corrects how work is done, with the reason, in [rules.md](rules.md).
- This repo is public. Never write secrets, where secrets are stored, private account details, or personal information about anyone here.
