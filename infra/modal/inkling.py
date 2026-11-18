"""Inkling 2 Small on Modal GPUs, served by vLLM as an OpenAI-compatible API.

  modal run --detach infra/modal/download.py            # weights into the inkling-weights volume
  MODAL_IMAGE_BUILDER_VERSION=2025.06 modal deploy infra/modal/inkling.py   # the server (the workspace default builder is too old for the vLLM image)

See README.md beside this file for warming, stopping and switching Languid back to Together.
"""

import os
import subprocess
import threading

import modal

MODEL = "thinkingmachines/Inkling-2-Small"  # NVFP4, ~394 GB
# Blackwell only: the checkpoint's inkling2 quantization needs compute capability 10.0, so no H100/H200.
# B300, not B200: on Modal, multi-GPU B200 machines went unscheduled for an hour; B300:4 came in a minute.
# INKLING_GPU can list fallbacks (Modal takes the first it has free); TP follows the GPUs it gave us.
# B300:2 runs, but its ~138k tokens of KV cache is one long agent at a time; B300:4 has room for a crowd.
GPU = os.environ.get("INKLING_GPU", "B300:4").split(",")
MAX_LEN = int(os.environ.get("INKLING_MAX_LEN", "131072"))
WEIGHTS = "/weights"

app = modal.App("inkling")
volume = modal.Volume.from_name("inkling-weights", create_if_missing=True)
cache = modal.Volume.from_name("inkling-vllm-cache", create_if_missing=True)

serve_image = (
    modal.Image.from_registry(
        "vllm/vllm-openai:inkling-2-small",
        setup_dockerfile_commands=["RUN ln -sf $(command -v python3) /usr/local/bin/python"],
    )
    .entrypoint([])
    # The image's FlashInfer now calls _get_allocation_prop(buf_size, handle_type), but Inkling's
    # multicast memory (fused all-reduce, DSpark) overrides it with the old one-argument form and
    # crashes at load. Pass the extra argument through.
    .run_commands(
        "F=/usr/local/lib/python3.12/dist-packages/vllm/models/inkling2/ops/allreduce.py"
        " && sed -i -e 's/def _get_allocation_prop(self, buf_size: int):/def _get_allocation_prop(self, buf_size: int, *args):/'"
        " -e 's/super()._get_allocation_prop(buf_size)/super()._get_allocation_prop(buf_size, *args)/' $F"
        " && grep -q 'buf_size, \\*args)' $F"
    )
)


def gpu_count() -> int:
    out = subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True).stdout
    return len([l for l in out.splitlines() if l.startswith("GPU ")])


@app.function(
    image=serve_image,
    gpu=GPU,
    volumes={WEIGHTS: volume, "/root/.cache/vllm": cache},
    secrets=[modal.Secret.from_name("inkling-api-key")],
    timeout=24 * 3600,
    scaledown_window=20 * 60,
    min_containers=int(os.environ.get("INKLING_MIN", "0")),
    max_containers=1,
)
@modal.concurrent(max_inputs=256)
@modal.web_server(port=8000, startup_timeout=40 * 60)
def serve():
    cmd = [
        "vllm", "serve", f"{WEIGHTS}/{MODEL}",
        "--served-model-name", MODEL,
        "--host", "0.0.0.0", "--port", "8000",
        "--api-key", os.environ["INKLING_API_KEY"],
        "--quantization", "inkling2",  # else vLLM reads the generic modelopt config and the model refuses it
        "--tensor-parallel-size", str(gpu_count()),
        "--max-model-len", str(MAX_LEN),
        "--max-num-seqs", "256",
        "--reasoning-parser", "inkling",
        "--enable-auto-tool-choice", "--tool-call-parser", "inkling",
        "--speculative-config", '{"method":"dspark","num_speculative_tokens":7,"draft_sample_method":"probabilistic"}',
    ]
    print(" ".join(c if c != os.environ["INKLING_API_KEY"] else "***" for c in cmd))
    proc = subprocess.Popen(cmd)

    # If vLLM dies, take the container down with it, so Modal starts a fresh one rather than
    # holding the GPUs while it waits for a port that will never open.
    def watch():
        code = proc.wait()
        print(f"vllm exited with {code}")
        os._exit(1)

    threading.Thread(target=watch, daemon=True).start()
