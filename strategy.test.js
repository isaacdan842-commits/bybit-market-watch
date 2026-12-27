const assert = require("node:assert/strict");
const test = require("node:test");
const { ema, evaluateTrade, backtest } = require("./strategy.js");

test("EMA seeds from the first period and applies the smoothing factor", () => {
  assert.equal(ema([1, 2, 3, 4, 5], 3), 4);
});

test("backtest counts a target exit as a win after estimated fees", () => {
  const signal = {
    symbol: "TESTUSDT",
    side: "LONG",
    entry: 100,
    stop: 98,
    target: 103,
    candleTime: 1,
  };
  const candles = [
    { time: 1, close: 100, high: 101, low: 99 },
    { time: 2, close: 102, high: 104, low: 100 },
  ];
  const result = evaluateTrade(signal, candles, 0, 0.055);
  assert.equal(result.won, true);
  assert.equal(result.exitReason, "target");
  assert.ok(result.netPercent > 0);
});

test("backtest assumes the stop is hit first when both levels fall in one candle", () => {
  const signal = {
    symbol: "TESTUSDT",
    side: "SHORT",
    entry: 100,
    stop: 102,
    target: 97,
    candleTime: 1,
  };
  const candles = [
    { time: 1, close: 100, high: 101, low: 99 },
    { time: 2, close: 99, high: 103, low: 96 },
  ];
  const result = evaluateTrade(signal, candles, 0, 0.055);
  assert.equal(result.won, false);
  assert.match(result.exitReason, /^stop/);
});

test("backtest reports no measured win rate when no setups occurred", () => {
  const candles = Array.from({ length: 1000 }, (_, index) => ({
    time: index * 900_000,
    open: 100,
    high: 100.1,
    low: 99.9,
    close: 100,
  }));
  const result = backtest(candles);
  assert.equal(result.trades.length, 0);
  assert.equal(result.winRate, null);
});
