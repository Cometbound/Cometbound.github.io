/* =====================================================================================
 *  FRONTLINE  v1.2.2  -  turn-based strategy on a flowing frontline (ported from the Java original)
 *
 *  The frontline is the zero-contour of an influence field summed from every unit and every owned structure,
 *  recomputed every frame from the units' rendered positions. Supply flows only through friendly-controlled ground,
 *  so encircling an enemy cuts their supply and they bleed strength.
 * ===================================================================================== */
const FL = (() => {
'use strict';
// ------------------------------------------------------------------ data
const W = 46, H = 30, RES = 3, P = 0, B = 1, BIG = 1 << 28;
const AIR_COST = 15, DEPOT_COST = 12;
const AIR_DMG = 40, AIR_SPLASH1 = 16, AIR_SPLASH2 = 8;           // airstrike: centre / adjacent tiles / two tiles away
const EXCH_MAN = 10, EXCH_IND = 6, EXCH_MAX = 3;                 // trade 10 manpower for 6 industry, at most 3 times per turn
const HEAL_BASE = 10;                                            // HP restored by the Heal order (+5 if the unit did not move, +5 in a friendly HQ / city); costs 1 manpower per 4 HP
const PARA_COST = [22, 10], PARA_ROUND = 6, PARA_HP = 80, PARA_CD = 6, PARA_DEPTH = 1.0, PARA_HQ_SAFE = 6;   // paratroopers: industry / manpower, first usable in round 6, landing HP, cooldown (turns), how far behind the front (control strength) a drop must be
const EVAL_N = 13, EVAL_W = [1.66, 0.9, 1.04, 0.86, 0.27, 0.06, 1.3, 0.87, 0, 0.41, 0.79, 0.45, 0.55];   // logistic weights fitted on 133 decided bot-vs-bot games (5-fold CV log-loss 0.2725). The stockpile counts inside the army term, so its own weight is 0.
const EVAL_GROUP = [0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 2, 6], EVAL_GROUP_N = 9;          // which sidebar chip each feature feeds
const FORT_COST = [15, 25];                                      // industry to raise a city to fortification level 1 / 2 (each level delays an enemy capture by one round)
const DIFF = ['Easy', 'Medium', 'Hard', 'Impossible'];
const TECH = ['Firepower', 'Fortification', 'Logistics'];
const TECH_DESC = ['+12% attack / level', '+12% defence / level', '+3 supply range, less attrition'];
const SIDE_COL = ['#4084ec', '#e04c42'];
const DX8 = [-1, 0, 1, -1, 1, -1, 0, 1], DY8 = [-1, -1, -1, 0, 0, 1, 1, 1], DX4 = [1, -1, 0, 0], DY4 = [0, 0, 1, -1];
const inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
const cheb = (a, b, c, d) => Math.max(Math.abs(a - c), Math.abs(b - d));
const hpf = hp => 0.4 + 0.6 * hp / 100;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const kern = d2 => (d2 < 150 ? Math.exp(-d2 / 9.5) : 0) + 0.22 / (1 + d2 / 25);

const TERR = {
  PLAIN: { id: 0, label: 'Plains', cost: 1, def: 1.0 }, FOREST: { id: 1, label: 'Forest', cost: 2, def: 1.3 }, HILL: { id: 2, label: 'Hills', cost: 2, def: 1.45 },
  MOUNTAIN: { id: 3, label: 'Mountains', cost: 99, def: 1.7 }, WATER: { id: 4, label: 'Water', cost: 99, def: 1.0 },
};
for (const k in TERR) TERR[k].passable = TERR[k].cost < 50;
const mkU = (o, label, ind, man, mp, atk, def, range, infl) => ({ o, label, ind, man, mp, atk, def, range, infl });
const UT = { INF: mkU(0, 'Infantry', 8, 10, 2, 10, 12, 1, 1.0), ARMOR: mkU(1, 'Armor', 18, 6, 4, 18, 9, 1, 1.1), ART: mkU(2, 'Artillery', 14, 6, 2, 15, 4, 3, 0.8), RECON: mkU(3, 'Recon', 6, 4, 5, 6, 6, 1, 0.7) };
const UTYPES = [UT.INF, UT.ARMOR, UT.ART, UT.RECON];
// cap = HP the capturing unit loses when it takes the structure, so even undefended ones are not free
const NT = { HQ: { label: 'Headquarters', ind: 5, man: 4, range: 22, infl: 1.6, cap: 0 }, CITY: { label: 'City', ind: 2, man: 3, range: 14, infl: 1.0, cap: 7 }, FACTORY: { label: 'Factory', ind: 5, man: 1, range: 0, infl: 0.8, cap: 8 }, DEPOT: { label: 'Depot', ind: 0, man: 0, range: 12, infl: 0.5, cap: 4 } };
const WX = {
  CLEAR: { label: 'Clear', atk: 1, air: 1, pen: () => 0 },
  RAIN: { label: 'Rain (armor -1 MP, air -50%)', atk: 0.9, air: 0.5, pen: t => t === UT.ARMOR ? 1 : 0 },
  SNOW: { label: 'Snow (all -1 MP, air -30%)', atk: 0.85, air: 0.7, pen: () => 1 },
};

const NT_KEYS = Object.keys(NT), WX_KEYS = Object.keys(WX), TERR_BY_ID = Object.values(TERR).sort((a, b) => a.id - b.id);

class PQ {                                                                  // small binary heap
  constructor(less) { this.a = []; this.less = less; }
  get size() { return this.a.length; }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (!this.less(a[i], a[p])) break; [a[i], a[p]] = [a[p], a[i]]; i = p; } }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && this.less(a[l], a[m])) m = l; if (r < a.length && this.less(a[r], a[m])) m = r; if (m === i) break; [a[i], a[m]] = [a[m], a[i]]; i = m; } }
    return top;
  }
}
const grid2 = (fill) => Array.from({ length: W }, () => new Array(H).fill(fill));

class Unit {
  constructor(t, side, x, y) { this.t = t; this.side = side; this.x = x; this.y = y; this.hp = 100; this.mp = 0; this.entr = 0; this.rx = x + .5; this.ry = y + .5; this.vhp = 100; this.vis = 0; this.moved = this.attacked = this.fresh = this.dead = false; }
}
class Node { constructor(t, x, y, owner) { this.t = t; this.x = x; this.y = y; this.owner = owner; this.vp = owner === P ? 1 : 0; this.ve = owner === B ? 1 : 0; this.fort = 0; this.contest = 0; this.cBy = -1; } }

// ------------------------------------------------------------------ game model
class Game {
  constructor(seed, diff, duo, sv) {
    this.rng = { s: seed >>> 0 };                                                   // mulberry32; its state is saved so a restored game plays out identically
    this.rnd = () => { let t = (this.rng.s = (this.rng.s + 0x6D2B79F5) | 0); t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    this.diff = diff; this.duo = !!duo;
    this.ter = grid2(TERR.PLAIN); this.grid = grid2(null);
    this.units = []; this.ghosts = []; this.nodes = [];
    this.ind = [0, 0]; this.man = [0, 0]; this.airCd = [0, 0]; this.paraCd = [0, 0]; this.exch = [0, 0]; this.tech = [[0, 0, 0], [0, 0, 0]]; this.incMul = [1, 1];
    this.ctl = Array.from({ length: W }, () => new Float64Array(H));
    this.sup = [0, 1].map(() => Array.from({ length: W }, () => new Uint8Array(H)));
    this.wx = WX.CLEAR; this.round = 1; this.turn = P; this.winner = -1; this.endReason = '';
    this.logs = []; this.fx = []; this.fxOn = true; this.sfx = null;
    if (sv) { this.load(sv); return; }
    this.genMap(); this.setup(); this.recompute();
    this.say(this.duo ? 'Round 1 begins. Blue (Player 1) moves first. Capture the other HQ, or cut their supply.' : 'Round 1 begins. Capture the enemy HQ - or cut their supply and starve them out.');
    this.startTurn(P);
  }
  sn(s) { return this.duo ? (s === P ? 'Blue' : 'Red') : (s === P ? 'You' : 'Enemy'); }      // "You" / "Enemy"  or  "Blue" / "Red"
  pn(s) { return this.duo ? (s === P ? 'Blue' : 'Red') : (s === P ? 'Your' : 'Enemy'); }     // possessive form: "Your" / "Enemy"
  say(s) { this.logs.push(s); }
  fire(name, a, b, c, d) { if (this.sfx) this.sfx(name, a, b, c, d); }                         // sound-effect hook (set by the UI)
  serialize() {
    return {
      v: 1, diff: this.diff, duo: this.duo, rng: this.rng.s, round: this.round, turn: this.turn, winner: this.winner, endReason: this.endReason, wx: WX_KEYS.find(k => WX[k] === this.wx),
      ter: this.ter.map(col => col.map(t => t.id)), ind: this.ind.slice(), man: this.man.slice(), airCd: this.airCd.slice(), paraCd: this.paraCd.slice(), exch: this.exch.slice(), tech: this.tech.map(a => a.slice()), incMul: this.incMul.slice(),
      units: this.units.map(u => ({ t: u.t.o, side: u.side, x: u.x, y: u.y, hp: u.hp, mp: u.mp, entr: u.entr, moved: u.moved, attacked: u.attacked, fresh: u.fresh })),
      nodes: this.nodes.map(n => ({ t: NT_KEYS.find(k => NT[k] === n.t), x: n.x, y: n.y, owner: n.owner, fort: n.fort, contest: n.contest, cBy: n.cBy })), logs: this.logs.slice(-40),
    };
  }
  load(sv) {
    this.round = sv.round; this.turn = sv.turn; this.winner = sv.winner; this.endReason = sv.endReason || ''; this.wx = WX[sv.wx] || WX.CLEAR;
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) this.ter[x][y] = TERR_BY_ID[sv.ter[x][y]] || TERR.PLAIN;
    this.ind = sv.ind.slice(); this.man = sv.man.slice(); this.airCd = sv.airCd.slice(); this.paraCd = (sv.paraCd || [0, 0]).slice(); this.exch = (sv.exch || [0, 0]).slice(); this.tech = sv.tech.map(a => a.slice()); this.incMul = sv.incMul.slice();
    for (const o of sv.units) { const u = new Unit(UTYPES[o.t], o.side, o.x, o.y); u.hp = u.vhp = o.hp; u.mp = o.mp; u.entr = o.entr; u.moved = o.moved; u.attacked = o.attacked; u.fresh = o.fresh; this.addUnit(u, 1); }
    for (const o of sv.nodes) { const nd = new Node(NT[o.t], o.x, o.y, o.owner); nd.fort = o.fort | 0; nd.contest = o.contest | 0; nd.cBy = o.cBy === undefined ? -1 : o.cBy; this.nodes.push(nd); }
    this.logs = (sv.logs || []).slice(); this.say('--- Game restored ---');
    this.recompute();
  }
  ri(n) { return Math.floor(this.rnd() * n); }

