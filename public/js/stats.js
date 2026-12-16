// Summary view: completion statistics, charts and the logbook of completed flights.
import * as store from './store.js';
import { esc, statusBadge, $ } from './ui.js';
import { dayKey, todayKey, keyToUTC, utcToKey, fmtDur, fmtTime, fmtDate, fmtHours, diffMin, MONTHS, tzLabel, addDaysKey, fmtKey } from './time.js';
import { openFlightDetails } from './flightEditor.js';
import { DUTY_TYPES, DUTY_CODES, dutyBadge, dutyCounts } from './duties.js';
import { flightDelays, delayLabel, delayDescription, delayCodeRequired, departureDelay } from './delays.js';

const PERIODS = {
  month: 'This month',
  lastmonth: 'Last month',
  year: 'This year',
  last12: 'Last 12 months',
  all: 'All time',
};
const ui = { period: 'month' };

function monthStart(key) { return key.slice(0, 8) + '01'; }
function addMonths(key, n) {
  const d = keyToUTC(monthStart(key));
  d.setUTCMonth(d.getUTCMonth() + n);
  return utcToKey(d);
}

function periodRange() {
  const t = todayKey();
  switch (ui.period) {
    case 'month': return [monthStart(t), addMonths(t, 1)];
    case 'lastmonth': return [addMonths(t, -1), monthStart(t)];
    case 'year': return [t.slice(0, 4) + '-01-01', `${+t.slice(0, 4) + 1}-01-01`];
    case 'last12': return [addMonths(t, -11), addMonths(t, 1)];
    default: return ['0000-01-01', '9999-12-31'];
  }
}

function inPeriod(f) {
  const [a, b] = periodRange();
  const k = dayKey(f.schedOut);
  return k >= a && k < b;
}

function computeStats(list) {
  const now = Date.now();
  const done = list.filter((f) => store.flightStatus(f) === 'completed');
  const cancelled = list.filter((f) => f.cancelled);
  const overdue = list.filter((f) => store.flightStatus(f) === 'overdue');
  const upcoming = list.filter((f) => ['scheduled', 'enroute'].includes(store.flightStatus(f)));
  const block = done.reduce((s, f) => s + (store.blockMinutes(f) || 0), 0);
  const air = done.reduce((s, f) => s + (store.flightMinutes(f) || 0), 0);
  const dist = done.reduce((s, f) => s + (store.distanceNm(f) || 0), 0);
  const rates = done.map((f) => f.landingRate).filter((v) => Number.isFinite(v)).map((v) => -Math.abs(v));
  const deps = done.filter((f) => f.actualOut && f.schedOut).map((f) => diffMin(f.schedOut, f.actualOut));
  const onTime = deps.filter((d) => d <= 15).length;
  const pastPlanned = done.length + overdue.length + cancelled.filter((f) => new Date(f.schedOut) < now).length;
  return {
    done, cancelled, overdue, upcoming, block, air, dist,
    planned: list.filter((f) => !f.cancelled).length,
    avgRate: rates.length ? Math.round(rates.reduce((a, b) => a + b, 0) / rates.length) : null,
    bestRate: rates.length ? Math.max(...rates) : null,
    otp: deps.length ? Math.round((onTime / deps.length) * 100) : null,
    otpN: deps.length,
    completion: pastPlanned ? Math.round((done.length / pastPlanned) * 100) : null,
    avgBlock: done.length ? block / done.length : null,
  };
}

// ---------------------------------------------------------------- charts (SVG)

