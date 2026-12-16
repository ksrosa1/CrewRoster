// Flight editor (create / edit) and flight details with actual times (OOOI) logging.
import * as store from './store.js';
import { esc, openModal, toast, confirmDialog, choiceDialog, statusBadge, debounce, $, $$ } from './ui.js';
import { allDayDutyOn } from './duties.js';
import {
  DELAY_CODE_THRESHOLD, normalizeDelayCode, delayLabel, delayDescription, departureDelay, delayCodeRequired,
  delayCodeProblem, delayDatalistHtml,
} from './delays.js';
import {
  tzLabel, fromInputs, toInputDate, toInputTime, fmtTime, fmtDate, fmtDur, diffMin, resolveClockTime,
  dayOffset, todayKey, addDaysKey, dowOfKey, DAYS, relativeFromNow, dayKey,
} from './time.js';
import { hasCoords, gcDistanceNm } from './geo.js';
import { dispatchUrl, fetchLatestOfp, applyOfp, ofpSummaryHtml } from './simbrief.js';
import { openDefectReport, aircraftStateBadge } from './defects.js';
import { openAcars } from './acars.js';

/** Small DHC / DIVERTED tags shown next to a flight number. */
export function flightTagsHtml(f) {
  return `${f?.deadhead ? '<span class="ftag dhc" title="Deadhead crew – positioning as passengers">DHC</span>' : ''}${f?.diversion?.airport?.icao ? `<span class="ftag div" title="Diverted to ${esc(f.diversion.airport.icao)}">DIV</span>` : ''}`;
}

// ---------------------------------------------------------------- airport input widget

function airportFieldHtml(name, label, ap) {
  return `
    <div class="field airport-field" data-airport="${name}">
      <span>${esc(label)}</span>
      <input name="${name}" class="mono upper" maxlength="40" placeholder="ICAO, IATA or city" autocomplete="off" spellcheck="false" value="${esc(ap?.icao || '')}" required>
      <div class="ac-list" hidden></div>
      <small class="airport-name">${ap ? esc(airportText(ap)) : '&nbsp;'}</small>
    </div>`;
}

function airportText(ap) {
  if (!ap) return '';
  const place = [ap.city, ap.country].filter(Boolean).join(', ');
  return ap.name ? `${ap.name}${place ? ' · ' + place : ''}` : (hasCoords(ap) ? '' : 'Unknown airport – no map position');
}

function cleanAirport(a) {
  return a ? { icao: a.icao, iata: a.iata || '', name: a.name || '', city: a.city || '', country: a.country || '', lat: a.lat, lon: a.lon } : null;
}

/** Wires autocomplete + lookup. Returns getter for the resolved airport object. */
function bindAirportField(root, name, initial, onChange) {
  const wrap = root.querySelector(`[data-airport="${name}"]`);
  const input = wrap.querySelector('input');
  const list = wrap.querySelector('.ac-list');
  const nameEl = wrap.querySelector('.airport-name');
  let current = initial ? { ...initial } : null;
  let items = [];
  let active = -1;

  const set = (ap) => {
    current = ap;
    nameEl.textContent = ap ? airportText(ap) || ' ' : ' ';
    nameEl.classList.toggle('warn', !!ap && !hasCoords(ap));
    onChange && onChange();
  };

  const showList = () => {
    if (!items.length) { list.hidden = true; return; }
    list.innerHTML = items.map((a, i) => `
      <button type="button" class="ac-item ${i === active ? 'active' : ''}" data-i="${i}">
        <span class="ac-top"><b class="mono">${esc(a.icao)}</b>${a.iata ? `<span class="mono muted">${esc(a.iata)}</span>` : ''}<span class="ac-name">${esc(a.name)}</span></span>
        <small class="muted">${esc([a.city, a.country].filter(Boolean).join(', '))}</small>
      </button>`).join('');
    list.hidden = false;
  };

  const doSearch = debounce(async () => {
    const q = input.value.trim();
    if (q.length < 2) { items = []; showList(); return; }
    items = await store.searchAirports(q);
    active = -1;
    if (document.activeElement === input) showList();
  }, 180);

  const resolve = async () => {
    const code = input.value.trim().toUpperCase();
    input.value = code;
    if (!code) { set(null); return; }
    if (current && current.icao === code) return;
    if (!/^[A-Z0-9]{3,4}$/.test(code)) {
      // free text (e.g. a city name): take the best search match
      const res = items.length ? items : await store.searchAirports(code);
      if (res.length) { input.value = res[0].icao; set(cleanAirport(res[0])); } else set(null);
      return;
    }
    const found = (await store.lookupAirports([code]))[code];
    if (found) { input.value = found.icao; set(cleanAirport(found)); } else set({ icao: code });
  };

  input.addEventListener('input', () => { input.value = input.value.toUpperCase(); doSearch(); });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { active = Math.min(items.length - 1, active + 1); showList(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); showList(); e.preventDefault(); }
    else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      pick(items[active]);
    } else if (e.key === 'Escape') { list.hidden = true; e.stopPropagation(); }
  });
  const pick = (a) => {
    input.value = a.icao;
    list.hidden = true;
    set(cleanAirport(a));
  };
  list.addEventListener('mousedown', (e) => {
    const b = e.target.closest('.ac-item');
    if (b) { e.preventDefault(); pick(items[+b.dataset.i]); }
  });
  input.addEventListener('blur', () => { setTimeout(() => { list.hidden = true; }, 120); resolve(); });

  return {
    get: async () => { await resolve(); return current; },
    peek: () => current,
  };
}

// ---------------------------------------------------------------- editor

function parseDur(s) {
  if (!s) return null;
  s = s.trim();
  let m = s.match(/^(\d{1,2})[:h.](\d{1,2})$/);
  if (m) return +m[1] * 60 + +m[2];
  m = s.match(/^(\d{1,4})$/);
  if (m) return s.length >= 3 ? Math.floor(+s / 100) * 60 + (+s % 100) : +s * 60;
  return null;
}

function nextFlightNumber(fn) {
  const m = String(fn || '').match(/^(.*?)(\d+)([A-Z]?)$/i);
  if (!m) return fn;
  const n = String(+m[2] + 1).padStart(m[2].length, '0');
  return m[1] + n;
}

// ---------------------------------------------------------------- airline & fleet fields

/** Flight number prefix of an airline: its ICAO code, or the IATA code when no ICAO code is known. */
const prefixOf = (a) => (a ? a.icao || a.iata : '');
/** ATC callsigns start with the airline's ICAO code (DLH5AB, LOT281). */
const callsignPrefix = (a) => (a?.icao || '');
const callsignPlaceholder = (a) => `${callsignPrefix(a) || 'LOT'}5AB`;

/** Puts the new airline's ICAO code on the callsign when it is empty or still carries the previous airline's code. */
function swapCallsignPrefix(form, oldA, newA) {
  const cs = form.callsign.value.trim().toUpperCase();
  const oldC = callsignPrefix(oldA);
  const newC = callsignPrefix(newA);
  if (!cs) form.callsign.value = newC;
  else if (oldC && cs.startsWith(oldC)) form.callsign.value = newC ? newC + cs.slice(oldC.length) : '';
  form.callsign.placeholder = callsignPlaceholder(newA);
}

