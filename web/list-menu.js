"use strict";
// Menü je Zeile der Favoritenliste: entfernen, in andere Liste kopieren/verschieben, Gruppe ändern (list.js).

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

