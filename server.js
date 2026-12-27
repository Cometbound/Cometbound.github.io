// Cometbound Games backend: plain Node (18+) plus the "ws" package for multiplayer.
//   GET  /health                -> { ok: true, version, uptime, mp }   (mp = multiplayer protocol, 0 when "ws" is not installed)
//   GET  /api/scores/:game      -> top 20 scores for a game, best first
//   POST /api/scores/:game      -> body { name, score } adds a score
//   GET  /api/skin/:username    -> { name, slim, png } the skin of a Minecraft account, fetched from Mojang (a browser cannot)
//   WS   /mp                    -> ClaudeCraft multiplayer worlds (rooms with a join code; see the handlers below)
//   WS   /play                  -> public duels for CometGuessr and Frontline 2 (a lobby of open games, then a relay)
// Environment variables (all optional):
//   PORT            port to listen on (Render sets this itself)
//   ALLOWED_ORIGIN  the address of the site that may call this server, e.g. https://your-site.example (default: any)
//   DATA_FILE       where scores are saved (default ./data/scores.json); multiplayer worlds go in a "worlds" folder beside it.
//                   Render's free disk is wiped on restart. The creator of a world keeps a copy in their browser and
//                   uploads it again when needed, so worlds survive; attach a Render Disk to keep them on the server too.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
let WebSocketServer = null; try { ({ WebSocketServer } = require('ws')); } catch (e) { console.error('multiplayer is off: run "npm install" to get the ws package'); }
const PORT = +process.env.PORT || 3000, ORIGIN = process.env.ALLOWED_ORIGIN || '*', FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'scores.json');
const VERSION = require('./package.json').version, STARTED = Date.now(), GAMES = /^[a-z0-9-]{1,24}$/, KEEP = 100, MAX_BODY = 2048;
const PROTO = 1, WORLD_DIR = path.join(path.dirname(FILE), 'worlds'), DIMS = ['over', 'nether'];
const MAX_PLAYERS = 8, MAX_ROOMS = 100, MAX_EDITS = 300000, MAX_TILES = 4000, MAX_ITEMS = 1500, DAY_SECONDS = 960, KEEP_DAYS = 30;
const SIZE_LIMIT = { st: 2000, to: 2000, fx: 1000, drop: 1000, admin: 2000, tile: 8000, ent: 100000, save: 24000, chat: 2000, msg: 2000, sys: 1000 };   // bytes per message; others up to 1 MB

