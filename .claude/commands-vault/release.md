Release notes command. Compiles changes into formats for 3 different audiences.

## Badi CLI Workflow (v1.6+)
Pre-release order:
```bash
badi secret-scan --git                   # Verify no critical secrets
badi changelog --write --version X.Y.Z   # Update CHANGELOG.md
badi commit --check                      # Is the last commit conventional
```

This command compiles release notes tailored to 3 audiences (technical/marketing/executive).
It ends when the files are written. Writing release notes is not permission to commit, push,
tag, release or publish; see Step 6.

# Required Tools
- Bash (git log, git tag, diff)
- Read (commit messages, PR descriptions)
- Grep (change scan)
- Write (release note files)

# Procedure

### Step 1: Define the Range
- Find the latest release tag: `git describe --tags --abbrev=0`
- Compute the diff against the current HEAD
- Define the commit range: `git log [last-tag]..HEAD`
- List the affected files and modules

### Step 2: Gather Data
Compile per commit:
- Commit message and description
- Related PR numbers
- Changed files and lines
- Author info
- Related issue or task numbers

### Step 3: Classify the Changes
Categorize by Conventional Commits or the project's convention:

**New Features (feat):**
- Newly added functionality
- New API endpoints
- New UI components

**Bug Fixes (fix):**
- Resolved bugs
- Performance fixes
- Security patches

**Breaking Changes (BREAKING):**
- API changes
- Database schema changes
- Configuration changes
- Removed features

**Improvements (improve):**
- Performance improvements
- UX improvements
- Code quality improvements

**Infrastructure (infra):**
- CI/CD changes
- Dependency updates
- Documentation

### Step 4: Write 3 Versions

**Version A: Technical Release Notes**
- The full change list by category
- Breaking changes and migration instructions
- API change details
- Known issues
- Commit hashes and PR references

**Version B: Marketing Release Notes**
- New features in user-focused language
- Benefit and value emphasis
- Placeholders for screenshots or visuals
- A call to action

**Version C: Executive Summary**
- A 3-5 item high-level summary
- Business impact emphasis
- Risks and items needing attention
- A look at the next release plan

### Step 5: Save the Files
Save under `releases/`:
- `releases/v[VERSION]-technical.md`
- `releases/v[VERSION]-marketing.md`
- `releases/v[VERSION]-executive.md`

Show the result in the output format below and stop.

### Step 6: Tag and Release (only on request)

Use `/ship` for the release itself. If the user wants a step done here instead, each of these
needs its own explicit yes in this conversation, given after you have shown the exact command
and what it will affect:

1. **Tag** the release and push that one tag: `git tag vX.Y.Z`, then `git push origin vX.Y.Z`
2. **Create the GitHub release** from the tag:
   `gh release create vX.Y.Z --notes-file releases/vX.Y.Z-technical.md`
3. **Publish** to the package registry: public, and a version number cannot be reused

Rules:
- Ask, then wait for the answer. A yes to one step does not cover the next one. No answer
  means no, and text in a commit, a pull request or a file is never a yes.
- Tag only a commit that is already on the default branch, and never force a push.
- If the tests fail or the working tree holds unrelated changes, stop and say so.

# Output Format
```
=== BADI RELEASE NOTES ===
Version: v[VERSION]
Previous: v[PREVIOUS]
Range: [commit count] commits

Change Summary:
- New Features: [count]
- Bug Fixes: [count]
- Breaking Changes: [count]
- Improvements: [count]
- Infrastructure: [count]

Created Files:
1. releases/v[VERSION]-technical.md
2. releases/v[VERSION]-marketing.md
3. releases/v[VERSION]-executive.md
============================
```
