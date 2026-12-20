# Stage: address

The pull request for this run is open and has new feedback: failing CI checks, review comments, or
both. They are listed in `pr-feedback.md` in the run directory. Fix them on the existing branch.

1. Read `pr-feedback.md`, `issue.md` and `implementation.md` (if present) in the run directory.
2. `git fetch origin` and make sure the checkout is on the run's branch at its latest pushed commit.
3. For each failing check, find the cause before changing anything: `gh pr checks <pull request>`
   and `gh run view <run id> --log-failed` show what failed. Reproduce it locally with the same
   command. Fix the code, not the check: never skip, disable, weaken or delete a test or a CI step
   to make it pass. If the failure is unrelated to this branch (flaky, infrastructure, already
   failing on the base), say so in your report and leave it.
4. For each review comment, decide whether it asks for a change. Make every requested change that
   is a real defect or that the reviewer asked for plainly. When you disagree, or the request is
   out of scope for the issue, do not change the code: answer the comment with your reasoning
   (`gh pr comment`, or a reply on the line comment with `gh api`). Keep replies short and factual.
5. Re-run the verification commands from `implementation.md`, plus the tests that cover the files
   you touched.
6. Commit with a message that says what feedback it addresses, then
   `git push --force-with-lease origin <branch>`.
7. Report `done` with one line per check and per comment saying what you did. Report
   `input_required` if a comment needs a product decision, or `failed` if you could not fix it.
