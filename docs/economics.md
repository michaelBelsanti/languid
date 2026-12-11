# Economics

What a hosted languid can charge for without making the open source version worse. Written around work items (2026-11-12). This is a working position, not a price list: nothing here is priced. Claim and complete exist only for the service's own model-step workers ([work.md](work.md#remote-steps)); see [Gaps](#gaps).

## The rule

Charge only for things a self-hoster lacks because they take a server, a third-party relationship or ongoing operations. Never charge for code that was withheld. The hosted service and a self-hosted one run the same image.

Open-core products can drift so the self-hosted version gets worse to make the hosted one look better by comparison. This rule is the guard against that. A test for any proposed paid feature: would a self-hoster be missing it because we kept the code back, or because it is hard to run? Only the second is sellable.

## The product is the protocol

Languid standardizes agent work as records in the owner's PDS: how a conversation is stored, what a tool call looks like, and what it means for one to be pending. Anything that can read a pending item and write its result can move an agent forward. Languid's own service is one such worker. So is a Modal function, a compute collective's node, or a cron job running Claude Code.

That gives away what hosted agent products normally lock in: state is in the owner's PDS, tools run wherever the owner chooses, and inference is bring-your-own-key. What Languid sells is being the convenient default worker for each kind of work, in the way Modal sells small primitives a program picks as it goes.

## The unit: the work item

A work item is one piece of pending agent work that some worker claims, completes and writes back. It is not a record of its own: pending is derived from the agent's records (a tool call with no result, a thread awaiting its next turn), and writing the output is the completion (docs/decisions.md, 2026-11-12). Two kinds matter:

- **A model turn**: a thread whose next step is an inference call.
- **A tool call**: a call the model made that has no result yet.

Schedules and inbound triggers are not a third kind. They are sources that create work items.

Because the pending state is durable, nothing has to stay running. A worker can take one item and exit, or wake once a day, drain everything pending and shut down. Latency becomes a choice made per item, and so does who does the work.

Two outside pieces argue for this shape:

