'use strict';
process.env.UV_THREADPOOL_SIZE ||= '8'; // room for file I/O next to the scrypt jobs
/*
 * IᑕO ᘜOO ᕼOՏT — hosting backend (Node.js 18+, no npm dependencies).
 * Tools needed on the host for bots: python3, node, php, javac/java, unzip.
 * Missing tools are reported at boot.
 * Run:  ADMIN_PASSWORD='a-strong-password' node server.js
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');
const { StringDecoder } = require('string_decoder');

// Reads .env next to server.js: one KEY=VALUE per line. Lines starting with # are comments.
// Real environment variables always win over the file. Keep .env out of Git and out of backups you share.
function loadEnv() {
  let text;
  try { text = fs.readFileSync(path.join(__dirname, '.env'), 'utf8'); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith('#')) continue;
    const v = m[2].replace(/^(["'])(.*)\1$/, '$2');
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}
loadEnv();

const PORT = Number(process.env.PORT) || 3000;
const DATA = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC = path.join(__dirname, 'public');
const DB_FILE = path.join(DATA, 'db.json');
const DAY = 864e5, MB = 1024 * 1024, GB = 1024 * MB;
const MAX_BODY = 40 * MB;
const LIM = { site: 5 * MB, bot: 20 * MB, img: 2 * MB, avatar: 200 * 1024, files: 300, servers: 20 };
const FREE = { days: Number(process.env.FREE_DAYS) || 10, gb: Number(process.env.FREE_GB) || 3, ram: Number(process.env.FREE_RAM_MB) || 512, cpu: Number(process.env.FREE_CPU) || 50 };
const FORCE_HTTPS = /^(1|true|yes)$/i.test(process.env.FORCE_HTTPS || '');
// Brand name and the Telegram bot that every platform message points to
const BRAND_NAME = 'YOUSEF GOO HOST';
const BOT_USERNAME = (process.env.BOT_USERNAME || 'ico_gbot').replace(/^@/, '').trim();
// Points system: free servers per account, cost of each server after them, points earned per invited user
const FREE_SERVERS = 2, SERVER_COST = 5, INVITE_POINTS = 1;
const RESERVED_SLUGS = new Set(['api', 'assets', 'i', 's', 'hook', 'health', 'admin', 'login', 'signup', 'index', 'index.html', 'favicon.ico', 'r']);
// Plans shown on the landing page. Set PLANS in .env as one line of JSON (see .env.example)
const DEFAULT_PLANS = [
  { id: 'free-trial', name: 'Trial', price: 'Free', days: 3, gb: 1, ram: 256, cpu: 25, popular: false, features: ['1 website or bot', '1 GB storage', '256 MB RAM', 'Trial for 3 days'] },
  { id: 'mini', name: 'Mini', price: '$3 / month', days: 30, gb: 3, ram: 512, cpu: 30, popular: false, features: ['2 servers', '3 GB storage', '512 MB RAM', 'Websites & bots'] },
  { id: 'starter', name: 'Starter', price: '$7 / month', days: 30, gb: 10, ram: 768, cpu: 50, popular: false, features: ['5 servers', '10 GB storage', '768 MB RAM', 'All bot languages'] },
  { id: 'pro', name: 'Pro', price: '$15 / month', days: 30, gb: 25, ram: 1536, cpu: 75, popular: true, features: ['Unlimited servers', '25 GB storage', '1.5 GB RAM', 'Priority support'] },
  { id: 'business', name: 'Business', price: '$30 / month', days: 30, gb: 60, ram: 3072, cpu: 100, popular: false, features: ['Unlimited servers', '60 GB storage', '3 GB RAM', 'Custom domain'] },
  { id: 'enterprise', name: 'Enterprise', price: 'Custom', days: 365, gb: 200, ram: 8192, cpu: 100, popular: false, features: ['Dedicated resources', '200 GB storage', '8 GB RAM', 'SLA & 24/7 support'] },
];
function loadPlans() {
  let list;
  try { list = JSON.parse(process.env.PLANS || 'null'); } catch { console.warn('[config] PLANS is not valid JSON, using the default plans'); return DEFAULT_PLANS; }
  if (!Array.isArray(list) || !list.length) return DEFAULT_PLANS;
  return list.slice(0, 6).map((p, i) => ({
    id: String(p.id || 'plan' + (i + 1)).slice(0, 20), name: String(p.name || 'Plan').slice(0, 30), price: String(p.price || '').slice(0, 30),
    days: Number(p.days) || 30, gb: Number(p.gb) || 1, ram: Number(p.ram) || 512, cpu: Number(p.cpu) || 50,
    popular: !!p.popular, features: Array.isArray(p.features) ? p.features.slice(0, 8).map(f => String(f).slice(0, 80)) : [],
  }));
}
const SITE = {
  telegram: (process.env.TELEGRAM_HANDLE || 'X_3GB_O').replace(/^@/, '').trim(),
  whatsapp: (process.env.WHATSAPP_NUMBER || '').replace(/\D/g, ''),
  email: (process.env.CONTACT_EMAIL || '').trim(),
  plans: loadPlans(),
};
// Content-Security-Policy for platform pages. Scripts and styles are inline in the single-page UI, so they are allowed.
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; font-src 'self' https://cdnjs.cloudflare.com data:; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";
const TYPES = ['website', 'bot', 'photo'];
const SITE_LANGS = ['html', 'php', 'js', 'java'];
const LANGS = {
  py:   { name: 'Python',     entry: ['main.py', 'bot.py', 'app.py'], ext: '.py' },
  js:   { name: 'JavaScript', entry: ['index.js', 'bot.js', 'main.js'], ext: '.js' },
  php:  { name: 'PHP',        entry: ['index.php'], ext: '.php' },
  java: { name: 'Java',       entry: ['Main.java'], ext: '.java' },
  cpp:  { name: 'C++',         entry: ['main.cpp', 'bot.cpp', 'app.cpp'], ext: '.cpp' },
};
const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.pdf': 'application/pdf',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};
const IMG_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };
const CLK = 100;                     // kernel clock ticks per second (USER_HZ on Linux)
const SESSION_TTL = 30 * DAY;        // sessions expire after 30 days
const KEY_SCOPES = ['create', 'manage'];
const AUTH_WINDOW = 15 * 60e3, AUTH_MAX = 30;   // login attempts per IP per 15 minutes
const API_WINDOW = 60e3, API_MAX = 120;         // API requests per key per minute

for (const d of ['servers', 'images', 'tmp']) fs.mkdirSync(path.join(DATA, d), { recursive: true });

/* ================= Database (JSON file, atomic writes) ================= */
const freshDB = () => ({
  users: {}, servers: {}, sessions: {}, apiKeys: {}, stats: { total: 0, daily: {} }, audit: [],
  config: { platformName: process.env.PLATFORM_NAME || BRAND_NAME, broadcast: null, adminUser: 'admin', adminHash: null },
});
// Maps keyed by user input get a null prototype, so names like "constructor" or "__proto__" are ordinary keys
const nullMap = o => Object.assign(Object.create(null), o || {});
/* ================= Encryption at rest =================
 * The whole database (accounts, password hashes, sessions, API key hashes, logs) is encrypted with AES-256-GCM.
 * The key comes from the DATA_KEY environment variable (32 random bytes, base64). If it is not set, a random key is
 * created in data/master.key with mode 600. For real protection, keep DATA_KEY outside the server's folder. */
const KEY_FILE = path.join(DATA, 'master.key');
const DB_MAGIC = Buffer.from('ICODB2');
function loadMasterKey() {
  if (process.env.DATA_KEY) {
    const k = Buffer.from(process.env.DATA_KEY, 'base64');
    if (k.length !== 32) { console.error('[security] DATA_KEY must be 32 random bytes encoded in base64'); process.exit(1); }
    return k;
  }
  if (fs.existsSync(KEY_FILE)) {
    const k = fs.readFileSync(KEY_FILE);
    if (k.length !== 32) { console.error(`[security] ${KEY_FILE} is invalid`); process.exit(1); }
    return k;
  }
  const k = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, k, { mode: 0o600 });
  console.log(`[security] created the encryption key ${KEY_FILE}. Back it up: without it the database cannot be opened`);
  return k;
}
const MASTER_KEY = loadMasterKey();
const encryptDB = text => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', MASTER_KEY, iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([DB_MAGIC, iv, c.getAuthTag(), body]);
};
const decryptDB = buf => {
  const d = crypto.createDecipheriv('aes-256-gcm', MASTER_KEY, buf.subarray(6, 18));
  d.setAuthTag(buf.subarray(18, 34));
  return Buffer.concat([d.update(buf.subarray(34)), d.final()]).toString('utf8');
};
// Keyed hash (HMAC) for session tokens and API keys: a copy of the database alone cannot be used to forge or check them
const tokHash = t => crypto.createHmac('sha256', MASTER_KEY).update(String(t)).digest('hex');

let db = freshDB();
if (fs.existsSync(DB_FILE)) {
  const buf = fs.readFileSync(DB_FILE);
  let text;
  if (buf.subarray(0, 6).equals(DB_MAGIC)) {
    try { text = decryptDB(buf); }
    catch {
      console.error('[db] cannot decrypt the database: DATA_KEY or master.key is wrong, or the file was modified. Refusing to start');
      process.exit(1);
    }
  } else {
    // Plain JSON from an older version: it is read here and encrypted on the next save
    text = buf.toString('utf8');
    if (text.trim()) console.log('[db] plain-text database found. It will be encrypted on the next save');
  }
  let raw;
  try { raw = JSON.parse(text); }
  catch (e) {
    // Refuse to start rather than overwrite a corrupted database with an empty one
    console.error(`[db] database file ${DB_FILE} is corrupted and cannot be read: ${e.message}`);
    process.exit(1);
  }
  db = { ...db, ...raw, config: { ...db.config, ...(raw.config || {}) } };
}
for (const k of ['users', 'servers', 'sessions', 'apiKeys']) db[k] = nullMap(db[k]);
delete db.links; // the link shortener was removed
db.stats = { total: 0, ...db.stats };
db.stats.daily ||= {};
db.audit ||= [];
db.tgLinks ||= {}; // Telegram chat id -> { user, at }
// Older databases: the old platform name is replaced with the brand name, and accounts get the points fields
if (!db.config.platformName || db.config.platformName === 'ICO Host') db.config.platformName = process.env.PLATFORM_NAME || BRAND_NAME;
for (const u of Object.values(db.users)) ensureUserFields(u);

function writeDB() {
  const tmp = DB_FILE + '.tmp';
  try { fs.writeFileSync(tmp, encryptDB(JSON.stringify(db)), { mode: 0o600 }); fs.renameSync(tmp, DB_FILE); }
  catch (e) { console.error('[db] failed to save the database:', e.message); }
}
// Background save: runs without blocking requests. Only one write runs at a time; a change made during a write queues one more
let saveTimer = null, writing = false, dirty = false;
async function flushDB() {
  if (writing) { dirty = true; return; }
  writing = true;
  const tmp = DB_FILE + '.tmp';
  try { await fs.promises.writeFile(tmp, encryptDB(JSON.stringify(db)), { mode: 0o600 }); await fs.promises.rename(tmp, DB_FILE); }
  catch (e) { console.error('[db] failed to save the database:', e.message); }
  finally { writing = false; if (dirty) { dirty = false; flushDB(); } }
}
// Throttled: at most one save every 500 ms, so constant bot logging cannot postpone saves forever
const saveDB = () => { if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; flushDB(); }, 500); };

