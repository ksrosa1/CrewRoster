// Calendar view (main screen): month / week / list views plus the "next flight" sidebar.
// Shows flights and roster duties (OFF, HP, SICK, STBY, RSVR).
import * as store from './store.js';
import { esc, openModal, statusBadge, toast, $, $$ } from './ui.js';
import {
  todayKey, dayKey, addDaysKey, keyToUTC, utcToKey, dowOfKey, dayRange, fmtTime, fmtKey, fmtDur, fmtDate,
  MONTHS_LONG, DAYS, tzLabel, relativeFromNow,
} from './time.js';
import { openFlightEditor, openFlightDetails, flightTagsHtml } from './flightEditor.js';
import { dispatchUrl } from './simbrief.js';
import {
  DUTY_TYPES, DUTY_CODES, dutyChipHtml, dutyBadge, dutyText, openDutyEditor, quickAddDuty, clearDuties, dutyCounts,
} from './duties.js';

const ui = {
  mode: sessionStorage.getItem('cal-mode') || 'month',
  cursor: todayKey(),
};
let root = null;

function monthStartKey(key) { return key.slice(0, 8) + '01'; }

/** Shows a month ('YYYY-MM') in the month view (used by OCC planning and notifications). */
export function showMonth(month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) return;
  ui.cursor = month + '-01';
  ui.mode = 'month';
  sessionStorage.setItem('cal-mode', 'month');
}

function planningBanner() {
  const m = ui.cursor.slice(0, 7);
  if (store.monthStatus(m) !== 'planning') return '';
  const name = `${MONTHS_LONG[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
  if (store.isStaff() && store.rosterId() !== store.ownRosterId()) {
    return `<p class="draft-banner">${esc(name)} is being planned: flights and duties you add now are <b>drafts</b> (dashed) that the pilot cannot see until the month is published in the <b>OCC</b> tab.</p>`;
  }
  return `<p class="plan-banner">OCC is preparing your roster for ${esc(name)}. It appears here when it is published – you will get a notification.</p>`;
}
function weekStartKey(key) {
  const ws = store.settings().weekStart ?? 1;
  const diff = (dowOfKey(key) - ws + 7) % 7;
  return addDaysKey(key, -diff);
}
function addMonths(key, n) {
  const d = keyToUTC(monthStartKey(key));
  d.setUTCMonth(d.getUTCMonth() + n);
  return utcToKey(d);
}

/** Flights grouped by the day key of their departure (display time zone). */
function flightsByDay() {
  const map = new Map();
  for (const f of store.flights()) {
    const k = dayKey(f.schedOut);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(f);
  }
  for (const list of map.values()) list.sort((a, b) => a.schedOut.localeCompare(b.schedOut));
  return map;
}

/** Duties shown on a day: all-day ones covering it, timed ones starting on it. */
function dutiesForDay(k) {
  return store.dutiesOnDay(k)
    .filter((x) => x.dateFrom || dayKey(x.start) === k)
    .sort((a, b) => (a.start || '').localeCompare(b.start || ''));
}

// OCC review of the flight report: green check (accepted) or red cross (rejected) on the flight tile
const REP_MARKS = {
  accepted: ['ok', 'Flight report accepted by OCC', 'M4.6 8.4l2.2 2.2 4.6-4.9'],
  rejected: ['bad', 'Flight report rejected by OCC – explanation needed', 'M5.4 5.4l5.2 5.2M10.6 5.4l-5.2 5.2'],
};
function repStatus(f) {
  const st = store.reportFor(f.id)?.status;
  return REP_MARKS[st] ? st : '';
}
function repMark(f) {
  const st = repStatus(f);
  if (!st) return '';
  const [cls, label, d] = REP_MARKS[st];
  return `<span class="rep-mark ${cls}" title="${label}" role="img" aria-label="${label}"><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="8" cy="8" r="8" fill="currentColor"/><path d="${d}" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
}

function chip(f, { showTime = true } = {}) {
  const st = store.flightStatus(f);
  const rep = repStatus(f);
  return `<button class="flight-chip st-${st}${rep ? ' has-rep' : ''}${f.deadhead ? ' is-dhc' : ''}" data-flight="${esc(f.id)}" title="${esc(`${f.flightNumber} ${store.routeLabel(f)} · ${fmtTime(f.schedOut)}–${fmtTime(f.schedIn)} ${tzLabel()}${rep ? ` · report ${rep}` : ''}`)}">${repMark(f)}
      ${showTime ? `<span class="chip-time mono">${fmtTime(f.schedOut)}</span>` : ''}
      <span class="chip-route mono">${esc(f.origin?.icao || '')}–${esc(store.arrivalAirport(f)?.icao || '')}</span>
      <span class="chip-flt">${esc(f.flightNumber || '')}${flightTagsHtml(f)}</span>
    </button>`;
}

// ---------------------------------------------------------------- month