function airlineOptionsHtml(sel) {
  const { mine, other } = store.airlinesForRoster();
  const opt = (a) => `<option value="${esc(a.iata)}" ${a.iata === sel ? 'selected' : ''}>${esc(a.iata)}${a.icao ? ' / ' + esc(a.icao) : ''} – ${esc(a.name || '')}</option>`;
  const known = [...mine, ...other].some((a) => a.iata === sel);
  return `<option value="">— none —</option>
    ${sel && !known ? `<option value="${esc(sel)}" selected>${esc(sel)} (not in fleet database)</option>` : ''}
    ${mine.length ? `<optgroup label="Your airlines">${mine.map(opt).join('')}</optgroup>` : ''}
    ${other.length ? `<optgroup label="${mine.length ? 'Other airlines' : 'Airlines'}">${other.map(opt).join('')}</optgroup>` : ''}`;
}

/**
 * Links airline, flight number and aircraft fields: the airline is recognised from the flight number,
 * a new airline puts its prefix on the flight number, and the registration list shows the airline's aircraft
 * (aircraft can be shared by several airlines). Picking a registration fills the aircraft type.
 */
function bindAirlineFields(form) {
  const hint = $('#fleet-pick-hint', form);
  const manual = $('#reg-manual-field', form);
  const OTHER = '__other';
  let lastAirline = store.airline(form.airline.value);

  const stateLabel = (a) => ({ aog: ' – AOG', out: ' – out of service' }[store.aircraftState(a)] || '');
  const renderRegs = () => {
    const iata = form.airline.value;
    const reg = form.registration.value.trim().toUpperCase();
    const pool = iata ? store.aircraftForAirline(iata) : store.aircraft();
    const list = pool.filter((a) => store.aircraftState(a) !== 'out' || a.reg === reg);
    const types = [...new Set(list.map((a) => a.type))];
    const inList = list.some((a) => a.reg === reg);
    form.regPick.innerHTML = `<option value="">${list.length ? '— choose a registration —' : '— no aircraft in the list —'}</option>
      ${types.map((t) => `<optgroup label="${esc(t)}">${list.filter((a) => a.type === t).map((a) => `
        <option value="${esc(a.reg)}" ${a.reg === reg ? 'selected' : ''} ${store.aircraftState(a) !== 'ok' && a.reg !== reg ? 'disabled' : ''}>${esc(a.reg)} · ${esc(a.type)}${a.name ? ' · ' + esc(a.name) : ''}${stateLabel(a)}${store.openDefects(a.reg).length ? ' ⚠' : ''}</option>`).join('')}</optgroup>`).join('')}
      <option value="${OTHER}" ${reg && !inList ? 'selected' : ''}>Other registration (type it in)…</option>`;
    manual.hidden = form.regPick.value !== OTHER;
    const a = store.aircraftByReg(reg);
    const notes = [];
    if (!list.length) notes.push(iata ? `${esc(iata)} has no aircraft in the fleet database yet${store.canEditFleet() ? ' – add them in the <b>Fleet</b> tab' : ''}.` : 'The fleet database has no aircraft yet.');
    if (a && store.aircraftState(a) === 'aog') notes.push(`<span class="danger-text">${esc(a.reg)} is AOG${a.statusNote ? ': ' + esc(a.statusNote) : ''}.</span>`);
    if (a && store.aircraftState(a) === 'out') notes.push(`<span class="danger-text">${esc(a.reg)} is out of service.</span>`);
    const open = a ? store.openDefects(a.reg) : [];
    if (open.length) notes.push(`${esc(a.reg)} has ${open.length} open defect${open.length === 1 ? '' : 's'}: ${open.map((d) => `ATA ${esc(d.ata)} ${esc(d.description)}`).join('; ')}`);
    hint.innerHTML = notes.join(' ');
    hint.hidden = !notes.length;
  };

  form.regPick.addEventListener('change', () => {
    const v = form.regPick.value;
    if (v === OTHER) {
      if (store.aircraftByReg(form.registration.value)) form.registration.value = '';
      manual.hidden = false;
      form.registration.focus();
      return;
    }
    form.registration.value = v;
    const a = store.aircraftByReg(v);
    if (a) form.aircraftType.value = a.type;
    renderRegs();
  });
  form.registration.addEventListener('change', () => {
    form.registration.value = form.registration.value.trim().toUpperCase();
    const a = store.aircraftByReg(form.registration.value);
    if (a && !form.aircraftType.value) form.aircraftType.value = a.type;
    renderRegs();
  });

  form.airline.addEventListener('change', () => {
    const a = store.airline(form.airline.value);
    const fn = form.flightNumber.value.trim().toUpperCase();
    const oldPrefix = prefixOf(lastAirline);
    const digits = fn.match(/\d.*$/)?.[0] || '';
    if (a && (!fn || /^[A-Z]+$/.test(fn) || (lastAirline && (fn.startsWith(lastAirline.icao || '#') || fn.startsWith(lastAirline.iata))))) {
      const rest = oldPrefix && fn.startsWith(oldPrefix) ? fn.slice(oldPrefix.length) : (lastAirline && fn.startsWith(lastAirline.iata) ? fn.slice(lastAirline.iata.length) : digits);
      form.flightNumber.value = prefixOf(a) + (/^\d/.test(rest) ? rest : '');
    }
    form.flightNumber.placeholder = `${prefixOf(a) || 'LOT'}123`;
    swapCallsignPrefix(form, lastAirline, a);
    lastAirline = a;
    renderRegs();
  });

  form.flightNumber.addEventListener('change', () => {
    const hit = store.matchAirline(form.flightNumber.value);
    if (hit && hit.iata !== form.airline.value) {
      form.airline.value = hit.iata;
      swapCallsignPrefix(form, lastAirline, hit);
      lastAirline = hit;
      renderRegs();
    }
  });

  renderRegs();
}

/**
 * Opens the create/edit flight form.
 * @param {object} [flight] existing flight to edit
 * @param {{date?:string, template?:object}} [opts]
 */
