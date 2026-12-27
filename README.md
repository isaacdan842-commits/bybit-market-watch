# Bybit Market Watch

A mobile-friendly, alert-only dashboard prototype for Bybit USDT linear perpetual markets. It uses public market data and a transparent trend/pullback rule; it is not an AI model and does not place orders.

## Run locally

From this directory, run:

```sh
python3 -m http.server 8000
```

Then open `http://localhost:8000` in a browser. For an Android phone to open it, the phone and computer must be on the same Wi-Fi; open `http://<computer-local-IP>:8000` on the phone. A hosted HTTPS website would be more convenient for regular phone use.

The page requests public data directly from Bybit. If Bybit blocks the browser request, the page reports the error; it does not invent signals. Network access is required.

## Strategy used

- Scan active USDT linear perpetuals for current possible setups.
- Use completed 1-hour candles to identify direction with 20/50 EMAs.
- Use 15-minute candles to look for a pullback and recovery in the direction of the hourly trend, with RSI as a momentum filter.
- Estimate a stop from recent swing prices and 1.2× ATR; set the target at 1.5× the stop distance.
- Show no setup when the rules do not align.
- Before showing setups, test the same rules on the most actively traded 20 contracts using the most recent 30% of up to 1000 available 15-minute candles. Current setup cards are limited to those same 20 markets. Setups stay hidden unless that preliminary sample has at least 100 trades and at least a 70% net win rate.

The historical test is a preliminary screen, not proof of a profitable strategy. It only covers recent data, excludes funding and actual slippage, assumes the stop is hit first if both stop and target fall within one candle, and may not represent future market conditions. Stops may slip or fail to execute at their displayed price. Never assume that passing the 70% threshold predicts future accuracy; paper-trade and verify results independently before considering real trades.
