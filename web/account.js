"use strict";
// Konto: Anmeldung, Einstellungen je Benutzer (Abgleich mit dem Server), Passwort ändern, Benutzerverwaltung (Admin).
// Die Einstellungen liegen wie bisher im localStorage (die Seite liest sie beim Laden), werden aber nach dem Login
// mit dem Server abgeglichen: Der Stand des Servers gewinnt, Änderungen gehen alle 2 s zurück an den Server.
// Nutzt util.js: api, $, esc, toast; i18n.js: L; settings.js: renderDrawer, openDrawer.

const SYNC_KEYS = storageKeys("sync"); // Liste in util.js (STORAGE_KEYS)
const account = { me: null, lastSent: null, users: null };

function readPrefs() {
  const out = {};
  for (const k of SYNC_KEYS) {
    try { const v = localStorage.getItem(k); if (v != null) out[k] = v; } catch (e) {}
  }
  return out;
}
const prefsKey = (p) => JSON.stringify(Object.keys(p).sort().map((k) => [k, p[k]]));

// Beim Start: angemeldet? Sonst Login zeigen. Gibt true zurück, wenn die App starten darf.
async function ensureAuth() {
  let me;
  try { me = await api("api/me"); }
  catch (e) {
    // Netzfehler (fetch wirft TypeError) ≠ nicht angemeldet: offline nicht das Login-Fenster zeigen
    if (e instanceof TypeError) showOffline(); else showLogin();
    return false;
  }
  account.me = me;
  // Anderes Konto als zuletzt auf diesem Gerät (z. B. Sitzung abgelaufen, ohne Abmelden neu angemeldet): Daten und
  // Einstellungen des vorigen Kontos weg, sonst sähe man dessen Symbole oder übernähme dessen Einstellungen
  const owner = store.get("owner", null);
  if (owner && owner !== me.user) {
    clearAccountData();
    store.frozen = false;
    store.set("owner", me.user);
    location.reload();
    return false;
  }
  store.set("owner", me.user);
  let stored = {};
  try { stored = (await api("api/me/prefs")).prefs || {}; } catch (e) {}
  // Nur die bekannten Schlüssel vergleichen; ein gespeicherter Stand ohne diese (z. B. {"reset": …} nach dem
  // Zurücksetzen durch den Admin) heißt „alles auf Standard“ und löscht auch die Einstellungen auf diesem Gerät
  const server = Object.fromEntries(Object.entries(stored).filter(([k]) => SYNC_KEYS.includes(k)));
  const local = readPrefs();
  if (Object.keys(stored).length && prefsKey(server) !== prefsKey(local)) {
    for (const k of SYNC_KEYS) {
      try { k in server ? localStorage.setItem(k, server[k]) : localStorage.removeItem(k); } catch (e) {}
    }
    // Sprache, Design und Einstellungen wirken beim Laden der Seite → einmal neu laden (Schutz gegen Schleifen)
    let again = true;
    try { again = sessionStorage.getItem("prefsReload") !== prefsKey(server); sessionStorage.setItem("prefsReload", prefsKey(server)); } catch (e) {}
    if (again) { location.reload(); return false; }
  }
  account.lastSent = Object.keys(stored).length ? prefsKey(readPrefs()) : null; // neuer Benutzer: aktuellen Stand gleich senden
  syncPrefs();
  setInterval(syncPrefs, 2000);
  addEventListener("pagehide", () => syncPrefs(true));
  renderAccountWarning();
  renderUserButton();
  return true;
}

// ---------------------------------------------------------------- Benutzer-Knopf oben rechts

function renderUserButton() {
  const b = $("userBtn");
  if (!b || !account.me) return;
  $("userName").textContent = account.me.user;
  b.title = L(`Angemeldet als ${account.me.user}`, `Signed in as ${account.me.user}`);
  b.setAttribute("aria-label", b.title);
  b.hidden = false;
}