function monthHtml(byDay) {
  const ms = monthStartKey(ui.cursor);
  const gridStart = weekStartKey(ms);
  const month = keyToUTC(ms).getUTCMonth();
  const today = todayKey();
  const ws = store.settings().weekStart ?? 1;
  const head = Array.from({ length: 7 }, (_, i) => `<div class="cal-dow">${DAYS[(ws + i) % 7]}</div>`).join('');
  let cells = '';
  let k = gridStart;
  const lastDay = addDaysKey(addMonths(ms, 1), -1);
  const weeks = Math.ceil(((keyToUTC(lastDay) - keyToUTC(gridStart)) / 86400000 + 1) / 7);
  for (let i = 0; i < weeks * 7; i++) {
    const d = keyToUTC(k);
    const list = byDay.get(k) || [];
    const duties = dutiesForDay(k);
    const allDay = duties.find((x) => x.dateFrom);
    const shown = list.slice(0, Math.max(1, 4 - duties.length));
    const out = d.getUTCMonth() !== month;
    cells += `
      <div class="cal-cell ${out ? 'out' : ''} ${k === today ? 'today' : ''} ${allDay ? 'dayoff dayoff-' + esc(allDay.code) : ''}" data-day="${k}">
        <div class="cal-cell-head">
          <span class="cal-daynum">${d.getUTCDate()}</span>
          ${list.length ? `<span class="cal-count muted">${list.length} flt</span>` : ''}
          <button class="cal-add" data-add="${k}" title="Add flight on ${esc(fmtKey(k))}" aria-label="Add flight">+</button>
        </div>
        <div class="cal-chips">
          ${duties.map((x) => dutyChipHtml(x)).join('')}
          ${shown.map((f) => chip(f)).join('')}
          ${list.length > shown.length ? `<button class="more-link" data-more="${k}">+${list.length - shown.length} more</button>` : ''}
        </div>
      </div>`;
    k = addDaysKey(k, 1);
  }
  return `<div class="cal-month"><div class="cal-head">${head}</div><div class="cal-grid weeks-${weeks}">${cells}</div></div>
    <p class="muted small cal-tip">Tip: click a day to add OFF, HP, SICK, STBY or RSVR · drag across days to set a duty for several days at once.</p>`;
}

// ---------------------------------------------------------------- week

const HOUR_PX = 44;