/* ================= Helpers ================= */
const now = () => Date.now();
const rnd = n => crypto.randomBytes(n).toString('hex');
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
const httpErr = (status, msg) => Object.assign(new Error(msg), { status });
const srvDir = id => path.join(DATA, 'servers', id);
// The admin username is reserved: no regular account may use it (case-insensitive)
const isAdminName = n => String(n ?? '').trim().toLowerCase() === String(db.config.adminUser || '').toLowerCase();
const validUser = u => /^[A-Za-z0-9_.-]{3,20}$/.test(u) && u.toLowerCase() !== 'admin';
const validPass = p => p.length >= 8 && !/[؀-ۿ]/.test(p);
// Passwords use scrypt (memory-hard) with a random salt. New format: "s2:<salt>:<hash>".
// Older "<salt>:<hash>" entries still sign in, and are upgraded to the new format at that sign-in
const SCRYPT = { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
const LEGACY_SCRYPT = { N: 16384, r: 8, p: 1 };
const parseStored = stored => {
  if (typeof stored !== 'string') return null;
  if (stored.startsWith('s2:')) { const [, salt, h] = stored.split(':'); return { salt, h, params: SCRYPT }; }
  if (stored.includes(':')) { const [salt, h] = stored.split(':'); return { salt, h, params: LEGACY_SCRYPT }; }
  return null;
};
const same = (a, h) => { const b = Buffer.from(h || '', 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); };
// Used at boot only (blocks the event loop, which is fine before the server starts listening)
const hashPass = (p, salt = rnd(16)) => `s2:${salt}:${crypto.scryptSync(String(p), salt, 64, SCRYPT).toString('hex')}`;
const checkPass = (p, stored) => {
  const x = parseStored(stored); if (!x) return false;
  return same(crypto.scryptSync(String(p), x.salt, 64, x.params), x.h);
};
// Used by requests. scrypt runs on the threadpool, at most 4 at a time, so the event loop keeps serving
let scryptActive = 0; const scryptQueue = [];
const scryptAsync = (p, salt, params) => new Promise((resolve, reject) => {
  const run = () => { scryptActive++; crypto.scrypt(String(p), salt, 64, params, (e, k) => { scryptActive--; scryptQueue.shift()?.(); e ? reject(e) : resolve(k); }); };
  scryptActive < 4 ? run() : scryptQueue.push(run);
});
const hashPassAsync = async p => { const salt = rnd(16); return `s2:${salt}:${(await scryptAsync(p, salt, SCRYPT)).toString('hex')}`; };
const checkPassAsync = async (p, stored) => {
  const x = parseStored(stored); if (!x) return false;
  return same(await scryptAsync(p, x.salt, x.params), x.h);
};
const needsRehash = stored => typeof stored === 'string' && !stored.startsWith('s2:');
const mimeOf = f => MIME[path.extname(f).toLowerCase()] || 'application/octet-stream';

function safeRel(p) {
  if (typeof p !== 'string') return null;
  const parts = p.replace(/\\/g, '/').split('/').filter(x => x && x !== '.');
  if (!parts.length || parts.length > 6 || parts.some(x => x === '..' || x.includes('\0'))) return null;
  return parts.join('/');
}
function inDir(dir, rel) {
  if (typeof rel !== 'string') return null;
  const base = path.resolve(dir);
  const full = path.resolve(base, rel);
  return full.startsWith(base + path.sep) ? full : null;
}
function dirSize(dir) {
  let t = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      t += e.isDirectory() ? dirSize(p) : fs.statSync(p).size;
    }
  } catch {}
  return t;
}
function hasSymlink(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) return true;
    if (e.isDirectory() && hasSymlink(path.join(dir, e.name))) return true;
  }
  return false;
}
// Installed libraries live in these folders: hidden from the file list and not counted against the code size cap
const HIDDEN_DIRS = new Set(['.libs', 'node_modules']);
function codeSize(dir) {
  let t = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (HIDDEN_DIRS.has(e.name)) continue;
      const p = path.join(dir, e.name);
      t += e.isDirectory() ? codeSize(p) : fs.statSync(p).size;
    }
  } catch {}
  return t;
}
function listFiles(dir) {
  const out = [];
  const walk = (d, prefix) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (out.length >= LIM.files) return;
      if (HIDDEN_DIRS.has(e.name)) continue;
      const rel = prefix ? prefix + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), rel);
      else out.push({ path: rel, size: fs.statSync(path.join(d, e.name)).size });
    }
  };
  if (fs.existsSync(dir)) walk(dir, '');
  return out;
}
function firstEntry(dir, lang) {
  const names = listFiles(dir).map(f => f.path);
  const L = LANGS[lang];
  if (!L) return '';
  return L.entry.find(n => names.includes(n)) || names.find(n => n.endsWith(L.ext)) || '';
}
function refreshSize(s) {
  s.size = s.type === 'photo' ? (s.images || []).reduce((t, i) => t + i.size, 0) : dirSize(srvDir(s.id));
}
function logLine(s, type, msg) {
  s.logs ||= [];
  s.logs.push({ t: now(), type, msg: String(msg).slice(0, 500) });
  if (s.logs.length > 300) s.logs.splice(0, s.logs.length - 300);
  saveDB();
}
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function text(res, code, msg) {
  if (res.headersSent) return res.end();
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(msg);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(httpErr(413, 'request is larger than the allowed limit')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      let v;
      try { v = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return reject(httpErr(400, 'invalid JSON data')); }
      resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    });
    req.on('error', reject);
  });
}
// Fixed-window counter; returns true when the caller is over the limit
const authHits = new Map(), apiHits = new Map();
function hitBucket(map, key, max, windowMs) {
  const t = now();
  let r = map.get(key);
  if (!r || t > r.reset) { r = { n: 0, reset: t + windowMs }; map.set(key, r); }
  return ++r.n > max;
}
/* Client IP. Behind a reverse proxy set TRUST_PROXY=1 to read the first X-Forwarded-For address */
function clientIp(req) {
  const xf = process.env.TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
  return (xf || req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}
const authLimited = req => hitBucket(authHits, clientIp(req), AUTH_MAX, AUTH_WINDOW);

/* ================= Visits & audit log ================= */
let uniqDay = { day: '', ips: new Set() };
function recordVisit(req) {
  const day = new Date().toISOString().slice(0, 10);
  if (uniqDay.day !== day) uniqDay = { day, ips: new Set() };
  uniqDay.ips.add(clientIp(req));
  db.stats.total = (db.stats.total || 0) + 1;
  db.stats.daily[day] = (db.stats.daily[day] || 0) + 1;
  saveDB();
}
function audit(action, target, ip) {
  db.audit.push({ t: now(), action, target, ip: ip || '' });
  if (db.audit.length > 500) db.audit.splice(0, db.audit.length - 500);
  saveDB();
}

/* ================= Accounts & sessions ================= */
const accState = u => !u ? 'deleted' : u.banned ? 'banned' : now() > u.expiresAt ? 'expired' : 'active';
// Login and register are case-insensitive, so "Ali" and "ali" are the same account
const findUser = name => {
  const n = String(name ?? '').trim();
  if (!n) return undefined;
  return db.users[n] || Object.values(db.users).find(u => u.username.toLowerCase() === n.toLowerCase());
};
const accServers = name => Object.values(db.servers).filter(s => s.owner === name).sort((a, b) => b.createdAt - a.createdAt);
const usedBytes = name => accServers(name).reduce((t, s) => t + (s.size || 0), 0);
// Points and invite codes. Accounts created before this version get the fields on load (see ensureUserFields)
function ensureUserFields(u) {
  if (typeof u.points !== 'number') u.points = 0;
  if (!u.inviteCode) u.inviteCode = crypto.randomBytes(5).toString('hex');
  if (u.unlimited === undefined) u.unlimited = false;
  if (u.invited === undefined) u.invited = 0;
  if (u.invitedBy === undefined) u.invitedBy = null;
  return u;
}
// Free accounts get FREE_SERVERS servers. Each server after that costs SERVER_COST points. Unlimited accounts pay nothing
const serverQuota = u => {
  const used = accServers(u.username).length;
  if (u.unlimited) return { used, free: Infinity, cost: 0, canCreate: true, need: 0 };
  const cost = used >= FREE_SERVERS ? SERVER_COST : 0;
  return { used, free: FREE_SERVERS, cost, canCreate: u.points >= cost, need: Math.max(0, cost - u.points) };
};
const userView = u => ({
  username: u.username, created: u.created, expiresAt: u.expiresAt, days: u.days, spaceBytes: u.spaceBytes,
  ram: u.ram, cpu: u.cpu, banned: !!u.banned, state: accState(u), used: usedBytes(u.username), servers: accServers(u.username).length,
  regIp: u.regIp || '', lastIp: u.lastIp || '', lastLogin: u.lastLogin || 0,
  points: u.points || 0, unlimited: !!u.unlimited, invited: u.invited || 0, inviteCode: u.inviteCode,
  quota: serverQuota(u), serverCost: SERVER_COST, freeServers: FREE_SERVERS, invitePoints: INVITE_POINTS,
});
function createUser(name, hash, days, gb, ram, cpu, ip = '', invite = '') {
  const u = ensureUserFields({ username: name, hash, created: now(), days, expiresAt: now() + days * DAY,
    spaceBytes: Math.round(gb * GB), ram, cpu, banned: false, regIp: ip, lastIp: ip, lastLogin: 0 });
  db.users[name] = u;
  // An invite code from a registration gives the referrer points (not the same account, and only once per new account)
  const ref = invite && Object.values(db.users).find(x => x.inviteCode === invite && x.username !== name);
  if (ref) { u.invitedBy = ref.username; ref.points += INVITE_POINTS; ref.invited = (ref.invited || 0) + 1; }
  saveDB();
  return u;
}
function newSession(data) {
  const t = rnd(32);
  // Only a keyed hash of the token is stored, so a leaked session table cannot be used to sign in
  db.sessions[tokHash(t)] = { ...data, at: now() };
  saveDB();
  return t;
}
function authOf(req) {
  const raw = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const key = raw ? tokHash(raw) : '';
  const s = key && db.sessions[key];
  if (!s) return null;
  if (now() - s.at > SESSION_TTL) { delete db.sessions[key]; saveDB(); return null; }
  return { ...s, token: key };
}
function deleteUser(name) {
  for (const s of accServers(name)) deleteServerFully(s);
  for (const [t, s] of Object.entries(db.sessions)) if (s.user === name) delete db.sessions[t];
  delete db.users[name];
  saveDB();
}
function purgeExpired() {
  for (const u of Object.values(db.users)) if (accState(u) === 'expired') deleteUser(u.username);
  for (const [t, s] of Object.entries(db.sessions)) if (now() - s.at > SESSION_TTL) delete db.sessions[t];
  for (const m of [authHits, apiHits]) for (const [k, r] of m) if (now() > r.reset) m.delete(k);
  const cutoff = new Date(now() - 60 * DAY).toISOString().slice(0, 10);
  for (const d of Object.keys(db.stats.daily)) if (d < cutoff) delete db.stats.daily[d];
  saveDB();
}

/* ================= Sites & images: public state ================= */
function siteState(s) {
  const st = accState(db.users[s.owner]);
  if (st !== 'active') return st;
  return s.status === 'running' ? 'running' : 'stopped';
}
function serverView(s, full = false) {
  const u = db.users[s.owner];
  const v = {
    id: s.id, type: s.type, lang: s.lang || null, siteLang: s.siteLang || 'html', name: s.name, siteName: s.siteName || '', entry: s.entry || '',
    owner: s.owner, status: s.status, state: siteState(s), size: s.size || 0, views: s.views || 0, hits: s.hits || 0,
    createdAt: s.createdAt, stats: s.stats || { ram: 0, cpu: 0 }, image: s.image || '', via: s.via || 'panel',
    limits: u ? { ram: u.ram, cpu: u.cpu, spaceBytes: u.spaceBytes } : null,
    // A website's link is its slug exactly as the owner typed it. Without a slug it stays at /s/<id>/
    url: s.type === 'website' ? (s.slug ? `/${s.slug}` : `/s/${s.id}/`) : (s.type === 'bot' && s.lang === 'php') ? `/hook/${s.id}/` : null,
    slug: s.slug || '',
    domain: s.domain || '',
    domainStatus: s.domain ? (s.domainVerified ? 'verified' : 'pending') : '',
    domainToken: s.domain && !s.domainVerified ? s.domainToken : '',
    images: (s.images || []).map(i => ({ alias: i.alias, name: i.name, size: i.size, views: i.views || 0, url: `/i/${i.alias}` })),
  };
  if (full) v.logs = (s.logs || []).slice(-200);
  return v;
}
function findImage(alias) {
  for (const s of Object.values(db.servers)) {
    const im = (s.images || []).find(i => i.alias === alias);
    if (im) return { s, im };
  }
  return null;
}

/* ================= Server building blocks (shared by the panel and the API) ================= */
function buildServer(u, b, via = 'panel', keyId = null) {
  const type = b.type;
  const name = String(b.name || '').trim().slice(0, 40);
  if (!TYPES.includes(type)) throw httpErr(400, 'invalid server type');
  if (!name) throw httpErr(400, 'Enter a server name');
  const lang = type === 'bot' ? String(b.lang || '') : null;
  if (type === 'bot' && !LANGS[lang]) throw httpErr(400, 'Choose a valid language for the bot');
  const siteLang = type === 'website' ? String(b.siteLang || 'html') : null;
  if (type === 'website' && !SITE_LANGS.includes(siteLang)) throw httpErr(400, 'Choose HTML, PHP, JavaScript or Java for the website');
  const q = serverQuota(u);
  if (!u.unlimited && q.used >= LIM.servers) throw httpErr(400, `The maximum is ${LIM.servers} servers`);
  if (!q.canCreate) throw httpErr(402, `You need ${q.need} more points for this server. The first ${FREE_SERVERS} are free, then each costs ${SERVER_COST} points. Share your invite link to earn points.`);
  // Website link: an exact slug or an external domain (checked before anything is created or charged)
  const link = type === 'website' ? parseSiteLink(b.link ?? b.slug ?? b.domain) : { slug: '', domain: '' };
  const sid = 's' + rnd(8);
  const s = {
    id: sid, type, lang, siteLang, name,
    siteName: type === 'website' ? (String(b.siteName || '').trim().slice(0, 60) || name) : '',
    owner: u.username, status: type === 'bot' || (type === 'website' && siteLang !== 'html') ? 'stopped' : 'running', size: 0, views: 0, hits: 0, daily: {},
    logs: [], images: [], entry: type === 'website' ? ({ html: 'index.html', php: 'index.php', js: 'server.js', java: 'server.jar' }[siteLang]) : '', createdAt: now(), image: '',
    via, keyId, slug: link.slug, domain: link.domain,
    domainToken: link.domain ? rnd(12) : '', domainVerified: false,
  };
  fs.mkdirSync(srvDir(sid), { recursive: true });
  if (type === 'website' && siteLang === 'html') fs.writeFileSync(path.join(srvDir(sid), 'index.html'), '<!doctype html><meta charset="utf-8"><title>My site</title><h1>Upload your site files from the server panel</h1>');
  if (type === 'website' && siteLang === 'php') fs.writeFileSync(path.join(srvDir(sid), 'index.php'), '<?php echo \"YOUSEF GOO HOST\";');
  if (type === 'website' && siteLang === 'js') fs.writeFileSync(path.join(srvDir(sid), 'server.js'), 'const http=require(\"http\");\nconst port=Number(process.env.PORT||3000);\nhttp.createServer((req,res)=>{res.end(\"YOUSEF GOO HOST\");}).listen(port,\"0.0.0.0\");');
  db.servers[sid] = s;
  // Points are charged only after the server exists
  if (q.cost) u.points -= q.cost;
  logLine(s, 'ok', via === 'api' ? 'Server created via API' : 'Server created');
  refreshSize(s);
  saveDB();
  return s;
}

function updateServer(s, b) {
  if (b.name !== undefined) {
    const n = String(b.name).trim().slice(0, 40);
    if (!n) throw httpErr(400, 'Server name is required');
    s.name = n;
  }
  if (b.siteName !== undefined && s.type === 'website') s.siteName = String(b.siteName).trim().slice(0, 60) || s.name;
  if (b.link !== undefined && s.type === 'website' && String(b.link).trim() !== (s.slug || s.domain)) {
    const lk = parseSiteLink(b.link);
    s.slug = lk.slug;
    s.domain = lk.domain;
    // A new domain must be verified again with a fresh token
    s.domainToken = lk.domain ? rnd(12) : '';
    s.domainVerified = false;
  }
  if (b.entry !== undefined && s.type === 'bot') {
    const rel = safeRel(b.entry);
    const full = rel && inDir(srvDir(s.id), rel);
    if (!full || !fs.existsSync(full) || !fs.statSync(full).isFile()) throw httpErr(400, 'File not found');
    s.entry = rel;
    s.entryManual = true;
  }
  if (b.image !== undefined) {
    const img = String(b.image || '');
    if (img && (!/^data:image\/(png|jpeg|gif|webp);base64,/.test(img) || img.length > LIM.avatar * 1.4)) throw httpErr(400, 'Image is invalid or larger than 200 KB');
    s.image = img;
  }
  logLine(s, 'info', 'Settings updated');
}

// One line into a running bot's standard input (Telegram console input)
function writeInput(s, line) {
  const p = procs.get(s.id);
  if (!p || !p.child.stdin || !p.child.stdin.writable) throw httpErr(400, 'The bot is not running');
  p.child.stdin.write(String(line).replace(/[\r\n]+/g, ' ') + '\n');
  logLine(s, 'info', '> ' + String(line).slice(0, 300));
}
function setPower(s, on) {
  if (s.type !== 'bot' && !(s.type === 'website' && s.siteLang !== 'html')) throw httpErr(400, 'Static HTML websites and image servers run automatically');
  if (!on) return stopServer(s);
  if (procs.has(s.id) || installs.has(s.id)) return;
  const err = preflight(s);
  if (err) throw httpErr(400, err);
  // Missing or changed dependencies are installed first; the bot then starts by itself (runInstall with start)
  if (depsNeeded(s)) return runInstall(s, { packages: null, start: true });
  const e2 = startServer(s);
  if (e2) throw httpErr(400, e2);
}

// Accepts either base64 (binary) or text content
const bufferOf = b => typeof b.base64 === 'string' ? Buffer.from(b.base64, 'base64') : Buffer.from(String(b.text ?? ''), 'utf8');

function checkWrite(s, u, rel, newSize) {
  const full = inDir(srvDir(s.id), rel);
  if (!full) throw httpErr(400, 'Invalid path');
  if (fs.existsSync(full) && fs.statSync(full).isDirectory()) throw httpErr(400, 'A folder with the same name already exists');
  const exists = fs.existsSync(full);
  const old = exists ? fs.statSync(full).size : 0;
  const code = codeSize(srvDir(s.id)) - old + newSize;
  const cap = s.type === 'website' ? LIM.site : LIM.bot;
  if (code > cap) throw httpErr(400, 'Code size exceeds the allowed limit');
  const total = dirSize(srvDir(s.id)) - old + newSize;
  if (usedBytes(u.username) - (s.size || 0) + total > u.spaceBytes) throw httpErr(400, 'Not enough storage space');
  if (!exists && listFiles(srvDir(s.id)).length >= LIM.files) throw httpErr(400, 'The number of files exceeds the limit');
  return full;
}
function saveFile(s, u, rel, buf) {
  const full = checkWrite(s, u, rel, buf.length);
  try { fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, buf); }
  catch { throw httpErr(400, 'Invalid path'); }
  refreshSize(s);
  // Re-picked on every save, so main.py still wins when it is uploaded after utils.py
  if (s.type === 'bot' && !s.entryManual) s.entry = firstEntry(srvDir(s.id), s.lang);
  if (s.type === 'website' && s.siteLang === 'java' && /\.jar$/i.test(rel)) s.entry = rel;
  logLine(s, 'ok', `Saved ${rel}`);
}
function removeFile(s, rel) {
  const full = inDir(srvDir(s.id), rel);
  if (!full || !fs.existsSync(full) || fs.statSync(full).isDirectory()) throw httpErr(404, 'File not found');
  fs.rmSync(full, { force: true });
  refreshSize(s);
  if (s.type === 'bot' && s.entry === rel) { s.entryManual = false; s.entry = firstEntry(srvDir(s.id), s.lang); }
  logLine(s, 'warn', `Deleted ${rel}`);
}

