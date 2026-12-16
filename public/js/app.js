// CrewRoster – application bootstrap: sign-in, first-run setup, roster selection, routing.
import * as store from './store.js';
import * as cloud from './cloud.js';
import { esc, toast, closeAllModals, confirmDialog, $, $$ } from './ui.js';
import { setTimeMode } from './time.js';
import * as calendarView from './calendar.js';
import * as mapView from './map.js';
import * as statsView from './stats.js';
import * as settingsView from './settings.js';
import * as adminView from './admin.js';
import * as fleetView from './fleet.js';
import * as occView from './occ.js';
import * as notes from './notifications.js';
import * as acars from './acars.js';
import { openFlightEditor, openFlightDetails } from './flightEditor.js';
import { openSimbriefImport } from './simbrief.js';
import { openDutyEditor } from './duties.js';

const views = {
  calendar: calendarView,
  map: mapView,
  stats: statsView,
  fleet: fleetView,
  occ: occView,
  settings: settingsView,
  admin: adminView,
};
/** Views that show a roster and need one to be open. */
const ROSTER_VIEWS = ['calendar', 'map', 'stats'];
let currentView = null;
let lastActivity = Date.now();
let appShown = false;

// ---------------------------------------------------------------- sign-in screens

function showLockScreen(html) {
  $('#app').hidden = true;
  $('#lock-screen').hidden = false;
  $('#lock-content').innerHTML = html;
  const first = $('#lock-content input');
  if (first) setTimeout(() => first.focus(), 30);
}

function formError(form, msg) {
  const el = $('.form-error', form);
  el.textContent = msg;
  el.hidden = !msg;
}

function busy(btn, text) {
  btn.dataset.label = btn.dataset.label || btn.textContent;
  btn.disabled = !!text;
  btn.textContent = text || btn.dataset.label;
}

function renderNotConfigured() {
  showLockScreen(`
    <h2>Cloud sync is not set up</h2>
    <p class="muted">This copy of CrewRoster has no Firebase project configured. Add your project's web app settings to
      <code>public/js/firebase-config.js</code> as described in the README, then reload.</p>
    <button class="btn btn-primary btn-block" id="retry-btn">Reload</button>`);
  $('#retry-btn').addEventListener('click', () => location.reload());
}

function renderLogin(note = '') {
  showLockScreen(`
    <h2>Sign in</h2>
    <p class="muted">Sign in with the username and password you got from your administrator.</p>
    <form id="login-form" class="form-stack" autocomplete="on">
      <label class="field"><span>Username</span>
        <input name="username" class="upper" required autocomplete="username" autocapitalize="characters" spellcheck="false"></label>
      <label class="field"><span>Password</span>
        <input type="password" name="pw" required autocomplete="current-password"></label>
      <p class="form-error" hidden></p>
      <button class="btn btn-primary btn-block" type="submit">Sign in</button>
    </form>
    ${note ? `<p class="hint">${esc(note)}</p>` : ''}
    <p class="hint">Forgot your password? Ask your administrator.</p>
    ${cloud.usingEmulator ? '<p class="hint">⚠ Test mode: connected to the local Firebase emulator.</p>' : ''}`);

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const btn = $('button[type=submit]', f);
    formError(f, '');
    const username = f.username.value.trim();
    if (!cloud.USERNAME_RE.test(username)) return formError(f, 'Incorrect username or password.');
    busy(btn, 'Signing in…');
    try {
      await cloud.signIn(username, f.pw.value);
      // onAuth continues from here
    } catch (ex) {
      formError(f, cloud.errorText(ex));
      busy(btn, '');
      f.pw.select();
    }
  });
}

