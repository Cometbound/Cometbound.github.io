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
    // the skin of a Minecraft account, through our server: resolves { ok, status, data } so that the reason for a refusal can be shown
    mcSkin: async name => {
      const base = cfg(); if (!base || typeof fetch !== 'function') return null;
      const ctl = typeof AbortController === 'function' ? new AbortController() : null, tm = ctl ? setTimeout(() => ctl.abort(), 30000) : 0;
      try { const r = await fetch(base + '/api/skin/' + encodeURIComponent(name), { signal: ctl && ctl.signal }); return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) }; } catch (e) { return null; } finally { if (tm) clearTimeout(tm); }
    },
    getScores: game => call('/api/scores/' + encodeURIComponent(game)).then(d => d && d.scores || null),
    postScore: (game, name, score) => call('/api/scores/' + encodeURIComponent(game), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, score }) }),
  };
})();
