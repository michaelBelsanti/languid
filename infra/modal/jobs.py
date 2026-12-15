# Job workers for Languid (src/remote-jobs.ts, src/job-worker.ts): eval trials and episode replays.
#
# The service spawns `work` when trials or replays are waiting. Each call runs one Node worker that claims jobs,
# runs each on an in-memory copy of the agent (the service's own Harness and runTrial, so the image carries the
# service's code and packages, as deploy/fly/Dockerfile does), calls back for every model call and judge question,
# and exits after a minute idle. Nothing stays warm: no min containers, no GPUs.
#
# Deploy:  modal deploy infra/modal/jobs.py
# Secret:  `languid-steps` (LANGUID_STEP_HOST), shared with infra/modal/steps.py. Each spawn passes the worker its own
#          short-lived token (src/worker-token.ts).
# Smoke:   modal run infra/modal/jobs.py::smoke   (one trial on a stand-in model, no service)

import os
import pathlib
import subprocess

import modal

# Modal's image builder version, pinned here instead of taken from the workspace (whose default is 2023.12, the
# oldest Modal supports), so `just deploy-host` builds on every computer. `modal deploy`/`modal run` read it when they
# build the image, after importing this file. Changing it rebuilds every layer once. Same in jobs.py and steps.py.
os.environ["MODAL_IMAGE_BUILDER_VERSION"] = "2026.10"

# The repo root, locally; in the container the image is already built.
ROOT = pathlib.Path(__file__).resolve().parents[2] if modal.is_local() else pathlib.Path("/")
# The commit the image carries: a job from a service on another commit is refused and runs on the service, so a
# host deploy (`just deploy-host`, which deploys this too) never grades with stale code.
COMMIT = (
    subprocess.run(["git", "rev-parse", "--short=12", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    if modal.is_local()
    else os.environ.get("LANGUID_COMMIT", "")
)

image = (
    # The host's Node (deploy/fly/Dockerfile).
    modal.Image.from_registry("node:24-slim", add_python="3.12")
    # The service spawns `work` from Modal's JS client, which sends the call's arguments as CBOR.
    .pip_install("cbor2")
    .workdir("/app")
    .add_local_file(ROOT / "package.json", "/app/package.json", copy=True)
    .add_local_file(ROOT / "pnpm-lock.yaml", "/app/pnpm-lock.yaml", copy=True)
    .add_local_file(ROOT / "pnpm-workspace.yaml", "/app/pnpm-workspace.yaml", copy=True)
    .add_local_file(ROOT / "packages/pi-languid/package.json", "/app/packages/pi-languid/package.json", copy=True)
    .run_commands("corepack enable && pnpm install --frozen-lockfile --prod")
    .env({"LANGUID_COMMIT": COMMIT})
    .add_local_file(ROOT / "tsconfig.json", "/app/tsconfig.json")
    .add_local_file(ROOT / "client-release.json", "/app/client-release.json")
    .add_local_dir(ROOT / "src", "/app/src")
    .add_local_dir(ROOT / "lexicons", "/app/lexicons")
)

app = modal.App("languid-jobs")


@app.function(
    image=image,
    secrets=[modal.Secret.from_name("languid-steps")],
    cpu=0.5,
    memory=1024,
    timeout=30 * 60,
    max_containers=3,
    scaledown_window=2,
)
def work(host: str = "", token: str = ""):
    """One worker until idle. `host` overrides LANGUID_STEP_HOST, for testing against another service; `token` is
    the worker's own token from the service that spawned it."""
    env = {**os.environ, "LANGUID_HOME": "/tmp/languid", **({"LANGUID_STEP_HOST": host} if host else {}), **({"LANGUID_WORKER_TOKEN": token} if token else {})}
    subprocess.run(["node", "src/job-worker.ts"], check=True, env=env)


@app.function(image=image, cpu=0.5, memory=1024, timeout=180)
def smoke():
    """One trial through runTrialJob on a stand-in model: checks the image loads the Harness and runs a case."""
    out = subprocess.run(["node", "src/job-smoke.ts"], check=True, capture_output=True, text=True, env={**os.environ, "LANGUID_HOME": "/tmp/languid"})
    print(out.stdout.strip())
    return out.stdout.strip()