  // ---- map generation (point-symmetric so both sides are fair)
  noise() {
    const out = Array.from({ length: W }, () => new Array(H).fill(0));
    for (let oct = 0; oct < 2; oct++) {
      const sc = oct === 0 ? 6.0 : 3.0, amp = oct === 0 ? 1 : 0.5, gw = Math.floor(W / sc) + 3, gh = Math.floor(H / sc) + 3;
      const g = Array.from({ length: gw }, () => Array.from({ length: gh }, () => this.rnd()));
      for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
        const fx = x / sc, fy = y / sc, ix = Math.floor(fx), iy = Math.floor(fy);
        let tx = fx - ix, ty = fy - iy; tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
        const a = g[ix][iy] * (1 - tx) + g[ix + 1][iy] * tx, b = g[ix][iy + 1] * (1 - tx) + g[ix + 1][iy + 1] * tx;
        out[x][y] += amp * (a * (1 - ty) + b * ty);
      }
    }
    return out;
  }
  genMap() {
    const el = this.noise(), mo = this.noise(), ev = [], mv = [];
    for (let x = 0; x < W / 2; x++) for (let y = 0; y < H; y++) { ev.push(el[x][y]); mv.push(mo[x][y]); }
    ev.sort((a, b) => a - b); mv.sort((a, b) => a - b);
    const wT = ev[Math.floor(ev.length * 0.07)], mT = ev[Math.floor(ev.length * 0.93)], hT = ev[Math.floor(ev.length * 0.78)], fT = mv[Math.floor(mv.length * 0.78)];
    for (let x = 0; x < W / 2; x++) for (let y = 0; y < H; y++) {
      const t = el[x][y] <= wT ? TERR.WATER : el[x][y] >= mT ? TERR.MOUNTAIN : el[x][y] >= hT ? TERR.HILL : mo[x][y] >= fT ? TERR.FOREST : TERR.PLAIN;
      this.ter[x][y] = t; this.ter[W - 1 - x][H - 1 - y] = t;
    }
    for (const r of [3, 9, H / 2 - 1, H - 10, H - 4]) for (let x = W / 2 - 3; x < W / 2 + 3; x++) { this.ter[x][r] = TERR.PLAIN; this.ter[x][H - 1 - r] = TERR.PLAIN; }
  }
  plain(cx, cy, r) { for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) if (inb(x, y)) this.ter[x][y] = TERR.PLAIN; }
  pair(t, xmin, xmax, owner) {
    for (let tries = 0; tries < 200; tries++) {
      const x = xmin + this.ri(xmax - xmin + 1), y = 2 + this.ri(H - 4); let ok = true;
      for (const n of this.nodes) if (cheb(n.x, n.y, x, y) < 5 || cheb(n.x, n.y, W - 1 - x, H - 1 - y) < 5) ok = false;
      if (cheb(x, y, W - 1 - x, H - 1 - y) < 5) ok = false;
      if (!ok) continue;
      this.plain(x, y, 1); this.plain(W - 1 - x, H - 1 - y, 1);
      this.nodes.push(new Node(t, x, y, owner)); this.nodes.push(new Node(t, W - 1 - x, H - 1 - y, owner < 0 ? -1 : 1 - owner));
      return;
    }
  }
  connected(sx, sy, tx, ty) {
    const seen = grid2(false), q = [[sx, sy]]; seen[sx][sy] = true;
    for (let h = 0; h < q.length; h++) {
      const c = q[h]; if (c[0] === tx && c[1] === ty) return true;
      for (let k = 0; k < 8; k++) { const nx = c[0] + DX8[k], ny = c[1] + DY8[k]; if (inb(nx, ny) && !seen[nx][ny] && this.ter[nx][ny].passable) { seen[nx][ny] = true; q.push([nx, ny]); } }
    }
    return false;
  }
  setup() {
    const hy = H / 2;
    this.plain(3, hy, 2); this.plain(W - 4, H - 1 - hy, 2);
    this.nodes.push(new Node(NT.HQ, 3, hy, P)); this.nodes.push(new Node(NT.HQ, W - 4, H - 1 - hy, B));
    this.pair(NT.CITY, 7, 12, P); this.pair(NT.CITY, 8, 14, P); this.pair(NT.FACTORY, 6, 13, P);
    this.pair(NT.CITY, 16, 20, -1); this.pair(NT.FACTORY, 16, 21, -1); this.pair(NT.CITY, 14, 21, -1);
    if (!this.connected(3, hy, W - 4, H - 1 - hy)) for (let x = 3; x < W - 3; x++) this.ter[x][hy] = TERR.PLAIN;
    const order = [UT.INF, UT.INF, UT.ARMOR, UT.INF, UT.INF, UT.ART, UT.INF, UT.ARMOR, UT.INF, UT.ART, UT.RECON], cand = [];
    for (let x = 0; x < W / 2; x++) for (let y = 0; y < H; y++) if (this.ter[x][y].passable && !this.nodeAt(x, y)) cand.push([x, y]);
    cand.sort((a, b) => Math.hypot(a[0] - 7, a[1] - hy) - Math.hypot(b[0] - 7, b[1] - hy));
    for (let i = 0; i < order.length; i++) { const c = cand[i]; this.addUnit(new Unit(order[i], P, c[0], c[1]), 1); this.addUnit(new Unit(order[i], B, W - 1 - c[0], H - 1 - c[1]), 1); }
    this.ind[P] = this.ind[B] = 45; this.man[P] = this.man[B] = 35;
  }
  addUnit(u, vis) { u.vis = vis; this.units.push(u); this.grid[u.x][u.y] = u; }
  nodeAt(x, y) { for (const n of this.nodes) if (n.x === x && n.y === y) return n; return null; }
  count(side) { let c = 0; for (const u of this.units) if (u.side === side) c++; return c; }
  // ---- position evaluation (the "eval bar"): antisymmetric features (Blue minus Red) combined by a logistic model fitted on bot-vs-bot games.
  // The army term counts the units on the board AND the units each side could still put down with its stockpile (discounted, because they cannot act yet).
  evalFeatures() {
    const f = new Array(EVAL_N).fill(0), A = [0, 0], D = [0, 0], val = [0, 0], cut = [0, 0], N = [0, 0], depth = [0, 0], pr = [0, 0], hq = [null, null], pu = [0, 0], I = [0, 0], R = [0, 0];
    for (const n of this.nodes) if (n.t === NT.HQ) hq[n.vp ? P : B] = n;
    for (const u of this.units) {                                                   // Lanchester-style strength: sqrt(attack x durability), adjusted for HP, terrain, tech and supply
      const s = u.side, h = hpf(u.hp), su = this.sup[s][u.x][u.y] ? 1 : 0.7, v = (u.t.ind + u.t.man * 0.6) * h;
      A[s] += u.t.atk * h * (1 + 0.12 * this.tech[s][0]) * su;
      D[s] += (u.t.def * h * (0.6 + 0.4 * this.ter[u.x][u.y].def) * (1 + 0.12 * this.tech[s][1]) + 4 * h) * su;
      val[s] += v; if (!this.sup[s][u.x][u.y]) cut[s] += v;
      for (let k = 0; k < 2; k++) if (hq[k] && u.side !== k && cheb(u.x, u.y, hq[k].x, hq[k].y) <= 7) pr[k] += u.t.atk * h;     // enemy firepower close to HQ k
    }
    for (let s = 0; s < 2; s++) {
      pu[s] = Math.min(this.ind[s] / 13, this.man[s] / 7);                           // units the stockpile can still buy
      A[s] += 0.55 * pu[s] * 12 * (1 + 0.12 * this.tech[s][0]); D[s] += 0.55 * pu[s] * (9 * 0.8 + 4) * (1 + 0.12 * this.tech[s][1]);
      const inc = this.income(s); I[s] = inc[0] + 0.6 * inc[1]; R[s] = this.ind[s] + 0.6 * this.man[s];
    }
    f[0] = clamp(Math.log(Math.sqrt((A[0] + 1) * (D[0] + 1)) / Math.sqrt((A[1] + 1) * (D[1] + 1))), -2.5, 2.5);   // 0: army on the board + reserves
    f[1] = (I[0] - I[1]) / (Math.abs(I[0]) + Math.abs(I[1]) + 8);                    // 1: income per turn
    let pc = 0, bc = 0; for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (this.ter[x][y].passable) { if (this.ctl[x][y] > 0) pc++; else bc++; }
    f[2] = (pc - bc) / (pc + bc);                                                    // 2: land under control
    for (const n of this.nodes) if (n.owner >= 0 && n.t !== NT.HQ) { const w = (n.t === NT.CITY ? 3 : n.t === NT.FACTORY ? 4 : 1.5) * (this.sup[n.owner][n.x][n.y] ? 1 : 0.5) * (1 + 0.15 * n.fort); N[n.owner] += w; }
    f[3] = (N[0] - N[1]) / (N[0] + N[1] + 4);                                        // 3: cities, factories and depots
    f[4] = (pr[1] - pr[0]) / (pr[0] + pr[1] + 8);                                    // 4: pressure on each HQ (positive = Red's HQ is under more pressure)
    f[5] = (cut[1] - cut[0]) / (val[0] + val[1] + 10);                               // 5: cut-off (unsupplied) units
    for (let k = 0; k < 2; k++) if (hq[k]) { let d = 24; for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (this.ter[x][y].passable && this.ctl[x][y] * (k === P ? 1 : -1) < 0) d = Math.min(d, cheb(x, y, hq[k].x, hq[k].y)); depth[k] = d; }
    f[6] = (depth[0] - depth[1]) / (depth[0] + depth[1] + 4);                        // 6: how far the front is from each HQ (a deep cushion is good)
    const T = [0, 0]; for (let s = 0; s < 2; s++) T[s] = this.tech[s][0] + this.tech[s][1] + this.tech[s][2];
    f[7] = (T[0] - T[1]) / (T[0] + T[1] + 3);                                        // 7: research
    f[8] = (R[0] - R[1]) / (Math.abs(R[0]) + Math.abs(R[1]) + 30);                   // 8: stockpile
    const nU = [this.count(P) + pu[0], this.count(B) + pu[1]]; f[9] = (nU[0] - nU[1]) / (nU[0] + nU[1] + 2);   // 9: unit count including what the stockpile buys
    const ph = Math.min(1, this.round / 25); f[10] = f[0] * ph; f[11] = f[2] * ph; f[12] = f[6] * ph;   // 10-12: army, land and depth matter more as the game goes on
    return f;
  }
  evaluate() {
    const f = this.evalFeatures(), w = EVAL_W, parts = f.map((v, i) => v * w[i]); let raw = parts.reduce((a, b) => a + b, 0);
    const groups = new Array(EVAL_GROUP_N).fill(0); parts.forEach((v, i) => { groups[EVAL_GROUP[i]] += v; });
    if (this.winner >= 0) raw = this.winner === P ? 9 : -9;
    return { raw, p: 1 / (1 + Math.exp(-raw)), f, parts: groups };
  }

  // ---- influence field / control / supply
  fieldL(px, py) {
    let f = 0;
    for (const u of this.units) { const dx = px - (u.x + .5), dy = py - (u.y + .5); f += (u.side === P ? 1 : -1) * u.t.infl * (0.35 + 0.65 * u.hp / 100) * kern(dx * dx + dy * dy); }
    for (const n of this.nodes) if (n.owner >= 0) { const dx = px - (n.x + .5), dy = py - (n.y + .5); f += (n.owner === P ? 1 : -1) * n.t.infl * kern(dx * dx + dy * dy); }
    return f;
  }
  recompute() {
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) this.ctl[x][y] = this.fieldL(x + .5, y + .5);
    this.supply(P); this.supply(B);
  }
  zoc(x, y, side) {
    for (let k = 0; k < 8; k++) { const nx = x + DX8[k], ny = y + DY8[k]; if (inb(nx, ny) && this.grid[nx][ny] && this.grid[nx][ny].side !== side) return true; }
    return false;
  }
  friendlyTile(x, y, s) {
    const o = this.grid[x][y];
    if (o) return o.side === s;
    if (this.ctl[x][y] * (s === P ? 1 : -1) <= 0) return false;
    return !this.zoc(x, y, s);
  }
  supply(s) {
    const r = this.sup[s]; for (const row of r) row.fill(0);
    const rem = grid2(-1), pq = new PQ((a, b) => a[2] > b[2]);
    for (const n of this.nodes) if (n.owner === s && n.t.range > 0) {
      const o = this.grid[n.x][n.y]; if (o && o.side !== s) continue;
      const rg = n.t.range + 3 * this.tech[s][2];
      if (rg > rem[n.x][n.y]) { rem[n.x][n.y] = rg; pq.push([n.x, n.y, rg]); }
    }
    while (pq.size) {
      const c = pq.pop(); if (c[2] < rem[c[0]][c[1]]) continue;
      r[c[0]][c[1]] = 1; if (c[2] === 0) continue;
      for (let k = 0; k < 4; k++) {
        const nx = c[0] + DX4[k], ny = c[1] + DY4[k];
        if (!inb(nx, ny) || !this.ter[nx][ny].passable || rem[nx][ny] >= c[2] - 1 || !this.friendlyTile(nx, ny, s)) continue;
        rem[nx][ny] = c[2] - 1; pq.push([nx, ny, c[2] - 1]);
      }
    }
  }
  distMap(src) {
    const d = grid2(1e9), pq = new PQ((a, b) => a[2] < b[2]);
    for (const s of src) { const x = s[0] | 0, y = s[1] | 0; if (s[2] < d[x][y]) { d[x][y] = s[2]; pq.push([x, y, s[2]]); } }
    while (pq.size) {
      const c = pq.pop(), x = c[0], y = c[1]; if (c[2] > d[x][y]) continue;
      for (let k = 0; k < 8; k++) {
        const nx = x + DX8[k], ny = y + DY8[k]; if (!inb(nx, ny) || !this.ter[nx][ny].passable) continue;
        const nd = c[2] + this.ter[nx][ny].cost;
        if (nd < d[nx][ny]) { d[nx][ny] = nd; pq.push([nx, ny, nd]); }
      }
    }
    return d;
  }

  // ---- movement
  tcost(u, t) { let c = t.cost; if ((u.t === UT.ARMOR || u.t === UT.RECON) && (t === TERR.FOREST || t === TERR.HILL)) c++; return c; }
  reach(u) {
    const best = grid2(BIG), pq = new PQ((a, b) => a[2] < b[2]);
    best[u.x][u.y] = 0; pq.push([u.x, u.y, 0]);
    while (pq.size) {
      const c = pq.pop(); if (c[2] > best[c[0]][c[1]]) continue;
      const start = c[0] === u.x && c[1] === u.y;
      if (!start && this.zoc(c[0], c[1], u.side)) continue;
      for (let k = 0; k < 8; k++) {
        const nx = c[0] + DX8[k], ny = c[1] + DY8[k];
        if (!inb(nx, ny) || !this.ter[nx][ny].passable) continue;
        const o = this.grid[nx][ny]; if (o && o.side !== u.side) continue;
        let nc = c[2] + this.tcost(u, this.ter[nx][ny]);
        if (nc > u.mp) { if (start && !u.moved && u.mp > 0) nc = u.mp; else continue; }
        if (nc < best[nx][ny]) { best[nx][ny] = nc; pq.push([nx, ny, nc]); }
      }
    }
    return best;
  }
  relocate(u, x, y) {
    this.grid[u.x][u.y] = null; u.x = x; u.y = y; this.grid[x][y] = u;
    const n = this.nodeAt(x, y);
    if (n && n.owner !== u.side) {
      if (n.owner >= 0 && n.fort > 0 && n.t !== NT.HQ) {                              // fortified: the unit must hold the city for 'fort' more rounds
        if (!(n.contest > 0 && n.cBy === u.side)) {
          n.contest = n.fort; n.cBy = u.side;
          this.say(this.pn(u.side) + ' ' + u.t.label + ' entered the fortified ' + n.t.label + ' (level ' + n.fort + '): CONTESTED, it falls in ' + n.contest + ' round' + (n.contest > 1 ? 's' : '') + ' if the unit holds.');
          this.addFx(0, x + .5, y - .1, 0, 0, 'CONTESTED ' + n.contest, '#ff9d2e', 70); this.fire('contest', n, u.side);
        }
      } else this.captureNode(n, u);
    }
  }
  captureNode(n, u) {
    n.owner = u.side; n.fort = 0; n.contest = 0; n.cBy = -1;                          // taking a structure also destroys its fortification
    const cost = Math.min(n.t.cap, Math.max(0, u.hp - 1));                           // taking a structure costs HP (never fatal), even if nobody defends it
    if (cost > 0) u.hp -= cost;
    this.say(this.sn(u.side) + ' captured the ' + n.t.label + (cost > 0 ? ' (' + this.pn(u.side).toLowerCase() + ' ' + u.t.label + ' lost ' + cost + ' HP).' : '.'));
    this.addFx(0, n.x + .5, n.y - .1, 0, 0, 'Captured!' + (cost > 0 ? ' -' + cost : ''), SIDE_COL[u.side], 60); this.fire('capture', n, u.side);
    if (n.t === NT.HQ) { this.winner = u.side; this.endReason = this.duo ? (u.side === P ? 'Blue' : 'Red') + ' captured the ' + (u.side === P ? 'Red' : 'Blue') + ' headquarters.' : (u.side === P ? 'You captured the enemy headquarters.' : 'The enemy captured your headquarters.'); }
  }
  contestCheck() {                                                                   // a contest only lasts while the capturing unit stays alive on the city
    for (const n of this.nodes) if (n.contest > 0) {
      const o = this.grid[n.x][n.y];
      if (!o || o.side !== n.cBy) { n.contest = 0; n.cBy = -1; this.say('The attack on the ' + n.t.label + ' was broken. The fortification holds.'); }
    }
  }
  // ---- fortifying cities
  fortReason(s, n) {                                                                 // '' when the city can be fortified now, otherwise the reason it cannot
    if (!n || n.t !== NT.CITY) return 'Only cities can be fortified.';
    if (n.owner !== s) return 'You can only fortify your own cities.';
    if (n.fort >= 2) return 'This city is already fully fortified (level 2).';
    const o = this.grid[n.x][n.y];
    if (n.contest > 0 || (o && o.side !== s)) return 'An enemy unit is inside this city.';
    if (this.ctl[n.x][n.y] * (s === P ? 1 : -1) <= 0) return 'This city is not on your side of the frontline.';
    if (this.ind[s] < FORT_COST[n.fort]) return 'Fortifying to level ' + (n.fort + 1) + ' needs ' + FORT_COST[n.fort] + ' industry.';
    return '';
  }
  fortify(s, n) {
    const r = this.fortReason(s, n); if (r) return r;
    this.ind[s] -= FORT_COST[n.fort]; n.fort++;
    this.say(this.sn(s) + ' fortified the City to level ' + n.fort + ' (an enemy needs ' + n.fort + ' extra round' + (n.fort > 1 ? 's' : '') + ' to take it).');
    this.addFx(0, n.x + .5, n.y - .1, 0, 0, 'Fortified ' + (n.fort === 1 ? 'I' : 'II'), '#ffe27a', 60); this.fire('fortify', n, s);
    return true;
  }

  move(u, x, y, cost) {
    if (this.winner >= 0 || u.dead || ((x !== u.x || y !== u.y) && this.grid[x][y])) return;                   // never move onto another unit
    if (x !== u.x || y !== u.y) { u.moved = true; u.entr = 0; }
    u.mp -= cost; if (u.mp < 0) u.mp = 0;
    this.fire('move', u);
    this.relocate(u, x, y); this.contestCheck();
    if (this.zoc(x, y, u.side)) u.mp = 0;
    this.recompute();
  }

  // ---- combat
  canAttack(a, d) {
    if (a.attacked || a.fresh || a.dead || d.dead || d.side === a.side) return false;
    if (a.t === UT.ART && a.moved) return false;
    const dist = cheb(a.x, a.y, d.x, d.y);
    return dist >= 1 && dist <= a.t.range;
  }
  /** returns [damage to defender, damage to attacker, strength ratio] */
  est(a, ax, ay, d) {
    const sa = this.sup[a.side][ax][ay], sd = this.sup[d.side][d.x][d.y];
    const atk = a.t.atk * hpf(a.hp) * (1 + 0.12 * this.tech[a.side][0]) * this.wx.atk * (sa ? 1 : 0.7);
    const dist = cheb(ax, ay, d.x, d.y); let fl = 0;
    for (let k = 0; k < 8; k++) { const nx = d.x + DX8[k], ny = d.y + DY8[k]; if (inb(nx, ny) && this.grid[nx][ny] && this.grid[nx][ny].side === a.side && this.grid[nx][ny] !== a) fl++; }
    const flank = 1 + 0.2 * Math.min(fl, 3);
    const dfn = d.t.def * hpf(d.hp) * (1 + 0.12 * this.tech[d.side][1]) * this.ter[d.x][d.y].def * (1 + 0.12 * d.entr) * (sd ? 1 : 0.75);
    const ratio = atk * flank * (sd ? 1 : 1.2) / dfn;
    const dd = clamp(26 * Math.pow(ratio, 0.9), 3, 70); let da = 0;
    if (dist === 1) da = clamp(15 * Math.pow(1 / ratio, 0.9) * (d.t === UT.ART ? 0.5 : 1), 1, 40);
    else if (d.t === UT.ART) da = clamp(8 * Math.pow(1 / ratio, 0.9), 1, 20);
    return [dd, da, ratio];
  }
  retreatTile(d, a) {
    const cur = cheb(d.x, d.y, a.x, a.y); let bx = -1, by = -1, bs = -1e9;
    for (let k = 0; k < 8; k++) {
      const nx = d.x + DX8[k], ny = d.y + DY8[k];
      if (!inb(nx, ny) || !this.ter[nx][ny].passable || this.grid[nx][ny] || cheb(nx, ny, a.x, a.y) <= cur) continue;
      const s = (this.sup[d.side][nx][ny] ? 2 : 0) + this.ter[nx][ny].def + this.rnd() * 0.5;
      if (s > bs) { bs = s; bx = nx; by = ny; }
    }
    return bx < 0 ? null : [bx, by];
  }
  kill(u, why) {
    if (u.dead) return;
    u.dead = true; this.grid[u.x][u.y] = null; this.units.splice(this.units.indexOf(u), 1); this.ghosts.push(u);
    this.say(this.pn(u.side) + ' ' + u.t.label + ' ' + why + '.'); this.fire('kill', u);
    this.addFx(2, u.x + .5, u.y + .5, 0, 0, null, SIDE_COL[u.side], 24);
  }
  attack(a, d) {
    if (!this.canAttack(a, d)) return;
    const e = this.est(a, a.x, a.y, d), ox = d.x, oy = d.y, dist = cheb(a.x, a.y, d.x, d.y), rt = this.retreatTile(d, a);
    const trapped = e[2] >= 1.3 && rt === null;
    const dd = Math.round(e[0] * (0.88 + 0.24 * this.rnd()) * (trapped ? 1.35 : 1)), da = Math.round(e[1] * (0.88 + 0.24 * this.rnd()));
    d.hp -= dd; a.hp -= da; a.attacked = true; a.mp = 0; a.entr = 0; d.entr = Math.max(0, d.entr - 1);
    this.addFx(1, a.x + .5, a.y + .5, d.x + .5, d.y + .5, null, a.t === UT.ART ? '#ffc800' : '#ffffff', 14); this.fire('attack', a, d, dd, da);
    this.addFx(0, d.x + .5, d.y + .1, 0, 0, '-' + dd + (trapped ? ' TRAPPED' : ''), '#ff4632', 45);
    if (da > 0) this.addFx(0, a.x + .5, a.y + .1, 0, 0, '-' + da, '#ffaa28', 45);
    this.say(this.pn(a.side) + ' ' + a.t.label + ' hits ' + this.pn(d.side).toLowerCase() + ' ' + d.t.label + ' (' + dd + '/' + da + ')');
    let advance = false;
    if (d.hp <= 0) { this.kill(d, 'is destroyed'); advance = true; }
    if (a.hp <= 0) this.kill(a, 'is destroyed');
    else if (!d.dead && e[2] >= 1.5 && rt) {
      this.grid[d.x][d.y] = null; d.x = rt[0]; d.y = rt[1]; this.grid[d.x][d.y] = d; d.entr = 0;
      this.say(this.pn(d.side) + ' ' + d.t.label + ' falls back.'); advance = true;
    }
    if (advance && !a.dead && dist === 1 && a.t !== UT.ART && !this.grid[ox][oy]) { a.moved = true; this.relocate(a, ox, oy); }
    this.contestCheck(); this.recompute(); this.checkElim();
  }
  airStrike(s, x, y) {
    const d = this.grid[x][y];
    if (!d || d.side === s || this.ind[s] < AIR_COST || this.airCd[s] > 0) return false;
    this.ind[s] -= AIR_COST; this.airCd[s] = 4;
    const dmg = Math.round(AIR_DMG * this.wx.air * (0.85 + 0.3 * this.rnd()));
    this.fire('air'); this.addFx(3, x + .5, y + .5, 0, 0, null, '#ffc800', 34);
    this.addFx(2, x + .5, y + .5, 0, 0, null, '#ffc800', 30);
    this.addFx(0, x + .5, y + .1, 0, 0, 'AIR -' + dmg, '#ffbe3c', 55);
    this.say(this.pn(s) + ' airstrike hits ' + d.t.label + ' (' + dmg + ' + splash within 2 tiles)');
    d.hp -= dmg; d.entr = 0;
    const hit = [];
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy; if (!inb(nx, ny) || !this.grid[nx][ny] || this.grid[nx][ny].side === s) continue;
      hit.push([this.grid[nx][ny], Math.round((Math.max(Math.abs(dx), Math.abs(dy)) === 1 ? AIR_SPLASH1 : AIR_SPLASH2) * this.wx.air)]);
    }
    for (const h of hit) { h[0].hp -= h[1]; h[0].entr = 0; this.addFx(0, h[0].x + .5, h[0].y + .1, 0, 0, '-' + h[1], '#ffbe3c', 45); }
    if (d.hp <= 0) this.kill(d, 'is destroyed');
    for (const h of hit) if (h[0].hp <= 0) this.kill(h[0], 'is destroyed');
    this.contestCheck(); this.recompute(); this.checkElim(); return true;
  }

  // ---- "move + attack in one click": best reachable tile from which u can hit d (null if none). Artillery can't move and fire.
  strikeTile(u, d, reach) {
    if (u.attacked || u.fresh || u.dead || d.dead || d.side === u.side || u.t.range > 1) return null;
    let best = null, bs = -1e9;
    for (let k = 0; k < 8; k++) {
      const nx = d.x + DX8[k], ny = d.y + DY8[k];
      if (!inb(nx, ny) || (nx === u.x && ny === u.y) || reach[nx][ny] >= BIG || reach[nx][ny] > u.mp) continue;
      const o = this.grid[nx][ny]; if (o && o !== u) continue;
      const e = this.est(u, nx, ny, d), sc = e[2] - e[1] * 0.02 - reach[nx][ny] * 0.05 + this.ter[nx][ny].def * 0.3 + (this.sup[u.side][nx][ny] ? 0.3 : 0);
      if (sc > bs) { bs = sc; best = { x: nx, y: ny, cost: reach[nx][ny], est: e }; }
    }
    return best;
  }

  // ---- economy
  income(s) {
    let ii = 0, mm = 0;
    for (const n of this.nodes) if (n.owner === s && (n.t === NT.HQ || this.sup[s][n.x][n.y])) { ii += n.t.ind; mm += n.t.man; }
    ii = Math.round(ii * this.incMul[s]); mm = Math.round(mm * this.incMul[s]);
    return [ii - Math.trunc(this.count(s) * 0.3), mm];
  }
  techCost(s, k) { return 25 + 20 * this.tech[s][k]; }
  research(s, k) {
    if (this.tech[s][k] >= 3 || this.ind[s] < this.techCost(s, k)) return false;
    this.ind[s] -= this.techCost(s, k); this.tech[s][k]++;
    this.say(this.sn(s) + ' researched ' + TECH[k] + ' ' + this.tech[s][k] + '.'); this.fire('research', s);
    return true;
  }
  spawnTiles(s) {
    const r = grid2(false);
    for (const n of this.nodes) if (n.owner === s && (n.t === NT.HQ || n.t === NT.CITY) && this.sup[s][n.x][n.y])
      for (let x = n.x - 2; x <= n.x + 2; x++) for (let y = n.y - 2; y <= n.y + 2; y++)
        if (inb(x, y) && this.ter[x][y].passable && !this.grid[x][y] && this.ctl[x][y] * (s === P ? 1 : -1) > 0 && !this.zoc(x, y, s)) r[x][y] = true;
    return r;
  }
  build(s, t, x, y) {
    if (this.ind[s] < t.ind || this.man[s] < t.man || !this.spawnTiles(s)[x][y]) return false;
    this.ind[s] -= t.ind; this.man[s] -= t.man;
    const u = new Unit(t, s, x, y); u.fresh = true; u.attacked = true; u.mp = 0;
    this.addUnit(u, 0); this.recompute(); this.fire('recruit', s); return true;
  }
  // ---- paratroopers: land an infantry squad on enemy-held ground (usable from round 6)
  paraReason(s) {
    if (this.round < PARA_ROUND) return 'Paratroopers unlock in round ' + PARA_ROUND + '.';
    if (this.paraCd[s] > 0) return 'Paratroopers are rearming (' + this.paraCd[s] + ' turn' + (this.paraCd[s] > 1 ? 's' : '') + ').';
    if (this.ind[s] < PARA_COST[0] || this.man[s] < PARA_COST[1]) return 'A paradrop needs ' + PARA_COST[0] + ' industry and ' + PARA_COST[1] + ' manpower.';
    return '';
  }
  paraTiles(s) {
    const r = grid2(false), sg = s === P ? 1 : -1;
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++)
      if (this.ter[x][y].passable && !this.grid[x][y] && !this.nodeAt(x, y) && this.ctl[x][y] * sg <= -PARA_DEPTH && !this.zoc(x, y, s)) r[x][y] = true;
    {                                                                                 // nobody can snipe an HQ: no drops within PARA_HQ_SAFE tiles of the enemy headquarters
      const hq = this.nodes.find(n => n.t === NT.HQ && n.owner === 1 - s);
      if (hq) for (let x = Math.max(0, hq.x - PARA_HQ_SAFE); x <= Math.min(W - 1, hq.x + PARA_HQ_SAFE); x++) for (let y = Math.max(0, hq.y - PARA_HQ_SAFE); y <= Math.min(H - 1, hq.y + PARA_HQ_SAFE); y++) r[x][y] = false;
    }
    return r;
  }
  paradrop(s, x, y) {
    if (this.winner >= 0 || this.paraReason(s) || !inb(x, y) || !this.paraTiles(s)[x][y]) return false;
    this.ind[s] -= PARA_COST[0]; this.man[s] -= PARA_COST[1]; this.paraCd[s] = PARA_CD;
    const u = new Unit(UT.INF, s, x, y); u.hp = u.vhp = PARA_HP; u.fresh = true; u.attacked = true; u.mp = 0;
    this.addUnit(u, 0);
    this.say(this.pn(s) + ' paratroopers land behind the lines.'); this.addFx(3, x + .5, y + .5, 0, 0, null, '#8fd0ff', 30); this.addFx(0, x + .5, y + .1, 0, 0, 'PARADROP', '#8fd0ff', 55);
    this.fire('para', u); this.recompute(); return true;
  }
  // ---- manpower -> industry exchange
  exchReason(s) {
    if (this.winner >= 0) return 'The game is over.';
    if (this.exch[s] >= EXCH_MAX) return 'You can only trade ' + EXCH_MAX + ' times per turn.';
    if (this.man[s] < EXCH_MAN) return 'Trading needs ' + EXCH_MAN + ' manpower.';
    return '';
  }
  exchange(s) {
    if (this.exchReason(s)) return false;
    this.man[s] -= EXCH_MAN; this.ind[s] += EXCH_IND; this.exch[s]++;
    this.say(this.sn(s) + ' traded ' + EXCH_MAN + ' manpower for ' + EXCH_IND + ' industry.'); this.fire('trade', s);
    return true;
  }
  // ---- healing is an order: the unit rests for the turn and the wounds are paid for with manpower (1 per 4 HP)
  healAmount(u) { const n = this.nodeAt(u.x, u.y); return Math.min(100 - u.hp, HEAL_BASE + (u.moved ? 0 : 5) + (n && n.owner === u.side && (n.t === NT.HQ || n.t === NT.CITY) ? 5 : 0)); }
  healReason(u) {
    if (!u || u.dead) return 'Select one of your units first.';
    if (this.winner >= 0) return 'The game is over.';
    if (u.hp >= 100) return 'This unit is at full health.';
    if (u.fresh) return 'New units cannot act yet.';
    if (u.attacked) return 'This unit has already acted this turn.';
    if (!this.sup[u.side][u.x][u.y]) return 'A cut-off unit cannot be healed.';
    if (this.man[u.side] < 1) return 'Healing costs manpower and you have none.';
    return '';
  }
  heal(u) {
    if (this.healReason(u)) return false;
    const amt = Math.min(this.healAmount(u), this.man[u.side] * 4), cost = Math.ceil(amt / 4);
    this.man[u.side] -= cost; u.hp += amt; u.attacked = true; u.mp = 0;
    this.say(this.pn(u.side) + ' ' + u.t.label + ' is treated: +' + amt + ' HP for ' + cost + ' manpower.');
    this.addFx(0, u.x + .5, u.y + .1, 0, 0, '+' + amt + ' HP', '#7dff9a', 55); this.fire('heal', u);
    this.recompute(); return true;
  }
  buildDepot(u) {
    if (u.attacked || u.fresh || this.ind[u.side] < DEPOT_COST || this.nodeAt(u.x, u.y) || !this.sup[u.side][u.x][u.y]) return false;
    let d = 0; for (const n of this.nodes) if (n.t === NT.DEPOT && n.owner === u.side) d++;
    if (d >= 4) return false;
    this.ind[u.side] -= DEPOT_COST; this.nodes.push(new Node(NT.DEPOT, u.x, u.y, u.side));
    u.attacked = true; u.mp = 0;
    this.say(this.sn(u.side) + ' built a forward depot.');
    this.addFx(0, u.x + .5, u.y - .1, 0, 0, 'Depot', '#ffffff', 45); this.fire('depot', u);
    this.recompute(); return true;
  }
  // safety net: if two units ever ended up on one tile (or the grid lost track of a unit), put every unit back on its own tile
  repairGrid() {
    for (const col of this.grid) col.fill(null);
    for (const u of this.units) {
      if (this.grid[u.x][u.y] && this.grid[u.x][u.y] !== u) {
        let done = false;
        for (let r = 1; r < 6 && !done; r++) for (let dx = -r; dx <= r && !done; dx++) for (let dy = -r; dy <= r && !done; dy++) { const nx = u.x + dx, ny = u.y + dy; if (inb(nx, ny) && this.ter[nx][ny].passable && !this.grid[nx][ny]) { u.x = nx; u.y = ny; done = true; } }
      }
      this.grid[u.x][u.y] = u;
    }
  }
  startTurn(s) {
    this.repairGrid();
    this.turn = s; this.recompute();
    for (const n of this.nodes) if (n.contest > 0 && n.cBy === s) {                  // the capturing unit has held the fortified city through another round
      const o = this.grid[n.x][n.y];
      if (o && o.side === s) { if (--n.contest <= 0) this.captureNode(n, o); else { this.say(this.pn(s) + ' ' + o.t.label + ' is still contesting the ' + n.t.label + ': ' + n.contest + ' more round' + (n.contest > 1 ? 's' : '') + '.'); this.addFx(0, n.x + .5, n.y - .1, 0, 0, 'CONTESTED ' + n.contest, '#ff9d2e', 60); } }
      else { n.contest = 0; n.cBy = -1; }
    }
    if (this.winner >= 0) return;
    const inc = this.income(s); let cutOff = false;
    this.ind[s] = Math.max(0, this.ind[s] + inc[0]); this.man[s] += inc[1];
    for (const u of this.units.slice()) {
      if (u.side !== s) continue;
      const su = this.sup[s][u.x][u.y];
      if (su) {
        if (!u.moved && !u.attacked && !u.fresh) u.entr = Math.min(3, u.entr + 1);
      } else {
        u.entr = 0; u.hp -= Math.max(3, 7 - 2 * this.tech[s][2]);
        this.addFx(0, u.x + .5, u.y + .1, 0, 0, 'CUT OFF', '#ff5a5a', 50); cutOff = true;
        if (u.hp <= 0) { this.kill(u, 'surrenders, encircled'); continue; }
      }
      u.moved = u.attacked = u.fresh = false;
      u.mp = Math.max(1, u.t.mp - this.wx.pen(u.t)) - (su ? 0 : 1); u.mp = Math.max(1, u.mp);
    }
    if (this.airCd[s] > 0) this.airCd[s]--;
    if (this.paraCd[s] > 0) this.paraCd[s]--;
    this.exch[s] = 0;
    if (cutOff) this.fire('cutoff', s);
    this.recompute(); this.checkElim();
  }
  endTurn() {
    if (this.winner >= 0) return;
    const next = 1 - this.turn;
    if (next === P) {
      this.round++;
      if (this.round % 3 === 1) {
        const r = this.rnd(), w = r < 0.55 ? WX.CLEAR : r < 0.8 ? WX.RAIN : WX.SNOW;
        if (w !== this.wx) this.say('Weather: ' + w.label); this.wx = w;
      }
      this.say('--- Round ' + this.round + ' ---');
    }
    this.startTurn(next);
  }
  checkElim() {
    if (this.winner >= 0) return;
    for (let s = 0; s < 2; s++)
      if (this.count(s) === 0 && (this.ind[s] < UT.RECON.ind || this.man[s] < UT.RECON.man)) { this.winner = 1 - s; this.endReason = this.duo ? (s === P ? 'Blue' : 'Red') + "'s army has been annihilated." : s === P ? 'Your army has been annihilated.' : 'The enemy army has been annihilated.'; }
  }
  addFx(kind, x, y, x2, y2, text, c, life) { if (!this.fxOn) return; this.fx.push({ kind, x, y, x2, y2, text, c, life, age: 0 }); }
}

