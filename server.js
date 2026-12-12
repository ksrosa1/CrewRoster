// CrewRoster – local server for the desktop app (and for development).
// Zero-dependency Node server: serves the web app from public/ (plus Leaflet and Protomaps from node_modules)
// and gives read-only access to a roster saved on this computer by CrewRoster 1.x, so it can be imported.
// Accounts and roster data live in the cloud (Firebase); see public/js/cloud.js.
'use strict';

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { URL } = require('url');

const HOST = '127.0.0.1';
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const VENDOR = {
  '/vendor/leaflet/': path.join(ROOT, 'node_modules', 'leaflet', 'dist'),
  '/vendor/protomaps/': path.join(ROOT, 'node_modules', 'protomaps-leaflet', 'dist'),
};

let DATA_DIR;
let VAULT_FILE;

function configure(dataDir) {
  DATA_DIR = path.resolve(dataDir);
  VAULT_FILE = path.join(DATA_DIR, 'vault.json');
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

async function readVault() {
  try {
    return await fsp.readFile(VAULT_FILE, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

async function serveStatic(req, res, pathname) {
  let base = PUBLIC_DIR;
  let rel = pathname;
  for (const [prefix, dir] of Object.entries(VENDOR)) {
    if (pathname.startsWith(prefix)) {
      base = dir;
      rel = pathname.slice(prefix.length - 1);
    }
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(base, decodeURIComponent(rel)));
  if (!filePath.startsWith(base)) return send(res, 403, 'Forbidden');
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) throw new Error('not a file');
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  } catch {
    send(res, 404, 'Not found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;
  try {
    // Only answer requests addressed to this machine (protects against DNS rebinding)
    const hostName = (req.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostName)) return send(res, 403, 'Forbidden');

    // Reject cross-site requests to the API (only the app itself may use it)
    if (p.startsWith('/api/')) {
      const origin = req.headers.origin;
      if (origin && origin !== `http://${req.headers.host}`) return send(res, 403, { error: 'Cross-origin requests are not allowed.' });
    }

    // Roster saved by CrewRoster 1.x on this computer (read-only, for import into the cloud)
    if (p === '/api/vault' && req.method === 'GET') {
      const v = await readVault();
      if (!v) { res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end(); }
      return send(res, 200, v, { 'Content-Type': 'application/json; charset=utf-8' });
    }
    if (p === '/api/info') return send(res, 200, { dataDir: DATA_DIR, desktop: true });
    if (p.startsWith('/api/')) return send(res, 404, { error: 'Unknown endpoint' });

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return serveStatic(req, res, p);
  } catch (e) {
    console.error(e);
    return send(res, e.status || 500, { error: e.message || 'Server error' });
  }
});

function listen(port) {
  return new Promise((resolve, reject) => {
    const onError = (e) => { server.off('listening', onListening); reject(e); };
    const onListening = () => { server.off('error', onError); resolve(server.address().port); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

/**
 * Starts the server on 127.0.0.1.
 * The desktop app asks for a fixed port: the sign-in session and the offline copy of the roster are
 * stored per page address, so a changing port would sign the user out on every start.
 * @param {{dataDir:string, port?:number, fallbackToFree?:boolean}} opts  port 0 picks a free port
 * @returns {Promise<{url:string, port:number, close:Function}>}
 */
async function start({ dataDir, port = 0, fallbackToFree = false }) {
  configure(dataDir);
  let actual;
  try {
    actual = await listen(port);
  } catch (e) {
    if (!(fallbackToFree && e.code === 'EADDRINUSE')) throw e;
    actual = await listen(0);
  }
  // "localhost" (not 127.0.0.1) so the Protomaps API accepts the page origin without extra key setup
  return { url: `http://localhost:${actual}`, port: actual, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }) };
}

module.exports = { start };

// Stand-alone mode (developer use): node server.js
if (require.main === module) {
  const dataDir = process.env.CREWROSTER_DATA || path.join(ROOT, 'data');
  start({ dataDir, port: Number(process.env.PORT || 4810) })
    .then(({ url }) => console.log(`\n  CrewRoster server running at ${url}\n  Data folder: ${path.resolve(dataDir)}\n`))
    .catch((e) => {
      console.error(e.code === 'EADDRINUSE' ? `Port ${process.env.PORT || 4810} is already in use.` : e);
      process.exit(1);
    });
}
