// Build helper.
//   node scripts/build.js          bundles the Firebase SDK and creates the airport database (if missing)
//   node scripts/build.js --site   additionally assembles the static website in site/ (for GitHub Pages)
//   --airports                     forces a fresh download of the airport database
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const SITE = path.join(ROOT, 'site');
const AIRPORTS_SOURCE = 'https://davidmegginson.github.io/ourairports-data/airports.csv';
const AIRPORTS_FILE = path.join(PUBLIC, 'data', 'airports.json');
const VENDOR = {
  'vendor/leaflet': path.join(ROOT, 'node_modules', 'leaflet', 'dist'),
  'vendor/protomaps': path.join(ROOT, 'node_modules', 'protomaps-leaflet', 'dist'),
};

async function bundleFirebase() {
  const esbuild = require('esbuild');
  await esbuild.build({
    entryPoints: [path.join(__dirname, 'firebase-entry.js')],
    bundle: true,
    format: 'esm',
    minify: true,
    target: 'es2020',
    legalComments: 'linked',
    outfile: path.join(PUBLIC, 'vendor', 'firebase.js'),
    logLevel: 'warning',
  });
  console.log('✓ Firebase SDK bundled → public/vendor/firebase.js');
}

function download(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'CrewRoster build script' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        resolve(download(new URL(res.headers.location, url).toString(), redirects - 1));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error(`HTTP ${res.statusCode} for ${url}`)); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      res.on('error', reject);
    }).on('error', reject);
  });
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false;
      } else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** OurAirports CSV → { ICAO: [name, lat, lon, iata, city, country, typeRank] } */
function buildAirports(csv) {
  const lines = csv.split(/\r?\n/);
  const header = parseCsvLine(lines[0]);
  const col = (n) => header.indexOf(n);
  const iIdent = col('ident'), iType = col('type'), iName = col('name'), iLat = col('latitude_deg'),
    iLon = col('longitude_deg'), iCountry = col('iso_country'), iCity = col('municipality'),
    iGps = col('gps_code'), iIata = col('iata_code'), iIcao = col('icao_code');
  const rank = { large_airport: 0, medium_airport: 1, small_airport: 2, seaplane_base: 3, heliport: 4 };
  const result = {};
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const r = parseCsvLine(lines[i]);
    const type = r[iType];
    if (!(type in rank)) continue;
    const code = ((iIcao >= 0 && r[iIcao]) || r[iGps] || r[iIdent] || '').toUpperCase();
    if (!/^[A-Z0-9]{3,4}$/.test(code)) continue;
    const lat = parseFloat(r[iLat]);
    const lon = parseFloat(r[iLon]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const prev = result[code];
    if (prev && prev[6] <= rank[type]) continue;
    result[code] = [r[iName], +lat.toFixed(4), +lon.toFixed(4), r[iIata] || '', r[iCity] || '', r[iCountry] || '', rank[type]];
  }
  return result;
}

async function buildAirportDb(force) {
  if (!force && fs.existsSync(AIRPORTS_FILE)) return;
  console.log('… downloading airport database from OurAirports');
  const obj = buildAirports(await download(AIRPORTS_SOURCE));
  fs.mkdirSync(path.dirname(AIRPORTS_FILE), { recursive: true });
  fs.writeFileSync(AIRPORTS_FILE, JSON.stringify(obj));
  console.log(`✓ ${Object.keys(obj).length} airports → public/data/airports.json`);
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function buildSite() {
  fs.rmSync(SITE, { recursive: true, force: true });
  copyDir(PUBLIC, SITE);
  for (const [rel, src] of Object.entries(VENDOR)) copyDir(src, path.join(SITE, rel));
  fs.writeFileSync(path.join(SITE, '.nojekyll'), '');
  console.log('✓ static website → site/');
}

(async () => {
  const args = process.argv.slice(2);
  await bundleFirebase();
  await buildAirportDb(args.includes('--airports'));
  if (args.includes('--site')) buildSite();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
