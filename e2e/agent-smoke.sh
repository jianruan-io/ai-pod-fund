#!/usr/bin/env bash
# Real-agent smoke test: a real Claude agent calls the fund MCP tools in paper mode.
#   bash e2e/agent-smoke.sh sherlock   Polymarket: finds a market that ends soon, reads its book, paper buys, reads the scorecard
#   op run --env-file=.env.tpl -- bash e2e/agent-smoke.sh mike
#                                      SaucerSwap: reads the pool, adds and removes a small amount of liquidity on Hedera testnet
# Needs the claude CLI and network access. Mike's run sends real testnet transactions, so it needs the Hedera settings
# (inject them with `op run`; nothing secret is written to a file).
set -euo pipefail

ROLE="${1:-sherlock}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
pnpm build >/dev/null

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
LEDGER="$WORK/paper.jsonl"
S="mcp__ai-pod-fund-paper__"

case "$ROLE" in
  sherlock)
    ENVJSON='"ROLE": "sherlock", "MODE": "paper", "LEDGER_PATH": "'"$LEDGER"'"'
    PROMPT='You are Sherlock, a trader. Using only the ai-pod-fund-paper tools: 1) list 20 Polymarket markets that end within 24 hours (ending_within_hours 24), 2) read the order book for the YES token of one market that has both a best bid and a best ask and a best bid above 0.005, 3) place ONE paper buy of size_usd 10 on that token, 4) call fund_get_scorecard. Then reply with one line: the market question, its end date, the fill price, the shares, and the scorecard net_pnl_usd.'
    ALLOWED="${S}polymarket_list_markets,${S}polymarket_get_orderbook,${S}polymarket_place_order,${S}fund_get_scorecard,${S}fund_get_positions"
    EXPECT='"kind":"prediction_trade"'
    ;;
  mike)
    : "${HEDERA_TESTNET_ACCOUNT_ID:?run this with: op run --env-file=.env.tpl -- bash e2e/agent-smoke.sh mike}"
    ENVJSON='"ROLE": "mike", "MODE": "paper", "LEDGER_PATH": "'"$LEDGER"'", "HEDERA_TESTNET_ACCOUNT_ID": "${HEDERA_TESTNET_ACCOUNT_ID}", "HEDERA_TESTNET_PRIVATE_KEY": "${HEDERA_TESTNET_PRIVATE_KEY}", "HEDERA_TESTNET_TOPIC_ID": "${HEDERA_TESTNET_TOPIC_ID}"'
    PROMPT='You are Mike, a liquidity provider. Using only the ai-pod-fund-paper tools: 1) call saucerswap_get_pool_state, 2) call saucerswap_add_liquidity with budget_usd 2, 3) call fund_get_scorecard, 4) call saucerswap_remove_liquidity with all the lp_tokens you just received. Then reply with one line: the LP tokens received, the first transaction URL, and the scorecard net_pnl_usd.'
    ALLOWED="${S}saucerswap_get_pool_state,${S}saucerswap_add_liquidity,${S}saucerswap_remove_liquidity,${S}fund_get_scorecard,${S}fund_get_positions"
    EXPECT='"kind":"lp_remove"'
    ;;
  *)
    echo "usage: bash e2e/agent-smoke.sh sherlock|mike" >&2
    exit 1
    ;;
esac

cat > "$WORK/mcp.json" <<JSON
{
  "mcpServers": {
    "ai-pod-fund-paper": {
      "command": "node",
      "args": ["$ROOT/dist/server.js"],
      "env": { $ENVJSON }
    }
  }
}
JSON

claude -p "$PROMPT" \
  --mcp-config "$WORK/mcp.json" --strict-mcp-config \
  --allowedTools "$ALLOWED" \
  --output-format text | tee "$WORK/transcript.txt"

echo "--- ledger (types only) ---"
grep -o '"type":"[a-z_]*"' "$LEDGER" || true
if ! grep -q "$EXPECT" "$LEDGER"; then
  echo "FAIL: the agent's session left no $EXPECT event in the ledger" >&2
  exit 1
fi
echo "PASS: the $ROLE agent's tool calls left the expected events in the ledger"
