"""Your scheduling policy. The simulator calls choose() whenever a machine is free
and at least one released job is waiting. Edit anything in this file.

See instruction.md for the rules and validate.py to score it.
"""


class Policy:
    def __init__(self, info):
        # info: speeds, setup (setup[a][b] = time to switch from type a to type b),
        # n_types, lookahead, objective, n_jobs
        self.info = info

    def choose(self, t, machine, pending, upcoming, machines):
        """Return the id of a pending job for `machine` to start now, or None to leave it idle
        until the next event (a job is announced or released, or a machine comes free).

        t        current time
        machine  index of the free machine
        pending  released jobs not yet started: dicts with id, type, p, w, release, due
        upcoming announced jobs not yet released (same fields), up to `lookahead` ahead
        machines every machine: id, speed, free_at, last_type (None before its first job)
        """
        # Starter: first come, first served.
        return min(pending, key=lambda j: (j["release"], j["id"]))["id"]
