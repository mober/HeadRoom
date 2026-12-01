"use strict";
// Menü ☰ mit Einstellungen. Nutzt die globalen Funktionen aus state.js/app.js/detail.js (settings, setCurrency, setMovingAverages,
// setChartDefaults, currentChartView, setTheme …) und draw.js (drawSymbol).

const KEYS = [
  ["/", L("Suche", "Search")],
  ["↑ ↓", L("Vorheriger / nächster Titel in der Liste", "Previous / next symbol in the list")],
  ["← →", L("Chart verschieben", "Pan chart")],
  ["Alt R", L("Ansicht zurücksetzen", "Reset view")],
  ["A", L("Preisachse automatisch", "Auto-scale price axis")],
  ["L", L("Logarithmische Preisachse", "Logarithmic price axis")],
  ["F", L("Vollbild", "Full screen")],
  ["Alt T", L("Trendlinie zeichnen", "Draw trend line")],
  ["Alt H", L("Horizontale Linie", "Horizontal line")],
  ["Alt V", L("Vertikale Linie", "Vertical line")],
  ["Alt F", "Fibonacci-Retracement"],
  ["Esc", L("Zeichnen abbrechen / Auswahl aufheben / Menü schließen", "Cancel drawing / deselect / close menu")],
  [L("Entf ⌫", "Del ⌫"), L("Gewählte Zeichnung löschen", "Delete selected drawing")],
  ["⌘ D", L("Gewählte Zeichnung klonen (Windows: Strg+D)", "Clone selected drawing (Windows: Ctrl+D)")],
  [L("⌥ Ziehen", "⌥ Drag"), L("Kopie einer Zeichnung herausziehen (Windows: Alt + Ziehen)", "Drag out a copy of a drawing (Windows: Alt + drag)")],
  ["⌘ Z", L("Zeichnung rückgängig (Windows: Strg+Z)", "Undo drawing (Windows: Ctrl+Z)")],
  ["⇧ ⌘ Z", L("Wiederholen (Windows: Strg+Y)", "Redo (Windows: Ctrl+Y)")],
];

function themeChoice() {
  try { return localStorage.getItem("theme") || "system"; } catch (e) { return "system"; }
}