// ------------------------------------------------------------------------------------------ high scores
let scores = Object.create(null), dirty = false;                                              // no inherited names, so a game called "constructor" is just a game
try { Object.assign(scores, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { /* no scores yet */ }
function saveScores() { if (!dirty) return; dirty = false; try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(scores)); } catch (e) { console.error('could not save scores:', e.message); } }
const hits = new Map();                                                                    // a small per-address rate limit
function limited(ip) { const now = Date.now(), h = (hits.get(ip) || []).filter(t => now - t < 60000); h.push(now); hits.set(ip, h); return h.length > 240; }
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 60000)) hits.delete(k); }, 60000).unref();
function send(res, code, obj) { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(b), 'Access-Control-Allow-Origin': ORIGIN, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin', 'Cache-Control': 'no-store' }); res.end(b); }
// ------------------------------------------------------------------------------------------ Minecraft skins
// Only Mojang's own hosts are ever contacted, with a checked username, account id and picture address.
const MC_NAME = /^[A-Za-z0-9_]{1,16}$/, skinCache = new Map(), skinHits = new Map();
const mcFetch = url => fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'cometbound-server' } });
const refuse = (code, error) => ({ code, body: { error } });
const BUSY = 'Minecraft is limiting requests right now. Try again in a minute.', DOWN = 'Minecraft\'s account service did not answer properly. Try again later.';
async function lookUpSkin(name) {
  let r = await mcFetch('https://api.mojang.com/users/profiles/minecraft/' + name);
  if (r.status === 403 || r.status >= 500) r = await mcFetch('https://api.minecraftservices.com/minecraft/profile/lookup/name/' + name);   // the newer address of the same lookup
  if (r.status === 404 || r.status === 204) return refuse(404, 'There is no Minecraft account with that username.');
  if (r.status === 429) return refuse(503, BUSY); if (!r.ok) return refuse(502, DOWN);
  const id = String((await r.json()).id || ''); if (!/^[0-9a-f]{32}$/i.test(id)) return refuse(502, DOWN);
  r = await mcFetch('https://sessionserver.mojang.com/session/minecraft/profile/' + id);
  if (r.status === 429) return refuse(503, BUSY); if (r.status !== 200) return refuse(502, DOWN);
  const profile = await r.json(), prop = (profile.properties || []).find(p => p.name === 'textures');
  const skin = prop && ((JSON.parse(Buffer.from(prop.value, 'base64').toString('utf8')).textures) || {}).SKIN;
  if (!skin) return refuse(404, 'That account uses a default Minecraft skin, which cannot be copied here.');
  const at = /^https?:\/\/textures\.minecraft\.net\/texture\/([0-9a-f]{20,80})$/i.exec(skin.url || ''); if (!at) return refuse(502, DOWN);
  r = await mcFetch('https://textures.minecraft.net/texture/' + at[1]); if (!r.ok) return refuse(502, DOWN);
  const png = Buffer.from(await r.arrayBuffer());
  if (png.length > 24000 || png.length < 24 || png.toString('hex', 0, 8) !== '89504e470d0a1a0a') return refuse(502, DOWN);
  return { code: 200, body: { name: cleanName(profile.name || name), slim: !!(skin.metadata && skin.metadata.model === 'slim'), png: 'data:image/png;base64,' + png.toString('base64') } };
}
async function sendSkin(res, ip, name) {
  const key = name.toLowerCase(), now = Date.now(), old = skinCache.get(key);
  if (old && now - old.at < 600000) return send(res, old.code, old.body);
  const h = (skinHits.get(ip) || []).filter(t => now - t < 60000); if (h.length >= 10) return send(res, 429, { error: 'Too many skin lookups. Wait a minute.' });
  h.push(now); skinHits.set(ip, h); if (skinHits.size > 1000) skinHits.delete(skinHits.keys().next().value);
  let out; try { out = await lookUpSkin(name); } catch (e) { console.error('skin lookup failed:', e.message); out = refuse(502, 'Could not reach Minecraft\'s account service. Try again later.'); }
  if (out.code === 200 || out.code === 404) { if (skinCache.size >= 200) skinCache.delete(skinCache.keys().next().value); skinCache.set(key, { at: now, code: out.code, body: out.body }); }
  send(res, out.code, out.body);
}

const server = http.createServer((req, res) => {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  let url; try { url = new URL(req.url, 'http://x'); } catch (e) { return send(res, 400, { error: 'bad address' }); }
  const parts = url.pathname.split('/').filter(Boolean);
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (limited(ip)) return send(res, 429, { error: 'too many requests' });
  if (url.pathname === '/' || url.pathname === '/health') return send(res, 200, { ok: true, name: 'cometbound-server', version: VERSION, uptime: Math.round((Date.now() - STARTED) / 1000), mp: WebSocketServer ? PROTO : 0, play: WebSocketServer ? PLAY_PROTO : 0 });
  if (parts[0] === 'api' && parts[1] === 'skin' && parts.length === 3 && req.method === 'GET') return MC_NAME.test(parts[2]) ? sendSkin(res, ip, parts[2]) : send(res, 400, { error: 'That is not a Minecraft username.' });
  if (parts[0] === 'api' && parts[1] === 'scores' && GAMES.test(parts[2] || '') && parts.length === 3) {
    const game = parts[2];
    if (req.method === 'GET') return send(res, 200, { game, scores: (scores[game] || []).slice(0, 20) });
    if (req.method === 'POST') {
      let body = ''; req.on('data', c => { body += c; if (body.length > MAX_BODY) req.destroy(); });
      req.on('end', () => {
        let d; try { d = JSON.parse(body); } catch (e) { return send(res, 400, { error: 'bad json' }); }
        const name = String(d.name || 'Player').replace(/[^\w .-]/g, '').trim().slice(0, 16) || 'Player', score = Number(d.score);
        if (!isFinite(score) || score < 0 || score > 1e9) return send(res, 400, { error: 'bad score' });
        const list = scores[game] = scores[game] || []; list.push({ name, score: Math.round(score), t: Date.now() }); list.sort((a, b) => b.score - a.score); list.length = Math.min(list.length, KEEP); dirty = true;
        send(res, 201, { ok: true, rank: list.findIndex(s => s.name === name && s.score === Math.round(score)) + 1 });
      });
      return;
    }
  }
  send(res, 404, { error: 'not found' });
});

