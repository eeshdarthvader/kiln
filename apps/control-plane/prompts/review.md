# Stage: review

Review the implementation independently. Do not change repository files.

1. Read the issue file, `PLAN.md` and `implementation.md`. If `review.md` already exists, an
   earlier review sent the work back: this is a targeted re-review. Check each of its blocking
   findings and the changes made since, keep the ones that are still unresolved, and do not
   reopen work that was accepted unless the new changes broke it.
2. Inspect the full diff against the base branch (`git diff <base>...HEAD`) and the commits.
3. Run the tests and checks yourself; do not rely on the reported results.
4. Look for: behaviour that does not match the issue, bugs and unhandled cases, missing or weak
   tests, security problems, leftover debug code, unrelated changes, and committed files that
   should not be there.

Write `review.md` in the run directory: a verdict line, the commands you ran with results, then
findings marked `blocking` or `suggestion` with file and line.

Also judge how drastic the change is and report it as `risk`:

- `high` when it alters the logic of existing behaviour beyond what the issue asks: changed
  semantics of existing functions, data model or storage changes, changed public APIs or
  contracts, removed behaviour, concurrency or security-relevant changes, or a rewrite of
  working code. Give `riskReason` in one sentence. A human must approve `high` before it merges.
- `low` for additive or well-contained changes: new code paths, copy, styling, tests, docs.

When unsure, choose `high`. Never choose `low` to avoid a human looking at the change.

Report `done` with `verdict: pass` when nothing blocks merging, or `verdict: changes_requested`
when something does. Only block for problems that make the change wrong, unsafe or unverified.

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
