# AI Pod Fund

A small fund run by three AI agents in [Buzz](https://github.com/block/buzz). Each agent can only call the tools of its own role. Every action is checked against loss limits and written to a ledger that can be read on Hedera (HashScan).

This file tracks the MCP tools: what each one does, who may call it, which chain it touches, and whether it is built and tested. Update the status column as work lands.

Status values: `planned` (in the spec, no code), `built` (code written, unit and integration tests pass, real service not yet exercised), `tested` (also run end to end against the real service).

## Agents and roles

| Agent | Role value | Pod | Venue |
|---|---|---|---|
| Tywin (CIO) | `tywin` | all pods | none, sets limits and allocation |
| Sherlock | `sherlock` | `pod_a` | Polymarket: consistency arbitrage between related markets |
| Mike | `mike` | `pod_b` | SaucerSwap V1 USDC/HBAR pool on Hedera: provides liquidity and earns swap fees, priced with the Hedera oracle fee tool |

The server reads its role from the `ROLE` environment variable. The pod of a trade comes from the role, never from a tool input.

## Agents in Buzz

The three agents are defined in [`agents/`](agents/README.md), in the same layout as Orbbit's Buzz agents (`AGENTS.md`, `.mcp.json`, `.claude/settings.json`). Set up with `pnpm agents:workspaces`.

## MCP tools

| Tool | Group | Chain | tywin | sherlock | mike | Status | How it is verified |
|---|---|---|---|---|---|---|---|
| `polymarket_list_markets` | Polymarket | none (public read) | yes | yes | no | tested | recorded and live responses; `ending_within_hours` lists markets that settle soon, soonest first |
| `polymarket_get_orderbook` | Polymarket | none (public read) | no | yes | no | tested | recorded real responses; book sorted best-first |
| `crypto_price_context` | Coinbase public prices | none (public read) | no | yes | no | tested | live coin price, window-start price and recent volatility for one Up/Down market; returns the model chance of Up or Down and the `confidence` to pass |
| `polymarket_place_order` | Polymarket | Polygon | no | yes | no | tested | simulated fill at the real best price in paper mode |
| `saucerswap_get_pool_state` | SaucerSwap | none (public read) | no | no | yes | tested | recorded and live testnet pool; LP price from reserves |
| `saucerswap_add_liquidity` | SaucerSwap | Hedera testnet (real transaction) | no | no | yes | built | fakes in tests; real transactions in `pnpm check:live` |
| `saucerswap_remove_liquidity` | SaucerSwap | Hedera testnet (real transaction) | no | no | yes | built | fakes in tests; real transactions in `pnpm check:live` |
| `pyth_pay_price_update` | Pyth | Hedera testnet (real transaction) | no | no | yes | built | fakes in tests; needs a Pyth API key |
| `fund_get_positions` | Fund books | none | any pod | own pod | own pod | tested | unit tests on a fixture ledger |
| `fund_get_scorecard` | Fund books | none | pod or fund | own pod | own pod | tested | exact numbers on a fixture ledger |
| `fund_get_results` | Fund books | none | pod | own pod | own pod | tested | settled wins and losses, net profit, win rate by price paid, stated confidence vs real result, and computed plain-English lessons: the agents' feedback loop |
| `fund_record_reflection` | Fund books | none | ref + text | own pod | own pod | tested | one reflection per finished trade (expected, happened, why, next time), posted on the record and read back by the agent |
| `fund_set_allocation` | Fund books | none | yes | no | no | tested | unit tests |
| `fund_set_halt` | Fund books | none | yes | no | no | tested | unit tests |
| `fund_book_overhead` | Fund books | none | yes | no | no | tested | unit tests |

`polymarket_place_order` passes the risk check first and is simulated against live prices. The SaucerSwap add and remove tools pass the same risk check, then send real transactions on Hedera testnet (the pool there is test data, so its prices are not real). `pyth_pay_price_update` also sends a real testnet transaction.

Pod B's scorecard values its pool position as LP tokens times the pool's price per LP token, so swap fees earned show up as growth in that value. Gas is booked as a cost.

## Paper and live

The same code runs as two independent servers, started with `MODE=paper` or `MODE=live`. Each has its own ledger (`data/paper.jsonl`, `data/live.jsonl`), so books and scorecards never mix, and no tool takes a mode input. An agent's `.mcp.json` names the server (`ai-pod-fund-paper` or `ai-pod-fund-live`), so the mode is visible in every tool name. `paper` simulates fills against the live order book. `live` is not built yet and refuses to start.

## Seeing the tool calls

Every call, allowed or not, writes one line to the ledger:

- Local file: `data/ledger.jsonl` (path set by `LEDGER_PATH`).
- Hedera testnet topic: each event is also sent when `HEDERA_TESTNET_ACCOUNT_ID`, `HEDERA_TESTNET_PRIVATE_KEY` and `HEDERA_TESTNET_TOPIC_ID` are all set. Open the topic on HashScan to read them.

Event types: `deny`, `veto`, `fill`, `cost`, `allocation`, `halt`, `state_change`.

## Facts checked against official sources

| Item | Value | Source |
|---|---|---|
| Pyth contract on Hedera (mainnet and testnet) | `0xA2aa501b19aff244D90cc15a4Cf739D2725B5729` | Pyth contract registry (`EvmPriceFeedContracts.json`) |
| Pyth HBAR/USD feed ID | `3728e591097635310e6341af53db8b7ee42da9b3a8d918f9463ce9cca886dfbd` | Pyth Hermes feed list |
| Hedera JSON-RPC | mainnet `https://mainnet.hashio.io/api` (chain 295), testnet `https://testnet.hashio.io/api` (chain 296) | Pyth chain registry |
| Pyth price update data | needs a Hermes API key (401 without one) | tested |
| Polymarket market list | `GET https://gamma-api.polymarket.com/markets` | tested |
| Polymarket order book | `GET https://clob.polymarket.com/book?token_id=...` (levels are not sorted) | tested |

## The Hedera topic is the source of truth

Every decision the fund makes is posted to a Hedera Consensus Service topic and confirmed **before** it runs or is saved locally. If the topic cannot be reached, the fund does not trade. The local ledger file is only a cache: delete it and the server rebuilds it from the topic at start.

- **Chained events:** each event carries a per-agent counter and the hash of that agent's previous message, so a missing or edited message shows up as a gap or a bad link.
- **Marks:** the fund posts a `mark` (prices and equities it used) whenever they change, so the books can be valued from the topic alone.
- **Proof for real trades:** SaucerSwap events carry their transaction IDs, so each one links to HashScan.

### The live P&L page

`web/` is a static page that reads the topic straight from the public mirror node, verifies the chains and rebuilds NAV, P&L, costs, positions and every entry with the same replay code the server uses. No backend.

```
pnpm web:dev                          # local, live reload
pnpm web:build                        # static files in web/dist (deployed to Vercel; see vercel.json)
open ?topic=0.0.123&network=testnet   # pick the topic in the page address
pnpm check:onchain <topicId>          # PASS only if the page's numbers equal an independent replay of the topic
pnpm demo:onchain                     # creates a fresh test topic, runs a short session into it, prints the page link
```

## Secrets: 1Password fills `.env` once

`.env.example` is committed and holds `op://` references for the secrets. One command fills the gitignored `.env` with the real values; after that every script and test just reads `.env` and never calls 1Password.

| 1Password item (vault `ETHGlobal`) | Field | Used for |
|---|---|---|
| `Hedera Test` | `ACCOUNT_ID` | Hedera testnet account |
| `Hedera Test` | `HEX_ENCODED_PRIVATE_KEY` | ECDSA key that signs transactions |
| `Hedera Test` | `TOPIC_ID` | HCS topic; created once by `pnpm setup:hedera` |

```
op signin
pnpm env:fill         # once: writes .env from .env.example using 1Password
pnpm setup:hedera     # once, only if the topic does not exist yet
pnpm check:live       # every tool against real services (real Hedera testnet liquidity add and remove), then reads the topic back
```

## Needs from the operator before anything real runs

- A Hedera testnet account (from portal.hedera.com, ECDSA key) with some test HBAR, and an HCS topic.
- A Pyth Hermes API key (`PYTH_API_KEY`).
- For real Polymarket orders: a funded Polygon wallet and Polymarket API credentials. Polymarket has no test network, so real orders are never exercised by the automated tests.

## Run and test

```
pnpm install
cp .env.example .env            # then fill in the settings you have
ROLE=sherlock MODE=paper pnpm start     # one MCP server over stdio

pnpm test:unit          # each module on its own
pnpm test:integration   # whole server, real temporary ledger file
pnpm test:e2e           # real server process, real public Polymarket data
ROLE=sherlock pnpm inspect   # MCP Inspector in the browser: click each tool and see the result
bash e2e/agent-smoke.sh # a real Claude agent calls the tools
pnpm check:live         # every tool against real services; needs the keys below
```

Agent config (one server per mode, same code):

```json
{ "mcpServers": { "ai-pod-fund-paper": { "command": "node", "args": ["dist/server.js"],
  "env": { "ROLE": "sherlock", "MODE": "paper" } } } }
```
