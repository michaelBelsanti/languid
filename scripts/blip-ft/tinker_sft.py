"""LoRA SFT of Blip's data on Tinker (Inkling 2 Mini, the free 64K-context id), then a sampler checkpoint.

Needs tinker-cookbook >= 0.7.1 and tml-renderers >= 0.5.0 (older renderers write Inkling 2 Mini's
chat format wrong: it samples noise, and the loss starts near 10 nats a token). In a venv of its own:
  uv venv tvenv && uv pip install --python tvenv "tinker-cookbook==0.7.1" "tml-renderers==0.5.0" "tinker==0.41.0"
  cd ~/code/languid && just secrets run -- tvenv/bin/python \
      scripts/blip-ft/tinker_sft.py <data dir>/sft.jsonl --name blip-v0 [--epochs 2] [--dry-run]

A base model (thinkingmachines/Inkling-2-Mini-Base) renders the role colon text format, which takes no tools:
its data must be text-only (src/train-character.ts makes it so for runs from such a base), and the script
refuses an example with tool calls rather than drop them.

`--dry-run` renders and counts tokens without calling Tinker. The base id must stay the free one:
the script refuses any other unless --base is given explicitly.
"""

import argparse
import json
import sys
import time

FREE_BASE = "thinkingmachines/Inkling-2-Mini:peft:65536:free"
MAX_LEN = 65536


def to_messages(example, renderers):
    """An OpenAI-shaped conversation (scripts/blip-ft/dataset.ts) as the cookbook's messages, tools in the prefix."""
    from tinker_cookbook.renderers.base import ToolCall

    msgs = example["messages"]
    system = msgs[0]["content"] if msgs and msgs[0]["role"] == "system" else ""
    tools = [t["function"] if "function" in t else t for t in example.get("tools") or []]
    specs = [{"name": t["name"], "description": t.get("description", ""), "parameters": t.get("parameters", {})} for t in tools]
    names = {}
    out = []
    for m in msgs[1:] if system else msgs:
        if m["role"] == "assistant":
            content = []
            if m.get("reasoning_content"):
                content.append({"type": "thinking", "thinking": m["reasoning_content"]})
            if m.get("content"):
                content.append({"type": "text", "text": m["content"]})
            msg = {"role": "assistant", "content": content or ""}
            # weight 0: context only, never trained on (an assistant message the data made up, src/atif-chat.ts).
            if "weight" in m:
                msg["trainable"] = m["weight"] != 0
            if m.get("tool_calls"):
                msg["tool_calls"] = [ToolCall(id=c["id"], function=ToolCall.FunctionBody(name=c["function"]["name"], arguments=c["function"]["arguments"] or "{}")) for c in m["tool_calls"]]
                for c in m["tool_calls"]:
                    names[c["id"]] = c["function"]["name"]
            out.append(msg)
        elif m["role"] == "tool":
            out.append({"role": "tool", "content": m.get("content") or "", "tool_call_id": m.get("tool_call_id", ""), "name": names.get(m.get("tool_call_id", ""), "")})
        else:
            out.append({"role": m["role"], "content": m.get("content") or ""})
    return renderers, specs, system, out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("data")
    ap.add_argument("--name", required=True)
    ap.add_argument("--base", default=FREE_BASE)
    ap.add_argument("--epochs", type=int, default=2)
    ap.add_argument("--lr", type=float, default=1e-4)
    ap.add_argument("--rank", type=int, default=16)
    ap.add_argument("--batch", type=int, default=8)
    ap.add_argument("--save-every", type=int, default=0, help="save a sampler checkpoint every N steps (0: only at the end)")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    if a.base != FREE_BASE and "--base" not in sys.argv:
        sys.exit("refusing a paid base id")

    import tinker
    from tinker_cookbook import model_info, renderers
    from tinker_cookbook.renderers import TrainOnWhat
    from tinker_cookbook.supervised.common import datum_from_model_input_weights
    from tinker_cookbook.tokenizer_utils import get_tokenizer

    base_name = a.base.split(":", 1)[0]
    tok = get_tokenizer(base_name)
    renderer_name = model_info.get_recommended_renderer_name(base_name)
    renderer = renderers.get_renderer(renderer_name, tok)
    rows = [json.loads(l) for l in open(a.data) if l.strip()]
    if "role_colon" in renderer_name:
        bad = sum(1 for r in rows if r.get("tools") or any(m.get("role") == "tool" or m.get("tool_calls") for m in r["messages"]))
        if bad:
            sys.exit(f"{base_name} writes text only ({renderer_name}): {bad} examples have tools or tool calls")
    data, tokens, skipped = [], 0, 0
    for r in rows:
        _, specs, system, msgs = to_messages(r, renderers)
        conv = renderer.create_conversation_prefix_with_tools(specs, system) + msgs
        # Assistant messages are trained on unless marked weight 0; with none marked, as before.
        custom = any(m.get("weight") == 0 for m in r["messages"])
        if custom and not hasattr(TrainOnWhat, "CUSTOMIZED"):
            sys.exit("messages marked weight 0 need a tinker-cookbook with TrainOnWhat.CUSTOMIZED")
        if custom:
            for m in conv:
                m.setdefault("trainable", m.get("role") == "assistant")
        for model_input, weights in renderer.build_supervised_examples(conv, train_on_what=TrainOnWhat.CUSTOMIZED if custom else TrainOnWhat.ALL_ASSISTANT_MESSAGES):
            if model_input.length > MAX_LEN:
                skipped += 1
                continue
            tokens += model_input.length
            data.append(datum_from_model_input_weights(model_input, weights, max_length=MAX_LEN, reduction="mean"))
    print(f"{len(rows)} conversations -> {len(data)} examples, {tokens} tokens, {skipped} over {MAX_LEN}")
    if a.dry_run or not data:
        return

    service = tinker.ServiceClient()
    client = service.create_lora_training_client(base_model=a.base, rank=a.rank)
    if hasattr(client, "result"):
        client = client.result()
    t0 = time.time()
    steps = a.epochs * ((len(data) + a.batch - 1) // a.batch)
    step = 0
    for epoch in range(a.epochs):
        import random

        random.Random(epoch).shuffle(data)
        for i in range(0, len(data), a.batch):
            lr = a.lr * max(0.0, 1 - step / steps)
            fb = client.forward_backward(data[i : i + a.batch], loss_fn="cross_entropy")
            opt = client.optim_step(tinker.AdamParams(learning_rate=lr, beta1=0.9, beta2=0.95, eps=1e-8))
            res = fb.result()
            opt.result()
            nll = res.metrics.get("loss:sum", res.metrics.get("loss", float("nan"))) if res.metrics else float("nan")
            step += 1
            print(f"epoch {epoch + 1} step {step}/{steps} loss {nll:.4f} ({time.time() - t0:.0f}s)", flush=True)
            if a.save_every and step % a.save_every == 0 and step < steps:
                ckpt = client.save_weights_for_sampler(name=f"{a.name}-step{step}").result().path
                print(json.dumps({"checkpoint": ckpt, "step": step}), flush=True)
    path = client.save_weights_for_sampler(name=a.name).result().path
    print(json.dumps({"sampler": path, "step": step, "base": a.base, "examples": len(data), "tokens": tokens, "seconds": round(time.time() - t0)}))


if __name__ == "__main__":
    main()
