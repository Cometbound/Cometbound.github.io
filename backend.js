// Cometbound backend client. Games can call Backend.getScores('claudecraft'), Backend.postScore('claudecraft', 'Name', 123) and Backend.ping().
// Every call fails quietly (resolves null) when no server is set or it cannot be reached, so the games never depend on it.
const Backend = (() => {
  const cfg = () => (window.COMETBOUND_BACKEND && window.COMETBOUND_BACKEND.url || '').replace(/\/+$/, '');
  async function call(path, opts, ms) {
    const base = cfg(); if (!base || typeof fetch !== 'function') return null;
    const ctl = typeof AbortController === 'function' ? new AbortController() : null, tm = ctl ? setTimeout(() => ctl.abort(), ms || 8000) : 0;
    try { const r = await fetch(base + path, Object.assign({ signal: ctl && ctl.signal }, opts)); return r.ok ? await r.json() : null; } catch (e) { return null; } finally { if (tm) clearTimeout(tm); }
  }
  return {
    enabled: () => !!cfg(),
    ping: () => call('/health', {}, 30000),                                                // a sleeping free Render service can need ~30 s to wake
    getScores: game => call('/api/scores/' + encodeURIComponent(game)).then(d => d && d.scores || null),
    getMessages: (since, name) => call('/api/messages?since=' + (+since || 0) + '&name=' + encodeURIComponent(name || '')),
    sendMessage: (name, text) => call('/api/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, text }) }),
    postScore: (game, name, score) => call('/api/scores/' + encodeURIComponent(game), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, score }) }),
  };
})();