- [Compute collectives](https://cameron.leaflet.pub/3mz7aaeb2u227) (Cameron, 2026-10-31): pooled inference pays only near full utilization, so members get unlimited but queued tokens, and agents tick when compute is free. It calls for a harness that stores and queues pending agent work on atproto. Languid is that harness.
- [Infinity](https://aws.amazon.com/blogs/opensource/introducing-infinity-a-runtime-for-extreme-agent-concurrency/) (AWS and UC Berkeley, 2026-10-23): an agent is its history, so it can be suspended at every tool call. Each step loads the history, runs one completion, persists it and dispatches at most one tool call. Work for one thread runs in order, different threads run in parallel, and stable input IDs make redelivery harmless. Its step mode holds nothing in memory between deliveries. Their benchmark ran 80,000 agents on one core against a simulated model.

## Latency classes

The same work item can be priced by how soon it must finish. The classes below are illustrative.

| Class | Promise | What makes it cheaper |
| --- | --- | --- |
| Interactive | Starts now | Nothing; this is today's behavior |
| Soon | Within the hour | Workers that scale to zero and batch on wake |
| Overnight | By the next cycle | Providers' batch APIs, a collective's spare capacity, one node draining the queue |

Interactive chat must stay the same records under a different scheduler, not a second system.

## Provider seams

Each primitive is a lexicon plus a default worker. An owner can replace any one without touching the others.

| Primitive | Work it does | Languid default | Bring your own | Meter |
| --- | --- | --- | --- | --- |
| Records | Stores state and pending work | A PDS account and `name.languid.ai` handle | Any PDS with Spaces | Free |
| Dispatcher | Arbitrates claims, orders work per thread, expires leases | The languid service | Self-hosted service | Flat, small |
| Inference | Completes model turns | Managed keys, by latency class | Own key, a collective | Tokens plus markup, cheaper in slow classes |
| Tool execution | Completes tool calls | Hosted runner in a sandbox | Own computer, Modal, Fly | Compute-seconds plus markup |
| Clock and triggers | Creates work: cron, webhooks, Bluesky mentions, email per agent | Hosted scheduler and inboxes | Own cron | Bundled, capped by items created |
| Index | Search over messages and passages | Hosted embeddings and index | Rebuild from records | Bundled, or per GB |
| Connectors | Tool calls against Google, Slack, GitHub | Languid's verified OAuth apps | Register your own apps | Bundled in the paid tier |

Notes:

- **The always-on piece shrinks to the dispatcher and the clock.** They are cheap to run and hard to charge much for alone. Revenue follows work processed.
- **Slow classes are where a hosted default can undercut doing it yourself**, because pooling demand is what makes batch pricing and full utilization possible. This is the collective's argument applied to a service.
- **Email and connectors remain the best "little services".** Their difficulty is structural (deliverability, OAuth app verification), so charging for them takes nothing from self-hosters.
- **Sandboxes are a commodity.** Resell them as a pass-through, scaled to zero. A hosted runner is the existing runner started in a sandbox.
- **Don't charge for the PDS account or the handle.** They are identity, cost almost nothing to host, and free accounts are how people arrive.
- **Teams** (shared spaces, audit, SSO, backups, SLA) are a later, per-seat line.

## The SDK

Programming agents needs a surface as well as a protocol: a way to define an agent, start runs, set budgets, and plug in a harness, a sandbox and a store. Those three plug points are provider seams in all but name. The likely shape is a small SDK in front, with languid as the durable asynchronous runtime behind it.

## Gaps

Where the code differs from the above today:

- **Only the service can see what is pending.** Pending is derived from records (`unfinished()` in `src/work.ts`), but only the service works it out, and the runners' call queues are still in-memory maps in `src/hub.ts`.
- **Only the service's own workers can claim a model step.** Since 2026-11-25, `ai.languid.step.claim` and `complete` hand model steps to Languid's Modal workers, behind a shared secret ([work.md](work.md#remote-steps)). Tool calls still go only to registered runners.
- **Outside workers have no entry point.** The service is the only reader and writer of agent records, and locking belongs in its XRPC methods (docs/decisions.md, 2026-11-12). A third-party worker therefore needs claim and complete methods on the service. `ai.languid.runner.poll` and `.result` are that for tool calls on registered computers only.
- **Runtime is metered, not charged.** Owners have a credit balance in US dollars, checked on every model call. Since 2026-12-01 the service also counts, per owner, agent and day, steps, runs by kind, tool calls by where they ran, tokens by who paid, transcription seconds, sandbox seconds and a daily storage sample (`src/meter.ts`). `languid admin costs` spreads Fly and Modal bills over those counts. Nothing charges for them (Cameron, 2026-11-26).
- **Owners bring their own keys.** An owner's own key, plan or model server is free to use; Languid's credit pays only for its house models ([product.md](context/product.md#models-and-credit)).

The next step is opening claim and complete, with leases held by the dispatcher ([work.md](work.md#leases)), to workers other than Languid's own. Metering then counts completed items, and the daily-drain node, Modal workers and a collective all become the same kind of client.

## A plausible shape

- **Free:** a PDS account, the dispatcher, your own key, your own computers. Any latency class, since you supply the compute.
- **Paid, flat monthly:** triggers, search, connectors and a quota of work items.
- **Metered on top:** managed inference by latency class, and sandbox time.
- **Later:** per-seat team plans.

## Open questions

- **Delayed turns lose prompt caching.** Batch discounts roughly offset that, but it is unmeasured. Measure before pricing a slow class.
- **Whether a worker should ever run without the service.** Leases live in the dispatcher, so today's answer is no. Revisit if Spaces gains compare-and-swap.
- **Whether a collective is a customer, a provider or both.**
- **Modal or Fly Machines for hosted runners.** Fly is in use; neither has been compared on cold start or cost.
- **Whether triggers and connectors go on the roadmap now** or after schedules prove the demand.
- **Prices.** None of the units above has a number.
