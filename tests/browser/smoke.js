// Rauchtest im Browser (von smoke.py in index.html eingeschleust): klickt durch die Ansichten, schaltet Design und
// Währung um und prüft nach jedem Schritt, ob genau die erwartete Ansicht sichtbar ist. Ergebnis als JSON in
// einem pre-Element mit id smoke-result – smoke.py liest es aus dem DOM. Fehler in der Konsole zählen als Fehlschlag.
"use strict";
(() => {
  const errors = [];
  addEventListener("error", (e) => errors.push("error: " + e.message));
  addEventListener("unhandledrejection", (e) => errors.push("rejection: " + ((e.reason && e.reason.message) || e.reason)));
  const origError = console.error;
  console.error = (...a) => { errors.push("console: " + a.map(String).join(" ")); origError(...a); };

  const mobile = innerWidth <= 760;
  const checks = [];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (cond, ms = 8000) => { for (let t = 0; t < ms && !cond(); t += 100) await wait(100); return cond(); };
  const check = (name, ok, detail = "") => checks.push({ name, ok: !!ok, detail: String(detail) });
  const visible = () => ["empty", "view", "pf", "hm", "rk"].filter((id) => !document.getElementById(id).hidden);
  const click = (sel) => { const el = typeof sel === "string" ? document.querySelector(sel) : sel; if (el) el.click(); return !!el; };

  // Genau eine Ansicht sichtbar, die richtige; Knopf gedrückt; Adresse; auf dem Handy die Ansicht vorn
  function expectView(step, name, el, hash, btn) {
    const vis = visible();
    check(`${step}: Ansicht ${name}`, currentView === name && vis.length === 1 && vis[0] === el, `current=${currentView} sichtbar=${vis}`);
    if (hash) check(`${step}: Adresse ${hash}`, location.hash === hash, location.hash);
    for (const b of ["pfBtn", "hmBtn", "rkBtn"]) {
      const pressed = document.getElementById(b).getAttribute("aria-pressed") === "true";
      if (pressed !== (b === btn)) check(`${step}: Knopf ${b}`, false, `aria-pressed=${pressed}`);
    }
    if (mobile) check(`${step}: Handy – Ansicht vorn`, document.body.classList.contains("show-main"));
  }

  async function run() {
    await until(() => state.favs.length > 0, 15000);
    check("Liste geladen", state.favs.length > 0, `${state.favs.length} Titel`);
    await until(() => Object.keys(state.quotes).length > 0, 15000);

    if (mobile) check("Start (Handy): Liste vorn", !document.body.classList.contains("show-main"));
    else check("Start: erster Titel im Chart", currentView === "detail" && !document.getElementById("view").hidden, currentView);

    check("Depot-Knopf da", await until(() => !document.getElementById("pfBtn").hidden));
    click("#pfBtn");
    await wait(300);
    expectView("Depot", "portfolio", "pf", "#depot", "pfBtn");
    check("Depot: Tabelle", await until(() => document.querySelector("#pf .pf-table [data-pfsym]"), 20000));
    click("[data-pfchg='1W']");
    check("Depot: Zeitraum 7 Tage", document.querySelector("[data-pfchg='1W']")?.getAttribute("aria-pressed") === "true");
    if (mobile) { click("#pf .back"); await wait(200); check("Depot: Zurück → Liste vorn", !document.body.classList.contains("show-main")); }

    click("#hmBtn");
    await wait(300);
    expectView("Heatmap", "heatmap", "hm", "#heatmap", "hmBtn");
    const tiles = document.querySelectorAll("#hm [data-hmsym]").length;
    check("Heatmap: eine Kachel je Titel", tiles === state.favs.length, `${tiles} Kacheln, ${state.favs.length} Titel`);
    click("[data-hmperiod='1M']");
    check("Heatmap: Zeitraum 1 Monat", document.querySelector("[data-hmperiod='1M']")?.getAttribute("aria-pressed") === "true");
    const tile = document.querySelector("#hm [data-hmsym]");
    const tileSym = tile?.dataset.hmsym;
    click(tile);
    await wait(300);
    expectView("Kachel → Chart", "detail", "view", "#s=" + encodeURIComponent(tileSym), null);

    click("#rkBtn");
    await wait(300);
    expectView("Ranking", "ranking", "rk", "#ranking", "rkBtn");
    check("Ranking: Tabelle", await until(() => document.querySelectorAll("#rk [data-rksym]").length === state.favs.length, 25000),
      `${document.querySelectorAll("#rk [data-rksym]").length} Zeilen`);
    click("[data-rksort='r1M']");
    check("Ranking: nach 1 Monat sortiert", document.querySelector("[data-rksort='r1M']")?.getAttribute("aria-pressed") === "true");
    const row = document.querySelector("#rk [data-rksym]");
    const rowSym = row?.dataset.rksym;
    click(row);
    await wait(300);
    expectView("Zeile → Chart", "detail", "view", "#s=" + encodeURIComponent(rowSym), null);
    check("Chart: Titel im Kopf", document.getElementById("vName").textContent.length > 0);

    // Zeichnen (draw.js, draw-shapes.js, draw-input.js): Position anlegen, rückgängig, wiederholen
    if (await until(() => lastCandles.length > 0, 15000)) {
      const before = draw.items.length, last = lastCandles[lastCandles.length - 1].close;
      addPositionDrawing(last, last * 1.1, last * 0.95);
      await wait(200);
      check("Zeichnen: Position angelegt", draw.items.length === before + 1 && document.querySelectorAll("#drawLayer *").length > 0,
        `${before} → ${draw.items.length} Zeichnungen, ${document.querySelectorAll("#drawLayer *").length} SVG-Elemente`);
      undoDraw();
      check("Zeichnen: rückgängig", draw.items.length === before);
      redoDraw();
      check("Zeichnen: wiederholt", draw.items.length === before + 1);
    } else check("Chart: Kerzen geladen", false);

    const dark = document.documentElement.dataset.theme;
    click("#theme");
    await wait(300);
    check("Design umgeschaltet", document.documentElement.dataset.theme !== dark, `${dark} → ${document.documentElement.dataset.theme}`);
    const cur = settings.cur;
    click("#curSwitch");
    await wait(1500);
    check("Währung umgeschaltet", settings.cur !== cur, `"${cur}" → "${settings.cur}"`);

    if (await until(() => !document.getElementById("regimeBtn").hidden, 15000)) {
      click("#regimeBtn");
      check("Marktampel: Signale", document.querySelectorAll("#menu .rg-row").length >= 4);
      closeMenu();
    } else check("Marktampel: sichtbar", false, "keine Daten");

    // Suche (search.js, /api/search): Server-Antwort und Treffer in der Liste unter dem Suchfeld
    let found = null;
    try { found = await api("api/search?q=siemens"); } catch (e) { found = { error: e.message }; }
    check("Suche: Server antwortet", Array.isArray(found?.results) && found.results.length > 0,
      found?.error || `${found?.results?.length} Treffer`);
    const q = document.getElementById("q");
    q.value = "siemens";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    check("Suche: Treffer angezeigt", await until(() => document.querySelectorAll("#results .res[data-i]").length > 0, 15000));
    q.value = "";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    hideResults();

    // Menüs der Liste (lists.js, list-menu.js)
    openListMenu();
    check("Listen-Menü", !document.getElementById("menu").hidden && document.querySelectorAll("#menu [data-list]").length === state.lists.length);
    closeMenu();
    const firstRow = document.querySelector("#list .row");
    openRowMenu(state.favs[0].symbol, firstRow);
    check("Zeilen-Menü", !document.getElementById("menu").hidden && document.querySelectorAll("#menu [data-act]").length >= 3);
    closeMenu();

    // Liste → Chart (auf dem Handy: Chart vorn)
    click(document.querySelectorAll("#list .row")[1]);
    await wait(300);
    expectView("Liste → Chart", "detail", "view", null, null);
    await wait(1500);

    // Takte (poll in util.js): läuft, hält bei when() = false und nach stop(), keine zwei Läufe gleichzeitig
    check("Takte angemeldet", pollers.length >= 7 && pollers.filter((p) => p.active).length >= 7, `${pollers.length} Takte`);
    let runs = 0, gate = true, slow = 0;
    const tp = poll({ every: 1000, when: () => gate, run: async () => { runs++; slow++; await wait(1500); slow--; } }).start();
    await wait(50);
    check("Takt: läuft sofort", runs === 1, runs);
    tp.now();
    check("Takt: kein zweiter Lauf gleichzeitig", runs === 1 && slow === 1, `${runs} Läufe`);
    await wait(2600);
    check("Takt: wiederholt", runs >= 2, runs);
    gate = false; const r1 = runs; await wait(2200);
    check("Takt: when() = false hält an", runs === r1, `${r1} → ${runs}`);
    gate = true; tp.stop(); await wait(2200);
    check("Takt: stop() hält an", runs === r1, `${r1} → ${runs}`);
    let fails = 0;
    const fp = poll({ every: 500, run: () => { fails++; throw new Error("absichtlich"); } }).start();
    await wait(1700); fp.stop();
    check("Takt: läuft nach Fehler weiter", fails >= 2, fails);

    // localStorage: jeder Schlüssel in STORAGE_KEYS (util.js) eingetragen; Abmelden lässt nichts vom Konto zurück
    const unknown = Object.keys(localStorage).filter((k) => !(k in STORAGE_KEYS));
    check("localStorage: alle Schlüssel eingetragen", unknown.length === 0, unknown.join(", "));
    check("localStorage: Konto vermerkt", store.get("owner") === account.me?.user, store.get("owner"));
    check("localStorage: Kursstand da", localStorage.getItem("quoteSnap") != null);
    clearAccountData(); // wie beim Abmelden, ohne die Seite neu zu laden
    store.set("quoteSnap", { x: 1 }); // ein Takt danach darf nichts zurückschreiben
    const left = Object.keys(localStorage).filter((k) => ["sync", "account"].includes(STORAGE_KEYS[k]));
    check("Abmelden: Konto-Daten weg", left.length === 0, left.join(", "));
    check("Keine Fehler in der Konsole", errors.length === 0, errors.join(" | "));
  }

  const done = (extra) => {
    const pre = document.createElement("pre");
    pre.id = "smoke-result";
    pre.textContent = JSON.stringify({ mobile, checks, errors, ...extra });
    document.body.appendChild(pre);
  };
  addEventListener("load", () => run().then(() => done(), (e) => done({ crash: String(e && e.stack || e) })));
})();
