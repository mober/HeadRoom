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

const pf = { data: store.get("pfSnap", null), loading: false, error: "", range: store.get("pfRange", "1J"), chart: null, series: null, timer: null };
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
    <div class="pf-chart-wrap"><div class="pf-chart" id="pfChart" role="img" aria-label="${L("Depotwert im Zeitverlauf", "Portfolio value over time")}"></div></div>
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

  const table = `<h2 class="pf-h">${L("Positionen", "Positions")}</h2>
    <div class="pf-table-wrap"><table class="pf-table">
      <thead><tr><th>${L("Titel", "Symbol")}</th><th>${L("Stück", "Qty")}</th><th>${L("Einstand", "Cost")}</th><th>${L("Kurs", "Price")}</th><th>${L("Wert", "Value")}</th><th>${L("Anteil", "Weight")}</th><th>${L("Heute", "Today")}</th><th>${L("Gewinn/Verlust", "Gain/loss")}</th></tr></thead>
      <tbody>${rows.map((r) => `<tr data-pfsym="${esc(r.symbol)}" tabindex="0">
        <td><b>${esc(dsym(r.symbol))}</b> <span class="muted">${esc(r.name)}</span><div class="muted small">${esc(grp(r.cls))}${r.sub ? " · " + esc(grp(r.sub)) : ""}</div></td>
        <td>${fmtQty(r.qty)}</td>
        <td>${eur(r.cost, decimals(r.cost, r.type))}${r.entryCurrency && r.entryCurrency !== PF_CUR ? ` <span class="muted small">(${price(r.entry, r.type)} ${esc(r.entryCurrency)})</span>` : ""}<div class="muted small">${eur(r.costValue)}</div></td>
        <td>${eur(r.price, decimals(r.price, r.type))}</td><td><b>${eur(r.value)}</b></td><td>${num(r.weight, 1)}${L(" %", "%")}</td>
        <td class="${tone(r.changePct)}">${pct(r.changePct)}</td>
        <td class="${tone(r.pnl)}">${signedEur(r.pnl)}<div class="small">${pct(r.pnlPct)}</div></td></tr>`).join("")}
      ${d.missing.map((m) => `<tr data-pfsym="${esc(m.symbol)}" tabindex="0"><td><b>${esc(dsym(m.symbol))}</b> <span class="muted">${esc(m.name)}</span></td><td colspan="7" class="down small">${L("Kein Kurs", "No price")}: ${esc(m.error)}</td></tr>`).join("")}
      </tbody></table></div>`;

  el.innerHTML = head + summary + perfHtml + alloc + table +
    (pf.error ? `<p class="small down">${L("Aktualisieren fehlgeschlagen", "Update failed")}: ${esc(pf.error)}</p>` : "") +
    `<p class="muted small foot">${L("Kurse von Yahoo Finance, je nach Börse bis zu 15 Min. verzögert. Kein Anlagerat.", "Prices from Yahoo Finance, delayed up to 15 min depending on the exchange. Not investment advice.")}</p>`;
  bindPf();
  drawPfChart(hist);
}

function bindPf() {
  $("pfBack").onclick = () => document.body.classList.remove("show-main");
  $("pf").onclick = (e) => {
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
    handleScroll: { vertTouchDrag: false }, handleScale: { axisPressedMouseMove: false },
  });
  pf.series = pf.chart.addAreaSeries({
    lineColor: c.accent, lineWidth: 2, topColor: c.accent + "38", bottomColor: c.accent + "05",
    priceLineVisible: false, lastValueVisible: true,
  });
  pf.series.setData(hist.map(([t, v]) => ({ time: t, value: v })));
  fitPfRange();
}
function fitPfRange() {
  if (!pf.chart || !pf.data?.history?.length) return;
  const hist = pf.data.history, from = periodStart(pf.range);
  const first = hist[0][0];
  pf.chart.timeScale().setVisibleRange({ from: from < first ? first : from, to: hist[hist.length - 1][0] });
}
function pfApplyTheme() { if (pfOpen() && pf.data) drawPfChart(pf.data.history || []); }

// Positionen geändert (positions.js) → Knopf und offene Übersicht nachziehen
function pfPositionsChanged() {
  renderPfEntry();
  if (pfOpen()) loadPortfolio(true);
  else if (Object.keys(posState.map).length) loadPortfolio();
}