function addImage(s, u, b) {
  const mt = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(b.data || ''));
  if (!mt) throw httpErr(400, 'Invalid image format');
  const buf = Buffer.from(mt[2], 'base64');
  if (buf.length > LIM.img) throw httpErr(400, 'Image is larger than 2 MB');
  if (usedBytes(u.username) - (s.size || 0) + buf.length > u.spaceBytes) throw httpErr(400, 'Not enough storage space');
  let alias = String(b.alias || '').trim();
  if (alias && (!/^[A-Za-z0-9_-]{3,30}$/.test(alias) || findImage(alias))) throw httpErr(400, 'Custom link is invalid or already in use');
  if (!alias) do alias = rnd(4); while (findImage(alias));
  const file = alias + IMG_EXT[mt[1]];
  fs.writeFileSync(path.join(DATA, 'images', file), buf);
  s.images ||= [];
  s.images.push({ alias, file, name: String(b.name || 'image').slice(0, 80), size: buf.length, at: now(), views: 0 });
  refreshSize(s);
  logLine(s, 'ok', `Uploaded image: ${alias}`);
}
function removeImage(s, alias) {
  const i = (s.images || []).findIndex(im => im.alias === alias);
  if (i < 0) throw httpErr(404, 'Image not found');
  fs.rmSync(path.join(DATA, 'images', s.images[i].file), { force: true });
  s.images.splice(i, 1);
  refreshSize(s);
  logLine(s, 'warn', `Deleted image: ${alias}`);
}

function deleteServerFully(s) {
  stopServer(s, true);
  for (const im of s.images || []) fs.rmSync(path.join(DATA, 'images', im.file), { force: true });
  fs.rmSync(srvDir(s.id), { recursive: true, force: true });
  delete db.servers[s.id];
}

/* ================= Processes (real bots) ================= */
const procs = new Map(); // serverId -> { child, port, lastTicks, lastAt, paused, stopping }
const restartTimers = new Map();
const restartAttempts = new Map();
let portCursor = 20000;
const nextPort = () => (portCursor = portCursor >= 29999 ? 20000 : portCursor + 1);

