# Fund agents in Buzz

Three agents run the fund inside [Buzz](https://buzz.orbbit.co): Tywin (CIO, risk desk), Sherlock (pod A, Polymarket) and Mike (pod B, SaucerSwap). The layout follows Orbbit's `buzz-agents` repo (private: `orbbit-tech/buzz-agents`): one folder per agent with an `AGENTS.md` (Buzz settings in the header, then role, focus, out of scope, good to know, never), a `.mcp.json` and a `.claude/settings.json`.

```
agents/
├── AGENTS.md                 rules every fund agent follows
├── workflows/*-fund-cycle-every-30min.yaml   Buzz workflows (test and live): wakes Sherlock, Mike, then Tywin every 30 minutes
├── cio-tywin/
├── pm-a-sherlock/
└── pm-b-mike/
    ├── AGENTS.md             the agent's instructions
    ├── .mcp.json             starts the fund MCP server with this agent's ROLE (no secrets)
    └── .claude/settings.json denies shell, file edits and unrelated tools
```

## Why each agent has its own `.mcp.json`

All three start the same server (`dist/server.js`), but each sets its own `ROLE`. The role decides which tools the agent gets and which pod it can see, and the agent cannot change it. The three servers share one ledger file and one Hedera topic.

## Set up (test mode, paper and Hedera testnet)

1. `pnpm env:fill` once to fill `.env` from 1Password (the server reads secrets from the repo's `.env`).
2. `pnpm agents:workspaces` builds the server and creates `~/ai-pod-fund-workspaces/test/<agent>/` for each agent, with links to its `AGENTS.md` and settings and a generated `.mcp.json`. Rerun it if the repo moves.
3. In Buzz, set each agent's Settings, Workspace to its folder under `~/ai-pod-fund-workspaces/test/`, add it to the `ai-pod-fund-test` channel, set respond to owner only, and leave Instructions empty.
4. Optional: create the tick workflow from `agents/workflows/test-fund-cycle-every-30min.yaml` (Workflows, Create workflow, YAML tab).

## Set up live (real money)

Same three agents, re-pointed to live folders. While they point at live, they are not running test. The live folders add [`LIVE_RULES.md`](LIVE_RULES.md): confidence of at least 0.8 on every trade, the deadline, the dollar caps.

1. You run `pnpm live:env` (fills `.env.live` from 1Password) and `pnpm setup:hedera:live` (creates the mainnet topic once). Put the topic id in `LIVE_TOPIC` in `web/src/App.tsx` so the page's Live toggle shows it.
2. `pnpm agents:workspaces:live` builds the server and makes `~/ai-pod-fund-workspaces/live/<agent>/`.
3. In Buzz, for each existing agent: Settings, Workspace, point it to its folder under `~/ai-pod-fund-workspaces/live/`. Create the channel `ai-pod-fund-live`, add the three agents, owner only. To go back to test, point them back at `.../test/`.
4. Create three workflows from `agents/workflows/live-sherlock-trade-check-every-5min.yaml`, `live-mike-pool-check-hourly.yaml` and `live-tywin-fund-report-every-30min.yaml` (each starts disabled). An optional fourth, `live-sherlock-forced-trade-hourly.yaml`, places a $1 trade each hour if he is idle; it needs `LIVE_OPERATOR_DEMO=1`. Run each once by hand, check the page, then enable them.
5. Kill switch: ask Tywin to halt the fund, or disable the workflow.