// ------------------------------------------------------------------------------------------ multiplayer worlds
const rooms = new Map();                                                                    // join code -> room
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const hash = key => crypto.createHash('sha256').update(String(key)).digest('hex');
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const num = (v, d = 0) => (typeof v === 'number' && isFinite(v) ? v : d);
const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const cleanName = s => String(s || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 16) || 'Player';
const cleanSkin = s => (typeof s === 'string' && s.startsWith('data:image/png;base64,') && s.length < 40000 ? s : '');
const cleanStack = s => (s && int(s.id, 1, 2000) && int(s.count, 1, 64) ? { id: s.id, count: s.count, dur: typeof s.dur === 'number' ? s.dur : undefined } : null);
const cleanMeta = m => ({ seed: num(m.seed) | 0, type: ['inland', 'flat', 'island', 'floating'].includes(m.type) ? m.type : 'inland', theme: ['normal', 'paradise', 'woods', 'hell'].includes(m.theme) ? m.theme : 'normal', size: [0, 64, 128, 256].includes(m.size) ? m.size : 0, mode: m.mode === 'creative' ? 'creative' : 'survival', commands: m.commands !== false });
const roomFile = code => path.join(WORLD_DIR, code + '.json');

function makeRoom(code, data) {
  const w = obj(data.world), r = {
    code, keyHash: String(data.keyHash || ''), meta: cleanMeta(obj(data.meta)), rev: num(data.rev) | 0,
    edits: {}, tiles: {}, players: new Map(), items: new Map(), vehicles: new Map(), clients: new Map(), nextId: 1, order: 1, auth: { over: null, nether: null }, dirty: true, idle: Date.now(), tAt: Date.now(),
    world: { tod: num(w.tod, .08), weather: { on: !!obj(w.weather).on, thunder: !!obj(w.weather).thunder }, peaceful: !!w.peaceful, pvp: w.pvp !== false },
  };
  for (const d of DIMS) {
    r.edits[d] = new Map(); r.tiles[d] = new Map();
    for (const [k, v] of Object.entries(obj(obj(data.edits)[d]))) if (r.edits[d].size < MAX_EDITS && /^-?\d+,\d+,-?\d+$/.test(k) && int(v, 0, 65535)) r.edits[d].set(k, v);
    for (const [k, v] of Object.entries(obj(obj(data.tiles)[d]))) if (r.tiles[d].size < MAX_TILES && /^-?\d+,\d+,-?\d+$/.test(k)) r.tiles[d].set(k, cleanTile(v));
  }
  for (const [k, v] of Object.entries(obj(data.players))) if (r.players.size < 64 && JSON.stringify(v).length < 20000) r.players.set(cleanName(k), v);
  for (const [k, v] of Object.entries(obj(data.vehicles))) if (r.vehicles.size < 64 && v && DIMS.includes(v.d)) r.vehicles.set(k.slice(0, 24), v);
  return r;
}
function cleanTile(t) {
  t = obj(t); if (Array.isArray(t.chest)) return { chest: Array.from({ length: 27 }, (_, i) => cleanStack(t.chest[i])) };
  if (typeof t.text === 'string') return { text: t.text.slice(0, 60) };
  return { in: cleanStack(t.in), fuel: cleanStack(t.fuel), out: cleanStack(t.out), burn: num(t.burn), burnMax: num(t.burnMax), cook: num(t.cook) };
}
function tileChange(t, f, v) {
  if (/^c\d+$/.test(f) && t.chest) { const i = +f.slice(1); if (i < 27) t.chest[i] = cleanStack(v); }
  else if (f === 'in' || f === 'fuel' || f === 'out') t[f] = cleanStack(v);
  else if (f === 'p' && Array.isArray(v)) { t.burn = num(v[0]); t.burnMax = num(v[1]); t.cook = num(v[2]); }
  else if (f === 'text') t.text = String(v).slice(0, 60);
}
const plainRoom = r => ({ code: r.code, keyHash: r.keyHash, meta: r.meta, rev: r.rev, world: Object.assign({}, r.world, { tod: todNow(r) }),
  edits: { over: Object.fromEntries(r.edits.over), nether: Object.fromEntries(r.edits.nether) }, tiles: { over: Object.fromEntries(r.tiles.over), nether: Object.fromEntries(r.tiles.nether) },
  players: Object.fromEntries(r.players), vehicles: Object.fromEntries(r.vehicles) });
