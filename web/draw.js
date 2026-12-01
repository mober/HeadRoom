"use strict";
// Zeichenwerkzeuge über dem Chart (wie bei TradingView).
// Zeichnungen liegen als SVG über dem Chart und werden jedes Bild neu aus Zeit/Kurs berechnet,
// damit sie beim Zoomen, Verschieben und Wechseln des Zeitrahmens an der richtigen Stelle bleiben.
// Punkte werden als echte Unix-Zeit (t) und Kurs (p) gespeichert, je Titel auf dem Server.
// Nutzt die globalen Variablen aus chart.js/state.js/util.js: chart, mainSeries, lastCandles, chartData, state, $, api, store, toast, esc.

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

// ---------------------------------------------------------------- Zeichnen

const fmtP = (p) => price(p, state.current?.type);
function hexA(hex, a) { return hex + Math.round(a * 255).toString(16).padStart(2, "0"); }
function duration(sec) {
  sec = Math.abs(sec);
  const d = Math.floor(sec / 86400);
  if (d >= 365) return num(d / 365, 1) + L(" J", " y");
  if (d >= 1) return d + L(" T", " d");
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${h} ${L("Std", "h")} ${m} ${L("Min", "min")}` : `${m} ${L("Min", "min")}`;
}
function seg(x1, y1, x2, y2, color, extra = "") {
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="1.6" ${extra}/>` +
    `<line class="hit" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="transparent" stroke-width="12"/>`;
}
function label(x, y, text, color, anchor = "start", bg = null) {
  const w = text.length * 6.6 + 10;
  const rx = anchor === "end" ? x - w : anchor === "middle" ? x - w / 2 : x;
  return (bg ? `<rect x="${rx}" y="${y - 10}" width="${w}" height="18" rx="3" fill="${bg}"/>` : "") +
    `<text x="${rx + 5}" y="${y + 3}" fill="${color}" class="lbl"${bg ? "" : ` stroke="${cssVar("--panel")}" stroke-width="3" paint-order="stroke"`}>${esc(text)}</text>`;
}

