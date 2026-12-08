# Blip fine-tuning (first experiment)

This experiment trained only on Inkling's own outputs (no longer a rule: owners check their provider's terms, [decisions.md](../../docs/decisions.md)), and only replies that pass the examiner's checks (`src/examiner.ts`), as sampled or as a rewrite that passes and keeps the substance. Owner feedback and the examiner's `test` split are held out.

| Step | Script |
| --- | --- |
| Owner XRPC calls (examine, putCases, runCases, results, trajectories) | `call.ts` |
| Prompts from Blip's traces (owner's messages; history only from the owner and Inkling) | `contexts.ts` |
| Sample Inkling: `runCases` with `trials: 4` on the practice and context cases | `call.ts` |
| Grade, rewrite-to-pass, substance judge, decontaminate → `sft.jsonl`, `pairs.jsonl` | `dataset.ts` |
| Train on Modal (Qwen 3.5 9B LoRA) | `../../infra/modal/lora.py` |
| Train on Tinker (Inkling 2 Mini, free 64K id) | `tinker_sft.py` |
| Held-out evaluation of any OpenAI-compatible model, same prompt, tools and checks | `evalarm.ts` |

Run anything that needs keys under `just secrets run --`.
