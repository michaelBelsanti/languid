"""Score policy.py on the validation instances (seeds 0-19).

    python3 validate.py [path/to/policy.py] [--seeds 0-19]

Prints each instance's cost (lower is better) against the starter's, and the mean
improvement. The hidden test uses different seeds from the same generator.
"""

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import sim  # noqa: E402

STARTER = '''
class Policy:
    def __init__(self, info):
        pass
    def choose(self, t, machine, pending, upcoming, machines):
        return min(pending, key=lambda j: (j["release"], j["id"]))["id"]
'''


def starter_cls():
    ns = {}
    exec(STARTER, ns)
    return ns["Policy"]


def main():
    args = sys.argv[1:]
    seeds = range(0, 20)
    if "--seeds" in args:
        i = args.index("--seeds")
        a, b = args[i + 1].split("-")
        seeds = range(int(a), int(b) + 1)
        del args[i:i + 2]
    path = Path(args[0]) if args else HERE / "policy.py"
    variant = sim.load_variant()
    cls = sim.load_policy_class(path)
    base = starter_cls()
    gains = []
    for seed in seeds:
        inst = sim.gen_instance(variant, seed)
        b, _ = sim.simulate(inst, base)
        c, info = sim.simulate(inst, cls)
        if c is None:
            print(f"seed {seed:3d}  ERROR {info['error']}")
            gains.append(-100.0)
            continue
        g = 100.0 * (b - c) / b if b > 0 else 0.0
        gains.append(g)
        print(f"seed {seed:3d}  cost {c:12.1f}  starter {b:12.1f}  {g:+6.1f}%  cpu {info['cpu']}s")
    print(f"mean improvement over starter: {sum(gains) / len(gains):+.2f}%")


if __name__ == "__main__":
    main()
