// Debug tab: password gate + a plain chat box that talks to the Socket.io relay in debug-server/.
(() => {
  const SERVER_URL = '';                       // <- paste the address of the deployed relay here, e.g. 'https://cometbound-debug.onrender.com' (see debug-server/README.md)
  const PASS = 'debug2', $ = id => document.getElementById(id);
  const el = $('dbg'), log = $('dbgLog'), inp = $('dbgIn'), st = $('dbgStatus'); let sock = null, unlocked = false;
  const add = m => { const d = document.createElement('div'); d.textContent = new Date(m.at).toLocaleTimeString() + '  ' + m.name + ': ' + m.text; log.appendChild(d); log.scrollTop = log.scrollHeight; };
  const name = (() => { try { let n = localStorage.getItem('dbg.name'); if (!n) { n = 'user' + Math.floor(1000 + Math.random() * 9000); localStorage.setItem('dbg.name', n); } return n; } catch (e) { return 'user' + Math.floor(1000 + Math.random() * 9000); } })();
  function connect() {
    if (sock) return;
    if (!SERVER_URL) { st.textContent = 'No server set: put the relay address in SERVER_URL at the top of debug.js.'; return; }
    st.textContent = 'Connecting (a sleeping free server can take up to a minute)...';
    const s = document.createElement('script'); s.src = 'https://cdn.socket.io/4.7.5/socket.io.min.js';
    s.onerror = () => { st.textContent = 'Could not load Socket.io.'; };
    s.onload = () => {
      sock = io(SERVER_URL, { transports: ['websocket', 'polling'] });
      sock.on('connect', () => { st.textContent = 'Connected as ' + name; });
      sock.on('disconnect', () => { st.textContent = 'Disconnected, retrying...'; });
      sock.on('history', h => { log.textContent = ''; h.forEach(add); });
      sock.on('message', add);
      sock.on('count', n => { st.textContent = 'Connected as ' + name + ' - ' + n + ' online'; });
    };
    document.head.appendChild(s);
  }
  function send() { const t = inp.value.trim(); if (!t || !sock || !sock.connected) return; sock.emit('message', { name, text: t }); inp.value = ''; inp.focus(); }
  function open() {
    document.getElementById('moreList').classList.remove('open');
    el.style.display = 'block';
    if (unlocked) { $('dbgLock').style.display = 'none'; $('dbgMain').style.display = 'block'; connect(); } else { $('dbgLock').style.display = 'block'; $('dbgMain').style.display = 'none'; $('dbgPass').value = ''; $('dbgErr').textContent = ''; setTimeout(() => $('dbgPass').focus(), 50); }
  }
  function tryPass() { if ($('dbgPass').value === PASS) { unlocked = true; open(); } else { $('dbgErr').textContent = 'Wrong password.'; $('dbgPass').select(); } }
  $('cardDebug').addEventListener('click', open);
  $('dbgGo').addEventListener('click', tryPass);
  $('dbgPass').addEventListener('keydown', e => { if (e.key === 'Enter') tryPass(); });
  $('dbgSend').addEventListener('click', send);
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') send(); });
  for (const id of ['dbgBack', 'dbgClose']) $(id).addEventListener('click', () => { el.style.display = 'none'; });
})();
