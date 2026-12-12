// Renders public/img/icon.svg to build/icon.png (256x256) using Electron's offscreen renderer.
// Run with: npm run icon
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const SIZE = 256;
const svg = fs.readFileSync(path.join(__dirname, '..', 'public', 'img', 'icon.svg'), 'utf8');
const html = `<html><body style="margin:0;background:transparent">
  <img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}" width="${SIZE}" height="${SIZE}" style="display:block">
</body></html>`;

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: SIZE, height: SIZE, show: false, frame: false, transparent: true,
    webPreferences: { offscreen: true },
  });
  win.webContents.setFrameRate(5);
  let done = false;
  win.webContents.on('paint', (e, dirty, image) => {
    if (done) return;
    const png = image.resize({ width: SIZE, height: SIZE }).toPNG();
    if (png.length < 2000) return; // still blank
    done = true;
    const out = path.join(__dirname, '..', 'build', 'icon.png');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, png);
    console.log('Wrote', out, png.length, 'bytes');
    app.quit();
  });
  win.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'));
  setTimeout(() => { if (!done) { console.error('Timed out rendering icon'); app.exit(1); } }, 15000);
});
