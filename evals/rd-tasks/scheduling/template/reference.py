"""Reference policy: ATCS (Apparent Tardiness Cost with Setups), a classic dispatch rule.
Used only to normalise scores; never shown to the solver."""

import math


class Policy:
    def __init__(self, info):
        self.info = info
        self.setup = info["setup"]
        n = info["n_types"]
        off = [self.setup[a][b] for a in range(n) for b in range(n) if a != b]
        self.sbar = (sum(off) / len(off)) if off else 1.0

    def choose(self, t, machine, pending, upcoming, machines):
        m = machines[machine]
        speed, last = m["speed"], m["last_type"]
        pbar = sum(j["p"] for j in pending) / len(pending) / speed
        obj = self.info["objective"]

        def s(j):
            return 0.0 if last is None else self.setup[last][j["type"]]

        if obj == "weighted_flow":
            return max(pending, key=lambda j: j["w"] / (j["p"] / speed + s(j)))["id"]
        k1, k2 = 2.0, 0.7
        best, best_v = None, -1.0
        for j in pending:
            p = j["p"] / speed
            slack = max(j["due"] - p - t, 0.0)
            v = j["w"] / p * math.exp(-slack / (k1 * pbar)) * math.exp(-s(j) / (k2 * self.sbar))
            if obj == "weighted_late_jobs" and j["due"] - p - s(j) - t < 0:
                v *= 0.05  # already lost: run it late
            if v > best_v:
                best, best_v = j["id"], v
        return best
