"use strict";
// Favoritenliste links: Gruppen, Zeilen, Sortieren, Drag & Drop. Laden/Ändern der Favoriten und mehrere Listen:
// lists.js; Menü je Zeile: list-menu.js; Kurse (alle 60 s): quotes.js.
// Favoriten liegen je Benutzer auf dem Server (data/users/<name>/favorites.json); neue Benutzer starten mit der Startliste.

function classesInUse() {
  const used = [...new Set(state.favs.map((f) => f.cls))];
  const known = state.classOrder.filter((c) => used.includes(c));
  return known.concat(used.filter((c) => !state.classOrder.includes(c)).sort((a, b) => a.localeCompare(b, "de")));
}
function subsSorted(cls, subs) {
  const order = SUB_ORDER[cls] || [];
  return subs.sort((a, b) => {
    if (a === b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    const ia = order.indexOf(a), ib = order.indexOf(b);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    if (a === "Ohne Sektor" || a === "Sonstige") return 1;
    if (b === "Ohne Sektor" || b === "Sonstige") return -1;
    return a.localeCompare(b, "de");
  });
}

function renderTabs(classes) {
  // Reiter „Setups“ (swing.js), sobald der Scanner in der Liste etwas gefunden hat
  const setups = hasSetups(); // swing.js
  const tabs = ["Alle", ...classes, ...(setups ? [SETUP_FILTER] : [])];
  if (!tabs.includes(state.filter)) state.filter = "Alle";
  $("tabs").innerHTML = classes.length > 1 || setups
    ? tabs.map((t) => `<button type="button" data-tab="${esc(t)}" aria-pressed="${t === state.filter}">${t === SETUP_FILTER ? `🎯 Setups <span class="n">${state.favs.filter((f) => setupsOf(f.symbol).length).length}</span>` : esc(t === "Alle" ? L("Alle", "All") : grp(t))}</button>`).join("")
    : "";
}

function sparkSvg(values, up) {
  if (!values || values.length < 2) return `<svg width="64" height="24"></svg>`;
  const w = 64, h = 24, p = 2;
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  const pts = values.map((v, i) => `${(p + (i / (values.length - 1)) * (w - 2 * p)).toFixed(1)},${(h - p - ((v - min) / span) * (h - 2 * p)).toFixed(1)}`).join(" ");
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="var(${up ? "--up" : "--down"})" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

function rowHtml(f) {
  const q = state.quotes[f.symbol] || {};
  const sel = state.current && state.current.symbol === f.symbol ? " sel" : "";
  const sparkUp = q.spark && q.spark.length > 1 ? q.spark[q.spark.length - 1] >= q.spark[0] : true;
  return `<div class="row${sel}" data-sym="${esc(f.symbol)}" role="button" tabindex="0"${canDrag() ? ' draggable="true"' : ""}>
      <div style="min-width:0"><div class="sym"><span class="sym-t">${esc(dsym(f.symbol))}</span>${posBadge(f.symbol, q)}</div><div class="nm">${setupBadges(f.symbol)}${esc(dname(f.name))}</div></div>
      <div title="${L("Verlauf 1 Monat", "1-month trend")}">${sparkSvg(q.spark, sparkUp)}</div>
      <div class="vals num"><div class="px">${q.error ? '<span class="muted">–</span>' : price(q.price, f.type)}</div>
        <div class="ch ${tone(q.changePct)}">${pct(q.changePct)}</div></div>
      <button class="more" type="button" data-more="${esc(f.symbol)}" aria-label="${L("Optionen für", "Options for")} ${esc(dsym(f.symbol))}">⋯</button>
    </div>`;
}

const SORTS = [["manual", L("Manuell (ziehen zum Sortieren)", "Manual (drag to reorder)"), L("Manuell", "Manual")], ["name", "Name A–Z", "Name"],
  ["chgDesc", L("Tagesänderung – Gewinner zuerst", "Daily change – gainers first"), L("Gewinner", "Gainers")],
  ["chgAsc", L("Tagesänderung – Verlierer zuerst", "Daily change – losers first"), L("Verlierer", "Losers")],
  ["momentum", L("Momentum (3–12 Monate) – stärkste zuerst", "Momentum (3–12 months) – strongest first"), "Momentum"]];

function sortItems(items) {
  const chg = (f) => state.quotes[f.symbol]?.changePct;
  const byChg = (dir) => (a, b) => {
    const x = chg(a), y = chg(b);
    if (x == null) return y == null ? 0 : 1; // ohne Kurs ans Ende
    if (y == null) return -1;
    return dir * (y - x);
  };
  if (state.sort === "name") return [...items].sort((a, b) => (a.name || a.symbol).localeCompare(b.name || b.symbol, "de"));
  if (state.sort === "chgDesc") return [...items].sort(byChg(1));
  if (state.sort === "chgAsc") return [...items].sort(byChg(-1));
  if (state.sort === "momentum") return [...items].sort((a, b) => (rkScore(b.symbol) ?? -Infinity) - (rkScore(a.symbol) ?? -Infinity)); // ranking.js
  return items;
}
const canDrag = () => state.sort === "manual" && state.grouped;

let listDirty = false, dragSym = null;
function renderList() {
  if (dragSym) { listDirty = true; return; } // nicht mitten im Ziehen neu aufbauen
  emit("list"); // Heatmap (heatmap.js), Ranking (ranking.js)
  const classes = classesInUse();
  renderTabs(classes);
  $("count").textContent = state.favs.length ? `${state.favs.length} ${L("Titel", state.favs.length === 1 ? "symbol" : "symbols")}` : "";
  $("sortBtn").textContent = "⇅ " + SORTS.find(([k]) => k === state.sort)[2] + (state.grouped ? "" : L(" · ohne Gruppen", " · ungrouped"));
  if (!state.favs.length) {
    $("list").innerHTML = `<div style="padding:16px" class="muted">${esc(L(`„${listName()}“ ist noch leer. Such oben nach einem Titel und klick auf ☆, kopier Titel aus einer anderen Liste (⋯) – oder starte mit:`,
      `“${listName()}” is empty. Search for a symbol above and click ☆, copy symbols from another list (⋯) – or start with:`))}</div>
      <div class="chips" id="starterSide" style="padding:0 16px"></div>`;
    renderStarters();
    return;
  }
  if (state.filter === SETUP_FILTER) { // Treffer des Scanners, ohne Gruppen
    $("list").innerHTML = sortItems(state.favs.filter((f) => setupsOf(f.symbol).length)).map(rowHtml).join("");
    return;
  }
  const show = state.filter === "Alle" ? classes : [state.filter];
  if (!state.grouped) {
    // Eine Liste über alle (gefilterten) Gruppen – z. B. „Wer läuft heute am besten?“
    $("list").innerHTML = sortItems(state.favs.filter((f) => show.includes(f.cls))).map(rowHtml).join("");
    return;
  }
  $("list").innerHTML = show.map((cls) => {
    const items = state.favs.filter((f) => f.cls === cls);
    const subs = subsSorted(cls, [...new Set(items.map((f) => f.sub || ""))]);
    const closed = state.closed.has(cls) ? " closed" : "";
    const body = subs.map((sub) => {
      const rows = sortItems(items.filter((f) => (f.sub || "") === sub)).map(rowHtml).join("");
      return (sub && subs.length >= 1 ? `<div class="sub-head">${esc(grp(sub))}</div>` : "") + rows;
    }).join("");
    return `<div class="grp${closed}" data-cls="${esc(cls)}">
        <button class="grp-head" type="button" data-grp="${esc(cls)}" aria-expanded="${!closed}">
          <span class="caret">▾</span>${esc(grp(cls))}<span class="n">${items.length}</span></button>
        <div class="grp-body">${body}</div></div>`;
  }).join("");
}

function renderStarters() {
  const html = STARTERS.map((s) => `<button type="button" data-start="${esc(s.symbol)}" class="${isFav(s.symbol) ? "on" : ""}">${isFav(s.symbol) ? "★" : "☆"} ${esc(s.name)}</button>`).join("");
  $("starter").innerHTML = html;
  const side = $("starterSide");
  if (side) side.innerHTML = html;
}

$("list").addEventListener("click", (e) => {
  const grp = e.target.closest("[data-grp]");
  if (grp) {
    const cls = grp.dataset.grp;
    state.closed.has(cls) ? state.closed.delete(cls) : state.closed.add(cls);
    store.set("closedGroups", [...state.closed]);
    grp.parentElement.classList.toggle("closed");
    grp.setAttribute("aria-expanded", !state.closed.has(cls));
    return;
  }
  const more = e.target.closest("[data-more]");
  if (more) { e.stopPropagation(); openRowMenu(more.dataset.more, more); return; }
  const row = e.target.closest(".row");
  if (row) openSymbol(favOf(row.dataset.sym));
});
$("list").addEventListener("keydown", (e) => {
  const row = e.target.closest(".row");
  if (row && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openSymbol(favOf(row.dataset.sym)); }
});
$("tabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]");
  if (!b) return;
  state.filter = b.dataset.tab;
  store.set("filter", state.filter);
  renderList();
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-start]");
  if (!b) return;
  const s = STARTERS.find((x) => x.symbol === b.dataset.start);
  if (isFav(s.symbol)) openSymbol(favOf(s.symbol));
  else addFav(s).then(() => { if (!state.current) openSymbol(favOf(s.symbol)); });
});

