# Commits

**What:** Commit changes in small, focused groups with a clear message.

**Why:** Small commits are easier to review. Linear auto-links via the branch name; the PR carries the issue reference. Implementation and tests are committed separately so a reviewer can see the logic change on its own, then check that the test commit actually covers it — mixed together, it's hard to tell which lines are behavior and which are verification.

**How:** Check what changed, stage one logical chunk at a time, write a What/Why/How message with the Linear ID, and repeat until everything is committed.

---

## Step 1 · Inspect changes

```bash
git status --porcelain
git diff
git diff --staged
git log --oneline -10
```

---

## Step 2 · Stage one logical group

```bash
git add path/to/file1 path/to/file2
```

- One logical change per commit — **implementation and its tests are always separate commits**, never staged together. Commit the logic first, then the tests that verify it, in that order.
- Keep each commit to one logical, self-contained change — even across many files, as long as they're all part of the same vertical slice (upstream and downstream fixed together). Auto-generated files (generated types, migrations, lock files) don't count against this — they're boilerplate, not logic to review.
- **Reviewability comes from structural consistency, not size.** A commit is easy to verify when its diff follows one clear, repeatable pattern a human can check once and confirm holds everywhere — not when it's short. A commit is hard to verify when it mixes unrelated concerns, regardless of size. If a reviewer must read another commit to verify this one, split it.
- Never commit secrets (.env, credentials, private keys)

---

## Step 3 · Write the commit

Format:

```
<type>: <description>

Co-Authored-By: Claude Sonnet 4.6
```

```bash
git commit -m "$(cat <<'EOF'
feat: description

Co-Authored-By: Claude Sonnet 4.6
EOF
)"
```

Commit type reference:

| Type | Purpose |
|---|---|
| `feat` | New feature |
| `fix` | Bug fix |
| `docs` | Documentation only |
| `refactor` | Code refactor (no feature/fix) |
| `test` | Add/update tests |
| `chore` | Maintenance/misc |
| `infra` | Infrastructure/config wiring |

Rules:
- Present tense, imperative mood: "add" not "added"
- Description under 72 characters
- No body required

---

## Step 4 · Repeat for remaining logical groups

Return to Step 1 until all changes are committed.

---

## Step 5 · Push

- If no PR is open yet: push is part of the PR creation step — do not push here, and do not push without the user's explicit say-so.
- If a PR is already open: push immediately and report the result. The PR already triggers CI and a cloud code review on every push, so there's no remaining decision to gate on — asking each time is pure friction. If the user wants a different cadence, they'll say so.

---

## Exit Condition

`git status` is clean and `git log --oneline -1` shows the new commit with the correct format.