// ------------------------------------------------------------------ bot AI
class Bot {
  constructor(g, lvl, side) { this.alert = []; this.paraT = []; this.distPara = null; this.g = g; this.lvl = lvl; this.me = side; this.foe = 1 - side; this.hqx = -1; this.hqy = -1; this.riskW = [0.5, 0.9, 0.9][lvl]; this.caution = [0, 0.6, 0.6][lvl]; this.SIMW = 1.0; }
  foes() { return this.g.units.filter(u => u.side === this.foe); }
  static val(t) { return (t.ind + t.man * 0.6) / 14.0; }
  own(x, y) { return this.g.ctl[x][y] * (this.me === P ? 1 : -1); }
  prepare() {
    const g = this.g, me = this.me, o = [], h = [];
    for (const n of g.nodes) {
      if (n.owner !== me) o.push([n.x, n.y, n.t === NT.HQ ? 0 : n.t === NT.DEPOT ? 4 : 0]);
      if (n.owner === me && (n.t === NT.HQ || n.t === NT.CITY)) h.push([n.x, n.y, 0]);
    }
    for (const u of g.units) if (u.side === this.foe) o.push([u.x, u.y, this.lvl === 0 ? 0 : 3]);
    this.distObj = g.distMap(o); this.distHome = g.distMap(h); this.distDef = null;
    for (const n of g.nodes) if (n.owner === me && n.t === NT.HQ) { this.hqx = n.x; this.hqy = n.y; }
    this.alert = []; this.paraT = []; this.distPara = null;                                  // Medium / Hard: enemies threatening the HQ; Hard: infiltrators next to my cities and factories
    if (this.lvl >= 1) for (const f of this.foes()) if (cheb(f.x, f.y, this.hqx, this.hqy) <= 6) this.alert.push(f);
    if (this.lvl >= 2) for (const f of this.foes()) {
      if (g.sup[this.foe][f.x][f.y] || this.own(f.x, f.y) + f.t.infl * (0.35 + 0.65 * f.hp / 100) * 1.22 < 1.5) continue;     // only real infiltrators: cut off from their own supply AND standing deep on ground that is mine without them
      for (const n of g.nodes) if (n.owner === me && (n.t === NT.CITY || n.t === NT.FACTORY) && cheb(n.x, n.y, f.x, f.y) <= 4) { this.paraT.push(f); break; }
    }
    if (this.paraT.length) this.distPara = g.distMap(this.paraT.map(f => [f.x, f.y, -8]));
    const d = [];
    for (const u of g.units) if (u.side === this.foe && cheb(u.x, u.y, this.hqx, this.hqy) <= 9) d.push([u.x, u.y, -10]);
    if (this.lvl >= 1 && d.length) this.distDef = g.distMap(d);
  }
  economy() {
    const g = this.g, me = this.me, lvl = this.lvl;
    this.prepare();
    const alarm = lvl >= 1 && this.alert.length > 0;                                          // the HQ is under threat: defending it comes before everything else
    if (lvl >= 1 && g.airCd[me] === 0 && g.ind[me] >= AIR_COST && (alarm || this.paraT.length)) {
      const tl = alarm ? this.alert : this.paraT; let bt = null, bv = -1;
      for (const f of tl) { const v = f.t.atk * hpf(f.hp) * 10 - cheb(f.x, f.y, this.hqx, this.hqy); if (v > bv) { bv = v; bt = f; } }
      if (bt) g.airStrike(me, bt.x, bt.y);
    }
    if (lvl >= 1 && !alarm) {
      let best = -1;
      for (let k = 0; k < 3; k++) if (g.tech[me][k] < 3 && (best < 0 || g.tech[me][k] < g.tech[me][best] || (lvl === 1 && Math.random() < .5 && g.tech[me][k] === g.tech[me][best]))) best = k;
      if (best >= 0 && g.ind[me] >= g.techCost(me, best) + (g.count(me) < 9 ? 40 : 14)) g.research(me, best);
    }
    if (lvl >= 1 && !alarm) {                                                       // fortify the exposed city nearest the enemy, when there is spare industry
      let bn = null, bd = 99; const fs0 = this.foes();
      for (const n of g.nodes) if (n.t === NT.CITY && n.owner === me && !g.fortReason(me, n)) {
        let d = 99; for (const f of fs0) d = Math.min(d, cheb(n.x, n.y, f.x, f.y));
        if (d <= 9 && d < bd) { bd = d; bn = n; }
      }
      if (bn && g.ind[me] >= FORT_COST[bn.fort] + 40) g.fortify(me, bn);                        // only with a comfortable reserve: units come first
    }
    if (lvl >= 1) while (g.man[me] >= (alarm ? 24 : 45) && g.ind[me] < (alarm ? 30 : 22) && g.exchange(me)) { /* surplus manpower -> industry */ }
    const cap = [12, 18, 22][lvl] + (alarm ? 6 : 0), reserve = alarm || g.count(me) < 8 ? 0 : [0, 6, 6][lvl];
    for (let guard = 0; guard < 6 && g.count(me) < cap; guard++) {
      const t = this.chooseType(reserve); if (!t) break;
      const sp = g.spawnTiles(me), fs = this.foes(); let bx = -1, by = -1, bd = 1e9;
      for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (sp[x][y]) {
        let d = lvl === 0 ? Math.random() : 1e5;
        if (lvl > 0) for (const f of fs) d = Math.min(d, Math.hypot(f.x - x, f.y - y));
        if (d < bd) { bd = d; bx = x; by = y; }
      }
      if (bx < 0) break;
      g.build(me, t, bx, by);
    }
    if (lvl >= 1 && !alarm) this.para();
    if (lvl >= 1 && g.airCd[me] === 0 && g.ind[me] >= AIR_COST + (lvl === 2 ? 0 : 8)) {
      let best = null, bs = lvl === 2 ? 16 : 24;
      for (const f of this.foes()) {
        let s = Math.min(f.hp, AIR_DMG) * Bot.val(f.t) + (f.hp <= AIR_DMG ? 12 : 0);
        for (let k = 0; k < 8; k++) { const nx = f.x + DX8[k], ny = f.y + DY8[k]; if (inb(nx, ny) && g.grid[nx][ny] && g.grid[nx][ny].side === me) s += 4; }
        for (const o of this.foes()) if (o !== f && cheb(o.x, o.y, f.x, f.y) <= 2) s += 3 + Math.min(o.hp, AIR_SPLASH2) * Bot.val(o.t) * 0.3;     // splash value
        if (s > bs) { bs = s; best = f; }
      }
      if (best) g.airStrike(me, best.x, best.y);
    }
  }
  // paratroopers: Medium uses them only now and then against lightly defended cities; Hard also hunts factories and an undefended HQ
  para() {
    const g = this.g, me = this.me, lvl = this.lvl;
    if (g.paraReason(me) || g.count(me) < 6) return;
    if (g.ind[me] < PARA_COST[0] + (lvl === 1 ? 30 : 8) || g.man[me] < PARA_COST[1] + (lvl === 1 ? 6 : 0)) return;      // the front line comes first
    if (lvl === 1 && g.round % 3 !== 0) return;
    const tiles = g.paraTiles(me), fs = this.foes(); let best = null, bs = lvl === 1 ? 12 : 6;
    for (const n of g.nodes) {
      if (n.owner !== this.foe || g.grid[n.x][n.y] || g.ter[n.x][n.y].cost > 1) continue;                    // a cut-off trooper has one move point: the target must be on easy ground
      let near = 0, near5 = 0; for (const f of fs) { const d = cheb(n.x, n.y, f.x, f.y); if (d <= 4) near++; if (d <= 5) near5++; }
      let v = n.t === NT.HQ ? 0 : n.t === NT.FACTORY ? 16 : n.t === NT.CITY ? 12 : 6;
      if (n.t === NT.HQ) { if (lvl < 2 || near5 > 0) continue; v = 60; }
      if (lvl === 1 && n.t === NT.DEPOT) continue;
      v -= (lvl === 1 ? 7 : 5) * near + 6 * n.fort;
      if (v <= bs) continue;
      let tx = -1, ty = -1, tf = 99;
      for (let k = 0; k < 8; k++) { const x = n.x + DX8[k], y = n.y + DY8[k]; if (!inb(x, y) || !tiles[x][y]) continue; let c = 0; for (const f of fs) if (cheb(x, y, f.x, f.y) <= 3) c++; if (c < tf) { tf = c; tx = x; ty = y; } }
      if (tx >= 0) { bs = v; best = [tx, ty]; }
    }
    if (best) g.paradrop(me, best[0], best[1]);
  }
  chooseType(reserve) {
    const g = this.g, me = this.me, lvl = this.lvl, cnt = [0, 0, 0, 0]; let tot = 0, ft = 0;
    for (const u of g.units) { if (u.side === me) { cnt[u.t.o]++; tot++; } else if (u.t === UT.ARMOR) ft++; }
    const tgt = lvl === 0 ? [.55, .15, .15, .15] : lvl === 1 ? [.45, .25, .2, .1] : ft >= 3 ? [.4, .2, .3, .1] : [.4, .3, .2, .1];
    if (lvl === 0) { const x = Math.random(); let a = 0; for (let i = 0; i < 4; i++) { a += tgt[i]; if (x < a) return this.afford(UTYPES[i], reserve) ? UTYPES[i] : null; } }
    let best = null, bd = -9;
    for (let i = 0; i < 4; i++) { if (!this.afford(UTYPES[i], reserve)) continue; const d = tgt[i] - cnt[i] / Math.max(1, tot); if (d > bd) { bd = d; best = UTYPES[i]; } }
    return best;
  }
  afford(t, reserve) { return this.g.ind[this.me] - t.ind >= reserve && this.g.man[this.me] >= t.man; }
  order() {
    const g = this.g, fs = this.foes(), l = g.units.filter(u => u.side === this.me && !u.fresh), key = new Map();
    for (const u of l) { let d = 99; for (const f of fs) d = Math.min(d, cheb(u.x, u.y, f.x, f.y)); key.set(u, d + (u.t === UT.ART ? -50 : 0)); }
    l.sort((a, b) => key.get(a) - key.get(b));
    return l;
  }
  cheap(u, x, y, fs, weak) {
    const g = this.g, me = this.me, lvl = this.lvl; let s;
    if (lvl === 0) return 3 * (this.distObj[u.x][u.y] - this.distObj[x][y]) + Math.random() * 6;
    if (weak) s = 2.5 * (this.distHome[u.x][u.y] - this.distHome[x][y]) + (g.sup[me][x][y] ? 5 : 0);
    else if (this.alert.length && this.distDef && cheb(u.x, u.y, this.hqx, this.hqy) <= 16) s = 6 * (this.distDef[u.x][u.y] - this.distDef[x][y]);          // HQ under threat: everyone nearby converges on the attackers
    else if (this.distPara && this.distPara[u.x][u.y] < 16) s = 6 * (this.distPara[u.x][u.y] - this.distPara[x][y]);                                      // Hard: hunt infiltrators near my cities and factories
    else if (this.distDef && cheb(u.x, u.y, this.hqx, this.hqy) <= 14) s = 4.5 * (this.distDef[u.x][u.y] - this.distDef[x][y]);
    else s = (u.t === UT.ART ? 2.5 : 4.0) * (this.distObj[u.x][u.y] - this.distObj[x][y]);
    const t = g.ter[x][y]; let fd = 99, thr = 0, sp = 0;
    for (const f of fs) { const d = cheb(x, y, f.x, f.y); fd = Math.min(fd, d); if (d <= 3) thr += f.t.atk * hpf(f.hp); }
    for (const a of g.units) if (a.side === me && a !== u && cheb(x, y, a.x, a.y) <= 2) sp += a.t.atk * hpf(a.hp) * 0.7;
    const near = fd <= 4, n = g.nodeAt(x, y);
    if (near) s += (t.def - 1) * 10;
    if (n && n.owner !== me) s += n.t === NT.HQ ? 60 : 22;
    if (n && n.contest > 0 && n.cBy === me && x === u.x && y === u.y) s += 40;      // keep holding a contested city
    let fr = 0;
    for (let k = 0; k < 8; k++) { const nx = x + DX8[k], ny = y + DY8[k]; if (inb(nx, ny) && g.grid[nx][ny] && g.grid[nx][ny].side === me && g.grid[nx][ny] !== u) fr++; }
    if (near) s += Math.min(fr, 3) * 2.2 - (fr === 0 ? 6 : 0);
    s -= this.caution * Math.max(0, thr - sp - u.t.def * hpf(u.hp) * t.def * 0.8) * 0.25;
    if (!g.sup[me][x][y]) s -= lvl === 1 ? 8 : 14;
    if (near && x === u.x && y === u.y) s += 2;
    return s;
  }
  attackValue(u, f, e) {
    let v = e[0] * Bot.val(f.t) - e[1] * Bot.val(u.t) * this.riskW;
    if (e[0] >= f.hp) v += 14 * Bot.val(f.t);
    if (!this.g.sup[this.foe][f.x][f.y]) v += 6;
    if (this.alert.includes(f)) v += 20 + 6 * Bot.val(f.t);                                    // a threat to the HQ: hit it first
    if (this.paraT.includes(f)) v += 16 + 4 * Bot.val(f.t);
    const fnode = this.g.nodeAt(f.x, f.y); if (fnode && fnode.contest > 0 && fnode.cBy === this.foe) v += 14;      // dislodge enemies sitting in my fortified cities
    return v;
  }
  metrics() {
    const g = this.g, me = this.me; let fu = 0, mu = 0, tiles = 0;
    for (const u of g.units) { if (u.side === this.foe && !g.sup[this.foe][u.x][u.y]) fu++; if (u.side === me && !g.sup[me][u.x][u.y]) mu++; }
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (g.ter[x][y].passable && this.own(x, y) > 0) tiles++;
    return [fu, mu, tiles];
  }
  plan(u) {
    const g = this.g, me = this.me, lvl = this.lvl;
    this.prepare();
    const fs = this.foes(); if (!fs.length) return null;
    if (lvl >= 1 && g.ind[me] >= DEPOT_COST + 10 && g.sup[me][u.x][u.y] && !g.nodeAt(u.x, u.y) && !u.attacked && u.hp > 40) {
      let d = 99, fd = 99;
      for (const n of g.nodes) if (n.owner === me && n.t.range > 0) d = Math.min(d, Math.abs(n.x - u.x) + Math.abs(n.y - u.y));
      for (const f of fs) fd = Math.min(fd, cheb(u.x, u.y, f.x, f.y));
      if (d >= 9 && fd >= 3 && Math.floor(Math.random() * 3) === 0) return { x: u.x, y: u.y, cost: 0, depot: true };
    }
    if (lvl === 0 && Math.floor(Math.random() * 5) === 0) return null;
    const cost = g.reach(u), weak = lvl >= 1 && u.hp < 35, cands = [];
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
      if (cost[x][y] >= BIG) continue;
      const o = g.grid[x][y]; if (o && o !== u) continue;
      const p = { x, y, cost: cost[x][y], target: null, av: 0, depot: false, score: this.cheap(u, x, y, fs, weak) };
      if (!u.attacked && !(u.t === UT.ART && (x !== u.x || y !== u.y))) {
        for (const f of fs) {
          const d = cheb(x, y, f.x, f.y); if (d < 1 || d > u.t.range) continue;
          const e = g.est(u, x, y, f); let v = this.attackValue(u, f, e);
          if (lvl === 0 && Math.floor(Math.random() * 100) < 35) v = -1;
          if (weak) v -= 8;
          if (!p.target || v > p.av) { p.target = f; p.av = v; }
        }
        if (p.target) { if (p.av > 0) p.score += p.av + 4; else p.target = null; }
      }
      cands.push(p);
    }
    if (!cands.length) return null;
    cands.sort((a, b) => b.score - a.score);
    if (lvl === 2) {
      const m0 = this.metrics(), ox = u.x, oy = u.y, K = Math.min(12, cands.length); let best = null, bs = -1e18;
      for (let i = 0; i < K; i++) {
        const p = cands[i]; let sim = 0;
        if (p.x !== ox || p.y !== oy) {
          const n = g.nodeAt(p.x, p.y), prev = n ? n.owner : 0;
          g.grid[ox][oy] = null; u.x = p.x; u.y = p.y; g.grid[p.x][p.y] = u;
          if (n) n.owner = me;
          g.recompute();
          const m = this.metrics();
          sim = this.SIMW * (14 * (m[0] - m0[0]) - 18 * (m[1] - m0[1]) + 0.12 * (m[2] - m0[2]));
          g.grid[p.x][p.y] = null; u.x = ox; u.y = oy; g.grid[ox][oy] = u;
          if (n) n.owner = prev;
        }
        if (p.score + sim > bs) { bs = p.score + sim; best = p; }
      }
      g.recompute();
      return best;
    }
    if (lvl === 0) return cands[Math.floor(Math.random() * Math.min(3, cands.length))];
    return cands[0];
  }
  exec(u, p) {
    if (!p || u.dead) return;
    if (p.depot) { this.g.buildDepot(u); return; }
    if (p.heal) { this.g.heal(u); return; }
    if (p.x !== u.x || p.y !== u.y) this.g.move(u, p.x, p.y, p.cost);
    if (p.target && !p.target.dead) this.g.attack(u, p.target);
  }
  tryHeal(u) {                                                                      // wounded units that are not in the thick of it rest and get treated
    const g = this.g, me = this.me, lvl = this.lvl;
    if (u.hp >= (lvl === 0 ? 45 : 62) || g.healReason(u)) return false;
    let fd = 99; for (const f of this.foes()) fd = Math.min(fd, cheb(u.x, u.y, f.x, f.y));
    if (fd <= 1 && u.hp >= 30) return false;
    if (g.man[me] < Math.ceil(g.healAmount(u) / 4) + (this.alert.length ? 0 : 6)) return false;
    return g.heal(u);
  }
  playTurn() { this.economy(); for (const u of this.order()) { if (this.g.winner >= 0) return; if (!u.dead && !this.tryHeal(u)) this.exec(u, this.plan(u)); } }
}

