// Roster duty codes (OFF, HP, SICK, STBY, RSVR): definitions, editor and quick-add helpers.
import * as store from './store.js';
import { esc, openModal, toast, confirmDialog, $, $$ } from './ui.js';
import {
  tzLabel, fromInputs, toInputDate, toInputTime, fmtTime, fmtKey, fmtDur, diffMin, addDaysKey, todayKey, dayKey,
} from './time.js';

export const DUTY_TYPES = {
  OFF: { label: 'Day off', allDay: true, hint: 'Rostered day off' },
  HP: { label: 'Holiday', allDay: true, hint: 'Paid leave / vacation' },
  SICK: { label: 'Sick leave', allDay: true, hint: 'Unfit for duty' },
  STBY: { label: 'Standby', allDay: false, hint: 'On call for a set period' },
  RSVR: { label: 'Reserve', allDay: false, hint: 'Reserve duty period' },
};
export const DUTY_CODES = Object.keys(DUTY_TYPES);
export const isAllDay = (code) => !!DUTY_TYPES[code]?.allDay;

/** Short text of a duty, e.g. "STBY 06:00–14:00 EPWA". */
export function dutyText(x) {
  if (x.dateFrom) return x.code;
  return `${x.code} ${fmtTime(x.start)}–${fmtTime(x.end)}${x.location ? ' ' + x.location : ''}`;
}

export function dutyChipHtml(x, { compact = false } = {}) {
  const timed = !x.dateFrom;
  return `<button class="duty-chip duty-${esc(x.code)}" data-duty="${esc(x.id)}" title="${esc(`${DUTY_TYPES[x.code]?.label || x.code}${timed ? ` · ${fmtTime(x.start)}–${fmtTime(x.end)} ${tzLabel()}` : ''}${x.notes ? ' · ' + x.notes : ''}`)}">
      <b>${esc(x.code)}</b>${compact ? '' : timed ? `<span class="mono">${fmtTime(x.start)}–${fmtTime(x.end)}</span>` : `<span>${esc(DUTY_TYPES[x.code]?.label || '')}</span>`}
    </button>`;
}

export function dutyBadge(code) {
  return `<span class="duty-badge duty-${esc(code)}">${esc(code)}</span>`;
}

/** Duty counts in [from, to) day keys: days for OFF/HP/SICK, periods + minutes for STBY/RSVR. */
export function dutyCounts(from, to) {
  const out = Object.fromEntries(DUTY_CODES.map((c) => [c, { n: 0, min: 0 }]));
  for (const x of store.duties()) {
    if (!out[x.code]) continue;
    if (x.dateFrom) out[x.code].n += store.dutyDaysIn(x, from, to);
    else {
      const k = dayKey(x.start);
      if (k >= from && k < to) { out[x.code].n++; out[x.code].min += diffMin(x.start, x.end) || 0; }
    }
  }
  return out;
}

/** All-day duty (OFF/HP/SICK) on a given day, if any. */
export function allDayDutyOn(key) {
  return store.dutiesOnDay(key).find((x) => x.dateFrom);
}

function defaultTimes(code) {
  const t = store.settings().dutyTimes?.[code];
  return t && t.length === 2 ? t : code === 'RSVR' ? ['06:00', '18:00'] : ['06:00', '14:00'];
}

function buildTimed(code, key, startT, endT, location, extra = {}) {
  const start = fromInputs(key, startT);
  let end = fromInputs(key, endT);
  if (new Date(end) <= new Date(start)) end = fromInputs(addDaysKey(key, 1), endT);
  return { id: extra.id || store.newId(), code, start, end, location: location || '', notes: extra.notes || '' };
}

/**
 * Adds a duty code to one or more days without opening the editor.
 * Existing duties on those days are replaced (after confirmation when they differ).
 */
export async function quickAddDuty(code, keys) {
  keys = [...new Set(keys)].sort();
  const existing = keys.flatMap((k) => store.dutiesOnDay(k).filter((x) => (x.dateFrom ? true : dayKey(x.start) === k)));
  const others = existing.filter((x) => x.code !== code);
  if (others.length) {
    const what = [...new Set(others.map((x) => x.code))].join(', ');
    if (!(await confirmDialog(`Replace the existing ${what} on ${keys.length > 1 ? 'these days' : fmtKey(keys[0])} with ${code}?`, { okText: `Set ${code}` }))) return false;
  }
  const s = store.settings();
  const [st, et] = defaultTimes(code);
  const list = keys.map((k) => (isAllDay(code)
    ? { id: store.newId(), code, dateFrom: k, dateTo: k, notes: '' }
    : buildTimed(code, k, st, et, s.homeBase)));
  store.saveDuties(list, { replaceIds: existing.map((x) => x.id) });
  warnFlights(code, keys);
  toast(keys.length > 1 ? `${code} added to ${keys.length} days.` : `${code} added on ${fmtKey(keys[0], { year: false })}.`, 'success');
  return true;
}

