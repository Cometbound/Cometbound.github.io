// CometGuessr multiplayer: championship-style duels against another player.
//   Both see the same place. The lower score of a round costs health: the difference, times the winner's own multiplier,
//   which grows by 0.5 with every round that player wins. 5,000 health (the opener may choose), 60 seconds a round, 15 once someone has guessed,
//   up to 20 rounds. A match is a single duel or a best of 3 / 5, each duel played as Move, No Move or NMPZ.
// The player who opened the game keeps the score (picks places, runs the clock); the other sends guesses.
const GeoDuel = (() => {
  'use strict';
  const K = GEO.kit, $ = id => document.getElementById(id);
  const HP = 5000, HP_MIN = 500, HP_MAX = 50000, ROUND_SECS = 60, HURRY = 15, STEP = .5, MAX_ROUNDS = 20, SHOW_SECS = 10, LOAD_WAIT = 8, GRACE = 2.5;
  const MODE = { move: 'Move', nm: 'No Move', nmpz: 'NMPZ' };
  const HOW = { move: 'Look around, zoom and walk the roads.', nm: 'Turn and zoom, but no walking.', nmpz: 'No moving, no panning, no zooming: one still view.' };
  const FORMATS = {
    bo3: { name: 'Best of 3 · Move, No Move, NMPZ', games: ['move', 'nm', 'nmpz'] },
    bo5: { name: 'Best of 5 · Move, No Move, Move, No Move, NMPZ', games: ['move', 'nm', 'move', 'nm', 'nmpz'] },
    mixed: { name: 'One duel · the mode changes every round', games: ['mixed'] },
    move: { name: 'One duel · Move', games: ['move'] },
    nm: { name: 'One duel · No Move', games: ['nm'] },
    nmpz: { name: 'One duel · NMPZ', games: ['nmpz'] },
  };

  // ------------------------------------------------------------------ look
  const css = document.createElement('style');
  css.textContent = `
  .geoPin.o { background: #ff4d43; }
  #gdViews { position: absolute; inset: 0; overflow: hidden; }
  #gdZoom { position: absolute; inset: 0; transform-origin: 50% 50%; }
  .gdFrame { position: absolute; left: 0; top: calc(-1 * var(--crop)); width: 100%; height: calc(100% + var(--crop)); border: 0; opacity: 0; }
  .gdFrame.on { opacity: 1; z-index: 2; }
  #gdGuard { position: absolute; inset: 0; z-index: 3; display: none; touch-action: none; }
  #gdGuard.on { display: block; } #gdGuard.drag { cursor: grab; } #gdGuard.drag:active { cursor: grabbing; }
  #gdTurn { position: absolute; z-index: 4; left: calc(2vmin + env(safe-area-inset-left)); bottom: calc(2vmin + env(safe-area-inset-bottom)); display: none; gap: 6px; align-items: center; }
  #gdTurn.on { display: flex; } #gdTurn button { width: 44px; height: 44px; padding: 0; font-size: 18px; } #gdFace { min-width: 74px; text-align: center; }
  #geo.duel #geoBarC { top: calc(2vmin + 52px + env(safe-area-inset-top)); white-space: nowrap; }
  .gdSide { position: absolute; z-index: 6; top: calc(2vmin + 52px + env(safe-area-inset-top)); width: min(40vw, 270px); padding: 7px 10px 8px; border-radius: 12px; background: rgba(8,14,36,.86); border: 2px solid rgba(255,255,255,.2); pointer-events: none; font-size: 12px; }
  #gdMe { left: calc(2vmin + env(safe-area-inset-left)); } #gdOpp { right: calc(2vmin + env(safe-area-inset-right)); text-align: right; }
  .gdName { display: flex; justify-content: space-between; gap: 6px; font-weight: 900; letter-spacing: .04em; white-space: nowrap; overflow: hidden; } #gdOpp .gdName { flex-direction: row-reverse; }
  .gdName span { overflow: hidden; text-overflow: ellipsis; } .gdName b { color: #ffe27a; }
  .gdBar { position: relative; height: 9px; margin: 5px 0 3px; border-radius: 99px; background: rgba(255,255,255,.14); overflow: hidden; } .gdBar i, .gdBar u { position: absolute; left: 0; top: 0; height: 100%; width: 100%; }
  .gdBar u { background: #fff; transition: width .9s cubic-bezier(.5,0,.2,1) .7s; } .gdBar i { transition: width .25s ease-out; } .gdBar.fill i, .gdBar.fill u { transition: width .8s ease-out; }
  #gdMe .gdBar i { background: linear-gradient(90deg, #2f6bff, #6fd0ff); } #gdOpp .gdBar i { background: linear-gradient(90deg, #ff9a7a, #ff3d43); } #gdOpp .gdBar i, #gdOpp .gdBar u { left: auto; right: 0; }
  .gdHpRow { display: flex; justify-content: space-between; color: #a9bbe6; } #gdOpp .gdHpRow { flex-direction: row-reverse; }
  .gdPips i { display: inline-block; width: 8px; height: 8px; margin: 0 1px; border-radius: 50%; border: 1px solid #fff; } .gdPips i.won { background: #ffe27a; border-color: #ffe27a; }
  #gdNote { position: absolute; z-index: 6; left: 50%; top: 40%; transform: translate(-50%, -50%); max-width: 90vw; padding: 12px 22px; border-radius: 14px; background: rgba(6,10,28,.9); border: 2px solid #35a7ff; font-weight: 900; font-size: clamp(14px, 3.4vmin, 24px); text-align: center; pointer-events: none; opacity: 0; transition: opacity .25s; }
  #gdNote.on { opacity: 1; } #gdNote small { display: block; font-weight: 600; font-size: .66em; color: #a9bbe6; margin-top: 3px; }
  #gdMusic { font-size: 11px; }
  #geo.result #gdViews + #gdGuard, #geo.result #gdTurn { display: none; }
  #geo.result #geoMap { height: min(46vh, 520px); }
  #geo.duel.result #geoMapWrap { top: calc(50% + 34px); }
  @media (max-height: 520px) { #geo.duel.result #geoMap { height: 40vh; } .gdSide { padding: 4px 8px; font-size: 10.5px; } }
  @media (max-width: 899px) { .gdSide { top: calc(2vmin + 96px + env(safe-area-inset-top)); } }
  @media (max-height: 520px) and (min-width: 761px) { #gdTurn { bottom: calc(26px + env(safe-area-inset-bottom)); } }
  @media (max-width: 760px) { #gdTurn { bottom: auto; top: calc(2vmin + 164px + env(safe-area-inset-top)); left: 50%; transform: translateX(-50%); } #gdTurn button { width: 40px; height: 40px; }
    #geo.duel .geoBtn { padding-left: 9px; padding-right: 9px; font-size: 10.5px; } #geo.duel.result #geoMapWrap { top: calc(50% + 62px); } #geo.duel.result #geoMap { height: 36vh; } }
  @media (max-height: 520px) { #geo.duel #geoBarC { top: calc(2vmin + env(safe-area-inset-top)); } .gdSide, #geo.result .gdSide { top: calc(2vmin + 42px + env(safe-area-inset-top)); } #gdMusic { display: none; }
    #geo.duel.result .gdSide { width: min(24vw, 190px); } #geo.duel.result #geoMapWrap { top: calc(50% + 16px); width: min(48vw, 520px); } }
  #gdFx { position: absolute; inset: 0; z-index: 8; overflow: hidden; pointer-events: none; }
  #gdFx > * { position: absolute; }
  .gdHit { left: 50%; top: 46%; transform: translate(-50%, -50%); text-align: center; white-space: nowrap; font-weight: 900; color: #fff; text-shadow: 0 3px 0 rgba(0,0,0,.55), 0 0 26px var(--hit); }
  .gdHit b { display: block; font-size: clamp(54px, 15vmin, 140px); line-height: 1; letter-spacing: .02em; -webkit-text-stroke: 2px var(--hit); }
  .gdHit small { display: block; font-size: clamp(13px, 3vmin, 24px); letter-spacing: .08em; } .gdHit em { display: inline-block; margin-left: .5em; padding: 0 .45em; border-radius: 8px; background: #ffe27a; color: #1a1200; font-style: normal; text-shadow: none; }
  .gdComet { left: 0; top: 0; width: 150px; height: 18px; margin: -9px 0 0 -141px; transform-origin: 141px 9px; border-radius: 99px; background: linear-gradient(90deg, transparent, var(--hit) 70%, #fff); filter: drop-shadow(0 0 10px var(--hit)); }
  .gdRing { width: 30px; height: 30px; margin: -15px 0 0 -15px; border-radius: 50%; border: 4px solid #fff; box-shadow: 0 0 24px var(--hit), inset 0 0 18px var(--hit); }
  .gdSpark { width: 9px; height: 9px; margin: -4px 0 0 -4px; border-radius: 50%; background: #fff; box-shadow: 0 0 10px 3px var(--hit); }
  .gdVignette { inset: 0; box-shadow: inset 0 0 16vmin 5vmin rgba(255,30,45,.85); }
  .gdSide.hit { border-color: #ff4d43; box-shadow: 0 0 26px rgba(255,61,67,.9); background: rgba(90,10,22,.92); } .gdSide.win { border-color: #ffe27a; box-shadow: 0 0 22px rgba(255,226,122,.75); }
  .gdSide { transition: background .4s, box-shadow .4s, border-color .4s; }
  .gdKo { left: 50%; top: 46%; transform: translate(-50%, -50%) rotate(-8deg); font-size: clamp(70px, 22vmin, 210px); font-weight: 900; color: #ff3d43; -webkit-text-stroke: 3px #fff; text-shadow: 0 8px 0 rgba(0,0,0,.55); }
  #gdEnd .gdBig { font-size: clamp(20px, 4.6vmin, 40px); font-weight: 900; color: #ffe27a; }`;
  document.head.appendChild(css);

  // ------------------------------------------------------------------ sound: the duel soundtrack and the effects, through Web Audio
  // The track runs at 66 beats a minute, forty bars long, and lifts on bars 10, 20 and 30: each round starts it further in.
  const BAR = 240 / 66, STAGES = [0, 4, 10, 20, 30].map(b => b * BAR), LOOP_END = 39 * BAR, FADE = 1.6, VOL = .5;
  // where the file may have been put: beside the page, beside this script, or in a folder of the usual names
  const HERE = (document.currentScript && document.currentScript.src) || location.href;
  const PLACES = [...new Set(['duel-music.mp3', new URL('duel-music.mp3', HERE).href, 'src/duel-music.mp3', 'assets/duel-music.mp3', 'audio/duel-music.mp3', 'sounds/duel-music.mp3', 'music/duel-music.mp3', '../duel-music.mp3'].map(p => new URL(p, location.href).href))];
  let ac = null, track = null, finding = null, voice = null, wanted = false, failed = false, stage = 0, musicOn = true, sfxOn = true;
  const musicButtons = new Set(), played = [];
  try { musicOn = localStorage.getItem('geo.music') !== '0'; sfxOn = localStorage.getItem('geo.sfx') !== '0'; } catch (e) { /* storage off */ }
  const keep = (k, on) => { try { localStorage.setItem(k, on ? '1' : '0'); } catch (e) { /* storage off */ } };
  // the buttons say what is really happening: playing, loading, waiting for a tap, switched off, or the file not found
  const musicLabel = () => (!musicOn ? '&#9835; MUSIC OFF' : failed ? '&#9835; MUSIC FILE MISSING' : voice && voice.playing() ? '&#9835; MUSIC ON' : finding ? '&#9835; LOADING MUSIC' : '&#9835; TAP FOR MUSIC');
  let onMusic = null;                                                    // the lobby's note about a missing file
  const paintMusic = () => { for (const b of musicButtons) b.innerHTML = musicLabel(); if (onMusic) onMusic(failed); };
  function audio() {                                                     // the first call must come from a click (browsers block sound otherwise)
    if (!ac) {
      const C = window.AudioContext || window.webkitAudioContext; if (!C) return null;
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* iPhones: play even with the ringer off */ }
      ac = new C(); ac.onstatechange = paintMusic;
    }
    if (ac.state !== 'running') { const p = ac.resume(); if (p && p.then) p.then(paintMusic, () => {}); }
    return ac;
  }
  const playable = url => new Promise(done => { const a = new Audio(); a.onloadedmetadata = () => done(true); a.onerror = () => done(false); setTimeout(() => done(false), 8000); a.preload = 'metadata'; a.src = url; });
  async function find() {
    for (const url of PLACES) {
      try { const r = await fetch(url); if (!r.ok || !ac) continue; const data = await r.arrayBuffer(); return { url, buffer: await new Promise((yes, no) => ac.decodeAudioData(data, yes, no)) }; } catch (e) { /* not there, or not allowed: the next */ }
    }
    for (const url of PLACES) if (await playable(url)) return { url };      // a page opened straight from a folder may not fetch: let <audio> try
    return null;
  }
  function makeVoice(from) {                                             // plays from there, fading in, and loops back there
    if (track.buffer) {
      const src = ac.createBufferSource(), gain = ac.createGain(), t = ac.currentTime;
      src.buffer = track.buffer; src.loop = true; src.loopStart = from; src.loopEnd = Math.min(LOOP_END, track.buffer.duration);
      gain.gain.setValueAtTime(0, t); gain.gain.linearRampToValueAtTime(VOL, t + FADE); src.connect(gain); gain.connect(ac.destination); src.start(t, from);
      return { playing: () => ac.state === 'running', stop(sec) { const n = ac.currentTime; gain.gain.cancelScheduledValues(n); gain.gain.setValueAtTime(gain.gain.value, n); gain.gain.linearRampToValueAtTime(0, n + sec); src.stop(n + sec + .05); } };
    }
    const el = new Audio(track.url); let ramp = 0;
    const fade = (to, sec, then) => { clearInterval(ramp); const a = el.volume, t0 = Date.now(); ramp = setInterval(() => { const k = Math.min(1, (Date.now() - t0) / (sec * 1000)); el.volume = a + (to - a) * k; if (k >= 1) { clearInterval(ramp); if (then) then(); } }, 50); };
    el.volume = 0; el.addEventListener('loadedmetadata', () => { el.currentTime = from; }, { once: true });
    el.addEventListener('timeupdate', () => { if (el.currentTime >= LOOP_END) el.currentTime = from; }); el.addEventListener('playing', paintMusic);
    const go = () => { const p = el.play(); if (p && p.then) p.then(paintMusic, paintMusic); };
    go(); fade(VOL, FADE);
    return { playing: () => !el.paused, retry: go, stop(sec) { fade(0, sec, () => el.pause()); } };
  }
  async function playMusic() {
    wanted = true; if (!musicOn) return paintMusic();
    audio();                                                             // while we are still inside the click
    if (voice) { if (voice.retry && !voice.playing()) voice.retry(); return paintMusic(); }
    if (!track) {
      if (!finding) finding = find().then(t => { finding = null; track = t; failed = !t; });
      paintMusic(); await finding;
    }
    if (wanted && musicOn && track && !voice) voice = makeVoice(STAGES[stage]);
    paintMusic();
  }
  function quiet(sec) { if (voice) { voice.stop(sec); voice = null; } }
  function stopMusic() { wanted = false; stage = 0; quiet(.4); paintMusic(); }
  function musicRound(n) {                                               // a later round, a later and fiercer part of the track
    const next = Math.max(0, Math.min(n, STAGES.length) - 1); if (next === stage) return;
    stage = next; if (voice) { quiet(FADE); voice = makeVoice(STAGES[stage]); }
  }
  function toggleMusic() {
    if (musicOn && !(voice && voice.playing())) {                        // wanted but silent: this tap starts it
      if (failed) { failed = false; track = null; }
      return playMusic();
    }
    musicOn = !musicOn; keep('geo.music', musicOn);
    if (musicOn) playMusic(); else { quiet(.2); paintMusic(); }
  }
  const musicButton = cls => { const b = document.createElement('button'); b.type = 'button'; b.className = 'gdMusicBtn ' + (cls || ''); b.addEventListener('click', toggleMusic); musicButtons.add(b); b.innerHTML = musicLabel(); return b; };
  function sfxButton() {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'gdSfxBtn';
    const paint = () => { b.textContent = sfxOn ? 'SOUND FX ON' : 'SOUND FX OFF'; };
    b.addEventListener('click', () => { sfxOn = !sfxOn; keep('geo.sfx', sfxOn); paint(); sfx('pin'); }); paint(); return b;
  }

  // the effects are all made here from plain tones and hiss: no files to upload
  function tone(freq, at, dur, o = {}) {
    const t = ac.currentTime + at, osc = ac.createOscillator(), g = ac.createGain();
    osc.type = o.type || 'sine'; osc.frequency.setValueAtTime(freq, t); if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(o.vol || .2, t + .008); g.gain.exponentialRampToValueAtTime(.001, t + dur);
    osc.connect(g); g.connect(ac.destination); osc.start(t); osc.stop(t + dur + .02);
  }
  function hiss(at, dur, from, to, vol, type) {
    const t = ac.currentTime + at, len = Math.ceil(ac.sampleRate * dur), buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); src.buffer = buf; f.type = type || 'bandpass';
    f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.001, t + dur); src.connect(f); f.connect(g); g.connect(ac.destination); src.start(t);
  }
  const boom = () => { tone(120, 0, .5, { to: 38, vol: .55 }); hiss(0, .3, 1800, 150, .45, 'lowpass'); };
  const SFX = {
    found: () => [523, 659, 784].forEach((f, i) => tone(f, i * .09, .25, { type: 'triangle' })),
    round: () => { hiss(0, .45, 300, 3000, .2); tone(440, .12, .22, { to: 660, type: 'triangle', vol: .14 }); },
    pin: () => tone(900, 0, .07, { to: 500, type: 'triangle', vol: .2 }),
    lock: () => { hiss(0, .06, 2000, 900, .25); tone(330, 0, .09, { type: 'square', vol: .13 }); tone(660, .07, .24, { type: 'square', vol: .13 }); },
    opp: () => { tone(988, 0, .13, { vol: .22 }); tone(740, .11, .22, { vol: .2 }); },
    low: () => [0, .2, .4].forEach(at => tone(880, at, .14, { type: 'square', vol: .12 })),
    tick: () => tone(760, 0, .07, { type: 'square', vol: .1 }),
    tock: () => { tone(1150, 0, .08, { type: 'square', vol: .15 }); tone(1150, .14, .06, { type: 'square', vol: .08 }); },
    count: () => { for (let i = 0; i < 12; i++) tone(500 + i * 55, i * .048, .035, { type: 'square', vol: .06 }); },
    stamp: () => { tone(180, 0, .22, { to: 60, vol: .4 }); tone(1320, .02, .3, { type: 'triangle', vol: .18 }); },
    whoosh: () => { hiss(0, .45, 500, 4500, .35); tone(300, 0, .42, { to: 1100, type: 'sawtooth', vol: .08 }); },
    hit: () => { boom(); tone(660, .02, .25, { to: 1320, type: 'triangle', vol: .12 }); },
    hurt: () => { boom(); tone(220, .03, .45, { to: 90, type: 'sawtooth', vol: .2 }); },
    level: () => { tone(520, 0, .18); tone(520, .2, .25); },
    ko: () => { tone(90, 0, 1, { to: 30, vol: .6 }); hiss(0, .7, 2500, 100, .4, 'lowpass'); [392, 311, 233].forEach((f, i) => tone(f, .18 + i * .16, .3, { type: 'sawtooth', vol: .12 })); },
    win: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * .14, .3, { type: 'triangle' })),
    lose: () => [392, 330, 262, 196].forEach((f, i) => tone(f, i * .2, .35, { type: 'sawtooth', vol: .1 })),
  };
  function sfx(name) {
    if (!sfxOn) return; const a = audio(); if (!a || a.state !== 'running') return;
    played.push(name); if (played.length > 80) played.shift();
    try { SFX[name](); } catch (e) { /* audio unavailable */ }
  }

  // ------------------------------------------------------------------ state
  let lobbyUi = null, s = null, me = 0, D = null, H = null, els = null, clock = 0, timers = [], format = 'bo3', startHp = HP;
  const clampHp = v => { v = Math.round(+v); return v > 0 ? Math.max(HP_MIN, Math.min(HP_MAX, v)) : HP; };
  try { startHp = clampHp(localStorage.getItem('geo.hp') || HP); } catch (e) { /* storage off */ }
  const later = (fn, sec) => { const t = setTimeout(fn, sec * 1000); timers.push(t); return t; };
  const clearTimers = () => { for (const t of timers) clearTimeout(t); timers = []; clearInterval(clock); clock = 0; };

  function lobby() {
    if (s || lobbyUi) return;
    playMusic();                                                          // we are inside the click that opened the lobby
    const box = document.createElement('div'); box.style.cssText = 'display:flex;flex-direction:column;gap:8px';
    const lab = document.createElement('label'), sel = document.createElement('select'); lab.textContent = 'Match ';
    for (const k in FORMATS) { const o = document.createElement('option'); o.value = k; o.textContent = FORMATS[k].name; sel.appendChild(o); }
    sel.value = format; sel.addEventListener('change', () => { format = sel.value; }); lab.appendChild(sel);
    const hpLab = document.createElement('label'), hp = document.createElement('input'); hpLab.textContent = 'Starting health ';
    hp.type = 'number'; hp.min = HP_MIN; hp.max = HP_MAX; hp.step = 500; hp.value = startHp; hp.inputMode = 'numeric'; hp.style.width = '7.5em'; hpLab.appendChild(hp);
    const rules = document.createElement('p'), explain = () => { rules.textContent = clampHp(hp.value).toLocaleString('en-US') + ' health each (the match and health you pick apply to games you open). The lower score of a round takes damage: the difference in points times the winner\'s multiplier, which grows by ' + STEP + '× with each round they win. ' + ROUND_SECS + ' seconds a round, ' + HURRY + ' once someone has guessed.'; };
    const settle = () => { startHp = clampHp(hp.value); hp.value = startHp; try { localStorage.setItem('geo.hp', startHp); } catch (e) { /* storage off */ } explain(); };
    hp.addEventListener('input', explain); hp.addEventListener('change', settle); explain();
    const row = document.createElement('div'); row.className = 'cbp-row'; row.append(musicButton(), sfxButton());
    const lost = document.createElement('p'); onMusic = missing => { lost.textContent = missing ? 'duel-music.mp3 was not found. Put it next to index.html or in a src folder, with exactly that name.' : ''; lost.style.display = missing ? '' : 'none'; }; onMusic(failed);
    box.append(lab, hpLab, rules, row, lost);
    lobbyUi = Play.open({
      mount: $('geo'), game: 'geo', title: 'Duels', options: box,
      create: () => { settle(); return { seats: 2, info: FORMATS[format].name + ' · ' + startHp.toLocaleString('en-US') + ' HP', setup: { format, hp: startHp } }; },
      onGesture: () => { audio(); playMusic(); },
      onStart: start,
      onBack: () => { lobbyUi = null; stopMusic(); },
    });
  }

  function buildUi() {
    const root = $('geo'), make = html => { const t = document.createElement('div'); t.innerHTML = html; return t.firstElementChild; };
    const views = make('<div id="gdViews"><div id="gdZoom"></div></div>'), guard = make('<div id="gdGuard"></div>');
    $('geoView').append(views, guard);
    const side = id => make('<div id="' + id + '" class="gdSide"><div class="gdName"><span></span><b></b></div><div class="gdBar"><u></u><i></i></div><div class="gdHpRow"><em></em><span class="gdPips"></span></div></div>');
    const mine = side('gdMe'), opp = side('gdOpp'), note = make('<div id="gdNote" role="status"></div>');
    const turn = make('<div id="gdTurn"><button class="geoBtn" type="button" data-t="-1" aria-label="Turn left">&#9664;</button><div class="geoPill" id="gdFace"></div><button class="geoBtn" type="button" data-t="1" aria-label="Turn right">&#9654;</button><button class="geoBtn" type="button" data-z="1.35" aria-label="Zoom in">+</button><button class="geoBtn" type="button" data-z="0.74" aria-label="Zoom out">&minus;</button></div>');
    const mus = musicButton('geoBtn'); mus.id = 'gdMusic'; $('geoBarL').appendChild(mus);
    const end = make('<div id="gdEnd" class="ccPanel"><h2></h2><p class="gdBig"></p><p class="gdWhy"></p><div class="ccRow"><button class="ccBtn primary" type="button" data-a="again">Back to lobby</button><button class="ccBtn" type="button" data-a="menu">Menu</button></div></div>');
    const fx = make('<div id="gdFx"></div>');
    root.append(mine, opp, note, turn, fx, end);
    const press = e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.t) rotate(+b.dataset.t); else zoomBy(+b.dataset.z); };
    turn.addEventListener('pointerup', press); turn.addEventListener('click', e => { if (e.detail === 0) press(e); });      // quick taps must not be swallowed; detail 0 = keyboard
    end.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; if (b.dataset.a === 'again') { quit(); lobby(); playMusic(); } else K.exit(); });
    guardEvents(guard);
    els = { views, guard, mine, opp, note, turn, fx, end, mus };
  }
  function removeUi() {
    if (!els) return;
    musicButtons.delete(els.mus); for (const k in els) els[k].remove(); els = null;
    $('geoSkip').style.display = $('geoReset').style.display = ''; $('geoMenuBtn').innerHTML = '&#10005; MENU'; $('geoGrow').style.display = '';
  }
  function note(html, sec) {
    if (!els) return; els.note.innerHTML = html; els.note.classList.add('on');
    clearTimeout(note.t); note.t = setTimeout(() => { if (els) els.note.classList.remove('on'); }, (sec || 2.5) * 1000);
  }

  // ------------------------------------------------------------------ the views of one round
  let V = null;                                                          // { mode, list, at, zoom, px, py, heading }
  function frame(url) {
    const f = document.createElement('iframe'); f.className = 'gdFrame'; f.title = 'Street View';
    f.setAttribute('allow', 'accelerometer; gyroscope; fullscreen'); f.setAttribute('referrerpolicy', 'no-referrer-when-downgrade'); f.src = url; return f;
  }
  // No Move cannot be done inside Google's free viewer (its arrows cannot be switched off), so it is covered by a
  // glass pane: four views a quarter turn apart are loaded, and dragging turns between them; zooming enlarges one.
  function showViews(mode, loc, heading, ready) {
    const box = els.views.firstElementChild; box.replaceChildren();
    const count = mode === 'nm' ? 4 : 1;
    V = { mode, heading, at: 0, zoom: 1, px: 0, py: 0, list: [] };
    for (let i = 0; i < count; i++) { const f = frame(K.svURL(loc, (heading + i * 90) % 360)); V.list.push(f); box.appendChild(f); }
    V.list[0].classList.add('on');
    if (mode !== 'move') { box.setAttribute('inert', ''); for (const f of V.list) f.tabIndex = -1; } else box.removeAttribute('inert');
    els.guard.classList.toggle('on', mode !== 'move'); els.guard.classList.toggle('drag', mode === 'nm');
    els.turn.classList.toggle('on', mode === 'nm'); $('geoReset').style.display = mode === 'move' ? '' : 'none';
    applyZoom(); face();
    const mine = V; let done = false; const go = () => { if (!done && V === mine) { done = true; ready(); } };
    V.list[0].addEventListener('load', go, { once: true }); later(go, 6);
  }
  const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  function face() { if (V) $('gdFace').textContent = 'Facing ' + DIRS[Math.round(((V.heading + V.at * 90) % 360) / 45) % 8]; }
  function rotate(d) {
    if (!V || V.mode !== 'nm') return;
    V.list[V.at].classList.remove('on'); V.at = (V.at + d + 4) % 4; V.list[V.at].classList.add('on'); V.zoom = 1; V.px = V.py = 0; applyZoom(); face();
  }
  function applyZoom() {
    if (!V || !els) return;
    const box = els.views.firstElementChild, w = box.clientWidth, h = box.clientHeight, mx = w * (V.zoom - 1) / 2, my = h * (V.zoom - 1) / 2;
    V.px = Math.max(-mx, Math.min(mx, V.px)); V.py = Math.max(-my, Math.min(my, V.py));
    box.style.transform = 'translate(' + V.px + 'px,' + V.py + 'px) scale(' + V.zoom + ')';
  }
  function zoomBy(f) { if (!V || V.mode !== 'nm') return; const z = Math.max(1, Math.min(3, V.zoom * f)); V.px *= z / V.zoom; V.py *= z / V.zoom; V.zoom = z; applyZoom(); }
  function guardEvents(g) {
    const pts = new Map(); let over = 0, pinch = 0;
    const up = e => { pts.delete(e.pointerId); pinch = 0; if (!pts.size) over = 0; };
    g.addEventListener('pointerdown', e => { if (!V || V.mode !== 'nm') return; e.preventDefault(); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); over = 0; try { g.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ } });
    g.addEventListener('pointermove', e => {
      const p = pts.get(e.pointerId); if (!p || !V) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
      if (pts.size > 1) { const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch) zoomBy(d / pinch); pinch = d; return; }
      const bx = V.px; V.px += dx; V.py += dy; applyZoom();
      over += dx - (V.px - bx);                                           // whatever the zoomed picture could not follow goes into turning
      if (Math.abs(over) > 80) { rotate(over > 0 ? -1 : 1); over = 0; }
    });
    g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
    g.addEventListener('wheel', e => { e.preventDefault(); zoomBy(Math.exp(-e.deltaY * .0015)); }, { passive: false });
  }

  // ------------------------------------------------------------------ both players
  function start(session) {
    lobbyUi = null; s = session; me = s.you;
    const max = clampHp(s.setup && s.setup.hp);
    D = { phase: 'wait', max, hp: [max, max], mult: [1, 1], wins: [0, 0], games: [], gi: 0, n: 0, mode: 'move', pin: null, sent: false, left: 0, until: 0, result: null, loc: null };
    H = null;
    const mine = s;
    s.onGone(name => {                                                    // null: it was our own connection that dropped
      if (D && D.phase === 'show' && D.result.match) showEnd(D.result);    // the match was already decided: show that
      else if (name === null) ended(null, 'The connection to the server was lost.');
      else ended(true, (name || 'Your opponent') + ' left the match.');
    });
    K.loadLeaflet().then(() => {
      if (s !== mine || D.phase === 'end') return;
      K.initMap(); buildUi(); K.take(hooks); $('geo').classList.add('playing', 'duel'); K.guessBtn.disabled = true; K.guessBtn.textContent = 'Get ready'; $('geoGrow').style.display = '';
      hud(); sfx('found'); note('Opponent found<small>' + esc(s.names[1 - me]) + '</small>', 3);
      s.on(receive);
      if (me === 0) hostStart((s.setup && FORMATS[s.setup.format]) ? s.setup.format : 'bo3');
      clock = setInterval(tick, 200);
    }, () => { ended(false, 'The map could not be loaded. Check your connection.'); });
  }
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function toBoth(m) { s.send(m); receive(m); }                            // host only: tell the guest and do the same here
  const toHost = m => { if (me === 0) hostGot(0, m); else s.send(m); };

  function receive(m, from) {
    if (!D) return;
    if (me === 0 && from !== undefined) { hostGot(from, m); return; }
    if (m.k === 'round') showRound(m);
    else if (m.k === 'go') { if (D.phase === 'load') { D.phase = 'guess'; D.until = Date.now() + m.secs * 1000; K.guessBtn.textContent = D.pin ? 'Guess' : 'Place your pin on the map'; K.guessBtn.disabled = !D.pin; } }
    else if (m.k === 'hurry') { if (D.phase === 'guess') { D.until = Math.min(D.until, Date.now() + m.secs * 1000); if (m.by !== me && !D.sent) sfx('opp'), note(esc(s.names[m.by]) + ' has guessed<small>' + Math.ceil(m.secs) + ' seconds left</small>', 3); } }
    else if (m.k === 'skipv') { if (m.by !== me) { sfx('opp'); note(esc(s.names[m.by]) + ' sees no image<small>Press Skip too to get another place</small>', 4); $('geoSkip').textContent = 'AGREE TO SKIP'; } }
    else if (m.k === 'result') showResult(m);
  }

  function hud() {
    if (!els || !D) return;
    const card = (el, i, label) => {
      const hp = shown ? shown.hp[i] : D.hp[i], mult = shown ? shown.mult[i] : D.mult[i], bar = el.querySelector('.gdBar'), width = 100 * hp / D.max;
      bar.classList.toggle('fill', width > parseFloat(bar.firstChild.style.width || '100'));       // health coming back for a new game moves as one
      el.querySelector('.gdName span').textContent = label; el.querySelector('.gdName b').textContent = '×' + mult.toFixed(1);
      for (const b of bar.children) b.style.width = width + '%';
      el.querySelector('em').textContent = K.fmt(hp) + ' HP'; el.querySelector('em').style.fontStyle = 'normal';
      const need = D.games.length > 1 ? Math.floor(D.games.length / 2) + 1 : 0;
      el.querySelector('.gdPips').innerHTML = Array.from({ length: need }, (_, k) => '<i class="' + (k < D.wins[i] ? 'won' : '') + '"></i>').join('');
    };
    card(els.mine, me, s.names[me]); card(els.opp, 1 - me, s.names[1 - me]);
  }
  function tick() {
    if (!D || !els) return;
    let t = '';
    if (D.phase === 'guess') {
      const l = Math.max(0, Math.ceil((D.until - Date.now()) / 1000));
      if (l !== D.beeped) { D.beeped = l; if (!D.sent) { if (l === HURRY) sfx('low'); else if (l > 0 && l <= 10) sfx(l <= 5 ? 'tock' : 'tick'); } }
      t = ' &nbsp;&middot;&nbsp; <span class="' + (l <= HURRY ? 'urgent' : '') + '">' + Math.floor(l / 60) + ':' + String(l % 60).padStart(2, '0') + '</span>';
      if (l <= 0 && !D.sent) send(D.pin);                                 // time is up: the pin where it lies counts
    }
    const where = D.games.length > 1 ? 'GAME ' + (D.gi + 1) + ' &middot; ' : '';
    const html = D.n ? where + 'ROUND <b>' + D.n + '</b> &middot; ' + MODE[D.mode].toUpperCase() + t : 'GET READY';
    if ($('geoHud')._h !== html) { $('geoHud')._h = html; $('geoHud').innerHTML = html; }
    if (D.phase === 'show') {
      const l = Math.max(0, Math.ceil((D.until - Date.now()) / 1000)), r = D.result;
      const text = r.match ? 'See the result' : (r.game !== null ? 'Next game' : 'Next round') + ' in ' + l;
      if (K.guessBtn.textContent !== text) K.guessBtn.textContent = text;
    }
  }
  function send(pin) {
    if (!D || D.phase !== 'guess' || D.sent) return;
    D.sent = true; if (pin) sfx('lock'); K.guessBtn.disabled = true; K.guessBtn.textContent = pin ? 'Guess locked: waiting' : 'No pin placed';
    K.wrap.classList.remove('open');
    toHost({ k: 'guess', n: D.round, g: pin ? { lat: pin.lat, lng: pin.lng } : null });
  }

  function showRound(m) {
    D.phase = 'load'; D.games = m.games; D.gi = m.gi; D.n = m.n; D.round = m.id; D.mode = m.mode; D.hp = m.hp; D.mult = m.mult; D.wins = m.wins; D.loc = m.loc; D.pin = null; D.sent = false; D.result = null; D.beeped = null;
    musicRound(m.n); if (!m.again) sfx('round');
    clearFx(); els.end.classList.remove('show'); $('geo').classList.remove('result'); K.wrap.classList.remove('open'); K.layer().clearLayers();
    K.guessBtn.disabled = true; K.guessBtn.textContent = 'Loading the view…'; $('geoSkip').style.display = ''; $('geoSkip').textContent = 'NO IMAGE? SKIP'; $('geoSkip').disabled = false; $('geoSkip').style.opacity = ''; $('geoSkip').style.cursor = '';
    hud(); tick();
    const id = m.id;
    showViews(m.mode, m.loc.loc, m.loc.heading, () => { if (D && D.round === id && D.phase === 'load') toHost({ k: 'ready', n: id }); });
    requestAnimationFrame(() => { const map = K.map(); map.invalidateSize({ animate: false }); map.setView([20, 0], 1, { animate: false }); });
    if (!m.again) note((m.games.length > 1 && m.n === 1 ? 'Game ' + (m.gi + 1) + ': ' : 'Round ' + m.n + ': ') + MODE[m.mode] + '<small>' + HOW[m.mode] + '</small>', 2.6);
  }

  function showResult(r) {
    clearFx(); shown = { hp: D.hp.slice(), mult: D.mult.slice() };
    D.phase = 'show'; D.result = r; D.hp = r.hp; D.mult = r.mult; D.wins = r.wins; D.until = Date.now() + SHOW_SECS * 1000;
    const L = window.L, layer = K.layer(), a = { lat: r.loc[0], lng: r.loc[1] };
    $('geo').classList.add('result'); K.wrap.classList.remove('open'); els.note.classList.remove('on'); $('geoSkip').style.display = 'none'; $('geoReset').style.display = 'none';
    K.guessBtn.disabled = true; layer.clearLayers();
    const pts = [[a.lat, a.lng]];
    r.g.forEach((g, i) => {
      if (!g) return;
      let lng = a.lng; if (lng - g.lng > 180) lng -= 360; else if (lng - g.lng < -180) lng += 360;
      L.polyline([[g.lat, g.lng], [a.lat, lng]], { color: i === me ? '#2f6bff' : '#ff4d43', weight: 3, dashArray: '6 8' }).addTo(layer);
      L.marker([g.lat, g.lng], { icon: K.pin(i === me ? 'g' : 'o'), interactive: false }).addTo(layer);
      L.marker([a.lat, lng], { icon: K.pin('a'), interactive: false }).addTo(layer); pts.push([g.lat, g.lng], [a.lat, lng]);
    });
    L.marker([a.lat, a.lng], { icon: K.pin('a'), interactive: false }).addTo(layer);
    const line = i => (i === me ? 'You' : esc(s.names[i])) + ': <b>' + K.fmt(r.pts[i]) + '</b>' + (r.dist[i] == null ? ' (no pin)' : ' · ' + K.fmtDist(r.dist[i]));
    const dealt = r.winner < 0 ? 'Level: no damage' : (r.winner === me ? 'You deal ' : 'You take ') + K.fmt(r.damage) + ' damage (×' + r.used.toFixed(1) + ')';
    let over = '';
    if (r.game !== null) over = r.game < 0 ? 'Game ' + (r.gi + 1) + ' is a draw' : (r.game === me ? 'You win' : esc(s.names[r.game]) + ' wins') + (D.games.length > 1 ? ' game ' + (r.gi + 1) : ' the duel');
    $('geoResBig').innerHTML = over || dealt;
    const rec = { gen: r.gen, loc: [a.lat, a.lng, r.label] };
    const small = () => { $('geoResSm').innerHTML = (over ? dealt + '<br>' : '') + line(me) + ' &nbsp;&middot;&nbsp; ' + line(1 - me) + '<br>It was ' + esc(K.placeText(rec)) + (r.next ? '<br>Next game: <b>' + MODE[r.next] + '</b>' : ''); };
    small(); K.refineLabel(rec, () => { if (D && D.result === r) small(); });
    hud(); tick(); hitShow(r);
    K.guessBtn.disabled = !r.match;
    requestAnimationFrame(() => { const map = K.map(); map.invalidateSize({ animate: false }); if (pts.length > 1) map.fitBounds(L.latLngBounds(pts).pad(.3), { maxZoom: 12, animate: false }); else map.setView([a.lat, a.lng], 4, { animate: false }); });
    if (r.match) later(() => showEnd(r), SHOW_SECS);
  }
  // ------------------------------------------------------------------ the blow: a number, a comet into the loser's card, the health draining
  let shown = null;                                                      // what the cards still say while the blow is on its way
  function clearFx() {
    shown = null; if (!els) return;
    els.fx.replaceChildren(); for (const el of [els.mine, els.opp]) el.classList.remove('hit', 'win');
  }
  const fxAdd = (cls, html) => { const d = document.createElement('div'); d.className = cls; if (html) d.innerHTML = html; els.fx.appendChild(d); return d; };
  const anim = (el, frames, o) => (el.animate ? el.animate(frames, Object.assign({ fill: 'both', easing: 'ease-out' }, typeof o === 'number' ? { duration: o * 1000 } : o)) : null);
  function count(el, from, to, sec, text) {                              // a number running from one value to another
    const t0 = performance.now(), step = () => { if (!el.isConnected) return; const a = Math.min(1, (performance.now() - t0) / (sec * 1000)); el.textContent = text(Math.round(from + (to - from) * (1 - Math.pow(1 - a, 3)))); if (a < 1) requestAnimationFrame(step); };
    step();
  }
  function hitShow(r) {
    if (!els) return;
    const mine = D.result, still = () => D && els && D.result === mine && D.phase === 'show', before = shown;
    const still0 = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (still0 || !els.fx.animate) { shown = null; hud(); sfx(r.winner < 0 ? 'level' : r.winner === me ? 'hit' : 'hurt'); return; }
    if (r.winner < 0) {                                                  // level: nothing to take
      shown = null; hud(); sfx('level');
      const h = fxAdd('gdHit', '<b style="font-size:clamp(36px,9vmin,80px)">LEVEL</b><small>NO DAMAGE</small>'); h.style.setProperty('--hit', '#7fd8ff');
      anim(h, [{ opacity: 0, scale: '.6' }, { opacity: 1, scale: '1', offset: .15 }, { opacity: 1, offset: .75 }, { opacity: 0, scale: '1.1' }], 2.2); return;
    }
    const lose = 1 - r.winner, iLose = lose === me, color = iLose ? '#ff3d43' : '#22d3ee', base = r.pts[r.winner] - r.pts[lose];
    const loser = iLose ? els.mine : els.opp, winner = iLose ? els.opp : els.mine;
    els.fx.style.setProperty('--hit', color);
    const hit = fxAdd('gdHit', '<small></small><b></b>'), sm = hit.firstChild, big = hit.lastChild;
    anim(hit, [{ opacity: 0, scale: '.3' }, { opacity: 1, scale: '1.18', offset: .7 }, { opacity: 1, scale: '1' }], { duration: 380, delay: 250 });
    sm.textContent = K.fmt(r.pts[r.winner]) + ' − ' + K.fmt(r.pts[lose]); big.textContent = '0';
    later(() => { if (still()) { sfx('count'); count(big, 0, base, .6, v => K.fmt(v)); } }, .25);
    let launch = 1.35;
    if (r.used > 1) {                                                    // the multiplier stamps on and the number grows
      launch = 2.1;
      later(() => {
        if (!still()) return; sfx('stamp'); const x = document.createElement('em'); x.textContent = '×' + r.used.toFixed(1); sm.appendChild(x);
        anim(x, [{ scale: '3', opacity: 0 }, { scale: '1', opacity: 1 }], .25);
        count(big, base, r.damage, .5, v => K.fmt(v)); anim(big, [{ scale: '1' }, { scale: '1.3', offset: .4 }, { scale: '1' }], { duration: 500, fill: 'none' });
      }, 1.1);
    }
    later(() => {
      if (!still()) return; sfx('whoosh');
      const root = $('geo').getBoundingClientRect(), a = hit.getBoundingClientRect(), b = loser.querySelector('.gdBar').getBoundingClientRect();
      const x0 = a.left + a.width / 2 - root.left, y0 = a.top + a.height / 2 - root.top, x1 = b.left + b.width / 2 - root.left, y1 = b.top + b.height / 2 - root.top;
      const turn = 'rotate(' + Math.atan2(y1 - y0, x1 - x0) + 'rad)', comet = fxAdd('gdComet');
      anim(comet, [{ transform: 'translate(' + x0 + 'px,' + y0 + 'px) ' + turn + ' scale(.4)' }, { transform: 'translate(' + x1 + 'px,' + y1 + 'px) ' + turn + ' scale(1.2)' }], { duration: 420, easing: 'cubic-bezier(.5,0,1,.6)' });
      anim(hit, [{ scale: '1', opacity: 1 }, { scale: '.2', opacity: 0 }], .3);
      later(() => { if (still()) { comet.remove(); impact(r, before, loser, winner, x1, y1, iLose, lose); } }, .42);
    }, launch);
  }
  function impact(r, before, loser, winner, x, y, iLose, lose) {
    shown = null; hud(); sfx(iLose ? 'hurt' : 'hit');                     // the bar drops, its white shadow follows
    if (r.hp[lose] <= 0) later(() => sfx('ko'), .35);
    const hpText = loser.querySelector('em'); count(hpText, before.hp[lose], r.hp[lose], 1.1, v => K.fmt(v) + ' HP');
    loser.classList.add('hit'); winner.classList.add('win'); later(() => { loser.classList.remove('hit'); winner.classList.remove('win'); }, 1.6);
    const shake = n => Array.from({ length: 9 }, (_, i) => ({ translate: i === 8 ? '0 0' : ((i % 2 ? 1 : -1) * n * (1 - i / 8)) + 'px ' + (((i * 7) % 3 - 1) * n * .5 * (1 - i / 8)) + 'px' }));
    anim(loser, shake(16), { duration: 550, fill: 'none' }); if (iLose) anim(K.wrap, shake(10), { duration: 450, fill: 'none' });
    anim(winner.querySelector('.gdName b'), [{ scale: '1' }, { scale: '2.1', offset: .35 }, { scale: '1' }], { duration: 700, delay: 250, fill: 'none' });
    for (const [size, delay] of [[7, 0], [12, 90]]) { const ring = fxAdd('gdRing'); ring.style.left = x + 'px'; ring.style.top = y + 'px'; anim(ring, [{ scale: '.3', opacity: 1 }, { scale: String(size), opacity: 0 }], { duration: 600, delay }); }
    for (let i = 0; i < 22; i++) {
      const sp = fxAdd('gdSpark'), an = i / 22 * Math.PI * 2, far = 60 + (i * 37) % 90; sp.style.left = x + 'px'; sp.style.top = y + 'px';
      anim(sp, [{ translate: '0 0', opacity: 1, scale: '1.3' }, { translate: Math.cos(an) * far + 'px ' + (Math.sin(an) * far + 30) + 'px', opacity: 0, scale: '.2' }], 0.5 + (i % 4) * .12);
    }
    const drop = fxAdd('gdHit', '<b style="font-size:clamp(20px,5vmin,40px)">−' + K.fmt(r.damage) + '</b>'); drop.style.left = x + 'px'; drop.style.top = (y + 46) + 'px';
    anim(drop, [{ opacity: 0, translate: '0 -14px' }, { opacity: 1, translate: '0 0', offset: .12 }, { opacity: 1, offset: .7 }, { opacity: 0, translate: '0 22px' }], 2);
    if (iLose) anim(fxAdd('gdVignette'), [{ opacity: 0 }, { opacity: 1, offset: .12 }, { opacity: 0 }], 1.1);
    if (r.hp[lose] <= 0) { const ko = fxAdd('gdKo', 'K.O.'); anim(ko, [{ scale: '3', opacity: 0 }, { scale: '1', opacity: 1, offset: .18 }, { opacity: 1, offset: .8 }, { opacity: 0 }], { duration: 2200, delay: 350 }); }
  }
  function showEnd(r) {
    if (!D || D.phase !== 'show' || D.result !== r) return;
    const w = r.winnerOfMatch;
    ended(w === me, D.games.length > 1 ? 'Games ' + r.wins[me] + ' – ' + r.wins[1 - me] + ' against ' + s.names[1 - me] + '.' : 'Health left: you ' + K.fmt(r.hp[me]) + ', ' + s.names[1 - me] + ' ' + K.fmt(r.hp[1 - me]) + '.', w < 0);
  }
  function ended(won, why, draw) {
    if (!D || D.phase === 'end') return;
    D.phase = 'end'; clearTimers(); clearFx();
    if (!els) { K.loadLeaflet(); buildUi(); K.take(hooks); $('geo').classList.add('duel'); }
    $('geo').classList.remove('playing', 'result'); els.turn.classList.remove('on'); els.guard.classList.remove('on'); els.views.firstElementChild.replaceChildren(); els.note.classList.remove('on');
    els.mine.style.display = els.opp.style.display = 'none';
    els.end.querySelector('h2').textContent = 'Duel over';
    els.end.querySelector('.gdBig').textContent = draw ? 'A draw' : won === null ? 'Match ended' : won ? 'Victory!' : 'Defeat';
    els.end.querySelector('.gdWhy').textContent = why;
    els.end.classList.add('show'); sfx(draw || won === null ? 'level' : won ? 'win' : 'lose');
    if (s) { s.leave(); }
    later(stopMusic, 6);
  }

  // ------------------------------------------------------------------ the host: places, clock and score
  function hostStart(f) {
    K.newLocations();
    H = { games: FORMATS[f].games.slice(), gi: 0, n: 0, id: 0, hp: [D.max, D.max], mult: [1, 1], wins: [0, 0], phase: 'idle' };
    later(nextRound, 2.5);
  }
  const modeNow = () => (H.games[H.gi] === 'mixed' ? ['move', 'nm', 'nmpz'][(H.n - 1) % 3] : H.games[H.gi]);
  function roundMsg(again) {
    return { k: 'round', games: H.games, gi: H.gi, n: H.n, id: H.id, mode: modeNow(), loc: H.loc, hp: H.hp.slice(), mult: H.mult.slice(), wins: H.wins.slice(), again };
  }
  function nextRound() {
    if (!H || D.phase === 'end') return;
    H.n++; newPlace(false);
  }
  function newPlace(again) {
    H.id++; H.loc = K.location(); H.phase = 'load'; H.guess = [undefined, undefined]; H.ready = [false, false]; H.skip = [false, false];
    toBoth(roundMsg(again));
    const id = H.id; later(() => { if (H && H.id === id) go(); }, LOAD_WAIT);      // do not wait for ever for a slow view
  }
  function go() {
    if (!H || H.phase !== 'load') return;
    H.phase = 'guess'; H.until = Date.now() + ROUND_SECS * 1000; arm();
    toBoth({ k: 'go', secs: ROUND_SECS });
  }
  function arm() { const id = H.id, until = H.until; later(() => { if (H && H.id === id && H.until === until) score(); }, (until - Date.now()) / 1000 + GRACE); }      // the grace lets the last-moment pin arrive
  function hostGot(from, m) {
    if (!H || m.n !== H.id) return;
    if (m.k === 'ready') { H.ready[from] = true; if (H.ready[0] && H.ready[1]) go(); }
    else if (m.k === 'guess' && H.phase === 'guess' && H.guess[from] === undefined) {
      const g = m.g && isFinite(m.g.lat) && isFinite(m.g.lng) ? { lat: Math.max(-90, Math.min(90, +m.g.lat)), lng: +m.g.lng } : null;
      H.guess[from] = g;
      if (H.guess[1 - from] !== undefined) score();
      else if (g && H.until - Date.now() > HURRY * 1000) { H.until = Date.now() + HURRY * 1000; arm(); toBoth({ k: 'hurry', secs: HURRY, by: from }); }
      else if (g) toBoth({ k: 'hurry', secs: Math.max(0, (H.until - Date.now()) / 1000), by: from });
    } else if (m.k === 'skip' && (H.phase === 'load' || H.phase === 'guess') && !H.skip[from]) {
      H.skip[from] = true;
      if (H.skip[0] && H.skip[1]) newPlace(true); else toBoth({ k: 'skipv', by: from });
    }
  }
  function score() {
    if (!H || H.phase !== 'guess') return;
    H.phase = 'show';
    const at = { lat: H.loc.loc[0], lng: H.loc.loc[1] }, g = [H.guess[0] || null, H.guess[1] || null];
    const dist = g.map(p => (p ? K.distKm(p, at) : null)), pts = dist.map(d => (d == null ? 0 : K.pointsFor(d)));
    const winner = pts[0] > pts[1] ? 0 : pts[1] > pts[0] ? 1 : -1;
    let damage = 0, used = 1;
    if (winner >= 0) {
      used = H.mult[winner]; damage = Math.round((pts[winner] - pts[1 - winner]) * used);
      H.hp[1 - winner] = Math.max(0, H.hp[1 - winner] - damage); H.mult[winner] += STEP;
    }
    let game = null, match = false, winnerOfMatch = -1;
    const gi = H.gi;
    if (H.hp[0] <= 0 || H.hp[1] <= 0 || H.n >= MAX_ROUNDS) {
      game = H.hp[0] > H.hp[1] ? 0 : H.hp[1] > H.hp[0] ? 1 : -1;
      if (game >= 0) H.wins[game]++;
      const need = Math.floor(H.games.length / 2) + 1;
      if (H.wins[0] >= need || H.wins[1] >= need || H.gi + 1 >= H.games.length) { match = true; winnerOfMatch = H.wins[0] > H.wins[1] ? 0 : H.wins[1] > H.wins[0] ? 1 : -1; }
    }
    const msg = { k: 'result', gi, loc: H.loc.loc.slice(0, 2), gen: !!H.loc.gen, label: H.loc.loc[2], g, dist, pts, winner, damage, used, hp: H.hp.slice(), mult: H.mult.slice(), wins: H.wins.slice(), game, match, winnerOfMatch, next: null };
    if (game !== null && !match) {
      H.gi++; H.n = 0; H.hp = [D.max, D.max]; H.mult = [1, 1];
      msg.next = H.games[H.gi] === 'mixed' ? 'move' : H.games[H.gi];
    }
    const id = H.id;
    toBoth(msg);
    if (!match) later(() => { if (H && H.id === id) nextRound(); }, SHOW_SECS);
  }

  // ------------------------------------------------------------------ what the single-player screen hands over
  const hooks = {
    click(ll) { if (!D || D.phase !== 'guess' || D.sent) return; sfx('pin'); D.pin = { lat: ll.lat, lng: ll.lng }; const layer = K.layer(); layer.clearLayers(); window.L.marker([ll.lat, ll.lng], { icon: K.pin('g'), interactive: false }).addTo(layer); K.guessBtn.disabled = false; K.guessBtn.textContent = 'Guess'; },
    button() { if (!D) return; if (D.phase === 'guess') { if (D.pin) send(D.pin); } else if (D.phase === 'show' && D.result.match) showEnd(D.result); },
    skip() { if (!D || (D.phase !== 'load' && D.phase !== 'guess') || D.sent) return; $('geoSkip').disabled = true; $('geoSkip').textContent = 'SKIP ASKED'; toHost({ k: 'skip', n: D.round }); },
    reset() { if (!D || !V || V.mode !== 'move' || D.phase !== 'guess') return; const f = V.list[0], url = f.src; f.src = 'about:blank'; setTimeout(() => { f.src = url; }, 60); },
    menu() {                                                             // leaving a live match takes a second press
      if (!D || D.phase === 'end') return true;
      if (hooks.armed && Date.now() - hooks.armed < 3000) return true;
      hooks.armed = Date.now(); $('geoMenuBtn').innerHTML = 'LEAVE MATCH?'; setTimeout(() => { if (els) $('geoMenuBtn').innerHTML = '&#10005; MENU'; }, 3000); return false;
    },
    key(e) {
      if (e.code === 'Escape') { if (hooks.menu()) K.exit(); return; }
      const on = e.target && e.target.tagName; if (on === 'INPUT' || on === 'SELECT') return;
      if (e.code === 'Enter' || e.code === 'Space') { if (on === 'BUTTON') return; e.preventDefault(); if (D && D.phase === 'guess') hooks.button(); }     // a focused button presses itself
      else if (e.code === 'ArrowLeft') rotate(-1); else if (e.code === 'ArrowRight') rotate(1);
      else if (e.code === 'Equal' || e.code === 'NumpadAdd') zoomBy(1.35); else if (e.code === 'Minus' || e.code === 'NumpadSubtract') zoomBy(.74);
    },
    quit() { quit(); },
  };
  function quit() {
    if (lobbyUi) { lobbyUi.close(); lobbyUi = null; }
    onMusic = null; clearTimers(); clearFx(); stopMusic();
    if (s) { s.leave(); s = null; }
    const was = !!els; D = null; H = null; V = null; hooks.armed = 0; removeUi(); $('geo').classList.remove('duel'); $('geoHud')._h = null;
    if (was) K.release();
  }
  const sound = () => ({ stage, from: STAGES[stage], playing: !!(voice && voice.playing()), url: track && track.url, web: !!(track && track.buffer), effects: played.slice() });
  return { lobby, quit, api: { state: () => D, host: () => H, views: () => V, sound, FORMATS } };
})();
