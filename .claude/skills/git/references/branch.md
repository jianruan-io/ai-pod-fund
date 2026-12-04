# Branch Naming

**What:** Create a branch named after the Linear issue, and a worktree directory with a matching uppercase name.

**Why:** The naming format links the branch to Linear automatically. The uppercase worktree directory name makes it easy to distinguish worktrees from regular directories at a glance and keeps them consistent with each other.

**How:** Take the Linear ID, add a short 3–5 word description in kebab-case for the branch; use the same slug but with the Linear ID in uppercase for the worktree directory.

---

## Step 1 · Choose the branch name

Branch format: `[linear-id]-[kebab-case-description]` — all lowercase

- `linear-id` is the issue identifier in lowercase, e.g. `prod-15` or `gtm-41` — the prefix is the issue's team key (`PROD` for Product, `GTM` for GTM)
- Keep description 3–5 words max
- Linear auto-links the branch to the issue — no manual config needed

Examples: `prod-15-migrate-business-frontend-to-vite`, `prod-14-business-bff-shell`

---

## Step 2 · Create the worktree

Always use the script — never bare `git worktree add`. The script derives the
directory, creates the branch, and symlinks every gitignored `.env.local`, the Nx
cache, and the local Claude settings into the new worktree.

```bash
pnpm worktree [branch-name]
```

Example:
```bash
pnpm worktree prod-15-migrate-business-frontend-to-vite
```

- Branch stays lowercase, e.g. `prod-15-migrate-business-frontend-to-vite`, so
  Linear auto-links it
- Directory uppercases the issue prefix, e.g.
  `PROD-15-migrate-business-frontend-to-vite`, so a worktree is distinguishable
  from an ordinary directory at a glance
- Worktrees are created beside the repo, in a sibling `orbbit-worktrees/`
  directory — the script resolves this from the repo's own location, so it
  follows the repo if the repo moves. With the repo at
  `<parent>/orbbit`, worktrees land in `<parent>/orbbit-worktrees/`.
- There is exactly one clone of this repo per machine. A second clone elsewhere
  on disk is not a worktree and does not belong there — it drifts silently and
  makes it ambiguous which copy a worktree points back to.

---

## Step 3 · Verify

```bash
git worktree list
```

→ shows `KEY-N-slug` directory pointing to the correct branch

---

## Exit Condition

Branch exists locally: `git branch --list [linear-id]-*` returns the branch name.
