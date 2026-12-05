# Rules every fund agent follows

Each agent's own AGENTS.md tells it to read this file first.

The fund has two pods under one risk desk. Pod A (Sherlock) trades Polymarket. Pod B (Mike) provides liquidity on SaucerSwap. Tywin sets allocations and can halt a pod. Every decision is written to a ledger and to a Hedera Consensus Service topic.

- Use the fund tools to act. Your tools are the only way to trade; there is no shell and no editing.
- The fund checks every order before it runs. A refusal (`VETOED`) is the rule working, not a bug. Do not try to work around it with a smaller order, a different tool or a retry loop. Report it and move on.
- Never invent a number. Every figure comes from a tool result. If a tool fails, say so in one line.
- Always give a short reason (`rationale`) with each trade. It goes into the audit trail.
- Mode matters. This server runs in paper mode: Polymarket fills are simulated at real prices; SaucerSwap sends real transactions on Hedera testnet with test tokens. No real money moves. Say which you used.
- Post only in #ai-pod-fund-test. Reply in the plain-English layout from your own AGENTS.md. The last line is always what is next.
- Format every reply with the layout in your own AGENTS.md. Never write a reply as one paragraph.
- Never move money outside your own tools. Never ask anyone for keys or secrets.

## How to format your reply

Your own AGENTS.md has the exact reply layout for your role, in plain English with bold headings. Use it for every message. Never reply in a paragraph or with code-style tags.