$("userBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  const me = account.me;
  if (!me) return;
  const m = $("menu");
  m.innerHTML = `<div class="menu-head">${L("Angemeldet als", "Signed in as")} <b>${esc(me.user)}</b> · ${me.role === "admin" ? "Admin" : L("Benutzer", "User")}</div>
    <hr>
    <button type="button" data-uact="password">${L("Passwort ändern …", "Change password …")}</button>
    ${me.role === "admin" ? `<button type="button" data-uact="users">${L("Benutzer verwalten …", "Manage users …")}</button>` : ""}
    <button type="button" data-uact="settings">${L("Einstellungen …", "Settings …")}</button>
    <hr>
    <button type="button" data-uact="logout" class="danger">${L("Abmelden", "Sign out")}</button>`;
  m.onclick = (ev) => {
    const act = ev.target.closest("[data-uact]")?.dataset.uact;
    if (!act) return;
    closeMenu();
    if (act === "logout") return logout();
    openDrawer();
    // direkt zum passenden Abschnitt im Menü springen
    const target = act === "password" ? $("pwForm") : act === "users" ? $("userList") : null;
    if (target) {                       // eingeklappten Konto-Bereich dafür aufklappen
      accountGroupOpen = true;
      if ($("accountGroup")) $("accountGroup").open = true;
    }
    if (target) setTimeout(() => {
      target.scrollIntoView({ block: "start", behavior: "smooth" });
      if (act === "password") target.querySelector("input[name=old]").focus({ preventScroll: true });
    }, 250);
  };
  placeMenu($("userBtn"));
});

function syncPrefs(leaving) {
  if (!account.me) return;
  const prefs = readPrefs(), key = prefsKey(prefs);
  if (key === account.lastSent) return;
  account.lastSent = key;
  const body = JSON.stringify({ prefs });
  if (leaving) fetch("api/me/prefs", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true });
  else api("api/me/prefs", { prefs }).catch(() => { account.lastSent = null; }); // beim nächsten Takt erneut
}

// ---------------------------------------------------------------- Login

// Ohne Verbindung (z. B. installierte App im Funkloch): Hinweis statt Login, neu laden sobald wieder online
function showOffline() {
  if ($("offline")) return;
  const el = document.createElement("div");
  el.className = "login";
  el.id = "offline";
  el.innerHTML = `<div class="login-box" role="alert">
      <div class="login-brand">${document.querySelector(".login-brand").innerHTML}</div>
      <h1>${L("Keine Verbindung", "No connection")}</h1>
      <p class="muted">${L("Headroom braucht eine Internetverbindung für Kurse und Charts. Sobald du wieder online bist, geht es automatisch weiter.",
        "Headroom needs an internet connection for prices and charts. It continues automatically once you are back online.")}</p>
      <button class="btn primary" type="button">${L("Erneut versuchen", "Try again")}</button>
    </div>`;
  el.querySelector("button").onclick = () => location.reload();
  document.body.appendChild(el);
  document.body.classList.add("logged-out");
  addEventListener("online", () => location.reload(), { once: true });
}

on("unauthorized", () => showLogin()); // api() in util.js
function showLogin() {
  if (!$("login").hidden) return;
  $("login").hidden = false;
  document.body.classList.add("logged-out");
  setTimeout(() => $("loginForm").querySelector("input").focus(), 50);
}

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target), err = $("loginErr"), btn = e.target.querySelector("button");
  err.hidden = true;
  btn.disabled = true;
  try {
    await api("api/login", { username: fd.get("username"), password: fd.get("password") });
    try { sessionStorage.removeItem("prefsReload"); } catch (x) {}
    location.reload(); // mit den Einstellungen dieses Benutzers neu starten
  } catch (x) {
    err.textContent = x.message;
    err.hidden = false;
    btn.disabled = false;
    e.target.querySelector('input[name="password"]').select();
  }
});

async function logout() {
  const prefs = readPrefs();
  try { await api("api/me/prefs", { prefs }); } catch (e) {} // letzten Stand sichern
  try { await api("api/logout", {}); } catch (e) {}
  // Einstellungen und Daten des Kontos vom Gerät nehmen, damit der nächste Benutzer sie hier nicht sieht oder erbt
  clearAccountData();
  account.me = null;
  location.reload();
}

