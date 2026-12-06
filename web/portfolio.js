"use strict";
// Depot-Übersicht (Knopf „💼 Depot“ über der Liste, #depot): Gesamtwert, Gewinn/Verlust, Performance über 1 Woche
// bis 5 Jahre, Wertverlauf als Chart, Aufteilung nach Assetklasse, Sektor und Währung und alle Positionen.
// Immer in Euro – ein Depot mit Titeln in USD, EUR und GBp lässt sich nur in einer Währung zusammenzählen.
// Daten von /api/portfolio (headroom/portfolio.py); der letzte Stand liegt im localStorage (pfSnap) und ist sofort da.
// Der Verlauf rechnet mit den heutigen Stückzahlen (Käufe/Verkäufe kennt die App nicht).

const PF_CUR = "EUR";
const PF_PERIODS = [
  ["1W", L("1 Woche", "1 week"), (d) => d.setDate(d.getDate() - 7)],
  ["1M", L("1 Monat", "1 month"), (d) => d.setMonth(d.getMonth() - 1)],
  ["3M", L("3 Monate", "3 months"), (d) => d.setMonth(d.getMonth() - 3)],
  ["6M", L("6 Monate", "6 months"), (d) => d.setMonth(d.getMonth() - 6)],
  ["YTD", L("Seit 1.1.", "YTD"), (d) => d.setMonth(0, 0)], // 31.12. des Vorjahres = Schluss vor dem 1.1.
  ["1J", L("1 Jahr", "1 year"), (d) => d.setFullYear(d.getFullYear() - 1)],
  ["3J", L("3 Jahre", "3 years"), (d) => d.setFullYear(d.getFullYear() - 3)],
  ["5J", L("5 Jahre", "5 years"), (d) => d.setFullYear(d.getFullYear() - 5)],
];
// Feste Farbe je Assetklasse (folgt der Klasse, nicht dem Rang); Reihenfolge der Palette siehe style.css (--pf-1 …)
const PF_CLASS_SLOT = { Aktien: 1, "ETFs & Fonds": 3, Crypto: 2, Rohstoffe: 4, Anleihen: 7, Devisen: 6, Futures: 5, Indizes: 8 };
const PF_MAX_SLICES = 7; // Sektoren/Währungen: die größten 7, der Rest als „Sonstige“

const pf = { data: store.get("pfSnap", null), loading: false, error: "", range: store.get("pfRange", "1J"), sort: store.get("pfSort", "cat"), chg: store.get("pfChg", "1D"), chart: null, series: null, timer: null };
const pfOpen = () => !$("pf").hidden;
const eur = (v, d = 2) => (v == null ? "–" : v.toLocaleString(LOCALE, { style: "currency", currency: PF_CUR, minimumFractionDigits: d, maximumFractionDigits: d }));
const signedEur = (v) => (v == null ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "±") + eur(Math.abs(v)));
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const fmtDay = (s) => new Date(s + "T12:00:00").toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" });

// ---------- Laden

async function loadPortfolio(fresh) {
  if (pf.loading) return;
  pf.loading = true;
  if (pfOpen()) renderPortfolio();
  try {
    pf.data = await api("api/portfolio" + (fresh ? "?fresh=1" : ""));
    pf.error = "";
    const { history, ...rest } = pf.data; // Verlauf ist groß – fürs sofortige Anzeigen reicht das letzte Jahr
    store.set("pfSnap", { ...rest, history: (history || []).slice(-400), snap: true });
  } catch (e) { pf.error = e.message; }
  pf.loading = false;
  renderPfEntry();
  if (pfOpen()) renderPortfolio();
  if (typeof hmRefresh === "function" && hm.size === "value") hmRefresh(); // Heatmap nach Depotwert
}

// ---------- Knopf über der Liste

function renderPfEntry() {
  const b = $("pfBtn"), n = Object.keys(posState.map).length, d = pf.data;
  b.hidden = !n;
  if (!n) return;
  const val = d && d.positions?.length ? `<span class="pf-val">${eur(d.total, 0)}</span>${d.dayChangePct != null ? ` <span class="${tone(d.dayChangePct)}">${pct(d.dayChangePct)}</span>` : ""}` : "";
  b.innerHTML = `<span>💼 ${L("Depot", "Portfolio")} <span class="muted">· ${n} ${n === 1 ? L("Position", "position") : L("Positionen", "positions")}</span></span><span class="pf-sum">${val}</span>`;
  b.setAttribute("aria-pressed", pfOpen());
}
$("pfBtn").addEventListener("click", () => openPortfolio());