function buildCommand(s) {
  const u = db.users[s.owner];
  const q = x => "'" + String(x).replace(/'/g, "'\\''") + "'";
  // RAM is enforced by the monitor (sampleProcs, real RSS). ulimit -v is not used: it counts reserved address
  // space, so ordinary libraries and threads hit "cannot allocate memory" well below the real RAM quota
  if (s.lang === 'py') return { cmd: `exec nice -n 10 python3 -u ${q(s.entry)}` };
  if (s.lang === 'js') return { cmd: `exec nice -n 10 node ${q(s.entry)}` };
  if (s.lang === 'php') { const port = nextPort(); return { port, cmd: `exec nice -n 10 php -S 127.0.0.1:${port} -t .` }; }
  if (s.lang === 'cpp') {
    const src = q(s.entry);
    return { cmd: `g++ -std=c++17 -O2 -pipe ${src} -o ./.host-app && exec nice -n 10 ./.host-app` };
  }
  // Compile every .java file in the folder tree, so the entry point may live in a subfolder
  const main = path.basename(s.entry, '.java');
  const compile = `rm -rf out && mkdir -p out && find . -name '*.java' -print0 | xargs -0 javac -d out || { echo '[error] Java compilation failed, see the errors above' >&2; exit 1; }`;
  return { cmd: `${compile}; exec nice -n 10 java -Xmx${Math.floor(u.ram * 0.7)}m -cp out ${q(main)}` };
}

// Signals the whole process group, so helpers started by the bot (javac, child processes) get it too
function signalProc(p, sig) {
  try { process.kill(-p.child.pid, sig); }
  catch { try { p.child.kill(sig); } catch {} }
}

// Checks that a bot can start at all; returns an Arabic error message, or null when it can
function preflight(s) {
  const entryPath = s.entry ? inDir(srvDir(s.id), s.entry) : null;
  if (!entryPath || !fs.existsSync(entryPath)) return 'Main file not found. Upload the required project files first';
  if (s.type === 'website' && s.siteLang === 'java' && !/\.jar$/i.test(s.entry)) return 'Java websites must upload an executable .jar file named server.jar or set it as the main file';
  const u = db.users[s.owner];
  if (!u || accState(u) !== 'active') return 'Account is not active';
  return null;
}

function buildWebsiteCommand(s) {
  const dir = srvDir(s.id), port = nextPort();
  if (s.siteLang === 'php') return { cmd: 'php', args: ['-S', `127.0.0.1:${port}`, '-t', dir], port };
  if (s.siteLang === 'js') return { cmd: 'node', args: [s.entry], port };
  if (s.siteLang === 'java') return { cmd: 'java', args: ['-jar', s.entry], port };
  return null;
}

// Reads a child's stdout or stderr line by line into the server log. A last line without a newline is flushed when the stream ends
function pipeLines(s, stream, type, prefix = '') {
  const dec = new StringDecoder('utf8');
  let buf = '';
  stream.on('data', d => {
    buf += dec.write(d);
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { logLine(s, type, prefix + buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
    if (buf.length > 4000) { logLine(s, type, prefix + buf); buf = ''; }
  });
  stream.on('end', () => { if (buf) logLine(s, type, prefix + buf); buf = ''; });
}

function startServer(s) {
  const dynamicSite = s.type === 'website' && s.siteLang !== 'html';
  if (s.type !== 'bot' && !dynamicSite) { s.status = 'running'; saveDB(); return null; }
  if (restartTimers.has(s.id)) { clearTimeout(restartTimers.get(s.id)); restartTimers.delete(s.id); }
  if (procs.has(s.id)) return null;
  s.autoRestart = true;
  const err = preflight(s);
  if (err) return err;
  const dir = srvDir(s.id);
  const spec = dynamicSite ? buildWebsiteCommand(s) : buildCommand(s);
  // Never pass platform secrets (admin password, DATA_KEY, Telegram token, etc.) into customer code.
  const runtimeEnv = { PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME: dir, LANG: 'C.UTF-8', PYTHONPATH: path.join(dir, '.libs'), PYTHONDONTWRITEBYTECODE: '1', NODE_ENV: 'production' };
  if (spec.port) runtimeEnv.PORT = String(spec.port);
  const child = dynamicSite
    ? spawn(spec.cmd, spec.args, { cwd: dir, env: runtimeEnv, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
    : spawn('/bin/sh', ['-c', spec.cmd], { cwd: dir, env: runtimeEnv, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  if (!child.pid) return 'Could not start the bot on the server';
  child.stdin.on('error', () => {}); // a bot that exits closes its stdin; that must not crash the platform
  const p = { child, port: spec.port || null, lastTicks: 0, lastAt: 0, paused: false, stopping: false };
  procs.set(s.id, p);
  // A successful launch clears the retry backoff so a later independent crash starts with a short delay.
  const healthyTimer = setTimeout(() => { if (procs.get(s.id) === p) restartAttempts.delete(s.id); }, 60000);
  healthyTimer.unref?.();
  s.status = 'running';
  s.pid = child.pid;
  logLine(s, 'ok', dynamicSite ? `Starting ${({ php: 'PHP website', js: 'Node.js website', java: 'Java website' })[s.siteLang]} — ${s.entry} on port ${spec.port}` : `Starting ${LANGS[s.lang].name} — ${s.entry}`);
  pipeLines(s, child.stdout, 'ok');
  pipeLines(s, child.stderr, 'err');
  child.on('exit', (code, signal) => {
    if (procs.get(s.id) === p) procs.delete(s.id);
    s.pid = null;
    logLine(s, p.stopping ? 'warn' : 'err', `${dynamicSite ? 'Website process' : 'Bot'} exited (code ${code ?? signal})`);
    if (p.stopping || s.autoRestart !== true || !db.servers[s.id]) {
      if (!p.stopping) s.status = 'stopped';
      saveDB();
      return;
    }
    // Unexpected exit: retry with capped exponential backoff. Manual stop disables autoRestart.
    const attempt = (restartAttempts.get(s.id) || 0) + 1;
    restartAttempts.set(s.id, attempt);
    const delay = Math.min(60000, 2000 * (2 ** Math.min(attempt - 1, 5)));
    s.status = 'restarting';
    logLine(s, 'warn', `Unexpected exit. Automatic restart ${attempt} scheduled in ${Math.ceil(delay / 1000)}s`);
    saveDB();
    const timer = setTimeout(() => {
      restartTimers.delete(s.id);
      if (!db.servers[s.id] || s.autoRestart !== true || procs.has(s.id)) return;
      const problem = preflight(s);
      if (problem) {
        s.status = 'error';
        logLine(s, 'err', `Auto-restart blocked: ${problem}. Fix the server files/settings, then start it again.`);
        saveDB();
        return;
      }
      const startError = depsNeeded(s) ? runInstall(s, { packages: null, start: true }) : startServer(s);
      if (startError) {
        s.status = 'error';
        logLine(s, 'err', `Auto-restart failed: ${startError}`);
        saveDB();
      }
    }, delay);
    timer.unref?.();
    restartTimers.set(s.id, timer);
  });
  child.on('error', e => logLine(s, 'err', e.message));
  saveDB();
  return null;
}

function stopServer(s, silent = false) {
  s.autoRestart = false;
  restartAttempts.delete(s.id);
  const rt = restartTimers.get(s.id);
  if (rt) clearTimeout(rt);
  restartTimers.delete(s.id);
  const j = installs.get(s.id);
  if (j) { j.cancelled = true; installs.delete(s.id); signalProc(j, 'SIGTERM'); }
  const p = procs.get(s.id);
  if (p) {
    p.stopping = true;
    procs.delete(s.id);
    signalProc(p, 'SIGCONT');  // wake it first in case the CPU throttle paused it
    signalProc(p, 'SIGTERM');
    if (p.child.exitCode === null && p.child.signalCode === null) {
      const force = setTimeout(() => signalProc(p, 'SIGKILL'), 5000);
      p.child.once('exit', () => clearTimeout(force));
    }
  }
  s.status = 'stopped';
  s.pid = null;
  if (!silent) logLine(s, 'warn', 'Stopped');
  saveDB();
}

/* ================= Dependencies: pip and npm, installed into the server's own folder ================= */
const installs = new Map(); // serverId -> { child, cancelled, start }
const DEPS_FILE = { py: 'requirements.txt', js: 'package.json' };
const dependencyLanguage = s => s.type === 'website' ? s.siteLang : s.lang;
const dependencyFile = s => DEPS_FILE[dependencyLanguage(s)] || null;
const MAX_PKGS = 20;
// Names are checked before they go anywhere. Arguments are passed to the process as an array, never through a shell
const PIP_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(\[[A-Za-z0-9,._-]+\])?((==|>=|<=|~=|!=|>|<)[A-Za-z0-9.*+!_-]+)?$/;
const NPM_RE = /^(@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*(@[A-Za-z0-9.^~*<>=|+_-]+)?$/i;

const fileHash = file => { try { return sha256(fs.readFileSync(file)); } catch { return null; } };

// True when the dependency file changed since the last successful install, or npm's node_modules is missing
function depsNeeded(s) {
  const file = dependencyFile(s);
  if (!file) return false;
  const full = path.join(srvDir(s.id), file);
  if (!fs.existsSync(full)) return false;
  if (fileHash(full) !== s.depsHash) return true;
  return dependencyLanguage(s) === 'js' && !fs.existsSync(path.join(srvDir(s.id), 'node_modules'));
}

function installCommand(s, packages) {
  // Caches go to the platform's temp folder, so they never count against the server's space
  const tmp = path.join(DATA, 'tmp');
  if (s.lang === 'py') {
    // --target puts the libraries in .libs (PYTHONPATH points there) and skips the system-wide pip restrictions
    const args = ['-m', 'pip', 'install', '--no-cache-dir', '--disable-pip-version-check', '--progress-bar', 'off',
      '--retries', '2', '--timeout', '20', '--target', '.libs',
      ...(packages || ['-r', 'requirements.txt'])];
    return { cmd: 'python3', args, env: { PATH: process.env.PATH, HOME: tmp, LANG: 'C.UTF-8' } };
  }
  return {
    cmd: 'npm', args: ['install', '--no-audit', '--no-fund', ...(packages || [])],
    env: { PATH: process.env.PATH, HOME: tmp, LANG: 'C.UTF-8', npm_config_cache: path.join(tmp, 'npm-cache') },
  };
}

// Runs one install and streams its output into the server log. With start: true, the bot starts when it succeeds
function runInstall(s, { packages = null, start = false }) {
  const dir = srvDir(s.id);
  const spec = installCommand(s, packages);
  const what = packages ? packages.join(' ') : dependencyFile(s);
  const child = spawn(spec.cmd, spec.args, { cwd: dir, env: spec.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const job = { child, cancelled: false, start };
  installs.set(s.id, job);
  s.status = 'installing';
  logLine(s, 'ok', `Starting install: ${what}`);
  pipeLines(s, child.stdout, 'info', '[install] ');
  pipeLines(s, child.stderr, 'err', '[install] ');
  let done = false;
  const finish = code => {
    if (done) return;
    done = true;
    if (installs.get(s.id) === job) installs.delete(s.id);
    s.status = 'stopped';
    if (job.cancelled) { logLine(s, 'warn', 'Install cancelled'); return saveDB(); }
    if (code !== 0) {
      logLine(s, 'err', `Install failed (code ${code}). Check the [install] messages above.`);
      // When installation was part of an automatic start/restart, retry transient registry/network failures.
      // Manual installs remain stopped and never unexpectedly launch a server.
      if (job.start && s.autoRestart === true && db.servers[s.id]) {
        const attempt = (restartAttempts.get(s.id) || 0) + 1;
        restartAttempts.set(s.id, attempt);
        const delay = Math.min(60000, 5000 * (2 ** Math.min(attempt - 1, 4)));
        s.status = 'restarting';
        logLine(s, 'warn', `Dependency installation will retry automatically in ${Math.ceil(delay / 1000)}s (attempt ${attempt})`);
        const timer = setTimeout(() => {
          restartTimers.delete(s.id);
          if (!db.servers[s.id] || s.autoRestart !== true || procs.has(s.id) || installs.has(s.id)) return;
          const problem = preflight(s);
          if (problem) { s.status = 'error'; logLine(s, 'err', `Automatic retry blocked: ${problem}`); return saveDB(); }
          runInstall(s, { packages: null, start: true });
        }, delay);
        timer.unref?.();
        restartTimers.set(s.id, timer);
      }
      return saveDB();
    }
    // A full install marks the dependency file as done. A manual install leaves that mark alone, except npm, which edits package.json
    if (!packages || dependencyLanguage(s) === 'js') s.depsHash = fileHash(path.join(dir, dependencyFile(s)));
    if (s.type === 'website' && s.siteLang === 'js') logLine(s, 'info', 'Node.js website dependencies are ready');
    refreshSize(s);
    logLine(s, 'ok', 'Install complete');
    const u = db.users[s.owner];
    if (u && usedBytes(u.username) > u.spaceBytes) {
      logLine(s, 'err', 'Packages exceed the account storage limit. Remove some packages or ask the admin for more space');
    } else if (job.start) {
      const e = startServer(s);
      if (e) logLine(s, 'err', e);
    }
    saveDB();
  };
  child.on('error', e => { logLine(s, 'err', `Could not run ${spec.cmd}: ${e.message}`); finish(-1); });
  child.on('exit', (code, signal) => finish(code ?? (signal ? -1 : 1)));
  saveDB();
  return null;
}

function installPackages(s, b) {
  if (s.type !== 'bot' || !DEPS_FILE[s.lang]) throw httpErr(400, 'Installing is available for Python and JavaScript bots only');
  if (installs.has(s.id)) throw httpErr(400, 'An install is already running');
  if (procs.has(s.id)) throw httpErr(400, 'Stop the bot first, then install packages');
  if (b.packages === undefined) {
    if (!fs.existsSync(path.join(srvDir(s.id), DEPS_FILE[s.lang]))) throw httpErr(400, `There is no ${DEPS_FILE[s.lang]} in the server`);
    return runInstall(s, { packages: null, start: false });
  }
  const list = (Array.isArray(b.packages) ? b.packages : String(b.packages).split(/\s+/))
    .map(x => String(x).trim()).filter(Boolean);
  if (!list.length) throw httpErr(400, 'Enter at least one package name');
  if (list.length > MAX_PKGS) throw httpErr(400, `At most ${MAX_PKGS} packages at a time`);
  const re = s.lang === 'py' ? PIP_RE : NPM_RE;
  const bad = list.find(x => x.length > 120 || !re.test(x));
  if (bad) throw httpErr(400, `Invalid package name: ${bad}`);
  runInstall(s, { packages: list, start: false });
}

// Installed libraries: Python reads the .dist-info folders, npm reads each package.json
function listPackages(s) {
  const dir = srvDir(s.id), out = [];
  try {
    if (s.lang === 'py') {
      const libs = path.join(dir, '.libs');
      if (fs.existsSync(libs)) for (const e of fs.readdirSync(libs)) {
        const m = /^(.+?)-([^-]+)\.dist-info$/.exec(e);
        if (m) out.push({ name: m[1].replace(/_/g, '-'), version: m[2] });
      }
    } else if (s.lang === 'js') {
      const nm = path.join(dir, 'node_modules');
      const read = d => {
        try { const j = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')); out.push({ name: j.name || path.basename(d), version: j.version || '' }); }
        catch {}
      };
      if (fs.existsSync(nm)) for (const e of fs.readdirSync(nm, { withFileTypes: true })) {
        if (!e.isDirectory() || e.name.startsWith('.')) continue;
        if (e.name.startsWith('@')) for (const sub of fs.readdirSync(path.join(nm, e.name))) read(path.join(nm, e.name, sub));
        else read(path.join(nm, e.name));
      }
    }
  } catch {}
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/* Monitor: real RSS from /proc enforces RAM; CPU above quota is throttled with SIGSTOP/SIGCONT */
function sampleProcs() {
  for (const [sid, p] of procs) {
    const s = db.servers[sid];
    const u = s && db.users[s.owner];
    if (!s || !u) { procs.delete(sid); signalProc(p, 'SIGKILL'); continue; }
    let rss = 0, ticks = 0;
    try {
      const m = /VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${p.child.pid}/status`, 'utf8'));
      rss = m ? Number(m[1]) / 1024 : 0;
      const f = fs.readFileSync(`/proc/${p.child.pid}/stat`, 'utf8').split(') ')[1].split(' ');
      ticks = Number(f[11]) + Number(f[12]);
    } catch { continue; } // process already exited; the exit handler updates its state
    const t = now();
    const pct = p.lastAt ? ((ticks - p.lastTicks) / CLK) / ((t - p.lastAt) / 1000) * 100 : 0;
    p.lastTicks = ticks;
    p.lastAt = t;
    s.stats = { ram: Math.round(rss), cpu: Math.round(pct) };
    if (rss > u.ram) {
      logLine(s, 'err', `RAM limit exceeded (${Math.round(rss)} / ${u.ram} MB); process stopped by the resource guard`);
      stopServer(s, true);
      continue;
    }
    if (pct > u.cpu && !p.paused) {
      p.paused = true;
      signalProc(p, 'SIGSTOP');
      setTimeout(() => { p.paused = false; signalProc(p, 'SIGCONT'); }, 1000);
    }
  }
}

/* ================= Zip (uses the system unzip) ================= */
const runCmd = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 60000, maxBuffer: 8 * MB }, (e, so, se) => {
    if (!e) return resolve(so);
    if (e.code === 'ENOENT') return reject(httpErr(500, 'unzip is not installed on the server'));
    reject(httpErr(400, 'The uploaded file is not a valid zip'));
  });
});

// Reads the total uncompressed size from the archive index before extracting anything (zip-bomb guard)
async function zipDeclaredSize(zipPath) {
  const out = await runCmd('unzip', ['-l', zipPath]);
  let total = 0;
  for (const m of out.matchAll(/^\s*(\d+)\s+(\d+)\s+files?\s*$/gm)) total = Number(m[1]);
  return total;
}

/* Extracts into a temp folder first, checks size and links, then copies over the server folder */
async function extractZip(s, base64) {
  const buf = Buffer.from(base64, 'base64');
  if (!buf.length) throw httpErr(400, 'The file is empty');
  if (buf.length > LIM.bot) throw httpErr(400, 'Zip file is larger than 20 MB');
  const cap = s.type === 'website' ? LIM.site : LIM.bot;
  const tmpZip = path.join(DATA, 'tmp', rnd(8) + '.zip');
  const tmpOut = path.join(DATA, 'tmp', rnd(8));
  fs.writeFileSync(tmpZip, buf);
  fs.mkdirSync(tmpOut, { recursive: true });
  try {
    if ((await zipDeclaredSize(tmpZip)) > cap) throw httpErr(400, 'Zip contents exceed the allowed limit');
    await runCmd('unzip', ['-o', '-q', tmpZip, '-d', tmpOut]);
    // A symlink inside the archive could point at host files (db.json, other servers), so it is rejected
    if (hasSymlink(tmpOut)) throw httpErr(400, 'The archive contains symbolic links, which are not allowed');
    const size = dirSize(tmpOut);
    if (size > cap) throw httpErr(400, 'Zip contents exceed the allowed limit');
    const used = usedBytes(s.owner) - (s.size || 0) + size;
    if (used > db.users[s.owner].spaceBytes) throw httpErr(400, 'Not enough storage space for this file');
    try { fs.cpSync(tmpOut, srvDir(s.id), { recursive: true }); }
    catch { throw httpErr(400, 'File or folder name conflict inside the archive'); }
  } finally {
    fs.rmSync(tmpZip, { force: true });
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
}
async function unpackZip(s, base64) {
  await extractZip(s, base64);
  refreshSize(s);
  if (s.type === 'bot' && !s.entryManual) s.entry = firstEntry(srvDir(s.id), s.lang);
  if (s.type === 'website') {
    const files = listFiles(srvDir(s.id)).map(f => f.path);
    if (s.siteLang === 'php') s.entry = ['index.php', 'public/index.php'].find(x => files.includes(x)) || files.find(x => x.endsWith('.php')) || s.entry;
    if (s.siteLang === 'js') s.entry = ['server.js', 'index.js', 'app.js'].find(x => files.includes(x)) || files.find(x => x.endsWith('.js')) || s.entry;
    if (s.siteLang === 'java') s.entry = ['server.jar', 'app.jar'].find(x => files.includes(x)) || files.find(x => x.endsWith('.jar')) || s.entry;
    if (s.siteLang === 'html' && !files.includes('index.html')) logLine(s, 'warn', 'index.html was not found in the archive');
  }
  logLine(s, 'ok', 'Archive extracted');
}

/* ---------- Backups: snapshots of the whole database ---------- */
const BACKUP_DIR = path.join(DATA, 'backups');
const BACKUP_NAME = /^backup-[\w.-]{1,80}\.json$/;
// Copy of the database without the Telegram bot's own saved backups
function snapshotDB() {
  const snap = JSON.parse(JSON.stringify(db));
  if (snap.config?.telegram) delete snap.config.telegram.backups;
  return snap;
}
const validBackup = o => !!o && typeof o === 'object' && !!o.config && typeof o.users === 'object' && typeof o.servers === 'object' && !Array.isArray(o.users);
function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR).filter(n => BACKUP_NAME.test(n)).map(name => {
    const st = fs.statSync(path.join(BACKUP_DIR, name));
    return { name, size: st.size, at: st.mtimeMs };
  }).sort((a, b) => b.at - a.at);
}
function writeBackup(obj) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const name = `backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  fs.writeFileSync(path.join(BACKUP_DIR, name), JSON.stringify(obj, null, 2));
  return name;
}
// Replaces accounts, servers and settings with a backup. Bot tokens and the admin login stay as they are.
// Running bots are stopped first, because their processes belong to the old data
function restoreSnapshot(imported) {
  if (!validBackup(imported)) throw httpErr(400, 'This file is not a valid platform backup');
  for (const sv of Object.values(db.servers)) if ((sv.type === 'bot' || (sv.type === 'website' && sv.siteLang !== 'html')) && procs.has(sv.id)) { try { stopServer(sv); } catch {} }
  const live = db;
  const keep = { telegram: live.config.telegram || null, adminUser: live.config.adminUser, adminHash: live.config.adminHash };
  for (const key of Object.keys(live)) delete live[key];
  for (const [key, value] of Object.entries(imported)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) continue;
    live[key] = value;
  }
  live.config = { ...(imported.config || {}), ...keep };
  live.config.telegram = keep.telegram;
  for (const k of ['users', 'servers', 'sessions', 'apiKeys']) live[k] = nullMap(live[k]);
  live.stats = { total: 0, ...(live.stats || {}) }; live.stats.daily ||= {};
  live.audit ||= []; live.tgLinks ||= {};
  for (const u of Object.values(live.users)) ensureUserFields(u);
  saveDB();
}

/* ================= Public routes: sites, images, webhooks, website slugs and domains ================= */
// Streams a file. Errors are handled here: an unhandled stream error would crash the whole server
function pipeFile(res, full, headers) {
  const stream = fs.createReadStream(full);
  stream.once('open', () => { res.writeHead(200, headers); stream.pipe(res); });
  stream.on('error', () => { if (!res.headersSent) text(res, 404, 'File not found'); else res.destroy(); });
  res.on('close', () => stream.destroy());
}

/* Site links: an exact slug (/mysite), an external verified domain (mysite.com) or the default /s/<id>/ */
const SLUG_RE = /^[A-Za-z0-9_-]{3,40}$/;
const DOMAIN_RE = /^(?=.{4,253}$)(?!-)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/i;
const platformHosts = () => {
  try { return [new URL(process.env.PUBLIC_URL || 'http://localhost').hostname.toLowerCase(), 'localhost']; } catch { return ['localhost']; }
};
const slugTaken = slug => Object.values(db.servers).some(s => s.slug && s.slug.toLowerCase() === slug.toLowerCase());
const domainTaken = d => Object.values(db.servers).some(s => s.domain && s.domain.toLowerCase() === d.toLowerCase());
// Validates what the user typed. The slug is stored exactly as typed; the domain is stored as typed too (matched case-insensitively)
function parseSiteLink(raw) {
  const v = String(raw || '').trim();
  if (!v) return { slug: '', domain: '' };
  if (v.includes('.')) {
    const host = v.replace(/^https?:\/\//i, '').replace(/[/?#].*$/, '').trim();
    if (!DOMAIN_RE.test(host)) throw httpErr(400, 'Invalid domain. Example: mysite.com');
    if (platformHosts().includes(host.toLowerCase())) throw httpErr(400, 'This domain belongs to the platform');
    if (domainTaken(host)) throw httpErr(400, 'This domain is already used by another site');
    return { slug: '', domain: host };
  }
  if (!SLUG_RE.test(v)) throw httpErr(400, 'The link must be 3 to 40 English letters, digits, _ or -');
  if (RESERVED_SLUGS.has(v.toLowerCase()) || slugTaken(v)) throw httpErr(400, 'This link is reserved or already in use');
  return { slug: v, domain: '' };
}
const findSlugSite = slug => Object.values(db.servers).find(s => s.type === 'website' && s.slug === slug);
const findDomainSite = host => Object.values(db.servers).find(s => s.type === 'website' && s.domainVerified && s.domain && s.domain.toLowerCase() === host);
// The owner proves the domain by adding a TXT record: _ico-verify.<domain> = ico-verify=<token>
async function verifyDomain(s) {
  if (!s.domain) throw httpErr(400, 'No domain set for this site');
  let records = [];
  try { records = await require('dns').promises.resolveTxt('_ico-verify.' + s.domain); }
  catch { records = []; }
  const ok = records.some(r => r.join('').trim() === 'ico-verify=' + s.domainToken);
  if (ok) { s.domainVerified = true; logLine(s, 'ok', `Domain ${s.domain} verified`); saveDB(); }
  return ok;
}

function proxyWebsite(req, res, s, reqPath) {
  const p = procs.get(s.id);
  if (!p || !p.port || siteState(s) !== 'running') return text(res, 503, 'Website runtime is not running');
  const targetPath = (reqPath || '/') + (new URL(req.url, 'http://localhost').search || '');
  const up = http.request({ host: '127.0.0.1', port: p.port, path: targetPath, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${p.port}` } }, r => {
    res.writeHead(r.statusCode || 502, r.headers); r.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) text(res, 502, 'Website runtime is not responding'); else res.destroy(); });
  req.pipe(up);
}

function serveSiteFile(req, res, s, reqPath) {
  if (!s || s.type !== 'website' || siteState(s) !== 'running') return text(res, 404, 'Site is unavailable');
  if (s.siteLang && s.siteLang !== 'html') return proxyWebsite(req, res, s, reqPath);
  let decoded;
  try { decoded = decodeURIComponent(reqPath || '/'); }
  catch { return text(res, 400, 'Invalid path'); }
  const rel = decoded === '/' ? '' : safeRel(decoded);
  if (rel === null) return text(res, 400, 'Invalid path');
  const dir = srvDir(s.id);
  let full = rel ? inDir(dir, rel) : path.join(dir, 'index.html');
  if (full && fs.existsSync(full) && fs.statSync(full).isDirectory()) full = path.join(full, 'index.html');
  if (!full || !fs.existsSync(full) || fs.statSync(full).isDirectory()) return text(res, 404, 'File not found');
  if (!rel) { s.views = (s.views || 0) + 1; saveDB(); }
  pipeFile(res, full, {
    'Content-Type': mimeOf(full),
    // Sandboxed origin: the hosted page cannot read the platform's localStorage or API token
    'Content-Security-Policy': 'sandbox allow-scripts allow-forms allow-popups allow-modals',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache',
  });
}

function serveSite(req, res, url) {
  const x = url.pathname.match(/^\/s\/(\w+)(\/.*)?$/);
  const s = x && db.servers[x[1]];
  return serveSiteFile(req, res, s, x ? (x[2] || '/') : '/');
}

function serveImage(res, url) {
  const alias = url.pathname.slice(3);
  const f = findImage(alias);
  if (!f || accState(db.users[f.s.owner]) !== 'active') return text(res, 404, 'Image not found');
  const full = path.join(DATA, 'images', f.im.file);
  if (!fs.existsSync(full)) return text(res, 404, 'Image not found');
  f.im.views = (f.im.views || 0) + 1;
  saveDB();
  pipeFile(res, full, { 'Content-Type': mimeOf(full), 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
}

/* PHP webhook: forwards the request to the PHP built-in server running this bot */
function proxyHook(req, res, url) {
  const x = url.pathname.match(/^\/hook\/(\w+)(\/.*)?$/);
  const s = x && db.servers[x[1]];
  if (!s || s.type !== 'bot' || s.lang !== 'php') return text(res, 404, 'Not found');
  const sub = x[2] || '/';
  // The PHP dev server would also hand out raw files (tokens, configs), so only PHP entry points are forwarded
  if (sub !== '/' && !sub.toLowerCase().endsWith('.php')) return text(res, 404, 'Not found');
  const p = procs.get(s.id);
  if (!p || !p.port || siteState(s) !== 'running') return text(res, 503, 'Bot is stopped');
  s.hits = (s.hits || 0) + 1;
  logLine(s, 'info', `${req.method} ${url.pathname}`);
  const up = http.request({
    host: '127.0.0.1', port: p.port, path: sub + url.search, method: req.method,
    headers: { ...req.headers, host: '127.0.0.1:' + p.port },
  }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on('error', () => { if (!res.headersSent) text(res, 502, 'Bot is not responding'); else res.destroy(); });
  req.pipe(up);
}


function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return text(res, 405, 'method not allowed');
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return text(res, 400, 'bad request'); }
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = inDir(PUBLIC, rel.replace(/^\/+/, ''));
  if (!full) return text(res, 403, 'forbidden');
  fs.readFile(full, (err, data) => {
    if (err) return text(res, 404, 'not found');
    res.writeHead(200, { 'Content-Type': mimeOf(full), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

/* ================= Panel API (/api) ================= */
async function api(req, res, url) {
  const m = req.method;
  const p = url.pathname.slice(4).replace(/\/+$/, '') || '/';
  const b = await readBody(req);

  if (m === 'GET' && p === '/public') return send(res, 200, { platformName: db.config.platformName, broadcast: db.config.broadcast, free: FREE, plans: SITE.plans, bot: BOT_USERNAME, contact: { telegram: SITE.telegram, whatsapp: SITE.whatsapp, email: SITE.email } });

  if (m === 'POST' && p === '/register') {
    if (authLimited(req)) return send(res, 429, { error: 'Too many attempts, try again in 15 minutes' });
    const u = String(b.username || '').trim(), pw = String(b.password || '');
    if (!validUser(u)) return send(res, 400, { error: 'Username: 3 to 20 English letters, digits, or _ . -' });
    if (!validPass(pw)) return send(res, 400, { error: 'Password: at least 8 characters, no Arabic letters' });
    if (isAdminName(u) || findUser(u)) return send(res, 409, { error: 'Username already exists' });
    createUser(u, await hashPassAsync(pw), FREE.days, FREE.gb, FREE.ram, FREE.cpu, clientIp(req), String(b.invite || '').trim());
    return send(res, 200, { token: newSession({ user: u }), admin: false });
  }
  if (m === 'POST' && p === '/login') {
    if (authLimited(req)) return send(res, 429, { error: 'Too many attempts, try again in 15 minutes' });
    // The admin signs in through the same form with the admin username and password
    if (isAdminName(b.username)) {
      if (!(await checkPassAsync(String(b.password || ''), db.config.adminHash))) return send(res, 401, { error: 'Incorrect credentials' });
      if (needsRehash(db.config.adminHash)) db.config.adminHash = await hashPassAsync(String(b.password));
      return send(res, 200, { token: newSession({ admin: true }), admin: true });
    }
    const u = findUser(b.username);
    if (!u || !(await checkPassAsync(String(b.password || ''), u.hash))) return send(res, 401, { error: 'Incorrect credentials' });
    if (needsRehash(u.hash)) u.hash = await hashPassAsync(String(b.password));
    if (accState(u) !== 'active') return send(res, 403, { error: accState(u) === 'banned' ? 'This account is banned' : 'The account has expired' });
    u.lastIp = clientIp(req);
    u.lastLogin = now();
    saveDB();
    return send(res, 200, { token: newSession({ user: u.username }), admin: false });
  }
  const sess = authOf(req);
  if (!sess) return send(res, 401, { error: 'Please log in first' });
  if (m === 'POST' && p === '/logout') { delete db.sessions[sess.token]; saveDB(); return send(res, 200, { ok: true }); }

  if (p === '/admin' || p.startsWith('/admin/')) {
    if (!sess.admin) return send(res, 403, { error: 'This page is for admins only' });
    return await adminApi(res, m, p.slice(6) || '/', b, clientIp(req));
  }
  if (sess.admin) return send(res, 403, { error: 'The admin account can only use the admin section' });

  const u = db.users[sess.user];
  if (!u || accState(u) !== 'active') {
    delete db.sessions[sess.token]; saveDB();
    return send(res, 403, { error: !u ? 'Account not found' : accState(u) === 'banned' ? 'Your account has been banned' : 'Your account has expired' });
  }
  return userApi(res, m, p, b, u, url);
}

async function userApi(res, m, p, b, u, url) {
  if (m === 'GET' && p === '/me') return send(res, 200, userView(u));
  if (m === 'GET' && p === '/servers') return send(res, 200, accServers(u.username).map(s => serverView(s)));
  if (m === 'POST' && p === '/servers') return send(res, 200, serverView(buildServer(u, b), true));
  if (m === 'GET' && p === '/invite') return send(res, 200, { code: u.inviteCode, points: u.points || 0, invited: u.invited || 0, quota: serverQuota(u), cost: SERVER_COST, free: FREE_SERVERS });

  const x = p.match(/^\/servers\/(\w+)(\/.*)?$/);
  if (x) {
    const s = db.servers[x[1]];
    if (!s || s.owner !== u.username) return send(res, 404, { error: 'Server not found' });
    return serverApi(res, m, x[2] || '', b, s, u, url);
  }
  send(res, 404, { error: 'Not found' });
}

async function serverApi(res, m, sub, b, s, u, url) {
  if (m === 'GET' && sub === '') return send(res, 200, serverView(s, true));
  if (m === 'DELETE' && sub === '') { deleteServerFully(s); saveDB(); return send(res, 200, { ok: true }); }
  if (m === 'PATCH' && sub === '') { updateServer(s, b); return send(res, 200, serverView(s, true)); }
  if (m === 'POST' && sub === '/power') { setPower(s, !!b.on); return send(res, 200, serverView(s, true)); }
  if (m === 'POST' && sub === '/domain/verify') {
    if (s.type !== 'website') return send(res, 400, { error: 'Only websites have a domain' });
    const ok = await verifyDomain(s);
    return send(res, ok ? 200 : 400, ok ? serverView(s, true) : { error: 'The TXT record was not found yet. Wait a few minutes after saving it, then try again.' });
  }

  if (s.type === 'photo') {
    if (m === 'POST' && sub === '/images') { addImage(s, u, b); return send(res, 200, serverView(s, true)); }
    const x = sub.match(/^\/images\/(\w[\w-]*)$/);
    if (m === 'DELETE' && x) { removeImage(s, x[1]); return send(res, 200, serverView(s, true)); }
    return send(res, 404, { error: 'Not found' });
  }

  /* bot: dependencies (pip / npm) */
  if (m === 'POST' && sub === '/install') { installPackages(s, b); return send(res, 200, serverView(s, true)); }
  if (m === 'GET' && sub === '/packages') {
    const f = DEPS_FILE[s.lang];
    return send(res, 200, {
      packages: listPackages(s), status: s.status,
      depsFile: f && fs.existsSync(path.join(srvDir(s.id), f)) ? f : null,
    });
  }

  /* website & bot: file management */
  if (m === 'GET' && sub === '/files') return send(res, 200, { files: listFiles(srvDir(s.id)) });

  if (m === 'GET' && sub === '/file') {
    const rel = safeRel(url.searchParams.get('path'));
    const full = rel && inDir(srvDir(s.id), rel);
    if (!full || !fs.existsSync(full) || fs.statSync(full).isDirectory()) return send(res, 404, { error: 'File not found' });
    if (fs.statSync(full).size > MB) return send(res, 400, { error: 'File is larger than 1 MB and cannot be edited' });
    return send(res, 200, { path: rel, text: fs.readFileSync(full, 'utf8') });
  }

  if (m === 'POST' && sub === '/file') {
    const rel = safeRel(b.path);
    if (!rel) return send(res, 400, { error: 'Invalid file name' });
    saveFile(s, u, rel, bufferOf(b));
    return send(res, 200, serverView(s, true));
  }

  if (m === 'DELETE' && sub === '/file') {
    const rel = safeRel(url.searchParams.get('path'));
    if (!rel) return send(res, 400, { error: 'Invalid file name' });
    removeFile(s, rel);
    return send(res, 200, serverView(s, true));
  }

  if (m === 'POST' && sub === '/zip') {
    await unpackZip(s, String(b.data || ''));
    return send(res, 200, serverView(s, true));
  }

  send(res, 404, { error: 'Not found' });
}

/* ================= Admin API ================= */
async function adminApi(res, m, p, b, ip = '') {
  if (p === '/telegram' || p.startsWith('/telegram/')) return send(res, 200, await bot.adminRoute(m, p, b, ip));
  if (m === 'GET' && p === '/stats') {
    const users = Object.values(db.users), srvs = Object.values(db.servers);
    const today = new Date().toISOString().slice(0, 10);
    return send(res, 200, {
      users: users.length,
      activeUsers: users.filter(u => accState(u) === 'active').length,
      bannedUsers: users.filter(u => u.banned).length,
      newToday: users.filter(u => new Date(u.created).toISOString().slice(0, 10) === today).length,
      servers: srvs.length,
      running: srvs.filter(s => s.status === 'running').length,
      byType: { website: srvs.filter(s => s.type === 'website').length, bot: srvs.filter(s => s.type === 'bot').length, photo: srvs.filter(s => s.type === 'photo').length },
      storage: srvs.reduce((t, s) => t + (s.size || 0), 0),
      views: srvs.reduce((t, s) => t + (s.views || 0), 0),
      allocRam: users.reduce((t, u) => t + u.ram, 0),
      allocCpu: users.reduce((t, u) => t + u.cpu, 0),
      processes: procs.size,
      apiKeys: Object.keys(db.apiKeys).length,
    });
  }

  /* VPS-style host info for the admin panel */
  if (m === 'GET' && p === '/system') {
    let disk = null;
    try { const st = fs.statfsSync(DATA); disk = { total: st.blocks * st.bsize, free: st.bfree * st.bsize }; } catch {}
    const cpus = os.cpus();
    return send(res, 200, {
      hostname: os.hostname(), platform: `${os.type()} ${os.release()}`, arch: os.arch(), node: process.version,
      uptime: Math.floor(os.uptime()), processUptime: Math.floor(process.uptime()),
      cpu: { cores: cpus.length, model: cpus[0]?.model || '', load: os.loadavg() },
      memory: { total: os.totalmem(), free: os.freemem() },
      disk, dataDir: DATA, procs: procs.size, pid: process.pid,
      sessions: Object.keys(db.sessions).length,
    });
  }

  /* Terminal: runs one shell command on the host inside the data folder. Admin only, timed out, and audited */
  const dv = p.match(/^\/servers\/(\w+)\/domain\/verify$/);
  if (m === 'POST' && dv) {
    const s = db.servers[dv[1]];
    if (!s || s.type !== 'website') return send(res, 404, { error: 'Website not found' });
    const ok = await verifyDomain(s);
    return send(res, ok ? 200 : 400, ok ? serverView(s) : { error: 'The TXT record was not found yet' });
  }

  if (m === 'POST' && p === '/exec') {
    const cmd = String(b.cmd || '').slice(0, 2000);
    if (!cmd.trim()) return send(res, 400, { error: 'Enter a command' });
    audit('terminal', cmd.slice(0, 200), ip);
    const out = await new Promise(resolve => {
      execFile('/bin/sh', ['-c', cmd], { cwd: DATA, timeout: 20000, maxBuffer: 256 * 1024 }, (err, stdout, stderr) => {
        resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || err?.message || '') });
      });
    });
    return send(res, 200, out);
  }

  /* Backups */
  if (m === 'GET' && p === '/backup/download') {
    audit('backup download', 'database', ip);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="ico-host-backup-${new Date().toISOString().slice(0, 10)}.json"` });
    return res.end(JSON.stringify(snapshotDB(), null, 2));
  }
  if (m === 'POST' && p === '/backup/save') {
    const name = writeBackup(snapshotDB());
    audit('backup save', name, ip);
    return send(res, 200, { name });
  }
  if (m === 'GET' && p === '/backup/list') return send(res, 200, listBackups());
  if (m === 'POST' && p === '/backup/upload') {
    if (!validBackup(b)) return send(res, 400, { error: 'This file is not a valid platform backup' });
    const obj = JSON.parse(JSON.stringify(b));
    if (obj.config?.telegram) delete obj.config.telegram.backups;
    const name = writeBackup(obj);
    audit('backup upload', name, ip);
    return send(res, 200, { name });
  }
  let bk = p.match(/^\/backup\/file\/([^/]+)$/);
  if (bk) {
    const name = decodeURIComponent(bk[1]);
    if (!BACKUP_NAME.test(name)) return send(res, 400, { error: 'Invalid backup name' });
    const file = path.join(BACKUP_DIR, name);
    if (m === 'GET') {
      if (!fs.existsSync(file)) return send(res, 404, { error: 'Backup not found' });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${name}"` });
      return fs.createReadStream(file).pipe(res);
    }
    if (m === 'DELETE') {
      if (!fs.existsSync(file)) return send(res, 404, { error: 'Backup not found' });
      fs.unlinkSync(file); audit('backup delete', name, ip);
      return send(res, 200, { ok: true });
    }
  }
  bk = p.match(/^\/backup\/restore\/([^/]+)$/);
  if (m === 'POST' && bk) {
    const name = decodeURIComponent(bk[1]);
    if (!BACKUP_NAME.test(name)) return send(res, 400, { error: 'Invalid backup name' });
    const file = path.join(BACKUP_DIR, name);
    if (!fs.existsSync(file)) return send(res, 404, { error: 'Backup not found' });
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return send(res, 400, { error: 'The backup file is damaged' }); }
    restoreSnapshot(parsed);
    audit('backup restore', name, ip);
    return send(res, 200, { ok: true, note: 'Restored. Restart the platform so every service uses the restored data.' });
  }

  if (m === 'GET' && p === '/visits') {
    const today = new Date().toISOString().slice(0, 10);
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(now() - i * DAY).toISOString().slice(0, 10);
      days.push({ day: d, visits: db.stats.daily[d] || 0 });
    }
    return send(res, 200, {
      total: db.stats.total || 0,
      today: db.stats.daily[today] || 0,
      uniqueToday: uniqDay.day === today ? uniqDay.ips.size : 0,
      days,
    });
  }
  if (m === 'GET' && p === '/audit') return send(res, 200, db.audit.slice(-100).reverse());
  if (m === 'GET' && p === '/users') return send(res, 200, Object.values(db.users).map(userView));

  if (m === 'POST' && p === '/users') {
    const name = String(b.username || '').trim(), pw = String(b.password || '');
    const days = Math.floor(Number(b.days)), gb = Number(b.gb), ram = Math.floor(Number(b.ram)), cpu = Math.floor(Number(b.cpu));
    if (!validUser(name)) return send(res, 400, { error: 'Username: 3 to 20 English letters, digits, or _ . -' });
    if (!validPass(pw)) return send(res, 400, { error: 'Password: at least 8 characters, no Arabic letters' });
    if (!(days >= 1 && days <= 3650)) return send(res, 400, { error: 'Days must be between 1 and 3650' });
    if (!(gb >= 0.1 && gb <= 1000)) return send(res, 400, { error: 'Storage must be between 0.1 and 1000 GB' });
    if (!(ram >= 64 && ram <= 16384)) return send(res, 400, { error: 'RAM must be between 64 and 16384 MB' });
    if (!(cpu >= 5 && cpu <= 100)) return send(res, 400, { error: 'CPU must be between 5% and 100%' });
    if (isAdminName(name) || findUser(name)) return send(res, 409, { error: 'Username already exists' });
    createUser(name, await hashPassAsync(pw), days, gb, ram, cpu);
    return send(res, 200, userView(db.users[name]));
  }

  const la = p.match(/^\/users\/([\w.-]+)\/login-as$/);
  if (la && m === 'POST') {
    const target = db.users[la[1]];
    if (!target) return send(res, 404, { error: 'Account not found' });
    if (accState(target) !== 'active') return send(res, 400, { error: 'Account is not active' });
    audit('login-as', target.username, ip);
    return send(res, 200, { token: newSession({ user: target.username }), username: target.username });
  }

  let x = p.match(/^\/users\/([\w.-]+)$/);
  if (x) {
    const u = db.users[x[1]];
    if (!u) return send(res, 404, { error: 'Account not found' });
    if (m === 'DELETE') { deleteUser(u.username); audit('delete', u.username, ip); return send(res, 200, { ok: true }); }
    if (m === 'PATCH') {
      if (b.ram !== undefined) { const v = Math.floor(Number(b.ram)); if (!(v >= 64 && v <= 16384)) return send(res, 400, { error: 'RAM must be between 64 and 16384' }); u.ram = v; }
      if (b.cpu !== undefined) { const v = Math.floor(Number(b.cpu)); if (!(v >= 5 && v <= 100)) return send(res, 400, { error: 'CPU must be between 5 and 100' }); u.cpu = v; }
      if (b.days !== undefined) {
        const d = Math.floor(Number(b.days));
        if (!(d >= 1 && d <= 3650)) return send(res, 400, { error: 'Days must be between 1 and 3650' });
        u.expiresAt = Math.max(now(), u.expiresAt) + d * DAY;
        u.days = (u.days || 0) + d;
      }
      if (b.gb !== undefined) {
        const g = Number(b.gb);
        if (!(g >= 0.1 && g <= 1000)) return send(res, 400, { error: 'Storage must be between 0.1 and 1000 GB' });
        u.spaceBytes = Math.round(g * GB);
      }
      if (b.banned !== undefined) u.banned = !!b.banned;
      if (b.unlimited !== undefined) u.unlimited = !!b.unlimited;
      if (b.points !== undefined) {
        const pts = Math.floor(Number(b.points));
        if (!(pts >= 0 && pts <= 1e6)) return send(res, 400, { error: 'Points must be between 0 and 1000000' });
        u.points = pts;
      }
      audit('edit', u.username, ip);
      if (b.password) { if (!validPass(String(b.password))) return send(res, 400, { error: 'Invalid password' }); u.hash = await hashPassAsync(String(b.password)); }
      saveDB();
      return send(res, 200, userView(u));
    }
  }

  if (m === 'GET' && p === '/servers') return send(res, 200, Object.values(db.servers).sort((a, b) => b.createdAt - a.createdAt).map(s => serverView(s)));

  x = p.match(/^\/servers\/(\w+)(\/power)?$/);
  if (x) {
    const s = db.servers[x[1]];
    if (!s) return send(res, 404, { error: 'Server not found' });
    if (m === 'DELETE' && !x[2]) { deleteServerFully(s); saveDB(); return send(res, 200, { ok: true }); }
    if (m === 'POST' && x[2]) { setPower(s, !!b.on); return send(res, 200, serverView(s)); }
  }

  if (m === 'PATCH' && p === '/config') {
    if (b.platformName !== undefined) {
      const n = String(b.platformName).trim().slice(0, 30);
      if (!n) return send(res, 400, { error: 'Platform name is required' });
      db.config.platformName = n;
    }
    if (b.adminPassword) {
      if (String(b.adminPassword).length < 12) return send(res, 400, { error: 'Admin password must be at least 12 characters' });
      db.config.adminHash = await hashPassAsync(String(b.adminPassword));
      // Changing the admin password signs out every admin session
      for (const [t, s] of Object.entries(db.sessions)) if (s.admin) delete db.sessions[t];
    }
    if (b.broadcast !== undefined) {
      const t = String(b.broadcast || '').trim();
      db.config.broadcast = t ? { id: now(), text: t.slice(0, 300) } : null;
    }
    saveDB();
    return send(res, 200, { platformName: db.config.platformName, broadcast: db.config.broadcast });
  }

  /* API keys: the key gives an external bot access to create servers and manage the ones it created */
  if (m === 'GET' && p === '/api-keys') return send(res, 200, Object.values(db.apiKeys).sort((a, b) => b.created - a.created).map(keyView));

  if (m === 'POST' && p === '/api-keys') {
    const name = String(b.name || '').trim().slice(0, 40);
    if (!name) return send(res, 400, { error: 'Enter a name for the key' });
    const scopes = [...new Set((Array.isArray(b.scopes) ? b.scopes : []).filter(s => KEY_SCOPES.includes(s)))];
    if (!scopes.length) return send(res, 400, { error: 'Choose at least one permission' });
    const token = 'ico_' + rnd(24);
    const id = rnd(6);
    db.apiKeys[id] = { id, name, scopes, prefix: token.slice(0, 12), hash: tokHash(token), created: now(), lastUsed: 0 };
    saveDB();
    // The full token is returned only here; the server keeps just its hash
    return send(res, 200, { ...keyView(db.apiKeys[id]), token });
  }

  x = p.match(/^\/api-keys\/(\w+)$/);
  if (x && m === 'DELETE') {
    if (!db.apiKeys[x[1]]) return send(res, 404, { error: 'Key not found' });
    delete db.apiKeys[x[1]];
    saveDB();
    return send(res, 200, { ok: true });
  }

  send(res, 404, { error: 'Not found' });
}

/* ================= Public API v1 (API keys) ================= */
const keyView = k => ({ id: k.id, name: k.name, scopes: k.scopes, prefix: k.prefix, created: k.created, lastUsed: k.lastUsed || null });

function keyFromRequest(req) {
  const raw = String(req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '')).trim();
  if (!raw) return null;
  const h = tokHash(raw);
  const k = Object.values(db.apiKeys).find(x => x.hash === h);
  if (k) return k;
  // Keys created before this version were stored as plain SHA-256. They keep working and are upgraded on first use
  const legacy = Object.values(db.apiKeys).find(x => x.hash === sha256(raw));
  if (legacy) { legacy.hash = h; saveDB(); }
  return legacy || null;
}

async function apiV1(req, res, url) {
  const m = req.method;
  const p = url.pathname.slice(7).replace(/\/+$/, '') || '/';
  const b = await readBody(req);
  const key = keyFromRequest(req);
  if (!key) return send(res, 401, { error: 'API key is invalid or missing (send it in the Authorization: Bearer header)' });
  if (hitBucket(apiHits, key.id, API_MAX, API_WINDOW)) return send(res, 429, { error: 'Too many requests, try again in a minute' });
  key.lastUsed = now();
  saveDB();
  const need = scope => { if (!key.scopes.includes(scope)) throw httpErr(403, `This key does not have the "${scope}" permission`); };
  // A key can only touch servers it created itself
  const own = id => {
    const s = db.servers[id];
    if (!s || s.keyId !== key.id) throw httpErr(404, 'Server not found');
    return s;
  };

  if (m === 'GET' && p === '/me') return send(res, 200, keyView(key));

  if (m === 'GET' && p === '/servers') {
    return send(res, 200, Object.values(db.servers).filter(s => s.keyId === key.id).sort((a, b) => b.createdAt - a.createdAt).map(s => serverView(s)));
  }

  if (m === 'POST' && p === '/servers') {
    need('create');
    const u = findUser(b.owner);
    if (!u) throw httpErr(404, 'Account not found');
    if (accState(u) !== 'active') throw httpErr(403, 'Account is not active');
    const s = buildServer(u, b, 'api', key.id);
    try {
      for (const f of Array.isArray(b.files) ? b.files : []) {
        const rel = safeRel(f?.path);
        if (!rel) throw httpErr(400, 'Invalid file name');
        saveFile(s, u, rel, bufferOf(f));
      }
      if (b.start && s.type === 'bot') setPower(s, true);
    } catch (e) {
      // Creation is all-or-nothing: a failed file or start removes the half-built server
      deleteServerFully(s);
      saveDB();
      throw e;
    }
    return send(res, 200, serverView(s, true));
  }

  const sm = p.match(/^\/servers\/(\w+)(\/.*)?$/);
  if (sm) {
    const s = own(sm[1]);
    const sub = sm[2] || '';
    if (m === 'GET' && sub === '') return send(res, 200, serverView(s, true));
    need('manage');
    const u = db.users[s.owner];
    if (!u) throw httpErr(404, 'Account not found');
    if (m === 'DELETE' && sub === '') { deleteServerFully(s); saveDB(); return send(res, 200, { ok: true }); }
    if (m === 'PATCH' && sub === '') { updateServer(s, b); return send(res, 200, serverView(s, true)); }
    if (m === 'POST' && sub === '/power') { setPower(s, !!b.on); return send(res, 200, serverView(s, true)); }
    if (m === 'GET' && sub === '/files') return send(res, 200, { files: listFiles(srvDir(s.id)) });
    if (m === 'POST' && sub === '/files') {
      const rel = safeRel(b.path);
      if (!rel) throw httpErr(400, 'Invalid file name');
      saveFile(s, u, rel, bufferOf(b));
      return send(res, 200, serverView(s, true));
    }
    if (m === 'DELETE' && sub === '/files') {
      const rel = safeRel(url.searchParams.get('path'));
      if (!rel) throw httpErr(400, 'Invalid file name');
      removeFile(s, rel);
      return send(res, 200, serverView(s, true));
    }
    if (m === 'POST' && sub === '/zip') { await unpackZip(s, String(b.data || '')); return send(res, 200, serverView(s, true)); }
    if (m === 'POST' && sub === '/images' && s.type === 'photo') { addImage(s, u, b); return send(res, 200, serverView(s, true)); }
    const im = sub.match(/^\/images\/(\w[\w-]*)$/);
    if (m === 'DELETE' && im && s.type === 'photo') { removeImage(s, im[1]); return send(res, 200, serverView(s, true)); }
  }

  send(res, 404, { error: 'Route not found' });
}

/* ================= Router ================= */
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pn = url.pathname;
    const proto = String(req.headers['x-forwarded-proto'] || '');
    if (FORCE_HTTPS && process.env.TRUST_PROXY && proto === 'http') { res.writeHead(308, { Location: 'https://' + (req.headers.host || '') + req.url }); return res.end(); }
    // Platform pages can't be framed (clickjacking). User sites and images are excluded on purpose
    if (!pn.startsWith('/s/') && !pn.startsWith('/i/')) {
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'same-origin');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', CSP);
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
      if (FORCE_HTTPS || proto === 'https') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    if (req.method === 'GET' && pn === '/health') return send(res, 200, { ok: true, service: 'ico-host' });
    if (req.method === 'GET' && (pn === '/' || pn === '/index.html')) recordVisit(req);
    if (pn === '/api/v1' || pn.startsWith('/api/v1/')) return await apiV1(req, res, url);
    if (pn.startsWith('/api/')) return await api(req, res, url);
    // A verified custom domain serves its site at the root of that domain
    const host = String(req.headers.host || '').split(':')[0].toLowerCase();
    if (host && !platformHosts().includes(host)) {
      const ds = findDomainSite(host);
      if (ds) return serveSiteFile(req, res, ds, pn);
    }
    if (pn.startsWith('/s/')) return serveSite(req, res, url);
    if (pn.startsWith('/i/')) return serveImage(res, url);
    if (pn.startsWith('/hook/')) return proxyHook(req, res, url);
    // A website's exact slug: /mysite and /mysite/anything
    const first = pn.split('/')[1] || '';
    if (first && !RESERVED_SLUGS.has(first) && SLUG_RE.test(first)) {
      const ss = findSlugSite(first);
      if (ss) {
        if (pn === '/' + first) { res.writeHead(301, { Location: `/${first}/` }); return res.end(); }
        return serveSiteFile(req, res, ss, pn.slice(first.length + 1));
      }
    }
    return serveStatic(req, res, pn);
  } catch (e) {
    if (res.headersSent) return res.end();
    if (!e.status) console.error(e);
    send(res, e.status || 500, { error: e.status ? e.message : 'Internal server error' });
  }
});

/* ================= Boot ================= */
function checkTools() {
  for (const t of ['python3', 'node', 'npm', 'php', 'javac', 'java', 'g++', 'unzip']) {
    try { execFileSync('/bin/sh', ['-c', `command -v ${t}`], { stdio: 'ignore' }); }
    catch { console.warn(`[warning] Tool not installed: ${t} (bots that need it will not work)`); }
  }
  try { execFileSync('python3', ['-m', 'pip', '--version'], { stdio: 'ignore' }); }
  catch { console.warn('[warning] pip is not available. Install python3-pip to install Python packages'); }
}

function setupAdmin() {
  if (process.env.ADMIN_USERNAME) {
    const n = process.env.ADMIN_USERNAME.trim();
    // Admin name may contain single spaces (e.g. "YOUSEF GOOY"); login compares the full trimmed name, so this is safe
    if (!/^[A-Za-z0-9_.-]+( [A-Za-z0-9_.-]+)*$/.test(n) || n.length < 3 || n.length > 30) { console.error('[admin] ADMIN_USERNAME must be 3 to 30 English letters, digits, spaces, or _ . -'); process.exit(1); }
    if (Object.values(db.users).some(u => u.username.toLowerCase() === n.toLowerCase())) { console.error('[admin] ADMIN_USERNAME is already used by a regular account'); process.exit(1); }
    if (n !== db.config.adminUser) { db.config.adminUser = n; writeDB(); }
    console.log(`[admin] admin username: ${n}`);
  }
  if (process.env.ADMIN_PASSWORD) {
    if (process.env.ADMIN_PASSWORD.length < 12) { console.error('[admin] ADMIN_PASSWORD must be at least 12 characters'); process.exit(1); }
    if (!checkPass(process.env.ADMIN_PASSWORD, db.config.adminHash)) {
      db.config.adminHash = hashPass(process.env.ADMIN_PASSWORD);
      writeDB();
      console.log('[admin] Admin password applied from ADMIN_PASSWORD');
    }
  } else if (!db.config.adminHash) {
    // First run with no password set: generate one, print it once, and store only its hash
    const pw = crypto.randomBytes(9).toString('base64url');
    db.config.adminHash = hashPass(pw);
    writeDB();
    console.log('============================================================');
    console.log(`[admin] First run. Admin password: ${pw}`);
    console.log('[admin] Change it in the admin panel > Settings, or start the server with ADMIN_PASSWORD');
    console.log('============================================================');
  }
}

setupAdmin();
// Telegram control bot (telegram-bot.js). It reuses the same functions as the panel, so both stay in sync
const bot = require('./telegram-bot.js')({
  db: () => db, saveDB, now, DAY, FREE, LANGS, validUser, validPass, isAdminName, findUser, accState,
  createUser, hashPassAsync, checkPassAsync, needsRehash, hitBucket, buildServer, setPower, saveFile, unpackZip,
  addImage, installPackages, updateServer, deleteServerFully, writeInput, listFiles, srvDir, httpErr, audit,
  serverQuota, serverView, userView, verifyDomain, parseSiteLink, accServers, deleteUser, refreshSize,
  BRAND_NAME, BOT_USERNAME, FREE_SERVERS, SERVER_COST, INVITE_POINTS, PLANS: SITE.plans, TELEGRAM_HANDLE: SITE.telegram,
  PUBLIC_URL: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
});
const resumeBots = Object.values(db.servers).filter(s => (s.type === 'bot' || (s.type === 'website' && s.siteLang !== 'html')) && s.status === 'running');
for (const s of resumeBots) { s.pid = null; s.autoRestart = true; s.status = 'restarting'; }
checkTools();
setInterval(sampleProcs, 1000);
setInterval(purgeExpired, 60000);

// Background errors are logged instead of killing the platform and every bot on it
process.on('unhandledRejection', e => console.error('[unhandledRejection]', e));
process.on('uncaughtException', e => console.error('[uncaughtException]', e));

const shutdown = () => {
  bot.stop();
  for (const p of procs.values()) signalProc(p, 'SIGTERM');
  for (const j of installs.values()) signalProc(j, 'SIGTERM');
  writeDB();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use` : e.message);
  process.exit(1);
});
server.listen(PORT, '0.0.0.0', () => {
  console.log(`YOUSEF GOO HOST listening on 0.0.0.0:${PORT}`);
  for (const s of resumeBots) {
    const issue = preflight(s);
    if (issue) { s.status = 'error'; logLine(s, 'err', `Startup recovery blocked: ${issue}`); continue; }
    const result = depsNeeded(s) ? runInstall(s, { packages: null, start: true }) : startServer(s);
    if (result) { s.status = 'error'; logLine(s, 'err', `Startup recovery failed: ${result}`); }
  }
  saveDB();
});
