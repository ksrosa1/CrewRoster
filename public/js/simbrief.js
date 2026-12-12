// SimBrief integration: fetch the latest OFP (through the local server), attach it to flights,
// and open SimBrief's dispatch page pre-filled with a roster flight.
import * as store from './store.js';
import { esc, openModal, toast, $, $$ } from './ui.js';
import { fmtTime, fmtDate, fmtDur, tzLabel, simbriefDate, dayOffset } from './time.js';
import { gcDistanceNm } from './geo.js';

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const epochIso = (v) => (num(v) ? new Date(num(v) * 1000).toISOString() : null);
const asArray = (v) => (Array.isArray(v) ? v : v ? [v] : []);

/** Converts SimBrief's JSON OFP into the fields CrewRoster uses. */
export function parseOfp(j) {
  const g = j.general || {};
  const ap = (a) => ({
    icao: String(a?.icao_code || '').toUpperCase(),
    iata: a?.iata_code || '',
    name: a?.name || '',
    city: '',
    country: a?.country || '',
    lat: num(a?.pos_lat),
    lon: num(a?.pos_long),
  });
  const origin = ap(j.origin);
  const destination = ap(j.destination);
  const fixes = asArray(j.navlog?.fix)
    .map((x) => [num(x.pos_lat), num(x.pos_long)])
    .filter(([a, b]) => a != null && b != null);
  const routePoints = [[origin.lat, origin.lon], ...fixes, [destination.lat, destination.lon]].filter(([a, b]) => a != null && b != null);
  const units = String(j.params?.units || 'kgs').toLowerCase().startsWith('lb') ? 'lb' : 'kg';
  const dir = j.files?.directory || '';
  const pdf = j.files?.pdf?.link ? dir + j.files.pdf.link : '';
  return {
    requestId: String(j.params?.request_id || ''),
    generatedAt: epochIso(j.params?.time_generated),
    airline: g.icao_airline || '',
    flightNumber: `${g.icao_airline || ''}${g.flight_number || ''}`.toUpperCase(),
    callsign: String(j.atc?.callsign || '').toUpperCase(),
    origin,
    destination,
    alternate: String(j.alternate?.icao_code || '').toUpperCase(),
    aircraftType: String(j.aircraft?.icaocode || j.aircraft?.icao_code || '').toUpperCase(),
    aircraftName: j.aircraft?.name || '',
    registration: String(j.aircraft?.reg || '').toUpperCase(),
    route: String(g.route || '').toUpperCase(),
    cruiseAlt: num(g.initial_altitude),
    costIndex: g.costindex || '',
    distanceNm: num(g.route_distance) || num(g.air_distance) || gcDistanceNm(origin, destination),
    schedOut: epochIso(j.times?.sched_out),
    schedOff: epochIso(j.times?.sched_off),
    schedOn: epochIso(j.times?.sched_on),
    schedIn: epochIso(j.times?.sched_in),
    eteMin: num(j.times?.est_time_enroute) ? Math.round(num(j.times.est_time_enroute) / 60) : null,
    blockFuel: num(j.fuel?.plan_ramp),
    tripFuel: num(j.fuel?.enroute_burn),
    units,
    pax: num(j.weights?.pax_count) ?? num(g.passengers),
    zfw: num(j.weights?.est_zfw),
    tow: num(j.weights?.est_tow),
    pdfUrl: pdf,
    routePoints,
  };
}

export async function fetchLatestOfp() {
  const s = store.settings();
  if (!s.simbriefUsername && !s.simbriefUserId) {
    throw new Error('Add your SimBrief username or Pilot ID in Settings first.');
  }
  const q = s.simbriefUserId ? `userid=${encodeURIComponent(s.simbriefUserId)}` : `username=${encodeURIComponent(s.simbriefUsername)}`;
  let res;
  try {
    res = await fetch(`https://www.simbrief.com/api/xml.fetcher.php?json=1&${q}`, { cache: 'no-store' });
  } catch {
    throw new Error('Could not reach SimBrief. Check your internet connection.');
  }
  const body = await res.json().catch(() => null);
  const status = body?.fetch?.status;
  if (!body) throw new Error(`SimBrief returned an unexpected response (HTTP ${res.status}).`);
  if (!res.ok || (status && status !== 'Success')) throw new Error(`SimBrief: ${status || `request failed (HTTP ${res.status})`}`);
  return parseOfp(body);
}

