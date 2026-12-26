# Security Policy

## Supported Versions

| Version | Support |
|---------|---------|
| 1.39.x | Active |
| < 1.39 | Unsupported |

## Security Features

Badi includes the following security layers:

- **14 Hooks** — guard-bash (dangerous command blocking), branch-guard (branch protection), backup-before-write, completeness-gate (secret detection in file writes)
- guard-bash and branch-guard are a safety net against mistakes, not a security boundary. They read the text of a command before it runs and do not recognise every way to write a command, so keep relying on file permissions, server-side branch protection and the permission prompts of your assistant. They always answer within a bounded time, and refuse a command that is too long or too deeply nested to check. When `git` does not answer in time, branch-guard refuses commits, forced pushes and other pushes that depend on the current branch; with a slow `git` this can also happen on a feature branch when the `git` commands of one line work in several directories. It asks `git` which repository a directory belongs to. It follows `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `--git-dir` and `--work-tree`, and judges a commit by the branch of the repository they name as well as by that of the working directory. When it cannot tell which repository `git` works in, for example because such a value cannot be resolved or a `cd` leads into a directory that cannot be entered, it refuses commits and forced pushes that do not name their branch
- **Hook failures** — hook timeouts in `.claude/settings.json` are in seconds. guard-bash and branch-guard refuse a command when they hit an internal error while judging it. When a hook cannot start, is killed or times out, Claude Code lets the tool call continue under its normal permission flow, unless the hook entry has `"onFailure": "block"` (Claude Code 2.1.295 or later). Badi does not set the field; you may add it to the `guard-bash` and `branch-guard` entries. `badi update` keeps it when it repairs those entries and `badi doctor` accepts it, but `badi update --force` replaces the whole file (after saving a copy). A guard entry with `async`, `asyncRewake`, an `if` field or a timeout below one second cannot stop every command; `badi doctor` and `badi update` report such entries
- **Symbolic links** — Badi does not write, delete or copy a file through a symbolic link in a project, also when the link stays inside the project. The hooks follow the same rule: `backup-before-write` makes no copy of a file that is a link or lies behind a linked directory in the project (it checks this just before it copies; a file that another process swaps at that moment is not covered). `badi agent` does not list, read or run watcher files through a link, and the other commands named in the 1.39.0 changelog do not list or read through one either
- **What still reads through a link** — These places are known:
  - `badi stats` (the usage log), `badi security triage` (the report), `badi security pipeline` (whether its files exist, and their age), `badi secret-scan` (`.secretignore`) and the stack detection of `badi skills` (manifest files and names in the project root)
  - the checks of `badi doctor` on agent files, `memory.md`, `knowledge-base.md` and `CLAUDE.md`, on the command and agent directories of Qwen Code and Cursor, and on `.cursor/mcp.json` and `.gemini/settings.json`
  - a `file` or `log` check of a watcher when the target stays inside the project; a relative path that leads outside is refused
  - three session hooks: `post-compact-resume` (the time stamp in its marker) and `log-stop-verdict` (a counter) when `.claude` or a directory in it is a link, and `session-reset` (the names and first lines of agent files) also when a single agent file is one

  What they read is shown to you, counted or checked, and the file is not copied into the project. Two of them write a small part of it down: a `log` check puts up to five new lines into the watcher's report, and `session-reset` notes the name of an agent file without front matter in the incident log
- **Watcher pins** — `badi agent install` pins the watcher file, and a scheduled run executes only the pinned content. The pin covers the watcher file only, not the scripts its shell checks call; those run as they are in the project at each run
- **Changes to `settings.json`** — `badi update` rewrites only what an older Badi wrote there: old hook commands, `SessionStart` matchers that never matched, and old timeouts of Badi's hooks. It lists each change and saves a copy first. `settings.local.json` is never changed
- **Project configuration** — `badi design lint` / `export`, `badi dev deps` (without `--apply-patch`) and `badi plugin install` run package managers and git outside the project, so its configuration files are not used. This holds when Badi is started directly. When it is started from one of the project's npm scripts, `design lint` / `export` and `plugin install` still drop the npm settings that npm passes on from the project, but `dev deps` does not, and all of them use the `PATH` npm sets up, which begins with the project's `node_modules/.bin`
- **63 opt-in skill categories** (incl. 25 advisory `pentest-*`) — OWASP Top 10, language-specific scanners, dependency audit, secret scanning. Skills ship with read-only pre-approval (`Read`, `Grep`, `Glob`): `allowed-tools` in a skill lists what Claude Code may use without asking while the skill is active; it does not restrict the other tools, which follow your permission settings
- **Log Rotation** — The audit-trail, usage, incident and failure logs are trimmed at session start, the dependency-audit log whenever it is written
- **Dependency Audit** — `npm`, `yarn` (classic) or `pnpm audit` at session start, run on an isolated copy of the lockfile outside the project (24h cache per project; opt-out: `BADI_NO_DEP_AUDIT=1`). One of two automatic network calls; the other is the update check (opt-out: `BADI_NO_UPDATE_NOTIFIER=1`). Every request Badi can make is listed under "Network Usage" in the README

## Reporting a Vulnerability

If you have found a security vulnerability:

1. **Use a GitHub Security Advisory** (preferred): [Create a new advisory](https://github.com/fatihkan/badi/security/advisories/new)
2. **Email**: contact details on the GitHub profile

**Please do NOT open a public issue.**

## Required Information

- Affected file/flow
- Technical description
- Steps to reproduce
- Impact assessment (CVSS preferred)

## Response Process

| Stage | Time |
|-------|------|
| Initial acknowledgement | 3 business days |
| Technical assessment | 7 business days |
| Patch release | 14 business days |

## Responsible Disclosure

Please do not disclose publicly until a fix has been released.
