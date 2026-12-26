# BADi: A Workflow Management System for Claude Code

> **Language / Dil:** **English** · [Turkce](README.tr.md)

<p align="center">
  <img src="https://img.shields.io/npm/v/@fatihkan/badi?color=00d4ff&style=flat-square" alt="npm version" />
  <img src="https://img.shields.io/npm/dm/@fatihkan/badi?color=00d4ff&style=flat-square" alt="npm downloads per month" />
  <img src="https://img.shields.io/npm/dt/@fatihkan/badi?color=00d4ff&style=flat-square" alt="npm total downloads" />
  <img src="https://img.shields.io/npm/l/@fatihkan/badi?color=00d4ff&style=flat-square" alt="license" />
  <img src="https://img.shields.io/badge/tests-2950%20passing-00d4ff?style=flat-square" alt="tests" />
  <img src="https://img.shields.io/badge/node-%3E%3D20.11-00d4ff?style=flat-square" alt="node" />
</p>

**Claude Code does what you tell it — until it doesn't.** badi is the **agentic safety layer for Claude Code**: 14 deterministic hooks that run as real code on every tool call and block the irreversible actions — a force-push to `main`, an `rm -rf /`, a `.env` piped to `curl` — *before* they execute. Not a prompt the model can reason around — code that intercepts the call. And it's fail-safe: if a hook ever errors it exits cleanly, so safety never wedges your session.

```bash
npx @fatihkan/badi init && badi doctor   # ~2 minutes
```

Beyond the guardrails, badi is a full Claude Code workflow layer — a daily ritual, code review, a virtual eng team, content & SEO — as **30 subagents, 86 commands, and 63 opt-in skills** you enable only when you need them. Works with Cursor, Gemini CLI, Windsurf, AGENTS.md, and Qwen Code too. Built for the latest Claude — **Opus 4.8 / Sonnet 5 / Fable 5** · 2950 passing tests · MIT.

## Demo

<!-- assets/demo.gif rendered from assets/demo.tape via `vhs`. See "Render the demo" below. -->
<p align="center">
  <img src="assets/demo.gif" alt="Badi 30-second demo: install, init, doctor, list, skills, stats" />
</p>

> **Render the demo:** `brew install vhs && vhs assets/demo.tape` produces `assets/demo.gif` deterministically. The tape is text-checked into the repo so the GIF is reproducible.

## Why Badi?

You could hand-roll your own slash commands and agents — many people do. Badi is the maintained, tested alternative, and it starts with guarantees, not suggestions:

- **Enforced, not suggested** — guardrails run as code on every tool call: `branch-guard` blocks direct commits and force-pushes to protected branches, a bash guard hard-blocks destructive commands (`rm -rf /`, `curl | bash`, `.env` exfiltration), and a completeness gate blocks file writes that contain live secrets. A `CLAUDE.md` rule is advice; a hook is enforcement.
- **Fail-safe by design** — if a hook ever errors it exits cleanly and never wedges your session, so safety doesn't become friction.
- **Curated, not assembled** — 30 subagents and 86 commands that already work together (a virtual eng team, code review, content, mobile/SEO), instead of writing and maintaining each one yourself.
- **One source, six harnesses** — author once in `.claude/`; compile to Claude Code, Cursor, Gemini CLI, Windsurf, AGENTS.md, and Qwen Code. Qwen Code is the only non-Claude target that carries the hooks, so the guardrails come with it.
- **Opt-in by default** — skills load zero tokens until a prompt needs them, and profiles hide the commands you don't use.
- **Tested** — 2950 passing tests, with releases gated on a docs/security sync check.

## Install Options (v1.30.1+)

| Channel | Command | Status |
|---------|---------|--------|
| **npm** (primary) | `npm i -g @fatihkan/badi` | ✅ Live |
| **Claude Code marketplace** | `/plugin install fatihkan/badi` | ✅ Live (manifest in repo) |
| **Homebrew** (macOS / Linux) | _planned — tap repo not yet published; use npm_ | ⏳ Planned |
| **Scoop** (Windows) | _planned — bucket repo not yet published; use npm_ | ⏳ Planned |

Source of truth: npm. Other channels mirror the same `@fatihkan/badi-<version>.tgz`. Sha256/hashes are populated by the release workflow (`.github/workflows/dist-publish.yml`). Homebrew and Scoop channels are skeletoned in [`dist/`](dist/README.md) but the **tap/bucket mirror repos (`fatihkan/homebrew-badi`, `fatihkan/scoop-bucket`) are not yet created** — until then, use npm or the Claude Code marketplace.

## One-Command Install

**Pick your path:** *Quick* — install as a Claude Code plugin (no Node.js). *Full* — install the npm CLI for everything (hooks, the multi-harness compiler, analytics, and the `badi` toolchain). Both paths ship the 30 agents, 86 commands, and 63 skills.

**As a Claude Code plugin (no Node.js required for install)**:

```bash
# Inside Claude Code
/plugin marketplace add fatihkan/badi
/plugin install badi@badi-marketplace
```

**As an npm CLI (full feature set: 30 agents · 86 commands with profile management (v1.26+) · 14 hooks · 63 opt-in skill categories with auto-router)**:

```bash
npx @fatihkan/badi init                    # interactive harness picker
npx @fatihkan/badi init --harness cursor   # non-interactive: Cursor only
npx @fatihkan/badi init --harness all      # write files for every supported harness
```

> The plugin path ships agents, slash commands, and skills via `/plugin install`. The npm path adds hooks, the multi-harness compiler (Cursor / Gemini CLI), and the full `badi` CLI toolchain.

### Windows install (v1.23+)

Badi runs on Windows out of the box: hooks are pure Node.js (no bash required), the scheduler uses Windows Task Scheduler, and `badi doctor` reports OS-aware status.

```powershell
# PowerShell or cmd
npm install -g @fatihkan/badi
badi init --harness claude
badi doctor                    # OS / Bash / Sched / UTF-8 status
```

For Turkish/UTF-8 output in cmd, run `chcp 65001` once or use Windows Terminal / PowerShell 7+. WSL users can install normally — Linux path is auto-detected.

### Supported harnesses (v1.12+)

| Harness | Rules | Commands | MCP | Subagents | Hooks | Skills |
|---------|:-----:|:--------:|:---:|:---------:|:-----:|:------:|
| Claude Code | `CLAUDE.md` | 86 | `.mcp.json` | 30 | 14 | 63 |
| Qwen Code (v1.37+) | `QWEN.md` | 86 | `.qwen/settings.json` | 30 | 14 | — |
| Cursor | `.cursor/rules/badi-main.mdc` | 86 | `.cursor/mcp.json` | — | — | — |
| Gemini CLI | `GEMINI.md` (merged) | inline | `.gemini/settings.json` | — | — | — |
| Windsurf (v1.30+) | `.windsurfrules` (merged) | inline | — | — | — | — |
| AGENTS.md (v1.30+) | `AGENTS.md` (merged) | inline | — | — | — | — |

The MCP column names the file in which that tool looks for MCP servers. An npm install of badi does not add a server there; `badi mcp config` prints the entry for badi's own server.

Claude is the canonical source. Qwen/Cursor/Gemini/Windsurf/AGENTS.md adapters compile from the same `.claude/` tree. **Qwen Code is the only non-Claude target that carries the hooks** — its `PreToolUse` hooks can deny a tool call, so `badi init --harness qwen` translates the matchers to Qwen's tool ids (`Bash` → `run_shell_command`, `Write|Edit|NotebookEdit` → `write_file|edit|notebook_edit`) and the guardrails keep working. The hook scripts themselves are not forked: they resolve the project root from git, so the same `.claude/hooks/*.mjs` bodies run under both. Components a target harness does not support (hooks/skills/subagents) are listed in the `badi init` output under `skippedComponents`. AGENTS.md is the neutral fallback for OpenAI Codex CLI, Aider, and any other tool that reads project-level agent context.

## What You Get