// ------------------------------------------------------------------ Impossible bot ("Elite")
// No fixed thresholds (it gets the same +15% income as Hard). Every decision (moves, attacks, recruiting, research, airstrikes, paradrops, fortifying, healing, depots, trading)
// is scored by the same currency: the change in the evaluation model's logit, after temporarily applying the action's expected result, minus the expected
// loss from the enemy's reply. Actions are taken whenever their value is positive, in order of value. How much risk it accepts depends smoothly on how well
// it is doing: gamble when behind, play safe when ahead.
const ELITE_LAMBDA = 0.075, TUNE = (typeof globalThis !== 'undefined' && globalThis.ELITE_TUNE) || {}, tv = (k, d) => (TUNE[k] !== undefined ? TUNE[k] : d);                                                         // logit worth of one infantry-equivalent of material
class Elite extends Bot {
  constructor(g, side) { super(g, 2, side); this.lvl = 3; this.sg = side === P ? 1 : -1; this.rf = 1; }
  U() { return this.sg * this.g.evaluate().raw; }
  rfOf() { return tv('rfBase', 0.4) + tv('rfSlope', 1.2) / (1 + Math.exp(-this.U())); }
  hqNode() { for (const n of this.g.nodes) if (n.t === NT.HQ && (n.vp ? P : B) === this.me) return n; return null; }
  myNear(f) { let c = 0; const r = f.t.mp + 1; for (const m of this.g.units) if (m.side === this.me && cheb(f.x, f.y, m.x, m.y) <= r) c++; return c; }
  risk(u) {                                                                         // expected material the enemy can destroy on this unit during its next turn
    const g = this.g; let dmg = 0;
    for (const f of this.foes()) {
      if (f.hp <= 0) continue;
      const reach = f.t.range > 1 ? f.t.range : f.t.mp + 1, d = cheb(f.x, f.y, u.x, u.y); if (d > reach) continue;
      dmg += g.est(f, f.x, f.y, u)[0] / (1 + 0.5 * this.myNear(f)) * (d <= 1 ? 1 : 0.85);
    }
    return Bot.val(u.t) * (1 - Math.exp(-dmg / Math.max(10, u.hp)));
  }
  hqDanger() {                                                                      // smooth measure of how easily the enemy walks onto my HQ next turn
    const g = this.g, hq = this.hqNode(); if (!hq) return 0;
    const occ = g.grid[hq.x][hq.y]; let s = 0;
    for (const f of this.foes()) if (f.hp > 0) s += clamp(f.t.mp - cheb(f.x, f.y, hq.x, hq.y) + 1, 0, 1);
    return Math.min(1, s) * (occ && occ.side === this.me ? 0.2 : 1);
  }
  paraGuard() {                                                                     // the enemy may drop troopers beside my HQ: keep enough units close enough to kill them before they can capture it
    const g = this.g, hq = this.hqNode(), f = this.foe; if (!hq) return 0;
    const ready = g.round >= PARA_ROUND - 1 && g.paraCd[f] <= 1 ? 1 / (1 + Math.exp(-(g.ind[f] + g.income(f)[0] - PARA_COST[0]) / 4)) * (g.man[f] + g.income(f)[1] >= PARA_COST[1] ? 1 : 0.3) : 0;
    if (ready < 0.02) return 0;
    let d = 0; for (const u of g.units) if (u.side === this.me && cheb(u.x, u.y, hq.x, hq.y) <= 4) d += hpf(u.hp) * (u.t.atk / 12);
    const on = g.grid[hq.x][hq.y]; if (on && on.side === this.me) d += 3;                  // a unit standing on the HQ tile makes a snipe impossible until it is killed
    return 2 * ready * Math.exp(-d / 1.2);
  }
  nodeThreat() {                                                                    // structures each side could walk onto next turn (net, from my point of view)
    const g = this.g, me = this.me; let mine = 0, theirs = 0;
    for (const n of g.nodes) {
      if (n.t === NT.HQ || n.owner < 0) continue;
      const worth = (n.t === NT.CITY ? 0.25 : n.t === NT.FACTORY ? 0.35 : 0.08) * (n.fort > 0 ? 0.5 : 1), occ = g.grid[n.x][n.y];
      let reach = 0; const att = n.owner === me ? 1 - me : me;
      for (const u of g.units) if (u.side === att) reach += clamp(u.t.mp - cheb(u.x, u.y, n.x, n.y) + 1, 0, 1);
      reach = Math.min(1, reach) * (occ && occ.side === n.owner ? 0.25 : 1);
      if (n.owner === me) mine += worth * reach; else theirs += worth * reach;
    }
    return 0.35 * theirs - mine;
  }
  cutValue() {                                                                      // units cut off from supply lose HP every turn and fight badly
    const g = this.g, me = this.me; let own = 0, foe = 0;
    for (const u of g.units) if (!g.sup[u.side][u.x][u.y]) { if (u.side === me) own += Bot.val(u.t) * hpf(u.hp); else foe += Bot.val(u.t) * hpf(u.hp); }
    return 0.06 * foe - 0.08 * own;
  }
  upkeep() { let a = 0, b = 0; for (const u of this.g.units) { if (u.side === this.me) a++; else b++; } return -ELITE_LAMBDA * (0.3 * 18 / 14) * (a - b) * 0.5; }   // each unit costs 0.3 industry per turn for the rest of the game
  score(u, bonus) { return this.U() - this.rf * ELITE_LAMBDA * tv('risk', 0.25) * (u ? this.risk(u) : 0) - 4 * this.hqDanger() - tv('guard', 0) * this.paraGuard() + tv('node', 1) * this.nodeThreat() + tv('cut', 1) * this.cutValue() + tv('upk', 1) * this.upkeep() + (bonus || 0); }

  // ---- one candidate for a unit (move / attack / heal / depot): apply its expected result, score it, undo it
  trial(u, p) {
    const g = this.g, me = this.me, ox = u.x, oy = u.y, uh = u.hp; let bonus = 0, V;
    if (p.heal) {
      const amt = g.healAmount(u), cost = Math.ceil(amt / 4); u.hp += amt; g.man[me] -= cost; V = this.score(u, 0); u.hp = uh; g.man[me] += cost; return V;
    }
    if (p.depot) {
      const node = new Node(NT.DEPOT, u.x, u.y, me); g.nodes.push(node); g.ind[me] -= DEPOT_COST; g.recompute(); V = this.score(u, 0); g.nodes.pop(); g.ind[me] += DEPOT_COST; g.recompute(); return V;
    }
    const ue = u.entr, moved = p.x !== ox || p.y !== oy; if (moved) u.entr = 0;
    g.grid[ox][oy] = null; u.x = p.x; u.y = p.y; g.grid[p.x][p.y] = u;
    let t = p.target, th = 0, idx = -1, killed = false, tx = 0, ty = 0, ex = p.x, ey = p.y;
    if (t) {
      const e = g.est(u, p.x, p.y, t); th = t.hp; tx = t.x; ty = t.y; t.hp -= e[0]; u.hp = Math.max(1, u.hp - e[1]); u.entr = 0;
      bonus += tv('atk', 0.35) * (0.7 + 0.6 * (1 - 1 / (1 + Math.exp(-this.U())))) * (Bot.val(t.t) * (Math.min(th, e[0]) / 100 + (t.hp <= 0 ? 0.5 : 0)) - Bot.val(u.t) * e[1] / 100);   // damage traded: dealing it compounds, and it matters most when behind       // the attacker takes the counter-fire even when it kills
      if (t.hp <= 0) { killed = true; idx = g.units.indexOf(t); g.units.splice(idx, 1); g.grid[tx][ty] = null; if (cheb(p.x, p.y, tx, ty) === 1 && u.t !== UT.ART) { g.grid[p.x][p.y] = null; ex = tx; ey = ty; u.x = ex; u.y = ey; g.grid[ex][ey] = u; } }   // a melee kill advances into the empty tile
    }
    const n = g.nodeAt(ex, ey); let prevOwner = null, flipped = false;
    if (n && n.owner !== me) {
      if (n.t === NT.HQ) bonus += 40;
      else if (n.fort > 0 && n.owner >= 0) bonus += 0.05 * n.fort;                  // a fortified city is only contested, not taken
      else { prevOwner = n.owner; n.owner = me; flipped = true; u.hp = Math.max(1, u.hp - n.t.cap); }
    }
    g.recompute(); V = this.score(u, bonus);
    u.hp = uh; u.entr = ue; if (flipped) n.owner = prevOwner;
    if (t) { t.hp = th; if (killed) g.units.splice(idx, 0, t); }
    g.grid[ex][ey] = null; g.grid[p.x][p.y] = null;                                  // undo, in this order: clear what the trial touched, put the target back, put the unit back last
    if (t) g.grid[tx][ty] = t;
    u.x = ox; u.y = oy; g.grid[ox][oy] = u;
    return V;
  }

  plan(u) {
    const g = this.g, me = this.me;
    this.prepare(); g.recompute();
    const fs = this.foes(); if (!fs.length) return null;
    this.rf = this.rfOf();                                 // risk appetite: high when ahead, low when behind
    const cost = g.reach(u), cands = [];
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
      if (cost[x][y] >= BIG) continue;
      const o = g.grid[x][y]; if (o && o !== u) continue;
      const base = this.cheap(u, x, y, fs, false);
      cands.push({ x, y, cost: cost[x][y], target: null, score: base });
      if (!u.attacked && !(u.t === UT.ART && (x !== u.x || y !== u.y))) {
        for (const f of fs) {
          const d = cheb(x, y, f.x, f.y); if (d < 1 || d > u.t.range) continue;
          const e = g.est(u, x, y, f), v = this.attackValue(u, f, e);
          cands.push({ x, y, cost: cost[x][y], target: f, score: base + v + 4 });
        }
      }
    }
    cands.sort((a, b) => b.score - a.score);
    const pick = [], seen = new Set();
    const add = c => { const k = c.x + ',' + c.y + ',' + (c.target ? c.target.x + ':' + c.target.y : '') + (c.heal ? 'h' : '') + (c.depot ? 'd' : ''); if (!seen.has(k)) { seen.add(k); pick.push(c); } };
    for (let i = 0; i < Math.min(8, cands.length); i++) add(cands[i]);
    add({ x: u.x, y: u.y, cost: 0, target: null, score: this.cheap(u, u.x, u.y, fs, false) });                                  // staying put is always an option
    const tg = new Set(); for (const c of cands) if (c.target && !tg.has(c.target) && tg.size < 3) { tg.add(c.target); add(c); }   // best way to hit each of the top targets
    if (!g.healReason(u)) add({ x: u.x, y: u.y, cost: 0, target: null, heal: true, score: this.cheap(u, u.x, u.y, fs, false) });
    if (!u.attacked && !u.fresh && g.ind[me] >= DEPOT_COST && !g.nodeAt(u.x, u.y) && g.sup[me][u.x][u.y]) { let d = 0; for (const n of g.nodes) if (n.t === NT.DEPOT && n.owner === me) d++; if (d < 4) add({ x: u.x, y: u.y, cost: 0, target: null, depot: true, score: this.cheap(u, u.x, u.y, fs, false) }); }
    let best = null, bv = -1e18;
    for (const c of pick) { const v = this.trial(u, c) + (c.score === undefined ? 0 : c.score / tv('hs', 50)); if (v > bv) { bv = v; best = c; } }      // position model + the tactical score (terrain, formation, objectives, exchange value)
    g.recompute();
    return best;
  }
  order() { return new EliteQueue(this); }
  exec(u, p) { if (p && p.heal) { if (!u.dead) this.g.heal(u); return; } super.exec(u, p); }
  playTurn() { this.economy(); const q = this.order(); while (q.length) { if (this.g.winner >= 0) return; const u = q.shift(); if (u && !u.dead) this.exec(u, this.plan(u)); } }

  // ---- economy and special actions: every tool competes on the same score
  economy() {
    const g = this.g, me = this.me; this.prepare(); g.recompute();
    for (let iter = 0; iter < 9 && g.winner < 0; iter++) {
      const base = this.score(null, 0); this.rf = this.rfOf();
      const acts = [], fs = this.foes();
      if (!g.exchReason(me)) acts.push({ k: 'trade', v: this.tryTrade() });
      for (let k = 0; k < 3; k++) if (g.tech[me][k] < 3 && g.ind[me] >= g.techCost(me, k)) acts.push({ k: 'research', a: k, v: this.tryResearch(k) });
      const sp = g.spawnTiles(me), tiles = []; let nearT = null, nd = 1e9, homeT = null, hd = 1e9; const hq = this.hqNode();
      for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (sp[x][y]) {
        let d = 1e9; for (const f of fs) d = Math.min(d, Math.hypot(f.x - x, f.y - y));
        if (d < nd) { nd = d; nearT = [x, y]; } const dh = hq ? Math.hypot(hq.x - x, hq.y - y) : 0; if (dh < hd) { hd = dh; homeT = [x, y]; }
      }
      if (nearT) tiles.push(nearT); if (homeT && (!nearT || homeT[0] !== nearT[0] || homeT[1] !== nearT[1])) tiles.push(homeT);
      for (const t of UTYPES) if (g.ind[me] >= t.ind && g.man[me] >= t.man) for (const tl of tiles) acts.push({ k: 'build', a: t, x: tl[0], y: tl[1], v: this.tryBuild(t, tl[0], tl[1]) });
      if (g.airCd[me] === 0 && g.ind[me] >= AIR_COST) {
        const ranked = fs.map(f => [this.airGain(f), f]).sort((a, b) => b[0] - a[0]).slice(0, 5);
        for (const [, f] of ranked) acts.push({ k: 'air', a: f, v: this.tryAir(f) });
      }
        if (!g.paraReason(me) && tv('para', 1) > 0) for (const c of this.paraSpots().slice(0, 5)) acts.push({ k: 'para', x: c[0], y: c[1], v: this.tryPara(c) });
      for (const n of g.nodes) if (n.t === NT.CITY && n.owner === me && !g.fortReason(me, n)) acts.push({ k: 'fort', a: n, v: this.tryFort(n) });
      let best = null, bv = base + 0.004; for (const a of acts) if (a.v > bv) { bv = a.v; best = a; }     // act whenever it is worth more than doing nothing
      if (!best) break;
      if (best.k === 'trade') g.exchange(me); else if (best.k === 'research') g.research(me, best.a); else if (best.k === 'build') g.build(me, best.a, best.x, best.y);
      else if (best.k === 'air') g.airStrike(me, best.a.x, best.a.y); else if (best.k === 'para') g.paradrop(me, best.x, best.y); else if (best.k === 'fort') g.fortify(me, best.a);
      g.recompute();
    }
  }
  tryTrade() { const g = this.g, me = this.me; g.man[me] -= EXCH_MAN; g.ind[me] += EXCH_IND; const v = this.score(null, 0); g.man[me] += EXCH_MAN; g.ind[me] -= EXCH_IND; return v; }
  tryResearch(k) { const g = this.g, me = this.me, c = g.techCost(me, k); g.ind[me] -= c; g.tech[me][k]++; const v = this.score(null, 0); g.tech[me][k]--; g.ind[me] += c; return v; }
  tryBuild(t, x, y) {
    const g = this.g, me = this.me, u = new Unit(t, me, x, y); u.fresh = true; u.attacked = true; u.mp = 0;
    g.ind[me] -= t.ind; g.man[me] -= t.man; g.units.push(u); g.grid[x][y] = u; g.recompute();
    const v = this.score(u, 0);
    g.units.pop(); g.grid[x][y] = null; g.ind[me] += t.ind; g.man[me] += t.man; g.recompute(); return v;
  }
  airGain(f) {
    const g = this.g; let gain = 0, dmg = AIR_DMG * g.wx.air;
    for (const o of g.units) { if (o.side === this.me) continue; const d = cheb(o.x, o.y, f.x, f.y); if (d > 2) continue; const q = d === 0 ? dmg : (d === 1 ? AIR_SPLASH1 : AIR_SPLASH2) * g.wx.air; gain += Bot.val(o.t) * Math.min(o.hp, q) / 100 * (1 + 0.8 / (1 + Math.exp(-(q - o.hp) / 5))); }
    return gain;
  }
  tryAir(f) {
    const g = this.g, me = this.me, hit = [], dmg = AIR_DMG * g.wx.air;
    for (const o of g.units) { if (o.side === me) continue; const d = cheb(o.x, o.y, f.x, f.y); if (d > 2) continue; hit.push([o, o.hp, d === 0 ? dmg : (d === 1 ? AIR_SPLASH1 : AIR_SPLASH2) * g.wx.air]); }
    const removed = []; for (const h of hit) { h[0].hp -= h[2]; if (h[0].hp <= 0) removed.push([h[0], g.units.indexOf(h[0])]); }
    for (const [o] of removed) { g.units.splice(g.units.indexOf(o), 1); g.grid[o.x][o.y] = null; }
    g.ind[me] -= AIR_COST; g.recompute(); const v = this.score(null, -0.015);                               // small cost for using up the 4-turn cooldown
    g.ind[me] += AIR_COST; for (const [o, i] of removed.reverse()) { g.units.splice(i, 0, o); g.grid[o.x][o.y] = o; } for (const h of hit) h[0].hp = h[1]; g.recompute();
    return v;
  }
  paraSpots() {                                                                     // landing tiles next to enemy structures that a lone trooper could take
    const g = this.g, me = this.me, tiles = g.paraTiles(me), out = [];
    for (const n of g.nodes) {
      if (n.owner !== this.foe || g.grid[n.x][n.y] || g.ter[n.x][n.y].cost > 1) continue;
      let bt = null, bs = 1e9;
      for (let k = 0; k < 8; k++) { const x = n.x + DX8[k], y = n.y + DY8[k]; if (!inb(x, y) || !tiles[x][y]) continue; let c = 0; for (const f of this.foes()) c += Math.exp(-cheb(x, y, f.x, f.y) / 2.5); if (c < bs) { bs = c; bt = [x, y]; } }
      if (bt) out.push([bt[0], bt[1], n, bs]);
    }
    return out.sort((a, b) => ((b[2].t === NT.HQ ? 50 : b[2].t.ind) - 3 * b[3]) - ((a[2].t === NT.HQ ? 50 : a[2].t.ind) - 3 * a[3]));
  }
  tryPara(c) {
    const g = this.g, me = this.me, u = new Unit(UT.INF, me, c[0], c[1]); u.hp = PARA_HP; u.fresh = true; u.attacked = true; u.mp = 0;
    g.ind[me] -= PARA_COST[0]; g.man[me] -= PARA_COST[1]; g.units.push(u); g.grid[c[0]][c[1]] = u; g.recompute();
    const n = c[2], worth = n.t === NT.HQ ? 6 : n.t === NT.FACTORY ? 0.35 : n.t === NT.CITY ? 0.25 : 0.08, surv = Math.exp(-this.risk(u) / 0.8);          // chance the trooper lives to take it
    const v = this.score(u, worth * surv * (n.fort > 0 ? 0.4 : 1) - 0.02);
    g.units.pop(); g.grid[c[0]][c[1]] = null; g.ind[me] += PARA_COST[0]; g.man[me] += PARA_COST[1]; g.recompute(); return v;
  }
  tryFort(n) {
    const g = this.g, me = this.me, c = FORT_COST[n.fort]; let expo = 0; for (const f of this.foes()) expo += Math.exp(-cheb(f.x, f.y, n.x, n.y) / 4) * f.t.atk * hpf(f.hp) / 12;
    g.ind[me] -= c; n.fort++; const v = this.score(null, 0.12 * (1 - Math.exp(-expo)) * (n.t === NT.CITY ? 1 : 0.5)); n.fort--; g.ind[me] += c; return v;
  }
}
// picks the next unit to act: units that can destroy something go first (artillery before the rest), then the ones nearest the enemy
class EliteQueue {
  constructor(bot) { this.b = bot; this.list = bot.g.units.filter(u => u.side === bot.me && !u.fresh && !u.dead); }
  get length() { return this.list.length; }
  key(u) {
    const g = this.b.g, fs = this.b.foes(); let v = 0, d = 99;
    for (const f of fs) {
      const dd = cheb(u.x, u.y, f.x, f.y); d = Math.min(d, dd);
      if (!u.attacked && dd <= u.t.mp + u.t.range + 1) { const e = g.est(u, u.x, u.y, f); v = Math.max(v, Math.min(e[0], f.hp) / 100 * Bot.val(f.t) * 14 + (e[0] >= f.hp ? 8 : 0) + (u.t === UT.ART ? 6 : 0)); }
    }
    return v * 10 - d;
  }
  shift() {
    this.list = this.list.filter(u => !u.dead);
    if (!this.list.length) return undefined;
    let bi = 0, bk = -1e9;
    for (let i = 0; i < this.list.length; i++) { const k = this.key(this.list[i]); if (k > bk) { bk = k; bi = i; } }
    return this.list.splice(bi, 1)[0];
  }
}
const makeBot = (g, d, side) => d === 3 ? new Elite(g, side) : new Bot(g, d, side);

// ------------------------------------------------------------------ UI: canvas rendering + site-styled sidebar
const $ = id => document.getElementById(id);
const SANS_ = typeof SANS !== 'undefined' ? SANS : '-apple-system, system-ui, sans-serif';
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
};

const root = $('fl'), cv = $('flCanvas'), ctx = cv.getContext('2d'), mainEl = $('flMain');
const panels = { start: $('flStart'), help: $('flHelp'), over: $('flOver'), warn: $('flWarn'), pass: $('flPass') };
let active = false, raf = 0, lastTs = 0, acc = 0, frameN = 0;
let g = null, bot = null, duo = false, diff = Math.min(3, Math.max(0, +store.get('fl.diff', 1) || 1)), pickDiff = diff, pickDuo = store.get('fl.duo', '0') === '1', pendingNew = null;
let zoom = 1, camX = W / 2, camY = H / 2, fitTs = 16, cssW = 0, cssH = 0;
let showEval = store.get('fl.eval', '0') === '1', evShown = 0, evCache = null, evAt = 0;
const EV_NAMES = ['Army + reserves', 'Income', 'Land', 'Cities', 'HQ pressure', 'Supply', 'Front depth', 'Research', 'Stockpile'];
function evalNow() { const n = performance.now(); if (!g) return null; if (!evCache || n - evAt > 160 || evCache.g !== g) { evCache = Object.assign({ g }, g.evaluate()); evAt = n; } return evCache; }
let ts = 24, ox = 0, oy = 0, dpr = 1, hx = -1, hy = -1, mode = 0, buildType = null, spawn = null, sel = null, selReach = null, showSupply = false;
let terrainCv = null, terrainK = -1, dirty = true, logShown = 0, overT = 0;
let botQ = null, botStarted = false, botWait = 0, pendA = null, pendD = null, resumeAfterHelp = null;
const NX = W * RES + 1, NY = H * RES + 1, field = new Float32Array(NX * NY), tintCv = document.createElement('canvas'), tintCtx = tintCv.getContext('2d');
tintCv.width = NX; tintCv.height = NY;
const tintData = tintCtx.createImageData(NX, NY);
let front = [];

