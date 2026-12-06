/* =====================================================================================
 *  COMETCRAFT  v1.2-pre5  -  the aliens hired you: gather dust, build comets, wreck the Earth
 * ===================================================================================== */
const CR = (() => {
'use strict';
const $ = id => document.getElementById(id);
const W = 960, H = 600, SX = 480, SY = 292, ER = 1400, EY = 1940;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v, rnd = (a, b) => a + Math.random() * (b - a), dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);
const earthY = x => EY - Math.sqrt(Math.max(1, ER * ER - (x - SX) * (x - SX)));
const store = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } } };

const DIFF = {
  easy:   { key: 'easy',   name: 'Easy',         earth: 2400, regen: .5,  core: 900, dust: 2.4, gap: 62, first: 80, hp: .8,  cnt: .7,  edmg: .8,  cr: 170, pay: 1.15, desc: 'Plenty of dust, small Earth missions, generous alien pay. A relaxed first contract.' },
  medium: { key: 'medium', name: 'Medium',       earth: 3800, regen: .9, core: 750, dust: 2.0, gap: 52, first: 65, hp: 1,   cnt: 1,   edmg: 1,   cr: 140, pay: 1,    desc: 'The standard contract. Earth hits back on a steady schedule.' },
  hard:   { key: 'hard',   name: 'Difficult',    earth: 7000, regen: 1.5, core: 650, dust: 1.7, gap: 44, first: 55, hp: 1.25, cnt: 1.2, edmg: 1.1, cr: 120, pay: .9,  desc: 'Tougher Earth, bigger missions, thinner dust and lower pay.' },
  astro:  { key: 'astro',  name: 'Astronomical', earth: 11000, regen: 2.4, core: 550, dust: 1.4, gap: 36, first: 45, hp: 1.6, cnt: 1.5, edmg: 1.25, cr: 100, pay: .8,  desc: 'Earth heals fast and sends fleets without mercy. Your operation will not survive on luck.' }
};
const STREAM = [{ rate: 1, val: 1, cost: 0 }, { rate: 1.4, val: 1.5, cost: 120 }, { rate: 1.9, val: 2, cost: 300 }, { rate: 2.5, val: 3, cost: 700 }];   // dust stream tiers: specks per second x, speck value x, credit cost
const SAVE_KEY = 'cc.save';
const COMET = { cost: 12, dmg: 10, cd: .45 }, AST = { cost: 45, dmg: 50, cd: 1.5 };
const MAXLV = 5, ls = lv => 1 + .6 * (lv - 1);
const BT = {
  drone:   { n: 'Collector Drone',  s: 'Drone',    k: 'm', cost: 60,  col: '#5be3c5' },
  harv:    { n: 'Dust Harvester',   s: 'Harvester', k: 'm', cost: 110, col: '#9be06a' },
  asm:     { n: 'Comet Assembler',  s: 'Assembler', k: 'm', cost: 100, col: '#ffd166' },
  fdry:    { n: 'Asteroid Foundry', s: 'Foundry',  k: 'm', cost: 240, col: '#ff9f45' },
  drv:     { n: 'Mass Driver',      s: 'Driver',   k: 'm', cost: 200, col: '#c792ff' },
  laser:   { n: 'Laser Turret',     s: 'Laser',    k: 't', cost: 70,  col: '#ff6b7a' },
  plasma:  { n: 'Plasma Cannon',    s: 'Plasma',   k: 't', cost: 150, col: '#6fb7ff' },
  missile: { n: 'Missile Pod',      s: 'Missiles', k: 't', cost: 170, col: '#ff8a5c' },
  repair:  { n: 'Repair Beacon',    s: 'Repair',   k: 't', cost: 90,  col: '#7dff9a' },
  shield:  { n: 'Shield Generator', s: 'Shield',   k: 't', cost: 130, col: '#8ae6ff' },
  clus:    { n: 'Cluster Forge',    s: 'Cluster',  k: 'm', cost: 180, col: '#ff8fc7' },
  emp:     { n: 'EMP Emitter',      s: 'EMP',      k: 't', cost: 140, col: '#f2f6ff' }
};
const ORDER = ['drone', 'harv', 'asm', 'fdry', 'drv', 'clus', 'laser', 'plasma', 'missile', 'repair', 'shield', 'emp'];
const KEYLAB = i => i < 9 ? String(i + 1) : i === 9 ? '0' : i === 10 ? '-' : '=';        // build hotkeys: 1-9, 0, minus, equals
const ST = {
  drone:   lv => ({ rng: 120 * (1 + .15 * (lv - 1)), cd: .7 / (1 + .3 * (lv - 1)) }),
  harv:    lv => ({ rate: .9 * ls(lv) }),
  asm:     lv => ({ cyc: 4.5 / (1 + .3 * (lv - 1)), dmg: 10 * (1 + .1 * (lv - 1)), cost: 12 }),
  fdry:    lv => ({ cyc: 11 / (1 + .3 * (lv - 1)), dmg: 50 * (1 + .25 * (lv - 1)), cost: 45 }),
  drv:     lv => ({ mul: .12 + .05 * (lv - 1) }),
  laser:   lv => ({ dmg: 7 * ls(lv), rng: 210 + 10 * (lv - 1), rate: .22 }),
  plasma:  lv => ({ dmg: 55 * ls(lv), rng: 190 + 10 * (lv - 1), rate: 1.5, splash: 46 }),
  missile: lv => ({ dmg: 30 * ls(lv), rng: 330, rate: 1.1, splash: 30 }),
  repair:  lv => ({ heal: 5 * ls(lv), rad: 140 + 10 * (lv - 1) }),
  shield:  lv => ({ red: Math.min(.6, .25 + .07 * (lv - 1)), rad: 130 + 10 * (lv - 1) }),
  clus:    lv => ({ cyc: 8 / (1 + .3 * (lv - 1)), cost: 30, frag: 5 + (lv >= 3 ? 1 : 0) + (lv >= 5 ? 1 : 0), dmg: 5 * (1 + .15 * (lv - 1)) }),
  emp:     lv => ({ rad: 150 + 12 * (lv - 1), cd: 10 / (1 + .15 * (lv - 1)), stun: 1.8 + .4 * (lv - 1) })
};
const ED = {
  int:  { n: 'Interceptor', hp: 24,   sp: 95, rng: 120, dmg: 3,  rate: .55, bsp: 300, rad: 8,  r: 8,  col: '#ff7a7a', bounty: 4 },
  gun:  { n: 'Gunship',     hp: 85,   sp: 55, rng: 175, dmg: 9,  rate: .95, bsp: 260, rad: 10, r: 11, col: '#ff9e5e', bounty: 10 },
  bomb: { n: 'Bomber',      hp: 150,  sp: 48, rng: 30,  dmg: 30, rate: 1.7, bsp: 150, rad: 44, r: 13, col: '#e089ff', bounty: 16 },
  cru:  { n: 'Cruiser',     hp: 1100, sp: 26, rng: 260, dmg: 26, rate: 3.2, bsp: 170, rad: 40, r: 22, col: '#ff4d5e', bounty: 150 }
};
const SLOTS = [];
for (let i = 0; i < 6; i++) { const a = -Math.PI / 2 + Math.PI / 6 + i * Math.PI / 3; SLOTS.push({ x: SX + Math.cos(a) * 88, y: SY + Math.sin(a) * 88 }); }
for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + i * Math.PI / 4; SLOTS.push({ x: SX + Math.cos(a) * 200, y: SY + Math.sin(a) * 135 }); }

const root = $('cr'), cv = $('crCanvas'), g = cv.getContext('2d'), stage = $('crStage');
let D = DIFF[store.get('cc.diff')] || DIFF.medium;
let state = 'title', active = false, raf = 0, last = 0, speed = 1, time = 0, dpr = 1, scale = 1;
let dust = 0, cred = 0, earth = 0, earthMax = 1, core, structs = [], specks = [], rocks = [], enemies = [], ebul = [], pbul = [], fx = [], beams = [], scars = [], stars = [];
let spAcc = 0, missionN = 0, missionT = 0, queue = [], banner = { t: 0, txt: '', col: '#fff' }, vac = false, px = -99, py = -99, vacPt = { x: 0, y: 0 }, vacLv = 1;
let streamT = 0, lastSave = 0;
let placing = null, menuFor = null, cdC = 0, cdA = 0, shake = 0, stats = {}, dockT = 0, hoverS = -1, rockSeq = 0;

function mkStars() { stars = []; for (let i = 0; i < 130; i++) stars.push({ x: Math.random() * W, y: Math.random() * H, s: .3 + Math.random() * 1.2, v: 2 + Math.random() * 10 }); }
mkStars();

