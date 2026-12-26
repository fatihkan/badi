CHANGELOG.md update command. Generates a changelog from git history grouped by conventional commit types.

# Required Tools
- Bash (badi changelog command invocation)
- git

# Procedure

### Step 1: Find the Latest Tag
```bash
git describe --tags --abbrev=0
```

### Step 2: Decide the Version Number

Ask the user for the new version:
- If there are breaking changes: major (2.0.0)
- If there are new features (feat): minor (1.5.0)
- If only fixes: patch (1.4.3)

### Step 3: Generate the Changelog with the Badi CLI

Preview (does not write):
```bash
badi changelog                              # From the latest tag to HEAD
badi changelog --from v1.0.0                # From a specific tag
badi changelog --from v1.0.0 --to v2.0.0    # Between two
```

Write to CHANGELOG.md:
```bash
badi changelog --write --version 1.5.0
```

### Step 4: Manual Touch-up

After auto-generating:
- Edit for reader clarity where needed
- Surface the breaking changes to the top
- Drop commit hashes (meaningless to users)
- Reorder the categories (Added -> Fixed -> Other)

### Step 5: Stop and Report

This command ends here by default: show the diff of `CHANGELOG.md` and stop. Writing the
changelog is not permission to commit, push, tag, release or publish.

### Step 6: Release (only on request)

Use `/ship` for the release itself. It runs the pre-flight gate (tests, lint, secret scan)
and opens the pull request.

If the user wants a step done here instead, each of these needs its own explicit yes in this
conversation, given after you have shown the exact command and what it will affect:

1. **Commit** the changelog and version files, on a release branch
2. **Push** the release branch
3. **Tag** the release and push that one tag, after the pull request is merged
4. **Create the GitHub release** from the tag
5. **Publish** to the package registry: public, and a version number cannot be reused

Rules:
- Never commit on or push to the default branch directly, and never force a push. Changes
  reach it through a merged pull request.
- Push the named branch or tag only, not all tags at once.
- A yes to one step does not cover the next one. No answer means no.
- If the tests fail or the working tree holds unrelated changes, stop and say so.

# Example
```
/changelog-gen              # preview
/changelog-gen 1.5.0        # write to file as v1.5.0
```
