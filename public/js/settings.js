// Settings: account (password, auto sign-out), pilot profile & SimBrief (roster settings),
// display & map (personal), data import/export.
import * as store from './store.js';
import * as cloud from './cloud.js';
import { esc, toast, confirmDialog, choiceDialog, openModal, $, $$ } from './ui.js';
import { todayKey } from './time.js';
import { fetchLatestOfp } from './simbrief.js';
import { logbookCsv, downloadFile } from './stats.js';
import { MAP_STYLES, mapStyle } from './map.js';

const VERSION = '2.0';

export function render(el) {
  const s = store.settings();
  const u = store.user();
  const hasRoster = store.isUnlocked();
  const canEdit = store.canEditRosterSettings();
  const ro = canEdit ? '' : 'disabled';
  const info = store.rosterInfo();
  const viewingOther = hasRoster && store.rosterId() !== store.ownRosterId();

  el.innerHTML = `
    <div class="settings-page">
      <h2>Settings</h2>

      <div class="card settings-card">
        <h3>Account</h3>
        <p class="account-line">Signed in as <b class="mono">${esc(u.username)}</b> · ${esc(store.ROLES[u.role] || u.role)}${u.displayName && u.displayName !== u.username ? ` · ${esc(u.displayName)}` : ''}</p>
        <form id="pw-form" class="form-grid" autocomplete="off">
          <label class="field"><span>Current password</span><input type="password" name="current" autocomplete="current-password" required></label>
          <span></span>
          <label class="field"><span>New password</span><input type="password" name="pw" minlength="6" autocomplete="new-password" required></label>
          <label class="field"><span>Confirm new password</span><input type="password" name="pw2" minlength="6" autocomplete="new-password" required></label>
          <div class="btn-row span-2"><button class="btn btn-primary btn-sm" type="submit">Change password</button></div>
        </form>
        <form id="lock-form" class="form-grid">
          <label class="field"><span>Sign out automatically after inactivity</span>
            <select name="autoLockMinutes">
              ${[0, 5, 10, 15, 30, 60, 120].map((v) => `<option value="${v}" ${+s.autoLockMinutes === v ? 'selected' : ''}>${v ? v + ' minutes' : 'Never'}</option>`).join('')}
            </select></label>
        </form>
      </div>

      ${hasRoster ? `
      ${viewingOther ? `<p class="roster-banner">You are viewing the roster of <b>${esc(s.pilotName || info?.displayName || info?.username || '')}</b> (${esc(info?.username || '')}).
        ${canEdit ? 'As an administrator you can change its settings.' : 'Pilot profile and SimBrief settings can only be changed by the pilot or an administrator.'}</p>` : ''}
      <form class="card settings-card" id="profile-form">
        <h3>Pilot profile</h3>
        <div class="form-grid">
          <label class="field"><span>Pilot name</span><input name="pilotName" value="${esc(s.pilotName)}" placeholder="Capt. Jane Doe" ${ro}></label>
          <label class="field"><span>Home base (ICAO)</span><input name="homeBase" class="mono upper" maxlength="4" value="${esc(s.homeBase)}" placeholder="EPWA" ${ro}></label>
          <label class="field"><span>Default flight number prefix</span><input name="airlineIcao" class="mono upper" maxlength="3" value="${esc(s.airlineIcao)}" placeholder="LOT" ${ro}></label>
          <label class="field"><span>Default block time</span><input name="defaultBlock" class="mono" value="${Math.floor(s.defaultBlockMinutes / 60)}:${String(s.defaultBlockMinutes % 60).padStart(2, '0')}" placeholder="2:00" ${ro}></label>
          <label class="field"><span>Default network</span>
            <select name="defaultNetwork" ${ro}>${store.NETWORKS.map((n) => `<option ${s.defaultNetwork === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          <div class="field span-2"><span>Airlines I fly for</span>
            ${store.airlines().length ? `<div class="airline-checks">${store.airlines().map((a) => `
              <label class="chip-check" title="${esc(a.name)}"><input type="checkbox" name="airlines" value="${esc(a.iata)}" ${(s.airlines || []).includes(a.iata) ? 'checked' : ''} ${ro}><span>${esc(a.iata)} · ${esc(a.name || a.icao || '')}</span></label>`).join('')}</div>
              <p class="hint">These airlines are listed first when planning a flight.</p>`
              : '<p class="muted small">The fleet database has no airlines yet – OCC or an administrator adds them in the <b>Fleet</b> tab.</p>'}
          </div>
        </div>
      </form>

      <form class="card settings-card" id="simbrief-form">
        <h3>SimBrief</h3>
        <p class="muted small">CrewRoster imports the latest flight plan generated on SimBrief. Enter the SimBrief username
          or the Pilot ID (found under <em>Account Settings</em> on simbrief.com). The Pilot ID takes priority.</p>
        <div class="form-grid">
          <label class="field"><span>SimBrief username</span><input name="simbriefUsername" value="${esc(s.simbriefUsername)}" autocomplete="off" ${ro}></label>
          <label class="field"><span>SimBrief Pilot ID</span><input name="simbriefUserId" class="mono" inputmode="numeric" value="${esc(s.simbriefUserId)}" autocomplete="off" ${ro}></label>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-ghost btn-sm" data-act="test-sb">Test connection</button>
          <span class="muted small" id="sb-result"></span>
        </div>
      </form>` : ''}

      <form class="card settings-card" id="display-form">
        <h3>Display <small class="muted">(your account)</small></h3>
        <div class="form-grid">
          <label class="field"><span>Times</span>
            <select name="timeMode">
              <option value="utc" ${s.timeMode === 'utc' ? 'selected' : ''}>UTC (Zulu)</option>
              <option value="local" ${s.timeMode === 'local' ? 'selected' : ''}>Local time of this device</option>
            </select></label>
          <label class="field"><span>Week starts on</span>
            <select name="weekStart">
              <option value="1" ${+s.weekStart === 1 ? 'selected' : ''}>Monday</option>
              <option value="0" ${+s.weekStart === 0 ? 'selected' : ''}>Sunday</option>
            </select></label>
        </div>
      </form>

      <form class="card settings-card" id="map-form">
        <h3>Map <small class="muted">(your account)</small></h3>
        <div class="form-grid">
          <label class="field"><span>Map style</span>
            <select name="mapTiles">
              ${Object.entries(MAP_STYLES).map(([k, v]) => `<option value="${k}" ${mapStyle(s.mapTiles) === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}
            </select></label>
          <label class="field span-2"><span>Own Protomaps source <em>optional – a .pmtiles file URL or a {z}/{x}/{y}.mvt endpoint, used instead of the API</em></span>
            <input name="protomapsUrl" class="mono" value="${esc(s.protomapsUrl)}" autocomplete="off" spellcheck="false" placeholder="https://example.com/basemap.pmtiles"></label>
        </div>
        <p class="muted small">OpenStreetMap and Protomaps styles both work out of the box.</p>
      </form>

      ${hasRoster ? `
      <div class="card settings-card">
        <h3>Data</h3>
        <p class="muted small">The roster is stored in the cloud and synced to every device where you sign in.
          A copy is kept on this device, so you can keep working offline – changes sync when you are back online.</p>
        <div class="btn-row wrap">
          <button class="btn btn-ghost btn-sm" data-act="export-json">Export backup (JSON)</button>
          <label class="btn btn-ghost btn-sm file-btn">Import backup…<input type="file" accept=".json,application/json" data-act="import-json" hidden></label>
          <button class="btn btn-ghost btn-sm" data-act="export-csv">Export full logbook (CSV)</button>
          <button class="btn btn-ghost btn-sm" data-act="legacy" hidden>Import roster from CrewRoster 1.x on this computer…</button>
          <button class="btn btn-ghost btn-sm danger-text" data-act="delete-all">Delete all flights…</button>
        </div>
        <p class="muted small">${store.flights().length} flights and ${store.duties().length} duties in this roster.</p>
      </div>` : ''}

      <p class="muted small about">CrewRoster ${VERSION} · Cloud project <code>${esc(cloud.projectId())}</code>${cloud.usingEmulator ? ' (local emulator)' : ''} ·
        Airport data © OurAirports (public domain) · Map data © OpenStreetMap contributors, Protomaps · SimBrief is a service of Navigraph.
        Keyboard: <kbd>N</kbd> new flight, <kbd>D</kbd> new duty, <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>L</kbd> sign out.</p>
    </div>`;

  bind(el);
  if (hasRoster) {
    store.fetchLegacyVault().then((v) => {
      const b = $('[data-act=legacy]', el);
      if (b && v) b.hidden = false;
    });
  }
}

function parseDur(v) {
  const m = String(v).trim().match(/^(\d{1,2})(?::(\d{1,2}))?$/);
  return m ? +m[1] * 60 + (+m[2] || 0) : null;
}

function bind(el) {
  for (const id of ['profile-form', 'simbrief-form', 'display-form', 'map-form', 'lock-form']) {
    const form = $('#' + id, el);
    if (!form) continue;
    form.addEventListener('submit', (e) => e.preventDefault());
    form.addEventListener('change', (e) => {
      const t = e.target;
      if (!t.name) return;
      let v = t.value.trim();
      if (t.classList.contains('upper')) { v = v.toUpperCase(); t.value = v; }
      if (t.name === 'airlines') {
        store.saveSetting('airlines', $$('input[name=airlines]:checked', form).map((c) => c.value));
      } else if (t.name === 'defaultBlock') {
        const d = parseDur(v);
        if (!d) { toast('Enter block time as h:mm', 'error'); return; }
        store.saveSetting('defaultBlockMinutes', d);
      } else if (t.name === 'weekStart' || t.name === 'autoLockMinutes') store.saveSetting(t.name, Number(v));
      else store.saveSetting(t.name, v);
      if (['timeMode', 'weekStart'].includes(t.name) && store.isUnlocked()) store.update(() => {}); // refresh views
      toast('Settings saved.', 'success', 1500);
    });
  }

  $('[data-act=test-sb]', el)?.addEventListener('click', async (e) => {
    const out = $('#sb-result', el);
    const f = $('#simbrief-form', el);
    if (store.canEditRosterSettings()) {
      store.update((d) => {
        d.settings.simbriefUsername = f.simbriefUsername.value.trim();
        d.settings.simbriefUserId = f.simbriefUserId.value.trim();
      }, { silent: true });
    }
    e.target.disabled = true;
    out.textContent = 'Connecting…';
    try {
      const ofp = await fetchLatestOfp();
      out.textContent = `✓ Connected. Latest OFP: ${ofp.flightNumber} ${ofp.origin.icao} → ${ofp.destination.icao}.`;
      out.className = 'small ok-text';
    } catch (ex) {
      out.textContent = ex.message;
      out.className = 'small danger-text';
    } finally {
      e.target.disabled = false;
    }
  });

  $('#pw-form', el).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.pw.value.length < 6) return toast('Use at least 6 characters.', 'error');
    if (f.pw.value !== f.pw2.value) return toast('Passwords do not match.', 'error');
    const btn = $('button[type=submit]', f);
    btn.disabled = true;
    try {
      await cloud.changePassword(f.current.value, f.pw.value);
      toast('Password changed.', 'success');
      f.reset();
    } catch (ex) {
      toast(cloud.errorText(ex), 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // data
  $('[data-act=export-json]', el)?.addEventListener('click', () => {
    const d = store.data();
    const info = store.rosterInfo();
    const name = (info?.username || 'roster').toLowerCase();
    downloadFile(`crewroster-${name}-${todayKey()}.json`, JSON.stringify({
      format: 'crewroster-backup', version: 2, exportedAt: new Date().toISOString(), roster: info?.username || '',
      data: { settings: Object.fromEntries(Object.entries(d.settings).filter(([k]) => !store.PREF_KEYS.includes(k))), flights: d.flights, duties: d.duties },
    }, null, 2), 'application/json');
  });
  $('[data-act=export-csv]', el)?.addEventListener('click', () => {
    downloadFile(`crewroster-all-flights-${todayKey()}.csv`, '﻿' + logbookCsv(store.flights()), 'text/csv;charset=utf-8');
  });
  $('[data-act=import-json]', el)?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const json = JSON.parse(await file.text());
      const d = json.format === 'crewroster-backup' ? json.data : json;
      if (!d || !Array.isArray(d.flights)) throw new Error('Not a CrewRoster backup file.');
      if (await importRosterData(d, 'The backup')) render(el);
    } catch (ex) {
      toast(ex.message || 'Import failed.', 'error');
    }
  });
  $('[data-act=legacy]', el)?.addEventListener('click', async () => {
    if (await importLegacy()) render(el);
  });
  $('[data-act=delete-all]', el)?.addEventListener('click', async () => {
    if (!(await confirmDialog(`Delete all ${store.flights().length} flights of this roster? This cannot be undone – export a backup first if you may need them.`, { okText: 'Delete all', danger: true }))) return;
    store.update((d) => { d.flights = []; });
    toast('All flights deleted.', 'info');
    render(el);
  });
}

/** Merges or replaces the open roster with imported data. Returns true when something was imported. */
async function importRosterData(d, sourceLabel) {
  const nF = d.flights?.length || 0;
  const nD = d.duties?.length || 0;
  const empty = !store.flights().length && !store.duties().length;
  let choice = 'replace';
  if (!empty) {
    choice = await choiceDialog(
      `${sourceLabel} contains ${nF} flights and ${nD} duties. This roster has ${store.flights().length} flights and ${store.duties().length} duties. Merge them (keeps existing entries) or replace the roster?`,
      [{ label: 'Merge', value: 'merge', primary: true }, { label: 'Replace roster', value: 'replace', danger: true }],
      { title: 'Import' },
    );
    if (!choice) return false;
  }
  const canSettings = store.canEditRosterSettings();
  store.update((cur) => {
    if (choice === 'replace') {
      cur.flights = d.flights || [];
      cur.duties = Array.isArray(d.duties) ? d.duties : [];
    } else {
      const ids = new Set(cur.flights.map((f) => f.id));
      for (const f of d.flights || []) if (!ids.has(f.id)) cur.flights.push(f);
      const dids = new Set(cur.duties.map((x) => x.id));
      for (const x of d.duties || []) if (!dids.has(x.id)) cur.duties.push(x);
    }
    if (canSettings && d.settings) {
      for (const [k, v] of Object.entries(d.settings)) {
        if (v === '' || v == null) continue;
        if (k in store.DEFAULT_SETTINGS && !store.PREF_KEYS.includes(k) && (choice === 'replace' || !cur.settings[k])) cur.settings[k] = v;
      }
    }
  });
  toast(`${choice === 'replace' ? 'Imported' : 'Merged'} ${nF} flights and ${nD} duties.`, 'success');
  return true;
}

function askPassword(message) {
  return new Promise((resolve) => {
    let result = null;
    const m = openModal({
      title: 'Roster password',
      size: 'sm',
      body: `<form id="legacy-pw" class="form-stack"><p class="muted">${esc(message)}</p>
        <label class="field"><span>Password</span><input type="password" name="pw" required autocomplete="off"></label>
        <p class="form-error" hidden></p></form>`,
      footer: '<button class="btn btn-ghost" data-act="cancel">Cancel</button><button class="btn btn-primary" data-act="ok">Unlock</button>',
      onClose: () => resolve(result),
    });
    const f = $('#legacy-pw', m.el);
    $('[data-act=cancel]', m.el).onclick = () => m.close();
    $('[data-act=ok]', m.el).onclick = () => f.requestSubmit();
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      result = f.pw.value;
      m.close();
    });
  });
}

