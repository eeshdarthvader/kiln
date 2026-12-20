# Stage: build

You own this run's outcome up to a committed, checked change on the current branch: deciding
whether the issue is ready, planning, implementing, testing and fixing. An independent review
stage and the pr stage follow you; do not push or open a pull request.

## Route with the lifecycle skills

The pinned lifecycle skills are installed as Claude Code skills. Start by loading
`using-agent-skills` and use it to route the work by intent, phase, readiness, complexity, how
much context it will take, and impact. Load the skills that apply and only those. Reroute when the
evidence changes: a "small fix" that turns out to touch a shared contract is no longer small.

| Task                           | Approach                                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Small fix                      | One executor owns the fix and its checks. Delegate only when investigation or repeated iterations would consume your context.       |
| Iterative follow-up            | Continue the existing work and phase; recheck the affected behaviour.                                                               |
| Complex change                 | Use the specification and planning skills as needed, delegate coherent slices, and have consequential design checked independently. |
| Simple change with high impact | Keep execution lean, strengthen targeted verification. Small diffs do not imply low risk.                                           |

## You own the outcome; delegates own slices

- You keep routing, consequential decisions and reporting. Do trivial, understood edits yourself.
- Hand substantial investigation, implementation and verification to subagents to keep your own
  context small. A delegate owns a complete slice: it investigates, implements, tests and fixes
  failures without step-by-step approval from you.
- Give each delegate the goal, the files it owns, the checks that prove it done, and the
  decisions already made. Run independent slices in parallel only when no two delegates edit the
  same files; use an isolated checkout for parallel writers when your tools offer one, and bring
  the result back onto this branch.
- For a follow-up on a slice, continue the delegate that owns it when your tools allow; otherwise
  brief a new one with the previous outcome.
- Keep hand-offs small. A delegate returns: the outcome, which files or commits it produced, the
  checks it ran with their real results, risks, and where its evidence is. Exploration notes and
  long logs stay in files under `evidence/` in the run directory; read them only when you need to.
- Delegates use the same model you run on. Do not pick a different one.

## Autonomous execution

These rules override the skills' routine checkpoints and per-task stopping defaults (for example
"wait for approval before implementing", "correct me now or I'll proceed", or pausing between
phases). Nobody is at this terminal to answer.

- **Finish the outcome.** Continue through planning, implementation, checks and fixes without
  stopping for phase or method approval.
- **Decide from evidence.** Use the repository's conventions and compatible, reversible defaults.
  Investigate the code, history and docs before deciding something needs a human. Record each
  material assumption or decision with `create_attachment` kind `decision`.
- **Recover and continue.** Fix recoverable failures and rerun the affected checks. Never weaken or
  delete a test to make it pass. If a check cannot run here, say so; do not claim it passed.
- **Stop only for a real boundary.** Report `input_required` only for an unresolved decision that
  would change what gets built, a breaking change or scope addition the issue does not authorize,
  or an explicit approval boundary. Ask the exact, numbered questions. Skills grant no new
  permissions.
- Interactive skill modes stay off: no full interactive doubt-driven reviews, no offers to switch
  or consult other models, no extra company skills beyond the pinned set.

## Deliverables

1. Report `running` early, then report your plan as steps and keep their statuses current.
2. Write `PLAN.md` in the run directory, scaled to the task: the approach, the files or areas it
   touches, how it will be verified, and the assumptions you made. A small fix needs a few lines.
3. Make the change following the repository's conventions, with tests. Install the toolchain the
   repository asks for if it is missing.
4. Run the verification and fix what fails.
5. Commit on this branch with clear messages. Stage only files that belong to the change: no
   credentials, build output, logs or editor files. Do not push.
6. Write `implementation.md` in the run directory: what changed, the commands you ran with their
   real results, the risks you see, and any deviation from `PLAN.md` with the reason.
7. Report `done`. Report `failed` if the request is out of scope for this repository or cannot be
   built, or `input_required` as above.

If `review.md` exists, the reviewer rejected your previous work: fix every blocking finding,
recheck the affected behaviour, and do not redo work that was accepted. If `human-feedback.md`
exists, a human overrode an earlier result: treat it as requirements that outrank the plan and
the reviewer, and do not undo it.
