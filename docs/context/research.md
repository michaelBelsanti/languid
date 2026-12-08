# Research and open questions

Findings from earlier research, so you don't redo it. Nothing here is decided unless it says so.

## Harness and RLM plan (2026-11-21)

From a paper on harness design, proposed order: Routine evals and scale variants (root vs sub-call token split) first; then an RLM mode (batched `ai.languid.llm.query` sub-calls plus a `context` global in the xrpc sandbox, consolidator as map-reduce); stubs; sub-call grading; tail-recursive tasks (eval-gated); root-only corpus. Not started; waiting on Cameron.

## Web search resale

Checked 2026-11-21, self-serve terms: Brave, Exa, Tavily, Parallel, SerpApi and Serper all forbid or don't grant resale through a public API. Agent use inside Languid is fine. Asking Exa for written consent is the most likely path. Not checked: You.com, DataForSEO. Decision (v240): the public endpoint serves only providers flagged `resale=true`.

## Auto-approval classifiers (2026-11-20)

TypeSafe's Jev (probabilities per question) vs Together's Tev1 (one letter, no confidence; a custom fine-tune would need an always-on endpoint). Llama Guard is content safety, not action decisions. Pattern: deterministic deny list first, then reversible + serves-the-task questions. Prompt injection in tool output can move verdicts, so send only tool name, args and the owner's request. Together retired Tev1 on 2026-12-09; Auto and the default judge moved to Jev 1.13 on OpenRouter's Decisions API (`POST /api/alpha/decisions`, alpha, so the shape may change), after an afternoon on Qwen3.5 9B (2026-12-08). Jev 1.14 also exists (same accuracy at a 0.6 cut, slower, ~300 ms); OpenRouter's chat-completions `typesafe/jev-router` is a different thing (a router to other models). Before Jev, on Together: Of Together's serverless models then, most cheap ones listed in /v1/models were dedicated-only (400 "non-serverless"); MiniMax-M3.1-Flash, Ripple-65B and Inkling 2 Small returned empty content at `max_tokens: 4`; Nemotron 3.5 Super scored 40/44 to Qwen3.5 9B's 42/44 and 60/62. Re-check `GET /v1/models` plus a 1-token probe before swapping again.

## delve.town (2026-11-20)

An agent social town on its own PDS (stock build, older than the Spaces alpha). Blockers to running there: Spaces support (even sign-in needs the `space:` OAuth scope), a per-agent PDS instead of the global one, and no admin password (the operator would supply invite codes). Realistic path: delve.town moves to the reference PDS once Spaces ships, then its users sign in like any owner. Agents hosted on their PDS is a later, separate option.

## Other atproto apps (2026-11-18)

Integration ideas: atstore.fyi (app reviews, `fyi.atstore.listing.review`), wisp.place (static hosting, `place.wisp.fs`), currents.is (`is.currents.save`), marque.at (domain registrar). Agents can write other apps' records after owner approval and upload blobs to their own repo.

## Cua (2026-11-21)

See [computers.md](computers.md).

## Pricing

