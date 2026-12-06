"use strict";
// Zeichenwerkzeuge über dem Chart (wie bei TradingView).
// Zeichnungen liegen als SVG über dem Chart und werden jedes Bild neu aus Zeit/Kurs berechnet,
// damit sie beim Zoomen, Verschieben und Wechseln des Zeitrahmens an der richtigen Stelle bleiben.
// Punkte werden als echte Unix-Zeit (t) und Kurs (p) gespeichert, je Titel auf dem Server.
// Nutzt die globalen Variablen aus chart.js/state.js/util.js: chart, mainSeries, lastCandles, chartData, state, $, api, store, toast, esc.
// Aufgeteilt: draw.js (Zustand, Umrechnung Zeit/Kurs ↔ Pixel, Rückgängig, Laden/Speichern), draw-shapes.js (SVG je
// Zeichnung, Bild-Schleife), draw-input.js (Werkzeugleiste, Eigenschaften, Maus/Touch).

const ICON = (d, extra = "") => `<svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${d}${extra}</svg>`;
const DRAW_TOOLS = [
  ["cursor", L("Zeiger (Esc)", "Cursor (Esc)"), ICON('<path d="M4 2.5l10 6-4.2 1.1L7.6 14z" fill="currentColor" stroke="none"/>')],
  ["trend", L("Trendlinie (Alt+T)", "Trend line (Alt+T)"), ICON('<path d="M4 14L14 4"/><circle cx="4" cy="14" r="1.8"/><circle cx="14" cy="4" r="1.8"/>')],
  ["ray", L("Strahl – verlängert nach rechts", "Ray – extends to the right"), ICON('<path d="M4 14L17 3"/><circle cx="4" cy="14" r="1.8"/><circle cx="10" cy="8.8" r="1.8"/>')],
  ["channel", L("Paralleler Kanal – Linie in 2 Klicks, 3. Klick setzt die Breite", "Parallel channel – line in 2 clicks, 3rd click sets the width"), ICON('<path d="M2 11L11 2M7 16l9-9"/><path d="M4.5 13.5l9-9" stroke-dasharray="1.5 2" stroke-width="1"/>')],
  ["hline", L("Horizontale Linie (Alt+H)", "Horizontal line (Alt+H)"), ICON('<path d="M1.5 9h15"/><circle cx="9" cy="9" r="1.8"/>')],
  ["vline", L("Vertikale Linie (Alt+V)", "Vertical line (Alt+V)"), ICON('<path d="M9 1.5v15"/><circle cx="9" cy="9" r="1.8"/>')],
  ["rect", L("Rechteck", "Rectangle"), ICON('<rect x="3" y="5" width="12" height="8" rx="1"/>')],
  ["fib", "Fibonacci-Retracement (Alt+F)", ICON('<path d="M2 3.5h14M2 7.2h14M2 10.8h14M2 14.5h14" stroke-width="1.3"/>')],
  ["measure", L("Messen – Preis- und Zeitspanne", "Measure – price and time range"), ICON('<path d="M9 2v14M6.5 4.5L9 2l2.5 2.5M6.5 13.5L9 16l2.5-2.5M2.5 9h4M11.5 9h4"/>')],
  ["position", L("Long/Short-Position – Einstieg, Ziel und Stop klicken", "Long/short position – click entry, target and stop"), ICON('<rect x="3" y="2.5" width="12" height="6.5" fill="currentColor" fill-opacity=".25"/><rect x="3" y="9" width="12" height="4.5"/><path d="M3 9h12"/>')],
  ["text", "Text", ICON('<path d="M4 4h10M9 4v11"/>')],
];
const DRAW_COLORS = ["#2962ff", "#f23645", "#089981", "#f5a623", "#9c27b0", "#787b86"];
const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const ONE_POINT = new Set(["hline", "vline", "text"]);
const THREE_POINTS = new Set(["channel", "position"]);
const pointCount = (type) => ONE_POINT.has(type) ? 1 : THREE_POINTS.has(type) ? 3 : 2;
const ALERT_LINES = new Set(["hline", "trend", "ray"]); // Zeichnungen, an die sich ein Kursalarm hängen lässt

const draw = {
  symbol: null,
  items: [],
  tool: "cursor",
  pending: null,       // {type, points:[pt], hover: pt, downX, downY}
  sel: null,           // id der gewählten Zeichnung
  drag: null,          // {id, handle|null, startX, startY, orig:[{x,y}], moved}
  magnet: store.get("magnet", false),
  hidden: store.get("drawHidden", false),
  color: store.get("drawColor", DRAW_COLORS[0]),
  version: 0,
  sig: "",
  saveTimer: null,
  ready: false,
};

