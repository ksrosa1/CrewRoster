// Route map of planned (and optionally completed) flights, drawn with Leaflet.
/* global L */
import * as store from './store.js';
import { esc, statusBadge, $, $$ } from './ui.js';
import { fmtTime, fmtDate, tzLabel, dayKey, todayKey, addDaysKey } from './time.js';
import { gcPath, hasCoords, unwrap } from './geo.js';
import { openFlightDetails } from './flightEditor.js';

/* global protomapsL */
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const PM_ATTR = '<a href="https://protomaps.com">Protomaps</a> ' + OSM_ATTR;

export const MAP_STYLES = {
  osm: 'OpenStreetMap',
  'osm-dark': 'OpenStreetMap (dark)',
  'pm-light': 'Protomaps light',
  'pm-dark': 'Protomaps dark',
};

/** Normalises old/unknown style names. */
export function mapStyle(s) {
  return MAP_STYLES[s] ? s : 'osm';
}

// Built-in Protomaps API key (hosted tile API, accepts requests from localhost)
const PROTOMAPS_KEY = '908ac15ea422eae6';

function protomapsUrl() {
  const custom = (store.settings().protomapsUrl || '').trim();
  return custom || `https://api.protomaps.com/tiles/v4/{z}/{x}/{y}.mvt?key=${PROTOMAPS_KEY}`;
}

/** Builds the base layer for a style. Returns {layer, notice}. */
function baseLayer(style) {
  if (style.startsWith('pm-')) {
    const url = protomapsUrl();
    if (url && typeof protomapsL !== 'undefined') {
      return {
        layer: protomapsL.leafletLayer({ url, flavor: style === 'pm-dark' ? 'dark' : 'light', lang: 'en', attribution: PM_ATTR, maxDataZoom: 15 }),
        dark: style === 'pm-dark',
      };
    }
    return {
      layer: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: OSM_ATTR, maxZoom: 18 }),
      notice: 'The Protomaps map could not be loaded. Showing OpenStreetMap instead.',
    };
  }
  return {
    layer: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: OSM_ATTR,
      maxZoom: 18,
      className: style === 'osm-dark' ? 'tiles-dark' : '',
    }),
    dark: style === 'osm-dark',
  };
}

const STATUS_COLOR = {
  scheduled: '#338ced',
  overdue: '#f18a59',
  enroute: '#fbb315',
  completed: '#0aac23',
  cancelled: '#7d8794',
};

const ui = {
  show: { planned: true, completed: false, cancelled: false },
  range: 'upcoming30',
};

let map = null;
let tileLayer = null;
let tileKey = null;
let routeLayer = null;
let apLayer = null;
let lines = new Map(); // flight id -> polyline
let root = null;
let fitted = false;

function inRange(f) {
  const k = dayKey(f.schedOut);
  const t = todayKey();
  switch (ui.range) {
    case 'upcoming7': return k >= t && k <= addDaysKey(t, 7) || store.flightStatus(f) === 'enroute';
    case 'upcoming30': return k >= t && k <= addDaysKey(t, 30) || ['enroute', 'overdue'].includes(store.flightStatus(f));
    case 'month': return k.slice(0, 7) === t.slice(0, 7);
    case 'past30': return k <= t && k >= addDaysKey(t, -30);
    default: return true;
  }
}

function visibleFlights() {
  return store.flights().filter((f) => {
    const st = store.flightStatus(f);
    const group = st === 'completed' ? 'completed' : st === 'cancelled' ? 'cancelled' : 'planned';
    return ui.show[group] && inRange(f);
  });
}

function routePoints(f) {
  const pts = f.simbrief?.routePoints;
  if (pts && pts.length > 2 && f.simbrief.route && f.route === f.simbrief.route && !f.diversion?.airport?.icao) return unwrap(pts);
  return gcPath(f.origin, store.arrivalAirport(f));
}