function weekHtml() {
  const start = weekStartKey(ui.cursor);
  const today = todayKey();
  const days = Array.from({ length: 7 }, (_, i) => addDaysKey(start, i));
  const rangeStart = dayRange(days[0])[0].getTime();
  const rangeEnd = dayRange(days[6])[1].getTime();
  const flights = store.flights().filter((f) => new Date(f.schedIn) > rangeStart && new Date(f.schedOut) < rangeEnd);
  const timedDuties = store.duties().filter((x) => !x.dateFrom && new Date(x.end) > rangeStart && new Date(x.start) < rangeEnd);

  const blockIdx = store.flightBlockIndex();
  const blocks = store.flightBlocks().filter((b) => new Date(b.checkIn).getTime() < rangeEnd && new Date(b.checkOut).getTime() > rangeStart);
  const segment = (s0, e0, ds, de) => {
    const s = Math.max(ds, s0);
    const e = Math.min(de, e0);
    return { top: ((s - ds) / 3600000) * HOUR_PX, h: Math.max(22, ((e - s) / 3600000) * HOUR_PX - 2) };
  };

  // check-in before a block, turnaround between its flights, check-out after it
  const blockMarks = (k, ds, de) => {
    const mark = (cls, from, to, label, b, handle = false) => {
      const s0 = new Date(from).getTime();
      const e0 = new Date(to).getTime();
      const sV = Math.max(ds, s0);
      const eV = Math.min(de, e0);
      if (eV <= sV) return '';
      const top = ((sV - ds) / 3600000) * HOUR_PX;
      const h = ((eV - sV) / 3600000) * HOUR_PX;
      return `<div class="wk-mark ${cls}${handle ? ' blk-handle' : ''}" data-blk="${esc(b.id)}" style="top:${top}px;height:${h}px"${handle ? ` title="Drag to move the whole duty block (${b.flights.length} flight${b.flights.length > 1 ? 's' : ''})"` : ''}><span>${label}</span></div>`;
    };
    return blocks.map((b) => {
      let out = mark('wk-ci', b.checkIn, b.flights[0].schedOut, `Check-in ${fmtTime(b.checkIn)}`, b, canMoveBlock(b));
      b.turnarounds.forEach((t, i) => {
        out += mark(`wk-tat${t < 30 ? ' short' : ''}`, b.flights[i].schedIn, b.flights[i + 1].schedOut, `TAT ${fmtDur(t)}`, b);
      });
      out += mark('wk-co', b.flights.at(-1).schedIn, b.checkOut, `Check-out ${fmtTime(b.checkOut)}`, b);
      return out;
    }).join('');
  };

  const cols = days.map((k) => {
    const [ds, de] = dayRange(k).map((d) => d.getTime());
    const dutyBlocks = timedDuties
      .filter((x) => new Date(x.start).getTime() < de && new Date(x.end).getTime() > ds)
      .map((x) => {
        const { top, h } = segment(new Date(x.start).getTime(), new Date(x.end).getTime(), ds, de);
        return `<button class="week-duty duty-${esc(x.code)}" data-duty="${esc(x.id)}" style="top:${top}px;height:${h}px">
            <b>${esc(x.code)}</b><span class="mono">${fmtTime(x.start)}–${fmtTime(x.end)}</span>${x.location ? `<span class="mono">${esc(x.location)}</span>` : ''}
          </button>`;
      }).join('');
    const flightBlocksHtml = flights
      .filter((f) => new Date(f.schedOut).getTime() < de && new Date(f.schedIn).getTime() > ds)
      .map((f) => {
        const { top, h } = segment(new Date(f.schedOut).getTime(), new Date(f.schedIn).getTime(), ds, de);
        const st = store.flightStatus(f);
        const cont = new Date(f.schedOut).getTime() < ds;
        const mv = canMoveFlight(f);
        const blk = blockIdx.get(f.id)?.block;
        const blkMv = blk && blk.flights.length > 1 && canMoveBlock(blk);
        return `<button class="week-block st-${st}${mv ? ' movable' : ''}${repStatus(f) ? ' has-rep' : ''}${f.deadhead ? ' is-dhc' : ''}" data-flight="${esc(f.id)}"${blk ? ` data-blk="${esc(blk.id)}"` : ''} style="top:${top}px;height:${h}px"${mv ? ` title="Drag to move${blkMv ? ' · Shift+drag to move the whole duty block' : ''}"` : ''}>
            <b class="mono">${esc(f.origin?.icao)}–${esc(store.arrivalAirport(f)?.icao)}</b>
            ${repMark(f)}<span>${esc(f.flightNumber)}${cont ? ' (cont.)' : ''} ${flightTagsHtml(f)}</span>
            <span class="mono muted wk-time">${fmtTime(f.schedOut)}–${fmtTime(f.schedIn)}</span>
          </button>`;
      }).join('');
    const allDay = store.dutiesOnDay(k).find((x) => x.dateFrom);
    return `<div class="week-col ${k === today ? 'today' : ''} ${allDay ? 'dayoff dayoff-' + esc(allDay.code) : ''}" data-day="${k}">${blockMarks(k, ds, de)}${dutyBlocks}${flightBlocksHtml}</div>`;
  }).join('');

  let nowLine = '';
  const now = Date.now();
  days.forEach((k, i) => {
    const [ds, de] = dayRange(k).map((d) => d.getTime());
    if (now >= ds && now < de) nowLine = `<div class="now-line" style="top:${((now - ds) / 3600000) * HOUR_PX}px;left:calc(56px + ${i} * (100% - 56px) / 7);width:calc((100% - 56px) / 7)"></div>`;
  });

  return `
    <div class="cal-week">
      <div class="week-head">
        <div class="week-gutter mono muted">${tzLabel()}</div>
        ${days.map((k) => `<div class="week-day ${k === today ? 'today' : ''}" data-day="${k}"><span>${DAYS[dowOfKey(k)]}</span> <b>${keyToUTC(k).getUTCDate()}</b>
          <button class="cal-add" data-dayadd="${k}" title="Add flight or duty" aria-label="Add flight or duty">+</button></div>`).join('')}
      </div>
      <div class="week-allday">
        <div class="week-gutter muted">day</div>
        ${days.map((k) => `<div class="week-allday-cell" data-day="${k}">${store.dutiesOnDay(k).filter((x) => x.dateFrom).map((x) => dutyChipHtml(x)).join('')}</div>`).join('')}
      </div>
      <div class="week-scroll">
        <div class="week-body" style="height:${24 * HOUR_PX}px">
          <div class="week-hours">${Array.from({ length: 24 }, (_, h) => `<div style="height:${HOUR_PX}px"><span class="mono">${String(h).padStart(2, '0')}:00</span></div>`).join('')}</div>
          <div class="week-cols">${cols}</div>
          ${nowLine}
        </div>
      </div>
    </div>`;
}

// ---------------------------------------------------------------- list

