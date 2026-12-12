// Airport database (OurAirports, public domain), loaded once from data/airports.json and searched in the browser.
const TYPES = ['large_airport', 'medium_airport', 'small_airport', 'seaplane_base', 'heliport'];

let byIcao = null;
let list = null;
let loading = null;

function load() {
  if (byIcao) return Promise.resolve();
  if (loading) return loading;
  loading = fetch('data/airports.json')
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((obj) => {
      byIcao = new Map();
      list = [];
      for (const [icao, a] of Object.entries(obj)) {
        // [name, lat, lon, iata, city, country, typeRank]
        const rec = { icao, name: a[0], lat: a[1], lon: a[2], iata: a[3], city: a[4], country: a[5], type: TYPES[a[6]] || 'small_airport', rank: a[6] };
        byIcao.set(icao, rec);
        list.push(rec);
      }
    })
    .catch((e) => {
      console.warn('Airport database unavailable:', e.message);
    })
    .finally(() => { loading = null; });
  return loading;
}

/** { ID: airport|null } for ICAO (or IATA) codes. */
export async function lookupAirports(ids) {
  await load();
  const out = {};
  for (const raw of ids) {
    const id = String(raw || '').toUpperCase().trim();
    if (!id) continue;
    let a = byIcao?.get(id) || null;
    if (!a && id.length === 3 && list) a = list.filter((x) => x.iata === id).sort((x, y) => x.rank - y.rank)[0] || null;
    out[id] = a;
  }
  return out;
}

export async function searchAirports(q, limit = 12) {
  await load();
  if (!list) return [];
  q = String(q || '').trim().toUpperCase();
  if (!q) return [];
  const scored = [];
  for (const a of list) {
    let s = -1;
    if (a.icao === q) s = 100;
    else if (a.iata && a.iata === q) s = 90;
    else if (a.icao.startsWith(q)) s = 70;
    else if (q.length >= 3) {
      const name = a.name.toUpperCase();
      const city = a.city.toUpperCase();
      if (city.startsWith(q)) s = 60;
      else if (name.startsWith(q)) s = 55;
      else if (city.includes(q) || name.includes(q)) s = 40;
    }
    if (s >= 0) scored.push([s - [0, 3, 8, 12, 15][a.rank], a]);
  }
  scored.sort((x, y) => y[0] - x[0]);
  return scored.slice(0, limit).map((x) => x[1]);
}