export function render(el) {
  root = el;
  if (!el.querySelector('#leaflet-map')) {
    el.innerHTML = `
      <div class="map-layout">
        <aside class="map-side">
          <div class="map-filters">
            <div class="chip-toggles">
              <label class="chip-check"><input type="checkbox" data-show="planned"><span><i class="dot" style="background:${STATUS_COLOR.scheduled}"></i>Planned</span></label>
              <label class="chip-check"><input type="checkbox" data-show="completed"><span><i class="dot" style="background:${STATUS_COLOR.completed}"></i>Completed</span></label>
              <label class="chip-check"><input type="checkbox" data-show="cancelled"><span><i class="dot" style="background:${STATUS_COLOR.cancelled}"></i>Cancelled</span></label>
            </div>
            <select id="map-range" aria-label="Period">
              <option value="upcoming7">Next 7 days</option>
              <option value="upcoming30">Next 30 days</option>
              <option value="month">This month</option>
              <option value="past30">Last 30 days</option>
              <option value="all">All flights</option>
            </select>
            <select id="map-style" aria-label="Map style">
              ${Object.entries(MAP_STYLES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}
            </select>
          </div>
          <div id="map-summary" class="map-summary"></div>
          <div id="map-list" class="map-list"></div>
        </aside>
        <div class="map-wrap"><div id="leaflet-map"></div><div id="map-notice" class="map-notice" hidden></div></div>
      </div>`;
    $$('[data-show]', el).forEach((c) => {
      c.checked = ui.show[c.dataset.show];
      c.addEventListener('change', () => { ui.show[c.dataset.show] = c.checked; fitted = false; draw(); });
    });
    const sel = $('#map-range', el);
    sel.value = ui.range;
    sel.addEventListener('change', () => { ui.range = sel.value; fitted = false; draw(); });
    $('#map-list', el).addEventListener('click', (e) => {
      const row = e.target.closest('[data-flight]');
      if (!row) return;
      if (e.target.closest('[data-open]')) { openFlightDetails(row.dataset.flight); return; }
      focusFlight(row.dataset.flight);
    });
    $('#map-list', el).addEventListener('mouseover', (e) => highlight(e.target.closest('[data-flight]')?.dataset.flight));
    $('#map-list', el).addEventListener('mouseleave', () => highlight(null));

    const styleSel = $('#map-style', el);
    styleSel.addEventListener('change', () => {
      store.update((d) => { d.settings.mapTiles = styleSel.value; }, { silent: true });
      applyStyle();
    });

    map = L.map($('#leaflet-map', el), { worldCopyJump: true, zoomControl: true, minZoom: 2, maxZoom: 18 }).setView([50, 15], 4);
    routeLayer = L.layerGroup().addTo(map);
    apLayer = L.layerGroup().addTo(map);
    tileKey = null;
    fitted = false;
  }
  applyStyle();
  setTimeout(() => { map && map.invalidateSize(); draw(); }, 0);
}

function applyStyle() {
  if (!map) return;
  const s = store.settings();
  const style = mapStyle(s.mapTiles);
  const key = `${style}|${style.startsWith('pm-') ? protomapsUrl() : ''}`;
  $('#map-style', root).value = style;
  if (key === tileKey) return;
  if (tileLayer) tileLayer.remove();
  const { layer, notice, dark } = baseLayer(style);
  tileLayer = layer.addTo(map);
  tileKey = key;
  $('#leaflet-map', root).classList.toggle('map-dark', !!dark);
  const box = $('#map-notice', root);
  box.hidden = !notice;
  box.textContent = notice || '';
}

