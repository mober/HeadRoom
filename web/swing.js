"use strict";
// Swingtrades (2–3 Tage, Long und Short): Setup-Scanner für die Watchlist und Trade-Planer mit Positionsgröße.
// Scanner: der Server prüft die Tageskerzen (headroom/scan.py) – Long: Ausbruch, Pullback im Aufwärtstrend, Squeeze;
// Short: Breakdown, Rally im Abwärtstrend, Squeeze unter dem MA50. Treffer stehen als Abzeichen in der Liste
// (Long grün, Short rot), im Reiter „Setups“ und unter dem Titel.
// Planer (Zielscheibe neben der Aktentasche): Richtung, Einstieg, Stop und Ziel → Stückzahl so, dass ein Stop höchstens
// settings.swing.risk % des Depots kostet. Vorschlag: Stop 1,5 × ATR(14) gegen die Richtung, Ziel 2 × Risiko in Richtung.

const SETUPS = {
  breakout: { side: "long", icon: "▲", name: L("Ausbruch", "Breakout"),
    tip: L("Schluss über dem Hoch der letzten 20 Tage, mit mindestens 1,5-fachem Volumen", "Close above the 20-day high on at least 1.5× average volume") },
  pullback: { side: "long", icon: "↻", name: "Pullback",
    tip: L("Aufwärtstrend (über steigendem MA50), RSI war unter 40, Schluss wieder über dem Vortageshoch", "Uptrend (above rising MA50), RSI dipped below 40, close back above the prior day’s high") },
  squeeze: { side: "long", icon: "◆", name: "Squeeze",
    tip: L("Bollinger-Bänder so eng wie selten im letzten halben Jahr, Kurs über dem MA50 – zum Beobachten, Einstieg erst beim Ausbruch",
      "Bollinger Bands tighter than almost anytime in the last six months, price above MA50 – watch it, enter on the breakout") },
  breakdown: { side: "short", icon: "▼", name: "Breakdown",
    tip: L("Short: Schluss unter dem Tief der letzten 20 Tage, mit mindestens 1,5-fachem Volumen", "Short: close below the 20-day low on at least 1.5× average volume") },
  rally: { side: "short", icon: "↺", name: "Rally",
    tip: L("Short: Abwärtstrend (unter fallendem MA50), RSI war über 60, Schluss wieder unter dem Vortagestief",
      "Short: downtrend (below falling MA50), RSI rose above 60, close back below the prior day’s low") },
  squeezeShort: { side: "short", icon: "◆", name: "Squeeze",
    tip: L("Short: Bollinger-Bänder so eng wie selten im letzten halben Jahr, Kurs unter dem MA50 – zum Beobachten, Einstieg erst beim Bruch nach unten",
      "Short: Bollinger Bands tighter than almost anytime in the last six months, price below MA50 – watch it, enter on the break lower") },
};
// Richtung für den Planer: Short nur, wenn alle Treffer Short sind
const sideOf = (sym) => { const s = setupsOf(sym); return s.length && s.every((k) => SETUPS[k]?.side === "short") ? "short" : "long"; };
const SETUP_FILTER = "Setups";
const STOP_ATR = 1.5, TARGET_R = 2;
const scanState = { map: {}, at: 0, key: "", busy: false };

// ---------------------------------------------------------------- Scanner

on("quotes", () => loadScan());
async function loadScan(force) {
  const syms = state.favs.map((f) => f.symbol), key = syms.join(",");
  if (!syms.length || scanState.busy || (!force && key === scanState.key && Date.now() - scanState.at < 10 * 60_000)) return;
  scanState.busy = true;
  try {
    const d = await api("api/scan?symbols=" + encodeURIComponent(key));
    scanState.map = Object.fromEntries(d.results.map((r) => [r.symbol, r]));
    scanState.at = Date.now();
    scanState.key = key;
    renderList();
    renderSwingHead();
  } catch (e) { /* nächster Versuch beim nächsten Takt */ }
  finally { scanState.busy = false; }
}
const setupsOf = (sym) => scanState.map[sym]?.setups || [];
const hasSetups = () => state.favs.some((f) => setupsOf(f.symbol).length);

