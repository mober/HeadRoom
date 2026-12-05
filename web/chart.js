"use strict";
// Chart (TradingView Lightweight Charts): Aufbau, Werkzeuge oben rechts, Kerzen und Indikator-Reihen,
// Zeitraum-Knöpfe, Laden von /api/chart und Legende.

let chart, mainSeries, volSeries;
const maSeries = {};
let chartData = null;   // letzte Antwort von /api/chart
let loadSeq = 0;
let lastCandles = [];   // umgerechnete Kerzen für Legende und Updates

function chartColors() {
  return {
    text: cssVar("--muted"), grid: cssVar("--grid"), line: cssVar("--line"),
    up: cssVar("--up"), down: cssVar("--down"), accent: cssVar("--accent"), panel: cssVar("--panel"),
  };
}

function initChart() {
  const c = chartColors();
  chart = LightweightCharts.createChart($("chart"), {
    autoSize: true,
    layout: { background: { type: "solid", color: "transparent" }, textColor: c.text, fontSize: 11 },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.line, scaleMargins: { top: 0.12, bottom: 0.08 }, mode: state.log ? 1 : 0 },
    timeScale: { borderColor: c.line, rightOffset: 6, timeVisible: true, secondsVisible: false },
    crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
    // Bedienung wie TradingView: Mausrad zoomt, Ziehen verschiebt, Ziehen an den Achsen staucht/streckt,
    // Doppelklick auf eine Achse setzt sie zurück. Senkrechtes Wischen auf dem Handy scrollt die Seite.
    handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
    handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: true, price: true } },
    kineticScroll: { mouse: false, touch: true },
    localization: {
      locale: LOCALE,
      priceFormatter: (p) => price(p, state.current?.type),
    },
  });
  chart.subscribeCrosshairMove(updateLegend);
  chart.timeScale().subscribeVisibleLogicalRangeChange(updateToNow);
  // Ziehen an der Preisachse schaltet die Auto-Skalierung ab – Knopf "Auto" nachziehen
  $("chart").addEventListener("mouseup", () => setTimeout(syncTools, 0));
  $("chart").addEventListener("touchend", () => setTimeout(syncTools, 0));
  // Handy: Senkrechtes Ziehen auf der Preisachse soll den Chart stauchen/strecken. Die Bibliothek wertet das dort nur
  // aus, wenn vertTouchDrag an ist – das lassen wir aus, damit Wischen über dem Chart die Seite scrollt. Also nur für
  // Gesten einschalten, die auf der Preisachse beginnen (die Bibliothek liest die Option erst beim ersten Ziehen).
  $("chart").addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    const r = $("chart").getBoundingClientRect(), axis = chart.priceScale("right").width();
    chart.applyOptions({ handleScroll: { vertTouchDrag: e.touches[0].clientX >= r.right - axis } });
  }, { capture: true, passive: true });
  const endAxisDrag = () => chart.applyOptions({ handleScroll: { vertTouchDrag: false } });
  $("chart").addEventListener("touchend", endAxisDrag, { passive: true });
  $("chart").addEventListener("touchcancel", endAxisDrag, { passive: true });
  syncTools();
}

