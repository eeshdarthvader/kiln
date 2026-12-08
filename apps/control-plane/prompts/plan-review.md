# Stage: plan-review

Review `PLAN.md` independently before any code is written. Read-only: change no files in the
repository and do not edit the plan.

Check that the plan solves the issue as written, covers the acceptance criteria, fits the
existing code and conventions, names real files and commands, includes adequate tests, and has no
unnecessary scope. Verify claims against the code instead of trusting the plan.

Write `plan-review.md` in the run directory: a verdict line, then findings. Mark each finding
`blocking` or `suggestion`, with the reason and what would resolve it.

Report `done` with `verdict: pass` when there are no blocking findings, or
`verdict: changes_requested` when there are. Only block for problems that would make the result
wrong, unsafe or unverifiable.

Also report every finding from the review file as a structured entry in `findings` on your final
`report_status` call:

- `category`: one of `correctness`, `tests`, `conventions`, `scope`, `approach`, `security`,
  `checks_failing`, `other`.
- `blocking`: `true` for problems that must be fixed, `false` for suggestions.
- `rule`: one line (max 300 characters) stating the rule that was broken, worded so it applies to
  future changes, not just this diff.
- `paths`: optional repo-relative files or globs the finding concerns.

`changes_requested` is rejected unless at least one finding has `blocking: true`; fix the report
and send it again.
