# Security Policy

## Supported Versions

| Version | Support |
|---------|---------|
| 1.39.x | Active |
| < 1.39 | Unsupported |

## Security Features

Badi includes the following security layers:

- **14 Hooks** — guard-bash (dangerous command blocking), branch-guard (branch protection), backup-before-write, completeness-gate (secret detection in file writes)
- guard-bash and branch-guard reduce accidents; they are not a security boundary. They read the text of a command before it runs, and a shell can express the same action in unbounded ways (a script file, another interpreter, an alias, an encoded string), so keep relying on file permissions, server-side branch protection and the permission prompts of your assistant.
- **63 opt-in skill categories** (incl. 25 advisory `pentest-*`) — OWASP Top 10, language-specific scanners, dependency audit, secret scanning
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
