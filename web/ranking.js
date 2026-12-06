"use strict";
// Ranking nach relativer Stärke (Knopf 🏆 über der Liste, #ranking): Titel der aktiven Liste nach Momentum-Score
// (Mittel der Renditen über 3, 6 und 12 Monate), dazu 1 Monat, Abstand zur 200-Tage-Linie und zum 52-Wochen-Hoch.
// Daten von /api/momentum (headroom/momentum.py) in der angezeigten Währung; die Liste kann ebenfalls danach sortieren.

const RK_COLS = [ // Schlüssel, Überschrift, Wert – Score vorn (auf dem Handy ohne Scrollen sichtbar)
  ["score", "Score", (x) => x.score],
  ["r1M", L("1 Monat", "1 month"), (x) => x.r?.["1M"]],
  ["r3M", L("3 Monate", "3 months"), (x) => x.r?.["3M"]],
  ["r6M", L("6 Monate", "6 months"), (x) => x.r?.["6M"]],
  ["r12M", L("12 Monate", "12 months"), (x) => x.r?.["12M"]],
  ["ma200", L("200-Tage-Linie", "200-day line"), (x) => x.ma200],
  ["fromHigh", L("vom 52W-Hoch", "from 52w high"), (x) => x.fromHigh],
];
const RK_TTL = 30 * 60_000; // Tageskerzen: alle 30 Min. reicht

const rk = { data: store.get("rankSnap", null), loading: false, error: "", failedAt: 0, filter: "Alle", sort: store.get("rkSort", "score"), timer: null };
const rkOpen = () => !$("rk").hidden;
const rkKey = () => [settings.cur, ...state.favs.map((f) => f.symbol).sort()].join(",");
const rkRow = (sym) => rk.data?.results.find((x) => x.symbol === sym) || null; // auch der alte Stand, bis der neue da ist
const rkScore = (sym) => rkRow(sym)?.score ?? null;

async function loadRanking(force) {
  const key = rkKey();
  if (rk.loading || !state.favs.length) return;
  if (!force && rk.data?.key === key && Date.now() - rk.data.at < RK_TTL) return;
  if (!force && Date.now() - rk.failedAt < 60_000) return; // nach einem Fehler nicht bei jedem renderList erneut
  rk.loading = true;
  if (rkOpen()) renderRanking();
  try {
    const d = await api("api/momentum?symbols=" + encodeURIComponent(state.favs.map((f) => f.symbol).join(",")) + curQ());
    rk.data = { key, at: Date.now(), results: d.results };
    rk.error = "";
    store.set("rankSnap", rk.data);
  } catch (e) { rk.error = e.message; rk.failedAt = Date.now(); }
  rk.loading = false;
  if (rkOpen()) renderRanking();
  if (state.sort === "momentum") renderList();
}

// ---------- Öffnen/Schließen (wie Depot und Heatmap)

function openRanking(fromHash) {
  $("empty").hidden = true;
  $("view").hidden = true;
  if (typeof closePortfolio === "function") closePortfolio();
  if (typeof closeHeatmap === "function") closeHeatmap();
  $("rk").hidden = false;
  document.querySelectorAll("#list .row.sel").forEach((r) => r.classList.remove("sel"));
  if (!fromHash) history.replaceState(null, "", "#ranking");
  if (isMobile()) { document.body.classList.add("show-main"); $("main").scrollTop = 0; }
  $("rkBtn").setAttribute("aria-pressed", "true");
  renderRanking();
  loadRanking();
  clearInterval(rk.timer);
  rk.timer = setInterval(() => { if (rkOpen() && !document.hidden) loadRanking(); }, RK_TTL);
}
function closeRanking() {
  if ($("rk").hidden) return;
  $("rk").hidden = true;
  clearInterval(rk.timer);
  $("rkBtn").setAttribute("aria-pressed", "false");
}
$("rkBtn").addEventListener("click", () => (rkOpen() ? null : openRanking()));
// Andere Liste oder Währung (aus renderList): neu laden, sobald die Ansicht offen ist oder die Liste danach sortiert
function rkListChanged() {
  if (rkOpen() || state.sort === "momentum") loadRanking(); // lädt nur, wenn Liste/Währung anders oder Stand alt
  if (rkOpen() && !rk.loading) renderRanking();
}

// ---------- Zeichnen