// ---------- Ansicht öffnen/schließen

function openPortfolio(fromHash) {
  $("empty").hidden = true;
  $("view").hidden = true;
  if (typeof closeHeatmap === "function") closeHeatmap();
  if (typeof closeRanking === "function") closeRanking();
  $("pf").hidden = false;
  document.querySelectorAll("#list .row.sel").forEach((r) => r.classList.remove("sel"));
  if (!fromHash) history.replaceState(null, "", "#depot");
  if (isMobile()) { document.body.classList.add("show-main"); $("main").scrollTop = 0; }
  renderPfEntry();
  renderPortfolio();
  loadPortfolio(!!pf.data);
  clearInterval(pf.timer);
  pf.timer = setInterval(() => { if (pfOpen() && !document.hidden) loadPortfolio(true); }, 60_000);
}
// Aus openSymbol (detail.js): Detailansicht ersetzt die Übersicht
function closePortfolio() {
  if (!$("pf").hidden) { $("pf").hidden = true; clearInterval(pf.timer); renderPfEntry(); }
}

// ---------- Rechnen

// Depotwert am Ende des Tages day (letzter Punkt bis dahin); null, wenn der Verlauf nicht so weit zurückreicht
function valueAt(hist, day) {
  if (!hist.length || hist[0][0] > day) return null;
  let lo = 0, hi = hist.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (hist[m][0] <= day) lo = m; else hi = m - 1; }
  return hist[lo][1];
}
function periodStart(key) {
  const p = PF_PERIODS.find((x) => x[0] === key), d = new Date();
  p[2](d);
  return isoDay(d);
}
// Anteile nach einem Merkmal; über PF_MAX_SLICES hinaus zusammengefasst
function slices(rows, keyOf, slotOf) {
  const m = new Map();
  for (const r of rows) { const k = keyOf(r); m.set(k, (m.get(k) || 0) + r.value); }
  let out = [...m].map(([k, v]) => ({ k, v })).sort((a, b) => b.v - a.v);
  if (out.length > PF_MAX_SLICES + 1) {
    const rest = out.slice(PF_MAX_SLICES).reduce((s, x) => s + x.v, 0);
    out = [...out.slice(0, PF_MAX_SLICES), { k: L("Sonstige", "Other"), v: rest, other: true }];
  }
  return out.map((x, i) => ({ ...x, slot: x.other ? 0 : slotOf ? slotOf(x.k, i) : i + 1 }));
}

// ---------- Darstellung

