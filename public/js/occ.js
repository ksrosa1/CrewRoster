// OCC panel (OCC and administrators): flight reports waiting for review, defects and aircraft status,
// and monthly planning – flights and duties planned for a month stay hidden from pilots until OCC publishes it.
import * as store from './store.js';
import * as cloud from './cloud.js';
import { esc, toast, confirmDialog, $, $$ } from './ui.js';
import { MONTHS_LONG, fmtDate } from './time.js';
import { defectsTableHtml, aircraftStateBadge, aircraftStatusButtons, bindDefectActions } from './defects.js';
import { openLink } from './notifications.js';

const monthKey = (d) => d.toISOString().slice(0, 7);
export const monthLabel = (m) => `${MONTHS_LONG[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;

function shownMonths() {
  const d = new Date();
  d.setUTCDate(1);
  const set = new Set();
  for (let i = 0; i < 4; i++) { set.add(monthKey(d)); d.setUTCMonth(d.getUTCMonth() + 1); }
  const cur = monthKey(new Date());
  for (const [m, p] of Object.entries(store.planningMonths())) if (m >= cur || p.status === 'planning') set.add(m);
  return [...set].sort();
}

function statusHtml(m) {
  const p = store.planningMonths()[m];
  if (p?.status === 'planning') return `<span class="rep-badge submitted">Planning</span><div class="muted small">since ${esc(new Date(p.startedAt).toLocaleDateString('en-GB'))} · ${esc(p.startedBy || '')}${p.publishedAt ? ' · published before' : ''}</div>`;
  if (p?.status === 'published') return `<span class="rep-badge accepted">Published</span><div class="muted small">${esc(new Date(p.publishedAt).toLocaleString('en-GB'))} · ${esc(p.publishedBy || '')}</div>`;
  return '<span class="rep-badge">Live</span><div class="muted small">changes go straight to the pilots</div>';
}

function reportsHtml() {
  const list = store.pendingReports();
  if (!list.length) return '<p class="muted small empty-pad">No reports waiting for review.</p>';
  return `<div class="table-wrap"><table class="logbook">
    <thead><tr><th>Date</th><th>Flight</th><th>Route</th><th>Pilot</th><th>Submitted</th><th>Pilot comment</th><th></th></tr></thead>
    <tbody>${list.map((r) => `<tr>
      <td>${esc(fmtDate(r.date, { weekday: false }))}</td><td class="mono b">${esc(r.flightNumber)}</td><td class="mono">${esc(r.route)}</td>
      <td>${esc(r.pilotName)} <span class="muted small mono">${esc(r.username || '')}</span></td>
      <td class="small">${esc(new Date(r.submittedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }))}${(r.history || []).length > 1 ? ' <span class="muted">(resubmitted)</span>' : ''}</td>
      <td class="small">${esc(r.pilotComment || '')}</td>
      <td class="row-actions"><button class="btn btn-primary btn-sm" data-review="${esc(r.rosterId)}|${esc(r.flightId)}">Review</button></td>
    </tr>`).join('')}</tbody></table></div>`;
}

export function render(el) {
  if (!store.isStaff()) { el.innerHTML = '<p class="muted">OCC access only.</p>'; return; }
  const open = store.openDefects();
  const grounded = store.aircraft().filter((a) => store.aircraftState(a) !== 'ok');
  el.innerHTML = `
    <div class="settings-page occ-page">
      <h2>OCC</h2>

      <div class="card settings-card">
        <div class="section-head"><h3>Flight reports to review <small class="muted">(${store.pendingReports().length})</small></h3>
          <span class="muted small">Accept or reject in the flight window; rejected reports go back to the pilot for an explanation.</span></div>
        ${reportsHtml()}
      </div>

      <div class="card settings-card">
        <div class="section-head"><h3>Monthly planning</h3></div>
        <p class="muted small">Start planning a month, then choose a pilot in the <b>Roster</b> list and add flights and duties in the calendar:
          new entries in that month are <b>drafts</b> (dashed) that the pilot cannot see. <b>Publish</b> moves all drafts of the month into the
          pilots' rosters and notifies each pilot. Changes to entries the pilot can already see are sent to the pilot as change notifications.</p>
        <div class="table-wrap"><table class="logbook planning-table">
          <thead><tr><th>Month</th><th>Status</th><th></th></tr></thead>
          <tbody>${shownMonths().map((m) => `<tr>
            <td class="b">${esc(monthLabel(m))}</td><td>${statusHtml(m)}</td>
            <td class="row-actions">
              <button class="btn btn-ghost btn-sm" data-cal="${m}">Open calendar</button>
              ${store.monthStatus(m) === 'planning'
                ? `<button class="btn btn-primary btn-sm" data-publish="${m}">Publish…</button>`
                : `<button class="btn btn-ghost btn-sm" data-plan="${m}">Start planning</button>`}
            </td></tr>`).join('')}</tbody>
        </table></div>
      </div>

      <div class="card settings-card">
        <div class="section-head"><h3>Open defects <small class="muted">(${open.length})</small></h3></div>
        ${defectsTableHtml(open, { empty: 'No open defects.' })}
      </div>

      <div class="card settings-card">
        <div class="section-head"><h3>Aircraft not serviceable <small class="muted">(${grounded.length})</small></h3></div>
        ${grounded.length ? `<div class="table-wrap"><table class="logbook"><thead><tr><th>Aircraft</th><th>Airlines</th><th>Status</th><th>Reason</th><th></th></tr></thead>
          <tbody>${grounded.map((a) => `<tr><td class="mono b">${esc(a.reg)} <span class="muted small">${esc(a.type)}</span></td>
            <td>${a.airlines.map((c) => `<span class="code-chip mono">${esc(c)}</span>`).join(' ')}</td>
            <td>${aircraftStateBadge(a)}</td><td class="small">${esc(a.statusNote || '')}<div class="muted">${esc(a.statusBy || '')}</div></td>
            <td class="row-actions">${aircraftStatusButtons(a)}</td></tr>`).join('')}</tbody></table></div>`
          : '<p class="muted small empty-pad">All aircraft are serviceable.</p>'}
      </div>
    </div>`;

  bindDefectActions(el);
  $$('[data-review]', el).forEach((b) => b.addEventListener('click', () => {
    const [rosterId, flightId] = b.dataset.review.split('|');
    openLink({ view: 'flight', rosterId, flightId });
  }));
  $$('[data-cal]', el).forEach((b) => b.addEventListener('click', () => openLink({ view: 'calendar', month: b.dataset.cal })));
  $$('[data-plan]', el).forEach((b) => b.addEventListener('click', async () => {
    const m = b.dataset.plan;
    const again = store.monthStatus(m) === 'published' ? ' It was published before: entries the pilots already see stay visible.' : '';
    if (!(await confirmDialog(`Start planning ${monthLabel(m)}? New flights and duties that OCC adds in this month stay hidden from pilots until you publish the month.${again}`, { okText: 'Start planning' }))) return;
    store.startPlanning(m).then(() => toast(`${monthLabel(m)}: planning started.`, 'success')).catch((ex) => toast(cloud.errorText(ex), 'error'));
  }));
  $$('[data-publish]', el).forEach((b) => b.addEventListener('click', async () => {
    const m = b.dataset.publish;
    b.disabled = true;
    b.textContent = 'Checking…';
    try {
      const drafts = await store.monthDrafts(m);
      const lines = drafts.map((d) => `${d.roster.pilotName || d.roster.displayName}: ${d.flights.length} flights, ${d.duties.length} duties`);
      const msg = drafts.length
        ? `Publish ${monthLabel(m)}? ${lines.join(' · ')}. Each pilot is notified.`
        : `There are no drafts in ${monthLabel(m)}. Mark the month as published anyway?`;
      if (!(await confirmDialog(msg, { title: 'Publish roster', okText: 'Publish' }))) return;
      await store.publishMonth(m, monthLabel(m));
      toast(`${monthLabel(m)} published${drafts.length ? ` to ${drafts.length} pilot${drafts.length === 1 ? '' : 's'}` : ''}.`, 'success');
    } catch (ex) {
      toast(`Not published: ${cloud.errorText(ex)}`, 'error', 7000);
    } finally {
      if (b.isConnected) { b.disabled = false; b.textContent = 'Publish…'; }
    }
  }));
}

export function hide() {}
export function destroy() {}
