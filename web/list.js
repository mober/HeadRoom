"use strict";
// Favoritenliste links: laden, rendern, Gruppen, Sortieren, Drag & Drop, Menü je Zeile und Kurse (alle 60 s).
// Favoriten liegen je Benutzer auf dem Server (data/users/<name>/favorites.json); neue Benutzer starten mit der Startliste.

const favApi = (body) => api("api/favorites", { list: state.listId, ...body }); // Titel-Aktionen gelten für die aktive Liste

async function loadFavs() {
  setFavs(await api("api/favorites"));
}
async function resetFavsToTemplate() {
  setFavs(await favApi({ action: "reset" }));
  state.quotes = {};
  refreshQuotes();
}
function setFavs(d) {
  state.lists = d.lists;
  state.classOrder = d.classOrder;
  if (!activeList()) state.listId = state.lists[0].id; // gelöscht oder auf diesem Gerät noch keine gewählt
  store.set("activeList", state.listId);
  state.favs = activeList().items;
  renderListHead();
  renderList();
  renderStarters();
  syncStars();
}

async function addFav(item) {
  try {
    setFavs(await favApi({ action: "add", ...item }));
    toast(L(`${item.name || item.symbol} zu „${listName()}“ hinzugefügt`, `${item.name || item.symbol} added to “${listName()}”`));
    refreshQuotes();
  } catch (e) { toast(L("Speichern fehlgeschlagen: ", "Could not save: ") + e.message); }
}
async function removeFav(sym) {
  const name = favOf(sym)?.name || sym;
  try {
    setFavs(await favApi({ action: "remove", symbol: sym }));
    toast(L(`${name} aus „${listName()}“ entfernt`, `${name} removed from “${listName()}”`));
  } catch (e) { toast(L("Entfernen fehlgeschlagen: ", "Could not remove: ") + e.message); }
}
function toggleFav(item) { return isFav(item.symbol) ? removeFav(item.symbol) : addFav(item); }

// ---------- Mehrere Listen: Auswahl über der Liste („Depot ▾“), anlegen, umbenennen, sortieren, löschen

function renderListHead() {
  $("listName").textContent = listName();
  $("listBtn").title = L("Liste wechseln oder verwalten", "Switch or manage lists");
}

function switchList(id) {
  if (id === state.listId) return;
  state.listId = id;
  setFavs({ lists: state.lists, classOrder: state.classOrder });
  refreshQuotes(); // Kurse nur der aktiven Liste laden
  $("list").scrollTop = 0;
}

async function listAction(body, okMsg) {
  try {
    const d = await api("api/favorites", body);
    if (d.created) state.listId = d.created; // neue Liste gleich öffnen
    setFavs(d);
    refreshQuotes();
    if (okMsg) toast(okMsg);
  } catch (err) { toast(err.message); }
}

function openListMenu() {
  const m = $("menu"), many = state.lists.length > 1, i = state.lists.indexOf(activeList());
  m.innerHTML = state.lists.map((l) =>
    `<button type="button" role="menuitemradio" data-list="${esc(l.id)}" aria-checked="${l.id === state.listId}">${esc(l.name)}<span class="n">${l.items.length}</span></button>`).join("") +
    `<hr><button type="button" data-lact="new">＋ ${L("Neue Liste …", "New list …")}</button>
    <button type="button" data-lact="rename">${L("Umbenennen …", "Rename …")}</button>` +
    (many ? `${i > 0 ? `<button type="button" data-lact="up">↑ ${L("Liste nach oben", "Move list up")}</button>` : ""}
      ${i < state.lists.length - 1 ? `<button type="button" data-lact="down">↓ ${L("Liste nach unten", "Move list down")}</button>` : ""}
      <hr><button type="button" data-lact="delete" class="danger">${L("Liste löschen …", "Delete list …")}</button>` : "");
  m.onclick = (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.dataset.list) { closeMenu(); return switchList(b.dataset.list); }
    const act = b.dataset.lact, cur = activeList();
    if (act === "new" || act === "rename") return openListNameForm(act);
    closeMenu();
    if (act === "up" || act === "down") return listAction({ action: "moveList", list: cur.id, dir: act });
    if (act === "delete" && confirm(L(`Liste „${cur.name}“ mit ${cur.items.length} Titeln löschen?\n\nZeichnungen bleiben erhalten, auch für Titel, die nur in dieser Liste stehen.`,
      `Delete the list “${cur.name}” with ${cur.items.length} symbols?\n\nDrawings are kept, even for symbols that are only in this list.`))) {
      listAction({ action: "deleteList", list: cur.id }, L(`Liste „${cur.name}“ gelöscht`, `List “${cur.name}” deleted`));
    }
  };
  placeMenu($("listBtn"));
}