// ---------------------------------------------------------------- Umrechnung Zeit/Kurs ↔ Pixel

function chartTimeOf(t) {
  return chartData.intraday ? t - new Date(t * 1000).getTimezoneOffset() * 60 : t + (chartData.gmtoffset || 0);
}
function realTimeOf(ct) {
  return chartData.intraday ? ct + new Date(ct * 1000).getTimezoneOffset() * 60 : ct - (chartData.gmtoffset || 0);
}
let stepCache = { ref: null, step: 86400 };
function barStep() {
  if (stepCache.ref === lastCandles) return stepCache.step;
  const c = lastCandles, diffs = [];
  for (let i = Math.max(1, c.length - 60); i < c.length; i++) diffs.push(c[i].time - c[i - 1].time);
  diffs.sort((a, b) => a - b);
  // Unteres Viertel statt Median: bei 4h-Aktienkerzen sind etwa die Hälfte der Abstände Nächte/Wochenenden
  stepCache = { ref: lastCandles, step: diffs.length ? diffs[diffs.length >> 2] : 86400 };
  return stepCache.step;
}
function timeToLogical(t) {
  const c = lastCandles, n = c.length, ct = chartTimeOf(t);
  if (ct <= c[0].time) return (ct - c[0].time) / barStep();
  if (ct >= c[n - 1].time) return n - 1 + (ct - c[n - 1].time) / barStep();
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m].time <= ct) lo = m; else hi = m; }
  return lo + (ct - c[lo].time) / (c[hi].time - c[lo].time);
}
function logicalToTime(l) {
  const c = lastCandles, n = c.length;
  let ct;
  if (l <= 0) ct = c[0].time + l * barStep();
  else if (l >= n - 1) ct = c[n - 1].time + (l - n + 1) * barStep();
  else { const i = Math.floor(l); ct = c[i].time + (l - i) * (c[i + 1].time - c[i].time); }
  return realTimeOf(ct);
}
// Zeichnungen speichern Kurse in Originalwährung; in der Euro-Ansicht mit dem Wechselkurs der Kerze umrechnen
function fxAt(t) {
  if (!chartData || !chartData.fx) return 1;
  const n = lastCandles.length, i = Math.max(0, Math.min(n - 1, Math.round(timeToLogical(t))));
  return lastCandles[i].fx || 1;
}
const dispP = (pt) => pt.p * fxAt(pt.t);

// Lightweight Charts liefert rechts der letzten Kerze für Bruchteile (z. B. 17449,6) die Koordinate 0 statt
// eines Werts; daher zwischen den beiden ganzzahligen Nachbarn selbst interpolieren.
function logicalToX(l) {
  const ts = chart.timeScale(), a = Math.floor(l), xa = ts.logicalToCoordinate(a);
  if (l === a || xa == null) return xa;
  const xb = ts.logicalToCoordinate(a + 1);
  return xb == null ? null : xa + (l - a) * (xb - xa);
}
function toXY(pt) {
  const x = logicalToX(timeToLogical(pt.t));
  const y = mainSeries.priceToCoordinate(dispP(pt));
  return { x: x == null ? NaN : x, y: y == null ? NaN : y };
}
function fromXY(x, y, snap) {
  let l = chart.timeScale().coordinateToLogical(x);
  let p = mainSeries.coordinateToPrice(y);
  if (l == null || p == null) return null;
  if (snap && draw.magnet) {
    // Magnet: auf Eröffnung/Hoch/Tief/Schluss der Kerze unter dem Mauszeiger einrasten
    const i = Math.round(l), k = lastCandles[i];
    if (k) {
      let best = null, bestD = 40;
      for (const v of [k.open, k.high, k.low, k.close]) {
        const d = Math.abs(mainSeries.priceToCoordinate(v) - y);
        if (d < bestD) { bestD = d; best = v; }
      }
      if (best != null) { p = best; l = i; }
    }
  }
  const t = logicalToTime(l);
  return { t, p: p / fxAt(t) };
}
function paneSize() {
  const el = $("chart");
  return { W: chart.timeScale().width(), H: el.clientHeight - chart.timeScale().height(), FW: el.clientWidth, FH: el.clientHeight };
}

