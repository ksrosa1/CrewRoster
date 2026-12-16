// Application state: signed-in user, the open roster (synced live with the cloud) and flight helpers.
//
// Views read state.data = { settings, flights, duties } and change it through update(mutator).
// update() works out which flights, duties and settings changed and writes only those to Firestore;
// changes made elsewhere (another device, OCC, admin) arrive through snapshot listeners.
import * as cloud from './cloud.js';
import * as vaultCrypto from './crypto.js';
import { diffMin, dayRange } from './time.js';
import { gcDistanceNm } from './geo.js';
export { lookupAirports, searchAirports } from './airports.js';

export const DEFAULT_SETTINGS = {
  pilotName: '',
  homeBase: '',
  airlineIcao: '',
  airlines: [], // IATA codes of the airlines this pilot flies for (fleet database)
  defaultNetwork: 'VATSIM',
  simbriefUsername: '',
  simbriefUserId: '',
  timeMode: 'utc',
  autoLockMinutes: 0,
  defaultBlockMinutes: 120,
  weekStart: 1,
  mapTiles: 'osm',
  protomapsUrl: '',
  // last used times of timed duties ('HH:MM' in display time)
  dutyTimes: { STBY: ['06:00', '14:00'], RSVR: ['06:00', '18:00'] },
};

/** Settings that belong to the signed-in user (not to the roster being viewed). */
export const PREF_KEYS = ['timeMode', 'weekStart', 'mapTiles', 'protomapsUrl', 'autoLockMinutes'];
const isPref = (k) => PREF_KEYS.includes(k);

export const ROLES = {
  pilot: 'Pilot',
  occ: 'OCC',
  admin: 'Administrator',
};

const state = {
  user: null, // { uid, username, displayName, role, active, prefs }
  rosterId: null,
  roster: null, // roster document
  flights: new Map(),
  duties: new Map(),
  data: null, // { settings, flights:[], duties:[] } of the open roster
  rosters: [], // staff: all rosters [{ id, username, displayName, pilotName }]
  airlines: [], // airline database: [{ iata, icao, name, callsign }]
  aircraft: [], // aircraft database: [{ reg, type, name, airlines: [IATA], inService, status: 'ok'|'aog', statusNote }]
  defects: [], // [{ id, reg, ata, section, description, status: 'open'|'closed', ... }]
  planning: {}, // month 'YYYY-MM' -> { status: 'planning'|'published', ... }
  notifications: [],
  reports: new Map(), // flight reports of the open roster, by flight id
  pendingReports: [], // staff: reports waiting for review (all rosters)
  acars: [], // ACARS messages: pilots see their own, OCC/admins all
  loaded: new Set(), // which shared lists arrived at least once
  listeners: new Set(),
  unsubRoster: [],
  unsubUser: [],
  rebuildTimer: null,
};

// ---------------------------------------------------------------- events

export function subscribe(fn) {
  state.listeners.add(fn);
  return () => state.listeners.delete(fn);
}

function emit(type, detail) {
  for (const fn of state.listeners) {
    try { fn(type, detail); } catch (e) { console.error(e); }
  }
}

// ---------------------------------------------------------------- session & permissions

export function user() { return state.user; }
export function role() { return state.user?.role || null; }
export function isAdmin() { return role() === 'admin'; }
export function isStaff() { return ['admin', 'occ'].includes(role()); }
export function rosterId() { return state.rosterId; }
export function rosterInfo() { return state.roster; }
export function rosters() { return state.rosters; }
export function isUnlocked() { return !!state.data; }
export function data() { return state.data; }
/** The pilot owning the open roster, or an admin, may change roster settings. */
export function canEditRosterSettings() {
  return !!state.rosterId && (isAdmin() || state.rosterId === ownRosterId());
}
/** The signed-in user's own roster id. */
export function ownRosterId() { return cloud.rosterIdOf(state.user); }

export function settings() {
  if (state.data) return state.data.settings;
  return { ...DEFAULT_SETTINGS, ...pickPrefs(state.user?.prefs) };
}

function pickPrefs(prefs = {}) {
  return Object.fromEntries(Object.entries(prefs || {}).filter(([k]) => isPref(k)));
}

/**
 * Starts the session of a signed-in user: watches their profile (role changes, deactivation)
 * and, for OCC and admins, the list of rosters.
 */