function renderPortfolio() {
  const el = $("pf"), d = pf.data;
  const head = `<div class="view-head">
      <button class="icon-btn back" id="pfBack" aria-label="${L("Zurück zur Liste", "Back to list")}">‹</button>
      <div class="title"><div class="title-row"><h1>💼 ${L("Depot", "Portfolio")}</h1></div>
        <div class="muted small">${d ? `${d.positions.length} ${L("Positionen", "positions")} · ${L("in Euro", "in euros")}` : ""}${pf.loading ? ` · <span class="spin" aria-hidden="true"></span> ${L("aktualisiere …", "updating …")}` : ""}</div></div>
      <div class="price">${d ? `<div class="px">${eur(d.total)}</div>
        <div class="chg ${tone(d.dayChange)}">${signedEur(d.dayChange)} (${pct(d.dayChangePct)}) <span class="muted small">${L("heute", "today")}</span></div>` : ""}</div>
    </div>`;
  if (!d) {
    el.innerHTML = head + `<div class="pf-msg">${pf.error ? `<span class="down">${esc(pf.error)}</span>` : `<span class="spin" aria-hidden="true"></span> ${L("Depot wird berechnet …", "Calculating portfolio …")}`}</div>`;
    bindPf();
    return;
  }
  if (!d.positions.length && !d.missing.length) {
    el.innerHTML = head + `<div class="pf-msg">${L("Noch keine Positionen. Öffne einen Titel und trag über die Aktentasche 💼 Stückzahl und Einstandskurs ein.",
      "No positions yet. Open a symbol and add quantity and cost with the briefcase 💼.")}</div>`;
    bindPf();
    return;
  }
  const hist = d.history || [];
  const now = hist.length ? hist[hist.length - 1][1] : d.total;
  const perf = PF_PERIODS.map(([key, label]) => {
    const day = periodStart(key), base = valueAt(hist, day);
    const partial = base != null && d.fullFrom && day < d.fullFrom;
    return { key, label, base, abs: base != null ? now - base : null, rel: base ? (now / base - 1) * 100 : null, partial };
  });
  const anyPartial = perf.some((p) => p.partial);
  const tile = (k, v, sub, cls = "") => `<div class="stat"><div class="k">${k}</div><div class="v ${cls}">${v}</div>${sub ? `<div class="muted small">${sub}</div>` : ""}</div>`;

  const summary = `<div class="stats pf-stats">
      ${tile(L("Gesamtwert", "Total value"), eur(d.total))}
      ${tile(L("Einstand", "Cost basis"), eur(d.cost))}
      ${tile(L("Gewinn/Verlust", "Gain/loss"), signedEur(d.pnl), pct(d.pnlPct), tone(d.pnl))}
      ${tile(L("Heute", "Today"), signedEur(d.dayChange), pct(d.dayChangePct), tone(d.dayChange))}
    </div>`;
  const perfHtml = `<h2 class="pf-h">${L("Performance", "Performance")}</h2>
    <div class="stats pf-perf">${perf.map((p) => `<button type="button" class="stat pf-period" data-pfrange="${p.key}" aria-pressed="${p.key === pf.range}">
        <div class="k">${p.label}${p.partial ? " *" : ""}</div>
        <div class="v ${tone(p.rel)}">${p.rel == null ? "–" : pct(p.rel)}</div>
        <div class="muted small">${p.abs == null ? "&nbsp;" : signedEur(p.abs)}</div></button>`).join("")}</div>
    <div class="pf-chart-wrap" id="pfChartWrap"><div class="pf-chart" id="pfChart" role="img" aria-label="${L("Depotwert im Zeitverlauf", "Portfolio value over time")}"></div>
      <div class="pf-zoom-hint" aria-hidden="true">${L("Klicken, um mit Mausrad oder Fingern zu zoomen", "Click to zoom with the mouse wheel or fingers")}</div></div>
    <p class="muted small">${L("Wertentwicklung der heutigen Positionen mit den heutigen Stückzahlen (Käufe und Verkäufe im Zeitraum sind nicht berücksichtigt), Kurse je Tag zum damaligen Wechselkurs in Euro.",
      "Performance of today’s positions at today’s quantities (buys and sells during the period are not included), daily prices converted to euros at the rate of the day.")}${anyPartial ? " " + L(`* Nicht alle Titel haben Kurse so weit zurück (vollständig ab ${fmtDay(d.fullFrom)}); davor zählt ihr erster Kurs.`,
      `* Not all symbols have prices that far back (complete from ${fmtDay(d.fullFrom)}); before that their first price counts.`) : ""}</p>`;

  const rows = d.positions;
  const groups = [
    [L("Assetklasse", "Asset class"), slices(rows, (r) => r.cls, (k) => PF_CLASS_SLOT[k] || 0), grp],
  ];
  const stocks = rows.filter((r) => r.cls === "Aktien");
  if (stocks.length && new Set(stocks.map((r) => r.sub || "")).size > 1)
    groups.push([L("Aktien nach Sektor", "Stocks by sector"), slices(stocks, (r) => r.sub || L("Ohne Sektor", "No sector")), grp]);
  if (new Set(rows.map((r) => r.currency)).size > 1)
    groups.push([L("Handelswährung", "Trading currency"), slices(rows, (r) => r.currency || "?"), (k) => k]);
  const alloc = `<h2 class="pf-h">${L("Aufteilung", "Allocation")}</h2><div class="pf-alloc">${groups.map(([title, sl, name]) => {
    const sum = sl.reduce((s, x) => s + x.v, 0) || 1;
    return `<div class="pf-alloc-box"><div class="k muted small">${title}</div>
      <div class="pf-bar" role="img" aria-label="${esc(title)}">${sl.map((x) => `<span class="pf-s${x.slot}" style="flex-grow:${x.v / sum}" title="${esc(name(x.k))}: ${num(x.v / sum * 100, 1)} %"></span>`).join("")}</div>
      <table class="pf-legend">${sl.map((x) => `<tr><td><i class="pf-s${x.slot}"></i>${esc(name(x.k))}</td><td>${num(x.v / sum * 100, 1)}${L(" %", "%")}</td><td class="muted">${eur(x.v, 0)}</td></tr>`).join("")}</table></div>`;
  }).join("")}</div>`;

  const table = `<div id="pfTableSec">${tableSecHtml(d)}</div>`;

  el.innerHTML = head + summary + perfHtml + alloc + table +
    (pf.error ? `<p class="small down">${L("Aktualisieren fehlgeschlagen", "Update failed")}: ${esc(pf.error)}</p>` : "") +
    `<p class="muted small foot">${L("Kurse von Yahoo Finance, je nach Börse bis zu 15 Min. verzögert. Kein Anlagerat.", "Prices from Yahoo Finance, delayed up to 15 min depending on the exchange. Not investment advice.")}</p>`;
  bindPf();
  drawPfChart(hist);
}

