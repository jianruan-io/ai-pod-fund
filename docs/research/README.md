# Which Up/Down window should Sherlock trade? (research, 2026-12-05)

Data: 6,115 real closed Polymarket Up/Down markets from the 72 hours before this run (4,315 five-minute, 1,440 fifteen-minute, 360 one-hour; BTC, ETH, SOL, XRP, DOGE), Polymarket price history, and Coinbase 1-minute candles. The model is the one in `src/updown-model.ts`, replayed as if Sherlock ran every 5 minutes.

Findings
- The market is mostly efficient on favorites. 15-minute favorites won 1 to 2.6 points more than their price; 5-minute favorites about 0 (negative after fees); 1-hour favorites were overpriced by 2 to 11 points.
- The model is underconfident on 15-minute markets (says 75%, actual about 88%) and calibrated on 5-minute ones.
- Replay of the rule "best model chance minus price, 2 to 10 minutes left, one $1 trade per 5 minutes": 15-minute only +2 to +6 cents per trade (positive in both halves); 5-minute only -8 to -1 cents; 1-hour only -9 to -15 cents.
- Caveats: one 72-hour stretch in which BTC fell 23%; last-trade prices plus an assumed 1 cent of slippage, not real asks; trades across coins are correlated; ignores the 3-position cap; 15-minute result is about 1 to 2.5 standard errors from zero. Not a promise of profit.

Run: `python3 collect2.py` (needs candles.json from a Coinbase pull), then `python3 analyze.py 0.01` (argument is the taker fee rate).
