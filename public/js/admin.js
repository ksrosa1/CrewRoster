// Admin view: user accounts (create, role, enable/disable, delete) and access to every roster.
import * as store from './store.js';
import * as cloud from './cloud.js';
import { esc, toast, confirmDialog, openModal, $, $$ } from './ui.js';

let users = [];
let unsub = null;
let root = null;
let loadError = '';

function watchUsers() {
  if (unsub) return;
  unsub = cloud.watchCollection(['users'], (changes, snap) => {
    users = snap.docs.map((d) => ({ uid: d.id, ...d.data() }))
      .sort((a, b) => ['admin', 'occ', 'pilot'].indexOf(a.role) - ['admin', 'occ', 'pilot'].indexOf(b.role) || a.username.localeCompare(b.username));
    loadError = '';
    renderUsers();
  }, (e) => {
    loadError = cloud.errorText(e);
    renderUsers();
  });
}

function rolesSelect(u, self) {
  return `<select data-role="${esc(u.uid)}" ${self ? 'disabled title="You cannot change your own role"' : ''} aria-label="Role of ${esc(u.username)}">
    ${Object.entries(store.ROLES).map(([k, v]) => `<option value="${k}" ${u.role === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}
  </select>`;
}

function usersTableHtml() {
  if (loadError) return `<p class="form-error">${esc(loadError)}</p>`;
  if (!users.length) return '<p class="muted">Loading accounts…</p>';
  const me = store.user().uid;
  const rosterIds = new Set(store.rosters().map((r) => r.id));
  return `
    <div class="table-wrap">
      <table class="logbook admin-users">
        <thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Status</th><th>Roster</th><th></th></tr></thead>
        <tbody>${users.map((u) => {
          const self = u.uid === me;
          return `<tr class="${u.active ? '' : 'disabled-row'}">
            <td class="mono b">${esc(u.username)}${self ? ' <span class="muted small">(you)</span>' : ''}</td>
            <td><input class="inline-input" data-name="${esc(u.uid)}" value="${esc(u.displayName || '')}" aria-label="Name of ${esc(u.username)}"></td>
            <td>${rolesSelect(u, self)}</td>
            <td>${self ? '<span class="status-pill on">Active</span>' : `<button class="status-pill ${u.active ? 'on' : 'off'}" data-toggle="${esc(u.uid)}" title="${u.active ? 'Disable this account' : 'Enable this account'}">${u.active ? 'Active' : 'Disabled'}</button>`}</td>
            <td>${rosterIds.has(cloud.rosterIdOf(u)) ? `<button class="btn btn-ghost btn-sm" data-open="${esc(cloud.rosterIdOf(u))}">Open roster</button>` : (u.role === 'pilot' ? `<button class="btn btn-ghost btn-sm" data-mkroster="${esc(u.uid)}">Create roster</button>` : '<span class="muted small">—</span>')}</td>
            <td class="row-actions">${self ? '<span class="muted small">Password: Settings</span>' : `<button class="btn btn-ghost btn-sm" data-password="${esc(u.uid)}">Password…</button><button class="btn btn-ghost btn-sm danger-text" data-delete="${esc(u.uid)}">Delete…</button>`}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>
    </div>`;
}

function renderUsers() {
  const box = root && $('#admin-users', root);
  if (box) box.innerHTML = usersTableHtml();
}

export function render(el) {
  root = el;
  if (!store.isAdmin()) { el.innerHTML = '<p class="muted">Administrator access only.</p>'; return; }
  watchUsers();
  if (!$('#admin-users', el)) {
    el.innerHTML = `
      <div class="settings-page admin-page">
        <h2>Administration</h2>

        <div class="card settings-card">
          <div class="section-head"><h3>Accounts</h3><span class="muted small">Pilots see their own roster. OCC can view and edit all rosters. Administrators can do everything.</span></div>
          <div id="admin-users"></div>
        </div>

        <form class="card settings-card" id="new-user-form" autocomplete="off">
          <h3>Create account</h3>
          <div class="form-grid">
            <label class="field"><span>Username</span><input name="username" class="mono upper" required maxlength="32" placeholder="e.g. JKOWALSKI" spellcheck="false"></label>
            <label class="field"><span>Name</span><input name="displayName" maxlength="60" placeholder="Capt. Jan Kowalski"></label>
            <label class="field"><span>Role</span>
              <select name="role">${Object.entries(store.ROLES).map(([k, v]) => `<option value="${k}" ${k === 'pilot' ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
            <span></span>
            <label class="field"><span>Password</span><input type="password" name="pw" minlength="6" required autocomplete="new-password"></label>
            <label class="field"><span>Confirm password</span><input type="password" name="pw2" minlength="6" required autocomplete="new-password"></label>
          </div>
          <p class="hint">Usernames: 2–32 letters, digits, dots, dashes or underscores. Pilot accounts get their own empty roster.
            Give the user their username and password; they can change the password in Settings.</p>
          <p class="form-error" hidden></p>
          <div class="btn-row"><button class="btn btn-primary btn-sm" type="submit">Create account</button></div>
        </form>

        <div class="card settings-card">
          <h3>Good to know</h3>
          <ul class="muted small admin-notes">
            <li><b>Password…</b> sets a new password for an account (for example when it was forgotten). Passwords are never shown,
              so give the user the new one yourself. The user is signed out everywhere and signs in with the new password;
              their roster and settings stay as they are.</li>
            <li>Deleting an account removes its profile and roster data. The login itself stays in Firebase Authentication until you delete it there,
              so to reuse the username either enter the password it had or delete the login there first.
              Disabling an account is reversible and keeps all data.</li>
            <li>Cloud project: <code>${esc(cloud.projectId())}</code>${cloud.usingEmulator ? ' (local emulator)' : ''}.</li>
          </ul>
        </div>
      </div>`;
    bind(el);
  }
  renderUsers();
}

function bind(el) {
  const form = $('#new-user-form', el);
  form.username.addEventListener('input', () => { form.username.value = form.username.value.toUpperCase().replace(/\s/g, ''); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('.form-error', form);
    const fail = (m) => { err.textContent = m; err.hidden = false; };
    err.hidden = true;
    const username = form.username.value.trim().toUpperCase();
    if (!cloud.USERNAME_RE.test(username)) return fail('Usernames use 2–32 letters, digits, dots, dashes or underscores.');
    if (users.some((u) => u.username === username)) return fail('This username is already taken.');
    if (form.pw.value.length < 6) return fail('The password needs at least 6 characters.');
    if (form.pw.value !== form.pw2.value) return fail('Passwords do not match.');
    const btn = $('button[type=submit]', form);
    btn.disabled = true;
    btn.textContent = 'Creating…';
    try {
      await cloud.createAccount({ username, displayName: form.displayName.value.trim(), role: form.role.value, password: form.pw.value });
      toast(`Account ${username} created.`, 'success');
      form.reset();
    } catch (ex) {
      fail(cloud.errorText(ex));
    } finally {
      btn.disabled = false;
      btn.textContent = 'Create account';
    }
  });

  $('#admin-users', el).addEventListener('change', async (e) => {
    const roleSel = e.target.closest('[data-role]');
    if (roleSel) {
      const u = users.find((x) => x.uid === roleSel.dataset.role);
      const role = roleSel.value;
      if (!(await confirmDialog(`Change ${u.username} to ${store.ROLES[role]}?`, { okText: 'Change role' }))) { roleSel.value = u.role; return; }
      try {
        await cloud.commit([{ type: 'update', path: ['users', u.uid], data: { role } }]);
        if (role === 'pilot') await cloud.ensureRoster(u);
        toast(`${u.username} is now ${store.ROLES[role]}.`, 'success');
      } catch (ex) {
        roleSel.value = u.role;
        toast(cloud.errorText(ex), 'error');
      }
      return;
    }
    const nameIn = e.target.closest('[data-name]');
    if (nameIn) {
      const uid = nameIn.dataset.name;
      const displayName = nameIn.value.trim();
      const ops = [{ type: 'update', path: ['users', uid], data: { displayName } }];
      if (store.rosters().some((r) => r.id === uid)) ops.push({ type: 'update', path: ['rosters', uid], data: { displayName } });
      cloud.commit(ops).then(() => toast('Name saved.', 'success', 1500)).catch((ex) => toast(cloud.errorText(ex), 'error'));
    }
  });

  if (el.dataset.bound) return;
  el.dataset.bound = '1';
  el.addEventListener('click', async (e) => {
    const t = e.target;
    const tog = t.closest('[data-toggle]');
    if (tog) {
      const u = users.find((x) => x.uid === tog.dataset.toggle);
      const active = !u.active;
      if (!active && !(await confirmDialog(`Disable ${u.username}? They will be signed out and cannot sign in until you enable the account again.`, { okText: 'Disable', danger: true }))) return;
      cloud.commit([{ type: 'update', path: ['users', u.uid], data: { active } }])
        .then(() => toast(`${u.username} ${active ? 'enabled' : 'disabled'}.`, 'success'))
        .catch((ex) => toast(cloud.errorText(ex), 'error'));
      return;
    }
    const open = t.closest('[data-open]');
    if (open) {
      localStorage.setItem(`crew-last-roster-${store.user().uid}`, open.dataset.open);
      await store.openRoster(open.dataset.open);
      location.hash = 'calendar';
      return;
    }
    const mk = t.closest('[data-mkroster]');
    if (mk) {
      const u = users.find((x) => x.uid === mk.dataset.mkroster);
      cloud.ensureRoster(u).then(() => toast(`Roster created for ${u.username}.`, 'success')).catch((ex) => toast(cloud.errorText(ex), 'error'));
      return;
    }
    const pw = t.closest('[data-password]');
    if (pw) {
      const u = users.find((x) => x.uid === pw.dataset.password);
      if (u) setPasswordDialog(u);
      return;
    }
    const del = t.closest('[data-delete]');
    if (del) {
      const u = users.find((x) => x.uid === del.dataset.delete);
      if (!(await confirmDialog(`Delete ${u.username} and all of their roster data (flights, duties, settings)? This cannot be undone. Export a backup first if you may need it.`, { okText: 'Delete account', danger: true }))) return;
      try {
        if (store.rosterId() === cloud.rosterIdOf(u)) await store.openRoster(null);
        await cloud.deleteUserData(u);
        toast(`${u.username} deleted.`, 'info');
      } catch (ex) {
        toast(cloud.errorText(ex), 'error');
      }
    }
  });
}

/** Admin: dialog to give another account a new password. */
function setPasswordDialog(u) {
  const m = openModal({
    title: `New password for ${u.username}`,
    size: 'sm',
    body: `<form id="set-pw-form" class="form-stack" autocomplete="off">
        <p class="muted">${esc(u.displayName || u.username)} will be signed out on all devices and has to sign in with this password.
          Roster and settings are kept.</p>
        <label class="field"><span>New password</span><input type="password" name="pw" minlength="6" required autocomplete="new-password"></label>
        <label class="field"><span>Confirm password</span><input type="password" name="pw2" minlength="6" required autocomplete="new-password"></label>
        <p class="form-error" hidden></p></form>`,
    footer: '<button class="btn btn-ghost" data-act="cancel">Cancel</button><button class="btn btn-primary" data-act="ok">Set password</button>',
  });
  const f = $('#set-pw-form', m.el);
  const err = $('.form-error', f);
  const ok = $('[data-act=ok]', m.el);
  $('[data-act=cancel]', m.el).onclick = () => m.close();
  ok.onclick = () => f.requestSubmit();
  f.pw.focus();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fail = (msg) => { err.textContent = msg; err.hidden = false; };
    err.hidden = true;
    if (f.pw.value.length < 6) return fail('The password needs at least 6 characters.');
    if (f.pw.value !== f.pw2.value) return fail('Passwords do not match.');
    ok.disabled = true;
    ok.textContent = 'Saving…';
    try {
      await cloud.setUserPassword(u, f.pw.value);
      toast(`New password set for ${u.username}.`, 'success');
      m.close();
    } catch (ex) {
      fail(cloud.errorText(ex));
      ok.disabled = false;
      ok.textContent = 'Set password';
    }
  });
}

export function hide() {}

export function destroy() {
  unsub?.();
  unsub = null;
  users = [];
  root = null;
}
