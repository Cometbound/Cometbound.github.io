/* =====================================================================
 *  COMET INVADERS  -  defend Earth from raining comets
 *
 *  Fly your rocket along the sky and shoot comets before they hit the planet.
 *  Big comets break into smaller ones. Every comet leaves resource crystals:
 *  catch them with your rocket (or let Earth's collectors recover half) and
 *  spend the money on autoshooters (5 tiers) mounted on Earth's surface.
 *  Four difficulties: Easy, Medium, Difficult, Event Horizon.
 *
 *  Keyboard: A/D or arrows move, Space fires, 1-5 pick a turret then click a
 *            platform, X sell, R repair Earth, U upgrade rocket, N start wave,
 *            P/Esc pause, M mute.
 *  Mouse:    move to steer, hold click to fire.   Touch: drag to steer (auto-fire).
 * ===================================================================== */
'use strict';
const SI = (() => {
  const $ = id => document.getElementById(id);
  const root = $('si'), cv = $('siCanvas'), g = cv.getContext('2d');
  const W = 640, H = 480, SHIP_Y = 366;
  const panels = { start: $('siStart'), pause: $('siPause'), over: $('siOver'), warn: $('siWarn') };
  const showPanel = n => { for (const k in panels) panels[k].classList.toggle('show', k === n); root.classList.toggle('playing', n === null); };
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
  };

  // ------------------------------------------------------------------ audio (tiny synth on the page's AudioContext)
  const sndT = {};
  const gate = (k, ms) => { const n = performance.now(); if (n - (sndT[k] || 0) < ms) return false; sndT[k] = n; return true; };
  function beep(f1, f2, dur, type = 'square', vol = .08, key) {
    if (!actx || !soundOn || (key && !gate(key, 55))) return;
    try {
      const t = actx.currentTime, o = actx.createOscillator(), gn = actx.createGain();
      o.type = type; o.frequency.setValueAtTime(f1, t); o.frequency.exponentialRampToValueAtTime(Math.max(30, f2), t + dur);
      gn.gain.setValueAtTime(vol, t); gn.gain.exponentialRampToValueAtTime(.001, t + dur);
      o.connect(gn); gn.connect(actx.destination); o.start(t); o.stop(t + dur);
    } catch (e) { /* ignore */ }
  }
  function boom(dur = .25, vol = .15, key) {
    if (!actx || !soundOn || (key && !gate(key, 70))) return;
    try {
      const n = Math.floor(actx.sampleRate * dur), b = actx.createBuffer(1, n, actx.sampleRate), d = b.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2.5);
      const s = actx.createBufferSource(), gn = actx.createGain(); s.buffer = b; gn.gain.value = vol; s.connect(gn); gn.connect(actx.destination); s.start();
    } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------ configuration
  const DIFF = {
    easy:   { key: 'easy', auto: 750, grow: 1,   name: 'Easy',          earth: 160, money: 1.3, comets: .7,  speed: .85, hp: .85, dmg: .7, price: .9,  start: 160, heal: 8, cluster: 0,   desc: 'Relaxed: a sturdy Earth, richer harvests, fewer and slower comets.' },
    medium: { key: 'medium', auto: 1000, grow: 1, name: 'Medium',        earth: 120, money: 1,   comets: 1,   speed: 1,   hp: 1,   dmg: 1,  price: 1,   start: 110, heal: 5, cluster: 0,   desc: 'The intended experience.' },
    hard:   { key: 'hard', auto: 1250, grow: 1.1,   name: 'Difficult',     earth: 105, money: .88, comets: 1.3, speed: 1.12, hp: 1.2, dmg: 1.25, price: 1.1, start: 100, heal: 2, cluster: .08, desc: 'Faster, sturdier and more numerous comets. Resources are tighter.' },
    event:  { key: 'event', auto: 1500, grow: 1.25, noShield: true,  name: 'Event Horizon', earth: 100, money: .85, comets: 1.3, speed: 1.2, hp: 1.3, dmg: 1.4, price: 1.15, start: 120, heal: 0, cluster: .22, desc: 'Very hard. Swarms and clusters, brutal impacts, a fragile Earth, scarce resources and no planetary shield.' },
  };
  const TURRETS = [
    { n: 'Pulse',   price: 60,   dmg: 1.2, rate: .5,  range: 240, col: '#7cf0c8', gl: 'cyan', kind: 'bullet', bspeed: 540, sz: 0, info: 'Cheap and steady' },
    { n: 'Gatling', price: 170,  dmg: 1,   rate: .12, range: 255, col: '#ffd23f', gl: 'gold', kind: 'bullet', bspeed: 660, spread: .09, sz: 1, info: 'Rapid fire' },
    { n: 'Frost',   price: 340,  dps: .8, range: 195, col: '#9be7ff', gl: 'ice',  kind: 'aura', slow: .38 * 2 / 3, sz: 1, info: 'Slows every comet in range' },
    { n: 'Laser',   price: 420,  dps: 10,  range: 330, col: '#ff6bd6', gl: 'laser', kind: 'beam', sz: 2, info: 'Piercing beam' },
    { n: 'Missile', price: 900,  dmg: 7,   rate: 1,   range: 470, col: '#ff9a6b', gl: 'fire', kind: 'missile', splash: 52, bspeed: 320, sz: 3, info: 'Homing splash' },
    { n: 'Amp',     price: 1100, range: 0,  col: '#d6a6ff', gl: 'laser', kind: 'buff', amp: .3, sz: 2, info: 'Amplifier: boosts neighbouring towers' },
    { n: 'Tesla',   price: 1500, dmg: 9,   rate: .8,  range: 300, col: '#8f8bff', gl: 'blue', kind: 'chain', jump: 120, sz: 3, info: 'Chain lightning through clusters' },
    { n: 'Rail',    price: 2000, dmg: 18,  rate: 1.2, range: 780, col: '#9bd1ff', gl: 'blue', kind: 'rail', sz: 4, info: 'Pierces everything' },
    { n: 'Nova',    price: 4200, dmg: 60,  rate: 3,   range: 900, col: '#ff5d73', gl: 'red',  kind: 'shell', splash: 95, bspeed: 380, sz: 4, defMode: 'strong', info: 'Heavy artillery with a huge blast' },
  ];
  const TIER = [
    { r: 10, hp: 1,   cost: 1,  dmg: 3,  money: 5,   pts: 10,  speed: 1.25 },
    { r: 17, hp: 4,   cost: 3,  dmg: 7,  money: 14,  pts: 30,  speed: 1 },
    { r: 26, hp: 12,  cost: 8,  dmg: 16, money: 40,  pts: 90,  speed: .8 },
    { r: 38, hp: 32,  cost: 20, dmg: 34, money: 110, pts: 260, speed: .62 },
    { r: 58, hp: 170, cost: 0,  dmg: 70, money: 600, pts: 2000, speed: .5 },        // doomsday boss
  ];
  const TYPES = {
    rock:     { glow: 'fire', hpm: 1,   moneym: 1,   speedm: 1,    split: 2 },
    ice:      { glow: 'ice',  hpm: .8,  moneym: 1.2, speedm: 1.2,  split: 3 },
    metal:    { glow: 'steel', hpm: 2.2, moneym: 2.4, speedm: .85, split: 0 },
    volatile: { glow: 'red',  hpm: 1,   moneym: 1.4, speedm: 1,    split: 0 },
    wraith:   { glow: 'ghost', hpm: .9, moneym: 1.8, speedm: 1.1,  split: 0 },   // phases out of reality: untouchable (and faster) while phased
  };
  const SLOT_N = 8;
  const surf = { cx: W / 2, R: 1000, top: 404 };
  const surfY = x => surf.top + surf.R - Math.sqrt(surf.R * surf.R - (x - surf.cx) * (x - surf.cx));

  // ------------------------------------------------------------------ state
  let active = false, raf = 0, last = 0, state = 'title';              // title | play | pause | over
  let diffKey = store.get('ci.diff', 'medium'), D = DIFF[DIFF[diffKey] ? diffKey : 'medium'];
  let R = Math.random, seed = 0, earthCv = null, stars = [];
  let wave = 0, score = 0, money = 0, earthHp = 0, earthMax = 0, kills = 0, time = 0, phase = 'prep', prepT = 0, waveT = 0;
  let waveTotal = 1, waveDone = 0, progShown = 0;   // wave progress counted in comet 'units' so splitting never moves the bar backwards
  let plan = null, queue = [], forecast = null, rocketLvl = 0, moneyEarned = 0, autoCollect = false;
  let ship, rockets, bullets, comets, crystals, parts, rings, pops, beams, bolts = [], craters, slots;
  const INF_WAVE = 100;                                    // waves 1-99 are normal; from wave 100 on the swarm never stops
  let infT = 0, infAcc = 0, infSurge = 1, infScore = 0;
  let autoMode = store.get('ci.autostart', 'timed'), runId = 0;
  let shieldLvl = 0, shieldHp = 0, shieldFlash = 0, shieldIdle = 0, menuSlot = -1, lp = null, lpTimer = 0;
  let placing = -1, sellMode = false, hoverSlot = -1, toastMsg = '', toastT = 0, shake = 0, flashT = 0, bannerT = 0, banner = '', endT = 0;
  const keys = {};
  let mouseDown = false, touchDown = false, touchId = null, tStartX = 0, tShipX = 0, targetX = null;

  const priceOf = t => Math.round(TURRETS[t].price * D.price / 5) * 5;
  const overclockCost = tu => Math.round(priceOf(tu.tier) * .6 * (tu.lvl + 1) / 5) * 5;
  const rocketCost = () => Math.round(110 * Math.pow(1.6, rocketLvl) * D.price / 5) * 5;
  let repairs = 0;                                              // repairs bought this run: each one makes the next cost 1.25x more
  const REPAIR_AMT = 25, repairCost = () => Math.round(70 * D.price * Math.pow(1.25, repairs) / 5) * 5;
  const MAX_ROCKET = 8, MAX_OC = 5, MAX_SHIELD = 5;
  const shieldMax = () => shieldLvl * 22, shieldCost = () => Math.round(260 * Math.pow(1.75, shieldLvl) * D.price / 5) * 5;

  // ------------------------------------------------------------------ pre-rendered art
  const glowCache = new Map();
  const GLOWS = { fire: '255,150,50', ice: '150,220,255', steel: '200,215,255', red: '255,70,70', boss: '255,110,200', ghost: '190,150,255', laser: '255,107,214', gold: '255,226,122', white: '255,255,255', blue: '120,190,255', cyan: '124,240,200' };
  function glow(key) {
    let c = glowCache.get(key);
    if (c) return c;
    c = document.createElement('canvas'); c.width = c.height = 64;
    const x = c.getContext('2d'), gr = x.createRadialGradient(32, 32, 0, 32, 32, 32), rgb = GLOWS[key];
    gr.addColorStop(0, 'rgba(' + rgb + ',1)'); gr.addColorStop(.35, 'rgba(' + rgb + ',.45)'); gr.addColorStop(1, 'rgba(' + rgb + ',0)');
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
    glowCache.set(key, c);
    return c;
  }
  const drawGlow = (x, y, r, key) => g.drawImage(glow(key), x - r, y - r, r * 2, r * 2);

  function buildEarth() {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d'), cy = surf.top + surf.R;
    const halo = x.createRadialGradient(surf.cx, cy, surf.R - 8, surf.cx, cy, surf.R + 34);
    halo.addColorStop(0, 'rgba(120,190,255,.65)'); halo.addColorStop(1, 'rgba(120,190,255,0)');
    x.fillStyle = halo; x.fillRect(0, 0, W, H);
    x.save(); x.beginPath(); x.arc(surf.cx, cy, surf.R, 0, 6.2832); x.clip();
    const body = x.createLinearGradient(0, surf.top, 0, H); body.addColorStop(0, '#2f7fe0'); body.addColorStop(.35, '#1b57b5'); body.addColorStop(1, '#0a2a66');
    x.fillStyle = body; x.fillRect(0, surf.top, W, H);
    for (let i = 0; i < 18; i++) {                                           // continents (seeded)
      const bx = R() * W, by = surf.top + 6 + R() * 66, rr = 18 + R() * 46, n = 9;
      x.beginPath();
      for (let k = 0; k < n; k++) { const a = k / n * 6.2832, rad = rr * (.6 + R() * .6); const px = bx + Math.cos(a) * rad * 1.5, py = by + Math.sin(a) * rad * .55; k ? x.lineTo(px, py) : x.moveTo(px, py); }
      x.closePath(); x.fillStyle = R() < .25 ? '#c9b26b' : '#3f9a4a'; x.fill(); x.strokeStyle = 'rgba(190,240,170,.35)'; x.lineWidth = 2; x.stroke();
    }
    for (let i = 0; i < 24; i++) { x.fillStyle = 'rgba(255,255,255,' + (.1 + R() * .18) + ')'; x.beginPath(); x.ellipse(R() * W, surf.top + 4 + R() * 80, 20 + R() * 40, 3 + R() * 5, 0, 0, 6.2832); x.fill(); }
    const shade = x.createLinearGradient(0, surf.top, 0, H); shade.addColorStop(0, 'rgba(255,255,255,.12)'); shade.addColorStop(1, 'rgba(0,0,20,.55)');
    x.fillStyle = shade; x.fillRect(0, surf.top, W, H);
    x.restore();
    earthCv = c;
  }

  // ------------------------------------------------------------------ helpers
  const addPop = (x, y, txt, c) => pops.push({ x, y, txt, c, t: 0 });
  function toast(t) { toastMsg = t; toastT = 2.2; }
  function spark(x, y, col, n = 10, sp = 140, life = .5, add = true) {
    if (parts.length > 700) return;
    for (let i = 0; i < n; i++) { const a = Math.random() * 6.283, s = (.25 + Math.random()) * sp; parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: life * (.6 + Math.random() * .8), t: 0, col, sz: 1 + Math.random() * 2, add }); }
  }
  const ring = (x, y, r, col, life = .5, grow = 90) => rings.push({ x, y, r, col, life, t: 0, grow });
  function makeSlots() { return Array.from({ length: SLOT_N }, (_, i) => { const x = 54 + i * (W - 108) / (SLOT_N - 1); return { x, y: surfY(x), t: null }; }); }

  // ------------------------------------------------------------------ waves
  const pick = (a, rnd = R) => a[Math.floor(rnd() * a.length)];
  function planWave() {
    const n = wave + 1;
    if (n >= INF_WAVE) { forecast = { name: 'Infinite swarm', pat: 'steady', count: 1, speed: 1, bias: 0, mix: {} }; plan = { list: [], dur: 0, boss: false, n, inf: true }; return; }
    const fcs = [{ name: 'Steady rain', pat: 'steady', count: 1, speed: 1, bias: 0, mix: {} }, { name: 'Meteor shower', pat: 'burst', count: 1.45, speed: 1.2, bias: -1, mix: {} }];
    if (n >= 3) fcs.push({ name: 'Ice storm', pat: 'burst', count: 1.1, speed: 1.1, bias: 0, mix: { ice: 6 } });
    if (n >= 4) fcs.push({ name: 'Heavy bombardment', pat: 'ramp', count: .6, speed: .92, bias: 1, mix: {} });
    if (n >= 5) fcs.push({ name: 'Metal rain', pat: 'steady', count: .85, speed: 1, bias: 0, mix: { metal: 6 } });
    if (n >= 7) fcs.push({ name: 'Volatile field', pat: 'burst', count: 1, speed: 1, bias: 0, mix: { volatile: 6 } });
    if (n >= 10) fcs.push({ name: 'Phantom storm', pat: 'burst', count: 1, speed: 1.05, bias: 0, mix: { wraith: 7 } });
    forecast = n === 1 ? fcs[0] : pick(fcs);
    const ne = n * D.grow, budget = (4 + ne * 2.6 + ne * ne * .22) * D.comets * forecast.count, dur = Math.min(44, 14 + n * .9);
    const typeW = { rock: 5 };
    if (n >= 3) typeW.ice = 2; if (n >= 5) typeW.metal = 1.4; if (n >= 7) typeW.volatile = 1.2; if (n >= 9) typeW.wraith = 1.2;
    for (const k in forecast.mix) typeW[k] = (typeW[k] || 0) + forecast.mix[k];
    const tierW = [6, n >= 2 ? 4 : 0, n >= 4 ? 2.5 : 0, n >= 8 ? 1 : 0];
    for (let i = 0; i < 4; i++) tierW[i] = Math.max(0, tierW[i] * (i === 0 ? Math.pow(.9, Math.max(0, forecast.bias)) * (forecast.bias < 0 ? 1.5 : 1) : forecast.bias > 0 ? 1 + forecast.bias * i * .6 : 1));
    const wpick = w => { let t = 0; for (const v of Object.values(w)) t += v; let r = R() * t; for (const k of Object.keys(w)) { if ((r -= w[k]) <= 0) return k; } return Object.keys(w)[0]; };
    const centers = [R(), R(), R()], list = [];
    let spend = 0;
    while (spend < budget && list.length < 240) {
      let tier = 0, tr = R() * tierW.reduce((a, b) => a + b, 0);
      for (let i = 0; i < 4; i++) { if ((tr -= tierW[i]) <= 0) { tier = i; break; } }
      let t;
      if (forecast.pat === 'ramp') t = dur * .92 * Math.sqrt(R());
      else if (forecast.pat === 'burst' && R() < .72) t = clamp(pick(centers) * dur + (R() - .5) * dur * .14, 0, dur * .95);
      else t = R() * dur * .92;
      list.push({ tier, type: wpick(typeW), t });
      spend += TIER[tier].cost;
    }
    const boss = n % 10 === 0;
    if (boss) list.push({ tier: 4, type: 'rock', t: dur * .35, boss: true });
    list.sort((a, b) => a.t - b.t);
    plan = { list, dur, boss, n };
  }
  // Units of work in one comet = itself plus everything it will break into, so a big comet already
  // accounts for its fragments and the progress bar never has to grow when it splits.
  const unitsCache = {};
  function unitsOf(type, tier, boss) {
    const key = type + tier + (boss ? 'B' : '');
    if (unitsCache[key] !== undefined) return unitsCache[key];
    let u = 1;
    if (boss) u = 1 + 3 * unitsOf('rock', 2, false);
    else if (type !== 'volatile' && TYPES[type].split && tier > 0) u = 1 + TYPES[type].split * unitsOf(type, tier - 1, false);
    return (unitsCache[key] = u);
  }
  const baseSpeed = () => Math.min(150, 38 + wave * D.grow * 1.8) * D.speed * (forecast ? forecast.speed : 1);

  function newComet(type, tier, x, y, vx, vy, boss) {
    const T = TIER[tier], Y = TYPES[type], n = 10, pts = [];
    for (let i = 0; i < n; i++) pts.push(.78 + Math.random() * .34);
    const hp = Math.max(1, Math.round(T.hp * Y.hpm * D.hp * (1 + wave * D.grow * .06 + wave * wave * D.grow * D.grow * .004) * 10) / 10);
    return { x, y, vx, vy, r: T.r, tier, type, hp, maxhp: hp, rot: Math.random() * 6.28, vr: (Math.random() - .5) * 2.2, pts, flash: 0, dead: false, pt: Math.random() * 2.7, ghost: false, slowT: 0, slowF: 0, boss: !!boss, ph: Math.random() * 6.28, craters: [[.3, -.2, .28], [-.35, .25, .2]] };
  }
  function spawnTop(type, tier, boss, nearX) {
    const tx = clamp(nearX !== undefined ? nearX : 40 + Math.random() * (W - 80), 24, W - 24);
    const sx = tx + (Math.random() - .5) * (boss ? 60 : 260), sy = -TIER[tier].r - 8 - Math.random() * 30;
    const dx = tx - sx, dy = surfY(tx) - sy, d = Math.hypot(dx, dy), sp = baseSpeed() * TIER[tier].speed * TYPES[type].speedm * (.9 + Math.random() * .2);
    const c = newComet(type, tier, sx, sy, dx / d * sp, dy / d * sp, boss);
    comets.push(c);
    if (D.cluster && !boss && Math.random() < D.cluster) {
      const extra = 1 + (Math.random() < .4 ? 1 : 0);
      for (let i = 0; i < extra; i++) { const e = newComet(type, Math.max(0, tier - (tier > 1 ? 1 : 0)), sx + (Math.random() - .5) * 90, sy - 10 - Math.random() * 40, c.vx * (.95 + Math.random() * .1), c.vy * (.95 + Math.random() * .1)); comets.push(e); waveTotal += unitsOf(e.type, e.tier, false); }
    }
    return c;
  }
  function startWave() {
    if (phase !== 'prep' || state !== 'play') return;
    waveSnap = buildSave(wave);                                                      // checkpoint BEFORE the early bonus or anything else changes
    if (autoMode === 'timed' && prepT > 1) { const bonus = Math.round(prepT * D.money); money += bonus; moneyEarned += bonus; if (bonus > 0) addPop(W / 2, 140, 'EARLY BONUS +' + bonus, '#ffe27a'); }
    if (plan.inf) { startInfinite(); return; }
    wave++; phase = 'wave'; waveT = 0; queue = plan.list.slice();
    waveTotal = 0; for (const q of queue) waveTotal += unitsOf(q.type, q.tier, q.boss); waveTotal = Math.max(1, waveTotal); waveDone = 0; progShown = 0;
    banner = (plan.boss ? 'DOOMSDAY COMET  ·  ' : '') + 'WAVE ' + wave + '  ·  ' + forecast.name.toUpperCase(); bannerT = 2.8;
    beep(300, 700, .3, 'triangle', .1); if (plan.boss) boom(.6, .2);
  }
  function startInfinite() {
    wave = INF_WAVE; phase = 'inf'; infT = 0; infAcc = 0; infSurge = 1; infScore = 0; queue = [];
    banner = 'INFINITE MODE  ·  NO MORE BREAKS'; bannerT = 3.5; beep(220, 880, .5, 'sawtooth', .1); boom(.7, .25); shake = Math.max(shake, 6);
  }
  function spawnInf() {
    const typeW = { rock: 5, ice: 2, metal: 1.4, volatile: 1.2, wraith: 1.2 + infT / 120 }, tierW = [6, 4, 2.5, 1.2].map((w, i) => w * (1 + infT / 90 * i * .35));
    const wp = w => { let t = 0; for (const k in w) t += w[k]; let r = Math.random() * t; for (const k in w) { if ((r -= w[k]) <= 0) return k; } return 'rock'; };
    let tier = 0, tr = Math.random() * tierW.reduce((a, b) => a + b, 0);
    for (let i = 0; i < 4; i++) { if ((tr -= tierW[i]) <= 0) { tier = i; break; } }
    spawnTop(wp(typeW), tier, false);
  }
  // Infinite mode: a constant swarm whose spawn rate, toughness and tiers keep climbing; every 20 s is a new "surge" (wave counter +1).
  function updateInfinite(dt) {
    infT += dt;
    infScore += dt * (8 + infSurge * 2); if (infScore >= 1) { const w = Math.floor(infScore); score += w; infScore -= w; }
    const sg = 1 + Math.floor(infT / 20);
    if (sg > infSurge) {
      infSurge = sg; wave = INF_WAVE - 1 + sg; banner = 'SURGE ' + sg; bannerT = 2; beep(300, 900, .3, 'triangle', .1);
      if (sg % 3 === 0) { spawnTop('rock', 4, true); banner = 'SURGE ' + sg + '  ·  DOOMSDAY COMET'; boom(.5, .2); }
    }
    infAcc += (5.5 + .09 * infT) * D.comets * (1 + (D.grow - 1) * .5) * dt;
    for (let n = 0; infAcc >= 1 && n < 10; n++) { infAcc -= 1; if (comets.length + spawned.length < 70) spawnInf(); }
    if (infAcc > 3) infAcc = 3;
  }
  function endWave() {
    const bonus = Math.round((25 + wave * 9) * D.money); money += bonus; moneyEarned += bonus; score += wave * 100;
    earthHp = Math.min(earthMax, earthHp + D.heal); shieldHp = shieldMax();
    banner = 'WAVE ' + wave + ' CLEARED  +' + bonus + '◆'; bannerT = 2.2;
    phase = 'prep'; prepT = autoMode === 'quick' ? 3 : Math.max(9, 15 - wave * .25); planWave(); saveRun();
    beep(520, 1040, .3, 'triangle', .1);
  }

  // ------------------------------------------------------------------ combat
  function crystalValue(c) { return TIER[c.tier].money * TYPES[c.type].moneym * D.money; }
  function destroyComet(c) {
    if (c.dead) return;
    c.dead = true; kills++; score += TIER[c.tier].pts; waveDone++;
    const fire = c.type === 'ice' ? 'ice' : c.type === 'metal' ? 'steel' : c.type === 'volatile' ? 'red' : c.type === 'wraith' ? 'ghost' : 'fire';
    spark(c.x, c.y, fire, 8 + c.tier * 8, 120 + c.tier * 30, .6);
    ring(c.x, c.y, c.r * .6, fire, .35, 60 + c.tier * 20);
    boom(.12 + c.tier * .08, .06 + c.tier * .03, 'cd' + c.tier);
    // resource crystals
    const n = Math.min(5, c.tier + 1 + (c.boss ? 3 : 0)), each = Math.max(1, Math.round(crystalValue(c) / n));
    for (let i = 0; i < n; i++) crystals.push({ x: c.x + (Math.random() - .5) * c.r, y: c.y + (Math.random() - .5) * c.r * .6, vx: (Math.random() - .5) * 30, vy: 22 + Math.random() * 28, val: each, ph: Math.random() * 6, landed: false, t: 0, type: c.type });
    // breaking down
    const Y = TYPES[c.type];
    if (c.type === 'volatile') {
      blast(c.x, c.y, 60 + c.tier * 22, 5 + c.tier * 4 + wave * .3, 'red', c);
    } else if ((Y.split && c.tier > 0) || c.boss) {
      const n2 = c.boss ? 3 : Y.split, nt = c.boss ? 2 : c.tier - 1, spd = Math.hypot(c.vx, c.vy);
      for (let i = 0; i < n2; i++) {
        const a = Math.atan2(c.vy, c.vx) + (i - (n2 - 1) / 2) * (.55 + Math.random() * .25), s = spd * (c.type === 'ice' ? 1.25 : 1.05) * (.9 + Math.random() * .25);
        const f = newComet(c.boss ? 'rock' : c.type, nt, c.x + (i - (n2 - 1) / 2) * c.r * .5, c.y, Math.cos(a) * s, Math.max(24, Math.sin(a) * s));
        spawned.push(f);
      }
    }
  }
  let spawned = [];
  function hitComet(c, d) {
    if (c.dead || c.ghost || d <= 0) return;
    c.hp -= d; c.flash = .09;
    if (c.hp <= 0) destroyComet(c);
  }
  function blast(x, y, rad, dmg, col, skip) {
    ring(x, y, 8, col === 'red' ? 'red' : 'fire', .45, rad * 2.2); spark(x, y, col === 'red' ? 'red' : 'fire', 14, rad * 2.2, .5);
    boom(.25, .09, 'bl');
    for (const c of comets) {
      if (c.dead || c === skip) continue;
      const d = Math.hypot(c.x - x, c.y - y) - c.r;
      if (d < rad) hitComet(c, dmg * (1 - clamp(d / rad, 0, 1) * .6));
    }
  }
  function impact(c) {
    c.dead = true; waveDone += unitsOf(c.type, c.tier, c.boss);      // it will never split, so count its whole family as resolved
    const dmg = TIER[c.tier].dmg * D.dmg * (c.type === 'metal' ? 1.25 : 1) * (c.boss ? 1 : 1);
    let toEarth = dmg;
    if (shieldHp > 0) { const ab = Math.min(shieldHp, toEarth); shieldHp -= ab; toEarth -= ab; shieldFlash = .45; shieldIdle = 0; addPop(c.x, surfY(c.x) - 40, '-' + Math.round(ab) + ' shield', '#8fc4ff'); }
    earthHp -= toEarth; score = Math.max(0, score - TIER[c.tier].cost);
    const y = surfY(c.x);
    shake = Math.max(shake, 4 + c.tier * 3); flashT = Math.max(flashT, .06 + c.tier * .05);
    spark(c.x, y - 4, 'fire', 14 + c.tier * 10, 160 + c.tier * 40, .8); spark(c.x, y - 4, 'white', 6, 110, .35);
    ring(c.x, y, 6, 'fire', .7, 100 + c.tier * 40); ring(c.x, y, 4, 'white', .4, 60 + c.tier * 20);
    craters.push({ x: c.x, r: 5 + c.tier * 4 + Math.random() * 3, t: 0 }); if (craters.length > 40) craters.shift();
    boom(.3 + c.tier * .1, .12 + c.tier * .04); if (toEarth > 0) addPop(c.x, y - 24, '-' + Math.round(toEarth), '#ff6b6b');
    if (earthHp <= 0) { earthHp = 0; gameOver(); }
  }

  function aimAt(tu, c) { return Math.atan2(c.y - (tu.y - 8), c.x - tu.x); }
  // Targeting: FIRST = the comet closest to Earth, STRONG = the comet with the most health left.
  function pickTarget(s, tu, range) {
    let best = null, bs = -1e9;
    for (const c of comets) {
      if (c.dead || c.ghost || c.y < -c.r) continue;
      if (Math.hypot(c.x - s.x, c.y - (s.y - 8)) > range + c.r) continue;
      const sc = tu.mode === 'strong' ? c.hp + c.y * .001 : c.y + c.r;
      if (sc > bs) { bs = sc; best = c; }
    }
    return best;
  }
  function updateTurrets(dt) {
    for (const s of slots) s.amp = 1;
    slots.forEach((s, i) => {                                                       // amplifiers boost their neighbours (best one wins, no stacking)
      const tu = s.t; if (!tu || TURRETS[tu.tier].kind !== 'buff') return;
      const a = 1 + TURRETS[tu.tier].amp * (1 + .35 * tu.lvl), reach = tu.lvl >= 3 ? 2 : 1;
      for (let k = -reach; k <= reach; k++) { const o = slots[i + k]; if (k && o && a > o.amp) o.amp = a; }
    });
    for (const s of slots) {
      const tu = s.t; if (!tu) continue;
      const def = TURRETS[tu.tier], lm = (1 + .45 * tu.lvl) * s.amp, rm = (1 + .25 * tu.lvl) * (1 + (s.amp - 1) * .7);
      tu.flash = Math.max(0, tu.flash - dt); tu.cd -= dt; tu.beam = false;
      if (def.kind === 'buff') { tu.spin = (tu.spin || 0) + dt * 2.2; continue; }
      if (def.kind === 'aura') {                                                    // frost: slows everything in range, no aiming
        let any = false; const sl = Math.min(.8 * 2 / 3, def.slow + .07 * 2 / 3 * tu.lvl), rg = def.range * (1 + .12 * tu.lvl);
        for (const c of comets) {
          if (c.dead || Math.hypot(c.x - s.x, c.y - (s.y - 8)) > rg + c.r) continue;
          c.slowT = .3; c.slowF = Math.max(c.slowF, sl); hitComet(c, def.dps * lm * dt); any = true;
          if (Math.random() < dt * 4) spark(c.x, c.y, 'ice', 1, 40, .4);
        }
        tu.active = any; tu.rg = rg; tu.spin = (tu.spin || 0) + dt * (any ? 2.5 : .5); continue;
      }
      const best = pickTarget(s, tu, def.range);
      if (!best) { tu.ang += (-Math.PI / 2 - tu.ang) * Math.min(1, dt * 3); continue; }
      let da = aimAt({ x: s.x, y: s.y }, best) - tu.ang; da = Math.atan2(Math.sin(da), Math.cos(da));
      tu.ang += clamp(da, -9 * dt, 9 * dt);
      let mx = s.x + Math.cos(tu.ang) * (14 + def.sz * 2), my = s.y - 8 + Math.sin(tu.ang) * (14 + def.sz * 2);
      if (def.kind === 'chain') { mx = s.x; my = s.y - 28; }
      if (def.kind === 'beam') {
        tu.beam = true; tu.bx = mx; tu.by = my;
        const ex = Math.cos(tu.ang), ey = Math.sin(tu.ang);
        tu.ex = mx + ex * (def.range + 40); tu.ey = my + ey * (def.range + 40);
        for (const c of comets) {
          if (c.dead || c.ghost) continue;
          const px = c.x - mx, py = c.y - my, t = clamp(px * ex + py * ey, 0, def.range + 40), dx = px - ex * t, dy = py - ey * t;
          if (dx * dx + dy * dy < (c.r + 3) * (c.r + 3)) { hitComet(c, def.dps * lm * dt); if (Math.random() < dt * 14) spark(c.x, c.y, 'laser', 1, 60, .25); }
        }
        if (gate('lz' + s.x, 220)) beep(220, 180, .2, 'sawtooth', .02);
      } else if (tu.cd <= 0) {
        tu.cd = def.rate / rm; tu.flash = .08;
        if (def.kind === 'bullet') {
          const a = tu.ang + (def.spread ? (Math.random() - .5) * def.spread * 2 : 0);
          bullets.push({ x: mx, y: my, vx: Math.cos(a) * def.bspeed, vy: Math.sin(a) * def.bspeed, dmg: def.dmg * lm, life: def.range / def.bspeed * 1.15, col: def.col, kind: 'b' });
          beep(tu.tier ? 1000 : 700, 300, .05, 'square', .02, 'tb' + tu.tier);
        } else if (def.kind === 'missile') {
          bullets.push({ x: mx, y: my, vx: Math.cos(tu.ang) * 140, vy: Math.sin(tu.ang) * 140, ang: tu.ang, sp: 140, dmg: def.dmg * lm, splash: def.splash, life: 4, col: def.col, kind: 'm', target: best });
          beep(200, 500, .18, 'sawtooth', .04, 'tm');
        } else if (def.kind === 'chain') {                                          // tesla: arcs from comet to comet
          const hit = new Set([best]); let cur = best, dmg = def.dmg * lm; const pts = [[mx, my], [best.x, best.y]];
          hitComet(best, dmg); spark(best.x, best.y, 'blue', 5, 100, .3);
          for (let j = 0, jumps = 3 + tu.lvl; j < jumps; j++) {
            let nb = null, nd = def.jump + tu.lvl * 12;
            for (const c of comets) { if (c.dead || c.ghost || hit.has(c)) continue; const d = Math.hypot(c.x - cur.x, c.y - cur.y) - c.r; if (d < nd) { nd = d; nb = c; } }
            if (!nb) break;
            hit.add(nb); dmg *= .88; hitComet(nb, dmg); pts.push([nb.x, nb.y]); spark(nb.x, nb.y, 'blue', 4, 90, .25); cur = nb;
          }
          bolts.push({ pts, t: 0, life: .2 }); beep(1800, 400, .14, 'sawtooth', .04, 'ts');
        } else if (def.kind === 'shell') {                                          // nova: slow heavy shell, aimed at where the comet will be
          const sp = def.bspeed, tt = Math.hypot(best.x - mx, best.y - my) / sp, sm = best.slowT > 0 ? 1 - best.slowF : 1;
          const ax = best.x + best.vx * tt * sm, ay = best.y + best.vy * tt * sm, a2 = Math.atan2(ay - my, ax - mx);
          bullets.push({ x: mx, y: my, vx: Math.cos(a2) * sp, vy: Math.sin(a2) * sp, ang: a2, dmg: def.dmg * lm, splash: def.splash * (1 + .08 * tu.lvl), life: 5, col: def.col, kind: 'n' });
          shake = Math.max(shake, 1.5); boom(.22, .1, 'nova'); beep(120, 60, .3, 'sawtooth', .06, 'nv2');
        } else if (def.kind === 'rail') {
          const ex = Math.cos(tu.ang), ey = Math.sin(tu.ang), len = 1000;
          for (const c of comets) {
            if (c.dead || c.ghost) continue;
            const px = c.x - mx, py = c.y - my, t = clamp(px * ex + py * ey, 0, len), dx = px - ex * t, dy = py - ey * t;
            if (dx * dx + dy * dy < (c.r + 6) * (c.r + 6) && px * ex + py * ey > 0) { hitComet(c, def.dmg * lm); spark(c.x, c.y, 'blue', 6, 120, .3); }
          }
          beams.push({ x1: mx, y1: my, x2: mx + ex * len, y2: my + ey * len, t: 0, life: .22 });
          shake = Math.max(shake, 1.2); boom(.18, .08, 'rail'); beep(1400, 200, .25, 'sawtooth', .05, 'rl');
        }
      }
    }
  }

  function fireRocket() {
    const L = rocketLvl, dmg = 2 + Math.floor(L / 2), rate = Math.max(.13, .36 - L * .027), n = L >= 7 ? 3 : L >= 4 ? 2 : 1;
    ship.cd = rate;
    for (let i = 0; i < n; i++) {
      const off = (i - (n - 1) / 2) * 9;
      rockets.push({ x: ship.x + off, y: SHIP_Y - 18, vx: off * 2.5, vy: -600, dmg, life: 1.6 });
    }
    beep(900, 240, .08, 'square', .05, 'rk');
  }

  // ------------------------------------------------------------------ update
  function update(dtReal) {
    const slow = (placing >= 0 || sellMode || menuSlot >= 0) ? .12 : 1, dt = dtReal * slow;
    time += dt;
    if (bannerT > 0) bannerT -= dtReal; if (toastT > 0) toastT -= dtReal;
    shake = Math.max(0, shake - dtReal * 22); flashT = Math.max(0, flashT - dtReal);
    ship.cd -= dt; ship.stun = Math.max(0, ship.stun - dt);
    shieldFlash = Math.max(0, shieldFlash - dtReal); shieldIdle += dt;
    if (shieldLvl && shieldHp < shieldMax() && shieldIdle > 2.5) shieldHp = Math.min(shieldMax(), shieldHp + (2 + shieldLvl * 1.4) * dt);

    // player rocket ship
    const dx = (keys.ArrowRight || keys.KeyD ? 1 : 0) - (keys.ArrowLeft || keys.KeyA ? 1 : 0);
    if (dx) { ship.x += dx * 360 * dt; targetX = null; }
    else if (targetX !== null) ship.x += clamp(targetX - ship.x, -600 * dt, 600 * dt);
    ship.x = clamp(ship.x, 22, W - 22);
    if ((keys.Space || mouseDown || touchDown) && ship.cd <= 0 && ship.stun <= 0 && placing < 0 && !sellMode) fireRocket();

    // wave director
    if (phase === 'prep') { if (autoMode !== 'manual') { prepT -= dt; if (prepT <= 0) startWave(); } }
    else if (phase === 'inf') updateInfinite(dt);
    else {
      waveT += dt;
      { const f = Math.min(1, waveDone / waveTotal); if (f > progShown) progShown += (f - progShown) * Math.min(1, dt * 9); }   // glides upward, never back
      while (queue.length && queue[0].t <= waveT) { const q = queue.shift(); spawnTop(q.type, q.tier, q.boss); }
      if (!queue.length && !comets.length && !spawned.length) endWave();
    }

    // comets
    for (const c of comets) {
      if (c.dead) continue;
      const sm = (c.slowT > 0 ? 1 - c.slowF : 1) * (c.ghost ? 1.5 : 1); c.slowT -= dt;
      c.x += c.vx * dt * sm; c.y += c.vy * dt * sm; c.rot += c.vr * dt; c.flash = Math.max(0, c.flash - dt);
      if (c.type === 'wraith') { c.pt += dt; c.ghost = (c.pt % 2.7) > 1.95; }               // phases out for 0.75s every 2.7s
      const heat = clamp((c.y - 100) / 280, 0, 1);
      if (Math.random() < dt * (14 + heat * 26) * (.5 + c.tier * .35)) {
        const sp = Math.hypot(c.vx, c.vy);
        parts.push({ x: c.x - c.vx / sp * c.r * .6 + (Math.random() - .5) * c.r, y: c.y - c.vy / sp * c.r * .6 + (Math.random() - .5) * c.r, vx: -c.vx * .12 + (Math.random() - .5) * 30, vy: -c.vy * .12 + (Math.random() - .5) * 30,
          life: .35 + Math.random() * .4, t: 0, col: c.type === 'ice' ? 'ice' : c.type === 'metal' ? 'steel' : c.type === 'volatile' ? 'red' : c.type === 'wraith' ? 'ghost' : 'fire', sz: 1 + Math.random() * (1 + c.tier), add: true });
      }
      if (ship.stun <= 0 && Math.abs(c.x - ship.x) < c.r + 12 && Math.abs(c.y - SHIP_Y) < c.r + 14) {
        ship.stun = 1.3; shake = Math.max(shake, 7); spark(ship.x, SHIP_Y, 'white', 14, 160, .5); hitComet(c, 4); boom(.3, .12);
        addPop(ship.x, SHIP_Y - 26, 'HIT!', '#ff9a6b');
      }
      if (!c.dead && c.y + c.r * .55 >= surfY(clamp(c.x, 0, W))) impact(c);
      else if (!c.dead && (c.x < -120 || c.x > W + 120)) c.dead = true;
    }
    updateTurrets(dt);

    // projectiles
    for (const r of rockets) {
      r.x += r.vx * dt; r.y += r.vy * dt; r.life -= dt;
      if (Math.random() < dt * 60) parts.push({ x: r.x, y: r.y + 8, vx: (Math.random() - .5) * 20, vy: 60 + Math.random() * 40, life: .25, t: 0, col: 'fire', sz: 1.5, add: true });
      for (const c of comets) {
        if (c.dead || c.ghost) continue;
        if (Math.hypot(c.x - r.x, c.y - r.y) < c.r + 5) { hitComet(c, r.dmg); spark(r.x, r.y, 'gold', 5, 90, .3); r.life = 0; break; }
      }
    }
    for (const b of bullets) {
      if (b.kind === 'm') {
        let t = b.target; if (!t || t.dead || t.ghost) { t = null; let bd = 1e9; for (const c of comets) { if (c.dead || c.ghost) continue; const d = Math.hypot(c.x - b.x, c.y - b.y); if (d < bd) { bd = d; t = c; } } b.target = t; }
        if (t) { let da = Math.atan2(t.y - b.y, t.x - b.x) - b.ang; da = Math.atan2(Math.sin(da), Math.cos(da)); b.ang += clamp(da, -5 * dt, 5 * dt); }
        b.sp = Math.min(430, b.sp + 320 * dt); b.vx = Math.cos(b.ang) * b.sp; b.vy = Math.sin(b.ang) * b.sp;
        if (Math.random() < dt * 80) parts.push({ x: b.x - Math.cos(b.ang) * 6, y: b.y - Math.sin(b.ang) * 6, vx: (Math.random() - .5) * 20, vy: (Math.random() - .5) * 20, life: .4, t: 0, col: 'fire', sz: 2, add: true });
      }
      b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;
      for (const c of comets) {
        if (c.dead || c.ghost) continue;
        if (Math.hypot(c.x - b.x, c.y - b.y) < c.r + (b.kind === 'm' ? 5 : b.kind === 'n' ? 7 : 3)) {
          if (b.kind === 'm') blast(b.x, b.y, b.splash, b.dmg, 'fire'); else if (b.kind === 'n') { blast(b.x, b.y, b.splash, b.dmg, 'fire'); ring(b.x, b.y, 10, 'red', .5, b.splash * 2.4); shake = Math.max(shake, 5); boom(.4, .16, 'nv'); } else { hitComet(c, b.dmg); spark(b.x, b.y, 'white', 3, 70, .2); }
          b.life = 0; break;
        }
      }
      if (b.y < -30 || b.x < -30 || b.x > W + 30) b.life = 0;
    }
    rockets = rockets.filter(r => r.life > 0 && r.y > -20); bullets = bullets.filter(b => b.life > 0);

    // crystals (resources)
    for (const k of crystals) {
      k.t += dt; k.ph += dt * 4;
      if (autoCollect && (k.age = (k.age || 0) + dt) > .3) {                 // auto-collector: crystals fly to the rocket for full value
        const dx = ship.x - k.x, dy = SHIP_Y - k.y, d = Math.hypot(dx, dy) || 1, st = Math.min(d, (380 + k.age * 500) * dt);
        k.x += dx / d * st; k.y += dy / d * st; k.landed = false; k.t = 0;
      } else if (!k.landed) {
        k.x += (k.vx + Math.sin(k.ph) * 14) * dt; k.y += k.vy * dt; k.vx *= .99;
        if (k.y >= surfY(clamp(k.x, 0, W)) - 3) { k.landed = true; k.t = 0; k.y = surfY(clamp(k.x, 0, W)) - 3; }
      } else if (k.t > 3.5) { const v = Math.max(1, Math.round(k.val * .5)); money += v; moneyEarned += v; addPop(k.x, k.y - 10, '+' + v, '#9bd1ff'); k.val = 0; }
      if (k.val > 0 && Math.abs(k.x - ship.x) < 28 && Math.abs(k.y - SHIP_Y) < 30) {
        money += k.val; moneyEarned += k.val; addPop(k.x, k.y - 10, '+' + k.val + '◆', '#ffe27a'); beep(900 + Math.random() * 300, 1500, .07, 'triangle', .04, 'cr'); k.val = 0;
      }
    }
    crystals = crystals.filter(k => k.val > 0);

    // fx
    for (const p of parts) { p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= .985; p.vy *= .985; }
    parts = parts.filter(p => p.t < p.life);
    for (const r of rings) r.t += dt; rings = rings.filter(r => r.t < r.life);
    for (const b of beams) b.t += dt; beams = beams.filter(b => b.t < b.life);
    for (const b of bolts) b.t += dt; bolts = bolts.filter(b => b.t < b.life);
    for (const p of pops) p.t += dtReal; pops = pops.filter(p => p.t < 1);
    for (const c of craters) c.t += dt;
    for (const s of stars) { s.y += s.s * 10 * dt; if (s.y > H) { s.y = 0; s.x = Math.random() * W; } }

    // merge fragments, drop dead comets
    comets = comets.filter(c => !c.dead);
    if (spawned.length) { comets.push(...spawned); spawned = []; }
  }

  // ------------------------------------------------------------------ economy actions
  function placeTurret(i, tier) {
    const s = slots[i]; if (!s) return false;
    const cost = priceOf(tier), old = s.t;
    if (old && old.tier === tier) { toast('Already built here. Right-click (or press and hold) the tower to overclock it'); return false; }
    const refund = old ? Math.round(old.paid * .6) : 0;
    if (money + refund < cost) { toast('Need ' + (cost - money - refund) + ' more ◆'); return false; }
    money += refund - cost;
    s.t = { tier, lvl: 0, cd: .3, ang: -Math.PI / 2, flash: 0, beam: false, paid: cost, mode: TURRETS[tier].defMode || 'first', spin: 0 };
    spark(s.x, s.y - 8, TURRETS[tier].col === '#7cf0c8' ? 'cyan' : 'gold', 14, 120, .5); ring(s.x, s.y - 4, 4, 'cyan', .4, 50);
    beep(400, 900, .15, 'triangle', .08); return true;
  }
  function overclockTurret(i) {                                                      // only reachable from the right-click / press-and-hold tower menu
    const s = slots[i], old = s && s.t; if (!old) return false;
    if (old.lvl >= MAX_OC) { toast('Fully overclocked'); return false; }
    const oc = overclockCost(old); if (money < oc) { toast('Need ' + Math.ceil(oc - money) + ' more ◆'); return false; }
    money -= oc; old.lvl++; old.paid += oc; spark(s.x, s.y - 8, 'cyan', 12, 110, .5); ring(s.x, s.y - 4, 4, 'gold', .4, 55);
    addPop(s.x, s.y - 30, 'OVERCLOCK ' + old.lvl, '#7cf0c8'); beep(600, 1300, .18, 'triangle', .08); return true;
  }
  function sellTurret(i) {
    const s = slots[i]; if (!s || !s.t) { toast('Nothing to sell there'); return false; }
    const v = Math.round(s.t.paid * .6); money += v; addPop(s.x, s.y - 26, '+' + v + '◆', '#ffe27a'); s.t = null; beep(500, 250, .12, 'square', .06); return true;
  }
  function repairEarth() {
    if (earthHp >= earthMax) { toast('Earth is at full health'); return; }
    const c = repairCost(); if (money < c) { toast('Need ' + (c - money) + ' more ◆'); return; }
    money -= c; repairs++; earthHp = Math.min(earthMax, earthHp + REPAIR_AMT); craters.splice(0, 4); beep(500, 1000, .2, 'triangle', .08); addPop(W / 2, surf.top - 30, '+' + REPAIR_AMT + ' EARTH', '#4ade80');
  }
  function buyAuto() {
    if (autoCollect) { toast('Auto-collector already installed'); return; }
    const c = D.auto; if (money < c) { toast('Need ' + (c - Math.floor(money)) + ' more ◆'); return; }
    money -= c; autoCollect = true; beep(600, 1600, .3, 'triangle', .09); addPop(ship.x, SHIP_Y - 30, 'AUTO-COLLECT ON', '#ffe27a');
  }
  function buyShield() {
    if (D.noShield) { toast('No planetary shield on Event Horizon'); return; }
    if (shieldLvl >= MAX_SHIELD) { toast('Shield fully upgraded'); return; }
    const c = shieldCost(); if (money < c) { toast('Need ' + (c - Math.floor(money)) + ' more ◆'); return; }
    money -= c; shieldLvl++; shieldHp = Math.min(shieldMax(), shieldHp + 22); shieldFlash = .5; beep(400, 1500, .35, 'triangle', .09); addPop(W / 2, surf.top - 40, 'SHIELD Lv ' + shieldLvl, '#8fc4ff');
  }
  function upgradeRocket() {
    if (rocketLvl >= MAX_ROCKET) { toast('Rocket fully upgraded'); return; }
    const c = rocketCost(); if (money < c) { toast('Need ' + (c - money) + ' more ◆'); return; }
    money -= c; rocketLvl++; beep(500, 1400, .25, 'triangle', .09); addPop(ship.x, SHIP_Y - 30, 'ROCKET Lv ' + (rocketLvl + 1), '#7cf0c8');
  }

  // ------------------------------------------------------------------ run control
  function startRun() {
    if (!actx) initAudio();
    D = DIFF[diffKey] || DIFF.medium;
    seed = (Math.random() * 4294967295) >>> 0; R = mulberry(seed);
    buildEarth();
    wave = 0; score = 0; money = D.start; moneyEarned = 0; earthMax = D.earth; earthHp = earthMax; kills = 0; time = 0; rocketLvl = 0; autoCollect = false; repairs = 0;
    ship = { x: W / 2, cd: 0, stun: 0 };
    rockets = []; bullets = []; comets = []; crystals = []; parts = []; rings = []; pops = []; beams = []; bolts = []; craters = []; spawned = [];
    slots = makeSlots(); placing = -1; sellMode = false; hoverSlot = -1; shake = flashT = 0; targetX = null; endT = 0; shieldLvl = 0; shieldHp = 0; shieldFlash = 0; closeMenu();
    runId = Date.now() * 1000 + Math.floor(Math.random() * 1000); waveSnap = null;
    planWave(); phase = 'prep'; prepT = autoMode === 'quick' ? 8 : 14; state = 'play'; showPanel(null);
    banner = 'DEFEND EARTH  ·  BUILD YOUR DEFENSES'; bannerT = 3;
    refreshDock(true);
  }
  // ------------------------------------------------------------------ save / continue
  // The run is stored (in this browser) whenever you leave, pause, finish a wave or close the tab. Continuing restores
  // your towers, money, upgrades and Earth's health and replays the wave you were on from its start.
  let waveSnap = null;                                      // checkpoint taken just before a wave (or infinite mode) begins
  function buildSave(w) {
    return { v: 1, run: runId, diff: D.key, seed, wave: w, score, money: Math.floor(money), moneyEarned, earthHp, kills, rocketLvl, auto: autoCollect, shieldLvl, repairs,
      towers: slots.map(s => s.t ? { tier: s.t.tier, lvl: s.t.lvl, paid: s.t.paid, mode: s.t.mode } : null), at: Date.now() };
  }
  // Anything earned, bought or lost during a wave is NOT kept if you leave mid-wave: continuing restores the checkpoint from before
  // the wave, so you cannot bank coins by leaving early and re-entering (and the early-start bonus can't be re-farmed either).
  function saveRun() {
    if ((state !== 'play' && state !== 'pause') || !slots) return;
    try { store.set('ci.save', JSON.stringify((phase === 'wave' || phase === 'inf') && waveSnap ? waveSnap : buildSave(wave))); } catch (e) { /* storage unavailable */ }
  }
  function loadSave() {
    try {
      const sv = JSON.parse(store.get('ci.save', '') || 'null');
      if (!sv || sv.v !== 1 || !DIFF[sv.diff] || !Array.isArray(sv.towers) || !(sv.wave >= 0)) return null;
      return sv;
    } catch (e) { return null; }
  }
  function clearSave() { store.set('ci.save', ''); }
  function continueRun() {
    const sv = loadSave(); if (!sv) return;
    diffKey = sv.diff; store.set('ci.diff', diffKey);
    startRun();
    runId = sv.run; seed = sv.seed; wave = sv.wave; R = mulberry((seed + wave * 7919) >>> 0);
    score = sv.score | 0; money = +sv.money || 0; moneyEarned = sv.moneyEarned | 0; kills = sv.kills | 0; rocketLvl = clamp(sv.rocketLvl | 0, 0, MAX_ROCKET); autoCollect = !!sv.auto; repairs = Math.max(0, sv.repairs | 0);
    shieldLvl = D.noShield ? 0 : clamp(sv.shieldLvl | 0, 0, MAX_SHIELD); shieldHp = shieldMax();
    earthHp = clamp(+sv.earthHp || earthMax, 1, earthMax);
    sv.towers.slice(0, SLOT_N).forEach((t, i) => { if (t && TURRETS[t.tier]) slots[i].t = { tier: t.tier, lvl: clamp(t.lvl | 0, 0, MAX_OC), cd: .3, ang: -Math.PI / 2, flash: 0, beam: false, paid: +t.paid || priceOf(t.tier), mode: t.mode === 'strong' ? 'strong' : 'first', spin: 0 }; });
    planWave(); phase = 'prep'; prepT = autoMode === 'quick' ? 3 : 12;
    banner = 'RUN RESTORED  ·  WAVE ' + (wave + 1); bannerT = 3; refreshDock(true);
  }
  function gameOver() {
    if (state === 'over') return;
    const sv0 = loadSave(); if (sv0 && sv0.run === runId) clearSave();
    closeMenu(); state = 'over'; endT = 0; boom(.9, .3); shake = 16; flashT = .4;
    for (let i = 0; i < 6; i++) { const x = 60 + i * 100 + Math.random() * 30; spark(x, surfY(x) - 4, 'fire', 24, 260, 1.1); ring(x, surfY(x), 6, 'fire', .9, 160); }
    const bk = 'ci.best.' + D.key, prev = JSON.parse(store.get(bk, '{"wave":0,"score":0}'));
    const nb = wave > prev.wave || (wave === prev.wave && score > prev.score);
    if (nb) store.set(bk, JSON.stringify({ wave, score }));
    setTimeout(() => {
      if (state !== 'over') return;
      $('siOverScore').textContent = D.name + (wave >= INF_WAVE ? '  ·  Infinite, surge ' + (wave - INF_WAVE + 1) : '  ·  Wave ' + wave) + '  ·  ' + kills + ' comets destroyed  ·  Score ' + score;
      $('siOverBest').textContent = (nb ? 'New best! ' : 'Best: ') + 'wave ' + (nb ? wave : prev.wave) + ' · score ' + (nb ? score : prev.score);
      $('siOverSeed').textContent = 'Earned ' + moneyEarned + '◆  ·  Run seed ' + seed;
      showPanel('over');
    }, 1700);
  }
  function pause() { if (state === 'play') { closeMenu(); state = 'pause'; saveRun(); mouseDown = touchDown = false; placing = -1; sellMode = false; showPanel('pause'); } }
  function resume() { if (state === 'pause') { state = 'play'; last = performance.now(); showPanel(null); } }
  function refreshStartPanel() {
    for (const b of document.querySelectorAll('.siDiff')) b.classList.toggle('on', b.dataset.diff === D.key);
    $('siDiffDesc').textContent = D.desc + ' Auto-collector: ' + D.auto + '◆.';
    const best = JSON.parse(store.get('ci.best.' + D.key, '{"wave":0,"score":0}'));
    const sv = loadSave(); $('siContinue').style.display = sv ? '' : 'none';
    if (sv) $('siContinue').textContent = 'Continue \u00b7 ' + (sv.wave + 1 >= INF_WAVE ? 'Infinite mode' : 'Wave ' + (sv.wave + 1)) + ' \u00b7 ' + DIFF[sv.diff].name;
    $('siStartBest').textContent = best.wave ? 'Best on ' + D.name + ': wave ' + best.wave + ' · score ' + best.score : 'No record on ' + D.name + ' yet';
  }
  function open() {
    active = true; state = 'title';
    D = DIFF[diffKey] || DIFF.medium; R = mulberry((Math.random() * 4294967295) >>> 0);
    stars = []; for (let i = 0; i < 90; i++) stars.push({ x: Math.random() * W, y: Math.random() * H, s: .3 + Math.random() * 1.2 });
    buildEarth(); slots = makeSlots(); comets = []; crystals = []; parts = []; rings = []; pops = []; beams = []; bolts = []; craters = []; rockets = []; bullets = [];
    ship = { x: W / 2, cd: 0, stun: 0 }; wave = 0; score = 0; money = 0; earthHp = earthMax = D.earth; shake = flashT = bannerT = 0; phase = 'prep'; prepT = 0; placing = -1; sellMode = false; autoCollect = false; shieldLvl = 0; shieldHp = 0; shieldFlash = 0; menuSlot = -1;
    refreshStartPanel(); showPanel('start'); root.classList.remove('playing');
    last = performance.now(); cancelAnimationFrame(raf); raf = requestAnimationFrame(frame);
  }
  function exit() {
    if (state === 'play' || state === 'pause') saveRun();
    active = false; state = 'title'; cancelAnimationFrame(raf); showPanel(null); root.classList.remove('playing'); closeMenu();
    mouseDown = touchDown = false; placing = -1; sellMode = false;
    document.body.classList.remove('si'); document.body.classList.add('home');
    try { $('cardMore').focus(); } catch (e) { /* ignore */ }
  }

  // ------------------------------------------------------------------ drawing
  function drawComet(c) {
    const sp = Math.hypot(c.vx, c.vy) || 1, nx = -c.vx / sp, ny = -c.vy / sp, heat = clamp((c.y - 100) / 280, 0, 1);
    const key = c.boss ? 'boss' : TYPES[c.type].glow;
    const ph = c.type === 'wraith' ? c.pt % 2.7 : 0, ga = c.ghost ? .26 + .06 * Math.sin(time * 30) : (c.type === 'wraith' && ph > 1.65 ? .55 + .4 * Math.sin(time * 38) : 1);   // flickers just before it phases out
    g.globalCompositeOperation = 'lighter';
    const L = c.r * (5 + heat * 3.5);
    for (let i = 0; i < 14; i++) {
      const t = i / 14; g.globalAlpha = (1 - t) * (.3 + .22 * heat) * ga;
      drawGlow(c.x + nx * L * t, c.y + ny * L * t, c.r * (1.35 - t * 1.05) * 1.6, key);
    }
    g.globalAlpha = (.55 + .3 * heat) * ga; drawGlow(c.x, c.y, c.r * (2.4 + heat * .6), key);
    g.globalCompositeOperation = 'source-over'; g.globalAlpha = ga;
    g.save(); g.translate(c.x, c.y); g.rotate(c.rot);
    g.beginPath();
    for (let i = 0; i < c.pts.length; i++) { const a = i / c.pts.length * 6.2832, r = c.r * c.pts[i]; i ? g.lineTo(Math.cos(a) * r, Math.sin(a) * r) : g.moveTo(Math.cos(a) * r, Math.sin(a) * r); }
    g.closePath();
    const gr = g.createRadialGradient(-c.r * .35, -c.r * .35, c.r * .1, 0, 0, c.r * 1.1);
    if (c.type === 'ice') { gr.addColorStop(0, '#f3fbff'); gr.addColorStop(1, '#6fb2dc'); }
    else if (c.type === 'metal') { gr.addColorStop(0, '#e2e7f2'); gr.addColorStop(1, '#5a6378'); }
    else if (c.type === 'volatile') { gr.addColorStop(0, '#c0392b'); gr.addColorStop(1, '#4a0f0f'); }
    else if (c.type === 'wraith') { gr.addColorStop(0, '#efe4ff'); gr.addColorStop(1, '#5b3d9e'); }
    else if (c.boss) { gr.addColorStop(0, '#6b4a3a'); gr.addColorStop(1, '#1f1410'); }
    else { gr.addColorStop(0, '#9b7658'); gr.addColorStop(1, '#42301f'); }
    g.fillStyle = c.flash > 0 ? '#fff' : gr; g.fill();
    g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 1.5; g.stroke();
    if (!c.flash) {
      g.fillStyle = 'rgba(0,0,0,.25)'; for (const cr of c.craters) { g.beginPath(); g.arc(cr[0] * c.r, cr[1] * c.r, cr[2] * c.r, 0, 6.283); g.fill(); }
      if (c.type === 'wraith') { g.strokeStyle = 'rgba(220,195,255,.85)'; g.lineWidth = 1.5; g.beginPath(); g.arc(0, 0, c.r * (.55 + .1 * Math.sin(time * 5 + c.ph)), 0, 6.283); g.stroke(); g.beginPath(); g.arc(0, 0, c.r * .18, 0, 6.283); g.fillStyle = 'rgba(255,255,255,.9)'; g.fill(); }
      if (c.type === 'metal') { g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(-c.r * .5, -c.r * .1); g.lineTo(c.r * .2, -c.r * .55); g.stroke(); }
      if (c.type === 'volatile' || c.boss) { g.strokeStyle = 'rgba(255,' + (140 + 80 * Math.sin(time * 6 + c.ph)) + ',40,.9)'; g.lineWidth = c.boss ? 3 : 1.6; g.beginPath(); g.moveTo(-c.r * .6, c.r * .1); g.lineTo(-c.r * .1, -c.r * .2); g.lineTo(c.r * .3, c.r * .25); g.lineTo(c.r * .6, -c.r * .1); g.stroke(); }
    }
    g.restore(); g.globalAlpha = 1;
    if (c.maxhp > 3 && c.hp < c.maxhp) { const w = c.r * 1.6; g.fillStyle = 'rgba(0,0,0,.5)'; g.fillRect(c.x - w / 2, c.y - c.r - 9, w, 3); g.fillStyle = c.boss ? '#ff6bd6' : '#ff8a6b'; g.fillRect(c.x - w / 2, c.y - c.r - 9, w * clamp(c.hp / c.maxhp, 0, 1), 3); }
  }
  function drawTurret(s, i) {
    const x = s.x, y = s.y, tu = s.t;
    g.fillStyle = '#1b2440'; g.beginPath(); g.ellipse(x, y - 1, 17, 6, 0, 0, 6.283); g.fill();
    g.strokeStyle = (placing >= 0 || sellMode) ? 'rgba(124,240,200,' + (.5 + .4 * Math.sin(time * 8)) + ')' : (menuSlot === i ? 'rgba(255,226,122,.9)' : 'rgba(143,208,255,.35)');
    g.lineWidth = 1.5; g.beginPath(); g.ellipse(x, y - 1, 17, 6, 0, 0, 6.283); g.stroke();
    if (!tu) { if (placing >= 0 || sellMode) { g.fillStyle = 'rgba(255,255,255,.75)'; g.font = 'bold 10px ' + SANS; g.textAlign = 'center'; g.fillText(String(i + 1), x, y - 12); } return; }
    const def = TURRETS[tu.tier], z = def.sz;
    if (def.kind === 'aura' && tu.active) { g.strokeStyle = 'rgba(155,231,255,' + (.14 + .1 * Math.sin(time * 5)) + ')'; g.lineWidth = 1.5; g.setLineDash([4, 6]); g.beginPath(); g.arc(x, y - 8, tu.rg || def.range, Math.PI, 0); g.stroke(); g.setLineDash([]); }
    if (def.kind === 'buff') {                                                              // energy links to the boosted neighbours
      const reach = tu.lvl >= 3 ? 2 : 1; g.globalCompositeOperation = 'lighter';
      for (let k = -reach; k <= reach; k++) { const o = slots[i + k]; if (!k || !o || !o.t) continue; g.strokeStyle = 'rgba(214,166,255,' + (.3 + .2 * Math.sin(time * 6 + k)) + ')'; g.lineWidth = 1.6; g.beginPath(); g.moveTo(x, y - 8); g.lineTo(o.x, o.y - 8); g.stroke(); }
      g.globalCompositeOperation = 'source-over';
    }
    g.save(); g.translate(x, y - 8);
    g.fillStyle = '#2b3558'; g.beginPath(); g.arc(0, 0, 9 + z * .8, 0, 6.283); g.fill();
    g.strokeStyle = def.col; g.lineWidth = 2; g.stroke();
    if (def.kind === 'aura') {                                                             // rotating ice crystal
      g.rotate(tu.spin || 0); g.strokeStyle = def.col; g.lineWidth = 2;
      for (let k = 0; k < 3; k++) { g.rotate(Math.PI / 3); g.beginPath(); g.moveTo(-9, 0); g.lineTo(9, 0); g.stroke(); }
      g.fillStyle = '#e8fbff'; g.beginPath(); g.arc(0, 0, 3, 0, 6.283); g.fill();
    } else if (def.kind === 'buff') {                                                      // antenna dish
      g.strokeStyle = '#c9d3ee'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -13); g.stroke();
      g.rotate(tu.spin || 0); g.fillStyle = def.col; for (let k = 0; k < 3; k++) { g.rotate(2.0944); g.beginPath(); g.arc(7, 0, 2.2, 0, 6.283); g.fill(); }
    } else if (def.kind === 'chain') {                                                     // tesla coil
      g.fillStyle = '#c9d3ee'; g.fillRect(-2, -19, 4, 17); g.strokeStyle = def.col; g.lineWidth = 1.4;
      for (let k = 0; k < 3; k++) { g.beginPath(); g.ellipse(0, -5 - k * 5, 5 - k * .7, 1.8, 0, 0, 6.283); g.stroke(); }
      g.fillStyle = tu.flash > 0 ? '#fff' : def.col; g.beginPath(); g.arc(0, -21, 4, 0, 6.283); g.fill();
    } else {
      g.rotate(tu.ang);
      g.fillStyle = '#c9d3ee'; g.fillRect(0, -2 - z * .5, 11 + z * 2.4, 4 + z);
      g.fillStyle = def.col; g.fillRect(8 + z * 2.4, -2.5 - z * .5, 3, 5 + z);
      if (def.kind === 'shell') { g.fillStyle = '#7a8399'; g.fillRect(-2, -5, 8, 10); }
    }
    g.restore();
    if (tu.flash > 0) { g.globalCompositeOperation = 'lighter'; const fx = def.kind === 'chain' ? x : x + Math.cos(tu.ang) * (14 + z * 2), fy = def.kind === 'chain' ? y - 29 : y - 8 + Math.sin(tu.ang) * (14 + z * 2); drawGlow(fx, fy, def.kind === 'shell' ? 22 : 14, def.gl); g.globalCompositeOperation = 'source-over'; }
    g.fillStyle = def.col; for (let k = 0; k <= z; k++) g.fillRect(x - (z * 4) / 2 - 1 + k * 4, y + 3, 3, 2);
    if (tu.lvl) { g.fillStyle = '#ffe27a'; g.font = 'bold 9px ' + SANS; g.textAlign = 'center'; g.fillText('+'.repeat(tu.lvl), x, y + 14); }
    if (tu.mode === 'strong' && def.kind !== 'aura' && def.kind !== 'buff') { g.fillStyle = '#ff9a9a'; g.font = 'bold 8px ' + SANS; g.textAlign = 'center'; g.fillText('S', x + 15, y + 2); }
    if (placing >= 0) {
      g.font = 'bold 9px ' + SANS; g.textAlign = 'center'; g.fillStyle = '#7cf0c8';
      g.fillText(tu.tier === placing ? 'BUILT' : 'REPLACE ' + Math.max(0, priceOf(placing) - Math.round(tu.paid * .6)), x, y - 34);
    }
  }
  function drawShip() {
    if (ship.stun > 0 && Math.floor(ship.stun * 16) % 2 === 0) return;
    const x = ship.x, y = SHIP_Y;
    g.globalCompositeOperation = 'lighter'; g.globalAlpha = .8; drawGlow(x, y + 16 + Math.random() * 4, 11, 'fire'); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#c9d3ee'; g.beginPath(); g.moveTo(x, y - 20); g.quadraticCurveTo(x + 9, y - 8, x + 8, y + 10); g.lineTo(x - 8, y + 10); g.quadraticCurveTo(x - 9, y - 8, x, y - 20); g.fill();
    g.fillStyle = '#e5484d'; g.beginPath(); g.moveTo(x, y - 20); g.quadraticCurveTo(x + 6, y - 14, x + 7, y - 9); g.lineTo(x - 7, y - 9); g.quadraticCurveTo(x - 6, y - 14, x, y - 20); g.fill();
    g.fillStyle = '#7cf0c8'; g.beginPath(); g.arc(x, y - 1, 3.4, 0, 6.283); g.fill();
    g.fillStyle = '#6b7aa6'; g.beginPath(); g.moveTo(x - 8, y + 3); g.lineTo(x - 15, y + 13); g.lineTo(x - 8, y + 10); g.fill(); g.beginPath(); g.moveTo(x + 8, y + 3); g.lineTo(x + 15, y + 13); g.lineTo(x + 8, y + 10); g.fill();
  }
  function drawGame() {
    const s = cv.width / W;
    g.setTransform(s, 0, 0, s, 0, 0); g.imageSmoothingEnabled = true;
    const bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, D.key === 'event' ? '#1a0610' : '#020617'); bg.addColorStop(1, D.key === 'event' ? '#0b0b24' : '#0a1330');
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    g.save();
    if (shake > 0) g.translate((Math.random() - .5) * shake, (Math.random() - .5) * shake);
    for (const st of stars) { g.fillStyle = 'rgba(255,255,255,' + (.25 + st.s * .35) + ')'; g.fillRect(st.x, st.y, st.s + .4, st.s + .4); }
    if (D.key === 'event') {                                                            // a distant black hole hangs over the sky
      g.globalCompositeOperation = 'lighter';
      const bx = 520, by = 120, pulse = 1 + .04 * Math.sin(time * 1.2);
      g.globalAlpha = .55; drawGlow(bx, by, 70 * pulse, 'red'); g.globalAlpha = .35; drawGlow(bx, by, 110 * pulse, 'fire'); g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over'; g.fillStyle = '#000'; g.beginPath(); g.arc(bx, by, 26, 0, 6.283); g.fill();
      g.strokeStyle = 'rgba(255,160,90,.7)'; g.lineWidth = 3; g.beginPath(); g.ellipse(bx, by, 46, 11, -.35, 0, 6.283); g.stroke();
    }
    g.drawImage(earthCv, 0, 0);
    for (const c of craters) {                                                          // scorch marks + embers
      const y = surfY(c.x);
      g.fillStyle = 'rgba(15,10,10,.6)'; g.beginPath(); g.ellipse(c.x, y + 2, c.r * 1.3, c.r * .45, 0, 0, 6.283); g.fill();
      if (c.t < 6) { g.globalCompositeOperation = 'lighter'; g.globalAlpha = (1 - c.t / 6) * .8; drawGlow(c.x, y, c.r * 2.2, 'fire'); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; }
    }
    if (shieldLvl > 0) {                                                                // planetary shield
      const sf = shieldMax() ? clamp(shieldHp / shieldMax(), 0, 1) : 0, fl = shieldFlash > 0 ? shieldFlash : 0, off = 10 + shieldLvl * 1.2;
      g.save(); g.globalCompositeOperation = 'lighter';
      g.beginPath(); for (let x = 0; x <= W; x += 8) { const yy = surfY(x) - off; x ? g.lineTo(x, yy) : g.moveTo(x, yy); }
      for (let x = W; x >= 0; x -= 8) g.lineTo(x, surfY(x) - 2);
      g.closePath(); g.fillStyle = 'rgba(110,170,255,' + (.04 + .1 * sf + fl * .3) + ')'; g.fill();
      g.beginPath(); for (let x = 0; x <= W; x += 8) { const yy = surfY(x) - off + Math.sin(time * 3 + x * .05) * .8; x ? g.lineTo(x, yy) : g.moveTo(x, yy); }
      g.strokeStyle = 'rgba(130,195,255,' + (.14 + .5 * sf + fl) + ')'; g.lineWidth = 1.6 + shieldLvl * .5 + fl * 6; g.stroke();
      g.restore();
    }
    slots.forEach((sl, i) => drawTurret(sl, i));
    if (placing >= 0 && hoverSlot >= 0 && TURRETS[placing].range > 0) { const sl = slots[hoverSlot], d = TURRETS[placing]; g.strokeStyle = 'rgba(124,240,200,.5)'; g.lineWidth = 1.5; g.setLineDash([6, 6]); g.beginPath(); g.arc(sl.x, sl.y - 8, d.range, Math.PI, 0); g.stroke(); g.setLineDash([]); }
    for (const k of crystals) {
      const a = k.landed && k.t > 2.5 ? (Math.floor(k.t * 10) % 2 ? .4 : 1) : 1;
      g.globalAlpha = a; g.globalCompositeOperation = 'lighter'; g.globalAlpha = a * .8; drawGlow(k.x, k.y, 11, k.type === 'ice' ? 'ice' : 'gold'); g.globalCompositeOperation = 'source-over'; g.globalAlpha = a;
      g.save(); g.translate(k.x, k.y); g.rotate(Math.sin(k.ph) * .4); g.fillStyle = k.type === 'ice' ? '#bfe9ff' : '#ffe27a'; g.beginPath(); g.moveTo(0, -6); g.lineTo(4.5, 0); g.lineTo(0, 6); g.lineTo(-4.5, 0); g.closePath(); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 1; g.stroke(); g.restore(); g.globalAlpha = 1;
    }
    for (const c of comets) drawComet(c);
    for (const b of beams) { g.globalCompositeOperation = 'lighter'; g.globalAlpha = 1 - b.t / b.life; g.strokeStyle = '#9bd1ff'; g.lineWidth = 7; g.beginPath(); g.moveTo(b.x1, b.y1); g.lineTo(b.x2, b.y2); g.stroke(); g.strokeStyle = '#fff'; g.lineWidth = 2.5; g.stroke(); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; }
    for (const b of bolts) {                                                            // tesla lightning
      g.globalCompositeOperation = 'lighter'; g.globalAlpha = 1 - b.t / b.life;
      for (const pass of [[6, 'rgba(143,139,255,.55)'], [2, '#fff']]) {
        g.strokeStyle = pass[1]; g.lineWidth = pass[0]; g.beginPath(); g.moveTo(b.pts[0][0], b.pts[0][1]);
        for (let k = 1; k < b.pts.length; k++) {
          const a = b.pts[k - 1], c = b.pts[k], n = 5;
          for (let m = 1; m <= n; m++) { const f = m / n, jx = m < n ? (Math.random() - .5) * 14 : 0, jy = m < n ? (Math.random() - .5) * 14 : 0; g.lineTo(a[0] + (c[0] - a[0]) * f + jx, a[1] + (c[1] - a[1]) * f + jy); }
        }
        g.stroke();
      }
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    }
    for (const sl of slots) if (sl.t && sl.t.beam) { const tu = sl.t; g.globalCompositeOperation = 'lighter'; g.strokeStyle = 'rgba(255,107,214,.55)'; g.lineWidth = 6; g.beginPath(); g.moveTo(tu.bx, tu.by); g.lineTo(tu.ex, tu.ey); g.stroke(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); g.globalCompositeOperation = 'source-over'; }
    for (const b of bullets) {
      if (b.kind === 'm') { g.save(); g.translate(b.x, b.y); g.rotate(b.ang); g.fillStyle = '#e8ecf8'; g.fillRect(-6, -2, 11, 4); g.fillStyle = '#ff9a6b'; g.fillRect(4, -2, 3, 4); g.restore(); }
      else if (b.kind === 'n') { g.globalCompositeOperation = 'lighter'; drawGlow(b.x, b.y, 16, 'red'); g.fillStyle = '#fff'; g.beginPath(); g.arc(b.x, b.y, 4, 0, 6.283); g.fill(); g.globalCompositeOperation = 'source-over'; if (Math.random() < .6) parts.push({ x: b.x, y: b.y, vx: (Math.random() - .5) * 20, vy: (Math.random() - .5) * 20, life: .35, t: 0, col: 'red', sz: 2, add: true }); }
      else { g.globalCompositeOperation = 'lighter'; g.fillStyle = b.col; g.beginPath(); g.arc(b.x, b.y, 2.4, 0, 6.283); g.fill(); drawGlow(b.x, b.y, 7, 'white'); g.globalCompositeOperation = 'source-over'; }
    }
    for (const r of rockets) { g.fillStyle = '#e8ecf8'; g.fillRect(r.x - 2, r.y - 6, 4, 11); g.fillStyle = '#e5484d'; g.beginPath(); g.moveTo(r.x - 2, r.y - 6); g.lineTo(r.x, r.y - 11); g.lineTo(r.x + 2, r.y - 6); g.fill(); }
    drawShip();
    g.globalCompositeOperation = 'lighter';
    for (const p of parts) { g.globalAlpha = (1 - p.t / p.life) * .9; if (p.add) drawGlow(p.x, p.y, p.sz * 3.2, p.col); else { g.fillStyle = '#fff'; g.fillRect(p.x, p.y, p.sz, p.sz); } }
    for (const r of rings) { const k = r.t / r.life; g.globalAlpha = (1 - k) * .8; g.strokeStyle = 'rgba(' + GLOWS[r.col] + ',1)'; g.lineWidth = 3 * (1 - k) + .5; g.beginPath(); g.ellipse(r.x, r.y, r.r + r.grow * k, (r.r + r.grow * k) * (r.y > 380 ? .35 : 1), 0, 0, 6.283); g.stroke(); }
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    for (const p of pops) { g.globalAlpha = 1 - p.t; g.fillStyle = p.c; g.font = 'bold 12px ' + SANS; g.textAlign = 'center'; g.fillText(p.txt, p.x, p.y - p.t * 26); }
    g.globalAlpha = 1;
    g.restore();
    if (flashT > 0) { g.fillStyle = 'rgba(255,230,200,' + clamp(flashT * 1.8, 0, .7) + ')'; g.fillRect(0, 0, W, H); }
    if (placing >= 0 || sellMode) { g.fillStyle = 'rgba(20,60,120,.18)'; g.fillRect(0, 0, W, H); g.fillStyle = '#7cf0c8'; g.font = 'bold 13px ' + SANS; g.textAlign = 'center'; g.fillText(sellMode ? 'SELL MODE · tap a turret (60% refund) · tap elsewhere to cancel' : 'BUILD ' + TURRETS[placing].n.toUpperCase() + ' · tap a platform · tap elsewhere to cancel', W / 2, 78); }
    if (state !== 'title') drawHud();
  }
  function drawHud() {
    g.textBaseline = 'alphabetic';
    // Earth health
    const bx = 98, bw = 150, by = 14, frac = clamp(earthHp / earthMax, 0, 1);
    g.font = 'bold 10px ' + SANS; g.textAlign = 'left'; g.fillStyle = '#9db4e8'; g.fillText('EARTH', bx, by - 3);
    g.fillStyle = 'rgba(255,255,255,.14)'; g.fillRect(bx, by, bw, 9);
    g.fillStyle = frac > .5 ? '#4ade80' : frac > .25 ? '#ffd23f' : '#ef4444'; g.fillRect(bx, by, bw * frac, 9);
    g.fillStyle = '#fff'; g.fillText(Math.ceil(earthHp) + ' / ' + earthMax, bx + bw + 6, by + 8);
    if (shieldLvl > 0) {
      const sf = shieldMax() ? clamp(shieldHp / shieldMax(), 0, 1) : 0;
      g.fillStyle = 'rgba(255,255,255,.14)'; g.fillRect(bx, by + 12, bw, 5); g.fillStyle = '#7fb8ff'; g.fillRect(bx, by + 12, bw * sf, 5);
      g.fillStyle = '#8fc4ff'; g.font = 'bold 9px ' + SANS; g.fillText('SHIELD ' + Math.ceil(shieldHp) + ' / ' + shieldMax(), bx + bw + 6, by + 18);
    }
    // wave
    g.textAlign = 'center'; g.font = 'bold 14px ' + SANS; g.fillStyle = '#9bd1ff';
    g.fillText(phase === 'inf' ? 'INFINITE' : 'WAVE ' + Math.max(1, phase === 'prep' ? wave + 1 : wave), W / 2 + 40, 20);
    g.font = 'bold 10px ' + SANS; g.fillStyle = D.key === 'event' ? '#ff8a6b' : '#7cf0c8'; g.fillText(D.name.toUpperCase(), W / 2 + 40, 33);
    // money + score
    g.textAlign = 'right'; g.font = 'bold 15px ' + SANS; g.fillStyle = '#ffe27a'; g.fillText('◆ ' + Math.floor(money), W - 98, 20);
    g.font = 'bold 10px ' + SANS; g.fillStyle = '#9db4e8'; g.fillText('SCORE ' + score, W - 98, 33);
    // prep countdown
    if (phase === 'prep' && state === 'play') {
      const nxt = plan.inf ? (autoMode === 'manual' ? 'INFINITE MODE READY  ·  PRESS START WAVE' : 'INFINITE MODE IN ' + Math.ceil(prepT) + 's') : autoMode === 'manual' ? 'WAVE ' + (wave + 1) + ' READY  ·  PRESS START WAVE' : 'NEXT: WAVE ' + (wave + 1) + ' IN ' + Math.ceil(prepT) + 's';
      g.textAlign = 'center'; g.font = 'bold 18px ' + SANS; g.fillStyle = 'rgba(0,0,0,.6)'; g.fillText(nxt, W / 2 + 1, 111);
      g.fillStyle = '#ffe27a'; g.fillText(nxt, W / 2, 110);
      g.font = 'bold 12px ' + SANS; g.fillStyle = '#9bd1ff'; g.fillText(plan.inf ? 'A constant, ever-growing swarm. No more breaks. Spend everything now!' : 'Forecast: ' + forecast.name + (plan.boss ? '  ·  DOOMSDAY COMET' : '') + '  ·  ' + plan.list.length + ' comets', W / 2, 128);
    }
    if (bannerT > 0 && state !== 'over') {
      g.textAlign = 'center'; g.font = 'bold 22px ' + SANS; const a = Math.min(1, bannerT);
      g.fillStyle = 'rgba(0,0,0,' + a * .6 + ')'; g.fillText(banner, W / 2 + 2, 172); g.fillStyle = 'rgba(255,226,122,' + a + ')'; g.fillText(banner, W / 2, 170);
    }
    if (toastT > 0) { g.textAlign = 'center'; g.font = 'bold 13px ' + SANS; g.fillStyle = 'rgba(0,0,0,.65)'; g.fillText(toastMsg, W / 2 + 1, 211); g.fillStyle = '#fff'; g.globalAlpha = Math.min(1, toastT); g.fillText(toastMsg, W / 2, 210); g.globalAlpha = 1; }
    if (phase === 'inf' && state === 'play') {                                          // infinite mode readout
      const m = Math.floor(infT / 60), sec = Math.floor(infT % 60), nxt = 1 - (infT % 20) / 20;
      g.textAlign = 'center'; g.font = 'bold 10px ' + SANS; g.fillStyle = '#ff9a9a'; g.fillText('SURGE ' + infSurge + '  ·  ' + m + ':' + String(sec).padStart(2, '0'), W / 2 + 40, 46);
      g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(W / 2 - 20, 50, 120, 3); g.fillStyle = '#ff6b6b'; g.fillRect(W / 2 - 20, 50, 120 * (1 - nxt), 3);
    }
    if (phase === 'wave' && state === 'play') {                                         // wave progress
      const f = progShown;
      g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(W / 2 - 60 + 40, 38, 120, 3); g.fillStyle = '#7cf0c8'; g.fillRect(W / 2 - 60 + 40, 38, 120 * clamp(f, 0, 1), 3);
    }
    g.textAlign = 'left';
  }

  // ------------------------------------------------------------------ shop dock (DOM)
  const dockCache = {};
  const dockEl = $('siDock');
  function buildDock() {
    dockEl.innerHTML = '';
    const mk = (id, cls, html, fn) => { const b = document.createElement('button'); b.type = 'button'; b.id = id; b.className = 'siT ' + cls; b.innerHTML = html; b.addEventListener('click', e => { e.stopPropagation(); fn(); }); b.addEventListener('pointerdown', e => e.stopPropagation()); dockEl.appendChild(b); return b; };
    const m = document.createElement('div'); m.id = 'siMoney'; m.className = 'siT'; dockEl.appendChild(m);
    TURRETS.forEach((t, i) => { const b = mk('siTur' + i, 'tur', '<small>' + (i + 1) + '</small><b>' + t.n + '</b><span></span>', () => toggleTier(i)); b.title = t.n + ': ' + t.info; });
    mk('siSell', '', '<small>X</small><b>Sell</b><span>60%</span>', () => { sellMode = !sellMode; placing = -1; });
    mk('siRepair', '', '<small>R</small><b>Repair</b><span></span>', repairEarth);
    mk('siRocket', '', '<small>U</small><b>Rocket</b><span></span>', upgradeRocket);
    mk('siShield', '', '<small>G</small><b>Shield</b><span></span>', buyShield);
    mk('siAuto', '', '<small>C</small><b>Auto-collect</b><span></span>', buyAuto);
    mk('siNext', '', '<small>T</small><b>Auto-start</b><span></span>', cycleAuto);
    mk('siGo', 'go', '<small>N</small><b>Start wave</b><span></span>', startWave);
  }
  const AUTO_INFO = { timed: ['Timed', 'Waves start after the prep timer (early start earns a bonus)'], quick: ['Quick', 'Waves start 3 seconds after the last one is cleared'], manual: ['Manual', 'Waves only start when you press Start wave'] };
  function cycleAuto() {
    autoMode = autoMode === 'timed' ? 'quick' : autoMode === 'quick' ? 'manual' : 'timed'; store.set('ci.autostart', autoMode);
    if (phase === 'prep' && autoMode === 'quick') prepT = Math.min(prepT, 3);
    toast('Auto-start: ' + AUTO_INFO[autoMode][0] + ' - ' + AUTO_INFO[autoMode][1]);
  }
  function toggleTier(i) {
    if (state !== 'play') return;
    if (placing === i) { placing = -1; return; }
    const c = priceOf(i), anyOld = slots.some(s => s.t && s.t.tier !== i);
    if (money < c && !anyOld) { toast('Need ' + (c - Math.floor(money)) + ' more ◆'); return; }
    placing = i; sellMode = false;
  }
  function refreshDock(force) {
    const set = (k, v, fn) => { if (force || dockCache[k] !== v) { dockCache[k] = v; fn(v); } };
    set('money', Math.floor(money), v => { $('siMoney').textContent = '◆ ' + v; });
    TURRETS.forEach((t, i) => {
      const el = $('siTur' + i), c = priceOf(i);
      set('p' + i, c, v => { el.querySelector('span').textContent = v; });
      set('o' + i, money < c, v => el.classList.toggle('off', v));
      set('s' + i, placing === i, v => el.classList.toggle('on', v));
    });
    set('sell', sellMode, v => $('siSell').classList.toggle('on', v));
    set('rep', repairCost() + '|' + (earthHp >= earthMax) + '|' + (money < repairCost()), () => { const c = repairCost(); $('siRepair').querySelector('span').textContent = (earthHp >= earthMax) ? 'full' : c; $('siRepair').classList.toggle('off', earthHp >= earthMax || money < c); });
    set('rkt', rocketLvl + '|' + (money < rocketCost()), () => { const c = rocketCost(); $('siRocket').querySelector('span').textContent = rocketLvl >= MAX_ROCKET ? 'MAX' : 'Lv' + (rocketLvl + 1) + ' · ' + c; $('siRocket').classList.toggle('off', rocketLvl >= MAX_ROCKET || money < c); });
    set('shdv', D.noShield, v => { $('siShield').style.display = v ? 'none' : ''; });
    set('shd', shieldLvl + '|' + shieldCost() + '|' + (money < shieldCost()), () => { const el = $('siShield'); el.querySelector('span').textContent = shieldLvl >= MAX_SHIELD ? 'MAX' : 'Lv' + (shieldLvl + 1) + ' · ' + shieldCost(); el.classList.toggle('off', shieldLvl < MAX_SHIELD && money < shieldCost()); el.classList.toggle('on', shieldLvl >= MAX_SHIELD); });
    set('auto', autoCollect + '|' + D.auto + '|' + (money < D.auto), () => { const el = $('siAuto'); el.querySelector('span').textContent = autoCollect ? 'ON' : D.auto; el.classList.toggle('on', autoCollect); el.classList.toggle('off', !autoCollect && money < D.auto); });
    set('nxt', autoMode, v => { const el = $('siNext'); el.querySelector('span').textContent = AUTO_INFO[v][0]; el.title = AUTO_INFO[v][1]; el.classList.toggle('on', v !== 'timed'); });
    set('go', phase === 'prep' && state === 'play', v => { $('siGo').style.display = v ? '' : 'none'; });
  }

  // ------------------------------------------------------------------ loop / layout
  function resize() {
    const vw = innerWidth, vh = innerHeight, side = vh < 520 && vw > vh * 1.3, dockW = side ? Math.round(Math.min(240, Math.max(160, vw * .24))) : 0;
    const sc = Math.min((vw - dockW) / W, vh / H), dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.floor(W * sc), ch = Math.floor(H * sc);
    root.classList.toggle('side', side); root.style.setProperty('--dockw', dockW + 'px');
    cv.style.marginLeft = side ? dockW + 'px' : '';
    cv.style.width = cw + 'px'; cv.style.height = ch + 'px';
    const pw_ = Math.round(cw * dpr), ph_ = Math.round(ch * dpr);
    if (cv.width !== pw_ || cv.height !== ph_) { cv.width = pw_; cv.height = ph_; }
  }
  function frame(ts) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(.05, (ts - last) / 1000 || 0); last = ts;
    resize();
    try {
      if (state === 'play') { update(dt); refreshDock(); }
      else if (state === 'over') {
        endT += dt;
        for (const p of parts) { p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; } parts = parts.filter(p => p.t < p.life);
        for (const r of rings) r.t += dt; rings = rings.filter(r => r.t < r.life);
        shake = Math.max(0, shake - dt * 22); flashT = Math.max(0, flashT - dt);
        for (const c of comets) { c.x += c.vx * dt; c.y += c.vy * dt; c.rot += c.vr * dt; }
        comets = comets.filter(c => c.y < H);
      } else for (const s of stars) { s.y += s.s * 10 * dt; if (s.y > H) { s.y = 0; s.x = Math.random() * W; } }
      drawGame();
    } catch (err) { console.error(err); state = 'title'; showPanel('start'); }
  }

  // ------------------------------------------------------------------ input
  const toGame = e => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H }; };
  const slotAt = p => { let bi = -1, bd = 44; slots.forEach((s, i) => { const d = Math.hypot(s.x - p.x, (s.y - 10) - p.y); if (d < bd) { bd = d; bi = i; } }); return bi; };
  // ------------------------------------------------------------------ tower menu (right-click / press and hold)
  const menuEl = $('siMenu');
  function closeMenu() { menuSlot = -1; if (menuEl) menuEl.classList.remove('show'); }
  function renderMenu() {
    const s = slots[menuSlot]; if (!s || !s.t) { closeMenu(); return; }
    const tu = s.t, def = TURRETS[tu.tier], aims = def.kind !== 'aura' && def.kind !== 'buff', maxed = tu.lvl >= MAX_OC;
    menuEl.innerHTML = '<div class="mh"><b>' + def.n + '</b><span>Lv ' + (tu.lvl + 1) + '</span></div>'
      + (aims ? '<div class="mt"><small>TARGET</small><button type="button" data-m="first" class="' + (tu.mode === 'first' ? 'on' : '') + '">First</button><button type="button" data-m="strong" class="' + (tu.mode === 'strong' ? 'on' : '') + '">Strong</button></div>'
              : '<div class="mn">' + def.info + '. No aiming needed.</div>')
      + '<button type="button" data-a="oc">' + (maxed ? 'Fully overclocked' : 'Overclock \u00b7 ' + overclockCost(tu) + '\u25c6') + '</button>'
      + '<button type="button" data-a="sell">Sell \u00b7 +' + Math.round(tu.paid * .6) + '\u25c6</button>';
  }
  function positionMenu() {
    const s = slots[menuSlot]; if (!s) return;
    const r = cv.getBoundingClientRect(), cx = r.left + s.x / W * r.width, cy = r.top + (s.y - 8) / H * r.height, mw = menuEl.offsetWidth, mh = menuEl.offsetHeight;
    let top = cy - mh - 34; if (top < 6) top = cy + 28;
    menuEl.style.left = clamp(cx - mw / 2, 6, innerWidth - mw - 6) + 'px'; menuEl.style.top = clamp(top, 6, innerHeight - mh - 6) + 'px';
  }
  function openMenu(i) {
    const s = slots[i]; if (state !== 'play' || !s || !s.t) return;
    placing = -1; sellMode = false; menuSlot = i; renderMenu(); menuEl.classList.add('show'); positionMenu();
  }
  menuEl.addEventListener('pointerdown', e => e.stopPropagation());
  menuEl.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || menuSlot < 0) return; e.stopPropagation();
    const s = slots[menuSlot]; if (!s || !s.t) { closeMenu(); return; }
    if (b.dataset.m) { s.t.mode = b.dataset.m; renderMenu(); }
    else if (b.dataset.a === 'oc') { overclockTurret(menuSlot); renderMenu(); positionMenu(); }
    else if (b.dataset.a === 'sell') { sellTurret(menuSlot); closeMenu(); }
  });
  window.addEventListener('pointerdown', e => { if (menuSlot >= 0 && !menuEl.contains(e.target)) closeMenu(); }, true);
  function cancelLP() { clearTimeout(lpTimer); lp = null; }

  function placeTap(p) {
    const i = slotAt(p);
    if (i < 0) { placing = -1; sellMode = false; return; }
    if (sellMode) { sellTurret(i); return; }
    if (placeTurret(i, placing)) placing = -1;
  }
  window.addEventListener('keydown', e => {
    if (!active) return;
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
    keys[e.code] = true;
    if (e.repeat) return;
    if (e.code === 'KeyM') soundOn = !soundOn;
    if (e.code === 'Enter') { if (state === 'title' || state === 'over') { if (!panels.warn.classList.contains('show')) requestNewGame(); } else if (state === 'pause') resume(); }
    if (e.code === 'KeyP') { if (state === 'play') pause(); else if (state === 'pause') resume(); }
    if (e.code === 'Escape') { if (panels.warn.classList.contains('show')) showPanel(warnFrom); else if (menuSlot >= 0) closeMenu(); else if (state === 'play' && (placing >= 0 || sellMode)) { placing = -1; sellMode = false; } else if (state === 'play') pause(); else exit(); }
    if (state === 'play') {
      const d = /^Digit([1-9])$/.exec(e.code); if (d && +d[1] <= TURRETS.length) toggleTier(+d[1] - 1);
      if (e.code === 'KeyG') buyShield();
      if (e.code === 'KeyT') cycleAuto();
      if (e.code === 'KeyX') { sellMode = !sellMode; placing = -1; }
      if (e.code === 'KeyR') repairEarth();
      if (e.code === 'KeyU') upgradeRocket();
      if (e.code === 'KeyC') buyAuto();
      if (e.code === 'KeyN') startWave();
    }
  });
  window.addEventListener('keyup', e => { keys[e.code] = false; });
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; mouseDown = touchDown = false; if (active && state === 'play') pause(); });
  document.addEventListener('visibilitychange', () => { if (active && document.hidden && state === 'play') pause(); });
  window.addEventListener('resize', () => { if (active) resize(); });
  document.addEventListener('contextmenu', e => { if (active) e.preventDefault(); });

  cv.addEventListener('pointerdown', e => {
    if (!active || state !== 'play') return;
    e.preventDefault();
    const p = toGame(e);
    if (e.pointerType === 'mouse' && e.button !== 0) { if (e.button === 2 && (placing >= 0 || sellMode)) { placing = -1; sellMode = false; } return; }   // right-click is handled by the 'contextmenu' event
    if (placing >= 0 || sellMode) { placeTap(p); return; }
    if (e.pointerType === 'mouse') { mouseDown = true; targetX = p.x; }
    else {
      if (touchId === null) { touchId = e.pointerId; touchDown = true; tStartX = e.clientX; tShipX = ship.x; }
      const si = slotAt(p);                                                                        // press and hold on a tower opens its menu
      if (si >= 0 && slots[si].t) { cancelLP(); lp = { id: e.pointerId, x: e.clientX, y: e.clientY, i: si }; lpTimer = setTimeout(() => { if (lp && state === 'play') { touchId = null; touchDown = false; openMenu(lp.i); } lp = null; }, 450); }
    }
  });
  cv.addEventListener('contextmenu', e => {
    e.preventDefault(); if (!active || state !== 'play') return;
    const i = slotAt(toGame(e)); if (i >= 0 && slots[i].t) { mouseDown = false; openMenu(i); } else closeMenu();
  });
  window.addEventListener('pointermove', e => {
    if (!active || state !== 'play') return;
    if (e.pointerType === 'mouse') { const p = toGame(e); if (placing >= 0) hoverSlot = slotAt(p); if (e.target === cv || mouseDown) targetX = p.x; }
    else if (e.pointerId === touchId) { const r = cv.getBoundingClientRect(); targetX = clamp(tShipX + (e.clientX - tStartX) / r.width * W * 1.25, 22, W - 22); }
    if (lp && e.pointerId === lp.id && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 12) cancelLP();
  });
  const up = e => { if (e.pointerType === 'mouse') mouseDown = false; else if (e.pointerId === touchId) { touchId = null; touchDown = false; } if (lp && e.pointerId === lp.id) cancelLP(); };
  window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);

  let warnFrom = 'start';
  function requestNewGame() {                                                         // a new game erases the save, so ask first
    const sv = loadSave(); if (!sv) { startRun(); return; }
    warnFrom = state === 'over' ? 'over' : 'start';
    $('siWarnMsg').textContent = 'You have a saved run (' + (sv.wave + 1 >= INF_WAVE ? 'Infinite mode' : 'Wave ' + (sv.wave + 1)) + ' \u00b7 ' + DIFF[sv.diff].name + '). Starting a new game will permanently erase it.';
    showPanel('warn');
  }
  $('siWarnGo').addEventListener('click', () => { clearSave(); startRun(); });
  $('siWarnNo').addEventListener('click', () => showPanel(warnFrom));
  $('siPlay').addEventListener('click', requestNewGame);
  $('siContinue').addEventListener('click', continueRun);
  window.addEventListener('pagehide', () => { if (active) saveRun(); });
  $('siAgain').addEventListener('click', requestNewGame);
  $('siResume').addEventListener('click', resume);
  for (const id of ['siStartMenu', 'siPauseMenu', 'siOverMenu', 'siMenuBtn']) $(id).addEventListener('click', e => { e.stopPropagation(); exit(); });
  $('siPauseBtn').addEventListener('click', e => { e.stopPropagation(); pause(); });
  for (const b of document.querySelectorAll('.siDiff')) b.addEventListener('click', () => { diffKey = b.dataset.diff; D = DIFF[diffKey]; store.set('ci.diff', diffKey); refreshStartPanel(); });
  buildDock();

  // test hook (used by automated checks)
  const api = {
    state: () => state, diff: () => D.key, wave: () => wave, phase: () => phase, comets: () => comets.length, money: () => money, earth: () => earthHp,
    setMoney: v => { money = v; }, progress: () => progShown, repairCost, repairs: () => repairs, setWave: n => { wave = n; planWave(); }, inf: () => ({ t: infT, surge: infSurge, phase }), saved: loadSave, saveNow: saveRun, continueRun, setAuto: m => { autoMode = m; }, autoMode: () => autoMode, shield: () => ({ lvl: shieldLvl, hp: shieldHp, max: shieldMax() }), buyShield, overclock: overclockTurret, openMenu, closeMenu, menuOpen: () => menuSlot, turrets: () => TURRETS.length,
    spawn: (type, tier, x) => spawnTop(type, tier, false, x), clear: () => { comets = []; }, buy: placeTurret, startWave, repair: repairEarth, upgrade: upgradeRocket, buyAuto, hasAuto: () => autoCollect, toggleTier, slots: () => slots,
    sim(n, dt = 1 / 30) { for (let i = 0; i < n && state === 'play'; i++) update(dt); },
    ship: () => ship, keysOn(v) { keys.Space = v; }, setX(x) { ship.x = x; }, cometsList: () => comets, kills: () => kills, score: () => score, setPlacing: v => { placing = v; }, crystalsList: () => crystals, setEarth: v => { earthHp = v; },
  };
  return { open, exit, debug: () => ({ state, wave, score, money, earthHp, D, phase, forecast, plan, seed }), api };
})();

document.getElementById('cardInvaders').addEventListener('click', () => {
  document.getElementById('moreList').classList.remove('open');
  document.body.classList.remove('home'); document.body.classList.add('si');
  SI.open();
});
