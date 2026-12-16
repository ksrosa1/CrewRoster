// ACARS: short text messages between OCC and pilots.
// OCC sends uplinks to a pilot (optionally about a flight, optionally urgent); the pilot answers them with
// WILCO / ROGER / UNABLE or sends a free-text downlink back to OCC.
import * as store from './store.js';
import { esc, openModal, toast, $, $$ } from './ui.js';
import { fmtTime, fmtDate, tzLabel } from './time.js';

let panel = null; // { m, rid, flightId }
let seen = null; // message ids already known (to toast only new arrivals)

const stamp = (ms) => {
  const d = new Date(ms || 0);
  return `${d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' }).toUpperCase()} ${d.toISOString().slice(11, 16)}Z`;
};

function pilotName(rid) {
  const r = store.rosters().find((x) => x.id === rid);
  return r ? (r.pilotName || r.displayName || r.username) : (rid === store.rosterId() ? store.rosterInfo()?.settings?.pilotName || store.rosterInfo()?.username || 'Pilot' : 'Pilot');
}

/** Incoming for the signed-in user (uplinks for a pilot, downlinks for OCC). */
const incoming = (x) => (store.isStaff() ? x.dir === 'down' : x.dir === 'up');

/** Updates the ACARS button badge and toasts messages that arrived while the app is open. */
export function refreshAcars() {
  const btn = $('#btn-acars');
  if (!btn) return;
  const n = store.acarsUnreadCount();
  const badge = $('.notes-badge', btn);
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = !n;
  btn.classList.toggle('has-urgent', store.acarsMessages().some((x) => incoming(x) && x.priority === 'urgent' && store.acarsUnread(x)));
  btn.title = n ? `ACARS – ${n} unread` : 'ACARS messages';
  const list = store.acarsMessages();
  if (seen) {
    for (const x of list) {
      if (seen.has(x.id) || x.by === store.user()?.uid) continue;
      if (incoming(x) && store.acarsUnread(x) && !(panel && panel.rid === x.rosterId)) {
        const from = store.isStaff() ? pilotName(x.rosterId) : 'OCC';
        toast(`📟 ACARS${x.priority === 'urgent' ? ' URGENT' : ''} from ${from}: ${x.text.slice(0, 90)}${x.text.length > 90 ? '…' : ''}`,
          x.priority === 'urgent' ? 'error' : 'info', x.priority === 'urgent' ? 15000 : 8000,
          { label: 'Open', onClick: () => openAcars({ rosterId: x.rosterId }) });
      }
    }
  }
  seen = new Set(list.map((x) => x.id));
  if (panel) renderPanel();
}
export function resetAcars() { seen = null; }

// ---------------------------------------------------------------- panel

function threadList() {
  // OCC: every pilot roster, those with messages first (latest on top)
  const last = new Map();
  for (const x of store.acarsMessages()) last.set(x.rosterId, Math.max(last.get(x.rosterId) || 0, x.at || 0));
  return store.rosters().map((r) => ({ id: r.id, name: r.pilotName || r.displayName || r.username, at: last.get(r.id) || 0, unread: store.acarsUnreadCount(r.id) }))
    .sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
}

function msgHtml(x) {
  const staff = store.isStaff();
  const mine = x.by === store.user()?.uid;
  const from = x.dir === 'up' ? (x.byName ? `OCC · ${x.byName}` : 'OCC') : (x.byName || 'Pilot');
  const resp = x.dir === 'up'
    ? (x.response
      ? `<span class="acars-resp ${x.response === 'UNABLE' ? 'bad' : 'ok'}">${esc(x.response)} <small>${esc(stamp(x.responseAt))}</small></span>`
      : !staff
        ? `<div class="acars-answer">${store.ACARS_RESPONSES.map((r) => `<button type="button" class="btn btn-sm ${r === 'UNABLE' ? 'btn-ghost danger-text' : 'btn-ghost'}" data-resp="${r}" data-msg="${esc(x.id)}">${r}</button>`).join('')}</div>`
        : `<span class="muted small">${x.read ? `Read ${esc(stamp(x.readAt))} · no answer yet` : 'Not read yet'}</span>`)
    : '';
  return `<li class="acars-msg ${x.dir} ${mine ? 'mine' : ''} ${x.priority === 'urgent' ? 'urgent' : ''} ${store.acarsUnread(x) ? 'unread' : ''}">
      <div class="acars-meta mono">${x.dir === 'up' ? '▼ UPLINK' : '▲ DOWNLINK'} · ${esc(from)} · ${esc(stamp(x.at))}${x.flightNumber ? ` · <b>${esc(x.flightNumber)}</b>` : ''}${x.priority === 'urgent' ? ' · <b class="danger-text">URGENT</b>' : ''}</div>
      <pre class="acars-text mono">${esc(x.text)}</pre>
      ${resp}
    </li>`;
}