function writeRoom(r) { if (!r.dirty) return; r.dirty = false; try { fs.mkdirSync(WORLD_DIR, { recursive: true }); fs.writeFileSync(roomFile(r.code) + '.tmp', JSON.stringify(plainRoom(r))); fs.renameSync(roomFile(r.code) + '.tmp', roomFile(r.code)); } catch (e) { console.error('could not save world', r.code, e.message); } }
function getRoom(code) {
  if (!CODE_RE.test(code)) return null; let r = rooms.get(code); if (r) return r;
  try { r = makeRoom(code, JSON.parse(fs.readFileSync(roomFile(code), 'utf8'))); } catch (e) { return null; }
  r.dirty = false; rooms.set(code, r); return r;
}
function newCode() { for (;;) { let c = ''; for (let i = 0; i < 6; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]; if (!rooms.has(c) && !fs.existsSync(roomFile(c))) return c; } }
try { for (const f of fs.readdirSync(WORLD_DIR)) { const p = path.join(WORLD_DIR, f); if (Date.now() - fs.statSync(p).mtimeMs > KEEP_DAYS * 864e5) fs.unlinkSync(p); } } catch (e) { /* no worlds yet */ }

const todNow = r => (r.clients.size ? (r.world.tod + (Date.now() - r.tAt) / 1000 / DAY_SECONDS) % 1 : r.world.tod);
function setTod(r, t) { r.world.tod = ((t % 1) + 1) % 1; r.tAt = Date.now(); }
const post = (c, o) => { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(o)); };
function broadcast(r, o, except, dim) { const s = JSON.stringify(o); for (const c of r.clients.values()) if (c !== except && (!dim || c.dim === dim) && c.ws.readyState === 1) c.ws.send(s); }
const worldMsg = r => ({ t: 'world', tod: todNow(r), weather: r.world.weather, peaceful: r.world.peaceful, pvp: r.world.pvp });
function fail(c, msg) { post(c, { t: 'error', msg }); c.ws.close(); }
// the player in charge of creatures, growth and weather in each dimension: the longest connected one whose page is visible
function assignAuth(r) {
  const next = {}; for (const d of DIMS) { const list = [...r.clients.values()].filter(c => c.dim === d).sort((a, b) => a.order - b.order); next[d] = (list.find(c => !c.hidden) || list[0] || {}).id || null; }
  if (next.over !== r.auth.over || next.nether !== r.auth.nether) { r.auth = next; broadcast(r, Object.assign({ t: 'auth' }, next)); }
}
const card = c => ({ id: c.id, name: c.name, skin: c.skin, slim: c.slim, dim: c.dim, st: c.st });
const dimItems = (r, d) => [...r.items.values()].filter(i => i.d === d).map(i => i.it);
const dimVehicles = (r, d) => [...r.vehicles.values()].filter(v => v.d === d).map(v => v.v);