// ---------- Positionstabelle: sortiert nach Kategorie (mit Zwischensummen), Wert, Name, Änderung oder Gewinn/Verlust.
// Die Änderung zeigt wahlweise heute, 7 Tage oder 1 Monat (pf.chg); 7 Tage und 1 Monat rechnet der Server (perf).

const PF_CHG = [["1D", L("Heute", "Today")], ["1W", L("7 Tage", "7 days")], ["1M", L("1 Monat", "1 month")]];
const chgLabel = (k = pf.chg) => (PF_CHG.find((x) => x[0] === k) || PF_CHG[0])[1];
// [Prozent, Euro] einer Position im Zeitraum k; [null, null], wenn unbekannt (z. B. Titel jünger als der Zeitraum)
function chgOf(r, k = pf.chg) {
  if (k === "1D") return [r.changePct, r.dayChange];
  const p = r.perf?.[k];
  return p ? [p.pct, p.abs] : [null, null];
}
// Summe mehrerer Positionen: Euro addiert, Prozent auf den Wert zu Beginn (nur Positionen mit bekannter Änderung)
function chgSum(rows, k = pf.chg) {
  const known = rows.map((r) => [r, chgOf(r, k)]).filter(([, c]) => c[1] != null);
  if (!known.length) return [null, null];
  const abs = known.reduce((s, [, c]) => s + c[1], 0), base = known.reduce((s, [r]) => s + r.value, 0) - abs;
  return [base ? abs / base * 100 : null, abs];
}

const PF_SORTS = [["cat", L("Kategorie", "Category")], ["value", L("Wert", "Value")], ["name", L("Name", "Name")],
  ["day", null], ["pnl", L("Gewinn/Verlust", "Gain/loss")]]; // day: Beschriftung = gewählter Zeitraum
const PF_SORT_FN = {
  value: (a, b) => b.value - a.value,
  name: (a, b) => dsym(a.symbol).localeCompare(dsym(b.symbol), LOCALE),
  day: (a, b) => (chgOf(b)[0] ?? -Infinity) - (chgOf(a)[0] ?? -Infinity),
  pnl: (a, b) => (b.pnlPct ?? -Infinity) - (a.pnlPct ?? -Infinity),
};

