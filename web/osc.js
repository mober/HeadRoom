"use strict";
// RSI und MACD als eigene Fenster unter dem Hauptchart (wie TradingView).
// Lightweight Charts 4 kennt keine Unterfenster: jedes Fenster ist ein eigenes Chart, Zoom/Scrollen und Fadenkreuz
// werden mit dem Hauptchart synchronisiert. Damit die logischen Indizes übereinstimmen, beginnt jede Reihe mit
// leeren Punkten ({time}) für die Kerzen, bevor der Indikator einen Wert hat.
// Nutzt chart.js/state.js/util.js: chart, lastCandles, state, chartColors, num, $.

const OSC_KEYS = ["rsi", "macd"];
const RSI_N = 14, MACD_FAST = 12, MACD_SLOW = 26, MACD_SIGNAL = 9;
const OSC_COLORS = { rsi: "#7e57c2", macd: "#2962ff", signal: "#f5a623" };
const PRICE_SCALE_W = 74; // gleiche Breite der Preisachsen, sonst stehen die Kerzen nicht übereinander

const osc = { rsi: null, macd: null, data: {}, syncing: false, ready: false };

// ---------------------------------------------------------------- Berechnung

// RSI nach Wilder: erster Durchschnitt einfach über n Änderungen, danach geglättet
function calcRsi(c, n = RSI_N) {
  const out = [];
  let ag = 0, al = 0;
  for (let i = 0; i < c.length; i++) {
    if (i === 0) { out.push({ time: c[i].time }); continue; }
    const d = c[i].close - c[i - 1].close, g = Math.max(d, 0), l = Math.max(-d, 0);
    if (i <= n) {
      ag += g; al += l;
      if (i < n) { out.push({ time: c[i].time }); continue; }
      ag /= n; al /= n;
    } else {
      ag = (ag * (n - 1) + g) / n;
      al = (al * (n - 1) + l) / n;
    }
    out.push({ time: c[i].time, value: al === 0 ? 100 : 100 - 100 / (1 + ag / al) });
  }
  return out;
}

// EMA über eine Zahlenreihe mit Lücken (null) am Anfang; Start mit dem einfachen Durchschnitt der ersten n Werte
function emaOf(vals, n) {
  const out = new Array(vals.length).fill(null), k = 2 / (n + 1);
  let start = vals.findIndex((v) => v != null);
  if (start < 0 || vals.length - start < n) return out;
  let e = 0;
  for (let i = start; i < start + n; i++) e += vals[i];
  e /= n;
  out[start + n - 1] = e;
  for (let i = start + n; i < vals.length; i++) { e = vals[i] * k + e * (1 - k); out[i] = e; }
  return out;
}

function calcMacd(c) {
  const close = c.map((x) => x.close);
  const fast = emaOf(close, MACD_FAST), slow = emaOf(close, MACD_SLOW);
  const macd = close.map((_, i) => (fast[i] != null && slow[i] != null ? fast[i] - slow[i] : null));
  const signal = emaOf(macd, MACD_SIGNAL);
  const col = chartColors();
  const fade = (hex, a) => hex + Math.round(a * 255).toString(16).padStart(2, "0");
  return {
    macd: c.map((x, i) => (macd[i] != null ? { time: x.time, value: macd[i] } : { time: x.time })),
    signal: c.map((x, i) => (signal[i] != null ? { time: x.time, value: signal[i] } : { time: x.time })),
    hist: c.map((x, i) => {
      if (signal[i] == null) return { time: x.time };
      const h = macd[i] - signal[i], prev = i > 0 && signal[i - 1] != null ? macd[i - 1] - signal[i - 1] : h;
      // kräftig, wenn der Balken wächst; blass, wenn er schrumpft (wie TradingView)
      const base = h >= 0 ? col.up : col.down, growing = Math.abs(h) >= Math.abs(prev);
      return { time: x.time, value: h, color: fade(base, growing ? 0.9 : 0.4) };
    }),
  };
}

// ---------------------------------------------------------------- Fenster

const activeOsc = () => OSC_KEYS.filter((k) => state.inds.has(k));

function oscChartOptions() {
  const c = chartColors();
  return {
    autoSize: true,
    // TradingView-Logo nur im Hauptchart (Lizenzhinweis einmal reicht), nicht in jedem Fenster
    layout: { background: { type: "solid", color: "transparent" }, textColor: c.text, fontSize: 11, attributionLogo: false },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.line, minimumWidth: PRICE_SCALE_W, scaleMargins: { top: 0.15, bottom: 0.08 } },
    timeScale: { borderColor: c.line, timeVisible: true, secondsVisible: false, rightOffset: 6 },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: false } },
    localization: { locale: LOCALE, priceFormatter: (p) => num(p, Math.abs(p) >= 100 ? 1 : 2) },
  };
}

function syncFrom(src, range) {
  if (osc.syncing || !range) return;
  osc.syncing = true;
  for (const ch of [chart, osc.rsi?.chart, osc.macd?.chart]) if (ch && ch !== src) ch.timeScale().setVisibleLogicalRange(range);
  osc.syncing = false;
}

