"""LoRA adapters for small open models on Modal: train one (SFT), then serve the base with every
adapter through vLLM's multi-LoRA, OpenAI-compatible, scaling to zero.

  modal volume put lora-data <dir>/sft.jsonl /blip/sft.jsonl      # data from scripts/blip-ft/dataset.ts
  modal run --detach infra/modal/lora.py::train --name blip       # one GPU, hard timeout, then exits
  modal deploy infra/modal/lora.py                                # the server (app lora), no GPU until a request
  modal app stop lora                                             # stop serving

Both cost only while they run: train exits when done (or at TRAIN_TIMEOUT), and serve has
min_containers=0 with a short scaledown window. See README.md beside this file.

Serving: POST {URL}/v1/chat/completions with model "<base>" or an adapter's name ("blip"), the key in
the Modal secret lora-api-key (LORA_API_KEY). Languid reaches it as an OpenAI-compatible provider:
LANGUID_OPENAI_BASE_URL={URL}/v1, LANGUID_OPENAI_MODELS=blip, LANGUID_OPENAI_API_KEY (src/models.ts
compatibleProvider), so an agent can run on local/blip. Tools are native: vLLM parses the model's
tool calls (TOOL_PARSER) into OpenAI tool_calls.
"""

import json
import os
import subprocess
import threading

import modal

BASE = os.environ.get("LORA_BASE", "Qwen/Qwen3.5-9B")
# Qwen3.5 writes tool calls as <tool_call><function=…><parameter=…> (its chat template): vLLM's qwen3_coder parser.
TOOL_PARSER = os.environ.get("LORA_TOOL_PARSER", "qwen3_coder")
REASONING_PARSER = os.environ.get("LORA_REASONING_PARSER", "qwen3")
TRAIN_GPU = os.environ.get("LORA_TRAIN_GPU", "H100")
SERVE_GPU = os.environ.get("LORA_SERVE_GPU", "L40S")
TRAIN_TIMEOUT = int(os.environ.get("LORA_TRAIN_TIMEOUT", str(90 * 60)))
MAX_LEN = int(os.environ.get("LORA_MAX_LEN", "32768"))
RANK = int(os.environ.get("LORA_RANK", "16"))
VLLM_VERSION = os.environ.get("LORA_VLLM", "0.13.0")

app = modal.App("lora")
hf_cache = modal.Volume.from_name("lora-hf-cache", create_if_missing=True)
data = modal.Volume.from_name("lora-data", create_if_missing=True)
adapters = modal.Volume.from_name("lora-adapters", create_if_missing=True)

train_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install(
        "torch==2.9.0",
        "transformers==5.0.0",
        "peft==0.18.0",
        "accelerate==1.12.0",
        "flash-linear-attention==0.4.0",
        "causal-conv1d==1.5.3",
        "hf_transfer",
    )
    .env({"HF_HOME": "/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1"})
)

serve_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install(f"vllm=={VLLM_VERSION}", "hf_transfer")
    .env({"HF_HOME": "/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1"})
)


def tokenize(tok, example, max_len):
    """Input ids and labels for one conversation: loss only on the assistant turns (the agent's steps), never
    on the system prompt, the user's messages or tool results. Each assistant turn's span is what rendering
    it adds after the conversation up to it, so the labels follow the chat template exactly."""
    messages = []
    for m in example["messages"]:
        m = dict(m)
        # The template wants tool arguments as a mapping, not a JSON string.
        if m.get("tool_calls"):
            m["tool_calls"] = [
                {**c, "function": {**c["function"], "arguments": json.loads(c["function"]["arguments"] or "{}")}}
                for c in m["tool_calls"]
            ]
        messages.append(m)
    tools = [t if "function" in t else {"type": "function", "function": t} for t in example.get("tools") or []]
    render = lambda msgs, gen: tok.apply_chat_template(msgs, tools=tools or None, tokenize=False, add_generation_prompt=gen)
    full = render(messages, False)
    ids = tok(full, add_special_tokens=False)["input_ids"]
    if len(ids) > max_len:
        return None
    labels = [-100] * len(ids)
    for i, m in enumerate(messages):
        if m["role"] != "assistant":
            continue
        start = len(tok(render(messages[:i], True), add_special_tokens=False)["input_ids"])
        end = len(tok(render(messages[: i + 1], False), add_special_tokens=False)["input_ids"])
        for j in range(start, min(end, len(ids))):
            labels[j] = ids[j]
    return {"input_ids": ids, "labels": labels}