function posRowHtml(r) {
  return `<tr data-pfsym="${esc(r.symbol)}" tabindex="0">
    <td><b>${esc(dsym(r.symbol))}</b> <span class="muted">${esc(r.name)}</span><div class="muted small">${esc(grp(r.cls))}${r.sub ? " · " + esc(grp(r.sub)) : ""}</div></td>
    <td>${fmtQty(r.qty)}</td>
    <td>${eur(r.cost, decimals(r.cost, r.type))}${r.entryCurrency && r.entryCurrency !== PF_CUR ? ` <span class="muted small">(${price(r.entry, r.type)} ${esc(r.entryCurrency)})</span>` : ""}<div class="muted small">${eur(r.costValue)}</div></td>
    <td>${eur(r.price, decimals(r.price, r.type))}</td><td><b>${eur(r.value)}</b></td><td>${num(r.weight, 1)}${L(" %", "%")}</td>
    ${chgCell(chgOf(r))}
    <td class="${tone(r.pnl)}">${signedEur(r.pnl)}<div class="small">${pct(r.pnlPct)}</div></td></tr>`;
}
// Zwischensumme einer Kategorie (Farbe wie in der Aufteilung)
function catRowHtml(cls, rows) {
  const sum = (k) => rows.reduce((s, r) => s + (r[k] || 0), 0);
  const value = sum("value"), cost = sum("costValue"), pnl = value - cost;
  return `<tr class="pf-cat"><td><i class="pf-s${PF_CLASS_SLOT[cls] || 0}"></i>${esc(grp(cls))} <span class="muted">${rows.length}</span></td>
    <td></td><td class="muted">${eur(cost)}</td><td></td><td>${eur(value)}</td><td>${num(sum("weight"), 1)}${L(" %", "%")}</td>
    ${chgCell(chgSum(rows))}
    <td class="${tone(pnl)}">${signedEur(pnl)}<div class="small">${pct(cost ? (value / cost - 1) * 100 : null)}</div></td></tr>`;
}
const chgCell = ([p, abs]) => `<td class="${tone(abs ?? p)}">${pct(p)}${abs != null ? `<div class="small">${signedEur(abs)}</div>` : ""}</td>`;
function tableSecHtml(d) {
  const seg = (label, attr, items, cur) => `<div class="seg" role="group" aria-label="${label}">${items.map(([k, t]) =>
    `<button type="button" ${attr}="${k}" aria-pressed="${k === cur}">${t ?? chgLabel()}</button>`).join("")}</div>`;
  return `<div class="pf-table-head"><h2 class="pf-h">${L("Positionen", "Positions")}</h2>
      ${seg(L("Änderung im Zeitraum", "Change over"), "data-pfchg", PF_CHG, pf.chg)}
      ${seg(L("Positionen sortieren", "Sort positions"), "data-pfsort", PF_SORTS, pf.sort)}
      <button type="button" class="btn small" data-pfexport title="${L("Positionen als CSV-Datei (Excel, Numbers, Google Sheets)", "Positions as a CSV file (Excel, Numbers, Google Sheets)")}">⤓ ${L("Export (CSV)", "Export (CSV)")}</button></div>
    <div class="pf-table-wrap" id="pfTable">${tableHtml(d)}</div>`;
}
function tableHtml(d) {
  let body;
  if (pf.sort === "cat") { // Kategorien nach Wert, darin die Positionen nach Wert
    const by = new Map();
    for (const r of d.positions) { if (!by.has(r.cls)) by.set(r.cls, []); by.get(r.cls).push(r); }
    body = [...by].map(([cls, rows]) => [cls, rows, rows.reduce((s, r) => s + r.value, 0)]).sort((a, b) => b[2] - a[2])
      .map(([cls, rows]) => catRowHtml(cls, rows) + rows.sort(PF_SORT_FN.value).map(posRowHtml).join("")).join("");
  } else body = [...d.positions].sort(PF_SORT_FN[pf.sort] || PF_SORT_FN.value).map(posRowHtml).join("");
  return `<table class="pf-table">
    <thead><tr><th>${L("Titel", "Symbol")}</th><th>${L("Stück", "Qty")}</th><th>${L("Einstand", "Cost")}</th><th>${L("Kurs", "Price")}</th><th>${L("Wert", "Value")}</th><th>${L("Anteil", "Weight")}</th><th>${chgLabel()}</th><th>${L("Gewinn/Verlust", "Gain/loss")}</th></tr></thead>
    <tbody>${body}
    ${d.missing.map((m) => `<tr data-pfsym="${esc(m.symbol)}" tabindex="0"><td><b>${esc(dsym(m.symbol))}</b> <span class="muted">${esc(m.name)}</span></td><td colspan="7" class="down small">${L("Kein Kurs", "No price")}: ${esc(m.error)}</td></tr>`).join("")}
    </tbody></table>`;
}

