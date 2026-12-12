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

// ATA 100 sections (second element of the reference, e.g. 32-40). Every chapter also offers "-00 General".
const SECTIONS = {
  '05': [['10', 'Time limits'], ['20', 'Scheduled maintenance checks'], ['50', 'Unscheduled checks (hard landing, lightning, bird strike…)']],
  12: [['10', 'Replenishing (fuel, oil, hydraulic fluid, water, oxygen)'], ['20', 'Scheduled servicing'], ['30', 'Unscheduled servicing']],
  21: [['10', 'Compression'], ['20', 'Distribution / recirculation'], ['30', 'Pressurization control'], ['40', 'Heating'], ['50', 'Cooling (packs)'], ['60', 'Temperature control'], ['70', 'Moisture / air contaminant control']],
  22: [['10', 'Autopilot'], ['20', 'Speed / attitude correction (yaw damper, trim)'], ['30', 'Autothrottle / autothrust'], ['40', 'System monitor'], ['50', 'Aerodynamic load alleviation']],
  23: [['10', 'Speech communications (VHF, HF)'], ['15', 'SATCOM'], ['20', 'Data transmission (ACARS, SELCAL)'], ['30', 'Passenger address & entertainment'], ['40', 'Interphone'], ['50', 'Audio integrating (audio panels)'], ['60', 'Static discharging'], ['70', 'Audio & video monitoring (CVR)'], ['80', 'Integrated automatic tuning (RMP)']],
  24: [['10', 'Generator drive (IDG / CSD)'], ['20', 'AC generation'], ['30', 'DC generation (TR, battery)'], ['40', 'External power'], ['50', 'AC load distribution'], ['60', 'DC load distribution']],
  25: [['10', 'Flight compartment (seats, equipment)'], ['20', 'Passenger compartment (seats, panels, bins)'], ['30', 'Galley'], ['40', 'Lavatories'], ['50', 'Cargo compartments'], ['60', 'Emergency equipment'], ['70', 'Accessory compartments']],
  26: [['10', 'Detection (fire, smoke, overheat)'], ['20', 'Extinguishing'], ['30', 'Explosion suppression']],
  27: [['10', 'Ailerons & tabs'], ['20', 'Rudder & tab'], ['30', 'Elevator & tab'], ['40', 'Horizontal stabilizer (pitch trim)'], ['50', 'Flaps'], ['60', 'Spoilers / speed brakes'], ['70', 'Gust lock & dampers'], ['80', 'Slats / lift augmenting'], ['90', 'Fly-by-wire computers']],
  28: [['10', 'Storage (tanks)'], ['20', 'Distribution (pumps, valves, crossfeed)'], ['30', 'Fuel dump / jettison'], ['40', 'Indicating (quantity, temperature)']],
  29: [['10', 'Main hydraulic power (pumps, reservoirs)'], ['20', 'Auxiliary hydraulic power (PTU, RAT, standby)'], ['30', 'Indicating']],
  30: [['10', 'Wing / airfoil anti-ice'], ['20', 'Engine air intakes'], ['30', 'Pitot & static'], ['40', 'Windows & windshield (heat, wipers, rain repellent)'], ['50', 'Antennas & radomes'], ['60', 'Propellers'], ['70', 'Water lines'], ['80', 'Ice detection']],
  31: [['10', 'Instrument & control panels'], ['20', 'Independent instruments (standby, clocks)'], ['30', 'Recorders (FDR, QAR)'], ['40', 'Central computers'], ['50', 'Central warning (master caution, ECAM/EICAS alerts)'], ['60', 'Central display (EFIS, ECAM/EICAS displays)']],
  32: [['10', 'Main gear & doors'], ['20', 'Nose gear & doors'], ['30', 'Extension & retraction'], ['40', 'Wheels & brakes (incl. anti-skid, autobrake)'], ['50', 'Nose wheel steering'], ['60', 'Position & warning'], ['70', 'Supplementary gear (tail skid)']],
  33: [['10', 'Flight compartment lights'], ['20', 'Passenger compartment lights'], ['30', 'Cargo & service compartment lights'], ['40', 'Exterior lights (landing, taxi, nav, strobe, beacon, logo)'], ['50', 'Emergency lighting']],
  34: [['10', 'Air data (ADC / ADIRU air data, probes)'], ['20', 'Attitude & heading (IRS, standby attitude, compass)'], ['30', 'Landing & taxi aids (ILS, MLS, marker)'], ['40', 'Independent position (weather radar, TCAS, GPWS/EGPWS, radio altimeter)'], ['50', 'Dependent position (VOR, DME, ADF, GPS, ATC transponder)'], ['60', 'Flight management (FMS / MCDU)']],
  35: [['10', 'Crew oxygen'], ['20', 'Passenger oxygen'], ['30', 'Portable oxygen']],
  36: [['10', 'Bleed air distribution'], ['20', 'Indicating (pressure, leak detection)']],
  38: [['10', 'Potable water'], ['30', 'Waste disposal (toilets)'], ['40', 'Air supply']],
  44: [['10', 'Cabin core system (CIDS, cabin intercommunication)'], ['20', 'In-flight entertainment'], ['30', 'External communication (connectivity)']],
  45: [['10', 'Central maintenance computer'], ['20', 'Fault reporting / BITE']],
  46: [['10', 'Aircraft information systems (network servers)'], ['20', 'Flight deck information (EFB)']],
  47: [['10', 'Inert gas generation (OBIGGS)'], ['20', 'Distribution'], ['40', 'Indicating']],
  49: [['10', 'APU power plant (cowling, mounts)'], ['20', 'APU engine'], ['30', 'APU fuel & control (ECB)'], ['40', 'APU ignition & starting'], ['50', 'APU air (bleed, load compressor)'], ['60', 'APU controls'], ['70', 'APU indicating'], ['80', 'APU exhaust'], ['90', 'APU oil']],
  51: [['10', 'Investigation, cleanup & aerodynamic smoothness (dents, scratches)'], ['20', 'Processes (sealing, painting)'], ['40', 'Fasteners'], ['70', 'Repairs']],
  52: [['10', 'Passenger / crew doors'], ['20', 'Emergency exits'], ['30', 'Cargo doors'], ['40', 'Service / access doors'], ['50', 'Fixed interior doors (cockpit door)'], ['70', 'Door warning'], ['80', 'Landing gear doors']],
  53: [['10', 'Forward fuselage (nose, radome area)'], ['20', 'Center fuselage'], ['30', 'Aft fuselage'], ['40', 'Tail cone'], ['50', 'Floor / belly structure']],
  54: [['10', 'Nacelle'], ['50', 'Pylon']],
  55: [['10', 'Horizontal stabilizer'], ['20', 'Elevator structure'], ['30', 'Vertical stabilizer'], ['40', 'Rudder structure']],
  56: [['10', 'Flight compartment windows / windshield'], ['20', 'Passenger compartment windows'], ['30', 'Door windows'], ['40', 'Inspection & observation windows']],
  57: [['10', 'Center wing'], ['20', 'Outer wing'], ['30', 'Wing tip / winglet'], ['40', 'Leading edge & devices'], ['50', 'Trailing edge & devices'], ['60', 'Aileron structure'], ['70', 'Spoiler structure']],
  61: [['10', 'Propeller assembly'], ['20', 'Propeller control'], ['30', 'Propeller brake'], ['40', 'Propeller indicating']],
  71: [['10', 'Cowling'], ['20', 'Engine mounts'], ['30', 'Fire seals'], ['50', 'Electrical harness'], ['60', 'Air intakes'], ['70', 'Engine drains']],
  72: [['10', 'Reduction gear / gearbox'], ['20', 'Air inlet / fan'], ['30', 'Compressor'], ['40', 'Combustion section'], ['50', 'Turbine'], ['60', 'Accessory drives']],
  73: [['10', 'Engine fuel distribution (pumps, filters)'], ['20', 'Fuel control (FADEC / EEC / FCU)'], ['30', 'Fuel indicating (flow, pressure)']],
  74: [['10', 'Ignition power supply (exciters)'], ['20', 'Ignition distribution (leads, igniters)'], ['30', 'Ignition switching']],
  75: [['10', 'Engine anti-ice'], ['20', 'Engine cooling'], ['30', 'Compressor control (bleed valves, VSV)'], ['40', 'Engine air indicating']],
  76: [['10', 'Power control (thrust levers)'], ['20', 'Emergency shutdown (fire handle)']],
  77: [['10', 'Power indicating (N1, N2, EPR, torque)'], ['20', 'Temperature (EGT / ITT)'], ['30', 'Engine analyzers'], ['40', 'Vibration monitoring']],
  78: [['10', 'Exhaust collector / nozzle'], ['20', 'Noise suppressor'], ['30', 'Thrust reverser'], ['40', 'Supplementary air']],
  79: [['10', 'Oil storage'], ['20', 'Oil distribution (pumps, filters, coolers)'], ['30', 'Oil indicating (pressure, temperature, quantity)']],
  80: [['10', 'Cranking (starter, start valve)'], ['20', 'Starting control']],
};

/** Sections of a chapter as [['32-00', 'General'], ['32-10', 'Main gear & doors'], …]. */
export function ataSections(chapter) {
  const c = String(chapter || '');
  if (!c) return [];
  return [[`${c}-00`, 'General'], ...(SECTIONS[c] || []).map(([s, t]) => [`${c}-${s}`, t])];
}

/** Options for the section list of a chapter; `selected` is a stored section text such as "32-40 Wheels & brakes". */
export function ataSectionOptionsHtml(chapter, selected = '') {
  const list = ataSections(chapter);
  if (!list.length) return '<option value="">— choose the ATA chapter first —</option>';
  return `<option value="">— choose section —</option>${list.map(([ref, t]) => {
    const v = `${ref} ${t}`;
    return `<option value="${v.replace(/"/g, '&quot;')}" ${v === selected ? 'selected' : ''}>${ref} – ${t.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</option>`;
  }).join('')}<option value="__other">Other (type it in)…</option>`;
}
