---
name: sc-orchestrator
description: Master orchestration skill that coordinates the entire 4-phase security scanning pipeline
license: MIT
metadata:
  category: security
  version: "1.1.0"
---

# SC: Security Check Orchestrator

## Purpose

The orchestrator is the central coordination skill for the security-check pipeline. It manages the execution of all scanning phases, dispatches vulnerability detection skills, tracks progress, aggregates results, and ensures the pipeline runs to completion even when individual skills encounter errors.

## Activation

This skill activates when the user issues any of the following commands:
- "run security check"
- "scan for vulnerabilities"
- "security audit"
- "full security scan"

For diff/incremental mode, see `sc-diff-report`.

## Pre-Check (Phase 0)

Before starting a scan:

1. Check if `security-report/` directory exists
2. If it exists, prompt the user:
   - **Rescan all**: Delete existing reports and run full scan
   - **Scan changed files only**: Use diff mode (delegates to `sc-diff-report`)
3. If it does not exist, create `security-report/` directory
4. Check that git ignores `security-report/`, `VULN-FINDINGS.*` and `TRIAGE.*`; if not,
   tell the user and offer to add them to `.gitignore` before anything is written
5. Log scan start time

## Secret Handling (all phases)

Give this rule to every subagent. It applies to every artifact (`security-report/*`,
`VULN-FINDINGS.*`, `TRIAGE.*`), to PR comments and to messages to the user:

- A finding about a secret reports **file, line and kind only** (for example "Stripe live
  key"), never the value. Do not write it in full, shortened, encoded or hashed.
- If a code snippet, diff hunk, title, description or exploit scenario of any finding
  would contain a secret, replace the value with `[REDACTED]`.
- Never call a service with a found secret to test whether it works.
- If a subagent result contains a value anyway, redact that file before the next phase
  reads it.

## Phase 1: Reconnaissance

Execute these skills sequentially:

### 1a. Architecture Mapping (sc-recon)
- Invoke the `sc-recon` skill
- Output: `security-report/architecture.md`
- Extract from output:
  - `detected_languages`: list of programming languages found
  - `detected_frameworks`: list of frameworks found
  - `application_type`: web app, API, CLI, library, etc.
  - `entry_points`: HTTP routes, CLI commands, etc.

### 1b. Dependency Audit (sc-dependency-audit)
- Invoke the `sc-dependency-audit` skill
- Output: `security-report/dependency-audit.md`
- Extract: known CVEs, risky dependencies, supply chain concerns

## Phase 2: Vulnerability Hunting

Based on `detected_languages` from Phase 1, activate the appropriate skills.

### Language-Specific Skills (activate based on detection)

| Detected Language | Skill to Activate |
|-------------------|-------------------|
| Go | sc-lang-go |
| TypeScript, JavaScript | sc-lang-typescript |
| Python | sc-lang-python |
| PHP | sc-lang-php |
| Rust | sc-lang-rust |
| Java, Kotlin | sc-lang-java |
| C#, F#, VB.NET | sc-lang-csharp |

### Universal Vulnerability Skills (always activate)

Launch ALL of the following skills as parallel subagents. Each skill runs independently and writes its results to `security-report/{skill-name}-results.md`.

**Injection Attacks:**
- sc-sqli — SQL Injection
- sc-nosqli — NoSQL Injection
- sc-graphql — GraphQL Injection & Abuse
- sc-xss — Cross-Site Scripting
- sc-ssti — Server-Side Template Injection
- sc-xxe — XML External Entity
- sc-ldap — LDAP Injection
- sc-cmdi — Command Injection
- sc-header-injection — HTTP Header Injection

**Code Execution:**
- sc-rce — Remote Code Execution
- sc-deserialization — Insecure Deserialization

**Access Control:**
- sc-auth — Authentication Flaws
- sc-authz — Authorization Flaws (IDOR)
- sc-privilege-escalation — Privilege Escalation
- sc-session — Session Management Flaws

**Data Exposure:**
- sc-secrets — Hardcoded Secrets & Credentials
- sc-data-exposure — Sensitive Data Exposure
- sc-crypto — Cryptography Misuse

**Server-Side:**
- sc-ssrf — Server-Side Request Forgery
- sc-path-traversal — Path Traversal & LFI/RFI
- sc-file-upload — Insecure File Upload
- sc-open-redirect — Open Redirect

**Client-Side:**
- sc-csrf — Cross-Site Request Forgery
- sc-cors — CORS Misconfiguration
- sc-clickjacking — Clickjacking
- sc-websocket — WebSocket Security

**Logic & Design:**
- sc-business-logic — Business Logic Flaws
- sc-race-condition — Race Conditions / TOCTOU
- sc-mass-assignment — Mass Assignment

**API Security:**
- sc-api-security — REST/GraphQL/gRPC Security
- sc-rate-limiting — Rate Limiting & DoS Vectors
- sc-jwt — JWT Implementation Flaws

**Infrastructure (activate if relevant files detected):**
- sc-iac — IaC Security (if Terraform/K8s manifests found)
- sc-docker — Docker Security (if Dockerfile/docker-compose found)
- sc-ci-cd — CI/CD Security (if .github/workflows or .gitlab-ci.yml found)

### Subagent Execution Rules

1. Each subagent runs two internal phases: **Discovery** then **Verification**
2. Each subagent writes results to `security-report/{skill-name}-results.md`
3. If a skill finds no issues, it writes a short file: `"No issues found by {skill-name}."`
4. If a skill encounters an error, log the error and continue with remaining skills
5. Maximum parallel subagents: limited by the host AI assistant's capability
6. Track completion: mark each skill as done when its result file is written

### Phase 2 Closing Step: Emit VULN-FINDINGS Artifacts (v1.34+)

After all Phase 2 skills complete and before verification, collate the raw findings
into the harness-compatible hand-off artifacts at the **project root**:

- `VULN-FINDINGS.json` — machine-readable, schema below
- `VULN-FINDINGS.md` — human-readable summary table of the same findings

`VULN-FINDINGS.json` structure (compatible with the artifact contract of
[Anthropic's defending-code-reference-harness](https://github.com/anthropics/defending-code-reference-harness)):

```json
{
  "target": "<project root path>",
  "scanned_at": "<ISO 8601 timestamp>",
  "focus_areas": ["<requested focus (THREAT_MODEL.md) or activated skill names>"],
  "findings": [
    {
      "id": "F-001",
      "file": "path/to/file",
      "line": 42,
      "category": "sql-injection",
      "severity": "HIGH",
      "confidence": null,
      "title": "...",
      "description": "...",
      "exploit_scenario": "...",
      "recommendation": "...",
      "confidence_reason": null
    }
  ],
  "summary": { "total": 0, "high": 0, "medium": 0, "low": 0, "low_confidence": 0 }
}
```

Emission rules:

- `id` is sequential `F-001`, `F-002`, … ordered by severity, then file, then line
- `severity` is the uppercase enum `HIGH | MEDIUM | LOW`, using the canonical 5→3
  collapse shared with `sc-verifier`: Critical → HIGH, High → HIGH, Medium → MEDIUM,
  Low → LOW, Info → LOW
- `confidence` and `confidence_reason` are `null` at this stage **by design** —
  confidence is authored downstream by `sc-verifier` (Phase 3), never by the producer.
  (The upstream harness fills producer `confidence` as a 0.0-1.0 float via a
  second-opinion pass; badi intentionally diverges — a strict consumer should treat
  producer confidence as unset, not zero.)
- `summary.low_confidence` therefore stays `0` at this stage; it only becomes
  meaningful post-verification. Summary keys are intentionally lowercase
  (matching the upstream container) while finding-level `severity` is uppercase
- `focus_areas` follows upstream semantics (the *requested* scan focus): populate it
  from `THREAT_MODEL.md` sections 3-4 when present; otherwise fall back to the list
  of activated sc-* skills
- `category` is a lowercase slug (`sql-injection`, `command-injection`, `path-traversal`,
  `auth-bypass`, `hardcoded-secret`, `xss`, `deserialization`, …)
- Skills reporting "No issues found" contribute nothing to `findings`

## Phase 3: Verification

After the VULN-FINDINGS artifacts are written:

1. Invoke the `sc-verifier` skill
2. Input: all `security-report/*-results.md` files (and `VULN-FINDINGS.json` ids for cross-reference)
3. The verifier performs:
   - Reachability analysis
   - Sanitization verification
   - Framework protection check
   - Context analysis (test code, dead code, examples)
   - Duplicate detection and merging
   - Confidence scoring (0-100 per finding)
4. Output: `security-report/verified-findings.md` + project-root `TRIAGE.json` / `TRIAGE.md` (v1.34+, see sc-verifier)

## Phase 4: Reporting

After verification completes:

1. Invoke the `sc-report` skill
2. Input: `security-report/verified-findings.md`
3. The report generator produces:
   - Executive summary with risk score
   - Scan statistics
   - Findings grouped by severity (Critical → High → Medium → Low → Info)
   - CVSS v3.1-style severity for each finding
   - Remediation roadmap (4 phases)
4. Output: `security-report/SECURITY-REPORT.md`

## Error Handling

- If `sc-recon` fails: abort scan, report error to user
- If `sc-dependency-audit` fails: continue without dependency data, note in report
- If any Phase 2 skill fails: log error, continue with remaining skills
- If `sc-verifier` fails: skip verification, use raw findings in report (note: unverified)
- If `sc-report` fails: output raw verified-findings.md as the report

## Progress Reporting

During execution, report progress to the user at these milestones:
1. "Phase 1: Reconnaissance started..."
2. "Phase 1: Complete. Detected {N} languages, {M} entry points."
3. "Phase 2: Launching {N} vulnerability skills..."
4. "Phase 2: {completed}/{total} skills finished. {findings} potential findings so far."
5. "Phase 3: Verifying {N} findings..."
6. "Phase 3: Complete. {N} verified findings ({M} false positives eliminated)."
7. "Phase 4: Generating final report..."
8. "Scan complete. Report: security-report/SECURITY-REPORT.md"

## Output Structure

```
<project root>/
├── VULN-FINDINGS.json           # Phase 2 (v1.34+): Raw findings, harness-compatible
├── VULN-FINDINGS.md             # Phase 2 (v1.34+): Human-readable mirror
├── TRIAGE.json                  # Phase 3 (v1.34+): Triage verdicts, harness-compatible
├── TRIAGE.md                    # Phase 3 (v1.34+): Human-readable mirror
└── security-report/
    ├── architecture.md          # Phase 1: Codebase architecture map
    ├── dependency-audit.md      # Phase 1: Dependency analysis
    ├── sc-sqli-results.md       # Phase 2: Per-skill results
    ├── sc-xss-results.md        #   ...
    ├── sc-rce-results.md        #   ...
    ├── ...                      #   (one file per skill)
    ├── verified-findings.md     # Phase 3: Verified findings
    └── SECURITY-REPORT.md       # Phase 4: Final report
```

The four project-root artifacts form the harness-compatible chain
`THREAT_MODEL.md → VULN-FINDINGS.json/.md → TRIAGE.json/.md` (the optional
`THREAT_MODEL.md` head is produced by the `pentest-threat-model` skill).
Recommend adding the generated `security-report/` directory and the
`VULN-FINDINGS.*` and `TRIAGE.*` files to the target project's `.gitignore`; `THREAT_MODEL.md` is a durable design document
and is usually committed.
