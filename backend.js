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

// The server status from the Debug tab in miniature, for the bottom-left corner of the multiplayer screens.
// Backend.chip(parent, when) adds it to parent; it shows (and pings) only while it is on screen and when() is true. Returns the element.
// compact() true (in a match or a world, where room is short) leaves out the ping time.
Backend.chip = (parent, when, compact) => {
  const COLOR = { Online: '#4ade80', 'Starting Up': '#facc15', Off: '#f87171' }, EVERY = 10000, GIVE_UP = 90000;
  const el = document.createElement('div'), dot = document.createElement('i'), text = document.createElement('span');
  el.className = 'srvChip'; el.append(dot, text); parent.appendChild(el);
  el.style.cssText = 'position:absolute;left:calc(8px + env(safe-area-inset-left));bottom:calc(6px + env(safe-area-inset-bottom));z-index:40;display:none;align-items:center;gap:5px;pointer-events:none;white-space:nowrap;font:600 11px -apple-system,system-ui,sans-serif;letter-spacing:.03em;color:rgba(255,255,255,.7);text-shadow:0 1px 2px #000';
  dot.style.cssText = 'width:7px;height:7px;border-radius:50%;flex:none';
  let state = '', last = 0, since = 0, busy = false, added = false;
  const paint = () => { const small = !!(compact && compact()); el.classList.toggle('compact', small); dot.style.background = COLOR[state]; text.textContent = 'Server: ' + state + (small ? '' : last ? ' \u00b7 pinged ' + new Date(last).toLocaleTimeString() : Backend.enabled() ? '' : ' \u00b7 no address'); };
  const tick = async () => {
    if (el.isConnected) added = true; else if (added) return clearInterval(clock);                    // removed with its screen
    if (when && !when()) { el.style.display = 'none'; return; }
    el.style.display = 'flex'; if (state) paint();
    if (!el.getClientRects().length) return;                                                           // its screen is hidden
    if (!Backend.enabled()) { state = 'Off'; return paint(); }
    if (!state) { state = 'Starting Up'; paint(); }
    if (busy || Date.now() - last < EVERY) return;
    busy = true; const asked = Date.now(); since = since || asked;
    const ok = !!(await Backend.ping()); busy = false; last = Date.now();
    if (ok) { since = 0; state = 'Online'; } else { since = since || asked; state = last - since < GIVE_UP ? 'Starting Up' : 'Off'; }
    paint();
  };
  const clock = setInterval(tick, 1000); setTimeout(tick, 0);
  return el;
};
