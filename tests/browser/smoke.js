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