function renderRanking() {
  const el = $("rk");
  const classes = classesInUse();
  if (rk.filter !== "Alle" && !classes.includes(rk.filter)) rk.filter = "Alle";
  const fresh = rk.data && rk.data.key === rkKey();
  const head = `<div class="view-head">
      <button class="icon-btn back" id="rkBack" aria-label="${L("Zurück zur Liste", "Back to list")}">‹</button>
      <div class="title"><div class="title-row"><h1>🏆 ${L("Relative Stärke", "Relative strength")}</h1></div>
        <div class="muted small">${esc(listName())} · ${L("Ranking nach Momentum", "Ranked by momentum")}${settings.cur ? " · " + L("in Euro", "in euros") : ""}${rk.loading ? ` · <span class="spin" aria-hidden="true"></span> ${L("aktualisiere …", "updating …")}` : ""}</div></div>
    </div>
    <div class="seg rk-filter" role="group" aria-label="${L("Assetklasse", "Asset class")}">${["Alle", ...classes].map((c) =>
      `<button type="button" data-rkfilter="${esc(c)}" aria-pressed="${c === rk.filter}">${c === "Alle" ? L("Alle", "All") : esc(grp(c))}</button>`).join("")}</div>`;
  let body;
  if (!rk.data || (!fresh && rk.loading && !rk.data.results.length)) {
    body = `<div class="pf-msg">${rk.error ? `<span class="down">${esc(rk.error)}</span>` : `<span class="spin" aria-hidden="true"></span> ${L("Ranking wird berechnet …", "Calculating ranking …")}`}</div>`;
  } else body = `<div class="pf-table-wrap">${rankTableHtml()}</div>`;
  el.innerHTML = head + body + (rk.error && rk.data ? `<p class="small down">${L("Aktualisieren fehlgeschlagen", "Update failed")}: ${esc(rk.error)}</p>` : "") +
    `<p class="muted small foot">${L("Score = Mittel der Renditen über 3, 6 und 12 Monate (der letzte Monat zählt nicht mit – kurzfristig drehen Gewinner oft). Ein starker 12-Monats-Wert kann so einen schwachen letzten Quartal überdecken. Rendite: aktueller Kurs gegen den Schlusskurs von damals. Kein Anlagerat.",
      "Score = average return over 3, 6 and 12 months (the last month is left out – short-term winners often reverse). A strong 12-month figure can outweigh a weak last quarter. Return: current price against the close back then. Not investment advice.")}</p>`;
  bindRanking();
}

function rankTableHtml() {
  const col = RK_COLS.find((c) => c[0] === rk.sort) || RK_COLS[0];
  const favs = state.favs.filter((f) => rk.filter === "Alle" || f.cls === rk.filter);
  const rows = favs.map((f) => ({ f, x: rkRow(f.symbol) || { symbol: f.symbol } }));
  // Rang nach Score innerhalb der gezeigten Titel; Sortierung nach der gewählten Spalte (ohne Wert ans Ende)
  const byScore = rows.filter((r) => r.x.score != null).sort((a, b) => b.x.score - a.x.score);
  byScore.forEach((r, i) => (r.rank = i + 1));
  const n = byScore.length;
  rows.sort((a, b) => (col[2](b.x) ?? -Infinity) - (col[2](a.x) ?? -Infinity));
  const cell = (v, bold) => `<td class="${tone(v)}">${bold ? `<b>${pct(v)}</b>` : pct(v)}</td>`;
  return `<table class="pf-table rk-table">
    <thead><tr><th>#</th><th>${L("Titel", "Symbol")}</th>${RK_COLS.map(([k, t]) =>
      `<th><button type="button" class="rk-th" data-rksort="${k}" aria-pressed="${k === col[0]}">${t}${k === col[0] ? " ▾" : ""}</button></th>`).join("")}</tr></thead>
    <tbody>${rows.map(({ f, x, rank }) => `<tr data-rksym="${esc(f.symbol)}" tabindex="0">
      <td class="rk-rank">${rank ? `<span class="rk-badge${rank <= Math.ceil(n / 4) ? " top" : rank > n - Math.ceil(n / 4) ? " low" : ""}">${rank}</span>` : "–"}</td>
      <td><b>${esc(dsym(f.symbol))}</b> <span class="muted">${esc(dname(f.name) || "")}</span><div class="muted small">${esc(grp(f.cls))}${f.sub ? " · " + esc(grp(f.sub)) : ""}</div></td>
      ${x.error ? `<td colspan="${RK_COLS.length}" class="muted small">${L("Keine Daten", "No data")}: ${esc(x.error)}</td>`
        : RK_COLS.map(([k, , get]) => cell(get(x), k === "score")).join("")}</tr>`).join("")}
    </tbody></table>`;
}

function bindRanking() {
  const el = $("rk");
  $("rkBack").onclick = () => document.body.classList.remove("show-main");
  el.onclick = (e) => {
    const f = e.target.closest("[data-rkfilter]");
    if (f) { rk.filter = f.dataset.rkfilter; return renderRanking(); }
    const s = e.target.closest("[data-rksort]");
    if (s) { rk.sort = s.dataset.rksort; store.set("rkSort", rk.sort); return renderRanking(); }
    const row = e.target.closest("[data-rksym]");
    if (row) { const sym = row.dataset.rksym; closeRanking(); openSymbol(favOf(sym) || { symbol: sym, name: sym }); }
  };
  el.onkeydown = (e) => { if (e.key === "Enter" && e.target.matches("[data-rksym]")) e.target.click(); };
}