// ---------- Sortieren

$("sortBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  const m = $("menu");
  m.innerHTML = SORTS.map(([k, l]) => `<button type="button" role="menuitemradio" data-sort="${k}" aria-checked="${state.sort === k}">${l}</button>`).join("") +
    `<hr><button type="button" role="menuitemcheckbox" data-grouped aria-checked="${state.grouped}">${L("Nach Gruppen ordnen", "Group by category")}</button>`;
  m.onclick = (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.dataset.sort) { state.sort = b.dataset.sort; store.set("listSort", state.sort); if (state.sort === "momentum") loadRanking(); }
    if (b.hasAttribute("data-grouped")) { state.grouped = !state.grouped; store.set("listGrouped", state.grouped); }
    closeMenu();
    renderList();
  };
  placeMenu($("sortBtn"));
});

// ---------- Drag & Drop (nur bei manueller Sortierung mit Gruppen)

const clearDrop = () => document.querySelectorAll("#list .drop-before, #list .drop-after").forEach((r) => r.classList.remove("drop-before", "drop-after"));
$("list").addEventListener("dragstart", (e) => {
  const row = e.target.closest(".row[draggable]");
  if (!row) return;
  dragSym = row.dataset.sym;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", dragSym);
  row.classList.add("dragging");
});
$("list").addEventListener("dragover", (e) => {
  const row = e.target.closest(".row");
  if (!dragSym || !row || row.dataset.sym === dragSym) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  const r = row.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
  clearDrop();
  row.classList.add(after ? "drop-after" : "drop-before");
});
$("list").addEventListener("drop", async (e) => {
  const row = e.target.closest(".row");
  if (!dragSym || !row || row.dataset.sym === dragSym) return;
  e.preventDefault();
  const pos = row.classList.contains("drop-after") ? "after" : "before";
  const sym = dragSym, target = row.dataset.sym;
  const from = favOf(sym), to = favOf(target);
  clearDrop();
  try {
    setFavs(await favApi({ action: "reorder", symbol: sym, target, pos }));
    if (from && to && (from.cls !== to.cls || (from.sub || "") !== (to.sub || ""))) toast(`${from.name} → ${grp(to.cls)}${to.sub ? " · " + grp(to.sub) : ""}`);
  } catch (err) { toast(err.message); }
});
$("list").addEventListener("dragend", () => {
  dragSym = null;
  clearDrop();
  document.querySelectorAll("#list .dragging").forEach((r) => r.classList.remove("dragging"));
  if (listDirty) { listDirty = false; renderList(); }
});