// ------------------------------------------------------------------ game logic
function reset(dk) {
  D = DIFF[dk] || D; store.set('cc.diff', D.key);
  time = 0; dust = 24; cred = D.cr; earth = earthMax = D.earth; core = { x: SX, y: SY, hp: D.core, max: D.core, flash: 0, core: true };
  structs = SLOTS.map(() => null); specks = []; rocks = []; enemies = []; ebul = []; pbul = []; fx = []; beams = []; scars = []; queue = [];
  spAcc = 0; missionN = 0; missionT = D.first; vac = false; vacLv = 1; streamT = 0; placing = null; menuFor = null; cdC = cdA = 0; speed = 1; shake = 0; rockSeq = 0;
  banner = { t: 4, txt: 'Aliens are paying per point of damage. Collect dust!', col: '#9be06a' };
  stats = { dmg: 0, launched: 0, kills: 0, lost: 0, repelled: 0, built: 0 };
  for (let i = 0; i < 18; i++) spawnSpeck(rnd(40, W - 40));
}
const maxHp = s => 110 + 45 * (s.lv - 1);
function mulNow() { let m = 1; for (const s of structs) if (s && s.t === 'drv') m += ST.drv(s.lv).mul; return m; }
function spawnSpeck(x) {
  const r = Math.random(), t = r < .7 ? 0 : r < .93 ? 1 : 2;
  specks.push({ x: x === undefined ? W + 8 : x, y: rnd(78, 500), vx: -rnd(28, 70), amp: rnd(0, 16), ph: rnd(0, 6.28), v: Math.round([1, 3, 8][t] * STREAM[streamT].val), t, tgt: null });
}
function collect(s) {
  if (s.dead) return; s.dead = true; dust += s.v;
  fx.push({ k: 'p', x: s.x, y: s.y, vx: 0, vy: -20, t: 0, max: .4, col: ['#cdd6e6', '#8fe3ff', '#ffd166'][s.t], sz: 2 });
  if (s.t === 2) fx.push({ k: 'x', x: s.x, y: s.y - 6, t: 0, max: .9, txt: '+' + s.v, col: '#ffd166' });
}
function launch(base, ast, opt) {
  const o = opt || {}, tx = o.tx !== undefined ? clamp(o.tx, 120, 840) : rnd(150, 810), ty = earthY(tx), ox = SX + rnd(-16, 16), oy = SY + 26, sp = ast ? 150 : o.small ? 285 : 250, d = dist(ox, oy, tx, ty);
  rocks.push({ id: ++rockSeq, x: ox, y: oy, vx: (tx - ox) / d * sp, vy: (ty - oy) / d * sp, tx, ty, dmg: base * mulNow(), ast, small: !!o.small, ph: rnd(0, 6) });
  stats.launched++;
}
function launchCluster(q) {                                                         // Cluster Forge: a fan of fragments that rakes a wide stretch of Earth
  const cx = rnd(260, 700), span = 70 + 9 * q.frag;
  for (let i = 0; i < q.frag; i++) launch(q.dmg, false, { small: true, tx: cx + (i / (q.frag - 1) - .5) * span * 2 + rnd(-8, 8) });
}
function manual(ast) {
  const d = ast ? AST : COMET;
  if (state !== 'play' || dust < d.cost || (ast ? cdA : cdC) > 0) return false;
  dust -= d.cost; launch(d.dmg, ast); if (ast) cdA = d.cd; else cdC = d.cd; return true;
}
function canBuild(t) { return cred >= BT[t].cost; }
function build(i, t) {
  if (state !== 'play' || structs[i] || !canBuild(t)) return false;
  cred -= BT[t].cost; const s = { t, lv: 1, i, x: SLOTS[i].x, y: SLOTS[i].y, hp: 0, cd: 0, prog: 0, on: false, spent: BT[t].cost, flash: 0, ang: Math.PI / 2, rot: 0 };
  s.hp = maxHp(s); structs[i] = s; stats.built++;
  fx.push({ k: 'r', x: s.x, y: s.y, r: 8, r1: 34, t: 0, max: .4, col: BT[t].col });
  return true;
}
const upCost = s => Math.round(BT[s.t].cost * .8 * s.lv);
function upgrade(s) {
  if (!s || s.lv >= MAXLV || cred < upCost(s)) return false;
  cred -= upCost(s); s.spent += upCost(s); s.lv++; s.hp = maxHp(s);
  fx.push({ k: 'r', x: s.x, y: s.y, r: 8, r1: 40, t: 0, max: .5, col: '#fff' }); return true;
}
function sell(s) { if (!s) return; cred += Math.round(s.spent * .6); structs[s.i] = null; fx.push({ k: 'r', x: s.x, y: s.y, r: 6, r1: 26, t: 0, max: .35, col: '#aaa' }); }
const vacR = () => 36 + 9 * (vacLv - 1), vacCost = () => 60 * vacLv, repCost = () => Math.max(20, Math.ceil((core.max - core.hp) / 100 * 45));
const streamCost = () => streamT < 3 ? STREAM[streamT + 1].cost : 0;
function upStream() {
  if (state !== 'play' || streamT >= 3 || cred < streamCost()) return false;
  cred -= streamCost(); streamT++; banner = { t: 3, txt: 'Dust stream upgraded to tier ' + streamT + ': dust \u00d7' + STREAM[streamT].rate + ' as frequent, each speck worth \u00d7' + STREAM[streamT].val, col: '#9be06a' };
  fx.push({ k: 'r', x: SX, y: SY, r: 10, r1: 80, t: 0, max: .6, col: '#cdd6e6' }); return true;
}
function upVac() { if (vacLv >= MAXLV || cred < vacCost()) return false; cred -= vacCost(); vacLv++; return true; }
function repCore() { const c = repCost(); if (core.hp >= core.max - .5 || cred < c) return false; cred -= c; core.hp = core.max; fx.push({ k: 'r', x: SX, y: SY, r: 10, r1: 60, t: 0, max: .5, col: '#7dff9a' }); return true; }

function composeMission(n) {
  let b = (1.2 + 2 * n) * D.cnt; const list = [];
  while (b > .5) {
    const r = Math.random(); let t = 'int', c = 1;
    if (n >= 4 && r < .22) { t = 'bomb'; c = 4; } else if (n >= 2 && r < .55) { t = 'gun'; c = 3; }
    if (c > b && t !== 'int') { t = 'int'; c = 1; }
    list.push(t); b -= c;
  }
  if (n % 5 === 0) for (let i = 0; i < 1 + Math.floor(n / 10); i++) list.push('cru');
  return list;
}
function startMission() {
  missionN++; const list = composeMission(missionN), m = { n: missionN, alive: list.length, left: list.length }; let d = 0;
  for (const t of list) { d += rnd(.5, 1.4); queue.push({ d, t, m }); }
  banner = { t: 3.5, txt: 'INCOMING EARTH MISSION #' + missionN + (missionN % 5 === 0 ? ' - CRUISER' : ''), col: '#ff7a7a' };
  missionT = Math.max(D.gap * .55, D.gap - 1.2 * missionN);
}
function spawnEnemy(t, m) {
  const d = ED[t], n = m.n, hp = d.hp * D.hp * (1 + (t === 'cru' ? .08 : .12) * (n - 1));
  const e = { t, m, x: rnd(70, 890), y: H + 24, hp, max: hp, sp: d.sp, rng: d.rng, dmg: d.dmg * D.edmg * (1 + .06 * (n - 1)), cd: rnd(.2, d.rate), rate: d.rate, bsp: d.bsp, rad: d.rad, r: d.r, col: d.col, bounty: d.bounty, tg: null, vx: 0, vy: 0, flash: 0, ang: -Math.PI / 2 };
  enemies.push(e);
}
function pickTarget(e) {
  const list = structs.filter(Boolean);
  if (e.t === 'bomb') { const ms = list.filter(s => BT[s.t].k === 'm'); if (ms.length) return ms[Math.random() * ms.length | 0]; }
  if (e.t === 'cru' || !list.length || Math.random() < .1) return core;
  return list[Math.random() * list.length | 0];
}
function hurtEnemy(e, d) { if (e.dead) return; e.hp -= d; e.flash = .08; if (e.hp <= 0) killEnemy(e); }
function killEnemy(e) {
  e.dead = true; stats.kills++; cred += e.bounty; e.m.alive--;
  for (let i = 0; i < 9; i++) fx.push({ k: 'p', x: e.x, y: e.y, vx: rnd(-90, 90), vy: rnd(-90, 90), t: 0, max: rnd(.3, .7), col: e.col, sz: rnd(1.5, 3.5) });
  fx.push({ k: 'r', x: e.x, y: e.y, r: 4, r1: e.r * 2.4, t: 0, max: .35, col: '#ffd0a0' });
  fx.push({ k: 'x', x: e.x, y: e.y - 8, t: 0, max: .8, txt: '+' + e.bounty, col: '#9be06a' });
  if (e.m.alive <= 0) { const bonus = 30 + 8 * e.m.n; cred += bonus; stats.repelled++; banner = { t: 3, txt: 'Mission #' + e.m.n + ' repelled  +' + bonus + ' credits', col: '#9be06a' }; }
}
function shieldRed(s) {
  let r = 0;
  for (const o of structs) if (o && o.t === 'shield' && o !== s) { const q = ST.shield(o.lv); if (dist(o.x, o.y, s.x, s.y) <= q.rad) r = Math.max(r, q.red); }
  return r;
}
function hurtStruct(s, d) {
  d *= 1 - shieldRed(s); s.hp -= d; s.flash = .1; shake = Math.min(6, shake + (s.core ? 1.5 : .5));
  if (s.hp <= 0) {
    if (s.core) { s.hp = 0; return; }
    structs[s.i] = null; stats.lost++;
    for (let i = 0; i < 14; i++) fx.push({ k: 'p', x: s.x, y: s.y, vx: rnd(-120, 120), vy: rnd(-120, 120), t: 0, max: rnd(.4, .9), col: BT[s.t].col, sz: rnd(2, 4) });
    fx.push({ k: 'r', x: s.x, y: s.y, r: 6, r1: 50, t: 0, max: .5, col: '#ffb070' });
    fx.push({ k: 'x', x: s.x, y: s.y - 14, t: 0, max: 1.2, txt: BT[s.t].s + ' destroyed', col: '#ff7a7a' });
    if (menuFor === s) closeMenu();
  }
}
function nearestEnemy(x, y, rng) { let b = null, bd = rng; for (const e of enemies) { if (e.dead) continue; const d = dist(x, y, e.x, e.y); if (d <= bd) { bd = d; b = e; } } return b; }