function shapeSvg(d, sz, selected) {
  const c = d.color;
  const pts = d.points.map(toXY);
  if (pts.some((p) => !isFinite(p.x) && !isFinite(p.y))) return "";
  const [a, b] = pts;
  let s = "", hs = null; // hs: Griffe, falls nicht einfach die Punkte selbst
  const panel = cssVar("--panel");
  switch (d.type) {
    case "trend":
      s = seg(a.x, a.y, b.x, b.y, c);
      // Mit Alarm: gestrichelt nach rechts verlängert – so weit zählt die Linie für den Alarm
      if (lineAlert(d.id) && b.x !== a.x) {
        const [l, r] = a.x < b.x ? [a, b] : [b, a], k = (sz.W + 10 - r.x) / (r.x - l.x);
        if (k > 0) s += `<line x1="${r.x}" y1="${r.y}" x2="${sz.W + 10}" y2="${r.y + (r.y - l.y) * k}" stroke="${c}" stroke-width="1.2" stroke-dasharray="5 4" opacity=".8"/>`;
      }
      break;
    case "ray": {
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, k = (sz.W + sz.H) * 3 / len;
      s = seg(a.x, a.y, a.x + dx * k, a.y + dy * k, c);
      break;
    }
    case "channel": {
      // Dritter Punkt legt die Parallele fest: senkrechter Abstand (in Pixeln) zur Grundlinie a–b an seiner Stelle
      const c3 = pts[2], dy = c3 && b.x !== a.x ? c3.y - (a.y + (b.y - a.y) * (c3.x - a.x) / (b.x - a.x)) : 0;
      s = `<polygon class="hitfill" points="${a.x},${a.y} ${b.x},${b.y} ${b.x},${b.y + dy} ${a.x},${a.y + dy}" fill="${hexA(c, 0.1)}"/>` +
        seg(a.x, a.y, b.x, b.y, c) + seg(a.x, a.y + dy, b.x, b.y + dy, c) +
        `<line x1="${a.x}" y1="${a.y + dy / 2}" x2="${b.x}" y2="${b.y + dy / 2}" stroke="${c}" stroke-width="1" stroke-dasharray="4 4" opacity=".7"/>`;
      hs = [a, b, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 + dy }];
      break;
    }
    case "position": {
      // Einstieg (a), Ziel (b, zugleich rechter Rand), Stop (dritter Punkt; nur sein Kurs zählt)
      const [pe, pt, ps] = d.points.map((q) => q.p), long = pt >= pe, stop = pts[2];
      const x = Math.min(a.x, b.x), w = Math.max(Math.abs(b.x - a.x), 1), mid = x + w / 2;
      const up = cssVar("--up"), down = cssVar("--down");
      s = `<rect class="hitfill" x="${x}" y="${Math.min(a.y, b.y)}" width="${w}" height="${Math.abs(b.y - a.y)}" fill="${hexA(up, 0.18)}"/>`;
      if (stop) s += `<rect class="hitfill" x="${x}" y="${Math.min(a.y, stop.y)}" width="${w}" height="${Math.abs(stop.y - a.y)}" fill="${hexA(down, 0.18)}"/>`;
      s += seg(x, a.y, x + w, a.y, c);
      const off = (y) => (y < a.y ? y - 14 : y + 14);
      s += label(mid, off(b.y), `${L("Ziel", "Target")} ${fmtP(dispP(d.points[1]))} (${pct((pt / pe - 1) * 100)})`, "#fff", "middle", up);
      if (stop) {
        const risk = Math.abs(pe - ps), crv = risk ? Math.abs(pt - pe) / risk : null;
        s += label(mid, off(stop.y), `Stop ${fmtP(dispP(d.points[2]))} (${pct((ps / pe - 1) * 100)})`, "#fff", "middle", down);
        s += label(mid, a.y, `${long ? "Long" : "Short"}${crv != null ? ` · ${L("CRV", "R/R")} ${num(crv, 2)}` : ""}`, "#fff", "middle", c);
      }
      hs = [a, b, { x: b.x, y: stop ? stop.y : a.y }];
      break;
    }
    case "hline":
      s = seg(-10, a.y, sz.W + 10, a.y, c) +
        `<g class="axis-lbl">${label(sz.W + 1, a.y, fmtP(dispP(d.points[0])), "#fff", "start", c)}</g>`;
      break;
    case "vline": {
      const dt = new Date(d.points[0].t * 1000);
      const txt = chartData.intraday ? dt.toLocaleString(LOCALE, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
        : dt.toLocaleDateString(LOCALE, { day: "2-digit", month: "2-digit", year: "2-digit" });
      s = seg(a.x, -10, a.x, sz.H + 10, c) + `<g class="axis-lbl">${label(a.x, sz.H + 12, txt, "#fff", "middle", c)}</g>`;
      break;
    }
    case "rect": {
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      s = `<rect class="hitfill" x="${x}" y="${y}" width="${w}" height="${h}" fill="${hexA(c, 0.12)}" stroke="${c}" stroke-width="1.4"/>`;
      break;
    }
    case "fib": {
      const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x);
      const [p1, p2] = d.points.map(dispP);
      s = `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${c}" stroke-width="1" stroke-dasharray="4 4" opacity=".6"/>`;
      let prevY = null;
      for (const lv of FIB_LEVELS) {
        const p = p2 - (p2 - p1) * lv, y = mainSeries.priceToCoordinate(p);
        if (y == null) continue;
        if (prevY != null) s += `<rect class="hitfill" x="${x1}" y="${Math.min(y, prevY)}" width="${x2 - x1}" height="${Math.abs(y - prevY)}" fill="${hexA(c, lv === 0.618 || lv === 0.5 ? 0.13 : 0.07)}"/>`;
        s += seg(x1, y, x2, y, c, lv === 0 || lv === 1 ? "" : 'opacity=".85"');
        s += label(x1 - 4, y, `${lv.toFixed(3).replace(/0+$/, "").replace(/\.$/, "")} (${fmtP(p)})`, c, "end");
        prevY = y;
      }
      break;
    }
    case "measure": {
      const [p1, p2] = d.points.map(dispP);
      const up = p2 >= p1, col = up ? cssVar("--up") : cssVar("--down");
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      const bars = Math.round(timeToLogical(d.points[1].t) - timeToLogical(d.points[0].t));
      const txt1 = `${up ? "+" : "−"}${fmtP(Math.abs(p2 - p1))} (${pct((p2 / p1 - 1) * 100)})`;
      const txt2 = `${Math.abs(bars)} ${L("Kerzen", "bars")} · ${duration(d.points[1].t - d.points[0].t)}`;
      const ly = up ? y - 34 : y + h + 12;
      s = `<rect class="hitfill" x="${x}" y="${y}" width="${w}" height="${h}" fill="${hexA(col, 0.16)}"/>` +
        `<line x1="${x + w / 2}" y1="${a.y}" x2="${x + w / 2}" y2="${b.y}" stroke="${col}" stroke-width="1.4"/>` +
        `<line x1="${a.x}" y1="${y + h / 2}" x2="${b.x}" y2="${y + h / 2}" stroke="${col}" stroke-width="1.4"/>` +
        `<rect x="${x + w / 2 - 80}" y="${ly}" width="160" height="38" rx="4" fill="${col}"/>` +
        `<text x="${x + w / 2}" y="${ly + 15}" fill="#fff" class="lbl" text-anchor="middle">${esc(txt1)}</text>` +
        `<text x="${x + w / 2}" y="${ly + 30}" fill="#fff" class="lbl" text-anchor="middle">${esc(txt2)}</text>`;
      break;
    }
    case "text":
      s = `<text class="hitfill dtext" x="${a.x}" y="${a.y}" fill="${c}" stroke="${panel}" stroke-width="3" paint-order="stroke">${esc(d.text || "Text")}</text>`;
      break;
  }
  if ((d.type === "trend" || d.type === "ray") && lineAlert(d.id) && b.x !== a.x) {
    // Glocke dort, wo die Linie den rechten Rand erreicht
    const x = sz.W - 14, y = a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x);
    if (isFinite(y) && y > 8 && y < sz.H - 4) s += `<text x="${x}" y="${y - 6}" class="lbl" text-anchor="middle">🔔</text>`;
  }
  if (selected) {
    hs = hs || (d.type === "hline" ? [{ x: Math.min(sz.W - 20, Math.max(20, a.x)), y: a.y }]
      : d.type === "vline" ? [{ x: a.x, y: sz.H / 2 }] : pts);
    s += hs.map((p, i) => `<circle class="handle" data-h="${i}" cx="${p.x}" cy="${p.y}" r="5" fill="${panel}" stroke="${c}" stroke-width="2"/>`).join("");
  }
  return `<g data-id="${esc(d.id)}"${selected ? ' class="sel"' : ""}>${s}</g>`;
}