function syncTools() {
  if (!chart) return;
  const ps = chart.priceScale("right").options();
  $("tAuto").setAttribute("aria-pressed", ps.autoScale);
  $("tLog").setAttribute("aria-pressed", ps.mode === LightweightCharts.PriceScaleMode.Logarithmic);
  $("tFull").setAttribute("aria-pressed", !!document.fullscreenElement);
}
function updateToNow() {
  if (!chart || !lastCandles.length) { $("toNow").hidden = true; return; }
  const r = chart.timeScale().getVisibleLogicalRange();
  $("toNow").hidden = !r || r.to >= lastCandles.length - 1;
}
function resetView() {
  chart.priceScale("right").applyOptions({ autoScale: true });
  defaultRange();
  syncTools();
}
function toggleLog() {
  const log = chart.priceScale("right").options().mode === LightweightCharts.PriceScaleMode.Logarithmic;
  state.log = !log;
  chart.priceScale("right").applyOptions({ mode: state.log ? LightweightCharts.PriceScaleMode.Logarithmic : LightweightCharts.PriceScaleMode.Normal, autoScale: true });
  syncTools();
}
function toggleFull() {
  const wrap = document.querySelector(".chart-wrap");
  if (document.fullscreenElement) document.exitFullscreen();
  else if (wrap.requestFullscreen) wrap.requestFullscreen().catch(() => toast(L("Vollbild nicht möglich", "Full screen not available")));
  else toast(L("Vollbild wird hier nicht unterstützt", "Full screen is not supported here"));
}
$("tAuto").addEventListener("click", () => { chart.priceScale("right").applyOptions({ autoScale: true }); syncTools(); });
$("tLog").addEventListener("click", toggleLog);
$("tReset").addEventListener("click", resetView);
$("tFull").addEventListener("click", toggleFull);
$("toNow").addEventListener("click", () => chart.timeScale().scrollToRealTime());
document.addEventListener("fullscreenchange", syncTools);
document.addEventListener("keydown", (e) => {
  if (!chart || $("view").hidden || e.target.closest("input, textarea, select") || e.metaKey || e.ctrlKey) return;
  const k = e.key.toLowerCase();
  if (e.altKey && (k === "r" || e.code === "KeyR")) { e.preventDefault(); resetView(); }
  else if (e.altKey) return;
  else if (k === "l") toggleLog();
  else if (k === "a") { chart.priceScale("right").applyOptions({ autoScale: true }); syncTools(); }
  else if (k === "f") toggleFull();
  else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    // Chart Kerze für Kerze verschieben (wie TradingView)
    e.preventDefault();
    const r = chart.timeScale().getVisibleLogicalRange();
    const step = (e.key === "ArrowLeft" ? -1 : 1) * Math.max(1, Math.round((r.to - r.from) / 20));
    chart.timeScale().setVisibleLogicalRange({ from: r.from + step, to: r.to + step });
  }
});

function applyTheme() {
  applyScheme(); // Farbschema hat je Hell/Dunkel eigene Töne (schemes.js)
  if (typeof pfApplyTheme === "function") pfApplyTheme(); // Wertverlauf der Depot-Übersicht
  if (!chart) return;
  const c = chartColors();
  chart.applyOptions({
    layout: { textColor: c.text },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.line },
    timeScale: { borderColor: c.line },
  });
  if (chartData) buildSeries();
}

// Yahoo liefert Unix-Zeit; das Chart zeigt sie als UTC. Intraday → Ortszeit des Browsers,
// Tageskerzen → Kalendertag an der Börse (sonst rutscht z. B. Tokio einen Tag zurück).
function toChartTime(t, intraday, gmt) {
  if (intraday) return t - new Date(t * 1000).getTimezoneOffset() * 60;
  return Math.floor((t + gmt) / 86400) * 86400;
}

function convert(d) {
  const out = [];
  d.candles.forEach(([t, o, h, l, c, v, ext], i) => {
    const fx = d.fx ? d.fx[i] : 1; // Wechselkurs der Kerze (für Zeichnungen in Originalwährung)
    const time = toChartTime(t, d.intraday, d.gmtoffset);
    const prev = out[out.length - 1];
    if (prev && time <= prev.time) {
      out[out.length - 1] = { ...prev, high: Math.max(prev.high, h), low: Math.min(prev.low, l), close: c, volume: (prev.volume || 0) + v, fx };
      return;
    }
    out.push({ time, open: o, high: h, low: l, close: c, volume: v, out: ext === 1, fx });
  });
  return out;
}

