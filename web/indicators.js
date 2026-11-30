"use strict";
// Reine Rechenfunktionen für Indikatoren im Chart (ohne DOM). RSI und MACD stehen in osc.js.

// Einfacher (SMA) oder exponentieller (EMA) Durchschnitt; erster Wert bei Kerze n-1, EMA startet mit dem SMA
function movingAvg(candles, n, type) {
  const out = [];
  let sum = 0, ema = null;
  const k = 2 / (n + 1);
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i].close;
    if (type === "ema") {
      if (i < n) { sum += c; if (i === n - 1) ema = sum / n; } else ema = c * k + ema * (1 - k);
      if (i >= n - 1) out.push({ time: candles[i].time, value: ema });
    } else {
      sum += c;
      if (i >= n) sum -= candles[i - n].close;
      if (i >= n - 1) out.push({ time: candles[i].time, value: sum / n });
    }
  }
  return out;
}

function bollinger(candles, n = BB_N, k = BB_K) {
  const upper = [], mid = [], lower = [];
  let sum = 0, sumSq = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i].close;
    sum += c; sumSq += c * c;
    if (i >= n) { const o = candles[i - n].close; sum -= o; sumSq -= o * o; }
    if (i >= n - 1) {
      const m = sum / n, sd = Math.sqrt(Math.max(0, sumSq / n - m * m)), t = candles[i].time;
      upper.push({ time: t, value: m + k * sd }); mid.push({ time: t, value: m }); lower.push({ time: t, value: m - k * sd });
    }
  }
  return { upper, mid, lower };
}
