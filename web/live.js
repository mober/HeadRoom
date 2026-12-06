"use strict";
// Live-Kurs: Alle 5 s den Kurs des geöffneten Titels holen – Kopf, Listenzeile und laufende Kerze ziehen nach.
// Beginnt eine neue Kerze, wird der Chart neu geladen (höchstens alle 30 s).

const TF_SEC = { "5m": 300, "15m": 900, "1h": 3600, "4h": 14400 };
// Takt je Marktstatus: offen 5 s, Vor-/Nachbörse 15 s, geschlossen 5 Min. (spart Anfragen an Yahoo)
const LIVE_EVERY = { open: 5_000, pre: 15_000, post: 15_000, closed: 300_000 };
let liveBusy = false, lastNewCandleReload = 0, liveTimer = null;

function scheduleLive(ms) {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(async () => {
    await refreshLive();
    scheduleLive(LIVE_EVERY[chartData?.state] || 5_000);
  }, ms);
}

async function refreshLive() {
  const cur = state.current;
  if (!cur || liveBusy || document.hidden || !chartData || chartData.symbol !== cur.symbol || !mainSeries) return;
  liveBusy = true;
  const sym = cur.symbol, tf = state.tf;
  try {
    const L = await api(`api/live?symbol=${encodeURIComponent(sym)}${curQ()}`);
    if (state.current?.symbol !== sym || state.tf !== tf || !chartData || L.price == null) return;
    if (L.currency !== chartData.currency) return; // z. B. Wechselkurs gerade nicht verfügbar
    for (const k of ["price", "changePct", "dayHigh", "dayLow", "volume", "state", "time"]) if (L[k] != null) chartData[k] = L[k];
    patchLastCandle(L);
    const q = state.quotes[sym];
    if (q && !q.error) { q.price = L.price; q.changePct = L.changePct; updateRow(sym); }
    renderHead();
  } catch (e) { /* nächster Versuch in 5 s */ }
  finally { liveBusy = false; }
}

function patchLastCandle(L) {
  const last = lastCandles[lastCandles.length - 1];
  if (!last || !L.time) return;
  const ct = toChartTime(L.time, chartData.intraday, chartData.gmtoffset);
  const newCandle = chartData.intraday ? ct >= last.time + TF_SEC[state.tf] : state.tf === "1d" ? ct > last.time : false;
  if (newCandle) {
    if (Date.now() - lastNewCandleReload > 30_000) { lastNewCandleReload = Date.now(); loadChart(true); }
    return;
  }
  if (ct < last.time || last.out || last.close === L.price) return;
  last.close = L.price;
  last.high = Math.max(last.high, L.price);
  last.low = Math.min(last.low, L.price);
  mainSeries.update(state.ctype === "candles"
    ? { time: last.time, open: last.open, high: last.high, low: last.low, close: last.close }
    : { time: last.time, value: last.close });
  emit("live"); // RSI/MACD mit der geänderten letzten Kerze (osc.js)
  updateLegend();
}

function updateRow(sym) {
  const row = document.querySelector(`#list .row[data-sym="${CSS.escape(sym)}"]`);
  const q = state.quotes[sym], f = favOf(sym);
  if (!row || !q || !f) return;
  row.querySelector(".px").textContent = price(q.price, f.type);
  const ch = row.querySelector(".ch");
  ch.textContent = pct(q.changePct);
  ch.className = "ch " + tone(q.changePct);
}
