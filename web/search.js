"use strict";
// Suche oben (Yahoo-Suche über /api/search) und globale Tasten: / springt in die Suche, ↑/↓ wandern durch die Liste.

const qEl = $("q"), resEl = $("results");
let searchTimer, searchSeq = 0, results = [], active = -1;

qEl.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = qEl.value.trim();
  if (!q) { hideResults(); return; }
  searchTimer = setTimeout(() => runSearch(q), 220);
});
qEl.addEventListener("focus", () => { if (qEl.value.trim() && results.length) resEl.hidden = false; });
qEl.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!results.length) return;
    active = (active + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
    renderResults();
    resEl.querySelector(".res.active")?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter") {
    e.preventDefault();
    const r = results[active >= 0 ? active : 0];
    if (r) pickResult(r);
  } else if (e.key === "Escape") {
    hideResults();
    qEl.blur();
  }
});
document.addEventListener("mousedown", (e) => { if (!e.target.closest("#search")) hideResults(); });

async function runSearch(q) {
  const seq = ++searchSeq;
  resEl.hidden = false;
  if (!results.length) resEl.innerHTML = `<div class="res-empty">${L("Suche …", "Searching …")}</div>`;
  try {
    const d = await api("api/search?q=" + encodeURIComponent(q));
    if (seq !== searchSeq) return;
    results = d.results;
    active = results.length ? 0 : -1;
    renderResults(q);
  } catch (e) {
    if (seq !== searchSeq) return;
    results = [];
    resEl.innerHTML = `<div class="res-empty">${L("Suche fehlgeschlagen", "Search failed")}: ${esc(e.message)}</div>`;
  }
}

function renderResults(q) {
  if (!results.length) {
    resEl.innerHTML = `<div class="res-empty">${L(`Nichts gefunden für „${esc(q ?? qEl.value)}“. Tipp: Symbol (z. B. NVDA, SIE.DE, SI=F) oder englischen Namen probieren.`, `No results for “${esc(q ?? qEl.value)}”. Tip: try the ticker (e.g. NVDA, SIE.DE, SI=F).`)}</div>`;
    return;
  }
  resEl.innerHTML = results.map((r, i) => {
    const fav = isFav(r.symbol);
    const group = grp(r.cls) + (r.sub ? " · " + grp(r.sub) : "");
    const ln = esc(listName());
    const add = L(`Zu „${ln}“ hinzufügen`, `Add to “${ln}”`), rem = L(`Aus „${ln}“ entfernen`, `Remove from “${ln}”`);
    return `<div class="res${i === active ? " active" : ""}" data-i="${i}" role="option" aria-selected="${i === active}">
        <button class="star${fav ? " on" : ""}" type="button" data-fav="${i}" aria-label="${fav ? rem : add}" title="${fav ? rem : add + " (" + esc(group) + ")"}">${fav ? "★" : "☆"}</button>
        <span class="sym">${esc(dsym(r.symbol))}</span>
        <span class="nm">${esc(r.name)}</span>
        <span class="where"><span class="badge">${esc(typeLabel(r.type, r.typeLabel))}</span> <span class="muted small">${esc(r.exchange)}</span></span>
      </div>`;
  }).join("");
}

resEl.addEventListener("mousedown", (e) => e.preventDefault()); // Fokus im Suchfeld behalten
resEl.addEventListener("click", async (e) => {
  const star = e.target.closest("[data-fav]");
  if (star) {
    await toggleFav(results[+star.dataset.fav]);
    renderResults();
    return;
  }
  const row = e.target.closest(".res[data-i]");
  if (row) pickResult(results[+row.dataset.i]);
});

function pickResult(r) {
  hideResults();
  qEl.value = "";
  qEl.blur();
  results = [];
  openSymbol(favOf(r.symbol) || r);
}
function hideResults() { resEl.hidden = true; }

document.addEventListener("keydown", (e) => {
  const typing = e.target.closest("input, textarea, select");
  if (e.key === "/" && !typing) { e.preventDefault(); qEl.focus(); qEl.select(); return; }
  if (e.key === "Escape") closeMenu();
  // Pfeiltasten wandern durch die Favoriten (wie bei TradingView)
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !typing && !e.target.closest(".results")) {
    const rows = [...document.querySelectorAll("#list .grp:not(.closed) .row")];
    if (!rows.length) return;
    e.preventDefault();
    let i = rows.findIndex((r) => r.classList.contains("sel"));
    i = i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)));
    openSymbol(favOf(rows[i].dataset.sym));
    rows[i].scrollIntoView({ block: "nearest" });
  }
});