function setupBadges(sym) {
  const r = scanState.map[sym];
  if (!r || !r.setups.length) return "";
  const prov = r.provisional ? L(" (vorläufig – Tageskerze noch offen)", " (provisional – daily candle still open)") : "";
  return r.setups.filter((k) => SETUPS[k]).map((k) => `<span class="setup-badge setup-${k} side-${SETUPS[k].side}${r.provisional ? " prov" : ""}" title="${esc(SETUPS[k].name + ": " + SETUPS[k].tip + prov)}">${SETUPS[k].icon} ${esc(SETUPS[k].name)}</span>`).join("");
}

// ---------------------------------------------------------------- Kennzahlen aus den Tageskerzen (daily, detail.js)

function atrOf(c, n = 14) {
  if (!c || c.length < n + 1) return null;
  let a = 0;
  for (let i = 1; i < c.length; i++) {
    const tr = Math.max(c[i].high - c[i].low, Math.abs(c[i].high - c[i - 1].close), Math.abs(c[i].low - c[i - 1].close));
    if (i <= n) { a += tr; if (i === n) a /= n; } else a = (a * (n - 1) + tr) / n;
  }
  return a;
}
// Vorschlag für Stop und Ziel ab einem Einstieg (in der angezeigten Währung); Short spiegelt beides um den Einstieg
function suggestLevels(entry, side = "long") {
  const atr = atrOf(daily);
  if (!atr || !entry) return null;
  const dir = side === "short" ? -1 : 1, stop = entry - dir * STOP_ATR * atr;
  return { atr, stop, target: entry + dir * TARGET_R * STOP_ATR * atr };
}

// ---------------------------------------------------------------- Zeile unter dem Titel

on("head", () => renderSwingHead());
on("daily", () => renderSwingHead());
function renderSwingHead() {
  const cur = state.current, el = $("vSwing");
  if (!cur || !el) return;
  const r = scanState.map[cur.symbol];
  if (!r || !r.setups.length) { el.hidden = true; return; }
  const px = chartData?.symbol === cur.symbol ? chartData.price : null, lv = suggestLevels(px, sideOf(cur.symbol)), t = cur.type;
  el.innerHTML = `${setupBadges(cur.symbol)}${r.provisional ? ` <span class="muted">${L("vorläufig", "provisional")}</span>` : ""}`
    + (lv ? ` · Stop ${price(lv.stop, t)} · ${L("Ziel", "Target")} ${price(lv.target, t)}` : "")
    + ` <button type="button" class="link-btn" data-plan>${L("Trade planen", "Plan trade")}</button>`;
  el.hidden = false;
}
$("vSwing").addEventListener("click", (e) => { if (e.target.closest("[data-plan]")) openPlanner($("vPlan")); });

// ---------------------------------------------------------------- Trade-Planer

$("vPlan").addEventListener("click", (e) => { e.stopPropagation(); openPlanner($("vPlan")); });

