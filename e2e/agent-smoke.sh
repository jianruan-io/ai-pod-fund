#!/usr/bin/env bash
# Real-agent smoke test: a real Claude agent calls the fund MCP tools as sherlock in paper mode.
# Usage: bash e2e/agent-smoke.sh        (needs the claude CLI and network access)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
pnpm build >/dev/null

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
LEDGER="$WORK/paper.jsonl"

cat > "$WORK/mcp.json" <<JSON
{
  "mcpServers": {
    "ai-pod-fund-paper": {
      "command": "node",
      "args": ["$ROOT/dist/server.js"],
      "env": { "ROLE": "sherlock", "MODE": "paper", "LEDGER_PATH": "$LEDGER" }
    }
  }
}
JSON

PROMPT='You are Sherlock, a trader. Using only the ai-pod-fund-paper tools: 1) list 20 Polymarket markets, 2) read the order book for the YES token of one market that has both a best bid and a best ask and a best bid above 0.005, 3) place ONE paper buy of size_usd 10 on that token, 4) call fund_get_scorecard. Then reply with one line: the market question, the fill price, the shares, and the scorecard net_pnl_usd.'

claude -p "$PROMPT" \
  --mcp-config "$WORK/mcp.json" --strict-mcp-config \
  --allowedTools "mcp__ai-pod-fund-paper__polymarket_list_markets,mcp__ai-pod-fund-paper__polymarket_get_orderbook,mcp__ai-pod-fund-paper__polymarket_place_order,mcp__ai-pod-fund-paper__fund_get_scorecard,mcp__ai-pod-fund-paper__fund_get_positions" \
  --output-format text | tee "$WORK/transcript.txt"

echo "--- ledger ---"
cat "$LEDGER"
FILLS=$(grep -c '"type":"fill"' "$LEDGER" || true)
if [ "$FILLS" -lt 1 ]; then
  echo "FAIL: the agent's session left no fill in the ledger" >&2
  exit 1
fi
echo "PASS: the agent's tool calls left $FILLS fill event(s) in the ledger"