/** Imports the roster stored on this computer by CrewRoster 1.x (desktop app only). */
async function importLegacy() {
  const vault = await store.fetchLegacyVault();
  if (!vault) { toast('No CrewRoster 1.x roster found on this computer.', 'info'); return false; }
  let d = null;
  let msg = 'Enter the password you used in CrewRoster 1.x on this computer.';
  while (!d) {
    let pw = null;
    if (vault.encrypted) {
      pw = await askPassword(msg);
      if (pw == null) return false;
    }
    try {
      d = await store.openLegacyVault(vault, pw);
    } catch (e) {
      if (e.message !== 'WRONG_PASSWORD') { toast(e.message, 'error'); return false; }
      msg = 'Incorrect password. Try again.';
    }
  }
  return importRosterData(d, 'The roster on this computer');
}

/** After sign-in on the desktop: offers to move an existing 1.x roster into the pilot's empty cloud roster. */
export async function offerLegacyImport() {
  const u = store.user();
  if (!u || store.rosterId() !== store.ownRosterId()) return;
  if (store.flights().length || store.duties().length) return;
  const key = `crew-legacy-offered-${u.uid}`;
  if (localStorage.getItem(key)) return;
  const vault = await store.fetchLegacyVault();
  if (!vault) return;
  localStorage.setItem(key, '1');
  const ok = await confirmDialog(
    'This computer has a roster from an earlier CrewRoster version. Import it into your account now? You can also do this later in Settings → Data.',
    { title: 'Import your roster', okText: 'Import' },
  );
  if (ok) await importLegacy();
}
