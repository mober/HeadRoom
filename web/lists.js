"use strict";
// Favoriten laden, hinzufügen, entfernen und mehrere Listen (anlegen, umbenennen, wechseln, löschen) – Anzeige: list.js.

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