| Feature | Details |
|---------|---------|
| **30 expert agents + 86 commands** | Full toolkit from security scanner to performance profiler, plus a virtual eng team (CEO / eng manager / release manager / QA lead) wired together by `/team`, an ads strategist (`/meta-review`, `/ads-review`), `/market` demand research, and `/tasks` dependency-aware sequencing (`[P]` markers → parallel execution) — profile-based filtering (core/dev/content/pentest) since v1.26 |
| **14 automation hooks + 63 opt-in skill categories** | Branch protection, backups, OWASP Top 10 scanning, 9 Frontend Taste variants. Skills load zero tokens by default since v1.17; auto-router (v1.20+) injects matching skills per prompt; pentest-* family (v1.25+ advisory/defensive); expo-* family (v1.27+ mobile dev lifecycle); command routing (v1.26+); plan-injection hook (v1.30+) |
| **Market & App Store research** | `badi market discover/reviews/difficulty/wishlist/gaps` — competitor maps, demand×supply matrix (Reddit + App Store), opportunity gap cross-analysis; the `/market` command + `market-research` skill wrap the `market-researcher` agent for niche/opportunity synthesis |
| **Multi-harness support (v1.12+, expanded v1.30+)** | Claude Code, Cursor, Gemini CLI, Windsurf, AGENTS.md, Qwen Code — same `.claude/` source, 6 targets |
| **Observability (v1.29+) + self-telemetry (v1.30+)** | Read Claude Code transcripts (`badi stats --session/--models/--cost`, `badi search`, `badi session`) + emit own command events (`badi events list/stats`, BADI_TELEMETRY=off to disable) |
| **2950 passing tests** | CLI integration, harness adapters, schema/bundler/publish, watcher/scheduler, market, design, profile management, hook fail-safe resilience, secret-scan hardening, plugin manifest schema, transcript-reader, event emitter, vault frontmatter, hook-path anchoring, scoop manifest sync, settings-derived doctor hooks, consolidated semver, branch-guard cwd-awareness, deterministic stats fixtures, directory-module help-doctor |
| **Content engine (English)** | Template inheritance, auto-generated posts, threads, newsletters, podcasts, case studies |
| **WordPress + SEO + ASO + Mobile modules** | WP-CLI/REST, 20+ SEO checks, App Store + Play Store, crash/deeplink/OTA scaffolding |
| **Modular architecture** | 38 command modules, `lib/harnesses/` adapter layer, ~6MB `.claude/` tree |
| **Open source (MIT)** | Community-first, transparent licensing |

> CLI language: all output, command grammar, and slash commands are English as of v1.32 (English-only migration complete).

## Quick Start

```bash
# Install
npx @fatihkan/badi init

# Verify
badi doctor

# Daily workflow
badi list --agents     # List 30 agents
badi stats             # Usage analytics
badi schedule list     # Reminders
```

### Auto Skill Router (v1.20+)

Stop manually opting skills in. The router reads each prompt, scores it against the vault's `SKILL.md` descriptions, and injects matching skill bodies into context only when relevant.

```bash
badi skills route "add schema markup for SEO"     # show ranked matches
badi skills route --inject "..." | jq             # SKILL.md bodies + JSON
badi skills auto on                                # install UserPromptSubmit hook
badi skills auto off                               # remove hook
badi skills auto status                            # current state
```

#### Inside a Claude Code session — example flow

```
You ▸ Build a 5-frame carousel for Instagram, keep the brand voice consistent.

[Badi auto-router]
  Based on your prompt, these skills were auto-activated:
  - social-media (score 6) — triggers: instagram, post
  - content (score 4) — triggers: carousel, brief

Claude ▸ {The SKILL.md bodies of social-media + content were injected into
         context — short-form publishing flow, hashtag strategy, and the
         brand-voice consistency guide are now loaded.}
         Building a 5-frame carousel...
```

Per-turn injection: the hook **does not write to the filesystem**, it only adds to that turn's context. The token cost applies only when there is a match — for a short prompt or no match, the hook silently passes.

#### Example 2 — `seo-crawl-budget` skill auto-trigger

```
You ▸ Blog posts on my new domain aren't getting indexed within 24 hours,
       how do I manage crawl budget? I have a long-tail keyword list.

[Badi auto-router]
  Based on your prompt, these skills were auto-activated:
  - seo-crawl-budget (score 12) — triggers: crawl budget, indexing,
    long-tail, search console
  - seo (score 4) — triggers: SEO, keyword

Claude ▸ {seo-crawl-budget SKILL.md injected: 6-phase campaign methodology,
         20-article plan, cyclical internal-link matrix, and Search Console
         actions are loaded.}
         Planning a 20-article campaign: 10 articles in Group A
         (even publishing), 10 articles in Group B (spread over 5 days)...
```

**Manual usage** (without the auto-router):

```bash
badi skills available | grep seo-crawl-budget   # present in the list
badi skills add seo-crawl-budget                  # opt-in (persistent)
badi skills list                                  # see active skills
```

When the skill is active, Claude Code loads the SKILL.md body on `/start` or in a new session. The difference from the auto-router: no persistent activation, it only kicks in on SEO-related prompts (token savings).

### Profile-Based Commands + Command Router (v1.26+)

Same opt-in philosophy applied to the 86 slash commands. Pick a profile (`core`, `dev`, `content`, `pentest`, `all`) to physically filter `.claude/commands/`; the canonical store lives in `.claude/commands-vault/`. The router additionally scores prompts against command descriptions and surfaces top matches as a lightweight hint blob — your skills router hook calls both routers automatically.

```bash
# Profile management
badi commands                              # status: active profile + counts
badi commands profile content --yes        # switch profile, no prompt
badi commands profile dev --dry-run -v     # preview which commands change
badi commands restore                      # back to "all" profile
badi commands available                    # list every command in the vault

# Prompt-aware command routing
badi commands route "write a new post"     # ranked matches
badi commands route "react bug fix" --top 5 --json
echo "release plan" | badi commands route --inject   # hook-format hint blob
```

Full flag list: `badi commands --help` (route flags: `--top N`, `--inject`, `--json`; profile flags: `--yes`, `--dry-run`, `--force`, `--verbose`). User-authored commands (not registered in the profile map) are never touched on profile switch.

### Output Styles + Status Line (v1.22+)

Customize Claude Code response style and the bottom status line:

```bash
# Output styles — concise/detailed/eli5 response modes
badi outputstyle available
badi outputstyle add terse
# Then in Claude Code: /output-style terse

# Status line — branch + skill chip
badi statusline set git           # [branch*]
badi statusline set skill-chip    # [branch] [skills:N]
```

Both write to `.claude/` (output-styles/, status-line/, settings.json) — opt-in, project-scoped.

### MCP Server (v1.23+)

