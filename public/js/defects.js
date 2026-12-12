// Aircraft defects: reporting (pilots and OCC, classified by ATA 100 chapter) and handling by OCC
// (close a defect, set the aircraft AOG, take it out of service or return it to service).
import * as store from './store.js';
import * as cloud from './cloud.js';
import { esc, toast, openModal, promptDialog, $ } from './ui.js';
import { ataOptionsHtml, ataSectionOptionsHtml, ataLabel } from './ata.js';

const when = (ms) => (ms ? new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

export function aircraftStateBadge(a) {
  const st = store.aircraftState(a);
  if (st === 'aog') return `<span class="ac-state aog" title="${esc(a.statusNote || '')}">AOG</span>`;
  if (st === 'out') return `<span class="ac-state out" title="${esc(a.statusNote || '')}">Out of service</span>`;
  return '<span class="ac-state ok">Serviceable</span>';
}

/** Defect report form. `reg` and `flight` pre-fill the aircraft. */
export function openDefectReport({ reg = '', flight = null } = {}) {
  const list = store.aircraft();
  const regU = String(reg || flight?.registration || '').toUpperCase();
  const known = list.some((a) => a.reg === regU);
  const m = openModal({
    title: 'Report a defect',
    size: 'md',
    body: `<form id="defect-form" class="form-stack" autocomplete="off">
        ${flight ? `<p class="muted small">Flight ${esc(flight.flightNumber)} ${esc(store.routeLabel(flight))}</p>` : ''}
        <label class="field"><span>Aircraft</span>
          <select name="reg" class="mono" required>
            <option value="">— choose a registration —</option>
            ${list.map((a) => `<option value="${esc(a.reg)}" ${a.reg === regU ? 'selected' : ''}>${esc(a.reg)} · ${esc(a.type)}${a.name ? ' · ' + esc(a.name) : ''}</option>`).join('')}
            ${regU && !known ? `<option value="${esc(regU)}" selected>${esc(regU)} (not in the fleet database)</option>` : ''}
          </select></label>
        <label class="field"><span>ATA 100 chapter</span><select name="ata" required>${ataOptionsHtml()}</select></label>
        <label class="field"><span>Section <em>optional</em></span>
          <select name="sectionPick" disabled>${ataSectionOptionsHtml('')}</select></label>
        <label class="field" id="section-other" hidden><span>Section (not in the list)</span>
          <input name="section" maxlength="60" placeholder="e.g. 32-42 brakes"></label>
        <label class="field"><span>Location / component <em>optional</em></span>
          <input name="location" maxlength="60" placeholder="e.g. left main gear, brake 2"></label>
        <label class="field"><span>Defect description</span>
          <textarea name="description" rows="3" maxlength="600" required placeholder="What happened, when, flight phase, ECAM/EICAS messages…"></textarea></label>
        <p class="hint">OCC is notified at once and decides whether the aircraft is AOG or taken out of service.</p>
        <p class="form-error" hidden></p>
      </form>`,
    footer: '<button class="btn btn-ghost" data-act="cancel">Cancel</button><button class="btn btn-primary" data-act="send">Send to OCC</button>',
  });
  const f = $('#defect-form', m.el);
  const err = $('.form-error', f);
  $('[data-act=cancel]', m.el).onclick = () => m.close();
  const other = $('#section-other', f);
  f.ata.addEventListener('change', () => {
    f.sectionPick.innerHTML = ataSectionOptionsHtml(f.ata.value);
    f.sectionPick.disabled = !f.ata.value;
    other.hidden = true;
  });
  f.sectionPick.addEventListener('change', () => {
    other.hidden = f.sectionPick.value !== '__other';
    if (!other.hidden) f.section.focus();
  });
  const send = $('[data-act=send]', m.el);
  send.onclick = async () => {
    err.hidden = true;
    const fail = (t) => { err.textContent = t; err.hidden = false; };
    if (!f.reg.value) return fail('Choose the aircraft.');
    if (!f.ata.value) return fail('Choose the ATA chapter.');
    if (!f.description.value.trim()) return fail('Describe the defect.');
    send.disabled = true;
    try {
      const p = store.reportDefect({ reg: f.reg.value, ata: f.ata.value, section: [f.sectionPick.value === '__other' ? f.section.value.trim() : f.sectionPick.value, f.location.value.trim()].filter(Boolean).join(' · '), description: f.description.value.trim(), flight });
      m.close();
      toast('Defect reported to OCC.', 'success');
      await p;
    } catch (ex) {
      toast(`Not sent: ${cloud.errorText(ex)}`, 'error', 7000);
    }
  };
  (regU ? f.ata : f.reg).focus();
}

/** Table of defects; OCC gets action buttons (bind them with bindDefectActions). */
export function defectsTableHtml(list, { showAircraft = true, empty = 'No defects.' } = {}) {
  if (!list.length) return `<p class="muted small empty-pad">${esc(empty)}</p>`;
  const staff = store.isStaff();
  return `<div class="table-wrap"><table class="logbook defects-table">
    <thead><tr>${showAircraft ? '<th>Aircraft</th>' : ''}<th>ATA</th><th>Defect</th><th>Reported</th><th>Status</th>${staff ? '<th></th>' : ''}</tr></thead>
    <tbody>${list.map((d) => {
      const a = store.aircraftByReg(d.reg);
      return `<tr class="${d.status === 'closed' ? 'disabled-row' : ''}">
        ${showAircraft ? `<td class="mono b">${esc(d.reg)}<div class="muted small">${esc(a?.type || d.type || '')}</div>${a ? aircraftStateBadge(a) : ''}</td>` : ''}
        <td class="mono" title="${esc(ataLabel(d.ata))}">${esc(d.ata)}<div class="muted small">${esc(ataLabel(d.ata).replace(/^ATA \d+ /, ''))}</div></td>
        <td>${esc(d.description)}${d.section ? `<div class="muted small">${esc(d.section)}</div>` : ''}${d.occComment ? `<div class="small occ-comment">OCC: ${esc(d.occComment)}</div>` : ''}</td>
        <td class="small">${esc(d.reporterName || d.username || '')}<div class="muted">${esc(when(d.at))}${d.flightNumber ? ' · ' + esc(d.flightNumber) : ''}</div></td>
        <td>${d.status === 'open' ? '<span class="ac-state aog">Open</span>' : `<span class="ac-state ok">Closed</span><div class="muted small">${esc(d.closedBy || '')} ${esc(when(d.closedAt))}</div>`}</td>
        ${staff ? `<td class="row-actions">${d.status === 'open'
          ? `${a && store.aircraftState(a) === 'ok' ? `<button class="btn btn-ghost btn-sm danger-text" data-aog="${esc(d.reg)}" data-defect="${esc(d.id)}">AOG</button>` : ''}
             <button class="btn btn-ghost btn-sm" data-close-defect="${esc(d.id)}">Close…</button>`
          : `<button class="btn btn-ghost btn-sm" data-reopen-defect="${esc(d.id)}">Reopen</button>`}</td>` : ''}
      </tr>`;
    }).join('')}</tbody></table></div>`;
}

/** Aircraft status buttons for OCC: AOG, back to service, out of service. */
export function aircraftStatusButtons(a) {
  if (!store.isStaff() || !a) return '';
  const st = store.aircraftState(a);
  return `<span class="btn-row">
    ${st === 'ok' ? `<button class="btn btn-ghost btn-sm danger-text" data-aog="${esc(a.reg)}">Set AOG</button>` : ''}
    ${st !== 'ok' ? `<button class="btn btn-ghost btn-sm" data-serviceable="${esc(a.reg)}">Return to service</button>` : ''}
    ${st !== 'out' ? `<button class="btn btn-ghost btn-sm" data-withdraw="${esc(a.reg)}">Take out of service</button>` : ''}
  </span>`;
}

/** Handles the OCC buttons rendered by defectsTableHtml / aircraftStatusButtons inside `el` (bind once). */
export function bindDefectActions(el) {
  if (el.dataset.defectsBound) return;
  el.dataset.defectsBound = '1';
  const run = (p, ok) => p.then(() => toast(ok, 'success')).catch((ex) => toast(cloud.errorText(ex), 'error', 7000));
  el.addEventListener('click', async (e) => {
    const t = e.target;
    const aog = t.closest('[data-aog]');
    if (aog) {
      const reg = aog.dataset.aog;
      const d = aog.dataset.defect ? store.defects().find((x) => x.id === aog.dataset.defect) : null;
      const note = await promptDialog(`${reg} will be shown as AOG and cannot be chosen for new flights.`, { title: `Set ${reg} AOG`, label: 'Reason', okText: 'Set AOG', danger: true, value: d ? `ATA ${d.ata} – ${d.description}` : '' });
      if (note == null) return;
      run(store.setAircraftStatus(reg, { status: 'aog', note }), `${reg} is AOG.`);
      return;
    }
    const back = t.closest('[data-serviceable]');
    if (back) {
      const reg = back.dataset.serviceable;
      const note = await promptDialog('', { title: `Return ${reg} to service`, label: 'Note', okText: 'Return to service' });
      if (note == null) return;
      run(store.setAircraftStatus(reg, { status: 'ok', inService: true, note }), `${reg} is serviceable.`);
      return;
    }
    const out = t.closest('[data-withdraw]');
    if (out) {
      const reg = out.dataset.withdraw;
      const note = await promptDialog(`${reg} will be hidden from the registration list until it returns to service.`, { title: `Take ${reg} out of service`, label: 'Reason', okText: 'Take out of service', danger: true });
      if (note == null) return;
      run(store.setAircraftStatus(reg, { inService: false, note }), `${reg} is out of service.`);
      return;
    }
    const close = t.closest('[data-close-defect]');
    if (close) {
      const comment = await promptDialog('What was done (rectification, deferral…)?', { title: 'Close defect', label: 'Comment', okText: 'Close defect', required: true });
      if (comment == null) return;
      run(store.updateDefect(close.dataset.closeDefect, { status: 'closed', comment }), 'Defect closed.');
      return;
    }
    const reopen = t.closest('[data-reopen-defect]');
    if (reopen) run(store.updateDefect(reopen.dataset.reopenDefect, { status: 'open', comment: '' }), 'Defect reopened.');
  });
}