async function openPlanner(anchor) {
  const cur = state.current;
  if (!cur) return;
  const m = $("menu");
  m.innerHTML = `<div class="menu-head">${L("Kurs wird geladen …", "Loading price …")}</div>`;
  m.onclick = null;
  placeMenu(anchor);
  // Faktor angezeigte Währung → Euro (das Depot rechnet in Euro)
  let k = 1;
  const ccy = chartData?.currency || "";
  if (ccy !== "EUR") {
    try {
      const qe = (await api("api/quotes?symbols=" + encodeURIComponent(cur.symbol) + "&cur=EUR")).quotes[0];
      k = qe?.origCurrency ? qe.fx : qe?.currency === "EUR" ? 1 : null;
    } catch (err) { k = null; }
  }
  if (state.current !== cur || m.hidden) return;
  const px = chartData?.symbol === cur.symbol ? chartData.price : null, t = cur.type;
  let side = sideOf(cur.symbol);
  const lv = suggestLevels(px, side), sw = settings.swing;
  const fmt = (v) => (v == null ? "" : +(+v).toFixed(decimals(+v || 1, t)));
  const r = scanState.map[cur.symbol];
  m.innerHTML = `<form id="planForm" class="alert-form plan-form">
      <strong>🎯 ${L("Trade planen", "Plan trade")} · ${esc(dsym(cur.symbol))}</strong>
      <div class="seg pos-ccy plan-side" role="group" aria-label="${L("Richtung", "Direction")}">
        <button type="button" data-side="long" aria-pressed="${side === "long"}">Long ▲</button>
        <button type="button" data-side="short" aria-pressed="${side === "short"}">Short ▼</button>
      </div>
      ${r && r.setups.length ? `<div>${setupBadges(cur.symbol)}</div>` : ""}
      <div class="plan-row">
        <label>${L("Depotwert (€)", "Account size (€)")}<input name="depot" type="number" inputmode="decimal" min="0" step="any" required value="${sw.depot || ""}" placeholder="${L("z. B. 20000", "e.g. 20000")}"></label>
        <label>${L("Risiko je Trade (%)", "Risk per trade (%)")}<input name="risk" type="number" inputmode="decimal" min="0.1" max="10" step="0.1" required value="${sw.risk}"></label>
      </div>
      <div class="plan-row">
        <label>${L("Einstieg", "Entry")}${ccy ? ` (${esc(ccy)})` : ""}<input name="entry" type="number" inputmode="decimal" min="0" step="any" required value="${fmt(px)}"></label>
        <label>Stop<input name="stop" type="number" inputmode="decimal" min="0" step="any" required value="${fmt(lv?.stop)}"></label>
        <label>${L("Ziel", "Target")}<input name="target" type="number" inputmode="decimal" min="0" step="any" required value="${fmt(lv?.target)}"></label>
      </div>
      <p class="muted small" data-hint></p>
      <div class="plan-out" data-out></div>
      <button class="ok" type="button" data-draw>${L("Im Chart einzeichnen", "Draw on chart")}</button>
    </form>`;
  const form = $("planForm"), out = m.querySelector("[data-out]"), btn = m.querySelector("[data-draw]"), hint = m.querySelector("[data-hint]");
  const val = (n) => parseFloat(form.elements[n].value);
  const showHint = (lv) => {
    const a = lv ? price(STOP_ATR * lv.atr, t) : "";
    hint.textContent = !lv ? L("Keine Tageskerzen für einen Vorschlag – Stop und Ziel selbst eintragen.", "No daily candles for a suggestion – enter stop and target yourself.")
      : side === "short" ? L(`Vorschlag: Stop ${STOP_ATR} × ATR(14) = ${a} über dem Einstieg, Ziel ${TARGET_R} × Risiko darunter.`,
        `Suggested: stop ${STOP_ATR} × ATR(14) = ${a} above entry, target ${TARGET_R} × risk below.`)
        : L(`Vorschlag: Stop ${STOP_ATR} × ATR(14) = ${a} unter dem Einstieg, Ziel ${TARGET_R} × Risiko darüber.`,
          `Suggested: stop ${STOP_ATR} × ATR(14) = ${a} below entry, target ${TARGET_R} × risk above.`);
  };
  showHint(lv);
  // Richtung wechseln: Stop und Ziel neu vorschlagen, ausgehend vom eingetragenen Einstieg
  m.querySelector(".plan-side").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-side]");
    if (!b || b.dataset.side === side) return;
    side = b.dataset.side;
    m.querySelectorAll("[data-side]").forEach((x) => x.setAttribute("aria-pressed", x.dataset.side === side));
    const nl = suggestLevels(val("entry") || px, side);
    if (nl) { form.elements.stop.value = fmt(nl.stop); form.elements.target.value = fmt(nl.target); }
    showHint(nl);
    update();
  });
  const update = () => {
    const depot = val("depot"), risk = val("risk"), e = val("entry"), s = val("stop"), tg = val("target");
    settings.swing = { depot: depot > 0 ? depot : 0, risk: risk > 0 ? risk : 1 };
    saveSettings();
    const ok = depot > 0 && risk > 0 && e > 0 && s > 0 && tg > 0;
    const short = side === "short", dir = short ? -1 : 1;
    const stopOk = dir * (e - s) > 0, targetOk = dir * (tg - e) > 0;
    btn.disabled = !(e > 0 && s > 0 && tg > 0 && stopOk && targetOk);
    if (!ok) { out.innerHTML = `<span class="muted">${L("Depotwert, Einstieg, Stop und Ziel eintragen.", "Enter account size, entry, stop and target.")}</span>`; return; }
    if (!stopOk) { out.innerHTML = `<span class="down">${short ? L("Short: Der Stop muss über dem Einstieg liegen.", "Short: the stop must be above the entry.")
      : L("Long: Der Stop muss unter dem Einstieg liegen.", "Long: the stop must be below the entry.")}</span>`; return; }
    if (!targetOk) { out.innerHTML = `<span class="down">${short ? L("Short: Das Ziel muss unter dem Einstieg liegen.", "Short: the target must be below the entry.")
      : L("Long: Das Ziel muss über dem Einstieg liegen.", "Long: the target must be above the entry.")}</span>`; return; }
    if (k == null) { out.innerHTML = `<span class="down">${L("Kein Wechselkurs nach Euro – Stückzahl nicht berechenbar.", "No exchange rate to euro – cannot size the position.")}</span>`; return; }
    const riskEur = depot * risk / 100, perShare = dir * (e - s) * k;
    const frac = t === "CRYPTOCURRENCY" ? 10_000 : 1; // Crypto in Bruchteilen
    let qty = Math.floor((riskEur / perShare) * frac) / frac;
    const maxQty = Math.floor((depot / (e * k)) * frac) / frac, capped = qty > maxQty;
    if (capped) qty = maxQty;
    const value = qty * e * k, loss = qty * perShare, gain = qty * dir * (tg - e) * k, crv = (tg - e) / (e - s);
    const eur = (v) => money(v, "EUR");
    out.innerHTML = `
      <div class="plan-qty">${qty > 0 ? `${fmtQty(qty)} ${L("Stück", "shares")}` : L("0 Stück", "0 shares")}</div>
      <div>${L("Positionswert", "Position value")} <b>${eur(value)}</b> (${num(value / depot * 100, 1)} % ${L("vom Depot", "of account")})</div>
      <div>${L("Verlust beim Stop", "Loss at stop")} <b class="down">−${eur(loss)}</b> (${num(loss / depot * 100, 2)} %) · ${L("Gewinn am Ziel", "Gain at target")} <b class="up">+${eur(gain)}</b></div>
      <div>${L("CRV", "R/R")} <b class="${crv >= 1.5 ? "up" : "down"}">${num(crv, 2)}</b>${crv < 1.5 ? ` · ${L("unter 1,5 – lohnt das Risiko kaum", "below 1.5 – hardly worth the risk")}` : ""}</div>
      ${capped ? `<div class="down">${L("Mit diesem Stop bräuchte es mehr als das ganze Depot – begrenzt auf das Depot. Stop weiter weg setzen oder weniger riskieren.",
        "This stop would need more than the whole account – capped at the account size. Widen the stop or risk less.")}</div>` : ""}
      ${qty === 0 ? `<div class="down">${L("Schon 1 Stück riskiert mehr als erlaubt.", "Even 1 share risks more than allowed.")}</div>` : ""}
      ${short ? `<div class="muted">${L("Short: Verlust ist nach oben offen – Kurslücken können über den Stop springen. Leerverkauf, CFD oder Short-Produkt haben eigene Kosten (Leihgebühr, Finanzierung, Emittentenrisiko).",
        "Short: losses are open-ended – gaps can jump past the stop. Short sale, CFD or short product carry their own costs (borrow fee, financing, issuer risk).")}</div>` : ""}`;
  };
  form.addEventListener("input", update);
  form.onsubmit = (ev) => ev.preventDefault();
  btn.onclick = () => {
    addPositionDrawing(val("entry"), val("target"), val("stop")); // draw.js
    closeMenu();
    toast(side === "short" ? L("Short-Position im Chart eingezeichnet", "Short position drawn on the chart")
      : L("Long-Position im Chart eingezeichnet", "Long position drawn on the chart"));
  };
  update();
  placeMenu(anchor);
  form.elements[settings.swing.depot ? "entry" : "depot"].focus();
}
