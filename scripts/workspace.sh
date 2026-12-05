#!/usr/bin/env bash
# Makes an agent's Buzz workspace outside git: ~/ai-pod-fund-workspaces/<test|live>/<role>-<name>/
# test (default): paper mode, links into this repo.   live: real money, generated copies with LIVE_RULES.md added.
# All agents of one mode share one ledger file (<mode>/ledger.jsonl), so Tywin sees both pods.
# Needs `pnpm build` first (the MCP server runs from dist/). Secrets: test reads .env, live reads .env.live (both in this repo, gitignored).
# Usage: scripts/workspace.sh [live] all     or     scripts/workspace.sh [live] agents/pm-a-sherlock
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
mode=test
if [ "${1:-}" = "live" ]; then mode=live; shift; fi
base="$HOME/ai-pod-fund-workspaces/$mode"

make() {
  src="$root/${1%/}"
  ws="$base/$(basename "$src")"
  mkdir -p "$ws/.claude"
  ln -sfn "$src/.claude/settings.json" "$ws/.claude/settings.json"
  if [ "$mode" = test ]; then
    ln -sfn "$src/AGENTS.md" "$ws/AGENTS.md"
    ln -sfn "$root/agents/AGENTS.md" "$ws/FUND_RULES.md"
    sed -e "s#__REPO__#$root#g" -e "s#__LEDGER__#$base/ledger.jsonl#g" "$src/.mcp.json" > "$ws/.mcp.json"
  else
    rm -f "$ws/AGENTS.md" "$ws/FUND_RULES.md"
    to_live=(-e '/^- Fills are paper/d' -e '/^- Transactions are real on Hedera testnet/d' -e '/^- Mode matters/d'
             -e 's#ai-pod-fund-test#ai-pod-fund-live#g' -e 's#workspaces/test/#workspaces/live/#g' -e 's#ai-pod-fund-paper#ai-pod-fund-live#g'
             -e 's#^\(display_name: [A-Za-z]*\) - #\1 LIVE - #' -e 's#^human_gate:.*#human_gate: real money; the fund checks confidence, size and deadline on every order#'
             -e 's#paper trades on Polymarket#real orders on Polymarket#' -e 's#on Hedera testnet#on Hedera mainnet#' -e 's#workflows/tick.yaml#workflows/tick-live.yaml#'
             -e 's#[$]1,000 of paper capital#$5 of real capital#')
    { sed "${to_live[@]}" "$src/AGENTS.md"; printf '\nRead agents/LIVE_RULES.md (linked here as LIVE_RULES.md) before acting. It wins over anything above that says paper or testnet.\n'; } > "$ws/AGENTS.md"
    sed "${to_live[@]}" "$root/agents/AGENTS.md" > "$ws/FUND_RULES.md"
    cp "$root/agents/LIVE_RULES.md" "$ws/LIVE_RULES.md"
    sed -e "s#__REPO__#$root#g" -e "s#__LEDGER__#$base/ledger.jsonl#g" -e 's#ai-pod-fund-paper#ai-pod-fund-live#g' -e 's#"MODE": "paper"#"MODE": "live"#' "$src/.mcp.json" > "$ws/.mcp.json"
  fi
  echo "Buzz Settings -> Workspace: $ws"
}
if [ "${1:-}" = "all" ]; then
  for d in "$root"/agents/*/; do if [ -f "$d/AGENTS.md" ]; then make "agents/$(basename "$d")"; fi; done
else
  make "$1"
fi
