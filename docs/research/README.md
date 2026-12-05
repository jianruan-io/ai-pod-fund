# Which Up/Down window should Sherlock trade? (research, 2026-12-05)

Data: 6,115 real closed Polymarket Up/Down markets from the 72 hours before this run (4,315 five-minute, 1,440 fifteen-minute, 360 one-hour; BTC, ETH, SOL, XRP, DOGE), Polymarket price history, and Coinbase 1-minute candles. The model is the one in `src/updown-model.ts`, replayed as if Sherlock ran every 5 minutes.

Findings
- The market is mostly efficient on favorites. 15-minute favorites won 1 to 2.6 points more than their price; 5-minute favorites about 0 (negative after fees); 1-hour favorites were overpriced by 2 to 11 points.
- The model is underconfident on 15-minute markets (says 75%, actual about 88%) and calibrated on 5-minute ones.
- Replay of the rule "best model chance minus price, 2 to 10 minutes left, one $1 trade per 5 minutes": 15-minute only +2 to +6 cents per trade (positive in both halves); 5-minute only -8 to -1 cents; 1-hour only -9 to -15 cents.
- Caveats: one 72-hour stretch in which BTC fell 23%; last-trade prices plus an assumed 1 cent of slippage, not real asks; trades across coins are correlated; ignores the 3-position cap; 15-minute result is about 1 to 2.5 standard errors from zero. Not a promise of profit.

Run: `python3 collect2.py` (needs candles.json from a Coinbase pull), then `python3 analyze.py 0.01` (argument is the taker fee rate).

## Which coins? (second study, one week)

Data: 3,360 real closed 15-minute Up/Down markets (7 days, 672 per coin: BTC, ETH, SOL, XRP, DOGE), Polymarket price history, Coinbase 1-minute candles, per-coin fee rates (BTC 5%, the others 1%), 1 cent of slippage. The model's volatility scale was fitted on the first 60% of the week and every result below is scored on the last 40% (about 67 hours it never saw). Scripts: `collect3.py` (pull), `analyze3.py` (per coin), `subsets.py` (coin sets, train vs test), `spreads.py` (live quote sampler).

- The rule matters more than the coin. "Trade on every run" is about break-even (DOGE loses); "only if the model chance is at least the price" made +6 to +11 cents per $1 trade on every coin, about +11 cents pooled (666 trades, about 5 standard errors).
- Buying the market favorite blindly loses (edge -0.9 to -2.8 points; BTC worst because of its 5% fee rate).
- DOGE was negative on the training weeks and the worst when traded blindly in both periods. Four coins (BTC, ETH, SOL, XRP) slightly beat five in both periods (+6.0 / +12.1 cents against +5.2 / +11.3), inside the noise, with 9.3 qualifying trades an hour.
- Forcing a trade when nothing qualifies is NOT reliably positive: on the training weeks it was -3.5 cents (BTC+ETH) to about 0 (four or five coins) and -7.9 cents for BTC alone. So Sherlock skips, with a plain reason, when nothing clears the bar.
- Quotes are tight in his 2 to 10 minute zone (1 to 2 points) and wide at the open (XRP/DOGE/BNB/HYPE about 8 points); ZEC, HYPE and BNB are untradable (84 points, thin depth).
- The coins finish a window in the same direction 78 to 89% of the time, so three open positions are about 1.5 independent bets.
- Caveats: one week; last-trade prices (up to 3 minutes old) plus 1 cent of slippage, not asks; a 10-minute live spread sample; ignores the 3-position cap and order delays.
