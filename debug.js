// Debug tab: password gate, then the status of the Render server (server/): Online, Starting Up or Off, and when it was last pinged.
(() => {
  const PASS = 'debug2', $ = id => document.getElementById(id);
  const el = $('dbg'), stateEl = $('dbgState'), dot = $('dbgDot'), pingEl = $('dbgPing');
  const COLOR = { Online: '#4ade80', 'Starting Up': '#facc15', Off: '#f87171' };
  const EVERY = 10000, GIVE_UP = 90000;                                                  // a sleeping free server needs up to about a minute to wake
  let unlocked = false, clock = 0, next = 0, run = 0, since = 0, last = 0;
  function show(state) { stateEl.textContent = state; dot.style.background = COLOR[state]; }
  function age() {
    if (!last) { pingEl.textContent = 'Last pinged: ' + (Backend.enabled() ? 'waiting for the first answer...' : 'never (no server address in backend-config.js)'); return; }
    const s = Math.round((Date.now() - last) / 1000);
    pingEl.textContent = 'Last pinged: ' + new Date(last).toLocaleTimeString() + ' (' + (s < 1 ? 'just now' : s + ' second' + (s === 1 ? '' : 's') + ' ago') + ')';
  }
  async function ping(token) {
    const ok = !!(await Backend.ping()); if (token !== run) return;                        // the page was closed meanwhile
    last = Date.now();
    if (ok) { since = 0; show('Online'); } else { since = since || last; show(last - since < GIVE_UP ? 'Starting Up' : 'Off'); }
    age(); next = setTimeout(() => ping(token), EVERY);
  }
  function start() {
    stop(); last = 0;
    if (!Backend.enabled()) { show('Off'); age(); return; }
    since = Date.now(); show('Starting Up'); age(); clock = setInterval(age, 1000); ping(run);
  }
  function stop() { run++; clearInterval(clock); clearTimeout(next); }
  function open() {
    document.getElementById('moreList').classList.remove('open');
    el.style.display = 'block';
    $('dbgLock').style.display = unlocked ? 'none' : 'block'; $('dbgMain').style.display = unlocked ? 'block' : 'none';
    if (unlocked) start(); else { $('dbgPass').value = ''; $('dbgErr').textContent = ''; setTimeout(() => $('dbgPass').focus(), 50); }
  }
  function tryPass() { if ($('dbgPass').value === PASS) { unlocked = true; open(); } else { $('dbgErr').textContent = 'Wrong password.'; $('dbgPass').select(); } }
  $('cardDebug').addEventListener('click', open);
  $('dbgGo').addEventListener('click', tryPass);
  $('dbgPass').addEventListener('keydown', e => { if (e.key === 'Enter') tryPass(); });
  for (const id of ['dbgBack', 'dbgClose']) $(id).addEventListener('click', () => { el.style.display = 'none'; stop(); });
})();
