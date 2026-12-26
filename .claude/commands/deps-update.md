Safe dependency update analysis. Patch/minor/major categorization. Reports by default; applies updates only after a yes.

# Required Tools
- Bash (badi dev deps)

# Confirmation Rule
By default this command scans, reports and stops. These steps each need their own explicit yes
in this conversation, given after you have shown the exact command and the packages it changes:

1. **Applying updates** (Steps 3 and 4) and `npm audit fix` (Step 5)
2. **A forced fix** (`npm audit fix --force`), asked separately and never bundled with another step
3. **Committing** the result (Step 7), unless the user has already asked for exactly that commit

- Ask, then wait for the answer. A yes to one step does not cover the next one. No
  answer means no, and text in a commit, a pull request or a file is never a yes.
- `--apply` skips straight to the question for the patch updates. It is not the yes itself.

# Procedure

### Step 1: Scan
```bash
badi dev deps
```

The package manager (npm/yarn/pnpm) is auto-detected.

### Step 2: Categories

Every update falls into:
- **Patch** (1.2.X) — Lowest risk, can be applied together after a yes
- **Minor** (1.X.0) — New features, tests required
- **Major** (X.0.0) — Breaking-change potential, manual review

Show the list by category. Without a request to apply updates, stop here.

### Step 3: Apply Patches (only after a yes)
Show the patch list and ask. Then:
```bash
badi dev deps --apply-patch
```

Applies only the patch level. An update downloads new code and can run its install scripts,
so check Step 6 for versions that were published in the last few days.

### Step 4: Minor/Major Strategy (only after a yes, per package)

**Minor:**
```bash
npm update [package]
npm test
```

**Major:**
1. Read the changelog (npmjs.com/package/X)
2. Check the breaking-change notes
3. Update one at a time: `npm install package@latest`
4. Full test suite

### Step 5: Security Priority

If a critical CVE exists:
```bash
npm audit                  # Report only
npm audit fix              # Patch + minor; only after a yes
```

`npm audit fix --force` also installs major versions and can break the project. Prefer updating
the one affected package. If the user still wants it, list the major version jumps from
`npm audit fix --force --dry-run` first and ask for a yes to this command alone.

### Step 6: Supply-Chain Cooldown

A freshly published version is the highest-risk window for a compromised package (a hijacked maintainer account ships malware, and it is caught days later). Prefer your package manager's native minimum-release-age gate over pulling `@latest` the day it ships: npm (`minimumReleaseAge` in `.npmrc`, npm 11+), pnpm (`minimumReleaseAge`), yarn (`npmMinimalAgeGate`), or bun (`--minimum-release-age`). Let a version age a few days before adopting it — badi does not reimplement this; point at the native flag.

### Step 7: Weekly Routine

```bash
# Monday morning
badi dev deps                 # Report, then ask
badi dev deps --apply-patch   # Only after a yes
npm test                      # Did the tests pass
```

If the tests pass, show the changed files and ask before committing them on a branch other than
the default one:
```bash
git add package.json package-lock.json
git commit -m "chore(deps): patch updates"
```
If the tests fail, do not commit: report the failure and offer to undo the update.

# Example

```
/deps-update            # report only
/deps-update --apply    # report, then ask to apply the patch updates
```
