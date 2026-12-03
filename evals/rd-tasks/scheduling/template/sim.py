"""Online scheduling simulator: jobs arrive over time, machines pay a setup time
when they switch job types, and a policy picks what each free machine runs next.

Pure standard library. Deterministic for a given variant and instance seed.
"""

import importlib.util
import json
import math
import random
import time
from pathlib import Path

POLICY_SECONDS = 20.0  # CPU budget for one policy on one instance


def load_variant(path=None):
    path = Path(path) if path else Path(__file__).with_name("variant.json")
    return json.loads(path.read_text())


def gen_instance(variant, seed):
    """One instance: machines, a setup matrix and a stream of jobs."""
    rng = random.Random(f"{variant['name']}:{seed}")
    n_machines = rng.randint(*variant["machines"])
    n_types = rng.randint(*variant["types"])
    n_jobs = rng.randint(*variant["jobs"])
    if variant["hetero"]:
        speeds = [round(rng.uniform(0.6, 1.5), 2) for _ in range(n_machines)]
    else:
        speeds = [1.0] * n_machines

    scale = variant["setup_scale"]
    if variant["setup"] == "families":
        n_fam = max(2, n_types // 3)
        fam = [rng.randrange(n_fam) for _ in range(n_types)]
        setup = [[0.0 if a == b else
                  (rng.uniform(0.5, 2.0) if fam[a] == fam[b] else rng.uniform(6.0, 14.0)) * scale
                  for b in range(n_types)] for a in range(n_types)]
    else:
        setup = [[0.0 if a == b else rng.uniform(1.0, 12.0) * scale
                  for b in range(n_types)] for a in range(n_types)]
    setup = [[round(x, 2) for x in row] for row in setup]

    type_mean = [rng.uniform(4.0, 16.0) for _ in range(n_types)]
    type_share = [rng.random() + 0.2 for _ in range(n_types)]
    weights = variant["weights"]

    mean_p = sum(m * s for m, s in zip(type_mean, type_share)) / sum(type_share)
    mean_setup = sum(sum(r) for r in setup) / (n_types * max(1, n_types - 1))
    load = rng.uniform(*variant["load"])
    # Work per job if roughly a third of jobs pay an average setup.
    work = mean_p + mean_setup / 3
    gap = work / (sum(speeds) * load)

    jobs, t = [], 0.0
    for j in range(n_jobs):
        t += rng.expovariate(1.0 / gap)
        ty = rng.choices(range(n_types), weights=type_share)[0]
        p = round(max(1.0, rng.gauss(type_mean[ty], 0.3 * type_mean[ty])), 2)
        slack = p * rng.uniform(*variant["due_slack"])
        jobs.append({"id": j, "type": ty, "p": p, "w": rng.choice(weights),
                     "release": round(t, 2), "due": round(t + slack, 2)})
    return {"seed": seed, "speeds": speeds, "setup": setup, "n_types": n_types,
            "jobs": jobs, "lookahead": variant["lookahead"], "objective": variant["objective"]}


def objective(inst, done):
    """Cost of a finished schedule (lower is better). done maps job id to completion."""
    total = 0.0
    for job in inst["jobs"]:
        c = done[job["id"]]
        late = max(0.0, c - job["due"])
        if inst["objective"] == "weighted_tardiness":
            total += job["w"] * late
        elif inst["objective"] == "weighted_flow":
            total += job["w"] * (c - job["release"])
        elif inst["objective"] == "weighted_late_jobs":
            total += job["w"] * (100.0 if late > 0 else 0.0) + 0.01 * late
        else:
            raise ValueError(inst["objective"])
    return total


def load_policy_class(path):
    spec = importlib.util.spec_from_file_location(f"policy_{abs(hash(str(path)))}", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.Policy


def simulate(inst, policy_cls):
    """Run one instance. Returns (cost, info) where info has 'error' if the policy broke a rule."""
    jobs = inst["jobs"]
    by_release = sorted(jobs, key=lambda j: (j["release"], j["id"]))
    machines = [{"id": i, "speed": s, "free_at": 0.0, "last_type": None}
                for i, s in enumerate(inst["speeds"])]
    public = {"speeds": list(inst["speeds"]), "setup": [list(r) for r in inst["setup"]],
              "n_types": inst["n_types"], "lookahead": inst["lookahead"],
              "objective": inst["objective"], "n_jobs": len(jobs)}
    spent = 0.0
    t0 = time.process_time()
    policy = policy_cls(public)
    spent += time.process_time() - t0

    pending = {}   # released, not started
    upcoming = {}  # announced, not released
    done = {}
    nxt = 0        # next job in by_release not yet announced
    t = 0.0
    while len(done) < len(jobs):
        # Announce and release.
        while nxt < len(by_release) and by_release[nxt]["release"] - inst["lookahead"] <= t + 1e-9:
            upcoming[by_release[nxt]["id"]] = dict(by_release[nxt])
            nxt += 1
        for jid in [j for j, job in upcoming.items() if job["release"] <= t + 1e-9]:
            pending[jid] = upcoming.pop(jid)

        free = [m for m in machines if m["free_at"] <= t + 1e-9]
        for m in free:
            if not pending:
                break
            view = [dict(m2) for m2 in machines]
            t0 = time.process_time()
            choice = policy.choose(t, m["id"], list(pending.values()), list(upcoming.values()), view)
            spent += time.process_time() - t0
            if spent > POLICY_SECONDS:
                return None, {"error": f"policy used more than {POLICY_SECONDS:.0f}s of CPU"}
            if choice is None:
                continue
            if choice not in pending:
                return None, {"error": f"choose() returned {choice!r}, not a pending job id"}
            job = pending.pop(choice)
            s = 0.0 if m["last_type"] is None else inst["setup"][m["last_type"]][job["type"]]
            finish = t + s + job["p"] / m["speed"]
            m["free_at"], m["last_type"] = finish, job["type"]
            done[job["id"]] = finish

        # Next event: an announcement, a release or a machine coming free.
        cands = [m["free_at"] for m in machines if m["free_at"] > t + 1e-9]
        if nxt < len(by_release):
            cands.append(by_release[nxt]["release"] - inst["lookahead"])
        cands += [job["release"] for job in upcoming.values()]
        cands = [c for c in cands if c > t + 1e-9]
        if not cands:
            if pending:
                return None, {"error": "policy left jobs waiting with nothing left to happen"}
            break
        t = min(cands)
    return objective(inst, done), {"cpu": round(spent, 3)}