function listHtml(byDay) {
  const bi = store.flightBlockIndex();
  const before = (f) => {
    const x = bi.get(f.id);
    if (!x) return '';
    if (x.index === 0) {
      return `<div class="list-mark ci"><span class="mono">${fmtTime(x.block.checkIn)}</span><span>Check-in</span>
        <span class="muted small">${esc(f.origin?.icao || '')} · 1:00 before STD${x.block.flights.length > 1 ? ` · block of ${x.block.flights.length} flights` : ''}</span></div>`;
    }
    const t = x.block.turnarounds[x.index - 1];
    return `<div class="list-mark tat${t < 30 ? ' short' : ''}"><span class="mono">${fmtDur(t)}</span><span>Turnaround</span>
      <span class="muted small">${esc(f.origin?.icao || '')}</span></div>`;
  };
  const after = (f) => {
    const x = bi.get(f.id);
    if (!x || x.index !== x.block.flights.length - 1) return '';
    return `<div class="list-mark co"><span class="mono">${fmtTime(x.block.checkOut)}</span><span>Check-out</span>
      <span class="muted small">${esc(f.destination?.icao || '')} · 0:15 after STA · duty ${fmtDur(x.block.dutyMinutes)}</span></div>`;
  };
  const ms = monthStartKey(ui.cursor);
  const me = addMonths(ms, 1);
  const keySet = new Set([...byDay.keys()].filter((k) => k >= ms && k < me));
  for (let k = ms; k < me; k = addDaysKey(k, 1)) if (dutiesForDay(k).length) keySet.add(k);
  const keys = [...keySet].sort();
  if (!keys.length) {
    return `<div class="empty-state"><p>Nothing rostered in ${MONTHS_LONG[keyToUTC(ms).getUTCMonth()]}.</p>
      <button class="btn btn-primary" data-add="${ms}">+ Add a flight</button></div>`;
  }
  return `<div class="cal-list">${keys.map((k) => `
    <div class="list-day ${k === todayKey() ? 'today' : ''}">
      <div class="list-date"><b>${keyToUTC(k).getUTCDate()}</b><span>${DAYS[dowOfKey(k)]}</span></div>
      <div class="list-flights">
        ${dutiesForDay(k).map((x) => `<button class="list-row duty-row duty-${esc(x.code)}" data-duty="${esc(x.id)}">
          ${dutyBadge(x.code)}
          <span>${esc(DUTY_TYPES[x.code]?.label || '')}</span>
          <span class="mono">${x.dateFrom ? 'All day' : `${fmtTime(x.start)}–${fmtTime(x.end)}`}</span>
          <span class="mono muted">${esc(x.location || '')}</span>
          <span class="muted small">${esc(x.notes || '')}</span>
        </button>`).join('')}
        ${(byDay.get(k) || []).map((f) => {
          const st = store.flightStatus(f);
          return `${before(f)}<button class="list-row st-${st}${f.deadhead ? ' is-dhc' : ''}" data-flight="${esc(f.id)}">
          <span class="mono b">${esc(f.flightNumber)} ${repMark(f)}${flightTagsHtml(f)}</span>
          <span class="mono">${esc(f.origin?.icao)} → ${esc(store.arrivalAirport(f)?.icao)}${f.diversion?.airport?.icao ? ` <s class="muted">${esc(f.destination?.icao)}</s>` : ''}</span>
          <span class="mono">${fmtTime(f.schedOut)}–${fmtTime(f.schedIn)}</span>
          <span class="mono muted">${esc(f.aircraftType || '')}</span>
          <span class="mono">${f.actualOff ? `${fmtTime(f.actualOff)}–${f.actualOn ? fmtTime(f.actualOn) : '…'}` : '<span class="muted">–</span>'}</span>
          <span class="mono">${fmtDur(store.blockMinutes(f))}</span>
          ${statusBadge(st)}
        </button>${after(f)}`;
        }).join('')}
      </div>
    </div>`).join('')}</div>`;
}

// ---------------------------------------------------------------- sidebar