/** Copies OFP data into a flight object (mutates). */
export function applyOfp(f, ofp, { updateSchedule = false, overwriteAirports = false, fillEmpty = true } = {}) {
  f.simbrief = {
    requestId: ofp.requestId,
    generatedAt: ofp.generatedAt,
    importedAt: new Date().toISOString(),
    route: ofp.route,
    cruiseAlt: ofp.cruiseAlt,
    costIndex: ofp.costIndex,
    alternate: ofp.alternate,
    blockFuel: ofp.blockFuel,
    tripFuel: ofp.tripFuel,
    units: ofp.units,
    pax: ofp.pax,
    zfw: ofp.zfw,
    tow: ofp.tow,
    eteMin: ofp.eteMin,
    schedOut: ofp.schedOut,
    schedIn: ofp.schedIn,
    pdfUrl: ofp.pdfUrl,
    aircraftName: ofp.aircraftName,
    routePoints: ofp.routePoints,
  };
  if (overwriteAirports || !f.origin?.icao) f.origin = { ...ofp.origin };
  else if (f.origin.icao === ofp.origin.icao && f.origin.lat == null) Object.assign(f.origin, { lat: ofp.origin.lat, lon: ofp.origin.lon });
  if (overwriteAirports || !f.destination?.icao) f.destination = { ...ofp.destination };
  else if (f.destination.icao === ofp.destination.icao && f.destination.lat == null) Object.assign(f.destination, { lat: ofp.destination.lat, lon: ofp.destination.lon });
  if (f.origin.icao === ofp.origin.icao && f.destination.icao === ofp.destination.icao) f.distanceNm = ofp.distanceNm;
  f.route = ofp.route || f.route;
  if (fillEmpty) {
    if (!f.flightNumber) f.flightNumber = ofp.flightNumber;
    if (!f.callsign && ofp.callsign && ofp.callsign !== ofp.flightNumber) f.callsign = ofp.callsign;
    if (!f.aircraftType) f.aircraftType = ofp.aircraftType;
    if (!f.registration) f.registration = ofp.registration;
  }
  if (!f.airline) f.airline = store.matchAirline(f.flightNumber)?.iata || '';
  if (!f.network) f.network = store.settings().defaultNetwork || 'VATSIM';
  if (updateSchedule && ofp.schedOut && ofp.schedIn) {
    f.schedOut = ofp.schedOut;
    f.schedIn = ofp.schedIn;
  }
  return f;
}

/** SimBrief dispatch URL pre-filled with a roster flight. */
export function dispatchUrl(f) {
  const s = store.settings();
  const p = new URLSearchParams();
  const m = String(f.flightNumber || '').match(/^([A-Z]{2,3})\s*(\d+[A-Z]?)$/i);
  if (m) {
    p.set('airline', m[1].toUpperCase());
    p.set('fltnum', m[2]);
  } else if (f.flightNumber) {
    p.set('fltnum', f.flightNumber);
    if (s.airlineIcao) p.set('airline', s.airlineIcao);
  }
  if (f.origin?.icao) p.set('orig', f.origin.icao);
  if (f.destination?.icao) p.set('dest', f.destination.icao);
  if (f.aircraftType) p.set('type', f.aircraftType);
  if (f.registration) p.set('reg', f.registration);
  if (f.callsign) p.set('callsign', f.callsign);
  if (f.route) p.set('route', f.route);
  if (f.schedOut) {
    const d = new Date(f.schedOut);
    p.set('date', simbriefDate(f.schedOut));
    p.set('deph', String(d.getUTCHours()));
    p.set('depm', String(d.getUTCMinutes()));
  }
  const block = store.schedBlockMinutes(f);
  if (block) {
    p.set('steh', String(Math.floor(block / 60)));
    p.set('stem', String(Math.round(block % 60)));
  }
  return 'https://dispatch.simbrief.com/options/custom?' + p.toString();
}

