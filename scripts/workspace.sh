#!/usr/bin/env bash
# Makes an agent's Buzz workspace outside git: ~/ai-pod-fund-workspaces/test/<role>-<name>/ (test = paper mode; live gets its own folder later)
# AGENTS.md, .claude/settings.json and FUND_RULES.md are links into this repo; .mcp.json is generated with this
# checkout's path so the agent can start the fund server. The agent's own files stay out of git.
# All agents of one mode share one ledger file (test/ledger.jsonl), so Tywin sees both pods.
# Needs `pnpm build` first (the MCP server runs from dist/). Secrets are read by the server from this repo's .env.
# Usage: scripts/workspace.sh agents/pm-a-sherlock   (or: scripts/workspace.sh all)
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
make() {
  src="$root/${1%/}"
  ws="$HOME/ai-pod-fund-workspaces/test/$(basename "$src")"
  mkdir -p "$ws/.claude"
  ln -sfn "$src/AGENTS.md" "$ws/AGENTS.md"
  ln -sfn "$root/agents/AGENTS.md" "$ws/FUND_RULES.md"
  ln -sfn "$src/.claude/settings.json" "$ws/.claude/settings.json"
  sed -e "s#__REPO__#$root#g" -e "s#__LEDGER__#$HOME/ai-pod-fund-workspaces/test/ledger.jsonl#g" "$src/.mcp.json" > "$ws/.mcp.json"
  echo "Buzz Settings -> Workspace: $ws"
}
if [ "${1:-}" = "all" ]; then
  for d in "$root"/agents/*/; do if [ -f "$d/AGENTS.md" ]; then make "agents/$(basename "$d")"; fi; done
else
  make "$1"
fi