function renderDrawer() {
  const def = settings.chart;
  const opt = (list, sel) => list.map(([k, l]) => `<option value="${k}"${k === sel ? " selected" : ""}>${l}</option>`).join("");
  const segBtns = (name, list, sel) => `<div class="seg" role="group">${list.map(([k, l]) =>
    `<button type="button" data-${name}="${k}" aria-pressed="${k === sel}">${l}</button>`).join("")}</div>`;
  // Gleiche Liste wie die Knöpfe am Chart (inkl. RSI und MACD)
  const indChecks = indList().map(([k, l]) =>
    `<label><input type="checkbox" data-defind="${k}"${def.inds.includes(k) ? " checked" : ""}> ${esc(l)}</label>`).join("");
  const sysName = systemLang() === "de" ? "Deutsch" : "English";

  $("drawerBody").innerHTML = accountSectionsHtml() + alertsSectionHtml() + `
    <section class="set-sec">
      <h3>${L("Sprache", "Language")}</h3>
      <div class="set-row"><span>${L("Sprache", "Language")}</span>${segBtns("lang", [["system", L("System", "System")], ["de", "Deutsch"], ["en", "English"]], langPref())}</div>
      <p>${L(`„System“ nimmt die Sprache deines Geräts (gerade: ${sysName}).`, `“System” uses your device language (currently: ${sysName}).`)}</p>
    </section>

    <section class="set-sec">
      <h3>${L("Darstellung", "Appearance")}</h3>
      <div class="set-row"><span>Design</span>${segBtns("theme", [["light", L("Hell", "Light")], ["dark", L("Dunkel", "Dark")], ["system", "System"]], themeChoice())}</div>
      <p>${L("„System“ folgt der Einstellung deines Macs bzw. Handys.", "“System” follows your Mac or phone setting.")}</p>
      <div class="set-row"><span>${L("Farbschema", "Color scheme")}</span></div>
      <div class="schemes" role="group" aria-label="${L("Farbschema", "Color scheme")}">${Object.entries(SCHEMES).map(([k, sc]) => {
        const p = sc[effectiveDark() ? "dark" : "light"] || { accent: effectiveDark() ? "#4c7dff" : "#2962ff", bg: effectiveDark() ? "#0f1218" : "#f4f5f7", panel: effectiveDark() ? "#161a22" : "#ffffff" };
        return `<button type="button" class="scheme" data-scheme="${k}" aria-pressed="${k === currentScheme()}">
          <span class="pv"><span style="background:${p.bg}"></span><span style="background:${p.panel}"></span><span style="background:${p.accent}"></span></span>
          ${esc(sc.name)}</button>`;
      }).join("")}</div>
    </section>

    <section class="set-sec">
      <h3>${L("Währung", "Currency")}</h3>
      <div class="set-row"><span>${L("Kurse anzeigen in", "Show prices in")}</span>${segBtns("cur", [["", L("Originalwährung", "Original currency")], ["EUR", "Euro (€)"]], settings.cur)}</div>
      <p>${L(`In Euro wird jede Kerze mit dem Wechselkurs ihres Zeitpunkts umgerechnet (Yahoo, Tageskurse ab 2003).
         Tagesänderung und Performance enthalten dann auch die Wechselkursänderung – so, wie sie dein Depot in Euro sieht.`,
        `In euros, every candle is converted at the exchange rate of its own date (Yahoo, daily rates from 2003).
         Daily change and performance then include currency moves – the way a euro-based portfolio sees them.`)}</p>
    </section>

    <section class="set-sec">
      <h3>${L("Chart beim Öffnen", "Chart on open")}</h3>
      <p>${L("Mit dieser Ansicht startet die Seite. Änderungen über die Leiste am Chart gelten bis zum Neuladen.",
        "The page starts with this view. Changes made in the chart toolbar last until you reload.")}</p>
      <div class="set-row"><label for="defTf">${L("Zeitrahmen", "Timeframe")}</label><select id="defTf">${opt(TFS, def.tf)}</select></div>
      <div class="set-row"><label for="defCt">${L("Chartart", "Chart type")}</label><select id="defCt">${opt(CTYPES, def.ctype)}</select></div>
      <div class="set-checks">${indChecks}</div>
      <div class="set-checks">
        <label><input type="checkbox" id="defLog"${def.log ? " checked" : ""}> ${L("Log-Skala", "Log scale")}</label>
        <label><input type="checkbox" id="defExt"${def.ext ? " checked" : ""}> ${L("Vor-/Nachbörse", "Extended hours")}</label>
      </div>
      <div class="set-btns"><button type="button" class="btn" id="defFromView">${L("Aktuelle Chart-Ansicht übernehmen", "Use current chart view")}</button></div>
    </section>

    <section class="set-sec">
      <h3>${L("Gleitende Durchschnitte", "Moving averages")}</h3>
      <p>${L("SMA = einfacher Durchschnitt, EMA = exponentiell (reagiert schneller auf neue Kurse). Periode = Anzahl Kerzen.",
        "SMA = simple average, EMA = exponential (reacts faster to new prices). Period = number of candles.")}</p>
      ${settings.mas.map((m, i) => `
        <div class="set-ma">
          <span class="dot" style="background:${MA_COLORS[MA_KEYS[i]]}"></span>
          <span>${L("Linie", "Line")} ${i + 1}</span>
          <input type="number" min="2" max="500" step="1" value="${m.n}" data-man="${i}" aria-label="${L("Periode Linie", "Period line")} ${i + 1}">
          <select data-mat="${i}" aria-label="${L("Art Linie", "Type line")} ${i + 1}">${opt([["sma", "SMA"], ["ema", "EMA"]], m.type)}</select>
        </div>`).join("")}
      <div class="set-btns"><button type="button" class="btn" id="maReset">${L("Zurück auf 20 / 50 / 200", "Reset to 20 / 50 / 200")}</button></div>
    </section>

    <section class="set-sec">
      <h3>${L("Daten", "Data")}</h3>
      <p>${L("Sicherung aller Listen, Zeichnungen und Einstellungen deines Kontos als Datei. Import ersetzt den Stand in deinem Konto.",
        "Back up all lists, drawings and settings of your account as a file. Import replaces what is in your account.")}</p>
      <div class="set-btns">
        <button type="button" class="btn" id="exportBtn">${L("Exportieren", "Export")}</button>
        <button type="button" class="btn" id="importBtn">${L("Importieren …", "Import …")}</button>
        <button type="button" class="btn" id="resetFavsBtn" title="${esc(L(`Ersetzt die Titel der aktuellen Liste „${listName()}“ durch die Startliste dieser Seite. Andere Listen und Zeichnungen bleiben.`, `Replaces the symbols in the current list “${listName()}” with this site’s starter list. Other lists and drawings are kept.`))}">${L("Startliste wiederherstellen", "Restore starter list")}</button>
        <input type="file" id="importFile" accept="application/json,.json" hidden>
      </div>
    </section>

    <section class="set-sec">
      <h3>${L("Tastenkürzel", "Keyboard shortcuts")}</h3>
      <table class="keys">${KEYS.map(([k, t]) => `<tr><td>${k.split(" ").map((x) => `<kbd>${esc(x)}</kbd>`).join(" ")}</td><td>${esc(t)}</td></tr>`).join("")}</table>
    </section>

    <section class="set-sec">
      <h3>${L("Über", "About")}</h3>
      <p>${L(`Kurse und Suche: Yahoo Finance (ohne API-Key), je nach Börse bis zu 15 Min. verzögert, Crypto nahezu live.
         Charts: TradingView Lightweight Charts. Kein Anlagerat.`,
        `Prices and search: Yahoo Finance (no API key), delayed up to 15 min depending on the exchange, crypto near real time.
         Charts: TradingView Lightweight Charts. Not investment advice.`)}</p>
      <p id="yahooStatus"></p>
    </section>`;
  showYahooStatus(); // nach jedem Neuaufbau wieder füllen
  loadUsers();       // Benutzerliste (nur Admin)
  renderAlertSection(true); // Kursalarme und Telegram-Status (alerts.js)
}