const showPanel = n => { for (const k in panels) panels[k].classList.toggle('show', k === n); };
const anyPanel = () => Object.values(panels).some(p => p.classList.contains('show'));
const me = () => duo ? g.turn : P;                                                  // the side whose orders the screen currently takes
const foeOf = s => 1 - s;
const humanTurn = () => !!g && g.winner < 0 && (duo || g.turn === P);
const playerTurn = humanTurn;
const sideName = s => duo ? (s === P ? 'Player 1 (Blue)' : 'Player 2 (Red)') : (s === P ? 'You' : 'Enemy');

// ---- save / continue. The game is stored at the START of every human turn, so leaving mid-turn returns to that turn's start
// (and, because the random-number state is saved too, repeating the same orders gives the same results: no save-scumming).
function snapshot() {
  if (!g || g.winner >= 0) return;
  try { store.set('fl.save', JSON.stringify({ v: 1, at: Date.now(), g: g.serialize() })); } catch (e) { /* storage unavailable */ }
}
function loadSave() {
  try {
    const sv = JSON.parse(store.get('fl.save', '') || 'null');
    if (!sv || sv.v !== 1 || !sv.g || sv.g.v !== 1 || !Array.isArray(sv.g.units) || sv.g.winner >= 0) return null;
    return sv;
  } catch (e) { return null; }
}
const clearSave = () => store.set('fl.save', '');
const saveLabel = sv => 'Round ' + sv.g.round + ' · ' + (sv.g.duo ? '1v1' : 'vs ' + DIFF[sv.g.diff]);