// Wert einer Trendlinie/eines Strahls an der letzten Kerze in Originalwährung – so rechnet auch der Server den Alarm
function lineLevelNow(d) {
  if (!lastCandles.length) return null;
  const [a, b] = d.points, l1 = timeToLogical(a.t), l2 = timeToLogical(b.t), ln = lastCandles.length - 1;
  if (Math.abs(l2 - l1) < 1e-6 || (d.type === "ray" && l2 < l1)) return null;
  const k = (ln - l1) / (l2 - l1);
  if (state.log) return a.p > 0 && b.p > 0 ? Math.exp(Math.log(a.p) + (Math.log(b.p) - Math.log(a.p)) * k) : null;
  return a.p + (b.p - a.p) * k;
}
// Aktiver Alarm an dieser Zeichnung? (alerts.js)
const lineAlert = (id) => typeof alertState !== "undefined" &&
  alertState.list.some((a) => a.active && a.kind === "line" && a.symbol === draw.symbol && a.line?.drawing === id);

// ---------------------------------------------------------------- Rückgängig / Wiederholen
// Vor jeder Änderung wird der Stand aller Zeichnungen des Titels gemerkt (höchstens 100 Schritte, je Titel neu).

const hist = { undo: [], redo: [] };
const snapshot = () => JSON.stringify(draw.items);
function remember() {
  hist.undo.push(snapshot());
  if (hist.undo.length > 100) hist.undo.shift();
  hist.redo = [];
  syncHistButtons();
}
function stepHistory(from, to, emptyMsg) {
  if (!from.length) return toast(emptyMsg);
  to.push(snapshot());
  draw.items = JSON.parse(from.pop());
  draw.sel = null;
  draw.pending = null;
  renderProps(); redraw(); save(); syncHistButtons();
}
const undoDraw = () => stepHistory(hist.undo, hist.redo, L("Nichts rückgängig zu machen", "Nothing to undo"));
const redoDraw = () => stepHistory(hist.redo, hist.undo, L("Nichts zu wiederholen", "Nothing to redo"));
function syncHistButtons() {
  const u = $("dUndo"), r = $("dRedo");
  if (u) u.disabled = !hist.undo.length;
  if (r) r.disabled = !hist.redo.length;
}

// ---------------------------------------------------------------- Laden & Speichern
// Zeichnungen je Benutzer auf dem Server (data/users/<name>/drawings.json), je Titel.

function save() {
  const sym = draw.symbol, items = draw.items.map((d) => ({ ...d, points: d.points.map((p) => ({ t: p.t, p: p.p })) }));
  clearTimeout(draw.saveTimer);
  draw.payload = JSON.stringify({ symbol: sym, drawings: items });
  draw.flush = () => api("api/drawings", { symbol: sym, drawings: items })
    .catch((e) => toast(L("Zeichnung nicht gespeichert: ", "Drawing not saved: ") + e.message));
  draw.saveTimer = setTimeout(() => { const f = draw.flush; draw.flush = null; if (f) f(); }, 400);
}

on("symbol", (item) => drawSymbol(item.symbol));
async function drawSymbol(sym) {
  if (draw.flush) { clearTimeout(draw.saveTimer); const f = draw.flush; draw.flush = null; f(); } // offene Änderung des vorigen Titels
  if (!draw.ready) {
    draw.ready = true;
    renderBar();
    chart.timeScale().subscribeVisibleLogicalRangeChange(redraw);
    chart.timeScale().subscribeSizeChange(redraw);
    requestAnimationFrame(loop);
  }
  draw.symbol = sym;
  draw.items = [];
  draw.sel = null;
  hist.undo = []; hist.redo = []; // Verlauf gilt je Titel
  syncHistButtons();
  if (draw.tool !== "cursor") setTool("cursor");
  renderProps();
  redraw();
  try {
    const d = await api("api/drawings?symbol=" + encodeURIComponent(sym));
    if (draw.symbol !== sym) return;
    draw.items = d.drawings || [];
    redraw();
  } catch (e) { /* ohne Zeichnungen weiter */ }
}

// Beim Schließen noch nicht gesendete Änderungen mitgeben (keepalive überlebt das Entladen der Seite)
window.addEventListener("pagehide", () => {
  if (!draw.flush) return;
  fetch("api/drawings", { method: "POST", headers: { "Content-Type": "application/json" }, body: draw.payload, keepalive: true });
  draw.flush = null;
});
