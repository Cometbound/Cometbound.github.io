// Debug tab: password gate + a plain chat box that sends messages between devices through the Render server (server/).
(() => {
  const PASS = 'debug2', $ = id => document.getElementById(id);
  const el = $('dbg'), log = $('dbgLog'), inp = $('dbgIn'), st = $('dbgStatus'); let unlocked = false;
  const add = m => { const d = document.createElement('div'); d.textContent = new Date(m.at).toLocaleTimeString() + '  ' + m.name + ': ' + m.text; log.appendChild(d); log.scrollTop = log.scrollHeight; };
  const name = (() => { try { let n = localStorage.getItem('dbg.name'); if (!n) { n = 'user' + Math.floor(1000 + Math.random() * 9000); localStorage.setItem('dbg.name', n); } return n; } catch (e) { return 'user' + Math.floor(1000 + Math.random() * 9000); } })();
  // messages go through the Render server (server/server.js): sent with POST, received by asking for anything newer every 2 seconds
  let last = 0, timer = 0, busy = false;
  async function poll() {
    if (busy) return; busy = true; const r = await Backend.getMessages(last, name); busy = false;
    if (!r) { st.textContent = 'Cannot reach the server (a sleeping free server can take up to a minute)...'; return; }
    if (r.last < last) { last = 0; log.textContent = ''; }                              // the server restarted: start over
    r.messages.forEach(add); if (r.messages.length) last = r.messages[r.messages.length - 1].id; else if (r.last > last && !last) last = r.last;
    st.textContent = 'Connected as ' + name + ' - ' + r.online + ' online';
  }
  function connect() {
    if (timer) return;
    if (!Backend.enabled()) { st.textContent = 'No server set: put the address in backend-config.js.'; return; }
    st.textContent = 'Connecting (a sleeping free server can take up to a minute)...'; poll(); timer = setInterval(poll, 2000);
  }
  async function send() { const t = inp.value.trim(); if (!t || !Backend.enabled()) return; inp.value = ''; inp.focus(); const r = await Backend.sendMessage(name, t); if (r) poll(); else st.textContent = 'Message not sent: cannot reach the server.'; }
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
  for (const id of ['dbgBack', 'dbgClose']) $(id).addEventListener('click', () => { el.style.display = 'none'; clearInterval(timer); timer = 0; });
})();
