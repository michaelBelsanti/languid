# Inkling 2 Small on Modal

Our own copy of Inkling 2 Small (NVFP4, 594B MoE, 17B active), served by vLLM on Modal GPUs. While Languid points at it, the house Inkling 2 Small runs here instead of on Together, and calls to it are free to everyone. We pay for the GPUs by the hour, not for the tokens.

## For a demo

```sh
infra/modal/demo.sh on       # about an hour ahead: starts a B300:4, waits until it answers, then switches languid-nimbus to it
infra/modal/demo.sh status
infra/modal/demo.sh off      # afterwards: Languid back on Together, GPUs released
```

`on` only switches Languid once the endpoint answers. A cold start takes about 10 minutes (about 2 to load weights, about 6 to compile and capture CUDA graphs) plus however long Modal takes to find a machine. Leave an hour.

B300:4 costs roughly $25–30 an hour while it's up, whether or not anyone is using it.

## What's here

- `download.py`: the weights (~394 GB) into the `inkling-weights` volume, already done. To run it again: `modal run --detach infra/modal/download.py`. It also strips the ModelOpt `quantization_config` from `config.json` (see below).
- `inkling.py`: the server, app `inkling`. Deploy it with `MODAL_IMAGE_BUILDER_VERSION=2025.06 modal deploy infra/modal/inkling.py`. The workspace's default image builder is too old for the vLLM image. `INKLING_MIN=1` keeps a container up, and `INKLING_GPU` picks the GPUs (default `B300:4`).
- `demo.sh`: the switch above.
- The API key is in the Modal secret `inkling-api-key` and is `INKLING_API_KEY` in the secrets source (`just secrets get INKLING_API_KEY`).

Endpoint: `https://cpfiffer--inkling-serve.us-east.modal.run/v1`. It's OpenAI-compatible, with the model `thinkingmachines/Inkling-2-Small`, reasoning returned separately, tool calls, and a 131k context.

## Languid

Two host secrets switch it on: `LANGUID_INKLING_BASE_URL` and `LANGUID_INKLING_API_KEY`. `demo.sh` sets them in the secrets source with `just secrets set` and stages them on the host. The model keeps its id (`languid/inkling-2-small`, called upstream as `together/thinkingmachines/Inkling-2-Small`), so agents and the default model don't change, and calls to it are recorded at $0 and never refused for budget. See `selfHostedInkling` and `flatRate` in `src/models.ts`.

To switch back to Together by hand:

```sh
fly secrets unset LANGUID_INKLING_BASE_URL LANGUID_INKLING_API_KEY -a languid-nimbus
```

## Things that bit us

- **Quantization.** `config.json` names the generic ModelOpt NVFP4 quantization. vLLM prefers that over `--quantization inkling2`, and the model then refuses it. Without that key, vLLM reads `hf_quant_config.json`.
- **Blackwell only.** The `inkling2` quantization needs compute capability 10.x, so H100 and H200 won't work, whatever the model card says.
- **The `vllm/vllm-openai:inkling-2-small` image** ships a FlashInfer whose `_get_allocation_prop` takes a handle type that Inkling's multicast memory doesn't pass. The image build patches that one line.
- **Modal GPUs.** Multi-GPU B200 machines went unscheduled for over an hour, while B300 came in about a minute. After a crash, Modal waits up to an hour before the next container. `modal app stop inkling` followed by a deploy starts fresh. The server exits as soon as vLLM dies, so crashes show up fast.
- **B300:2 also runs**, at about 290 tok/s for one request and 2,500 tok/s across 32. But its KV cache holds only about 138k tokens, roughly one long agent at a time.

# Step workers

`steps.py`, app `languid-steps`: the remote step workers ([../../docs/work.md](../../docs/work.md#remote-steps)). CPU only (0.125 core, 512 MiB), at most 4 containers, none kept warm. The service spawns `work` when an agent step is waiting; each worker exits after two idle minutes.

```sh
just secrets modal                        # the Modal secret languid-steps (LANGUID_STEP_HOST only; workers get a token per spawn)
modal deploy infra/modal/steps.py         # after changing src/step.ts or src/step-worker.ts
modal run infra/modal/steps.py::smoke     # one model-free step through the image
```

Redeploy when `src/step.ts`, `src/step-worker.ts` or pi's version changes: the image copies those two files and pins pi.

`steps.py` and `jobs.py` set their own image builder version (`MODAL_IMAGE_BUILDER_VERSION = "2026.10"` at the top of each file), so they don't use the workspace default (2023.12, the oldest Modal supports) or a computer's own Modal config. A computer that runs `just deploy-host` needs a Modal client that knows that version (1.6.4 or newer does).

# LoRA adapters

`lora.py`, app `lora`: LoRA SFT of a small open model (default `Qwen/Qwen3.5-9B`) on one GPU, and a vLLM server for the base and every adapter in the `lora-adapters` volume (multi-LoRA, OpenAI-compatible, native tool calls through the `qwen3_coder` parser). Both scale to zero: `train` exits when it's done or at `LORA_TRAIN_TIMEOUT` (90 minutes), and `serve` keeps no container warm (`min_containers=0`, five-minute scaledown). Ask Cameron before running either: they bill by the GPU-hour.

```sh
modal volume put lora-data ~/blip-ft-data/sft.jsonl /blip/sft.jsonl   # from scripts/blip-ft/dataset.ts
modal run --detach infra/modal/lora.py::train --name blip              # H100, about $4/h while it runs
modal secret create lora-api-key LORA_API_KEY=…                        # once
modal deploy infra/modal/lora.py                                       # serve: L40S while a request is open
modal app stop lora                                                    # and check: modal app list
```

To run an agent on an adapter, point the host at it as an OpenAI-compatible provider (`LANGUID_OPENAI_BASE_URL=<url>/v1`, `LANGUID_OPENAI_MODELS=blip`, `LANGUID_OPENAI_API_KEY`; `compatibleProvider` in `src/models.ts`) and the agent's model at `local/blip`. The data pipeline and the held-out evaluation are in `scripts/blip-ft/` (see its README).