function openListNameForm(act) {
  const m = $("menu"), rename = act === "rename";
  m.innerHTML = `<form id="listForm">
      <strong>${rename ? L("Liste umbenennen", "Rename list") : L("Neue Liste", "New list")}</strong>
      <label>${L("Name", "Name")}<input name="name" value="${rename ? esc(listName()) : ""}" required maxlength="40" autocomplete="off"
        placeholder="${L("z. B. Depot, Beobachten, Dividenden", "e.g. Portfolio, Watching, Dividends")}"></label>
      <button class="ok" type="submit">${rename ? L("Umbenennen", "Rename") : L("Anlegen", "Create")}</button>
    </form>`;
  m.onclick = null;
  $("listForm").onsubmit = (e) => {
    e.preventDefault();
    const name = new FormData(e.target).get("name").trim();
    closeMenu();
    if (rename) listAction({ action: "renameList", list: state.listId, name });
    else listAction({ action: "createList", name }, L(`Liste „${name}“ angelegt – über ☆ oder ⋯ füllen`, `List “${name}” created – fill it via ☆ or ⋯`));
  };
  placeMenu($("listBtn"));
  const inp = m.querySelector("input");
  inp.focus();
  inp.select();
}

$("listBtn").addEventListener("click", (e) => { e.stopPropagation(); openListMenu(); });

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
  const setups = typeof hasSetups === "function" && hasSetups();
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
      <div style="min-width:0"><div class="sym"><span class="sym-t">${esc(dsym(f.symbol))}</span>${typeof posBadge === "function" ? posBadge(f.symbol, q) : ""}</div><div class="nm">${typeof setupBadges === "function" ? setupBadges(f.symbol) : ""}${esc(dname(f.name))}</div></div>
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
  if (typeof hmRefresh === "function") hmRefresh(); // offene Heatmap zeigt dieselben Titel und Kurse
  if (typeof rkListChanged === "function") rkListChanged(); // Ranking: andere Liste/Währung → neu laden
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

// ---------- Menü je Zeile


function openRowMenu(sym, anchor) {
  const m = $("menu");
  m.innerHTML = `<button type="button" data-act="up">↑ ${L("Nach oben", "Move up")}</button>
    <button type="button" data-act="down">↓ ${L("Nach unten", "Move down")}</button>
    <button type="button" data-act="regroup">${L("Gruppe ändern …", "Change group …")}</button>` +
    (state.lists.length > 1 ? `<hr><button type="button" data-act="copyTo">${L("In andere Liste kopieren …", "Copy to another list …")}</button>
    <button type="button" data-act="moveTo">${L("In andere Liste verschieben …", "Move to another list …")}</button>` : "") +
    `<hr><button type="button" data-act="remove" class="danger">${esc(L(`Aus „${listName()}“ entfernen`, `Remove from “${listName()}”`))}</button>`;
  m.onclick = async (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (!act) return;
    if (act === "regroup") return openRegroup(sym, anchor);
    if (act === "copyTo" || act === "moveTo") return openListPick(sym, anchor, act);
    closeMenu();
    if (act === "remove") return removeFav(sym);
    try { setFavs(await favApi({ action: "move", symbol: sym, dir: act })); }
    catch (err) { toast(err.message); }
  };
  placeMenu(anchor);
}