function bindPf() {
  $("pfBack").onclick = () => document.body.classList.remove("show-main");
  $("pf").onclick = (e) => {
    if (e.target.closest("[data-pfexport]")) return exportPortfolio();
    const so = e.target.closest("[data-pfsort]");
    if (so) {
      pf.sort = so.dataset.pfsort;
      store.set("pfSort", pf.sort);
      $("pf").querySelectorAll("[data-pfsort]").forEach((b) => b.setAttribute("aria-pressed", b === so));
      $("pfTable").innerHTML = tableHtml(pf.data); // nur die Tabelle – der Chart bleibt, wie er ist
      return;
    }
    const c = e.target.closest("[data-pfchg]");
    if (c) {
      pf.chg = c.dataset.pfchg;
      store.set("pfChg", pf.chg);
      $("pfTableSec").innerHTML = tableSecHtml(pf.data); // Spalte, Zwischensummen und Sortier-Knopf heißen wie der Zeitraum
      return;
    }
    const r = e.target.closest("[data-pfrange]");
    if (r) {
      pf.range = r.dataset.pfrange;
      store.set("pfRange", pf.range);
      $("pf").querySelectorAll("[data-pfrange]").forEach((b) => b.setAttribute("aria-pressed", b === r));
      return fitPfRange();
    }
    const row = e.target.closest("[data-pfsym]");
    if (row) { const s = row.dataset.pfsym; openSymbol(favOf(s) || findItem(s) || { symbol: s, name: s }); }
  };
  $("pf").onkeydown = (e) => { if (e.key === "Enter" && e.target.matches("[data-pfsym]")) e.target.click(); };
}
const findItem = (sym) => state.lists.flatMap((l) => l.items).find((i) => i.symbol === sym);

// ---------- Wertverlauf (eigenes Lightweight-Chart, eine Fläche)

function drawPfChart(hist) {
  const box = $("pfChart");
  if (pf.chart) { pf.chart.remove(); pf.chart = null; }
  if (!box || hist.length < 2) return;
  const c = chartColors();
  pf.chart = LightweightCharts.createChart(box, {
    autoSize: true,
    layout: { background: { type: "solid", color: "transparent" }, textColor: c.text, fontSize: 11 },
    grid: { vertLines: { visible: false }, horzLines: { color: c.grid } },
    rightPriceScale: { borderColor: c.line, scaleMargins: { top: 0.1, bottom: 0.05 } },
    timeScale: { borderColor: c.line, fixLeftEdge: true, fixRightEdge: true },
    localization: { locale: LOCALE, priceFormatter: (v) => eur(v, 0) },
    // Mausrad und Zwei-Finger-Zoom erst nach einem Klick in den Chart (pfZoom) – sonst fängt der Chart das Scrollen der Seite ab
    handleScroll: { vertTouchDrag: false, mouseWheel: false }, handleScale: { axisPressedMouseMove: false, mouseWheel: false, pinch: false },
  });
  pf.series = pf.chart.addAreaSeries({
    lineColor: c.accent, lineWidth: 2, topColor: c.accent + "38", bottomColor: c.accent + "05",
    priceLineVisible: false, lastValueVisible: true,
  });
  pf.series.setData(hist.map(([t, v]) => ({ time: t, value: v })));
  fitPfRange();
  bindPfZoom();
}
// Zoomen per Mausrad/Fingern an- und ausschalten: an mit Klick in den Chart, aus beim Verlassen oder Klick daneben
function pfZoom(on) {
  const w = $("pfChartWrap");
  if (!pf.chart || !w || w.classList.contains("zoom") === on) return;
  w.classList.toggle("zoom", on);
  pf.chart.applyOptions({ handleScroll: { mouseWheel: on }, handleScale: { mouseWheel: on, pinch: on } });
}
function bindPfZoom() {
  const w = $("pfChartWrap");
  if (!w) return;
  w.classList.remove("zoom"); // neuer Chart (Aktualisierung, Design) startet ohne Mausrad-Zoom
  if (w.dataset.zoomBound) return;
  w.dataset.zoomBound = "1";
  w.addEventListener("click", () => pfZoom(true));
  w.addEventListener("mouseleave", () => pfZoom(false));
}
document.addEventListener("pointerdown", (e) => { if (pf.chart && !e.target.closest("#pfChartWrap")) pfZoom(false); });

