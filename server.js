// Samsung TV bridge: serves the mobile web app and relays commands to the TV.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import dgram from 'node:dgram';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const CONFIG_FILE = path.join(__dirname, 'config.json');
const APP_NAME = Buffer.from('Web Remote').toString('base64');

let config = { ip: process.env.TV_IP || '', mac: process.env.TV_MAC || '', token: '' };
try { config = { ...config, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) }; } catch {}
const saveConfig = () => fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), { mode: 0o600 });

// ---------- remote access PIN (required for requests arriving via the internet tunnel) ----------
if (process.env.REMOTE_PIN) config.pin = process.env.REMOTE_PIN;
if (!config.pin) { config.pin = String(crypto.randomInt(10_000_000, 100_000_000)); saveConfig(); }
const pinOk = (p) => {
  const a = Buffer.from(String(p || '')), b = Buffer.from(config.pin);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const isPrivate = (ip) => /^(::ffff:)?(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip || '');
// LAN devices talk to the bridge directly; anything via localhost/proxy (e.g. ngrok) must send the PIN.
const needsPin = (req) => !!req.headers['x-forwarded-for'] || !isPrivate(req.socket.remoteAddress);
const fails = new Map(); // ip -> { n, until }
const clientIP = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
const ALLOWED_ORIGIN = /^https:\/\/([\w-]+\.)*vercel\.app$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

// ---------- TV websocket ----------
let sock = null;
let ready = false;
let connecting = null;
let authFailedAt = 0; // last time the TV rejected/ignored a pairing prompt

function connectTV() {
  if (ready && sock) return Promise.resolve();
  if (connecting) return connecting;
  if (!config.ip) return Promise.reject(new Error('TV IP not set'));
  connecting = new Promise((resolve, reject) => {
    const tok = config.token ? `&token=${config.token}` : '';
    const url = `wss://${config.ip}:8002/api/v2/channels/samsung.remote.control?name=${APP_NAME}${tok}`;
    const ws = new WebSocket(url, { rejectUnauthorized: false, handshakeTimeout: 5000 });
    const timer = setTimeout(() => { authFailedAt = Date.now(); ws.terminate(); fail(new Error('Timed out — accept the prompt on the TV, then retry')); }, 30000);
    const fail = (e) => { clearTimeout(timer); connecting = null; ready = false; reject(e); };
    ws.on('message', (raw) => {
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      if (msg.event === 'ms.channel.connect') {
        clearTimeout(timer);
        if (msg.data?.token && msg.data.token !== config.token) { config.token = msg.data.token; saveConfig(); }
        sock = ws; ready = true; connecting = null; authFailedAt = 0; resolve();
      } else if (msg.event === 'ms.channel.unauthorized') {
        authFailedAt = Date.now(); ws.terminate();
        fail(new Error('Unauthorized — allow this device on the TV'));
      }
    });
    ws.on('error', fail);
    ws.on('close', () => { ready = false; sock = null; connecting = null; });
  });
  return connecting;
}

// ---------- auto-discovery: find the TV on the LAN if its IP changed ----------
async function probe(ip, ms = 1200) {
  try {
    const r = await fetch(`http://${ip}:8001/api/v2/`, { signal: AbortSignal.timeout(ms) });
    const d = (await r.json()).device;
    return d && /Samsung/i.test(d.type || '') ? d : null;
  } catch { return null; }
}

let discovering = null;
function discoverTV() {
  if (discovering) return discovering;
  discovering = (async () => {
    const subnets = new Set();
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.family === 'IPv4' && !a.internal) subnets.add(a.address.split('.').slice(0, 3).join('.'));
      }
    }
    const found = [];
    for (const sn of subnets) {
      const hits = await Promise.all(Array.from({ length: 254 }, (_, i) => `${sn}.${i + 1}`)
        .map(async (ip) => { const d = await probe(ip); return d ? { ip, d } : null; }));
      found.push(...hits.filter(Boolean));
    }
    // Prefer the TV we paired with before; else the first Samsung TV found.
    const pick = found.find((f) => config.id && f.d.id === config.id) || found[0];
    if (pick) {
      if (pick.ip !== config.ip) console.log(`TV found at new IP ${pick.ip}`);
      config.ip = pick.ip; config.id = pick.d.id;
      if (!config.mac && pick.d.wifiMac) config.mac = pick.d.wifiMac;
      saveConfig();
    }
    return pick?.ip || null;
  })().finally(() => { discovering = null; });
  return discovering;
}