// ---- sound effects: synthesized with WebAudio on the site's shared audio context (initAudio / actx / soundOn come from the Raycast script)
let noiseBuf = null; const sndT = {};
const sOK = () => typeof actx !== 'undefined' && !!actx && soundOn;
const sGate = (k, ms) => { const n = performance.now(); if (n - (sndT[k] || 0) < ms) return false; sndT[k] = n; return true; };
function tone(f1, f2, dur, type, vol, delay) {
  const t0 = actx.currentTime + (delay || 0), o = actx.createOscillator(), gn = actx.createGain();
  o.type = type || 'square'; o.frequency.setValueAtTime(f1, t0); if (f2 !== f1) o.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t0 + dur);
  gn.gain.setValueAtTime(vol || .06, t0); gn.gain.exponentialRampToValueAtTime(.0001, t0 + dur);
  o.connect(gn); gn.connect(actx.destination); o.start(t0); o.stop(t0 + dur + .03);
}
function noise(dur, vol, cutoff, delay, kind) {
  if (!noiseBuf) { noiseBuf = actx.createBuffer(1, actx.sampleRate, actx.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  const t0 = actx.currentTime + (delay || 0), src = actx.createBufferSource(), f = actx.createBiquadFilter(), gn = actx.createGain();
  src.buffer = noiseBuf; f.type = kind || 'lowpass'; f.frequency.value = cutoff || 2000;
  gn.gain.setValueAtTime(vol || .1, t0); gn.gain.exponentialRampToValueAtTime(.0001, t0 + dur);
  src.connect(f); f.connect(gn); gn.connect(actx.destination); src.start(t0, Math.random() * .5, dur + .05);
}
function playSfx(name, a, b, c, d) {
  if (!sOK()) return;
  try {
    switch (name) {
      case 'select': if (sGate('sel', 40)) tone(520, 680, .05, 'triangle', .05); break;
      case 'deny': if (sGate('deny', 120)) tone(170, 110, .14, 'square', .05); break;
      case 'click': tone(320, 210, .06, 'triangle', .05); break;
      case 'move':                                                                // a = unit
        if (!sGate('mv', 90)) break;
        if (a.t === UT.ARMOR) { tone(75, 48, .4, 'sawtooth', .05); noise(.35, .07, 350); }
        else if (a.t === UT.ART) { tone(95, 60, .3, 'sawtooth', .04); noise(.25, .05, 400); }
        else if (a.t === UT.RECON) { tone(170, 300, .24, 'sawtooth', .03); noise(.2, .04, 900); }
        else { noise(.05, .09, 700); noise(.05, .09, 700, .13); noise(.05, .09, 700, .26); }
        break;
      case 'attack':                                                              // a = attacker, b = defender, c = damage, d = damage taken
        if (a.t === UT.ART) { noise(.5, .24, 800); tone(85, 28, .5, 'sawtooth', .13); }
        else if (a.t === UT.ARMOR) { noise(.22, .2, 1500); tone(140, 45, .3, 'sawtooth', .1); }
        else if (a.t === UT.RECON) { for (let i = 0; i < 3; i++) noise(.05, .1, 3500, i * .06, 'highpass'); }
        else { noise(.09, .14, 3200); tone(300, 90, .08, 'square', .045); noise(.07, .1, 3000, .12); }
        if (d > 0) tone(210, 90, .14, 'square', .045, .1);
        break;
      case 'kill': noise(.55, .26, 1300); tone(105, 32, .55, 'sawtooth', .12); break;
      case 'air': tone(2000, 320, .8, 'sine', .05); noise(.9, .38, 650, .78); tone(62, 24, .9, 'sawtooth', .16, .78); break;
      case 'capture': tone(523, 523, .11, 'triangle', .07); tone(659, 659, .11, 'triangle', .07, .1); tone(784, 784, .2, 'triangle', .07, .2); break;
      case 'contest': tone(440, 440, .12, 'square', .045); tone(330, 330, .14, 'square', .045, .15); tone(440, 440, .12, 'square', .045, .32); break;
      case 'fortify': for (let i = 0; i < 3; i++) { noise(.06, .16, 3800, i * .13, 'highpass'); tone(820, 420, .07, 'triangle', .07, i * .13); } tone(220, 330, .25, 'triangle', .05, .42); break;
      case 'recruit': tone(330, 660, .16, 'triangle', .07); tone(660, 660, .1, 'triangle', .05, .15); break;
      case 'para': noise(.55, .16, 1100); tone(900, 240, .55, 'sine', .05); noise(.12, .12, 2200, .55); tone(150, 90, .15, 'triangle', .08, .58); break;
      case 'trade': tone(880, 1320, .08, 'square', .03); tone(1320, 1760, .1, 'square', .03, .07); break;
      case 'heal': tone(520, 780, .22, 'sine', .06); tone(780, 1040, .26, 'sine', .05, .12); break;
      case 'depot': noise(.18, .15, 500); tone(180, 110, .2, 'triangle', .07); break;
      case 'research': [392, 494, 587, 784].forEach((f, i) => tone(f, f, .13, 'triangle', .06, i * .09)); break;
      case 'cutoff': tone(210, 120, .3, 'sawtooth', .05); tone(210, 120, .3, 'sawtooth', .05, .35); break;
      case 'endturn': tone(300, 190, .07, 'triangle', .05); break;
      case 'yourturn': tone(660, 880, .18, 'sine', .07); tone(880, 1100, .22, 'sine', .05, .12); break;
      case 'enemyturn': tone(240, 170, .22, 'triangle', .05); break;
      case 'win': [523, 659, 784, 1047].forEach((f, i) => tone(f, f, .22, 'triangle', .07, i * .14)); break;
      case 'lose': [392, 330, 262, 196].forEach((f, i) => tone(f, f * .96, .3, 'sawtooth', .05, i * .2)); break;
      case 'pass': tone(587, 587, .15, 'sine', .06); tone(740, 740, .2, 'sine', .06, .14); break;
    }
  } catch (e) { /* audio unavailable */ }
}
function onSfx(name, a, b, c, d) {                                                    // hook from the game model
  if (name === 'cutoff' && !(duo || a === P)) return;                                 // only alarm the human side
  if (name === 'contest' || name === 'capture' || name === 'fortify') { playSfx(name); return; }
  playSfx(name, a, b, c, d);
}

// ---- game control
function resetUi() { sel = null; selReach = null; mode = 0; botStarted = false; botQ = null; pendA = pendD = null; dirty = true; terrainK = -1; logShown = 0; overT = 0; $('flLog').textContent = ''; }
function beginNew(d, isDuo) {
  diff = d; duo = isDuo; store.set('fl.diff', String(d)); store.set('fl.duo', isDuo ? '1' : '0');
  g = new Game((Math.random() * 4294967295) >>> 0, d, isDuo); g.sfx = onSfx;
  if (!duo) g.incMul[B] = [0.8, 1.0, 1.15, 1.15][d];
  bot = duo ? null : makeBot(g, d, B); resetUi(); snapshot(); showPanel(null); refresh(true); resize(); defaultView();
}
function continueGame() {
  const sv = loadSave(); if (!sv) return;
  duo = !!sv.g.duo; diff = sv.g.diff; g = new Game(0, diff, duo, sv.g); g.rng.s = sv.g.rng >>> 0; g.sfx = onSfx;
  bot = duo ? null : makeBot(g, diff, B); resetUi(); showPanel(null); refresh(true); resize(); defaultView();
  if (duo) showPass();
}
function requestNew(d, isDuo) {                                                       // a new game erases the save, so ask first
  const sv = loadSave();
  if (!sv) { beginNew(d, isDuo); return; }
  pendingNew = [d, isDuo]; $('flWarnMsg').textContent = 'You have a saved game (' + saveLabel(sv) + '). Starting a new game will permanently erase it.'; showPanel('warn');
}
function showPass() {
  $('flPassTitle').textContent = sideName(g.turn) + ' - your turn';
  $('flPassMsg').textContent = 'Pass the device to ' + (g.turn === P ? 'Player 1 (Blue)' : 'Player 2 (Red)') + '. Round ' + g.round + '.';
  $('flPassTitle').className = g.turn === P ? 'blue' : 'red'; showPanel('pass');
}
function cancel() { mode = 0; sel = null; selReach = null; }
function select(u) { sel = u; selReach = u ? g.reach(u) : null; mode = 0; }
function click(x, y) {
  if (editing || !inb(x, y) || !humanTurn()) return;
  const s = me(), u = g.grid[x][y];
  if (mode === 2) { if (g.airStrike(s, x, y)) mode = 0; else { g.say('Airstrike: choose a tile with an enemy unit.'); playSfx('deny'); } return; }
  if (mode === 1) { if (spawn && spawn[x][y] && g.build(s, buildType, x, y)) { mode = 0; sel = null; selReach = null; } else playSfx('deny'); return; }
  if (mode === 4) { if (g.paradrop(s, x, y)) mode = 0; else { g.say(g.paraReason(s) || 'Paradrop: choose a highlighted tile deep in enemy territory, away from enemy units' + ' (not within ' + PARA_HQ_SAFE + ' tiles of the enemy HQ).'); playSfx('deny'); } return; }
  if (mode === 3) {                                                                   // fortify a city
    const n = g.nodeAt(x, y), r = g.fortify(s, n);
    if (r === true) { if (!g.nodes.some(c => !g.fortReason(s, c))) mode = 0; } else { g.say(r); playSfx('deny'); }
    return;
  }
  if (u && u.side === s) { select(u); playSfx('select'); return; }
  if (!sel) return;
  if (u && u.side !== s) {
    if (g.canAttack(sel, u)) { g.attack(sel, u); if (sel.dead) cancel(); else select(sel); return; }
    const t = g.strikeTile(sel, u, selReach);                                          // shortcut: move into range and attack in one click
    if (t) { g.move(sel, t.x, t.y, t.cost); if (!sel.dead && g.canAttack(sel, u)) g.attack(sel, u); if (sel.dead) cancel(); else select(sel); }
    return;
  }
  if (!u && selReach[x][y] < BIG && selReach[x][y] <= sel.mp) { g.move(sel, x, y, selReach[x][y]); select(sel); }
}
function startBuild(t) {
  if (!humanTurn()) return; const s = me();
  if (g.ind[s] < t.ind || g.man[s] < t.man) { playSfx('deny'); return; }
  sel = null; selReach = null; mode = mode === 1 && buildType === t ? 0 : 1; buildType = t; spawn = g.spawnTiles(s);
}
function startAir() {
  if (!humanTurn()) return; const s = me();
  if (g.airCd[s] > 0) { g.say('Airstrike on cooldown (' + g.airCd[s] + ' turns).'); return; }
  if (g.ind[s] < AIR_COST) { g.say('Airstrike needs ' + AIR_COST + ' Industry.'); return; }
  sel = null; selReach = null; mode = mode === 2 ? 0 : 2;
}
function startFort() {
  if (!humanTurn()) return; const s = me();
  if (mode === 3) { mode = 0; return; }
  const ok = g.nodes.some(n => !g.fortReason(s, n));
  if (!ok) {
    const own = g.nodes.filter(n => n.t === NT.CITY && n.owner === s);
    g.say(!own.length ? 'You have no cities to fortify.' : g.ind[s] < Math.min(...own.filter(n => n.fort < 2).map(n => FORT_COST[n.fort]), 99) ? 'Fortifying needs ' + FORT_COST[0] + ' industry (level 2: ' + FORT_COST[1] + ').' : 'No city can be fortified right now: it must be yours, on your side of the frontline, free of enemies and below level 2.'); playSfx('deny'); return;
  }
  sel = null; selReach = null; mode = 3;
}
function startPara() {
  if (!humanTurn()) return; const s = me();
  if (mode === 4) { mode = 0; return; }
  const why = g.paraReason(s);
  if (why) { g.say(why); playSfx('deny'); return; }
  sel = null; selReach = null; mode = 4;
}
function tradeMan() { if (!humanTurn()) return; const s = me(); if (!g.exchange(s)) { g.say(g.exchReason(s)); playSfx('deny'); } }
function healSel() { if (humanTurn() && sel && !sel.dead && g.heal(sel)) select(sel); else if (humanTurn() && sel) { const why = g.healReason(sel); if (why) { g.say(why); playSfx('deny'); } } }
function depot() { if (humanTurn() && sel && g.buildDepot(sel)) select(sel); }
function research(k) { if (humanTurn()) g.research(me(), k); }
function endPlayerTurn() {
  if (editing) return;
  if (!humanTurn()) return;
  cancel(); playSfx('endturn'); g.endTurn(); botStarted = false; botQ = null; botWait = 20;
  if (duo && g.winner < 0) { snapshot(); playSfx('pass'); showPass(); } else if (!duo && g.winner < 0) playSfx('enemyturn');
}

// ---- per-tick update (animation + bot sequencing), 40 ticks per second
function animate(u, target) {
  let ch = false;
  const tx = u.x + .5, ty = u.y + .5, dx = tx - u.rx, dy = ty - u.ry, d = Math.hypot(dx, dy);
  if (d > 0.004) { const st = Math.min(d, d * 0.16 + 0.03); u.rx += dx / d * st; u.ry += dy / d * st; ch = true; } else { u.rx = tx; u.ry = ty; }
  if (Math.abs(u.vhp - u.hp) > 0.3) { u.vhp += (u.hp - u.vhp) * 0.14; ch = true; } else u.vhp = u.hp;
  if (Math.abs(u.vis - target) > 0.001) { u.vis += Math.sign(target - u.vis) * 0.06; if (Math.abs(u.vis - target) < 0.06) u.vis = target; ch = true; }
  return ch;
}
const movingAny = () => g.units.some(u => Math.abs(u.rx - u.x - .5) > 0.01 || Math.abs(u.ry - u.y - .5) > 0.01);
function tick() {
  if (!g) return;
  let ch = false;
  for (const u of g.units) ch = animate(u, 1) || ch;
  for (let i = g.ghosts.length - 1; i >= 0; i--) { const u = g.ghosts[i]; animate(u, 0); ch = true; if (u.vis <= 0.01) g.ghosts.splice(i, 1); }
  for (const n of g.nodes) {
    const sp = n.contest > 0 ? 0.5 : 1, tp = n.owner === P ? sp : (n.contest > 0 && n.cBy === P ? 0.5 : 0), te = n.owner === B ? sp : (n.contest > 0 && n.cBy === B ? 0.5 : 0);   // a contested city splits its influence, so the frontline runs through it
    if (Math.abs(n.vp - tp) > 0.002 || Math.abs(n.ve - te) > 0.002) { n.vp += (tp - n.vp) * 0.1; n.ve += (te - n.ve) * 0.1; ch = true; } else { n.vp = tp; n.ve = te; }
  }
  if (ch) dirty = true;
  for (let i = g.fx.length - 1; i >= 0; i--) { const f = g.fx[i]; if (++f.age > f.life) g.fx.splice(i, 1); }
  if (!duo) botStep(!ch || !movingAny());
  if (g.winner >= 0 && overT >= 0) { if (overT === 0) { clearSave(); playSfx(duo || g.winner === P ? 'win' : 'lose'); } if (++overT > 55 && !panels.help.classList.contains('show')) { overT = -1; showOver(); } }
}
function botStep(idle) {
  if (g.turn !== B || g.winner >= 0) return;
  if (botWait > 0) { botWait--; return; }
  if (!idle) return;
  if (!botStarted) { bot.economy(); botQ = bot.order(); botStarted = true; botWait = 12; return; }
  if (pendA) { if (!pendA.dead && !pendD.dead) g.attack(pendA, pendD); pendA = pendD = null; botWait = 16; return; }
  while (botQ.length) {
    const u = botQ.shift(); if (u.dead) continue;
    const p = bot.plan(u); if (!p) continue;
    if (p.depot) { g.buildDepot(u); botWait = 10; return; }
    if (p.heal) { g.heal(u); botWait = 10; return; }
    const mv = p.x !== u.x || p.y !== u.y;
    if (mv) g.move(u, p.x, p.y, p.cost);
    if (p.target) { pendA = u; pendD = p.target; }
    botWait = mv ? 4 : 1; return;
  }
  g.endTurn(); if (g.winner < 0) { snapshot(); playSfx('yourturn'); } if (sel) select(sel);
}

// ---- influence field + the frontline (zero contour via marching squares)
function addSource(cx, cy, w) {
  if (Math.abs(w) < 1e-4) return;
  for (let i = 0; i < NX; i++) {
    const dx = i / RES - cx, dx2 = dx * dx, base = i * NY;
    for (let j = 0; j < NY; j++) { const dy = j / RES - cy, d2 = dx2 + dy * dy; field[base + j] += w * (0.22 / (1 + d2 / 25) + (d2 < 150 ? Math.exp(-d2 / 9.5) : 0)); }
  }
}
function computeField() {
  field.fill(0);
  const wt = u => (u.side === P ? 1 : -1) * u.t.infl * u.vis * (0.35 + 0.65 * u.vhp / 100);
  for (const u of g.units) addSource(u.rx, u.ry, wt(u));
  for (const u of g.ghosts) addSource(u.rx, u.ry, wt(u));
  for (const n of g.nodes) { addSource(n.x + .5, n.y + .5, n.t.infl * n.vp); addSource(n.x + .5, n.y + .5, -n.t.infl * n.ve); }
  const d = tintData.data;                                                          // territory tint, one texel per field sample
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const v = field[i * NY + j], a = Math.round(26 + 62 * Math.tanh(Math.abs(v) * 2.2)), o = (j * NX + i) * 4;
    if (v > 0) { d[o] = 0x3C; d[o + 1] = 0x78; d[o + 2] = 0xFF; } else { d[o] = 0xFF; d[o + 1] = 0x46; d[o + 2] = 0x3C; }
    d[o + 3] = a;
  }
  tintCtx.putImageData(tintData, 0, 0);
  const segs = [], s = 1 / RES, F = (i, j) => field[i * NY + j];
  const seg = (e, a, b) => segs.push(e[a * 2] * s, e[a * 2 + 1] * s, e[b * 2] * s, e[b * 2 + 1] * s);
  for (let i = 0; i < NX - 1; i++) for (let j = 0; j < NY - 1; j++) {
    const a = F(i, j), b = F(i + 1, j), c = F(i + 1, j + 1), d2 = F(i, j + 1), pa = a > 0, pb = b > 0, pc = c > 0, pd = d2 > 0;
    if (pa === pb && pb === pc && pc === pd) continue;
    const e = new Array(8).fill(0), has = [false, false, false, false];
    if (pa !== pb) { has[0] = true; e[0] = i + a / (a - b); e[1] = j; }
    if (pb !== pc) { has[1] = true; e[2] = i + 1; e[3] = j + b / (b - c); }
    if (pd !== pc) { has[2] = true; e[4] = i + d2 / (d2 - c); e[5] = j + 1; }
    if (pa !== pd) { has[3] = true; e[6] = i; e[7] = j + a / (a - d2); }
    const idx = []; for (let k = 0; k < 4; k++) if (has[k]) idx.push(k);
    if (idx.length === 2) seg(e, idx[0], idx[1]);
    else if (idx.length === 4) { const center = (a + b + c + d2) / 4 > 0; if (center === pa) { seg(e, 0, 3); seg(e, 1, 2); } else { seg(e, 0, 1); seg(e, 2, 3); } }
  }
  front = segs;
}

// ---- drawing
const rgbJ = (r, g_, b) => 'rgb(' + r + ',' + g_ + ',' + b + ')';
function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
function shade(hex, f) { const n = parseInt(hex.slice(1), 16); return rgbJ(Math.min(255, Math.round((n >> 16) * f)), Math.min(255, Math.round(((n >> 8) & 255) * f)), Math.min(255, Math.round((n & 255) * f))); }
const terrK = () => Math.max(8, Math.min(48, Math.round(ts * dpr / 4) * 4));
function buildTerrain() {
  const k = terrK(); terrainK = k;
  terrainCv = document.createElement('canvas'); terrainCv.width = W * k; terrainCv.height = H * k; const t = terrainCv.getContext('2d'), u = k / 24;
  if (!t) { terrainK = -1; terrainCv = null; return; }
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
    const h = ((Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) & 0xffff), v = h % 13 - 6, r = mulberry(h), tt = g.ter[x][y], px = x * k, py = y * k;
    let base;
    if (tt === TERR.FOREST) base = rgbJ(92 + v, 130 + v, 84 + v); else if (tt === TERR.HILL) base = rgbJ(176 + v, 158 + v, 112 + v);
    else if (tt === TERR.MOUNTAIN) base = rgbJ(128 + v, 128 + v, 134 + v); else if (tt === TERR.WATER) base = rgbJ(84 + v, 128 + v, 178 + v); else base = rgbJ(146 + v, 170 + v, 108 + v);
    t.fillStyle = base; t.fillRect(px, py, k, k);
    if (tt === TERR.PLAIN) {
      t.strokeStyle = 'rgba(0,0,0,.11)'; t.lineWidth = u;
      for (let i = 0; i < 3; i++) { const sx = px + 3 * u + r() * (k - 6 * u), sy = py + 4 * u + r() * (k - 8 * u); t.beginPath(); t.moveTo(sx, sy); t.lineTo(sx + 2 * u, sy - 2 * u); t.stroke(); }
    } else if (tt === TERR.FOREST) {
      for (let i = 0; i < 3; i++) {
        const sx = px + k / 5 + r() * (k * 3 / 5), sy = py + k / 4 + r() * (k / 2), rd = Math.max(3 * u, k / 4);
        t.fillStyle = rgbJ(40, 86, 50); t.beginPath(); t.arc(sx, sy, rd / 2, 0, 6.283); t.fill();
        t.fillStyle = 'rgba(70,118,66,.63)'; t.beginPath(); t.arc(sx - rd / 4 + u, sy - rd / 4, rd / 4, 0, 6.283); t.fill();
      }
    } else if (tt === TERR.HILL) {
      t.strokeStyle = 'rgba(110,90,55,.75)'; t.lineWidth = 1.6 * u;
      t.beginPath(); t.ellipse(px + 2 * u + k / 4, py + k / 3 + k / 4, k / 4, k / 4, 0, Math.PI, 2 * Math.PI); t.stroke();
      t.beginPath(); t.ellipse(px + k / 2 - 2 * u + k / 4, py + k / 2 + (k / 2 - 3 * u) / 2, k / 4, (k / 2 - 3 * u) / 2, 0, Math.PI, 2 * Math.PI); t.stroke();
    } else if (tt === TERR.MOUNTAIN) {
      for (let i = 0; i < 2; i++) {
        const cx = px + k / 3 + i * k / 3, top = py + k / 5 + i * k / 6;
        t.fillStyle = rgbJ(88, 88, 96); t.beginPath(); t.moveTo(cx - k / 4, py + k - 3 * u); t.lineTo(cx, top); t.lineTo(cx + k / 4, py + k - 3 * u); t.closePath(); t.fill();
        t.fillStyle = '#fff'; t.beginPath(); t.moveTo(cx - k / 9, top + k / 6); t.lineTo(cx, top); t.lineTo(cx + k / 9, top + k / 6); t.closePath(); t.fill();
      }
    } else if (tt === TERR.WATER) {
      t.strokeStyle = 'rgba(255,255,255,.27)'; t.lineWidth = 1.2 * u;
      t.beginPath(); t.ellipse(px + 3 * u + k / 6, py + k / 3 + 3 * u, k / 6, 3 * u, 0, Math.PI, 2 * Math.PI); t.stroke();
      t.beginPath(); t.ellipse(px + k / 2 + k / 6, py + k * 2 / 3 + 3 * u, k / 6, 3 * u, 0, Math.PI, 2 * Math.PI); t.stroke();
    }
  }
}
function drawNode(n) {
  const cx = ox + (n.x + .5) * ts, cy = oy + (n.y + .5) * ts, s = ts * 0.86, oc = n.owner < 0 ? '#bebebe' : SIDE_COL[n.owner], u = ts / 24, T = performance.now() / 1000;
  rr(ctx, cx - s / 2, cy - s / 2, s, s, 6 * u); ctx.fillStyle = 'rgba(8,14,36,.82)'; ctx.fill();
  if (n.contest > 0) {                                                              // contested: the border alternates between the two sides' colours
    ctx.lineWidth = 2.6; ctx.setLineDash([5, 5]); ctx.lineDashOffset = -T * 14; ctx.strokeStyle = oc; ctx.stroke();
    ctx.lineDashOffset = -T * 14 + 5; ctx.strokeStyle = SIDE_COL[n.cBy]; ctx.stroke(); ctx.setLineDash([]);
  } else { ctx.strokeStyle = oc; ctx.lineWidth = 2; ctx.stroke(); }
  if (n.fort > 0) { rr(ctx, cx - s / 2 + 3 * u, cy - s / 2 + 3 * u, s - 6 * u, s - 6 * u, 4 * u); ctx.strokeStyle = '#ffe27a'; ctx.lineWidth = 1.4; ctx.stroke(); }
  ctx.fillStyle = n.owner < 0 ? '#e6e6e6' : shade(oc, 1.35);
  if (n.t === NT.HQ) {
    ctx.beginPath();
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = (i % 2 === 0 ? 8 : 3.6) * u; const px = cx + Math.cos(a) * r, py = cy + Math.sin(a) * r; i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); }
    ctx.closePath(); ctx.fill();
  } else if (n.t === NT.CITY) {
    ctx.fillRect(cx - 7 * u, cy - 1 * u, 4 * u, 7 * u); ctx.fillRect(cx - 2 * u, cy - 6 * u, 5 * u, 12 * u); ctx.fillRect(cx + 4 * u, cy + 1 * u, 4 * u, 5 * u);
  } else if (n.t === NT.FACTORY) {
    ctx.fillRect(cx - 7 * u, cy - 1 * u, 14 * u, 8 * u); ctx.fillRect(cx - 6 * u, cy - 7 * u, 3 * u, 7 * u); ctx.fillRect(cx, cy - 5 * u, 3 * u, 5 * u);
  } else if (n.t === NT.DEPOT) {
    ctx.fillRect(cx - 5 * u, cy - 5 * u, 10 * u, 10 * u); ctx.strokeStyle = 'rgb(8,14,36)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(cx - 5 * u, cy - 5 * u); ctx.lineTo(cx + 5 * u, cy + 5 * u); ctx.moveTo(cx + 5 * u, cy - 5 * u); ctx.lineTo(cx - 5 * u, cy + 5 * u); ctx.stroke();
  }
  if (n.fort > 0) {                                                                 // fortification level badge
    const bw = (n.fort === 1 ? 9 : 14) * u, bx = cx + s / 2 - bw + 2 * u, by = cy - s / 2 - 5 * u;
    rr(ctx, bx, by, bw, 10 * u, 3 * u); ctx.fillStyle = '#ffe27a'; ctx.fill();
    ctx.fillStyle = '#2a2000'; ctx.font = 'bold ' + Math.max(7, 8 * u) + 'px ' + SANS_; ctx.textAlign = 'center'; ctx.fillText(n.fort === 1 ? 'I' : 'II', bx + bw / 2, by + 8 * u);
  }
  if (n.contest > 0) {                                                              // rounds left until the city falls
    ctx.fillStyle = '#ff9d2e'; ctx.beginPath(); ctx.arc(cx + s / 2 - 1 * u, cy + s / 2 - 1 * u, 6 * u, 0, 6.283); ctx.fill();
    ctx.fillStyle = '#2a1400'; ctx.font = 'bold ' + Math.max(8, 9 * u) + 'px ' + SANS_; ctx.textAlign = 'center'; ctx.fillText(String(n.contest), cx + s / 2 - 1 * u, cy + s / 2 + 2.2 * u);
  }
}
function drawUnit(u, ghost) {
  const cx = ox + u.rx * ts, cy = oy + u.ry * ts, w = ts * 0.8, h = ts * 0.58, spent = !ghost && humanTurn() && u.side === me() && u.mp <= 0 && u.attacked;
  ctx.save(); ctx.globalAlpha = clamp(u.vis, 0, 1) * (spent ? 0.72 : 1);
  rr(ctx, cx - w / 2 + 1.5, cy - h / 2 + 2, w, h, 5); ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fill();
  const c = SIDE_COL[u.side], gr = ctx.createLinearGradient(0, cy - h / 2, 0, cy + h / 2); gr.addColorStop(0, shade(c, 1.43)); gr.addColorStop(1, shade(c, 0.7));
  rr(ctx, cx - w / 2, cy - h / 2, w, h, 5); ctx.fillStyle = gr; ctx.fill();
  ctx.strokeStyle = u === sel ? '#ffe65a' : 'rgb(15,18,24)'; ctx.lineWidth = u === sel ? 2.6 : 1.5; ctx.stroke();
  ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff'; ctx.lineWidth = 1.7;
  const sw = w * 0.3, sh = h * 0.32; ctx.beginPath();
  if (u.t === UT.INF) { ctx.moveTo(cx - sw, cy - sh); ctx.lineTo(cx + sw, cy + sh); ctx.moveTo(cx - sw, cy + sh); ctx.lineTo(cx + sw, cy - sh); ctx.stroke(); }
  else if (u.t === UT.ARMOR) { ctx.ellipse(cx, cy, sw, sh, 0, 0, 6.283); ctx.stroke(); }
  else if (u.t === UT.ART) { ctx.arc(cx, cy, sh * 0.75, 0, 6.283); ctx.fill(); }
  else { ctx.moveTo(cx - sw, cy + sh); ctx.lineTo(cx + sw, cy - sh); ctx.stroke(); }
  const f = clamp(u.vhp / 100, 0, 1);
  ctx.fillStyle = 'rgba(0,0,0,.67)'; ctx.fillRect(cx - w / 2, cy + h / 2 + 1, w, 3.5);
  ctx.fillStyle = f > 0.6 ? 'rgb(90,220,90)' : f > 0.3 ? 'rgb(240,200,60)' : 'rgb(240,70,60)'; ctx.fillRect(cx - w / 2, cy + h / 2 + 1, w * f, 3.5);
  ctx.fillStyle = 'rgb(255,240,150)'; for (let i = 0; i < u.entr; i++) ctx.fillRect(cx - w / 2 + 2 + i * 4, cy - h / 2 - 3, 3, 2.5);
  if (!ghost && !g.sup[u.side][u.x][u.y]) {
    ctx.fillStyle = 'rgb(255,60,60)'; ctx.beginPath(); ctx.arc(cx + w / 2 - 0.5, cy - h / 2 - 0.5, 5.5, 0, 6.283); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = 'bold 10px ' + SANS_; ctx.textAlign = 'center'; ctx.fillText('!', cx + w / 2 - 0.5, cy - h / 2 + 3);
  }
  ctx.restore();
}
function outlined(s, x, y, c) {
  ctx.lineJoin = 'round'; ctx.lineWidth = 3; ctx.strokeStyle = '#000'; ctx.strokeText(s, x, y); ctx.fillStyle = c; ctx.fillText(s, x, y);
}
const tile = (x, y, c) => { ctx.fillStyle = c; ctx.fillRect(ox + x * ts + 1, oy + y * ts + 1, ts - 1, ts - 1); };
let stripePat = null, stripeS = -1;
function stripes() {                                                                // blue / red diagonal stripes: ground that both sides claim
  const S = Math.max(8, Math.round(ts * 0.9)); if (!stripePat || stripeS !== S) {
    const c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d');
    x.fillStyle = SIDE_COL[0]; x.fillRect(0, 0, S, S); x.fillStyle = SIDE_COL[1];
    for (const k of [0, S]) { x.beginPath(); x.moveTo(k, 0); x.lineTo(k + S / 2, 0); x.lineTo(0, k + S / 2); x.lineTo(0, k); x.closePath(); x.fill(); }
    stripePat = ctx.createPattern(c, 'repeat'); stripeS = S;
  }
  try { stripePat.setTransform(new DOMMatrix().translate((performance.now() / 70) % stripeS, 0)); } catch (e) { /* ignore */ }
  return stripePat;
}
const ZH = 0.5;
let zone = { g: null, dz: null };
function zoneUpdate() {                                                             // contested / infiltration zones: ground that is friendly only because of the infiltrator (or a besieged fortified city). The field eases in and out so zones grow and fade instead of popping.
  const now = performance.now(), nx = Math.ceil(W / ZH) + 2, ny = Math.ceil(H / ZH) + 2;
  if (zone.g !== g || !zone.dz) zone = { g, nx, ny, dz: new Float32Array(nx * ny).fill(-1), tg: new Float32Array(nx * ny).fill(-1), t: -1e9, last: now, polys: [], segs: [] };
  const dt = Math.min(0.1, (now - zone.last) / 1000); zone.last = now;
  if (now - zone.t > 120) {
    zone.t = now; const tg = zone.tg; tg.fill(-1); const src = [], cities = [];
    for (const u of g.units) { if (u.dead) continue; const sg = u.side === P ? 1 : -1, own = sg * u.t.infl * (0.35 + 0.65 * u.hp / 100) * 1.22, c = (g.ctl[u.x][u.y] - own) * sg, w = Math.max(0, Math.min(1, (-c - 0.2) / 0.5)); if (w > 0) src.push({ u, sg, w, x: u.x + .5, y: u.y + .5 }); }
    for (const n of g.nodes) if (n.contest > 0) cities.push([n.x + .5, n.y + .5]);
    const R = 5;
    for (const q of src) for (let iy = Math.max(0, Math.floor((q.y - R) / ZH)); iy <= Math.min(ny - 1, Math.ceil((q.y + R) / ZH)); iy++) for (let ix = Math.max(0, Math.floor((q.x - R) / ZH)); ix <= Math.min(nx - 1, Math.ceil((q.x + R) / ZH)); ix++) {
      const px = ix * ZH, py = iy * ZH, tot = g.fieldL(px, py), own = q.sg * q.u.t.infl * (0.35 + 0.65 * q.u.hp / 100) * kern((px - q.x) ** 2 + (py - q.y) ** 2), z = Math.min(q.sg * tot, -q.sg * (tot - own));
      if (z > 0) tg[iy * nx + ix] = Math.max(tg[iy * nx + ix], Math.min(1.2, z) * q.w);
    }
    for (const c of cities) for (let iy = Math.max(0, Math.floor((c[1] - 2) / ZH)); iy <= Math.min(ny - 1, Math.ceil((c[1] + 2) / ZH)); iy++) for (let ix = Math.max(0, Math.floor((c[0] - 2) / ZH)); ix <= Math.min(nx - 1, Math.ceil((c[0] + 2) / ZH)); ix++) {
      const d = 1.7 - Math.hypot(ix * ZH - c[0], iy * ZH - c[1]); if (d > 0) tg[iy * nx + ix] = Math.max(tg[iy * nx + ix], Math.min(1.2, d));
    }
  }
  const k = 1 - Math.exp(-dt * 6), dz = zone.dz, tg2 = zone.tg; let any = false;
  for (let i = 0; i < dz.length; i++) { dz[i] += (tg2[i] - dz[i]) * k; if (dz[i] > 0) any = true; }
  const polys = [], segs = []; zone.polys = polys; zone.segs = segs; if (!any) return;
  for (let iy = 0; iy < ny - 1; iy++) for (let ix = 0; ix < nx - 1; ix++) {
    const z = [dz[iy * nx + ix], dz[iy * nx + ix + 1], dz[(iy + 1) * nx + ix + 1], dz[(iy + 1) * nx + ix]]; if (z[0] <= 0 && z[1] <= 0 && z[2] <= 0 && z[3] <= 0) continue;
    const X = [ix * ZH, (ix + 1) * ZH, (ix + 1) * ZH, ix * ZH], Y = [iy * ZH, iy * ZH, (iy + 1) * ZH, (iy + 1) * ZH], out = [], cut = [];
    for (let m = 0; m < 4; m++) { const m2 = (m + 1) % 4, a = z[m] > 0, b = z[m2] > 0; if (a) out.push(X[m], Y[m]); if (a !== b) { const t = z[m] / (z[m] - z[m2]), qx = X[m] + (X[m2] - X[m]) * t, qy = Y[m] + (Y[m2] - Y[m]) * t; out.push(qx, qy); cut.push(qx, qy); } }
    if (out.length >= 6) polys.push(out); if (cut.length === 4) segs.push(cut[0], cut[1], cut[2], cut[3]);
  }
}
function drawContested() {                                                          // striped zone in the side colours, bulging out of the main line, with its own dashed semi-frontline
  zoneUpdate(); if (!zone.polys.length) return;
  ctx.save(); ctx.globalAlpha = .5; ctx.fillStyle = stripes(); ctx.beginPath();
  for (const q of zone.polys) { ctx.moveTo(ox + q[0] * ts, oy + q[1] * ts); for (let k = 2; k < q.length; k += 2) ctx.lineTo(ox + q[k] * ts, oy + q[k + 1] * ts); ctx.closePath(); }
  ctx.fill(); ctx.globalAlpha = .85; ctx.lineWidth = Math.max(1.4, ts * .07); ctx.lineCap = 'butt'; const dl = Math.max(5, ts * .3);
  for (const [col, off] of [[SIDE_COL[1], 0], [SIDE_COL[0], dl]]) {
    ctx.strokeStyle = col; ctx.setLineDash([dl, dl]); ctx.lineDashOffset = -off; ctx.beginPath();
    for (let k = 0; k < zone.segs.length; k += 4) { ctx.moveTo(ox + zone.segs[k] * ts, oy + zone.segs[k + 1] * ts); ctx.lineTo(ox + zone.segs[k + 2] * ts, oy + zone.segs[k + 3] * ts); }
    ctx.stroke();
  }
  ctx.restore();
}
function draw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height);
  if (!g) return;
  if (terrainK !== terrK()) buildTerrain();
  if (dirty) { computeField(); dirty = false; }
  ctx.imageSmoothingEnabled = true;
  if (terrainCv) ctx.drawImage(terrainCv, ox, oy, W * ts, H * ts);
  ctx.save(); ctx.beginPath(); ctx.rect(ox, oy, W * ts, H * ts); ctx.clip();         // territory tint (bilinear = soft blending), clipped to the map
  const cs = ts / RES; ctx.drawImage(tintCv, ox - cs / 2, oy - cs / 2, NX * cs, NY * cs); ctx.restore();
  ctx.strokeStyle = 'rgba(0,0,0,.09)'; ctx.lineWidth = 1; ctx.beginPath();
  for (let x = 0; x <= W; x++) { ctx.moveTo(ox + x * ts, oy); ctx.lineTo(ox + x * ts, oy + H * ts); }
  for (let y = 0; y <= H; y++) { ctx.moveTo(ox, oy + y * ts); ctx.lineTo(ox + W * ts, oy + y * ts); }
  ctx.stroke();
  if (showSupply) for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (g.ter[x][y].passable) {
    if (g.sup[P][x][y]) tile(x, y, 'rgba(80,200,255,.16)'); else if (g.ctl[x][y] > 0) tile(x, y, 'rgba(255,60,60,.27)');
    if (g.sup[B][x][y]) tile(x, y, 'rgba(255,190,80,.16)'); else if (g.ctl[x][y] < 0) tile(x, y, 'rgba(255,60,60,.27)');
  }
  drawContested();
  for (const n of g.nodes) drawNode(n);
  ctx.save(); ctx.translate(ox, oy); ctx.scale(ts, ts); ctx.lineCap = 'round'; ctx.lineJoin = 'round';           // the frontline
  const strokeFront = (w, col) => { ctx.lineWidth = w; ctx.strokeStyle = col; ctx.beginPath(); for (let i = 0; i < front.length; i += 4) { ctx.moveTo(front[i], front[i + 1]); ctx.lineTo(front[i + 2], front[i + 3]); } ctx.stroke(); };
  strokeFront(0.50, 'rgba(255,220,90,.13)'); strokeFront(0.26, 'rgba(20,20,24,.78)'); strokeFront(0.11, 'rgb(255,240,150)');
  { const pulse = .55 + .45 * Math.sin(performance.now() / 180);                       // CONTESTED: the frontline around a besieged city is striped (see drawContested)
    for (const n of g.nodes) if (n.contest > 0) {
      const cx = n.x + .5, cy = n.y + .5;
      ctx.lineWidth = 0.1; ctx.strokeStyle = 'rgba(255,245,200,.95)'; ctx.beginPath(); ctx.arc(cx, cy, 1.05 + .12 * pulse, 0, 6.283); ctx.stroke();
    } }
  ctx.restore();
  for (const n of g.nodes) if (n.contest > 0) { ctx.font = 'bold ' + Math.max(9, ts / 2.6) + 'px ' + SANS_; ctx.textAlign = 'center'; outlined('CONTESTED · ' + n.contest, ox + (n.x + .5) * ts, oy + (n.y + 1.9) * ts, '#ffb347'); }
  if (mode === 1 && spawn) for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (spawn[x][y]) tile(x, y, 'rgba(90,255,140,.35)');
  if (mode === 4 && humanTurn()) { const pt4 = g.paraTiles(me()), a4 = .5 + .15 * Math.sin(performance.now() / 200); for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (pt4[x][y]) tile(x, y, 'rgba(30,160,255,' + a4 + ')'); }
  if (mode === 3 && humanTurn()) for (const n of g.nodes) if (n.t === NT.CITY && n.owner === me()) {   // fortify mode: gold ring = can be fortified now
    const okc = !g.fortReason(me(), n), px = ox + (n.x + .5) * ts, py = oy + (n.y + .5) * ts;
    ctx.strokeStyle = okc ? 'rgba(255,226,122,' + (.6 + .4 * Math.sin(performance.now() / 160)) + ')' : 'rgba(255,255,255,.25)'; ctx.lineWidth = okc ? 3 : 1.5; ctx.setLineDash(okc ? [] : [3, 3]); ctx.beginPath(); ctx.arc(px, py, ts * (okc ? 0.85 : 0.7), 0, 6.283); ctx.stroke(); ctx.setLineDash([]);
  }
  if (sel && selReach && !sel.dead) {
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (selReach[x][y] < BIG && selReach[x][y] <= sel.mp && !g.grid[x][y]) tile(x, y, 'rgba(255,255,255,.3)');
    ctx.font = 'bold ' + Math.max(9, ts / 3) + 'px ' + SANS_; ctx.textAlign = 'left';
    for (const f of g.units) if (f.side !== sel.side) {
      if (g.canAttack(sel, f)) {                                                          // red frame: can attack right now
        ctx.strokeStyle = 'rgb(255,60,40)'; ctx.lineWidth = 2.6; ctx.strokeRect(ox + f.x * ts + 1, oy + f.y * ts + 1, ts - 3, ts - 3);
        const e = g.est(sel, sel.x, sel.y, f); outlined(String(Math.round(e[0])), ox + f.x * ts + 2, oy + f.y * ts + ts - 3, '#fff');
      } else {
        const st = g.strikeTile(sel, f, selReach);                                        // orange dashed frame: one click moves in and attacks
        if (st) {
          ctx.strokeStyle = 'rgb(255,170,40)'; ctx.lineWidth = 2.4; ctx.setLineDash([5, 3]); ctx.strokeRect(ox + f.x * ts + 1, oy + f.y * ts + 1, ts - 3, ts - 3); ctx.setLineDash([]);
          outlined(String(Math.round(st.est[0])), ox + f.x * ts + 2, oy + f.y * ts + ts - 3, '#ffd27a');
          if (hx === f.x && hy === f.y) { ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 2; ctx.setLineDash([3, 3]); ctx.strokeRect(ox + st.x * ts + 2, oy + st.y * ts + 2, ts - 4, ts - 4); ctx.setLineDash([]); ctx.beginPath(); ctx.moveTo(ox + (sel.x + .5) * ts, oy + (sel.y + .5) * ts); ctx.lineTo(ox + (st.x + .5) * ts, oy + (st.y + .5) * ts); ctx.stroke(); }
        }
      }
    }
  }
  if (mode === 2 && inb(hx, hy)) {                                                    // airstrike preview: centre + splash radius
    const t = g.grid[hx][hy];
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) { const x = hx + dx, y = hy + dy; if (inb(x, y)) tile(x, y, Math.max(Math.abs(dx), Math.abs(dy)) <= 1 ? 'rgba(255,150,40,.34)' : 'rgba(255,210,80,.2)'); }
    if (t && t.side !== me()) { ctx.strokeStyle = '#ffa500'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(ox + (hx + .5) * ts, oy + (hy + .5) * ts, ts * 0.8, 0, 6.283); ctx.stroke(); }
  }
  if (inb(hx, hy)) { ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1.5; ctx.strokeRect(ox + hx * ts, oy + hy * ts, ts, ts); }
  const all = g.units.slice().sort((a, b) => a.ry - b.ry);
  for (const u of g.ghosts) drawUnit(u, true);
  for (const u of all) drawUnit(u, false);
  for (const f of g.fx) {
    const k = f.age / f.life;
    if (f.kind === 0) { ctx.font = 'bold ' + Math.max(11, ts / 2) + 'px ' + SANS_; ctx.textAlign = 'center'; outlined(f.text, ox + f.x * ts, oy + (f.y - k * 0.9) * ts, f.c); }
    else if (f.kind === 1) { ctx.globalAlpha = 1 - k; ctx.strokeStyle = f.c; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(ox + f.x * ts, oy + f.y * ts); ctx.lineTo(ox + (f.x + (f.x2 - f.x) * Math.min(1, k * 2.5)) * ts, oy + (f.y + (f.y2 - f.y) * Math.min(1, k * 2.5)) * ts); ctx.stroke(); ctx.globalAlpha = 1; }
    else if (f.kind === 3) { const r = ts * (0.4 + 2.4 * k); ctx.globalAlpha = .6 * (1 - k); ctx.fillStyle = f.c; ctx.beginPath(); ctx.arc(ox + f.x * ts, oy + f.y * ts, r, 0, 6.283); ctx.fill(); ctx.globalAlpha = 1; }
    else { const r = ts * (0.3 + 1.6 * k); ctx.globalAlpha = .78 * (1 - k); ctx.strokeStyle = f.c; ctx.lineWidth = 4 * (1 - k) + 1; ctx.beginPath(); ctx.arc(ox + f.x * ts, oy + f.y * ts, r, 0, 6.283); ctx.stroke(); ctx.globalAlpha = 1; }
  }
  if (showEval && !editing) {                                                          // chess-style evaluation bar: blue share grows from the bottom
    const e = evalNow(), target = Math.max(-9, Math.min(9, e.raw)); evShown += (target - evShown) * 0.12;
    const bx = 8, by = 46, bw = 16, bh = Math.max(60, cssH - 62), pb = 1 / (1 + Math.exp(-evShown));
    ctx.save(); rr(ctx, bx, by, bw, bh, 8); ctx.clip();
    ctx.fillStyle = '#e04c42'; ctx.fillRect(bx, by, bw, bh); ctx.fillStyle = '#4a8cf0'; ctx.fillRect(bx, by + bh * (1 - pb), bw, bh * pb);
    ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fillRect(bx, by + bh * (1 - pb) - 1, bw, 2); ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,.4)'; ctx.lineWidth = 1.5; rr(ctx, bx, by, bw, bh, 8); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(bx - 3, by + bh / 2); ctx.lineTo(bx + 3, by + bh / 2); ctx.moveTo(bx + bw - 3, by + bh / 2); ctx.lineTo(bx + bw + 3, by + bh / 2); ctx.stroke();
    const lead = e.raw >= 0, txt = (lead ? '+' : '-') + Math.abs(e.raw >= 9 || e.raw <= -9 ? 99 : e.raw).toFixed(1);
    ctx.font = 'bold 11px ' + SANS_; ctx.textAlign = 'center'; outlined(txt, bx + bw / 2, lead ? by + bh - 5 : by + 14, lead ? '#cfe3ff' : '#ffd0cb'); ctx.textAlign = 'left';
  }
  const msg = g.winner >= 0 ? null : !duo && g.turn === B ? 'ENEMY (' + DIFF[diff].toUpperCase() + ') IS MOVING...' : mode === 1 ? 'Place ' + buildType.label + ' on a green tile (Esc cancels)' : mode === 2 ? 'AIRSTRIKE: choose an enemy unit (hits nearby enemies too)' : mode === 3 ? 'FORTIFY: choose a gold-ringed city (Esc cancels)' : mode === 4 ? 'PARADROP: choose a blue tile behind enemy lines (Esc cancels)' : null;
  if (msg) {
    ctx.font = 'bold 13px ' + SANS_; ctx.textAlign = 'left'; const sw = ctx.measureText(msg).width;
    rr(ctx, 10, 8, sw + 22, 28, 14); ctx.fillStyle = 'rgba(8,14,36,.82)'; ctx.fill(); ctx.strokeStyle = 'rgba(255,255,255,.3)'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.fillStyle = !duo && g.turn === B ? '#ff9a9a' : '#ffe27a'; ctx.fillText(msg, 21, 27);
  }
}

