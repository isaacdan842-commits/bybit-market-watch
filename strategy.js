(function attachStrategy(root) {
  "use strict";

  function ema(values, period) {
    if (values.length < period) return null;
    const multiplier = 2 / (period + 1);
    let average = values.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
    for (const value of values.slice(period)) {
      average = (value - average) * multiplier + average;
    }
    return average;
  }

  function rsi(candles, period = 14) {
    if (candles.length <= period) return null;
    let gains = 0;
    let losses = 0;
    const start = candles.length - period;
    for (let index = start; index < candles.length; index += 1) {
      const change = candles[index].close - candles[index - 1].close;
      gains += Math.max(change, 0);
      losses += Math.max(-change, 0);
    }
    if (losses === 0) return 100;
    const relativeStrength = gains / losses;
    return 100 - 100 / (1 + relativeStrength);
  }

  function averageTrueRange(candles, period = 14) {
    if (candles.length <= period) return null;
    const ranges = [];
    for (let index = candles.length - period; index < candles.length; index += 1) {
      const candle = candles[index];
      const previousClose = candles[index - 1].close;
      ranges.push(Math.max(
        candle.high - candle.low,
        Math.abs(candle.high - previousClose),
        Math.abs(candle.low - previousClose),
      ));
    }
    return ranges.reduce((sum, value) => sum + value, 0) / ranges.length;
  }

  function aggregateHourly(candles, asOf) {
    const grouped = new Map();
    for (const candle of candles) {
      const hour = Math.floor(candle.time / 3_600_000) * 3_600_000;
      const group = grouped.get(hour);
      if (group) {
        group.high = Math.max(group.high, candle.high);
        group.low = Math.min(group.low, candle.low);
        group.close = candle.close;
      } else {
        grouped.set(hour, { time: hour, high: candle.high, low: candle.low, close: candle.close });
      }
    }
    return [...grouped.values()].filter((candle) => candle.time + 3_600_000 <= asOf);
  }

  function makeSignalAt(symbol, candles, index) {
    const history = candles.slice(0, index + 1);
    if (history.length < 220) return null;
    const hourly = aggregateHourly(history, history.at(-1).time + 900_000);
    if (hourly.length < 50) return null;

    const hourlyCloses = hourly.map((candle) => candle.close);
    const closes = history.map((candle) => candle.close);
    const trendFast = ema(hourlyCloses, 20);
    const trendSlow = ema(hourlyCloses, 50);
    const shortEma = ema(closes, 20);
    const current = history.at(-1);
    const recent = history.slice(-5);
    const momentum = rsi(history);
    const atr = averageTrueRange(history);
    if ([trendFast, trendSlow, shortEma, momentum, atr].some((value) => value === null)) return null;

    const earlier = recent.slice(0, -1);
    const hadLongPullback = earlier.slice(-3).some((candle) => candle.close <= shortEma);
    const hadShortPullback = earlier.slice(-3).some((candle) => candle.close >= shortEma);
    let side;
    let stop;
    let target;
    let reason;

    if (trendFast > trendSlow && hourly.at(-1).close > trendFast
        && hadLongPullback && current.close > shortEma && momentum >= 50 && momentum <= 70) {
      side = "LONG";
      stop = Math.min(...recent.slice(-4).map((candle) => candle.low), current.close - 1.2 * atr);
      target = current.close + 1.5 * (current.close - stop);
      reason = "Hourly trend is up; 15-minute price recovered after a pullback.";
    } else if (trendFast < trendSlow && hourly.at(-1).close < trendFast
        && hadShortPullback && current.close < shortEma && momentum >= 30 && momentum <= 50) {
      side = "SHORT";
      stop = Math.max(...recent.slice(-4).map((candle) => candle.high), current.close + 1.2 * atr);
      target = current.close - 1.5 * (stop - current.close);
      reason = "Hourly trend is down; 15-minute price turned lower after a pullback.";
    } else {
      return null;
    }

    return { symbol, side, entry: current.close, stop, target, candleTime: current.time, reason };
  }

  function evaluateTrade(signal, candles, startIndex, feePercent, maxBars = 20) {
    const direction = signal.side === "LONG" ? 1 : -1;
    const endIndex = Math.min(candles.length - 1, startIndex + maxBars);
    let exitIndex = endIndex;
    let exitPrice = candles[endIndex].close;
    let exitReason = "time limit";

    for (let index = startIndex + 1; index <= endIndex; index += 1) {
      const candle = candles[index];
      const stopTouched = direction > 0 ? candle.low <= signal.stop : candle.high >= signal.stop;
      const targetTouched = direction > 0 ? candle.high >= signal.target : candle.low <= signal.target;
      if (stopTouched && targetTouched) {
        exitIndex = index;
        exitPrice = signal.stop;
        exitReason = "stop (both levels touched; conservative assumption)";
        break;
      }
      if (stopTouched) {
        exitIndex = index;
        exitPrice = signal.stop;
        exitReason = "stop";
        break;
      }
      if (targetTouched) {
        exitIndex = index;
        exitPrice = signal.target;
        exitReason = "target";
        break;
      }
    }

    const grossPercent = direction * (exitPrice - signal.entry) / signal.entry * 100;
    const netPercent = grossPercent - 2 * feePercent;
    return {
      symbol: signal.symbol,
      side: signal.side,
      entryTime: signal.candleTime,
      exitTime: candles[exitIndex].time,
      grossPercent,
      netPercent,
      won: netPercent > 0,
      exitReason,
      barsHeld: exitIndex - startIndex,
    };
  }

  function backtest(candles, { feePercent = 0.055, testFraction = 0.3, maxBars = 20 } = {}) {
    const testStart = Math.max(220, Math.floor(candles.length * (1 - testFraction)));
    const testEnd = candles.length - maxBars - 1;
    const trades = [];
    let index = testStart;
    while (index <= testEnd) {
      const signal = makeSignalAt("", candles, index);
      if (!signal) {
        index += 1;
        continue;
      }
      const trade = evaluateTrade(signal, candles, index, feePercent, maxBars);
      trades.push(trade);
      index += Math.max(1, trade.barsHeld);
    }
    const wins = trades.filter((trade) => trade.won).length;
    return {
      trades,
      wins,
      losses: trades.length - wins,
      winRate: trades.length ? wins / trades.length : null,
      testStart,
      testEnd,
    };
  }

  const strategy = { ema, makeSignalAt, evaluateTrade, backtest };
  root.TradingStrategy = strategy;
  if (typeof module !== "undefined" && module.exports) module.exports = strategy;
}(globalThis));