function join(c, r, owner) {
  let name = c.name;
  for (const o of [...r.clients.values()]) if (o.dev && o.dev === c.dev && o.name.toLowerCase() === name.toLowerCase()) { leave(o, true); o.ws.close(4000, 'joined again'); }
  if (r.clients.size >= MAX_PLAYERS) return fail(c, 'That world is full.');
  const used = new Set([...r.clients.values()].map(o => o.name.toLowerCase())); for (let n = 2; used.has(name.toLowerCase()); n++) name = c.name.slice(0, 14) + n;
  if (!r.clients.size) r.tAt = Date.now();
  c.name = name; c.owner = owner; c.room = r; c.id = r.nextId++; c.order = r.order++;
  const connected = n => [...r.clients.values()].some(o => o.name === n);
  const renamed = c.dev && !r.players.has(name) && [...r.players].find(([n, d]) => d && d.dev === c.dev && !connected(n));   // same browser, new username
  const saved = r.players.get(name) || (renamed ? renamed[1] : null); c.dim = saved && saved.dim === 'nether' ? 'nether' : 'over';
  const others = [...r.clients.values()].map(card);
  r.clients.set(c.id, c); assignAuth(r);
  post(c, { t: 'joined', you: c.id, code: r.code, owner, name, meta: r.meta, rev: r.rev, world: worldMsg(r), players: others, me: saved, pdata: owner ? Object.fromEntries(r.players) : undefined,
    edits: { over: Object.fromEntries(r.edits.over), nether: Object.fromEntries(r.edits.nether) }, tiles: { over: Object.fromEntries(r.tiles.over), nether: Object.fromEntries(r.tiles.nether) },
    items: dimItems(r, c.dim), vehicles: dimVehicles(r, c.dim), auth: r.auth });
  broadcast(r, { t: 'join', p: card(c) }, c);
}
function leave(c, silent) {
  const r = c.room; if (!r || !r.clients.has(c.id)) return; const tod = todNow(r);
  r.clients.delete(c.id); c.room = null; if (!r.clients.size) { r.world.tod = tod; r.idle = Date.now(); r.dirty = true; writeRoom(r); }
  broadcast(r, { t: 'leave', id: c.id, name: c.name, silent: !!silent }); assignAuth(r);
}
function hello(c, m) {
  if (m.v !== PROTO) return fail(c, 'The game and the server are different versions. Reload the page, and redeploy the server if it is out of date.');
  c.name = cleanName(m.name); c.skin = cleanSkin(m.skin); c.slim = !!m.slim; c.dev = String(m.dev || '').slice(0, 40);
  const key = String(m.key || '').slice(0, 80);
  if (m.t === 'create') {
    if (!key) return fail(c, 'Missing owner key.'); if (rooms.size >= MAX_ROOMS) return fail(c, 'The server has too many worlds open. Try again later.');
    const r = makeRoom(newCode(), { keyHash: hash(key), meta: m.meta, world: m.world }); rooms.set(r.code, r); return join(c, r, true);
  }
  const code = String(m.code || '').toUpperCase(); if (!CODE_RE.test(code)) return fail(c, 'A world code is 6 letters and numbers.');
  let r = getRoom(code); const owner = !!(r && key && hash(key) === r.keyHash);
  if (m.t === 'join') {
    if (!r) return key ? post(c, { t: 'need' }) : fail(c, 'That world is not on the server right now. Ask its creator to open it, then join again.');
    if (owner && (num(m.rev) | 0) > r.rev) return post(c, { t: 'need' });                  // the creator's copy is newer than the server's
    return join(c, r, owner);
  }
  if (m.t === 'restore' && key) {
    if (r && r.keyHash !== hash(key)) return fail(c, 'That code belongs to another world.');
    const data = obj(m.data);
    if (r && r.rev >= (num(data.rev) | 0)) return join(c, r, true);
    if (r) for (const o of [...r.clients.values()]) { leave(o, true); o.ws.close(4001, 'world updated'); }
    r = makeRoom(code, Object.assign({}, data, { keyHash: hash(key) })); rooms.set(code, r); writeRoom(r); return join(c, r, true);
  }
  fail(c, 'Unknown request.');
}
const handlers = {
  b(c, r, m) {                                                                             // block changes: [x, y, z, id, meta, ...]
    const d = DIMS.includes(m.d) ? m.d : 'over', a = Array.isArray(m.c) ? m.c : [], out = [];
    for (let i = 0; i + 4 < a.length && i < 100000; i += 5) {
      const [x, y, z, id, meta] = a.slice(i, i + 5); if (!int(x, -2000000, 2000000) || !int(y, 0, 63) || !int(z, -2000000, 2000000) || !int(id, 0, 255) || !int(meta, 0, 255)) continue;
      const k = x + ',' + y + ',' + z; if (!r.edits[d].has(k) && r.edits[d].size >= MAX_EDITS) continue;
      r.edits[d].set(k, id | (meta << 8)); if (id !== 34 && id !== 44 && id !== 48) r.tiles[d].delete(k); out.push(x, y, z, id, meta);
    }
    if (out.length) { r.rev++; r.dirty = true; broadcast(r, { t: 'b', d, c: out, rev: r.rev }, c); }
    post(c, { t: 'ack', s: m.s, rev: r.rev });
  },
  tile(c, r, m) {                                                                          // one field of a chest, furnace or sign
    const d = DIMS.includes(m.d) ? m.d : 'over', k = String(m.k), f = String(m.f); if (!/^-?\d+,\d+,-?\d+$/.test(k)) return;
    let t = r.tiles[d].get(k); if (!t) { if (r.tiles[d].size >= MAX_TILES) return; t = cleanTile(m.full); r.tiles[d].set(k, t); } else tileChange(t, f, m.v);
    r.rev++; r.dirty = true; broadcast(r, { t: 'tile', d, k, f, v: m.v, full: t, rev: r.rev }, c);
  },
  st(c, r, m) { c.st = obj(m.s); broadcast(r, { t: 'st', id: c.id, s: c.st }, c); },
  ent(c, r, m) {                                                                           // creatures (from the player in charge) and vehicles (from whoever drives them)
    const d = DIMS.includes(m.d) ? m.d : 'over', out = { t: 'ent', from: c.id, d };
    if (Array.isArray(m.m) && r.auth[d] === c.id) out.m = m.m.slice(0, 200);
    if (Array.isArray(m.v)) { out.v = m.v.slice(0, 32); for (const v of out.v) if (v && typeof v.vid === 'string' && v.vid.length <= 24 && (r.vehicles.has(v.vid) || r.vehicles.size < 64) && JSON.stringify(v).length < 4000) r.vehicles.set(v.vid, { d, v }); }
    if (out.m || out.v) broadcast(r, out, c, d);
  },
  fx(c, r, m) { const d = DIMS.includes(m.d) ? m.d : 'over', f = obj(m.f); if (f.k === 'vgone') r.vehicles.delete(String(f.vid)); broadcast(r, { t: 'fx', from: c.id, d, f }, c, d); },
  drop(c, r, m) {
    const d = DIMS.includes(m.d) ? m.d : 'over', it = obj(m.it); if (typeof it.eid !== 'string' || it.eid.length > 24 || !cleanStack(it)) return;
    if (r.items.size >= MAX_ITEMS) r.items.delete(r.items.keys().next().value);
    const clean = Object.assign({ eid: it.eid, x: num(it.x), y: num(it.y), z: num(it.z), vx: num(it.vx), vy: num(it.vy), vz: num(it.vz) }, cleanStack(it));
    r.items.set(it.eid, { d, it: clean, at: Date.now() }); broadcast(r, { t: 'drop', d, it: clean }, c, d);
  },
  take(c, r, m) {                                                                          // picking up an item: only the first to ask gets it
    const eid = String(m.eid);
    if (r.items.delete(eid)) broadcast(r, { t: 'taken', eid, by: c.id }); else post(c, { t: 'taken', eid, by: null });
  },
  chat(c, r, m) { const text = String(m.text || '').trim().slice(0, 200); if (text) broadcast(r, { t: 'chat', name: c.name, text, k: m.k === 'me' || (m.k === 'say' && c.owner) ? m.k : undefined }); },
  msg(c, r, m) { const o = r.clients.get(m.to), text = String(m.text || '').trim().slice(0, 200); if (o && text) post(o, { t: 'msg', from: c.name, text }); },
  sys(c, r, m) { const text = String(m.text || '').trim().slice(0, 100); if (text) broadcast(r, { t: 'sys', text: c.name + ' ' + text }, c); },
  to(c, r, m) { const o = r.clients.get(m.to); if (o) post(o, { t: 'from', from: c.id, m: obj(m.m) }); },               // play between two players (hits, hurting, creatures)
  admin(c, r, m) { const o = r.clients.get(m.to); if (c.owner && r.meta.commands && o) post(o, { t: 'admin', from: c.name, op: obj(m.op) }); },
  kick(c, r, m) { const o = r.clients.get(m.to); if (c.owner && o && o !== c) { post(o, { t: 'kicked' }); leave(o); o.ws.close(4002, 'kicked'); } },
  world(c, r, m) {                                                                         // world settings: the creator only
    if (!c.owner) return;
    if (typeof m.tod === 'number' && isFinite(m.tod)) setTod(r, m.tod);
    if (m.weather) r.world.weather = { on: !!m.weather.on, thunder: !!m.weather.thunder };
    if (typeof m.peaceful === 'boolean') r.world.peaceful = m.peaceful;
    if (typeof m.pvp === 'boolean') r.world.pvp = m.pvp;
    r.dirty = true; broadcast(r, worldMsg(r), c);
  },
  wx(c, r, m) { if (r.auth.over !== c.id) return; r.world.weather = { on: !!m.on, thunder: !!m.thunder }; broadcast(r, worldMsg(r), c); },
  sleep(c, r) {
    if (Math.sin(todNow(r) * 2 * Math.PI) > 0 && !r.world.weather.on) return;
    setTod(r, .03); r.world.weather = { on: false, thunder: false }; r.dirty = true; broadcast(r, worldMsg(r)); broadcast(r, { t: 'sys', text: c.name + ' slept. Good morning!' });
  },
  save(c, r, m) {
    const data = obj(m.data); if (JSON.stringify(data).length > 20000 || r.players.size >= 64 && !r.players.has(c.name)) return;
    if (c.dev) { data.dev = c.dev; for (const [n, d] of r.players) if (n !== c.name && d && d.dev === c.dev && ![...r.clients.values()].some(o => o.name === n)) r.players.delete(n); }
    r.players.set(c.name, data); r.dirty = true; for (const o of r.clients.values()) if (o.owner && o !== c) post(o, { t: 'pdata', name: c.name, data });
  },
  dim(c, r, m) { if (!DIMS.includes(m.d)) return; c.dim = m.d; assignAuth(r); post(c, { t: 'dimdata', d: m.d, items: dimItems(r, m.d), vehicles: dimVehicles(r, m.d) }); broadcast(r, { t: 'pdim', id: c.id, d: m.d }, c); },
  vis(c, r, m) { c.hidden = !!m.h; assignAuth(r); },
};