function renderSetup() {
  showLockScreen(`
    <h2>Welcome to CrewRoster</h2>
    <p class="muted">First start: create the two staff accounts. You can add pilot accounts afterwards in the
      <b>Admin</b> tab.</p>
    <form id="setup-form" class="form-stack" autocomplete="off">
      <fieldset class="setup-account">
        <legend><b>ADMIN</b> <span class="muted small">– access to all settings, accounts and rosters</span></legend>
        <label class="field"><span>Password</span><input type="password" name="adminPw" minlength="6" required autocomplete="new-password"></label>
        <label class="field"><span>Confirm password</span><input type="password" name="adminPw2" minlength="6" required autocomplete="new-password"></label>
      </fieldset>
      <fieldset class="setup-account">
        <legend><b>OCC</b> <span class="muted small">– can view and edit every roster</span></legend>
        <label class="field"><span>Password</span><input type="password" name="occPw" minlength="6" required autocomplete="new-password"></label>
        <label class="field"><span>Confirm password</span><input type="password" name="occPw2" minlength="6" required autocomplete="new-password"></label>
      </fieldset>
      <p class="hint">Passwords need at least 6 characters. The usernames are <b>ADMIN</b> and <b>OCC</b>.</p>
      <p class="form-error" hidden></p>
      <button class="btn btn-primary btn-block" type="submit">Create accounts</button>
    </form>
    <button class="link-btn" id="to-login">I already have an account</button>`);

  $('#to-login').addEventListener('click', () => renderLogin());
  $('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const btn = $('button[type=submit]', f);
    formError(f, '');
    for (const [a, b, who] of [['adminPw', 'adminPw2', 'ADMIN'], ['occPw', 'occPw2', 'OCC']]) {
      if (f[a].value.length < 6) return formError(f, `The ${who} password needs at least 6 characters.`);
      if (f[a].value !== f[b].value) return formError(f, `The ${who} passwords do not match.`);
    }
    if (f.adminPw.value === f.occPw.value) return formError(f, 'Use different passwords for ADMIN and OCC.');
    busy(btn, 'Creating accounts…');
    try {
      await cloud.setupAccounts(f.adminPw.value, f.occPw.value);
      toast('ADMIN and OCC accounts created. You are signed in as ADMIN.', 'success', 6000);
      // the ADMIN account is signed in; onAuth already fired before the profile existed, so start now
      if (starting) await starting.catch(() => {});
      await startSignedIn(cloud.currentUid());
    } catch (ex) {
      formError(f, cloud.errorText(ex));
      busy(btn, '');
    }
  });
}

async function showSignedOut() {
  teardown();
  showLockScreen('<p class="muted">Connecting…</p>');
  const { setupDone, error } = await cloud.getSetupState();
  if (error === 'rules') {
    showLockScreen(`
      <h2>Database not ready</h2>
      <p class="muted">The cloud database refused access. In the Firebase console open <b>Firestore Database → Rules</b>,
        replace the rules with the contents of <code>firestore.rules</code> from CrewRoster and click <b>Publish</b>.</p>
      <button class="btn btn-primary btn-block" id="retry-btn">Try again</button>`);
    $('#retry-btn').addEventListener('click', () => location.reload());
    return;
  }
  if (setupDone === false) renderSetup();
  else renderLogin(setupDone === null ? 'You appear to be offline. You can sign in once you are connected.' : '');
}

let starting = null;
async function startSignedIn(uid) {
  if (!uid || store.user()?.uid === uid) return;
  if (starting) return starting;
  starting = (async () => {
    let profile = null;
    try {
      profile = await cloud.readDoc(['users', uid]);
    } catch (e) {
      console.warn(e);
    }
    if (!profile) {
      // during first-run setup the profile is written right after the login is created
      if ($('#setup-form')) return;
      showLockScreen(`
        <h2>Account not found</h2>
        <p class="muted">This login has no CrewRoster profile. Ask your administrator to create your account.</p>
        <button class="btn btn-primary btn-block" id="signout-btn">Back to sign-in</button>`);
      $('#signout-btn').addEventListener('click', () => cloud.signOutAndClear());
      return;
    }
    if (profile.active !== true) {
      showLockScreen(`
        <h2>Account disabled</h2>
        <p class="muted">Your account has been disabled. Contact your administrator.</p>
        <button class="btn btn-primary btn-block" id="signout-btn">Back to sign-in</button>`);
      $('#signout-btn').addEventListener('click', () => cloud.signOutAndClear());
      return;
    }
    store.startUserSession(uid, profile);
  })().finally(() => { starting = null; });
  return starting;
}

// ---------------------------------------------------------------- app shell

const lastRosterKey = () => `crew-last-roster-${store.user()?.uid}`;

function pickInitialRoster() {
  const u = store.user();
  if (u.role === 'pilot') return store.openRoster(store.ownRosterId());
  const last = localStorage.getItem(lastRosterKey());
  return store.openRoster(last || null);
}

function selectRoster(id) {
  if (id) localStorage.setItem(lastRosterKey(), id);
  else localStorage.removeItem(lastRosterKey());
  closeAllModals();
  return store.openRoster(id || null);
}

function updateShell() {
  const u = store.user();
  if (!u) return;
  $('#tab-admin').hidden = u.role !== 'admin';
  $('#tab-occ').hidden = !store.isStaff();
  $('#user-chip').innerHTML = `<b>${esc(u.username)}</b> <span class="muted">${esc(store.ROLES[u.role] || u.role)}</span>`;
  const picker = $('#roster-picker');
  $('#roster-picker-wrap').hidden = !store.isStaff();
  if (store.isStaff()) {
    const cur = store.rosterId() || '';
    const list = store.rosters();
    picker.innerHTML = `<option value="">— choose a pilot —</option>${list.map((r) => `<option value="${esc(r.id)}" ${r.id === cur ? 'selected' : ''}>${esc(r.pilotName || r.displayName)} (${esc(r.username)})</option>`).join('')}`;
    picker.value = cur;
  }
  const hasRoster = store.isUnlocked();
  $('#btn-new-flight').disabled = !hasRoster;
  $('#btn-simbrief').disabled = !hasRoster;
}