function hexFade(col) { return /^#[0-9a-f]{6}$/i.test(col) ? col + "55" : col; }

const maData = {};

function removeSeries() {
  for (const s of [mainSeries, volSeries, ...Object.values(maSeries), ...bbSeries]) if (s) chart.removeSeries(s);
  mainSeries = volSeries = null;
  for (const k of Object.keys(maSeries)) delete maSeries[k];
  bbSeries = [];
}

let bbSeries = [], bbData = null;

function buildSeries() {
  removeSeries();
  const c = chartColors();
  const candles = lastCandles;
  const last = candles[candles.length - 1];
  const d = last ? decimals(last.close, state.current?.type) : 2;
  const pf = { type: "price", precision: d, minMove: Math.pow(10, -d) };
  const up = candles.length > 1 && last.close >= candles[0].close;

  if (state.ctype === "candles") {
    mainSeries = chart.addCandlestickSeries({
      upColor: c.up, downColor: c.down, borderUpColor: c.up, borderDownColor: c.down,
      wickUpColor: c.up, wickDownColor: c.down, priceFormat: pf,
    });
    // Vor-/nachbörsliche Kerzen blass, wie bei TradingView
    mainSeries.setData(candles.map(({ time, open, high, low, close, out }) => {
      if (!out) return { time, open, high, low, close };
      const col = hexFade(close >= open ? c.up : c.down);
      return { time, open, high, low, close, color: col, borderColor: col, wickColor: col };
    }));
  } else {
    const color = state.ctype === "area" ? (up ? c.up : c.down) : c.accent;
    mainSeries = state.ctype === "area"
      ? chart.addAreaSeries({ lineColor: color, topColor: color + "55", bottomColor: color + "05", lineWidth: 2, priceFormat: pf })
      : chart.addLineSeries({ color, lineWidth: 2, priceFormat: pf });
    mainSeries.setData(candles.map(({ time, close }) => ({ time, value: close })));
  }

  if (state.inds.has("vol") && candles.some((x) => x.volume)) {
    volSeries = chart.addHistogramSeries({ priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    volSeries.setData(candles.map((x) => ({ time: x.time, value: x.volume, color: (x.close >= x.open ? c.up : c.down) + "66" })));
  }
  MA_KEYS.forEach((key, i) => {
    delete maData[key];
    if (!state.inds.has(key)) return;
    const { n, type } = settings.mas[i];
    if (candles.length < n) return;
    // autoscaleInfoProvider → null: die Preisachse richtet sich nur nach den Kerzen, eine weit entfernte
    // Durchschnittslinie läuft dann aus dem Bild statt die Kerzen zusammenzustauchen
    maSeries[key] = chart.addLineSeries({ color: MA_COLORS[key], lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null });
    maData[key] = movingAvg(candles, n, type);
    maSeries[key].setData(maData[key]);
  });
  bbData = null;
  if (state.inds.has("bb") && candles.length >= BB_N) {
    bbData = bollinger(candles);
    const opt = { color: BB_COLOR, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
    const up = chart.addLineSeries(opt), mid = chart.addLineSeries({ ...opt, color: BB_COLOR + "99", lineStyle: 2 }), lo = chart.addLineSeries(opt);
    up.setData(bbData.upper); mid.setData(bbData.mid); lo.setData(bbData.lower);
    bbSeries = [up, mid, lo];
  }
  if (typeof buildOsc === "function") buildOsc(); // RSI/MACD-Fenster (osc.js)
  if (typeof drawAlertLines === "function") drawAlertLines(); // Kursalarme als Linien (alerts.js)
  if (typeof drawPosLine === "function") drawPosLine(); // Einstandskurs (positions.js)
  updateLegend();
}

// Zeitraum-Knöpfe unter dem Chart (wie TradingView): wählen eine passende Kerzengröße und den Ausschnitt
const RANGES = [
  ["1D", L("1T", "1D"), "5m", L("Letzter Handelstag in 5-Minuten-Kerzen", "Last trading day, 5-minute candles")],
  ["5D", L("5T", "5D"), "15m", L("Letzte 5 Handelstage in 15-Minuten-Kerzen", "Last 5 trading days, 15-minute candles")],
  ["1M", "1M", "1h", L("Letzter Monat in Stundenkerzen", "Last month, hourly candles")],
  ["6M", "6M", "1d", L("Letzte 6 Monate in Tageskerzen", "Last 6 months, daily candles")],
  ["YTD", "YTD", "1d", L("Seit Jahresbeginn in Tageskerzen", "Year to date, daily candles")],
  ["1Y", L("1J", "1Y"), "1d", L("Letztes Jahr in Tageskerzen", "Last year, daily candles")],
  ["5Y", L("5J", "5Y"), "1wk", L("Letzte 5 Jahre in Wochenkerzen", "Last 5 years, weekly candles")],
  ["MAX", L("Max", "All"), "1mo", L("Gesamte Historie in Monatskerzen", "Full history, monthly candles")],
];

function renderRanges() {
  $("ranges").innerHTML = RANGES.map(([k, l, , tip]) =>
    `<button type="button" data-range="${k}" aria-pressed="${state.range === k}" title="${tip}">${l}</button>`).join("");
}

function applyRange(key) {
  const n = lastCandles.length;
  if (!n) return;
  const ts = chart.timeScale();
  if (key === "MAX") { ts.fitContent(); return; }
  const lastT = lastCandles[n - 1].time;
  let from;
  if (key === "1D" || key === "5D") {
    // Handelstage rückwärts zählen (Kalendertag in Ortszeit, Wochenenden/Feiertage zählen nicht)
    const want = key === "1D" ? 1 : 5, day = (t) => Math.floor(t / 86400);
    let i = n - 1, cur = day(lastT), days = 0;
    for (; i >= 0; i--) {
      const d = day(lastCandles[i].time);
      if (d !== cur) { days++; cur = d; if (days >= want) break; }
    }
    from = i + 1;
  } else {
    const d = new Date(lastT * 1000);
    if (key === "YTD") d.setUTCMonth(0, 1), d.setUTCHours(0, 0, 0, 0);
    else d.setUTCMonth(d.getUTCMonth() - { "1M": 1, "6M": 6, "1Y": 12, "5Y": 60 }[key]);
    from = lastCandles.findIndex((c) => c.time >= d.getTime() / 1000);
    if (from < 0) from = 0;
  }
  ts.setVisibleLogicalRange({ from: from - 0.5, to: n - 1 + 3 });
}

$("ranges").addEventListener("click", (e) => {
  const b = e.target.closest("[data-range]");
  if (!b || !chart) return;
  const [key, , tf] = RANGES.find(([k]) => k === b.dataset.range);
  state.range = key;
  chart.priceScale("right").applyOptions({ autoScale: true });
  renderRanges();
  if (tf !== state.tf) { state.tf = tf; renderToolbar(); loadChart(); } // Ausschnitt setzt loadChart
  else { applyRange(key); syncTools(); }
});

function defaultRange() {
  // Startausschnitt je Zeitrahmen, damit "max" nicht 40 Jahre zusammenquetscht
  const bars = { "5m": 160, "15m": 160, "1h": 200, "4h": 200, "1d": 260, "1wk": 260, "1mo": 240 }[state.tf] || 200;
  const n = lastCandles.length;
  if (n > bars) chart.timeScale().setVisibleLogicalRange({ from: n - bars, to: n + 4 });
  else chart.timeScale().fitContent();
}

function showChartMsg(msg) {
  const el = $("chartMsg");
  el.hidden = !msg;
  el.textContent = msg || "";
}

// Zuletzt geladene Charts je Titel, Zeitrahmen und Währung – zum sofortigen Hin- und Herschalten der Währung
const chartCache = new Map(), CHART_CACHE_MAX = 12;
const chartKey = (cur = settings.cur) => `${state.current.symbol}|${state.tf}|${state.ext ? 1 : 0}|${cur}`;
function cacheChart(key, d) {
  chartCache.delete(key);
  chartCache.set(key, d);
  if (chartCache.size > CHART_CACHE_MAX) chartCache.delete(chartCache.keys().next().value);
}

async function loadChart(keepRange, fresh = false) {
  const sym = state.current.symbol, tf = state.tf, key = chartKey();
  const seq = ++loadSeq;
  if (!keepRange) showChartMsg(L("Lade Chart …", "Loading chart …"));
  try {
    const d = await api(`api/chart?symbol=${encodeURIComponent(sym)}&interval=${tf}${state.ext ? "&ext=1" : ""}${curQ()}${fresh ? "&fresh=1" : ""}`);
    if (seq !== loadSeq) return;
    if (!d.candles.length) { showChartMsg(L("Für diesen Zeitrahmen gibt es keine Kurse.", "No prices for this timeframe.")); return; }
    cacheChart(key, d);
    showChart(d, keepRange);
    if (!fresh) freshChartSoon(key);
  } catch (e) {
    if (seq !== loadSeq) return;
    if (!keepRange) showChartMsg(L("Chart konnte nicht geladen werden: ", "Could not load chart: ") + e.message);
  }
}

// Der Server liefert einen abgelaufenen Chart sofort und fragt Yahoo im Hintergrund – 5 s später frisch nachladen
let chartFreshTimer = null;
function freshChartSoon(key) {
  clearTimeout(chartFreshTimer);
  chartFreshTimer = setTimeout(() => { if (state.current && chartKey() === key && !document.hidden) loadChart(true, true); }, 5_000);
}

// Währung umgeschaltet: Ausschnitt behalten, Preisachse neu skalieren. Liegt der Chart in der neuen Währung schon im
// Speicher, erscheint er sofort; sonst bleibt der alte stehen, bis der neue da ist. Danach wird still aktualisiert.
function switchChartCurrency() {
  if (!chart || !state.current) return;
  chart.priceScale("right").applyOptions({ autoScale: true });
  const hit = chartCache.get(chartKey()) || previewChart(chartData, settings.cur);
  if (hit) { ++loadSeq; showChart(hit, true); }
  loadChart(true);
}

// Vorschau in der anderen Währung aus dem geladenen Chart: nach Euro mit dem zuletzt bekannten Faktor des Titels
// (alle Kerzen zum selben Kurs), zurück in die Originalwährung exakt mit dem Wechselkurs jeder Kerze
const CHART_PX = ["price", "dayHigh", "dayLow", "high52", "low52"];
function previewChart(d, cur) {
  if (!d || d.symbol !== state.current.symbol || (d.currency || "") === cur) return null;
  const scale = (f, now, extra) => {
    const out = { ...d, ...extra, candles: d.candles.map((k, i) => [k[0], ...k.slice(1, 5).map((v) => v * f(i)), ...k.slice(5)]) };
    for (const key of CHART_PX) if (d[key] != null) out[key] = d[key] * now;
    return out;
  };
  if (cur === "EUR") {
    const h = fxHint[d.symbol];
    if (!h || d.origCurrency) return null;
    if (h[1] === "EUR") return null;
    return scale(() => h[0], h[0], { currency: "EUR", origCurrency: h[1], fx: d.candles.map(() => h[0]), fxNow: h[0] });
  }
  if (!d.origCurrency || !d.fx || !d.fxNow) return null;
  return scale((i) => 1 / d.fx[i], 1 / d.fxNow, { currency: d.origCurrency, origCurrency: undefined, fx: undefined, fxNow: undefined });
}

function showChart(d, keepRange) {
  showChartMsg("");
  const prevLen = lastCandles.length;
  const range = keepRange ? chart.timeScale().getVisibleLogicalRange() : null;
  chartData = d;
  lastCandles = convert(d);
  if (!state.current.name || state.current.name === state.current.symbol) state.current.name = d.name;
  buildSeries();
  if (range) {
    const shift = lastCandles.length - prevLen; // neue Kerzen rechts → Ausschnitt mitschieben
    chart.timeScale().setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
  } else {
    chart.priceScale("right").applyOptions({ autoScale: true });
    state.range ? applyRange(state.range) : defaultRange();
  }
  updateToNow();
  syncTools();
  renderToolbar(); // MA-Knöpfe je nach Zahl der Kerzen freigeben
  renderHead();
}

function updateLegend(param) {
  const el = $("legend");
  if (!lastCandles.length) { el.innerHTML = ""; return; }
  let idx = lastCandles.length - 1;
  if (param && param.time != null) {
    const i = lastCandles.findIndex((x) => x.time === param.time);
    if (i >= 0) idx = i;
  }
  const k = lastCandles[idx], prev = lastCandles[idx - 1];
  const ch = prev ? (k.close / prev.close - 1) * 100 : null;
  const t = state.current?.type;
  const mas = Object.keys(maSeries).map((key) => {
    const m = settings.mas[MA_KEYS.indexOf(key)];
    const v = maData[key]?.[idx - (m.n - 1)];
    if (!v) return "";
    return `<span class="ma"><span class="dot" style="background:${MA_COLORS[key]}"></span>${maLabel(m)} <b class="num">${price(v.value, t)}</b></span>`;
  }).join("") + (() => {
    const j = idx - (BB_N - 1), u = bbData?.upper[j], md = bbData?.mid[j], lw = bbData?.lower[j];
    return u ? `<span class="ma"><span class="dot" style="background:${BB_COLOR}"></span>BB ${BB_N} ${BB_K} <b class="num">${price(u.value, t)}</b> <b class="num">${price(md.value, t)}</b> <b class="num">${price(lw.value, t)}</b></span>` : "";
  })();
  // Titel und Zeitrahmen – nur im Vollbild sichtbar (CSS), sonst steht beides schon im Kopf über dem Chart
  const cur = state.current, tfName = TFS.find(([key]) => key === state.tf)?.[1] || "";
  const head = cur ? `<span class="lg-sym"><b>${esc(dsym(cur.symbol))}</b> ${esc(dname(cur.name) || "")} · ${esc(tfName)}</span>` : "";
  el.innerHTML = head + `<span class="num">${L("Ö", "O")} <b>${price(k.open, t)}</b> H <b>${price(k.high, t)}</b> ${L("T", "L")} <b>${price(k.low, t)}</b> ${L("S", "C")} <b class="${tone(ch)}">${price(k.close, t)}</b>
      <span class="${tone(ch)}">${pct(ch)}</span>${k.volume ? ` · Vol. <b>${compact(k.volume)}</b>` : ""}</span>${mas}`;
  if (typeof oscLegend === "function") oscLegend(idx);
}
