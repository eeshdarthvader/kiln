# Addy lifecycle skills (vendored)

Source: https://github.com/addyosmani/agent-skills at commit
`57d90c8b288b6d87787e6451f24af6e095ef4488` (MIT, see `LICENSE`).

The runtime image installs `skills/` as user-level Claude Code skills (`~/.claude/skills`), so
every stage agent discovers them natively. `references/` is the upstream shared reference set;
each skill also carries the copies it links to under `references/shared/`.

Changes from upstream:

- `interview-me` and `idea-refine` are left out. Both wait for a human to answer, and nobody is
  at a factory terminal.
- Nothing else is edited. Factory-specific overrides (no routine phase approvals, reporting,
  review limits) live in the stage prompts, not in these files, so an upgrade is a plain copy.

To upgrade: copy `skills/` and `references/` from a reviewed upstream commit, drop the two
interactive skills again, update the commit above, and rerun the grading suite
(`apps/control-plane/evals`) against the previous image before switching.