export function startUserSession(uid, profile) {
  endSession();
  state.user = { uid, ...profile, prefs: profile.prefs || {} };
  state.unsubUser.push(cloud.watchDoc(['users', uid], (p) => {
    if (!p || p.active !== true) { emit('account-disabled'); return; }
    const roleChanged = p.role !== state.user.role;
    state.user = { uid, ...p, prefs: p.prefs || {} };
    if (roleChanged) { emit('role-changed'); return; }
    if (state.data) {
      state.data.settings = buildSettings();
      scheduleRebuild();
    } else emit('change');
  }, (e) => console.warn('profile listener', e)));

  const shared = (path, key, map, sort) => state.unsubUser.push(cloud.watchCollection(path, (changes, snap) => {
    state[key] = snap.docs.map((d) => map(d.id, d.data())).sort(sort);
    state.loaded.add(key);
    if (key === 'airlines' || key === 'aircraft') migrateAirlineFleets();
    emit(key === 'aircraft' || key === 'defects' ? 'fleet' : key === 'airlines' ? 'airlines' : key);
  }, (e) => console.warn(key + ' listener', e)));
  shared(['airlines'], 'airlines', (id, d) => ({ ...d, iata: id, fleet: d.fleet || [] }), (a, b) => a.iata.localeCompare(b.iata));
  shared(['aircraft'], 'aircraft', (id, d) => ({ ...d, reg: id, airlines: d.airlines || [] }), (a, b) => a.type.localeCompare(b.type) || a.reg.localeCompare(b.reg));
  shared(['defects'], 'defects', (id, d) => ({ ...d, id }), (a, b) => (b.at || 0) - (a.at || 0));
  state.unsubUser.push(cloud.watchCollection(['planning'], (changes, snap) => {
    state.planning = Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
    emit('planning');
    if (state.data) emit('change');
  }, (e) => console.warn('planning listener', e)));
  const onNotes = (changes, snap) => {
    state.notifications = snap.docs.map((d) => ({ ...d.data(), id: d.id })).sort((a, b) => (b.at || 0) - (a.at || 0));
    emit('notifications');
  };
  if (isStaff()) state.unsubUser.push(cloud.watchWhere(['notifications'], 'toRole', 'staff', onNotes, (e) => console.warn('notifications listener', e)));
  else state.unsubUser.push(cloud.watchWhere(['notifications'], 'toRoster', ownRosterId(), onNotes, (e) => console.warn('notifications listener', e)));
  const onAcars = (changes, snap) => {
    state.acars = snap.docs.map((d) => ({ ...d.data(), id: d.id })).sort((a, b) => (a.at || 0) - (b.at || 0));
    emit('acars');
  };
  if (isStaff()) state.unsubUser.push(cloud.watchCollection(['acars'], onAcars, (e) => console.warn('acars listener', e)));
  else state.unsubUser.push(cloud.watchWhere(['acars'], 'rosterId', ownRosterId(), onAcars, (e) => console.warn('acars listener', e)));
  if (isStaff()) {
    state.unsubUser.push(cloud.watchWhere(['reports'], 'status', 'submitted', (changes, snap) => {
      state.pendingReports = snap.docs.map((d) => ({ ...d.data(), id: d.id })).sort((a, b) => (a.submittedAt || 0) - (b.submittedAt || 0));
      emit('reports');
    }, (e) => console.warn('reports listener', e)));
  }

  if (isStaff()) {
    state.unsubUser.push(cloud.watchCollection(['rosters'], (changes, snap) => {
      state.rosters = snap.docs.map((d) => {
        const r = d.data();
        return { id: d.id, username: r.username || '', displayName: r.displayName || r.username || '', pilotName: r.settings?.pilotName || '' };
      }).sort((a, b) => (a.pilotName || a.displayName).localeCompare(b.pilotName || b.displayName));
      emit('rosters');
    }, (e) => console.warn('rosters listener', e)));
  }
  emit('session');
}

export function endSession() {
  closeRoster();
  state.unsubUser.forEach((u) => u());
  state.unsubUser = [];
  state.user = null;
  state.rosters = [];
  state.airlines = [];
  state.aircraft = [];
  state.defects = [];
  state.planning = {};
  state.notifications = [];
  state.pendingReports = [];
  state.acars = [];
  state.loaded = new Set();
  migrated = false;
}

// ---------------------------------------------------------------- roster loading

function closeRoster() {
  state.unsubRoster.forEach((u) => u());
  state.unsubRoster = [];
  clearTimeout(state.rebuildTimer);
  state.rosterId = null;
  state.roster = null;
  state.flights = new Map();
  state.duties = new Map();
  state.reports = new Map();
  state.data = null;
}

function parseItem(d) {
  try { return JSON.parse(d.json); } catch { return null; }
}

function buildSettings() {
  return { ...DEFAULT_SETTINGS, ...(state.roster?.settings || {}), ...pickPrefs(state.user?.prefs) };
}

function sortedFlights() {
  return [...state.flights.values()].sort((a, b) => String(a.schedOut).localeCompare(String(b.schedOut)));
}
function sortedDuties() {
  return [...state.duties.values()].sort((a, b) => dutySortKey(a).localeCompare(dutySortKey(b)));
}

function rebuild() {
  if (!state.rosterId) return;
  state.data = { settings: buildSettings(), flights: sortedFlights(), duties: sortedDuties() };
}

function scheduleRebuild() {
  clearTimeout(state.rebuildTimer);
  state.rebuildTimer = setTimeout(() => {
    if (!state.data) return;
    rebuild();
    emit('change');
  }, 40);
}

/**
 * Opens a roster and keeps it in sync. Resolves when the first data arrived.
 * @param {string|null} rid  roster id (= the pilot's uid); null closes the roster
 */
export function openRoster(rid) {
  closeRoster();
  if (!rid) { emit('roster'); return Promise.resolve(); }
  state.rosterId = rid;
  return new Promise((resolve) => {
    const seen = new Set();
    let done = false;
    const ready = (part) => {
      seen.add(part);
      if (done || seen.size < (isStaff() ? 5 : 3) || state.rosterId !== rid) return;
      done = true;
      rebuild();
      emit('roster');
      resolve();
    };
    const fail = (part) => (e) => {
      console.warn(`roster ${part} listener`, e);
      if (e.code === 'permission-denied' && !done) {
        done = true;
        closeRoster();
        emit('roster-error', cloud.errorText(e));
        resolve();
      }
    };
    state.unsubRoster.push(cloud.watchDoc(['rosters', rid], (r) => {
      if (state.rosterId !== rid) return;
      state.roster = r || { settings: {} };
      if (state.data) { state.data.settings = buildSettings(); scheduleRebuild(); }
      ready('roster');
    }, fail('doc')));
    // live items; OCC also sees the unpublished drafts (planFlights / planDuties), marked _draft
    const parts = [['flights', 'flights', false], ['duties', 'duties', false]];
    if (isStaff()) parts.push(['planFlights', 'flights', true], ['planDuties', 'duties', true]);
    for (const [part, map, draft] of parts) {
      state.unsubRoster.push(cloud.watchCollection(['rosters', rid, part], (changes) => {
        if (state.rosterId !== rid) return;
        const m = state[map];
        for (const c of changes) {
          if (c.type === 'removed') {
            // a published draft becomes a live item with the same id: remove only the copy that went away
            if (!!m.get(c.id)?._draft === draft) m.delete(c.id);
          } else {
            const item = parseItem(c.data);
            if (!item) continue;
            if (draft) item._draft = true; else delete item._draft;
            if (draft && m.has(c.id) && !m.get(c.id)._draft) continue; // live copy wins
            m.set(c.id, item);
          }
        }
        if (state.data) scheduleRebuild();
        ready(part);
      }, fail(part)));
    }
    state.unsubRoster.push(cloud.watchWhere(['reports'], 'rosterId', rid, (changes) => {
      if (state.rosterId !== rid) return;
      for (const c of changes) {
        if (c.type === 'removed') state.reports.delete(c.data.flightId);
        else state.reports.set(c.data.flightId, { ...c.data, id: c.id });
      }
      if (state.data) scheduleRebuild();
      emit('reports');
    }, (e) => console.warn('reports listener', e)));
  });
}

