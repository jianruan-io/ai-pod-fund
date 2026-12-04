# PR Creation

**What:** Open a pull request with a clear description, linked to the Linear issue.

**Why:** A small, well-described PR is faster to review — the reviewer knows what to expect before reading the code.

**How:** Check the diff for reviewability, push the branch, and open the PR with the Linear ID in the body.

---

## Step 1 · Scope guard (judgment, not a hard limit)

Before pushing, look at the diff and think about whether a human can review it in about 10 minutes.

```bash
git diff main...HEAD --stat
```

Large numbers (LOC, file count, several spec Action Items) are a prompt to ask the real question, not a threshold to enforce mechanically: **would splitting this produce two (or more) pieces that are each independently reviewable and independently mergeable — or would it just cut one cohesive deliverable into pieces that can't stand on their own?**

- Split when the diff genuinely spans two independent domains (e.g., auth + invoicing) that could ship and be reviewed separately.
- Don't split a single new library, type, or feature just because it has several files or several spec Action Items — construction, validation, and the operations that make it usable are often one deliverable with no independent value split apart (e.g., a type with no way to construct it, or arithmetic with no type to operate on).
- Excluded from any size read: lockfiles (`pnpm-lock.yaml`), type-generated files (`*.kysely.ts`, `*.kanel.ts`), SQL migration files with no branching logic, and Terraform plan output.

If genuinely unsure which side a diff falls on, ask the human rather than deciding unilaterally.

---

## Step 2 · Push the branch

```bash
git push -u origin [branch-name]
```

---

## Step 3 · Open the PR

```bash
gh pr create --title "Short plain English title" --body "$(cat <<'EOF'
## What
[copied verbatim from spec Overview · What]

## Why
[copied verbatim from spec Overview · Why]

## How
[copied verbatim from spec Overview · How]

## Verification
[one entry per Action Item — the verify command followed by its actual output:
- `pnpm nx build business-fe` — exits 0
- `pnpm nx show projects | grep -w business-fe` — exits 0, printed `business-fe`]
EOF
)"
```

Rules:
- One PR per branch — one or more commits within it
- Title is plain English — no type prefix, no jargon
- What / Why / How are copied verbatim from the spec Overview — no rewriting
- Verification is one bullet per spec Action Item: the verify command + its actual result when run. Never copy What/Why/How content here.
- No Linear issue ID footer — the linear-code bot links automatically from the branch name
- No Claude Code attribution footer

---

---

## Hard Rule · Never merge via CLI

**Never run `gh pr merge` or any equivalent CLI merge command.** The human always merges manually on GitHub.

**Why:** Merging is irreversible and affects main. The human needs to be the one who pulls the trigger — after the automated review is triaged and fixes are committed.

---

## Exit Condition

`gh pr view` returns the PR URL and shows the correct title, body, and linked issue. Human merges manually on GitHub.
