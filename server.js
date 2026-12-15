/*
 * Rain.io game server: serves the static client from ./public and runs the
 * authoritative simulation over WebSockets on /ws (same port).
 *
 *   npm install
 *   npm start                      -> http://localhost:3000
 *
 * Env vars: PORT (default 3000), BOTS (bots fill up to this many drops, default 10),
 *           BOTS_MIN (bots that always stay, however many people play, default 6),
 *           TICK (simulation steps per second, 10–60, default 30; lower it on tiny free servers),
 *           ALLOWED_ORIGINS (comma separated, optional – restrict which websites may connect)
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const { Room } = require('./public/shared/sim.js');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const ALLOWED = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav'
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  let file = decodeURIComponent(url.pathname);
  if (file.endsWith('/')) file += 'index.html';
  const full = path.normalize(path.join(PUBLIC, file));
  if (!full.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    const ext = path.extname(full);
    // big media files rarely change: let browsers keep them for a day instead of re-checking every load
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': /^\.(mp3|ogg|wav)$/.test(ext) ? 'public, max-age=86400' : 'no-cache' });
    res.end(data);
  });
});

const envNum = (name, def) => (process.env[name] !== undefined && Number.isFinite(Number(process.env[name])) ? Number(process.env[name]) : def);
const room = new Room({ BOT_FILL: envNum('BOTS', 10), BOT_MIN: envNum('BOTS_MIN', 6), TICK: Math.min(60, Math.max(10, envNum('TICK', 30))) });
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 2048 });

wss.on('connection', (ws, req) => {
  const origin = req.headers.origin || '';
  if (ALLOWED.length && !ALLOWED.includes(origin)) { ws.close(1008, 'origin not allowed'); return; }
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  const cl = room.addClient(msg => {
    // skip frames for clients that can't keep up instead of buffering forever
    if (ws.readyState === 1 && (msg.t !== 's' || ws.bufferedAmount < 512 * 1024)) ws.send(JSON.stringify(msg));
  });
  let budget = 60; // simple flood protection: ~60 msgs/s
  const refill = setInterval(() => { budget = 60; }, 1000);
  ws.on('message', data => {
    if (--budget < 0) return;
    let m; try { m = JSON.parse(data); } catch { return; }
    room.message(cl, m);
  });
  ws.on('close', () => { clearInterval(refill); room.removeClient(cl); });
  ws.on('error', () => {});
});

// drop dead connections
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false; ws.ping();
  }
}, 15000);

// fixed-rate simulation loop
let last = process.hrtime.bigint();
setInterval(() => {
  const now = process.hrtime.bigint();
  const dt = Math.min(Number(now - last) / 1e9, 0.1);
  last = now;
  room.tick(dt);
}, 1000 / room.game.cfg.TICK);

server.listen(PORT, () => {
  console.log(`Rain.io running:  http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) console.log(`  on your LAN:     http://${a.address}:${PORT}`);
  }
});
