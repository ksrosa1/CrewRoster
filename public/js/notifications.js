// Notifications panel (bell in the top bar).
// OCC/admins get defect reports and submitted flight reports; pilots get schedule changes, published monthly
// rosters and the result of the report review.
import * as store from './store.js';
import { esc, openModal, toast, $, $$ } from './ui.js';

const ICONS = {
  defect: '🛠', report: '📝', schedule: '🗓', published: '📅', 'report-accepted': '✅', 'report-rejected': '⛔', diversion: '🛬',
};

let linkHandler = () => {};
/** The app tells this module how to open a notification's target (roster, flight, aircraft…). */
export function setLinkHandler(fn) { linkHandler = fn; }
export function openLink(link) { return linkHandler(link || {}); }

function ago(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

let seen = null; // ids already known (to toast only new arrivals)

/** Updates the bell badge; toasts notifications that arrived while the app is open. */
export function refreshBell() {
  const btn = $('#btn-notes');
  if (!btn) return;
  const n = store.unreadCount();
  const badge = $('.notes-badge', btn);
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.hidden = !n;
  btn.title = n ? `${n} unread notification${n === 1 ? '' : 's'}` : 'Notifications';
  const list = store.notifications();
  if (seen) {
    for (const x of list) if (!seen.has(x.id) && store.isUnread(x) && x.by !== store.user()?.uid) toast(`${ICONS[x.type] || '🔔'} ${x.title}`, 'info', 6000);
  }
  seen = new Set(list.map((x) => x.id));
  if (panel) renderPanel();
}
export function resetBell() { seen = null; }

let panel = null;

function renderPanel() {
  const list = store.notifications().slice(0, 150);
  panel.body.innerHTML = list.length ? `<ul class="notes-list">${list.map((x) => `
      <li class="note-item ${store.isUnread(x) ? 'unread' : ''}" data-note="${esc(x.id)}" tabindex="0">
        <span class="note-icon" aria-hidden="true">${ICONS[x.type] || '🔔'}</span>
        <div class="note-text">
          <b>${esc(x.title)}</b>
          ${x.body ? `<p class="note-body">${esc(x.body)}</p>` : ''}
          <span class="muted small">${esc(ago(x.at || 0))}${x.byName ? ' · ' + esc(x.byName) : ''}</span>
        </div>
      </li>`).join('')}</ul>`
    : '<p class="muted empty-pad">No notifications yet.</p>';
  $$('[data-note]', panel.body).forEach((li) => {
    const go = () => {
      const x = store.notifications().find((n) => n.id === li.dataset.note);
      if (!x) return;
      store.markNotificationsRead([x]);
      panel?.close();
      openLink(x.link);
    };
    li.addEventListener('click', go);
    li.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  });
}

export function openPanel() {
  if (panel) return;
  panel = openModal({
    title: 'Notifications',
    size: 'md',
    className: 'notes-panel',
    body: '',
    footer: '<span class="spacer"></span><button class="btn btn-ghost btn-sm" data-act="read-all">Mark all as read</button><button class="btn btn-primary btn-sm" data-act="close">Close</button>',
    onClose: () => { panel = null; },
  });
  $('[data-act=read-all]', panel.el).onclick = () => { store.markNotificationsRead(); };
  $('[data-act=close]', panel.el).onclick = () => panel.close();
  renderPanel();
}