function initOsc() {
  if (osc.ready) return;
  osc.ready = true;
  chart.applyOptions({ rightPriceScale: { minimumWidth: PRICE_SCALE_W } });
  chart.timeScale().subscribeVisibleLogicalRangeChange((r) => syncFrom(chart, r));
  // Fadenkreuz vom Hauptchart in die Fenster übertragen
  chart.subscribeCrosshairMove((p) => {
    for (const k of OSC_KEYS) {
      const o = osc[k];
      if (!o || !o.chart || !o.main || $("osc-" + k).hidden || typeof o.chart.setCrosshairPosition !== "function") continue;
      if (p && p.time != null) {
        const pt = osc.data[k]?.find((x) => x.time === p.time);
        o.chart.setCrosshairPosition(pt && pt.value != null ? pt.value : k === "rsi" ? 50 : 0, p.time, o.main);
      } else o.chart.clearCrosshairPosition();
    }
  });
}

function createOsc(k) {
  if (osc[k]) return osc[k];
  const ch = LightweightCharts.createChart($("osc-" + k + "-chart"), oscChartOptions());
  ch.timeScale().subscribeVisibleLogicalRangeChange((r) => syncFrom(ch, r));
  ch.subscribeCrosshairMove((p) => { if (p && p.time != null) updateLegend(p); });
  osc[k] = { chart: ch, series: [], main: null };
  return osc[k];
}

function clearOscSeries(o) {
  for (const s of o.series) o.chart.removeSeries(s);
  o.series = [];
  o.main = null;
}

// Fenster ein-/ausblenden und Reihen neu aufbauen (bei jedem buildSeries in chart.js)
on("series", () => buildOsc());
on("live", () => updateOscData());
on("crosshair", (idx) => oscLegend(idx));
function buildOsc() {
  if (!chart) return;
  initOsc();
  const act = activeOsc(), wrap = document.querySelector(".chart-wrap");
  wrap.style.setProperty("--osc-h", act.length === 2 ? "42%" : act.length ? "26%" : "0px");
  wrap.classList.toggle("has-osc", act.length > 0);
  $("osc").hidden = !act.length;
  chart.applyOptions({ timeScale: { visible: !act.length } }); // Zeitachse nur ganz unten
  const c = chartColors();
  for (const k of OSC_KEYS) {
    const on = act.includes(k);
    $("osc-" + k).hidden = !on;
    if (!on) { if (osc[k]) clearOscSeries(osc[k]); continue; }
    const o = createOsc(k);
    o.chart.applyOptions(oscChartOptions());
    o.chart.applyOptions({ timeScale: { visible: k === act[act.length - 1] } });
    clearOscSeries(o);
    if (k === "rsi") {
      o.main = o.chart.addLineSeries({
        color: OSC_COLORS.rsi, lineWidth: 2, priceLineVisible: false, lastValueVisible: true,
        autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
      });
      for (const [v, style] of [[70, 2], [30, 2], [50, 1]]) {
        o.main.createPriceLine({ price: v, color: c.text, lineWidth: 1, lineStyle: style, axisLabelVisible: v !== 50, title: "" });
      }
      o.series.push(o.main);
    } else {
      const hist = o.chart.addHistogramSeries({ priceLineVisible: false, lastValueVisible: false });
      o.main = o.chart.addLineSeries({ color: OSC_COLORS.macd, lineWidth: 2, priceLineVisible: false, lastValueVisible: true });
      const sig = o.chart.addLineSeries({ color: OSC_COLORS.signal, lineWidth: 2, priceLineVisible: false, lastValueVisible: true });
      o.series.push(hist, o.main, sig);
    }
  }
  updateOscData();
  // Ausschnitt vom Hauptchart übernehmen
  const r = chart.timeScale().getVisibleLogicalRange();
  if (r) syncFrom(chart, r);
}

// Nur die Daten neu setzen (auch bei jedem Live-Kurs, damit die letzte Kerze mitzieht)
function updateOscData() {
  const c = lastCandles;
  if (!c.length) return;
  if (osc.rsi && osc.rsi.main && !$("osc-rsi").hidden) {
    osc.data.rsi = calcRsi(c);
    osc.rsi.main.setData(osc.data.rsi);
  }
  if (osc.macd && osc.macd.main && !$("osc-macd").hidden) {
    const m = calcMacd(c);
    osc.data.macd = m.macd;
    osc.data.signal = m.signal;
    osc.data.hist = m.hist;
    const [hist, line, sig] = osc.macd.series;
    hist.setData(m.hist);
    line.setData(m.macd);
    sig.setData(m.signal);
  }
}

function oscLegend(idx) {
  const fmt = (v) => (v == null ? "–" : num(v, Math.abs(v) >= 100 ? 1 : 2));
  if (!$("osc-rsi").hidden) {
    const v = osc.data.rsi?.[idx]?.value;
    const zone = v == null ? "" : v > 70 ? ` <span class="down">${L("überkauft", "overbought")}</span>` : v < 30 ? ` <span class="up">${L("überverkauft", "oversold")}</span>` : "";
    $("osc-rsi-legend").innerHTML = `<span class="dot" style="background:${OSC_COLORS.rsi}"></span>RSI ${RSI_N} <b class="num">${fmt(v)}</b>${zone}`;
  }
  if (!$("osc-macd").hidden) {
    const m = osc.data.macd?.[idx]?.value, s = osc.data.signal?.[idx]?.value, h = osc.data.hist?.[idx]?.value;
    $("osc-macd-legend").innerHTML = `MACD ${MACD_FAST} ${MACD_SLOW} ${MACD_SIGNAL} ` +
      `<span class="dot" style="background:${OSC_COLORS.macd}"></span><b class="num">${fmt(m)}</b> ` +
      `<span class="dot" style="background:${OSC_COLORS.signal}"></span><b class="num">${fmt(s)}</b> ` +
      `<b class="num ${h > 0 ? "up" : h < 0 ? "down" : ""}">${fmt(h)}</b>`;
  }
}