export function ofpSummaryHtml(sb) {
  const fuel = (v) => (v != null ? `${Math.round(v).toLocaleString('en-US')} ${esc(sb.units || 'kg')}` : '–');
  return `
    <div class="ofp-grid">
      <div><span class="muted">Cruise</span><b class="mono">${sb.cruiseAlt ? 'FL' + String(Math.round(sb.cruiseAlt / 100)).padStart(3, '0') : '–'}</b></div>
      <div><span class="muted">Alternate</span><b class="mono">${esc(sb.alternate || '–')}</b></div>
      <div><span class="muted">Est. enroute</span><b class="mono">${fmtDur(sb.eteMin)}</b></div>
      <div><span class="muted">Block fuel</span><b class="mono">${fuel(sb.blockFuel)}</b></div>
      <div><span class="muted">Trip fuel</span><b class="mono">${fuel(sb.tripFuel)}</b></div>
      <div><span class="muted">Passengers</span><b class="mono">${sb.pax ?? '–'}</b></div>
    </div>
    <p class="muted small">OFP ${esc(sb.requestId || '')} imported ${esc(fmtDate(sb.importedAt))}
      ${sb.pdfUrl ? ` · <a href="${esc(sb.pdfUrl)}" target="_blank" rel="noopener">Open OFP (PDF) ↗</a>` : ''}</p>`;
}

// ---------------------------------------------------------------- import dialog

function candidateFlights(ofp) {
  const ref = ofp.schedOut ? new Date(ofp.schedOut).getTime() : Date.now();
  return store.flights()
    .filter((f) => !f.cancelled && store.flightStatus(f) !== 'completed'
      && f.origin?.icao === ofp.origin.icao && f.destination?.icao === ofp.destination.icao)
    .sort((a, b) => Math.abs(new Date(a.schedOut) - ref) - Math.abs(new Date(b.schedOut) - ref))
    .slice(0, 6);
}

