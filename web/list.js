"use strict";
// Favoritenliste links: laden, rendern, Gruppen, Sortieren, Drag & Drop, Menü je Zeile und Kurse (alle 60 s).
// Favoriten liegen je Benutzer auf dem Server (data/users/<name>/favorites.json); neue Benutzer starten mit der Startliste.

const favApi = (body) => api("api/favorites", body);

async function loadFavs() {
  setFavs(await api("api/favorites"));
}
async function resetFavsToTemplate() {
  setFavs(await favApi({ action: "reset" }));
  state.quotes = {};
  refreshQuotes();
}
function setFavs(d) {
  state.favs = d.items;
  state.classOrder = d.classOrder;
  renderList();
  renderStarters();
  syncStars();
}

async function addFav(item) {
  try {
    setFavs(await favApi({ action: "add", ...item }));
    toast(L(`${item.name || item.symbol} gespeichert`, `${item.name || item.symbol} added`));
    refreshQuotes();
  } catch (e) { toast(L("Speichern fehlgeschlagen: ", "Could not save: ") + e.message); }
}
async function removeFav(sym) {
  const name = favOf(sym)?.name || sym;
  try {
    setFavs(await favApi({ action: "remove", symbol: sym }));
    toast(L(`${name} entfernt`, `${name} removed`));
  } catch (e) { toast(L("Entfernen fehlgeschlagen: ", "Could not remove: ") + e.message); }
}
function toggleFav(item) { return isFav(item.symbol) ? removeFav(item.symbol) : addFav(item); }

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
  const tabs = ["Alle", ...classes];
  if (!tabs.includes(state.filter)) state.filter = "Alle";
  $("tabs").innerHTML = classes.length > 1
    ? tabs.map((t) => `<button type="button" data-tab="${esc(t)}" aria-pressed="${t === state.filter}">${esc(t === "Alle" ? L("Alle", "All") : grp(t))}</button>`).join("")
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
      <div style="min-width:0"><div class="sym">${esc(dsym(f.symbol))}</div><div class="nm">${esc(dname(f.name))}</div></div>
      <div title="${L("Verlauf 1 Monat", "1-month trend")}">${sparkSvg(q.spark, sparkUp)}</div>
      <div class="vals num"><div class="px">${q.error ? '<span class="muted">–</span>' : price(q.price, f.type)}</div>
        <div class="ch ${tone(q.changePct)}">${pct(q.changePct)}</div></div>
      <button class="more" type="button" data-more="${esc(f.symbol)}" aria-label="${L("Optionen für", "Options for")} ${esc(dsym(f.symbol))}">⋯</button>
    </div>`;
}

const SORTS = [["manual", L("Manuell (ziehen zum Sortieren)", "Manual (drag to reorder)"), L("Manuell", "Manual")], ["name", "Name A–Z", "Name"],
  ["chgDesc", L("Tagesänderung – Gewinner zuerst", "Daily change – gainers first"), L("Gewinner", "Gainers")],
  ["chgAsc", L("Tagesänderung – Verlierer zuerst", "Daily change – losers first"), L("Verlierer", "Losers")]];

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
  return items;
}
const canDrag = () => state.sort === "manual" && state.grouped;

let listDirty = false, dragSym = null;
function renderList() {
  if (dragSym) { listDirty = true; return; } // nicht mitten im Ziehen neu aufbauen
  const classes = classesInUse();
  renderTabs(classes);
  $("count").textContent = state.favs.length ? `${state.favs.length} ${L("Titel", state.favs.length === 1 ? "symbol" : "symbols")}` : "";
  $("sortBtn").textContent = "⇅ " + SORTS.find(([k]) => k === state.sort)[2] + (state.grouped ? "" : L(" · ohne Gruppen", " · ungrouped"));
  if (!state.favs.length) {
    $("list").innerHTML = `<div style="padding:16px" class="muted">${L("Noch keine Favoriten. Such oben nach einem Titel und klick auf ☆ – oder starte mit:", "Your watchlist is empty. Search for a symbol above and click ☆ – or start with:")}</div>
      <div class="chips" id="starterSide" style="padding:0 16px"></div>`;
    renderStarters();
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
    if (b.dataset.sort) { state.sort = b.dataset.sort; store.set("listSort", state.sort); }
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

// ---------- Menü je Zeile


function openRowMenu(sym, anchor) {
  const m = $("menu");
  m.innerHTML = `<button type="button" data-act="up">↑ ${L("Nach oben", "Move up")}</button>
    <button type="button" data-act="down">↓ ${L("Nach unten", "Move down")}</button>
    <button type="button" data-act="regroup">${L("Gruppe ändern …", "Change group …")}</button>
    <hr><button type="button" data-act="remove" class="danger">${L("Aus Favoriten entfernen", "Remove from watchlist")}</button>`;
  m.onclick = async (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (!act) return;
    if (act === "regroup") return openRegroup(sym, anchor);
    closeMenu();
    if (act === "remove") return removeFav(sym);
    try { setFavs(await favApi({ action: "move", symbol: sym, dir: act })); }
    catch (err) { toast(err.message); }
  };
  placeMenu(anchor);
}

function openRegroup(sym, anchor) {
  const f = favOf(sym);
  const classes = [...new Set([...state.classOrder, ...state.favs.map((x) => x.cls)])];
  const subs = [...new Set(state.favs.map((x) => x.sub).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
  const m = $("menu");
  m.innerHTML = `<form id="regroup">
      <strong>${esc(dsym(f.symbol))}</strong>
      <label>${L("Assetklasse", "Asset class")}
        <input name="cls" list="clsList" value="${esc(f.cls)}" required maxlength="40"></label>
      <label>${L("Untergruppe / Sektor (leer = keine)", "Subgroup / sector (empty = none)")}
        <input name="sub" list="subList" value="${esc(f.sub || "")}" maxlength="40"></label>
      <datalist id="clsList">${classes.map((c) => `<option value="${esc(c)}">`).join("")}</datalist>
      <datalist id="subList">${subs.map((c) => `<option value="${esc(c)}">`).join("")}</datalist>
      <button class="ok" type="submit">${L("Übernehmen", "Apply")}</button>
    </form>`;
  m.onclick = null;
  $("regroup").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    closeMenu();
    try { setFavs(await favApi({ action: "regroup", symbol: sym, cls: fd.get("cls"), sub: fd.get("sub") })); }
    catch (err) { toast(err.message); }
  };
  placeMenu(anchor);
  m.querySelector("input").focus();
}

// ---------------------------------------------------------------- Kurse

let quoteBusy = false;
async function refreshQuotes() {
  const syms = state.favs.map((f) => f.symbol);
  if (!syms.length || quoteBusy) return;
  quoteBusy = true;
  try {
    const d = await api("api/quotes?symbols=" + encodeURIComponent(syms.join(",")) + curQ());
    for (const q of d.quotes) state.quotes[q.symbol] = q;
    renderList();
  } catch (e) { /* nächster Versuch beim nächsten Takt */ }
  finally { quoteBusy = false; }
}