Expose Badi as a [Model Context Protocol](https://modelcontextprotocol.io/) server. Any MCP-compatible client (Claude Code, Cursor, Continue.dev, Claude Desktop) can call Badi tools/resources from any project:

```bash
# One-time install for Claude Code
claude mcp add badi -- npx -y @fatihkan/badi mcp serve

# Or write the .mcp.json snippet manually
badi mcp config > .mcp.json

# Inspect what's exposed
badi mcp tools         # 4 read-only tools
badi mcp resources     # memory, knowledge-base, taskboard
```

Zero external dependencies (JSON-RPC over stdio, ~100 LOC). Tools cover the auto-router (`badi.skills.route`, `.list`, `.available`, `.inject`) — perfect for piping prompt-aware skill injection into other agents.

### Software Development
```bash
/start                 # Start the day
/audit                 # Quality audit
/security-scan         # Security scan (48 skills)
/review                # Code review
/wrap-up               # End-of-day summary
```

### Content Production
```bash
badi content start                         # Morning session
badi content post "topic" --lang tr,en     # Parallel TR/EN generation
badi content carousel "5 tips"             # Carousel template
badi content video "tutorial"              # Video script
badi content search "productivity"            # Archive search
badi content perf --trend                  # Performance tracking
badi content close                         # End-of-day summary
```

### WordPress Management (v1.4+)
```bash
badi wp add blog https://blog.com --method rest       # REST API
badi wp add staging --method wp-cli --ssh user@host   # SSH + WP-CLI
badi wp add local --method wp-cli --path /var/www     # Local WP-CLI
badi wp list                                          # Registered sites
badi wp status blog                                   # WP version + theme + plugins
badi wp plugins staging                               # Plugin listing
badi wp update staging all                            # Core + plugins + themes
badi wp security staging                              # 6-point security scan
```

### Mobile Development (v1.5+)
```bash
badi mobile init MyApp --framework react-native      # Project scaffold
badi mobile version bump minor                       # iOS + Android + Flutter sync
badi mobile build ios                                # Release build
badi mobile release testflight                       # TestFlight guide
badi mobile assets icon ./logo-1024.png              # 40+ size guide
badi mobile assets screenshots                       # Sizes + built-in skill
```

### Frontend Taste - Premium UI Skills (v1.10+)
```bash
badi taste                          # List the 9 design variants
badi taste show default             # Print a variant's full SKILL.md
badi taste prompt brutalist         # Show an example trigger prompt
badi taste status                   # Variants in the badi package; active in this project?
badi skills add frontend-taste      # Activate them in this project
```

Nine bundled variants that stop Claude Code from generating generic "AI-looking" UI:

| Variant | When to use |
|---------|-------------|
| **default** | All-rounder. Premium frontend with DESIGN_VARIANCE / MOTION_INTENSITY / VISUAL_DENSITY dials. |
| **gpt-taste** | Strict editorial. Wide typography, AIDA structure, mandatory GSAP ScrollTriggers. |
| **minimalist** | Clean editorial (Notion / Linear feel). Warm monochrome, flat bento grids. |
| **brutalist** | Swiss typographic print + military terminal. Rigid grids, raw structure. |
| **soft** | High-end agency feel. Calm, expensive, premium fonts, spring motion. |
| **redesign** | Audits an existing UI and fixes generic AI patterns without breaking functionality. |
| **output** | Anti-truncation. Stacks with any variant when the agent keeps leaving placeholders. |
| **stitch** | Generates agent-friendly `DESIGN.md` files for Google Stitch. |
| **images-first** | Image-first workflow - generate references, analyze, then implement. |

Trigger in Claude Code by naming the variant in your prompt:

```
Build a premium landing page hero. Use the frontend-taste/default skill.
Redesign this dashboard. Use the frontend-taste/redesign skill.
```

### App Store Market Research (v1.15+)

```bash
badi market 284882215                              # Full report (Facebook example)
badi market 284882215 --country us,gb,de --pages 5 # Multi-region, deeper review pull
badi market discover 284882215 --limit 15          # Competitor discovery only
badi market difficulty 284882215                   # 0-100 score + verdict
```

Combines competitor discovery, multi-region review aggregation, complaint categorization (11 codes), and a difficulty score (BLUE_OCEAN / COMPETITIVE / HARD / SATURATED) into one report. No API keys — uses iTunes Lookup, iTunes Search, and Apple RSS endpoints.

### App Store Optimization (v1.5+, extended in v1.11)
```bash
badi aso audit 284882215                 # App listing audit (iOS)
badi aso playstore com.facebook.katana   # Google Play listing audit (v1.11+)
badi aso reviews 284882215 --country us  # Real reviews + sentiment (v1.11+)
badi aso screenshots 284882215           # App-specific asset analysis (v1.11+)
badi aso keywords 284882215              # Keyword analysis
badi aso compete 284882215 310633997     # Competitor comparison
badi aso metadata appstore               # Character-limit guide
badi content release-notes --platform ios --version 2.0.0 --lang tr,en
```

### SEO (extended in v1.11)
```bash
badi seo audit https://example.com       # Full SEO audit (20+ checks)
badi seo meta https://example.com        # Meta-tag analysis
badi seo sitemap https://example.com     # sitemap.xml + robots.txt check
badi seo speed https://example.com       # Page-speed + resource analysis
badi seo backlinks example.com           # DuckDuckGo mentions + Wayback snapshots (v1.11+)
badi seo rank example.com "keyword"      # DuckDuckGo organic rank check (v1.11+)
badi seo compare https://a.com https://b.com  # Side-by-side SEO audit (v1.11+)
```

### Content Templates (extended in v1.11)
```bash
badi content post "launch"                # Social post (3 variants)
badi content carousel "5 tips"            # Instagram/LinkedIn carousel
badi content video "30s demo"             # Video script (hook → beats → CTA)
badi content newsletter "weekly update"   # Email newsletter (v1.11+)
badi content podcast "episode 01"         # Podcast episode + show notes (v1.11+)
badi content thread "10 tips"             # X/LinkedIn 10-post thread (v1.11+)
badi content case-study "acme"            # Customer success story (v1.11+)
```

### Mobile (extended in v1.11)
```bash
badi mobile crash-setup react-native sentry       # Sentry/Crashlytics scaffold (v1.11+)
badi mobile deeplink example.com                  # Universal link + AASA/assetlinks (v1.11+)
badi mobile ota expo                              # OTA update setup (v1.11+)
```

### Publish Orchestrator (v1.11+)
One command replaces the full release ritual.
```bash
badi publish check                       # Preflight (git clean, branch, gh/npm auth)
badi publish --dry-run                   # Print every step without applying
badi publish --version minor             # Bump + commit + tag + push + gh release + npm publish
badi publish --skip-npm                  # Git + GitHub only
```

### Domain Health (v1.6+)
```bash
badi ssl example.com              # SSL cert + TLS + cipher
badi dns example.com              # A/MX/SPF/DMARC/CAA + email security score
badi whois example.com            # Registration + expiry + transfer lock
```

### Performance & Accessibility (v1.6+)
```bash
badi lighthouse https://site.com          # Core Web Vitals + Perf/A11y/SEO/BP
badi a11y https://site.com                # WCAG 2.1 (axe-core)
badi secret-scan                          # 17 patterns (working tree)
badi secret-scan --git                    # + last 100 commits
```

### AI/LLM Tools (v1.8+)
```bash
badi ai token                              # .claude/ token-usage analysis
badi ai prompt-test                        # Slash/agent regression tests
badi ai memory-diff                        # memory.md limit check
badi ai review                             # Claude API code review (Haiku 4.5)
badi ai translate file.md --to en          # Markdown translation

# Claude API setup:
export ANTHROPIC_API_KEY=sk-ant-...
```

### DevOps + Code Quality (v1.8+)
```bash
badi dev deps                              # Dependency update analysis
badi dev deps --apply-patch                # Auto patch-level updates
badi dev bundle                            # Bundle size + framework detection
badi dev docker-lint                       # Dockerfile best practices
badi dev env-check                         # .env validation
badi dev api-test https://api.com/health   # HTTP endpoint tester
```

### Git Workflow (v1.6+)
```bash
badi commit                       # Conventional-type suggestions + staged diff
badi commit --check               # Last commit format check
badi commit --message "feat: X"   # Format validation + git commit
badi changelog                    # Preview
badi changelog --write --version 1.6.0   # Write to CHANGELOG.md
```

### SEO Audits (v1.4+)
```bash
badi seo audit https://example.com       # 20+ checks, SEO score
badi seo meta https://example.com        # Meta tag analysis
badi seo sitemap https://example.com     # robots.txt + sitemap.xml
badi seo speed https://example.com       # TTFB + resource analysis
```

SEO audit checks: Title, Description, Open Graph, Twitter Card, H1 structure, image alt tags, canonical URL, viewport, lang, charset, HTTPS, Schema.org, robots meta, word count, link analysis.

### Project Architecture
```bash
/architect             # Turn an idea into 5 documents
/scaffold              # Generate code scaffolding
/adr                   # Architecture Decision Record
/spec-check            # Spec compliance check
```

## Security Layer

Comprehensive scanning with the security + pentest-* skill families:

| Category | Scope |
|----------|-------|
| **Injection** | SQLi, NoSQLi, XSS, CSRF, SSRF, SSTI, XXE, Command, LDAP |
| **Auth & Access** | Authentication, Authorization, JWT, Privilege Escalation |
| **Data** | Secret scanning, Crypto, Data exposure |
| **API** | API security, CORS, GraphQL, Rate limiting, WebSocket |
| **Infrastructure** | Docker, IaC, CI/CD security |
| **Language scanners** | Go, TypeScript, Python, PHP, Rust, Java, C# |

4-phase pipeline: **Discover** → **Scan** → **Verify** → **Report**

### Harness-Compatible Artifact Chain (v1.34+)

The `security-check` skill family chains its phases through file contracts, using
the artifact names of [Anthropic's defending-code-reference-harness](https://github.com/anthropics/defending-code-reference-harness)
(Apache-2.0) — badi emits the harness's artifact *names* and verdict vocabulary, so
output is structurally familiar to harness-side tooling (field-level value
compatibility is not guaranteed; badi intentionally diverges in places):

```
THREAT_MODEL.md  →  VULN-FINDINGS.json/.md  →  TRIAGE.json/.md
(threat model)      (raw findings, hunt)       (verified verdicts)
```

Quickstart (skills are opt-in):

```bash
badi skills add security-check pentest-threat-model
# then, in Claude Code:
#   "create a threat model"  → writes THREAT_MODEL.md (commit it)
#   "run security check"     → emits VULN-FINDINGS.json/.md, then TRIAGE.json/.md
```

- `VULN-FINDINGS.json` carries `confidence: null` by design — confidence is authored
  only by the verify stage (`sc-verifier`), never by the producer.
- `TRIAGE.json` records `TRUE_POSITIVE` / `FALSE_POSITIVE` / `CANNOT_VERIFY` verdicts,
  dedupe links (`duplicate_of`), and 0-10 one-decimal confidence scores.
- Interop is **outbound and name-level**; the upstream autonomous pipeline
  (gVisor + ASAN execution) is not reproduced — this is a simplified,
  advisory-only adaptation.
- Gitignore the generated `VULN-FINDINGS.*` / `TRIAGE.*`; commit `THREAT_MODEL.md`.
- Note: `badi security triage` (CLI) is a *deterministic severity filter* over
  `/security-review` reports — distinct from the agentic verify stage above.
- Already activated `security-check` or `pentest-threat-model` before v1.34? Re-activate
  to pick up the chain: `badi skills remove <name> && badi skills add <name>`.

### Security Notes (v1.31.0+)

> ⚠️ **`--dangerously-skip-permissions`**: Claude Code 2.1.126+ (May 2026) widened
> this flag's scope — it now also bypasses writes to `.claude/`, `.git/`, `.vscode/`,
> and shell config files. DO NOT USE this flag in Badi `init`/`update`/CI scripts.
> Only for manual debugging.

> 🔒 **Hook isolation (Claude Code 2.1.139+)**: All 14 of Badi's hooks are in the
> JSON output protocol or log-only category. No terminal manipulation.
> Audit report: [docs/hooks/isolation-audit.md](./docs/hooks/isolation-audit.md).

> 🏢 **Enterprise managed-settings compatibility**: `forceLoginOrgUUID`,
> `allowManagedDomainsOnly`, `allowManagedReadPathsOnly` are compatible with
> Anthropic managed-settings. Details: [docs/enterprise.md](./docs/enterprise.md).

## Performance

| Metric | Before | After |
|--------|--------|-------|
| CLI file | 3,812 lines | 157 lines (17 modules) |
| Startup (v1.4.2) | 813ms | 26ms (**~97% reduction**) |
| Token consumption | ~30K/session | ~2K/session |
| CLAUDE.md | 6.8KB | 1.2KB |
| Hook triggers | 200+/session | ~30/session |
| Template loading | Eager (~800 lines) | Lazy (on demand) |

## CLI Commands

```bash
badi init [--target DIR] [--force] [--dry-run] [--harness ID]  # Configure (v1.12+: harness; v1.30+: windsurf, agents)
badi update [--target DIR] [--force] [--harness ID]            # Adds new files, refreshes hook scripts and old hook registrations (--force overwrites the rest)
badi doctor [--target DIR] [--harness ID]                      # Verify setup (auto-detects installed harnesses)
badi list [--agents|--commands|--hooks|--skills|--mcp]  # List components
badi plugin [install|remove|list|show|doctor|graph]     # Plugin management (v1.30+: apiVersion + dep graph)
badi stats [--week|--month|--habits|--export csv|--session|--models|--cost]   # Usage + transcript analytics
badi completion [bash|zsh|fish]                      # Shell completion
badi schedule [add|list|remove|check]                # Reminders
badi content [post|carousel|video|visual|calendar|brand|search|template|perf]
badi wp [add|list|remove|status|plugins|themes|update|security]   # v1.4+
badi seo [audit|meta|sitemap|speed|backlinks|rank|compare]        # v1.4+ (backlinks/rank/compare v1.11+)
badi aso [audit|playstore|keywords|metadata|review|reviews|compete|screenshots|search]  # v1.5+ (playstore/reviews v1.11+)
badi mobile [init|version|build|release|assets|crash-setup|deeplink|ota]  # v1.5+ (crash-setup/deeplink/ota v1.11+)
badi taste [list|show|prompt|status]                              # v1.10+
badi publish [check|--version|--dry-run]                          # v1.11+
badi release check [--bump|--strict|--skip-test]                  # v1.30+ pre-flight verifier
badi agent [create|list|run|install|uninstall|tail|status|remove] # v1.13+
badi plan [list|new|show|status|approve|deny|reset]               # v1.29+ local plan approval
badi search "<query>"                                             # v1.29+ AND search across transcripts
badi session <id-prefix> [--full|--tools|--files]                 # v1.29+ single Claude Code session detail
badi events [list|stats|tail|path|status]                         # v1.30+ self-telemetry (BADI_TELEMETRY=off to disable)
badi ssl|dns|whois [domain]                                       # v1.6+
badi lighthouse|a11y [url]                                        # v1.6+
badi secret-scan [--git]                                          # v1.6+
badi commit|changelog [options]                                   # v1.6+
badi ai [token|prompt-test|memory-diff|review|translate]          # v1.8+
badi dev [deps|bundle|docker-lint|env-check|api-test]             # v1.8+
```

A `badi plan` approval is recorded per machine and per checkout. An installed `badi agent` watcher is pinned: run `badi agent install` again after editing it. The pin covers the watcher file, not the scripts its shell checks call; those run as they are in the project at each run.

## Agents (30)

| Category | Agents |
|----------|--------|
| **Software** | auditor, security-scanner, performance-profiler, test-strategist, api-designer, migration-pilot, code-generator, refactoring-advisor, architecture-advisor, project-architect |
| **Diagnostics** | archaeologist, error-whisperer, unsticker, yak-shave-detector, debt-collector |
| **Content & Design** | content-creator, visual-director, tasarim-kurator |
| **Strategy & Ops** | product-strategist, engineering-manager, release-manager, qa-lead, ads-strategist, market-researcher, seo-strategist, data-analyst |
| **Support** | coach, onboarding-sherpa, pr-ghostwriter, rubber-duck |

## Directory Structure

```
bin/badi.js            Entry point (thin dispatcher)
lib/                   16 top-level ESM modules
  cli.js               Shared utilities (chalk, figlet, VERSION)
  commands/            38 command modules (init, update, doctor, list,
                       plugin, stats, completion, schedule, wp, seo,
                       security, release, …) + icerik/ and plugin/ splits
  harnesses/           Multi-harness adapters (Claude, Cursor, Gemini, …)
  icerik-helpers.js    Search, similarity, frontmatter
.claude/
  agents/              30 expert agents
  commands/            86 workflow commands (profile-filtered active set)
  commands-vault/      86 commands canonical store
  hooks/               14 automation hooks
  skills-vault/        63 skill categories (26 general + 25 pentest + 12 expo)
                       (incl. mobile/app-store-screenshots)
  references/          8 project guides
  workspace/           Content files, task board
  settings.json        Hook configuration
```

## Install Options

```bash
# npm (recommended)
npx @fatihkan/badi init

# Global
npm install -g @fatihkan/badi

# From GitHub
npm install -g github:fatihkan/badi

# Development
git clone https://github.com/fatihkan/badi.git
cd badi && npm install && npm link
```

### Requirements

- **Node.js 20.11+** ([download](https://nodejs.org))
- **Claude Code** CLI ([installation](https://docs.anthropic.com/en/docs/claude-code))

### Shell Completion

```bash
badi completion bash >> ~/.bashrc
badi completion zsh >> ~/.zshrc
badi completion fish > ~/.config/fish/completions/badi.fish
```

## Troubleshooting

### `bash: .claude/hooks/guard-bash.sh: No such file or directory`

`.claude/settings.json` was written by an older badi and still calls the `.sh` hooks, which are Node scripts (`.mjs`) today. Fix:

```bash
badi update          # Repairs the hook scripts and their registration (recommended)
badi doctor          # Verify the 14 hooks are present, current and registered
```

`badi update` adds missing files, brings the hook scripts up to date and rewrites the old hook commands, `SessionStart` matchers and timeouts that an older badi wrote into `.claude/settings.json`. It saves the previous copies in `.claude/backups/hooks-before-update-<date>-<time>/` and lists every change. It also narrows the `allowed-tools` line of installed skills when that line is exactly the one an older badi shipped. All other files stay as they are. Start a new Claude Code session afterwards.

`badi doctor` fails while a settings file still calls an old `.sh` hook, and warns about relative hook commands, `SessionStart` matchers that never match, old timeouts, guards that are not registered for the Bash tool, guards that cannot stop every command (`async`, `asyncRewake`, an `if` field or a timeout below one second), `disableAllHooks`, and activated skills with broad tool grants. Entries in `settings.local.json` and commands badi never wrote have to be corrected by hand; `badi update` exits 1 while old `.sh` entries are left there.

If the problem persists:
```bash
badi update --force  # Also overwrite the other files badi installed, for every tool set up here
badi init --force    # Fully reinstall (user customizations are lost)
```

`update --force` keeps `memory.md`, `knowledge-base.md`, `workspace/` and `plugins/`. It saves `.claude/settings.json`, `CLAUDE.md`, `.qwen/settings.json`, `QWEN.md` and changed hook scripts to `.claude/backups/` first (not in a project without a `.claude` directory). Changes to other shipped files are not saved: commands, agents, the vaults, `AGENTS.md`, `GEMINI.md`, `.windsurfrules`, and the commands, rules and agents of Cursor and Qwen Code. Commit your own edits first. `--dry-run` lists what would be replaced, and `--harness <id>` limits the update to one tool.

### `... is a symbolic link; badi does not follow links inside a project`

badi does not write, delete or copy through a symbolic link in a project, also when the link stays inside the project. Most commands that list or read project files, such as `badi agent`, `plugin`, `commands`, `content` and `kb`, refuse links too. Put a real directory or file in the named place and run the command again.

### `badi: command not found`

```bash
npm install -g @fatihkan/badi    # Global install
# or
npx @fatihkan/badi doctor         # Run without installing
```

### Hook permission error

The hooks run as `node <file>`, so they need no executable bit. A permission error on a `.sh` file means that an old registration is still in place; run `badi update`.

### Node version error
Badi requires Node 20.11+:
```bash
node --version   # Must be v20.11.0+
```

### Temporarily disable all hooks
```bash
mv .claude/settings.json .claude/settings.json.bak
```

## Network Usage (Transparency)

Badi has no telemetry and no analytics: nothing is reported to Badi's author or to an analytics service. Command usage events are written to a local file only (`BADI_TELEMETRY=off` turns even that off).

Two requests happen without you asking for a network feature:

| Automatic request | When | What is sent | Opt-out |
|-------------------|------|--------------|---------|
| Update check | Any `badi` command, at most once per 24h, or one hour after a check that failed (skipped in CI) | A plain GET to `registry.npmjs.org` for the latest version number. No payload | `BADI_NO_UPDATE_NOTIFIER=1` |
| Dependency audit hook | Session start, when a lockfile is present. Cached per project for 24h; re-runs when the lockfile changes, and after 1h when a run gave no report | `npm/yarn/pnpm audit`, run on an isolated copy outside the project, sends the package names and versions in your lockfile to your own default registry (yarn classic always asks its public one). No registry or auth setting from the project is forwarded, and a project that sets a custom default registry is not audited | `BADI_NO_DEP_AUDIT=1` |

Everything else fires only when you run the command:

| Command | Endpoint | What is sent |
|---------|----------|--------------|
| `badi ai review` | `api.anthropic.com` | Your staged diff (`git diff --cached`, first 50,000 characters), authenticated with your `ANTHROPIC_API_KEY`, or `CLAUDE_API_KEY` when that is not set. Secrets in the diff are not masked |
| `badi ai translate` | `api.anthropic.com` | The file you name (up to 30,000 characters), authenticated the same way. Secrets in it are not masked. A symbolic link in the project is refused |
| `badi wp *` | Your WordPress site, and whatever WP-CLI contacts | `wp status` over REST reads the public `/wp-json/` address. Everything else runs WP-CLI, locally or over SSH. No command sends the saved application password |
| `badi dev api-test` | URL you provide | The method, headers and body you pass |
| `badi seo *` | URL you provide; `backlinks` and `rank` also query `html.duckduckgo.com`, `backlinks` also `web.archive.org` | The URL or domain, and the search query |
| `badi lighthouse`, `badi a11y` | `googleapis.com/pagespeedonline` | The URL to analyze |
| `badi aso *`, `badi market *` | `itunes.apple.com`, `play.google.com`, `reddit.com` | App ids and search keywords |
| `badi ssl`, `badi dns`, `badi whois` | The domain's port 443, your DNS resolver, a WHOIS server (port 43): the registry's or IANA's, then the registrar's when the answer names one | The domain name |
| `badi security baseline`, `badi dev deps` | Package registry | Package names and versions (`audit`, `outdated`), from the same isolated copy as the hook and under the same rules: no registry setting of the project is used |
| `badi dev deps --apply-patch` | Whatever the project's package manager contacts | Runs `update` (yarn: `upgrade`) in the project, with the project's own configuration |
| `badi plugin install` | GitHub or the git host you name (`git clone`), or the npm registry (`npm pack`) | The source you name. Downloads third-party content. git and npm run outside the project, npm without its `.npmrc` and without package scripts. An npm package is stored as a `.tgz` and not unpacked |
| `badi design lint`, `badi design export` | npm registry | Downloads and runs a version-pinned package through `npx`, in an empty directory outside the project. No registry setting of the project is used |
| `badi gh *`, `badi publish` | GitHub, npm | Whatever `gh`, `git push` and `npm publish` send |
| `badi mobile init`, `badi mobile build` | Whatever the platform toolchain contacts | Runs `npx`, `flutter` or Gradle |
| `badi mobile deeplink <domain>` | The domain you provide | Up to three GET requests for the Apple and Android association files |
| `badi agent run` (`http` checks) | URL in the watcher file | A GET request, repeated on schedule once the watcher is installed |

See `lib/update-check.js`, `.claude/hooks/dependency-audit.mjs` and `lib/commands/*` for the source.

## Development

```bash
npm install
npm test           # 2950 tests across 445 suites
npm run lint       # Biome code-quality checks
npm run format     # Biome formatting
```

## Version History

| Version | Summary |
|---------|---------|
| **v1.39.0** | **Security hardening across hooks, watchers, plans and audits.** `guard-bash` and `branch-guard` now also read a command the way a shell does, so other spellings of the same destructive command are refused, and a push is judged by its destination rather than only the checked-out branch. Dependency audits run on an isolated copy outside the project, and an audit that did not run is no longer reported as clean. A plan approval is recorded in the user's config directory and bound to the plan's content, so a cloned repository cannot approve its own plan; installed watchers are pinned to the bytes that were reviewed, and their reports stay in one directory. Private-address checks cover DNS answers and redirects, credential files are no longer backed up, hook logs and backups stay out of git, and the container runs unprivileged. `badi update` now keeps the shipped hook scripts current and repairs old hook registrations in `settings.json`, badi no longer writes through symbolic links in a project, and skills ship with read-only pre-approval. Also fixes `/review --comment`, the `/team` delegation flow and the mirror publishing workflow. **After upgrading, once per existing project:** run `badi update`, approve plans again and reinstall watchers; existing slash commands and agents are renewed only by `badi update --force`, which saves no copy of them; the CHANGELOG lists every behavior change. 1335 → 2950 tests. |
| **v1.38.1** | **`badi list --hooks` fix + refreshed demo.** `list --hooks` filtered by the old `.sh` extension after hooks migrated to Node `.mjs`, so it silently reported `Hooks (0)` on every real install; now matches `.mjs` (keeps `.sh` for legacy) and skips `_`-prefixed helpers, with a regression test that asserts the real count rather than just the word "Hook". The demo (`assets/demo.gif`) was rebuilt to install first, show the 14 safety hooks and a healthy `doctor`, and carry the current fleet counts instead of the long-stale `22 / 77 / 12 / 24`. 1333 → 1335 tests. |
| **v1.38.0** | **Security-hardening batch from an external-repo review.** Ran `/market` + `/ceo-review` + `/team` over five external repos via a `/workflows` fan-out; the adversarial gate killed or deferred every net-new feature idea, so this release only sharpens existing surfaces. The always-on `completeness-gate` now blocks a credential embedded in a URL authority and a secret carried as a URL query parameter (plain URLs are not flagged). A new `doctor` check and CI test flag a `PreToolUse`/`PostToolUse` matcher that names a tool outside the real Claude vocabulary — "present but dead," the class of defect behind v1.37.0's invalid `SessionStart` matchers. Six agents that consume external content gain an untrusted-input boundary (fetched/read content is data, never instructions). `/system-audit` + `auditor` gain an `INCONCLUSIVE` grade-floor so a mandatory check that never ran can't be averaged into a pass, and `/review` now requires evidence per finding. A new CI test greps exactly what npm ships against a denylist of analyzed-but-not-adopted third-party repos — it caught three pre-existing name leaks, now fixed. `/deps-update` documents the native minimum-release-age cooldown flag. 1325 → 1333 tests. |
| **v1.37.0** | **Qwen Code harness + a silent hook defect fixed.** Adds `badi init --harness qwen` — the 6th harness and the first non-Claude target that carries the *blocking* hooks, not just the process layer, because Qwen Code implements `PreToolUse` hooks that can deny a tool call plus subagents and per-file commands. Tool ids are translated for the target (`Bash` → `run_shell_command`, `Write\|Edit\|NotebookEdit` → `write_file\|edit\|notebook_edit`); the hook scripts are *not* forked, since they resolve the project root from git rather than `$CLAUDE_PROJECT_DIR`. Porting them exposed that badi's own `SessionStart` matchers (`"new"`/`"resumed"`) were not real source values — `session-reset`, `dependency-audit` and `post-compact-resume` had never fired, leaving the `pre-compact-handoff → compact → post-compact-resume` flow broken in half. Fixed, with regression tests that guard hook *wiring* (a correct hook that never runs raises no error). 1322 → 1335 tests. |
| **v1.36.0** | **2026 advisory currency + a `badi stats` cost fix.** Re-grounded the ads/market/SEO/ASO/content advisory surface in live-verified 2026 platform mechanics and algorithms (`/meta-review`, `/ads-review`, `ads-strategist`, `/market`, `market-researcher`, `/seo`, `seo-strategist`, `/aso`, `content-creator`, `visual-director`), then adversarially re-verified it — six claims were corrected or dropped, including an overstated "sole consent gate" and an unverifiable webhook claim. Fixed a real cost bug: the transcript pricing table still charged Opus at the retired \$15/\$75 rate (~3× over-cost); corrected to \$5/\$25 and added Fable 5 / Opus 4.8 / Sonnet 5. No new commands, agents or skills. |
| **v1.35.0** | **Hardening release + `/market` & `/tasks`.** Internal robustness across the board: branch-guard gained cwd/cd awareness (resolves the target repo, strips heredocs, tracks `switch`/`checkout` before the commit — fixing two false-positives and a `<<<` guard-bypass), semver helpers consolidated into `lib/helpers.js`, `doctor` derives hooks from `settings.json`, `release check` verifies the README suite count + a new scoop `version`↔`url` gate, stats tests made deterministic (`BADI_TRANSCRIPTS_ROOT`), and `mobile.js`/`seo.js` split into directory-modules with `help-doctor` now auditing them. Two CEO-approved additions (logged freeze exceptions): `/market` demand-research command + `market-research` skill (wrapping the existing `market-researcher` agent), and `/tasks` dependency-aware sequencing (`[P]` markers → parallel execution, distilled from external spec-driven prior art). Fleet 84→86 commands, 62→63 skill categories. Rolls up v1.34.2 (the subdirectory hook-path fix). 1269 → 1321 tests. |
| **v1.34.2** | **Fix: hooks broke when Claude was launched from a subdirectory.** The generated `.claude/settings.json` registered all 14 hooks with relative `node .claude/hooks/X.mjs` commands, which resolve against the launch cwd — so starting Claude from any *subdirectory* of a badi project broke every hook with `MODULE_NOT_FOUND` (the hook file lives at the project root). All hooks are now anchored to `$CLAUDE_PROJECT_DIR` (and `badi skills auto on` writes the skill-router hook the same way); a new `doctor` check flags any `settings.json` that still carries relative hook paths. A new `release check` gate (`checkScoopManifest`) catches scoop `version`↔`url` drift. Existing installs pick up the fix via `badi update`. 1269 → 1279 tests. |
| **v1.34.1** | **Hygiene round + self-review.** A multi-agent review of the same-day hygiene PRs caught two regressions and a design hole: the new docs-sync release gate compared the three README test-count surfaces only against *each other* — never the real suite — so a stale count still passed; `checkNpmTest` now feeds the live pass-count into the gate (reading both the spec and TAP reporter formats). A stray skill leaked into the npm tarball — `files[]` narrowed to ship only the skills scaffold. Plus README credibility refresh (harness table 27→30, SECURITY.md 1.34.x, scoop manifest), vault frontmatter backfill + a vault-walking test, and the 14th doctor hook check. README.tr archived-snapshot banner closed #207. 1191 → 1269 tests. |
| **v1.34.0** | **Harness-compatible security artifact chain + `badi security pipeline`.** The `security-check` skill family now chains its phases through file contracts using the artifact names of Anthropic's defending-code-reference-harness (Apache-2.0): `THREAT_MODEL.md → VULN-FINDINGS.json/.md → TRIAGE.json/.md`. `sc-orchestrator` emits raw findings (producer `confidence: null` by design), `sc-verifier` emits triage verdicts (exhaustive 0-100 mapping, `duplicate_of` links), `pentest-threat-model` gains a file-output convention. New read-only CLI: `badi security pipeline [--json]` — per-stage exists/missing/stale + next-step suggestion. Interop is outbound and name-level; the upstream autonomous pipeline (gVisor + ASAN) is deliberately not reproduced. TR headline counts reconciled. 1185 → 1191 tests. |
| **v1.33.2** | **Network transparency + discoverability.** The SessionStart dependency-audit hook's `npm audit` registry call — Badi's only automatic network call — is now disclosed in the README Network Usage table and can be disabled with `BADI_NO_DEP_AUDIT=1` (hook exits before any cache write or registry call; regression-tested). SECURITY.md refreshed (1.33.x, 14 hooks, 62 skill categories). `badi --help` gained six missing sections and the events/security same-line fix; `badi doctor` now verifies all 30 agents; README Version History backfilled (v1.19, v1.28–v1.31). npm keywords broadened for adjacent-ecosystem search (`chatgpt`, `codex`, `openai`, `copilot`…). 1185 tests. |
| **v1.33.1** | **Fix: `badi skills auto on` registered a dead hook.** The prompt-aware auto-router opt-in wrote `bash .claude/hooks/skill-router.sh`, but hooks migrated `.sh → .mjs` (Node) in v1.22 — so the enabled hook silently never ran. Now registers `node .claude/hooks/skill-router.mjs`; test hardened to reject any `bash`/`.sh` form. (14 hook files ship; 13 default-active + `skill-router` opt-in.) 1184 tests. |
| **v1.33.0** | **English-only migration verified clean + research/SEO/data agents + ads layer.** v1.32 renamed the CLI grammar; v1.33 translates every remaining body/comment/string across 60+ surfaces (30 agent bodies, 14 hooks, 84 commands, 59 SKILL.md, lib/tests/docs/dist/watchers) and proves zero residue via **7 rounds of adversarial multi-agent audit** (residue 171→55→6→4→7→0, `VERIFIED CLEAN`). New advisory agents: `ads-strategist` (+ `/meta-review`, `/ads-review`) and the atoms.dev gap-fill trio `market-researcher` / `seo-strategist` / `data-analyst`. Fleet 26→30 agents, 82→84 commands. **Fixed:** `badi init` clean English seed templates — no maintainer-data leak (new `lib/seed/`; `files[]` no longer ships maintainer memory/KB/workspace). 1184 tests. |
| **v1.32.0** | **English-only migration completed + virtual engineering team.** The whole user-facing CLI surface is now English: command output (i18n phases 2p–2s), **command grammar** (`badi icerik`→`badi content`, `badi tasarim`→`badi design`, all subcommands/flags; `karousel`→`carousel`), and **slash commands** (`/icerik-uret`→`/content-generate` … 14 renamed under a `content-` prefix). New managerial agent layer (gstack-inspired "virtual eng team"): `product-strategist` / `engineering-manager` / `release-manager` / `qa-lead` agents + `/ceo-review`, `/eng-review`, `/qa`, `/ship`, and `/team` (end-to-end orchestrator). Fleet 22→26 agents, 77→82 commands. Tooling: biome 2.4.15→2.4.16, actions/checkout 4→6. **Breaking:** old Turkish commands/flags/slash commands are rejected. 1155 tests. |
| **v1.31.0** | **Anthropic Claude Code 2.1.126–2.1.147 compatibility + `badi security` orchestration.** New `badi security baseline/triage/init --ci` bridges Anthropic's native `/security-review` (built-in in 2.1.140+) with a deterministic baseline (secret-scan + audit) and a GitHub Action scaffold wrapping the official `claude-code-security-review`. `/review` reaches `/code-review` (2.1.147+) feature parity (effort levels, `--comment`). Hook terminal-isolation audit (2.1.139+): every hook verified JSON-only stdout / no ANSI / empty stderr (45 new tests). Marketplace manifest gains `lastUpdated` (2.1.144+). 1074 → 1128 tests. |
| **v1.30.x** | **Release pre-flight + self-telemetry + multi-channel distribution.** New `badi release check` (9 pre-flight checks: version presence, CHANGELOG entries, npm test…) and `badi release sync-manifest` (regenerates `.claude-plugin/` JSONs from package.json). New `badi events` self-telemetry — local JSONL command counters/durations, opt-out with `BADI_TELEMETRY=off`. Agent-agnostic context export adapters (`lib/harnesses/_single-file.js` factory), `inject-active-plan` UserPromptSubmit hook, plugin manifest `apiVersion` + `badi plugin doctor/graph`. Homebrew/Scoop distribution mirrors skeletoned in `dist/`. 967 → 1074 tests. |
| **v1.29.0** | **Transcript-based observability + help-doctor.** New commands reading `~/.claude/projects/*.jsonl` locally (privacy-preserving, nothing leaves the machine): `badi stats --session`, `badi search "<query>"` (multi-token AND), `badi session <id-prefix>`, `badi plan list/new/approve/deny` (local plan approval flow), `badi list --mcp`. New help-doctor drift detector (`badi doctor help`) walks every `lib/commands/*.js` and fails CI on help drift. Security hardening pass (6 `/security-scan` findings closed). 915 → 967 tests. |
| **v1.28.0** | **secret-scan critical CI silent-pass fixed.** Empirical probes (planted secrets in a sandbox project) uncovered five real bugs — two merge-blocker critical: a CI pipeline using `badi secret-scan --format json` could pass green despite leaked credentials. Scanner restructured into exported pure functions, configurability + transparency flags added, suite rewritten (4 → 51 tests). Help completeness fixed across CLI surfaces. 868 → 915 tests. |
| **v1.27.0** | **`expo-*` skill family (12 categories, advisory) + hook defensive fail-safe (#162).** Expo + React Native mobile development lifecycle: `expo-orchestrator` + `expo-router` + EAS triplet (build/submit/update) + `expo-config-plugin` + `expo-prebuild` + `expo-modules` + `expo-dev-client` + `expo-notifications` + `expo-app-config` + `expo-troubleshooting`. Each skill is advisory only — Badi guides configuration, command sequences, and trade-offs; user runs build/submit/update themselves. Stack-map: 6 new detection entries (`eas.json`, `expo-router`, `expo-modules`, `expo-notifications`, `expo-dev-client`, `expo-config-plugin`); existing `expo` entry expanded. 13 hooks hardened with a defensive `uncaughtException`/`unhandledRejection` handler that exits 0 (`BADI_HOOK_DEBUG=1` for opt-in stderr). 805 → 868 tests (+53 hook fail-safe resilience). |
| **v1.26.0** | **Profile-based command management + prompt-aware command routing.** New `.claude/commands-vault/` canonical store (77 commands); `badi commands migrate / profile <core\|dev\|content\|all> / restore` filter active commands by profile (core 21 / dev 39 / content 17 / pentest 0). Top 10 verbose commands slimmed ~24% tokens / 45% lines (no info loss). New `badi commands route "<prompt>"` + `--inject` flag; `skill-router.mjs` hook now dispatches to both skills and commands routers. 774 → 805 tests. |
| **v1.25.0** | **pentest-* skill family (25 categories, advisory/defensive).** Authorized penetration-testing engagement discipline added to the vault: orchestrator + engagement + recon + web + api + bizlogic + bugbounty + ad + cloud + mobile + wireless + cicd + social + llm + privesc + credentials + threat-model + detection + forensics + malware + stig + report + ctf + exploit-chain + opsec-evidence. Live exploit / payload / C2 explicitly excluded — methodology, output analysis, detection rule authoring, reporting only. Inspired by 0xSteph/pentest-ai-agents (MIT) engagement discipline (scope-guard, OPSEC QUIET/MODERATE/LOUD, hard refusal). 768 → 774 tests. |
| **v1.24.0** | **Stack-aware skill curation (#152).** New `badi skills detect` (read-only project scan) + `badi skills auto-install` (interactive opt-in) — 35+ technologies → Badi skill manifest. Five signal types: packages, configFiles/Dirs, fileExtensions, manifestKeys, scripts. Inspired by midudev/autoskills install-time model. 727 → 768 tests. |
| **v1.23.0** | **`badi gh sync` + `badi kb` knowledge graph.** GitHub integration (issue → TaskBoard) and knowledge base graph/backlinks/orphans/stats with vanilla SVG (zero CDN). XSS-safe rendering, O(1) graph build, spawnSync 50MB buffers. 624 → 727 tests. |
| **v1.22.x** | **Windows compatibility + MCP server.** 13 bash hooks → Node.js (.mjs); platform-aware launchd/Task Scheduler; MCP stdio JSON-RPC server (`badi mcp serve`); outputstyle + statusline profiles. 577 → 624 tests. |
| **v1.21.0** | **Plugin marketplace polish + auto-router improvements.** |
| **v1.20.0** | **Auto skill router + market Phase 2.** New `badi skills route` and `badi skills auto on/off` — UserPromptSubmit hook reads each prompt, scores it against vault `SKILL.md` triggers (3x weight) + descriptions (1x), and injects matching skill bodies into context per-turn (no filesystem write). Stops manual `skills add` overhead. New `badi market gaps <appId>` — cross-analysis of difficulty + cross-competitor complaints + (optional) Reddit demand into ranked opportunity findings (`gapScore = coverage% × volume × (1 - difficulty/100)`). 538 → 577 tests. Closes #84 phase 2. |
| **v1.19.0** | **`badi market wishlist` (#84 phase 2 start).** Demand × supply matrix: Reddit anonymous JSON search (demand signal, no API key, last 30 days) × App Store search result count (supply signal) → four quadrants `BLUE_OCEAN` / `COMPETITIVE` / `NICHE` / `SATURATED`; `--json` emits a structured report (top posts + subreddits, top apps) for piping. |
| **v1.18.0** | **Agent frontmatter audit + `badi design` Phase 2.** All 22 agents now declare explicit `permissionMode: default`; the 15 read-only / advisor agents add `disallowedTools: [Write, Edit, NotebookEdit]` for defense-in-depth under Claude Code 2.1.119+ headless / `--print` execution. New `tasarim-kurator` agent: interactive DESIGN.md producer with 4-stage flow (brand identity → color psychology → typography → component decisions). New opt-in `design-tokens` skill: when active, agents producing UI/components/visuals consult the project's DESIGN.md frontmatter for canonical tokens. `visual-director` now delegates token reads to `design-tokens` and hands off new color/typography decisions to `tasarim-kurator`. Plus VitePress docs scaffold (GitHub Pages workflow), reproducible vhs demo tape, social preview SVG. 411 → 538 tests. |
| **v1.17.0** | **Opt-in skills (BREAKING).** Skills no longer auto-load. All 23 categories live in `.claude/skills-vault/`; `.claude/skills/` starts empty. New `badi skills` command (status table + interactive picker, `add`/`remove`/`list`/`available`/`clear`/`reset`) lets users opt into exactly what they want. Plugin path also drops the `skills` field — no auto-load tax for plugin consumers either. Saves ~10–15k tokens per turn. Existing installs are protected: `.claude/skills/` is treated as user-customizable on update, so anything already there stays. Token analyzer reports vault size as "Vault (not loaded)" so the savings are visible. |
| **v1.16.5** | **Plugin-level safety hooks.** The Claude Code plugin path now ships two universal Bash safety hooks inline in `plugin.json`: `guard-bash.sh` (blocks `rm -rf /`, force-push to main, `chmod 777`, `curl \| bash`, secret exfiltration, etc.) and `branch-guard.sh` (refuses direct commits to main/master/production and force-push to release/*). Hooks reference scripts via `${CLAUDE_PLUGIN_ROOT}/.claude/hooks/` so they resolve from the plugin cache. Project-state hooks (memory handoff, logs, backups) stay npm-only — they need a writable `.claude/` tree the plugin cache can't provide. |
| **v1.16.4** | **Claude Code plugin distribution.** Badi now installs via `/plugin marketplace add fatihkan/badi` + `/plugin install badi@badi-marketplace` — alongside the existing npm path. New `.claude-plugin/plugin.json` + `marketplace.json` declare 21 agents, 77 commands, and 23 skill categories via custom paths to the canonical `.claude/` tree (no duplication). Both manifests pass `claude plugin validate`; end-to-end smoke-tested. Hooks and the multi-harness compiler stay npm-only — they need a project-local writable `.claude/` tree the plugin cache can't provide. |
| **v1.16.3** | SEO + discoverability push. English-first npm description and keywords (added `anthropic`, `claude`, `claude-opus`, `claude-sonnet`, `ai-agents`, `subagents`, `cli`, `developer-tools`, `security-scanner`, `owasp`, `code-review`, `cursor`, `gemini-cli`; dropped narrow terms). README hero rewritten with Anthropic + Claude Opus 4.7 / Sonnet 4.6 references. GitHub repo description + topics curated (20-topic limit). Component count drift fixed across CLAUDE.md and READMEs (21 agents · 77 commands · 12 hooks · 23 skill categories · 398 tests). Node badge corrected (>=18 → >=20.11). |
| **v1.16.2** | Security + smoke-test hotfix. 8 CodeQL alerts (1 high error + 7 warnings) closed in a single PR: TLS strict-first, backslash escape before quote, `node-html-parser` for script/style strip, URL hostname exact match, workflow permissions. Plus `badi design` smoke fix: `lint` now exits 1 on `summary.errors > 0`; new `--write <path>` flag for `export`; `--out` help text clarified. 395 → 398 tests. v1.16.1 skipped (npm publish 401). |
| **v1.16.0** | `badi design` — visual identity command (closes #58). Wraps Google's `@google/design.md` CLI (pinned `0.1.1`, via `npx`) for lint/export. Subcommands: `init` (skeleton or `--ornek`), `lint`, `export --format tailwind\|dtcg`, `show --tokens\|--prose`. Default location: `.claude/workspace/DESIGN.md`. 16 new tests (379 → 395). |
| **v1.15.3** | Documentation polish. No code or test changes. |
| **v1.15.2** | Documentation polish. No code or test changes. |
| **v1.15.1** | Documentation polish. No code or test changes. |
| **v1.15.0** | `badi market` — App Store market research command. MVP: competitor discovery + multi-region reviews + 11-code complaint categorization + difficulty score (BLUE_OCEAN / COMPETITIVE / HARD / SATURATED). Subcommands: `discover`, `reviews`, `difficulty`, full report. No API keys. 379 tests (+20). Phase 2 (issues): SensorTower revenue, wishlist demand×supply matrix, opportunity gaps. |
| **v1.14.1** | Drop Node 18 from CI matrix. Tests use `import.meta.dirname` (Node 20.11+); Node 18 row was failing silently. `engines.node` bumped to `>=20.11.0`. No runtime-code changes; production CLI already works on Node 20+. |
| **v1.14.0** | Skill ecosystem MVP — portable skill bundle pipeline. New `lib/skills/schema.js` validator + `lib/harnesses/skills-bundler.js` compiler + `badi publish --skill-bundle` orchestrator. 23 `.claude/skills/*/SKILL.md` enriched with full frontmatter. New `badi-discipline` behavioral skill (8 principles) ready to ship in the separate `badi-skills` repo. Bootstrap kit under `_bootstrap/badi-skills/` for one-time repo setup. 307 → 359 tests (+52). Closes #56 and #57. |
| **v1.13.2** | 7-finding code-review hotfix: UTC-bias in `icerik durum/kapat` "today" counts (now uses local `startOfToday`); `runTemplate` switch hardened with `default: throw`; "unknown subcommand" error lists all 21 valid commands; `icerik.js` shim removed (direct import in `bin/badi.js`); doc/comment polish. 307 tests still green. |
| **v1.13.1** | Hotfix on v1.13.0 review: `agent install` confirmation actually waits for y/N (was logging the prompt then proceeding) + `--yes`/`-y` flag for scripted use. Clean errors for missing watchers in `install` and `tail`. Includes the icerik split refactor (issue #41) — `lib/commands/icerik.js` (1667 lines) split into per-subcommand modules under `lib/commands/icerik/`. 304 → 307 tests. |
| **v1.13.0** | Background agents — define `.claude/watchers/*.md` with git/shell/file/log/http checks, install to launchd/systemd/cron, alerts surface in next `/start` briefing. 8 new `badi agent` subcommands + 2 templates + 38 new tests (total 304). |
| **v1.12.1** | Hotfix — 10 review findings fixed (`BADI_PREFS_HOME` env isolation, non-TTY safe init, Cursor content preface, case-insensitive `--harness`, validation, brittle test cleanup). 266 tests. |
| **v1.12.0** | Multi-harness support — `badi init` now targets Claude Code, Cursor, or Gemini CLI. Interactive picker + `--harness` flag. New `lib/harnesses/` adapter layer. Update + doctor auto-detect installed harnesses. 44 new tests (total 251). |
| **v1.11.0** | Content types (newsletter, podcast, thread, case-study). ASO Play Store + real review sentiment + per-app screenshots. SEO backlinks/rank/compare. Mobile crash-setup/deeplink/ota. `badi publish` release orchestrator. |
| **v1.10.0** | Frontend Taste — 9 bundled premium UI skills + `badi taste` command. Anti-slop design rules for Claude Code. |
| **v1.9.0** | English-first docs (README/CHANGELOG); built-in `app-store-screenshots` skill under `.claude/skills/mobile/` |
| **v1.8.2** | `badi update --force` — force-refresh slash/agent/hook files |
| **v1.8.1** | Troubleshooting guide; better `doctor` output |
| **v1.8.0** | AI/LLM (`badi ai`) + DevOps (`badi dev`) — 10 new CLIs, 10 new slashes |
| **v1.7.0** | 9 new slash commands + slash/CLI integrations (66 slashes total) |
| **v1.6.0** | Domain health (ssl/dns/whois), Lighthouse, secret-scan, a11y, commit/changelog |
| **v1.5.0** | Mobile + ASO: `badi aso` (iTunes API), `badi mobile` (init/build/release/assets), release-notes |
| **v1.4.3** | External references cleaned up, metadata simplified |
| **v1.4.2** | Lazy loading: startup ~97% faster (813ms → 26ms) |
| **v1.4.1** | SSRF protection, appPassword obfuscation, sitemap precedence fix |
| **v1.4.0** | Digital agency: `badi wp` (WordPress) + `badi seo` (20+ checks) |
| **v1.3.2** | 16 bug/security fixes, CI infra, community files |
| **v1.3.1** | 48 security-skill integration |
| **v1.3.0** | Modularization, token optimization, log rotation |
| **v1.2.0** | Content search, multilingual (TR/EN), template inheritance, schedule |
| **v1.1.0** | Stats, completion, content perf tracking, update notifier |
| **v1.0.0** | Initial release: 21 agents, 50 commands, 12 hooks, plugin system |

## License

MIT — [Fatih Kan](https://github.com/fatihkan)

## Contributing

PRs, issues and stars are welcome. See `CONTRIBUTING.md`.
