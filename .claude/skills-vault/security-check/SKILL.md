---
name: security-check
description: Comprehensive AI-powered security scanning suite with 48 skills covering OWASP Top 10, 7 language-specific deep scanners (Go, TypeScript, Python, PHP, Rust, Java, C#), supply chain analysis, infrastructure-as-code scanning, and 3000+ checklist items. Use when you need to run a security audit, find vulnerabilities, scan a PR for security issues, or perform a penetration test on a codebase.
license: MIT
compatibility: Works with Claude Code
allowed-tools: Read Grep Glob
metadata:
  author: fatihkan
  homepage: https://github.com/fatihkan/badi-skills/tree/main/skills/security-check
  badi-version: ">=1.14.0"
  category: security
  version: 1.2.0
  keywords: security vulnerability-scanning owasp sast code-review triage vuln-findings
  inspired-by: anthropics/defending-code-reference-harness (artifact chain)
---

# security-check

> Your AI Becomes a Security Team. Every Language. Every Layer. Zero Tools.

> **Entry points (v1.31.0+)**:
> - `/security-review` — Anthropic native command (Claude Code 2.1.140+, AI semantic)
> - `badi security baseline` — deterministic baseline (secret-scan + audit)
> - `badi security triage` — /security-review report severity filtering
> - This skill: `sc-orchestrator` 4-phase pipeline (Recon → Hunt → Verify → Report)

## What This Skill Does

security-check transforms your AI coding assistant into a comprehensive security scanning team.
It runs a 4-phase pipeline — **Recon → Hunt → Verify → Report** — entirely through natural language.
No binaries, no dependencies, no CI pipeline changes.

## Quick Start

After installation, open your AI assistant and say:

- **"run security check"** — Full security audit
- **"scan diff"** — PR/diff-level incremental scan
- **"scan for vulnerabilities"** — Same as full scan

## What's Included

### 48 Security Skills

| Category | Count | Skills |
|----------|-------|--------|
| Core Pipeline | 6 | Orchestrator, Recon, Dependency Audit, Verifier, Report, Diff Report |
| Injection | 9 | SQLi, NoSQLi, GraphQL, XSS, SSTI, XXE, LDAP, CMDi, Header Injection |
| Code Execution | 2 | RCE, Deserialization |
| Access Control | 4 | Auth, AuthZ, Privilege Escalation, Session |
| Data Exposure | 3 | Secrets, Data Exposure, Crypto |
| Server-Side | 4 | SSRF, Path Traversal, File Upload, Open Redirect |
| Client-Side | 4 | CSRF, CORS, Clickjacking, WebSocket |
| Logic & Design | 3 | Business Logic, Race Conditions, Mass Assignment |
| API Security | 3 | API Security, Rate Limiting, JWT |
| Infrastructure | 3 | IaC, Docker, CI/CD |
| Language Scanners | 7 | Go, TypeScript, Python, PHP, Rust, Java, C# |

### 10 Security Checklists (3000+ items)

Each language scanner includes a 400+ item checklist with specific CWE references.

### 4-Phase Pipeline

```
Phase 1: RECON        → Architecture mapping, tech stack detection
Phase 2: HUNT         → 40+ vulnerability skills run in parallel
Phase 3: VERIFY       → False positive elimination, confidence scoring
Phase 4: REPORT       → CVSS severity, remediation roadmap
```

## Output

After scanning, a `security-report/` directory is created containing:

- `SECURITY-REPORT.md` — Final consolidated report
- `architecture.md` — Codebase architecture map
- `dependency-audit.md` — Supply chain analysis
- `verified-findings.md` — Findings after false positive elimination

**Secrets are never copied into an artifact.** A finding about a secret gives the file,
the line and the kind of secret, never the value: not in full, not shortened, not inside
a code snippet or a diff hunk. This holds for every file listed here and in the artifact
chain below, and for the summary given in the conversation.

## Harness-Compatible Artifact Chain (v1.34+)

In addition to `security-report/`, the pipeline emits a file-contract chain at the
project root using the artifact names of
[Anthropic's defending-code-reference-harness](https://github.com/anthropics/defending-code-reference-harness):

```
THREAT_MODEL.md  →  VULN-FINDINGS.json/.md  →  TRIAGE.json/.md
(pentest-threat-model)   (Phase 2: hunt)         (Phase 3: verify)
```

- **`VULN-FINDINGS.json`** — raw findings after Phase 2 (schema in `sc-orchestrator`);
  `confidence` is `null` by design — the producer never judges confidence
- **`TRIAGE.json`** — verdicts after Phase 3 (`TRUE_POSITIVE` / `FALSE_POSITIVE` /
  `CANNOT_VERIFY`, dedupe links, 0-10 one-decimal confidence; mapping in `sc-verifier`)
- **`THREAT_MODEL.md`** — optional chain head from the `pentest-threat-model` skill;
  when present, Phase 1 recon uses its entry points and trust boundaries for scoping

Interop is **outbound and name-level**: badi emits the harness's artifact names and
verdict vocabulary so output is structurally familiar to harness-side tooling. It does
not guarantee field-value ingestion — badi diverges by design (`confidence: null` at
the producer; `duplicate_of` side field instead of a `duplicate` verdict). badi does
not require the harness to run. This is a simplified adaptation — the upstream
autonomous pipeline's multi-vote verification and sandboxed (gVisor + ASAN) execution
stages are not reproduced here.

Recommend gitignoring the generated `security-report/` directory and the
`VULN-FINDINGS.*` and `TRIAGE.*` files; `THREAT_MODEL.md` is a durable design document and is usually committed.

## Provenance

The artifact-chain contract (`THREAT_MODEL.md → VULN-FINDINGS → TRIAGE` filenames and
field conventions) is adapted from
[anthropics/defending-code-reference-harness](https://github.com/anthropics/defending-code-reference-harness)
(Apache-2.0, Copyright Anthropic PBC). Only the artifact names and field conventions
are adapted; no upstream source code is copied. The skill text, the sc-* pipeline, and
its verification methodology are independently authored for badi (MIT). This Provenance
notice and the upstream link satisfy the Apache-2.0 attribution requirement.

## More Information

- [Badi GitHub](https://github.com/fatihkan/badi)
