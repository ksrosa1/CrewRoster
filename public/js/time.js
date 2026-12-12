// Time helpers. All timestamps are stored as UTC ISO strings.
// Display can be switched between UTC (default, aviation standard) and the computer's local time.

let mode = 'utc';
export function setTimeMode(m) { mode = m === 'local' ? 'local' : 'utc'; }
export function timeMode() { return mode; }
export function tzLabel() { return mode === 'utc' ? 'UTC' : 'LT'; }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export { MONTHS, MONTHS_LONG, DAYS };

const pad = (n) => String(n).padStart(2, '0');

/** Breaks a Date into calendar parts in the current display mode. */
export function parts(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (mode === 'utc') {
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), dow: d.getUTCDay() };
  }
  return { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), dow: d.getDay() };
}

/** Builds a Date from calendar parts interpreted in the current display mode. */
export function makeDate(y, mo, d, h = 0, mi = 0) {
  return mode === 'utc' ? new Date(Date.UTC(y, mo, d, h, mi)) : new Date(y, mo, d, h, mi);
}

/** 'YYYY-MM-DD' of a timestamp in display mode. */
export function dayKey(date) {
  const p = parts(date);
  return `${p.y}-${pad(p.mo + 1)}-${pad(p.d)}`;
}

/** Calendar arithmetic on day keys (independent of time zones). */
export function keyToUTC(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
export function utcToKey(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
export function addDaysKey(key, n) {
  const d = keyToUTC(key);
  d.setUTCDate(d.getUTCDate() + n);
  return utcToKey(d);
}
export function todayKey() { return dayKey(new Date()); }
export function dowOfKey(key) { return keyToUTC(key).getUTCDay(); }

/** Start and end Date (exclusive) of a day key in display mode. */
export function dayRange(key) {
  const [y, m, d] = key.split('-').map(Number);
  return [makeDate(y, m - 1, d), makeDate(y, m - 1, d + 1)];
}

export function fmtTime(iso) {
  if (!iso) return '--:--';
  const p = parts(iso);
  return `${pad(p.h)}:${pad(p.mi)}`;
}

export function fmtDate(iso, { weekday = true, year = true } = {}) {
  if (!iso) return '';
  const p = parts(iso);
  return `${weekday ? DAYS[p.dow] + ' ' : ''}${p.d} ${MONTHS[p.mo]}${year ? ' ' + p.y : ''}`;
}

export function fmtKey(key, { weekday = true, year = true } = {}) {
  const d = keyToUTC(key);
  return `${weekday ? DAYS[d.getUTCDay()] + ' ' : ''}${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${year ? ' ' + d.getUTCFullYear() : ''}`;
}

/** minutes -> 'h:mm' */
export function fmtDur(min) {
  if (min == null || !Number.isFinite(min)) return '–';
  const sign = min < 0 ? '-' : '';
  min = Math.round(Math.abs(min));
  return `${sign}${Math.floor(min / 60)}:${pad(min % 60)}`;
}

/** minutes -> '12.5' (decimal hours) */
export function fmtHours(min, digits = 1) {
  if (!min) return '0';
  return (min / 60).toFixed(digits);
}

export function diffMin(a, b) {
  if (!a || !b) return null;
  return (new Date(b) - new Date(a)) / 60000;
}

export function toInputDate(iso) { return iso ? dayKey(iso) : ''; }
export function toInputTime(iso) { return iso ? fmtTime(iso) : ''; }

/** Combines input date 'YYYY-MM-DD' + time 'HH:MM' in display mode into an ISO string. */
export function fromInputs(dateStr, timeStr) {
  if (!dateStr || !timeStr) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  if ([y, m, d, h, mi].some((n) => !Number.isFinite(n))) return null;
  return makeDate(y, m - 1, d, h, mi).toISOString();
}

/**
 * Resolves a bare 'HH:MM' into a full timestamp close to an anchor.
 * Picks the day (anchor day -1..+2) whose candidate is nearest to `near`, and not before `notBefore`.
 */
export function resolveClockTime(timeStr, anchorIso, near, notBefore) {
  if (!timeStr || !anchorIso) return null;
  const [h, mi] = timeStr.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(mi)) return null;
  const a = parts(anchorIso);
  const target = new Date(near || anchorIso).getTime();
  const min = notBefore ? new Date(notBefore).getTime() : -Infinity;
  let best = null;
  for (let off = -1; off <= 2; off++) {
    const c = makeDate(a.y, a.mo, a.d + off, h, mi).getTime();
    if (c < min) continue;
    if (best === null || Math.abs(c - target) < Math.abs(best - target)) best = c;
  }
  if (best === null) best = makeDate(a.y, a.mo, a.d, h, mi).getTime();
  return new Date(best).toISOString();
}

/** Day offset label (e.g. '+1') of a timestamp relative to a reference day. */
export function dayOffset(iso, refIso) {
  if (!iso || !refIso) return '';
  const diff = Math.round((keyToUTC(dayKey(iso)) - keyToUTC(dayKey(refIso))) / 86400000);
  return diff === 0 ? '' : (diff > 0 ? `+${diff}` : `${diff}`);
}

/** SimBrief date format: 12DEC26 (UTC) */
export function simbriefDate(iso) {
  const d = new Date(iso);
  return `${pad(d.getUTCDate())}${MONTHS[d.getUTCMonth()].toUpperCase()}${String(d.getUTCFullYear()).slice(2)}`;
}

export function relativeFromNow(iso) {
  const min = Math.round((new Date(iso) - Date.now()) / 60000);
  const abs = Math.abs(min);
  let s;
  if (abs < 60) s = `${abs} min`;
  else if (abs < 48 * 60) s = `${Math.floor(abs / 60)} h ${abs % 60} min`;
  else s = `${Math.round(abs / 1440)} days`;
  return min >= 0 ? `in ${s}` : `${s} ago`;
}
