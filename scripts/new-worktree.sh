#!/usr/bin/env bash
# Create a worktree for one issue, beside the repo, and link the local-only files into it.
# Usage: bash scripts/new-worktree.sh <branch-name>      e.g. jr-150-build-the-fund-mcp
#
# The branch stays lowercase so Linear auto-links it. The directory uppercases the issue
# prefix (JR-150-...) so a worktree stands out from an ordinary folder.
# Uppercasing uses tr, not bash's ${var^^}, because macOS ships bash 3.2 without it.
set -euo pipefail

BRANCH="${1:?Usage: bash scripts/new-worktree.sh <branch-name>}"
MAIN_ROOT="$(git rev-parse --show-toplevel)"

WORKTREE_DIR="$BRANCH"
if [[ "$BRANCH" =~ ^([a-z]+)-([0-9]+)(.*)$ ]]; then
  PREFIX="$(printf '%s' "${BASH_REMATCH[1]}" | tr '[:lower:]' '[:upper:]')"
  WORKTREE_DIR="${PREFIX}-${BASH_REMATCH[2]}${BASH_REMATCH[3]}"
fi
WORKTREE_PATH="$(dirname "$MAIN_ROOT")/$(basename "$MAIN_ROOT")-worktrees/$WORKTREE_DIR"

git worktree add "$WORKTREE_PATH" -b "$BRANCH"

echo ""
echo "Linking gitignored .env files (keys stay in one place)..."
cd "$MAIN_ROOT"
while IFS= read -r rel; do
  mkdir -p "$(dirname "$WORKTREE_PATH/$rel")"
  ln -sf "$MAIN_ROOT/$rel" "$WORKTREE_PATH/$rel"
  echo "  linked: $rel"
done < <(git ls-files --others --ignored --exclude-standard | grep -E '(^|/)\.env(\..+)?$' || true)

echo ""
echo "Linking Claude permission settings..."
if [ -f "$MAIN_ROOT/.claude/settings.local.json" ]; then
  mkdir -p "$WORKTREE_PATH/.claude"
  ln -sf "$MAIN_ROOT/.claude/settings.local.json" "$WORKTREE_PATH/.claude/settings.local.json"
  echo "  linked: .claude/settings.local.json"
else
  echo "  skipped: no .claude/settings.local.json"
fi

echo ""
echo "Worktree ready at: $WORKTREE_PATH"
