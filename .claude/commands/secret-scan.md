Project-wide secret/credential scan command. AWS/GCP/GitHub/npm/Stripe/OpenAI/Anthropic keys, JWTs, database URIs, private keys.

> **For wider coverage**: `badi security baseline` (secret-scan + npm audit), `/security-review` (Anthropic native AI semantic — Claude Code 2.1.140+).

# Required Tools
- Bash (badi secret-scan command invocation)

# Secret Handling
For a secret, report the **kind of secret, file and line only, never the value**: not in full,
not shortened, not inside a code snippet. This holds for the
conversation, report and log files, notes, commit messages and pull request comments.
If a quote cannot be avoided, replace the whole value with `[secret hidden]`. When you search
for secrets, print file names and line numbers only, not the matching line.
The CLI prints a shortened form of each match; do not copy that either.

# Procedure

### Step 1: Define the Scope

Ask the user:
- Working tree only? (fast)
- Include git history? (default 100 commits; raise with --max-commits)
- For CI/pipelines? (--exit-code strict + --format json)

### Step 2: Run the Scan

```bash
badi secret-scan                                       # Working tree
badi secret-scan --git                                 # + git history
badi secret-scan --format json                         # JSON output
badi secret-scan --exit-code strict                    # exit 1 on any finding
badi secret-scan --max-commits 500 --git               # deeper history
badi secret-scan --ignore jwt,github-pat-fine          # ignore specific patterns
badi secret-scan --ignore-file .secretignore           # read from a file
badi secret-scan --patterns custom-org-patterns.json   # load extra patterns
```

**CI exit codes:**
- `0`  No findings (or `--exit-code never`; or only MEDIUM/LOW by default)
- `1`  CRITICAL or HIGH finding

**Scope:** source, config and text files up to 2 MB, dotfiles such as `.env*`, `.npmrc` and
`.mcp.json` included. Commands and skills under `.claude/` are scanned too; only the example
values that badi itself ships in the same file are left out.

**Out of scope:** symlinks are skipped, and so are dependency, build and cache directories
(`node_modules`, `dist`, `coverage` and the like). Under `.claude/`, the scan skips `logs`,
`backups`, `worktrees`, `skills-vault` and `commands-vault`. `git stash`/`reflog`/packed-refs
are not scanned. Each run prints a `Not scanned:` line; include it in the report.

### Step 3: Interpret the Results

By severity:
- **CRITICAL**: AWS Access/Secret, GCP, GitHub PAT (classic + fine-grained), Slack, Stripe, OpenAI, Anthropic, RSA/EC private keys
- **HIGH**: npm token, SendGrid, Twilio, MongoDB/Postgres URIs
- **MEDIUM**: JWT tokens
- **LOW**: Generic secret variables (high false-positive risk — `--ignore generic-secret` helps)

### Step 4: Action Plan

For every finding, recommend these steps to the user:

1. **Rotate** — Invalidate the secret immediately (it may live in git log)
2. **Gitignore** — Add the `.env` or secret file to `.gitignore`
3. **Environment variables** — Use `process.env.X` instead of hardcoded values
4. **Git history cleanup** — Use `git filter-repo` or `BFG`

Do not rotate a secret or rewrite the git history yourself as part of the scan. A history
rewrite cannot be undone for people who already cloned, and it needs a forced push. If the user
asks for it, show the exact commands and what they will affect, then wait for a clear yes in
this conversation, separately for the rewrite and for the push.

### Step 5: Future Protection

- `.gitignore` check: `.env`, `.env.*`, `secrets.json`, `*.pem`
- Pre-commit hook: run secret-scan automatically
- Suggest a weekly `/secret-scan --git` cronjob

# Example
```
/secret-scan
/secret-scan --git   # include git history
```