function step(dt) {
  time += dt; stats.t = time;
  if (cdC > 0) cdC -= dt; if (cdA > 0) cdA -= dt;
  if (banner.t > 0) banner.t -= dt;
  // missions
  missionT -= dt; if (missionT <= 0) startMission();
  for (const q of queue) q.d -= dt;
  while (queue.length && queue[0].d <= 0) { const q = queue.shift(); spawnEnemy(q.t, q.m); }
  // dust
  spAcc += dt * D.dust * STREAM[streamT].rate; while (spAcc >= 1) { spAcc--; spawnSpeck(); }
  for (const s of specks) {
    if (s.tgt) { const tx = s.tgt.x, ty = s.tgt.y, d = dist(s.x, s.y, tx, ty), sp = s.tgt === vacPt ? 560 : 300; if (d < 9 || d < sp * dt) { collect(s); continue; } s.x += (tx - s.x) / d * sp * dt; s.y += (ty - s.y) / d * sp * dt; if (s.tgt === vacPt && !vac) s.tgt = null; }
    else { s.x += s.vx * dt; s.y += Math.sin(time * 1.4 + s.ph) * s.amp * dt; if (vac && dist(s.x, s.y, vacPt.x, vacPt.y) <= vacR()) s.tgt = vacPt; }
    if (s.x < -12) s.dead = true;
  }
  specks = specks.filter(s => !s.dead);
  if (vac) for (const s of specks) if (!s.tgt && dist(s.x, s.y, vacPt.x, vacPt.y) <= vacR()) s.tgt = vacPt;
  // structures
  for (const s of structs) {
    if (!s) continue; if (s.flash > 0) s.flash -= dt; const q = ST[s.t](s.lv); s.rot += dt;
    switch (s.t) {
      case 'drone': s.cd -= dt; if (s.cd <= 0) { let b = null, bd = q.rng; for (const k of specks) if (!k.tgt) { const d = dist(s.x, s.y, k.x, k.y); if (d < bd) { bd = d; b = k; } } if (b) { b.tgt = s; s.cd = q.cd; s.beam = b; } else s.cd = .15; } break;
      case 'harv': dust += q.rate * dt; break;
      case 'asm': case 'fdry': case 'clus':
        if (!s.on && dust >= q.cost) { dust -= q.cost; s.on = true; s.prog = 0; }
        if (s.on) { s.prog += dt; if (s.prog >= q.cyc) { s.on = false; s.prog = 0; if (s.t === 'clus') launchCluster(q); else launch(q.dmg, s.t === 'fdry'); } }
        break;
      case 'emp': {                                                                  // EMP Emitter: stuns nearby Earth ships and wipes out incoming fire
        s.cd -= dt; let any = false;
        if (s.cd <= 0) {
          for (const e of enemies) if (!e.dead && dist(e.x, e.y, s.x, s.y) <= q.rad) { any = true; break; }
          if (!any) for (const b of ebul) if (dist(b.x, b.y, s.x, s.y) <= q.rad) { any = true; break; }
          if (any) {
            for (const e of enemies) if (!e.dead && dist(e.x, e.y, s.x, s.y) <= q.rad) { e.stun = Math.max(e.stun || 0, q.stun); fx.push({ k: 'r', x: e.x, y: e.y, r: 4, r1: e.r * 2.2, t: 0, max: .45, col: '#bff3ff' }); }
            for (const b of ebul) if (dist(b.x, b.y, s.x, s.y) <= q.rad) { b.dead = true; fx.push({ k: 'r', x: b.x, y: b.y, r: 2, r1: 14, t: 0, max: .3, col: '#ffffff' }); }
            fx.push({ k: 'r', x: s.x, y: s.y, r: 12, r1: q.rad, t: 0, max: .6, col: '#e6f4ff' }); fx.push({ k: 'r', x: s.x, y: s.y, r: 6, r1: q.rad * .7, t: 0, max: .45, col: '#9fe8ff' });
            s.cd = q.cd;
          } else s.cd = .2;
        }
        s.charge = clamp(1 - s.cd / q.cd, 0, 1); break; }
      case 'laser': s.cd -= dt; if (s.cd <= 0) { const e = nearestEnemy(s.x, s.y, q.rng); if (e) { hurtEnemy(e, q.dmg); beams.push({ x1: s.x, y1: s.y, x2: e.x, y2: e.y, t: .09, col: '#ff6b7a' }); s.ang = Math.atan2(e.y - s.y, e.x - s.x); s.cd = q.rate; } else s.cd = .1; } break;
      case 'plasma': s.cd -= dt; if (s.cd <= 0) { const e = nearestEnemy(s.x, s.y, q.rng); if (e) { const d = dist(s.x, s.y, e.x, e.y), tt = d / 320, ax = e.x + e.vx * tt, ay = e.y + e.vy * tt, dd = dist(s.x, s.y, ax, ay) || 1; pbul.push({ x: s.x, y: s.y, vx: (ax - s.x) / dd * 320, vy: (ay - s.y) / dd * 320, dmg: q.dmg, splash: q.splash, life: 2, col: '#6fb7ff', r: 5, home: null }); s.ang = Math.atan2(ay - s.y, ax - s.x); s.cd = q.rate; } else s.cd = .1; } break;
      case 'missile': s.cd -= dt; if (s.cd <= 0) { const e = nearestEnemy(s.x, s.y, q.rng); if (e) { s.ang = Math.atan2(e.y - s.y, e.x - s.x); pbul.push({ x: s.x, y: s.y, vx: Math.cos(s.ang + rnd(-.6, .6)) * 150, vy: Math.sin(s.ang + rnd(-.6, .6)) * 150, dmg: q.dmg, splash: q.splash, life: 4, col: '#ffae7c', r: 3.5, home: e }); s.cd = q.rate; } else s.cd = .1; } break;
      case 'repair': {
        for (const o of structs) if (o && o.hp < maxHp(o) && dist(o.x, o.y, s.x, s.y) <= q.rad) o.hp = Math.min(maxHp(o), o.hp + q.heal * dt);
        if (core.hp < core.max && dist(core.x, core.y, s.x, s.y) <= q.rad) core.hp = Math.min(core.max, core.hp + q.heal * dt);
        break; }
    }
  }
  core.hp = Math.min(core.max, core.hp + .4 * dt); if (core.flash > 0) core.flash -= dt;
  // rocks
  for (const r of rocks) {
    r.x += r.vx * dt; r.y += r.vy * dt;
    if (r.y >= r.ty) {
      r.dead = true; earth -= r.dmg; cred += r.dmg * D.pay; stats.dmg += r.dmg; shake = Math.min(7, shake + (r.ast ? 4 : 1.5));
      fx.push({ k: 'r', x: r.tx, y: r.ty, r: 4, r1: r.ast ? 56 : 32, t: 0, max: .5, col: r.ast ? '#ffb070' : '#bfe6ff' });
      fx.push({ k: 'x', x: r.tx, y: r.ty - 14, t: 0, max: 1, txt: '+' + Math.round(r.dmg * D.pay), col: '#ffe27a' });
      for (let i = 0; i < (r.ast ? 12 : 6); i++) fx.push({ k: 'p', x: r.tx, y: r.ty, vx: rnd(-110, 110), vy: rnd(-150, -20), t: 0, max: rnd(.3, .8), col: '#ffb070', sz: rnd(1.5, 3) });
      scars.push({ x: r.tx + rnd(-8, 8), y: r.ty + 2, r: r.ast ? rnd(7, 12) : rnd(3, 6) }); if (scars.length > 70) scars.shift();
    }
  }
  rocks = rocks.filter(r => !r.dead);
  if (earth > 0) earth = Math.min(earthMax, earth + D.regen * dt);
  // enemies
  for (const e of enemies) {
    if (e.dead) continue; if (e.flash > 0) e.flash -= dt;
    if (e.stun > 0) { e.stun -= dt; e.vx = e.vy = 0; continue; }                           // stunned by an EMP: no movement, no shooting
    if (!e.tg || e.tg.hp <= 0 || (!e.tg.core && structs[e.tg.i] !== e.tg)) e.tg = pickTarget(e);
    const dx = e.tg.x - e.x, dy = e.tg.y - e.y, d = Math.hypot(dx, dy) || 1, stop = Math.max(8, e.rng * .85);
    e.ang = Math.atan2(dy, dx);
    if (d > stop) { e.vx = dx / d * e.sp; e.vy = dy / d * e.sp; e.x += e.vx * dt; e.y += e.vy * dt; }
    else { e.vx = e.vy = 0; e.cd -= dt; if (e.cd <= 0) { e.cd = e.rate; ebul.push({ x: e.x, y: e.y, tx: e.tg.x + rnd(-3, 3), ty: e.tg.y + rnd(-3, 3), sp: e.bsp, dmg: e.dmg, rad: e.rad, col: e.col, big: e.rad > 20 }); } }
  }
  enemies = enemies.filter(e => !e.dead);
  for (const b of ebul) {
    const d = dist(b.x, b.y, b.tx, b.ty);
    if (d <= b.sp * dt) {
      b.dead = true; fx.push({ k: 'r', x: b.tx, y: b.ty, r: 3, r1: b.rad + 6, t: 0, max: .3, col: b.col });
      for (const s of structs) if (s && dist(s.x, s.y, b.tx, b.ty) <= b.rad + 16) hurtStruct(s, b.dmg);
      if (dist(core.x, core.y, b.tx, b.ty) <= b.rad + 28) hurtStruct(core, b.dmg);
    } else { b.x += (b.tx - b.x) / d * b.sp * dt; b.y += (b.ty - b.y) / d * b.sp * dt; }
  }
  ebul = ebul.filter(b => !b.dead);
  for (const b of pbul) {
    b.life -= dt;
    if (b.home) { if (b.home.dead) b.home = nearestEnemy(b.x, b.y, 220); if (b.home) { const a = Math.atan2(b.home.y - b.y, b.home.x - b.x), c = Math.atan2(b.vy, b.vx); let da = a - c; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI; const n = c + clamp(da, -5 * dt, 5 * dt); b.vx = Math.cos(n) * 250; b.vy = Math.sin(n) * 250; } }
    b.x += b.vx * dt; b.y += b.vy * dt;
    let hit = b.life <= 0 && b.splash > 0;
    for (const e of enemies) if (!e.dead && dist(e.x, e.y, b.x, b.y) <= e.r + b.r + 2) { hit = true; break; }
    if (hit) { b.dead = true; fx.push({ k: 'r', x: b.x, y: b.y, r: 3, r1: b.splash, t: 0, max: .3, col: b.col }); for (const e of enemies) if (!e.dead && dist(e.x, e.y, b.x, b.y) <= b.splash + e.r) hurtEnemy(e, b.dmg); }
    else if (b.life <= 0 || b.y < -20 || b.y > H + 40 || b.x < -20 || b.x > W + 20) b.dead = true;
  }
  pbul = pbul.filter(b => !b.dead);
  for (const b of beams) b.t -= dt; beams = beams.filter(b => b.t > 0);
  for (const f of fx) { f.t += dt; if (f.k === 'p') { f.x += f.vx * dt; f.y += f.vy * dt; } }
  fx = fx.filter(f => f.t < f.max);
  shake *= Math.pow(.02, dt);
  for (const s of stars) { s.x -= s.v * dt; if (s.x < 0) { s.x = W; s.y = Math.random() * H; } }
  if (earth <= 0) end(true); else if (core.hp <= 0) end(false);
}
function fmtT(t) { t = Math.floor(t); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); }
function end(win) {
  if (state === 'over') return; state = 'over'; clearSave(); vac = false; closeMenu(); placing = null; root.classList.remove('playing');
  const bk = 'cc.best.' + D.key, prev = parseFloat(store.get(bk) || '0'); let note = '';
  if (win) { if (!prev || time < prev) { store.set(bk, String(time)); note = 'New best time!'; } else note = 'Best time: ' + fmtT(prev); }
  const h = $('crOverTitle'); h.textContent = win ? 'Earth destroyed' : 'Operations halted'; h.className = win ? 'win' : 'lose';
  $('crOverMsg').textContent = win ? 'The aliens are delighted. Your contract is fulfilled.' : 'Earth\'s strike force has crippled your station. The aliens are not paying for this.';
  $('crOverStats').innerHTML = `<b>${D.name}</b> &middot; time ${fmtT(time)} &middot; Earth integrity ${Math.max(0, Math.round(earth / earthMax * 100))}%<br>${stats.launched} comets &amp; asteroids launched &middot; ${Math.round(stats.dmg)} damage dealt<br>${stats.repelled} missions repelled &middot; ${stats.kills} Earth ships downed &middot; ${stats.lost} structures lost<br>${note}`;
  showPanel('Over');
}

