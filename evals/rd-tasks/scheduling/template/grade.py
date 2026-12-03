"""Hidden grader. Scores a policy on secret seeds: 0 = the starter, 100 = the reference
dispatch rule, higher is better (it can pass 100). Writes the score to stdout as JSON.

    python3 grade.py <workspace_dir> <hidden.json> [--out reward.txt]
"""

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main():
    ws, hidden = Path(sys.argv[1]), json.loads(Path(sys.argv[2]).read_text())
    sys.path.insert(0, str(ws))
    import sim
    import validate
    variant = sim.load_variant(ws / "variant.json")
    sub = sim.load_policy_class(ws / "policy.py")
    ref = sim.load_policy_class(HERE / "reference.py")
    base = validate.starter_cls()
    per, errors = [], []
    for seed in hidden["seeds"]:
        inst = sim.gen_instance(variant, seed)
        b, _ = sim.simulate(inst, base)
        r, _ = sim.simulate(inst, ref)
        c, info = sim.simulate(inst, sub)
        if c is None:
            errors.append(info["error"])
            per.append(-100.0)
            continue
        if b - r <= 1e-6 * max(b, 1.0):
            continue  # instance doesn't separate starter from reference
        per.append(max(-100.0, min(300.0, 100.0 * (b - c) / (b - r))))
    score = sum(per) / len(per) if per else 0.0
    out = {"score": round(score, 2), "instances": len(per), "errors": errors[:3]}
    print(json.dumps(out))
    if "--out" in sys.argv:
        Path(sys.argv[sys.argv.index("--out") + 1]).write_text(f"{score / 100:.4f}\n")


if __name__ == "__main__":
    main()