function render() {
  const svg = $("drawLayer");
  if (!chart || !mainSeries || !lastCandles.length || !chartData) { svg.innerHTML = ""; return; }
  const sz = paneSize();
  svg.setAttribute("viewBox", `0 0 ${sz.FW} ${sz.FH}`);
  let body = "";
  if (!draw.hidden) for (const d of draw.items) body += shapeSvg(d, sz, d.id === draw.sel);
  const pd = draw.pending;
  if (pd && pd.hover) body += shapeSvg({ id: "_pending", type: pd.type, color: draw.color, points: [...pd.points, pd.hover] }, sz, false);
  svg.innerHTML = `<defs><clipPath id="paneClip"><rect x="0" y="0" width="${sz.W}" height="${sz.H}"/></clipPath></defs>` +
    `<g clip-path="url(#paneClip)">${body}</g><g class="axis-out"></g>`;
  // Achsenbeschriftungen (Preis bei horizontalen, Datum bei vertikalen Linien) gehören auf die Achsen, also aus dem Clip heraus
  const out = svg.lastElementChild;
  svg.querySelectorAll("g[clip-path] .axis-lbl").forEach((g) => out.appendChild(g));
}

function loop() {
  requestAnimationFrame(loop);
  if (!chart || !mainSeries || !lastCandles.length || $("view").hidden) return;
  const r = chart.timeScale().getVisibleLogicalRange();
  const last = lastCandles[lastCandles.length - 1].close;
  const sig = [r && r.from, r && r.to, mainSeries.priceToCoordinate(last), mainSeries.priceToCoordinate(last * 1.1),
    $("chart").clientWidth, $("chart").clientHeight, draw.version, lastCandles.length, draw.hidden].join("|");
  if (sig !== draw.sig) { draw.sig = sig; render(); }
}
// Sofort (gebündelt) neu zeichnen; die Schleife oben fängt zusätzlich Änderungen der Preisachse ab,
// für die Lightweight Charts kein Ereignis anbietet.
function redraw() {
  draw.version++;
  if (draw.queued) return;
  draw.queued = true;
  queueMicrotask(() => { draw.queued = false; render(); });
}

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