// ------------------------------------------------------------------ drawing
function ring(x, y, r, col, a, dash) { g.save(); g.globalAlpha = a; g.strokeStyle = col; g.lineWidth = 1.5; if (dash) g.setLineDash([5, 5]); g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke(); g.restore(); }
function drawStruct(s) {
  const c = BT[s.t].col, x = s.x, y = s.y, q = ST[s.t](s.lv);
  g.save(); g.translate(x, y);
  g.fillStyle = s.flash > 0 ? '#fff' : '#0c1430'; g.strokeStyle = c; g.lineWidth = 2.2; g.beginPath(); g.arc(0, 0, 17, 0, 7); g.fill(); g.stroke();
  g.strokeStyle = c; g.fillStyle = c; g.lineWidth = 2;
  switch (s.t) {
    case 'drone': for (let i = 0; i < 3; i++) { const a = s.rot * 2 + i * 2.094; g.beginPath(); g.moveTo(0, 0); g.lineTo(Math.cos(a) * 11, Math.sin(a) * 11); g.stroke(); g.beginPath(); g.arc(Math.cos(a) * 11, Math.sin(a) * 11, 2, 0, 7); g.fill(); } break;
    case 'harv': { const p = 4 + 3 * Math.sin(time * 3); g.beginPath(); g.arc(0, 0, p, 0, 7); g.stroke(); g.beginPath(); g.arc(0, 0, 2, 0, 7); g.fill(); g.globalAlpha = .5; g.beginPath(); g.arc(0, 0, 10, 0, 7); g.stroke(); break; }
    case 'clus': { for (let i = 0; i < 3; i++) { const a = -Math.PI / 2 + i * 2.094; g.beginPath(); g.arc(Math.cos(a) * 6, Math.sin(a) * 6, 3, 0, 7); g.fill(); }
      if (s.on) { g.beginPath(); g.arc(0, 0, 14, -Math.PI / 2, -Math.PI / 2 + s.prog / q.cyc * 6.283); g.lineWidth = 3; g.stroke(); } else { g.globalAlpha = .45; g.beginPath(); g.arc(0, 0, 11, 0, 7); g.stroke(); } break; }
    case 'emp': { const ch = s.charge || 0; g.beginPath(); g.arc(0, 0, 3, 0, 7); g.fill(); g.lineWidth = 1.6; for (let i = 0; i < 6; i++) { const a = i * 1.047 + s.rot * .6; g.beginPath(); g.moveTo(Math.cos(a) * 5, Math.sin(a) * 5); g.lineTo(Math.cos(a) * (7 + 4 * ch), Math.sin(a) * (7 + 4 * ch)); g.stroke(); }
      g.globalAlpha = .35 + .65 * ch; g.beginPath(); g.arc(0, 0, 13, -Math.PI / 2, -Math.PI / 2 + ch * 6.283); g.lineWidth = 3; g.stroke(); break; }
    case 'asm': case 'fdry': { const r = s.t === 'fdry' ? 10 : 7; g.beginPath(); for (let i = 0; i < (s.t === 'fdry' ? 6 : 4); i++) { const a = i * Math.PI * 2 / (s.t === 'fdry' ? 6 : 4) + .4; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); } g.closePath(); g.stroke();
      if (s.on) { g.beginPath(); g.arc(0, 0, 14, -Math.PI / 2, -Math.PI / 2 + s.prog / q.cyc * 6.283); g.lineWidth = 3; g.stroke(); } else { g.globalAlpha = .45; g.beginPath(); g.arc(0, 0, 3, 0, 7); g.fill(); } break; }
    case 'drv': g.beginPath(); g.moveTo(-6, -8); g.lineTo(-6, 8); g.moveTo(6, -8); g.lineTo(6, 8); g.moveTo(-6, 4 * Math.sin(time * 6)); g.lineTo(6, 4 * Math.sin(time * 6)); g.stroke(); break;
    case 'laser': case 'plasma': g.rotate(s.ang); g.fillRect(0, s.t === 'plasma' ? -3.5 : -2, 15, s.t === 'plasma' ? 7 : 4); g.beginPath(); g.arc(0, 0, s.t === 'plasma' ? 6 : 4, 0, 7); g.fill(); break;
    case 'missile': g.rotate(s.ang); g.fillRect(-4, -7, 15, 4); g.fillRect(-4, 3, 15, 4); break;
    case 'repair': g.fillRect(-2.5, -9, 5, 18); g.fillRect(-9, -2.5, 18, 5); break;
    case 'shield': g.beginPath(); g.arc(0, 2, 9, Math.PI, 0); g.lineTo(9, 9); g.lineTo(-9, 9); g.closePath(); g.stroke(); break;
  }
  g.restore();
  { const off = BT[s.t].k === 'm', bc = off ? '#ffd166' : '#6fc3ff';                // category badge: gold rocket = offense (damages Earth), blue shield = defense (fights Earth missions)
    ring(x, y, 21.5, bc, .5);
    g.save(); g.translate(x + 15, y - 15); g.fillStyle = '#0c1430'; g.strokeStyle = bc; g.lineWidth = 1.5; g.beginPath(); g.arc(0, 0, 6.5, 0, 7); g.fill(); g.stroke(); g.fillStyle = bc; g.beginPath();
    if (off) { g.moveTo(0, -4.2); g.lineTo(3.4, 3.2); g.lineTo(-3.4, 3.2); } else { g.moveTo(-3.5, -3.5); g.lineTo(3.5, -3.5); g.lineTo(3.5, .5); g.lineTo(0, 4.2); g.lineTo(-3.5, .5); }
    g.closePath(); g.fill(); g.restore(); }
  for (let i = 0; i < s.lv; i++) { g.fillStyle = c; g.fillRect(x - s.lv * 3 + i * 6, y + 20, 4, 3); }
  const mh = maxHp(s); if (s.hp < mh - .5) { g.fillStyle = '#300'; g.fillRect(x - 16, y - 25, 32, 4); g.fillStyle = s.hp / mh > .4 ? '#6f6' : '#f55'; g.fillRect(x - 16, y - 25, 32 * s.hp / mh, 4); }
}
function draw() {
  g.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
  g.fillStyle = '#04060f'; g.fillRect(0, 0, W, H);
  g.save(); if (shake > .3) g.translate(rnd(-shake, shake), rnd(-shake, shake));
  for (const s of stars) { g.globalAlpha = .35 + .35 * Math.sin(time * 2 + s.x); g.fillStyle = '#fff'; g.fillRect(s.x, s.y, s.s, s.s); } g.globalAlpha = 1;
  // earth
  const hpf = clamp(earth / earthMax, 0, 1);
  const eg = g.createLinearGradient(0, 520, 0, 620); eg.addColorStop(0, '#2a86d6'); eg.addColorStop(.35, '#154f94'); eg.addColorStop(1, '#0a2347');
  g.fillStyle = eg; g.beginPath(); g.arc(SX, EY, ER, 0, 7); g.fill();
  g.strokeStyle = 'rgba(120,190,255,.45)'; g.lineWidth = 8; g.beginPath(); g.arc(SX, EY, ER + 3, 0, 7); g.stroke();
  g.fillStyle = 'rgba(40,150,70,.55)'; for (let i = 0; i < 5; i++) { const x = 140 + i * 170; g.beginPath(); g.ellipse(x, earthY(x) + 34 + (i % 2) * 10, 42, 9, 0, 0, 7); g.fill(); }
  g.fillStyle = 'rgba(255,255,255,.16)'; for (let i = 0; i < 4; i++) { const x = 80 + i * 240 + (time * 4 % 40); g.beginPath(); g.ellipse(x, earthY(x) + 12, 50, 5, 0, 0, 7); g.fill(); }
  g.fillStyle = 'rgba(255,70,20,' + ((1 - hpf) * .35).toFixed(3) + ')'; g.beginPath(); g.arc(SX, EY, ER, 0, 7); g.fill();
  for (const s of scars) { g.fillStyle = 'rgba(255,120,30,.55)'; g.beginPath(); g.ellipse(s.x, s.y, s.r, s.r * .4, 0, 0, 7); g.fill(); g.fillStyle = 'rgba(30,10,0,.7)'; g.beginPath(); g.ellipse(s.x, s.y, s.r * .6, s.r * .24, 0, 0, 7); g.fill(); }
  // dust
  for (const s of specks) { const c = ['#cdd6e6', '#8fe3ff', '#ffd166'][s.t]; g.fillStyle = c; g.globalAlpha = .25; g.beginPath(); g.arc(s.x, s.y, 3 + s.t * 1.6, 0, 7); g.fill(); g.globalAlpha = 1; g.beginPath(); g.arc(s.x, s.y, 1.6 + s.t * 1.1, 0, 7); g.fill(); }
  for (const s of structs) if (s && s.t === 'drone' && s.beam && !s.beam.dead && s.beam.tgt === s) { g.strokeStyle = 'rgba(91,227,197,.45)'; g.lineWidth = 1; g.beginPath(); g.moveTo(s.x, s.y); g.lineTo(s.beam.x, s.beam.y); g.stroke(); }
  // station
  g.save(); g.translate(SX, SY);
  g.strokeStyle = 'rgba(143,208,255,.35)'; g.lineWidth = 2; g.setLineDash([10, 8]); g.rotate(time * .3); g.beginPath(); g.arc(0, 0, 46, 0, 7); g.stroke(); g.setLineDash([]); g.rotate(-time * .3);
  const cg = g.createRadialGradient(0, 0, 4, 0, 0, 30); cg.addColorStop(0, core.flash > 0 ? '#fff' : '#cfeaff'); cg.addColorStop(1, '#2b4f9a');
  g.fillStyle = cg; g.strokeStyle = '#8fd0ff'; g.lineWidth = 3; g.beginPath(); for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3 + .5; g.lineTo(Math.cos(a) * 28, Math.sin(a) * 28); } g.closePath(); g.fill(); g.stroke();
  g.fillStyle = '#0a1230'; g.beginPath(); g.arc(0, 0, 9, 0, 7); g.fill(); g.fillStyle = '#7fe0c0'; g.beginPath(); g.arc(0, 0, 4 + Math.sin(time * 4), 0, 7); g.fill();
  g.restore();
  // slots
  for (let i = 0; i < SLOTS.length; i++) if (!structs[i]) { const p = SLOTS[i]; ring(p.x, p.y, 17, placing ? '#7fe0c0' : '#8fa5d8', placing ? .35 + .3 * Math.sin(time * 5) : .2, true); }
  // range preview
  let ps = hoverS >= 0 ? (structs[hoverS] || (placing ? { t: placing, lv: 1, x: SLOTS[hoverS].x, y: SLOTS[hoverS].y } : null)) : null; if (menuFor && menuFor !== 'core') ps = menuFor;
  if (ps) { const q = ST[ps.t](ps.lv), r = q.rng || q.rad; if (r) ring(ps.x, ps.y, r, BT[ps.t].col, .5, true); }
  for (const s of structs) if (s && s.t === 'shield') ring(s.x, s.y, ST.shield(s.lv).rad, '#8ae6ff', .12 + .05 * Math.sin(time * 2));
  for (const s of structs) if (s && s.t === 'repair') ring(s.x, s.y, ST.repair(s.lv).rad * (.6 + .4 * ((time * .6) % 1)), '#7dff9a', .25);
  for (const s of structs) if (s) drawStruct(s);
  // core hp ring
  g.strokeStyle = core.hp / core.max > .4 ? '#7fe0c0' : '#ff6b6b'; g.lineWidth = 4; g.beginPath(); g.arc(SX, SY, 34, -Math.PI / 2, -Math.PI / 2 + 6.283 * core.hp / core.max); g.stroke();
  // rocks
  for (const r of rocks) {
    const sp = Math.hypot(r.vx, r.vy), nx = -r.vx / sp, ny = -r.vy / sp, L = r.ast ? 34 : r.small ? 28 : 54;
    g.save(); g.globalCompositeOperation = 'lighter'; const tg = g.createLinearGradient(r.x, r.y, r.x + nx * L, r.y + ny * L); tg.addColorStop(0, r.ast ? 'rgba(255,150,70,.6)' : 'rgba(170,225,255,.75)'); tg.addColorStop(1, 'rgba(0,0,0,0)');
    g.strokeStyle = tg; g.lineWidth = r.ast ? 10 : r.small ? 3.5 : 6; g.lineCap = 'round'; g.beginPath(); g.moveTo(r.x, r.y); g.lineTo(r.x + nx * L, r.y + ny * L); g.stroke(); g.restore();
    if (r.ast) { g.fillStyle = '#8a6a4e'; g.strokeStyle = '#d9b48c'; g.lineWidth = 1.5; g.beginPath(); for (let i = 0; i < 8; i++) { const a = i * .785 + r.ph + time, rr = 8 + ((i * 37) % 5) * .8; g.lineTo(r.x + Math.cos(a) * rr, r.y + Math.sin(a) * rr); } g.closePath(); g.fill(); g.stroke(); }
    else if (r.small) { g.fillStyle = '#ffd6ec'; g.beginPath(); g.arc(r.x, r.y, 2.6, 0, 7); g.fill(); }
    else { g.fillStyle = '#fff'; g.beginPath(); g.arc(r.x, r.y, 4.5, 0, 7); g.fill(); g.fillStyle = '#8fd0ff'; g.beginPath(); g.arc(r.x, r.y, 2.6, 0, 7); g.fill(); }
  }
  // enemies
  for (const e of enemies) {
    g.save(); g.translate(e.x, e.y); g.rotate(e.ang + Math.PI / 2); g.fillStyle = e.flash > 0 ? '#fff' : e.col; g.strokeStyle = '#2a0a10'; g.lineWidth = 1.5;
    g.beginPath(); if (e.t === 'bomb') { g.moveTo(0, -e.r); g.lineTo(e.r, 0); g.lineTo(e.r * .6, e.r); g.lineTo(-e.r * .6, e.r); g.lineTo(-e.r, 0); } else if (e.t === 'cru') { g.moveTo(0, -e.r * 1.3); g.lineTo(e.r * .9, -e.r * .2); g.lineTo(e.r, e.r); g.lineTo(0, e.r * .6); g.lineTo(-e.r, e.r); g.lineTo(-e.r * .9, -e.r * .2); } else { g.moveTo(0, -e.r); g.lineTo(e.r * .8, e.r); g.lineTo(0, e.r * .5); g.lineTo(-e.r * .8, e.r); } g.closePath(); g.fill(); g.stroke(); g.restore();
    if (e.stun > 0) { g.strokeStyle = 'rgba(190,240,255,' + (.5 + .4 * Math.sin(time * 30)) + ')'; g.lineWidth = 2; g.beginPath(); g.arc(e.x, e.y, e.r + 5, 0, 7); g.stroke(); g.fillStyle = '#bff3ff'; g.font = '800 10px -apple-system, system-ui, sans-serif'; g.textAlign = 'center'; g.fillText('STUN', e.x, e.y - e.r - 12); g.textAlign = 'left'; }
    if (e.hp < e.max) { g.fillStyle = '#300'; g.fillRect(e.x - e.r, e.y - e.r - 8, e.r * 2, 3); g.fillStyle = '#f66'; g.fillRect(e.x - e.r, e.y - e.r - 8, e.r * 2 * e.hp / e.max, 3); }
  }
  for (const b of ebul) { g.fillStyle = b.col; g.beginPath(); g.arc(b.x, b.y, b.big ? 5 : 2.6, 0, 7); g.fill(); }
  for (const b of pbul) { g.fillStyle = b.col; g.beginPath(); g.arc(b.x, b.y, b.r, 0, 7); g.fill(); }
  for (const b of beams) { g.strokeStyle = b.col; g.globalAlpha = clamp(b.t / .09, 0, 1); g.lineWidth = 2.4; g.beginPath(); g.moveTo(b.x1, b.y1); g.lineTo(b.x2, b.y2); g.stroke(); g.globalAlpha = 1; }
  for (const f of fx) {
    const a = 1 - f.t / f.max;
    if (f.k === 'p') { g.globalAlpha = a; g.fillStyle = f.col; g.fillRect(f.x, f.y, f.sz, f.sz); }
    else if (f.k === 'r') { g.globalAlpha = a; g.strokeStyle = f.col; g.lineWidth = 2.5; g.beginPath(); g.arc(f.x, f.y, f.r + (f.r1 - f.r) * (1 - a), 0, 7); g.stroke(); }
    else { g.globalAlpha = Math.min(1, a * 1.6); g.fillStyle = f.col; g.font = '800 13px -apple-system, system-ui, sans-serif'; g.textAlign = 'center'; g.fillText(f.txt, f.x, f.y - 22 * (1 - a)); }
  }
  g.globalAlpha = 1; g.textAlign = 'left';
  // pointer
  if (px > -50) { ring(px, py, vacR(), vac ? '#7fe0c0' : '#9db4e8', vac ? .9 : .4); if (vac) { g.fillStyle = 'rgba(127,224,192,.12)'; g.beginPath(); g.arc(px, py, vacR(), 0, 7); g.fill(); } }
  if (hoverS >= 0 && structs[hoverS] && !menuFor) { const s = structs[hoverS], n = BT[s.t].n + '  Lv ' + s.lv + (BT[s.t].k === 'm' ? '  \u00b7 OFFENSE' : '  \u00b7 DEFENSE'); g.font = '700 12px -apple-system, system-ui, sans-serif'; const w = g.measureText(n).width + 14; g.fillStyle = 'rgba(8,14,36,.92)'; g.fillRect(s.x - w / 2, s.y - 48, w, 20); g.fillStyle = '#fff'; g.textAlign = 'center'; g.fillText(n, s.x, s.y - 34); g.textAlign = 'left'; }
  g.restore();
  hud();
}
function bar(x, y, w, h, f, col, bg) { g.fillStyle = bg; g.fillRect(x, y, w, h); g.fillStyle = col; g.fillRect(x, y, w * clamp(f, 0, 1), h); g.strokeStyle = 'rgba(255,255,255,.3)'; g.lineWidth = 1; g.strokeRect(x + .5, y + .5, w - 1, h - 1); }
function hud() {
  g.fillStyle = 'rgba(4,8,24,.72)'; g.fillRect(0, 0, W, 58);
  g.font = '800 11px -apple-system, system-ui, sans-serif'; g.fillStyle = '#8fa5d8'; g.fillText('DUST', 14, 16); g.fillText('CREDITS', 112, 16);
  g.font = '800 22px -apple-system, system-ui, sans-serif'; g.fillStyle = '#cdd6e6'; g.fillText(Math.floor(dust), 14, 42); g.fillStyle = '#ffe27a'; g.fillText(Math.floor(cred) + ' ¢', 112, 42);
  g.font = '700 10px -apple-system, system-ui, sans-serif'; g.fillStyle = '#8fa5d8'; g.fillText('stream tier ' + streamT, 14, 54);
  g.font = '800 11px -apple-system, system-ui, sans-serif'; g.fillStyle = '#8fa5d8'; g.fillText('EARTH INTEGRITY', 250, 16); g.fillText('YOUR STATION', 640, 16);
  g.textAlign = 'right'; g.fillStyle = '#fff'; g.fillText(Math.max(0, Math.ceil(earth)) + ' / ' + earthMax, 600, 16); g.fillText(Math.ceil(core.hp) + ' / ' + core.max, 800, 16); g.textAlign = 'left';
  bar(250, 24, 350, 14, earth / earthMax, '#ff6b4a', '#2a1210'); bar(640, 24, 160, 14, core.hp / core.max, core.hp / core.max > .4 ? '#59d6b0' : '#ff5b5b', '#0f2a24');
  g.font = '700 12px -apple-system, system-ui, sans-serif'; g.fillStyle = '#9db4e8';
  const warn = missionT < 6 && missionT > 0; g.fillStyle = warn && Math.floor(time * 4) % 2 ? '#ff7a7a' : '#9db4e8';
  g.fillText('Mission ' + (missionN + 1) + ' in ' + Math.ceil(missionT) + 's', 250, 52); g.fillStyle = '#9db4e8';
  g.textAlign = 'right'; g.fillText(fmtT(time) + (speed > 1 ? '  ×' + speed : ''), W - 14, 18); g.fillText('dmg ×' + mulNow().toFixed(2), W - 14, 38); g.textAlign = 'left';
  if (banner.t > 0) { g.globalAlpha = clamp(banner.t, 0, 1); g.font = '900 24px -apple-system, system-ui, sans-serif'; g.textAlign = 'center'; g.fillStyle = 'rgba(0,0,0,.5)'; g.fillText(banner.txt, SX + 1, 98); g.fillStyle = banner.col; g.fillText(banner.txt, SX, 97); g.textAlign = 'left'; g.globalAlpha = 1; }
  if (placing) { g.font = '700 13px -apple-system, system-ui, sans-serif'; g.textAlign = 'center'; g.fillStyle = '#7fe0c0'; g.fillText('Placing ' + BT[placing].n + ' - click a glowing slot (Esc / right-click cancels)', SX, 128); g.textAlign = 'left'; }
}

