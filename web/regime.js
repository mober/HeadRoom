"use strict";
// Marktampel im Kopf der App: Risk-on, neutral oder Risk-off aus /api/regime (headroom/regime.py).
// Signale: S&P 500, Nasdaq 100, DAX und Bitcoin über/unter der 200-Tage-Linie, dazu das VIX-Niveau.
// Klick zeigt die Signale; ein Klick auf ein Signal öffnet dessen Chart. Letzter Stand sofort aus dem localStorage.

const regime = { data: store.get("regimeSnap", null), timer: null };
const RG_LABEL = { on: "Risk-on", neutral: L("Neutral", "Neutral"), off: "Risk-off" };
const RG_HINT = {
  on: L("Die meisten Signale stehen auf Aufwärtstrend und Ruhe", "Most signals point to uptrends and calm markets"),
  neutral: L("Gemischte Signale", "Mixed signals"),
  off: L("Die meisten Signale stehen auf Abwärtstrend oder Stress", "Most signals point to downtrends or stress"),
};
const signedInt = (v) => (v > 0 ? "+" : v < 0 ? "−" : "±") + Math.abs(v);

async function loadRegime() {
  try {
    const d = await api("api/regime");
    regime.data = d;
    store.set("regimeSnap", d);
  } catch (e) { /* letzter Stand bleibt stehen */ }
  renderRegime();
}

function renderRegime() {
  const d = regime.data, b = $("regimeBtn");
  if (!d || !d.state) { b.hidden = true; return; }
  b.className = "regime rg-" + d.state;
  b.innerHTML = `<span class="rg-dot" aria-hidden="true"></span><span class="rg-label">${RG_LABEL[d.state]}</span><span class="rg-score">${signedInt(d.score)}</span>`;
  b.title = `${L("Marktampel", "Market light")}: ${RG_LABEL[d.state]} (${signedInt(d.score)} ${L("von", "of")} ±${d.max}) – ${RG_HINT[d.state]}`;
  b.setAttribute("aria-label", b.title);
  b.hidden = false;
}

function signalWhy(s, d) {
  if (s.error) return L("Keine Daten", "No data") + ": " + s.error;
  if (s.kind === "vix") {
    return s.state === "good" ? L(`ruhig (unter ${d.vixCalm})`, `calm (below ${d.vixCalm})`)
      : s.state === "warn" ? L(`erhöht (${d.vixCalm}–${d.vixStress})`, `elevated (${d.vixCalm}–${d.vixStress})`)
      : L(`Stress (ab ${d.vixStress})`, `stress (${d.vixStress}+)`);
  }
  const dist = num(Math.abs(s.dist), 1) + L(" %", "%");
  return s.dist >= 0 ? L(`${dist} über der ${d.maDays}-Tage-Linie – Aufwärtstrend`, `${dist} above the ${d.maDays}-day line – uptrend`)
    : L(`${dist} unter der ${d.maDays}-Tage-Linie – Abwärtstrend`, `${dist} below the ${d.maDays}-day line – downtrend`);
}

$("regimeBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  const d = regime.data;
  if (!d) return;
  const m = $("menu");
  m.innerHTML = `<div class="rg-menu">
    <div class="menu-head">${L("Marktampel", "Market light")}: <b>${RG_LABEL[d.state]}</b> (${signedInt(d.score)} ${L("von", "of")} ±${d.max})</div>
    ${d.signals.map((s) => `<button type="button" class="rg-row" data-rgsym="${esc(s.symbol)}" data-rgname="${esc(s.name)}">
      <span class="rg-dot ${s.state || ""}" aria-hidden="true"></span><span>${esc(s.name)}</span>
      <span class="rg-val">${s.value != null ? price(s.value) : "–"}</span>
      <span class="rg-why ${s.state || ""}">${esc(signalWhy(s, d))}</span></button>`).join("")}
    ${typeof cryptoRegimeLine === "function" ? cryptoRegimeLine() : ""}
    <div class="rg-foot">${L(`Je Signal +1, 0 oder −1. Ab +2 Risk-on, ab −2 Risk-off, dazwischen neutral. Stand ${new Date(d.fetched_at * 1000).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" })}. Kein Anlagerat.`,
      `Each signal +1, 0 or −1. +2 or more risk-on, −2 or less risk-off, neutral in between. As of ${new Date(d.fetched_at * 1000).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" })}. Not investment advice.`)}</div></div>`;
  m.onclick = (ev) => {
    const r = ev.target.closest("[data-rgsym]");
    if (!r) return;
    closeMenu();
    const s = r.dataset.rgsym;
    openSymbol(favOf(s) || { symbol: s, name: r.dataset.rgname, type: s.startsWith("^") ? "INDEX" : "" });
  };
  placeMenu($("regimeBtn"));
});

// Beim Start und alle 5 Minuten (Tageskerzen ändern sich langsam; der Server hält sie ohnehin zwischen)
function startRegime() {
  renderRegime();
  loadRegime();
  clearInterval(regime.timer);
  regime.timer = setInterval(() => { if (!document.hidden) loadRegime(); }, 5 * 60_000);
}