// ---------------------------------------------------------------- Werkzeugleiste & Eigenschaften

function renderBar() {
  setTimeout(syncHistButtons, 0);
  $("drawBar").innerHTML = DRAW_TOOLS.map(([k, t, i]) =>
    `<button type="button" data-tool="${k}" title="${t}" aria-label="${t}" aria-pressed="${draw.tool === k}">${i}</button>`).join("") +
    `<hr>
    <button type="button" id="dUndo" title="${L("Rückgängig (⌘Z / Strg+Z)", "Undo (⌘Z / Ctrl+Z)")}" aria-label="${L("Rückgängig", "Undo")}">${ICON('<path d="M6 4L2.5 7.5 6 11"/><path d="M3 7.5h7.5a4.5 4.5 0 0 1 0 9H8"/>')}</button>
    <button type="button" id="dRedo" title="${L("Wiederholen (⇧⌘Z / Strg+Y)", "Redo (⇧⌘Z / Ctrl+Y)")}" aria-label="${L("Wiederholen", "Redo")}">${ICON('<path d="M12 4l3.5 3.5L12 11"/><path d="M15 7.5H7.5a4.5 4.5 0 0 0 0 9H10"/>')}</button>
    <hr>
    <button type="button" id="dMagnet" title="${L("Magnet: an Kerzen einrasten", "Magnet: snap to candles")}" aria-label="Magnet" aria-pressed="${draw.magnet}">${ICON('<path d="M5 2.5v6a4 4 0 0 0 8 0v-6M5 5.5h2.5M10.5 5.5H13"/>')}</button>
    <button type="button" id="dHide" title="${draw.hidden ? L("Zeichnungen einblenden", "Show drawings") : L("Zeichnungen ausblenden", "Hide drawings")}" aria-label="${L("Zeichnungen ein-/ausblenden", "Show/hide drawings")}" aria-pressed="${draw.hidden}">${draw.hidden
      ? ICON('<path d="M2 9s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z"/><path d="M3 15L15 3"/>')
      : ICON('<path d="M2 9s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z"/><circle cx="9" cy="9" r="2.2"/>')}</button>
    <button type="button" id="dClear" title="${L("Alle Zeichnungen dieses Titels löschen", "Delete all drawings for this symbol")}" aria-label="${L("Alle Zeichnungen löschen", "Delete all drawings")}">${ICON('<path d="M3.5 5h11M7 5V3h4v2M5 5l.8 10h6.4L13 5"/>')}</button>`;
}

