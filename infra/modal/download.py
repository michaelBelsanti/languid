"""Inkling 2 Small weights into the inkling-weights volume: modal run --detach infra/modal/download.py"""

import os

import modal

MODEL = "thinkingmachines/Inkling-2-Small"
WEIGHTS = "/weights"

app = modal.App("inkling-download")
volume = modal.Volume.from_name("inkling-weights", create_if_missing=True)
image = modal.Image.debian_slim(python_version="3.12").pip_install("huggingface_hub[hf_transfer,hf_xet]>=0.34")


@app.function(image=image, volumes={WEIGHTS: volume}, timeout=6 * 3600, cpu=8, memory=16384)
def download(repo: str = MODEL):
    from huggingface_hub import snapshot_download

    os.environ["HF_HUB_ENABLE_HF_TRANSFER"] = "1"
    path = snapshot_download(repo, local_dir=f"{WEIGHTS}/{repo}", max_workers=32)
    # config.json names the generic modelopt NVFP4 quantization, which vLLM prefers over --quantization
    # inkling2 and the model then refuses. Without it vLLM reads hf_quant_config.json, the real one.
    import json
    cfg = f"{path}/config.json"
    c = json.load(open(cfg))
    if c.pop("quantization_config", None):
        json.dump(c, open(cfg, "w"), indent=2)
    volume.commit()
    print("done:", path)


@app.local_entrypoint()
def main(repo: str = MODEL):
    download.remote(repo)
