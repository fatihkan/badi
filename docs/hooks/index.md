# Hooks

14 safety hooks under `.claude/hooks/`. Run automatically at PreToolUse / PostToolUse / PostToolUseFailure / UserPromptSubmit / SessionStart / PreCompact / Stop events.

## Universal safety (npm + plugin)

| Hook | Trigger | Purpose |
|------|---------|---------|
| `guard-bash.mjs` | PreToolUse(Bash) | Blocks destructive commands in many spellings: recursive forced deletes of any target (also inside the project), forced pushes, `git reset --hard`, `chmod 777`, a download piped into a shell, uploads of credentials files, `dd of=/dev/`, etc. Two stages: patterns over the raw text, which also match inside quotes, comments and here-documents, then a reader of the command that can only refuse more. Refusals are logged. |
| `branch-guard.mjs` | PreToolUse(Bash) | Refuses direct `git commit` on `main`/`master`/`production`; forced pushes to and deletions of those branches and `release/*`, whatever is checked out; forced pushes while `main`, `master` or `release/*` is checked out; forced pushes to a branch given only as a variable; and pushes of another branch onto `main`/`master`/`production`. A plain `git push origin main` passes. |

Both ship in the Claude Code plugin path (v1.16.5+) so plugin users get the same Bash-level protections as npm users.

## Project-state hooks (npm only)

These need a writable project-local `.claude/` tree:

| Hook | Trigger | Purpose |
|------|---------|---------|
| `backup-before-write.mjs` | PreToolUse(Write/Edit) | Copies a file to `.claude/backups/<date>/` before it is modified. Credential files are skipped. |
| `completeness-gate.mjs` | PreToolUse(Write/Edit) | Refuses writes that contain a secret, an invalid `settings.json`, an oversized `memory.md` or `knowledge-base.md`, or placeholder markers in the knowledge base or an agent definition. |
| `log-changes.mjs` | PostToolUse(Write/Edit) | Records what changed. |
| `log-failures.mjs` | PostToolUseFailure | Records tool errors. |
| `log-stop-verdict.mjs` | Stop | Records the stop decision, its reason and any learning. |
| `pre-compact-handoff.mjs` | PreCompact | Saves state before context compaction. |
| `post-compact-resume.mjs` | SessionStart (resume, compact) | After a compaction, tells the agent what to reload (additionalContext). |
| `session-reset.mjs` | SessionStart (startup, clear) | Clears leftover session state, trims logs and prunes old backups. |
| `dependency-audit.mjs` | SessionStart (startup, clear) | Audits the npm, yarn (classic) or pnpm lockfile on an isolated copy outside the project and injects the counts as additionalContext. |
| `track-usage.mjs` | PostToolUse(Bash/Write/Edit) | Records each tool use for the usage statistics. |
| `inject-active-plan.mjs` | UserPromptSubmit | Injects plans approved with `badi plan approve` on this machine and unchanged since. Also wired in the plugin. |
| `skill-router.mjs` | UserPromptSubmit (opt-in via `badi skills auto on`) | Scores the prompt against the skill vault and injects matching SKILL.md bodies per turn. |

Plugin users who want the full hook suite still get it via `npx @fatihkan/badi init`.