function renderProps() {
  const el = $("drawProps");
  const d = draw.items.find((x) => x.id === draw.sel);
  if (!d || draw.hidden) { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = DRAW_COLORS.map((c) => `<button type="button" class="sw${c === d.color ? " on" : ""}" data-color="${c}" style="background:${c}" aria-label="${L("Farbe", "Color")} ${c}"></button>`).join("") +
    (d.type === "text" ? `<button type="button" data-act="edit" title="${L("Text bearbeiten", "Edit text")}">✎</button>` : "") +
    (ALERT_LINES.has(d.type) ? `<button type="button" data-act="alert" title="${L("Kursalarm an dieser Linie", "Price alert at this line")}" aria-label="${L("Kursalarm an dieser Linie", "Price alert at this line")}">🔔</button>` : "") +
    `<button type="button" data-act="clone" title="${L("Klonen (⌘D / Strg+D, oder ⌥/Alt + Ziehen)", "Clone (⌘D / Ctrl+D, or ⌥/Alt + drag)")}" aria-label="${L("Zeichnung klonen", "Clone drawing")}">${ICON('<rect x="6" y="6" width="9" height="9" rx="1.5"/><path d="M12 6V4.5A1.5 1.5 0 0 0 10.5 3h-6A1.5 1.5 0 0 0 3 4.5v6A1.5 1.5 0 0 0 4.5 12H6"/>')}</button>` +
    `<button type="button" data-act="del" title="${L("Löschen (Entf)", "Delete (Del)")}" aria-label="${L("Zeichnung löschen", "Delete drawing")}">${ICON('<path d="M3.5 5h11M7 5V3h4v2M5 5l.8 10h6.4L13 5"/>')}</button>`;
}

function setTool(tool) {
  draw.tool = tool;
  draw.pending = null;
  if (tool !== "cursor" && draw.hidden) { draw.hidden = false; store.set("drawHidden", false); }
  // Beim Zeichnen soll Ziehen nicht den Chart verschieben; Mausrad-Zoom bleibt
  const free = tool === "cursor";
  chart.applyOptions({ handleScroll: { pressedMouseMove: free, horzTouchDrag: free }, handleScale: { pinch: free } });
  $("chart").classList.toggle("drawing", !free);
  if ((tool === "hline" || tool === "vline") && matchMedia("(pointer: coarse)").matches)
    toast(L("Finger auflegen und die Linie an die gewünschte Stelle ziehen", "Touch and drag the line to where you want it"));
  renderBar();
  redraw();
}

function select(id) {
  draw.sel = id;
  const d = draw.items.find((x) => x.id === id);
  if (d) { draw.color = d.color; }
  renderProps();
  redraw();
}

$("drawBar").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b || !chart) return;
  if (b.dataset.tool) return setTool(b.dataset.tool === draw.tool && b.dataset.tool !== "cursor" ? "cursor" : b.dataset.tool);
  if (b.id === "dUndo") return undoDraw();
  if (b.id === "dRedo") return redoDraw();
  if (b.id === "dMagnet") { draw.magnet = !draw.magnet; store.set("magnet", draw.magnet); renderBar(); toast(draw.magnet ? L("Magnet an: Punkte rasten an Kerzen ein", "Magnet on: points snap to candles") : L("Magnet aus", "Magnet off")); }
  if (b.id === "dHide") { draw.hidden = !draw.hidden; store.set("drawHidden", draw.hidden); if (draw.hidden) draw.sel = null; renderBar(); renderProps(); redraw(); }
  if (b.id === "dClear") {
    if (!draw.items.length) return toast(L("Keine Zeichnungen vorhanden", "No drawings"));
    if (!confirm(L(`Alle ${draw.items.length} Zeichnungen für ${dsym(draw.symbol)} löschen?`, `Delete all ${draw.items.length} drawings for ${dsym(draw.symbol)}?`))) return;
    remember();
    draw.items = []; draw.sel = null; renderProps(); redraw(); save();
  }
});

$("drawProps").addEventListener("click", (e) => {
  const d = draw.items.find((x) => x.id === draw.sel);
  if (!d) return;
  const c = e.target.closest("[data-color]");
  if (c) { remember(); d.color = c.dataset.color; draw.color = d.color; store.set("drawColor", d.color); renderProps(); redraw(); save(); return; }
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (act === "del") removeSelected();
  if (act === "clone") cloneDrawing(d, true);
  if (act === "edit") editText(d);
  if (act === "alert") { // alerts.js
    e.stopPropagation();
    const b = e.target.closest("[data-act]");
    if (d.type === "hline") openAlertForm(b, d.points[0].p); else openLineAlertForm(b, d);
  }
});

function removeSelected() {
  if (!draw.sel) return;
  remember();
  draw.items = draw.items.filter((x) => x.id !== draw.sel);
  draw.sel = null;
  renderProps(); redraw(); save();
}
function editText(d) {
  const t = prompt(L("Text:", "Text:"), d.text || "");
  if (t == null) return;
  if (!t.trim()) { draw.sel = d.id; return removeSelected(); }
  remember();
  d.text = t.trim().slice(0, 300); redraw(); save();
}

// ---------------------------------------------------------------- Maus/Touch