function flightOptions(rid, selected) {
  // flights of the open roster only (OCC sees another pilot's flights after opening the roster)
  if (rid !== store.rosterId() || !store.isUnlocked()) return '';
  const now = Date.now();
  const list = store.flights().filter((f) => !f.cancelled && new Date(f.schedIn).getTime() > now - 3 * 86400000)
    .sort((a, b) => a.schedOut.localeCompare(b.schedOut)).slice(0, 40);
  const sel = selected && !list.some((f) => f.id === selected) ? store.getFlight(selected) : null;
  if (sel) list.unshift(sel);
  return `<option value="">— no flight —</option>${list.map((f) => `<option value="${esc(f.id)}" ${f.id === selected ? 'selected' : ''}>${esc(f.flightNumber)} ${esc(f.origin?.icao || '')}–${esc(f.destination?.icao || '')} · ${esc(fmtDate(f.schedOut, { year: false, weekday: false }))} ${fmtTime(f.schedOut)} ${tzLabel()}</option>`).join('')}`;
}

const TEMPLATES = [
  ['Contact OCC', 'PLEASE CONTACT OCC AT YOUR EARLIEST CONVENIENCE.'],
  ['Delay', 'EXPECT DEPARTURE DELAY. NEW ETD: '],
  ['Aircraft change', 'AIRCRAFT CHANGE. NEW REGISTRATION: '],
  ['Gate / stand', 'NEW STAND / GATE: '],
  ['Report on arrival', 'REPORT TO OCC AFTER ARRIVAL.'],
];

function renderPanel() {
  const { m } = panel;
  const staff = store.isStaff();
  const rid = staff ? panel.rid : store.ownRosterId();
  const threads = staff ? threadList() : [];
  const msgs = rid ? store.acarsMessages(rid) : [];
  const draft = $('[data-acars-text]', m.body)?.value ?? panel.draft ?? '';
  const flightSel = $('[data-acars-flight]', m.body)?.value ?? panel.flightId ?? '';
  const urgent = $('[data-acars-urgent]', m.body)?.checked ?? false;
  const ta = $('[data-acars-text]', m.body);
  const focus = ta && document.activeElement === ta ? [ta.selectionStart, ta.selectionEnd] : null;
  const fOpts = rid ? flightOptions(rid, flightSel) : '';
  m.body.innerHTML = `
    <div class="acars-layout ${staff ? 'staff' : ''}">
      ${staff ? `<nav class="acars-threads">${threads.length ? threads.map((t) => `
        <button type="button" class="acars-thread ${t.id === rid ? 'active' : ''}" data-thread="${esc(t.id)}">
          <span>${esc(t.name)}</span>${t.unread ? `<span class="acars-count">${t.unread}</span>` : ''}
          <small class="muted">${t.at ? esc(stamp(t.at)) : 'no messages'}</small>
        </button>`).join('') : '<p class="muted small">No pilot rosters yet.</p>'}</nav>` : ''}
      <div class="acars-main">
        ${rid ? `
          <div class="acars-head"><b>${staff ? esc(pilotName(rid)) : 'OCC'}</b><span class="muted small">${staff ? 'Messages are delivered to the pilot\'s roster.' : 'Messages from and to the Operations Control Centre.'}</span></div>
          <ul class="acars-list">${msgs.length ? msgs.map(msgHtml).join('') : '<li class="muted small acars-empty">No messages yet.</li>'}</ul>
          <form class="acars-compose" autocomplete="off">
            ${staff ? `<div class="acars-templates">${TEMPLATES.map(([l], i) => `<button type="button" class="chip-btn" data-tpl="${i}">${esc(l)}</button>`).join('')}</div>` : ''}
            <textarea data-acars-text class="mono" rows="3" maxlength="${store.ACARS_MAX}" placeholder="${staff ? 'Message to the pilot…' : 'Message to OCC…'}">${esc(draft)}</textarea>
            <div class="acars-compose-row">
              ${fOpts ? `<label class="acars-flight"><span class="muted small">Flight</span><select data-acars-flight>${fOpts}</select></label>` : ''}
              ${staff ? `<label class="check-row"><input type="checkbox" data-acars-urgent ${urgent ? 'checked' : ''}><span>Urgent</span></label>` : ''}
              <span class="spacer"></span>
              <span class="muted small" data-acars-left></span>
              <button type="submit" class="btn btn-primary btn-sm">Send</button>
            </div>
            <p class="form-error" data-acars-error hidden></p>
          </form>` : '<p class="muted empty-pad">Choose a pilot on the left.</p>'}
      </div>
    </div>`;
  panel.draft = draft;
  const list = $('.acars-list', m.body);
  if (list) list.scrollTop = list.scrollHeight;
  bindPanel(rid);
  if (focus) { const t = $('[data-acars-text]', m.body); t?.focus(); t?.setSelectionRange(...focus); }
  // what is on screen counts as read
  if (rid) {
    const unread = msgs.filter(store.acarsUnread);
    if (unread.length) store.markAcarsRead(unread);
  }
}