// Zielliste fürs Kopieren/Verschieben wählen
function openListPick(sym, anchor, act) {
  const m = $("menu"), f = favOf(sym);
  const others = state.lists.filter((l) => l.id !== state.listId);
  m.innerHTML = `<div class="menu-head">${act === "moveTo" ? L("Verschieben nach", "Move to") : L("Kopieren nach", "Copy to")}</div>` +
    others.map((l) => {
      const has = l.items.some((x) => x.symbol === sym);
      return `<button type="button" data-to="${esc(l.id)}">${esc(l.name)}${has ? `<span class="n">${L("schon drin", "already there")}</span>` : ""}</button>`;
    }).join("");
  m.onclick = async (e) => {
    const b = e.target.closest("[data-to]");
    if (!b) return;
    closeMenu();
    const dest = state.lists.find((l) => l.id === b.dataset.to);
    try {
      setFavs(await favApi({ action: act, symbol: sym, to: dest.id }));
      toast(act === "moveTo" ? L(`${f.name} → „${dest.name}“ verschoben`, `${f.name} moved to “${dest.name}”`)
        : L(`${f.name} → „${dest.name}“ kopiert`, `${f.name} copied to “${dest.name}”`));
    } catch (err) { toast(err.message); }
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

const quoteBusy = {}; // je Währung – eine Abfrage in der alten Währung blockiert nicht die neue
// fresh: Takt im Hintergrund – der Server wartet dann auf Yahoo statt einen abgelaufenen Stand zu liefern
async function refreshQuotes(cur = settings.cur, fresh = false) {
  const syms = state.favs.map((f) => f.symbol);
  if (!syms.length || quoteBusy[cur]) return;
  quoteBusy[cur] = true;
  try {
    const d = await api("api/quotes?symbols=" + encodeURIComponent(syms.join(",")) + (cur ? "&cur=" + cur : "") + (fresh ? "&fresh=1" : ""));
    const into = (quoteCache[cur] ||= {}); // Antwort nach einem Umschalten landet im Speicher ihrer Währung
    for (const q of d.quotes) { into[q.symbol] = q; learnFx(q); }
    if (cur === settings.cur) renderList();
    saveQuoteSnap();
    if (typeof loadScan === "function") loadScan(); // Setups höchstens alle 10 Min. oder bei geänderter Liste (swing.js)
    if (!fresh && typeof freshSoon === "function") freshSoon(); // abgelaufener Stand → 5 s später frisch (app.js)
  } catch (e) { /* nächster Versuch beim nächsten Takt */ }
  finally { quoteBusy[cur] = false; }
}

// Beim Umschalten der Währung: Titel ohne Kurs in der neuen Währung aus der alten umrechnen (ein Faktor je Titel),
// damit die Liste sofort stimmt. Die Tagesänderung bleibt dabei die alte, bis die echten Kurse da sind.
function deriveQuotes(from, to) {
  const src = quoteCache[from] || {}, dst = state.quotes;
  for (const f of state.favs) {
    const q = src[f.symbol], h = fxHint[f.symbol];
    if (dst[f.symbol] || !q || q.error || q.price == null) continue;
    let k, extra;
    if (to === "EUR") {
      if (!h) continue;
      k = h[0];
      extra = h[1] === "EUR" ? { currency: "EUR" } : { currency: "EUR", origCurrency: h[1], fx: k };
    } else {
      k = q.origCurrency ? 1 / q.fx : h ? 1 / h[0] : null;
      if (!k || !isFinite(k)) continue;
      extra = { currency: q.origCurrency || h?.[1] || "", origCurrency: undefined, fx: undefined };
    }
    dst[f.symbol] = { ...q, ...extra, price: q.price * k, spark: q.spark ? q.spark.map((v) => v * k) : q.spark };
  }
}

// Faktoren für Euro vorab holen (beim Öffnen der Einstellungen, wo die Währung umgestellt wird), wenn welche fehlen
function prefetchEurQuotes() {
  if (settings.cur === "EUR" || !state.favs.some((f) => !fxHint[f.symbol])) return;
  refreshQuotes("EUR");
}
