"use strict";
// Positionen: Stückzahl und Einstandskurs je Titel (Aktentasche neben der Glocke). Einstand als gepunktete Linie im
// Chart, Wert und Gewinn/Verlust unter dem Titel, Gewinn/Verlust in % in der Watchlist.
// Einstandskurs in Originalwährung des Titels (wie Zeichnungen und Alarme). In der Euro-Ansicht wird er zum heutigen
// Wechselkurs umgerechnet – der Gewinn/Verlust enthält also keinen Währungseffekt.

const posState = { map: {} };
let posLine = null;
const POS_COLOR = "#787b86";
const posOf = (sym) => posState.map[sym];
const fmtQty = (v) => v.toLocaleString(LOCALE, { maximumFractionDigits: 4 });

async function loadPositions() {
  try { setPositions((await api("api/positions")).positions); } catch (e) { /* ohne Positionen weiter */ }
}
function setPositions(map) {
  posState.map = map && typeof map === "object" ? map : {};
  if (typeof renderList === "function") renderList();
  if (state.current) { renderPosHead(); drawPosLine(); }
}

// Faktor Originalwährung → angezeigte Währung (1, wenn nicht umgerechnet wird)
const chartFx = () => (chartData?.fx ? lastCandles[lastCandles.length - 1]?.fx || 1 : 1);

// ---------- Kopf der Detailansicht (aus renderHead in detail.js)

function renderPosHead(px, ccy) {
  const cur = state.current, el = $("vPosInfo"), b = $("vPos");
  if (!cur || !el) return;
  const p = posOf(cur.symbol);
  b.classList.toggle("on", !!p);
  b.title = p ? L("Position bearbeiten", "Edit position") : L("Position eintragen (Stückzahl, Einstandskurs)", "Add position (quantity, cost)");
  b.setAttribute("aria-label", b.title);
  if (!p) { el.hidden = true; return; }
  const d = chartData && chartData.symbol === cur.symbol ? chartData : null;
  const q = state.quotes[cur.symbol] || {};
  px = px ?? d?.price ?? q.price;
  ccy = ccy ?? (d?.currency || q.currency || "");
  const fx = d ? chartFx() : q.fx || 1, cost = p.price * fx;
  let txt = `💼 ${fmtQty(p.qty)} ${L("Stk.", "sh.")} · ${L("Einstand", "Cost")} ${price(cost, cur.type)}`;
  if (px != null && cost > 0) {
    const pnl = p.qty * (px - cost), pc = (px / cost - 1) * 100;
    txt += ` · ${L("Wert", "Value")} ${money(p.qty * px, ccy, cur.type)} · <span class="${tone(pnl)}">${pnl >= 0 ? "+" : "−"}${money(Math.abs(pnl), ccy, cur.type)} (${pct(pc)})</span>`;
  }
  el.innerHTML = txt;
  el.hidden = false;
}

// ---------- Linie im Chart (nach jedem buildSeries neu, siehe chart.js)

function drawPosLine() {
  if (posLine) { try { mainSeries?.removePriceLine(posLine); } catch (e) {} posLine = null; }
  const p = state.current && posOf(state.current.symbol);
  if (!mainSeries || !p) return;
  posLine = mainSeries.createPriceLine({ price: p.price * chartFx(), color: POS_COLOR, lineWidth: 1, lineStyle: 1, axisLabelVisible: true, title: L("Einstand", "Cost") });
}

// ---------- Watchlist: Gewinn/Verlust in % neben dem Symbol (aus rowHtml in list.js)

function posBadge(sym, q) {
  const p = posOf(sym);
  if (!p || !q || q.price == null) return "";
  const pc = (q.price / (p.price * (q.fx || 1)) - 1) * 100;
  return ` <span class="pos-badge ${tone(pc)}" title="${L("Position", "Position")}: ${fmtQty(p.qty)} ${L("Stk.", "sh.")} · ${L("Einstand", "Cost")} ${price(p.price)}">💼 ${pct(pc)}</span>`;
}

// ---------- Formular

$("vPos").addEventListener("click", async (e) => {
  e.stopPropagation();
  const cur = state.current, anchor = $("vPos");
  if (!cur) return;
  const m = $("menu");
  m.innerHTML = `<div class="menu-head">${L("Kurs wird geladen …", "Loading price …")}</div>`;
  m.onclick = null;
  placeMenu(anchor);
  let q = null;
  try { q = (await api("api/quotes?symbols=" + encodeURIComponent(cur.symbol))).quotes[0]; } catch (err) {}
  if (state.current !== cur || m.hidden) return;
  const now = q && q.price != null ? q.price : null, ccy = (q && q.currency) || "", p = posOf(cur.symbol);
  const start = p ? p.price : now;
  m.innerHTML = `<form id="posForm" class="alert-form">
      <strong>💼 ${L("Position", "Position")} · ${esc(dsym(cur.symbol))}</strong>
      <span class="muted small">${now == null ? L("Aktueller Kurs unbekannt", "Current price unknown") : `${L("Aktuell", "Now")} ${price(now, cur.type)} ${esc(ccy)}`}</span>
      <label>${L("Stückzahl", "Quantity")}<input name="qty" type="number" inputmode="decimal" min="0" step="any" required value="${p ? p.qty : ""}"></label>
      <label>${L("Einstandskurs je Stück", "Cost per share")}${ccy ? ` (${esc(ccy)})` : ""}<input name="price" type="number" inputmode="decimal" min="0" step="any" required
        value="${start == null ? "" : +(+start).toFixed(decimals(+start || 1, cur.type))}"></label>
      <button class="ok" type="submit">${L("Speichern", "Save")}</button>
      ${p ? `<button type="button" class="danger" data-premove>${L("Position entfernen", "Remove position")}</button>` : ""}
      ${settings.cur && ccy && settings.cur !== ccy ? `<p class="muted small">${L(`Einstandskurs in ${esc(ccy)}, der Handelswährung. In der ${esc(settings.cur)}-Ansicht wird er zum heutigen Kurs umgerechnet (ohne Währungsgewinn/-verlust).`,
        `Cost in ${esc(ccy)}, the trading currency. In the ${esc(settings.cur)} view it is converted at today’s rate (no currency gain/loss).`)}</p>` : ""}
    </form>`;
  const form = $("posForm");
  const send = async (body, msg) => {
    try {
      setPositions((await api("api/positions", { symbol: cur.symbol, ...body })).positions);
      toast(msg);
      closeMenu();
    } catch (err) { toast(err.message); }
  };
  form.onsubmit = (ev) => {
    ev.preventDefault();
    send({ qty: parseFloat(form.elements.qty.value), price: parseFloat(form.elements.price.value), currency: ccy }, L("Position gespeichert", "Position saved"));
  };
  m.onclick = (ev) => { if (ev.target.closest("[data-premove]")) send({ remove: true }, L("Position entfernt", "Position removed")); };
  placeMenu(anchor);
  form.elements[p ? "price" : "qty"].focus();
});