function fitPfRange() {
  if (!pf.chart || !pf.data?.history?.length) return;
  const hist = pf.data.history, from = periodStart(pf.range);
  const first = hist[0][0];
  pf.chart.timeScale().setVisibleRange({ from: from < first ? first : from, to: hist[hist.length - 1][0] });
}
function pfApplyTheme() { if (pfOpen() && pf.data) drawPfChart(pf.data.history || []); }

// ---------- Export als CSV: eine Zeile je Position (Reihenfolge wie in der Tabelle), am Ende die Summe.
// Deutsch: Semikolon und Dezimalkomma (so öffnet Excel die Datei direkt in Spalten), Englisch: Komma und Punkt.
// Zahlen ohne Tausenderpunkte und ungerundet bis auf 6 Stellen, damit sich damit weiterrechnen lässt.

function exportPortfolio() {
  const d = pf.data;
  if (!d || !d.positions.length) return toast(L("Keine Positionen zum Exportieren", "No positions to export"));
  const de = LANG === "de", sep = de ? ";" : ",";
  const n = (v, dec = 6) => (v == null || !isFinite(v) ? "" : String(+v.toFixed(dec)).replace(".", de ? "," : "."));
  const cell = (v) => { const t = String(v ?? ""); return t.includes(sep) || /["\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const head = [L("Symbol", "Symbol"), L("Name", "Name"), L("Kategorie", "Category"), L("Sektor", "Sector"), L("Handelswährung", "Trading currency"),
    L("Stück", "Quantity"), L("Einstand je Stück (eingetragen)", "Cost per share (as entered)"), L("Währung Einstand", "Cost currency"),
    L("Einstand je Stück EUR", "Cost per share EUR"), L("Einstand gesamt EUR", "Total cost EUR"), L("Kurs EUR", "Price EUR"), L("Wert EUR", "Value EUR"),
    L("Anteil %", "Weight %"), ...PF_CHG.flatMap(([k, t]) => [`${t} %`, `${t} EUR`]), L("Gewinn/Verlust EUR", "Gain/loss EUR"), L("Gewinn/Verlust %", "Gain/loss %")];
  const sorted = pf.sort === "cat"
    ? [...d.positions].sort((a, b) => catValue(d, b.cls) - catValue(d, a.cls) || a.cls.localeCompare(b.cls) || b.value - a.value)
    : [...d.positions].sort(PF_SORT_FN[pf.sort] || PF_SORT_FN.value);
  const rows = sorted.map((r) => [dsym(r.symbol), r.name, grp(r.cls), r.sub ? grp(r.sub) : "", r.currency, n(r.qty),
    n(r.entry), r.entryCurrency || "", n(r.cost), n(r.costValue, 2), n(r.price), n(r.value, 2), n(r.weight, 2),
    ...PF_CHG.flatMap(([k]) => chgOf(r, k).map((v) => n(v, 2))), n(r.pnl, 2), n(r.pnlPct, 2)]);
  rows.push([L("Summe", "Total"), "", "", "", PF_CUR, "", "", "", "", n(d.cost, 2), "", n(d.total, 2), n(100, 2),
    n(d.dayChangePct, 2), n(d.dayChange, 2), ...PF_CHG.slice(1).flatMap(([k]) => chgSum(d.positions, k).map((v) => n(v, 2))), n(d.pnl, 2), n(d.pnlPct, 2)]);
  for (const m of d.missing) rows.push([dsym(m.symbol), m.name, "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", L("Kein Kurs: ", "No price: ") + m.error]);
  const csv = "\ufeff" + [head, ...rows].map((r) => r.map(cell).join(sep)).join("\r\n") + "\r\n"; // BOM: Excel erkennt UTF-8 (€, Umlaute)
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `${L("depot", "portfolio")}-${isoDay(new Date())}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(L(`Exportiert: ${d.positions.length} Positionen`, `Exported: ${d.positions.length} positions`));
}
const catValue = (d, cls) => d.positions.reduce((s, r) => s + (r.cls === cls ? r.value : 0), 0);

// Positionen geändert (positions.js) → Knopf und offene Übersicht nachziehen
function pfPositionsChanged() {
  renderPfEntry();
  if (pfOpen()) loadPortfolio(true);
  else if (Object.keys(posState.map).length) loadPortfolio();
}
