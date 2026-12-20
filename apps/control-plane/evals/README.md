# Grading pipeline modes

Kiln can drive a run two ways (`FACTORY_PIPELINE`):

- `staged`: six fresh agents (`classify`, `plan`, `plan-review`, `implement`, `review`, `pr`)
  with files as the only hand-off.
- `build`: one `build` agent owns the outcome with the pinned lifecycle skills and delegates large
  slices to subagents, then the same independent `review` and `pr` stages run.

This folder grades one against the other on the same issues, model and checks, so the switch is
decided by numbers rather than impressions.

## What is measured

| Measure                         | Where it comes from                                                                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Passed                          | The run opened a pull request and the case's hidden checks passed on it                                                                             |
| Total tokens, cost              | Summed from the API usage in every stage's Claude Code transcript                                                                                   |
| Main-agent tokens, peak context | The same, for the stage agents only (subagents counted separately)                                                                                  |
| Wall time, agent time           | Stage start and end times                                                                                                                           |
| Stage attempts, send-backs      | The run's stage records                                                                                                                             |
| Human interruptions             | Agent questions plus holds the run raised itself (critical change, blockers surviving a re-review); L0 gates and the planned follow-up do not count |
| Follow-up iteration time        | From the harness sending a case's follow-up to the run finishing                                                                                    |

Token counts are what the API reported, request by request (`GET /v1/runs/:id/usage`), not
estimates. Efficiency is compared on passing runs only: a cheap failure is not a saving.

## The grade

Quality is a gate. The candidate (the second mode, `build` by default) gets an **F** if fewer of
its runs pass overall, or if a case passed every baseline run and no candidate run. Past the gate,
the grade reads the median total tokens and median wall time per passing run:

| Grade | Tokens and wall time    |
| ----- | ----------------------- |
| A     | Both at least 20% lower |
| B     | Both lower              |
| C     | One lower               |
| D     | Neither lower           |

The report flags when the two modes' ranges overlap: with few trials that difference may be noise,
so add trials before acting on it. Saving context in the main agent can cost more tokens in total;
the report shows both so that trade-off is visible.

## Case types

Each case is one of the four task types the build mode is designed around:

| Type          | What it exercises                                                                    |
| ------------- | ------------------------------------------------------------------------------------ |
| `small-fix`   | One executor, one fix, its checks                                                    |
| `follow-up`   | The harness sends `followUp` as a human send-back after review; the builder resumes  |
| `complex`     | Planning and delegating coherent slices                                              |
| `high-impact` | A small diff with high stakes: `expectRisk: "high"` requires the reviewer to flag it |

Hidden checks live in `graders/<case>/`. They are copied over the finished branch and run with the
case's `command`, so the agent never sees them.

## Running it

1. From `apps/control-plane`, create a sandbox repository from `evals/sandbox/` (its own repo, so pull requests land there):

   ```bash
   cp -R evals/sandbox ~/kiln-eval-sandbox && cd ~/kiln-eval-sandbox && git init -b main && git add . && git commit -m "Sandbox" && gh repo create your-org/kiln-eval-sandbox --private --source . --push
   ```

2. Copy `suite.example.json` to `suite.json` and set `repo`. Keep the sandbox at autonomy L1 (no
   `.factory/policy.json`) so nothing merges. For the `follow-up` case to fire, the run has to stop
   for approval after review: set `"autonomy": "L0"` in the sandbox's `.factory/policy.json`. The
   harness approves the other gates; L0 gates are not counted as interruptions.
3. Start the factory with the model you want to compare on (`FACTORY_AGENT_MODEL`) and a
   `FACTORY_MAX_RUNS` at least as large as the suite's `concurrency`. Rebuild the agent image
   first (`make agent-image`): it carries the skills and the transcript capture.
4. Run the suite from `apps/control-plane`:

   ```bash
   npm run eval -- --suite evals/suite.json --grader-image localhost/factory-agent:latest --cleanup
   ```

   `--grader-image` runs the hidden checks in a container: they execute agent-written code.
   Without it they run on your machine. `--cleanup` closes the eval issues and pull requests.

Results go to `evals/results/<time>/`: `report.md` (grade first, then the numbers) and
`results.json` (every trial, re-renderable with `npm run eval -- --report <file>`). Each run's
transcripts stay in the factory's run directory under `agent/<stage>/` for inspection.

## Caveats

- The harness opens real issues and pull requests in the sandbox and spends real tokens:
  cases × modes × trials runs.
- A run that stops with an agent question fails its trial; the harness does not answer.
- Run both modes in one suite run. The harness alternates which mode goes first in each trial, so
  changes in API speed during the run affect both alike.
