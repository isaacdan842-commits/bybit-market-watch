const API = "https://api.bybit.com/v5/market";
const scanButton = document.querySelector("#scan-button");
const statusTitle = document.querySelector("#status-title");
const statusDetail = document.querySelector("#status-detail");
const statusTime = document.querySelector("#status-time");
const progress = document.querySelector("#progress");
const resultCount = document.querySelector("#result-count");
const emptyState = document.querySelector("#empty-state");
const resultsList = document.querySelector("#results-list");
const errorsSection = document.querySelector("#scan-errors");
const errorList = document.querySelector("#error-list");
const backtestResult = document.querySelector("#backtest-result");
const feeInput = document.querySelector("#fee-percent");

function formatPrice(value) {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat(undefined, {
    maximumSignificantDigits: 8,
    minimumFractionDigits: value < 1 ? 4 : 2,
  }).format(value);
}

function renderSignals(signals) {
  resultsList.replaceChildren();
  resultCount.textContent = String(signals.length);
  emptyState.hidden = signals.length > 0;
  if (!signals.length) {
    emptyState.textContent = "No setups matched the rules in this scan. That is a valid result—avoid forcing a trade.";
    return;
  }

  for (const signal of signals.sort((a, b) => a.symbol.localeCompare(b.symbol))) {
    const card = document.createElement("article");
    card.className = "signal";
    const head = document.createElement("div");
    head.className = "signal-head";
    const symbol = document.createElement("span");
    symbol.className = "symbol";
    symbol.textContent = signal.symbol;
    const side = document.createElement("span");
    side.className = `side ${signal.side === "LONG" ? "long" : "short"}`;
    side.textContent = signal.side === "LONG" ? "POSSIBLE BUY" : "POSSIBLE SELL";
    head.append(symbol, side);

    const prices = document.createElement("div");
    prices.className = "prices";
    for (const [label, value] of [
      ["Entry estimate", signal.entry],
      ["Stop-loss estimate", signal.stop],
      ["Take-profit estimate", signal.target],
    ]) {
      const cell = document.createElement("div");
      cell.className = "price";
      const caption = document.createElement("span");
      caption.textContent = label;
      const amount = document.createElement("b");
      amount.textContent = formatPrice(value);
      cell.append(caption, amount);
      prices.append(cell);
    }

    const reason = document.createElement("p");
    reason.className = "reason";
    reason.textContent = `${signal.reason} Based on a completed 15-minute candle; check whether it is still current.`;
    card.append(head, prices, reason);
    resultsList.append(card);
  }
}

async function bybitGet(path, params) {
  const url = new URL(`${API}/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Bybit returned HTTP ${response.status}`);
  const body = await response.json();
  if (body.retCode !== 0) throw new Error(body.retMsg || `Bybit error ${body.retCode}`);
  return body.result;
}

async function getPerpetualSymbols() {
  let cursor = "";
  const instruments = [];
  do {
    const params = { category: "linear", limit: "1000" };
    if (cursor) params.cursor = cursor;
    const result = await bybitGet("instruments-info", params);
    instruments.push(...result.list);
    cursor = result.nextPageCursor || "";
  } while (cursor);
  return instruments
    .filter((item) => item.status === "Trading"
      && item.contractType === "LinearPerpetual"
      && item.quoteCoin === "USDT")
    .map((item) => item.symbol);
}

async function getCandles(symbol, limit = 240) {
  const result = await bybitGet("kline", {
    category: "linear",
    symbol,
    interval: "15",
    limit: String(limit),
  });
  const now = Date.now();
  return result.list
    .map(([time, open, high, low, close]) => ({
      time: Number(time),
      open: Number(open),
      high: Number(high),
      low: Number(low),
      close: Number(close),
    }))
    .sort((a, b) => a.time - b.time)
    .filter((candle) => [candle.time, candle.high, candle.low, candle.close].every(Number.isFinite)
      && candle.time + 900_000 <= now);
}

async function getMostActiveSymbols(symbols, count = 20) {
  const result = await bybitGet("tickers", { category: "linear" });
  const allowed = new Set(symbols);
  return result.list
    .filter((ticker) => allowed.has(ticker.symbol))
    .sort((left, right) => Number(right.turnover24h) - Number(left.turnover24h))
    .slice(0, count)
    .map((ticker) => ticker.symbol);
}