export function openFlightEditor(flight, opts = {}) {
  const s = store.settings();
  const isNew = !flight;
  const base = flight || opts.template || {};
  const defDate = opts.date || todayKey();
  const blockMin = base.schedOut && base.schedIn ? diffMin(base.schedOut, base.schedIn) : (s.defaultBlockMinutes || 120);
  const homeAp = s.homeBase ? { icao: s.homeBase } : null;
  const ownAirlines = store.airlinesForRoster().mine;
  const initAirline = base.airline || store.matchAirline(base.flightNumber)?.iata || (isNew && !base.flightNumber ? ownAirlines[0]?.iata || '' : '');
  const initNetwork = store.flightNetwork(base) || s.defaultNetwork || 'VATSIM';

  const body = `
    <form id="flight-form" class="form-grid" autocomplete="off">
      <label class="field"><span>Airline</span>
        <select name="airline">${airlineOptionsHtml(initAirline)}</select></label>
      <label class="field"><span>Network</span>
        <select name="network">${store.NETWORKS.map((n) => `<option ${n === initNetwork ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <label class="field"><span>Flight number</span>
        <input name="flightNumber" class="mono upper" placeholder="${esc((prefixOf(store.airline(initAirline)) || s.airlineIcao || 'LOT') + '123')}" value="${esc(base.flightNumber || (isNew ? prefixOf(store.airline(initAirline)) || s.airlineIcao || '' : ''))}" required></label>
      <label class="field"><span>ATC callsign <em>optional</em></span>
        <input name="callsign" class="mono upper" placeholder="${esc(callsignPlaceholder(store.airline(initAirline)))}" value="${esc(base.callsign || (isNew ? callsignPrefix(store.airline(initAirline)) : ''))}"></label>
      <label class="check-row span-2"><input type="checkbox" name="deadhead" ${base.deadhead ? 'checked' : ''}>
        <span><b>Deadhead crew (DHC)</b> <span class="muted small">– the crew travels as passengers (positioning): nothing to log and no flight report</span></span></label>
      ${airportFieldHtml('origin', 'From', base.origin || (isNew ? homeAp : null))}
      ${airportFieldHtml('destination', 'To', base.destination)}
      <label class="field"><span>Departure date (${tzLabel()})</span>
        <input type="date" name="date" value="${esc(base.schedOut ? toInputDate(base.schedOut) : defDate)}" required></label>
      <div class="field-row">
        <label class="field"><span>STD (${tzLabel()})</span>
          <input type="time" name="std" value="${esc(base.schedOut ? toInputTime(base.schedOut) : '')}" required></label>
        <label class="field"><span>STA (${tzLabel()})</span>
          <input type="time" name="sta" value="${esc(base.schedIn ? toInputTime(base.schedIn) : '')}"></label>
        <label class="field"><span>Block</span>
          <input name="block" class="mono" placeholder="h:mm" value="${esc(fmtDur(blockMin))}"></label>
      </div>
      <label class="field"><span>Registration</span>
        <select name="regPick" class="mono"></select></label>
      <label class="field"><span>Aircraft type (ICAO)</span>
        <input name="aircraftType" class="mono upper" placeholder="A20N, B738…" maxlength="4" value="${esc(base.aircraftType || '')}"></label>
      <label class="field" id="reg-manual-field" hidden><span>Registration (not in the list)</span>
        <input name="registration" class="mono upper" placeholder="SP-LWA" value="${esc(base.registration || '')}"></label>
      <p class="hint fleet-pick-hint" id="fleet-pick-hint" hidden></p>
      <label class="field span-2"><span>Route <em>optional</em></span>
        <input name="route" class="mono upper" placeholder="SID DCT WPT UL123 WPT STAR" value="${esc(base.route || '')}"></label>
      <label class="field span-2"><span>Notes</span>
        <textarea name="notes" rows="2" placeholder="Gate, weather, event…">${esc(base.notes || '')}</textarea></label>
      ${isNew ? `
      <details class="span-2 repeat-box">
        <summary>Repeat this flight</summary>
        <div class="repeat-grid">
          <div class="weekday-picks">${[1, 2, 3, 4, 5, 6, 0].map((d) => `
            <label class="chip-check"><input type="checkbox" name="rep" value="${d}"><span>${DAYS[d]}</span></label>`).join('')}
          </div>
          <label class="field"><span>Until</span><input type="date" name="repeatUntil"></label>
        </div>
        <p class="hint">Creates a copy on every selected weekday up to the end date (max. 120 flights).</p>
      </details>` : ''}
      <p class="form-error span-2" id="flight-error" hidden></p>
    </form>`;

  const m = openModal({
    title: isNew ? 'New flight' : `Edit ${flight.flightNumber || 'flight'}`,
    size: 'lg',
    body,
    footer: `<span class="footer-info" id="flight-calc"></span>
      <button class="btn btn-ghost" data-act="cancel">Cancel</button>
      <button class="btn btn-primary" data-act="save">${isNew ? 'Add to roster' : 'Save changes'}</button>`,
  });
  const form = $('#flight-form', m.el);
  const calc = $('#flight-calc', m.el);

  const updateCalc = () => {
    const o = origin.peek(), d = dest.peek();
    const dist = gcDistanceNm(o, d);
    calc.textContent = dist ? `Great-circle distance ${Math.round(dist)} nm` : '';
  };
  const origin = bindAirportField(form, 'origin', base.origin || (isNew ? homeAp : null), updateCalc);
  const dest = bindAirportField(form, 'destination', base.destination, updateCalc);
  if (isNew && homeAp && !base.origin) store.lookupAirports([homeAp.icao]).then((r) => {
    const a = r[homeAp.icao];
    if (a && form.origin.value === a.icao) origin.get();
  });
  updateCalc();
  bindAirlineFields(form);

  // STA <-> block time synchronisation
  const minutesOf = (t) => { const [h, mi] = t.split(':').map(Number); return h * 60 + mi; };
  const syncFromBlock = () => {
    const b = parseDur(form.block.value);
    if (b == null || !form.std.value) return;
    const sta = (minutesOf(form.std.value) + b) % 1440;
    form.sta.value = `${String(Math.floor(sta / 60)).padStart(2, '0')}:${String(sta % 60).padStart(2, '0')}`;
  };
  const syncFromSta = () => {
    if (!form.std.value || !form.sta.value) return;
    let b = minutesOf(form.sta.value) - minutesOf(form.std.value);
    if (b <= 0) b += 1440;
    form.block.value = fmtDur(b);
  };
  form.std.addEventListener('change', syncFromBlock);
  form.block.addEventListener('change', () => { form.block.value = fmtDur(parseDur(form.block.value)); syncFromBlock(); });
  form.sta.addEventListener('change', syncFromSta);
  if (!form.sta.value) syncFromBlock();

  $('[data-act=cancel]', m.el).onclick = () => m.close();
  $('[data-act=save]', m.el).onclick = () => form.requestSubmit();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#flight-error', m.el);
    const fail = (msg) => { err.textContent = msg; err.hidden = false; };
    err.hidden = true;

    const o = await origin.get();
    const d = await dest.get();
    if (!o || !d) return fail('Enter both departure and arrival airports.');
    const schedOut = fromInputs(form.date.value, form.std.value);
    if (!schedOut) return fail('Enter a valid departure date and time.');
    let block = parseDur(form.block.value);
    if (form.sta.value) {
      block = minutesOf(form.sta.value) - minutesOf(form.std.value);
      if (block <= 0) block += 1440;
    }
    if (!block) return fail('Enter the scheduled arrival time or block time.');
    const schedIn = new Date(new Date(schedOut).getTime() + block * 60000).toISOString();

    const rec = {
      ...(flight || {}),
      id: flight?.id || store.newId(),
      flightNumber: form.flightNumber.value.trim().toUpperCase(),
      callsign: /^[A-Z]{3}$/.test(form.callsign.value.trim().toUpperCase()) ? '' : form.callsign.value.trim().toUpperCase(),
      origin: o,
      destination: d,
      schedOut,
      schedIn,
      airline: form.airline.value || store.matchAirline(form.flightNumber.value)?.iata || '',
      network: form.network.value,
      aircraftType: form.aircraftType.value.trim().toUpperCase(),
      registration: form.registration.value.trim().toUpperCase(),
      route: form.route.value.trim().toUpperCase(),
      notes: form.notes.value.trim(),
    };
    if (form.deadhead.checked) rec.deadhead = true; else delete rec.deadhead;
    // distance from SimBrief is kept only if the airports did not change
    if (flight && (flight.origin?.icao !== o.icao || flight.destination?.icao !== d.icao)) {
      delete rec.distanceNm;
      delete rec.simbrief;
    }

    if (isNew) {
      const list = [rec];
      const days = $$('input[name=rep]:checked', form).map((c) => +c.value);
      const until = form.repeatUntil?.value;
      if (days.length && until) {
        let k = addDaysKey(form.date.value, 1);
        const outTime = form.std.value;
        while (k <= until && list.length < 120) {
          if (days.includes(dowOfKey(k))) {
            const so = fromInputs(k, outTime);
            list.push({ ...rec, id: store.newId(), schedOut: so, schedIn: new Date(new Date(so).getTime() + block * 60000).toISOString() });
          }
          k = addDaysKey(k, 1);
        }
      }
      const kept = await checkDutyConflicts(list);
      if (!kept) return;
      if (!kept.length) { m.close(); return; }
      store.saveFlights(kept);
      toast(kept.length > 1 ? `${kept.length} flights added to your roster.` : `${rec.flightNumber} added to your roster.`, 'success');
    } else {
      if (!(await checkDutyConflicts([rec]))?.length) return;
      store.saveFlight(rec);
      toast('Flight updated.', 'success');
    }
    m.close();
  });
}

/**
 * Warns when flights fall on OFF / HP / SICK days.
 * Resolves with the flights to save, [] to save nothing, or null when the user cancelled.
 */
async function checkDutyConflicts(list) {
  const hits = list.map((f) => [f, allDayDutyOn(dayKey(f.schedOut))]).filter(([, d]) => d);
  if (!hits.length) return list;
  const desc = hits.slice(0, 4).map(([f, d]) => `${fmtDate(f.schedOut, { year: false })} (${d.code})`).join(', ') + (hits.length > 4 ? ` and ${hits.length - 4} more` : '');
  const choices = [{ label: 'Add anyway', value: 'all', primary: list.length === hits.length }];
  if (list.length > hits.length) choices.unshift({ label: `Skip ${hits.length === 1 ? 'that day' : 'those days'}`, value: 'skip', primary: true });
  const choice = await choiceDialog(
    `${hits.length === 1 && list.length === 1 ? 'This flight is' : `${hits.length} of these flights are`} on a day you are not available: ${desc}.`,
    choices,
    { title: 'Roster conflict' },
  );
  if (!choice) return null;
  return choice === 'skip' ? list.filter((f) => !hits.some(([h]) => h === f)) : list;
}

// ---------------------------------------------------------------- details & actual times

const OOOI = [
  { key: 'actualOut', label: 'Off-block', short: 'OUT' },
  { key: 'actualOff', label: 'Takeoff', short: 'OFF' },
  { key: 'actualOn', label: 'Landing', short: 'ON' },
  { key: 'actualIn', label: 'On-block', short: 'IN' },
];

function delayText(min) {
  if (min == null) return '';
  const r = Math.round(min);
  if (Math.abs(r) <= 0) return '<span class="delta ok">on time</span>';
  return r > 0 ? `<span class="delta ${r > 15 ? 'late' : 'ok'}">+${fmtDur(r)} late</span>` : `<span class="delta ok">${fmtDur(-r)} early</span>`;
}

/** Check-in / turnaround / check-out of the flight's duty block. */
function blockMetaHtml(f) {
  const x = store.flightBlockIndex().get(f.id);
  if (!x) return '';
  const b = x.block;
  const n = b.flights.length;
  const prev = x.index > 0 ? b.turnarounds[x.index - 1] : null;
  const next = x.index < n - 1 ? b.turnarounds[x.index] : null;
  return `<div><span class="muted">Check-in</span><b class="mono">${fmtTime(b.checkIn)} <small class="muted">${tzLabel()}${x.index > 0 ? ` · ${esc(fmtDate(b.checkIn, { year: false, weekday: false }))}` : ''}</small></b></div>
      <div><span class="muted">Check-out</span><b class="mono">${fmtTime(b.checkOut)} <small class="muted">${tzLabel()}</small></b></div>
      <div><span class="muted">Duty block</span><b>${n === 1 ? '1 flight' : `flight ${x.index + 1} of ${n}`} · ${fmtDur(b.dutyMinutes)}</b></div>
      <div><span class="muted">Turnaround</span><b class="mono">${prev == null && next == null ? '–' : [prev != null ? `before ${fmtDur(prev)}` : '', next != null ? `after ${fmtDur(next)}` : ''].filter(Boolean).join(' · ')}</b></div>`;
}

/** AOG / out-of-service badge and open-defect count of the flight's aircraft. */
function aircraftFlags(f) {
  const ac = store.aircraftByReg(f.registration);
  const n = ac ? store.openDefects(ac.reg).length : 0;
  return `${ac && store.aircraftState(ac) !== 'ok' ? aircraftStateBadge(ac) : ''}${n ? ` <span class="ac-state aog">${n} open defect${n === 1 ? '' : 's'}</span>` : ''}`;
}

function detailsHtml(f) {
  const st = store.flightStatus(f);
  const dist = store.distanceNm(f);
  const sb = f.simbrief;
  const timeCell = (t) => {
    const v = f[t.key];
    return `
      <div class="oooi-cell">
        <label for="t-${t.key}">${t.label} <small class="muted">${t.short}</small></label>
        <div class="oooi-input">
          <input id="t-${t.key}" type="time" data-time="${t.key}" value="${esc(v ? toInputTime(v) : '')}">
          <span class="day-off" data-off="${t.key}">${esc(dayOffset(v, f.schedOut))}</span>
        </div>
        <div class="oooi-actions">
          <button type="button" class="link-btn" data-now="${t.key}">Now</button>
          <button type="button" class="link-btn" data-clear="${t.key}">Clear</button>
        </div>
      </div>`;
  };
  return `
    <div class="flight-hero">
      <div class="hero-ap">
        <div class="hero-icao mono">${esc(f.origin?.icao || '????')}</div>
        <div class="muted">${esc(f.origin?.city || f.origin?.name || '')}</div>
        <div class="hero-time mono">${fmtTime(f.schedOut)} <small>${tzLabel()}</small></div>
      </div>
      <div class="hero-mid">
        <div class="hero-flt mono">${esc(f.flightNumber || '')}${f.callsign && f.callsign !== f.flightNumber ? ` <small class="muted">(${esc(f.callsign)})</small>` : ''} ${flightTagsHtml(f)}</div>
        <div class="hero-line"><span></span><svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z" transform="rotate(90 12 12)"/></svg><span></span></div>
        <div class="muted small">${fmtDur(store.schedBlockMinutes(f))} block${dist ? ` · ${Math.round(dist)} nm` : ''}</div>
        <div>${statusBadge(st)}</div>
      </div>
      <div class="hero-ap right">
        ${f.diversion?.airport?.icao ? `<div class="hero-icao mono div-icao">${esc(f.diversion.airport.icao)}</div>
        <div class="muted">${esc(f.diversion.airport.city || f.diversion.airport.name || '')}</div>
        <div class="small"><span class="ftag div">DIVERTED</span> <span class="muted">planned <s class="mono">${esc(f.destination?.icao || '')}</s></span></div>`
        : `<div class="hero-icao mono">${esc(f.destination?.icao || '????')}</div>
        <div class="muted">${esc(f.destination?.city || f.destination?.name || '')}</div>`}
        <div class="hero-time mono">${fmtTime(f.schedIn)} <small>${tzLabel()}</small>${dayOffset(f.schedIn, f.schedOut) ? ` <sup>${dayOffset(f.schedIn, f.schedOut)}</sup>` : ''}</div>
      </div>
    </div>

    ${f._draft ? '<p class="draft-banner">Draft – planned by OCC and not yet visible to the pilot. It is published with the month.</p>' : ''}
    <div class="detail-meta">
      <div><span class="muted">Date</span><b>${esc(fmtDate(f.schedOut))}</b></div>
      <div><span class="muted">Airline</span><b>${(() => { const al = store.flightAirline(f); return al ? `<span class="mono">${esc(al.iata)}</span> ${esc(al.name || '')}` : esc(f.airline || '–'); })()}</b></div>
      <div><span class="muted">Aircraft</span><b class="mono">${esc(f.aircraftType || '–')}${f.registration ? ' · ' + esc(f.registration) : ''}</b>
        <span id="ac-flags">${aircraftFlags(f)}</span>
        <button type="button" class="link-btn small" data-act="defect">Report defect…</button></div>
      <div><span class="muted">Departure</span><b>${esc(relativeFromNow(f.schedOut))}</b></div>
      ${blockMetaHtml(f)}
      ${f.route ? `<div class="span-all"><span class="muted">Route</span><b class="mono route-text">${esc(f.route)}</b></div>` : ''}
    </div>

    ${f.deadhead ? `<section class="panel-section dhc-section">
      <div class="section-head"><h3>Deadhead crew <span class="ftag dhc">DHC</span></h3></div>
      <p class="muted small">The crew travels on this flight as passengers (positioning). There are no times to log and no flight report.
        The sector counts as duty and belongs to the duty block, but not to your block hours or flight statistics.</p>
    </section>` : `<section class="panel-section" id="oooi-section">
      <div class="section-head">
        <h3>Actual times <small class="muted">(${tzLabel()})</small></h3>
        <span class="muted small">Enter times as you fly – a day change is detected automatically.</span>
      </div>
      <div class="oooi-grid">${OOOI.map(timeCell).join('')}</div>
      <div class="oooi-extra">
        <label class="field"><span>Landing rate (fpm)</span>
          <input type="number" data-num="landingRate" step="1" placeholder="-150" value="${esc(f.landingRate ?? '')}"></label>
        <label class="field"><span>Fuel used (${esc(sb?.units || 'kg')})</span>
          <input type="number" data-num="fuelUsed" step="1" min="0" value="${esc(f.fuelUsed ?? '')}"></label>
        <label class="field"><span>Network</span>
          <select data-str="network">${(store.flightNetwork(f) ? [] : ['']).concat(store.NETWORKS).map((n) => `<option value="${n}" ${n === store.flightNetwork(f) ? 'selected' : ''}>${n || '—'}</option>`).join('')}</select></label>
        <label class="field"><span>Remarks</span>
          <input data-str="logRemarks" placeholder="Event, ATC, weather…" value="${esc(f.logRemarks || '')}"></label>
      </div>
      <div class="divert-box" id="divert-box"></div>
      <div class="delay-box" id="delay-box"></div>
      <div class="oooi-summary" id="oooi-summary"></div>
    </section>`}

    <section class="panel-section report-section" id="report-section"></section>

    <section class="panel-section">
      <div class="section-head">
        <h3>SimBrief</h3>
        <div class="btn-row">
          <a class="btn btn-ghost btn-sm" href="${esc(dispatchUrl(f))}" target="_blank" rel="noopener">Plan in SimBrief ↗</a>
          <button class="btn btn-ghost btn-sm" data-act="fetch-ofp">Fetch latest OFP</button>
        </div>
      </div>
      ${sb ? ofpSummaryHtml(sb) : '<p class="muted small">No flight plan attached. Plan this flight in SimBrief, then fetch the OFP to attach the route, fuel and planned times.</p>'}
    </section>

    ${f.notes ? `<section class="panel-section"><h3>Notes</h3><p class="notes">${esc(f.notes)}</p></section>` : ''}`;
}

function summaryHtml(f) {
  const block = store.blockMinutes(f);
  const air = diffMin(f.actualOff, f.actualOn);
  const depDelay = diffMin(f.schedOut, f.actualOut);
  const arrDelay = diffMin(f.schedIn, f.actualIn);
  const taxiOut = diffMin(f.actualOut, f.actualOff);
  const taxiIn = diffMin(f.actualOn, f.actualIn);
  const item = (label, val, extra = '') => `<div><span class="muted">${label}</span><b class="mono">${val}</b>${extra}</div>`;
  return [
    item('Block time', fmtDur(block)),
    item('Flight time', fmtDur(air != null && air >= 0 ? air : null)),
    item('Taxi out / in', `${fmtDur(taxiOut)} / ${fmtDur(taxiIn)}`),
    item('Departure', f.actualOut ? fmtTime(f.actualOut) : '–', delayText(depDelay)),
    item('Arrival', f.actualIn ? fmtTime(f.actualIn) : '–', delayText(arrDelay)),
  ].join('');
}

export function openFlightDetails(id) {
  const f0 = store.getFlight(id);
  if (!f0) return;
  let f = structuredClone(f0);
  let dirty = false;

  // ---- delay codes (rows being edited; only valid codes are stored in f.delays)
  let rows = (f.delays || []).map((x) => ({ text: delayLabel(x.code), min: x.min }));
  const rowsSum = (except) => rows.reduce((s, r) => (r === except ? s : s + (Number(r.min) || 0)), 0);
  const syncDelays = () => {
    const valid = rows.map((r) => ({ code: normalizeDelayCode(r.text), min: Number(r.min) || 0 })).filter((x) => x.code);
    if (valid.length) f.delays = valid; else delete f.delays;
  };
  const delayProblem = () => {
    const bad = rows.find((r) => r.text.trim() && !normalizeDelayCode(r.text));
    if (bad) return `"${bad.text.trim()}" is not a valid IATA delay code.`;
    return delayCodeProblem(f);
  };
  const renderDelays = () => {
    const box = $('#delay-box', m.el);
    if (!box) return;
    const dep = departureDelay(f);
    const required = delayCodeRequired(f);
    if (required && !rows.length) rows.push({ text: '', min: dep });
    if (!required && !rows.length && !(dep > 0)) { box.innerHTML = ''; box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = `
      <div class="delay-head">
        <h4>Delay codes ${required ? '<span class="req-badge">required</span>' : '<small class="muted">optional</small>'}</h4>
        <span class="muted small">${dep != null ? `Departure delay <b class="mono">${dep > 0 ? '+' : ''}${dep} min</b> · ` : ''}codes are required above ${DELAY_CODE_THRESHOLD} min</span>
      </div>
      ${delayDatalistHtml('delay-codes-list')}
      <div class="delay-rows">
        ${rows.map((r, i) => {
          const code = normalizeDelayCode(r.text);
          return `<div class="delay-row" data-row="${i}">
            <input class="mono upper delay-code ${r.text.trim() && !code ? 'invalid' : ''}" list="delay-codes-list" data-dcode="${i}" value="${esc(r.text)}" placeholder="e.g. 93 or RA" aria-label="Delay code" maxlength="40">
            <span class="delay-desc ${code ? '' : 'muted'}" data-ddesc="${i}">${esc(code ? delayDescription(code) : 'Type a code or pick one from the list')}</span>
            <label class="delay-min"><input type="number" min="1" step="1" data-dmin="${i}" value="${esc(r.min ?? '')}" aria-label="Minutes"><span class="muted">min</span></label>
            <button type="button" class="btn btn-icon btn-sm" data-drem="${i}" aria-label="Remove delay code" title="Remove">×</button>
          </div>`;
        }).join('')}
      </div>
      <div class="delay-foot">
        ${rows.length < 4 ? '<button type="button" class="link-btn" data-dadd>+ Add delay code</button>' : '<span></span>'}
        <p class="form-error" id="delay-error" hidden></p>
      </div>`;
    bindDelays();
  };
  const showDelayError = (msg, withDiscard = false) => {
    const el = $('#delay-error', m.el);
    if (!el) return;
    el.hidden = !msg;
    el.innerHTML = msg ? `${esc(msg)}${withDiscard ? ' <button type="button" class="link-btn" data-discard>Discard changes</button>' : ''}` : '';
    el.querySelector('[data-discard]')?.addEventListener('click', () => { dirty = false; m.close(); });
    $('#delay-box', m.el)?.classList.toggle('has-error', !!msg);
  };
  const bindDelays = () => {
    $$('[data-dcode]', m.el).forEach((inp) => inp.addEventListener('input', () => {
      const r = rows[+inp.dataset.dcode];
      r.text = inp.value;
      const code = normalizeDelayCode(inp.value);
      const desc = $(`[data-ddesc="${inp.dataset.dcode}"]`, m.el);
      desc.textContent = code ? delayDescription(code) : (inp.value.trim() ? 'Unknown code' : 'Type a code or pick one from the list');
      desc.classList.toggle('muted', !code);
      inp.classList.toggle('invalid', !!inp.value.trim() && !code);
      syncDelays();
      dirty = true;
      showDelayError('');
    }));
    $$('[data-dcode]', m.el).forEach((inp) => inp.addEventListener('change', () => {
      const code = normalizeDelayCode(inp.value);
      if (code) { inp.value = delayLabel(code); rows[+inp.dataset.dcode].text = inp.value; }
    }));
    $$('[data-dmin]', m.el).forEach((inp) => inp.addEventListener('input', () => {
      rows[+inp.dataset.dmin].min = inp.value === '' ? null : Math.round(Number(inp.value));
      syncDelays();
      dirty = true;
      showDelayError('');
    }));
    $$('[data-drem]', m.el).forEach((b) => b.addEventListener('click', () => {
      rows.splice(+b.dataset.drem, 1);
      syncDelays();
      dirty = true;
      renderDelays();
    }));
    $('[data-dadd]', m.el)?.addEventListener('click', () => {
      const dep = departureDelay(f) || 0;
      rows.push({ text: '', min: Math.max(0, dep - rowsSum()) || null });
      dirty = true;
      renderDelays();
      $$('[data-dcode]', m.el).at(-1)?.focus();
    });
  };
  /** After times change: keep a single code's minutes equal to the delay and refresh the box. */
  const onDelayChange = () => {
    const dep = departureDelay(f);
    if (rows.length === 1 && dep > 0) rows[0].min = dep;
    if (!delayCodeRequired(f)) rows = rows.filter((r) => r.text.trim());
    syncDelays();
    renderDelays();
  };
  const validateBeforeClose = () => {
    if (!dirty) return true;
    const problem = delayProblem();
    if (!problem) return true;
    showDelayError(problem, true);
    $('#delay-box', m.el)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    ($$('.delay-code', m.el).find((i) => !normalizeDelayCode(i.value)) || $('[data-dmin]', m.el))?.focus();
    return false;
  };

  const m = openModal({
    beforeClose: () => validateBeforeClose(),
    title: `${f.flightNumber || 'Flight'} · ${store.routeLabel(f)}`,
    size: 'lg',
    className: 'flight-details',
    body: '',
    footer: `
      <div class="footer-left">
        <button class="btn btn-ghost btn-sm danger-text" data-act="delete">Delete</button>
        <button class="btn btn-ghost btn-sm" data-act="cancel-flight"></button>
        <button class="btn btn-ghost btn-sm" data-act="duplicate">Duplicate</button>
        <button class="btn btn-ghost btn-sm" data-act="return">Add return flight</button>
        <button class="btn btn-ghost btn-sm" data-act="acars" title="${store.isStaff() ? 'Send an ACARS message to the pilot about this flight' : 'Send an ACARS message to OCC about this flight'}">ACARS…</button>
      </div>
      <button class="btn btn-ghost" data-act="edit">Edit flight</button>
      <button class="btn btn-primary" data-act="save">Save</button>`,
    onClose: () => {
      unsubStore();
      if (dirty) {
        store.saveFlight(f);
        toast('Actual times saved.', 'success');
        if (f.diversion?.airport?.icao && JSON.stringify(f.diversion) !== JSON.stringify(f0.diversion || null) && !store.isStaff()) store.notifyDiversion(f);
      }
    },
  });

  const renderReport = () => {
    const box = $('#report-section', m.el);
    if (!box) return;
    if (f._draft || f.cancelled || f.deadhead) { box.hidden = true; return; }
    box.hidden = false;
    const rep = store.reportFor(f.id);
    const own = store.rosterId() === store.ownRosterId();
    const staff = store.isStaff();
    const flown = store.flightStatus(f) === 'completed';
    const st = rep?.status || '';
    const badge = { submitted: '<span class="rep-badge submitted">Submitted – awaiting OCC review</span>', accepted: '<span class="rep-badge accepted">Accepted by OCC</span>', rejected: '<span class="rep-badge rejected">Rejected by OCC</span>' }[st] || '<span class="rep-badge">Not submitted</span>';
    const when = (ms) => (ms ? new Date(ms).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
    let body = '';
    if (!st) {
      body = own
        ? (flown ? '<p class="muted small">Check the actual times, delay codes and remarks, then send the report to OCC.</p><button class="btn btn-primary btn-sm" data-rep="submit">Submit report to OCC</button>'
          : '<p class="muted small">Enter the actual times (at least landing / on-block) to submit the flight report.</p>')
        : '<p class="muted small">The pilot has not submitted the report yet.</p>';
    } else if (st === 'submitted') {
      body = staff
        ? `<p class="muted small">The flight is read-only while you review the report.</p><label class="field"><span>Comment to the pilot <em>required when rejecting</em></span><textarea rows="2" data-rep-comment maxlength="1000"></textarea></label>
           <div class="btn-row"><button class="btn btn-primary btn-sm" data-rep="accept">Accept</button><button class="btn btn-ghost btn-sm danger-text" data-rep="reject">Reject…</button></div>`
        : '<p class="muted small">OCC will review the report. You will get a notification. The logged times are locked until then.</p>';
    } else if (st === 'rejected') {
      body = `<p class="occ-comment">OCC: ${esc(rep.occComment || '')} <span class="muted small">– ${esc(rep.reviewedBy || '')}, ${esc(when(rep.reviewedAt))}</span></p>`
        + (own ? `<p class="muted small">You can correct the logged times above, then explain and resubmit.</p><label class="field"><span>Your explanation (required)</span><textarea rows="3" data-rep-comment maxlength="1000" placeholder="Explain or describe what you corrected"></textarea></label>
             <button class="btn btn-primary btn-sm" data-rep="resubmit">Resubmit report</button>`
          : staff ? '<p class="muted small">Waiting for the pilot\'s explanation.</p><button class="btn btn-ghost btn-sm" data-rep="accept">Accept anyway</button>' : '');
    } else if (st === 'accepted') {
      body = `${rep.occComment ? `<p class="occ-comment">OCC: ${esc(rep.occComment)}</p>` : ''}<p class="muted small">Accepted by ${esc(rep.reviewedBy || 'OCC')}, ${esc(when(rep.reviewedAt))}.${own && !staff ? ' The logged times are locked.' : ''}</p>`;
    }
    const hist = (rep?.history || []).map((h) => `<li><b>${esc(h.action)}</b> · ${esc(h.by)} · ${esc(when(h.at))}${h.comment ? ` – ${esc(h.comment)}` : ''}</li>`).join('');
    box.innerHTML = `<div class="section-head"><h3>Flight report</h3>${badge}</div>${body}
      ${hist ? `<details class="rep-history"><summary class="small muted">History</summary><ul class="small">${hist}</ul></details>` : ''}
      <p class="form-error" data-rep-error hidden></p>`;
    // a submitted or accepted report locks the pilot's log entries (a rejected one can be corrected)
    const locked = (st === 'submitted' || st === 'accepted') && !staff;
    $$('#oooi-section input, #oooi-section select, #oooi-section button', m.el).forEach((x) => { x.disabled = locked; });
    // OCC reviewing a submitted report: everything except the review is read-only
    const reviewLock = staff && st === 'submitted';
    m.el.classList.toggle('review-locked', reviewLock);
    $$('.modal-body input, .modal-body select, .modal-body textarea, .modal-body button, .modal-footer button', m.el)
      .filter((x) => !x.closest('#report-section'))
      .forEach((x) => {
        if (reviewLock && !x.disabled) { x.disabled = true; x.dataset.reviewLock = '1'; }
        else if (!reviewLock && x.dataset.reviewLock) { x.disabled = false; delete x.dataset.reviewLock; }
      });
    $$('[data-rep]', box).forEach((b) => b.addEventListener('click', () => reportAction(b.dataset.rep, b)));
  };
  const reportAction = async (act, btn) => {
    const box = $('#report-section', m.el);
    const err = $('[data-rep-error]', box);
    const comment = ($('[data-rep-comment]', box)?.value || '').trim();
    const fail = (t) => { err.textContent = t; err.hidden = false; };
    if ((act === 'reject' || act === 'resubmit') && !comment) return fail(act === 'reject' ? 'Write the reason for rejecting the report.' : 'Write your explanation before resubmitting.');
    if (act === 'submit' || act === 'resubmit') {
      if (!validateBeforeClose()) return;
      if (dirty) { store.saveFlight(f); dirty = false; }
    }
    btn.disabled = true;
    try {
      if (act === 'submit' || act === 'resubmit') await store.submitReport(f, comment);
      else await store.reviewReport(store.reportFor(f.id), act === 'accept' ? 'accepted' : 'rejected', comment);
      toast({ submit: 'Report sent to OCC.', resubmit: 'Report resubmitted to OCC.', accept: 'Report accepted – the pilot is notified.', reject: 'Report rejected – the pilot is notified.' }[act], 'success');
    } catch (ex) {
      btn.disabled = false;
      fail(ex.message);
    }
    renderReport();
  };
  let lastFlown = null;
  const unsubStore = store.subscribe((type) => {
    if (type === 'reports') renderReport();
    if (type === 'fleet') { const el = $('#ac-flags', m.el); if (el) el.innerHTML = aircraftFlags(f); }
  });

  // ---- diversion (reported with the actual times)
  let divAirport = null;
  const renderDivert = (editing = false) => {
    const box = $('#divert-box', m.el);
    if (!box) return;
    const d = f.diversion;
    if (!editing) {
      box.innerHTML = d?.airport?.icao
        ? `<div class="divert-info"><span class="ftag div">DIVERTED</span>
            <span>to <b class="mono">${esc(d.airport.icao)}</b> ${esc(d.airport.name || '')} · ${esc(d.reason || '')}${d.note ? ' – ' + esc(d.note) : ''}</span>
            <span class="spacer"></span>
            <button type="button" class="link-btn" data-div="edit">Change</button>
            <button type="button" class="link-btn danger-text" data-div="remove">Remove</button></div>`
        : '<button type="button" class="link-btn" data-div="edit">Report a diversion…</button>';
    } else {
      box.innerHTML = `<div class="divert-form">
          <h4>Diversion <small class="muted">the flight landed at another airport</small></h4>
          <div class="divert-grid">
            ${airportFieldHtml('divAirport', 'Diverted to', d?.airport || null)}
            <label class="field"><span>Reason</span><select name="divReason">${store.DIVERSION_REASONS.map((r) => `<option ${r === d?.reason ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>
            <label class="field span-2"><span>Details <em>optional</em></span>
              <input name="divNote" maxlength="300" value="${esc(d?.note || '')}" placeholder="e.g. destination below minima, holding fuel exhausted"></label>
          </div>
          <div class="btn-row"><button type="button" class="btn btn-primary btn-sm" data-div="save">Save diversion</button>
            <button type="button" class="btn btn-ghost btn-sm" data-div="cancel">Cancel</button></div>
          <p class="form-error" data-div-error hidden></p>
        </div>`;
      divAirport = bindAirportField(box, 'divAirport', d?.airport || null);
      $('input[name=divAirport]', box)?.focus();
    }
    $$('[data-div]', box).forEach((b) => b.addEventListener('click', async () => {
      const act = b.dataset.div;
      if (act === 'edit') { renderDivert(true); return; }
      if (act === 'cancel') { renderDivert(false); return; }
      if (act === 'remove') { delete f.diversion; dirty = true; render(); return; }
      const err = $('[data-div-error]', box);
      const ap = await divAirport.get();
      const fail = (t) => { err.textContent = t; err.hidden = false; };
      if (!ap) return fail('Enter the airport you diverted to.');
      if (ap.icao === f.destination?.icao) return fail('That is the planned destination – a diversion lands somewhere else.');
      f.diversion = { airport: ap, reason: $('[name=divReason]', box).value, note: $('[name=divNote]', box).value.trim() };
      dirty = true;
      render();
    }));
  };

  const render = () => {
    m.body.innerHTML = detailsHtml(f);
    renderDivert();
    $('[data-act=cancel-flight]', m.el).textContent = f.cancelled ? 'Reinstate flight' : 'Cancel flight';
    updateSummary();
    bind();
    renderReport();
    $('[data-act=defect]', m.el)?.addEventListener('click', () => openDefectReport({ reg: f.registration, flight: f }));
  };
  const updateSummary = () => {
    const box = $('#oooi-summary', m.el);
    if (box) box.innerHTML = summaryHtml(f);
    const badge = $('.hero-mid .badge', m.el);
    if (badge) badge.outerHTML = statusBadge(store.flightStatus(f));
    $$('[data-off]', m.el).forEach((el) => { el.textContent = dayOffset(f[el.dataset.off], f.schedOut); });
    const flown = store.flightStatus(f) === 'completed';
    if (flown !== lastFlown) { lastFlown = flown; renderReport(); }
    const dep = `${departureDelay(f)}|${f.cancelled}`;
    if (dep !== lastDep || !$('#delay-box', m.el)?.dataset.ready) {
      lastDep = dep;
      onDelayChange();
      const box = $('#delay-box', m.el);
      if (box) box.dataset.ready = '1';
    }
  };
  let lastDep = null;

  const setTime = (key, value) => {
    const idx = OOOI.findIndex((t) => t.key === key);
    // the previous recorded event (or the schedule) anchors the date
    let prev = null;
    for (let i = idx - 1; i >= 0; i--) if (f[OOOI[i].key]) { prev = f[OOOI[i].key]; break; }
    const near = prev || (idx >= 2 ? f.schedIn : f.schedOut);
    f[key] = value ? resolveClockTime(value, f.schedOut, near, prev) : null;
    if (!f[key]) delete f[key];
    dirty = true;
    updateSummary();
  };

  const bind = () => {
    $$('[data-time]', m.el).forEach((inp) => inp.addEventListener('change', () => setTime(inp.dataset.time, inp.value)));
    $$('[data-now]', m.el).forEach((b) => b.addEventListener('click', () => {
      const key = b.dataset.now;
      f[key] = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
      $(`[data-time=${key}]`, m.el).value = toInputTime(f[key]);
      dirty = true;
      updateSummary();
    }));
    $$('[data-clear]', m.el).forEach((b) => b.addEventListener('click', () => {
      const key = b.dataset.clear;
      delete f[key];
      $(`[data-time=${key}]`, m.el).value = '';
      dirty = true;
      updateSummary();
    }));
    $$('[data-num]', m.el).forEach((inp) => inp.addEventListener('change', () => {
      const v = inp.value === '' ? null : Number(inp.value);
      if (v == null || !Number.isFinite(v)) delete f[inp.dataset.num]; else f[inp.dataset.num] = v;
      dirty = true;
    }));
    $$('[data-str]', m.el).forEach((inp) => inp.addEventListener('change', () => { f[inp.dataset.str] = inp.value.trim(); dirty = true; }));
    const fetchBtn = $('[data-act=fetch-ofp]', m.el);
    fetchBtn?.addEventListener('click', async () => {
      fetchBtn.disabled = true;
      fetchBtn.textContent = 'Fetching…';
      try {
        const ofp = await fetchLatestOfp();
        const mismatch = ofp.origin.icao !== f.origin?.icao || ofp.destination.icao !== f.destination?.icao;
        if (mismatch && !(await confirmDialog(`Your latest SimBrief OFP is for ${ofp.origin.icao} → ${ofp.destination.icao}, but this flight is ${store.routeLabel(f)}. Attach it anyway and update the airports?`, { okText: 'Attach anyway' }))) {
          return;
        }
        const updateSchedule = await confirmDialog(`Use the OFP's scheduled times (${fmtTime(ofp.schedOut)}–${fmtTime(ofp.schedIn)} ${tzLabel()}) for this flight?`, { title: 'Scheduled times', okText: 'Use OFP times' });
        applyOfp(f, ofp, { updateSchedule, overwriteAirports: mismatch });
        dirty = true;
        render();
        toast('SimBrief OFP attached.', 'success');
      } catch (e) {
        toast(e.message, 'error', 6000);
      } finally {
        if (fetchBtn.isConnected) { fetchBtn.disabled = false; fetchBtn.textContent = 'Fetch latest OFP'; }
      }
    });
  };

  render();

  $('[data-act=save]', m.el).onclick = () => m.requestClose();
  $('[data-act=acars]', m.el).onclick = () => openAcars({ rosterId: store.rosterId(), flight: f });
  $('[data-act=edit]', m.el).onclick = () => {
    if (!validateBeforeClose()) return;
    if (dirty) { store.saveFlight(f); dirty = false; }
    m.close();
    openFlightEditor(store.getFlight(id));
  };
  $('[data-act=delete]', m.el).onclick = async () => {
    if (await confirmDialog(`Delete ${f.flightNumber} ${store.routeLabel(f)} on ${fmtDate(f.schedOut)}?`, { okText: 'Delete', danger: true })) {
      dirty = false;
      store.deleteFlight(id);
      m.close();
      toast('Flight deleted.', 'info');
    }
  };
  $('[data-act=cancel-flight]', m.el).onclick = () => {
    f.cancelled = !f.cancelled;
    dirty = true;
    $('[data-act=cancel-flight]', m.el).textContent = f.cancelled ? 'Reinstate flight' : 'Cancel flight';
    updateSummary();
  };
  $('[data-act=duplicate]', m.el).onclick = () => {
    if (!validateBeforeClose()) return;
    const tpl = { ...f };
    for (const k of ['id', 'actualOut', 'actualOff', 'actualOn', 'actualIn', 'landingRate', 'fuelUsed', 'logRemarks', 'cancelled', 'simbrief', 'delays', 'diversion', 'createdAt', 'updatedAt', 'updatedBy']) delete tpl[k];
    const next = addDaysKey(toInputDate(f.schedOut), 1);
    tpl.schedOut = fromInputs(next, toInputTime(f.schedOut));
    tpl.schedIn = new Date(new Date(tpl.schedOut).getTime() + store.schedBlockMinutes(f) * 60000).toISOString();
    m.close();
    openFlightEditor(null, { template: tpl, date: next });
  };
  $('[data-act=return]', m.el).onclick = () => {
    if (!validateBeforeClose()) return;
    const block = store.schedBlockMinutes(f);
    const out = new Date(new Date(f.schedIn).getTime() + 60 * 60000);
    out.setUTCMinutes(Math.ceil(out.getUTCMinutes() / 5) * 5, 0, 0);
    const tpl = {
      flightNumber: nextFlightNumber(f.flightNumber),
      origin: f.destination,
      destination: f.origin,
      aircraftType: f.aircraftType,
      registration: f.registration,
      schedOut: out.toISOString(),
      schedIn: new Date(out.getTime() + block * 60000).toISOString(),
    };
    m.close();
    openFlightEditor(null, { template: tpl, date: toInputDate(tpl.schedOut) });
  };
}
