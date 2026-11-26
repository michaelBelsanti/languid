# languid docs

| doc | what |
|---|---|
| [site/](site/) | the docs site at languid.ai/docs: one Markdown file per page, listed in `src/docs.ts`; [self-hosting.md](self-hosting.md) is its Self-host page and [hosting.md](hosting.md) its Host on Fly.io page |
| [../README.md](../README.md) | what Languid is, and links to the docs site |
| [development.md](development.md) | developing from a checkout: local dev stack, CLI, signing in, computers, how it works, records |
| [design.md](design.md) | the design: principles, accounts and spaces, records, the service, context, tools, inference, work items |
| [self-hosting.md](self-hosting.md) | self-hosting with one command (`selfhost/`): Docker, Caddy, the PDS and the service, on a domain or one computer |
| [hosting.md](hosting.md) | self-hosting on Fly.io: the PDS, the service, runners, DNS, secrets, upgrades |
| [connectors.md](connectors.md) | proposal: a work queue per thread, tool results as approvals, computers that declare their tools, app passwords, an SDK, and a Discord bot on it |
| [decisions.md](decisions.md) | why things are the way they are, dated |
| [economics.md](economics.md) | what a hosted languid can charge for without making self-hosting worse |
| [provider-diagnostics.md](provider-diagnostics.md) | Inkling incident evidence and opt-in content-free provider SSE diagnostics |
| [release-readiness.md](release-readiness.md) | December 1 release gates: six tracked tasks, acceptance criteria and approval boundaries |
| [../ROADMAP.md](../ROADMAP.md) | what's left to build |

Keep these current: when a change alters setup, deployment, the design or a decision, update the doc in the same commit.
