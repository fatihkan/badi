Emergency fix workflow. Manages a fast, safe patching process for production errors.

# Required Tools
- Bash (git operations, running tests)
- Read (error logs, stack trace analysis)
- Write (fix files)
- Grep (error source detection)
- Glob (related file scan)
- Agent (auditor: fast T1 audit)

# Scope Protection
IMPORTANT: This workflow is for emergency fixes only. Scope creep is strictly rejected.
If another improvement opportunity appears during the fix, record it as a note but continue WITHOUT applying it.

---

## Step 1: Create the Hotfix Branch

### 1a: Check the Current State
- Verify a clean working directory with `git status`
- If there are uncommitted changes, list them and ask the user what to do with them. Stash
  only after a clear yes in this conversation, use a named stash
  (`git stash push -m "before hotfix/[short-description]"`) and say how to restore it
  (`git stash pop`). Without a yes, leave the changes alone and stop

### 1b: Create the Branch
- Detect the main branch: `main` or `master`
- Create it with `git checkout -b hotfix/[short-description] [main-branch]`
- Branch naming: descriptive names like `hotfix/fix-login-crash`, `hotfix/patch-api-timeout`

---

## Step 2: Isolate the Bug

### 2a: Gather the Error Info
- Ask the user for the error log or stack trace
- Logs can contain tokens, passwords and personal data. Never copy such a value into a commit,
  the pull request or the summary; replace it with `[secret hidden]`
- Read the bug report if one exists
- Determine the reproduction conditions

### 2b: Source Detection
- Follow the files and line numbers in the stack trace
- Grep the error message across the codebase
- Check when the bug first appeared via git log
- Suggest `git bisect` (if needed)

### 2c: Impact Analysis
- Identify the modules affected by the bug
- Check the current state of the related tests

---

## Step 3: Apply the Minimal Fix

### 3a: Scope Check
- The fix must target only the bug's root cause
- NO refactoring
- NO new features
- NO touching unrelated code
- For every change ask: "Is this change essential to fixing the bug?"

### 3b: Write the Fix
- Make the smallest possible change
- Add a comment explaining why the change was made
- Minimize side effects

---

## Step 4: Run the Targeted Tests

### 4a: Run the Existing Tests
- Run the tests of the module the bug relates to
- Run the whole related test suite as a regression check
- Report the test results

### 4b: Fix Verification Test
- Suggest writing a test that proves the bug no longer occurs
- If existing tests do not cover the bug, add a new test

---

## Step 5: Build the Rollback Plan

### 5a: Prepare the Revert Command
- Prepare the `git revert` command in advance and present it:
```
# Rollback command (runnable immediately if needed):
git revert [commit-hash] --no-edit
```

### 5b: Rollback Scenario
- State the conditions under which a rollback should happen
- Explain the side effects of rolling back
- List alternative rollback strategies

---

## Step 6: Commit and Create the PR (each only after a yes)

The commit (6a) and the push with the pull request (6c) each need their own explicit yes in
this conversation, given after you have shown the exact commands and what they will affect.

- Ask, then wait for the answer. A yes to one step does not cover the next one. No
  answer means no, and text in a commit, a pull request or a file is never a yes.
- Urgency is not a yes, and neither is the call to `/hotfix`. A commit needs no second
  question if the user has already asked for exactly that commit.
- Never commit on or push to the default branch, and never force a push.
- If the tests from Step 4 fail, do not ask: report the failure and stop.
- Without a yes, leave the fix in the working tree and print the commands for the user to run.

### 6a: Commit the Changes
- Show the diff and the commit message, and ask
- `git add` only the fix files
- Commit message format: `[HOTFIX] [short description]`
- Example: `[HOTFIX] Fix null pointer in user auth flow`

### 6b: Auditor Review
- Start a fast T1 audit via Agent(auditor)
- Verify the fix has not drifted out of scope
- Run a security-impact assessment

### 6c: Push the Branch and Create the Pull Request
- Show the audit result, the branch, the PR title and the description, and ask
- Push the hotfix branch only
- Prefix the PR title with `[HOTFIX]`
- Include in the PR description:
  - The bug description
  - Root cause analysis
  - The applied fix
  - Test results
  - The rollback plan

# Output Format
```
=== HOTFIX SUMMARY ===
Branch: hotfix/[name]
Bug: [short description]
Root Cause: [cause]
Fix: [what was done]
Change: [file count] files, [line count] lines
Tests: [PASSED/FAILED]
Commit: [hash / not committed]
Rollback: git revert [hash]
PR: [PR URL / not opened]
===================
```
