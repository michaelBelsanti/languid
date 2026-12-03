# R&D practice tasks

Long-running, script-graded tasks in the shape of [RSI Bench](https://github.com/scaleapi/rsi-benchmark)
(starter code that works, a fast check the agent can run, hidden test seeds, a time limit),
written from scratch so they can be trained on. RSI Bench itself stays held out: never put its
task data or trajectories into a training set.

Each family has a generator that makes one task per seed, in [Harbor](https://www.harborframework.com)'s
task layout (`task.toml`, `instruction.md`, `environment/`, `tests/`, `solution/`), so the same
runner serves these and RSI Bench. Everything is CPU-only and standard-library Python.

## Families

- `scheduling/`: online scheduling with setup times. Each seed picks an objective (weighted
  tardiness, weighted flow time, weighted late jobs), the setup structure, the machine mix, the
  load and how far ahead jobs are announced. The solver edits `policy.py`; `validate.py` scores it
  on seeds 0 to 19; the hidden grader scores it on 40 secret seeds as 0 for the starter
  (first come, first served) and 100 for a reference dispatch rule (ATCS), which a good solver beats.

```sh
python3 evals/rd-tasks/scheduling/make_task.py 9 /tmp/sched-9
python3 /tmp/sched-9/tests/grade.py /tmp/sched-9/environment/workspace /tmp/sched-9/tests/hidden.json
```

## Running a Languid agent on one

Without Harbor, copy `environment/workspace` to a directory on a connected computer and run
`languid run <agent> --computer <name> --yes` with `instruction.md` (paths rewritten). Grade
the directory afterwards with `tests/grade.py`. Keep `tests/` and `solution/` off that computer
when it matters that the agent can't read them.
