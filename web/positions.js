"use strict";
// Positionen: Stückzahl und Einstandskurs je Titel (Aktentasche neben der Glocke). Einstand als gepunktete Linie im
// Chart, Wert und Gewinn/Verlust unter dem Titel, Gewinn/Verlust in % in der Watchlist.
// Einstandskurs wahlweise in der Handelswährung des Titels oder in Euro (wie im Depot-Auszug), gespeichert mit seiner
// Währung. Handelswährung: in der Euro-Ansicht zum heutigen Kurs umgerechnet, also ohne Währungseffekt. Euro: in der
// Euro-Ansicht unverändert, der Gewinn/Verlust enthält den Währungseffekt; in der Originalansicht zum heutigen Kurs
// in die Handelswährung umgerechnet (Kurse aus posState.fx).

const POS_EUR = "EUR";
const posState = { map: {}, fx: {} }; // fx: Symbol → Faktor Handelswährung → Euro (für Euro-Positionen in der Originalansicht)
let posLine = null;
const POS_COLOR = "#787b86";
const posOf = (sym) => posState.map[sym];
const fmtQty = (v) => v.toLocaleString(LOCALE, { maximumFractionDigits: 4 });

async function loadPositions() {
  try { setPositions((await api("api/positions")).positions); } catch (e) { /* ohne Positionen weiter */ }
}
function setPositions(map) {
  posState.map = map && typeof map === "object" ? map : {};
  posRender();
  loadPosFx();
  emit("positions"); // Depot-Übersicht (portfolio.js)
}
function posRender() {
  renderList();
  if (state.current) { renderPosHead(); drawPosLine(); }
}

// Handelswährung eines Titels (aus Chart oder Kursliste; null, solange unbekannt)
function origCcy(sym) {
  const d = chartData && chartData.symbol === sym ? chartData : null, q = state.quotes[sym];
  return d ? d.origCurrency || d.currency || null : q ? q.origCurrency || q.currency || null : null;
}
// Einstand in Euro bei einem Titel, der nicht in Euro gehandelt wird
const isEurPos = (sym, p) => p.currency === POS_EUR && origCcy(sym) !== POS_EUR;

// Wechselkurse Handelswährung → Euro für Euro-Positionen, wenn die Kurse in Originalwährung angezeigt werden
on("currency", () => loadPosFx());
on("head", (px, ccy) => renderPosHead(px, ccy));
on("series", () => drawPosLine());
async function loadPosFx() {
  if (settings.cur === POS_EUR) return;
  const syms = Object.keys(posState.map).filter((s) => posState.map[s].currency === POS_EUR);
  if (!syms.length) return;
  try {
    const d = await api("api/quotes?symbols=" + encodeURIComponent(syms.join(",")) + "&cur=" + POS_EUR);
    for (const q of d.quotes || []) if (q && q.symbol) posState.fx[q.symbol] = q.origCurrency ? q.fx : q.currency === POS_EUR ? 1 : null;
    posRender();
  } catch (e) { /* ohne Kurs bleibt der Einstand in Euro offen */ }
}

// Einstand je Stück in der angezeigten Währung; fx = Faktor Handelswährung → angezeigte Währung. null = noch unbekannt
function posCost(sym, p, fx) {
  if (!isEurPos(sym, p)) return p.price * fx;
  if (settings.cur === POS_EUR) return p.price;
  const r = posState.fx[sym];
  return r ? p.price / r : null;
}
const posPriceTxt = (p, type) => `${price(p.price, type)}${p.currency ? " " + esc(p.currency) : ""}`;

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
  const cost = posCost(cur.symbol, p, d ? chartFx() : q.fx || 1);
  let txt = `💼 ${fmtQty(p.qty)} ${L("Stk.", "sh.")} · ${L("Einstand", "Cost")} ${cost == null ? posPriceTxt(p, cur.type) : price(cost, cur.type)}`;
  if (isEurPos(cur.symbol, p) && settings.cur !== POS_EUR) txt += ` <span class="muted">(${posPriceTxt(p, cur.type)})</span>`;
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
  const cost = p && posCost(state.current.symbol, p, chartFx());
  if (!mainSeries || !cost) return;
  posLine = mainSeries.createPriceLine({ price: cost, color: POS_COLOR, lineWidth: 1, lineStyle: 1, axisLabelVisible: true, title: L("Einstand", "Cost") });
}

// ---------- Watchlist: Gewinn/Verlust in % neben dem Symbol (aus rowHtml in list.js)

