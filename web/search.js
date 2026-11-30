"use strict";
// Suche oben (Yahoo-Suche über /api/search) und globale Tasten: / springt in die Suche, ↑/↓ wandern durch die Liste.

const qEl = $("q"), resEl = $("results");
const SEARCH_DELAY = 150;   // ms nach dem letzten Tastendruck, bevor Yahoo gefragt wird
const LOCAL_MAX = 6;        // Sofort-Treffer aus den eigenen Listen
let searchTimer, searchSeq = 0, results = [], active = -1;
let localHits = [], remoteHits = [], searching = false, failed = "", pendingEnter = false, lastQ = "";

// Titel aus allen eigenen Listen, die zur Eingabe passen – ohne Netz, also sofort sichtbar.
// Reihenfolge: Kürzel exakt, Kürzel beginnt mit, Wort im Namen beginnt mit, irgendwo enthalten.
function searchLocal(q) {
  const needle = q.toLowerCase(), seen = new Map();
  for (const l of state.lists) {
    for (const f of l.items) {
      const sym = dsym(f.symbol).toLowerCase(), name = dname(f.name || "").toLowerCase();
      const score = sym === needle ? 0 : sym.startsWith(needle) ? 1
        : name.split(/[\s.,&()/-]+/).some((w) => w.startsWith(needle)) ? 2 : sym.includes(needle) || name.includes(needle) ? 3 : -1;
      if (score < 0) continue;
      const hit = seen.get(f.symbol);
      if (hit) { hit.lists.push(l.name); continue; }
      seen.set(f.symbol, { ...f, score, lists: [l.name], local: true });
    }
  }
  return [...seen.values()].sort((x, y) => x.score - y.score || dsym(x.symbol).localeCompare(dsym(y.symbol))).slice(0, LOCAL_MAX);
}

function mergeResults() {
  const mine = new Set(localHits.map((r) => r.symbol));
  results = [...localHits, ...remoteHits.filter((r) => !mine.has(r.symbol))];
  if (active >= results.length) active = results.length - 1;
}

qEl.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = qEl.value.trim();
  if (!q) { hideResults(); results = []; return; }
  lastQ = q;
  localHits = searchLocal(q);
  remoteHits = [];        // alte Yahoo-Treffer gehören zur alten Eingabe – nicht stehen lassen
  searching = true;
  failed = "";
  active = localHits.length ? 0 : -1;
  mergeResults();
  resEl.hidden = false;
  renderResults();
  searchTimer = setTimeout(() => runSearch(q), SEARCH_DELAY);
});
qEl.addEventListener("focus", () => { if (qEl.value.trim() && (results.length || searching)) resEl.hidden = false; });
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
    else if (searching) pendingEnter = true; // ersten Treffer öffnen, sobald Yahoo antwortet
  } else if (e.key === "Escape") {
    hideResults();
    qEl.blur();
  }
});
document.addEventListener("mousedown", (e) => { if (!e.target.closest("#search")) hideResults(); });

async function runSearch(q) {
  const seq = ++searchSeq;
  try {
    const d = await api("api/search?q=" + encodeURIComponent(q));
    if (seq !== searchSeq) return;
    remoteHits = d.results;
  } catch (e) {
    if (seq !== searchSeq) return;
    remoteHits = [];
    failed = e.message;
  }
  searching = false;
  mergeResults();
  if (active < 0 && results.length) active = 0;
  if (pendingEnter) {
    pendingEnter = false;
    if (results.length) return pickResult(results[0]);
  }
  if (!resEl.hidden || document.activeElement === qEl) { resEl.hidden = false; renderResults(); }
}

function resultRow(r, i) {
  const fav = isFav(r.symbol);
  const group = grp(r.cls) + (r.sub ? " · " + grp(r.sub) : "");
  const ln = esc(listName());
  const add = L(`Zu „${ln}“ hinzufügen`, `Add to “${ln}”`), rem = L(`Aus „${ln}“ entfernen`, `Remove from “${ln}”`);
  const where = r.local
    ? `<span class="muted small" title="${esc(r.lists.join(", "))}">${esc(r.lists.length > 2 ? r.lists.slice(0, 2).join(", ") + " …" : r.lists.join(", "))}</span>`
    : `<span class="badge">${esc(typeLabel(r.type, r.typeLabel))}</span> <span class="muted small">${esc(r.exchange)}</span>`;
  return `<div class="res${i === active ? " active" : ""}" data-i="${i}" role="option" aria-selected="${i === active}">
      <button class="star${fav ? " on" : ""}" type="button" data-fav="${i}" aria-label="${fav ? rem : add}" title="${fav ? rem : add + " (" + esc(group) + ")"}">${fav ? "★" : "☆"}</button>
      <span class="sym">${esc(dsym(r.symbol))}</span>
      <span class="nm">${esc(dname(r.name))}</span>
      <span class="where">${where}</span>
    </div>`;
}

function renderResults() {
  const q = lastQ, nLocal = results.filter((r) => r.local).length;
  let html = "";
  if (nLocal) html += `<div class="res-sec">${L("In deinen Listen", "In your lists")}</div>` + results.slice(0, nLocal).map((r, i) => resultRow(r, i)).join("");
  if (results.length > nLocal) {
    if (nLocal) html += `<div class="res-sec">${L("Weitere Treffer", "More results")}</div>`;
    html += results.slice(nLocal).map((r, i) => resultRow(r, nLocal + i)).join("");
  }
  if (searching) html += `<div class="res-empty res-loading"><span class="spin" aria-hidden="true"></span>${L("Suche bei Yahoo Finance …", "Searching Yahoo Finance …")}</div>`;
  else if (failed) html += `<div class="res-empty">${L("Suche fehlgeschlagen", "Search failed")}: ${esc(failed)}</div>`;
  else if (!results.length) html = `<div class="res-empty">${L(`Nichts gefunden für „${esc(q)}“. Tipp: Symbol (z. B. NVDA, SIE.DE, SI=F) oder englischen Namen probieren.`, `No results for “${esc(q)}”. Tip: try the ticker (e.g. NVDA, SIE.DE, SI=F).`)}</div>`;
  resEl.innerHTML = html;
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
  results = localHits = remoteHits = [];
  searching = pendingEnter = false;
  searchSeq++; // noch laufende Antwort verwerfen
  const { score, lists, local, ...item } = r;
  openSymbol(favOf(r.symbol) || item);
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