function showApp() {
  setTimeMode(store.settings().timeMode);
  $('#lock-screen').hidden = true;
  $('#lock-content').innerHTML = '';
  $('#app').hidden = false;
  appShown = true;
  lastActivity = Date.now();
  updateShell();
  route();
}

function emptyHtml() {
  if (store.isStaff()) {
    const list = store.rosters();
    return `<div class="empty-state roster-choice">
      <h2>Choose a roster</h2>
      ${list.length ? `<p class="muted">Pick the pilot whose roster you want to view or edit.</p>
        <div class="roster-grid">${list.map((r) => `<button class="roster-card" data-roster="${esc(r.id)}">
          <b>${esc(r.pilotName || r.displayName)}</b><span class="muted mono">${esc(r.username)}</span></button>`).join('')}</div>`
        : `<p class="muted">There are no pilot rosters yet.${store.isAdmin() ? ' Create a pilot account in the Admin tab.' : ' An administrator has to create pilot accounts first.'}</p>
        ${store.isAdmin() ? '<button class="btn btn-primary" data-goto="admin">Open Admin</button>' : ''}`}
    </div>`;
  }
  return '<div class="empty-state"><p class="muted">Loading your roster…</p></div>';
}

function route() {
  if (!store.user() || !appShown) return;
  let name = (location.hash || '#calendar').slice(1).split('?')[0];
  if (!views[name] || (name === 'admin' && !store.isAdmin()) || (name === 'occ' && !store.isStaff())) {
    name = 'calendar';
    history.replaceState(null, '', '#calendar');
  }
  const needsRoster = ROSTER_VIEWS.includes(name) && !store.isUnlocked();
  const target = needsRoster ? 'empty' : name;
  if (currentView && currentView !== target) {
    views[currentView]?.hide?.();
    $(`#view-${currentView}`).hidden = true;
  }
  currentView = target;
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === name));
  const el = $(`#view-${target}`);
  el.hidden = false;
  if (target === 'empty') el.innerHTML = emptyHtml();
  else views[target].render(el);
}

function refreshCurrent() {
  if (!currentView || !store.user()) return;
  if (currentView === 'empty' || (ROSTER_VIEWS.includes(currentView) && !store.isUnlocked())) { route(); return; }
  views[currentView].render($(`#view-${currentView}`));
}

function teardown() {
  closeAllModals();
  notes.resetBell();
  acars.resetAcars();
  for (const [name, v] of Object.entries(views)) {
    v.destroy?.();
    const el = $(`#view-${name}`);
    el.innerHTML = '';
    el.hidden = true;
  }
  $('#view-empty').hidden = true;
  currentView = null;
  appShown = false;
}

async function signOut({ reason } = {}) {
  if (cloud.hasPendingWrites()) {
    await store.flush();
    if (cloud.hasPendingWrites() && !reason && !(await confirmDialog(
      'Some changes have not reached the server yet (you may be offline). If you sign out now they will be lost. Sign out anyway?',
      { okText: 'Sign out', danger: true },
    ))) return;
  }
  if (reason) sessionStorage.setItem('crew-signout-reason', reason);
  store.endSession();
  await cloud.signOutAndClear();
}

store.subscribe((type, detail) => {
  if (type === 'session') {
    showApp();
    notes.resetBell();
    acars.resetAcars();
    pickInitialRoster();
  } else if (type === 'roster') {
    setTimeMode(store.settings().timeMode);
    updateShell();
    closeAllModals();
    route();
    if (store.isUnlocked()) settingsView.offerLegacyImport();
  } else if (type === 'roster-error') {
    toast(detail || 'The roster could not be opened.', 'error');
    updateShell();
    route();
  } else if (type === 'rosters') {
    updateShell();
    if (currentView === 'empty' || currentView === 'admin') refreshCurrent();
    const id = store.rosterId();
    if (id && store.isStaff() && !store.rosters().some((r) => r.id === id)) selectRoster(null);
  } else if (type === 'airlines') {
    if (['fleet', 'settings'].includes(currentView)) refreshCurrent();
  } else if (type === 'fleet') {
    if (['fleet', 'occ'].includes(currentView)) refreshCurrent();
  } else if (type === 'reports') {
    if (['occ', 'calendar'].includes(currentView)) refreshCurrent();
  } else if (type === 'planning') {
    if (['occ', 'calendar'].includes(currentView)) refreshCurrent();
  } else if (type === 'notifications') {
    notes.refreshBell();
  } else if (type === 'acars') {
    acars.refreshAcars();
  } else if (type === 'change') {
    setTimeMode(store.settings().timeMode);
    refreshCurrent();
  } else if (type === 'save-error') {
    toast(`Not saved: ${detail}`, 'error', 7000);
  } else if (type === 'account-disabled') {
    signOut({ reason: 'Your account was disabled or removed by an administrator.' });
  } else if (type === 'role-changed') {
    toast('Your role was changed. Reloading…', 'info');
    setTimeout(() => location.reload(), 1200);
  }
});