async function showYahooStatus() {
  try {
    const st = await api("api/status");
    const el = $("yahooStatus");
    if (!el) return;
    el.textContent = `${L("Anfragen an Yahoo in der letzten Stunde", "Requests to Yahoo in the last hour")}: ${st.requestsLastHour.toLocaleString(LOCALE)}` +
      (st.cooldownUntil ? ` · ${L("Pause bis", "paused until")} ${new Date(st.cooldownUntil * 1000).toLocaleTimeString(LOCALE)}` : L(" · kein Limit aktiv", " · no rate limit active"));
  } catch (e) {}
}

function openDrawer() {
  renderDrawer();
  if (typeof prefetchEurQuotes === "function") prefetchEurQuotes(); // Währung schnell umschaltbar (list.js)
  $("drawer").hidden = false;
  $("drawerBackdrop").hidden = false;
  $("menuBtn").setAttribute("aria-expanded", "true");
  $("drawerClose").focus();
}
function closeDrawer() {
  if ($("drawer").hidden) return;
  $("drawer").hidden = true;
  $("drawerBackdrop").hidden = true;
  $("menuBtn").setAttribute("aria-expanded", "false");
  $("menuBtn").focus();
}
$("menuBtn").addEventListener("click", () => ($("drawer").hidden ? openDrawer() : closeDrawer()));
$("drawerClose").addEventListener("click", closeDrawer);
$("drawerBackdrop").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("drawer").hidden) { e.stopImmediatePropagation(); closeDrawer(); } }, true);

