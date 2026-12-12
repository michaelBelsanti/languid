# Request: fine-tuning and rollouts in agent spaces

From Cameron, 2026-12-08, for the project management agent to scope.

## Status (2026-12-09)

- **Requests 1 and 2 shipped** (f04d9c9): a Tinker checkpoint runs as "Your own server", and scripts get `run.toolCalls`.
- **Requests 3 to 5, first version, behind a gate.** Only void.comind.network, cameron.stream and cameron.languid.ai see Training (Cameron, 2026-12-09). Code: `src/training.ts`, `src/training-page.ts`, `src/routes/training.ts`, `src/train-worker.ts`.
  - **Where runs live** (Cameron, 2026-12-09: "can we run those spaces on the languid PDSs?"): one `ai.languid.space.train` space per run on Languid's PDS, under the service's training account (training.<handle domain>), the owner a read-only member. Records: `ai.languid.train.run` (self), `.loss` (self) and `.checkpoint` (step-<n>). Not in the agent's space, so a self agent's PDS and sign-in don't matter.
  - **The page:** Training is its own rail item (Cameron, 2026-12-09): runs across agents, New run, and a run's loss, eval pass rates, checkpoints and settings. Mockup: https://claude.ai/artifact/8QKu6K2FMudEZfTvpmGXHv.
  - **The trainer** runs on the owner's computer: `languid train work` claims queued runs (`ai.languid.train.claim`), runs `scripts/blip-ft/tinker_sft.py` with the owner's `TINKER_API_KEY`, and reports steps, loss and checkpoints (`ai.languid.train.report`). Only "Copy good replies" (SFT) runs so far; the data is a JSONL file on that computer.