// ---- layout
function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = mainEl.clientWidth, ch = mainEl.clientHeight;
  if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) { cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr); }
  cssW = cw; cssH = ch; fitTs = Math.max(4, Math.min(cw / W, ch / H)); applyView();
}
const maxZoom = () => Math.max(1, 64 / fitTs);
function applyView() {                                                              // zoom + pan: ts = tile size, (ox, oy) = screen position of the map's top-left corner
  zoom = clamp(zoom, 1, maxZoom()); ts = fitTs * zoom;
  const hw = cssW / 2 / ts, hh = cssH / 2 / ts;
  camX = W <= 2 * hw ? W / 2 : clamp(camX, hw, W - hw); camY = H <= 2 * hh ? H / 2 : clamp(camY, hh, H - hh);
  ox = cssW / 2 - camX * ts; oy = cssH / 2 - camY * ts;
}
function zoomAt(f, sx, sy) {                                                         // zoom by factor f keeping screen point (sx, sy) fixed
  if (sx === undefined) { sx = cssW / 2; sy = cssH / 2; }
  const wx = (sx - ox) / ts, wy = (sy - oy) / ts; zoom *= f; zoom = clamp(zoom, 1, maxZoom());
  const nts = fitTs * zoom; camX = wx + (cssW / 2 - sx) / nts; camY = wy + (cssH / 2 - sy) / nts; applyView();
}
function focusOn(x, y, z) { if (z) zoom = z; camX = x + .5; camY = y + .5; applyView(); }
function defaultView() {                                                            // on small screens start zoomed in on your own HQ
  zoom = fitTs < 22 ? 26 / fitTs : 1; const s = me(), hq = g && g.nodes.find(n => n.t === NT.HQ && (n.vp ? P : B) === s);
  if (hq) focusOn(hq.x, hq.y); else applyView();
}
if (window.ResizeObserver) new ResizeObserver(() => { if (active) resize(); }).observe(mainEl);
window.addEventListener('resize', () => { if (active) resize(); });
// Coming back to the tab (especially on iPad / iPhone): the browser may have thrown away the contents of the big off-screen canvases, which leaves a black map with only the
// red / blue tint showing. Rebuild every cached canvas and the view when the page becomes visible again.
function refreshGfx() {
  if (!active || !g) return;
  terrainK = -1; terrainCv = null; stripePat = null; stripeS = -1; zone = { g: null, dz: null }; dirty = true;
  try { resize(); } catch (e) { /* ignore */ }
  try { draw(); } catch (e) { /* ignore */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { refreshGfx(); setTimeout(refreshGfx, 250); } });
window.addEventListener('pageshow', () => { refreshGfx(); setTimeout(refreshGfx, 250); });
window.addEventListener('focus', () => { if (active && g) { terrainK = -1; dirty = true; } });
window.addEventListener('orientationchange', () => setTimeout(refreshGfx, 300));

// ---- sidebar + HUD (DOM, in the same style as the other games)
const sideCache = {}, setHTML = (id, html) => { if (sideCache[id] !== html) { sideCache[id] = html; $(id).innerHTML = html; } };
const recBtns = [], techBtns = [];
const ICON_IND = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor"><path d="M3 21V10l6 3V9l6 3V5h3v7h3v9z"/></svg>';
const ICON_MAN = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor"><circle cx="12" cy="7" r="4"/><path d="M4 21c0-4.5 3.5-8 8-8s8 3.500 8 8z"/></svg>'.replace('3.500', '3.5');
function buildSide() {
  const rec = $('flRec'), tech = $('flTech');
  UTYPES.forEach(t => { const b = document.createElement('button'); b.type = 'button'; b.className = 'flBtn two'; b.addEventListener('click', () => startBuild(t)); rec.appendChild(b); recBtns.push(b); });
  TECH.forEach((n, k) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'flBtn two'; b.addEventListener('click', () => research(k)); tech.appendChild(b); techBtns.push(b); });
}
const chip = (icon, n, cls) => '<span class="chip ' + (cls || '') + '">' + icon + ' ' + n + '</span>';
function hintText(s, pt) {
  if (g.winner >= 0) return 'The game is over.';
  if (!pt) return 'The enemy is moving. Watch the frontline and the log below.';
  if (mode === 1) return 'Tap a <b class="grn">green tile</b> next to your HQ or a supplied city to place the ' + buildType.label + '. Esc cancels.';
  if (mode === 2) return 'Tap an <b class="gold">enemy unit</b> to bomb it. Enemies up to 2 tiles away are hit too.';
  if (mode === 4) return 'Tap a <b class="blue">light-blue tile</b> deep in enemy territory, away from enemy units. The squad lands with ' + PARA_HP + ' HP, is cut off from supply and can act next turn: aim for an undefended city or factory.';
  if (mode === 3) return 'Tap a <b class="gold">gold-ringed city</b> to fortify it. Each level makes an enemy take one more round to capture it. Esc cancels.';
  if (sel && !sel.dead) {
    if (sel.attacked) return 'This unit has already acted this turn. Select another one, or press End turn.';
    return '<b class="wht">White tiles</b> = where it can move. <b class="red">Red frame</b> = attack now. <b class="gold">Orange dashed frame</b> = one tap moves in and attacks.';
  }
  const idle = g.units.filter(u => u.side === s && !u.attacked && !u.fresh && u.mp > 0).length;
  return 'Tap one of your <b class="blue">' + (s === P ? 'blue' : 'red') + '</b> units to give orders (' + idle + ' can still act), or recruit new ones. Press <b>End turn</b> when you are done.';
}
function refresh() {
  if (!g) return;
  const pt = humanTurn(), s = pt ? me() : P, inc = g.income(s);
  const turnTxt = g.winner >= 0 ? 'GAME OVER' : duo ? sideName(g.turn).toUpperCase() + "'S TURN" : pt ? 'YOUR TURN' : 'ENEMY TURN';
  const turnCls = g.winner >= 0 ? '' : (duo ? (g.turn === P ? 'blue' : 'red') : (pt ? 'blue' : 'red'));
  setHTML('flTurn', '<span class="pill ' + turnCls + '">' + turnTxt + '</span><span class="rd">Round <b>' + g.round + '</b> · ' + (duo ? '1v1 (same device)' : 'vs ' + DIFF[diff] + ' bot') + '</span>');
  setHTML('flWx', 'Weather: <b>' + g.wx.label + '</b>');
  const cardHtml = (icon, label, val, incv, cls) => '<div class="resCard ' + cls + '"><div class="ic">' + icon + '</div><div><div class="lbl">' + label + '</div><div class="val">' + val + '</div><div class="inc">' + (incv >= 0 ? '+' : '') + incv + ' per turn</div></div></div>';
  setHTML('flRes', cardHtml(ICON_IND, 'Industry', g.ind[s], inc[0], 'ind') + cardHtml(ICON_MAN, 'Manpower', g.man[s], inc[1], 'man'));
  setHTML('flMini', 'Units <b>' + g.count(s) + '</b> vs ' + g.count(foeOf(s)) + ' &nbsp;·&nbsp; Airstrike: <b>' + (g.airCd[s] > 0 ? 'ready in ' + g.airCd[s] + ' turn' + (g.airCd[s] > 1 ? 's' : '') : g.ind[s] < AIR_COST ? 'need ' + AIR_COST + ' industry' : 'ready') + '</b>');
  setHTML('flHud', '<span class="hp ' + turnCls + '">' + (g.winner >= 0 ? 'GAME OVER' : duo ? sideName(g.turn) : pt ? 'YOUR TURN' : 'ENEMY TURN') + '</span><span class="hp">Round ' + g.round + '</span><span class="hp ind" title="Industry: buys units, research, depots and airstrikes">' + ICON_IND + ' ' + g.ind[s] + ' <i>(' + (inc[0] >= 0 ? '+' : '') + inc[0] + ')</i></span><span class="hp man" title="Manpower: needed to recruit units">' + ICON_MAN + ' ' + g.man[s] + ' <i>(+' + inc[1] + ')</i></span>');
  setHTML('flHint', hintText(s, pt));
  let pc = 0, bc = 0; for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (g.ter[x][y].passable) { if (g.ctl[x][y] > 0) pc++; else bc++; }
  const pct = Math.round(100 * pc / Math.max(1, pc + bc)); $('flBarP').style.width = pct + '%'; $('flBarTxt').textContent = pct + '% blue territory';
  UTYPES.forEach((t, i) => {
    const b = recBtns[i], need = [g.ind[s] < t.ind ? (t.ind - g.ind[s]) + ' more industry' : '', g.man[s] < t.man ? (t.man - g.man[s]) + ' more manpower' : ''].filter(Boolean).join(' and ');
    setHTMLEl(b, '<div class="r1"><span><small>' + (i + 1) + '</small> <b>' + t.label + '</b></span><span>' + chip(ICON_IND, t.ind, g.ind[s] < t.ind ? 'lack' : 'ind') + chip(ICON_MAN, t.man, g.man[s] < t.man ? 'lack' : 'man') + '</span></div><div class="r2">' + (need ? 'Need ' + need : 'ATK ' + t.atk + ' · DEF ' + t.def + ' · MOVE ' + t.mp + (t.range > 1 ? ' · RANGE ' + t.range : '')) + '</div>');
    b.title = t.label + ': attack ' + t.atk + ', defence ' + t.def + ', move ' + t.mp + (t.range > 1 ? ', range ' + t.range + ' (must not move to fire)' : '') + '. Appears next to your HQ / supplied cities and can act next turn.';
    b.disabled = !(pt && !need); b.classList.toggle('on', mode === 1 && buildType === t);
  });
  const air = $('flAir'); setHTMLEl(air, '<div class="r1"><span><small>A</small> <b>Airstrike</b></span><span>' + chip(ICON_IND, AIR_COST, g.ind[s] < AIR_COST ? 'lack' : 'ind') + '</span></div><div class="r2">' + AIR_DMG + ' damage, ' + AIR_SPLASH1 + ' / ' + AIR_SPLASH2 + ' splash within 2 tiles</div>');
  air.disabled = !(pt && g.ind[s] >= AIR_COST && g.airCd[s] === 0); air.classList.toggle('on', mode === 2);
  const fortOk = g.nodes.some(n => !g.fortReason(s, n)), fort = $('flFort'), myCities = g.nodes.filter(n => n.t === NT.CITY && n.owner === s && n.fort < 2), fortMin = myCities.length ? Math.min(...myCities.map(n => FORT_COST[n.fort])) : FORT_COST[0];
  setHTMLEl(fort, '<div class="r1"><span><small>F</small> <b>Fortify city</b></span><span>' + chip(ICON_IND, FORT_COST[0] + ' / ' + FORT_COST[1], g.ind[s] < fortMin ? 'lack' : 'ind') + '</span></div><div class="r2">Level I / II: enemies need 1 / 2 extra rounds to take it</div>');
  fort.disabled = !(pt && fortOk); fort.classList.toggle('on', mode === 3);
  { const tb = $('flTrade'), tr = g.exchReason(s); setHTMLEl(tb, '<div class="r1"><span><small>T</small> <b>Trade manpower</b></span><span>' + chip(ICON_MAN, EXCH_MAN, g.man[s] < EXCH_MAN ? 'lack' : 'man') + ' &rarr; ' + chip(ICON_IND, '+' + EXCH_IND, 'ind') + '</span></div><div class="r2">' + (EXCH_MAX - g.exch[s]) + ' of ' + EXCH_MAX + ' trades left this turn</div>'); tb.disabled = !(pt && !tr); }
  { const hb = $('flHeal'), hs = sel && !sel.dead && sel.side === s ? sel : null, hr = hs ? g.healReason(hs) : 'Select a wounded unit', amt = hs && !hr ? Math.min(g.healAmount(hs), g.man[s] * 4) : 0, hc = Math.ceil(amt / 4);
    setHTMLEl(hb, '<div class="r1"><span><small>H</small> <b>Heal unit</b></span><span>' + chip(ICON_MAN, hs && !hr ? hc : '1 per 4 HP', hs && !hr && g.man[s] < hc ? 'lack' : 'man') + '</span></div><div class="r2">' + (hs && !hr ? '+' + amt + ' HP, the unit rests this turn' : hr) + '</div>'); hb.disabled = !(pt && hs && !hr); }
  { const pr = g.paraReason(s), pb = $('flPara'); setHTMLEl(pb, '<div class="r1"><span><small>P</small> <b>Paratroopers</b></span><span>' + chip(ICON_IND, PARA_COST[0], g.ind[s] < PARA_COST[0] ? 'lack' : 'ind') + chip(ICON_MAN, PARA_COST[1], g.man[s] < PARA_COST[1] ? 'lack' : 'man') + '</span></div><div class="r2">' + (g.round < PARA_ROUND ? 'Unlocks in round ' + PARA_ROUND : g.paraCd[s] > 0 ? 'Rearming: ready in ' + g.paraCd[s] + ' turn' + (g.paraCd[s] > 1 ? 's' : '') : 'Drop a squad behind enemy lines') + '</div>'); pb.disabled = !(pt && !pr); pb.classList.toggle('on', mode === 4); }
  { const eb = $('flEvalBox'); eb.style.display = showEval ? '' : 'none'; $('flEval').textContent = 'Eval bar: ' + (showEval ? 'on' : 'off') + ' [E]';
    if (showEval && g) {
      const e = evalNow(), pct = Math.round(e.p * 100), en = k => duo ? (k === P ? 'Blue' : 'Red') : (k === P ? 'You' : 'Enemy'), who = e.raw >= 0 ? en(P) : en(B), adv = e.raw >= 9 || e.raw <= -9 ? 'decisive' : Math.abs(e.raw) < 0.25 ? 'even' : Math.abs(e.raw) < 0.8 ? 'slight edge' : Math.abs(e.raw) < 1.8 ? 'clear edge' : 'winning';
      setHTML('flEvalBox', '<div class="evh"><b>' + (adv === 'even' ? 'Position: even' : who + ': ' + adv) + ' (' + (e.raw >= 0 ? '+' : '-') + Math.min(99, Math.abs(e.raw)).toFixed(1) + ')</b><span>' + sideName(P) + ' ' + pct + '% / ' + sideName(B) + ' ' + (100 - pct) + '%</span></div><div class="evc">' + e.parts.map((v, i) => '<i class="' + (v > 0.05 ? 'pos' : v < -0.05 ? 'neg' : '') + '" title="' + EV_NAMES[i] + ': ' + (v >= 0 ? sideName(P) : sideName(B)) + ' ahead">' + EV_NAMES[i] + ' ' + (v >= 0 ? '+' : '') + v.toFixed(1) + '</i>').join('') + '</div>');
    } }
  $('flSound').textContent = soundOn ? 'Sound: on' : 'Sound: off';
  setHTMLEl($('flDepot'), '<div class="r1"><span><small>D</small> <b>Forward depot</b></span><span>' + chip(ICON_IND, DEPOT_COST, g.ind[s] < DEPOT_COST ? 'lack' : 'ind') + '</span></div><div class="r2">Select a unit, then build a supply point under it</div>');
  $('flDepot').disabled = !(pt && sel && !sel.dead && sel.side === s && g.ind[s] >= DEPOT_COST && !sel.attacked && !g.nodeAt(sel.x, sel.y) && g.sup[s][sel.x][sel.y]);
  TECH.forEach((n, k) => {
    const b = techBtns[k], lvl = g.tech[s][k], cost = g.techCost(s, k);
    setHTMLEl(b, '<div class="r1"><span><b>' + n + '</b> <small>level ' + lvl + '/3</small></span><span>' + (lvl < 3 ? chip(ICON_IND, cost, g.ind[s] < cost ? 'lack' : 'ind') : '<span class="chip max">MAX</span>') + '</span></div><div class="r2">' + TECH_DESC[k] + '</div>');
    b.disabled = !(pt && lvl < 3 && g.ind[s] >= cost);
  });
  $('flEnd').disabled = !pt; $('flSupply').classList.toggle('on', showSupply);
  const u = sel;
  if (u && !u.dead) { const t = g.ter[u.x][u.y]; setHTML('flInfo', '<b>' + u.t.label + '</b> &nbsp; HP <b>' + u.hp + '</b>/100 &nbsp; Move left <b>' + u.mp + '</b><br>ATK ' + u.t.atk + ' · DEF ' + u.t.def + (u.t.range > 1 ? ' · RANGE ' + u.t.range : '') + '<br>Dug in: ' + u.entr + '/3 &nbsp; on ' + t.label + ' (defence x' + t.def + ')<br>' + (g.sup[u.side][u.x][u.y] ? '<span class="ok">Supplied</span>' : '<span class="bad">CUT OFF - losing HP every turn</span>') + (u.attacked ? ' &nbsp;(has acted)' : '')); }
  else setHTML('flInfo', '<i>No unit selected.</i>');
  if (inb(hx, hy)) {
    const t = g.ter[hx][hy], n = g.nodeAt(hx, hy), h = g.grid[hx][hy];
    setHTML('flTerr', t.label + ' (defence x' + t.def + ', move cost ' + (t.passable ? t.cost : 'impassable') + ')' + (n ? ' - ' + (n.owner < 0 ? 'neutral ' : n.owner === P ? 'blue ' : 'red ') + (n.fort ? 'fortified (level ' + n.fort + ') ' : '') + n.t.label.toLowerCase() + (n.contest > 0 ? ' - CONTESTED, falls in ' + n.contest + ' round' + (n.contest > 1 ? 's' : '') : '') + (n.t.cap && n.owner !== (humanTurn() ? me() : P) ? ' (capturing costs ' + n.t.cap + ' HP)' : '') : '') + (h ? ' - ' + (h.side === P ? 'blue ' : 'red ') + h.t.label + ' ' + h.hp + ' HP' : ''));
  } else setHTML('flTerr', 'Hover or tap a tile for details.');
  const logEl = $('flLog'); if (logShown < g.logs.length) { while (logShown < g.logs.length) logEl.appendChild(document.createTextNode(g.logs[logShown++] + '\n')); logEl.scrollTop = logEl.scrollHeight; }
}
function setHTMLEl(el, html) { if (el._h !== html) { el._h = html; el.innerHTML = html; } }
function showOver() {
  const win = g.winner === P, t = $('flOverTitle');
  t.textContent = duo ? (win ? 'Blue wins' : 'Red wins') : win ? 'Victory' : 'Defeat'; t.className = duo ? (win ? 'blue' : 'red') : win ? 'win' : 'lose';
  $('flOverMsg').textContent = g.endReason + '  Round ' + g.round + (duo ? ' (1v1).' : ' vs ' + DIFF[diff] + '.');
  showPanel('over');
}