cloud.onSyncStatus((s) => {
  const el = $('#save-status');
  const labels = {
    synced: '✓ Synced',
    saving: 'Syncing…',
    offline: s.pending ? 'Offline – changes kept on this device' : 'Offline',
    error: 'Sync error',
  };
  el.textContent = labels[s.state] || '';
  el.className = 'save-status ' + s.state;
  el.title = s.state === 'error' ? s.message : s.state === 'offline' ? 'Changes are stored on this device and sync automatically when you are back online.' : 'Your roster is synced with the cloud.';
  if (s.state === 'synced') setTimeout(() => { if (el.classList.contains('synced')) el.textContent = ''; }, 2500);
});

window.addEventListener('hashchange', route);
$$('.tab').forEach((t) => t.addEventListener('click', () => { location.hash = t.dataset.view; }));
$('#btn-new-flight').addEventListener('click', () => store.isUnlocked() && openFlightEditor());
$('#btn-simbrief').addEventListener('click', () => store.isUnlocked() && openSimbriefImport());
$('#btn-lock').addEventListener('click', () => signOut());
$('#btn-notes').addEventListener('click', () => notes.openPanel());
$('#btn-acars').addEventListener('click', () => acars.openAcars());

/** Opens what a notification (or the OCC panel) points at. */
notes.setLinkHandler(async (link) => {
  const staff = store.isStaff();
  if (link.rosterId && staff && store.rosterId() !== link.rosterId) await selectRoster(link.rosterId);
  if (link.view === 'fleet') {
    location.hash = '#fleet';
    if (link.reg) setTimeout(() => fleetView.showAircraft(link.reg), 50);
    return;
  }
  if (link.month) calendarView.showMonth(link.month);
  if (location.hash !== '#calendar') location.hash = '#calendar'; else refreshCurrent();
  if (link.view === 'flight' && link.flightId) {
    setTimeout(() => {
      if (store.getFlight(link.flightId)) openFlightDetails(link.flightId);
      else toast('This flight is no longer in the roster.', 'info');
    }, 80);
  }
});
$('#roster-picker').addEventListener('change', (e) => selectRoster(e.target.value));
$('#view-empty').addEventListener('click', (e) => {
  const r = e.target.closest('[data-roster]');
  if (r) { selectRoster(r.dataset.roster); return; }
  const g = e.target.closest('[data-goto]');
  if (g) location.hash = g.dataset.goto;
});

// ---------------------------------------------------------------- sign out after inactivity

['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'].forEach((ev) =>
  window.addEventListener(ev, () => { lastActivity = Date.now(); }, { passive: true }));

setInterval(() => {
  if (!store.user()) return;
  const mins = Number(store.settings().autoLockMinutes) || 0;
  if (mins > 0 && Date.now() - lastActivity > mins * 60000) {
    signOut({ reason: `You were signed out after ${mins} minutes of inactivity.` });
  }
}, 15000);

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (!store.user() || document.querySelector('.modal-backdrop')) return;
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
  if (store.isUnlocked() && e.key === 'n' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); openFlightEditor(); }
  if (store.isUnlocked() && e.key === 'd' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); openDutyEditor(); }
  if (e.key.toLowerCase() === 'l' && e.ctrlKey && e.shiftKey) { e.preventDefault(); signOut(); }
});

// Called by the desktop shell before the window closes, so changes reach the server if possible.
window.__crewFlush = () => store.flush();

// ---------------------------------------------------------------- start

function boot() {
  if (!cloud.isConfigured()) { renderNotConfigured(); return; }
  cloud.init();
  const reason = sessionStorage.getItem('crew-signout-reason');
  if (reason) {
    sessionStorage.removeItem('crew-signout-reason');
    setTimeout(() => toast(reason, 'info', 7000), 300);
  }
  cloud.onAuth((fbUser) => {
    if (fbUser) startSignedIn(fbUser.uid);
    else {
      store.endSession();
      showSignedOut();
    }
  });
}

boot();
