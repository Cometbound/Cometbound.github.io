// Public multiplayer lobby shared by CometGuessr and Frontline 2: a list of open games anyone can join, the
// "Searching for Opponent" wait, and then a plain message channel between the players (through server/, at /play).
//
//   const lobby = Play.open({ mount, game: 'geo' | 'fl2', title, accent, options, create, onGesture, onStart, onBack });
//     create()      -> { seats, info, setup, extra }  what a game opened from here looks like
//     live()        optional: false once the match is decided, so that an absent opponent no longer matters
//     idle()        optional: null, or { key, who: [seats expected to act], limit, warn } in seconds; a new key restarts their clocks
//     onIdle(name)  one of them did nothing for that long and the match is off; name is null if it was this player
//     options       an element with the player's own choices, shown in the lobby; extra() is read when joining
//     onStart(s)    s = { you, names, setup, extras, send(data), on(fn(data, from)), onGone(fn(name, or null if our own connection dropped)), leave() }
const Play = (() => {
  'use strict';
  const PROTO = 1, NAME_KEY = 'cb.name';
  // phones and tablets: the browser reloads a page that uses too much memory, so the games hold less at once there (iPads report themselves as Macs)
  const lite = !!((window.matchMedia && matchMedia('(pointer: coarse)').matches) || (navigator.maxTouchPoints > 1 && /Mac|iPhone|iPad/.test(navigator.platform)));
  const BEAT = 1000, WARN = 3500, LOST = 30000;                             // ping every second; say so after WARN of silence; give up after LOST
  const INPUTS = ['pointerdown', 'keydown', 'wheel'];
  const css = document.createElement('style');
  // each game's lobby in its own colors: CometGuessr cyan, Frontline 2 pink
  css.textContent = `
  .cbp { --acc: #22d3ee; --deep: #0b7fa6; --light: #c6f6ff; --soft: #7fc4d8; --rgb: 34,211,238; --bg1: #0a3350; --bg2: #040c1a; --title: linear-gradient(180deg, #fff 15%, #8ff5e6 55%, #22c4f0 100%);
    position: absolute; inset: 0; z-index: 20; display: flex; flex-direction: column; align-items: center; gap: 10px; overflow-y: auto; touch-action: pan-y; -webkit-overflow-scrolling: touch; padding: 18px 14px; box-sizing: border-box; background: radial-gradient(ellipse at 50% 0%, var(--bg1), var(--bg2) 72%); color: var(--light); font-family: -apple-system, system-ui, sans-serif; text-align: center; }
  .cbp.fl2 { --acc: #ff5fb4; --deep: #c2185b; --light: #ffe0f1; --soft: #e58fbd; --rgb: 255,95,180; --bg1: #3a1230; --bg2: #0a0410; --title: linear-gradient(180deg, #fff 15%, #ffc4e6 55%, #ff5fb4 100%); }
  .cbp::before, .cbp::after { content: ''; margin: auto 0; flex: none; }
  .cbp h2 { margin: 0; font-size: clamp(24px, 6vmin, 46px); font-weight: 900; letter-spacing: .08em; text-transform: uppercase; background: var(--title); -webkit-background-clip: text; background-clip: text; color: transparent; }
  .cbp p { margin: 0; color: var(--soft); font-size: 14px; max-width: 520px; }
  .cbp-box { width: min(100%, 520px); display: flex; flex-direction: column; gap: 8px; }
  .cbp label { display: flex; align-items: center; gap: 8px; justify-content: center; font-size: 12px; letter-spacing: .12em; text-transform: uppercase; color: var(--acc); }
  .cbp input, .cbp select { font: 700 15px -apple-system, system-ui, sans-serif; color: var(--light); background: rgba(var(--rgb),.1); border: 2px solid rgba(var(--rgb),.5); border-radius: 10px; padding: 7px 10px; -webkit-user-select: text; user-select: text; min-width: 0; }
  .cbp input:focus, .cbp select:focus { border-color: var(--acc); outline: none; box-shadow: 0 0 12px rgba(var(--rgb),.6); }
  .cbp select option { background: var(--bg2); color: var(--light); }
  .cbp button { font: 800 14px -apple-system, system-ui, sans-serif; letter-spacing: .06em; color: var(--light); background: rgba(var(--rgb),.14); border: 2px solid rgba(var(--rgb),.65); border-radius: 99px; padding: 9px 18px; cursor: pointer; touch-action: manipulation; }
  .cbp button:hover { background: rgba(var(--rgb),.3); }
  .cbp button.go { background: linear-gradient(180deg, var(--acc), var(--deep)); border-color: var(--light); color: #fff; text-shadow: 0 1px 2px rgba(0,0,0,.5); box-shadow: 0 0 18px rgba(var(--rgb),.5); }
  .cbp-row { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; }
  .cbp-list { display: flex; flex-direction: column; gap: 6px; }
  .cbp-game { display: flex; align-items: center; gap: 10px; text-align: left; padding: 8px 8px 8px 14px; border-radius: 12px; background: rgba(var(--rgb),.1); border: 1px solid rgba(var(--rgb),.45); }
  .cbp-game span { flex: 1; min-width: 0; font-size: 12.5px; color: var(--soft); overflow-wrap: anywhere; } .cbp-game b { display: block; font-size: 15px; color: var(--light); }
  .cbp-empty { font-size: 13px; color: var(--soft); padding: 10px; border: 1px dashed rgba(var(--rgb),.35); border-radius: 12px; }
  .cbp-head { font: 900 12px -apple-system, system-ui, sans-serif; letter-spacing: .18em; color: var(--acc); text-transform: uppercase; margin-top: 6px; }
  .cbp .cbp-searching { font-size: 20px; font-weight: 800; color: var(--light); }
  .cbp-spin { width: 54px; height: 54px; border-radius: 50%; border: 5px solid rgba(var(--rgb),.2); border-top-color: var(--acc); animation: cbpSpin .9s linear infinite; }
  @keyframes cbpSpin { to { transform: rotate(360deg); } }
  .cbp-link { position: absolute; z-index: 45; left: 50%; bottom: 24%; transform: translateX(-50%); display: none; width: max-content; max-width: 90%; box-sizing: border-box; padding: 9px 18px; border-radius: 14px; background: rgba(40,6,14,.94); border: 2px solid #ff6b6b; color: #fff; font: 800 14px -apple-system, system-ui, sans-serif; text-align: center; pointer-events: none; box-shadow: 0 0 22px rgba(255,80,80,.55); }
  .cbp-link.on { display: block; } .cbp-link.mild { background: rgba(32,22,4,.92); border-color: #ffd166; box-shadow: none; }`;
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
    const root = el('div', 'cbp ' + o.game); o.mount.appendChild(root);
    const chip = Backend.chip(o.mount, null, () => started);                                   // stays through the match, until close()
    let ws = null, closed = false, started = false, rooms = [], view = '', name = playerName(), quick = false, session = null, onMsg = null, onGone = null, inbox = [];
    const listBox = el('div', 'cbp-list');
    const keys = e => { if (e.code === 'Escape' && e.type === 'keydown') { e.preventDefault(); if (view === 'wait') cancel(); else back(); } e.stopImmediatePropagation(); };
    window.addEventListener('keydown', keys, true);
    const send = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
    function hide() { window.removeEventListener('keydown', keys, true); root.remove(); }
    function close() { closed = true; hide(); chip.remove(); stopWatch(); window.removeEventListener('pagehide', goodbye); if (ws) { ws.onclose = null; ws.close(); ws = null; } }
    function goodbye() { send({ t: 'leave' }); if (ws) ws.close(); }        // the tab is closing or moving on: say so now rather than let it be found out
    window.addEventListener('pagehide', goodbye);

    // ---- is everyone still there? Each side pings the others every second and answers theirs at once (answers are
    //      not held back the way timers are in a hidden tab), and the server echoes a beat so that our own link is checked too.
    let peers = null, beat = 0, ticked = 0, echoed = 0, over = false;
    const banner = el('div', 'cbp-link'); banner.setAttribute('role', 'status');
    const say = (text, mild) => { banner.textContent = text; banner.classList.toggle('on', !!text); banner.classList.toggle('mild', !!mild); };
    const tell = d => send({ t: 'm', d });
    function watch() {
      peers = session.names.map((n, i) => ({ name: n, i, me: i === session.you, seen: Date.now(), known: false, away: false, act: Date.now(), acts: false }));
      idleKey = null; told = 0; if (o.idle) { for (const ev of INPUTS) window.addEventListener(ev, acted, { capture: true, passive: true }); tell({ cb: 'act' }); }
      o.mount.appendChild(banner); ticked = Date.now(); echoed = 0; over = false;
      beat = setInterval(check, BEAT); document.addEventListener('visibilitychange', shownOrHidden);
    }
    function stopWatch() { clearInterval(beat); beat = 0; document.removeEventListener('visibilitychange', shownOrHidden); for (const ev of INPUTS) window.removeEventListener(ev, acted, { capture: true }); banner.remove(); say(''); }
    // ---- is everyone still playing? Taps, keys and the wheel count; the others are told at most every few seconds
    let idleKey = null, told = 0;
    function acted(e) {
      if (e && e.isTrusted === false) return;
      const now = Date.now(), me = peers[session.you], waited = now - me.act; me.act = now;
      if (now - told > 3000 || waited > 3000) { told = now; tell({ cb: 'act' }); }
    }
    const spell = sec => (sec % 60 ? sec + ' seconds' : sec === 60 ? 'a minute' : sec / 60 + ' minutes');
    function idleOut(p, limit) { if (over) return; over = true; stopWatch(); if (o.onIdle) o.onIdle(p.me ? null : p.name, spell(limit)); }
    // whoever is expected to act and has not: warn everyone, then call the match off (their own side decides; the others
    // only step in a little later, in case that page is not running)
    function idleCheck(now) {
      const w = o.idle && o.idle(); if (!w) { idleKey = null; return null; }
      if (w.key !== idleKey) { idleKey = w.key; for (const i of w.who) peers[i].act = now; }
      for (const i of w.who) {
        const p = peers[i], quiet = (now - p.act) / 1000;
        if (p.me ? quiet >= w.limit : p.acts && quiet >= w.limit + 12) { tell({ cb: 'idle', who: i, limit: w.limit }); idleOut(p, w.limit); return null; }
      }
      const late = w.who.map(i => peers[i]).filter(p => (now - p.act) / 1000 >= w.limit - w.warn).sort((a, b) => (b.me - a.me) || a.act - b.act)[0];
      if (!late) return null; const left = Math.max(0, Math.ceil(w.limit - (now - late.act) / 1000));
      return late.me ? { text: 'Are you still there? Tap anywhere, or the match aborts in ' + left + 's' } : { text: late.name + ' has been inactive · match aborts in ' + left + 's', mild: true };
    }
    const shownOrHidden = () => { tell({ cb: document.hidden ? 'away' : 'back' }); };
    function ended(name) {                                                  // a name: they are gone; null: we are
      if (over) return; over = true; const fn = onGone; stopWatch(); if (fn) fn(name);
    }
    function heard(from, d) {                                               // true if the message was about presence, not the game
      const p = peers && peers[from]; if (p) p.seen = Date.now();
      if (!d || !d.cb) return false;
      if (p) {
        p.known = true;
        if (d.cb === 'ping') tell({ cb: 'pong' }); else if (d.cb === 'away') p.away = true; else if (d.cb === 'back') p.away = false;
        else if (d.cb === 'drop' && beat) ended(d.who === session.you ? null : (peers[d.who] || {}).name);
        else if (d.cb === 'act') { p.act = Date.now(); p.acts = true; }
        else if (d.cb === 'idle' && beat && peers[d.who]) idleOut(peers[d.who], d.limit);
        if (beat) draw();
      }
      return true;
    }
    let stale = null;                                                       // the inactivity warning, if one is due
    function draw() {
      if (o.live && !o.live()) return say('');
      const now = Date.now(), secs = since => Math.max(0, Math.ceil((LOST - (now - since)) / 1000));
      if (navigator.onLine === false || (echoed && now - echoed > WARN)) return say('Your connection dropped. Reconnecting… ' + secs(echoed || now) + 's');
      const quiet = peers.find(p => !p.me && p.known && now - p.seen > WARN);
      if (quiet) return say(quiet.name + (quiet.away ? ' left the game screen' : ' lost connection') + ' · match ends in ' + secs(quiet.seen) + 's');
      if (stale) return say(stale.text, stale.mild);
      const away = peers.find(p => !p.me && p.away);
      say(away ? away.name + ' switched to another tab or app' : '', true);
    }
    function check() {
      const now = Date.now(), slept = now - ticked > 5000; ticked = now;
      if (slept) { for (const p of peers) { p.seen = now; if (!p.me) p.act = now; } if (echoed) echoed = now; }      // we were the one asleep: start counting again
      send({ t: 'hb' }); tell({ cb: 'ping' });
      if (o.live && !o.live()) return say('');
      if (echoed && now - echoed > LOST) return ended(null);
      const gone = !(echoed && now - echoed > WARN) && peers.find(p => !p.me && p.known && now - p.seen > LOST);
      if (gone) { tell({ cb: 'drop', who: gone.i }); return ended(gone.name); }
      stale = idleCheck(now);
      if (!over) draw();
    }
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
      const head = el('p', 'cbp-searching', seats > 2 ? 'Searching for Opponents' : 'Searching for Opponent');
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
        leave: () => { onMsg = onGone = null; over = true; close(); },
      };
      watch(); o.onStart(session);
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
        else if (m.t === 'm') { if (heard(m.from, m.d)) return; if (onMsg) onMsg(m.d, m.from); else inbox.push([m.d, m.from]); }
        else if (m.t === 'hb') { echoed = Date.now(); }
        else if (m.t === 'gone') { if (started) ended(m.name); }
        else if (m.t === 'error') { if (quick) { quick = false; setTimeout(() => { if (view === 'lobby') findOpponent(); }, 300); } else if (!started) lobby(m.msg); }
      };
      sock.onclose = () => { ws = null; if (closed) return; if (started) ended(null); else message('The connection to the server was lost.', true); };
    }
    connect();
    return { close };
  }
  return { open, name: playerName, lite };
})();