// ---------------------------------------------------------------- Änderungen übernehmen

function readDefaults() {
  return {
    tf: $("defTf").value,
    ctype: $("defCt").value,
    inds: [...document.querySelectorAll("[data-defind]")].filter((x) => x.checked).map((x) => x.dataset.defind),
    log: $("defLog").checked,
    ext: $("defExt").checked,
  };
}

$("drawerBody").addEventListener("click", (e) => {
  const lg = e.target.closest("button[data-lang]");
  if (lg) {
    if (lg.dataset.lang === langPref()) return;
    try { lg.dataset.lang === "system" ? localStorage.removeItem("lang") : localStorage.setItem("lang", lg.dataset.lang); } catch (err) {}
    location.reload(); // alle Texte und Zahlenformate am saubersten über ein Neuladen
    return;
  }
  const th = e.target.closest("button[data-theme]");
  if (th) {
    const v = th.dataset.theme;
    if (v === "system") {
      try { localStorage.removeItem("theme"); } catch (err) {}
      delete document.documentElement.dataset.theme;
      syncThemeSwitch();
      applyTheme();
      if (typeof redraw === "function") redraw();
    } else setTheme(v);
    renderDrawer();
    return;
  }
  const sc = e.target.closest(".scheme[data-scheme]");
  if (sc) {
    try { sc.dataset.scheme === "blau" ? localStorage.removeItem("scheme") : localStorage.setItem("scheme", sc.dataset.scheme); } catch (err) {}
    applyTheme(); // wendet das Schema an und färbt den Chart neu
    if (typeof redraw === "function") redraw();
    renderDrawer();
    return;
  }
  const cu = e.target.closest("button[data-cur]");
  if (cu) {
    if (cu.dataset.cur !== settings.cur) {
      setCurrency(cu.dataset.cur);
      toast(settings.cur ? L("Kurse werden in Euro angezeigt", "Prices are now shown in euros") : L("Kurse in Originalwährung", "Prices in original currency"));
    }
    renderDrawer();
    return;
  }
  if (e.target.id === "defFromView") {
    setChartDefaults(currentChartView());
    renderDrawer();
    toast(L("Aktuelle Ansicht ist jetzt Standard", "Current view is now the default"));
    return;
  }
  if (e.target.id === "maReset") {
    setMovingAverages(SETTINGS_DEFAULT.mas.map((m) => ({ ...m })));
    renderDrawer();
    return;
  }
  if (e.target.id === "exportBtn") return exportData();
  if (e.target.id === "resetFavsBtn") {
    if (!confirm(L(`Die Titel der Liste „${listName()}“ durch die Startliste ersetzen?\n\nAndere Listen und deine Zeichnungen bleiben erhalten.`,
      `Replace the symbols in the list “${listName()}” with the starter list?\n\nOther lists and your drawings are kept.`))) return;
    resetFavsToTemplate().then(() => toast(L("Startliste wiederhergestellt", "Starter list restored"))).catch((err) => toast(err.message));
    return;
  }
  if (e.target.id === "importBtn") return $("importFile").click();
});

$("drawerBody").addEventListener("change", (e) => {
  const t = e.target;
  if (t.matches("#defTf, #defCt, #defLog, #defExt, [data-defind]")) {
    setChartDefaults(readDefaults());
    return;
  }
  if (t.matches("[data-man], [data-mat]")) {
    const mas = settings.mas.map((m, i) => {
      const n = Math.round(+document.querySelector(`[data-man="${i}"]`).value);
      return { n: n >= 2 && n <= 500 ? n : m.n, type: document.querySelector(`[data-mat="${i}"]`).value };
    });
    setMovingAverages(mas);
    renderDrawer();
    return;
  }
  if (t.id === "importFile" && t.files[0]) importData(t.files[0]);
});

// ---------------------------------------------------------------- Export / Import

