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
  airlines: [], // fleet database: [{ iata, icao, name, callsign, fleet: [{ reg, type, name, active }] }]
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

  state.unsubUser.push(cloud.watchCollection(['airlines'], (changes, snap) => {
    state.airlines = snap.docs.map((d) => ({ ...d.data(), iata: d.id, fleet: d.data().fleet || [] }))
      .sort((a, b) => a.iata.localeCompare(b.iata));
    emit('airlines');
  }, (e) => console.warn('airlines listener', e)));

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
      if (done || seen.size < 3 || state.rosterId !== rid) return;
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
    for (const [part, map] of [['flights', 'flights'], ['duties', 'duties']]) {
      state.unsubRoster.push(cloud.watchCollection(['rosters', rid, part], (changes) => {
        if (state.rosterId !== rid) return;
        const m = state[map];
        for (const c of changes) {
          if (c.type === 'removed') m.delete(c.id);
          else {
            const item = parseItem(c.data);
            if (item) m.set(c.id, item);
          }
        }
        if (state.data) scheduleRebuild();
        ready(part);
      }, fail(part)));
    }
  });
}

// ---------------------------------------------------------------- changes → cloud

function jsonMap(list) {
  return new Map(list.map((x) => [x.id, JSON.stringify(x)]));
}

function itemOps(part, before, after, ops) {
  const uid = state.user.uid;
  const ids = new Set();
  for (const x of after) {
    if (!x || !x.id) continue;
    ids.add(x.id);
    const json = JSON.stringify(x);
    if (before.get(x.id) !== json) {
      ops.push({
        type: 'set',
        path: ['rosters', state.rosterId, part, x.id],
        data: { json, sortKey: String(x.schedOut || x.start || x.dateFrom || ''), updatedAt: cloud.serverTime(), updatedBy: uid },
      });
    }
  }
  for (const id of before.keys()) {
    if (!ids.has(id)) ops.push({ type: 'delete', path: ['rosters', state.rosterId, part, id] });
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
  itemOps('flights', beforeF, state.data.flights, ops);
  itemOps('duties', beforeD, state.data.duties, ops);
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

/** scheduled | enroute | completed | cancelled | overdue */
export function flightStatus(f, now = Date.now()) {
  if (f.cancelled) return 'cancelled';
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
  if (f.distanceNm) return f.distanceNm;
  return gcDistanceNm(f.origin, f.destination);
}

export function routeLabel(f) {
  return `${f.origin?.icao || '????'} → ${f.destination?.icao || '????'}`;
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
    data: { iata: a.iata, icao: a.icao || '', name: a.name || '', callsign: a.callsign || '', fleet: a.fleet || [], updatedAt: cloud.serverTime(), updatedBy: state.user.uid },
  }]);
}

export async function deleteAirline(iata) {
  await cloud.commit([{ type: 'delete', path: ['airlines', iata] }]);
}
