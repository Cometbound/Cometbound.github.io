// Cometbound Games backend. No dependencies: plain Node (18+).
//   GET  /health                -> { ok: true, version, uptime }
//   GET  /api/scores/:game      -> top 20 scores for a game, best first
//   POST /api/scores/:game      -> body { name, score } adds a score
//   GET  /api/messages?since=N&name=X -> messages with id > N (and how many devices are online)
//   POST /api/messages          -> body { name, text } sends a message to every device (Debug tab)
// Environment variables (all optional):
//   PORT            port to listen on (Render sets this itself)
//   ALLOWED_ORIGIN  the address of the site that may call this server, e.g. https://your-site.example (default: any)
//   DATA_FILE       where scores are saved (default ./data/scores.json). Render's free disk is wiped on restart,
//                   so attach a Render Disk and point DATA_FILE at it if the scores must survive.
const http = require('http'), fs = require('fs'), path = require('path');
const PORT = +process.env.PORT || 3000, ORIGIN = process.env.ALLOWED_ORIGIN || '*', FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'scores.json');
const VERSION = require('./package.json').version, STARTED = Date.now(), GAMES = /^[a-z0-9-]{1,24}$/, KEEP = 100, MAX_BODY = 2048;
let scores = {}, dirty = false;
try { scores = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { scores = {}; }
function save() { if (!dirty) return; dirty = false; try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(scores)); } catch (e) { console.error('could not save scores:', e.message); } }
setInterval(save, 15000).unref(); process.on('SIGTERM', () => { save(); process.exit(0); });
const hits = new Map();                                                                    // a small per-address rate limit
function limited(ip) { const now = Date.now(), h = (hits.get(ip) || []).filter(t => now - t < 60000); h.push(now); hits.set(ip, h); return h.length > 240; }
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 60000)) hits.delete(k); }, 60000).unref();
function send(res, code, obj) { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(b), 'Access-Control-Allow-Origin': ORIGIN, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin', 'Cache-Control': 'no-store' }); res.end(b); }
const msgs = [], seen = new Map(); let nextId = 1;                                          // recent chat messages (memory only) and who polled lately
const server = http.createServer((req, res) => {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(), url = new URL(req.url, 'http://x'), parts = url.pathname.split('/').filter(Boolean);
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (limited(ip)) return send(res, 429, { error: 'too many requests' });
  if (url.pathname === '/' || url.pathname === '/health') return send(res, 200, { ok: true, name: 'cometbound-server', version: VERSION, uptime: Math.round((Date.now() - STARTED) / 1000) });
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
  if (parts[0] === 'api' && parts[1] === 'messages' && parts.length === 2) {
    if (req.method === 'GET') {
      const since = +url.searchParams.get('since') || 0, who = String(url.searchParams.get('name') || ip).slice(0, 24), now = Date.now(); seen.set(who, now);
      for (const [k, t] of seen) if (now - t > 15000) seen.delete(k);
      return send(res, 200, { messages: msgs.filter(m => m.id > since), last: nextId - 1, online: seen.size });
    }
    if (req.method === 'POST') {
      let body = ''; req.on('data', c => { body += c; if (body.length > MAX_BODY) req.destroy(); });
      req.on('end', () => {
        let d; try { d = JSON.parse(body); } catch (e) { return send(res, 400, { error: 'bad json' }); }
        const name = String(d.name || 'user').replace(/[^\w .-]/g, '').trim().slice(0, 16) || 'user', text = String(d.text || '').trim().slice(0, 500); if (!text) return send(res, 400, { error: 'empty' });
        const m = { id: nextId++, name, text, at: Date.now() }; msgs.push(m); if (msgs.length > 200) msgs.shift(); send(res, 201, { ok: true, id: m.id });
      });
      return;
    }
  }
  send(res, 404, { error: 'not found' });
});
server.listen(PORT, () => console.log('Cometbound server ' + VERSION + ' listening on ' + PORT));