/** Vertical bar path with 4px rounded data-end, anchored to the baseline. */
function barPath(x, y, w, h, r = 4) {
  if (h <= 0) return '';
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
function hbarPath(x, y, w, h, r = 4) {
  if (w <= 0) return '';
  r = Math.min(r, h / 2, w);
  return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function monthlyChart() {
  const t = todayKey();
  const months = Array.from({ length: 12 }, (_, i) => addMonths(t, i - 11));
  const vals = months.map((ms) => {
    const me = addMonths(ms, 1);
    const fl = store.flights().filter((f) => !f.deadhead && store.flightStatus(f) === 'completed' && dayKey(f.schedOut) >= ms && dayKey(f.schedOut) < me);
    return { ms, min: fl.reduce((s, f) => s + (store.blockMinutes(f) || 0), 0), n: fl.length };
  });
  const W = 640, H = 220, padL = 36, padB = 26, padT = 10;
  const max = niceMax(Math.max(...vals.map((v) => v.min / 60), 1));
  const cw = (W - padL) / vals.length;
  const bw = Math.min(34, cw - 8);
  const y = (h) => padT + (H - padT - padB) * (1 - h / max);
  const ticks = [0, max / 2, max];
  const grid = ticks.map((tv) => `<line x1="${padL}" x2="${W}" y1="${y(tv)}" y2="${y(tv)}" class="${tv === 0 ? 'axis' : 'grid'}"/>
      <text x="${padL - 6}" y="${y(tv) + 4}" class="tick" text-anchor="end">${+tv.toFixed(1)}</text>`).join('');
  const bars = vals.map((v, i) => {
    const h = v.min / 60;
    const x = padL + i * cw + (cw - bw) / 2;
    const top = y(h);
    const d = keyToUTC(v.ms);
    const label = `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    return `<g class="bar-g" data-tip="${esc(`<b>${label}</b><br>${fmtDur(v.min)} block · ${v.n} flight${v.n === 1 ? '' : 's'}`)}">
        <rect x="${padL + i * cw}" y="${padT}" width="${cw}" height="${H - padT - padB}" class="hit"/>
        <path d="${barPath(x, top, bw, y(0) - top)}" class="bar"/>
        <text x="${x + bw / 2}" y="${H - 8}" class="tick" text-anchor="middle">${MONTHS[d.getUTCMonth()]}</text>
      </g>`;
  }).join('');
  const total = vals.reduce((s, v) => s + v.min, 0);
  return `
    <div class="chart-card">
      <div class="chart-head"><h3>Block hours per month</h3><span class="muted small">Last 12 months · ${fmtDur(total)} total</span></div>
      <div class="chart-box">
        <svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Block hours per month for the last 12 months">${grid}${bars}</svg>
        <div class="chart-tip" hidden></div>
      </div>
    </div>`;
}

function rankChart(title, subtitle, rows, emptyText = 'No completed flights in this period.') {
  if (!rows.length) {
    return `<div class="chart-card"><div class="chart-head"><h3>${esc(title)}</h3></div><p class="muted empty-pad">${esc(emptyText)}</p></div>`;
  }
  const W = 320, rowH = 26, labelW = 64, valW = 64;
  const H = rows.length * rowH;
  const max = Math.max(...rows.map((r) => r.value));
  const bars = rows.map((r, i) => {
    const w = ((W - labelW - valW) * r.value) / max;
    const yy = i * rowH + 5;
    return `<g class="bar-g" data-tip="${esc(r.tip)}">
        <rect x="0" y="${i * rowH}" width="${W}" height="${rowH}" class="hit"/>
        <text x="0" y="${yy + 12}" class="label mono">${esc(r.label)}</text>
        <path d="${hbarPath(labelW, yy, w, 16)}" class="bar"/>
        <text x="${labelW + w + 6}" y="${yy + 12}" class="value">${esc(r.valueText)}</text>
      </g>`;
  }).join('');
  return `
    <div class="chart-card">
      <div class="chart-head"><h3>${esc(title)}</h3><span class="muted small">${esc(subtitle)}</span></div>
      <div class="chart-box">
        <svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${esc(title)}">${bars}</svg>
        <div class="chart-tip" hidden></div>
      </div>
    </div>`;
}

function delayRows(done) {
  const m = new Map();
  for (const f of done) {
    for (const d of flightDelays(f)) {
      const r = m.get(d.code) || { n: 0, min: 0 };
      r.n++; r.min += d.min || 0;
      m.set(d.code, r);
    }
  }
  return [...m.entries()].sort((a, b) => b[1].min - a[1].min).slice(0, 8)
    .map(([k, r]) => ({ label: delayLabel(k), value: r.min, valueText: `${r.min} min`, tip: `<b>${esc(delayLabel(k))}</b> ${esc(delayDescription(k))}<br>${r.n} flight${r.n === 1 ? '' : 's'} · ${r.min} min` }));
}

function delayCell(f) {
  const list = flightDelays(f);
  if (list.length) return list.map((d) => `${delayLabel(d.code)} ${d.min}'`).join(', ');
  return delayCodeRequired(f) ? '<span class="danger-text" title="Delay code missing">missing</span>' : '';
}

function aircraftRows(done) {
  const m = new Map();
  for (const f of done) {
    const k = f.aircraftType || '—';
    const r = m.get(k) || { n: 0, min: 0 };
    r.n++; r.min += store.blockMinutes(f) || 0;
    m.set(k, r);
  }
  return [...m.entries()].sort((a, b) => b[1].min - a[1].min).slice(0, 8)
    .map(([k, r]) => ({ label: k, value: r.min, valueText: fmtDur(r.min), tip: `<b>${esc(k)}</b><br>${r.n} flight${r.n === 1 ? '' : 's'} · ${fmtDur(r.min)} block` }));
}

function airlineRows(done) {
  const m = new Map();
  for (const f of done) {
    const a = store.flightAirline(f);
    const k = a?.iata || f.airline || '—';
    const r = m.get(k) || { n: 0, min: 0, name: a?.name || '' };
    r.n++; r.min += store.blockMinutes(f) || 0;
    m.set(k, r);
  }
  return [...m.entries()].sort((a, b) => b[1].min - a[1].min).slice(0, 8)
    .map(([k, r]) => ({ label: k, value: r.min, valueText: fmtDur(r.min), tip: `<b>${esc(k)}</b> ${esc(r.name)}<br>${r.n} flight${r.n === 1 ? '' : 's'} · ${fmtDur(r.min)} block` }));
}

function networkRows(done) {
  const m = new Map();
  for (const f of done) {
    const k = store.flightNetwork(f) || 'Not set';
    const r = m.get(k) || { n: 0, min: 0 };
    r.n++; r.min += store.blockMinutes(f) || 0;
    m.set(k, r);
  }
  return [...m.entries()].sort((a, b) => b[1].n - a[1].n)
    .map(([k, r]) => ({ label: k, value: r.n, valueText: String(r.n), tip: `<b>${esc(k)}</b><br>${r.n} flight${r.n === 1 ? '' : 's'} · ${fmtDur(r.min)} block` }));
}

function airportRows(done) {
  const m = new Map();
  for (const f of done) {
    for (const ap of [f.origin, store.arrivalAirport(f)]) {
      if (!ap?.icao) continue;
      const r = m.get(ap.icao) || { n: 0, name: ap.name || '' };
      r.n++;
      m.set(ap.icao, r);
    }
  }
  return [...m.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 8)
    .map(([k, r]) => ({ label: k, value: r.n, valueText: String(r.n), tip: `<b>${esc(k)}</b> ${esc(r.name)}<br>${r.n} movement${r.n === 1 ? '' : 's'}` }));
}

// ---------------------------------------------------------------- logbook

function logbookHtml(done) {
  if (!done.length) return '<p class="muted empty-pad">No completed flights yet in this period. Open a flight and enter its actual times to log it.</p>';
  const rows = [...done].sort((a, b) => b.schedOut.localeCompare(a.schedOut)).map((f) => `
    <tr data-flight="${esc(f.id)}">
      <td>${esc(fmtDate(f.schedOut, { weekday: false }))}</td>
      <td class="mono b">${esc(f.flightNumber)}</td>
      <td class="mono">${esc(store.flightAirline(f)?.iata || f.airline || '')}</td>
      <td class="mono">${esc(f.origin?.icao)}</td>
      <td class="mono">${esc(store.arrivalAirport(f)?.icao)}${f.diversion?.airport?.icao ? ` <span class="ftag div" title="Diverted – planned ${esc(f.destination?.icao)}">DIV</span>` : ''}</td>
      <td class="mono">${esc(f.aircraftType || '')}</td>
      <td class="mono">${esc(f.registration || '')}</td>
      <td class="mono">${f.actualOut ? fmtTime(f.actualOut) : '–'}</td>
      <td class="mono">${f.actualOff ? fmtTime(f.actualOff) : '–'}</td>
      <td class="mono">${f.actualOn ? fmtTime(f.actualOn) : '–'}</td>
      <td class="mono">${f.actualIn ? fmtTime(f.actualIn) : '–'}</td>
      <td class="mono num">${fmtDur(store.blockMinutes(f))}</td>
      <td class="mono num">${fmtDur(diffMin(f.actualOff, f.actualOn))}</td>
      <td class="mono num">${store.distanceNm(f) ? Math.round(store.distanceNm(f)) : '–'}</td>
      <td class="mono num">${Number.isFinite(f.landingRate) ? f.landingRate : '–'}</td>
      <td class="small">${esc(store.flightNetwork(f))}</td>
      <td class="mono small">${delayCell(f)}</td>
    </tr>`).join('');
  return `
    <div class="table-wrap">
      <table class="logbook">
        <thead><tr>
          <th>Date</th><th>Flight</th><th>Airline</th><th>From</th><th>To</th><th>Type</th><th>Reg</th>
          <th>Out</th><th>Off</th><th>On</th><th>In</th><th class="num">Block</th><th class="num">Air</th><th class="num">nm</th><th class="num">fpm</th><th>Network</th><th>Delay</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

export function logbookCsv(list) {
  const head = ['Date', 'Flight', 'Airline', 'Network', 'Callsign', 'From', 'To', 'Planned to', 'Diversion reason', 'DHC', 'Aircraft', 'Registration', 'STD', 'STA', 'Out', 'Off', 'On', 'In', 'Block', 'Air', 'Distance nm', 'Landing rate fpm', 'Fuel used', 'Departure delay min', 'Delay codes', 'Status', 'Remarks'];
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const iso = (v) => (v ? new Date(v).toISOString().replace('.000Z', 'Z') : '');
  const lines = list.map((f) => [
    dayKey(f.schedOut), f.flightNumber, store.flightAirline(f)?.iata || f.airline || '', store.flightNetwork(f), f.callsign, f.origin?.icao, store.arrivalAirport(f)?.icao, f.destination?.icao, f.diversion ? [f.diversion.reason, f.diversion.note].filter(Boolean).join(' – ') : '', f.deadhead ? 'DHC' : '', f.aircraftType, f.registration,
    iso(f.schedOut), iso(f.schedIn), iso(f.actualOut), iso(f.actualOff), iso(f.actualOn), iso(f.actualIn),
    fmtDur(store.blockMinutes(f)), fmtDur(diffMin(f.actualOff, f.actualOn)), store.distanceNm(f) ? Math.round(store.distanceNm(f)) : '',
    f.landingRate ?? '', f.fuelUsed ?? '', departureDelay(f) ?? '',
    flightDelays(f).map((d) => `${delayLabel(d.code)} ${d.min}`).join('; '), store.flightStatus(f), [f.logRemarks, f.notes].filter(Boolean).join(' | '),
  ].map(q).join(','));
  return [head.map(q).join(','), ...lines].join('\r\n');
}

export function downloadFile(name, content, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

// ---------------------------------------------------------------- render

function tile(label, value, sub = '') {
  return `<div class="stat-tile"><span class="stat-label">${label}</span><span class="stat-value">${value}</span>${sub ? `<span class="stat-sub">${sub}</span>` : ''}</div>`;
}

export function render(el) {
  const all = store.flights().filter(inPeriod);
  const dhc = all.filter((f) => f.deadhead && !f.cancelled).length;
  const list = all.filter((f) => !f.deadhead);
  const s = computeStats(list);
  const [a, b] = periodRange();
  const rangeText = ui.period === 'all' ? 'All flights in your roster' : `${fmtKey(a, { weekday: false })} – ${fmtKey(addDaysKey(b, -1), { weekday: false })}`;

  el.innerHTML = `
    <div class="stats-page">
      <div class="toolbar">
        <h2>Summary</h2>
        <div class="segmented">${Object.entries(PERIODS).map(([k, v]) => `<button class="${ui.period === k ? 'active' : ''}" data-period="${k}">${v}</button>`).join('')}</div>
        <span class="muted small">${esc(rangeText)}</span>
      </div>

      <div class="stat-grid">
        ${tile('Flights completed', `${s.done.length}<small> / ${s.planned}</small>`, `${s.upcoming.length} still scheduled${dhc ? ` · ${dhc} DHC sector${dhc === 1 ? '' : 's'} not counted` : ''}`)}
        ${tile('Block time', fmtDur(s.block), `${fmtHours(s.block)} h · avg ${fmtDur(s.avgBlock)} per flight`)}
        ${tile('Flight time', fmtDur(s.air), `${fmtHours(s.air)} h airborne`)}
        ${tile('Distance flown', `${Math.round(s.dist).toLocaleString('en-US')}<small> nm</small>`, `${Math.round(s.dist * 1.852).toLocaleString('en-US')} km`)}
        ${tile('Completion rate', s.completion == null ? '–' : `${s.completion}%`, `${s.overdue.length} awaiting log · ${s.cancelled.length} cancelled`)}
        ${tile('On-time departures', s.otp == null ? '–' : `${s.otp}%`, s.otpN ? `≤ 15 min late, ${s.otpN} flights` : 'needs off-block times')}
        ${tile('Avg landing rate', s.avgRate == null ? '–' : `${s.avgRate}<small> fpm</small>`, s.bestRate == null ? 'enter it when logging' : `softest ${s.bestRate} fpm`)}
      </div>

      <div class="card">
        <div class="section-head"><h3>Roster duties</h3><span class="muted small">Days off, leave and standby in this period</span></div>
        <div class="duty-summary">
          ${(() => {
            const dc = dutyCounts(a, b);
            return DUTY_CODES.map((c) => `<div class="duty-sum-item">${dutyBadge(c)}
              <span class="duty-sum-value">${dc[c].n}<small> ${DUTY_TYPES[c].allDay ? (dc[c].n === 1 ? 'day' : 'days') : (dc[c].n === 1 ? 'duty' : 'duties')}</small></span>
              <span class="muted small">${esc(DUTY_TYPES[c].label)}${DUTY_TYPES[c].allDay ? '' : ` · ${fmtDur(dc[c].min)} h`}</span></div>`).join('');
          })()}
        </div>
      </div>

      <div class="chart-grid">
        ${monthlyChart()}
        ${rankChart('Block time by aircraft', 'Completed flights in period', aircraftRows(s.done))}
        ${rankChart('Block time by airline', 'Completed flights in period', airlineRows(s.done))}
        ${rankChart('Flights by network', 'Completed flights in period', networkRows(s.done))}
        ${rankChart('Most visited airports', 'Departures + arrivals in period', airportRows(s.done))}
        ${rankChart('Delay minutes by code', 'IATA delay codes of completed flights', delayRows(s.done), 'No delays logged in this period.')}
      </div>

      <div class="card">
        <div class="section-head">
          <h3>Logbook <small class="muted">(${tzLabel()})</small></h3>
          <button class="btn btn-ghost btn-sm" data-act="csv">Export CSV</button>
        </div>
        ${logbookHtml(s.done)}
      </div>

      ${s.overdue.length ? `
      <div class="card">
        <div class="section-head"><h3>Flights awaiting actual times</h3></div>
        <div class="overdue-list wide">${s.overdue.map((f) => `
          <button class="overdue-row" data-flight="${esc(f.id)}">
            <span class="mono b">${esc(f.flightNumber)}</span><span class="mono">${esc(store.routeLabel(f))}</span>
            <span class="muted">${esc(fmtDate(f.schedOut))} ${fmtTime(f.schedOut)}</span>${statusBadge('overdue')}
          </button>`).join('')}</div>
      </div>` : ''}
    </div>`;

  el.querySelectorAll('[data-period]').forEach((b) => b.addEventListener('click', () => { ui.period = b.dataset.period; render(el); }));
  el.querySelectorAll('[data-flight]').forEach((r) => r.addEventListener('click', () => openFlightDetails(r.dataset.flight)));
  $('[data-act=csv]', el).addEventListener('click', () => {
    downloadFile(`crewroster-logbook-${todayKey()}.csv`, '﻿' + logbookCsv(s.done), 'text/csv;charset=utf-8');
  });

  // hover tooltips
  el.querySelectorAll('.chart-box').forEach((box) => {
    const tip = box.querySelector('.chart-tip');
    box.addEventListener('mousemove', (e) => {
      const g = e.target.closest('[data-tip]');
      box.querySelectorAll('.bar-g.hover').forEach((x) => x !== g && x.classList.remove('hover'));
      if (!g) { tip.hidden = true; return; }
      g.classList.add('hover');
      tip.innerHTML = g.dataset.tip;
      tip.hidden = false;
      const r = box.getBoundingClientRect();
      let x = e.clientX - r.left + 12;
      if (x + tip.offsetWidth > r.width) x = e.clientX - r.left - tip.offsetWidth - 12;
      tip.style.left = `${x}px`;
      tip.style.top = `${e.clientY - r.top - tip.offsetHeight - 8}px`;
    });
    box.addEventListener('mouseleave', () => {
      tip.hidden = true;
      box.querySelectorAll('.bar-g.hover').forEach((x) => x.classList.remove('hover'));
    });
  });
}