function draw() {
  if (!map) return;
  routeLayer.clearLayers();
  apLayer.clearLayers();
  lines = new Map();
  const list = visibleFlights();
  const airports = new Map();
  let missing = 0;
  const bounds = [];
  const home = (store.settings().homeBase || '').toUpperCase();

  for (const f of list) {
    if (!hasCoords(f.origin) || !hasCoords(store.arrivalAirport(f))) { missing++; continue; }
    const st = store.flightStatus(f);
    const pts = routePoints(f);
    const line = L.polyline(pts, {
      color: STATUS_COLOR[st],
      weight: 2,
      opacity: 0.85,
      dashArray: f.deadhead ? '2 5' : st === 'completed' || st === 'enroute' ? null : '6 6',
    }).addTo(routeLayer);
    line.bindTooltip(`<b>${esc(f.flightNumber)}</b> ${esc(store.routeLabel(f))}<br>${esc(fmtDate(f.schedOut, { year: false }))} · ${fmtTime(f.schedOut)}–${fmtTime(f.schedIn)} ${tzLabel()}`, { sticky: true });
    line.on('click', () => openFlightDetails(f.id));
    lines.set(f.id, line);
    pts.forEach((p) => bounds.push(p));
    // markers sit at the line ends, so routes crossing the antimeridian stay connected
    const ends = [[f.origin, pts[0][1]], [store.arrivalAirport(f), pts[pts.length - 1][1]]];
    for (const [ap, lon] of ends) {
      const key = `${ap.icao}@${Math.round(lon)}`;
      if (!airports.has(key)) airports.set(key, { ap, lon, flights: [] });
      airports.get(key).flights.push(f);
    }
  }

  for (const { ap, lon, flights } of airports.values()) {
    const isHome = ap.icao === home;
    const mk = L.circleMarker([ap.lat, lon], {
      radius: Math.min(10, 4 + Math.sqrt(flights.length) * 1.5),
      color: isHome ? '#fbb315' : '#0b0f14',
      weight: 2,
      fillColor: isHome ? '#fbb315' : '#e8edf2',
      fillOpacity: 1,
    }).addTo(apLayer);
    mk.bindTooltip(`${esc(ap.icao)}${isHome ? ' (home base)' : ''}`, { direction: 'top', offset: [0, -6], className: 'ap-tooltip' });
    const rows = flights.slice(0, 8).map((f) => `<div class="pop-row"><span class="mono">${esc(f.flightNumber)}</span> <span class="mono">${esc(store.routeLabel(f))}</span> <span class="muted">${esc(fmtDate(f.schedOut, { year: false, weekday: false }))}</span></div>`).join('');
    mk.bindPopup(`<div class="pop"><b class="mono">${esc(ap.icao)}</b>${ap.iata ? ` / ${esc(ap.iata)}` : ''}<div>${esc(ap.name || '')}</div>
      <div class="muted">${esc([ap.city, ap.country].filter(Boolean).join(', '))}</div><hr>${rows}${flights.length > 8 ? `<div class="muted">+${flights.length - 8} more</div>` : ''}</div>`);
  }

  if (!fitted && bounds.length) {
    map.fitBounds(L.latLngBounds(bounds), { padding: [40, 40], maxZoom: 7 });
    fitted = true;
  }

  // sidebar
  const totalNm = list.reduce((s, f) => s + (store.distanceNm(f) || 0), 0);
  $('#map-summary', root).innerHTML = `
    <div><b>${list.length}</b><span>flights</span></div>
    <div><b>${new Set([...airports.values()].map((a) => a.ap.icao)).size}</b><span>airports</span></div>
    <div><b>${Math.round(totalNm).toLocaleString('en-US')}</b><span>nm</span></div>
    ${missing ? `<p class="notice small span-all">${missing} flight${missing > 1 ? 's' : ''} without airport coordinates ${missing > 1 ? 'are' : 'is'} not drawn.</p>` : ''}`;
  $('#map-list', root).innerHTML = list.length ? list.map((f) => {
    const st = store.flightStatus(f);
    return `<div class="map-row st-${st}" data-flight="${esc(f.id)}" tabindex="0">
      <div class="map-row-main">
        <span class="mono b">${esc(f.flightNumber)}</span>
        <span class="mono">${esc(store.routeLabel(f))}</span>
      </div>
      <div class="map-row-sub muted small">${esc(fmtDate(f.schedOut, { year: false }))} · ${fmtTime(f.schedOut)}–${fmtTime(f.schedIn)} ${tzLabel()} ${f.aircraftType ? '· ' + esc(f.aircraftType) : ''}</div>
      <div class="map-row-foot">${statusBadge(st)}<button class="link-btn" data-open>Details</button></div>
    </div>`;
  }).join('') : '<p class="muted empty-pad">No flights match the filters.</p>';
}

function highlight(id) {
  for (const [fid, line] of lines) {
    if (!id) line.setStyle({ weight: 2, opacity: 0.85 });
    else if (fid === id) { line.setStyle({ weight: 4, opacity: 1 }); line.bringToFront(); }
    else line.setStyle({ weight: 2, opacity: 0.25 });
  }
}

function focusFlight(id) {
  const line = lines.get(id);
  if (!line) return;
  map.fitBounds(line.getBounds(), { padding: [60, 60], maxZoom: 7 });
  highlight(id);
  line.openTooltip(line.getCenter());
}

export function hide() {}

export function destroy() {
  if (map) map.remove();
  map = null;
  tileLayer = null;
  tileKey = null;
  lines = new Map();
  root = null;
}