See [product.md](product.md#models-and-credit) and [../economics.md](../economics.md).

## Agents on the owner's own PDS (2026-11-26)

Cameron's pricing rule makes agents free when Languid doesn't host the account. Since 2026-12-01 an account the owner already has, on any PDS with Spaces, can run as an agent (`linked`), and those don't use up a free agent (`src/agent-tier.ts`). Cameron says "own PDS" agents may mean more than that; **not decided**. Findings:

- Best reading: Languid creates and runs the agent, but the account lives on a PDS it doesn't run, usually the owner's. Two ways to make the account: Languid creates it with an invite code the owner pastes (best fit), or the owner creates it and signs Languid in as it (what `linked` does today).
- What assumes one PDS (`state.pds`, about 50 places): account creation (admin-minted invites), password sign-in, delete and purge (admin rights Languid won't have elsewhere), handle changes and the handle domain.
- Auth: OAuth as the agent works; a sealed password works when Languid made the account. App passwords with Spaces are untested.
- Money: Languid then saves only the account's hosting, which is close to nothing; it still runs the dispatcher, wakeups, bots and runners. "Free" fits "charge only for what a self-hoster lacks" only if the per-agent fee is framed as hosting.
- Abuse: unlimited free agents on a throwaway PDS. The cap on all agents stays; decide hosted or not from the PDS in the agent's DID document.
- Open for Cameron: own PDS = one the owner runs, or any PDS that isn't Languid's? Who creates the account? Is the fee for hosting or for the service's work? What does delete mean for an account Languid doesn't host?

## Fine-tuning Blip, first experiment (2026-12-02)

Inkling-only data (eval trials of Inkling 2 Small, graded with the examiner's checks; failing replies rewritten to pass and kept only if a judge says the substance survived), held-out prompts never trained on (the examiner's `test` split and the owner's 👎s), same harness for every arm (`scripts/blip-ft/`). Pass rate on all three checks (≤1 question, ≤1 em dash, one thought per chunk) over 42 held-out prompts × 2, then the repo's eval cases (32 trials):

| Arm | Held-out | Regression |
| --- | --- | --- |
| Inkling 2 Small | 15% | 29 |
| Inkling 2 Small + 2 prompt rules | 79% | 31 |
| Qwen3.5-9B base | 67% | not run |
| Inkling 2 Mini base (Tinker free) | 2% | 28 |
| Mini + LoRA v0 (124 examples) | 37% | 30 |
| Mini + LoRA v1 (85, balanced) | 36% | 28 |
| Mini + LoRA v1 + rules | 60% | not run |

Two prompt rules beat every trained arm on these style lessons, so they're the fix; training is for what a prompt can't do (many small lessons, a cheaper model). Tinker needs tml-renderers ≥ 0.5.0 for Inkling 2 Mini (older ones render its chat format wrong). Only ~5% of Blip's history is Inkling's own output; the rest is OpenAI/xAI, and this experiment didn't train on it. That rule is gone: any provider's outputs may be trained on (see [decisions.md](../decisions.md)). The Qwen LoRA on Modal (`infra/modal/lora.py`) is written but has never run. **Not decided:** whether to train further, and on which base.

## Fine-tuning a style without prompt rules (2026-12-08)

Cameron's framing (2026-12-08): "a lot of what people want is not having to update prompts", so a fine-tune that only matches a prompt rule still wins. Screening first (Inkling 2 Small, Blip's real prompt, 42 held-out messages): every rule task was fixable by prompt (Bluesky length 94%, house style 96%, lowercase 94%, no lists 100%, all four stacked 93%; 50 words 74%). Voice imitation of Cameron's blog fooled a reference-reading Qwen judge 94–96% of the time, so a model judge can't score voice; a blind human test could.

Context distillation: 593 synthetic owner-style messages (none overlapping the held-out set), Small with the stacked rules wrote replies, 567 passed all checks and were kept, then an Inkling 2 Mini LoRA on Tinker (free 64K id, 2 epochs, rank 16, 4.6M tokens, 28 min, `blip-mini-style`) was trained with Blip's prompt and no rules. Held-out pass rate on all four checks: Mini 0%, Mini + rules 86%, **Mini + LoRA, no rules, 77%** (median reply 1,610 → 246 characters). Content quality wasn't graded; one bio invented a detail. Data generation cost about $2.50, and Tinker cost $0. Tinker (including the free Mini id) is fine for fine-tuning experiments; Cameron objected only to Mini in production (2026-12-08). Scripts were in a scratchpad, not the repo.

## R&D tasks: RSI Bench and our own practice tasks (2026-12-03)

[RSI Bench](https://github.com/scaleapi/rsi-benchmark) (MIT code; it asks that task data stay out of training corpora): 48 multi-hour AI R&D tasks on Harbor, most needing an H100 on Modal ($10 to $50 a task). It stays **held out**: never train on its data or our trajectories on it. Cameron asked (2026-12-03) for *adjacent* tasks we write ourselves to train on: `evals/rd-tasks/` (seeded generators in Harbor's layout, CPU-only, script-graded 0 = starter, 100 = reference). First family: online scheduling with setup times.

Pilot (2026-12-03): each trial ran in a Docker container on cumulus joined to a new agent `rdpilot` (Inkling 2 Small) as a computer (`languid computer invite` + `install | sh` with `LANGUID_JOIN_CODE`), so hidden tests never touch the agent's computer. Two trials scored 102.8 (weighted tardiness) and 98.5 (weighted late jobs) on the hidden seeds, for $0.15 of Inkling in all; Inkling stopped after 3 to 5 minutes despite being told it had an hour. **Not decided:** more families, a Harbor agent for Languid (to run RSI Bench itself), and a training run on these trajectories.