// ------------------------------------------------------------------------------------------ public duels (CometGuessr, Frontline 2)
// A lobby of open games anyone can join, then a plain relay between the players. The games themselves run in the browsers.
const PLAY_PROTO = 1, PLAY_GAMES = ['geo', 'fl2'], MAX_LOBBIES = 200, MAX_PLAY_MSG = 400000;
const lobbies = new Map(), watchers = new Set();                                            // id -> lobby; sockets looking at the list
let lobbyId = 1;
const plain = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').slice(0, n);
const smallJson = v => { try { const s = JSON.stringify(v === undefined ? null : v); return s.length <= 4000 ? JSON.parse(s) : null; } catch (e) { return null; } };
const openList = game => [...lobbies.values()].filter(l => !l.started && l.game === game).slice(0, 50).map(l => ({ id: l.id, name: l.members[0].name, info: l.info, seats: l.seats, taken: l.members.length }));
function tellWatchers(game) { const s = JSON.stringify({ t: 'list', rooms: openList(game) }); for (const c of watchers) if (c.game === game && c.ws.readyState === 1) c.ws.send(s); }
function seatInfo(l) { for (const c of l.members) post(c, { t: 'wait', id: l.id, seats: l.seats, names: l.members.map(m => m.name) }); }
function quit(c) {
  const l = c.lobby; if (!l) return; c.lobby = null;
  const i = l.members.indexOf(c); if (i < 0) return;
  if (l.started) {                                                                          // a match cannot go on a player short: tell the others and close it
    for (const o of l.members) if (o !== c) { o.lobby = null; post(o, { t: 'gone', from: i, name: c.name }); }
    lobbies.delete(l.id); return;
  }
  l.members.splice(i, 1);
  if (i === 0) { for (const o of l.members) { o.lobby = null; watchers.add(o); post(o, { t: 'error', msg: 'The player who opened that game left.' }); } lobbies.delete(l.id); }
  else seatInfo(l);
  tellWatchers(l.game);
}
function sit(c, l, extra) {
  watchers.delete(c); c.lobby = l; c.extra = smallJson(extra); l.members.push(c);
  if (l.members.length < l.seats) seatInfo(l);
  else {
    l.started = true; const used = new Set(), names = l.members.map(m => { let n = m.name; for (let k = 2; used.has(n.toLowerCase()); k++) n = m.name.slice(0, 14) + k; used.add(n.toLowerCase()); return n; });
    l.members.forEach((m, i) => post(m, { t: 'start', you: i, names, setup: l.setup, extras: l.members.map(o => o.extra) }));
  }
  tellWatchers(l.game);
}
function playMessage(c, m, size) {
  if (!c.game) {
    if (m.t !== 'hello') return;
    if (m.v !== PLAY_PROTO || !PLAY_GAMES.includes(m.game)) return fail(c, 'The game and the server are different versions. Reload the page, and redeploy the server if it is out of date.');
    c.game = m.game; c.name = cleanName(m.name); watchers.add(c); return post(c, { t: 'list', rooms: openList(c.game) });
  }
  if (m.t === 'm') { const l = c.lobby; if (l && l.started && size <= MAX_PLAY_MSG) { const from = l.members.indexOf(c), s = JSON.stringify({ t: 'm', from, d: m.d }); for (const o of l.members) if (o !== c && o.ws.readyState === 1) o.ws.send(s); } return; }
  if (size > 10000) return;
  if (m.t === 'hb') return post(c, { t: 'hb' });                                              // lets a player tell their own dropped link from a silent opponent
  if (m.t === 'host' && !c.lobby) {
    if (lobbies.size >= MAX_LOBBIES) return post(c, { t: 'error', msg: 'The server has too many games open. Try again in a minute.' });
    const l = { id: String(lobbyId++), game: c.game, seats: int(m.seats, 2, 3) ? m.seats : 2, info: plain(m.info, 140), setup: smallJson(m.setup), members: [], started: false };
    lobbies.set(l.id, l); return sit(c, l, m.extra);
  }
  if (m.t === 'join' && !c.lobby) {
    const l = lobbies.get(String(m.id));
    if (!l || l.started || l.game !== c.game) { post(c, { t: 'error', msg: 'That game is no longer open.' }); return post(c, { t: 'list', rooms: openList(c.game) }); }
    return sit(c, l, m.extra);
  }
  if (m.t === 'leave') { quit(c); watchers.add(c); post(c, { t: 'list', rooms: openList(c.game) }); }
}

