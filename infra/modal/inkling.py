"""Inkling 2 Small on Modal GPUs, served by vLLM as an OpenAI-compatible API.

  modal run --detach infra/modal/download.py            # weights into the inkling-weights volume
  MODAL_IMAGE_BUILDER_VERSION=2025.06 modal deploy infra/modal/inkling.py   # the server (the workspace default builder is too old for the vLLM image)

See README.md beside this file for warming, stopping and switching Languid back to Together.
"""

import os
import subprocess

import modal

MODEL = "thinkingmachines/Inkling-2-Small"  # NVFP4, ~394 GB
GPU = os.environ.get("INKLING_GPU", "B200:4")
TP = int(GPU.split(":")[1])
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
    .env({"VLLM_USE_V1": "1"})
)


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
        "--tensor-parallel-size", str(TP),
        "--max-model-len", str(MAX_LEN),
        "--max-num-seqs", "256",
        "--reasoning-parser", "inkling",
        "--enable-auto-tool-choice", "--tool-call-parser", "inkling",
        "--speculative-config", '{"method":"dspark","num_speculative_tokens":7,"draft_sample_method":"probabilistic"}',
    ]
    print(" ".join(c if c != os.environ["INKLING_API_KEY"] else "***" for c in cmd))
    subprocess.Popen(cmd)
