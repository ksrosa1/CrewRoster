// ATA 100 / iSpec 2200 chapters used to classify aircraft defects.
export const ATA_CHAPTERS = [
  ['05', 'Time limits / maintenance checks'],
  ['12', 'Servicing'],
  ['21', 'Air conditioning & pressurization'],
  ['22', 'Auto flight'],
  ['23', 'Communications'],
  ['24', 'Electrical power'],
  ['25', 'Equipment / furnishings'],
  ['26', 'Fire protection'],
  ['27', 'Flight controls'],
  ['28', 'Fuel'],
  ['29', 'Hydraulic power'],
  ['30', 'Ice & rain protection'],
  ['31', 'Indicating / recording systems'],
  ['32', 'Landing gear'],
  ['33', 'Lights'],
  ['34', 'Navigation'],
  ['35', 'Oxygen'],
  ['36', 'Pneumatic'],
  ['38', 'Water / waste'],
  ['44', 'Cabin systems'],
  ['45', 'Central maintenance system'],
  ['46', 'Information systems'],
  ['47', 'Inert gas system'],
  ['49', 'Airborne auxiliary power (APU)'],
  ['51', 'Structures – general'],
  ['52', 'Doors'],
  ['53', 'Fuselage'],
  ['54', 'Nacelles / pylons'],
  ['55', 'Stabilizers'],
  ['56', 'Windows'],
  ['57', 'Wings'],
  ['61', 'Propellers'],
  ['71', 'Power plant'],
  ['72', 'Engine'],
  ['73', 'Engine fuel & control'],
  ['74', 'Ignition'],
  ['75', 'Engine air'],
  ['76', 'Engine controls'],
  ['77', 'Engine indicating'],
  ['78', 'Exhaust / thrust reverser'],
  ['79', 'Engine oil'],
  ['80', 'Starting'],
];

const TITLES = new Map(ATA_CHAPTERS);

export const ataTitle = (code) => TITLES.get(String(code)) || '';
export const ataLabel = (code) => (code ? `ATA ${code}${ataTitle(code) ? ' ' + ataTitle(code) : ''}` : '');

export function ataOptionsHtml(selected = '') {
  return `<option value="">— choose ATA chapter —</option>${ATA_CHAPTERS.map(([c, t]) =>
    `<option value="${c}" ${c === selected ? 'selected' : ''}>${c} – ${t}</option>`).join('')}`;
}