/** Removes all duties from the given days. */
export function clearDuties(keys) {
  const ids = [...new Set(keys.flatMap((k) => store.dutiesOnDay(k).filter((x) => (x.dateFrom ? true : dayKey(x.start) === k)).map((x) => x.id)))];
  if (!ids.length) return;
  store.update((d) => { d.duties = d.duties.filter((x) => !ids.includes(x.id)); });
  toast(`${ids.length} dut${ids.length === 1 ? 'y' : 'ies'} removed.`, 'info');
}

function warnFlights(code, keys) {
  if (!isAllDay(code)) return;
  const n = store.flights().filter((f) => !f.cancelled && keys.includes(dayKey(f.schedOut))).length;
  if (n) toast(`Note: ${n} flight${n > 1 ? 's are' : ' is'} still scheduled on ${code} day${keys.length > 1 ? 's' : ''}.`, 'error', 6000);
}

// ---------------------------------------------------------------- editor

/**
 * Opens the duty editor.
 * @param {object} [duty] existing duty to edit
 * @param {{date?:string, dateTo?:string, code?:string}} [opts]
 */
export function openDutyEditor(duty, opts = {}) {
  const isNew = !duty;
  const s = store.settings();
  let code = duty?.code || opts.code || 'OFF';
  const date = duty ? (duty.dateFrom || toInputDate(duty.start)) : (opts.date || todayKey());
  const dateTo = duty ? (duty.dateTo || date) : (opts.dateTo || date);
  const [dst, det] = duty && !duty.dateFrom ? [toInputTime(duty.start), toInputTime(duty.end)] : defaultTimes(code === 'RSVR' ? 'RSVR' : 'STBY');

  const m = openModal({
    title: isNew ? 'Add roster duty' : `Edit ${duty.code}`,
    size: 'md',
    body: `
      <form id="duty-form" class="form-stack" autocomplete="off">
        <div class="duty-picker" role="radiogroup" aria-label="Duty code">
          ${DUTY_CODES.map((c) => `
            <label class="duty-option">
              <input type="radio" name="code" value="${c}" ${c === code ? 'checked' : ''}>
              <span class="duty-option-box">${dutyBadge(c)}<b>${esc(DUTY_TYPES[c].label)}</b><small class="muted">${esc(DUTY_TYPES[c].hint)}</small></span>
            </label>`).join('')}
        </div>

        <div class="form-grid" data-for="allday">
          <label class="field"><span>${isNew ? 'From' : 'Date'}</span><input type="date" name="from" value="${esc(date)}" required></label>
          ${isNew ? `<label class="field"><span>To (inclusive)</span><input type="date" name="to" value="${esc(dateTo)}" required></label>` : ''}
        </div>

        <div class="form-grid" data-for="timed">
          <label class="field"><span>Date</span><input type="date" name="tdate" value="${esc(date)}" required></label>
          ${isNew ? `<label class="field"><span>Repeat until <em>optional</em></span><input type="date" name="tto" value="${esc(dateTo !== date ? dateTo : '')}"></label>` : '<span></span>'}
          <div class="field-row span-2">
            <label class="field"><span>Start (${tzLabel()})</span><input type="time" name="start" value="${esc(dst)}" required></label>
            <label class="field"><span>End (${tzLabel()})</span><input type="time" name="end" value="${esc(det)}" required></label>
            <label class="field"><span>Base</span><input name="location" class="mono upper" maxlength="4" value="${esc(duty?.location ?? s.homeBase ?? '')}" placeholder="ICAO"></label>
          </div>
          <p class="hint span-2" id="duty-len"></p>
        </div>

        <label class="field"><span>Notes</span><input name="notes" value="${esc(duty?.notes || '')}" placeholder="e.g. home standby, call-out window…"></label>
        <p class="form-error" id="duty-error" hidden></p>
      </form>`,
    footer: `${isNew ? '' : '<button class="btn btn-ghost btn-sm danger-text footer-left-btn" data-act="delete">Delete</button>'}
      <button class="btn btn-ghost" data-act="cancel">Cancel</button>
      <button class="btn btn-primary" data-act="save">${isNew ? 'Add to roster' : 'Save'}</button>`,
  });
  const form = $('#duty-form', m.el);

  const sync = () => {
    code = form.code.value;
    const allDay = isAllDay(code);
    $('[data-for=allday]', m.el).hidden = !allDay;
    $('[data-for=timed]', m.el).hidden = allDay;
    $$('[data-for=allday] input', m.el).forEach((i) => { i.disabled = !allDay; });
    $$('[data-for=timed] input', m.el).forEach((i) => { i.disabled = allDay; });
    if (!allDay && form.start.value && form.end.value) {
      let len = diffMin(`2000-01-01T${form.start.value}:00Z`, `2000-01-01T${form.end.value}:00Z`);
      if (len <= 0) len += 1440;
      $('#duty-len', m.el).textContent = `Duty period ${fmtDur(len)}${form.end.value <= form.start.value ? ' (ends next day)' : ''}`;
    }
  };
  form.addEventListener('change', (e) => {
    if (e.target.name === 'code' && isNew && !isAllDay(e.target.value)) {
      const [a, b] = defaultTimes(e.target.value);
      form.start.value = a;
      form.end.value = b;
    }
    sync();
  });
  form.location?.addEventListener('input', () => { form.location.value = form.location.value.toUpperCase(); });
  sync();

  $('[data-act=cancel]', m.el).onclick = () => m.close();
  $('[data-act=save]', m.el).onclick = () => form.requestSubmit();
  $('[data-act=delete]', m.el)?.addEventListener('click', async () => {
    if (await confirmDialog(`Delete ${duty.code} on ${fmtKey(date)}?`, { okText: 'Delete', danger: true })) {
      store.deleteDuty(duty.id);
      m.close();
      toast(`${duty.code} removed.`, 'info');
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#duty-error', m.el);
    const fail = (msg) => { err.textContent = msg; err.hidden = false; };
    err.hidden = true;
    const notes = form.notes.value.trim();

    // days covered
    let keys;
    if (isAllDay(code)) {
      const from = form.from.value;
      const to = isNew ? form.to.value : from;
      if (!from || !to || to < from) return fail('Check the dates.');
      keys = [];
      for (let k = from; k <= to && keys.length < 366; k = addDaysKey(k, 1)) keys.push(k);
    } else {
      const from = form.tdate.value;
      const to = (isNew && form.tto.value) || from;
      if (!from || to < from) return fail('Check the dates.');
      if (!form.start.value || !form.end.value) return fail('Enter start and end times.');
      keys = [];
      for (let k = from; k <= to && keys.length < 366; k = addDaysKey(k, 1)) keys.push(k);
    }

    // duties replaced on those days (one roster code per day)
    const existing = keys.flatMap((k) => store.dutiesOnDay(k).filter((x) => (x.dateFrom ? true : dayKey(x.start) === k)))
      .filter((x) => x.id !== duty?.id);
    if (existing.length) {
      const what = [...new Set(existing.map((x) => x.code))].join(', ');
      if (!(await confirmDialog(`This replaces ${what} already in your roster on ${keys.length > 1 ? 'some of these days' : fmtKey(keys[0])}. Continue?`, { okText: 'Replace' }))) return;
    }

    let list;
    if (isAllDay(code)) {
      list = keys.map((k, i) => ({ id: i === 0 && duty ? duty.id : store.newId(), code, dateFrom: k, dateTo: k, notes }));
    } else {
      const loc = form.location.value.trim().toUpperCase();
      list = keys.map((k, i) => buildTimed(code, k, form.start.value, form.end.value, loc, { id: i === 0 && duty ? duty.id : undefined, notes }));
      store.update((d) => { d.settings.dutyTimes = { ...(d.settings.dutyTimes || {}), [code]: [form.start.value, form.end.value] }; }, { silent: true });
    }
    store.saveDuties(list, { replaceIds: [...existing.map((x) => x.id), ...(duty ? [duty.id] : [])] });
    warnFlights(code, keys);
    toast(isNew ? `${code} added${keys.length > 1 ? ` to ${keys.length} days` : ''}.` : `${code} saved.`, 'success');
    m.close();
  });
}