async function exportData() {
  try {
    syncPrefs(); // letzte Änderungen an den Einstellungen mitnehmen
    const data = await api("api/export"); // Favoriten, Zeichnungen und Einstellungen deines Kontos
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${L("headroom-sicherung", "headroom-backup")}-${data.user || ""}-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    const nd = Object.values(data.drawings || {}).reduce((s, l) => s + l.length, 0);
    const nl = data.lists.length, nf = data.lists.reduce((s, l) => s + l.items.length, 0);
    toast(L(`Exportiert: ${nl} ${nl === 1 ? "Liste" : "Listen"} mit ${nf} Titeln, ${nd} Zeichnungen`, `Exported: ${nl} ${nl === 1 ? "list" : "lists"} with ${nf} symbols, ${nd} drawings`));
  } catch (err) { toast(L("Export fehlgeschlagen: ", "Export failed: ") + err.message); }
}

async function importData(file) {
  if ($("importFile")) $("importFile").value = ""; // gleiche Datei später erneut wählbar
  let data;
  try { data = JSON.parse(await file.text()); } catch (err) { return toast(L("Die Datei ist kein gültiges JSON", "The file is not valid JSON")); }
  // Ab Version 4 mehrere Listen ("lists"), ältere Sicherungen haben eine Liste ("favorites")
  const lists = data && Array.isArray(data.lists) ? data.lists : data && Array.isArray(data.favorites) ? [{ name: "Watchlist", items: data.favorites }] : null;
  if (!data || data.app !== "watchlist" || !lists) return toast(L("Das ist keine Sicherung von Headroom", "This is not a Headroom backup"));
  const nd = Object.values(data.drawings || {}).reduce((s, l) => s + (Array.isArray(l) ? l.length : 0), 0);
  const nf = lists.reduce((s, l) => s + (Array.isArray(l.items) ? l.items.length : 0), 0);
  const when = new Date((data.exported || 0) * 1000).toLocaleDateString(LOCALE);
  if (!confirm(L(`Sicherung vom ${when} laden?\n\n${lists.length} ${lists.length === 1 ? "Liste" : "Listen"} mit ${nf} Titeln und ${nd} Zeichnungen ersetzen alle Listen und Zeichnungen in deinem Konto.`,
    `Load backup from ${when}?\n\n${lists.length} ${lists.length === 1 ? "list" : "lists"} with ${nf} symbols and ${nd} drawings will replace all lists and drawings in your account.`))) return;
  // Einstellungen: neue Sicherungen haben "prefs" (localStorage-Schlüssel), ältere "settings" (Objekt)
  let prefs = data.prefs && typeof data.prefs === "object" ? data.prefs : null;
  if (!prefs && data.settings) {
    const { theme, scheme, lang, ...rest } = data.settings;
    prefs = { settings: JSON.stringify(rest) };
    if (theme && theme !== "system") prefs.theme = theme;
    if (scheme && scheme !== "blau") prefs.scheme = scheme;
    if (lang && lang !== "system") prefs.lang = lang;
  }
  try {
    const pos = data.positions && typeof data.positions === "object" ? { positions: data.positions } : {};
    const r = await api("api/import", { lists, drawings: data.drawings || {}, ...(prefs ? { prefs } : {}), ...pos });
    toast(L(`Geladen: ${r.lists} ${r.lists === 1 ? "Liste" : "Listen"} mit ${r.favorites} Titeln, ${r.drawings} Zeichnungen${r.positions ? `, ${r.positions} Positionen` : ""}`,
      `Loaded: ${r.lists} ${r.lists === 1 ? "list" : "lists"} with ${r.favorites} symbols, ${r.drawings} drawings${r.positions ? `, ${r.positions} positions` : ""}`));
    try { sessionStorage.removeItem("prefsReload"); } catch (err) {}
    setTimeout(() => location.reload(), 800); // übernimmt beim Neuladen auch die Einstellungen aus dem Konto
  } catch (err) { toast(L("Import fehlgeschlagen: ", "Import failed: ") + err.message); }
}