@app.function(image=train_image, gpu=TRAIN_GPU, timeout=TRAIN_TIMEOUT, volumes={"/hf": hf_cache, "/data": data, "/adapters": adapters})
def train(name: str = "blip", epochs: int = 2, lr: float = 1e-4, accum: int = 8):
    import random
    import time

    import torch
    from peft import LoraConfig, get_peft_model
    from transformers import AutoModelForCausalLM, AutoTokenizer

    t0 = time.time()
    tok = AutoTokenizer.from_pretrained(BASE)
    rows = [json.loads(l) for l in open(f"/data/{name}/sft.jsonl") if l.strip()]
    examples = [e for e in (tokenize(tok, r, MAX_LEN) for r in rows) if e]
    print(f"{len(examples)} of {len(rows)} examples fit in {MAX_LEN} tokens; {sum(len(e['input_ids']) for e in examples)} tokens")
    model = AutoModelForCausalLM.from_pretrained(BASE, dtype=torch.bfloat16, device_map="cuda")
    model.gradient_checkpointing_enable()
    model.enable_input_require_grads()
    config = LoraConfig(r=RANK, lora_alpha=2 * RANK, lora_dropout=0.05, target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"], task_type="CAUSAL_LM")
    model = get_peft_model(model, config)
    model.print_trainable_parameters()
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=lr, weight_decay=0.0)
    steps = epochs * len(examples) // accum
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1.0, (s + 1) / max(1, steps // 10)) * max(0.0, 1 - s / max(1, steps)))
    model.train()
    step = 0
    for epoch in range(epochs):
        random.Random(epoch).shuffle(examples)
        total, n = 0.0, 0
        for i, e in enumerate(examples):
            ids = torch.tensor([e["input_ids"]], device="cuda")
            labels = torch.tensor([e["labels"]], device="cuda")
            loss = model(input_ids=ids, labels=labels).loss / accum
            loss.backward()
            total += loss.item() * accum
            n += 1
            if (i + 1) % accum == 0 or i + 1 == len(examples):
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                opt.step()
                sched.step()
                opt.zero_grad()
                step += 1
                print(f"epoch {epoch + 1} step {step}/{steps} loss {total / n:.4f} ({time.time() - t0:.0f}s)")
                total, n = 0.0, 0
    out = f"/adapters/{name}"
    model.save_pretrained(out)
    tok.save_pretrained(out)
    adapters.commit()
    print(f"saved {out} in {time.time() - t0:.0f}s")


@app.function(
    image=serve_image,
    gpu=SERVE_GPU,
    volumes={"/hf": hf_cache, "/adapters": adapters},
    secrets=[modal.Secret.from_name("lora-api-key")],
    timeout=4 * 3600,
    scaledown_window=5 * 60,
    min_containers=0,
    max_containers=1,
)
@modal.concurrent(max_inputs=32)
@modal.web_server(port=8000, startup_timeout=20 * 60)
def serve():
    adapters.reload()
    names = [d for d in os.listdir("/adapters") if os.path.exists(f"/adapters/{d}/adapter_config.json")]
    cmd = [
        "vllm", "serve", BASE,
        "--host", "0.0.0.0", "--port", "8000",
        "--max-model-len", str(MAX_LEN * 2),
        "--enable-auto-tool-choice", "--tool-call-parser", TOOL_PARSER,
        "--reasoning-parser", REASONING_PARSER,
    ]
    if names:
        cmd += ["--enable-lora", "--max-lora-rank", str(RANK), "--max-loras", "4", "--lora-modules", *[f"{n}=/adapters/{n}" for n in names]]
    print(" ".join(cmd))
    proc = subprocess.Popen(cmd, env={**os.environ, "VLLM_API_KEY": os.environ["LORA_API_KEY"]})

    # If vLLM dies, take the container down with it rather than hold a GPU waiting on a port.
    def watch():
        print(f"vllm exited with {proc.wait()}")
        os._exit(1)

    threading.Thread(target=watch, daemon=True).start()