// ---------------------------------------------------------------- changes → cloud

function jsonMap(list) {
  return new Map(list.map((x) => [x.id, JSON.stringify(x)]));
}

const PLAN_PART = { flights: 'planFlights', duties: 'planDuties' };
export const itemMonth = (x) => String(x?.schedOut || x?.start || x?.dateFrom || '').slice(0, 7);

/** OCC editing someone else's roster in a month that is being planned: new items become drafts. */
function newItemIsDraft(x) {
  return isStaff() && state.rosterId !== ownRosterId() && monthStatus(itemMonth(x)) === 'planning';
}

function itemOps(part, before, after, ops, changes) {
  const uid = state.user.uid;
  const ids = new Set();
  for (const x of after) {
    if (!x || !x.id) continue;
    ids.add(x.id);
    const old = before.get(x.id);
    if (!old) { if (newItemIsDraft(x)) x._draft = true; else delete x._draft; }
    const json = JSON.stringify(x);
    if (old !== json) {
      const { _draft, ...item } = x;
      ops.push({
        type: 'set',
        path: ['rosters', state.rosterId, _draft ? PLAN_PART[part] : part, x.id],
        data: { json: JSON.stringify(item), sortKey: String(x.schedOut || x.start || x.dateFrom || ''), updatedAt: cloud.serverTime(), updatedBy: uid },
      });
      if (!_draft) changes.push({ part, before: old ? JSON.parse(old) : null, after: x });
    }
  }
  for (const [id, old] of before) {
    if (ids.has(id)) continue;
    const x = JSON.parse(old);
    ops.push({ type: 'delete', path: ['rosters', state.rosterId, x._draft ? PLAN_PART[part] : part, id] });
    if (!x._draft) changes.push({ part, before: x, after: null });
  }
}

function settingsOps(before, after, ops) {
  const rosterPatch = {};
  const prefPatch = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[k]) === JSON.stringify(after[k])) continue;
    (isPref(k) ? prefPatch : rosterPatch)[k] = after[k] ?? null;
  }
  if (Object.keys(rosterPatch).length) {
    if (canEditRosterSettings()) {
      state.roster = { ...state.roster, settings: { ...(state.roster?.settings || {}), ...rosterPatch } };
      ops.push({ type: 'update', path: ['rosters', state.rosterId], data: Object.fromEntries(Object.entries(rosterPatch).map(([k, v]) => [`settings.${k}`, v])) });
    } else {
      // OCC may not change the pilot's settings: undo locally
      for (const k of Object.keys(rosterPatch)) after[k] = before[k];
    }
  }
  if (Object.keys(prefPatch).length) prefOps(prefPatch, ops);
}

function prefOps(patch, ops) {
  state.user.prefs = { ...state.user.prefs, ...patch };
  ops.push({ type: 'update', path: ['users', state.user.uid], data: Object.fromEntries(Object.entries(patch).map(([k, v]) => [`prefs.${k}`, v])) });
}

function send(ops) {
  if (!ops.length) return;
  cloud.commit(ops).catch((e) => emit('save-error', cloud.errorText(e)));
}

/** Changes the open roster (and/or settings) and syncs the difference. */
export function update(mutator, { silent = false } = {}) {
  if (!state.data) return;
  const beforeF = jsonMap(state.data.flights);
  const beforeD = jsonMap(state.data.duties);
  const beforeS = structuredClone(state.data.settings);
  mutator(state.data);
  const ops = [];
  const changes = [];
  itemOps('flights', beforeF, state.data.flights, ops, changes);
  itemOps('duties', beforeD, state.data.duties, ops, changes);
  if (changes.length && isStaff() && state.rosterId !== ownRosterId()) queueScheduleNotice(state.rosterId, changes);
  settingsOps(beforeS, state.data.settings, ops);
  state.flights = new Map(state.data.flights.map((x) => [x.id, x]));
  state.duties = new Map(state.data.duties.map((x) => [x.id, x]));
  state.data.flights = sortedFlights();
  state.data.duties = sortedDuties();
  if (!silent) emit('change');
  send(ops);
}

/** Saves one setting; personal display settings work even when no roster is open. */
export function saveSetting(key, value) {
  if (state.data) {
    update((d) => { d.settings[key] = value; }, { silent: true });
  } else if (isPref(key) && state.user) {
    const ops = [];
    prefOps({ [key]: value }, ops);
    send(ops);
  }
}

/** Resolves once local changes reached the server (or after a timeout). */
export function flush() { return cloud.waitForSync(3000); }

// ---------------------------------------------------------------- legacy (desktop 1.x) local roster