// ------------------------------------------------------------------ ui
const dockEls = {};
function tile(cls, html, fn, title, par) { const b = document.createElement('button'); b.type = 'button'; b.className = 'crT ' + cls; b.innerHTML = html; if (title) b.title = title; b.addEventListener('click', e => { e.stopPropagation(); fn(); refreshDock(); }); (par || $('crDock')).appendChild(b); return b; }
function grp(label, cls) { const d = document.createElement('div'); d.className = 'crG ' + cls; d.innerHTML = '<div class="crGL">' + label + '</div><div class="crGR"></div>'; $('crDock').appendChild(d); return d.querySelector('.crGR'); }
function buildDock() {
  const d = $('crDock'); d.innerHTML = '';
  let gp = grp('HAND &amp; DUST', 'hand');
  dockEls.c = tile('man', `Comet<small>C &middot; <span>${COMET.cost}</span> dust</small>`, () => manual(false), 'Assemble a comet by hand', gp);
  dockEls.a = tile('man', `Asteroid<small>V &middot; <span>${AST.cost}</span> dust</small>`, () => manual(true), 'Assemble an asteroid by hand', gp);
  dockEls.st = tile('man', 'Stream<small>T <span>0</span>/3 &middot; <span>0</span>&cent;</small>', () => upStream(), 'Upgrade the dust stream: more specks, each worth more', gp);
  gp = grp('OFFENSE &middot; damages Earth', 'off');
  ORDER.forEach((t, i) => { if (BT[t].k !== 'm') return; dockEls[t] = tile('mach', `${BT[t].s}<small>${KEYLAB(i)} &middot; <span>${BT[t].cost}</span>&cent;</small>`, () => { placing = placing === t ? null : t; closeMenu(); }, BT[t].n + ' (offense)', gp); dockEls[t].style.setProperty('--c', BT[t].col); });
  gp = grp('DEFENSE &middot; stops Earth missions', 'def');
  ORDER.forEach((t, i) => { if (BT[t].k !== 't') return; dockEls[t] = tile('twr', `${BT[t].s}<small>${KEYLAB(i)} &middot; <span>${BT[t].cost}</span>&cent;</small>`, () => { placing = placing === t ? null : t; closeMenu(); }, BT[t].n + ' (defense)', gp); dockEls[t].style.setProperty('--c', BT[t].col); });
  gp = grp('GAME', 'gm');
  dockEls.sp = tile('ctl', 'Speed<small>F &middot; <span>1&times;</span></small>', () => { speed = speed === 1 ? 2 : speed === 2 ? 3 : 1; }, '', gp);
}
function refreshDock() {
  dockEls.c.classList.toggle('off', dust < COMET.cost || cdC > 0); dockEls.a.classList.toggle('off', dust < AST.cost || cdA > 0);
  for (const t of ORDER) { dockEls[t].classList.toggle('on', placing === t); dockEls[t].classList.toggle('off', cred < BT[t].cost); }
  dockEls.sp.querySelector('span').innerHTML = speed + '&times;';
  { const sp = dockEls.st.querySelectorAll('span'); sp[0].textContent = streamT; sp[1].textContent = streamT < 3 ? streamCost() : 'MAX'; dockEls.st.classList.toggle('off', streamT >= 3 || cred < streamCost()); }
}
function showPanel(w) { for (const p of ['Start', 'Over', 'Pause', 'Warn']) $('cr' + p).classList.toggle('show', w === p); }
function closeMenu() { menuFor = null; $('crMenu').classList.remove('show'); }
function fmt1(v) { return (Math.round(v * 10) / 10).toString(); }
function describe(s) {
  const q = ST[s.t](s.lv);
  switch (s.t) {
    case 'drone': return `Pulls in a passing speck every ${fmt1(q.cd)}s within ${Math.round(q.rng)}px.`;
    case 'harv': return `Condenses ${fmt1(q.rate)} dust per second out of thin space.`;
    case 'asm': return `Spends ${q.cost} dust to build a ${fmt1(q.dmg)}-damage comet every ${fmt1(q.cyc)}s.`;
    case 'fdry': return `Spends ${q.cost} dust to build a ${fmt1(q.dmg)}-damage asteroid every ${fmt1(q.cyc)}s.`;
    case 'drv': return `Every launch deals +${Math.round(q.mul * 100)}% damage (stacks).`;
    case 'laser': return `${fmt1(q.dmg)} dmg beam every ${q.rate}s, range ${q.rng}.`;
    case 'plasma': return `${fmt1(q.dmg)} dmg splash bolt every ${q.rate}s, range ${q.rng}.`;
    case 'missile': return `${fmt1(q.dmg)} dmg homing missile every ${q.rate}s, range ${q.rng}.`;
    case 'clus': return `Spends ${q.cost} dust on a ${q.frag}-fragment salvo (${fmt1(q.dmg)} dmg each) every ${fmt1(q.cyc)}s that rakes a wide stretch of Earth.`;
    case 'emp': return `Every ${fmt1(q.cd)}s a pulse stuns Earth ships within ${q.rad}px for ${fmt1(q.stun)}s and wipes out incoming enemy fire.`;
    case 'repair': return `Heals ${fmt1(q.heal)} HP/s to structures and the station within ${q.rad}px.`;
    default: return `Cuts damage taken by structures within ${q.rad}px by ${Math.round(q.red * 100)}%.`;
  }
}
function openMenu(s) {
  menuFor = s; placing = null; renderMenu();
  const m = $('crMenu'), cr = cv.getBoundingClientRect(), sr = stage.getBoundingClientRect(), x = s === 'core' ? SX : s.x, y = s === 'core' ? SY : s.y;
  m.classList.add('show'); const mw = m.offsetWidth, mh = m.offsetHeight;
  const L = clamp(cr.left - sr.left + x * scale + 28, 4, sr.width - mw - 4), T = clamp(cr.top - sr.top + y * scale - mh / 2, 4, sr.height - mh - 4);
  m.style.left = L + 'px'; m.style.top = T + 'px';
}
function renderMenu() {
  const m = $('crMenu'), s = menuFor; if (!s) return; m.innerHTML = '';
  const add = (html, fn, cls, dis) => { const b = document.createElement('button'); b.type = 'button'; b.innerHTML = html; if (cls) b.className = cls; if (dis) b.classList.add('dis'); b.addEventListener('click', e => { e.stopPropagation(); fn(); if (menuFor === s) renderMenu(); refreshDock(); }); m.appendChild(b); };
  const head = document.createElement('div'); head.className = 'mh'; const note = document.createElement('div'); note.className = 'mn';
  if (s === 'core') {
    head.innerHTML = '<b>Alien Station</b><span>' + Math.ceil(core.hp) + '/' + core.max + ' HP</span>'; note.textContent = 'Your base. If it falls, operations are halted and you lose. Your hand vacuum radius is ' + Math.round(vacR()) + 'px.'; m.append(head, note);
    add(streamT >= 3 ? 'Dust stream maxed (tier 3)' : `Dust stream tier ${streamT + 1} <span>${streamCost()}&cent;</span>`, upStream, '', streamT >= 3 || cred < streamCost());
    if (streamT < 3) { const n3 = document.createElement('div'); n3.className = 'mn nx'; n3.textContent = 'Specks x' + STREAM[streamT + 1].rate + ' as frequent, each worth x' + STREAM[streamT + 1].val + '.'; m.appendChild(n3); }
    add(vacLv >= MAXLV ? 'Vacuum maxed' : `Bigger vacuum (Lv ${vacLv + 1}) <span>${vacCost()}&cent;</span>`, upVac, '', vacLv >= MAXLV || cred < vacCost());
    add(core.hp >= core.max - .5 ? 'Station intact' : `Repair station <span>${repCost()}&cent;</span>`, repCore, '', core.hp >= core.max - .5 || cred < repCost());
  } else {
    head.innerHTML = `<b>${BT[s.t].n}</b><span>Lv ${s.lv}</span>`; note.textContent = (BT[s.t].k === 'm' ? 'OFFENSE (helps damage Earth). ' : 'DEFENSE (fights Earth missions). ') + describe(s); m.append(head, note);
    const ns = s.lv < MAXLV ? describe({ t: s.t, lv: s.lv + 1 }) : '';
    add(s.lv >= MAXLV ? 'Max level' : `Upgrade to Lv ${s.lv + 1} <span>${upCost(s)}&cent;</span>`, () => upgrade(s), '', s.lv >= MAXLV || cred < upCost(s));
    if (ns) { const n2 = document.createElement('div'); n2.className = 'mn nx'; n2.textContent = 'Next: ' + ns; m.appendChild(n2); }
    add(`Sell <span>+${Math.round(s.spent * .6)}&cent;</span>`, () => { sell(s); closeMenu(); }, 'sell');
  }
}
function serialize() {
  const ms = new Map(); for (const e of enemies) ms.set(e.m.n, e.m); for (const q of queue) ms.set(q.m.n, q.m);
  return {
    v: 1, dk: D.key, time, dust, cred, earth, earthMax, core: { hp: core.hp, max: core.max }, missionN, missionT, vacLv, streamT, cdC, cdA, speed, stats: Object.assign({}, stats), spAcc,
    structs: structs.map(s => s && Object.assign({}, s, { beam: null })), specks: specks.map(k => ({ x: k.x, y: k.y, vx: k.vx, amp: k.amp, ph: k.ph, v: k.v, t: k.t })), rocks: rocks.map(r => Object.assign({}, r)),
    enemies: enemies.map(e => Object.assign({}, e, { m: e.m.n, tg: null })), ebul: ebul.map(b => Object.assign({}, b)), pbul: pbul.map(b => Object.assign({}, b, { home: !!b.home })),
    queue: queue.map(q => ({ d: q.d, t: q.t, m: q.m.n })), ms: [...ms.values()].map(m => ({ n: m.n, alive: m.alive, left: m.left })), scars: scars.slice(-70)
  };
}
function saveNow() { if (state !== 'play' && state !== 'pause') return; try { store.set(SAVE_KEY, JSON.stringify(serialize())); } catch (e) { /* ignore */ } }
function loadSave() { try { const o = JSON.parse(store.get(SAVE_KEY) || 'null'); return o && o.v === 1 && DIFF[o.dk] ? o : null; } catch (e) { return null; } }
function clearSave() { try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* ignore */ } }
function restore(o) {
  reset(o.dk); D = DIFF[o.dk];
  time = o.time; dust = o.dust; cred = o.cred; earth = o.earth; earthMax = o.earthMax; core.hp = o.core.hp; core.max = o.core.max; missionN = o.missionN; missionT = o.missionT; vacLv = o.vacLv; streamT = o.streamT | 0;
  cdC = o.cdC; cdA = o.cdA; speed = o.speed || 1; stats = o.stats; spAcc = o.spAcc || 0; scars = o.scars || [];
  const mm = new Map(); for (const m of o.ms) mm.set(m.n, { n: m.n, alive: m.alive, left: m.left });
  structs = SLOTS.map((_, i) => o.structs[i] ? Object.assign({}, o.structs[i], { beam: null }) : null);
  specks = o.specks.map(k => Object.assign({ tgt: null }, k)); rocks = o.rocks; ebul = o.ebul;
  enemies = o.enemies.map(e => Object.assign({}, e, { m: mm.get(e.m), tg: null }));
  queue = o.queue.map(q => ({ d: q.d, t: q.t, m: mm.get(q.m) }));
  pbul = o.pbul.map(b => Object.assign({}, b, { home: b.home ? nearestEnemy(b.x, b.y, 400) : null }));
  fx = []; beams = []; banner = { t: 3, txt: 'Contract resumed', col: '#9be06a' };
}
function pause() { if (state !== 'play') return; saveNow(); state = 'pause'; vac = false; closeMenu(); placing = null; showPanel('Pause'); }
function resume() { if (state !== 'pause') return; state = 'play'; showPanel(null); last = performance.now(); }
function begin() { state = 'play'; showPanel(null); root.classList.add('playing'); refreshDock(); last = performance.now(); lastSave = performance.now(); resize(); }
function start(dk) { clearSave(); reset(dk); state = 'play'; showPanel(null); root.classList.add('playing'); refreshDock(); last = performance.now(); resize(); }
function continueRun() { const o = loadSave(); if (!o) return; restore(o); begin(); pause(); }
function requestNew() {
  const o = loadSave(); if (!o) { start(D.key); return; }
  $('crWarnMsg').textContent = 'A saved ' + DIFF[o.dk].name + ' contract (' + fmtT(o.time) + ', mission ' + (o.missionN + 1) + ') will be erased if you start a new one.'; showPanel('Warn');
}
function openStart() { refreshPick(); showPanel('Start'); root.classList.remove('playing'); }
function refreshPick() { const sv = loadSave(); $('crContinue').style.display = sv ? '' : 'none'; $('crPlay').classList.toggle('primary', !sv); $('crSaveInfo').textContent = sv ? 'Saved contract: ' + DIFF[sv.dk].name + ' \u00b7 ' + fmtT(sv.time) + ' \u00b7 mission ' + (sv.missionN + 1) + ' \u00b7 Earth ' + Math.max(0, Math.round(sv.earth / sv.earthMax * 100)) + '%' : ''; for (const b of document.querySelectorAll('.crDiff')) b.classList.toggle('on', b.dataset.diff === D.key); $('crDiffDesc').textContent = D.desc; const t = parseFloat(store.get('cc.best.' + D.key) || '0'); $('crBest').textContent = t ? 'Fastest Earth destruction on ' + D.name + ': ' + fmtT(t) : 'No Earth destroyed on ' + D.name + ' yet.'; }
function open() {
  active = true; state = 'title'; root.classList.remove('playing'); resize(); speed = 1;
  openStart();
  cancelAnimationFrame(raf); last = performance.now(); raf = requestAnimationFrame(frame);
}
function exit() {
  saveNow(); active = false; state = 'title'; vac = false; cancelAnimationFrame(raf); showPanel(null); root.classList.remove('playing'); closeMenu(); placing = null;
  document.body.classList.remove('cc'); document.body.classList.add('home');
  try { $('cardMore').focus(); } catch (e) { /* ignore */ }
}
function resize() {
  const w = stage.clientWidth, h = stage.clientHeight; if (!w || !h) return;
  scale = Math.min(w / W, h / H); dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.style.width = W * scale + 'px'; cv.style.height = H * scale + 'px'; cv.width = Math.round(W * scale * dpr); cv.height = Math.round(H * scale * dpr);
}
function frame(now) {
  if (!active) return;
  const dt = Math.min(.05, (now - last) / 1000); last = now;
  if (state === 'play') { for (let i = 0; i < speed; i++) step(dt); if (now - lastSave > 5000) { lastSave = now; saveNow(); } dockT -= dt; if (dockT <= 0) { dockT = .15; refreshDock(); if (menuFor) renderMenu(); } }
  draw(); raf = requestAnimationFrame(frame);
}
function pt(e) { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H }; }
function nearSlot(p, r) { let b = -1, bd = r; for (let i = 0; i < SLOTS.length; i++) { const d = dist(p.x, p.y, SLOTS[i].x, SLOTS[i].y); if (d < bd) { bd = d; b = i; } } return b; }
cv.addEventListener('contextmenu', e => { e.preventDefault(); placing = null; closeMenu(); });
cv.addEventListener('pointerdown', e => {
  if (state !== 'play' || e.button === 2) return; e.preventDefault(); try { cv.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
  const p = pt(e); px = p.x; py = p.y; vacPt.x = p.x; vacPt.y = p.y; const wasMenu = !!menuFor; closeMenu();
  const i = nearSlot(p, 30);
  if (placing) { if (i >= 0 && !structs[i]) { build(i, placing); if (!canBuild(placing)) placing = null; refreshDock(); } else if (i >= 0 && structs[i]) { placing = null; openMenu(structs[i]); } return; }
  if (i >= 0 && structs[i]) { openMenu(structs[i]); return; }
  if (dist(p.x, p.y, SX, SY) < 36) { openMenu('core'); return; }
  if (wasMenu) return;
  vac = true;
});
cv.addEventListener('pointermove', e => { const p = pt(e); px = p.x; py = p.y; vacPt.x = p.x; vacPt.y = p.y; hoverS = nearSlot(p, 26); });
for (const ev of ['pointerup', 'pointercancel']) cv.addEventListener(ev, () => { vac = false; });
cv.addEventListener('pointerleave', () => { vac = false; px = py = -99; hoverS = -1; });
window.addEventListener('keydown', e => {
  if (!active) return;
  if ($('crWarn').classList.contains('show')) { if (e.code === 'Escape') showPanel('Start'); return; }
  if (e.code === 'Escape') { if (placing || menuFor) { placing = null; closeMenu(); } else if (state === 'play') pause(); else exit(); return; }
  if (state === 'pause') { if (e.code === 'KeyP') resume(); return; }
  if (state !== 'play') return;
  if (e.code === 'KeyC' || e.code === 'Space') { e.preventDefault(); manual(false); }
  else if (e.code === 'KeyV') manual(true);
  else if (e.code === 'KeyP') pause();
  else if (e.code === 'KeyF') speed = speed === 1 ? 2 : speed === 2 ? 3 : 1;
  else if (/^Digit\d$/.test(e.code) || e.code === 'Minus' || e.code === 'Equal') { const n = e.code === 'Minus' ? 10 : e.code === 'Equal' ? 11 : (+e.code.slice(5) + 9) % 10; if (ORDER[n]) { placing = placing === ORDER[n] ? null : ORDER[n]; closeMenu(); } }
  refreshDock();
});
document.addEventListener('visibilitychange', () => { if (active && document.hidden) pause(); });
window.addEventListener('resize', () => { if (active) resize(); });
if (window.ResizeObserver) new ResizeObserver(() => { if (active) resize(); }).observe(stage);
for (const b of document.querySelectorAll('.crDiff')) b.addEventListener('click', () => { D = DIFF[b.dataset.diff]; refreshPick(); });
$('crPlay').addEventListener('click', requestNew);
$('crContinue').addEventListener('click', continueRun);
$('crWarnGo').addEventListener('click', () => start(D.key));
$('crWarnNo').addEventListener('click', () => { showPanel('Start'); });
$('crAgain').addEventListener('click', () => start(D.key));
$('crExitBtn').addEventListener('click', e => { e.stopPropagation(); exit(); });
$('crPauseBtn').addEventListener('click', e => { e.stopPropagation(); pause(); });
window.addEventListener('pagehide', () => { if (active) saveNow(); });
$('crResume').addEventListener('click', resume);
for (const id of ['crStartMenu', 'crPauseMenu', 'crOverMenu']) $(id).addEventListener('click', e => { e.stopPropagation(); exit(); });
reset(D.key);
buildDock();

const api = {
  open, exit, start, step, state: () => ({ state, t: time, dust, cred, earth, earthMax, core: core && core.hp, mission: missionN, enemies: enemies.length, specks: specks.length, rocks: rocks.length, stats, mul: mulNow(), vacLv, stream: streamT }),
  serialize, restore, saveNow, loadSave, continueRun, upStream, begin, build, upgrade, manual, sell, structs: () => structs, collectAll() { for (const s of specks) collect(s); specks = specks.filter(s => !s.dead); }, setCred(v) { cred = v; }, setDust(v) { dust = v; },
  collectFrac(f) { for (const s of specks) if (Math.random() < f) collect(s); specks = specks.filter(s => !s.dead); }, upCost, repCore, upVac, repCore, D: () => D, ST, BT, ORDER, enemiesList: () => enemies, startMission, pause, resume, canBuild
};
return api;
})();

document.getElementById('cardCraft').addEventListener('click', () => {
  document.getElementById('moreList').classList.remove('open');
  document.body.classList.remove('home'); document.body.classList.add('cc');
  CR.open();
});
