# Security Policy

## Supported Versions

| Version | Support |
|---------|---------|
| 1.39.x | Active |
| < 1.39 | Unsupported |

## Security Features

Badi includes the following security layers:

- **14 Hooks** — guard-bash (dangerous command blocking), branch-guard (branch protection), backup-before-write, completeness-gate (secret detection in file writes)
- guard-bash and branch-guard reduce accidents; they are not a security boundary. They read the text of a command before it runs, and a shell can express the same action in unbounded ways (a script file, another interpreter, an alias, an encoded string), so keep relying on file permissions, server-side branch protection and the permission prompts of your assistant. They always answer within a bounded time, and refuse a command that is too long or too deeply nested to check.
- **Hook failures** — hook timeouts in `.claude/settings.json` are in seconds. When a hook fails or times out, Claude Code lets the tool call continue under its normal permission flow, unless the hook entry has `"onFailure": "block"` (Claude Code 2.1.295 or later). Badi does not set the field; you may add it to the `guard-bash` and `branch-guard` entries. `badi update` keeps it when it repairs those entries and `badi doctor` accepts it, but `badi update --force` replaces the whole file (after saving a copy)
- **Symbolic links** — Badi does not write, delete or copy through a symbolic link in a project, also when the link stays inside the project. Two features are less strict: `badi plan` refuses only links that lead out of the project, and watcher reports only links that lead out of the reports directory
- **Watcher pins** — `badi agent install` pins the watcher file, and a scheduled run executes only the pinned content. The pin covers the watcher file only, not the scripts its shell checks call; those run as they are in the project at each run
- **Changes to `settings.json`** — `badi update` rewrites only what an older Badi wrote there: old hook commands, `SessionStart` matchers that never matched, and old timeouts of Badi's hooks. It lists each change and saves a copy first. `settings.local.json` is never changed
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
