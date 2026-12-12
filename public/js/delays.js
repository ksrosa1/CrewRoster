// IATA standard delay codes (AHM 730) and helpers for logging departure delays.
import { diffMin } from './time.js';

/** Departure delays longer than this (minutes) must be explained with a delay code. */
export const DELAY_CODE_THRESHOLD = 5;

export const DELAY_GROUPS = [
  ['Airline internal', [
    ['00', '', 'Airline internal code'], ['01', '', 'Airline internal code'], ['02', '', 'Airline internal code'],
    ['03', '', 'Airline internal code'], ['04', '', 'Airline internal code'], ['05', '', 'Airline internal code'],
    ['06', 'OA', 'No gate or stand available due to own airline activity'],
    ['09', 'SG', 'Scheduled ground time below minimum ground time'],
  ]],
  ['Passengers & baggage', [
    ['11', 'PD', 'Late check-in, acceptance after deadline'],
    ['12', 'PL', 'Late check-in, congestion in check-in area'],
    ['13', 'PE', 'Check-in error, passenger and baggage'],
    ['14', 'PO', 'Oversales, booking errors'],
    ['15', 'PH', 'Boarding, discrepancies and paging, missing passenger'],
    ['16', 'PS', 'Commercial publicity, passenger convenience, VIP'],
    ['17', 'PC', 'Catering order, late or incorrect order'],
    ['18', 'PB', 'Baggage processing, sorting'],
    ['19', 'PW', 'Boarding or deboarding of passengers with reduced mobility'],
  ]],
  ['Cargo & mail', [
    ['21', 'CD', 'Cargo documentation errors'],
    ['22', 'CP', 'Late positioning of cargo'],
    ['23', 'CC', 'Late acceptance of cargo'],
    ['24', 'CI', 'Inadequate packing of cargo'],
    ['25', 'CO', 'Cargo oversales, booking errors'],
    ['26', 'CU', 'Late preparation in warehouse'],
    ['27', 'CE', 'Mail documentation, packing'],
    ['28', 'CL', 'Late positioning of mail'],
    ['29', 'CA', 'Late acceptance of mail'],
  ]],
  ['Aircraft & ramp handling', [
    ['31', 'GD', 'Aircraft documentation late or inaccurate, load sheet'],
    ['32', 'GL', 'Loading or unloading, special load, lack of loading staff'],
    ['33', 'GE', 'Loading equipment missing or broken'],
    ['34', 'GS', 'Servicing equipment missing or broken (e.g. steps)'],
    ['35', 'GC', 'Aircraft cleaning'],
    ['36', 'GF', 'Fuelling or defuelling, fuel supplier'],
    ['37', 'GB', 'Catering, late delivery or loading'],
    ['38', 'GU', 'ULD missing or unserviceable'],
    ['39', 'GT', 'Technical equipment missing or broken (e.g. pushback)'],
  ]],
  ['Technical', [
    ['41', 'TD', 'Aircraft defect'],
    ['42', 'TM', 'Scheduled maintenance, late release'],
    ['43', 'TN', 'Non-scheduled maintenance, special checks'],
    ['44', 'TS', 'Spares and maintenance equipment'],
    ['45', 'TA', 'AOG spares to be carried from another station'],
    ['46', 'TC', 'Aircraft change for technical reasons'],
    ['47', 'TL', 'No standby aircraft available for technical reasons'],
    ['48', 'TV', 'Cabin configuration or version adjustment'],
  ]],
  ['Damage & systems', [
    ['51', 'DF', 'Damage during flight operations (bird strike, lightning…)'],
    ['52', 'DG', 'Damage during ground operations'],
    ['55', 'ED', 'Departure control system failure'],
    ['56', 'EC', 'Cargo preparation system failure'],
    ['57', 'EF', 'Flight planning system failure'],
    ['58', 'EO', 'Other automated system failure'],
  ]],
  ['Flight operations & crew', [
    ['61', 'FP', 'Flight plan late or changed, flight documentation'],
    ['62', 'FF', 'Operational requirements, fuel, load alteration'],
    ['63', 'FT', 'Late crew boarding or departure procedures'],
    ['64', 'FS', 'Flight deck crew shortage, sickness, duty limits'],
    ['65', 'FR', 'Flight deck crew special request'],
    ['66', 'FL', 'Late cabin crew boarding or departure procedures'],
    ['67', 'FC', 'Cabin crew shortage, sickness, duty limits'],
    ['68', 'FA', 'Cabin crew error or special request'],
    ['69', 'FB', 'Captain request for security check'],
  ]],
  ['Weather', [
    ['71', 'WO', 'Weather at departure station'],
    ['72', 'WT', 'Weather at destination'],
    ['73', 'WR', 'Weather en route or at alternate'],
    ['75', 'WI', 'De-icing of aircraft'],
    ['76', 'WS', 'Removal of snow, ice, water or sand from airport'],
    ['77', 'WG', 'Ground handling impaired by weather'],
  ]],
  ['ATFM / ATC', [
    ['81', 'AT', 'ATFM, ATC en-route demand / capacity'],
    ['82', 'AX', 'ATFM, ATC staff or equipment en-route'],
    ['83', 'AE', 'ATFM, restriction at destination airport'],
    ['84', 'AW', 'ATFM, weather at destination'],
  ]],
  ['Airport & authorities', [
    ['85', 'AS', 'Mandatory security'],
    ['86', 'AG', 'Immigration, customs, health'],
    ['87', 'AF', 'Airport facilities, stands, ramp congestion'],
    ['88', 'AD', 'Restrictions at destination airport'],
    ['89', 'AM', 'Restrictions at departure airport, ATC start-up / pushback'],
  ]],
  ['Reactionary', [
    ['91', 'RL', 'Load connection, awaiting load from another flight'],
    ['92', 'RT', 'Through check-in error'],
    ['93', 'RA', 'Aircraft rotation, late arrival from previous sector'],
    ['94', 'RS', 'Cabin crew rotation'],
    ['95', 'RC', 'Crew rotation, awaiting crew from another flight'],
    ['96', 'RO', 'Operations control, re-routing, diversion, aircraft change'],
  ]],
  ['Miscellaneous', [
    ['97', 'MI', 'Industrial action within own airline'],
    ['98', 'MO', 'Industrial action outside own airline'],
    ['99', 'MX', 'Other reason'],
  ]],
];