function bindPanel(rid) {
  const { m } = panel;
  $$('[data-thread]', m.body).forEach((b) => b.addEventListener('click', () => {
    panel.rid = b.dataset.thread;
    panel.draft = '';
    panel.flightId = '';
    $('[data-acars-text]', m.body) && ($('[data-acars-text]', m.body).value = '');
    renderPanel();
    $('[data-acars-text]', m.body)?.focus();
  }));
  $$('[data-resp]', m.body).forEach((b) => b.addEventListener('click', async () => {
    const x = store.acarsMessages().find((y) => y.id === b.dataset.msg);
    if (!x) return;
    $$(`[data-msg="${CSS.escape(x.id)}"]`, m.body).forEach((y) => { y.disabled = true; });
    try { await store.respondAcars(x, b.dataset.resp); } catch (e) { toast(e.message, 'error'); renderPanel(); }
  }));
  const text = $('[data-acars-text]', m.body);
  if (!text) return;
  const left = $('[data-acars-left]', m.body);
  const count = () => { left.textContent = `${store.ACARS_MAX - text.value.length}`; panel.draft = text.value; };
  text.addEventListener('input', count);
  count();
  text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); text.form.requestSubmit(); } });
  $$('[data-tpl]', m.body).forEach((b) => b.addEventListener('click', () => {
    text.value = TEMPLATES[+b.dataset.tpl][1];
    count();
    text.focus();
    text.setSelectionRange(text.value.length, text.value.length);
  }));
  $('.acars-compose', m.body).addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('[data-acars-error]', m.body);
    err.hidden = true;
    const btn = $('button[type=submit]', m.body);
    const fid = $('[data-acars-flight]', m.body)?.value || '';
    btn.disabled = true;
    try {
      await store.sendAcars({ rosterId: rid, text: text.value, flight: fid ? store.getFlight(fid) : null, priority: $('[data-acars-urgent]', m.body)?.checked ? 'urgent' : 'normal' });
      // the panel may have been redrawn while sending: clear the current inputs, not the old ones
      panel.draft = '';
      const t = $('[data-acars-text]', m.body);
      if (t) t.value = '';
      const u = $('[data-acars-urgent]', m.body);
      if (u) u.checked = false;
      toast(store.isStaff() ? `ACARS sent to ${pilotName(rid)}.` : 'ACARS sent to OCC.', 'success');
      renderPanel();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
}

/**
 * Opens the ACARS panel. OCC: the thread of `rosterId` (default: the open roster); pilot: their thread with OCC.
 * `flight` preselects the flight the message is about.
 */
export function openAcars({ rosterId = null, flight = null } = {}) {
  const staff = store.isStaff();
  const rid = staff ? (rosterId || store.rosterId() || threadList()[0]?.id || null) : store.ownRosterId();
  if (panel) {
    panel.rid = rid;
    if (flight) panel.flightId = flight.id;
    renderPanel();
    return;
  }
  const m = openModal({
    title: 'ACARS',
    size: staff ? 'lg' : 'md',
    className: 'acars-panel',
    body: '',
    onClose: () => { panel = null; },
  });
  // a pilot's reply is usually about the flight of OCC's latest message
  const lastUp = staff ? null : [...store.acarsMessages(rid)].reverse().find((x) => x.dir === 'up' && x.flightId);
  panel = { m, rid, flightId: flight?.id || (lastUp && store.getFlight(lastUp.flightId) ? lastUp.flightId : ''), draft: '' };
  renderPanel();
  $('[data-acars-text]', m.body)?.focus();
}