// ---- custom start editor: build a position (terrain, structures, units, resources), then play it
let editing = false, eg = null, edTool = 'pan', edOwner = 0, edPrev = null, edPainting = false, edLast = -1;
const ED_KEY = 'fl.custom';
function edMsg(t) { $('ceMsg').textContent = t || ''; }
function edBuildUnitButtons() {
  const box = $('ceUnits'); if (box.childElementCount) return;
  for (const side of [0, 1]) for (const t of UTYPES) { const b = document.createElement('button'); b.type = 'button'; b.className = 'ceT ' + (side ? 'red' : 'blue'); b.dataset.tool = 'u:' + t.o + ':' + side; b.textContent = (side ? 'Red ' : 'Blue ') + t.label; box.appendChild(b); }
}
function edFresh() { const b = new Game((Math.random() * 4294967295) >>> 0, 1, false); b.fxOn = false; b.sfx = null; return b; }
function edLoadDraft() {
  try {
    const d = JSON.parse(store.get(ED_KEY, 'null')); if (!d || !d.sv) return null;
    const b = new Game(0, 1, false, d.sv); b.fxOn = false; b.sfx = null; b.logs = [];
    $('ceIndB').value = d.res[0]; $('ceManB').value = d.res[1]; $('ceIndR').value = d.res[2]; $('ceManR').value = d.res[3]; $('ceRound').value = d.round; $('ceWx').value = d.wx; if (d.opp !== undefined) $('ceOpp').value = d.opp;
    return b;
  } catch (e) { return null; }
}
function edDraft() {
  return { sv: eg.serialize(), res: [+$('ceIndB').value || 0, +$('ceManB').value || 0, +$('ceIndR').value || 0, +$('ceManR').value || 0], round: +$('ceRound').value || 1, wx: $('ceWx').value, opp: $('ceOpp').value };
}
function edSaveDraft() { try { store.set(ED_KEY, JSON.stringify(edDraft())); } catch (e) { /* ignore */ } }
function edOpen() {
  edBuildUnitButtons(); edPrev = { g, bot }; editing = true; document.body.classList.add('fle');
  $('ceOpp').value = pickDuo ? 'd' : String(pickDiff);
  eg = edLoadDraft() || edFresh(); if (!store.get(ED_KEY, null)) { $('ceIndB').value = $('ceIndR').value = 60; $('ceManB').value = $('ceManR').value = 40; $('ceRound').value = 1; $('ceWx').value = 'CLEAR'; }
  g = eg; bot = null; sel = null; selReach = null; mode = 0; edSetTool('pan'); edMsg(''); showPanel(null); zoom = 1; terrainK = -1; dirty = true; resize(); applyView();
}
function edLeave() {                                                                   // back to whatever game (or none) was open before
  if (!editing) return; edSaveDraft(); editing = false; edPainting = false; document.body.classList.remove('fle');
  g = edPrev ? edPrev.g : null; bot = edPrev ? edPrev.bot : null; edPrev = null; eg = null; sel = null; selReach = null; mode = 0; terrainK = -1; dirty = true;
}
function edBack() { edLeave(); openStart(!!(g && g.winner < 0)); }
function edSetTool(t) { edTool = t; for (const b of document.querySelectorAll('#flEditUI .ceT')) b.classList.toggle('on', b.dataset.tool === t); }
function edDelUnit(u) { const i = eg.units.indexOf(u); if (i >= 0) eg.units.splice(i, 1); eg.grid[u.x][u.y] = null; }
function edApply(x, y) {
  if (!inb(x, y) || !eg) return;
  const key = x * 100 + y; if (key === edLast && edPainting) return; edLast = key;
  const [k, a, b] = edTool.split(':'), u = eg.grid[x][y], n = eg.nodeAt(x, y); edMsg('');
  if (k === 'erase') { if (u) edDelUnit(u); else if (n && n.t !== NT.HQ) eg.nodes.splice(eg.nodes.indexOf(n), 1); else if (n) edMsg('Headquarters cannot be erased. Use "Move HQ" instead.'); }
  else if (k === 'u') {
    if (!eg.ter[x][y].passable) { edMsg('Units cannot stand on ' + eg.ter[x][y].label.toLowerCase() + '.'); return; }
    if (u) edDelUnit(u);
    const t = UTYPES[+a], nu = new Unit(t, +b, x, y); nu.hp = nu.vhp = 100; nu.vis = 1; nu.mp = t.mp; eg.addUnit(nu, 1);
  } else if (k === 'n') {
    if (!eg.ter[x][y].passable) { edMsg('Structures need passable ground.'); return; }
    if (n && n.t === NT.HQ) { edMsg('A headquarters is already here.'); return; }
    if (n) eg.nodes.splice(eg.nodes.indexOf(n), 1);
    eg.nodes.push(new Node(NT[a], x, y, edOwner));
  } else if (k === 'hq') {
    if (!eg.ter[x][y].passable) { edMsg('The HQ needs passable ground.'); return; }
    const hq = eg.nodes.find(q => q.t === NT.HQ && (q.vp ? P : B) === +a); if (!hq) return;
    if (n && n !== hq) { if (n.t === NT.HQ) { edMsg('The other HQ is there.'); return; } eg.nodes.splice(eg.nodes.indexOf(n), 1); }
    hq.x = x; hq.y = y;
  } else if (k === 't') {
    const tt = TERR[a];
    if (!tt.passable && (u || n)) { edMsg('Remove the ' + (u ? 'unit' : 'structure') + ' first.'); return; }
    eg.ter[x][y] = tt; terrainK = -1;
  }
  eg.recompute(); dirty = true;
}
function edClearUnits() { for (const u of eg.units.slice()) edDelUnit(u); eg.recompute(); dirty = true; edMsg('All units removed. Add some with the unit buttons.'); }
function edPlay() {
  const hqs = eg.nodes.filter(q => q.t === NT.HQ);
  if (hqs.length < 2) { edMsg('Both headquarters are needed.'); return; }
  if (!eg.units.some(u => u.side === P) || !eg.units.some(u => u.side === B)) { edMsg('Each side needs at least one unit.'); return; }
  edSaveDraft();
  const d = edDraft(), sv = eg.serialize(), opp = $('ceOpp').value, isDuo = opp === 'd', lv = isDuo ? diff : +opp;
  sv.ind = [Math.max(0, d.res[0]), Math.max(0, d.res[2])]; sv.man = [Math.max(0, d.res[1]), Math.max(0, d.res[3])]; sv.round = clamp(d.round, 1, 40); sv.wx = d.wx;
  sv.turn = P; sv.winner = -1; sv.endReason = ''; sv.airCd = [0, 0]; sv.paraCd = [0, 0]; sv.exch = [0, 0]; sv.logs = [];
  for (const o of sv.nodes) { o.contest = 0; o.cBy = -1; }
  pickDiff = lv; pickDuo = isDuo; editing = false; edPainting = false; document.body.classList.remove('fle'); edPrev = null; eg = null;
  diff = lv; duo = isDuo; store.set('fl.diff', String(lv)); store.set('fl.duo', isDuo ? '1' : '0');
  g = new Game((Math.random() * 4294967295) >>> 0, lv, isDuo, sv); g.sfx = onSfx;
  g.logs = []; g.say('--- Custom start: round ' + g.round + '. Good luck! ---');
  for (const u of g.units) { u.mp = Math.max(1, u.t.mp - g.wx.pen(u.t)); u.moved = u.attacked = u.fresh = false; u.entr = 0; u.vis = 1; }
  if (!duo) g.incMul[B] = [0.8, 1.0, 1.15, 1.15][lv];
  bot = duo ? null : makeBot(g, lv, B); resetUi(); snapshot(); showPanel(null); refresh(true); resize(); defaultView();
}
$('flCustom').addEventListener('click', edOpen);
for (const b of document.querySelectorAll('#flEditUI .ceT')) b.addEventListener('click', () => edSetTool(b.dataset.tool));
$('ceUnits').addEventListener('click', e => { const b = e.target.closest('.ceT'); if (b) edSetTool(b.dataset.tool); });
for (const b of document.querySelectorAll('#ceOwner .ceO')) b.addEventListener('click', () => { edOwner = +b.dataset.o; for (const c of document.querySelectorAll('#ceOwner .ceO')) c.classList.toggle('on', c === b); });
$('ceNew').addEventListener('click', () => { eg = edFresh(); g = eg; terrainK = -1; dirty = true; edMsg('New random map.'); });
$('ceClear').addEventListener('click', edClearUnits);
$('ceSave').addEventListener('click', () => { edSaveDraft(); edMsg('Layout saved. It will be here next time you open Custom start.'); });
$('cePlay').addEventListener('click', edPlay); $('ceBack').addEventListener('click', edBack);

// ---- input
function tileAt(e) { const r = cv.getBoundingClientRect(), x = Math.floor((e.clientX - r.left - ox) / ts), y = Math.floor((e.clientY - r.top - oy) / ts); return inb(x, y) ? [x, y] : [-1, -1]; }
cv.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') [hx, hy] = tileAt(e); });
cv.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') { hx = hy = -1; } });
const fp = new Map(); let pinch = null, dragMoved = false;
cv.addEventListener('pointerdown', e => {
  if (!active || !g || anyPanel()) return;
  e.preventDefault(); if (e.pointerType === 'mouse') [hx, hy] = tileAt(e);
  if (e.pointerType === 'mouse' && e.button === 2) { cancel(); return; }
  try { cv.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
  fp.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
  if (fp.size === 1) { dragMoved = false; if (editing && edTool !== 'pan') { edPainting = true; edLast = -1; const t = tileAt(e); edApply(t[0], t[1]); } }
  if (fp.size === 2) { const [a, b] = [...fp.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; dragMoved = true; edPainting = false; }
});
cv.addEventListener('pointermove', e => {
  const p = fp.get(e.pointerId); if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
  if (editing && edPainting && fp.size === 1) { dragMoved = true; const t = tileAt(e); edApply(t[0], t[1]); return; }
  if (fp.size >= 2 && pinch) {
    const [a, b] = [...fp.values()], d = Math.hypot(a.x - b.x, a.y - b.y) || 1, r = cv.getBoundingClientRect();
    zoomAt(d / pinch.d, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top); pinch.d = d;
    camX -= dx / 2 / ts; camY -= dy / 2 / ts; applyView(); return;
  }
  if (!dragMoved && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) > (e.pointerType === 'mouse' ? 6 : 10)) dragMoved = true;
  if (dragMoved) { camX -= dx / ts; camY -= dy / ts; applyView(); }
});
function fpEnd(e) {
  const p = fp.get(e.pointerId); if (!p) return; fp.delete(e.pointerId);
  if (fp.size < 2) pinch = null;
  if (fp.size === 0) edPainting = false;
  if (e.type === 'pointerup' && fp.size === 0 && !dragMoved && !editing && active && g && !anyPanel()) { [hx, hy] = tileAt(e); click(hx, hy); if (e.pointerType !== 'mouse') hx = hy = -1; }
}
cv.addEventListener('pointerup', fpEnd); cv.addEventListener('pointercancel', fpEnd);
cv.addEventListener('wheel', e => { if (!active || !g || anyPanel()) return; e.preventDefault(); const r = cv.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
$('flZin').addEventListener('click', () => zoomAt(1.35)); $('flZout').addEventListener('click', () => zoomAt(1 / 1.35)); $('flZfit').addEventListener('click', () => { zoom = 1; applyView(); });
cv.addEventListener('contextmenu', e => e.preventDefault());

const DIFF_DESC = ['Unfocused and rarely coordinates. Gets 80% of normal income.', 'Weighs objectives, terrain, danger and supply.', 'Simulates each move\'s effect on the frontline and on supply: hunts encirclements, builds depots, researches, uses air support. +15% income.', '+15% income, and no fixed thresholds: every move, attack, recruit, research, airstrike, paradrop, fortification, treatment and trade is scored with the same position model, including what the enemy can do in reply. Aggressive when it pays, patient when it does not, and it defends its HQ and cities before anything else.'];
function openStart(canCancel) { pickDiff = diff; refreshPick(); $('flStartCancel').style.display = canCancel ? '' : 'none'; showPanel('start'); }
function refreshPick() {
  for (const b of document.querySelectorAll('#flStart .flDiff')) b.classList.toggle('on', +b.dataset.d === pickDiff);
  for (const b of document.querySelectorAll('#flStart .flMode')) b.classList.toggle('on', (b.dataset.m === 'duo') === pickDuo);
  $('flDiffRow').style.display = pickDuo ? 'none' : '';
  $('flDiffDesc').textContent = pickDuo ? 'Two players share this device and take turns: Player 1 (Blue) moves first, then Player 2 (Red). A "pass the device" screen appears between turns.' : DIFF_DESC[pickDiff];
  const sv = loadSave(); $('flContinue').style.display = sv ? '' : 'none'; if (sv) $('flContinue').textContent = 'Continue · ' + saveLabel(sv);
}
for (const b of document.querySelectorAll('#flStart .flDiff')) b.addEventListener('click', () => { pickDiff = +b.dataset.d; refreshPick(); });
for (const b of document.querySelectorAll('#flStart .flMode')) b.addEventListener('click', () => { pickDuo = b.dataset.m === 'duo'; refreshPick(); });
$('flStartGo').addEventListener('click', () => requestNew(pickDiff, pickDuo));
$('flContinue').addEventListener('click', continueGame);
$('flWarnGo').addEventListener('click', () => { clearSave(); const p = pendingNew || [pickDiff, pickDuo]; beginNew(p[0], p[1]); });
$('flWarnNo').addEventListener('click', () => openStart(!!g));
$('flPassGo').addEventListener('click', () => showPanel(null));
$('flStartCancel').addEventListener('click', () => showPanel(g && g.winner >= 0 ? 'over' : null));
$('flStartMenu').addEventListener('click', () => exit());
$('flMenu').addEventListener('click', () => { edLeave(); exit(); });
$('flHelpBtn').addEventListener('click', () => { resumeAfterHelp = anyPanel() ? null : 'game'; showPanel('help'); });
$('flHelpClose').addEventListener('click', () => showPanel(g && g.winner >= 0 && overT < 0 ? 'over' : (duo && g && g.winner < 0 && resumeAfterHelp === 'pass' ? 'pass' : null)));
for (const b of document.querySelectorAll('#flHelp .flTab')) b.addEventListener('click', () => {
  for (const t of document.querySelectorAll('#flHelp .flTab')) t.classList.toggle('on', t === b);
  for (const p of document.querySelectorAll('#flHelp .flHelpPane')) p.style.display = p.id === 'flHelp_' + b.dataset.tab ? '' : 'none';
  $('flHelpBody').scrollTop = 0;
});
$('flNew').addEventListener('click', () => openStart(true));
$('flSupply').addEventListener('click', () => { showSupply = !showSupply; });
$('flAir').addEventListener('click', startAir); $('flDepot').addEventListener('click', depot); $('flFort').addEventListener('click', startFort); $('flPara').addEventListener('click', startPara); $('flHeal').addEventListener('click', healSel); $('flTrade').addEventListener('click', tradeMan);
$('flEval').addEventListener('click', () => { showEval = !showEval; store.set('fl.eval', showEval ? '1' : '0'); });
$('flSound').addEventListener('click', () => { soundOn = !soundOn; if (soundOn) playSfx('click'); });
$('flEnd').addEventListener('click', endPlayerTurn); $('flCancel').addEventListener('click', cancel);
$('flOverNew').addEventListener('click', () => openStart(true)); $('flOverView').addEventListener('click', () => showPanel(null)); $('flOverMenu').addEventListener('click', () => exit());
window.addEventListener('keydown', e => {
  if (!active) return;
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
  if (editing) {
    if (e.code === 'Escape') edBack(); else if (e.code === 'Equal' || e.code === 'NumpadAdd') zoomAt(1.25); else if (e.code === 'Minus' || e.code === 'NumpadSubtract') zoomAt(1 / 1.25);
    else if (e.code.startsWith('Arrow')) { e.preventDefault(); if (e.code === 'ArrowLeft') camX -= 3; if (e.code === 'ArrowRight') camX += 3; if (e.code === 'ArrowUp') camY -= 3; if (e.code === 'ArrowDown') camY += 3; applyView(); }
    return;
  }
  if (e.code === 'Escape') {
    if (panels.help.classList.contains('show')) $('flHelpClose').click();
    else if (panels.warn.classList.contains('show')) $('flWarnNo').click();
    else if (panels.pass.classList.contains('show')) return;
    else if (anyPanel()) { if (panels.start.classList.contains('show') && g) $('flStartCancel').click(); else exit(); }
    else cancel();
    return;
  }
  if (anyPanel() || !g) return;
  if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); endPlayerTurn(); }
  else if (e.code === 'KeyS') showSupply = !showSupply; else if (e.code === 'KeyA') startAir(); else if (e.code === 'KeyD') depot(); else if (e.code === 'KeyF') startFort(); else if (e.code === 'KeyP') startPara(); else if (e.code === 'KeyH') healSel();
  else if (e.code === 'KeyM') { soundOn = !soundOn; if (soundOn) playSfx('click'); }
  else if (e.code === 'Equal' || e.code === 'NumpadAdd') zoomAt(1.25); else if (e.code === 'Minus' || e.code === 'NumpadSubtract') zoomAt(1 / 1.25); else if (e.code === 'Digit0') { zoom = 1; applyView(); }
  else if (e.code.startsWith('Arrow')) { e.preventDefault(); const st = 3; if (e.code === 'ArrowLeft') camX -= st; if (e.code === 'ArrowRight') camX += st; if (e.code === 'ArrowUp') camY -= st; if (e.code === 'ArrowDown') camY += st; applyView(); }
  else if (e.code === 'KeyT') tradeMan();
  else if (e.code === 'KeyE') { showEval = !showEval; store.set('fl.eval', showEval ? '1' : '0'); }
  else if (/^Digit[1-4]$/.test(e.code)) startBuild(UTYPES[+e.code.slice(5) - 1]);
});

// ---- loop / lifecycle
function loop(now) {
  if (!active) return;
  const dt = Math.min(120, now - lastTs); lastTs = now; acc += dt; let n = 0;
  while (acc >= 25 && n++ < 6) { tick(); acc -= 25; } if (n >= 6) acc = 0;
  if (++frameN % 5 === 0) refresh();
  draw(); raf = requestAnimationFrame(loop);
}
function open() {
  active = true; document.body.classList.add('fl'); resize(); if (typeof initAudio === 'function') initAudio(); lastTs = performance.now(); acc = 0; cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
  if (g && g.winner < 0) showPanel(null); else openStart(false);
}
function exit() {
  active = false;                                                                  // no save here: the checkpoint is the start of the turn
 cancelAnimationFrame(raf); showPanel(null);
  document.body.classList.remove('fl'); document.body.classList.add('home');
  try { $('cardFl').focus(); } catch (e) { /* ignore */ }
}
buildSide();
return { open, exit, api: { Game, Bot, TERR, UT, NT, FORT_COST, playSfx, startFort, startPara, PARA_COST, PARA_ROUND, PARA_CD, newGame: (d, isDuo) => beginNew(d, !!isDuo), state: () => g, bot: () => bot, click, endTurn: endPlayerTurn, select, startBuild, startAir, research, showSupply: v => { showSupply = v; }, ts: () => ts, loadSave, continueGame, snapshot, me, isDuo: () => duo, setHover: (x, y) => { hx = x; hy = y; } } };
})();

document.getElementById('cardFl').addEventListener('click', () => {
  document.getElementById('moreList').classList.remove('open');
  document.body.classList.remove('home'); document.body.classList.add('fl');
  FL.open();
});