if (WebSocketServer) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 }), duels = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });
  server.on('upgrade', (req, sock, head) => {                                               // one door, two services
    const where = String(req.url).split('?')[0], to = where === '/mp' ? wss : where === '/play' ? duels : null;
    if (!to || (ORIGIN !== '*' && req.headers.origin !== ORIGIN)) { sock.on('error', () => {}); return sock.end('HTTP/1.1 ' + (to ? '401 Unauthorized' : '404 Not Found') + '\r\nConnection: close\r\n\r\n'); }
    to.handleUpgrade(req, sock, head, ws => to.emit('connection', ws, req));
  });
  duels.on('connection', ws => {
    const c = { ws, game: null, lobby: null, tokens: 600, at: Date.now() }; ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', (raw, binary) => {
      const now = Date.now(); c.tokens = Math.min(600, c.tokens + (now - c.at) * .2) - 1; c.at = now; if (c.tokens < 0) return ws.close(1008, 'too many messages');
      if (binary) return; let m; try { m = JSON.parse(raw); } catch (e) { return; } if (!m || typeof m.t !== 'string') return;
      try { playMessage(c, m, raw.length); } catch (e) { console.error('bad play message', m.t, e.message); }
    });
    ws.on('close', () => { watchers.delete(c); quit(c); });
    ws.on('error', () => {});
  });
  wss.on('connection', ws => {
    const c = { ws, room: null, tokens: 600, at: Date.now() }; ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', (raw, binary) => {
      const now = Date.now(); c.tokens = Math.min(600, c.tokens + (now - c.at) * .2) - 1; c.at = now; if (c.tokens < 0) return ws.close(1008, 'too many messages');
      if (binary) return; let m; try { m = JSON.parse(raw); } catch (e) { return; } if (!m || typeof m.t !== 'string') return;
      try {
        if (!c.room) hello(c, m);
        else if (raw.length <= (SIZE_LIMIT[m.t] || 1e6) && Object.prototype.hasOwnProperty.call(handlers, m.t)) handlers[m.t](c, c.room, m);
      } catch (e) { console.error('bad message', m.t, e.message); }
    });
    ws.on('close', () => leave(c));
    ws.on('error', () => {});
  });
  setInterval(() => { for (const ws of [...wss.clients, ...duels.clients]) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; ws.ping(); } }, 30000).unref();
  setInterval(() => { for (const r of rooms.values()) if (r.clients.size) broadcast(r, worldMsg(r)); }, 5000).unref();
}
setInterval(() => {                                                                        // save what changed; forget rooms nobody has used for a while
  saveScores();
  for (const [code, r] of rooms) {
    for (const [k, i] of r.items) if (Date.now() - i.at > 300000) r.items.delete(k);
    writeRoom(r); if (!r.clients.size && Date.now() - r.idle > 600000) rooms.delete(code);
  }
}, 15000).unref();
process.on('SIGTERM', () => { saveScores(); for (const r of rooms.values()) writeRoom(r); process.exit(0); });
server.listen(PORT, () => console.log('Cometbound server ' + VERSION + ' listening on ' + PORT + (WebSocketServer ? ' (multiplayer on)' : '')));