export const DELAY_CODES = new Map(DELAY_GROUPS.flatMap(([group, list]) =>
  list.map(([num, alpha, text]) => [num, { num, alpha, text, group }])));

const ALPHA = new Map([...DELAY_CODES.values()].filter((c) => c.alpha).map((c) => [c.alpha, c.num]));

/** Accepts "93", "9", "RA" or "93/RA" and returns the 2-digit code, or null. */
export function normalizeDelayCode(input) {
  const s = String(input || '').trim().toUpperCase();
  if (!s) return null;
  const num = s.match(/^\d{1,2}/)?.[0];
  if (num) {
    const k = num.padStart(2, '0');
    return DELAY_CODES.has(k) ? k : null;
  }
  return ALPHA.get(s.slice(0, 2)) || null;
}

export function delayLabel(code) {
  const c = DELAY_CODES.get(code);
  return c ? `${c.num}${c.alpha ? '/' + c.alpha : ''}` : code;
}

export function delayDescription(code) {
  return DELAY_CODES.get(code)?.text || 'Unknown code';
}

/** Departure delay in whole minutes (off-block vs STD), or null when not yet off-block. */
export function departureDelay(f) {
  const d = diffMin(f.schedOut, f.actualOut);
  return d == null ? null : Math.round(d);
}

/** True when the flight's departure delay needs a delay code. */
export function delayCodeRequired(f) {
  const d = departureDelay(f);
  return d != null && d > DELAY_CODE_THRESHOLD && !f.cancelled;
}

/** Valid delay entries of a flight. */
export function flightDelays(f) {
  return (f.delays || []).filter((x) => DELAY_CODES.has(x.code));
}

/** Returns an error message when the flight's delay codes are missing or inconsistent, else ''. */
export function delayCodeProblem(f) {
  if (!delayCodeRequired(f)) return '';
  const list = flightDelays(f);
  const total = departureDelay(f);
  if (!list.length) return `Departure was ${total} min late – enter a delay code.`;
  if (list.some((x) => !(x.min > 0))) return 'Enter the minutes for each delay code.';
  const sum = list.reduce((s, x) => s + x.min, 0);
  if (sum !== total) return `Delay code minutes add up to ${sum} min, but the departure delay is ${total} min.`;
  return '';
}

/** Datalist options for code inputs. */
export function delayDatalistHtml(id) {
  return `<datalist id="${id}">${[...DELAY_CODES.values()].map((c) =>
    `<option value="${c.num}${c.alpha ? '/' + c.alpha : ''}">${c.text}</option>`).join('')}</datalist>`;
}