function showBacktest(trades, marketsChecked, marketsExpected) {
  const wins = trades.filter((trade) => trade.won).length;
  const rate = trades.length ? wins / trades.length : null;
  const rateText = rate === null ? "no completed trades" : `${(rate * 100).toFixed(1)}% (${wins}/${trades.length})`;
  if (marketsChecked < marketsExpected) {
    backtestResult.textContent = `Historical test incomplete: checked ${marketsChecked} of ${marketsExpected} most-active markets. No setups will be shown.`;
  } else if (trades.length < 100) {
    backtestResult.textContent = `Preliminary test: ${rateText} across ${marketsChecked} markets. Too few trades to judge the 70% goal; this is not validated.`;
  } else if (rate >= 0.7) {
    backtestResult.textContent = `Preliminary test: ${rateText} across ${marketsChecked} markets. It reached 70% in this recent historical sample only; this does not predict future accuracy.`;
  } else {
    backtestResult.textContent = `Preliminary test: ${rateText} across ${marketsChecked} markets. It did not reach the 70% historical goal; current setups are not validated.`;
  }
}

async function runScan() {
  const feePercent = Number(feeInput.value);
  if (!Number.isFinite(feePercent) || feePercent < 0 || feePercent > 2) {
    statusTitle.textContent = "Invalid fee estimate";
    statusDetail.textContent = "Enter a fee from 0 to 2 percent per order before scanning.";
    return;
  }
  scanButton.disabled = true;
  progress.hidden = false;
  progress.value = 0;
  errorsSection.hidden = true;
  errorList.replaceChildren();
  backtestResult.textContent = "Historical check in progress; no setups will be shown until it finishes.";
  resultsList.replaceChildren();
  resultCount.textContent = "0";
  emptyState.hidden = false;
  emptyState.textContent = "Loading Bybit markets…";
  statusTime.textContent = "";
  statusTitle.textContent = "Starting scan";

  try {
    const symbols = await getPerpetualSymbols();
    if (!symbols.length) throw new Error("Bybit returned no active USDT perpetual markets.");
    const validationSymbols = await getMostActiveSymbols(symbols);
    if (!validationSymbols.length) throw new Error("Bybit did not return any liquid markets to test.");
    const validationSet = new Set(validationSymbols);
    let completed = 0;
    let nextIndex = 0;
    const signals = [];
    const backtestTrades = [];
    let validationMarketsChecked = 0;
    let validationMarketErrors = 0;
    const errors = [];
    const workerCount = Math.min(4, symbols.length);
    statusTitle.textContent = `Scanning ${symbols.length} USDT perpetual markets`;
    statusDetail.textContent = "This may take a few minutes. Keep this page open.";
    progress.max = symbols.length;
    progress.value = 0;

    async function worker() {
      while (nextIndex < symbols.length) {
        const symbol = symbols[nextIndex];
        nextIndex += 1;
        const isValidationMarket = validationSet.has(symbol);
        try {
          const candles = await getCandles(symbol, isValidationMarket ? 1000 : 240);
          const signal = TradingStrategy.makeSignalAt(symbol, candles, candles.length - 1);
          if (signal && isValidationMarket) signals.push(signal);
          if (isValidationMarket) {
            const test = TradingStrategy.backtest(candles, { feePercent });
            backtestTrades.push(...test.trades);
            validationMarketsChecked += 1;
          }
        } catch (error) {
          if (isValidationMarket) validationMarketErrors += 1;
          errors.push(`${symbol}: ${error.message}`);
        } finally {
          completed += 1;
          progress.value = completed;
          statusDetail.textContent = `Checked ${completed} of ${symbols.length} markets.`;
        }
      }
    }

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    const validationMarketsComplete = validationMarketErrors === 0
      && validationMarketsChecked === validationSymbols.length;
    showBacktest(backtestTrades, validationMarketsChecked, validationSymbols.length);
    const backtestRate = backtestTrades.length
      ? backtestTrades.filter((trade) => trade.won).length / backtestTrades.length
      : null;
    if (validationMarketsComplete && backtestTrades.length >= 100 && backtestRate >= 0.7) {
      renderSignals(signals);
    } else {
      renderSignals([]);
      emptyState.textContent = "No setups shown because the historical check is incomplete or has not met the preliminary validation requirement.";
    }
    statusTitle.textContent = `Scan complete · ${symbols.length} markets checked`;
    statusDetail.textContent = errors.length
      ? `${errors.length} market(s) could not be checked; see the error list.`
      : "All returned markets were checked. No API keys or orders were used.";
    statusTime.textContent = new Date().toLocaleTimeString();
    if (errors.length) {
      errorsSection.hidden = false;
      for (const message of errors.slice(0, 100)) {
        const item = document.createElement("li");
        item.textContent = message;
        errorList.append(item);
      }
      if (errors.length > 100) {
        const item = document.createElement("li");
        item.textContent = `${errors.length - 100} additional errors omitted from this list.`;
        errorList.append(item);
      }
    }
  } catch (error) {
    statusTitle.textContent = "Scan could not start";
    statusDetail.textContent = `${error.message}. Check your internet connection and try again.`;
    backtestResult.textContent = "Historical check unavailable; no accuracy result is available.";
    emptyState.textContent = "No live market scan is available yet.";
  } finally {
    scanButton.disabled = false;
  }
}

scanButton.addEventListener("click", runScan);