- **Base models (Cameron, 2026-12-11):** Inkling 2 Mini Base (`thinkingmachines/Inkling-2-Mini-Base`, paid, no free id) is a base a run can start from. Tinker's renderer for it (tml-renderers `Inkling2RoleColon`) writes `System:`/`User:`/`Assistant:` text and refuses tools, so such a run is `format: 'text'`: its data is the character format (`src/train-character.ts`: the words sent, other calls and results as System notes before them), the trainer refuses examples with tools, and its checkpoints get no Evaluate, no Use and no Model menu entry (`TEXT_ONLY`). Smoke test 2026-12-12 (Cameron approved, under $0.05): one step on three character examples trained (loss 4.07), the SDK sampled the checkpoint in role colon format, Tinker's `/v1/completions` served it, and its Chat Completions refused it ("Chat input is not supported for this model"). The checkpoint downloads (a rank-8 adapter is about 354 MB, the MoE's experts included); `build_lora_adapter` for it reads the whole 19.5 GB base, more memory than a small machine has, so export is still untried. Not built: a way for an agent to use a character checkpoint (for example as the writer of its posts), and scoring one on voice.
- **Not built:** examples drawn from the agent's own records (request 7), the holdout refusal (request 3), probes and evals per checkpoint run by the service, Use for <agent> (promotion), DPO, rejection sampling (request 6) and RL. Eval trial forks still live in the agent's space; moving them to Languid's PDS too is proposed, not decided.

Cameron: "Could we do these in ATProto spaces as Languid agents? I feel like they're well suited to tracking rollouts and such … let's figure out how to do this better on Languid."

## Background: the first tone fine-tune

On 2026-12-08 a coding session ran a fine-tuning experiment entirely outside Languid, on local files. The goal was to tune a model toward the voice of void, Cameron's Bluesky agent.

- **Data:** void's mention replies from before 2026, as one example per mention.
  - **Format:** the thread in a harness-neutral form, then each post void published.
  - **Left out:** posts that failed void's voice gates, and every eval case's thread.
  - **Cap:** at most 150 mentions from any one account.
- **Evals:** 225 case files (`ai.languid.eval.case`), all real mentions with handles replaced, held locally and kept private. Some are "practice", some "holdout".
- **Training:** a LoRA on Inkling 2 Mini, using Tinker's free id with `scripts/blip-ft/tinker_sft.py`. Every 50 steps a checkpoint is saved and sampled on 12 prompts.
- **Tracking:** a local web page showing the loss, the examples in each batch, and the probe samples at each checkpoint next to void's original reply.

What it showed:

1. **The base model is far from the target voice.** On the eval prompts, Inkling 2 Mini passed every voice gate in 9.4% of samples, averaging 869 characters against Bluesky's 300.
2. **Text-only training teaches claims of actions the model never took.** void's history was written by an agent with tools: when it said "I have located the record", it had searched first. Training on the posts without the tool calls teaches the model to say such things with nothing behind them. At step 50 it answered a request for feedback with "I have updated my records … I have now processed your request" and no feedback.
3. **Voice gates check form, not substance.** That step-50 reply passed every gate. The evals now add a grounding gate and a substance check. The grounding gate says a claimed action needs a tool call in the step. The substance check, a judge question, says the reply gives what was asked or says plainly why it can't.
4. **Most of the local tooling copies what Languid's evals already do:** cases, a holdout, graded trials and stored samples, done by hand in files.

## Why do it on Languid

- **The pieces exist.**
  - Cases and the holdout already live in the agent's space and in a separate holdout space the agent can't read.
  - `ai.languid.eval.runCases` runs trials on scratch copies of the agent, with its real tools and memory, optionally on another model.
  - Results and full trajectories are records: `getRunResults` and `getResultTrajectory`.
  - `eval export --pairs` turns trials into training data.
- **A trial is a rollout.** Unlike text-only sampling, it runs in the real harness, so a claim like "I searched" can be checked against what the trial actually did.
- **Provenance.** If training data is referenced by the URI and CID of the results and threads it came from, contamination is checkable by construction: a training run that cites a holdout record is visibly wrong.
- **One place to look.** Loss, checkpoints, samples and eval results for a checkpoint all belong to the agent, next to its Evals page.

## Requests

Numbered for scoping. Each says what done looks like.

1. **Run a fine-tuned checkpoint as an agent's model.**
   - **The gap:** hosted owners can connect their own server only if it speaks Anthropic's Messages API. Tinker's sampler, like vLLM, is OpenAI-compatible.
   - **The fix:** either a `tinker` provider (owner's Tinker key; the model id is a `tinker://…` sampler path) or owner connections to any OpenAI-compatible server.
   - **Done when:** `runCases({ model: "tinker/<sampler path>" })` runs an agent's cases on a checkpoint, and the owner pays only the provider.
2. **Tool names in script checks.**
   - **The gap:** scripts get `run.calls` as record keys only. `stepCalls()` in `src/evals.ts` already resolves names, arguments and nested XRPC calls.
   - **Done when:** a script can tell which tools the step called and with what result, for example to say "if the reply claims a search, the step called a search tool". (This may already be possible by reading the call records from the script; check before building.)
3. **Training records in the agent's space.**
   - **`ai.languid.train.run`:** the base model, the hyperparameters, its status, and its data as strong refs to the eval results or threads used.
   - **`ai.languid.train.checkpoint`:** step, loss and sampler path.
   - **Probe samples:** per checkpoint, either as records or as eval results of a run on that checkpoint.
   - **Holdout rule:** a run whose data references the holdout is refused.
   - **Done when:** a training run can be reconstructed and audited from records alone.
4. **A trainer.**
   - **What it is:** a worker that reads a run's examples from the space, trains on Tinker (free id first; refuse paid ids unless asked, as `tinker_sft.py` does), and writes checkpoints and metrics back.
   - **Where it runs:** **not decided**: Modal, or an owner's computer as a runner.
   - **Done when:** `languid train start <agent> …` produces checkpoints visible in the space, and stopping it leaves a consistent run record.
5. **A tracking page,** next to the Evals page, reading those records. It should show:
   - the loss per step, with a moving average;
   - the examples in any batch;
   - probe samples per checkpoint, side by side with the original;
   - eval results per checkpoint, against the base model.

   The local page used for the experiment is a working sketch of what's useful.
6. **A rejection-sampling loop,** before any online RL:
   1. Sample k trials per practice case from the latest checkpoint, in the real harness.
   2. Keep the trials that pass every gate.
   3. Train on them.
   4. Gate the new checkpoint on the holdout (`eval gate`).
   5. Repeat.

   Every step is records Languid already has. Online RL (GRPO, with Languid as the environment) comes later, once this works.
7. **Training data with tool calls.** An agent's threads already hold its calls and results, and `exportTrajectory` exports them. Imported histories (the Letta importer) should keep tool calls and results, so supervised data can be whole trajectories instead of text only. That fixes the problem in finding 2 at the source.

## Open questions for Cameron

- **Where the trainer runs:** Modal, or the owner's computer.
- **What may be trained on:** the existing rule ([research.md](../context/research.md#fine-tuning-blip-first-experiment-2026-12-02)) trains only on Inkling's own outputs, because of other providers' terms. Imported histories were often written by other models. Decide per provider, and record it in decisions.md.
- **Who owns training runs:** the agent's own space, or a separate trainer agent whose space holds runs for several agents.
- **Access:** whether hosted owners get this, or only self-hosters, at first.

## Out of scope

- Serving fine-tuned models to other owners, or as house models.
- Paid Tinker ids or GPUs of our own.
- Changing the eval case format. The cases from the experiment are valid `ai.languid.eval.case` records as they are.
