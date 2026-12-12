// Fleet view: airlines (by IATA code) and the shared aircraft list. An aircraft can fly for several airlines
// (e.g. one operator flying under different IATA/ICAO codes). OCC and administrators edit both lists and manage
// aircraft status (AOG, out of service); everyone can view them and report defects.
import * as store from './store.js';
import * as cloud from './cloud.js';
import { esc, toast, openModal, confirmDialog, $, $$ } from './ui.js';
import { openDefectReport, defectsTableHtml, aircraftStateBadge, aircraftStatusButtons, bindDefectActions } from './defects.js';

const IATA_RE = /^[A-Z0-9]{2}$/;
const ICAO_RE = /^[A-Z]{3}$/;
const TYPE_RE = /^[A-Z][A-Z0-9]{1,3}$/;
const REG_RE = /^(?=.*[-0-9])[A-Z0-9][A-Z0-9-]{1,9}$/; // SP-LWA, G-EUUA, N123AB

const ui = { airline: sessionStorage.getItem('fleet-airline') || '' };

function typeSummary(list) {
  const m = new Map();
  for (const a of list) if (store.aircraftState(a) !== 'out') m.set(a.type, (m.get(a.type) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} ×${n}`).join(' · ');
}

function airlineCard(a, mine) {
  const list = store.aircraftForAirline(a.iata);
  const n = list.filter((x) => store.aircraftState(x) !== 'out').length;
  return `<div class="airline-card${mine ? ' mine' : ''}${ui.airline === a.iata ? ' selected' : ''}" data-filter="${esc(a.iata)}" role="button" tabindex="0">
      <span class="airline-code mono">${esc(a.iata)}</span>
      <span class="airline-info">
        <b>${esc(a.name || a.iata)}</b>
        <span class="muted small mono">${esc([a.icao, a.callsign].filter(Boolean).join(' · ') || '—')}</span>
        <span class="small">${n} aircraft${n ? ` <span class="muted">· ${esc(typeSummary(list))}</span>` : ''}</span>
      </span>
      <button class="btn btn-ghost btn-sm airline-edit" data-edit-airline="${esc(a.iata)}">${store.canEditFleet() ? 'Edit' : 'Details'}</button>
    </div>`;
}

function aircraftRows(list) {
  if (!list.length) return `<p class="muted empty-pad">${ui.airline ? `No aircraft for ${esc(ui.airline)} yet.` : 'No aircraft yet.'}${store.canEditFleet() ? ' Use <b>+ Add aircraft</b> or <b>Paste list…</b>.' : ''}</p>`;
  return `<div class="table-wrap"><table class="logbook fleet-table">
    <thead><tr><th>Registration</th><th>Type</th><th>Name</th><th>Airlines</th><th>Status</th><th class="num">Open defects</th><th></th></tr></thead>
    <tbody>${list.map((a) => {
      const open = store.openDefects(a.reg).length;
      return `<tr class="${store.aircraftState(a) === 'out' ? 'disabled-row' : ''}" data-aircraft="${esc(a.reg)}">
        <td class="mono b">${esc(a.reg)}</td><td class="mono">${esc(a.type)}</td><td>${esc(a.name || '')}</td>
        <td>${a.airlines.map((c) => `<span class="code-chip mono">${esc(c)}</span>`).join(' ')}</td>
        <td>${aircraftStateBadge(a)}${a.statusNote && store.aircraftState(a) !== 'ok' ? `<div class="muted small">${esc(a.statusNote)}</div>` : ''}</td>
        <td class="num">${open ? `<b class="danger-text">${open}</b>` : '<span class="muted">0</span>'}</td>
        <td class="row-actions"><button class="btn btn-ghost btn-sm" data-open-aircraft="${esc(a.reg)}">${store.canEditFleet() ? 'Edit' : 'Details'}</button></td>
      </tr>`;
    }).join('')}</tbody></table></div>`;
}

export function render(el) {
  const airlines = store.airlines();
  if (ui.airline && !store.airline(ui.airline)) ui.airline = '';
  const canEdit = store.canEditFleet();
  const mine = new Set(store.isUnlocked() ? store.settings().airlines || [] : []);
  const list = ui.airline ? store.aircraftForAirline(ui.airline) : store.aircraft();
  const open = store.openDefects();
  el.innerHTML = `
    <div class="settings-page fleet-page">
      <div class="page-head">
        <h2>Fleet</h2>
        <div class="btn-row">
          <button class="btn btn-ghost btn-sm" data-act="report-defect">Report defect…</button>
          ${canEdit ? '<button class="btn btn-ghost btn-sm" data-act="add-airline">+ Add airline</button>' : ''}
        </div>
      </div>
      <p class="muted">Airlines by IATA code and the aircraft they fly. One aircraft can belong to several airlines.
        ${canEdit ? 'Pilots tick the airlines they fly for in <em>Settings → Pilot profile</em>.' : 'OCC and administrators maintain these lists; tick the airlines you fly for in <em>Settings → Pilot profile</em>.'}</p>

      ${airlines.length ? `<div class="airline-grid">${airlines.map((a) => airlineCard(a, mine.has(a.iata))).join('')}</div>`
        : `<div class="card empty-pad"><p class="muted">No airlines yet.${canEdit ? ' Add the first one with <b>+ Add airline</b>.' : ''}</p></div>`}

      <div class="card settings-card fleet-aircraft">
        <div class="section-head">
          <h3>Aircraft ${ui.airline ? `of ${esc(store.airline(ui.airline)?.name || ui.airline)}` : ''} <small class="muted">(${list.length})</small></h3>
          <div class="btn-row">
            <select data-act="filter" aria-label="Airline filter">
              <option value="">All airlines</option>
              ${airlines.map((a) => `<option value="${esc(a.iata)}" ${a.iata === ui.airline ? 'selected' : ''}>${esc(a.iata)} – ${esc(a.name || '')}</option>`).join('')}
            </select>
            ${canEdit ? '<button class="btn btn-ghost btn-sm" data-act="paste">Paste list…</button><button class="btn btn-primary btn-sm" data-act="add-aircraft">+ Add aircraft</button>' : ''}
          </div>
        </div>
        ${aircraftRows(list)}
      </div>

      ${open.length ? `<div class="card settings-card"><h3>Open defects <small class="muted">(${open.length})</small></h3>${defectsTableHtml(open)}</div>` : ''}
    </div>`;

  bindDefectActions(el);
  $('[data-act=add-airline]', el)?.addEventListener('click', () => openAirlineEditor(null));
  $('[data-act=add-aircraft]', el)?.addEventListener('click', () => openAircraftEditor(null));
  $('[data-act=paste]', el)?.addEventListener('click', () => openPasteDialog());
  $('[data-act=report-defect]', el).addEventListener('click', () => openDefectReport());
  $('[data-act=filter]', el).addEventListener('change', (e) => setFilter(e.target.value, el));
  $$('[data-filter]', el).forEach((c) => {
    c.addEventListener('click', (e) => {
      if (e.target.closest('[data-edit-airline]')) return;
      setFilter(ui.airline === c.dataset.filter ? '' : c.dataset.filter, el);
    });
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter') c.click(); });
  });
  $$('[data-edit-airline]', el).forEach((b) => b.addEventListener('click', () => openAirlineEditor(store.airline(b.dataset.editAirline))));
  $$('[data-open-aircraft]', el).forEach((b) => b.addEventListener('click', () => openAircraftEditor(store.aircraftByReg(b.dataset.openAircraft))));
}

function setFilter(iata, el) {
  ui.airline = iata;
  sessionStorage.setItem('fleet-airline', iata);
  render(el);
}

export function hide() {}
export function destroy() {}

/** Opens an aircraft (used by notification links). */
export function showAircraft(reg) {
  const a = store.aircraftByReg(reg);
  if (a) openAircraftEditor(a);
}

// ---------------------------------------------------------------- airline editor

function openAirlineEditor(airline) {
  const canEdit = store.canEditFleet();
  const isNew = !airline;
  const a = airline || { iata: '', icao: '', name: '', callsign: '' };
  const ro = canEdit ? '' : 'disabled';
  const n = isNew ? 0 : store.aircraftForAirline(a.iata).length;
  const m = openModal({
    title: isNew ? 'New airline' : `${a.iata} – ${a.name || 'Airline'}`,
    size: 'md',
    body: `<form id="airline-form" autocomplete="off">
        <div class="form-grid">
          <label class="field"><span>IATA code</span><input name="iata" class="mono upper" maxlength="2" placeholder="LO" value="${esc(a.iata)}" ${isNew && canEdit ? 'required' : 'disabled'}></label>
          <label class="field"><span>ICAO code</span><input name="icao" class="mono upper" maxlength="3" placeholder="LOT" value="${esc(a.icao)}" ${ro}></label>
          <label class="field"><span>Name</span><input name="name" maxlength="60" placeholder="LOT Polish Airlines" value="${esc(a.name)}" ${ro}></label>
          <label class="field"><span>Callsign <em>optional</em></span><input name="callsign" class="upper" maxlength="30" placeholder="POLLOT" value="${esc(a.callsign)}" ${ro}></label>
        </div>
        ${isNew ? '<p class="hint">Add the aircraft afterwards in the aircraft list – an aircraft can be assigned to several airlines.</p>'
          : `<p class="hint">${n} aircraft assigned. Assign aircraft in the aircraft list below the airlines.</p>`}
        <p class="form-error" hidden></p>
      </form>`,
    footer: canEdit
      ? `${isNew ? '' : '<button class="btn btn-ghost danger-text" data-act="delete">Delete airline</button>'}<span class="spacer"></span>
         <button class="btn btn-ghost" data-act="cancel">Cancel</button><button class="btn btn-primary" data-act="save">${isNew ? 'Add airline' : 'Save'}</button>`
      : '<span class="spacer"></span><button class="btn btn-primary" data-act="cancel">Close</button>',
  });
  const form = $('#airline-form', m.el);
  const err = $('.form-error', form);
  const fail = (msg) => { err.textContent = msg; err.hidden = false; return null; };
  $('[data-act=cancel]', m.el).onclick = () => m.close();
  $('[data-act=save]', m.el)?.addEventListener('click', () => {
    err.hidden = true;
    const iata = (isNew ? form.iata.value : a.iata).trim().toUpperCase();
    const icao = form.icao.value.trim().toUpperCase();
    if (!IATA_RE.test(iata)) return fail('The IATA code has 2 letters or digits, e.g. LO, FR, W6.');
    if (isNew && store.airline(iata)) return fail(`Airline ${iata} already exists.`);
    if (icao && !ICAO_RE.test(icao)) return fail('The ICAO code has 3 letters, e.g. LOT.');
    const rec = { iata, icao, name: form.name.value.trim(), callsign: form.callsign.value.trim().toUpperCase() };
    m.close();
    store.saveAirline(rec).then(() => toast(`${rec.iata} ${rec.name} saved.`, 'success')).catch((ex) => toast(`Not saved: ${cloud.errorText(ex)}`, 'error', 7000));
    return null;
  });
  $('[data-act=delete]', m.el)?.addEventListener('click', async () => {
    const own = store.aircraftForAirline(a.iata);
    if (!(await confirmDialog(`Delete ${a.iata} ${a.name}? Its ${own.length} aircraft stay in the list (without this airline). Planned flights are not changed.`, { okText: 'Delete airline', danger: true }))) return;
    m.close();
    try {
      await store.deleteAirline(a.iata);
      for (const x of own) await store.saveAircraft({ ...x, airlines: x.airlines.filter((c) => c !== a.iata) });
      toast(`${a.iata} deleted.`, 'info');
    } catch (ex) { toast(cloud.errorText(ex), 'error'); }
  });
}

// ---------------------------------------------------------------- aircraft editor

function openAircraftEditor(aircraft) {
  const canEdit = store.canEditFleet();
  const isNew = !aircraft;
  const a = aircraft || { reg: '', type: '', name: '', airlines: ui.airline ? [ui.airline] : [], inService: true, status: 'ok' };
  const ro = canEdit ? '' : 'disabled';
  const defects = isNew ? [] : store.defects().filter((d) => d.reg === a.reg);
  const m = openModal({
    title: isNew ? 'New aircraft' : `${a.reg} · ${a.type}${a.name ? ' · ' + a.name : ''}`,
    size: 'lg',
    body: `<form id="aircraft-form" autocomplete="off">
        <div class="form-grid">
          <label class="field"><span>Registration</span><input name="reg" class="mono upper" maxlength="10" placeholder="SP-LWA" value="${esc(a.reg)}" ${isNew && canEdit ? 'required' : 'disabled'}></label>
          <label class="field"><span>Type (ICAO)</span><input name="type" class="mono upper" maxlength="4" placeholder="B738" value="${esc(a.type)}" ${ro}></label>
          <label class="field span-2"><span>Name <em>optional</em></span><input name="name" maxlength="40" placeholder="e.g. Wrocław" value="${esc(a.name || '')}" ${ro}></label>
          <div class="field span-2"><span>Flies for</span>
            ${store.airlines().length ? `<div class="airline-checks">${store.airlines().map((al) => `
              <label class="chip-check"><input type="checkbox" name="airlines" value="${esc(al.iata)}" ${a.airlines.includes(al.iata) ? 'checked' : ''} ${ro}><span>${esc(al.iata)}${al.icao ? ' / ' + esc(al.icao) : ''} · ${esc(al.name || '')}</span></label>`).join('')}</div>`
              : '<p class="muted small">Add airlines first.</p>'}
          </div>
        </div>
        ${isNew ? '' : `<div class="section-head fleet-head"><h3>Status ${aircraftStateBadge(a)}</h3>${aircraftStatusButtons(a)}</div>
          ${a.statusNote ? `<p class="small">${esc(a.statusNote)} <span class="muted">– ${esc(a.statusBy || '')}${a.statusAt ? ', ' + esc(new Date(a.statusAt).toLocaleString('en-GB')) : ''}</span></p>` : ''}
          <div class="section-head fleet-head"><h3>Defects <small class="muted">(${defects.filter((d) => d.status === 'open').length} open)</small></h3>
            <button type="button" class="btn btn-ghost btn-sm" data-act="report">Report defect…</button></div>
          ${defectsTableHtml(defects, { showAircraft: false, empty: 'No defects reported.' })}`}
        <p class="form-error" hidden></p>
      </form>`,
    footer: canEdit
      ? `${isNew ? '' : '<button class="btn btn-ghost danger-text" data-act="delete">Delete aircraft</button>'}<span class="spacer"></span>
         <button class="btn btn-ghost" data-act="cancel">Cancel</button><button class="btn btn-primary" data-act="save">${isNew ? 'Add aircraft' : 'Save'}</button>`
      : '<span class="spacer"></span><button class="btn btn-primary" data-act="cancel">Close</button>',
  });
  const form = $('#aircraft-form', m.el);
  bindDefectActions(form);
  form.addEventListener('click', (e) => { if (e.target.closest('[data-aog],[data-serviceable],[data-withdraw]')) setTimeout(() => m.close(), 0); });
  const err = $('.form-error', form);
  const fail = (msg) => { err.textContent = msg; err.hidden = false; };
  $('[data-act=cancel]', m.el).onclick = () => m.close();
  $('[data-act=report]', m.el)?.addEventListener('click', () => { m.close(); openDefectReport({ reg: a.reg }); });
  $('[data-act=save]', m.el)?.addEventListener('click', () => {
    err.hidden = true;
    const reg = (isNew ? form.reg.value : a.reg).trim().toUpperCase();
    const type = form.type.value.trim().toUpperCase();
    if (!REG_RE.test(reg)) return fail('Enter the registration with letters, digits and dashes, e.g. SP-LWA.');
    if (isNew && store.aircraftByReg(reg)) return fail(`${reg} is already in the list – open it to change its airlines.`);
    if (!TYPE_RE.test(type)) return fail('Enter the ICAO aircraft type, e.g. B738 or A20N.');
    const airlines = $$('input[name=airlines]:checked', form).map((c) => c.value);
    const rec = { ...a, reg, type, name: form.name.value.trim(), airlines };
    m.close();
    store.saveAircraft(rec).then(() => toast(`${reg} saved.`, 'success')).catch((ex) => toast(`Not saved: ${cloud.errorText(ex)}`, 'error', 7000));
  });
  $('[data-act=delete]', m.el)?.addEventListener('click', async () => {
    if (!(await confirmDialog(`Delete ${a.reg} from the aircraft list? Planned flights keep their registration.`, { okText: 'Delete aircraft', danger: true }))) return;
    m.close();
    store.deleteAircraft(a.reg).then(() => toast(`${a.reg} deleted.`, 'info')).catch((ex) => toast(cloud.errorText(ex), 'error'));
  });
}

// ---------------------------------------------------------------- paste a list

/** Parses lines "SP-LWA B738 Optional name" (separated by spaces, tabs, commas or semicolons). */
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
    out.push({ reg, type, name: parts.slice(2).join(' ') });
  }
  return { out, bad };
}

function openPasteDialog() {
  const m = openModal({
    title: 'Paste aircraft list',
    size: 'md',
    body: `<form id="paste-form" class="form-stack">
        <label class="field"><span>Airlines</span><div class="airline-checks">${store.airlines().map((al) => `
          <label class="chip-check"><input type="checkbox" name="airlines" value="${esc(al.iata)}" ${al.iata === ui.airline ? 'checked' : ''}><span>${esc(al.iata)} · ${esc(al.name || '')}</span></label>`).join('')}</div></label>
        <label class="field"><span>Aircraft</span>
          <textarea name="text" rows="8" class="mono" placeholder="SP-LWA B738 Wrocław&#10;SP-LWB B738&#10;SP-LNA E195"></textarea></label>
        <p class="hint">One aircraft per line: registration, ICAO type and an optional name. Aircraft already in the list get the ticked airlines added.</p>
        <p class="form-error" hidden></p>
      </form>`,
    footer: '<button class="btn btn-ghost" data-act="cancel">Cancel</button><button class="btn btn-primary" data-act="ok">Add aircraft</button>',
  });
  const f = $('#paste-form', m.el);
  const err = $('.form-error', f);
  $('[data-act=cancel]', m.el).onclick = () => m.close();
  $('[data-act=ok]', m.el).onclick = async () => {
    const { out, bad } = parseFleetText(f.text.value);
    const airlines = $$('input[name=airlines]:checked', f).map((c) => c.value);
    if (bad.length) { f.text.value = bad.join('\n') + (out.length ? '\n' + out.map((x) => `${x.reg} ${x.type} ${x.name}`.trim()).join('\n') : ''); err.textContent = `${bad.length} line${bad.length === 1 ? '' : 's'} not recognised (now at the top): use "REGISTRATION TYPE name".`; err.hidden = false; return; }
    if (!out.length) { err.textContent = 'Paste at least one aircraft.'; err.hidden = false; return; }
    m.close();
    try {
      for (const x of out) {
        const cur = store.aircraftByReg(x.reg);
        await store.saveAircraft(cur
          ? { ...cur, type: x.type, name: x.name || cur.name, airlines: [...new Set([...cur.airlines, ...airlines])] }
          : { ...x, airlines, inService: true, status: 'ok' });
      }
      toast(`${out.length} aircraft saved.`, 'success');
    } catch (ex) { toast(`Not saved: ${cloud.errorText(ex)}`, 'error', 7000); }
  };
}