export async function openSimbriefImport() {
  const m = openModal({
    title: 'Import from SimBrief',
    size: 'md',
    body: '<div class="loading">Fetching your latest SimBrief flight plan…</div>',
  });
  let ofp;
  try {
    ofp = await fetchLatestOfp();
  } catch (e) {
    m.body.innerHTML = `
      <p class="form-error">${esc(e.message)}</p>
      <p class="muted">CrewRoster reads the most recent flight plan you generated on SimBrief. Generate one there first, then import it here.</p>
      <div class="btn-row">
        <a class="btn btn-ghost" href="https://dispatch.simbrief.com/options/custom" target="_blank" rel="noopener">Open SimBrief ↗</a>
        <a class="btn btn-primary" href="#settings">Open Settings</a>
      </div>`;
    $('a[href="#settings"]', m.el).addEventListener('click', () => m.close());
    return;
  }
  const already = store.flights().find((f) => f.simbrief?.requestId && f.simbrief.requestId === ofp.requestId);
  const cands = candidateFlights(ofp);
  m.body.innerHTML = `
    <div class="ofp-preview">
      <div class="ofp-route">
        <span class="mono big">${esc(ofp.origin.icao)}</span>
        <span class="muted">→</span>
        <span class="mono big">${esc(ofp.destination.icao)}</span>
        <span class="mono">${esc(ofp.flightNumber)}</span>
      </div>
      <div class="muted small">${esc(ofp.origin.name)} → ${esc(ofp.destination.name)}</div>
      <div class="ofp-grid">
        <div><span class="muted">Date</span><b>${esc(fmtDate(ofp.schedOut))}</b></div>
        <div><span class="muted">Out / In (${tzLabel()})</span><b class="mono">${fmtTime(ofp.schedOut)} – ${fmtTime(ofp.schedIn)}${dayOffset(ofp.schedIn, ofp.schedOut) ? ' ' + dayOffset(ofp.schedIn, ofp.schedOut) : ''}</b></div>
        <div><span class="muted">Aircraft</span><b class="mono">${esc(ofp.aircraftType)} ${esc(ofp.registration)}</b></div>
        <div><span class="muted">Distance</span><b class="mono">${ofp.distanceNm ? Math.round(ofp.distanceNm) + ' nm' : '–'}</b></div>
        <div><span class="muted">Cruise</span><b class="mono">${ofp.cruiseAlt ? 'FL' + String(Math.round(ofp.cruiseAlt / 100)).padStart(3, '0') : '–'}</b></div>
        <div><span class="muted">Block fuel</span><b class="mono">${ofp.blockFuel != null ? Math.round(ofp.blockFuel).toLocaleString('en-US') + ' ' + ofp.units : '–'}</b></div>
      </div>
      ${ofp.route ? `<p class="mono small route-text">${esc(ofp.route)}</p>` : ''}
    </div>
    ${already ? `<p class="notice">This OFP is already attached to ${esc(already.flightNumber)} on ${esc(fmtDate(already.schedOut))}.</p>` : ''}
    <h3 class="small-head">What would you like to do?</h3>
    <div class="choice-list">
      ${cands.map((f) => `
        <label class="choice">
          <input type="radio" name="target" value="${esc(f.id)}">
          <span><b>Attach to ${esc(f.flightNumber)}</b> · ${esc(fmtDate(f.schedOut))} ${fmtTime(f.schedOut)} ${tzLabel()}
          <small class="muted">${esc(store.routeLabel(f))}</small></span>
        </label>`).join('')}
      <label class="choice">
        <input type="radio" name="target" value="__new" ${cands.length ? '' : 'checked'}>
        <span><b>Create a new flight</b> <small class="muted">using the OFP's schedule</small></span>
      </label>
    </div>
    <label class="check-line" ${cands.length ? '' : 'hidden'}><input type="checkbox" id="use-ofp-times"> Replace the flight's scheduled times with the OFP times</label>
    <div class="btn-row end">
      <button class="btn btn-ghost" data-act="close">Close</button>
      <button class="btn btn-primary" data-act="import">Import</button>
    </div>`;
  if (cands.length) $('input[name=target]', m.el).checked = true;
  $('[data-act=close]', m.el).onclick = () => m.close();
  $('[data-act=import]', m.el).onclick = () => {
    const target = $$('input[name=target]', m.el).find((r) => r.checked)?.value;
    if (!target) return;
    if (target === '__new') {
      if (!ofp.schedOut || !ofp.schedIn) { toast('The OFP has no scheduled times.', 'error'); return; }
      const f = applyOfp({ id: store.newId() }, ofp, { updateSchedule: true, overwriteAirports: true });
      store.saveFlights([f]);
      enrichAirports(f.id);
      toast(`${f.flightNumber} ${store.routeLabel(f)} added from SimBrief.`, 'success');
    } else {
      const f = structuredClone(store.getFlight(target));
      applyOfp(f, ofp, { updateSchedule: $('#use-ofp-times', m.el).checked });
      store.saveFlight(f);
      toast(`OFP attached to ${f.flightNumber}.`, 'success');
    }
    m.close();
  };
}

/** Fills city/country of SimBrief airports from the airport database (best effort). */
async function enrichAirports(id) {
  const f = store.getFlight(id);
  if (!f) return;
  const found = await store.lookupAirports([f.origin.icao, f.destination.icao]);
  const merge = (a) => {
    const db = found[a.icao];
    return db ? { ...a, city: db.city || a.city, country: db.country || a.country, iata: a.iata || db.iata } : a;
  };
  const updated = structuredClone(store.getFlight(id));
  updated.origin = merge(updated.origin);
  updated.destination = merge(updated.destination);
  store.saveFlight(updated);
}
