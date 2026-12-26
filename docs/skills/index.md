# Skills

63 skill categories live in `.claude/skills-vault/`. Since v1.17, **none are auto-loaded** — opt in to only the ones you need. Since v1.20, an **auto-router** can inject matching skills per prompt without permanent activation (`badi skills auto on`).

## Quick start

```bash
# What's available?
badi skills available

# Opt in
badi skills add seo marketing security

# Opt out
badi skills remove marketing

# What's active?
badi skills list

# Reset
badi skills clear
```

## Why opt-in?

Auto-loading every skill category used to cost ~10–15k tokens per turn even when no skill was triggered. v1.17 moved them to a vault that Claude Code does **not** scan, then exposed an explicit picker.

After opting in, the active set lives in `.claude/skills/` (only the ones you picked) and Claude Code loads them as before.

## Categories

`ai-automation`, `consulting`, `content`, `customer-success`, `data-analytics`, `design`, `design-tokens`, `development`, `devops`, `ecommerce`, `email`, `finance`, `frontend-taste`, `market-research`, `marketing`, `mobile`, `product`, `productivity`, `sales`, `security`, `security-check`, `seo`, `seo-crawl-budget`, `social-media`, `startup`, `testing`, plus 25 advisory `pentest-*` and 12 `expo-*` categories

Each category contains one or more `SKILL.md` files. Browse the [vault on GitHub](https://github.com/fatihkan/badi/tree/main/.claude/skills-vault) to see what's inside.

## Tool permissions

Every shipped skill declares `allowed-tools: Read Grep Glob`. The field is a grant, not a restriction: Claude Code may use the listed tools without asking while the skill is active, and asks for the others according to your permission settings. Older versions listed more. `badi update` narrows a line that is exactly what an older badi shipped and leaves customised lines alone; `badi doctor` warns about activated skills that pre-approve more than reading without a limit (a scoped rule such as `Bash(git status *)` is accepted).

Skills that are symbolic links in `.claude/skills/`, as other installers create them, are shown as links and left alone: badi does not check or change them.
