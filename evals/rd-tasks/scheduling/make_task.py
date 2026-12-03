"""Make one scheduling task from a seed, in Harbor's task layout.

    python3 make_task.py <seed> <out_dir>

Each seed picks a variant (objective, setup structure, machine mix, load, lookahead).
The solver sees environment/workspace; tests/ and solution/ stay hidden.
"""

import json
import random
import secrets
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
T = HERE / "template"

OBJECTIVES = {
    "weighted_tardiness": "the total weighted tardiness: the sum over jobs of w * max(0, completion - due)",
    "weighted_flow": "the total weighted flow time: the sum over jobs of w * (completion - release)",
    "weighted_late_jobs": "the weighted number of late jobs: 100 * w for each job that finishes after its due time, plus 0.01 * its lateness",
}


def variant_for(seed):
    rng = random.Random(f"variant:{seed}")
    obj = rng.choice(list(OBJECTIVES))
    lo_m = rng.randint(1, 4)
    lo_t = rng.randint(3, 6)
    lo_j = rng.choice([150, 250, 400])
    return {
        "name": f"sched-{seed}",
        "objective": obj,
        "machines": [lo_m, lo_m + rng.randint(0, 3)],
        "types": [lo_t, lo_t + rng.randint(0, 4)],
        "jobs": [lo_j, lo_j + 100],
        "hetero": rng.random() < 0.5,
        "setup": rng.choice(["random", "families"]),
        "setup_scale": round(rng.uniform(0.5, 1.5), 2),
        "load": sorted([round(rng.uniform(0.75, 0.95), 2), round(rng.uniform(0.85, 1.0), 2)]),
        "due_slack": [1.0, round(rng.uniform(3.0, 8.0), 1)],
        "weights": rng.choice([[1], [1, 2, 3], [1, 1, 1, 2, 5, 10]]),
        "lookahead": rng.choice([0, 0, 10, 30]),
    }


def instruction(v):
    hetero = ("Machines run at different speeds: a job of size p takes p / speed on a machine."
              if v["hetero"] else "All machines run at speed 1.")
    setup = ("Job types fall into families: switching within a family is cheap, across families expensive."
             if v["setup"] == "families" else "Setup times between types are random and asymmetric.")
    look = (f"Jobs are announced {v['lookahead']} time units before they are released, and show in `upcoming`."
            if v["lookahead"] else "Jobs are not announced in advance: `upcoming` is always empty.")
    return f"""# Online scheduling with setup times

Jobs arrive over time at a shop of identical-purpose machines. Each job has a type, a size `p`,
a weight `w`, a release time and a due time. A machine that switches from one job type to another
first pays a setup time (`setup[a][b]`, from type a to type b; zero for the same type and for a
machine's first job). Jobs run to completion once started. {hetero} {setup} {look}

Write the policy that decides what each free machine runs next. Minimise {OBJECTIVES[v['objective']]}.

## Files

All work happens in `/workspace`.

- `policy.py`: the starter policy (first come, first served). This is the only file graded. Edit it freely;
  it must keep a `Policy` class with `__init__(self, info)` and `choose(self, t, machine, pending, upcoming, machines)`.
- `sim.py`: the simulator and the instance generator. Read it to learn the rules exactly; don't edit it,
  because the grader uses its own copy.
- `variant.json`: the generator's settings for this task. Hidden test instances come from the same settings.
- `validate.py`: `python3 validate.py` scores `policy.py` on seeds 0 to 19 against the starter. Run it often.

## Rules

- `choose()` returns the id of a job in `pending` or `None` (stay idle until the next event).
- A policy gets {20} seconds of CPU per instance. Plain Python 3.12 with the standard library only.
- The hidden test uses about 40 other seeds. The score is 0 for the starter and 100 for a well-known
  dispatch rule that isn't given to you; beating it scores above 100.

## Deliverable

Leave your best policy in `/workspace/policy.py`, then reply with what it does and your last
`validate.py` result. Keep notes of what you tried in `/workspace/notes.md`.
"""


def main():
    seed, out = int(sys.argv[1]), Path(sys.argv[2])
    v = variant_for(seed)
    ws = out / "environment" / "workspace"
    ws.mkdir(parents=True, exist_ok=True)
    for f in ["sim.py", "policy.py", "validate.py"]:
        shutil.copy(T / f, ws / f)
    (ws / "variant.json").write_text(json.dumps(v, indent=2) + "\n")
    (out / "instruction.md").write_text(instruction(v))

    tests = out / "tests"
    tests.mkdir(exist_ok=True)
    for f in ["grade.py", "reference.py"]:
        shutil.copy(T / f, tests / f)
    rng = random.Random(secrets.randbits(64))
    (tests / "hidden.json").write_text(json.dumps({"seeds": [rng.randrange(10**6, 10**9) for _ in range(40)]}) + "\n")
    (tests / "test.sh").write_text(
        "#!/bin/sh\nset -e\nmkdir -p /logs/verifier\n"
        "python3 /tests/grade.py /workspace /tests/hidden.json --out /logs/verifier/reward.txt\n")

    sol = out / "solution"
    sol.mkdir(exist_ok=True)
    shutil.copy(T / "reference.py", sol / "reference.py")
    (sol / "solve.sh").write_text("#!/bin/sh\ncp /solution/reference.py /workspace/policy.py\n")

    (out / "environment" / "Dockerfile").write_text(
        "FROM python:3.12-slim\nWORKDIR /workspace\nCOPY workspace/ /workspace/\n")
    (out / "task.toml").write_text(f"""schema_version = "1.3"

[task]
name = "languid-rd/{v['name']}"
description = "Online scheduling with setup times: {v['objective']}."
keywords = ["languid-rd", "scheduling", "heuristics"]

[metadata]
category = "Applied"
metric = "normalised score: 0 = starter, 100 = reference dispatch rule"
direction = "higher_better"

[agent]
timeout_sec = 3600.0

[verifier]
timeout_sec = 900.0

[environment]
cpus = 2
memory_mb = 4096
gpus = 0
""")
    print(json.dumps(v))


if __name__ == "__main__":
    main()
