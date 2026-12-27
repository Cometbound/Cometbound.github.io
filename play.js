// Public multiplayer lobby shared by CometGuessr and Frontline 2: a list of open games anyone can join, the
// "Searching for Opponent" wait, and then a plain message channel between the players (through server/, at /play).
//
//   const lobby = Play.open({ mount, game: 'geo' | 'fl2', title, accent, options, create, onGesture, onStart, onBack });
//     create()      -> { seats, info, setup, extra }  what a game opened from here looks like
//     options       an element with the player's own choices, shown in the lobby; extra() is read when joining
//     onStart(s)    s = { you, names, setup, extras, send(data), on(fn(data, from)), onGone(fn(name, or null if our own connection dropped)), leave() }
const Play = (() => {
  'use strict';
  const PROTO = 1, NAME_KEY = 'cb.name';
  const css = document.createElement('style');
  css.textContent = `
  .cbp { position: absolute; inset: 0; z-index: 20; display: flex; flex-direction: column; align-items: center; gap: 10px; overflow-y: auto; touch-action: pan-y; -webkit-overflow-scrolling: touch; padding: 18px 14px; box-sizing: border-box; background: radial-gradient(ellipse at 50% 0%, #14224f, #050816 72%); color: #fff; font-family: -apple-system, system-ui, sans-serif; text-align: center; --acc: #35a7ff; }
  .cbp::before, .cbp::after { content: ''; margin: auto 0; flex: none; }
  .cbp h2 { margin: 0; font-size: clamp(24px, 6vmin, 46px); font-weight: 900; letter-spacing: .08em; text-transform: uppercase; }
  .cbp p { margin: 0; color: #a9bbe6; font-size: 14px; max-width: 520px; }
  .cbp-box { width: min(100%, 520px); display: flex; flex-direction: column; gap: 8px; }
  .cbp label { display: flex; align-items: center; gap: 8px; justify-content: center; font-size: 12px; letter-spacing: .12em; text-transform: uppercase; color: #8fa5d8; }
  .cbp input, .cbp select { font: 700 15px -apple-system, system-ui, sans-serif; color: #fff; background: #111a36; border: 2px solid rgba(255,255,255,.25); border-radius: 10px; padding: 7px 10px; -webkit-user-select: text; user-select: text; min-width: 0; }
  .cbp input:focus, .cbp select:focus { border-color: var(--acc); outline: none; }
  .cbp button { font: 800 14px -apple-system, system-ui, sans-serif; letter-spacing: .06em; color: #fff; background: rgba(255,255,255,.1); border: 2px solid rgba(255,255,255,.3); border-radius: 99px; padding: 9px 18px; cursor: pointer; touch-action: manipulation; }
  .cbp button:hover { background: rgba(255,255,255,.2); }
  .cbp button.go { background: var(--acc); border-color: transparent; }
  .cbp-row { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
  .cbp-list { display: flex; flex-direction: column; gap: 6px; }
  .cbp-game { display: flex; align-items: center; gap: 10px; text-align: left; padding: 8px 8px 8px 14px; border-radius: 12px; background: rgba(255,255,255,.07); border: 1px solid rgba(255,255,255,.18); }
  .cbp-game span { flex: 1; min-width: 0; font-size: 12.5px; color: #b8c6ea; overflow-wrap: anywhere; } .cbp-game b { display: block; font-size: 15px; color: #fff; }
  .cbp-empty { font-size: 13px; color: #7f8fbc; padding: 10px; }
  .cbp-head { font: 900 12px -apple-system, system-ui, sans-serif; letter-spacing: .18em; color: #8fa5d8; text-transform: uppercase; margin-top: 6px; }
  .cbp-spin { width: 54px; height: 54px; border-radius: 50%; border: 5px solid rgba(255,255,255,.15); border-top-color: var(--acc); animation: cbpSpin .9s linear infinite; }
  @keyframes cbpSpin { to { transform: rotate(360deg); } }`;
  document.head.appendChild(css);

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const button = (text, fn, cls) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; };
  const clean = s => String(s || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 16);
  function playerName() {
    let n = ''; try { n = clean(localStorage.getItem(NAME_KEY)); } catch (e) { /* storage off */ }
    return n || 'Player' + Math.floor(100 + Math.random() * 900);
  }
  const address = () => ((window.COMETBOUND_BACKEND && window.COMETBOUND_BACKEND.url) || '').replace(/\/+$/, '').replace(/^http/, 'ws') + '/play';

  function open(o) {
    const root = el('div', 'cbp'); if (o.accent) root.style.setProperty('--acc', o.accent); o.mount.appendChild(root);
    const chip = Backend.chip(o.mount, null, () => started);                                   // stays through the match, until close()
    let ws = null, closed = false, started = false, rooms = [], view = '', name = playerName(), quick = false, session = null, onMsg = null, onGone = null, inbox = [];
    const listBox = el('div', 'cbp-list');
    const keys = e => { if (e.code === 'Escape' && e.type === 'keydown') { e.preventDefault(); if (view === 'wait') cancel(); else back(); } e.stopImmediatePropagation(); };
    window.addEventListener('keydown', keys, true);
    const send = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
    function hide() { window.removeEventListener('keydown', keys, true); root.remove(); }
    function close() { closed = true; hide(); chip.remove(); if (ws) { ws.onclose = null; ws.close(); ws = null; } }
    function back() { close(); if (o.onBack) o.onBack(); }
    function show(v, ...kids) { view = v; root.replaceChildren(el('h2', '', o.title), ...kids); root.scrollTop = 0; }
    function message(text, retry) {
      const row = el('div', 'cbp-row'); if (retry) row.append(button('Try again', connect, 'go')); row.append(button('Back', back));
      show('message', el('p', '', text), row);
    }
    function drawList() {
      listBox.replaceChildren(...rooms.map(r => {
        const g = el('div', 'cbp-game'), who = el('span'); who.append(el('b', '', r.name), document.createTextNode(r.info + (r.seats > 2 ? ' · ' + r.taken + ' of ' + r.seats + ' players' : '')));
        g.append(who, button('Join', () => join(r.id), 'go')); return g;
      }));
      if (!rooms.length) listBox.append(el('div', 'cbp-empty', 'No open games right now. Open one and wait for a challenger.'));
    }
    function keepName(v) { name = clean(v) || name; try { localStorage.setItem(NAME_KEY, name); } catch (e) { /* storage off */ } }
    function lobby(note) {
      const box = el('div', 'cbp-box'), lab = el('label', '', 'Your name '), inp = el('input'); inp.maxLength = 16; inp.value = name; inp.autocomplete = 'off'; inp.spellcheck = false;
      inp.addEventListener('input', () => { inp.value = clean(inp.value); }); inp.addEventListener('change', () => { keepName(inp.value); inp.value = name; reconnectName(); }); lab.append(inp);
      const row = el('div', 'cbp-row'); row.append(button('Find opponent', findOpponent, 'go'), button('Open a public game', () => host()), button('Back', back));
      box.append(lab); if (o.options) box.append(o.options); box.append(row, el('div', 'cbp-head', 'Open games'), listBox);
      drawList(); show('lobby', ...(note ? [el('p', '', note)] : []), box);
    }
    function reconnectName() { if (ws && !started && view === 'lobby') { ws.onclose = null; ws.close(); connect(); } }      // the server learns the name on connecting
    const gesture = () => { if (o.onGesture) o.onGesture(); };
    const extra = () => (o.extra ? o.extra() : null);
    function host() { gesture(); const c = o.create(); send({ t: 'host', seats: c.seats || 2, info: c.info, setup: c.setup, extra: extra() }); searching(c.seats || 2, [name]); }
    function join(id) { gesture(); quick = false; send({ t: 'join', id, extra: extra() }); }
    function findOpponent() { gesture(); if (rooms.length) { quick = true; send({ t: 'join', id: rooms[0].id, extra: extra() }); } else host(); }
    function searching(seats, names) {
      const head = el('p', '', seats > 2 ? 'Searching for Opponents' : 'Searching for Opponent'); head.style.cssText = 'font-size:20px;font-weight:800;color:#fff';
      show('wait', el('div', 'cbp-spin'), head, el('p', '', seats > 2 ? names.length + ' of ' + seats + ' players: ' + names.join(', ') : 'Your game is listed publicly. The match starts as soon as someone joins.'), button('Cancel', cancel));
    }
    function cancel() { quick = false; send({ t: 'leave' }); lobby(); }
    function begin(m) {
      started = true; hide();
      session = {
        you: m.you, names: m.names, setup: m.setup, extras: m.extras,
        send: d => send({ t: 'm', d }),
        on: fn => { onMsg = fn; while (inbox.length && onMsg === fn) { const q = inbox.shift(); fn(q[0], q[1]); } },
        onGone: fn => { onGone = fn; },
        leave: () => { onMsg = onGone = null; close(); },
      };
      o.onStart(session);
    }
    async function connect() {
      if (ws) { ws.onclose = null; ws.close(); ws = null; }
      if (!window.COMETBOUND_BACKEND || !window.COMETBOUND_BACKEND.url) return message('Multiplayer needs the server: its address goes in backend-config.js.');
      show('wake', el('div', 'cbp-spin'), el('p', '', 'Connecting to the server. A sleeping one can take up to a minute to wake.'), button('Back', back));
      const until = Date.now() + 90000; let health = null;
      while (!closed && Date.now() < until && !(health = await Backend.ping())) await new Promise(r => setTimeout(r, 3000));
      if (closed) return;
      if (!health) return message('The server did not answer. Check your connection and try again.', true);
      if (health.play !== PROTO) return message('The server is out of date for multiplayer. Redeploy server/server.js, then try again.', true);
      let sock; try { sock = new WebSocket(address()); } catch (e) { return message('Could not connect to the server.', true); }
      ws = sock;
      sock.onopen = () => send({ t: 'hello', v: PROTO, game: o.game, name });
      sock.onmessage = e => {
        let m; try { m = JSON.parse(e.data); } catch (x) { return; }
        if (m.t === 'list') { rooms = m.rooms; if (view === 'wake') lobby(); else if (view === 'lobby') drawList(); }
        else if (m.t === 'wait') { quick = false; searching(m.seats, m.names); }
        else if (m.t === 'start') begin(m);
        else if (m.t === 'm') { if (onMsg) onMsg(m.d, m.from); else inbox.push([m.d, m.from]); }
        else if (m.t === 'gone') { if (onGone) onGone(m.name); }
        else if (m.t === 'error') { if (quick) { quick = false; setTimeout(() => { if (view === 'lobby') findOpponent(); }, 300); } else if (!started) lobby(m.msg); }
      };
      sock.onclose = () => { ws = null; if (closed) return; if (started) { if (onGone) onGone(null); } else message('The connection to the server was lost.', true); };
    }
    connect();
    return { close };
  }
  return { open, name: playerName };
})();