// Make sure config.ip points at a live TV; rediscover if not.
async function ensureIP() {
  if (config.ip) {
    const d = await probe(config.ip, 2000);
    if (d) {
      if (d.id !== config.id || (!config.mac && d.wifiMac)) {
        config.id = d.id; config.mac ||= d.wifiMac || ''; saveConfig();
      }
      return;
    }
  }
  if (!(await discoverTV())) throw new Error('TV not found on network — is it on and on the same Wi-Fi?');
}

async function send(payload) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (!ready) await ensureIP();
      await connectTV();
      sock.send(JSON.stringify(payload));
      return;
    } catch (e) {
      ready = false; sock?.terminate?.(); sock = null;
      if (attempt === 1) throw e;
    }
  }
}

// Background keep-alive: stay connected so the first tap always works.
// Never trigger a pairing prompt in the background: only reconnect when already paired,
// and back off for 10 min after the TV rejects or ignores a prompt.
async function keepAlive() {
  if (ready || connecting || !config.token) return;
  if (authFailedAt && Date.now() - authFailedAt < 10 * 60_000) return;
  try { await ensureIP(); await connectTV(); } catch {}
}
setInterval(keepAlive, 20000);
setTimeout(keepAlive, 500);

const keyPayload = (key, cmd = 'Click') => ({
  method: 'ms.remote.control',
  params: { Cmd: cmd, DataOfCmd: key, Option: 'false', TypeOfRemote: 'SendRemoteKey' },
});

// ---------- helpers ----------
function wakeOnLan(mac) {
  return new Promise((resolve, reject) => {
    const hex = mac.replace(/[^0-9a-f]/gi, '');
    if (hex.length !== 12) return reject(new Error('Invalid MAC'));
    const m = Buffer.from(hex, 'hex');
    const pkt = Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(m)]);
    const s = dgram.createSocket('udp4');
    s.once('listening', () => s.setBroadcast(true));
    s.bind(() => {
      let n = 0;
      const blast = () => s.send(pkt, 9, '255.255.255.255', (e) => {
        if (e) { s.close(); return reject(e); }
        if (++n < 5) setTimeout(blast, 100); else { s.close(); resolve(); }
      });
      blast();
    });
  });
}