function sidebarHtml() {
  const now = Date.now();
  const all = store.flights();
  const next = all.find((f) => !f.cancelled && ['scheduled', 'enroute'].includes(store.flightStatus(f)) && new Date(f.schedIn) > now)
    || all.find((f) => store.flightStatus(f) === 'enroute');
  const overdue = all.filter((f) => store.flightStatus(f) === 'overdue').slice(-6).reverse();
  const todayDuties = dutiesForDay(todayKey());

  // period shown in the main area
  let from, to, label;
  if (ui.mode === 'week') {
    from = weekStartKey(ui.cursor); to = addDaysKey(from, 7);
    label = `Week of ${fmtKey(from, { weekday: false, year: false })}`;
  } else {
    from = monthStartKey(ui.cursor); to = addMonths(from, 1);
    label = MONTHS_LONG[keyToUTC(from).getUTCMonth()];
  }
  const inPeriod = all.filter((f) => { const k = dayKey(f.schedOut); return !f.deadhead && k >= from && k < to; }); // DHC sectors are not flights flown
  const done = inPeriod.filter((f) => store.flightStatus(f) === 'completed');
  const planned = inPeriod.filter((f) => !f.cancelled);
  const plannedMin = planned.reduce((s, f) => s + (store.schedBlockMinutes(f) || 0), 0);
  const flownMin = done.reduce((s, f) => s + (store.blockMinutes(f) || 0), 0);
  const pct = planned.length ? Math.round((done.length / planned.length) * 100) : 0;
  const dc = dutyCounts(from, to);

  return `
    ${todayDuties.length ? `
    <div class="side-card today-card">
      <h3>Today</h3>
      <div class="today-duties">${todayDuties.map((x) => `<button class="today-duty" data-duty="${esc(x.id)}">${dutyBadge(x.code)}
        <span>${esc(dutyText(x).replace(x.code, DUTY_TYPES[x.code]?.label || x.code))}</span></button>`).join('')}</div>
    </div>` : ''}

    <div class="side-card next-card">
      <h3>${next && store.flightStatus(next) === 'enroute' ? 'Current flight' : 'Next flight'}</h3>
      ${next ? `
        <button class="next-flight" data-flight="${esc(next.id)}">
          <div class="next-route mono"><span>${esc(next.origin?.icao)}</span><span class="muted">✈</span><span>${esc(next.destination?.icao)}</span></div>
          <div class="muted small">${esc(next.origin?.city || next.origin?.name || '')} → ${esc(next.destination?.city || next.destination?.name || '')}</div>
          <div class="next-meta">
            <span class="mono">${esc(next.flightNumber)}</span>
            <span class="mono">${esc(next.aircraftType || '')}</span>
          </div>
          <div class="next-time"><b class="mono">${fmtTime(next.schedOut)}–${fmtTime(next.schedIn)}</b> <span class="muted">${tzLabel()} · ${esc(fmtDate(next.schedOut, { year: false }))}</span></div>
          ${(() => { const x = store.flightBlockIndex().get(next.id); return x ? `<div class="next-ci small">${x.index === 0 ? `Check-in <b class="mono">${fmtTime(x.block.checkIn)}</b>` : `Turnaround <b class="mono">${fmtDur(x.block.turnarounds[x.index - 1])}</b>`} · check-out <b class="mono">${fmtTime(x.block.checkOut)}</b></div>` : ''; })()}
          <div class="countdown">${esc(relativeFromNow(next.schedOut))}</div>
        </button>
        <div class="btn-row">
          <a class="btn btn-ghost btn-sm" href="${esc(dispatchUrl(next))}" target="_blank" rel="noopener">Plan in SimBrief ↗</a>
          <button class="btn btn-primary btn-sm" data-flight="${esc(next.id)}">Log times</button>
        </div>` : `<p class="muted">No upcoming flights. Add one to start your roster.</p>
        <button class="btn btn-primary btn-sm" data-add="${todayKey()}">+ New flight</button>`}
    </div>

    <div class="side-card">
      <h3>${esc(label)}</h3>
      <div class="mini-stats">
        <div><b>${planned.length}</b><span>flights planned</span></div>
        <div><b>${done.length}</b><span>completed</span></div>
        <div><b class="mono">${fmtDur(plannedMin)}</b><span>planned block</span></div>
        <div><b class="mono">${fmtDur(flownMin)}</b><span>flown block</span></div>
      </div>
      <div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Roster completion"><span style="width:${pct}%"></span></div>
      <div class="muted small">${pct}% of planned flights completed</div>
      <div class="duty-counts">
        ${DUTY_CODES.map((c) => `<div title="${esc(DUTY_TYPES[c].label)}">${dutyBadge(c)}<b>${dc[c].n}</b><span>${DUTY_TYPES[c].allDay ? (dc[c].n === 1 ? 'day' : 'days') : fmtDur(dc[c].min) + ' h'}</span></div>`).join('')}
      </div>
    </div>

    ${overdue.length ? `
    <div class="side-card">
      <h3>Awaiting actual times</h3>
      <div class="overdue-list">
        ${overdue.map((f) => `<button class="overdue-row" data-flight="${esc(f.id)}">
          <span class="mono">${esc(f.flightNumber)}</span><span class="mono">${esc(store.routeLabel(f))}</span>
          <span class="muted small">${esc(fmtDate(f.schedOut, { year: false }))}</span></button>`).join('')}
      </div>
    </div>` : ''}

    <div class="side-card legend-card">
      <h3>Legend</h3>
      <div class="legend">
        ${['scheduled', 'enroute', 'completed', 'overdue', 'cancelled'].map((s) => statusBadge(s)).join('')}
      </div>
      <div class="legend duty-legend">
        ${DUTY_CODES.map((c) => `<span class="legend-duty">${dutyBadge(c)} ${esc(DUTY_TYPES[c].label)}</span>`).join('')}
      </div>
    </div>`;
}

// ---------------------------------------------------------------- render