function localXY(e) {
  const r = $("chart").getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function inPane(p) { const sz = paneSize(); return p.x >= 0 && p.y >= 0 && p.x <= sz.W && p.y <= sz.H; }
// Long-Position aus dem Trade-Planer (swing.js): Einstieg an der letzten Kerze, rechter Rand 10 Kerzen weiter.
// Kurse in der angezeigten Währung; gespeichert wird wie immer in Originalwährung.
function addPositionDrawing(entry, target, stop) {
  if (!chart || !mainSeries || !lastCandles.length) return;
  const n = lastCandles.length - 1, tA = logicalToTime(n), tB = logicalToTime(n + 10);
  const pt = (t, p) => ({ t, p: p / fxAt(t) });
  remember();
  const d = { id: newId(), type: "position", points: [pt(tA, entry), pt(tB, target), pt(tB, stop)], color: draw.color };
  draw.items.push(d);
  select(d.id);
  save();
  redraw();
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// Kopie einer Zeichnung (gleiche Form, Farbe, Text) – mit offset leicht versetzt, damit man sie sieht;
// ohne offset genau darüber (für ⌥/Alt + Ziehen, dort wird die Kopie gleich verschoben)
const CLONE_OFFSET = { x: 24, y: -18 };
function cloneDrawing(d, offset) {
  remember();
  let points = d.points.map((p) => ({ t: p.t, p: p.p }));
  if (offset) {
    const moved = d.points.map(toXY).map((o) => fromXY(o.x + CLONE_OFFSET.x, o.y + CLONE_OFFSET.y, false));
    if (moved.every(Boolean)) points = moved;
  }
  const c = { ...d, id: newId(), points };
  draw.items.push(c);
  select(c.id);
  save();
  return c;
}

function finish(type, points, extra = {}) {
  const d = { id: newId(), type, points, color: draw.color, ...extra };
  remember();
  draw.items.push(d);
  draw.pending = null;
  setTool("cursor");
  select(d.id);
  save();
}

// Neue Zeichnung: Klick – Klick (oder Ziehen) im Chart
$("chart").addEventListener("pointerdown", (e) => {
  if (!chart || !mainSeries || e.button !== 0) return;
  const p = localXY(e);
  if (draw.tool === "cursor") {
    if (draw.sel) { draw.sel = null; renderProps(); redraw(); }
    return;
  }
  if (!inPane(p)) return;
  const pt = fromXY(p.x, p.y, true);
  if (!pt) return;
  e.preventDefault();
  if (ONE_POINT.has(draw.tool)) {
    if (draw.tool === "text") {
      const t = prompt("Text:");
      if (!t || !t.trim()) return setTool("cursor");
      return finish("text", [pt], { text: t.trim().slice(0, 300) });
    }
    // Finger: Linie folgt dem Finger (Kurs/Datum an der Achse), gesetzt wird beim Loslassen –
    // sonst landet sie blind dort, wo der Finger zuerst aufkam
    if (e.pointerType !== "mouse") {
      draw.pending = { type: draw.tool, points: [pt], hover: pt, place: true };
      try { $("chart").setPointerCapture(e.pointerId); } catch (err) {}
      return redraw();
    }
    return finish(draw.tool, [pt]);
  }
  const pd = draw.pending;
  if (!pd) {
    draw.pending = { type: draw.tool, points: [pt], hover: pt, downX: p.x, downY: p.y, fresh: true };
  } else if (pd.points.length + 1 < pointCount(pd.type)) {
    pd.points.push(pt); // Kanal/Position: nächster Punkt, die Zeichnung folgt weiter der Maus
    pd.hover = pt;
  } else {
    finish(pd.type, [...pd.points, pt]);
  }
  redraw();
}, true);

$("chart").addEventListener("pointermove", (e) => {
  const pd = draw.pending;
  if (!pd || !chart) return;
  const p = localXY(e);
  if (pd.place) { const sz = paneSize(); p.x = Math.min(sz.W, Math.max(0, p.x)); p.y = Math.min(sz.H, Math.max(0, p.y)); }
  const pt = fromXY(p.x, p.y, true);
  if (!pt) return;
  pd.hover = pt;
  if (pd.place) pd.points[0] = pt;
  redraw();
});

$("chart").addEventListener("pointerup", (e) => {
  const pd = draw.pending;
  if (pd && pd.place) return finish(pd.type, [pd.points[0]]);
  if (!pd || !pd.fresh) return;
  pd.fresh = false;
  // Gezogen statt geklickt → Zeichnung direkt am Loslassen beenden
  const p = localXY(e);
  if (Math.hypot(p.x - pd.downX, p.y - pd.downY) > 8) {
    const pt = fromXY(p.x, p.y, true);
    if (pt && pointCount(pd.type) > 2) { pd.points.push(pt); pd.hover = pt; redraw(); }
    else if (pt) finish(pd.type, [pd.points[0], pt]);
  }
});

$("chart").addEventListener("pointercancel", () => {
  if (draw.pending && draw.pending.place) { draw.pending = null; redraw(); }
});

// Vorhandene Zeichnung anklicken, verschieben oder an den Griffen ändern
const layer = $("drawLayer");
layer.addEventListener("pointerdown", (e) => {
  const g = e.target.closest("g[data-id]");
  if (!g || g.dataset.id === "_pending" || draw.tool !== "cursor") return;
  e.preventDefault();
  e.stopPropagation();
  const d = draw.items.find((x) => x.id === g.dataset.id);
  if (!d) return;
  const h = e.target.closest("[data-h]");
  const p = localXY(e);
  if (e.altKey && !h) {
    // ⌥/Alt + Ziehen: Kopie erzeugen und diese verschieben, das Original bleibt stehen (ein Rückgängig-Schritt)
    const c = cloneDrawing(d, false);
    draw.drag = { id: c.id, handle: null, startX: p.x, startY: p.y, orig: c.points.map(toXY), moved: false, cloned: true };
  } else {
    if (draw.sel !== d.id) select(d.id);
    draw.drag = { id: d.id, handle: h ? +h.dataset.h : null, startX: p.x, startY: p.y, orig: d.points.map(toXY), moved: false };
  }
  try { layer.setPointerCapture(e.pointerId); } catch (err) {}
});
layer.addEventListener("pointermove", (e) => {
  const dr = draw.drag;
  if (!dr) return;
  const d = draw.items.find((x) => x.id === dr.id);
  const p = localXY(e);
  const dx = p.x - dr.startX, dy = p.y - dr.startY;
  if (!dr.moved && Math.hypot(dx, dy) < 3) return;
  if (!dr.moved && !dr.cloned) remember(); // Stand vor dem Verschieben (beim Klonen schon gemerkt)
  dr.moved = true;
  if (dr.handle != null && d.points.length > 1) {
    const pt = fromXY(p.x, p.y, true);
    if (pt) d.points[dr.handle] = pt;
  } else {
    d.points = dr.orig.map((o, i) => fromXY(o.x + dx, o.y + dy, false) || d.points[i]);
  }
  redraw();
});
function endDrag() {
  if (draw.drag && draw.drag.moved) save();
  draw.drag = null;
}
layer.addEventListener("pointerup", endDrag);
layer.addEventListener("pointercancel", endDrag);
layer.addEventListener("dblclick", (e) => {
  const g = e.target.closest("g[data-id]");
  const d = g && draw.items.find((x) => x.id === g.dataset.id);
  if (d && d.type === "text") editText(d);
});

document.addEventListener("keydown", (e) => {
  if (!chart || $("view").hidden || e.target.closest("input, textarea, select")) return;
  const k = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && k === "d" && draw.sel) {
    e.preventDefault(); // sonst Lesezeichen
    const sel = draw.items.find((x) => x.id === draw.sel);
    if (sel) cloneDrawing(sel, true);
    return;
  }
  if ((e.metaKey || e.ctrlKey) && (k === "z" || (e.ctrlKey && k === "y"))) {
    e.preventDefault();
    if (k === "y" || e.shiftKey) redoDraw(); else undoDraw();
    return;
  }
  if (e.metaKey || e.ctrlKey) return;
  if (e.key === "Escape") {
    if (draw.pending || draw.tool !== "cursor") setTool("cursor");
    else if (draw.sel) { draw.sel = null; renderProps(); redraw(); }
    return;
  }
  if ((e.key === "Delete" || e.key === "Backspace") && draw.sel) { e.preventDefault(); removeSelected(); return; }
  if (e.altKey) {
    const tool = { KeyT: "trend", KeyH: "hline", KeyV: "vline", KeyF: "fib" }[e.code];
    if (tool) { e.preventDefault(); setTool(tool); }
  }
});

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
