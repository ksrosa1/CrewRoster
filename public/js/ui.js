// Small UI helpers: escaping, modals, toasts, confirmations.

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function $(sel, root = document) { return root.querySelector(sel); }
export function $$(sel, root = document) { return Array.from(root.querySelectorAll(sel)); }

export function toast(message, type = 'info', ms = 3500) {
  const root = document.getElementById('toast-root');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, ms);
}

const modalStack = [];

/**
 * Opens a modal dialog.
 * @param {{title:string, body:string|Node, footer?:string, size?:'sm'|'md'|'lg', onClose?:Function}} opts
 */
/**
 * Opens a modal. `beforeClose()` may return false to keep it open when the user tries to close it
 * (×, Esc, backdrop or api.requestClose()); api.close() and closeAllModals() always close.
 */
export function openModal({ title, body, footer = '', size = 'md', onClose, beforeClose, className = '' }) {
  const root = document.getElementById('modal-root');
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `
    <div class="modal modal-${size} ${className}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <header class="modal-header">
        <h2>${esc(title)}</h2>
        <button class="btn btn-icon modal-close" aria-label="Close">&times;</button>
      </header>
      <div class="modal-body"></div>
      ${footer ? `<footer class="modal-footer">${footer}</footer>` : ''}
    </div>`;
  const bodyEl = wrap.querySelector('.modal-body');
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else if (body) bodyEl.appendChild(body);
  root.appendChild(wrap);

  let closed = false;
  const api = {
    el: wrap.querySelector('.modal'),
    body: bodyEl,
    close() {
      if (closed) return;
      closed = true;
      wrap.remove();
      const i = modalStack.indexOf(api);
      if (i >= 0) modalStack.splice(i, 1);
      onClose && onClose();
    },
    requestClose() {
      if (closed) return;
      if (beforeClose && beforeClose() === false) return;
      api.close();
    },
  };
  wrap.querySelector('.modal-close').addEventListener('click', api.requestClose);
  wrap.addEventListener('mousedown', (e) => {
    if (e.target === wrap) wrap.dataset.downOnBackdrop = '1';
  });
  wrap.addEventListener('mouseup', (e) => {
    if (e.target === wrap && wrap.dataset.downOnBackdrop) api.requestClose();
    delete wrap.dataset.downOnBackdrop;
  });
  modalStack.push(api);
  setTimeout(() => {
    const first = wrap.querySelector('[autofocus]') || wrap.querySelector('input, select, textarea');
    if (first) first.focus();
  }, 30);
  return api;
}

export function closeAllModals() {
  while (modalStack.length) modalStack[modalStack.length - 1].close();
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modalStack.length) {
    modalStack[modalStack.length - 1].requestClose();
  }
});

export function confirmDialog(message, { title = 'Please confirm', okText = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    let result = false;
    const m = openModal({
      title,
      size: 'sm',
      body: `<p>${esc(message)}</p>`,
      footer: `<button class="btn btn-ghost" data-act="cancel">Cancel</button>
               <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok">${esc(okText)}</button>`,
      onClose: () => resolve(result),
    });
    m.el.querySelector('[data-act=cancel]').onclick = () => m.close();
    m.el.querySelector('[data-act=ok]').onclick = () => { result = true; m.close(); };
    m.el.querySelector('[data-act=ok]').focus();
  });
}

/** Dialog with several choices. Resolves with the chosen value, or null when dismissed. */
export function choiceDialog(message, choices, { title = 'Choose' } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const m = openModal({
      title,
      size: 'sm',
      body: `<p>${esc(message)}</p>`,
      footer: `<button class="btn btn-ghost" data-act="cancel">Cancel</button>` +
        choices.map((c, i) => `<button class="btn ${c.primary ? 'btn-primary' : c.danger ? 'btn-danger' : 'btn-ghost'}" data-choice="${i}">${esc(c.label)}</button>`).join(''),
      onClose: () => resolve(result),
    });
    m.el.querySelector('[data-act=cancel]').onclick = () => m.close();
    m.el.querySelectorAll('[data-choice]').forEach((b) => {
      b.onclick = () => { result = choices[+b.dataset.choice].value; m.close(); };
    });
  });
}

export function statusBadge(status) {
  const map = {
    scheduled: ['Scheduled', 'st-scheduled', '◷'],
    enroute: ['In progress', 'st-enroute', '✈'],
    completed: ['Completed', 'st-completed', '✓'],
    cancelled: ['Cancelled', 'st-cancelled', '✕'],
    overdue: ['Awaiting log', 'st-overdue', '!'],
  };
  const [label, cls, icon] = map[status] || map.scheduled;
  return `<span class="badge ${cls}"><span aria-hidden="true">${icon}</span> ${label}</span>`;
}

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}