function posBadge(sym, q) {
  const p = posOf(sym);
  if (!p || !q || q.price == null) return "";
  const cost = posCost(sym, p, q.fx || 1);
  if (!cost) return "";
  const pc = (q.price / cost - 1) * 100;
  return ` <span class="pos-badge ${tone(pc)}" title="${L("Position", "Position")}: ${fmtQty(p.qty)} ${L("Stk.", "sh.")} · ${L("Einstand", "Cost")} ${posPriceTxt(p)}">💼 ${pct(pc)}</span>`;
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
  // Kurs in Handelswährung und in Euro (für die Wahl der Einstandswährung)
  const get = (c) => api("api/quotes?symbols=" + encodeURIComponent(cur.symbol) + c).then((d) => d.quotes[0]).catch(() => null);
  const [q, qe] = await Promise.all([get(""), get("&cur=" + POS_EUR)]);
  if (state.current !== cur || m.hidden) return;
  // Handelswährung: die Sammelabfrage ohne Umrechnung liefert sie nicht immer, die Euro-Abfrage schon
  const ccy = q?.currency || qe?.origCurrency || qe?.currency || origCcy(cur.symbol) || "";
  const now = q && q.price != null ? q.price : null, p = posOf(cur.symbol);
  const eurNow = qe && qe.currency === POS_EUR && qe.price != null ? qe.price : null;
  // Wählbar: Handelswährung und Euro (wenn sie sich unterscheiden und der Wechselkurs bekannt ist)
  const canEur = ccy && ccy !== POS_EUR && eurNow != null;
  // Vorauswahl: gespeicherte Währung, bei neuen Positionen Euro, wenn die Kurse in Euro angezeigt werden
  let sel = p ? (p.currency === POS_EUR && ccy !== POS_EUR ? POS_EUR : ccy) : canEur && settings.cur === POS_EUR ? POS_EUR : ccy;
  const nowIn = (c) => (c === POS_EUR && ccy !== POS_EUR ? eurNow : now);
  const fmtIn = (v) => (v == null ? "" : +(+v).toFixed(decimals(+v || 1, cur.type)));
  const start = p ? p.price : nowIn(sel);
  m.innerHTML = `<form id="posForm" class="alert-form">
      <strong>💼 ${L("Position", "Position")} · ${esc(dsym(cur.symbol))}</strong>
      <span class="muted small">${now == null ? L("Aktueller Kurs unbekannt", "Current price unknown") : `${L("Aktuell", "Now")} ${price(now, cur.type)} ${esc(ccy)}${canEur ? ` · ${price(eurNow, cur.type)} ${POS_EUR}` : ""}`}</span>
      <label>${L("Stückzahl", "Quantity")}<input name="qty" type="number" inputmode="decimal" min="0" step="any" required value="${p ? p.qty : ""}"></label>
      ${canEur ? `<div class="seg pos-ccy" role="group" aria-label="${L("Währung des Einstandskurses", "Currency of the cost")}">
        <button type="button" data-pccy="${esc(ccy)}">${esc(ccy)}</button><button type="button" data-pccy="${POS_EUR}">Euro (€)</button></div>` : ""}
      <label><span data-plabel></span><input name="price" type="number" inputmode="decimal" min="0" step="any" required value="${fmtIn(start)}"></label>
      <button class="ok" type="submit">${L("Speichern", "Save")}</button>
      ${p ? `<button type="button" class="danger" data-premove>${L("Position entfernen", "Remove position")}</button>` : ""}
      <p class="muted small" data-pnote></p>
    </form>`;
  const showCcy = () => {
    m.querySelector("[data-plabel]").textContent = `${L("Einstandskurs je Stück", "Cost per share")}${sel ? ` (${sel})` : ""}`;
    m.querySelectorAll("[data-pccy]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.pccy === sel));
    const note = m.querySelector("[data-pnote]");
    note.textContent = !canEur ? (settings.cur && ccy && settings.cur !== ccy
        ? L(`Einstandskurs in ${ccy}, der Handelswährung. In der ${settings.cur}-Ansicht wird er zum heutigen Kurs umgerechnet (ohne Währungsgewinn/-verlust).`,
          `Cost in ${ccy}, the trading currency. In the ${settings.cur} view it is converted at today’s rate (no currency gain/loss).`) : "")
      : sel === POS_EUR
        ? L(`Einstand in Euro, wie im Depot. In der Euro-Ansicht enthält der Gewinn/Verlust den Währungseffekt; in ${ccy} wird der Einstand zum heutigen Kurs umgerechnet.`,
          `Cost in euros, as in your brokerage account. In the euro view the gain/loss includes the currency effect; in ${ccy} the cost is converted at today’s rate.`)
        : L(`Einstand in ${ccy}, der Handelswährung. In der Euro-Ansicht wird er zum heutigen Kurs umgerechnet (ohne Währungsgewinn/-verlust).`,
          `Cost in ${ccy}, the trading currency. In the euro view it is converted at today’s rate (no currency gain/loss).`);
    note.hidden = !note.textContent;
  };
  showCcy();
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
    send({ qty: parseFloat(form.elements.qty.value), price: parseFloat(form.elements.price.value), currency: sel }, L("Position gespeichert", "Position saved"));
  };
  m.onclick = (ev) => {
    if (ev.target.closest("[data-premove]")) return send({ remove: true }, L("Position entfernt", "Position removed"));
    const c = ev.target.closest("[data-pccy]");
    if (!c || c.dataset.pccy === sel) return;
    // Beim Umschalten den Kurs mitnehmen: noch unveränderter Vorschlag → aktueller Kurs in der neuen Währung
    const inp = form.elements.price, was = nowIn(sel);
    sel = c.dataset.pccy;
    if (!p && (inp.value === "" || +inp.value === +fmtIn(was))) inp.value = fmtIn(nowIn(sel));
    showCcy();
    inp.focus();
  };
  placeMenu(anchor);
  form.elements[p ? "price" : "qty"].focus();
});
