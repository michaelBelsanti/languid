# Remote step workers for Languid (src/remote-steps.ts, src/step-worker.ts).
#
# The service spawns `work` when agent steps are waiting. Each call runs one Node worker
# that claims steps from the service, runs advance() on each and posts the replies back, then exits
# once it has been idle for two minutes. Nothing stays warm beyond that: no min containers, no GPUs.
#
# The worker is TypeScript; Modal Functions are Python, so this is a thin shim around `node`.
#
# Deploy:  modal deploy infra/modal/steps.py
# Secret:  `languid-steps` with LANGUID_STEP_HOST (`just secrets modal`). Each spawn passes the worker its own
#          short-lived token (src/worker-token.ts); the service's LANGUID_STEP_SECRET never leaves it.
# Smoke:   modal run infra/modal/steps.py::smoke   (one model-free step through the image, no service)

import os
import pathlib
import subprocess

import modal

# Modal's image builder version, pinned here instead of taken from the workspace (whose default is 2023.12, the
# oldest Modal supports), so `just deploy-host` builds on every computer. `modal deploy`/`modal run` read it when they
# build the image, after importing this file. Changing it rebuilds every layer once. Same in jobs.py and steps.py.
os.environ["MODAL_IMAGE_BUILDER_VERSION"] = "2026.10"

# The repo root, locally; in the container this file sits alone in /root, and the image is already built.
ROOT = pathlib.Path(__file__).resolve().parents[2] if modal.is_local() else pathlib.Path("/")
# Keep in step with package.json (test/remote-steps.test.ts checks).
PI_AI = "1.10.0"

image = (
    modal.Image.from_registry("node:22-slim", add_python="3.12")
    # The service spawns `work` from Modal's JS client, which sends the call's arguments as CBOR;
    # without cbor2 every call fails before the function starts.
    .pip_install("cbor2")
    .workdir("/app")
    .run_commands(
        "echo '{\"type\":\"module\",\"private\":true}' > package.json",
        f"npm install --omit=dev --no-audit --no-fund @earendil-works/pi-ai@{PI_AI}",
    )
    .add_local_file(ROOT / "src/step.ts", "/app/src/step.ts")
    .add_local_file(ROOT / "src/step-worker.ts", "/app/src/step-worker.ts")
    .add_local_file(ROOT / "src/config.ts", "/app/src/config.ts")
)

app = modal.App("languid-steps")


@app.function(
    image=image,
    secrets=[modal.Secret.from_name("languid-steps")],
    cpu=0.125,
    memory=512,
    timeout=30 * 60,
    max_containers=4,
    scaledown_window=2,
)
def work(host: str = "", token: str = ""):
    """One worker until idle. `host` overrides LANGUID_STEP_HOST, for testing against another service; `token` is
    the worker's own token from the service that spawned it."""
    env = {**os.environ, **({"LANGUID_STEP_HOST": host} if host else {}), **({"LANGUID_WORKER_TOKEN": token} if token else {})}
    subprocess.run(["node", "src/step-worker.ts"], check=True, env=env)


@app.function(image=image, timeout=120)
def smoke():
    """One step through advance() with a stand-in model call: checks node, pi and step.ts load."""
    script = """
import { advance, directLane } from './src/step.ts'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import { streamSimple } from '@earendil-works/pi-ai/compat'
if (typeof streamSimple !== 'function') throw new Error('pi compat streamSimple missing')
const message = { role: 'assistant', content: [{ type: 'text', text: 'ok' }], stopReason: 'stop', usage: {}, timestamp: Date.now() }
const fake = { streamSimple: () => { const s = createAssistantMessageEventStream(); queueMicrotask(() => { s.push({ type: 'done', reason: 'stop', message }); s.end() }); return s } }
const step = await advance({ thread: '', latency: 'soon', model: { provider: 'x', id: 'y' }, context: { messages: [] } }, [directLane(fake, 0)], 0)
console.log(JSON.stringify({ next: step.next, text: step.message.content[0].text, node: process.version }))
"""
    out = subprocess.run(["node", "--input-type=module", "-e", script], check=True, capture_output=True, text=True)
    print(out.stdout.strip())
    return out.stdout.strip()
