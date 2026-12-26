# Hooks

14 hooks under `.claude/hooks/`. 13 are registered by default; `skill-router` is opt-in. They run automatically at PreToolUse / PostToolUse / PostToolUseFailure / UserPromptSubmit / SessionStart / PreCompact / Stop events.

## Universal safety (npm + plugin)

| Hook | Trigger | Purpose |
|------|---------|---------|
| `guard-bash.mjs` | PreToolUse(Bash) | Blocks destructive commands in many spellings: recursive forced deletes of any target (also inside the project), forced pushes, `git reset --hard`, `chmod 777`, a download piped into a shell, uploads of credentials files, `dd of=/dev/`, etc. Two stages: patterns over the raw text, which also match inside quotes, comments and here-documents, then a reader of the command that can only refuse more. A command too long or too deeply nested to check is refused. Refusals are logged. |
| `branch-guard.mjs` | PreToolUse(Bash) | Refuses direct `git commit` on `main`/`master`/`production`; forced pushes to and deletions of those branches and `release/*`, whatever is checked out; forced pushes while `main`, `master` or `release/*` is checked out; forced pushes to a branch given only as a variable; and pushes of another branch onto `main`/`master`/`production`. Forced pushes through a git alias count too. The guard asks git which repository a directory belongs to, and a branch switch earlier in the line counts for what follows in that repository. When git does not answer within about five seconds, what depends on the current branch is refused; with a slow git this can also happen on a feature branch when the git commands of one line work in several directories. `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `--git-dir` and `--work-tree` are followed; when the repository cannot be told from the command, or after a `cd` into a directory that cannot be entered, commits and forced pushes that do not name their branch are refused as well. A plain `git push origin main` passes. |

Both ship in the Claude Code plugin path (v1.16.5+) so plugin users get the same Bash-level protections as npm users.

## Project-state hooks (npm only)

These need a writable project-local `.claude/` tree:

| Hook | Trigger | Purpose |
|------|---------|---------|
| `backup-before-write.mjs` | PreToolUse(Write/Edit/NotebookEdit) | Copies a file to `.claude/backups/<date>/` before it is modified. Only regular files of the project that are reached without a symbolic link are copied. Credential files are skipped. |
| `completeness-gate.mjs` | PreToolUse(Write/Edit/NotebookEdit) | Refuses writes that contain a secret, an invalid `settings.json`, an oversized `memory.md` or `knowledge-base.md`, or placeholder markers in the knowledge base or an agent definition. |
| `log-changes.mjs` | PostToolUse(Write/Edit/NotebookEdit) | Records what changed. |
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

The two command guards, `guard-bash` and `branch-guard`, are a safety net against mistakes, not a security boundary. They do not recognise every way to write a command.

## Registration and timeouts

The hooks are Node scripts, registered in `.claude/settings.json` by a path that starts at the project root:

```json
{
  "type": "command",
  "command": "node \"$CLAUDE_PROJECT_DIR/.claude/hooks/guard-bash.mjs\"",
  "timeout": 30
}
```

`timeout` is in seconds: 90 for `dependency-audit`, 30 for the hooks that run before a tool and for `session-reset`, `pre-compact-handoff` and `skill-router`, 15 for the others. The limits the hooks set for themselves are well below these values. In `.qwen/settings.json` badi writes milliseconds.

When a hook cannot start, is killed or times out, Claude Code lets the tool call continue under its normal permission flow. An internal error while `guard-bash` or `branch-guard` judges a command is different: the guard catches it and refuses the command. With Claude Code 2.1.295 or later you can add `"onFailure": "block"` to the `guard-bash` and `branch-guard` entries to refuse the call instead. badi does not set the field. `badi update` and `badi doctor` keep it as it is; `badi update --force` replaces the whole file after saving a copy.

## Updating an older project

`badi update` replaces the shipped hook scripts that differ from the installed badi. In `.claude/settings.json` it rewrites the old `.sh` commands, relative `.mjs` commands, the `SessionStart` matchers `new` and `resumed`, and old timeouts of badi's hooks. Previous copies go to `.claude/backups/hooks-before-update-<date>-<time>/`. Everything else in the file is kept, and `settings.local.json` is never changed: when that file still registers old `.sh` hooks, `update` names the entries, ends with "Update incomplete" and exits 1, and you edit it by hand. Start a new Claude Code session afterwards.

`badi doctor` fails while a settings file still calls an old `.sh` hook, and warns when the guards are not registered for the Bash tool, or are registered with `async`, `asyncRewake`, an `if` field or a timeout below one second, so that they cannot stop every command. `badi update` ends with the same warnings. A `.claude` or `.claude/hooks` that is a symbolic link is refused by `init` and `update`.