async function tvRest(method, p) {
  const ctl = AbortSignal.timeout(4000);
  const r = await fetch(`http://${config.ip}:8001/api/v2/${p}`, { method, signal: ctl });
  const t = await r.text();
  try { return JSON.parse(t); } catch { return { ok: r.ok, body: t }; }
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

const readBody = (req) => new Promise((res) => {
  let d = ''; req.on('data', (c) => { d += c; if (d.length > 1e5) req.destroy(); });
  req.on('end', () => { try { res(JSON.parse(d || '{}')); } catch { res({}); } });
});

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

const routes = {
  'GET /api/status': async () => {
    let info = null;
    if (config.ip) { try { info = (await tvRest('GET', '')).device || null; } catch {} }
    if (!info) keepAlive(); // TV unreachable → rediscover in background
    return { ip: config.ip, mac: config.mac, paired: !!config.token, connected: ready, online: !!info, info };
  },
  'POST /api/config': async (b) => {
    if (b.ip !== undefined) { if (b.ip !== config.ip) { config.token = ''; config.id = ''; sock?.close(); } config.ip = String(b.ip).trim(); }
    if (b.mac !== undefined) config.mac = String(b.mac).trim();
    saveConfig();
    return { ok: true };
  },
  'POST /api/pair': async () => { await ensureIP(); await connectTV(); return { ok: true, paired: !!config.token }; },
  'POST /api/key': async (b) => {
    if (!/^KEY_[A-Z0-9_]+$/.test(b.key || '')) throw new Error('Bad key');
    const cmd = ['Press', 'Release', 'Click'].includes(b.cmd) ? b.cmd : 'Click';
    await send(keyPayload(b.key, cmd));
    return { ok: true };
  },
  'POST /api/text': async (b) => {
    await send({ method: 'ms.remote.control', params: { Cmd: Buffer.from(String(b.text || '')).toString('base64'), DataOfCmd: 'base64', TypeOfRemote: 'SendInputString' } });
    return { ok: true };
  },
  'POST /api/move': async (b) => {
    const x = Math.round(Number(b.x) || 0), y = Math.round(Number(b.y) || 0);
    await send({ method: 'ms.remote.control', params: { Cmd: 'Move', Position: { x, y, Time: String(Date.now()) }, TypeOfRemote: 'ProcessMouseDevice' } });
    return { ok: true };
  },
  'POST /api/click': async () => {
    await send({ method: 'ms.remote.control', params: { Cmd: 'LeftClick', TypeOfRemote: 'ProcessMouseDevice' } });
    return { ok: true };
  },
  'POST /api/app': async (b) => {
    if (!/^[\w.]+$/.test(b.appId || '')) throw new Error('Bad appId');
    try { await tvRest('POST', `applications/${b.appId}`); }
    catch { await send({ method: 'ms.channel.emit', params: { event: 'ed.apps.launch', to: 'host', data: { appId: b.appId, action_type: 'DEEP_LINK' } } }); }
    return { ok: true };
  },
  'POST /api/browser': async (b) => {
    const url = String(b.url || '');
    if (!/^https?:\/\//.test(url)) throw new Error('URL must start with http(s)://');
    await send({ method: 'ms.channel.emit', params: { event: 'ed.apps.launch', to: 'host', data: { appId: 'org.tizen.browser', action_type: 'NATIVE_LAUNCH', metaTag: url } } });
    return { ok: true };
  },
  'POST /api/wake': async () => {
    if (!config.mac) throw new Error('Set TV MAC address in settings');
    await wakeOnLan(config.mac);
    return { ok: true };
  },
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGIN.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Remote-Pin, ngrok-skip-browser-warning');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const handler = routes[`${req.method} ${url.pathname}`];
  if (handler && needsPin(req)) {
    const ip = clientIP(req), f = fails.get(ip);
    if (f && f.until > Date.now()) return json(res, 429, { error: 'Too many wrong PINs — try again in 15 min' });
    if (!pinOk(req.headers['x-remote-pin'])) {
      const n = (f?.n || 0) + 1;
      fails.set(ip, { n, until: n >= 8 ? Date.now() + 15 * 60e3 : 0 });
      return json(res, 401, { error: 'Wrong or missing PIN' });
    }
    fails.delete(ip);
  }
  if (handler) {
    try { json(res, 200, await handler(req.method === 'POST' ? await readBody(req) : {})); }
    catch (e) { json(res, 500, { error: e.message }); }
    return;
  }
  let file = path.normalize(path.join(__dirname, 'public', url.pathname === '/' ? 'index.html' : url.pathname));
  if (!file.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(PORT, '0.0.0.0', () => {
  console.log(`Samsung remote running → http://localhost:${PORT}  (open from phone via this Mac's LAN IP)`);
  watchTunnel();
});

// ---------- print the internet link whenever the ngrok tunnel URL changes ----------
let tunnelURL = '';
function watchTunnel() {
  const check = async () => {
    try {
      const r = await fetch('http://127.0.0.1:4040/api/tunnels', { signal: AbortSignal.timeout(2000) });
      const t = (await r.json()).tunnels?.find((x) => x.public_url?.startsWith('https://'));
      if (t && t.public_url !== tunnelURL) {
        tunnelURL = t.public_url;
        const app = process.env.APP_URL || 'https://samsung-tv-remote.vercel.app';
        console.log(`Tunnel: ${tunnelURL}\nRemote link: ${app}/#bridge=${encodeURIComponent(tunnelURL)}&pin=${config.pin}`);
      }
    } catch {}
  };
  check(); setInterval(check, 30000);
}