function titleText() {
  if (ui.mode === 'week') {
    const s = weekStartKey(ui.cursor);
    const e = addDaysKey(s, 6);
    return `${fmtKey(s, { weekday: false, year: false })} – ${fmtKey(e, { weekday: false })}`;
  }
  const d = keyToUTC(ui.cursor);
  return `${MONTHS_LONG[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function render(el) {
  root = el;
  const byDay = flightsByDay();
  const scrollTop = $('.week-scroll', el)?.scrollTop;
  el.innerHTML = `
    <div class="cal-layout">
      <div class="cal-main">
        <div class="toolbar">
          <div class="btn-group">
            <button class="btn btn-icon" data-nav="-1" aria-label="Previous">‹</button>
            <button class="btn btn-ghost btn-sm" data-nav="0">Today</button>
            <button class="btn btn-icon" data-nav="1" aria-label="Next">›</button>
          </div>
          <h2 class="cal-title">${esc(titleText())}</h2>
          <button class="btn btn-ghost btn-sm" data-newduty>+ Duty</button>
          <div class="segmented" role="tablist">
            ${['month', 'week', 'list'].map((m) => `<button class="${ui.mode === m ? 'active' : ''}" data-mode="${m}">${m[0].toUpperCase() + m.slice(1)}</button>`).join('')}
          </div>
        </div>
        ${planningBanner()}
        ${ui.mode === 'month' ? monthHtml(byDay) : ui.mode === 'week' ? weekHtml() : listHtml(byDay)}
      </div>
      <aside class="cal-side">${sidebarHtml()}</aside>
    </div>`;

  const ws = $('.week-scroll', el);
  if (ws) ws.scrollTop = scrollTop ?? 6 * HOUR_PX;
  // OCC drafts (not yet published to the pilot) are drawn dashed
  $$('[data-flight]', el).forEach((b) => { if (store.getFlight(b.dataset.flight)?._draft) b.classList.add('is-draft'); });
  $$('[data-duty]', el).forEach((b) => { if (store.getDuty(b.dataset.duty)?._draft) b.classList.add('is-draft'); });
  if (!el.dataset.bound) bindOnce(el);
}

// ---------------------------------------------------------------- interaction

const drag = { start: null, end: null, moved: false };

// ---------------------------------------------------------------- week view: drag a flight to move it
// Up/down changes the time (5-minute steps), left/right the day; the block time stays the same.

const SNAP_MIN = 5;
let move = null;
let suppressClick = false;

/** Flights not flown yet can be moved (once times are logged, the schedule is history). */
function canMoveFlight(f) {
  if (!f) return false;
  const st = store.flightStatus(f);
  return st !== 'completed' && st !== 'enroute';
}

/** A duty block can move as a whole while none of its flights has been flown. */
function canMoveBlock(b) {
  return !!b && b.flights.every(canMoveFlight);
}

function moveDelta(m) {
  const dayShift = dayRange(m.cols[m.idx].dataset.day)[0].getTime() - dayRange(m.srcDay)[0].getTime();
  return dayShift + m.minutes * 60000;
}
const shiftIso = (iso, ms) => new Date(new Date(iso).getTime() + ms).toISOString();

function startMove(e) {
  if (ui.mode !== 'week' || e.button !== 0 || e.pointerType === 'touch') return;
  const handle = e.target.closest('.wk-mark.blk-handle');
  const b = handle || e.target.closest('.week-block.movable');
  if (!b) return;
  const f = handle ? null : store.getFlight(b.dataset.flight);
  if (!handle && !canMoveFlight(f)) return;
  // the whole duty block: its check-in frame, or any of its flights with Shift held
  let block = null;
  if (handle || e.shiftKey) {
    const id = b.dataset.blk;
    block = id ? store.flightBlocks().find((x) => x.id === id) : null;
    if (block && (!canMoveBlock(block) || (!handle && block.flights.length < 2))) block = null;
    if (handle && !block) return;
  }
  e.preventDefault(); // no text selection while dragging
  const scroller = $('.week-scroll', root);
  const cols = $$('.week-col', root);
  const col = b.closest('.week-col');
  move = {
    f, b, block, group: block ? $$(`[data-blk="${CSS.escape(block.id)}"]`, root) : [b],
    cols, scroller, srcDay: col.dataset.day, idx: cols.indexOf(col), srcIdx: cols.indexOf(col),
    x0: e.clientX, y0: e.clientY, scroll0: scroller.scrollTop, top0: parseFloat(b.style.top) || 0, minutes: 0, started: false,
  };
}

function dragMove(e) {
  const m = move;
  if (!m) return;
  if (!m.started) {
    if (Math.hypot(e.clientX - m.x0, e.clientY - m.y0) < 5) return;
    m.started = true;
    m.group.forEach((x) => x.classList.add('dragging'));
    document.body.classList.add('cal-dragging');
  }
  e.preventDefault();
  // keep the pointer's column, and scroll when near the top or bottom edge
  const idx = m.cols.findIndex((c) => { const r = c.getBoundingClientRect(); return e.clientX >= r.left && e.clientX < r.right; });
  if (idx >= 0) m.idx = idx;
  const sr = m.scroller.getBoundingClientRect();
  if (e.clientY < sr.top + 28) m.scroller.scrollTop -= 14;
  else if (e.clientY > sr.bottom - 28) m.scroller.scrollTop += 14;
  const dy = e.clientY - m.y0 + (m.scroller.scrollTop - m.scroll0);
  m.minutes = Math.round((dy / HOUR_PX) * 60 / SNAP_MIN) * SNAP_MIN;
  if (m.block) { dragBlockPreview(m); return; }
  if (m.b.parentElement !== m.cols[m.idx]) m.cols[m.idx].appendChild(m.b);
  m.b.style.top = `${m.top0 + (m.minutes / 60) * HOUR_PX}px`;
  const d = moveDelta(m);
  const out = shiftIso(m.f.schedOut, d);
  const t = $('.wk-time', m.b);
  if (t) t.textContent = `${fmtTime(out)}–${fmtTime(shiftIso(m.f.schedIn, d))}${m.idx !== m.srcIdx ? ' · ' + fmtDate(out, { year: false }) : ''}`;
}

/** Shift every piece of the block (flights, check-in, turnarounds, check-out) by the same offset. */
function dragBlockPreview(m) {
  const dx = m.cols[m.idx].getBoundingClientRect().left - m.cols[m.srcIdx].getBoundingClientRect().left;
  const dy = (m.minutes / 60) * HOUR_PX;
  m.group.forEach((x) => { x.style.transform = `translate(${dx}px, ${dy}px)`; });
  const d = moveDelta(m);
  const day = m.idx !== m.srcIdx;
  const relabel = (cls, text, iso) => m.group.filter((x) => x.classList.contains(cls)).forEach((x) => {
    const sp = $('span', x);
    if (sp) sp.textContent = `${text} ${fmtTime(iso)}${day ? ' · ' + fmtDate(iso, { year: false }) : ''}`;
  });
  relabel('wk-ci', 'Check-in', shiftIso(m.block.checkIn, d));
  relabel('wk-co', 'Check-out', shiftIso(m.block.checkOut, d));
  m.group.filter((x) => x.dataset.flight).forEach((x) => {
    const fl = store.getFlight(x.dataset.flight);
    const t = $('.wk-time', x);
    if (fl && t) t.textContent = `${fmtTime(shiftIso(fl.schedOut, d))}–${fmtTime(shiftIso(fl.schedIn, d))}`;
  });
}

function endMove() {
  const m = move;
  move = null;
  if (!m?.started) return;
  document.body.classList.remove('cal-dragging');
  suppressClick = true; // the click that follows the drop must not open the flight
  setTimeout(() => { suppressClick = false; }, 0);
  const d = moveDelta(m);
  if (!d) { render(root); return; }
  if (m.block) {
    const before = m.block.flights.map((x) => structuredClone(store.getFlight(x.id) || x));
    const after = before.map((x) => ({ ...structuredClone(x), schedOut: shiftIso(x.schedOut, d), schedIn: shiftIso(x.schedIn, d) }));
    store.updateFlights(after);
    render(root);
    const n = after.length;
    toast(`Duty block (${n} flight${n > 1 ? 's' : ''}) moved · check-in ${fmtDate(shiftIso(m.block.checkIn, d), { year: false })} ${fmtTime(shiftIso(m.block.checkIn, d))} ${tzLabel()}`,
      'success', 7000, { label: 'Undo', onClick: () => store.updateFlights(before) });
    return;
  }
  const before = structuredClone(m.f);
  const after = { ...structuredClone(m.f), schedOut: shiftIso(m.f.schedOut, d), schedIn: shiftIso(m.f.schedIn, d) };
  store.saveFlight(after);
  render(root);
  toast(`${after.flightNumber || 'Flight'} moved to ${fmtDate(after.schedOut, { year: false })} ${fmtTime(after.schedOut)}–${fmtTime(after.schedIn)} ${tzLabel()}`,
    'success', 7000, { label: 'Undo', onClick: () => store.saveFlight(before) });
}

function cancelMove() {
  if (!move) return;
  const started = move.started;
  move = null;
  document.body.classList.remove('cal-dragging');
  if (started) render(root);
}

function rangeKeys(a, b) {
  if (a > b) [a, b] = [b, a];
  const keys = [];
  for (let k = a; k <= b && keys.length < 366; k = addDaysKey(k, 1)) keys.push(k);
  return keys;
}

function paintSelection() {
  const keys = drag.start && drag.end ? new Set(rangeKeys(drag.start, drag.end)) : new Set();
  $$('.cal-cell', root).forEach((c) => c.classList.toggle('selected', keys.has(c.dataset.day)));
}

function bindOnce(el) {
  el.dataset.bound = '1';
  el.addEventListener('click', (e) => {
    const t = e.target;
    if (drag.moved || suppressClick) return; // end of a drag selection or of moving a flight
    const nav = t.closest('[data-nav]');
    if (nav) {
      const n = +nav.dataset.nav;
      if (n === 0) ui.cursor = todayKey();
      else if (ui.mode === 'week') ui.cursor = addDaysKey(ui.cursor, 7 * n);
      else ui.cursor = addMonths(ui.cursor, n);
      render(root);
      return;
    }
    const mode = t.closest('[data-mode]');
    if (mode) {
      ui.mode = mode.dataset.mode;
      sessionStorage.setItem('cal-mode', ui.mode);
      render(root);
      return;
    }
    if (t.closest('[data-newduty]')) { openDutyEditor(null, { date: ui.mode === 'month' && monthStartKey(todayKey()) !== monthStartKey(ui.cursor) ? monthStartKey(ui.cursor) : todayKey() }); return; }
    const duty = t.closest('[data-duty]');
    if (duty) { const x = store.getDuty(duty.dataset.duty); if (x) openDutyEditor(x); return; }
    const fl = t.closest('[data-flight]');
    if (fl) { openFlightDetails(fl.dataset.flight); return; }
    const add = t.closest('[data-add]');
    if (add) { openFlightEditor(null, { date: add.dataset.add }); return; }
    const dayAdd = t.closest('[data-dayadd]');
    if (dayAdd) { openDayPanel([dayAdd.dataset.dayadd]); return; }
    const more = t.closest('[data-more]');
    if (more) { openDayPanel([more.dataset.more]); return; }
    const cell = t.closest('.cal-cell, .week-allday-cell');
    if (cell && !t.closest('button')) { openDayPanel([cell.dataset.day]); return; }
  });
  el.addEventListener('dblclick', (e) => {
    const col = e.target.closest('.week-col');
    if (col && !e.target.closest('button')) openFlightEditor(null, { date: col.dataset.day });
  });

  // week view: move flights by dragging
  el.addEventListener('pointerdown', startMove);
  window.addEventListener('pointermove', dragMove);
  window.addEventListener('pointerup', endMove);
  window.addEventListener('pointercancel', cancelMove);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && move?.started) { e.stopPropagation(); cancelMove(); } }, true);

  // drag across month cells to select several days
  el.addEventListener('mousedown', (e) => {
    const cell = e.target.closest('.cal-cell');
    if (!cell || e.button !== 0 || e.target.closest('button')) return;
    drag.start = drag.end = cell.dataset.day;
    drag.moved = false;
  });
  el.addEventListener('mouseover', (e) => {
    if (!drag.start) return;
    const cell = e.target.closest('.cal-cell');
    if (!cell || cell.dataset.day === drag.end) return;
    drag.end = cell.dataset.day;
    drag.moved = drag.end !== drag.start;
    paintSelection();
  });
  window.addEventListener('mouseup', () => {
    if (!drag.start) return;
    const keys = drag.moved ? rangeKeys(drag.start, drag.end) : null;
    drag.start = drag.end = null;
    // the click that follows this mouseup must not open the single-day panel
    setTimeout(() => { drag.moved = false; }, 0);
    if (keys && root) {
      openDayPanel(keys, { onClose: () => paintSelection() });
    }
  });
}

/** Day panel: shows what is rostered and offers one-click duty codes. Works for one day or a range. */
function openDayPanel(keys, { onClose } = {}) {
  const single = keys.length === 1;
  const k = keys[0];
  const flights = single ? (flightsByDay().get(k) || []) : [];
  const duties = single ? dutiesForDay(k) : [];
  const title = single ? fmtKey(k) : `${fmtKey(keys[0], { year: false })} – ${fmtKey(keys[keys.length - 1])} (${keys.length} days)`;
  const anyDuty = keys.some((d) => dutiesForDay(d).length);

  const m = openModal({
    title,
    size: 'sm',
    onClose,
    body: `
      ${single ? `
        ${duties.length ? `<div class="day-list">${duties.map((x) => `
          <button class="list-row compact duty-row duty-${esc(x.code)}" data-duty="${esc(x.id)}">
            ${dutyBadge(x.code)}<span>${esc(DUTY_TYPES[x.code]?.label || '')}</span>
            <span class="mono">${x.dateFrom ? 'All day' : `${fmtTime(x.start)}–${fmtTime(x.end)}`}</span>
          </button>`).join('')}</div>` : ''}
        ${flights.length ? `<div class="day-list">${flights.map((f) => `
          <button class="list-row compact st-${store.flightStatus(f)}" data-flight="${esc(f.id)}">
            <span class="mono b">${esc(f.flightNumber)} ${repMark(f)}${flightTagsHtml(f)}</span>
            <span class="mono">${esc(store.routeLabel(f))}</span>
            <span class="mono">${fmtTime(f.schedOut)}–${fmtTime(f.schedIn)}</span>
          </button>`).join('')}</div>` : ''}
        ${!duties.length && !flights.length ? '<p class="muted">Nothing rostered on this day.</p>' : ''}` : ''}
      <h3 class="small-head">${single ? 'Set roster duty' : 'Set duty for all selected days'}</h3>
      <div class="quick-duties">
        ${DUTY_CODES.map((c) => `<button class="quick-duty duty-${c}" data-quick="${c}" title="${esc(DUTY_TYPES[c].hint)}">
          <b>${c}</b><small>${esc(DUTY_TYPES[c].label)}</small></button>`).join('')}
      </div>
      <div class="btn-row end">
        ${anyDuty ? '<button class="btn btn-ghost btn-sm danger-text" data-clear>Clear duties</button>' : ''}
        <button class="btn btn-ghost btn-sm" data-custom>Custom times…</button>
        ${single ? `<button class="btn btn-primary btn-sm" data-add="${k}">+ Add flight</button>` : ''}
      </div>`,
  });
  m.body.addEventListener('click', async (e) => {
    const t = e.target;
    const fl = t.closest('[data-flight]');
    if (fl) { m.close(); openFlightDetails(fl.dataset.flight); return; }
    const du = t.closest('[data-duty]');
    if (du) { m.close(); openDutyEditor(store.getDuty(du.dataset.duty)); return; }
    const q = t.closest('[data-quick]');
    if (q) { if (await quickAddDuty(q.dataset.quick, keys)) m.close(); return; }
    if (t.closest('[data-clear]')) { clearDuties(keys); m.close(); return; }
    if (t.closest('[data-custom]')) { m.close(); openDutyEditor(null, { date: keys[0], dateTo: keys[keys.length - 1], code: 'STBY' }); return; }
    if (t.closest('[data-add]')) { m.close(); openFlightEditor(null, { date: k }); }
  });
}

export function destroy() {
  root = null;
}