/** The roster stored on this computer by CrewRoster 1.x, or null (only available in the desktop app). */
export async function fetchLegacyVault() {
  try {
    const res = await fetch('api/vault', { cache: 'no-store' });
    if (res.status !== 200) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** Opens a 1.x vault; throws WRONG_PASSWORD. */
export async function openLegacyVault(vault, password) {
  if (!vault.encrypted) return vault.data;
  return (await vaultCrypto.open(vault, password)).data;
}

// ---------------------------------------------------------------- flights

export function newId() {
  return 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function flights() { return state.data ? state.data.flights : []; }
export function getFlight(id) { return flights().find((f) => f.id === id); }

export function saveFlight(flight) {
  update((d) => {
    flight.updatedAt = new Date().toISOString();
    flight.updatedBy = state.user?.username || '';
    const i = d.flights.findIndex((f) => f.id === flight.id);
    if (i >= 0) d.flights[i] = flight;
    else {
      flight.createdAt = flight.createdAt || flight.updatedAt;
      d.flights.push(flight);
    }
  });
}

export function saveFlights(list) {
  update((d) => {
    const now = new Date().toISOString();
    for (const f of list) {
      f.createdAt = f.createdAt || now;
      f.updatedAt = now;
      f.updatedBy = state.user?.username || '';
      d.flights.push(f);
    }
  });
}

/** Replace several existing flights in one change (e.g. a whole duty block moved at once). */
export function updateFlights(list) {
  update((d) => {
    const now = new Date().toISOString();
    for (const f of list) {
      const i = d.flights.findIndex((x) => x.id === f.id);
      if (i < 0) continue;
      f.updatedAt = now;
      f.updatedBy = state.user?.username || '';
      d.flights[i] = f;
    }
  });
}

export function deleteFlight(id) {
  update((d) => { d.flights = d.flights.filter((f) => f.id !== id); });
}

// ---------------------------------------------------------------- duties (OFF, HP, SICK, STBY, RSVR)
// All-day duty:  { id, code, dateFrom:'YYYY-MM-DD', dateTo:'YYYY-MM-DD', notes }
// Timed duty:    { id, code, start:ISO, end:ISO, location, notes }

export function duties() { return state.data ? state.data.duties : []; }
export function getDuty(id) { return duties().find((x) => x.id === id); }

function dutySortKey(x) { return x.start || x.dateFrom || ''; }

export function saveDuty(duty) {
  saveDuties([duty]);
}

/** Inserts or replaces several duties in one change. */
export function saveDuties(list, { replaceIds = [] } = {}) {
  update((d) => {
    const now = new Date().toISOString();
    if (replaceIds.length) d.duties = d.duties.filter((x) => !replaceIds.includes(x.id));
    for (const duty of list) {
      duty.updatedAt = now;
      const i = d.duties.findIndex((x) => x.id === duty.id);
      if (i >= 0) d.duties[i] = duty;
      else { duty.createdAt = duty.createdAt || now; d.duties.push(duty); }
    }
  });
}

export function deleteDuty(id) {
  update((d) => { d.duties = d.duties.filter((x) => x.id !== id); });
}

/** Duties touching a calendar day (key 'YYYY-MM-DD' in display time). */
export function dutiesOnDay(key) {
  const [ds, de] = dayRange(key).map((t) => t.getTime());
  return duties().filter((x) => (x.dateFrom
    ? x.dateFrom <= key && key <= x.dateTo
    : new Date(x.start).getTime() < de && new Date(x.end).getTime() > ds));
}

/** Number of calendar days an all-day duty covers inside [from, to) day keys. */
export function dutyDaysIn(x, from, to) {
  if (!x.dateFrom) return 0;
  const a = x.dateFrom > from ? x.dateFrom : from;
  const lastIncl = x.dateTo;
  let n = 0;
  for (let k = a; k <= lastIncl && k < to; k = nextKey(k)) n++;
  return n;
}
function nextKey(k) {
  const d = new Date(Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10) + 1));
  return d.toISOString().slice(0, 10);
}

/** Deadhead crew (DHC): the crew travels as passengers – nothing to log or report. */
export function isDeadhead(f) { return !!f?.deadhead; }

/** Where the flight actually ended: the diversion airport, or the planned destination. */
export function arrivalAirport(f) { return f?.diversion?.airport?.icao ? f.diversion.airport : f?.destination; }

export const DIVERSION_REASONS = ['Weather', 'Technical', 'Medical', 'Fuel', 'ATC / airport closed', 'Security', 'Other'];

/** scheduled | enroute | completed | cancelled | overdue */
export function flightStatus(f, now = Date.now()) {
  if (f.cancelled) return 'cancelled';
  if (f.deadhead) {
    // positioning flights complete on schedule – there are no times to log
    if (f.schedIn && new Date(f.schedIn).getTime() < now) return 'completed';
    if (f.schedOut && new Date(f.schedOut).getTime() < now) return 'enroute';
    return 'scheduled';
  }
  if (f.actualIn || f.actualOn) return 'completed';
  if (f.actualOut || f.actualOff) return 'enroute';
  if (f.schedIn && new Date(f.schedIn).getTime() < now) return 'overdue';
  return 'scheduled';
}

export function blockMinutes(f) {
  const b = diffMin(f.actualOut, f.actualIn);
  if (b != null && b >= 0) return b;
  const fl = diffMin(f.actualOff, f.actualOn);
  return fl != null && fl >= 0 ? fl : null;
}

export function flightMinutes(f) {
  const fl = diffMin(f.actualOff, f.actualOn);
  if (fl != null && fl >= 0) return fl;
  const b = diffMin(f.actualOut, f.actualIn);
  return b != null && b >= 0 ? b : null;
}

export function schedBlockMinutes(f) {
  return diffMin(f.schedOut, f.schedIn);
}

export function distanceNm(f) {
  if (f.diversion?.airport?.icao) return gcDistanceNm(f.origin, f.diversion.airport);
  if (f.distanceNm) return f.distanceNm;
  return gcDistanceNm(f.origin, f.destination);
}

export function routeLabel(f) {
  return `${f.origin?.icao || '????'} → ${f.destination?.icao || '????'}${f.diversion?.airport?.icao ? ` (diverted to ${f.diversion.airport.icao})` : ''}`;
}

// ---------------------------------------------------------------- airlines & fleet database

/** Networks a flight can be flown on. */
export const NETWORKS = ['VATSIM', 'OFFLINE'];

/** The network of a flight; flights logged before the field existed are read from their remarks. */
export function flightNetwork(f) {
  if (NETWORKS.includes(f?.network)) return f.network;
  if (/vatsim/i.test(f?.logRemarks || '')) return 'VATSIM';
  if (/offline/i.test(f?.logRemarks || '')) return 'OFFLINE';
  return '';
}

/** All airlines of the fleet database, sorted by IATA code. */
export function airlines() { return state.airlines; }
export function airline(iata) { return state.airlines.find((a) => a.iata === iata) || null; }
/** May the signed-in user change the fleet database? */
export function canEditFleet() { return isStaff(); }

/** The airline a flight number belongs to (ICAO prefix "LOT281" or IATA prefix "LO281"), or null. */
export function matchAirline(flightNumber) {
  const fn = String(flightNumber || '').toUpperCase().replace(/\s+/g, '');
  const hit = (code) => code && fn.startsWith(code) && /^\d/.test(fn.slice(code.length));
  return state.airlines.find((a) => hit(a.icao)) || state.airlines.find((a) => hit(a.iata)) || null;
}

/** The airline of a flight: chosen in the flight, else recognised from its flight number. */
export function flightAirline(f) {
  return (f?.airline && airline(f.airline)) || matchAirline(f?.flightNumber) || null;
}

/** Airlines of the open roster's pilot first, then the rest. */
export function airlinesForRoster() {
  const mine = new Set(settings().airlines || []);
  return {
    mine: state.airlines.filter((a) => mine.has(a.iata)),
    other: state.airlines.filter((a) => !mine.has(a.iata)),
  };
}

export async function saveAirline(a) {
  await cloud.commit([{
    type: 'set',
    path: ['airlines', a.iata],
    data: { iata: a.iata, icao: a.icao || '', name: a.name || '', callsign: a.callsign || '', fleet: [], updatedAt: cloud.serverTime(), updatedBy: state.user.uid },
  }]);
}

export async function deleteAirline(iata) {
  await cloud.commit([{ type: 'delete', path: ['airlines', iata] }]);
}

// ---------------------------------------------------------------- aircraft (shared by airlines)

const nowMs = () => Date.now();
const me = () => state.user?.username || '';

/** All aircraft, sorted by type and registration. */
export function aircraft() { return state.aircraft; }
export function aircraftByReg(reg) { return state.aircraft.find((a) => a.reg === String(reg || '').toUpperCase()) || null; }
/** Aircraft flown by an airline (an aircraft can belong to several airlines). */
export function aircraftForAirline(iata) { return state.aircraft.filter((a) => a.airlines.includes(iata)); }
/** 'ok' | 'aog' | 'out' (withdrawn from service). */
export function aircraftState(a) { return !a ? '' : a.inService === false ? 'out' : a.status === 'aog' ? 'aog' : 'ok'; }

export async function saveAircraft(a) {
  await cloud.commit([{
    type: 'set',
    path: ['aircraft', a.reg],
    data: {
      reg: a.reg, type: a.type, name: a.name || '', airlines: a.airlines || [], inService: a.inService !== false,
      status: a.status === 'aog' ? 'aog' : 'ok', statusNote: a.statusNote || '', statusAt: a.statusAt || 0, statusBy: a.statusBy || '',
      updatedAt: cloud.serverTime(), updatedBy: state.user.uid,
    },
  }]);
}

export async function deleteAircraft(reg) { await cloud.commit([{ type: 'delete', path: ['aircraft', reg] }]); }

/** OCC: AOG / back to serviceable / out of service. */
export async function setAircraftStatus(reg, { status, inService, note = '' }) {
  const a = aircraftByReg(reg);
  if (!a) return;
  const data = { statusNote: note, statusAt: nowMs(), statusBy: me(), updatedAt: cloud.serverTime(), updatedBy: state.user.uid };
  if (status) data.status = status;
  if (inService != null) data.inService = inService;
  await cloud.commit([{ type: 'update', path: ['aircraft', reg], data }]);
}

let migrated = false;
/** Fleet lists stored inside airline documents (first fleet version) move to the shared aircraft list. */
function migrateAirlineFleets() {
  if (migrated || !isStaff() || !state.loaded.has('airlines') || !state.loaded.has('aircraft')) return;
  const withFleet = state.airlines.filter((a) => a.fleet.length);
  if (!withFleet.length) { migrated = true; return; }
  migrated = true;
  const byReg = new Map(state.aircraft.map((a) => [a.reg, structuredClone(a)]));
  for (const al of withFleet) {
    for (const x of al.fleet) {
      if (!x.reg) continue;
      const cur = byReg.get(x.reg) || { reg: x.reg, type: x.type, name: x.name || '', airlines: [], inService: x.active !== false, status: 'ok' };
      if (!cur.airlines.includes(al.iata)) cur.airlines.push(al.iata);
      byReg.set(x.reg, cur);
    }
  }
  const ops = [...byReg.values()].map((a) => ({
    type: 'set', path: ['aircraft', a.reg],
    data: { reg: a.reg, type: a.type, name: a.name || '', airlines: a.airlines, inService: a.inService !== false, status: a.status || 'ok', statusNote: a.statusNote || '', statusAt: a.statusAt || 0, statusBy: a.statusBy || '', updatedAt: cloud.serverTime(), updatedBy: state.user.uid },
  }));
  for (const al of withFleet) ops.push({ type: 'update', path: ['airlines', al.iata], data: { fleet: [], updatedAt: cloud.serverTime(), updatedBy: state.user.uid } });
  cloud.commit(ops).catch((e) => console.warn('fleet migration', e));
}

// ---------------------------------------------------------------- defects (ATA 100)

export function defects() { return state.defects; }
export function openDefects(reg) { return state.defects.filter((d) => d.status === 'open' && (!reg || d.reg === reg)); }

/** Pilot (or OCC) reports a defect; OCC is notified. */
export async function reportDefect({ reg, ata, section = '', description, flight = null }) {
  const id = newId();
  const a = aircraftByReg(reg);
  const who = rosterPilotName() || me();
  const defect = {
    reg, type: a?.type || flight?.aircraftType || '', ata, section, description, status: 'open',
    reportedBy: state.user.uid, reporterName: who, username: me(), rosterId: state.rosterId || '',
    flightId: flight?.id || '', flightNumber: flight?.flightNumber || '', at: nowMs(),
  };
  const ops = [{ type: 'set', path: ['defects', id], data: defect }];
  ops.push(noteOp({
    toRole: 'staff', type: 'defect',
    title: `Defect reported: ${reg} – ATA ${ata}`,
    body: `${description}${flight ? ` (${flight.flightNumber} ${routeLabel(flight)})` : ''} – reported by ${who}`,
    link: { view: 'fleet', reg, defectId: id },
  }));
  await cloud.commit(ops);
  return id;
}

/** OCC: closes (or reopens) a defect with a comment. */
export async function updateDefect(id, { status, comment = '' }) {
  await cloud.commit([{ type: 'update', path: ['defects', id], data: { status, occComment: comment, closedAt: status === 'closed' ? nowMs() : 0, closedBy: status === 'closed' ? me() : '' } }]);
}

// ---------------------------------------------------------------- notifications

export function notifications() { return state.notifications; }
export function isUnread(n) { return isStaff() ? !n.readBy?.[state.user.uid] : !n.read; }
export function unreadCount() { return state.notifications.filter(isUnread).length; }

function noteOp({ toRole = null, toRoster = null, type, title, body = '', link = {} }) {
  const data = { type, title, body, link, by: state.user.uid, byName: me(), at: nowMs() };
  if (toRole) { data.toRole = toRole; data.readBy = {}; } else { data.toRoster = toRoster; data.read = false; }
  return { type: 'set', path: ['notifications', newId()], data };
}

export function markNotificationsRead(list = state.notifications) {
  const ops = list.filter(isUnread).map((n) => (isStaff()
    ? { type: 'update', path: ['notifications', n.id], data: { [`readBy.${state.user.uid}`]: true } }
    : { type: 'update', path: ['notifications', n.id], data: { read: true } }));
  send(ops);
}

function rosterPilotName(roster = state.roster) {
  return roster?.settings?.pilotName || roster?.displayName || roster?.username || '';
}

function fmtUtc(iso, withTime = true) {
  if (!iso) return '';
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' });
  return withTime ? `${date} ${d.toISOString().slice(11, 16)}Z` : date;
}

function itemText(part, x) {
  if (part === 'flights') return `${x.flightNumber || 'Flight'} ${routeLabel(x)} ${fmtUtc(x.schedOut)}${x.cancelled ? ' (cancelled)' : ''}`;
  return `${x.code} ${x.dateFrom ? fmtUtc(x.dateFrom + 'T00:00:00Z', false) + (x.dateTo && x.dateTo !== x.dateFrom ? '–' + fmtUtc(x.dateTo + 'T00:00:00Z', false) : '') : fmtUtc(x.start)}`;
}

const SCHEDULE_KEYS = ['flightNumber', 'schedOut', 'schedIn', 'aircraftType', 'registration', 'cancelled', 'airline'];
function scheduleChanged(part, a, b) {
  if (part === 'duties') return true;
  const pick = (x) => JSON.stringify([...SCHEDULE_KEYS.map((k) => x[k] ?? null), x.origin?.icao, x.destination?.icao]);
  return pick(a) !== pick(b);
}

const pendingNotices = new Map(); // rosterId -> { lines, timer, pilot }
/** OCC changed a published roster: tell the pilot (changes made within a few seconds are combined). */
function queueScheduleNotice(rid, changes) {
  const lines = [];
  for (const c of changes) {
    if (c.before && c.after && !scheduleChanged(c.part, c.before, c.after)) continue;
    if (!c.before) lines.push(`Added: ${itemText(c.part, c.after)}`);
    else if (!c.after) lines.push(`Removed: ${itemText(c.part, c.before)}`);
    else lines.push(`Changed: ${itemText(c.part, c.after)}`);
  }
  if (!lines.length) return;
  const cur = pendingNotices.get(rid) || { lines: [] };
  cur.lines.push(...lines);
  const first = changes.find((c) => c.after || c.before);
  if (!cur.month && first) cur.month = itemMonth(first.after || first.before);
  clearTimeout(cur.timer);
  cur.timer = setTimeout(() => flushScheduleNotice(rid), 4000);
  pendingNotices.set(rid, cur);
}

function flushScheduleNotice(rid) {
  const cur = pendingNotices.get(rid);
  pendingNotices.delete(rid);
  if (!cur?.lines.length || !state.user) return;
  const uniq = [...new Set(cur.lines)];
  send([noteOp({
    toRoster: rid, type: 'schedule',
    title: `Your roster was changed by OCC (${uniq.length} change${uniq.length === 1 ? '' : 's'})`,
    body: uniq.slice(0, 12).join('\n') + (uniq.length > 12 ? `\n… and ${uniq.length - 12} more` : ''),
    link: { view: 'calendar', rosterId: rid, month: cur.month || '' },
  })]);
}
window.addEventListener('beforeunload', () => { for (const rid of [...pendingNotices.keys()]) flushScheduleNotice(rid); });

/** The pilot reported (or changed) a diversion: OCC is told. */
export function notifyDiversion(f) {
  const d = f.diversion;
  if (!d?.airport?.icao || !state.user) return;
  const who = rosterPilotName() || me();
  send([noteOp({
    toRole: 'staff', type: 'diversion',
    title: `Diversion: ${f.flightNumber || 'Flight'} ${f.origin?.icao || ''}–${f.destination?.icao || ''} diverted to ${d.airport.icao}`,
    body: `${d.reason || 'Reason not given'}${d.note ? ' – ' + d.note : ''} · ${who} · ${fmtUtc(f.schedOut, false)}`,
    link: { view: 'flight', rosterId: state.rosterId, flightId: f.id },
  })]);
}

// ---------------------------------------------------------------- monthly planning (OCC)

/** '' (normal, live), 'planning' (OCC prepares it; new items are drafts) or 'published'. */
export function monthStatus(month) { return state.planning[month]?.status || ''; }
export function planningMonths() { return state.planning; }

export async function startPlanning(month) {
  await cloud.commit([{ type: 'set', path: ['planning', month], data: { month, status: 'planning', startedAt: nowMs(), startedBy: me(), publishedAt: state.planning[month]?.publishedAt || 0, publishedBy: state.planning[month]?.publishedBy || '' } }]);
}

/** Drafts of a month in every roster: [{ rid, roster, flights:[docs], duties:[docs] }]. */
export async function monthDrafts(month) {
  const out = [];
  for (const r of state.rosters) {
    const [fl, du] = await Promise.all([cloud.readCollection(['rosters', r.id, 'planFlights']), cloud.readCollection(['rosters', r.id, 'planDuties'])]);
    const inMonth = (list) => list.filter((d) => String(d.data.sortKey || '').slice(0, 7) === month);
    const flights = inMonth(fl), duties = inMonth(du);
    if (flights.length || duties.length) out.push({ rid: r.id, roster: r, flights, duties });
  }
  return out;
}

/** Moves the month's drafts into the pilots' rosters, marks the month published and notifies each pilot. */
export async function publishMonth(month, label) {
  const drafts = await monthDrafts(month);
  const ops = [];
  for (const d of drafts) {
    for (const [list, live, plan] of [[d.flights, 'flights', 'planFlights'], [d.duties, 'duties', 'planDuties']]) {
      for (const doc of list) {
        ops.push({ type: 'set', path: ['rosters', d.rid, live, doc.id], data: { ...doc.data, updatedAt: cloud.serverTime(), updatedBy: state.user.uid } });
        ops.push({ type: 'delete', path: ['rosters', d.rid, plan, doc.id] });
      }
    }
    const parts = [d.flights.length && `${d.flights.length} flight${d.flights.length === 1 ? '' : 's'}`, d.duties.length && `${d.duties.length} dut${d.duties.length === 1 ? 'y' : 'ies'}`].filter(Boolean).join(' and ');
    ops.push(noteOp({ toRoster: d.rid, type: 'published', title: `Your roster for ${label} is published`, body: `OCC published ${parts}.`, link: { view: 'calendar', rosterId: d.rid, month } }));
  }
  ops.push({ type: 'update', path: ['planning', month], data: { status: 'published', publishedAt: nowMs(), publishedBy: me() } });
  await cloud.commit(ops);
  return drafts;
}

// ---------------------------------------------------------------- flight reports (pilot → OCC review)

export function reportFor(flightId) { return state.reports.get(flightId) || null; }
export function pendingReports() { return state.pendingReports; }

/** Pilot submits (or, after a rejection, resubmits with an explanation) the report of a flown flight. */
export async function submitReport(f, pilotComment = '') {
  const rid = state.rosterId;
  const cur = reportFor(f.id);
  const who = rosterPilotName() || me();
  const entry = { at: nowMs(), by: who, action: cur ? 'resubmitted' : 'submitted', comment: pilotComment };
  const data = {
    rosterId: rid, flightId: f.id, flightNumber: f.flightNumber || '', route: routeLabel(f), date: f.schedOut,
    pilotName: who, username: state.roster?.username || me(), status: 'submitted', pilotComment,
    occComment: cur?.occComment || '', submittedAt: nowMs(), reviewedAt: cur?.reviewedAt || 0, reviewedBy: cur?.reviewedBy || '',
    history: [...(cur?.history || []), entry],
  };
  await cloud.commit([
    { type: 'set', path: ['reports', `${rid}_${f.id}`], data },
    noteOp({
      toRole: 'staff', type: 'report',
      title: `Flight report ${cur ? 'resubmitted' : 'submitted'}: ${f.flightNumber} ${routeLabel(f)}`,
      body: `${who} · ${fmtUtc(f.schedOut, false)}${pilotComment ? ` – "${pilotComment}"` : ''}`,
      link: { view: 'flight', rosterId: rid, flightId: f.id },
    }),
  ]);
}

/** OCC accepts or rejects a report; the pilot is notified. */
export async function reviewReport(rep, decision, comment = '') {
  const entry = { at: nowMs(), by: me(), action: decision, comment };
  await cloud.commit([
    { type: 'update', path: ['reports', rep.id], data: { status: decision, occComment: comment, reviewedAt: nowMs(), reviewedBy: me(), history: [...(rep.history || []), entry] } },
    noteOp({
      toRoster: rep.rosterId, type: decision === 'accepted' ? 'report-accepted' : 'report-rejected',
      title: decision === 'accepted' ? `Flight report accepted: ${rep.flightNumber} ${rep.route}` : `Flight report rejected: ${rep.flightNumber} ${rep.route} – explanation needed`,
      body: comment || (decision === 'accepted' ? 'Accepted by OCC.' : ''),
      link: { view: 'flight', rosterId: rep.rosterId, flightId: rep.flightId },
    }),
  ]);
}

// ---------------------------------------------------------------- ACARS (OCC ⇄ pilot text messages)
// acars/{id}: { rosterId, dir: 'up' (OCC → pilot) | 'down' (pilot → OCC), text, priority: 'normal'|'urgent',
//   flightId, flightNumber, by, byName, at, read/readAt (uplink, set by the pilot), response/responseAt
//   (WILCO / ROGER / UNABLE, uplink), readBy (downlink, per OCC user), respReadBy (OCC saw the response) }

export const ACARS_RESPONSES = ['WILCO', 'ROGER', 'UNABLE'];
export const ACARS_MAX = 500;

export function acarsMessages(rid = null) {
  return rid ? state.acars.filter((x) => x.rosterId === rid) : state.acars;
}

/** Unread for the signed-in user: uplinks for the pilot; downlinks and fresh responses for OCC. */
export function acarsUnread(x) {
  if (!state.user) return false;
  if (isStaff()) {
    if (x.dir === 'down') return !x.readBy?.[state.user.uid];
    return !!x.response && !x.respReadBy?.[state.user.uid];
  }
  return x.dir === 'up' && !x.read;
}
export function acarsUnreadCount(rid = null) { return acarsMessages(rid).filter(acarsUnread).length; }

export async function sendAcars({ rosterId: rid, text, flight = null, priority = 'normal' }) {
  const t = String(text || '').trim().slice(0, ACARS_MAX);
  if (!t) throw new Error('Type a message first.');
  const staff = isStaff();
  const target = staff ? rid : ownRosterId();
  if (!target) throw new Error('Choose a pilot first.');
  const data = {
    rosterId: target, dir: staff ? 'up' : 'down', text: t, priority: staff && priority === 'urgent' ? 'urgent' : 'normal',
    flightId: flight?.id || '', flightNumber: flight?.flightNumber || '',
    by: state.user.uid, byName: staff ? me() : (rosterPilotName() || me()), at: nowMs(),
  };
  if (staff) Object.assign(data, { read: false, readAt: 0, response: '', responseAt: 0, respReadBy: {} });
  else data.readBy = {};
  await cloud.commit([{ type: 'set', path: ['acars', newId()], data }]);
}

/** Pilot answers an uplink (WILCO / ROGER / UNABLE). */
export async function respondAcars(msg, response) {
  if (!ACARS_RESPONSES.includes(response) || msg.dir !== 'up' || msg.response) return;
  await cloud.commit([{ type: 'update', path: ['acars', msg.id], data: { response, responseAt: nowMs(), read: true, readAt: msg.readAt || nowMs() } }]);
}

/** Marks the given messages read for the signed-in user. */
export function markAcarsRead(list) {
  const uid = state.user?.uid;
  const ops = list.filter(acarsUnread).map((x) => {
    if (!isStaff()) return { type: 'update', path: ['acars', x.id], data: { read: true, readAt: nowMs() } };
    if (x.dir === 'down') return { type: 'update', path: ['acars', x.id], data: { [`readBy.${uid}`]: true } };
    return { type: 'update', path: ['acars', x.id], data: { [`respReadBy.${uid}`]: true } };
  });
  send(ops);
}

// ---------------------------------------------------------------- flight duty blocks
// A block is a series of flights with less than 1:30 between STA and the next STD.
// The crew checks in 1:00 before the first STD and checks out 0:15 after the last STA.

export const BLOCK_GAP_MIN = 90;
export const CHECKIN_MIN = 60;
export const CHECKOUT_MIN = 15;

const isoPlus = (iso, min) => new Date(new Date(iso).getTime() + min * 60000).toISOString();

/** Blocks of the open roster: [{ id, flights, checkIn, checkOut, turnarounds: [minutes between flight i and i+1] }]. */
export function flightBlocks(list = flights()) {
  const fl = list.filter((f) => !f.cancelled && f.schedOut && f.schedIn)
    .sort((a, b) => new Date(a.schedOut) - new Date(b.schedOut));
  const blocks = [];
  let cur = null;
  for (const f of fl) {
    const gap = cur ? (new Date(f.schedOut) - new Date(cur.flights.at(-1).schedIn)) / 60000 : Infinity;
    if (cur && gap < BLOCK_GAP_MIN) {
      cur.turnarounds.push(Math.round(gap));
      cur.flights.push(f);
    } else {
      cur = { id: f.id, flights: [f], turnarounds: [] };
      blocks.push(cur);
    }
  }
  for (const b of blocks) {
    b.checkIn = isoPlus(b.flights[0].schedOut, -CHECKIN_MIN);
    b.checkOut = isoPlus(b.flights.at(-1).schedIn, CHECKOUT_MIN);
    b.dutyMinutes = Math.round((new Date(b.checkOut) - new Date(b.checkIn)) / 60000);
  }
  return blocks;
}

/** Map flight id → { block, index } for quick lookups while rendering. */
export function flightBlockIndex(blocks = flightBlocks()) {
  const m = new Map();
  for (const b of blocks) b.flights.forEach((f, i) => m.set(f.id, { block: b, index: i }));
  return m;
}
