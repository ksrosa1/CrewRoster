// Fleet view: the airline database (by IATA code) with each airline's aircraft.
// Shared by all rosters. OCC and administrators edit it; pilots see it and pick aircraft from it when planning.
import * as store from './store.js';
import * as cloud from './cloud.js';
import { esc, toast, openModal, confirmDialog, $, $$ } from './ui.js';

const IATA_RE = /^[A-Z0-9]{2}$/;
const ICAO_RE = /^[A-Z]{3}$/;
const TYPE_RE = /^[A-Z][A-Z0-9]{1,3}$/;
const REG_RE = /^(?=.*[-0-9])[A-Z0-9][A-Z0-9-]{1,9}$/; // SP-LWA, G-EUUA, N123AB
const MAX_AIRCRAFT = 500;

let root = null;

function typeSummary(fleet) {
  const m = new Map();
  for (const a of fleet) if (a.active !== false) m.set(a.type, (m.get(a.type) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} ×${n}`).join(' · ');
}

function cardHtml(a, mine) {
  const active = a.fleet.filter((x) => x.active !== false).length;
  return `<button class="airline-card${mine ? ' mine' : ''}" data-airline="${esc(a.iata)}">
      <span class="airline-code mono">${esc(a.iata)}</span>
      <span class="airline-info">
        <b>${esc(a.name || a.iata)}</b>
        <span class="muted small mono">${esc([a.icao, a.callsign].filter(Boolean).join(' · ') || '—')}</span>
        <span class="small">${active} aircraft${active ? ` <span class="muted">· ${esc(typeSummary(a.fleet))}</span>` : ''}</span>
      </span>
    </button>`;
}

export function render(el) {
  root = el;
  const list = store.airlines();
  const canEdit = store.canEditFleet();
  const mine = new Set(store.isUnlocked() ? store.settings().airlines || [] : []);
  el.innerHTML = `
    <div class="settings-page fleet-page">
      <div class="page-head">
        <h2>Fleet</h2>
        ${canEdit ? '<button class="btn btn-primary btn-sm" data-act="add-airline">+ Add airline</button>' : ''}
      </div>
      <p class="muted">Airlines by IATA code with their aircraft. When planning a flight, pick the airline and then an aircraft of its fleet.
        ${canEdit ? 'Pilots choose the airlines they fly for in <em>Settings → Pilot profile</em>.' : 'OCC and administrators maintain this list; choose the airlines you fly for in <em>Settings → Pilot profile</em>.'}</p>
      ${list.length ? `<div class="airline-grid">${list.map((a) => cardHtml(a, mine.has(a.iata))).join('')}</div>`
        : `<div class="card empty-pad"><p class="muted">No airlines yet.${canEdit ? ' Add the first one with <b>+ Add airline</b>.' : ''}</p></div>`}
    </div>`;
  $('[data-act=add-airline]', el)?.addEventListener('click', () => openAirlineEditor(null));
  $$('[data-airline]', el).forEach((b) => b.addEventListener('click', () => openAirlineEditor(store.airline(b.dataset.airline))));
}

export function hide() {}
export function destroy() { root = null; }

// ---------------------------------------------------------------- airline editor

/** Parses pasted lines "SP-LWA B738 Optional name" (separated by spaces, tabs, commas or semicolons). */
function parseFleetText(text) {
  const out = [];
  const bad = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/[\t,;]+|\s+/).filter(Boolean);
    const reg = (parts[0] || '').toUpperCase();
    const type = (parts[1] || '').toUpperCase();
    if (!REG_RE.test(reg) || !TYPE_RE.test(type)) { bad.push(line); continue; }
    out.push({ reg, type, name: parts.slice(2).join(' '), active: true });
  }
  return { out, bad };
}

function openAirlineEditor(airline) {
  const canEdit = store.canEditFleet();
  const isNew = !airline;
  const a = airline ? structuredClone(airline) : { iata: '', icao: '', name: '', callsign: '', fleet: [] };
  const ro = canEdit ? '' : 'disabled';

  const rowHtml = (x, i) => `<tr data-i="${i}" class="${x.active === false ? 'disabled-row' : ''}">
      <td><input class="inline-input mono upper" data-k="reg" value="${esc(x.reg)}" maxlength="10" aria-label="Registration" ${ro}></td>
      <td><input class="inline-input mono upper" data-k="type" value="${esc(x.type)}" maxlength="4" aria-label="Aircraft type" ${ro}></td>
      <td><input class="inline-input" data-k="name" value="${esc(x.name || '')}" maxlength="40" aria-label="Name or remarks" ${ro}></td>
      <td class="center"><input type="checkbox" data-k="active" ${x.active !== false ? 'checked' : ''} aria-label="In service" ${ro}></td>
      <td>${canEdit ? '<button type="button" class="btn btn-icon btn-sm" data-remove title="Remove aircraft" aria-label="Remove aircraft">&times;</button>' : ''}</td>
    </tr>`;

  const m = openModal({
    title: isNew ? 'New airline' : `${a.iata} – ${a.name || 'Airline'}`,
    size: 'lg',
    body: `<form id="airline-form" autocomplete="off">
        <div class="form-grid">
          <label class="field"><span>IATA code</span><input name="iata" class="mono upper" maxlength="2" placeholder="LO" value="${esc(a.iata)}" ${isNew && canEdit ? 'required' : 'disabled'}></label>
          <label class="field"><span>ICAO code</span><input name="icao" class="mono upper" maxlength="3" placeholder="LOT" value="${esc(a.icao)}" ${ro}></label>
          <label class="field"><span>Name</span><input name="name" maxlength="60" placeholder="LOT Polish Airlines" value="${esc(a.name)}" ${ro}></label>
          <label class="field"><span>Callsign <em>optional</em></span><input name="callsign" class="upper" maxlength="30" placeholder="LOT" value="${esc(a.callsign)}" ${ro}></label>
        </div>
        <div class="section-head fleet-head"><h3>Aircraft <small class="muted" id="fleet-count"></small></h3>
          ${canEdit ? '<div class="btn-row"><button type="button" class="btn btn-ghost btn-sm" data-act="add-row">+ Add aircraft</button><button type="button" class="btn btn-ghost btn-sm" data-act="paste">Paste list…</button></div>' : ''}</div>
        <div class="paste-box" hidden>
          <textarea name="paste" rows="5" class="mono" placeholder="SP-LWA B738 Wrocław&#10;SP-LWB B738&#10;SP-LNA E195"></textarea>
          <p class="hint">One aircraft per line: registration, ICAO type and an optional name. Existing registrations are updated.</p>
          <div class="btn-row"><button type="button" class="btn btn-ghost btn-sm" data-act="paste-add">Add to fleet</button></div>
        </div>
        <div class="table-wrap"><table class="logbook fleet-table">
          <thead><tr><th>Registration</th><th>Type (ICAO)</th><th>Name / remarks</th><th class="center">In service</th><th></th></tr></thead>
          <tbody id="fleet-rows"></tbody>
        </table></div>
        <p class="form-error" hidden></p>
      </form>`,
    footer: canEdit
      ? `${isNew ? '' : '<button class="btn btn-ghost danger-text" data-act="delete">Delete airline</button>'}<span class="spacer"></span>
         <button class="btn btn-ghost" data-act="cancel">Cancel</button><button class="btn btn-primary" data-act="save">${isNew ? 'Add airline' : 'Save'}</button>`
      : '<span class="spacer"></span><button class="btn btn-primary" data-act="cancel">Close</button>',
  });

  const form = $('#airline-form', m.el);
  const tbody = $('#fleet-rows', form);
  const err = $('.form-error', form);
  const fail = (msg) => { err.textContent = msg; err.hidden = false; return false; };

  const renderRows = () => {
    tbody.innerHTML = a.fleet.length ? a.fleet.map(rowHtml).join('')
      : `<tr><td colspan="5" class="muted">No aircraft yet.${canEdit ? ' Use <b>+ Add aircraft</b> or <b>Paste list…</b>.' : ''}</td></tr>`;
    $('#fleet-count', form).textContent = a.fleet.length ? `(${a.fleet.filter((x) => x.active !== false).length} in service of ${a.fleet.length})` : '';
  };
  renderRows();

  tbody.addEventListener('change', (e) => {
    const tr = e.target.closest('tr[data-i]');
    if (!tr) return;
    const x = a.fleet[+tr.dataset.i];
    const k = e.target.dataset.k;
    if (k === 'active') { x.active = e.target.checked; tr.classList.toggle('disabled-row', !x.active); renderRows(); return; }
    let v = e.target.value.trim();
    if (k !== 'name') { v = v.toUpperCase(); e.target.value = v; }
    x[k] = v;
  });
  tbody.addEventListener('click', (e) => {
    const tr = e.target.closest('[data-remove]')?.closest('tr[data-i]');
    if (!tr) return;
    a.fleet.splice(+tr.dataset.i, 1);
    renderRows();
  });
  $('[data-act=add-row]', form)?.addEventListener('click', () => {
    a.fleet.push({ reg: '', type: a.fleet[a.fleet.length - 1]?.type || '', name: '', active: true });
    renderRows();
    $$('[data-k=reg]', tbody).pop()?.focus();
  });
  $('[data-act=paste]', form)?.addEventListener('click', () => {
    const box = $('.paste-box', form);
    box.hidden = !box.hidden;
    if (!box.hidden) form.paste.focus();
  });
  $('[data-act=paste-add]', form)?.addEventListener('click', () => {
    const { out, bad } = parseFleetText(form.paste.value);
    for (const x of out) {
      const cur = a.fleet.find((y) => y.reg === x.reg);
      if (cur) Object.assign(cur, { type: x.type, name: x.name || cur.name });
      else a.fleet.push(x);
    }
    renderRows();
    form.paste.value = bad.join('\n');
    if (bad.length) fail(`${bad.length} line${bad.length === 1 ? '' : 's'} not recognised (left in the box): use "REGISTRATION TYPE name".`);
    else { err.hidden = true; $('.paste-box', form).hidden = true; }
    if (out.length) toast(`${out.length} aircraft added or updated.`, 'success', 1800);
  });

  const validate = () => {
    err.hidden = true;
    const iata = (isNew ? form.iata.value : a.iata).trim().toUpperCase();
    const icao = form.icao.value.trim().toUpperCase();
    if (!IATA_RE.test(iata)) return fail('The IATA code has 2 letters or digits, e.g. LO, FR, W6.');
    if (isNew && store.airline(iata)) return fail(`Airline ${iata} already exists – open it from the list to edit its fleet.`);
    if (icao && !ICAO_RE.test(icao)) return fail('The ICAO code has 3 letters, e.g. LOT.');
    const fleet = a.fleet.map((x) => ({ reg: x.reg.trim().toUpperCase(), type: x.type.trim().toUpperCase(), name: (x.name || '').trim(), active: x.active !== false }))
      .filter((x) => x.reg || x.type || x.name);
    const seen = new Set();
    for (const x of fleet) {
      if (!REG_RE.test(x.reg)) return fail(`Check registration "${x.reg || '(empty)'}" – letters, digits and dashes, e.g. SP-LWA.`);
      if (!TYPE_RE.test(x.type)) return fail(`Enter the ICAO aircraft type of ${x.reg}, e.g. B738 or A20N.`);
      if (seen.has(x.reg)) return fail(`${x.reg} is listed twice.`);
      seen.add(x.reg);
    }
    if (fleet.length > MAX_AIRCRAFT) return fail(`An airline can have at most ${MAX_AIRCRAFT} aircraft here.`);
    fleet.sort((p, q) => p.type.localeCompare(q.type) || p.reg.localeCompare(q.reg));
    return { iata, icao, name: form.name.value.trim(), callsign: form.callsign.value.trim().toUpperCase(), fleet };
  };

  $('[data-act=cancel]', m.el).onclick = () => m.close();
  $('[data-act=save]', m.el)?.addEventListener('click', () => {
    const rec = validate();
    if (!rec) return;
    m.close();
    store.saveAirline(rec)
      .then(() => toast(`${rec.iata} ${rec.name} saved.`, 'success'))
      .catch((ex) => toast(`Not saved: ${cloud.errorText(ex)}`, 'error', 7000));
  });
  $('[data-act=delete]', m.el)?.addEventListener('click', async () => {
    if (!(await confirmDialog(`Delete ${a.iata} ${a.name} and its ${a.fleet.length} aircraft from the fleet database? Flights already planned keep their aircraft.`, { okText: 'Delete airline', danger: true }))) return;
    m.close();
    store.deleteAirline(a.iata)
      .then(() => toast(`${a.iata} deleted.`, 'info'))
      .catch((ex) => toast(cloud.errorText(ex), 'error'));
  });
  form.addEventListener('submit', (e) => e.preventDefault());
}