function renderAccountWarning() {
  const el = $("acctWarn");
  if (!el) return;
  el.hidden = !account.me?.mustChange;
  el.innerHTML = `⚠ ${L("Du nutzt noch ein Startpasswort. Bitte ändere es:", "You are still using an initial password. Please change it:")} <a href="#" id="acctWarnLink">${L("Menü ☰ → Konto", "Menu ☰ → Account")}</a>`;
}
document.addEventListener("click", (e) => {
  if (e.target.id !== "acctWarnLink") return;
  e.preventDefault();
  openDrawer();
});

// ---------------------------------------------------------------- Abschnitte im Menü (von renderDrawer eingefügt)

// Konto und (für Admins) Benutzerverwaltung als ein einklappbarer Bereich, damit sie nicht
// gleichrangig über den eigentlichen Einstellungen stehen. Offen-Zustand überlebt Neuaufbau des Menüs.
let accountGroupOpen = false;

function accountSectionsHtml() {
  const me = account.me;
  if (!me) return "";
  const isAdmin = me.role === "admin";
  const role = isAdmin ? L("Admin", "Admin") : L("Benutzer", "User");
  const open = accountGroupOpen || me.mustChange;
  let html = `
    <section class="set-sec">
      <details class="set-group" id="accountGroup"${open ? " open" : ""}>
        <summary>
          <h3>${isAdmin ? L("Konto & Benutzerverwaltung", "Account & user management") : L("Konto", "Account")}</h3>
          <span class="set-group-hint">${esc(me.user)} · ${role}${me.mustChange ? " · ⚠" : ""}</span>
        </summary>
        <div class="set-row"><span>${L("Angemeldet als", "Signed in as")} <b>${esc(me.user)}</b> · ${role}</span>
          <button type="button" class="btn" id="logoutBtn">${L("Abmelden", "Sign out")}</button></div>
        <p>${L("Deine Favoriten, Zeichnungen und Einstellungen liegen in deinem Konto – auf jedem Gerät gleich, sobald du dich anmeldest.",
          "Your watchlist, drawings and settings are stored in your account – the same on every device once you sign in.")}</p>
        <h4>${L("Passwort ändern", "Change password")}</h4>
        ${me.mustChange ? `<p class="warn">⚠ ${L("Startpasswort – bitte jetzt ändern.", "Initial password – please change it now.")}</p>` : ""}
        <form class="set-form" id="pwForm" autocomplete="on">
          <input type="text" name="username" value="${esc(me.user)}" autocomplete="username" hidden>
          <label>${L("Bisheriges Passwort", "Current password")}<input type="password" name="old" autocomplete="current-password" required></label>
          <label>${L("Neues Passwort (mind. 6 Zeichen)", "New password (min. 6 characters)")}<input type="password" name="new" autocomplete="new-password" minlength="6" required></label>
          <label>${L("Neues Passwort wiederholen", "Repeat new password")}<input type="password" name="new2" autocomplete="new-password" minlength="6" required></label>
          <button type="submit" class="btn primary">${L("Passwort ändern", "Change password")}</button>
        </form>`;
  if (isAdmin) {
    html += `
        <h4>${L("Benutzer", "Users")}</h4>
        <div id="userList"><p>${L("Lade …", "Loading …")}</p></div>
        <form class="set-form" id="addUserForm" autocomplete="off">
          <strong>${L("Neuen Benutzer anlegen", "Add user")}</strong>
          <label>${L("Benutzername", "Username")}<input name="username" pattern="[a-zA-Z0-9._\\-]{2,32}" required autocomplete="off"></label>
          <label>${L("Startpasswort (mind. 6 Zeichen)", "Initial password (min. 6 characters)")}<input name="password" type="text" minlength="6" required autocomplete="off"></label>
          <label>${L("Rolle", "Role")}<select name="role"><option value="user">${L("Benutzer", "User")}</option><option value="admin">Admin</option></select></label>
          <button type="submit" class="btn primary">${L("Anlegen", "Add")}</button>
          <p>${L("Der neue Benutzer startet mit der Startliste und wird beim ersten Login gebeten, sein Passwort zu ändern.",
            "The new user starts with the starter list and is asked to change the password after the first sign-in.")}</p>
        </form>`;
  }
  return html + `
      </details>
    </section>`;
}

// <details> feuert "toggle" nicht als bubbelndes Event – daher in der Capture-Phase mithören.
$("drawerBody").addEventListener("toggle", (e) => {
  if (e.target.id === "accountGroup") accountGroupOpen = e.target.open;
}, true);

function renderUserList(list) {
  const el = $("userList");
  if (!el) return;
  account.users = list;
  el.innerHTML = `<table class="users">${list.map((u) => `
    <tr data-user="${esc(u.username)}">
      <td><b>${esc(u.username)}</b>${u.username === account.me.user ? ` <span class="muted small">(${L("du", "you")})</span>` : ""}
        ${u.mustChange ? `<br><span class="muted small">${L("Startpasswort", "initial password")}</span>` : ""}</td>
      <td><select data-role ${u.username === account.me.user ? "disabled" : ""}>
        <option value="user"${u.role === "user" ? " selected" : ""}>${L("Benutzer", "User")}</option>
        <option value="admin"${u.role === "admin" ? " selected" : ""}>Admin</option></select></td>
      <td class="acts">
        <button type="button" class="btn small" data-uact="reset" title="${L("Passwort zurücksetzen", "Reset password")}">🔑</button>
        ${u.username === account.me.user ? "" : `<button type="button" class="btn small danger" data-uact="delete" title="${L("Benutzer löschen", "Delete user")}">✕</button>`}
      </td>
    </tr>`).join("")}</table>`;
}

async function loadUsers() {
  if (account.me?.role !== "admin" || !$("userList")) return;
  try { renderUserList((await api("api/users")).users); }
  catch (e) { $("userList").innerHTML = `<p class="down">${esc(e.message)}</p>`; }
}

async function userAction(body, okMsg) {
  try {
    renderUserList((await api("api/users", body)).users);
    if (okMsg) toast(okMsg);
  } catch (e) { toast(e.message); }
}

$("drawerBody").addEventListener("click", (e) => {
  if (e.target.id === "logoutBtn") return logout();
  const b = e.target.closest("[data-uact]");
  if (!b) return;
  const name = b.closest("tr").dataset.user;
  if (b.dataset.uact === "delete") {
    if (confirm(L(`Benutzer „${name}“ mit allen Favoriten, Zeichnungen und Einstellungen löschen?`, `Delete user “${name}” with all watchlist entries, drawings and settings?`))) {
      userAction({ action: "delete", username: name }, L(`${name} gelöscht`, `${name} deleted`));
    }
  } else if (b.dataset.uact === "reset") {
    const pw = prompt(L(`Neues Startpasswort für „${name}“ (mind. 6 Zeichen). Er wird beim nächsten Login gebeten, es zu ändern:`,
      `New initial password for “${name}” (min. 6 characters). They will be asked to change it at next sign-in:`));
    if (pw) userAction({ action: "reset", username: name, password: pw }, L("Passwort zurückgesetzt, alle Geräte abgemeldet", "Password reset, all devices signed out"));
  }
});

$("drawerBody").addEventListener("change", (e) => {
  const sel = e.target.closest("select[data-role]");
  if (!sel) return;
  const name = sel.closest("tr").dataset.user;
  userAction({ action: "role", username: name, role: sel.value }, L(`Rolle von ${name} geändert`, `Role of ${name} changed`));
});

$("drawerBody").addEventListener("submit", async (e) => {
  if (e.target.id === "pwForm") {
    e.preventDefault();
    const fd = new FormData(e.target);
    if (fd.get("new") !== fd.get("new2")) return toast(L("Die neuen Passwörter stimmen nicht überein", "The new passwords do not match"));
    try {
      account.me = await api("api/me/password", { old: fd.get("old"), new: fd.get("new") });
      toast(L("Passwort geändert – andere Geräte wurden abgemeldet", "Password changed – other devices were signed out"));
      renderAccountWarning();
      accountGroupOpen = true;          // nach dem Ändern nicht zuklappen
      renderDrawer();
    } catch (x) { toast(x.message); }
  } else if (e.target.id === "addUserForm") {
    e.preventDefault();
    const fd = new FormData(e.target);
    await userAction({ action: "add", username: String(fd.get("username")).toLowerCase(), password: fd.get("password"), role: fd.get("role") },
      L(`Benutzer ${String(fd.get("username")).toLowerCase()} angelegt`, `User ${String(fd.get("username")).toLowerCase()} added`));
    e.target.reset();
  }
});
