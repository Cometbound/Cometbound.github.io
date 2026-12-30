/* =====================================================================================
 *  FRONTLINE 2  -  turn-based strategy on a flowing frontline (ported from the Java original)
 *
 *  The frontlines are contours of influence fields summed from every unit and every owned structure (one field per side),
 *  recomputed every frame from the units' rendered positions. Where a side leads the strongest rival it holds the ground; where nobody
 *  leads by much the ground is neutral. Supply flows only through friendly-controlled ground, so encircling an enemy cuts their supply.
 *  Two or three sides; each side may bring a pre-game buff.
 * ===================================================================================== */
const FL2 = (() => {
'use strict';
// ------------------------------------------------------------------ data
let W = 46, H = 30, NS = 2;                                       // map size and number of sides: set by setDims() before a game is created
const RES = 3, P = 0, B = 1, C = 2, BIG = 1 << 28;
function setDims(ns) { NS = ns; if (ns === 3) { W = 48; H = 44; } else { W = 46; H = 30; } }
const AIR_COST = 15, DEPOT_COST = 12;
const AIR_DMG = 40, AIR_SPLASH1 = 16, AIR_SPLASH2 = 8;           // airstrike: centre / adjacent tiles / two tiles away
const EXCH_MAN = 10, EXCH_IND = 6, EXCH_MAX = 3;                 // trade 10 manpower for 6 industry, at most 3 times per turn
const HEAL_BASE = 10;                                            // HP restored by the Heal order (+5 if the unit did not move, +5 in a friendly HQ / city); costs 1 manpower per 4 HP
const PARA_COST = [22, 10], PARA_ROUND = 6, PARA_HP = 80, PARA_CD = 6, PARA_DEPTH = 1.0, PARA_HQ_SAFE = 6;   // paratroopers: industry / manpower, first usable in round 6, landing HP, cooldown (turns), how far behind the front (control strength) a drop must be
const EVAL_N = 13, EVAL_W = [1.66, 0.9, 1.04, 0.86, 0.27, 0.06, 1.3, 0.87, 0, 0.41, 0.79, 0.45, 0.55];   // logistic weights fitted on 133 decided bot-vs-bot games (5-fold CV log-loss 0.2725). The stockpile counts inside the army term, so its own weight is 0.
const EVAL_GROUP = [0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 0, 2, 6], EVAL_GROUP_N = 9;          // which sidebar chip each feature feeds
const FORT_COST = [15, 25, 35];                                  // industry to raise a city to fortification level 1 / 2 / 3 (each level delays an enemy capture by one round)
const DIFF = ['Easy', 'Medium', 'Hard', 'Impossible'];
const TECH = ['Firepower', 'Fortification', 'Logistics'];
const TECH_DESC = ['+12% attack / level', '+12% defence / level', '+3 supply range, less attrition'];
const SIDE_COL = ['#3d8bff', '#ff4d43', '#ffc233'], SIDE_NAME = ['Blue', 'Red', 'Gold'];
const BT_ROUNDS = 25, BT_NEED = 0.4, BT_TURNS = 2, BT_WAVES = [4, 7, 10, 13, 16];   // Breakthrough: the defender wins when round 25 ends; the attacker needs 40% of the Line at the start of 2 consecutive turns; 2 free infantry arrive on these rounds
const NEUT = 0.3;                                                // |control strength| below this = neutral ground (nobody in particular holds it)
const DX8 = [-1, 0, 1, -1, 1, -1, 0, 1], DY8 = [-1, -1, -1, 0, 0, 1, 1, 1], DX4 = [1, -1, 0, 0], DY4 = [0, 0, 1, -1];
const inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
const cheb = (a, b, c, d) => Math.max(Math.abs(a - c), Math.abs(b - d));
const hpf = hp => 0.4 + 0.6 * hp / 100;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const kern = d2 => (d2 < 150 ? Math.exp(-d2 / 9.5) : 0) + 0.22 / (1 + d2 / 25);

const TERR = {
  PLAIN: { id: 0, label: 'Plains', cost: 1, def: 1.0 }, FOREST: { id: 1, label: 'Forest', cost: 2, def: 1.3 }, HILL: { id: 2, label: 'Hills', cost: 2, def: 1.45 },
  MOUNTAIN: { id: 3, label: 'Mountains', cost: 99, def: 1.7 }, WATER: { id: 4, label: 'Water', cost: 99, def: 1.0 },
  DESERT: { id: 5, label: 'Desert', cost: 1, def: 0.9, note: 'no cover: -10% defence' }, SWAMP: { id: 6, label: 'Swamp', cost: 3, def: 1.1, note: 'slow going (engineers cross freely)' },
  TUNDRA: { id: 7, label: 'Tundra', cost: 2, def: 1.1, note: 'frozen ground: slow' }, SHALLOWS: { id: 8, label: 'Shallows', cost: 3, def: 0.8, note: 'a ford: slow and exposed (-20% defence)' },
};
for (const k in TERR) TERR[k].passable = TERR[k].cost < 50;
const mkU = (o, label, ind, man, mp, atk, def, range, infl, x) => Object.assign({ o, label, ind, man, mp, atk, def, range, infl, minr: 1, circ: mp >= 3, stat: false, role: '', desc: '' }, x || {});
// circ: units that move 3+ tiles reach a circle (radius = move points, diagonals cost 1.41), not a square. stat: cannot move and fire in the same turn.
const UT = {
  INF: mkU(0, 'Infantry', 8, 10, 2, 10, 12, 1, 1.0, { desc: 'Cheap and tough. Holds the line.' }),
  ARMOR: mkU(1, 'Armor', 18, 6, 4, 18, 9, 1, 1.1, { desc: 'Fast, hard-hitting, weak in defence.' }),
  ART: mkU(2, 'Artillery', 14, 6, 2, 15, 4, 3, 0.8, { stat: true, desc: 'Fires up to 3 tiles (a circle) but not after moving.' }),
  RECON: mkU(3, 'Recon', 6, 4, 5, 6, 6, 1, 0.7, { desc: 'Very fast and cheap. Grabs cities, flanks.' }),
  ENG: mkU(4, 'Engineer', 10, 5, 3, 5, 7, 1, 0.6, { role: 'eng', desc: 'Builds bunkers, hospitals, radar and cheap depots; repairs adjacent units for free; crosses swamp and shallows at no extra cost.' }),
  AA: mkU(5, 'Anti-Air', 12, 4, 3, 8, 6, 2, 0.7, { role: 'aa', desc: 'Halves airstrikes within 3 tiles and cuts paratroopers landing within 4.' }),
  ROCKET: mkU(6, 'Rocket Launcher', 22, 8, 2, 24, 3, 5, 0.9, { stat: true, minr: 2, splash: 0.4, reload: 2, desc: 'Range 5 (not adjacent), splash on tiles around the target. Needs a turn to reload after firing.' }),
  COMMANDO: mkU(7, 'Commando', 16, 6, 4, 13, 8, 1, 0.8, { role: 'cdo', sab: 3, desc: 'Captures structures without losing HP and can sabotage an adjacent enemy depot, bunker, hospital or radar (3-turn cooldown).' }),
  SIEGE: mkU(8, 'Siege Tank', 30, 10, 3, 28, 15, 1, 1.2, { breaker: true, desc: 'Heavy. Ignores most terrain and bunker cover on its target.' }),
};
UT.CONVOY = mkU(9, 'Convoy', 0, 0, 3, 0, 12, 1, 0.5, { role: 'conv', noAtk: true, desc: 'Carry the Convoy: an unarmed truck that must reach the flag.' });
const UTYPES = [UT.INF, UT.ARMOR, UT.ART, UT.RECON, UT.ENG, UT.AA, UT.ROCKET, UT.COMMANDO, UT.SIEGE];
const UT_ALL = UTYPES.concat([UT.CONVOY]);                         // UTYPES = what can be recruited; the convoy truck only exists in its game mode
const CONV_INC = [[1.6, 1.35, 1.35, 1.35], [0.8, 0.85, 0.9, 0.9]];      // Carry the Convoy: income multiplier of a bot by difficulty [bot carries the convoy, bot hunts it] (the mode favours the hunter, so the bots are handicapped to match)
const CONV_AIR = 0.4;                                              // airstrikes do 40% damage to the convoy truck
const BASIC = 4;                                                  // the first four are the original unit types
// cap = HP the capturing unit loses when it takes the structure, so even undefended ones are not free
const NT = {
  HQ: { label: 'Headquarters', ind: 5, man: 4, range: 22, infl: 1.6, cap: 0 }, CITY: { label: 'City', ind: 2, man: 3, range: 14, infl: 1.0, cap: 7 }, FACTORY: { label: 'Factory', ind: 5, man: 1, range: 0, infl: 0.8, cap: 8 }, DEPOT: { label: 'Depot', ind: 0, man: 0, range: 12, infl: 0.5, cap: 4 },
  FARM: { label: 'Farm', ind: 0, man: 3, range: 0, infl: 0.6, cap: 3, build: 14, max: 3, desc: '+3 manpower per turn while supplied.' }, MINE: { label: 'Mine', ind: 4, man: 0, range: 0, infl: 0.6, cap: 4, build: 22, max: 3, desc: '+4 industry per turn while supplied.' },
  BUNKER: { label: 'Bunker', ind: 0, man: 0, range: 0, infl: 0.6, cap: 5, build: 10, max: 4, def: 1.5, desc: 'A friendly unit standing on it gets x1.5 defence.' },
  HOSPITAL: { label: 'Field hospital', ind: 0, man: 0, range: 0, infl: 0.5, cap: 4, build: 16, max: 2, heal: 10, desc: 'Heals friendly units within 2 tiles by 10 HP at the start of your turn, free.' },
  RADAR: { label: 'Radar', ind: 0, man: 0, range: 0, infl: 0.5, cap: 4, build: 20, max: 2, desc: 'Airstrike and paratrooper cooldowns tick twice as fast; enemy airstrikes within 6 tiles do 35% less.' },
};
const BUILDABLE = ['DEPOT', 'BUNKER', 'HOSPITAL', 'RADAR', 'MINE', 'FARM'];
const WX = {
  CLEAR: { label: 'Clear', atk: 1, air: 1, pen: () => 0, fx: 'No effect on movement, attacks or air power.' },
  RAIN: { label: 'Rain', atk: 0.9, air: 0.5, pen: t => t === UT.ARMOR || t === UT.SIEGE ? 1 : 0, fx: 'Armor and siege tanks -1 move, attacks -10%, airstrikes -50%.' },
  SNOW: { label: 'Snow', atk: 0.85, air: 0.7, pen: () => 1, fx: 'Every unit -1 move, attacks -15%, airstrikes -30%.' },
};
// ---- pre-game buffs. Every buff pays for its strength somewhere else.
// atk/def: damage dealt / defence multipliers; inc/man: industry / manpower income multipliers; startInd/startMan: change to the opening stockpile;
// techStart / techCap: opening research levels and the maximum level; techCost: research price multiplier; fortCost / fortMax / entrMax: fortification price, highest city level, highest dig-in;
// mp: extra move for every unit (mpHeavy: extra for armor and siege tanks); supply: extra supply range; airCost / airCd / airDmg / paraRound / paraCost: air power; build: structure price multiplier.
// ---- world types. q = quantiles [water, mountain, hill, forest]; sh = share of coast water that turns into fords
const WORLDS = [
  { k: 'std', name: 'Standard', desc: 'A mix of plains, forest, hills and mountains, with a desert and a frozen region kept well apart.', q: [.07, .93, .78, .78], sh: .55 },
  { k: 'temp', name: 'Temperate', desc: 'Green and gentle: plains, forests and hills. No desert, no ice.', q: [.07, .93, .78, .74], sh: .55 },
  { k: 'desert', name: 'Desert', desc: 'Sand and dunes, rocky hills and a few oases. Little cover.', q: [.05, .95, .8, .9], sh: .5 },
  { k: 'arctic', name: 'Arctic', desc: 'Frozen tundra, pine forest and icy fords. Slow going everywhere.', q: [.08, .93, .8, .8], sh: .7 },
  { k: 'jungle', name: 'Jungle', desc: 'Dense forest and swamp. Cover everywhere, movement is slow.', q: [.05, .95, .85, .42], sh: .6 },
  { k: 'islands', name: 'Archipelago', desc: 'Islands joined by fords. A lot of water, short bridges.', q: [.38, .97, .85, .8], sh: .92 },
  { k: 'high', name: 'Highlands', desc: 'Hills and mountain passes. Strong defensive ground.', q: [.04, .84, .55, .85], sh: .5 },
];
const BUFFS = [
  { k: 'std', name: 'Standard', short: 'Balanced', pro: 'No bonuses', con: 'No drawbacks' },
  { k: 'aggr', name: 'Aggressive', short: 'Hits first', pro: '+15% attack; opens with Firepower 1 and may reach level 4', con: '-10% defence, Fortification capped at 2, -8% industry', atk: 1.15, def: 0.9, inc: 0.92, techStart: [1, 0, 0], techCap: [4, 2, 3] },
  { k: 'def', name: 'Defensive', short: 'Digs in', pro: '+15% defence; opens with Fortification 1 (max 4); cities may reach level 3 for 30% less; dig in up to 4', con: '-10% attack, Firepower capped at 2, armor and siege tanks -1 move', atk: 0.9, def: 1.15, techStart: [0, 1, 0], techCap: [2, 4, 3], fortCost: 0.7, fortMax: 3, entrMax: 4, mpHeavy: -1 },
  { k: 'ind', name: 'Industrial', short: 'Out-produces', pro: '+20% industry, +20 opening industry, research 30% cheaper', con: '-25% manpower income, -10 opening manpower', inc: 1.2, man: 0.75, startInd: 20, startMan: -10, techCost: 0.7 },
  { k: 'mob', name: 'Mobile', short: 'Fast and far-reaching', pro: '+1 move for every unit; opens with Logistics 1 (max 4, +3 supply range per level)', con: '-7% attack, -5% defence', mp: 1, atk: 0.93, def: 0.95, techStart: [0, 0, 1], techCap: [3, 3, 4] },
  { k: 'air', name: 'Airborne', short: 'Owns the sky', pro: 'Airstrikes +30% damage, 25% cheaper, 3-turn cooldown; paratroopers from round 3 and 25% cheaper', con: '-8% defence, -5% industry', airDmg: 1.3, airCost: 0.75, airCd: 3, paraRound: 3, paraCost: 0.75, def: 0.92, inc: 0.95 },
  { k: 'eng', name: 'Pioneer', short: 'Builds anywhere', pro: 'Structures 40% cheaper, +2 supply range, engineers repair +6 more HP', con: '-3% attack, -5% manpower', build: 0.6, supply: 2, repairPlus: 6, atk: 0.97, man: 0.95 },
];
const GAMEMODES = [
  { k: 'std', name: 'Standard', desc: 'The classic game: capture a headquarters or starve the enemy.' },
  { k: 'fog', name: 'Fog of War', desc: 'Mist hides the map. Your units see as far as they can move or shoot; structures see only a little. Enemy units and who owns a structure are unknown outside that, and you cannot airstrike what you cannot see.' },
  { k: 'convoy', name: 'Carry the Convoy', desc: 'One side drives an unarmed convoy truck from its base to the flag in front of the enemy base; the other side must destroy it, and cannot lose any other way. Choose your role. Two players only.' },
  { k: 'break', name: 'Breakthrough', desc: 'The attacker must hold 40% of the Line, a barbed-wire band in the defender\'s half, for two turns in a row (or take the enemy HQ). The defender wins by lasting until round 25. Two players only.' },
  { k: 'rapid', name: 'Rapid', desc: 'Real time, no rounds: industry and manpower flow in continuously, units march at their own speed and fire on their own when an enemy is in range. Against bots you can pause whenever you like; online, the speed is fixed and everyone must agree to pause.' },
];
const AUTO_EVERY = [12, 20, 30], AUTO_START = 4;
const RT_FIRE_PAUSE = 1.2;
const RAPID = 4, BEAT = 3, RT_ECO = 0.25, RT_INC = [0.75, 1, 1.15, 1.15], RT_MOVE = [0.75, 1, 1.15, 1.15];                                                          // Rapid: BEAT seconds are worth one round
// GAMEMODES: an objective (g.gm: 0 Standard, 2 Convoy, 3 Breakthrough) plus any mix of the add-ons Fog of War (g.fog) and Rapid (g.rt). Older saves and settings stored one mode number.
const RT_BT_ROUNDS = 40, RT_BT_NEED = 0.5, RT_BT_HOLD = 20, RT_BT_WAVES = [12, 24, 36];      // Breakthrough in Rapid: a 2-minute clock (in beats), seconds the Line must be held without a break, reinforcement beats
const RT_BREAK_DESC = 'The attacker must hold ' + 100 * RT_BT_NEED + '% of the Line, a barbed-wire band in the defender\'s half, for ' + RT_BT_HOLD + ' seconds without a break (or take the enemy HQ). The defender wins by lasting ' + RT_BT_ROUNDS * BEAT / 60 + ' minutes. Two players only.';
const modsOf = o => { const gm = o.gm | 0; return { gm: gm === 2 || gm === 3 ? gm : 0, fog: !!o.fog || gm === 1, rt: !!o.rt || gm === RAPID }; };
const modeName = o => { const m = modsOf(o); return [m.gm ? GAMEMODES[m.gm].name : '', m.fog ? GAMEMODES[1].name : '', m.rt ? GAMEMODES[RAPID].name : ''].filter(Boolean).join(' + ') || GAMEMODES[0].name; };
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
const hsh = (ix, iy, s) => { let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(s, 1274126177); h = Math.imul(h ^ (h >>> 13), 1103515245); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const vn = (x, y, s) => { const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy); return (hsh(ix, iy, s) * (1 - u) + hsh(ix + 1, iy, s) * u) * (1 - v) + (hsh(ix, iy + 1, s) * (1 - u) + hsh(ix + 1, iy + 1, s) * u) * v; };

class Unit {
  constructor(t, side, x, y) { this.act = this.train = this.settle = this.still = this.prog = this.wait = this.repath = this.gx = this.gy = 0; this.path = []; this.ord = this.hop = null;      // (the Rapid timers and orders)
    this.t = t; this.side = side; this.x = x; this.y = y; this.hp = 100; this.mp = 0; this.entr = 0; this.cd = 0; this.hold = 0; this.hpHold = 0; this.rx = x + .5; this.ry = y + .5; this.vhp = 100; this.vis = 0; this.moved = this.attacked = this.fresh = this.dead = false; }
}
class Node { constructor(t, x, y, owner) { this.t = t; this.x = x; this.y = y; this.owner = owner; this.v = [0, 0, 0]; if (owner >= 0) this.v[owner] = 1; this.fort = 0; this.contest = 0; this.cBy = -1; this.built = false; } }

// ------------------------------------------------------------------ game model
class Game {
  constructor(seed, diff, duo, sv, opt) {
    opt = opt || {};
    const ns = sv ? (sv.ns || 2) : (opt.ns || 2); setDims(ns); this.ns = ns;
    this.rng = { s: seed >>> 0 };                                                   // mulberry32; its state is saved so a restored game plays out identically
    this.rnd = () => { let t = (this.rng.s = (this.rng.s + 0x6D2B79F5) | 0); t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const md = modsOf(sv || opt); this.gm = ns === 2 ? md.gm : 0; this.fog = md.fog; this.rt = md.rt; this.beat = this.rt ? BEAT : 1; this.time = 0; this.beatAcc = 0; this.conv = null; this.bt = null; this.btT = null; this.convSide = opt.convSide | 0;
    this.worldI = sv ? (sv.world | 0) : (opt.world | 0); this.world = WORLDS[this.worldI] || WORLDS[0];
    this.diff = diff; this.duo = !!duo; this.bd = (opt.bd || []).slice(); while (this.bd.length < ns) this.bd.push(diff);      // difficulty of the bot on each side (side 0 is the human)
    this.buff = (opt.buff || []).slice(0, ns); while (this.buff.length < ns) this.buff.push(0);
    const arr = v => new Array(ns).fill(v);
    this.ter = grid2(TERR.PLAIN); this.grid = grid2(null);
    this.units = []; this.ghosts = []; this.nodes = [];
    this.ind = arr(0); this.man = arr(0); this.airCd = arr(0); this.paraCd = arr(0); this.exch = arr(0); this.incMul = arr(1); this.alive = arr(true); this.airUsed = arr(0); this.paraUsed = arr(0);
    this.tech = Array.from({ length: ns }, () => [0, 0, 0]);
    this.inf = Array.from({ length: ns }, () => new Float64Array(W * H)); this.dom = Array.from({ length: ns }, () => new Float64Array(W * H));
    this.sup = Array.from({ length: ns }, () => Array.from({ length: W }, () => new Uint8Array(H)));
    this.wx = WX.CLEAR; this.round = 1; this.turn = P; this.winner = -1; this.endReason = '';
    this.logs = []; this.fx = []; this.fxOn = true; this.sfx = null;
    if (sv) { this.load(sv); return; }
    if (ns === 3) { this.genMap3(); this.setup3(); } else { this.genMap(); this.setup(); }
    for (let s = 0; s < ns; s++) if (this.buff[s] < 0) this.buff[s] = s === 0 || this.duo ? this.ri(BUFFS.length) : Bot.pickBuff(this, s, this.bd[s]);
    this.applyBuffs(); this.recompute();
    if (this.rt) { this.rtInit(); this.say('Rapid: there are no rounds. Give your orders, then press Resume. Capture a headquarters, or cut supply.'); return; }
    this.say(this.duo ? 'Round 1 begins. ' + SIDE_NAME.slice(0, ns).join(', ') + ' take turns. Capture a headquarters, or cut supply.' : ns === 3 ? 'Round 1 begins. Three armies, three headquarters: capture one to knock its owner out, and be the last one standing.' : 'Round 1 begins. Capture the enemy HQ - or cut their supply and starve them out.');
    this.startTurn(P);
  }
  // ---- naming
  sn(s) { return this.duo || this.ns === 3 && s > 0 ? SIDE_NAME[s] : (s === P ? 'You' : 'Enemy'); }                 // "You" / "Enemy"  or  "Blue" / "Red" / "Gold"
  pn(s) { return this.duo ? SIDE_NAME[s] : this.ns === 3 && s > 0 ? SIDE_NAME[s] : (s === P ? 'Your' : 'Enemy'); }   // possessive form: "Your" / "Enemy"
  say(s) { this.logs.push(s); }
  hush(side, x, y) { const v = this.view !== undefined ? this.view : this.duo ? -1 : P; return this.fog && v >= 0 && side !== v && !this.visible(v)[x][y]; }       // Fog of War: what the enemy does to a structure outside your sight is not announced (no text, no log line; the UI mutes the sound)
  fire(name, a, b, c, d) { if (this.sfx) this.sfx(name, a, b, c, d); }                         // sound-effect hook (set by the UI)
  isBot(s) { return !this.duo && s !== P; }
  // ---- buffs: every number that a buff changes goes through one of these, so the models (and the bots) read the same values the rules use
  bf(s) { return BUFFS[this.buff[s]] || BUFFS[0]; }
  atkMul(s) { return this.bf(s).atk || 1; }
  defMul(s) { return this.bf(s).def || 1; }
  techCap(s, k) { const b = this.bf(s); return b.techCap ? b.techCap[k] : 3; }
  techCost(s, k) { return Math.round((25 + 20 * this.tech[s][k]) * (this.bf(s).techCost || 1)); }
  fortMax(s) { return this.bf(s).fortMax || 2; }
  fortCost(s, lvl) { return Math.round(FORT_COST[lvl] * (this.bf(s).fortCost || 1)); }
  entrMax(s) { return this.bf(s).entrMax || 3; }
  airCost(s) { return Math.round(AIR_COST * (this.bf(s).airCost || 1)); }
  airBaseCd(s) { return this.bf(s).airCd || (this.bt && this.bt.att === s ? 3 : 4); }
  airDmg(s) { return AIR_DMG * (this.bf(s).airDmg || 1); }
  paraBaseCd(s) { return this.bf(s).paraCost ? PARA_CD - 1 : PARA_CD; }
  paraRound(s) { return this.bf(s).paraRound || PARA_ROUND; }
  paraCost(s) { const m = this.bf(s).paraCost || 1; return [Math.round(PARA_COST[0] * m), Math.round(PARA_COST[1] * m)]; }
  buildCost(s, key) { return Math.round((key === 'DEPOT' ? DEPOT_COST : NT[key].build) * (this.bf(s).build || 1)); }
  unitMp(u) { const b = this.bf(u.side); return Math.max(1, u.t.mp + (b.mp || 0) + ((u.t === UT.ARMOR || u.t === UT.SIEGE) ? (b.mpHeavy || 0) : 0) + (u.t === UT.ENG && b.build ? 1 : 0)); }
  supplyBonus(s) { return 3 * this.tech[s][2] + (this.bf(s).supply || 0); }
  applyBuffs() {
    for (let s = 0; s < this.ns; s++) {
      const b = this.bf(s); if (b.techStart) for (let k = 0; k < 3; k++) this.tech[s][k] = b.techStart[k];
      this.ind[s] += b.startInd || 0; this.man[s] += b.startMan || 0;
    }
  }
  setBuffs(list) { for (let s = 0; s < this.ns; s++) this.buff[s] = list[s] | 0; }
  serialize() {
    return {
      v: 2, gm: this.gm, fog: this.fog, rt: this.rt, conv: this.conv, bt: this.bt, world: this.worldI, ns: this.ns, diff: this.diff, bd: this.bd.slice(), buff: this.buff.slice(), alive: this.alive.slice(), duo: this.duo, rng: this.rng.s, round: this.round, turn: this.turn, winner: this.winner, endReason: this.endReason, wx: WX_KEYS.find(k => WX[k] === this.wx),
      ter: this.ter.map(col => col.map(t => t.id)), ind: this.ind.slice(), man: this.man.slice(), airCd: this.airCd.slice(), paraCd: this.paraCd.slice(), exch: this.exch.slice(), tech: this.tech.map(a => a.slice()), incMul: this.incMul.slice(), airUsed: this.airUsed.slice(), paraUsed: this.paraUsed.slice(),
      time: this.time, beatAcc: this.beatAcc, units: this.units.map(u => Object.assign({ uid: u.uid, t: u.t.o, side: u.side, x: u.x, y: u.y, hp: u.hp, mp: u.mp, entr: u.entr, cd: u.cd, moved: u.moved, attacked: u.attacked, fresh: u.fresh }, this.rt ? { rt: [u.act, u.train], go: u.ord && u.ord.tgt ? [u.ord.tgt.x, u.ord.tgt.y, 1] : u.ord ? [u.ord.x, u.ord.y, 0] : null } : null)),
      nodes: this.nodes.map(n => ({ t: NT_KEYS.find(k => NT[k] === n.t), x: n.x, y: n.y, owner: n.owner, fort: n.fort, contest: n.contest, cBy: n.cBy, b: n.built ? 1 : 0, auto: n.auto || undefined, aw: n.aw || undefined })), logs: this.logs.slice(-40),
    };
  }
  load(sv) {
    const ns = this.ns, fill = (a, d) => { const r = (a || []).slice(0, ns); while (r.length < ns) r.push(d); return r; };
    this.round = sv.round; this.turn = sv.turn; this.winner = sv.winner; this.endReason = sv.endReason || ''; this.wx = WX[sv.wx] || WX.CLEAR;
    this.buff = fill(sv.buff, 0); this.bd = fill(sv.bd, sv.diff); this.alive = fill(sv.alive, true); this.airUsed = fill(sv.airUsed, 0); this.paraUsed = fill(sv.paraUsed, 0);
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) this.ter[x][y] = TERR_BY_ID[sv.ter[x][y]] || TERR.PLAIN;
    this.ind = fill(sv.ind, 0); this.man = fill(sv.man, 0); this.airCd = fill(sv.airCd, 0); this.paraCd = fill(sv.paraCd, 0); this.exch = fill(sv.exch, 0); this.incMul = fill(sv.incMul, 1);
    this.tech = Array.from({ length: ns }, (_, s) => (sv.tech[s] || [0, 0, 0]).slice());
    for (const o of sv.units) { const u = new Unit(UT_ALL[o.t], o.side, o.x, o.y); if (o.uid) { u.uid = o.uid; this.nextUid = Math.max(this.nextUid || 0, o.uid); } u.hp = u.vhp = o.hp; u.mp = o.mp; u.entr = o.entr; u.cd = +o.cd || 0; u.moved = o.moved; u.attacked = o.attacked; u.fresh = o.fresh; if (o.rt) { u.act = +o.rt[0] || 0; u.train = +o.rt[1] || 0; } this.addUnit(u, 1); }
    for (const o of sv.nodes) { const nd = new Node(NT[o.t], o.x, o.y, o.owner); nd.fort = o.fort | 0; nd.contest = o.contest | 0; nd.cBy = o.cBy === undefined ? -1 : o.cBy; nd.built = !!o.b; if (o.auto) nd.auto = { t: o.auto.t | 0, left: o.auto.left | 0, every: +o.auto.every || AUTO_EVERY[1] }; nd.aw = +o.aw || 0; this.nodes.push(nd); }
    this.conv = sv.conv || null; this.bt = sv.bt || null; this.logs = (sv.logs || []).slice(); this.say('--- Game restored ---');
    this.recompute();
    if (this.rt) {
      this.time = +sv.time || 0; this.beatAcc = +sv.beatAcc || 0; this.sync();
      for (const o of sv.units) if (o.go) { const u = this.grid[o.x][o.y], t = this.grid[o.go[0]][o.go[1]]; if (!u) continue; if (o.go[2]) { if (t && t.side !== u.side) this.orderAttack(u, t); } else this.orderMove(u, o.go[0], o.go[1]); }
    }
  }
  ri(n) { return Math.floor(this.rnd() * n); }

  // ---- map generation: 2 players = point-symmetric, 3 players = three-fold rotational symmetry, so every side gets the same ground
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
  canon(x, y) { return x * H + y < (W - 1 - x) * H + (H - 1 - y) ? [x, y] : [W - 1 - x, H - 1 - y]; }
  biomes(el, mo, te, cells, wT, hT) {                                               // desert / tundra / swamp / shallows on top of the base terrain. cells = list of [x,y] to assign (the rest is mirrored or rotated by the caller)
    const tv = cells.map(c => te[c[0]][c[1]]).sort((a, b) => a - b), mv = cells.map(c => mo[c[0]][c[1]]).sort((a, b) => a - b);
    const hot = tv[Math.floor(tv.length * 0.88)], cold = tv[Math.floor(tv.length * 0.12)], wet = mv[Math.floor(mv.length * 0.62)];
    const k = this.world.k, swamp = (x, y, t) => t === TERR.PLAIN && el[x][y] < wT + (hT - wT) * 0.7 && mo[x][y] >= wet ? TERR.SWAMP : t;
    return (x, y, t) => {
      if (k === 'desert') return t === TERR.PLAIN || t === TERR.FOREST ? (mo[x][y] >= wet ? t : TERR.DESERT) : t;       // wet spots stay green: oases
      if (k === 'arctic') return t === TERR.PLAIN ? TERR.TUNDRA : t;
      if (k === 'jungle') return t === TERR.PLAIN && el[x][y] < wT + (hT - wT) * 0.5 ? TERR.SWAMP : t;
      if (k !== 'std') return swamp(x, y, t);
      if (t === TERR.PLAIN && te[x][y] >= hot) return TERR.DESERT;
      if ((t === TERR.PLAIN || t === TERR.FOREST) && te[x][y] <= cold) return TERR.TUNDRA;
      return swamp(x, y, t);
    };
  }
  climateFix() {                                                                     // never let ice touch sand: a two-tile belt of plains separates a tundra from a desert
    const snap = this.ter.map(c => c.slice());
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
      const t = snap[x][y]; if (t !== TERR.TUNDRA && t !== TERR.DESERT) continue; const o = t === TERR.TUNDRA ? TERR.DESERT : TERR.TUNDRA;
      for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) { const nx = x + dx, ny = y + dy; if (inb(nx, ny) && snap[nx][ny] === o) { this.ter[x][y] = TERR.PLAIN; dx = 3; break; } }
    }
  }
  genMap() {
    const el = this.noise(), mo = this.noise(), te = this.noise(), ev = [], mv = [], cells = [];
    for (let x = 0; x < W / 2; x++) for (let y = 0; y < H; y++) { ev.push(el[x][y]); mv.push(mo[x][y]); cells.push([x, y]); }
    ev.sort((a, b) => a - b); mv.sort((a, b) => a - b);
    const Q = this.world.q, wT = ev[Math.floor(ev.length * Q[0])], mT = ev[Math.floor(ev.length * Q[1])], hT = ev[Math.floor(ev.length * Q[2])], fT = mv[Math.floor(mv.length * Q[3])];
    const bio = this.biomes(el, mo, te, cells, wT, hT);
    for (let x = 0; x < W / 2; x++) for (let y = 0; y < H; y++) {
      let t = el[x][y] <= wT ? TERR.WATER : el[x][y] >= mT ? TERR.MOUNTAIN : el[x][y] >= hT ? TERR.HILL : mo[x][y] >= fT ? TERR.FOREST : TERR.PLAIN;
      t = bio(x, y, t); this.ter[x][y] = t; this.ter[W - 1 - x][H - 1 - y] = t;
    }
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (this.ter[x][y] === TERR.WATER) {                  // fords: coast water next to land becomes shallow in places (same pick on both mirrored halves)
      let land = 0; for (let k = 0; k < 4; k++) { const nx = x + DX4[k], ny = y + DY4[k]; if (inb(nx, ny) && this.ter[nx][ny].passable && this.ter[nx][ny] !== TERR.SHALLOWS) land++; }
      const c = this.canon(x, y); if (land > 0 && hsh(c[0], c[1], 91) < this.world.sh) this.ter[x][y] = TERR.SHALLOWS;
    }
    for (const r of [3, 9, H / 2 - 1, H - 10, H - 4]) for (let x = W / 2 - 3; x < W / 2 + 3; x++) { this.ter[x][r] = TERR.PLAIN; this.ter[x][H - 1 - r] = TERR.PLAIN; }
    this.climateFix();
  }
  // three-fold rotation about the map centre (cells are rounded, so a copy may land half a tile off: close enough for fairness)
  cen() { return [(W - 1) / 2, (H - 1) / 2]; }
  rot(x, y, k) { const [cx, cy] = this.cen(), a = k * 2 * Math.PI / 3, c = Math.cos(a), s = Math.sin(a), dx = x - cx, dy = y - cy; return [Math.round(cx + dx * c - dy * s), Math.round(cy + dx * s + dy * c)]; }
  rotF(x, y, k) { const [cx, cy] = this.cen(), a = k * 2 * Math.PI / 3, c = Math.cos(a), s = Math.sin(a), dx = x - cx, dy = y - cy; return [cx + dx * c - dy * s, cy + dx * s + dy * c]; }
  genMap3() {
    const sd = this.ri(1e6), R = Math.min(W, H) / 2 + 0.5, [cx, cy] = this.cen();
    const f = (x, y, s) => vn(x / 6, y / 6, s) + 0.5 * vn(x / 3, y / 3, s + 7);
    const sym = (x, y, s) => { let v = 0; for (let k = 0; k < 3; k++) { const p = this.rotF(x, y, k); v += f(p[0], p[1], s); } return v / 3; };
    const el = grid2(0), mo = grid2(0), te = grid2(0), cells = [];
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) { el[x][y] = sym(x, y, sd); mo[x][y] = sym(x, y, sd + 31); te[x][y] = sym(x, y, sd + 67); if (Math.hypot(x - cx, y - cy) <= R - 1) cells.push([x, y]); }
    const ev = cells.map(c => el[c[0]][c[1]]).sort((a, b) => a - b), mv = cells.map(c => mo[c[0]][c[1]]).sort((a, b) => a - b);
    const Q = this.world.q, wT = ev[Math.floor(ev.length * Q[0])], mT = ev[Math.floor(ev.length * Q[1])], hT = ev[Math.floor(ev.length * Q[2])], fT = mv[Math.floor(mv.length * Q[3])];
    const bio = this.biomes(el, mo, te, cells, wT, hT);
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
      if (Math.hypot(x - cx, y - cy) > R - 1) { this.ter[x][y] = hsh(x, y, 5) < 0.12 ? TERR.MOUNTAIN : TERR.WATER; continue; }       // beyond the island: open sea with a few rocks
      const t = el[x][y] <= wT ? TERR.WATER : el[x][y] >= mT ? TERR.MOUNTAIN : el[x][y] >= hT ? TERR.HILL : mo[x][y] >= fT ? TERR.FOREST : TERR.PLAIN;
      this.ter[x][y] = bio(x, y, t);
    }
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (this.ter[x][y] === TERR.WATER && Math.hypot(x - cx, y - cy) <= R - 1) {
      let land = 0; for (let k = 0; k < 4; k++) { const nx = x + DX4[k], ny = y + DY4[k]; if (inb(nx, ny) && this.ter[nx][ny].passable && this.ter[nx][ny] !== TERR.SHALLOWS) land++; }
      if (land > 0 && hsh(x, y, 91) < this.world.sh) this.ter[x][y] = TERR.SHALLOWS;
    }
    this.climateFix();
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
  triple(t, rmin, rmax, owner) {                                                    // one structure and its two rotated copies. owner >= 0: near HQ 0 (the copies belong to the other two sides); -1: anywhere, neutral
    const [cx, cy] = this.cen();
    for (let tries = 0; tries < 1200; tries++) {
      const r = rmin + this.rnd() * (rmax - rmin), a = owner >= 0 ? Math.PI + (this.rnd() - .5) * 1.1 : this.rnd() * 6.283, x = Math.round(cx + Math.cos(a) * r), y = Math.round(cy + Math.sin(a) * r);
      const pts = [[x, y], this.rot(x, y, 1), this.rot(x, y, 2)]; let ok = true;
      for (const p of pts) { if (p[0] < 2 || p[1] < 2 || p[0] >= W - 2 || p[1] >= H - 2) ok = false; else for (const n of this.nodes) if (cheb(n.x, n.y, p[0], p[1]) < 5) ok = false; }
      if (!ok || cheb(pts[0][0], pts[0][1], pts[1][0], pts[1][1]) < 5 || cheb(pts[0][0], pts[0][1], pts[2][0], pts[2][1]) < 5) continue;
      pts.forEach((p, k) => { this.plain(p[0], p[1], 1); this.nodes.push(new Node(t, p[0], p[1], owner < 0 ? -1 : (owner + k) % 3)); });
      return true;
    }
    return false;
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
    this.pair(NT.CITY, 7, 12, P); this.pair(NT.CITY, 8, 14, P); this.pair(NT.FACTORY, 6, 13, P); this.pair(NT.FARM, 5, 12, P);
    this.pair(NT.CITY, 16, 20, -1); this.pair(NT.FACTORY, 16, 21, -1); this.pair(NT.CITY, 14, 21, -1); this.pair(NT.CITY, 10, 17, -1); this.pair(NT.FACTORY, 11, 19, -1); this.pair(NT.MINE, 12, 21, -1); this.pair(NT.FARM, 13, 21, -1);
    if (!this.connected(3, hy, W - 4, H - 1 - hy)) for (let x = 3; x < W - 3; x++) this.ter[x][hy] = TERR.PLAIN;
    const order = [UT.INF, UT.INF, UT.ARMOR, UT.INF, UT.INF, UT.ART, UT.INF, UT.ARMOR, UT.INF, UT.ART, UT.RECON], cand = [];
    for (let x = 0; x < W / 2; x++) for (let y = 0; y < H; y++) if (this.ter[x][y].passable && !this.nodeAt(x, y)) cand.push([x, y]);
    cand.sort((a, b) => Math.hypot(a[0] - 7, a[1] - hy) - Math.hypot(b[0] - 7, b[1] - hy));
    for (let i = 0; i < order.length; i++) { const c = cand[i]; this.addUnit(new Unit(order[i], P, c[0], c[1]), 1); this.addUnit(new Unit(order[i], B, W - 1 - c[0], H - 1 - c[1]), 1); }
    this.ind[P] = this.ind[B] = 45; this.man[P] = this.man[B] = 35;
    if (this.gm === 2) this.setupConvoy(this.convSide);
    if (this.gm === 3) this.setupBreak(this.convSide);
  }
  setupConvoy(cs) {                                                                  // Carry the Convoy: the truck starts beside its HQ, the flag stands in front of the ambushers' base
    const hq = this.hqOf(cs), eh = this.hqOf(1 - cs), dir = Math.sign((W - 1) / 2 - hq.x) || 1; let best = null, bd = 1e9;
    for (let x = hq.x - 3; x <= hq.x + 3; x++) for (let y = hq.y - 3; y <= hq.y + 3; y++) if (inb(x, y) && this.ter[x][y].passable && !this.grid[x][y] && !this.nodeAt(x, y)) { const d = Math.abs(x - (hq.x + dir * 2)) + Math.abs(y - hq.y); if (d < bd) { bd = d; best = [x, y]; } }
    const u = new Unit(UT.CONVOY, cs, best[0], best[1]); this.addUnit(u, 1); this.ind[cs] += 30; this.man[cs] += 20;        // the convoy side gets a bigger opening stockpile for escorts
    let dest = null; bd = 1e9; const tx = eh.x - dir * 6;                          // the flag stands 6 tiles in front of the ambushers' base
    for (let x = tx - 3; x <= tx + 3; x++) for (let y = eh.y - 4; y <= eh.y + 4; y++) if (inb(x, y) && this.ter[x][y].passable && !this.grid[x][y] && !this.nodeAt(x, y)) { const d = Math.abs(x - tx) + Math.abs(y - eh.y); if (d < bd) { bd = d; dest = [x, y]; } }
    this.conv = { side: cs, dest, d0: Math.max(1, cheb(best[0], best[1], dest[0], dest[1])), home: [eh.x, eh.y] };
    eh.t = NT.CITY;                                                                  // the ambushers have no headquarters: it is an ordinary city, and only the convoy reaching the flag can beat them
  }
  // ---- Breakthrough. The attacker (side `att`) must take ground on the Line: a band 3 tiles wide across the whole map, 62-70% of the way from its HQ to the defender's.
  setupBreak(att, custom) {                                                          // custom: a hand-built start keeps the armies and stockpiles exactly where they were put
    const df = 1 - att, ha = this.hqOf(att), hd = this.hqOf(df), dir = Math.sign(hd.x - ha.x) || 1, f = Math.round(ha.x + dir * Math.abs(hd.x - ha.x) * 0.64), cols = [f, f + dir, f + 2 * dir];
    this.bt = { att, x0: Math.min.apply(null, cols), x1: Math.max.apply(null, cols), streak: 0 }; this.btT = null;
    for (const n of this.nodes) if (n.owner === df && n.t === NT.CITY) n.fort = 1;                    // the defender's starting cities are fortified to level 1
    const tl = this.lineTiles(), cx = (this.bt.x0 + this.bt.x1) / 2, used = [];
    for (const ty of [0.1, 0.3, 0.5, 0.7, 0.9].map(f => Math.round((H - 1) * f))) {                  // five free bunkers stand on the Line
      let best = null, bd = 1e9;
      for (const p of tl) { if (this.nodeAt(p[0], p[1]) || this.grid[p[0]][p[1]] || used.some(q => cheb(q[0], q[1], p[0], p[1]) < 5)) continue; const d = Math.abs(p[1] - ty) * 2 + Math.abs(p[0] - cx) + (this.ter[p[0]][p[1]] === TERR.PLAIN ? 0 : 1.5); if (d < bd) { bd = d; best = p; } }
      if (best) { used.push(best); this.nodes.push(new Node(NT.BUNKER, best[0], best[1], df)); }
    }
    const dirA = Math.sign(hd.x - ha.x) || 1;                                                          // the armies start closer to each other: the attacker's moves up 8 tiles, the defender's 4
    for (const u of custom ? [] : this.units.slice()) {
      if (u.side === 2) continue; const sh = (u.side === att ? 8 : 4) * (u.side === att ? dirA : -dirA); let best = null, bd = 1e9;
      for (let x = u.x + sh - 3; x <= u.x + sh + 3; x++) for (let y = u.y - 3; y <= u.y + 3; y++) if (inb(x, y) && this.ter[x][y].passable && !this.grid[x][y] && !this.nodeAt(x, y) && !this.onLine(x, y)) { const d = Math.hypot(x - u.x - sh, y - u.y); if (d < bd) { bd = d; best = [x, y]; } }
      if (best) { this.grid[u.x][u.y] = null; u.x = best[0]; u.y = best[1]; u.rx = u.x + .5; u.ry = u.y + .5; this.grid[u.x][u.y] = u; }
    }
    for (const u of this.units) if (u.side === df) u.entr = df === P && !this.rt ? 1 : 2;                         // the defender's army starts dug in at level 2 (a Blue defender gets its first dig-in step as the game opens)
    if (!custom && !this.rt) { this.ind[att] += 20; this.man[att] += 10; }                                       // the attacker's opening stockpile
  }
  lineTiles() {                                                                      // the walkable tiles of the Line
    if (!this.bt) return []; if (this.btT && this.btT.x0 === this.bt.x0) return this.btT.t;
    const t = []; for (let x = this.bt.x0; x <= this.bt.x1; x++) for (let y = 0; y < H; y++) if (this.ter[x][y].passable) t.push([x, y]);
    this.btT = { x0: this.bt.x0, t }; return t;
  }
  onLine(x, y) { return !!this.bt && x >= this.bt.x0 && x <= this.bt.x1; }
  lineHold() {                                                                       // how much of the Line the attacker holds (dom > NEUT: neutral ground counts for nobody)
    const t = this.lineTiles(), a = this.bt.att; let h = 0, e = 0;
    for (const p of t) { const d = this.dom[a][p[0] * H + p[1]]; if (d > NEUT) h++; else if (d < -NEUT) e++; }
    return { h, n: t.length, f: t.length ? h / t.length : 0, def: e };
  }
  btRounds() { return this.rt ? RT_BT_ROUNDS : BT_ROUNDS; }
  btNeed() { return this.rt ? RT_BT_NEED : BT_NEED; }
  btHolds(L) { return L.n > 0 && L.h >= L.n * this.btNeed() - 1e-9; }
  btCheck(s) {                                                                       // at the start of every attacker turn: does it hold 40% of the Line?
    if (!this.bt || s !== this.bt.att || this.winner >= 0) return;
    const L = this.lineHold(), who = this.duo ? SIDE_NAME[s] : s === P ? 'You' : 'The enemy', pc = Math.round(100 * L.f);
    if (this.btHolds(L)) {
      this.bt.streak++;
      if (this.bt.streak >= BT_TURNS) { this.winner = s; this.endReason = this.duo ? SIDE_NAME[s] + ' held the Line for two turns.' : s === P ? 'You held the Line for two turns.' : 'The enemy held the Line for two turns.'; this.say(this.endReason); }
      else { this.say(who + (s === P && !this.duo ? ' hold ' : ' holds ') + pc + '% of the Line. Holding it for one more turn wins.'); this.addFx(0, (this.bt.x0 + this.bt.x1) / 2 + .5, 1.5, 0, 0, 'LINE HELD ' + pc + '% - 1 more turn', SIDE_COL[s], 90); }
    } else if (this.bt.streak > 0) { this.bt.streak = 0; this.say(who + ' lost the grip on the Line (' + pc + '%).'); }
  }
  btReinforce(s) {                                                                   // free infantry appear next to the attacker's HQ
    if (!this.bt || s !== this.bt.att || (this.rt ? RT_BT_WAVES : BT_WAVES).indexOf(this.round) < 0 || !this.alive[s]) return;
    const hq = this.hqOf(s); if (!hq) return; const c = [];
    for (let x = hq.x - 4; x <= hq.x + 4; x++) for (let y = hq.y - 4; y <= hq.y + 4; y++) if (inb(x, y) && this.ter[x][y].passable && !this.grid[x][y] && !this.nodeAt(x, y) && !this.zoc(x, y, s)) c.push([x, y, Math.hypot(x - hq.x, y - hq.y)]);
    c.sort((a, b) => a[2] - b[2]); let n = 0;
    for (let i = 0; i < c.length && n < (this.rt ? 1 : 2); i++) { const u = new Unit(UT.INF, s, c[i][0], c[i][1]); u.mp = Math.max(1, this.unitMp(u) - this.wx.pen(u.t)); if (this.rt) u.train = BEAT * 0.5; this.addUnit(u, 0); n++; this.addFx(0, u.x + .5, u.y + .1, 0, 0, '+Infantry', '#7dff9a', 60); }
    if (n) { this.say((this.duo ? SIDE_NAME[s] : s === P ? 'Your' : 'Enemy') + ' reinforcements: ' + n + ' infantry arrive at the HQ.'); this.fire('recruit', s); }
  }
  convoyUnit() { for (const u of this.units) if (u.t === UT.CONVOY) return u; return null; }
  checkConvoy() {
    if (!this.conv || this.winner >= 0) return; const cs = this.conv.side, u = this.convoyUnit();
    if (!u) { this.winner = 1 - cs; this.endReason = this.duo || this.ns > 2 ? SIDE_NAME[cs] + "'s convoy was destroyed." : cs === P ? 'Your convoy was destroyed.' : 'The enemy convoy was destroyed.'; }
    else if (u.x === this.conv.dest[0] && u.y === this.conv.dest[1]) { this.winner = cs; this.endReason = this.duo ? SIDE_NAME[cs] + "'s convoy reached the flag." : cs === P ? 'Your convoy reached the flag.' : 'The enemy convoy reached the flag.'; }
  }
  convProgress() { const u = this.convoyUnit(); if (!u || !this.conv) return 0; return clamp(1 - cheb(u.x, u.y, this.conv.dest[0], this.conv.dest[1]) / this.conv.d0, 0, 1); }
  // ---- fog of war: tiles the given side can see (sight radius around its units and structures)
  // a unit sees exactly as far as it could move or shoot; a structure sees much less
  sightR(u) { const t = u.t; return t.stat ? t.range : Math.max(this.unitMp(u), t.range); }
  nodeSight(n) { return n.t === NT.HQ ? 3.5 : n.t === NT.CITY ? 2.2 : n.t === NT.FACTORY ? 1.6 : 1; }
  visible(s) {
    const v = grid2(false), mark = (cx, cy, r) => { for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(W - 1, Math.ceil(cx + r)); x++) for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(H - 1, Math.ceil(cy + r)); y++) if (Math.hypot(x - cx, y - cy) <= r + 0.4) v[x][y] = true; };
    for (const u of this.units) if (u.side === s) mark(u.x, u.y, this.sightR(u));
    for (const n of this.nodes) if (n.owner === s) mark(n.x, n.y, this.nodeSight(n));
    return v;
  }
  setup3() {
    const [cx, cy] = this.cen(), hr = Math.min(W, H) / 2 - 4, h0 = [Math.round(cx - hr), Math.round(cy)];
    const hqs = [h0, this.rot(h0[0], h0[1], 1), this.rot(h0[0], h0[1], 2)];
    hqs.forEach((h, s) => { this.plain(h[0], h[1], 2); this.nodes.push(new Node(NT.HQ, h[0], h[1], s)); });
    this.triple(NT.CITY, 8, 14, 0); this.triple(NT.CITY, 11, 16, 0); this.triple(NT.FACTORY, 7, 13, 0); this.triple(NT.FARM, 6, 12, 0);
    this.triple(NT.CITY, 0, 5, -1); this.triple(NT.FACTORY, 7, 15, -1); this.triple(NT.CITY, 6, 14, -1); this.triple(NT.MINE, 5, 15, -1); this.triple(NT.FARM, 6, 16, -1); this.triple(NT.CITY, 8, 16, -1); this.triple(NT.FACTORY, 4, 12, -1);
    for (let k = 0; k < 3; k++) {                                                    // guarantee a walkable spoke from every HQ to the centre: connected for everyone
      const h = hqs[k], n = Math.max(Math.abs(h[0] - cx), Math.abs(h[1] - cy)) | 0;
      if (!this.connected(h[0], h[1], Math.round(cx), Math.round(cy))) for (let i = 0; i <= n; i++) { const x = Math.round(h[0] + (cx - h[0]) * i / n), y = Math.round(h[1] + (cy - h[1]) * i / n); this.ter[x][y] = TERR.PLAIN; }
    }
    for (let k = 1; k < 3; k++) if (!this.connected(hqs[0][0], hqs[0][1], hqs[k][0], hqs[k][1])) { const h = hqs[k], n = Math.max(Math.abs(h[0] - cx), Math.abs(h[1] - cy)) | 0; for (let i = 0; i <= n; i++) this.ter[Math.round(h[0] + (cx - h[0]) * i / n)][Math.round(h[1] + (cy - h[1]) * i / n)] = TERR.PLAIN; }
    const order = [UT.INF, UT.INF, UT.ARMOR, UT.INF, UT.INF, UT.ART, UT.INF, UT.ARMOR, UT.INF, UT.ART, UT.RECON], cand = [], anchor = [h0[0] + 5, h0[1]];
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (this.ter[x][y].passable && !this.nodeAt(x, y) && Math.hypot(x - h0[0], y - h0[1]) < 12) cand.push([x, y]);
    cand.sort((a, b) => Math.hypot(a[0] - anchor[0], a[1] - anchor[1]) - Math.hypot(b[0] - anchor[0], b[1] - anchor[1]));
    for (let i = 0; i < order.length; i++) {
      const c = cand[i];
      for (let s = 0; s < 3; s++) {
        let p = s ? this.rot(c[0], c[1], s) : c;
        if (!inb(p[0], p[1]) || !this.ter[p[0]][p[1]].passable || this.grid[p[0]][p[1]] || this.nodeAt(p[0], p[1])) {      // rounding collided: take the nearest free walkable tile
          let best = null, bd = 1e9; for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) { const nx = p[0] + dx, ny = p[1] + dy; if (inb(nx, ny) && this.ter[nx][ny].passable && !this.grid[nx][ny] && !this.nodeAt(nx, ny) && Math.hypot(dx, dy) < bd) { bd = Math.hypot(dx, dy); best = [nx, ny]; } }
          if (best) p = best;
        }
        this.addUnit(new Unit(order[i], s, p[0], p[1]), 1);
      }
    }
    for (let s = 0; s < 3; s++) { this.ind[s] = 45; this.man[s] = 35; }
  }
  clearOrd(u) { u.ord = null; }
  stopAuto(n) { n.auto = null; }
  addUnit(u, vis) { if (!u.uid) u.uid = this.nextUid = (this.nextUid || 0) + 1; u.vis = vis; this.units.push(u); this.grid[u.x][u.y] = u; }
  nodeAt(x, y) { for (const n of this.nodes) if (n.x === x && n.y === y) return n; return null; }
  count(side) { let c = 0; for (const u of this.units) if (u.side === side) c++; return c; }
  nodeCount(s, t) { let c = 0; for (const n of this.nodes) if (n.owner === s && n.t === t) c++; return c; }
  hqOf(s) { for (const n of this.nodes) if (n.t === NT.HQ && n.owner === s) return n; return null; }
  others(s) { const r = []; for (let k = 0; k < this.ns; k++) if (k !== s && this.alive[k]) r.push(k); return r; }

  // ---- position evaluation (the "eval bar"): antisymmetric features (this side minus the average of the others) combined by a logistic model fitted on bot-vs-bot games.
  // The army term counts the units on the board AND the units each side could still put down with its stockpile (discounted, because they cannot act yet).
  evalFeatures(v) {
    v = v | 0; const ns = this.ns, z = () => new Array(ns).fill(0);
    const A = z(), D = z(), val = z(), cut = z(), N = z(), depth = z(), pr = z(), pu = z(), I = z(), R = z(), L = z(), T = z(), hq = new Array(ns).fill(null);
    for (const n of this.nodes) if (n.t === NT.HQ && n.owner >= 0) hq[n.owner] = n;
    for (const u of this.units) {                                                   // Lanchester-style strength: sqrt(attack x durability), adjusted for HP, terrain, tech, buffs and supply
      const s = u.side, h = hpf(u.hp), su = this.sup[s][u.x][u.y] ? 1 : 0.7, vv = (u.t.ind + u.t.man * 0.6) * h;
      A[s] += u.t.atk * h * (1 + 0.12 * this.tech[s][0]) * this.atkMul(s) * su * (u.t.splash ? 1.25 : 1);
      D[s] += (u.t.def * h * (0.6 + 0.4 * this.ter[u.x][u.y].def) * (1 + 0.12 * this.tech[s][1]) * this.defMul(s) + 4 * h) * su;
      val[s] += vv; if (!this.sup[s][u.x][u.y]) cut[s] += vv;
      for (let k = 0; k < ns; k++) if (hq[k] && u.side !== k && cheb(u.x, u.y, hq[k].x, hq[k].y) <= 7) pr[k] += u.t.atk * h;     // enemy firepower close to HQ k
    }
    for (let s = 0; s < ns; s++) {
      pu[s] = Math.min(this.ind[s] / 13, this.man[s] / 7);                           // units the stockpile can still buy
      A[s] += 0.55 * pu[s] * 12 * (1 + 0.12 * this.tech[s][0]) * this.atkMul(s); D[s] += 0.55 * pu[s] * (9 * 0.8 + 4) * (1 + 0.12 * this.tech[s][1]) * this.defMul(s);
      const inc = this.income(s); I[s] = inc[0] + 0.6 * inc[1]; R[s] = this.ind[s] + 0.6 * this.man[s];
      T[s] = this.tech[s][0] + this.tech[s][1] + this.tech[s][2];
    }
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (this.ter[x][y].passable) for (let s = 0; s < ns; s++) if (this.dom[s][x * H + y] > 0) L[s]++;
    for (const n of this.nodes) if (n.owner >= 0 && n.t !== NT.HQ) {
      const w = (n.t === NT.CITY ? 3 : n.t === NT.FACTORY ? 4 : n.t === NT.MINE ? 3.5 : n.t === NT.FARM ? 2.5 : n.t === NT.HOSPITAL ? 1.6 : n.t === NT.RADAR ? 1.6 : n.t === NT.BUNKER ? 1.2 : 1.5) * (this.sup[n.owner][n.x][n.y] ? 1 : 0.5) * (1 + 0.15 * n.fort); N[n.owner] += w;
    }
    for (let k = 0; k < ns; k++) if (hq[k]) { let d = 24; for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (this.ter[x][y].passable && this.dom[k][x * H + y] < 0) d = Math.min(d, cheb(x, y, hq[k].x, hq[k].y)); depth[k] = d; } else depth[k] = 24;
    const oth = [], cnt = []; for (let k = 0; k < ns; k++) if (k !== v && this.alive[k]) oth.push(k); if (!oth.length) oth.push(v === 0 ? 1 : 0);
    const mean = a => oth.reduce((q, k) => q + a[k], 0) / oth.length;
    const f = new Array(EVAL_N).fill(0), Ao = mean(A), Do = mean(D);
    for (let s = 0; s < ns; s++) cnt[s] = this.count(s) + pu[s];
    f[0] = clamp(Math.log(Math.sqrt((A[v] + 1) * (D[v] + 1)) / Math.sqrt((Ao + 1) * (Do + 1))), -2.5, 2.5);   // 0: army on the board + reserves
    f[1] = (I[v] - mean(I)) / (Math.abs(I[v]) + Math.abs(mean(I)) + 8);              // 1: income per turn
    const Lo = mean(L); f[2] = (L[v] - Lo) / (L[v] + Lo + 1);                        // 2: land under control
    const No = mean(N); f[3] = (N[v] - No) / (N[v] + No + 4);                        // 3: structures
    const po = mean(pr); f[4] = (po - pr[v]) / (pr[v] + po + 8);                     // 4: pressure on each HQ (positive = their HQs are under more pressure)
    f[5] = (mean(cut) - cut[v]) / (val[v] + mean(val) + 10);                         // 5: cut-off (unsupplied) units
    const dpo = mean(depth); f[6] = (depth[v] - dpo) / (depth[v] + dpo + 4);         // 6: how far the front is from each HQ (a deep cushion is good)
    const To = mean(T); f[7] = (T[v] - To) / (T[v] + To + 3);                        // 7: research
    const Ro = mean(R); f[8] = (R[v] - Ro) / (Math.abs(R[v]) + Math.abs(Ro) + 30);   // 8: stockpile
    const co = mean(cnt); f[9] = (cnt[v] - co) / (cnt[v] + co + 2);                  // 9: unit count including what the stockpile buys
    const ph = Math.min(1, this.round / 25); f[10] = f[0] * ph; f[11] = f[2] * ph; f[12] = f[6] * ph;   // 10-12: army, land and depth matter more as the game goes on
    return f;
  }
  evaluate(v) {
    v = v | 0; const f = this.evalFeatures(v), w = EVAL_W, parts = f.map((x, i) => x * w[i]); let raw = parts.reduce((a, b) => a + b, 0);
    const groups = new Array(EVAL_GROUP_N).fill(0); parts.forEach((x, i) => { groups[EVAL_GROUP[i]] += x; });
    if (this.conv && this.winner < 0) { const cu = this.convoyUnit(), sg = v === this.conv.side ? 1 : -1; raw += sg * (3.2 * this.convProgress() + (cu ? 1.2 * (cu.hp / 100 - 1) : 0)); }   // the convoy decides this mode
    if (this.bt && this.winner < 0) { const L = this.lineHold(), sg = v === this.bt.att ? 1 : -1, late = Math.pow(Math.min(1, this.round / this.btRounds()), 2); raw += sg * (3.4 * L.f - 0.4 - 1.7 * late + (this.bt.streak > 0 ? 1.4 : 0)); }   // Breakthrough: the Line decides, and the clock favours the defender
    if (this.winner >= 0) raw = this.winner === v ? 9 : -9; else if (!this.alive[v]) raw = -9;
    return { raw, p: 1 / (1 + Math.exp(-raw)), f, parts: groups };
  }

  // ---- influence field / control / supply. inf[s] = how strongly side s pushes on a tile; dom[s] = inf[s] minus the strongest rival: > 0 means s holds the tile.
  own(s, x, y) { return this.dom[s][x * H + y]; }
  infAt(s, px, py) {                                                                // side s's influence at an arbitrary point (zone / contested-ground drawing)
    let f = 0;
    for (const u of this.units) if (u.side === s) { const dx = px - (u.x + .5), dy = py - (u.y + .5); f += u.t.infl * (0.35 + 0.65 * u.hp / 100) * kern(dx * dx + dy * dy); }
    for (const n of this.nodes) if (n.owner === s) { const dx = px - (n.x + .5), dy = py - (n.y + .5); f += n.t.infl * kern(dx * dx + dy * dy); }
    return f;
  }
  addInf(s, cx, cy, w) {
    const a = this.inf[s];
    for (let x = 0; x < W; x++) { const dx = x + .5 - cx, dx2 = dx * dx, base = x * H; for (let y = 0; y < H; y++) { const dy = y + .5 - cy, d2 = dx2 + dy * dy; a[base + y] += w * ((d2 < 150 ? Math.exp(-d2 / 9.5) : 0) + 0.22 / (1 + d2 / 25)); } }
  }
  recompute() {
    const ns = this.ns, n = W * H;
    for (let s = 0; s < ns; s++) this.inf[s].fill(0);
    for (const u of this.units) this.addInf(u.side, u.x + .5, u.y + .5, u.t.infl * (0.35 + 0.65 * u.hp / 100));
    for (const nd of this.nodes) if (nd.owner >= 0) this.addInf(nd.owner, nd.x + .5, nd.y + .5, nd.t.infl);
    if (ns === 2) { const a = this.inf[0], b = this.inf[1], d0 = this.dom[0], d1 = this.dom[1]; for (let i = 0; i < n; i++) { const d = a[i] - b[i]; d0[i] = d; d1[i] = -d; } }
    else for (let i = 0; i < n; i++) for (let s = 0; s < ns; s++) { let m = -1e9; for (let k = 0; k < ns; k++) if (k !== s && this.inf[k][i] > m) m = this.inf[k][i]; this.dom[s][i] = this.inf[s][i] - m; }
    for (let s = 0; s < ns; s++) this.supply(s);
  }
  zoc(x, y, side) {
    for (let k = 0; k < 8; k++) { const nx = x + DX8[k], ny = y + DY8[k]; if (inb(nx, ny) && this.grid[nx][ny] && this.grid[nx][ny].side !== side) return true; }
    return false;
  }
  friendlyTile(x, y, s) {
    const o = this.grid[x][y];
    if (o) return o.side === s;
    if (this.dom[s][x * H + y] <= 0) return false;
    return !this.zoc(x, y, s);
  }
  supply(s) {
    const r = this.sup[s]; for (const row of r) row.fill(0);
    const rem = grid2(-1), pq = new PQ((a, b) => a[2] > b[2]);
    for (const n of this.nodes) if (n.owner === s && n.t.range > 0) {
      const o = this.grid[n.x][n.y]; if (o && o.side !== s) continue;
      const rg = n.t.range + this.supplyBonus(s);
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
  tcost(u, t) {
    if (u.t === UT.ENG) return 1;                                                    // engineers lay planks and bridges: every walkable tile costs 1
    let c = t.cost; if ((u.t === UT.ARMOR || u.t === UT.RECON || u.t === UT.SIEGE) && (t === TERR.FOREST || t === TERR.HILL || t === TERR.SWAMP)) c++; return c;
  }
  reach(u) {
    const best = grid2(BIG), pq = new PQ((a, b) => a[2] < b[2]), circ = this.unitMp(u) >= 3, lim = u.mp + 1e-6;
    best[u.x][u.y] = 0; pq.push([u.x, u.y, 0]);
    while (pq.size) {
      const c = pq.pop(); if (c[2] > best[c[0]][c[1]]) continue;
      const start = c[0] === u.x && c[1] === u.y;
      if (!start && this.zoc(c[0], c[1], u.side)) continue;
      for (let k = 0; k < 8; k++) {
        const nx = c[0] + DX8[k], ny = c[1] + DY8[k];
        if (!inb(nx, ny) || !this.ter[nx][ny].passable) continue;
        const o = this.grid[nx][ny]; if (o && o.side !== u.side) continue;
        let nc = c[2] + this.tcost(u, this.ter[nx][ny]) * (circ && DX8[k] && DY8[k] ? 1.4142 : 1);
        if (nc > lim) { if (start && !u.moved && u.mp > 0) nc = u.mp; else continue; }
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
          this.say(this.pn(u.side) + ' ' + u.t.label + ' entered the fortified ' + n.t.label + ' (level ' + n.fort + '): CONTESTED, it falls in ' + this.rds(n.contest) + ' if the unit holds.'); n.ct = 0;
          if (!this.hush(u.side, x, y)) { this.addFx(0, x + .5, y - .1, 0, 0, 'CONTESTED ' + n.contest, '#ff9d2e', 70); this.fire('contest', n, u.side); }
        }
      } else this.captureNode(n, u);
    }
  }
  captureNode(n, u) {
    const quiet = this.hush(u.side, n.x, n.y), prev = n.owner; n.owner = u.side; n.fort = 0;      // (sight is judged before the structure changes hands: losing one of yours in plain view is still announced)
    n.contest = 0; n.cBy = -1; n.auto = null; n.aw = 0;   // taking a structure also destroys its fortification and stops its auto-spawning
    const cost = u.t === UT.COMMANDO ? 0 : Math.min(n.t.cap, Math.max(0, u.hp - 1)); // taking a structure costs HP (never fatal), even if nobody defends it; commandos slip in free
    if (cost > 0) u.hp -= cost;
    if (!quiet) this.say(this.sn(u.side) + ' captured the ' + n.t.label + (cost > 0 ? ' (' + this.pn(u.side).toLowerCase() + ' ' + u.t.label + ' lost ' + cost + ' HP).' : '.'));
    if (!quiet) { this.addFx(0, n.x + .5, n.y - .1, 0, 0, 'Captured!' + (cost > 0 ? ' -' + cost : ''), SIDE_COL[u.side], 60); this.fire('capture', n, u.side); }
    if (n.t === NT.HQ) {
      if (this.ns === 2) { this.winner = u.side; this.endReason = this.duo ? SIDE_NAME[u.side] + ' captured the ' + SIDE_NAME[1 - u.side] + ' headquarters.' : (u.side === P ? 'You captured the enemy headquarters.' : 'The enemy captured your headquarters.'); }
      else { n.t = NT.CITY; this.eliminate(prev, u.side, this.sn(u.side) + ' captured ' + (this.duo || prev > 0 ? SIDE_NAME[prev] + "'s" : 'your') + ' headquarters.'); }
    }
  }
  // a side is out of the game: its army disbands, its structures turn neutral. The game ends when one side is left (or, against bots, when the human is out).
  eliminate(s, by, why) {
    if (!this.alive[s]) return; this.alive[s] = false;
    for (const u of this.units.slice()) if (u.side === s) { u.dead = true; this.grid[u.x][u.y] = null; this.units.splice(this.units.indexOf(u), 1); this.ghosts.push(u); this.addFx(2, u.x + .5, u.y + .5, 0, 0, null, SIDE_COL[s], 24); }
    for (const n of this.nodes) { if (n.owner === s) { n.owner = -1; n.fort = 0; n.contest = 0; n.cBy = -1; } if (n.cBy === s) { n.contest = 0; n.cBy = -1; } }
    this.say(why || (SIDE_NAME[s] + ' is eliminated.')); this.say((this.duo || s > 0 ? SIDE_NAME[s] : 'You') + (this.duo || s > 0 ? ' is' : ' are') + ' out of the game.');
    const left = this.others(-1).filter(k => this.alive[k]);
    if (left.length <= 1) { this.winner = left.length ? left[0] : by; this.endReason = why || ''; }
    else if (!this.duo && s === P) { this.winner = by >= 0 && this.alive[by] ? by : left[0]; this.endReason = (why || 'Your army is gone.') + ' You are out of the game.'; }
    this.recompute();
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
    if (n.fort >= this.fortMax(s)) return 'This city is already fully fortified (level ' + this.fortMax(s) + ').';
    const o = this.grid[n.x][n.y];
    if (n.contest > 0 || (o && o.side !== s)) return 'An enemy unit is inside this city.';
    if (this.dom[s][n.x * H + n.y] <= 0) return 'This city is not on your side of the frontline.';
    if (this.ind[s] < this.fortCost(s, n.fort)) return 'Fortifying to level ' + (n.fort + 1) + ' needs ' + this.fortCost(s, n.fort) + ' industry.';
    return '';
  }
  fortify(s, n) {
    const r = this.fortReason(s, n); if (r) return r;
    this.ind[s] -= this.fortCost(s, n.fort); n.fort++;
    this.say(this.sn(s) + ' fortified the City to level ' + n.fort + ' (an enemy needs ' + this.rds(n.fort) + (this.rt ? '' : ' extra') + ' to take it).');
    this.addFx(0, n.x + .5, n.y - .1, 0, 0, 'Fortified ' + ['I', 'II', 'III'][n.fort - 1], '#ffe27a', 60); this.fire('fortify', n, s);
    return true;
  }

  move(u, x, y, cost) {
    if (this.winner >= 0 || u.dead || ((x !== u.x || y !== u.y) && this.grid[x][y])) return;                   // never move onto another unit
    if (x !== u.x || y !== u.y) { u.moved = true; u.entr = 0; }
    u.mp -= cost; if (u.mp < 1e-6) u.mp = 0;
    this.fire('move', u);
    this.relocate(u, x, y); this.contestCheck();
    if (this.zoc(x, y, u.side)) u.mp = 0;
    this.recompute(); this.checkConvoy();
  }

  // ---- combat
  inRange(a, ax, ay, tx, ty) {                                                      // adjacent (8 tiles) for melee, a circle for ranged units
    const dx = tx - ax, dy = ty - ay, r = a.t.range;
    if (r <= 1) return (dx || dy) && Math.abs(dx) <= 1 && Math.abs(dy) <= 1;
    const d = Math.hypot(dx, dy); return d >= a.t.minr - 1e-6 && d <= r + 0.35;
  }
  canAttack(a, d) {
    if (a.t.noAtk) return false;
    if (a.attacked || a.fresh || a.dead || d.dead || d.side === a.side) return false;
    if (a.t.stat && a.moved) return false;
    if (a.cd > 0 && a.t.reload) return false;
    return this.inRange(a, a.x, a.y, d.x, d.y);
  }
  coverAt(d) { const n = this.nodeAt(d.x, d.y); return n && n.owner === d.side && n.t === NT.BUNKER ? NT.BUNKER : null; }
  /** returns [damage to defender, damage to attacker, strength ratio] */
  est(a, ax, ay, d) {
    const sa = this.sup[a.side][ax][ay], sd = this.sup[d.side][d.x][d.y];
    const atk = a.t.atk * hpf(a.hp) * (1 + 0.12 * this.tech[a.side][0]) * this.atkMul(a.side) * this.wx.atk * (sa ? 1 : 0.7);
    const dist = cheb(ax, ay, d.x, d.y); let fl = 0;
    for (let k = 0; k < 8; k++) { const nx = d.x + DX8[k], ny = d.y + DY8[k]; if (inb(nx, ny) && this.grid[nx][ny] && this.grid[nx][ny].side === a.side && this.grid[nx][ny] !== a) fl++; }
    const flank = 1 + 0.2 * Math.min(fl, 3);
    let td = this.ter[d.x][d.y].def; if (a.t.breaker) td = 1 + (td - 1) * 0.35;                                  // siege tanks shrug off most cover
    const bunker = this.coverAt(d) ? (a.t.breaker ? 1.15 : NT.BUNKER.def || 1.5) : 1;
    const dfn = d.t.def * hpf(d.hp) * (1 + 0.12 * this.tech[d.side][1]) * this.defMul(d.side) * td * bunker * (1 + 0.12 * d.entr) * (sd ? 1 : 0.75);
    const ratio = atk * flank * (sd ? 1 : 1.2) / dfn;
    const dd = clamp(26 * Math.pow(ratio, 0.9), 3, 70); let da = 0;
    if (dist === 1) da = clamp(15 * Math.pow(1 / ratio, 0.9) * (d.t.range > 1 ? 0.5 : 1), 1, 40);
    else if (d.t.range > 1 && this.inRange(d, d.x, d.y, ax, ay)) da = clamp(8 * Math.pow(1 / ratio, 0.9), 1, 20);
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
    this.addFx(2, u.x + .5, u.y + .5, 0, 0, null, SIDE_COL[u.side], 24, u.hold || u.hpHold || 0);
    this.checkConvoy();
  }
  attack(a, d) {
    if (!this.canAttack(a, d)) return;
    const e = this.est(a, a.x, a.y, d), ox = d.x, oy = d.y, dist = cheb(a.x, a.y, d.x, d.y), rt = this.retreatTile(d, a);
    const trapped = e[2] >= 1.3 && rt === null;
    const dd = Math.round(e[0] * (0.88 + 0.24 * this.rnd()) * (trapped ? 1.35 : 1)), da = Math.round(e[1] * (0.88 + 0.24 * this.rnd()));
    let lead = 0; { let dd2 = Math.hypot(a.rx - (a.x + .5), a.ry - (a.y + .5)); while (dd2 > 0.004 && lead < 80) { dd2 -= Math.min(dd2, dd2 * 0.16 + 0.03); lead++; } }      // a unit still walking to its firing tile (move + attack shortcut) fires only when it gets there
    // Rapid stages the attack so it can be followed: a beat of aiming (W ticks), the shot's flight (F), then the answer (RF, fired a moment after ours)
    const W = this.rt ? 12 : 0, F = this.rt ? (a.t.range > 1 ? Math.min(30, 14 + 3 * Math.round(Math.hypot(ox - a.x, oy - a.y))) : 9) : 0, RW = lead + W + 6, RF = 9;
    const DL = this.rt ? lead + W + F : 12 + lead; d.hold = DL; if (da > 0) a.hpHold = this.rt ? RW + RF : DL;          // the shot takes a moment to land: the screen keeps the old health / position until then
    d.hp -= dd; a.hp -= da; a.attacked = true; a.mp = 0; a.entr = 0; d.entr = Math.max(0, d.entr - 1); if (a.t.reload) a.cd = a.t.reload;
    const shot = this.addFx(1, a.x + .5, a.y + .5, d.x + .5, d.y + .5, null, a.t.range > 1 ? '#ffc800' : '#ffffff', this.rt ? F + 18 : 34, this.rt ? lead + W : lead); this.fire('attack', a, d, dd, da);
    if (this.rt && shot) { Object.assign(shot, { au: a, du: d, wind: W, fly: F }); if (da > 0) { const back = this.addFx(1, d.x + .5, d.y + .5, a.x + .5, a.y + .5, null, '#ffffff', RF + 14, RW); Object.assign(back, { au: d, du: a, wind: 0, fly: RF }); } }
    this.addFx(0, d.x + .5, d.y + .1, 0, 0, '-' + dd + (trapped ? ' TRAPPED' : ''), '#ff4632', 45, DL);
    if (da > 0) this.addFx(0, a.x + .5, a.y + .1, 0, 0, '-' + da, '#ffaa28', 45, this.rt ? RW + RF : DL);
    this.say(this.pn(a.side) + ' ' + a.t.label + ' hits ' + this.pn(d.side).toLowerCase() + ' ' + d.t.label + ' (' + dd + '/' + da + ')');
    const splashed = [];
    if (a.t.splash) for (let k = 0; k < 8; k++) {                                       // rocket salvo: the tiles around the target are hit too
      const nx = ox + DX8[k], ny = oy + DY8[k]; if (!inb(nx, ny)) continue; const o = this.grid[nx][ny];
      if (o && o.side !== a.side && o !== d) { const sd = Math.round(dd * a.t.splash); if (sd > 0) { o.hp -= sd; o.entr = 0; o.hold = DL; splashed.push(o); this.addFx(0, o.x + .5, o.y + .1, 0, 0, '-' + sd, '#ffbe3c', 45, DL); } }
    }
    let advance = false;
    if (d.hp <= 0) { this.kill(d, 'is destroyed'); advance = true; }
    for (const o of splashed) if (o.hp <= 0) this.kill(o, 'is destroyed');
    if (a.hp <= 0) this.kill(a, 'is destroyed');
    else if (!d.dead && e[2] >= 1.5 && rt) {
      if (this.rt) d.anchor = { x: d.x, y: d.y, t: DL + 4 };                              // on screen it gives ground only once it has been hit
      this.grid[d.x][d.y] = null; d.x = rt[0]; d.y = rt[1]; this.grid[d.x][d.y] = d; d.entr = 0;
      this.say(this.pn(d.side) + ' ' + d.t.label + ' falls back.'); advance = true;
    }
    if (advance && !a.dead && dist === 1 && !a.t.stat && a.t.range <= 1 && !this.grid[ox][oy]) { a.moved = true; a.anchor = { x: a.x, y: a.y, t: this.rt ? DL + 7 : DL }; this.relocate(a, ox, oy); }       // on screen the unit stays on its firing tile until the shot has landed, then steps forward
    this.contestCheck(); this.recompute(); this.checkElim();
  }
  // air defence: anti-air units near the target halve the blow, a radar of the victim's side within 6 tiles takes another 35% off
  airCover(side, x, y) {
    let f = 1;
    for (const u of this.units) if (u.side === side && u.t.role === 'aa' && Math.hypot(u.x - x, u.y - y) <= 3.35) { f = 0.5; break; }
    for (const n of this.nodes) if (n.owner === side && n.t === NT.RADAR && Math.hypot(n.x - x, n.y - y) <= 6.35) { f *= 0.65; break; }
    return f;
  }
  airDamage(s, d, x, y, base) { return Math.round(base * this.wx.air * this.airCover(d.side, x, y) * (d.t.role === 'conv' ? CONV_AIR : 1)); }      // a lone truck on open road is a soft target, but a bomb is not meant to end the mode at once
  airStrike(s, x, y, vis) {                                                        // vis (fog of war): the tiles the striking side can see; nothing in the dark can be targeted
    const d = this.grid[x][y];
    if (!d || d.side === s || (vis && !vis[x][y]) || this.ind[s] < this.airCost(s) || this.airCd[s] > 0) return false;
    this.ind[s] -= this.airCost(s); this.airCd[s] = this.airBaseCd(s) * this.beat; this.airUsed[s]++;
    const dmg = this.airDamage(s, d, x, y, this.airDmg(s) * (0.85 + 0.3 * this.rnd()));
    this.fire('air'); this.addFx(3, x + .5, y + .5, 0, 0, null, '#ffc800', 64);
    this.addFx(2, x + .5, y + .5, 0, 0, null, '#ffc800', 30);
    const AD = 26; d.hold = AD; this.addFx(0, x + .5, y + .1, 0, 0, 'AIR -' + dmg, '#ffbe3c', 55, AD);
    this.say(this.pn(s) + ' airstrike hits ' + d.t.label + ' (' + dmg + ' + splash within 2 tiles)' + (this.airCover(d.side, x, y) < 1 ? ' - air defence reduces it' : ''));
    d.hp -= dmg; d.entr = 0;
    const hit = [], k = this.bf(s).airDmg || 1;
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy; if (!inb(nx, ny) || !this.grid[nx][ny] || this.grid[nx][ny].side === s) continue;
      const o = this.grid[nx][ny]; hit.push([o, this.airDamage(s, o, x, y, (Math.max(Math.abs(dx), Math.abs(dy)) === 1 ? AIR_SPLASH1 : AIR_SPLASH2) * k)]);
    }
    for (const h of hit) { h[0].hp -= h[1]; h[0].entr = 0; h[0].hold = AD; this.addFx(0, h[0].x + .5, h[0].y + .1, 0, 0, '-' + h[1], '#ffbe3c', 45, AD); }
    if (d.hp <= 0) this.kill(d, 'is destroyed');
    for (const h of hit) if (h[0].hp <= 0) this.kill(h[0], 'is destroyed');
    this.contestCheck(); this.recompute(); this.checkElim(); return true;
  }

  // ---- "move + attack in one click": best reachable tile from which u can hit d (null if none). Ranged units can't move and fire.
  strikeTile(u, d, reach) {
    if (u.attacked || u.fresh || u.dead || d.dead || d.side === u.side || u.t.range > 1 || u.t.noAtk) return null;
    let best = null, bs = -1e9;
    for (let k = 0; k < 8; k++) {
      const nx = d.x + DX8[k], ny = d.y + DY8[k];
      if (!inb(nx, ny) || (nx === u.x && ny === u.y) || reach[nx][ny] >= BIG || reach[nx][ny] > u.mp + 1e-6) continue;
      const o = this.grid[nx][ny]; if (o && o !== u) continue;
      const e = this.est(u, nx, ny, d), sc = e[2] - e[1] * 0.02 - reach[nx][ny] * 0.05 + this.ter[nx][ny].def * 0.3 + (this.sup[u.side][nx][ny] ? 0.3 : 0);
      if (sc > bs) { bs = sc; best = { x: nx, y: ny, cost: reach[nx][ny], est: e }; }
    }
    return best;
  }

  // ---- economy
  income(s) {
    let ii = 0, mm = 0; const b = this.bf(s);
    for (const n of this.nodes) if (n.owner === s && (n.t === NT.HQ || this.sup[s][n.x][n.y])) { ii += n.t.ind; mm += n.t.man; }
    ii = Math.round(ii * this.incMul[s] * (b.inc || 1)); mm = Math.round(mm * this.incMul[s] * (b.man || 1));
    return [ii - Math.trunc(this.count(s) * 0.3), mm];
  }
  research(s, k) {
    if (this.tech[s][k] >= this.techCap(s, k) || this.ind[s] < this.techCost(s, k)) return false;
    this.ind[s] -= this.techCost(s, k); this.tech[s][k]++;
    this.say(this.sn(s) + ' researched ' + TECH[k] + ' ' + this.tech[s][k] + '.'); this.fire('research', s);
    return true;
  }
  spawnTiles(s) {
    const r = grid2(false);
    for (const n of this.nodes) if (n.owner === s && (n.t === NT.HQ || n.t === NT.CITY) && this.sup[s][n.x][n.y])
      for (let x = n.x - 2; x <= n.x + 2; x++) for (let y = n.y - 2; y <= n.y + 2; y++)
        if (inb(x, y) && this.ter[x][y].passable && !this.grid[x][y] && this.dom[s][x * H + y] > 0 && !this.zoc(x, y, s)) r[x][y] = true;
    return r;
  }
  build(s, t, x, y) {
    if (this.ind[s] < t.ind || this.man[s] < t.man || !this.spawnTiles(s)[x][y]) return false;
    this.ind[s] -= t.ind; this.man[s] -= t.man;
    const u = new Unit(t, s, x, y); u.fresh = true; u.attacked = true; u.mp = 0; if (this.rt) u.train = BEAT * 0.5;
    this.addUnit(u, 0); this.recompute(); this.fire('recruit', s); return true;
  }
  // ---- paratroopers: land an infantry squad on enemy-held ground (usable from round 6, earlier for an Airborne side)
  paraReason(s) {
    if (this.round < this.paraRound(s)) return 'Paratroopers unlock ' + (this.rt ? 'at ' + this.clock((this.paraRound(s) - 1) * BEAT) : 'in round ' + this.paraRound(s)) + '.';
    const pc = this.paraCost(s);
    if (this.paraCd[s] > 0) return 'Paratroopers are rearming (' + this.cdTxt(this.paraCd[s]) + ').';
    if (this.ind[s] < pc[0] || this.man[s] < pc[1]) return 'A paradrop needs ' + pc[0] + ' industry and ' + pc[1] + ' manpower.';
    return '';
  }
  paraTiles(s) {
    const r = grid2(false);
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++)
      if (this.ter[x][y].passable && !this.grid[x][y] && !this.nodeAt(x, y) && this.dom[s][x * H + y] <= -PARA_DEPTH && !this.zoc(x, y, s)) r[x][y] = true;
    for (const hq of this.nodes) if (hq.t === NT.HQ && hq.owner >= 0 && hq.owner !== s)                                // nobody can snipe an HQ: no drops within PARA_HQ_SAFE tiles of an enemy headquarters
      for (let x = Math.max(0, hq.x - PARA_HQ_SAFE); x <= Math.min(W - 1, hq.x + PARA_HQ_SAFE); x++) for (let y = Math.max(0, hq.y - PARA_HQ_SAFE); y <= Math.min(H - 1, hq.y + PARA_HQ_SAFE); y++) r[x][y] = false;
    return r;
  }
  paradrop(s, x, y) {
    if (this.winner >= 0 || this.paraReason(s) || !inb(x, y) || !this.paraTiles(s)[x][y]) return false;
    const pc = this.paraCost(s); this.ind[s] -= pc[0]; this.man[s] -= pc[1]; this.paraCd[s] = this.paraBaseCd(s) * this.beat; this.paraUsed[s]++;
    let hp = PARA_HP; let aa = false;
    for (const e of this.units) if (e.side !== s && e.t.role === 'aa' && Math.hypot(e.x - x, e.y - y) <= 4.35) { aa = true; break; }
    for (const n of this.nodes) if (n.owner >= 0 && n.owner !== s && n.t === NT.RADAR && Math.hypot(n.x - x, n.y - y) <= 6.35) hp -= 15;
    if (aa) hp -= 35;
    const u = new Unit(UT.INF, s, x, y); u.hp = u.vhp = Math.max(25, hp); u.fresh = true; u.attacked = true; u.mp = 0; if (this.rt) u.train = BEAT;
    this.addUnit(u, 0);
    this.say(this.pn(s) + ' paratroopers land behind the lines' + (u.hp < PARA_HP ? ' (air defence shot some down: ' + u.hp + ' HP)' : '') + '.'); this.addFx(3, x + .5, y + .5, 0, 0, null, '#8fd0ff', 62); this.addFx(0, x + .5, y + .1, 0, 0, 'PARADROP', '#8fd0ff', 55);
    this.fire('para', u); this.recompute(); return true;
  }
  // ---- manpower -> industry exchange
  exchReason(s) {
    if (this.winner >= 0) return 'The game is over.';
    if (this.exch[s] > EXCH_MAX - 1 + 1e-6) return this.rt ? 'The traders are busy: wait a moment.' : 'You can only trade ' + EXCH_MAX + ' times per turn.';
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
  healAmount(u) { const n = this.nodeAt(u.x, u.y); return Math.min(100 - u.hp, HEAL_BASE + (u.moved ? 0 : 5) + (n && n.owner === u.side && (n.t === NT.HQ || n.t === NT.CITY || n.t === NT.HOSPITAL) ? 5 : 0)); }
  healReason(u) {
    if (!u || u.dead) return 'Select one of your units first.';
    if (this.winner >= 0) return 'The game is over.';
    if (u.hp >= 100) return 'This unit is at full health.';
    if (u.fresh) return 'New units cannot act yet.';
    if (u.attacked) return this.rt ? 'This unit is busy for a moment.' : 'This unit has already acted this turn.';
    if (!this.sup[u.side][u.x][u.y] && u.t.role !== 'conv') return 'A cut-off unit cannot be healed.';      // the convoy carries its own medics
    if (this.man[u.side] < 1) return 'Healing costs manpower and you have none.';
    return '';
  }
  heal(u) {
    if (this.healReason(u)) return false;
    const amt = Math.min(this.healAmount(u), this.man[u.side] * 4), cost = Math.ceil(amt / 4);
    this.man[u.side] -= cost; u.hp += amt; u.attacked = true; u.mp = 0; this.busy(u);
    this.say(this.pn(u.side) + ' ' + u.t.label + ' is treated: +' + amt + ' HP for ' + cost + ' manpower.');
    this.addFx(0, u.x + .5, u.y + .1, 0, 0, '+' + amt + ' HP', '#7dff9a', 55); this.fire('heal', u);
    this.recompute(); return true;
  }
  // ---- building on the spot: any supplied unit may raise a depot; engineers build cheaper depots and also bunkers, field hospitals and radar
  buildReason(u, key) {
    if (!u || u.dead) return 'Select one of your units first.';
    const s = u.side;
    if (this.winner >= 0) return 'The game is over.';
    if (key !== 'DEPOT' && u.t !== UT.ENG) return 'Only engineers can build a ' + NT[key].label.toLowerCase() + '.';
    if (u.attacked || u.fresh) return u.fresh ? 'New units cannot act yet.' : this.rt ? 'This unit is busy for a moment.' : 'This unit has already acted this turn.';
    if (this.nodeAt(u.x, u.y)) return 'There is already a structure here.';
    if (!this.sup[s][u.x][u.y]) return 'You can only build on supplied ground.';
    const cost = this.buildCostFor(u, key); if (this.ind[s] < cost) return 'A ' + NT[key].label.toLowerCase() + ' needs ' + cost + ' industry.';
    const cap = key === 'DEPOT' ? 4 : NT[key].max; if (this.nodeCount(s, NT[key]) >= cap) return 'You can own at most ' + cap + ' ' + NT[key].label.toLowerCase() + (cap > 1 ? 's' : '') + '.';
    return '';
  }
  buildCostFor(u, key) { return Math.max(4, Math.round(this.buildCost(u.side, key) * (key === 'DEPOT' && u.t === UT.ENG ? 0.5 : 1))); }
  buildStruct(u, key) {
    if (this.buildReason(u, key)) return false;
    const s = u.side; this.ind[s] -= this.buildCostFor(u, key); { const nn = new Node(NT[key], u.x, u.y, s); nn.v = [0, 0, 0]; nn.built = true; this.nodes.push(nn); }                 // the new structure's pull on the frontline grows in smoothly on screen
    u.attacked = true; u.mp = 0; this.busy(u);
    this.say(this.sn(s) + ' built a ' + NT[key].label.toLowerCase() + '.');
    this.addFx(0, u.x + .5, u.y - .1, 0, 0, NT[key].label, '#ffffff', 45); this.fire('depot', u);
    this.recompute(); return true;
  }
  buildDepot(u) { return this.buildStruct(u, 'DEPOT'); }
  // engineer: free repair of every adjacent friendly unit
  repairTargets(u) { const r = []; for (let k = 0; k < 8; k++) { const nx = u.x + DX8[k], ny = u.y + DY8[k]; if (inb(nx, ny) && this.grid[nx][ny] && this.grid[nx][ny].side === u.side && this.grid[nx][ny].hp < 100) r.push(this.grid[nx][ny]); } return r; }
  repairAmount(u) { return 12 + (this.bf(u.side).repairPlus || 0); }
  repairReason(u) {
    if (!u || u.dead) return 'Select one of your units first.';
    if (u.t !== UT.ENG) return 'Only engineers can repair.';
    if (u.attacked || u.fresh) return u.fresh ? 'New units cannot act yet.' : this.rt ? 'This unit is busy for a moment.' : 'This unit has already acted this turn.';
    if (!this.repairTargets(u).length) return 'No damaged friendly unit next to the engineer.';
    return '';
  }
  repair(u) {
    if (this.repairReason(u)) return false;
    const amt = this.repairAmount(u), t = this.repairTargets(u);
    for (const o of t) { const a = Math.min(amt, 100 - o.hp); o.hp += a; this.addFx(0, o.x + .5, o.y + .1, 0, 0, '+' + a + ' HP', '#7dff9a', 50); }
    u.attacked = true; u.mp = 0; this.busy(u); this.say(this.pn(u.side) + ' engineer repairs ' + t.length + ' unit' + (t.length > 1 ? 's' : '') + ' (+' + amt + ' HP).'); this.fire('heal', u); this.recompute(); return true;
  }
  // commando: blow up an adjacent enemy support structure
  sabotageTargets(u) { const r = []; for (const n of this.nodes) if (n.owner >= 0 && n.owner !== u.side && (n.t === NT.DEPOT || n.t === NT.BUNKER || n.t === NT.HOSPITAL || n.t === NT.RADAR) && cheb(n.x, n.y, u.x, u.y) <= 1 && !this.grid[n.x][n.y]) r.push(n); return r; }
  sabotageReason(u) {
    if (!u || u.dead) return 'Select one of your units first.';
    if (u.t !== UT.COMMANDO) return 'Only commandos can sabotage.';
    if (u.cd > 0) return 'The commando is still recovering (' + this.cdTxt(u.cd) + ').';
    if (u.attacked || u.fresh) return u.fresh ? 'New units cannot act yet.' : this.rt ? 'This unit is busy for a moment.' : 'This unit has already acted this turn.';
    if (!this.sabotageTargets(u).length) return 'No enemy depot, bunker, hospital or radar next to the commando.';
    return '';
  }
  sabotage(u, n) {
    if (this.sabotageReason(u)) return false; if (!n) n = this.sabotageTargets(u)[0];
    this.nodes.splice(this.nodes.indexOf(n), 1); u.cd = u.t.sab * this.beat; u.attacked = true; u.mp = 0; this.busy(u);
    this.say(this.pn(u.side) + ' commando destroys a ' + this.pn(n.owner).toLowerCase() + ' ' + n.t.label.toLowerCase() + '.'); this.addFx(2, n.x + .5, n.y + .5, 0, 0, null, '#ff9d2e', 28); this.addFx(0, n.x + .5, n.y - .1, 0, 0, 'Sabotaged!', '#ff9d2e', 55); this.fire('kill', u);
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
      if (o && o.side === s) { if (--n.contest <= 0) this.captureNode(n, o); else { this.say(this.pn(s) + ' ' + o.t.label + ' is still contesting the ' + n.t.label + ': ' + n.contest + ' more round' + (n.contest > 1 ? 's' : '') + '.'); if (!this.hush(s, n.x, n.y)) this.addFx(0, n.x + .5, n.y - .1, 0, 0, 'CONTESTED ' + n.contest, '#ff9d2e', 60); } }
      else { n.contest = 0; n.cBy = -1; }
    }
    if (this.winner >= 0 || !this.alive[s]) return;
    const inc = this.income(s); let cutOff = false;
    this.ind[s] = Math.max(0, this.ind[s] + inc[0]); this.man[s] += inc[1];
    for (const n of this.nodes) if (n.owner === s && n.t === NT.HOSPITAL && this.sup[s][n.x][n.y])                     // field hospitals: free treatment for units nearby
      for (const u of this.units) if (u.side === s && u.hp < 100 && cheb(u.x, u.y, n.x, n.y) <= 2) { const a = Math.min(NT.HOSPITAL.heal || 10, 100 - u.hp); u.hp += a; this.addFx(0, u.x + .5, u.y + .1, 0, 0, '+' + a + ' HP', '#7dff9a', 50); }
    for (const u of this.units.slice()) {
      if (u.side !== s) continue;
      const su = this.sup[s][u.x][u.y];
      if (su) {
        if (!u.moved && !u.attacked && !u.fresh) u.entr = Math.min(this.entrMax(s), u.entr + 1);
      } else {
        u.entr = 0; u.hp -= Math.max(3, 7 - 2 * this.tech[s][2]);
        this.addFx(0, u.x + .5, u.y + .1, 0, 0, 'CUT OFF', '#ff5a5a', 50); cutOff = true;
        if (u.hp <= 0) { this.kill(u, 'surrenders, encircled'); continue; }
      }
      u.moved = u.attacked = u.fresh = false; if (u.cd > 0) u.cd--;
      u.mp = Math.max(1, this.unitMp(u) - this.wx.pen(u.t)) - (su ? 0 : 1); u.mp = Math.max(1, u.mp);
    }
    const tick = this.nodes.some(n => n.owner === s && n.t === NT.RADAR && this.sup[s][n.x][n.y]) ? 2 : 1;               // radar: the air arm recovers faster
    for (let i = 0; i < tick; i++) { if (this.airCd[s] > 0) this.airCd[s]--; if (this.paraCd[s] > 0) this.paraCd[s]--; }
    this.exch[s] = 0;
    if (cutOff) this.fire('cutoff', s);
    this.btReinforce(s);
    this.recompute(); this.checkElim(); this.btCheck(s);
  }
  endTurn() {
    if (this.winner >= 0 || this.rt) return;
    let next = this.turn; const prev = this.turn;
    do { next = (next + 1) % this.ns; } while (!this.alive[next]);
    if (next <= prev) {
      if (this.bt && this.round >= BT_ROUNDS) { const df = 1 - this.bt.att; this.winner = df; this.endReason = this.duo ? SIDE_NAME[df] + ' held out until the end of round ' + BT_ROUNDS + '.' : df === P ? 'You held out until the end of round ' + BT_ROUNDS + '.' : 'The enemy held out until the end of round ' + BT_ROUNDS + '.'; this.say(this.endReason); return; }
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
    for (let s = 0; s < this.ns; s++) {
      if (!this.alive[s] || (this.conv && s !== this.conv.side)) continue;          // (Carry the Convoy: the ambushers cannot be annihilated)
      if (this.count(s) === 0 && (this.ind[s] < UT.RECON.ind || this.man[s] < UT.RECON.man)) {
        if (this.ns === 2) { this.winner = 1 - s; this.endReason = this.duo ? SIDE_NAME[s] + "'s army has been annihilated." : s === P ? 'Your army has been annihilated.' : 'The enemy army has been annihilated.'; }
        else this.eliminate(s, -1, (this.duo || s > 0 ? SIDE_NAME[s] + "'s" : 'Your') + ' army has been annihilated.');
      }
    }
  }
  addFx(kind, x, y, x2, y2, text, c, life, delay) { if (!this.fxOn) return; const f = { kind, x, y, x2, y2, text, c, life, age: -(delay || 0) }; this.fx.push(f); return f; }       // delay: ticks before the effect starts (damage shows when the shell lands)
}

// ------------------------------------------------------------------ Rapid: the same rules in real time. There are no rounds: one "beat" (BEAT seconds) is worth what a round is worth
// elsewhere, so income, supply losses, healing, digging in, cooldowns and reloads run continuously at 1/BEAT of their per-round rate, and units march at a speed.
// Units fire on their own whenever something is in range; u.act = seconds until it can act again, u.train = seconds until a recruit is ready.
Object.assign(Game.prototype, {
  cdTxt(n) { return this.rt ? Math.ceil(n) + ' s' : n + ' turn' + (n > 1 ? 's' : ''); },
  rds(n) { return this.rt ? n * BEAT + ' seconds' : n + ' round' + (n > 1 ? 's' : ''); },
  clock(sec) { const s = Math.max(0, Math.floor(sec === undefined ? this.time : sec)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); },
  rtInit() { this.recompute(); this.sync(); },
  sync() {                                                                           // keep the flags the shared rules read (attacked / fresh / moved) in step with the timers
    for (const u of this.units) { u.attacked = u.act > 0; u.fresh = u.train > 0; u.moved = u.path.length > 0 || u.settle > 0; u.mp = Math.max(1, this.unitMp(u) - this.wx.pen(u.t)); }
  },
  busy(u) { if (!this.rt) return; u.act = BEAT; this.cutPath(u); u.ord = null; u.still = 0; },      // healing, building, repairing and sabotage take one beat
  pace(u) { const fast = u.t === UT.RECON ? 1.5 : u.t === UT.ARMOR ? 1.3 : u.t === UT.COMMANDO ? 1.2 : 1; return Math.max(1, this.unitMp(u) - this.wx.pen(u.t)) * fast * (u.side > 0 && !this.duo || this.allBots ? RT_MOVE[this.bd[u.side]] : 1) / BEAT; },      // fast units get an extra push in real time
  speed(u) { return this.pace(u) * (this.sup[u.side][u.x][u.y] ? 1 : 0.65); },      // tiles (of open ground) per second
  stepTime(u, x0, y0, x1, y1) {
    let c = this.tcost(u, this.ter[x1][y1]); if (x0 !== x1 && y0 !== y1 && this.unitMp(u) >= 3) c *= 1.4142;
    if (this.zoc(x0, y0, u.side) && this.zoc(x1, y1, u.side)) c *= 2;                    // slipping along the enemy's front is slow
    return c / this.speed(u);
  },
  // Marching. A unit takes one "hop" at a time: from its tile to the next free one on its route (friends are walked past). It claims the landing tile when the
  // hop begins, and a hop that has begun is always finished, so a unit is never pulled back: new orders, halts and targets all apply from where it lands.
  hopEnd(u) { return u.hop ? u.hop.pts[u.hop.pts.length - 1] : [u.x, u.y]; },
  claimed(x, y, u) { for (const v of this.units) if (v !== u && v.hop) { const e = this.hopEnd(v); if (e[0] === x && e[1] === y) return true; } return false; },      // is another unit about to land here?
  cutPath(u) {                                                                       // drop the rest of the route, keeping a step already under way
    const h = u.hop; if (!h) { u.path = []; u.prog = 0; u.gx = u.gy = 0; return; }
    for (let i = 0; i < h.pts.length - 1; i++) { const [x, y] = h.pts[i]; if (h.cum[i] >= u.prog && !this.grid[x][y] && !this.claimed(x, y, u)) { h.pts.length = h.cum.length = i + 1; h.need = h.cum[i]; break; } }      // a long step past friends ends at the first free tile
    u.path = h.pts.slice();
  },
  dropHop(u) { u.hop = null; u.path = []; u.prog = u.wait = 0; u.gx = u.gy = 0; },                       // the unit was moved by something else (a retreat, an advance): the step is void
  rtPath(u, isGoal, hx, hy, exact) {                                                 // cheapest route to a free goal tile; if there is none, to the reachable tile closest to (hx, hy). exact: a tile a friend still stands on will do
    const [sx, sy] = this.hopEnd(u), best = grid2(BIG), from = grid2(null), pq = new PQ((a, b) => a[2] < b[2]); best[sx][sy] = 0; pq.push([sx, sy, 0]);
    let end = null, near = [sx, sy], nd = cheb(sx, sy, hx, hy), nc = 0;
    while (pq.size) {
      const c = pq.pop(), x = c[0], y = c[1]; if (c[2] > best[x][y]) continue;
      const here = this.grid[x][y];
      if (!here || here === u || (x === sx && y === sy) || (exact && here.side === u.side)) { if (isGoal(x, y) && (exact || !this.claimed(x, y, u))) { end = [x, y]; break; } const d = cheb(x, y, hx, hy); if (d < nd || d === nd && c[2] < nc) { nd = d; near = [x, y]; nc = c[2]; } }
      for (let k = 0; k < 8; k++) {
        const nx = x + DX8[k], ny = y + DY8[k]; if (!inb(nx, ny) || !this.ter[nx][ny].passable) continue;
        const o = this.grid[nx][ny]; if (o && o.side !== u.side) continue;
        const cost = c[2] + this.tcost(u, this.ter[nx][ny]) * (DX8[k] && DY8[k] ? 1.4142 : 1) + (o && o !== u ? 0.4 : 0) + (this.zoc(nx, ny, u.side) ? 0.7 : 0);
        if (cost < best[nx][ny]) { best[nx][ny] = cost; from[nx][ny] = c; pq.push([nx, ny, cost]); }
      }
    }
    const path = []; let p = end || near;
    while (p && (p[0] !== sx || p[1] !== sy)) { path.push([p[0], p[1]]); p = from[p[0]][p[1]]; }
    return path.reverse();
  },
  setPath(u, path) { u.path = u.hop ? u.hop.pts.concat(path) : path; u.wait = 0; },      // the new route follows on from the step under way
  orderMove(u, x, y, then) {
    if (!u || u.dead) return false;
    this.setPath(u, this.rtPath(u, (a, b) => a === x && b === y, x, y, true)); u.ord = { x, y, then: then || null }; u.halt = 0; u.repath = 0.5;      // (a new order is obeyed at once)
    const e = this.hopEnd(u); if (!u.path.length && e[0] === x && e[1] === y) this.rtArrive(u);
    return true;
  },
  orderAttack(u, t) { if (!u || u.dead) return false; if (u.t.noAtk) return this.orderMove(u, t.x, t.y); u.ord = { tgt: t, lx: t.x, ly: t.y }; u.repath = 0; return true; },
  orderStop(u) { u.ord = null; this.cutPath(u); },
  rtLine(dt) {                                                                       // Breakthrough in Rapid: the Line must be held without a break, and the defender wins when the clock runs out
    const bt = this.bt; if (!bt || this.winner >= 0) return;
    const a = bt.att, L = this.lineHold(), who = this.duo ? SIDE_NAME[a] : a === P ? 'You' : 'The enemy', pc = Math.round(100 * L.f);
    if (this.btHolds(L)) {
      if (!bt.hold) { this.say(who + (a === P && !this.duo ? ' hold ' : ' holds ') + pc + '% of the Line. Holding it for ' + RT_BT_HOLD + ' seconds wins.'); this.addFx(0, (bt.x0 + bt.x1) / 2 + .5, 1.5, 0, 0, 'LINE HELD ' + pc + '%', SIDE_COL[a], 90); }
      bt.hold = (bt.hold || 0) + dt;
      if (bt.hold >= RT_BT_HOLD) { this.winner = a; this.endReason = who + ' held the Line for ' + RT_BT_HOLD + ' seconds.'; this.say(this.endReason); return; }
    } else if (bt.hold) { bt.hold = 0; this.say(who + ' lost the grip on the Line (' + pc + '%).'); }
    if (this.time >= RT_BT_ROUNDS * BEAT) { const df = 1 - a; this.winner = df; this.endReason = (df === P ? 'You' : 'The enemy') + ' held out until the clock ran out.'; this.say(this.endReason); }
  },
  resume(u, dt) {                                                                    // a destination not yet reached (a fight, a retreat or a blocked road): set off again
    const o = u.ord; if (u.x === o.x && u.y === o.y) { if (!o.then) u.ord = null; return; }
    u.repath -= dt; if (u.repath > 0) return; u.repath = 0.5;
    this.setPath(u, this.rtPath(u, (a, b) => a === o.x && b === o.y, o.x, o.y, true));
  },
  rtArrive(u) { const o = u.ord; this.cutPath(u); if (o && o.tgt) return; const e = this.hopEnd(u); u.ord = o && o.then ? { x: e[0], y: e[1], then: o.then } : null; },
  rtDo(u, then) {
    this.sync();
    if (then.k === 'build') this.buildStruct(u, then.key); else if (then.k === 'heal') this.heal(u); else if (then.k === 'repair') this.repair(u);
    else if (then.k === 'sabo' && this.sabotageTargets(u).indexOf(then.n) >= 0) this.sabotage(u, then.n);
  },
  rtStep(u, dt) {
    if (u.hop && (u.x !== u.hop.x0 || u.y !== u.hop.y0)) { this.dropHop(u); return false; }
    if (!u.hop && !(u.hop = this.nextHop(u, dt))) return false;
    u.prog += dt; u.settle = BEAT * 0.35;
    if (u.prog < u.hop.need) { this.hopPos(u); return false; }
    return this.land(u, dt);
  },
  hopTo(u, hop, x, y) {                                                              // lengthen a hop by one tile
    const [ax, ay] = hop.pts.length ? hop.pts[hop.pts.length - 1] : [hop.x0, hop.y0]; hop.need += this.stepTime(u, ax, ay, x, y); hop.pts.push([x, y]); hop.cum.push(hop.need);
  },
  hopPos(u) {                                                                        // where on the way a hopping unit is, following the corners of its route
    const h = u.hop, t = Math.min(u.prog, h.need); let i = 0; while (i < h.cum.length - 1 && h.cum[i] < t) i++;
    const [ax, ay] = i ? h.pts[i - 1] : [h.x0, h.y0], [bx, by] = h.pts[i], t0 = i ? h.cum[i - 1] : 0, f = clamp((t - t0) / Math.max(1e-6, h.cum[i] - t0), 0, 1);
    u.gx = ax + (bx - ax) * f - u.x; u.gy = ay + (by - ay) * f - u.y;
  },
  nextHop(u, dt) {                                                                   // the next step of the route, or null while the unit has to wait (or has arrived)
    let k = -1;
    for (let i = 0; i < u.path.length && i < 4; i++) {
      const [x, y] = u.path[i], o = this.grid[x][y];
      if (o && o.side !== u.side) { this.cutPath(u); u.repath = 0; return null; }    // an enemy is in the way: look for a way round
      const marching = o && o !== u && o.path.length && o.train <= 0;
      if ((!o || o === u || o.hop || (marching && u.wait > 0.5)) && !this.claimed(x, y, u)) { k = i; break; }      // free, or being left: a column moves off together
      if (marching && !o.hop && u.wait < 0.15) { u.wait += dt; return null; }        // give a friend that is setting off a moment, rather than walking over it
    }
    if (k < 0) {
      u.wait += dt;
      if (u.path.length <= 4 && u.wait > 0.5) this.reroute(u); else if (u.wait > 3) { u.wait = 0; this.cutPath(u); }
      return null;
    }
    const hop = { x0: u.x, y0: u.y, pts: [], cum: [], need: 0 }; for (let i = 0; i <= k; i++) this.hopTo(u, hop, u.path[i][0], u.path[i][1]);
    u.wait = 0; return hop;
  },
  freeNear(u, x, y, r) {                                                             // the closest tile to (x, y) that nobody stands on, is landing on or is marching to
    let best = null, bd = 1e9;
    for (let a = x - r; a <= x + r; a++) for (let b = y - r; b <= y + r; b++) {
      if (!inb(a, b) || !this.ter[a][b].passable || (this.grid[a][b] && this.grid[a][b] !== u) || this.claimed(a, b, u)) continue;
      const d = Math.hypot(a - x, b - y) + 0.05 * Math.hypot(a - u.x, b - u.y); if (d >= bd || this.units.some(v => v !== u && v.side === u.side && v.ord && v.ord.x === a && v.ord.y === b)) continue;
      bd = d; best = [a, b];
    }
    return best;
  },
  reroute(u) {                                                                       // the destination has been taken by somebody who is staying: settle beside it
    u.wait = 0; const o = u.ord; if (o && o.tgt) { u.repath = 0; this.cutPath(u); return; }
    const t = o && this.freeNear(u, o.x, o.y, 5); if (!t) { this.rtArrive(u); return; }
    o.x = t[0]; o.y = t[1]; this.setPath(u, this.rtPath(u, (a, b) => a === t[0] && b === t[1], t[0], t[1], true)); if (!u.path.length) this.rtArrive(u);
  },
  land(u, dt) {
    const h = u.hop, [x, y] = this.hopEnd(u), o = this.grid[x][y];
    if (o && o !== u) {                                                              // the tile is not free yet
      h.stuck = (h.stuck || 0) + dt; u.prog = h.need; this.hopPos(u);
      const ring = [u]; let v = o; while (v && v !== u && v.side === u.side && v.hop && v.prog >= v.hop.need - 1e-9 && !ring.includes(v)) { ring.push(v); const e = this.hopEnd(v); v = this.grid[e[0]][e[1]]; }
      if (v === u) {                                                                 // units waiting for each other's tiles (two changing places, say) all step at once
        const to = ring.map(w => this.hopEnd(w)); for (const w of ring) this.grid[w.x][w.y] = null;
        ring.forEach((w, i) => { w.x = to[i][0]; w.y = to[i][1]; this.grid[w.x][w.y] = w; });
        for (const w of ring) { const n = w.hop.pts.length; w.hop = null; w.path.splice(0, n); w.prog = 0; w.gx = w.gy = 0; w.entr = 0; w.still = 0; this.relocate(w, w.x, w.y); if (!w.path.length) this.rtArrive(w); }
        this.contestCheck(); return true;
      }
      if (o.side === u.side && (o.hop || (o.path.length && o.train <= 0)) && h.stuck < 1.5) return false;      // it is on its way out
      const free = (a, b) => inb(a, b) && this.ter[a][b].passable && !this.grid[a][b] && !this.claimed(a, b, u), n = h.pts.length;
      for (let i = n; i < u.path.length && i < n + 3; i++) {                           // carry on past it along the route...
        const [a, b] = u.path[i]; if (this.grid[a][b] && this.grid[a][b].side !== u.side) break;
        if (free(a, b)) { for (let j = n; j <= i; j++) this.hopTo(u, h, u.path[j][0], u.path[j][1]); h.stuck = 0; return false; }
      }
      const want = u.ord && !u.ord.tgt ? u.ord : { x, y }; let best = null, bd = 1e9;      // ...or step aside to the best free neighbour
      for (let k = 0; k < 8; k++) { const a = x + DX8[k], b = y + DY8[k]; if (!free(a, b)) continue; const d = Math.hypot(a - want.x, b - want.y) + 0.3 * Math.hypot(a - u.x, b - u.y); if (d < bd) { bd = d; best = [a, b]; } }
      if (best) { this.hopTo(u, h, best[0], best[1]); u.path = h.pts.slice(); h.stuck = 0; h.aside = true; }
      else if (h.stuck > 1) {                                                        // boxed in: walk on to the closest free tile a little further off (never back the way it came in a jump)
        const t = this.freeNear(u, x, y, 6); if (t) { const more = this.rtPath(u, (p2, q2) => p2 === t[0] && q2 === t[1], t[0], t[1]); for (const [a, b] of more) this.hopTo(u, h, a, b); u.path = h.pts.slice(); h.stuck = 0; h.aside = true; }
      }
      return false;
    }
    const n = h.pts.length; u.hop = null; u.prog = Math.min(u.prog - h.need, dt); u.gx = u.gy = 0; u.path.splice(0, n);
    u.entr = 0; u.still = 0; this.relocate(u, x, y); this.contestCheck();
    if (!u.path.length) {
      const o = u.ord, short = o && !o.tgt && (u.x !== o.x || u.y !== o.y);          // only getting there (or a new order) ends a march
      if (!short) this.rtArrive(u); else if (h.aside) this.reroute(u); else u.repath = 0;
    }
    return true;
  },
  foeInRange(u) { return this.units.some(f => f.side !== u.side && !f.dead && this.inRange(u, u.x, u.y, f.x, f.y)); },
  rtFire(u) {
    if (u.dead || u.train > 0 || u.act > 0 || u.t.noAtk || u.hop) return false;      // (a unit finishes its step before it fires)
    const ordered = u.ord && u.ord.tgt && !u.ord.tgt.dead ? u.ord.tgt : null;
    if (u.t.stat && (u.path.length || u.settle > 0)) return false;
    u.moved = false; u.attacked = u.fresh = false; if (u.t.reload) u.cd = 0;
    let best = null, bv = -1e9;
    for (const f of this.units) {
      if (f.side === u.side || !this.canAttack(u, f)) continue;
      const e = this.est(u, u.x, u.y, f); let v = e[0] * Bot.val(f.t) - e[1] * Bot.val(u.t) * 0.5 + (e[0] >= f.hp ? 15 : 0);
      if (f === ordered) v += 1000; else if (f === u.hint) v += 8; else if (u.t.range <= 1 && e[1] > e[0] * 1.5 && u.side === P && !this.allBots) continue;      // your units do not start a fight they would clearly lose (order it to force it)
      if (v > bv) { bv = v; best = f; }
    }
    if (!best) return false;
    const ax = u.x, ay = u.y, bx = best.x, by = best.y, entr = u.entr;
    this.attack(u, best);
    if (u.dead) return true;
    if (!ordered) u.entr = entr >> 1;                                                  // returning fire from where it stands costs only half the dig-in
    u.act = BEAT * (u.t.reload || 1); if (u.t.reload) u.cd = u.act; u.attacked = true; u.still = 0;
    if (u.x !== ax || u.y !== ay) this.dropHop(u);                                     // (a destination survives the fight: the march picks it up again)
    if (u.ord && !u.ord.tgt) u.halt = RT_FIRE_PAUSE;                                   // a marching unit stands for the shot, then carries on
    if (!best.dead && (best.x !== bx || best.y !== by)) { this.dropHop(best); if (best.ord && !best.ord.tgt) best.halt = RT_FIRE_PAUSE; }
    return true;
  },
  rtBeat() {                                                                          // the beat counter: it times the weather, the paratrooper unlock and the bots' habits
    this.round++;
    if (this.round % 3 === 1) { const r = this.rnd(), w = r < 0.55 ? WX.CLEAR : r < 0.8 ? WX.RAIN : WX.SNOW; if (w !== this.wx) this.say('Weather: ' + w.label); this.wx = w; }
    if (this.bt) this.btReinforce(this.bt.att);
  },
  // Auto-spawn (Rapid): a city or HQ keeps recruiting one kind of unit, at most one every AUTO_EVERY[0] seconds, paying the normal price
  autoCity(n, s) { return !!n && n.owner === s && (n.t === NT.HQ || n.t === NT.CITY); },
  setAuto(s, n, t, left, every) {
    if (!this.rt || !this.autoCity(n, s)) return false;
    n.auto = { t: t.o, left: left > 0 ? left : -1, every: Math.max(AUTO_EVERY[0], every || 0) }; n.aw = Math.max(n.aw || 0, AUTO_START);      // the wait belongs to the city, so re-ordering cannot hurry it
    return true;
  },
  autoTile(s, n, open) {                                                             // the free spawn tile closest to the city, or null
    let best = null, bd = 1e9;
    for (let x = n.x - 2; x <= n.x + 2; x++) for (let y = n.y - 2; y <= n.y + 2; y++)
      if (inb(x, y) && open[x][y] && !this.claimed(x, y)) { const d = Math.hypot(x - n.x, y - n.y) || 9; if (d < bd) { bd = d; best = [x, y]; } }      // (the city itself only as a last resort, so it stays in view)
    return best;
  },
  autoWhy(s, n) {                                                                    // why a due unit has not appeared yet ('' if nothing stands in the way)
    const t = UT_ALL[n.auto.t];
    if (this.ind[s] < t.ind || this.man[s] < t.man) return 'waiting for resources';
    if (!this.sup[s][n.x][n.y]) return 'cut off from supply';
    return this.autoTile(s, n, this.spawnTiles(s)) ? '' : 'no room to spawn';
  },
  autoSpawn(dt) {
    for (const n of this.nodes) {
      if (n.aw > 0) n.aw = Math.max(0, n.aw - dt);
      const a = n.auto; if (!a || n.aw > 0 || n.owner < 0 || !this.alive[n.owner]) continue;
      const s = n.owner, t = UT_ALL[a.t]; if (this.ind[s] < t.ind || this.man[s] < t.man) continue;
      const at = this.autoTile(s, n, this.spawnTiles(s)); if (!at || !this.build(s, t, at[0], at[1])) continue;
      n.aw = a.every; if (a.left > 0 && --a.left === 0) { n.auto = null; this.say(this.sn(s) + ' auto-spawn finished: ' + t.label + '.'); }
    }
  },
  rtTick(dt) {
    if (this.winner >= 0) return;
    this.time += dt; this.beatAcc += dt;
    for (let s = 0; s < this.ns; s++) {
      if (!this.alive[s]) continue;
      const inc = this.income(s), fast = this.nodes.some(n => n.owner === s && n.t === NT.RADAR && this.sup[s][n.x][n.y]) ? 2 : 1;
      this.ind[s] = Math.max(0, this.ind[s] + inc[0] * RT_ECO * dt / BEAT); this.man[s] += inc[1] * RT_ECO * dt / BEAT;
      this.airCd[s] = Math.max(0, this.airCd[s] - dt * fast); this.paraCd[s] = Math.max(0, this.paraCd[s] - dt * fast); this.exch[s] = Math.max(0, this.exch[s] - dt * EXCH_MAX / BEAT);
    }
    let changed = false, seen = null;
    for (const u of this.units.slice()) {
      if (u.dead || this.winner >= 0) continue;
      u.act = Math.max(0, u.act - dt); u.train = Math.max(0, u.train - dt); u.settle = Math.max(0, u.settle - dt); if (u.cd > 0) u.cd = Math.max(0, u.cd - dt);
      const s = u.side, su = this.sup[s][u.x][u.y];
      if (!su) { u.entr = 0; u.still = 0; u.hp -= Math.max(3, 7 - 2 * this.tech[s][2]) * dt / BEAT; if (u.hp <= 0) { this.kill(u, 'surrenders, encircled'); changed = true; continue; } }
      else if (!u.path.length && u.act <= 0 && u.train <= 0) { u.still += dt; if (u.still >= BEAT) { u.still = 0; u.entr = Math.min(this.entrMax(s), u.entr + 1); } }
      if (u.ord && u.ord.tgt) {
        const t = u.ord.tgt;
        if (this.fog && (this.online || (!this.duo && s === P)) && !t.dead) {                              // Fog of War: a hunt that loses sight of its prey marches to where it was last seen
          seen = this.online ? this.visible(s) : seen || this.visible(P);
          if (seen[t.x][t.y]) { u.ord.lx = t.x; u.ord.ly = t.y; } else { this.orderMove(u, u.ord.lx, u.ord.ly); }
        }
        if (!u.ord || !u.ord.tgt) { /* now a march */ }
        else if (t.dead) { u.ord = null; this.cutPath(u); }
        else if (this.inRange(u, u.x, u.y, t.x, t.y)) { if (u.path.length) this.cutPath(u); }
        else { u.repath -= dt; if (u.repath <= 0 || !u.path.length) { u.repath = 1; this.setPath(u, this.rtPath(u, (a, b) => this.inRange(u, a, b, t.x, t.y), t.x, t.y)); } }
      }
      if (u.halt > 0) u.halt -= dt;
      else {
        if (u.ord && !u.ord.tgt && !u.path.length && !u.hop && u.train <= 0) this.resume(u, dt);
        if (u.path.length && u.train <= 0 && this.rtStep(u, dt)) changed = true;
      }
      const o = u.ord; if (o && o.then && !u.path.length && u.act <= 0 && u.train <= 0) { u.ord = null; this.rtDo(u, o.then); changed = true; }
    }
    this.autoSpawn(dt);
    for (const n of this.nodes) {
      if (n.contest > 0) {                                                            // a fortified city falls after its attacker has held it for 'fort' beats
        const o = this.grid[n.x][n.y]; n.ct = (n.ct || 0) + dt;
        if (o && o.side === n.cBy && n.ct >= BEAT) { n.ct = 0; if (--n.contest <= 0) { this.captureNode(n, o); changed = true; } }
      }
      if (n.t === NT.HOSPITAL && n.owner >= 0 && this.sup[n.owner][n.x][n.y]) for (const u of this.units) if (u.side === n.owner && u.hp < 100 && cheb(u.x, u.y, n.x, n.y) <= 2) u.hp = Math.min(100, u.hp + NT.HOSPITAL.heal * dt / BEAT);
    }
    while (this.beatAcc >= BEAT) { this.beatAcc -= BEAT; this.rtBeat(); }
    this.supT = (this.supT || 0) + dt; if (changed || this.supT >= 0.5) { this.supT = 0; this.recompute(); }
    this.sync();
    for (const u of this.units.slice()) if (this.winner < 0) this.rtFire(u);
    this.sync(); this.contestCheck(); this.checkConvoy(); this.checkElim(); this.rtLine(dt);
  },
});

// ------------------------------------------------------------------ bot AI
// How good the row buff is against the column buff (-1..1, antisymmetric). Order: Standard, Aggressive, Defensive, Industrial, Mobile, Airborne, Pioneer.
const BUFF_VS = (() => {
  const m = Array.from({ length: 7 }, () => new Array(7).fill(0)), set = (a, b, v) => { m[a][b] = v; m[b][a] = -v; };
  set(1, 0, .15); set(2, 0, .05); set(3, 0, .1); set(4, 0, .1); set(5, 0, .1); set(6, 0, .05);          // every buff beats Standard a little
  set(1, 2, -.35); set(1, 3, .3); set(1, 4, .05); set(1, 5, .2); set(1, 6, .3);                          // Aggressive crushes the soft economies, breaks on Defensive
  set(2, 3, -.3); set(2, 4, .1); set(2, 5, -.25); set(2, 6, .2);                                         // Defensive loses to a bigger economy and to the air
  set(3, 4, -.25); set(3, 5, .1); set(3, 6, .1);                                                         // Industrial is out-manoeuvred by Mobile
  set(4, 5, -.1); set(4, 6, .25); set(5, 6, .15);
  return m;
})();
// Carry the Convoy, hunter side: how hard each difficulty is drawn to the truck [map pull], and what a hit on it is worth [flat, extra for a kill, per damage point]
const CONV_PULL = [-2, -7, -13], CONV_HIT = [[25, 60, 0], [45, 120, .4], [70, 200, .9]];
class Bot {
  constructor(g, lvl, side) { this.alert = []; this.paraT = []; this.distPara = null; this.g = g; this.lvl = lvl; this.me = side; this.hqx = -1; this.hqy = -1; this.riskW = [0.5, 0.9, 0.9][lvl]; this.caution = [0, 0.6, 0.6][lvl]; this.SIMW = 1.0; this.focus = -1; this.st = this.style(); }
  foes() { return this.g.units.filter(u => u.side !== this.me); }
  foeSides() { return this.g.others(this.me); }
  static val(t) { return (t.ind + t.man * 0.6) / 14.0; }
  own(x, y) { return this.g.own(this.me, x, y); }
  // ---- buffs. The bot reads its own buff and every rival's buff, and turns them into a handful of strategy weights (all 0 for a Standard-vs-Standard game).
  style() {
    const g = this.g, me = this.me, k = g.bf(me).k, st = { aggr: 0, fort: 0, air: 0, para: 0, eco: 0, aa: 0, build: 0, siege: 0, cdo: 0, rush: 0, guard: 0, tech: [1, 1, 1] };
    if (k === 'aggr') { st.aggr = 1; st.tech = [2.5, .6, 1]; } else if (k === 'def') { st.fort = 1; st.siege += .3; st.tech = [.7, 2.5, 1]; } else if (k === 'ind') { st.eco = 1; st.tech = [1.4, 1.4, 1.2]; }
    else if (k === 'mob') { st.guard = .5; st.tech = [1, .8, 2.5]; st.cdo += .5; } else if (k === 'air') { st.air = 1; st.para = 1; st.tech = [1.2, 1, .8]; } else if (k === 'eng') { st.build = 1; st.fort = .5; st.tech = [1, 1.2, 1.3]; }
    for (const f of this.foeSides()) {                                                // what the rivals brought: answer it
      const fk = g.bf(f).k;
      if (fk === 'aggr') { st.fort += .6; st.guard += .4; st.tech[1] += .8; } else if (fk === 'def') { st.siege += 1; st.air += .5; st.tech[0] += .8; st.aggr += .2; }
      else if (fk === 'ind') { st.rush += 1; st.aggr += .3; } else if (fk === 'mob') { st.guard += 1; st.build += .5; st.tech[2] += .8; } else if (fk === 'air') { st.aa += 1; st.guard += .6; } else if (fk === 'eng') { st.cdo += 1; st.siege += .4; }
      if (g.airUsed[f] > 0 && fk !== 'air') st.aa += .5;                              // a rival that already bombs us makes anti-air worth having
    }
    return st;
  }
  // pick a buff for a side that has to choose for itself. Easy: at random. Medium: what suits the map. Hard / Impossible: the best answer to the buffs the rivals chose (plus the map). Impossible weighs the answer more heavily and never repeats a pick that is already beaten.
  static pickBuff(g, side, lvl) {
    if (lvl === 0) return 1 + Math.floor(g.rnd() * (BUFFS.length - 1));
    let water = 0, rough = 0, open = 0, tot = 0;
    const [cx, cy] = g.cen(), R = Math.min(W, H) / 2 - 1;
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) { if (g.ns === 3 && Math.hypot(x - cx, y - cy) > R) continue; const t = g.ter[x][y]; tot++; if (t === TERR.WATER || t === TERR.MOUNTAIN) water++; else if (t === TERR.FOREST || t === TERR.HILL || t === TERR.SWAMP) rough++; else open++; }
    water /= tot; rough /= tot; open /= tot; let rich = 0; for (const n of g.nodes) if (n.t === NT.CITY || n.t === NT.FACTORY || n.t === NT.MINE) rich++;
    const sc = new Array(BUFFS.length).fill(0);
    sc[5] += (water - .16) * 2; sc[4] += (open - .55) * 0.9; sc[2] += (rough - .3) * 1.4; sc[3] += (rich - 14) * .02; sc[1] += (open - .55) * .5; sc[6] += (rich - 14) * -.01 + .02;
    const w = lvl === 1 ? .35 : lvl === 2 ? 1 : 1.4;
    for (const f of g.others(side)) if (g.buff[f] >= 0) for (let a = 0; a < BUFFS.length; a++) sc[a] += w * BUFF_VS[a][g.buff[f]] / Math.max(1, g.others(side).length) * (lvl === 1 ? .6 : 1);
    for (let a = 1; a < BUFFS.length; a++) sc[a] += g.rnd() * (lvl === 1 ? .8 : lvl === 2 ? .3 : .12);
    for (const f of g.others(side)) if (g.buff[f] > 0) sc[g.buff[f]] -= lvl === 1 ? .1 : .35;      // two rivals with the same buff are a waste: spread out
    sc[0] -= 1;                                                                       // Standard is never the best answer
    let b = 1; for (let a = 2; a < BUFFS.length; a++) if (sc[a] > sc[b]) b = a; return b;
  }
  prepare() {
    const g = this.g, me = this.me, o = [], h = []; this.st = this.style();
    if (this.lvl >= 1 && g.ns > 2) {                                                  // three-way game: lean on the rival that is ahead (the one most likely to win), unless someone is at the gates
      let bs = -1e9; this.focus = -1; for (const f of this.foeSides()) { const e = g.evaluate(f).raw; if (e > bs) { bs = e; this.focus = f; } }
    } else this.focus = -1;
    const bt = g.bt, btDef = bt && bt.att !== me;                                      // Breakthrough: the defender stands on the Line, the attacker goes for it
    for (const n of g.nodes) {
      if (n.owner !== me && (!btDef || g.onLine(n.x, n.y))) o.push([n.x, n.y, n.t === NT.HQ ? 0 : (n.t === NT.DEPOT || n.t === NT.BUNKER || n.t === NT.HOSPITAL || n.t === NT.RADAR) ? 4 : 0]);
      if (n.owner === me && (n.t === NT.HQ || n.t === NT.CITY)) h.push([n.x, n.y, 0]);
    }
    for (const u of g.units) if (u.side !== me && (!btDef || Math.min(Math.abs(u.x - bt.x0), Math.abs(u.x - bt.x1)) <= 9 || g.onLine(u.x, u.y))) o.push([u.x, u.y, (this.lvl === 0 ? 0 : 3) - (u.side === this.focus ? 1.5 : 0)]);
    if (bt) for (const p of g.lineTiles()) { if (btDef) o.push([p[0], p[1], -2]); else if (g.dom[me][p[0] * H + p[1]] <= NEUT + 0.4) o.push([p[0], p[1], -4]); }
    this.distDest = this.distCv = null;                                                // Carry the Convoy: escort it to the flag, or hunt it down
    if (g.conv) { const cu = g.convoyUnit(); if (cu && cu.side === me) { this.distDest = g.distMap([[g.conv.dest[0], g.conv.dest[1], 0]]); this.distCv = g.distMap([[cu.x, cu.y, 0]]); } else if (cu) o.push([cu.x, cu.y, CONV_PULL[Math.min(this.lvl, 2)]]); }
    this.distObj = g.distMap(o); this.distHome = g.distMap(h); this.distDef = null;
    const hq = g.hqOf(me); if (hq) { this.hqx = hq.x; this.hqy = hq.y; } else if (g.conv && g.conv.home) { this.hqx = g.conv.home[0]; this.hqy = g.conv.home[1]; }      // the ambushers' old HQ is a plain city now, but it is still home
    this.alert = []; this.paraT = []; this.distPara = null;                                  // Medium / Hard: enemies threatening the HQ; Hard: infiltrators next to my cities and factories
    const ar = 6 + (this.st.guard > 1 ? 1 : 0);
    if (this.lvl >= 1) for (const f of this.foes()) if (cheb(f.x, f.y, this.hqx, this.hqy) <= ar) this.alert.push(f);
    if (this.lvl >= 2) for (const f of this.foes()) {
      if (g.sup[f.side][f.x][f.y] || this.own(f.x, f.y) + f.t.infl * (0.35 + 0.65 * f.hp / 100) * 1.22 < 1.5) continue;     // only real infiltrators: cut off from their own supply AND standing deep on ground that is mine without them
      for (const n of g.nodes) if (n.owner === me && (n.t === NT.CITY || n.t === NT.FACTORY) && cheb(n.x, n.y, f.x, f.y) <= 4) { this.paraT.push(f); break; }
    }
    if (this.paraT.length) this.distPara = g.distMap(this.paraT.map(f => [f.x, f.y, -8]));
    const d = [];
    for (const u of g.units) if (u.side !== me && cheb(u.x, u.y, this.hqx, this.hqy) <= 9) d.push([u.x, u.y, -10]);
    if (this.lvl >= 1 && d.length) this.distDef = g.distMap(d);
  }
  techPick(reserveFn) {                                                               // which research to buy: the buff says what is worth it, cheaper levels first
    const g = this.g, me = this.me; let best = -1, bs = -1e9;
    for (let k = 0; k < 3; k++) {
      if (g.tech[me][k] >= g.techCap(me, k)) continue;
      const s = this.st.tech[k] - 0.9 * g.tech[me][k] + (this.lvl === 1 ? Math.random() * .6 : 0);
      if (s > bs && g.ind[me] >= g.techCost(me, k) + reserveFn) { bs = s; best = k; }
    }
    return best;
  }
  economy() {
    const g = this.g, me = this.me, lvl = this.lvl, st = this.st;
    this.prepare();
    const alarm = lvl >= 1 && this.alert.length > 0;                                          // the HQ is under threat: defending it comes before everything else
    const ac = g.airCost(me);
    if (lvl >= 1 && g.airCd[me] === 0 && g.ind[me] >= ac && (alarm || this.paraT.length)) {
      const tl = alarm ? this.alert : this.paraT; let bt = null, bv = -1;
      for (const f of tl) { const v = f.t.atk * hpf(f.hp) * 10 * g.airCover(f.side, f.x, f.y) - cheb(f.x, f.y, this.hqx, this.hqy); if (v > bv) { bv = v; bt = f; } }
      if (bt) g.airStrike(me, bt.x, bt.y);
    }
    if (lvl >= 1 && !alarm) {
      const k = this.techPick(g.count(me) < 9 ? 40 : 14 - (st.eco ? 6 : 0));
      if (k >= 0) g.research(me, k);
    }
    if (lvl >= 1 && !alarm) {                                                       // fortify the exposed city nearest the enemy, when there is spare industry
      let bn = null, bd = 99; const fs0 = this.foes();
      for (const n of g.nodes) if (n.t === NT.CITY && n.owner === me && !g.fortReason(me, n)) {
        let d = 99; for (const f of fs0) d = Math.min(d, cheb(n.x, n.y, f.x, f.y));
        if (d <= 9 + (st.fort > 1 ? 2 : 0) && d < bd) { bd = d; bn = n; }
      }
      if (bn && g.ind[me] >= g.fortCost(me, bn.fort) + (st.fort >= 1 ? 22 : 40)) g.fortify(me, bn);                        // only with a comfortable reserve: units come first
    }
    if (lvl >= 1) while (g.man[me] >= (alarm ? 24 : 45) && g.ind[me] < (alarm ? 30 : 22) && g.exchange(me)) { /* surplus manpower -> industry */ }
    const cap = [12, 18, 22][lvl] + (alarm ? 6 : 0) + (g.ns > 2 ? 2 : 0), reserve = alarm || g.count(me) < 8 ? 0 : [0, 6, 6][lvl];
    for (let guard = 0; guard < 6 && g.count(me) < cap; guard++) {
      const t = this.chooseType(reserve); if (!t) break;
      const sp = g.spawnTiles(me), fs = this.foes(); let bx = -1, by = -1, bd = 1e9;
      for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (sp[x][y]) {
        let d = lvl === 0 ? Math.random() : 1e5;
        if (lvl > 0) for (const f of fs) d = Math.min(d, Math.hypot(f.x - x, f.y - y));
        if (t === UT.AA || t === UT.ENG) d = Math.hypot(x - this.hqx, y - this.hqy);   // support units spawn near home
        if (d < bd) { bd = d; bx = x; by = y; }
      }
      if (bx < 0) break;
      g.build(me, t, bx, by);
    }
    if (lvl >= 1 && !alarm) this.para();
    if (lvl >= 1 && g.airCd[me] === 0 && g.ind[me] >= ac + (lvl === 2 ? 0 : 8)) {
      let best = null, bs = (lvl === 2 ? 16 : 24) - 4 * st.air;
      for (const f of this.foes()) {
        const cov = g.airCover(f.side, f.x, f.y) * (f.t.role === 'conv' ? CONV_AIR : 1), dm = g.airDmg(me) * cov;
        let s = Math.min(f.hp, dm) * Bot.val(f.t) + (f.hp <= dm ? 12 : 0);
        for (let k = 0; k < 8; k++) { const nx = f.x + DX8[k], ny = f.y + DY8[k]; if (inb(nx, ny) && g.grid[nx][ny] && g.grid[nx][ny].side === me) s += 4; }
        for (const o of this.foes()) if (o !== f && cheb(o.x, o.y, f.x, f.y) <= 2) s += 3 + Math.min(o.hp, AIR_SPLASH2) * Bot.val(o.t) * 0.3;     // splash value
        if (s > bs) { bs = s; best = f; }
      }
      if (best) g.airStrike(me, best.x, best.y);
    }
  }
  // paratroopers: Medium uses them only now and then against lightly defended cities; Hard also hunts factories and an undefended HQ
  para() {
    const g = this.g, me = this.me, lvl = this.lvl, st = this.st, pc = g.paraCost(me);
    if (g.paraReason(me) || g.count(me) < 6) return;
    if (g.ind[me] < pc[0] + (lvl === 1 ? 30 : 8) - 8 * st.para || g.man[me] < pc[1] + (lvl === 1 ? 6 : 0)) return;      // the front line comes first
    if (lvl === 1 && g.round % 3 !== 0 && !st.para) return;
    const tiles = g.paraTiles(me), fs = this.foes(); let best = null, bs = lvl === 1 ? 12 : 6;
    for (const n of g.nodes) {
      if (n.owner < 0 || n.owner === me || g.grid[n.x][n.y] || g.ter[n.x][n.y].cost > 1) continue;                    // a cut-off trooper has one move point: the target must be on easy ground
      let near = 0, near5 = 0; for (const f of fs) { const d = cheb(n.x, n.y, f.x, f.y); if (d <= 4) near++; if (d <= 5) near5++; }
      let v = n.t === NT.HQ ? 0 : n.t === NT.FACTORY || n.t === NT.MINE ? 16 : n.t === NT.CITY ? 12 : n.t === NT.FARM ? 9 : 6;
      if (n.t === NT.HQ) { if (lvl < 2 || near5 > 0) continue; v = 60; }
      if (lvl === 1 && n.t === NT.DEPOT) continue;
      for (const o of g.units) if (o.side !== me && o.t.role === 'aa' && Math.hypot(o.x - n.x, o.y - n.y) <= 4.35) v -= 8;      // anti-air shoots troopers down
      v -= (lvl === 1 ? 7 : 5) * near + 6 * n.fort;
      if (v <= bs) continue;
      let tx = -1, ty = -1, tf = 99;
      for (let k = 0; k < 8; k++) { const x = n.x + DX8[k], y = n.y + DY8[k]; if (!inb(x, y) || !tiles[x][y]) continue; let c = 0; for (const f of fs) if (cheb(x, y, f.x, f.y) <= 3) c++; if (c < tf) { tf = c; tx = x; ty = y; } }
      if (tx >= 0) { bs = v; best = [tx, ty]; }
    }
    if (best) g.paradrop(me, best[0], best[1]);
  }
  chooseType(reserve) {
    const g = this.g, me = this.me, lvl = this.lvl, st = this.st, cnt = new Array(UTYPES.length).fill(0); let tot = 0, ft = 0;
    for (const u of g.units) { if (u.side === me) { cnt[u.t.o]++; tot++; } else if (u.t === UT.ARMOR) ft++; }
    const tgt = lvl === 0 ? [.55, .15, .15, .15] : lvl === 1 ? [.45, .25, .2, .1] : ft >= 3 ? [.4, .2, .3, .1] : [.4, .3, .2, .1];
    if (lvl === 0) { const x = Math.random(); let a = 0; for (let i = 0; i < 4; i++) { a += tgt[i]; if (x < a) return this.afford(UTYPES[i], reserve) ? UTYPES[i] : null; } }
    const w = new Array(UTYPES.length).fill(0); for (let i = 0; i < 4; i++) w[i] = tgt[i];
    const early = g.round < 3;
    w[4] = early ? 0 : Math.min(.12, .03 + .05 * st.build + (cnt[4] < 1 ? .03 : 0)); if (cnt[4] >= (lvl === 1 ? 1 : 2) + (st.build > 0 ? 1 : 0)) w[4] = 0;
    w[5] = st.aa >= .5 && !early ? Math.min(.14, .05 + .05 * st.aa) : 0; if (cnt[5] >= 2 + (st.aa > 1.2 ? 1 : 0)) w[5] = 0;
    w[6] = early ? 0 : .04 + .05 * st.siege + (lvl >= 2 ? .03 : 0); if (cnt[6] >= 2 + (lvl >= 2 ? 1 : 0)) w[6] = 0;
    w[7] = lvl >= 2 && !early ? .03 + .05 * st.cdo : 0; if (cnt[7] >= 2) w[7] = 0;
    w[8] = lvl >= 2 && !early ? .03 + .07 * st.siege : 0; if (cnt[8] >= 3) w[8] = 0;
    if (st.aggr + st.rush > 0.8) { w[1] *= 1.2; w[8] *= 1.2; }
    if (st.fort >= 1) { w[2] *= 1.25; w[6] *= 1.2; }
    let sum = 0; for (const x of w) sum += x; for (let i = 0; i < w.length; i++) w[i] /= sum || 1;
    let best = null, bd = -9;
    for (let i = 0; i < UTYPES.length; i++) { if (!this.afford(UTYPES[i], reserve)) continue; const d = w[i] - cnt[i] / Math.max(1, tot); if (d > bd) { bd = d; best = UTYPES[i]; } }
    return best;
  }
  afford(t, reserve) { return this.g.ind[this.me] - t.ind >= reserve && this.g.man[this.me] >= t.man; }
  order() {
    const g = this.g, fs = this.foes(), l = g.units.filter(u => u.side === this.me && !u.fresh), key = new Map();
    const cu = g.conv && this.lvl >= 1 ? g.convoyUnit() : null, hunt = cu && cu.side !== this.me;
    for (const u of l) { let d = 99; for (const f of fs) d = Math.min(d, cheb(u.x, u.y, f.x, f.y)); key.set(u, d + (u.t.stat ? -50 : 0) + (u.t.role === 'eng' ? 40 : 0) + (hunt && !u.t.noAtk && cheb(u.x, u.y, cu.x, cu.y) <= u.t.mp + u.t.range + 1 ? -300 : 0) + (cu && u === cu ? 200 : 0)); }
    l.sort((a, b) => key.get(a) - key.get(b));
    return l;
  }
  convScore(u, x, y, fs) {
    const g = this.g; let thr = 0, fr = 0;
    for (const f of fs) { const d = cheb(x, y, f.x, f.y); if (d <= f.t.mp + f.t.range + 1) thr += f.t.atk * hpf(f.hp) / (1 + d); }
    for (const a of g.units) if (a.side === this.me && a !== u && cheb(x, y, a.x, a.y) <= 2) fr++;
    return 7 * (this.distDest[u.x][u.y] - this.distDest[x][y]) - 5 * thr + 1.5 * Math.min(fr, 3) + g.ter[x][y].def * 2 + (g.sup[this.me][x][y] ? 1 : 0);
  }
  cheap(u, x, y, fs, weak) {
    const g = this.g, me = this.me, lvl = this.lvl; let s;
    if (u.t.role === 'conv' && this.distDest) return this.convScore(u, x, y, fs);
    if (lvl === 0) return 3 * (this.distObj[u.x][u.y] - this.distObj[x][y]) + Math.random() * 6;
    if (weak) s = 2.5 * (this.distHome[u.x][u.y] - this.distHome[x][y]) + (g.sup[me][x][y] ? 5 : 0);
    else if (this.alert.length && this.distDef && cheb(u.x, u.y, this.hqx, this.hqy) <= 16) s = 6 * (this.distDef[u.x][u.y] - this.distDef[x][y]);          // HQ under threat: everyone nearby converges on the attackers
    else if (this.distPara && this.distPara[u.x][u.y] < 16) s = 6 * (this.distPara[u.x][u.y] - this.distPara[x][y]);                                      // Hard: hunt infiltrators near my cities and factories
    else if (this.distDef && cheb(u.x, u.y, this.hqx, this.hqy) <= 14) s = 4.5 * (this.distDef[u.x][u.y] - this.distDef[x][y]);
    else s = (u.t.stat ? 2.5 : u.t.role === 'aa' ? 1.8 : 4.0) * (this.distObj[u.x][u.y] - this.distObj[x][y]);
    if (this.distCv) s += 2.5 * (this.distCv[u.x][u.y] - this.distCv[x][y]);                    // escorts stay with the convoy
    const t = g.ter[x][y]; let fd = 99, thr = 0, sp = 0;
    for (const f of fs) { const d = cheb(x, y, f.x, f.y); fd = Math.min(fd, d); if (d <= 3) thr += f.t.atk * hpf(f.hp); }
    for (const a of g.units) if (a.side === me && a !== u && cheb(x, y, a.x, a.y) <= 2) sp += a.t.atk * hpf(a.hp) * 0.7;
    const near = fd <= 4, n = g.nodeAt(x, y);
    if (near) s += (t.def - 1) * 10;
    if (n && n.owner !== me) s += (n.t === NT.HQ ? 60 : 22) + (u.t === UT.COMMANDO ? 12 : 0);
    if (n && n.owner === me && n.t === NT.BUNKER && near) s += 5;
    if (n && n.contest > 0 && n.cBy === me && x === u.x && y === u.y) s += 40;      // keep holding a contested city
    let fr = 0;
    for (let k = 0; k < 8; k++) { const nx = x + DX8[k], ny = y + DY8[k]; if (inb(nx, ny) && g.grid[nx][ny] && g.grid[nx][ny].side === me && g.grid[nx][ny] !== u) fr++; }
    if (near) s += Math.min(fr, 3) * 2.2 - (fr === 0 ? 6 : 0);
    if (u.t.role === 'aa') s += Math.min(sp, 8) * 0.4;                                  // anti-air stays with the army
    s -= this.caution * (1 + 0.5 * this.st.guard) * Math.max(0, thr - sp - u.t.def * hpf(u.hp) * t.def * 0.8) * 0.25;
    if (!g.sup[me][x][y]) s -= lvl === 1 ? 8 : 14;
    if (near && x === u.x && y === u.y) s += 2 + 2 * this.st.fort;                      // a Defensive plan likes to stay dug in
    if (g.bt) {                                                                         // Breakthrough
      if (g.onLine(x, y)) s += me === g.bt.att ? 3 : 4;
      if (me !== g.bt.att && u.t.role !== 'aa') { const att = g.hqOf(g.bt.att), beyond = att.x < g.bt.x0 ? g.bt.x0 - x : x - g.bt.x1; s -= 2.5 * Math.max(0, beyond - 1); }      // the defender does not wander off in front of its Line
    }
    return s;
  }
  attackValue(u, f, e) {
    const g = this.g; let v = e[0] * Bot.val(f.t) - e[1] * Bot.val(u.t) * this.riskW * (1 - 0.25 * this.st.aggr);
    if (e[0] >= f.hp) v += 14 * Bot.val(f.t);
    if (f.t.role === 'conv') { const k = CONV_HIT[Math.min(this.lvl, 2)]; v += k[0] + (e[0] >= f.hp ? k[1] : 0) + k[2] * e[0]; }                              // killing the convoy wins the game
    if (!g.sup[f.side][f.x][f.y]) v += 6;
    if (this.alert.includes(f)) v += 20 + 6 * Bot.val(f.t);                                    // a threat to the HQ: hit it first
    if (this.paraT.includes(f)) v += 16 + 4 * Bot.val(f.t);
    if (f.side === this.focus) v += 3;
    if (u.t.splash) for (let k = 0; k < 8; k++) { const nx = f.x + DX8[k], ny = f.y + DY8[k]; if (inb(nx, ny) && g.grid[nx][ny] && g.grid[nx][ny].side !== this.me && g.grid[nx][ny] !== f) v += e[0] * u.t.splash * Bot.val(g.grid[nx][ny].t) * 0.8; else if (inb(nx, ny) && g.grid[nx][ny] && g.grid[nx][ny].side === this.me) v -= e[0] * u.t.splash * 0.4; }
    if (f.t.role === 'aa' && this.st.air > 0) v += 4;
    const fnode = g.nodeAt(f.x, f.y); if (fnode && fnode.contest > 0 && fnode.cBy === f.side) v += 14;      // dislodge enemies sitting in my fortified cities
    return v;
  }
  metrics() {
    const g = this.g, me = this.me; let fu = 0, mu = 0, tiles = 0;
    for (const u of g.units) { if (u.side !== me && !g.sup[u.side][u.x][u.y]) fu++; if (u.side === me && !g.sup[me][u.x][u.y]) mu++; }
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (g.ter[x][y].passable && this.own(x, y) > 0) tiles++;
    return [fu, mu, tiles];
  }
  canFire(u) { return !u.t.noAtk && !u.attacked && !(u.t.reload && u.cd > 0); }
  // ---- support units: engineers and commandos have their own orders
  engPlan(u) {
    const g = this.g, me = this.me, lvl = this.lvl, st = this.st; if (u.attacked || u.fresh) return null;
    const hurt = g.repairTargets(u); if (hurt.length && hurt.some(o => o.hp < 78) && !g.repairReason(u)) return { x: u.x, y: u.y, cost: 0, repair: true };
    let fd = 99; for (const f of this.foes()) fd = Math.min(fd, cheb(u.x, u.y, f.x, f.y));
    let weakNear = 0; for (const o of g.units) if (o.side === me && o !== u && o.hp < 72 && cheb(o.x, o.y, u.x, u.y) <= 3) weakNear++;
    const pick = key => !g.buildReason(u, key) && g.ind[me] >= g.buildCostFor(u, key) + (key === 'DEPOT' ? 10 : 14);
    if (lvl >= 1 && weakNear >= 2 && fd >= 3 && pick('HOSPITAL') && !g.nodes.some(n => n.owner === me && n.t === NT.HOSPITAL && cheb(n.x, n.y, u.x, u.y) <= 4)) return { x: u.x, y: u.y, cost: 0, build: 'HOSPITAL' };
    if (lvl >= 1 && fd >= 2 && fd <= 5 && g.ter[u.x][u.y].def >= 1.0 && (st.fort > 0 || lvl >= 2) && pick('BUNKER') && !g.nodes.some(n => n.owner === me && n.t === NT.BUNKER && cheb(n.x, n.y, u.x, u.y) <= 3)) return { x: u.x, y: u.y, cost: 0, build: 'BUNKER' };
    let airT = 0; for (const f of this.foeSides()) airT += (g.bf(f).k === 'air' ? 1 : 0) + (g.airUsed[f] > 0 ? 1 : 0);
    if (lvl >= 1 && (airT > 0 || st.air > 0) && fd >= 6 && pick('RADAR') && !g.nodes.some(n => n.owner === me && n.t === NT.RADAR && cheb(n.x, n.y, u.x, u.y) <= 8)) return { x: u.x, y: u.y, cost: 0, build: 'RADAR' };
    if (lvl >= 1 && fd >= 3 && pick('DEPOT')) { let d = 99; for (const n of g.nodes) if (n.owner === me && n.t.range > 0) d = Math.min(d, Math.abs(n.x - u.x) + Math.abs(n.y - u.y)); if (d >= 8) return { x: u.x, y: u.y, cost: 0, build: 'DEPOT' }; }
    if (lvl >= 1 && fd >= 4 && g.sup[me][u.x][u.y]) {                                   // economy structures well behind the line
      const rich = key => !g.buildReason(u, key) && g.ind[me] >= g.buildCostFor(u, key) + 35;
      if (rich('MINE') && g.round >= 4 && g.nodeCount(me, NT.MINE) < 2) return { x: u.x, y: u.y, cost: 0, build: 'MINE' };
      if (rich('FARM') && g.man[me] < 40 && g.round >= 4 && g.nodeCount(me, NT.FARM) < 2) return { x: u.x, y: u.y, cost: 0, build: 'FARM' };
    }
    const cost = g.reach(u); let best = null, bs = -1e9;                                  // otherwise: walk up behind the army, next to wounded friends, never into the enemy's reach
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
      if (cost[x][y] >= BIG) continue; const o = g.grid[x][y]; if (o && o !== u) continue;
      let f2 = 99; for (const f of this.foes()) f2 = Math.min(f2, cheb(x, y, f.x, f.y));
      let s = (f2 >= 4 ? 1.5 : -8 + f2) * 1 + (g.sup[me][x][y] ? 3 : -6) + 1.2 * (this.distObj[u.x][u.y] - this.distObj[x][y]) * (f2 >= 4 ? 1 : 0);
      for (const o2 of g.units) if (o2.side === me && o2 !== u && o2.hp < 90 && cheb(o2.x, o2.y, x, y) <= 1) s += 3 + (100 - o2.hp) / 20;
      if (s > bs) { bs = s; best = { x, y, cost: cost[x][y] }; }
    }
    return best;
  }
  cdoPlan(u) {
    const g = this.g, me = this.me; if (u.cd > 0 || u.attacked || u.fresh) return null;
    const cost = g.reach(u); let best = null, bs = 8;
    for (const n of g.nodes) {
      if (n.owner < 0 || n.owner === me || !(n.t === NT.DEPOT || n.t === NT.BUNKER || n.t === NT.HOSPITAL || n.t === NT.RADAR) || g.grid[n.x][n.y]) continue;
      const v = (n.t === NT.RADAR ? 16 : n.t === NT.HOSPITAL ? 15 : n.t === NT.BUNKER ? 13 : 12) + (g.sup[n.owner][n.x][n.y] ? 4 : 0);
      for (let k = 0; k < 8; k++) {
        const x = n.x + DX8[k], y = n.y + DY8[k]; if (!inb(x, y) || cost[x][y] >= BIG) continue; const o = g.grid[x][y]; if (o && o !== u) continue;
        let thr = 0; for (const f of this.foes()) if (cheb(x, y, f.x, f.y) <= 2) thr += f.t.atk * hpf(f.hp) / 12;
        const sc = v - 3 * thr - cost[x][y] * .6; if (sc > bs) { bs = sc; best = { x, y, cost: cost[x][y], sabo: n }; }
      }
    }
    return best;
  }
  plan(u) {
    const g = this.g, me = this.me, lvl = this.lvl;
    this.prepare();
    const fs = this.foes(); if (!fs.length) return null;
    if (lvl >= 1 && u.t.role === 'eng') { const p = this.engPlan(u); if (p) return p; }
    if (lvl >= 2 && u.t.role === 'cdo') { const p = this.cdoPlan(u); if (p) return p; }
    if (lvl >= 1 && u.t !== UT.ENG && g.ind[me] >= g.buildCostFor(u, 'DEPOT') + 10 && g.sup[me][u.x][u.y] && !g.nodeAt(u.x, u.y) && !u.attacked && u.hp > 40) {
      let d = 99, fd = 99;
      for (const n of g.nodes) if (n.owner === me && n.t.range > 0) d = Math.min(d, Math.abs(n.x - u.x) + Math.abs(n.y - u.y));
      for (const f of fs) fd = Math.min(fd, cheb(u.x, u.y, f.x, f.y));
      if (d >= 9 - (this.st.guard > .8 ? 1 : 0) && fd >= 3 && Math.floor(Math.random() * 3) === 0 && !g.buildReason(u, 'DEPOT')) return { x: u.x, y: u.y, cost: 0, build: 'DEPOT' };
    }
    if (lvl === 0 && u.t.role !== 'conv' && Math.floor(Math.random() * 5) === 0) return null;
    const cost = g.reach(u), weak = lvl >= 1 && u.hp < 35, cands = [], fire = this.canFire(u);
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
      if (cost[x][y] >= BIG) continue;
      const o = g.grid[x][y]; if (o && o !== u) continue;
      const p = { x, y, cost: cost[x][y], target: null, av: 0, depot: false, score: this.cheap(u, x, y, fs, weak) };
      if (fire && !(u.t.stat && (x !== u.x || y !== u.y))) {
        for (const f of fs) {
          if (!g.inRange(u, x, y, f.x, f.y)) continue;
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
    if (lvl === 0) return u.t.role === 'conv' ? cands[Math.floor(Math.random() * Math.min(2, cands.length))] : cands[Math.floor(Math.random() * Math.min(3, cands.length))];
    return cands[0];
  }
  exec(u, p) {
    if (!p || u.dead) return;
    if (p.build) { this.g.buildStruct(u, p.build); return; }
    if (p.heal) { this.g.heal(u); return; }
    if (p.repair) { this.g.repair(u); return; }
    if (p.x !== u.x || p.y !== u.y) this.g.move(u, p.x, p.y, p.cost);
    if (p.sabo && !u.dead) { this.g.sabotage(u, p.sabo); return; }
    if (p.target && !p.target.dead) this.g.attack(u, p.target);
  }
  tryHeal(u) {                                                                      // wounded units that are not in the thick of it rest and get treated
    const g = this.g, me = this.me, lvl = this.lvl;
    if (u.t.role === 'conv') {                                                     // the truck is the whole game for its side: Medium and above patch it up as soon as it is hurt
      if (u.hp >= [60, 76, 86][Math.min(lvl, 2)] || g.healReason(u) || g.man[me] < Math.ceil(g.healAmount(u) / 4)) return false;
      if (lvl >= 2) { let d = 99; for (const f of this.foes()) d = Math.min(d, cheb(u.x, u.y, f.x, f.y) - f.t.mp - f.t.range); if (d <= 0 && u.hp >= 40) return false; }          // Hard: do not park under the guns when it can run instead
      return g.heal(u);
    }
    return false;                                                                     // (the other units are not treated by Easy, Medium or Hard bots: only the convoy truck is)
    if (u.hp >= (lvl === 0 ? 45 : 62) || g.healReason(u)) return false;
    let fd = 99; for (const f of this.foes()) fd = Math.min(fd, cheb(u.x, u.y, f.x, f.y));
    if (fd <= 1 && u.hp >= 30) return false;
    if (g.man[me] < Math.ceil(g.healAmount(u) / 4) + (this.alert.length ? 0 : 6)) return false;
    return g.heal(u);
  }
  playTurn() { this.economy(); for (const u of this.order()) { if (this.g.winner >= 0) return; if (!u.dead && !this.tryHeal(u)) this.exec(u, this.plan(u)); } }
}

// ------------------------------------------------------------------ Impossible bot ("Elite")
// No fixed thresholds (it gets the same +15% income as Hard). Every decision (moves, attacks, recruiting, research, airstrikes, paradrops, fortifying, healing, depots, trading, repairs, structures, sabotage)
// is scored by the same currency: the change in the evaluation model's logit, after temporarily applying the action's expected result, minus the expected
// loss from the enemy's reply. Actions are taken whenever their value is positive, in order of value. How much risk it accepts depends smoothly on how well
// it is doing: gamble when behind, play safe when ahead. The evaluation reads every side's buff (attack, defence, income, tech), and the air-defence and paratrooper
// guards use each rival's real costs and unlock round, so the buffs are part of its picture of the game.
const ELITE_LAMBDA = 0.075, TUNE = (typeof globalThis !== 'undefined' && globalThis.ELITE_TUNE) || {}, tv = (k, d) => (TUNE[k] !== undefined ? TUNE[k] : d);                                                         // logit worth of one infantry-equivalent of material
class Elite extends Bot {
  constructor(g, side) { super(g, 2, side); this.lvl = 3; this.rf = 1; }
  U() { return this.g.evaluate(this.me).raw; }
  rfOf() { return tv('rfBase', 0.4) + tv('rfSlope', 1.2) / (1 + Math.exp(-this.U())); }
  hqNode() { return this.g.hqOf(this.me); }
  myNear(f) { let c = 0; const r = f.t.mp + 1; for (const m of this.g.units) if (m.side !== f.side && m.side === this.me && cheb(f.x, f.y, m.x, m.y) <= r) c++; return c; }
  risk(u) {                                                                         // expected material the enemy can destroy on this unit during its next turn
    const g = this.g; let dmg = 0;
    for (const f of this.foes()) {
      if (f.hp <= 0) continue;
      const reach = f.t.range > 1 ? f.t.range : (f.t.circ ? f.t.mp : f.t.mp) + 1, d = cheb(f.x, f.y, u.x, u.y); if (d > reach) continue;
      dmg += g.est(f, f.x, f.y, u)[0] / (1 + 0.5 * this.myNear(f)) * (d <= 1 ? 1 : 0.85);
    }
    return Bot.val(u.t) * (1 - Math.exp(-dmg / Math.max(10, u.hp)));
  }
  hqDanger() {                                                                      // smooth measure of how easily the enemy walks onto my HQ next turn
    const g = this.g, hq = this.hqNode(); if (!hq) return 0;
    const occ = g.grid[hq.x][hq.y]; let s = 0;
    for (const f of this.foes()) if (f.hp > 0) s += clamp(g.unitMp(f) - cheb(f.x, f.y, hq.x, hq.y) + 1, 0, 1);
    return Math.min(1, s) * (occ && occ.side === this.me ? 0.2 : 1);
  }
  paraGuard() {                                                                     // a rival may drop troopers beside my HQ: keep enough units close enough to kill them before they can capture it
    const g = this.g, hq = this.hqNode(); if (!hq) return 0; let ready = 0;
    for (const f of this.foeSides()) {
      const pc = g.paraCost(f), r = g.round >= g.paraRound(f) - 1 && g.paraCd[f] <= 1 ? 1 / (1 + Math.exp(-(g.ind[f] + g.income(f)[0] - pc[0]) / 4)) * (g.man[f] + g.income(f)[1] >= pc[1] ? 1 : 0.3) : 0;
      ready = Math.max(ready, r);
    }
    if (ready < 0.02) return 0;
    let d = 0; for (const u of g.units) if (u.side === this.me && cheb(u.x, u.y, hq.x, hq.y) <= 4) d += hpf(u.hp) * (u.t.atk / 12);
    const on = g.grid[hq.x][hq.y]; if (on && on.side === this.me) d += 3;                  // a unit standing on the HQ tile makes a snipe impossible until it is killed
    return 2 * ready * Math.exp(-d / 1.2);
  }
  nodeThreat() {                                                                    // structures each side could walk onto next turn (net, from my point of view)
    const g = this.g, me = this.me; let mine = 0, theirs = 0;
    for (const n of g.nodes) {
      if (n.t === NT.HQ || n.owner < 0) continue;
      const worth = (n.t === NT.CITY ? 0.25 : n.t === NT.FACTORY ? 0.35 : n.t === NT.MINE ? 0.3 : n.t === NT.FARM ? 0.2 : n.t === NT.HOSPITAL || n.t === NT.RADAR ? 0.12 : 0.08) * (n.fort > 0 ? 0.5 : 1), occ = g.grid[n.x][n.y];
      let reach = 0;
      for (const u of g.units) if (n.owner === me ? u.side !== me : u.side === me) reach += clamp(g.unitMp(u) - cheb(u.x, u.y, n.x, n.y) + 1, 0, 1);
      reach = Math.min(1, reach) * (occ && occ.side === n.owner ? 0.25 : 1);
      if (n.owner === me) mine += worth * reach; else theirs += worth * reach;
    }
    return 0.35 * theirs - mine;
  }
  cutValue() {                                                                      // units cut off from supply lose HP every turn and fight badly
    const g = this.g, me = this.me; let own = 0, foe = 0;
    for (const u of g.units) if (!g.sup[u.side][u.x][u.y]) { if (u.side === me) own += Bot.val(u.t) * hpf(u.hp); else foe += Bot.val(u.t) * hpf(u.hp); }
    return 0.06 * foe / Math.max(1, this.g.ns - 1) - 0.08 * own;
  }
  upkeep() { let a = 0, b = 0; for (const u of this.g.units) { if (u.side === this.me) a++; else b++; } return -ELITE_LAMBDA * (0.3 * 18 / 14) * (a - b / Math.max(1, this.g.ns - 1)) * 0.5; }   // each unit costs 0.3 industry per turn for the rest of the game
  score(u, bonus) { return this.U() - this.rf * ELITE_LAMBDA * tv('risk', 0.25) * (u ? this.risk(u) : 0) - 4 * this.hqDanger() - tv('guard', 0) * this.paraGuard() + tv('node', 1) * this.nodeThreat() + tv('cut', 1) * this.cutValue() + tv('upk', 1) * this.upkeep() + (bonus || 0); }

  // ---- one candidate for a unit (move / attack / heal / structure / repair / sabotage): apply its expected result, score it, undo it
  trial(u, p) {
    const g = this.g, me = this.me, ox = u.x, oy = u.y, uh = u.hp; let bonus = 0, V;
    if (p.heal) {
      const amt = g.healAmount(u), cost = Math.ceil(amt / 4); u.hp += amt; g.man[me] -= cost; V = this.score(u, u.t.role === 'conv' ? 0.0045 * amt : 0); u.hp = uh; g.man[me] += cost; return V;
    }
    if (p.repair) {
      const t = g.repairTargets(u), amt = g.repairAmount(u), old = t.map(o => o.hp); t.forEach(o => { o.hp = Math.min(100, o.hp + amt); }); V = this.score(u, 0.004 * t.length); t.forEach((o, i) => { o.hp = old[i]; }); return V;
    }
    if (p.build) {
      const key = p.build, cost = g.buildCostFor(u, key), node = new Node(NT[key], u.x, u.y, me); g.nodes.push(node); g.ind[me] -= cost; g.recompute();
      const bn = key === 'BUNKER' ? 0.02 * this.nearFoes(u, 5) : key === 'MINE' || key === 'FARM' ? -0.01 * this.nearFoes(u, 6) : key === 'HOSPITAL' ? 0.012 * this.hurtNear(u, 3) : key === 'RADAR' ? 0.03 * this.airThreat() : 0;
      V = this.score(u, bn); g.nodes.pop(); g.ind[me] += cost; g.recompute(); return V;
    }
    if (p.sabo) {
      const n = p.sabo, i = g.nodes.indexOf(n); if (i < 0) return -1e9; g.nodes.splice(i, 1); g.recompute(); V = this.score(u, 0.02 * (n.t === NT.RADAR || n.t === NT.HOSPITAL ? 1.4 : 1)); g.nodes.splice(i, 0, n); g.recompute(); return V;
    }
    const ue = u.entr, moved = p.x !== ox || p.y !== oy; if (moved) u.entr = 0;
    g.grid[ox][oy] = null; u.x = p.x; u.y = p.y; g.grid[p.x][p.y] = u;
    let t = p.target, th = 0, idx = -1, killed = false, tx = 0, ty = 0, ex = p.x, ey = p.y; const sp = [];
    if (t) {
      const e = g.est(u, p.x, p.y, t); th = t.hp; tx = t.x; ty = t.y; t.hp -= e[0]; u.hp = Math.max(1, u.hp - e[1]); u.entr = 0;
      bonus += tv('atk', 0.35) * (0.7 + 0.6 * (1 - 1 / (1 + Math.exp(-this.U())))) * (Bot.val(t.t) * (Math.min(th, e[0]) / 100 + (t.hp <= 0 ? 0.5 : 0)) - Bot.val(u.t) * e[1] / 100);   // damage traded: dealing it compounds, and it matters most when behind       // the attacker takes the counter-fire even when it kills
      if (t.t.role === 'conv') bonus += 1.1 * Math.min(th, e[0]) / 100 + (t.hp <= 0 ? 8 : 0);          // the truck decides the game: hitting it is worth far more than its material
      if (u.t.splash) for (let k = 0; k < 8; k++) { const nx = tx + DX8[k], ny = ty + DY8[k]; if (inb(nx, ny) && g.grid[nx][ny] && g.grid[nx][ny].side !== me && g.grid[nx][ny] !== t) { const o = g.grid[nx][ny], sd = e[0] * u.t.splash; sp.push([o, o.hp]); o.hp -= sd; bonus += tv('atk', 0.35) * Bot.val(o.t) * Math.min(sd, sp[sp.length - 1][1]) / 100; } }
      if (t.hp <= 0) { killed = true; idx = g.units.indexOf(t); g.units.splice(idx, 1); g.grid[tx][ty] = null; if (cheb(p.x, p.y, tx, ty) === 1 && !u.t.stat && u.t.range <= 1) { g.grid[p.x][p.y] = null; ex = tx; ey = ty; u.x = ex; u.y = ey; g.grid[ex][ey] = u; } }   // a melee kill advances into the empty tile
    }
    const n = g.nodeAt(ex, ey); let prevOwner = null, flipped = false;
    if (n && n.owner !== me) {
      if (n.t === NT.HQ) bonus += 40;
      else if (n.fort > 0 && n.owner >= 0) bonus += 0.05 * n.fort;                  // a fortified city is only contested, not taken
      else { prevOwner = n.owner; n.owner = me; flipped = true; if (u.t !== UT.COMMANDO) u.hp = Math.max(1, u.hp - n.t.cap); }
    }
    g.recompute(); V = this.score(u, bonus);
    u.hp = uh; u.entr = ue; if (flipped) n.owner = prevOwner;
    for (const [o, h] of sp) o.hp = h;
    if (t) { t.hp = th; if (killed) g.units.splice(idx, 0, t); }
    g.grid[ex][ey] = null; g.grid[p.x][p.y] = null;                                  // undo, in this order: clear what the trial touched, put the target back, put the unit back last
    if (t) g.grid[tx][ty] = t;
    u.x = ox; u.y = oy; g.grid[ox][oy] = u;
    return V;
  }
  nearFoes(u, r) { let c = 0; for (const f of this.foes()) if (cheb(f.x, f.y, u.x, u.y) <= r) c += f.t.atk * hpf(f.hp) / 12; return 1 - Math.exp(-c / 2); }
  hurtNear(u, r) { let c = 0; for (const o of this.g.units) if (o.side === this.me && o.hp < 80 && cheb(o.x, o.y, u.x, u.y) <= r) c += (100 - o.hp) / 40; return c; }
  airThreat() { const g = this.g; let a = 0; for (const f of this.foeSides()) a += (g.bf(f).k === 'air' ? 1 : 0.3) * (g.airUsed[f] > 0 ? 1.3 : 0.7) * (g.airCd[f] <= 1 ? 1 : 0.6); return Math.min(1.5, a); }

  plan(u) {
    const g = this.g, me = this.me;
    this.prepare(); g.recompute();
    const fs = this.foes(); if (!fs.length) return null;
    this.rf = this.rfOf();                                 // risk appetite: high when ahead, low when behind
    const cost = g.reach(u), cands = [], fire = this.canFire(u);
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
      if (cost[x][y] >= BIG) continue;
      const o = g.grid[x][y]; if (o && o !== u) continue;
      const base = this.cheap(u, x, y, fs, false);
      cands.push({ x, y, cost: cost[x][y], target: null, score: base });
      if (fire && !(u.t.stat && (x !== u.x || y !== u.y))) {
        for (const f of fs) {
          if (!g.inRange(u, x, y, f.x, f.y)) continue;
          const e = g.est(u, x, y, f), v = this.attackValue(u, f, e);
          cands.push({ x, y, cost: cost[x][y], target: f, score: base + v + 4 });
        }
      }
    }
    cands.sort((a, b) => b.score - a.score);
    const pick = [], seen = new Set();
    const add = c => { const k = c.x + ',' + c.y + ',' + (c.target ? c.target.x + ':' + c.target.y : '') + (c.heal ? 'h' : '') + (c.build || '') + (c.repair ? 'r' : '') + (c.sabo ? 's' : ''); if (!seen.has(k)) { seen.add(k); pick.push(c); } };
    for (let i = 0; i < Math.min(8, cands.length); i++) add(cands[i]);
    const stay = this.cheap(u, u.x, u.y, fs, false);
    add({ x: u.x, y: u.y, cost: 0, target: null, score: stay });                                  // staying put is always an option
    const tg = new Set(); for (const c of cands) if (c.target && !tg.has(c.target) && tg.size < 3) { tg.add(c.target); add(c); }   // best way to hit each of the top targets
    if (!g.healReason(u)) add({ x: u.x, y: u.y, cost: 0, target: null, heal: true, score: stay });
    if (!u.attacked && !u.fresh) {
      for (const key of BUILDABLE) if (!g.buildReason(u, key)) add({ x: u.x, y: u.y, cost: 0, target: null, build: key, score: stay });
      if (u.t.role === 'eng' && !g.repairReason(u)) add({ x: u.x, y: u.y, cost: 0, target: null, repair: true, score: stay });
      if (u.t.role === 'cdo') { const cp = this.cdoPlan(u); if (cp) add({ x: cp.x, y: cp.y, cost: cp.cost, target: null, sabo: cp.sabo, score: stay + 4 }); if (!g.sabotageReason(u)) add({ x: u.x, y: u.y, cost: 0, target: null, sabo: g.sabotageTargets(u)[0], score: stay }); }
      if (u.t.role === 'eng') { const ep = this.engPlan(u); if (ep && !ep.repair && !ep.build) add({ x: ep.x, y: ep.y, cost: ep.cost, target: null, score: stay + 3 }); }
    }
    let best = null, bv = -1e18;
    for (const c of pick) { const v = this.trial(u, c) + (c.score === undefined ? 0 : c.score / tv('hs', 50)); if (v > bv) { bv = v; best = c; } }      // position model + the tactical score (terrain, formation, objectives, exchange value)
    g.recompute();
    return best;
  }
  order() { return new EliteQueue(this); }
  exec(u, p) { super.exec(u, p); }
  playTurn() { this.economy(); const q = this.order(); while (q.length) { if (this.g.winner >= 0) return; const u = q.shift(); if (u && !u.dead) this.exec(u, this.plan(u)); } }

  // ---- economy and special actions: every tool competes on the same score
  economy() {
    const g = this.g, me = this.me; this.prepare(); g.recompute();
    for (let iter = 0; iter < 9 && g.winner < 0; iter++) {
      const base = this.score(null, 0); this.rf = this.rfOf();
      const acts = [], fs = this.foes();
      if (!g.exchReason(me)) acts.push({ k: 'trade', v: this.tryTrade() });
      for (let k = 0; k < 3; k++) if (g.tech[me][k] < g.techCap(me, k) && g.ind[me] >= g.techCost(me, k)) acts.push({ k: 'research', a: k, v: this.tryResearch(k) });
      const sp = g.spawnTiles(me), tiles = []; let nearT = null, nd = 1e9, homeT = null, hd = 1e9; const hq = this.hqNode();
      for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (sp[x][y]) {
        let d = 1e9; for (const f of fs) d = Math.min(d, Math.hypot(f.x - x, f.y - y));
        if (d < nd) { nd = d; nearT = [x, y]; } const dh = hq ? Math.hypot(hq.x - x, hq.y - y) : 0; if (dh < hd) { hd = dh; homeT = [x, y]; }
      }
      if (nearT) tiles.push(nearT); if (homeT && (!nearT || homeT[0] !== nearT[0] || homeT[1] !== nearT[1])) tiles.push(homeT);
      for (const t of UTYPES) if (g.ind[me] >= t.ind && g.man[me] >= t.man) for (const tl of tiles) acts.push({ k: 'build', a: t, x: tl[0], y: tl[1], v: this.tryBuild(t, tl[0], tl[1]) });
      if (g.airCd[me] === 0 && g.ind[me] >= g.airCost(me)) {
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
  unitBonus(t) {                                                                     // support units: what their special orders are worth right now (the evaluation only sees raw attack / defence)
    const g = this.g, me = this.me; let b = 0; const have = g.units.filter(u => u.side === me && u.t === t).length;
    if (t === UT.AA) b = 0.03 * this.airThreat() * (have >= 2 ? 0.2 : 1);
    else if (t === UT.ENG) b = (have < 1 ? 0.025 : have < 2 ? 0.008 : -0.01) * (g.round > 2 ? 1 : 0);
    else if (t === UT.COMMANDO) { let sup = 0; for (const n of g.nodes) if (n.owner >= 0 && n.owner !== me && (n.t === NT.RADAR || n.t === NT.HOSPITAL || n.t === NT.BUNKER)) sup++; b = have >= 2 ? -0.01 : 0.006 * Math.min(3, sup) - 0.004; }
    return b;
  }
  tryBuild(t, x, y) {
    const g = this.g, me = this.me, u = new Unit(t, me, x, y); u.fresh = true; u.attacked = true; u.mp = 0;
    g.ind[me] -= t.ind; g.man[me] -= t.man; g.units.push(u); g.grid[x][y] = u; g.recompute();
    const v = this.score(u, this.unitBonus(t));
    g.units.pop(); g.grid[x][y] = null; g.ind[me] += t.ind; g.man[me] += t.man; g.recompute(); return v;
  }
  airGain(f) {
    const g = this.g, me = this.me; let gain = 0, dmg = g.airDmg(me) * g.wx.air, k = g.bf(me).airDmg || 1;
    for (const o of g.units) { if (o.side === me) continue; const d = cheb(o.x, o.y, f.x, f.y); if (d > 2) continue; const cov = g.airCover(o.side, f.x, f.y), q = (d === 0 ? dmg : (d === 1 ? AIR_SPLASH1 : AIR_SPLASH2) * k * g.wx.air) * cov; gain += Bot.val(o.t) * Math.min(o.hp, q) / 100 * (1 + 0.8 / (1 + Math.exp(-(q - o.hp) / 5))); }
    return gain;
  }
  tryAir(f) {
    const g = this.g, me = this.me, hit = [], dmg = g.airDmg(me) * g.wx.air, k = g.bf(me).airDmg || 1, ac = g.airCost(me);
    for (const o of g.units) { if (o.side === me) continue; const d = cheb(o.x, o.y, f.x, f.y); if (d > 2) continue; hit.push([o, o.hp, (d === 0 ? dmg : (d === 1 ? AIR_SPLASH1 : AIR_SPLASH2) * k * g.wx.air) * g.airCover(o.side, f.x, f.y)]); }
    const removed = []; for (const h of hit) { h[0].hp -= h[2]; if (h[0].hp <= 0) removed.push([h[0], g.units.indexOf(h[0])]); }
    for (const [o] of removed) { g.units.splice(g.units.indexOf(o), 1); g.grid[o.x][o.y] = null; }
    g.ind[me] -= ac; g.recompute(); const v = this.score(null, -0.015 * 4 / g.airBaseCd(me));                               // small cost for using up the cooldown
    g.ind[me] += ac; for (const [o, i] of removed.reverse()) { g.units.splice(i, 0, o); g.grid[o.x][o.y] = o; } for (const h of hit) h[0].hp = h[1]; g.recompute();
    return v;
  }
  paraSpots() {                                                                     // landing tiles next to enemy structures that a lone trooper could take
    const g = this.g, me = this.me, tiles = g.paraTiles(me), out = [];
    for (const n of g.nodes) {
      if (n.owner < 0 || n.owner === me || g.grid[n.x][n.y] || g.ter[n.x][n.y].cost > 1) continue;
      let bt = null, bs = 1e9;
      for (let k = 0; k < 8; k++) { const x = n.x + DX8[k], y = n.y + DY8[k]; if (!inb(x, y) || !tiles[x][y]) continue; let c = 0; for (const f of this.foes()) c += Math.exp(-cheb(x, y, f.x, f.y) / 2.5); for (const o of g.units) if (o.side !== me && o.t.role === 'aa' && Math.hypot(o.x - x, o.y - y) <= 4.35) c += 1.2; if (c < bs) { bs = c; bt = [x, y]; } }
      if (bt) out.push([bt[0], bt[1], n, bs]);
    }
    return out.sort((a, b) => ((b[2].t === NT.HQ ? 50 : b[2].t.ind + b[2].t.man * .6) - 3 * b[3]) - ((a[2].t === NT.HQ ? 50 : a[2].t.ind + a[2].t.man * .6) - 3 * a[3]));
  }
  tryPara(c) {
    const g = this.g, me = this.me, u = new Unit(UT.INF, me, c[0], c[1]), pc = g.paraCost(me); u.hp = PARA_HP; u.fresh = true; u.attacked = true; u.mp = 0;
    g.ind[me] -= pc[0]; g.man[me] -= pc[1]; g.units.push(u); g.grid[c[0]][c[1]] = u; g.recompute();
    const n = c[2], worth = n.t === NT.HQ ? 6 : n.t === NT.FACTORY ? 0.35 : n.t === NT.CITY ? 0.25 : n.t === NT.MINE ? 0.3 : 0.08, surv = Math.exp(-this.risk(u) / 0.8);          // chance the trooper lives to take it
    const v = this.score(u, worth * surv * (n.fort > 0 ? 0.4 : 1) - 0.02);
    g.units.pop(); g.grid[c[0]][c[1]] = null; g.ind[me] += pc[0]; g.man[me] += pc[1]; g.recompute(); return v;
  }
  tryFort(n) {
    const g = this.g, me = this.me, c = g.fortCost(me, n.fort); let expo = 0; for (const f of this.foes()) expo += Math.exp(-cheb(f.x, f.y, n.x, n.y) / 4) * f.t.atk * hpf(f.hp) / 12;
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
      if (!u.attacked && dd <= u.t.mp + u.t.range + 1) { const e = g.est(u, u.x, u.y, f); v = Math.max(v, Math.min(e[0], f.hp) / 100 * Bot.val(f.t) * 14 + (e[0] >= f.hp ? 8 : 0) + (u.t.stat ? 6 : 0)); }
    }
    return v * 10 - d - (u.t.role === 'eng' ? 30 : 0);
  }
  shift() {
    this.list = this.list.filter(u => !u.dead);
    if (!this.list.length) return undefined;
    let bi = 0, bk = -1e9;
    for (let i = 0; i < this.list.length; i++) { const k = this.key(this.list[i]); if (k > bk) { bk = k; bi = i; } }
    return this.list.splice(bi, 1)[0];
  }
}
const makeBot = (g, d, side) => d === 3 && !g.rt ? new Elite(g, side) : new Bot(g, Math.min(d, 2), side);      // (in Rapid the Impossible bot is the Hard one thinking faster: the Elite search is too slow for real time)
// Rapid: a bot goes over its purchases every beat or two and re-thinks each unit about as often, one unit at a time so the screen never stalls
const RT_THINK = [3.2, 1.3, 0.8, 0.55];                                                    // beats between two thoughts, by difficulty
function rtThink(g, bot, diff, dt) {
  const s = bot.me; if (!g.alive[s] || g.winner >= 0) return;
  if (g.conv && g.conv.side === s) { const c = g.convoyUnit(); if (c && c.act <= 0 && c.hp < 100) { g.sync(); if (bot.tryHeal(c)) { g.sync(); return; } } }      // a hurt convoy truck is patched up
  bot.ecoT = (bot.ecoT === undefined ? BEAT * 0.5 : bot.ecoT) - dt;
  if (bot.ecoT <= 0) { bot.ecoT = BEAT * RT_THINK[diff]; bot.economy(); g.sync(); return; }
  let u = null;
  for (const v of g.units) if (v.side === s) { v.think = (v.think === undefined ? BEAT * (0.2 + Math.random()) : v.think) - dt; if (v.think <= 0 && v.train <= 0 && (!u || v.think < u.think)) u = v; }
  if (!u) return;
  u.think = BEAT * RT_THINK[diff] * (0.8 + Math.random() * 0.4);
  if (diff === 0 && Math.random() < 0.35) return;                                      // the Easy bot often hesitates and leaves a unit where it is
  const flags = [u.attacked, u.fresh, u.moved]; u.attacked = u.fresh = u.moved = false;       // the turn-based planner: "what would I do with this unit in the next beat?"
  const p = bot.plan(u);
  u.attacked = flags[0]; u.fresh = flags[1]; u.moved = flags[2];
  if (!p || u.dead) return;
  u.hint = p.target || null;
  const then = p.build ? { k: 'build', key: p.build } : p.heal ? { k: 'heal' } : p.repair ? { k: 'repair' } : p.sabo ? { k: 'sabo', n: p.sabo } : null;
  if (p.x !== u.x || p.y !== u.y) g.orderMove(u, p.x, p.y, then); else { g.orderStop(u); if (then) u.ord = { x: u.x, y: u.y, then }; }
}


// ------------------------------------------------------------------ UI: canvas rendering + site-styled sidebar
const $ = id => document.getElementById(id);
const SANS_ = typeof SANS !== 'undefined' ? SANS : '-apple-system, system-ui, sans-serif';
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
};

const root = $('f2'), cv = $('f2Canvas'), mainEl = $('f2Main');
let ctx = cv.getContext('2d');                                                        // (reassigned for a moment while the fog-masked layer is drawn)
const panels = { start: $('f2Start'), help: $('f2Help'), over: $('f2Over'), warn: $('f2Warn'), pass: $('f2Pass') };
let active = false, raf = 0, lastTs = 0, acc = 0, frameN = 0;
// setup = what the start screen offers: number of sides, hot-seat or bots, each bot's difficulty and every side's buff (-1 = the bot picks / random)
const defSetup = () => ({ ns: 2, duo: false, diff: [1, 1], buff: [-1, -1, -1], world: 0, gm: 0, fog: false, rt: false, role: 0 });
function loadSetup() {
  try { const s = JSON.parse(store.get('fl2.setup', 'null')); if (s && (s.ns === 2 || s.ns === 3) && Array.isArray(s.diff) && Array.isArray(s.buff)) return { ...modsOf(s), role: s.role ? 1 : 0, world: clamp(s.world | 0, 0, WORLDS.length - 1), ns: s.ns, duo: !!s.duo, diff: [clamp(s.diff[0] | 0, 0, 3), clamp(s.diff[1] | 0, 0, 3)], buff: [0, 1, 2].map(i => clamp(s.buff[i] === undefined ? -1 : s.buff[i] | 0, -1, BUFFS.length - 1)) }; } catch (e) { /* ignore */ }
  return defSetup();
}
let net = null, lobbyUi = null;                                                     // an online match, and the lobby that leads to one
const grads = new Map();                                                             // gradients in use, by what they look like: making thousands a second fills a phone's memory
function gradOf(key, make, ...stops) {
  let q = grads.get(key); if (q) return q;
  if (grads.size > 400) grads.clear();
  q = make(); for (let i = 0; i < stops.length; i += 2) q.addColorStop(stops[i], stops[i + 1]); grads.set(key, q); return q;
}
let g = null, bots = [null, null, null], duo = false, setup = loadSetup(), pick = loadSetup(), pendingNew = null;
let grp = [], boxMode = false, box = null, lastTap = null, addKey = false;          // Rapid: several units selected at once
let rtPaused = true, rtSpeed = 1, rtSaveT = 0, fieldAt = 0, fieldGap = 0, mistAt = 0, mistFor = null;                     // Rapid: paused at the start of every game
let zoom = 1, camX = W / 2, camY = H / 2, fitTs = 16, cssW = 0, cssH = 0;
let showEval = store.get('fl2.eval', '0') === '1', evShown = 0, evCache = null, evAt = 0;
const EV_NAMES = ['Army + reserves', 'Income', 'Land', 'Structures', 'HQ pressure', 'Supply', 'Front depth', 'Research', 'Stockpile'];
function evalNow() { const n = performance.now(); if (!g) return null; if (!evCache || n - evAt > 160 || evCache.g !== g) { const v = me(); evCache = Object.assign({ g, v }, g.evaluate(v)); if (g.ns === 3) { evCache.all = [0, 1, 2].map(s => g.evaluate(s).raw); } evAt = n; } return evCache; }
let ts = 24, ox = 0, oy = 0, dpr = 1, hx = -1, hy = -1, mode = 0, buildType = null, spawn = null, sel = null, selReach = null, showSupply = false;
let terrainCv = null, terrainK = -1, terrainTo = -1, terrainAt = 0, stirAt = 0, drawnAt = 0, drawCost = 0, dirty = true, logShown = 0, overT = 0;
let botQ = null, botStarted = false, botWait = 0, pendA = null, pendD = null, resumeAfterHelp = null;
let NX = 0, NY = 0, field = [], tintData = null;
const tintCv = document.createElement('canvas'), tintCtx = tintCv.getContext('2d');
function sizeBuffers() {                                                              // the 3-player map is bigger: every buffer that depends on the map size is rebuilt when a game starts
  NX = W * RES + 1; NY = H * RES + 1; field = [0, 1, 2].map(() => new Float32Array(NX * NY));
  tintCv.width = NX; tintCv.height = NY; tintData = tintCtx.createImageData(NX, NY); front = [];
}
let front = [];
let nodeSig = '', fogV = null;                                                        // fog of war: tiles the viewing side can see (null = everything)
const seenU = u => !fogV || !u || u.side === me() || (fogV[u.x] && fogV[u.x][u.y]);
const nodeSeen = n => !fogV || n.owner === me() || (fogV[n.x] && fogV[n.x][n.y]);     // a structure outside the fog is not known to belong to anyone else: it looks neutral
const nodeShown = n => nodeSeen(n) || !n.built;                                         // ...and a support structure somebody built in the dark is not on the map at all
function fogUpdate() { fogV = g && g.fog && g.winner < 0 ? g.visible(me()) : null; }
// the fog itself: a small canvas (FOGS px per tile) redrawn every frame from the viewer's units at their ANIMATED positions, so the mist drifts with them
const FOGS = 8, fogCv = document.createElement('canvas'), fogCx = fogCv.getContext('2d', { willReadFrequently: true }), layerCv = document.createElement('canvas'), layerCx = layerCv.getContext('2d');
let mistPat = null;
function mistNoise() {                                                                // one tile of soft cloud noise (tileable), made once
  const n = 128, c = document.createElement('canvas'); c.width = c.height = n; const x = c.getContext('2d'); if (!x) return null;
  const im = x.createImageData(n, n), r = mulberry(7), sm = t => t * t * (3 - 2 * t), octs = [];
  for (let o = 1; o <= 3; o++) { const m = 4 * o, gr = []; for (let i = 0; i < m * m; i++) gr.push(r()); octs.push({ m, gr }); }
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let v = 0, a = .55, tot = 0;
    for (const { m, gr } of octs) {
      const X = i / n * m, Y = j / n * m, x0 = Math.floor(X), y0 = Math.floor(Y), tx = sm(X - x0), ty = sm(Y - y0), q = (a0, b0) => gr[(b0 % m) * m + (a0 % m)];
      v += a * ((q(x0, y0) * (1 - tx) + q(x0 + 1, y0) * tx) * (1 - ty) + (q(x0, y0 + 1) * (1 - tx) + q(x0 + 1, y0 + 1) * tx) * ty); tot += a; a *= .5;
    }
    v /= tot; const k = (j * n + i) * 4; im.data[k] = 150; im.data[k + 1] = 170; im.data[k + 2] = 215; im.data[k + 3] = Math.max(0, Math.min(255, Math.round((v - .3) * 360)));
  }
  x.putImageData(im, 0, 0); return c;
}
let fogSeed = 1;
function fogSources() {                                                               // [x, y, radius] in tiles for everything of the viewing side that can see
  const s = me(), out = [];
  for (const u of g.units) if (u.side === s) { if (u.fs === undefined) u.fs = fogSeed++; out.push([u.rx, u.ry, g.sightR(u), u.fs]); }          // every source keeps its own seed, so its lumps do not swirl when it moves
  for (const n of g.nodes) if (n.owner === s) out.push([n.x + .5, n.y + .5, g.nodeSight(n), n.x * 13 + n.y * 7]);
  return out;
}
function drawFogCanvas(T) {                                                           // thick, drifting mist with soft, uneven holes around every sight source
  const w = W * FOGS, h = H * FOGS; if (fogCv.width !== w || fogCv.height !== h) { fogCv.width = w; fogCv.height = h; }
  const c = fogCx; c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1; c.clearRect(0, 0, w, h);
  c.fillStyle = 'rgba(7,11,26,.90)'; c.fillRect(0, 0, w, h);
  if (!mistPat) { const nz = mistNoise(); if (nz) mistPat = c.createPattern(nz, 'repeat'); }
  if (mistPat) {                                                                        // two layers of cloud sliding past each other
    c.globalCompositeOperation = 'source-atop'; c.fillStyle = mistPat;
    for (let k = 0; k < 2; k++) { c.save(); c.globalAlpha = k ? .22 : .3; const sc = k ? 1.6 : 1; c.setTransform(sc, 0, 0, sc, ((T * (k ? -2 : 2.5)) % 128) * sc, ((T * (k ? 1.4 : .8)) % 128) * sc); c.fillRect(-400, -400, w + 800, h + 800); c.restore(); }
  }
  c.globalCompositeOperation = 'destination-out';
  for (const [x, y, r, sd] of fogSources()) {
    const blob = (bx, by, br, fade) => { const X = bx * FOGS, Y = by * FOGS, R = (br + fade) * FOGS, k = Math.round(Math.min(.98, br * FOGS / R) * 50) / 50; c.setTransform(R, 0, 0, R, X, Y); c.fillStyle = gradOf('fog' + k, () => c.createRadialGradient(0, 0, 0, 0, 0, 1), 0, 'rgba(0,0,0,1)', k, 'rgba(0,0,0,1)', 1, 'rgba(0,0,0,0)'); c.fillRect(-1, -1, 2, 2); };
    blob(x, y, r * .8, 1.5);                                                            // a clear core (sight is r + .4 tile-wise: nothing is crisp beyond that) ...
    for (let k = 0; k < 6; k++) { const a = k * 1.047 + sd * 2.1, d = r * (.5 + .05 * Math.sin(T * .3 + k * 2 + sd)); blob(x + Math.cos(a) * d, y + Math.sin(a) * d, r * (.46 + .05 * Math.sin(T * .25 + k * 3 + sd)), 1.2); }   // ... plus fixed lumps (they only breathe a little), so the edge is uneven and never a circle
  }
  c.setTransform(1, 0, 0, 1, 0, 0); c.globalCompositeOperation = 'source-over'; fogSeen.clear();
}
const fogSeen = new Map();                                                            // points already read since the mist was last painted
function fogAt(x, y) {
  const X = clamp(Math.floor(x * FOGS), 0, W * FOGS - 1), Y = clamp(Math.floor(y * FOGS), 0, H * FOGS - 1), key = X * 4096 + Y; let v = fogSeen.get(key);
  if (v === undefined) { try { v = fogCx.getImageData(X, Y, 1, 1).data[3] / 255; } catch (e) { v = 0; } fogSeen.set(key, v); }
  return v;
}      // how thick the mist is at a point
function drawFog() { ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(fogCv, ox, oy, W * ts, H * ts); }

const showPanel = n => { for (const k in panels) panels[k].classList.toggle('show', k === n); root.classList.toggle('nogame', n === 'start' && !g); };
const anyPanel = () => Object.values(panels).some(p => p.classList.contains('show'));
const me = () => (net ? net.side : duo ? g.turn : P);                                                  // the side whose orders the screen currently takes
const humanTurn = () => !!g && g.winner < 0 && (net ? g.alive[net.side] && (g.rt || g.turn === net.side) : duo ? g.alive[g.turn] : g.turn === P);
const viewSide = () => (net ? net.side : humanTurn() ? me() : P);
const playerTurn = humanTurn;
const sideName = s => duo ? SIDE_NAME[s] : (s === P ? 'You' : g && g.ns === 3 ? SIDE_NAME[s] : 'Enemy');
const sideCol = s => SIDE_COL[s];
const oppText = () => !g ? '' : net ? 'online vs ' + netNames() : g.duo ? (g.ns === 3 ? '3 players (same device)' : '2 players (same device)') : g.ns === 3 ? 'vs ' + DIFF[g.bd[1]] + ' + ' + DIFF[g.bd[2]] + ' bots' : 'vs ' + DIFF[g.bd[1]] + ' bot';

// ---- save / continue. The game is stored at the START of every human turn, so leaving mid-turn returns to that turn's start
// (and, because the random-number state is saved too, repeating the same orders gives the same results: no save-scumming).
function snapshot() {
  if (!g || g.winner >= 0 || g.online) return;                                  // an online match never replaces the saved game
  try { store.set('fl2.save', JSON.stringify({ v: 2, at: Date.now(), g: g.serialize() })); } catch (e) { /* storage unavailable */ }
}
function loadSave() {
  try {
    const sv = JSON.parse(store.get('fl2.save', '') || 'null');
    if (!sv || !(sv.v === 1 || sv.v === 2) || !sv.g || !(sv.g.v === 1 || sv.g.v === 2) || !Array.isArray(sv.g.units) || sv.g.winner >= 0) return null;
    return sv;
  } catch (e) { return null; }
}
const clearSave = () => store.set('fl2.save', '');
const saveLabel = sv => (modsOf(sv.g).rt ? 'Time ' + Math.floor(sv.g.time / 60) + ':' + String(Math.floor(sv.g.time % 60)).padStart(2, '0') : 'Round ' + sv.g.round) + ' · ' + (sv.g.ns === 3 ? '3 players, ' : '') + (sv.g.world ? WORLDS[sv.g.world].name + ', ' : '') + (sv.g.gm || sv.g.fog ? modeName(sv.g) + ', ' : modsOf(sv.g).rt ? 'Rapid, ' : '') + (sv.g.duo ? 'same device' : 'vs ' + DIFF[sv.g.diff]);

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
        if (a.t === UT.ARMOR || a.t === UT.SIEGE) { tone(75, 48, .4, 'sawtooth', .05); noise(.35, .07, 350); }
        else if (a.t === UT.ART || a.t === UT.ROCKET) { tone(95, 60, .3, 'sawtooth', .04); noise(.25, .05, 400); }
        else if (a.t === UT.RECON || a.t === UT.COMMANDO) { tone(170, 300, .24, 'sawtooth', .03); noise(.2, .04, 900); }
        else { noise(.05, .09, 700); noise(.05, .09, 700, .13); noise(.05, .09, 700, .26); }
        break;
      case 'attack':                                                              // a = attacker, b = defender, c = damage, d = damage taken
        if (a.t === UT.ROCKET) { for (let i = 0; i < 4; i++) { noise(.35, .16, 1500, i * .08); tone(520, 90, .4, 'sawtooth', .06, i * .08); } tone(70, 26, .6, 'sawtooth', .12, .3); }
        else if (a.t === UT.ART) { noise(.5, .24, 800); tone(85, 28, .5, 'sawtooth', .13); }
        else if (a.t === UT.ARMOR || a.t === UT.SIEGE) { noise(.22, .2, 1500); tone(140, 45, .3, 'sawtooth', .1); }
        else if (a.t === UT.RECON || a.t === UT.COMMANDO) { for (let i = 0; i < 3; i++) noise(.05, .1, 3500, i * .06, 'highpass'); }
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
  if (name === 'cutoff' && !(duo && !net) && a !== me()) return;                                 // only alarm the human side
  if (g && g.fog && (!duo || net)) {                                                            // Fog of War: the enemy's moves are only heard where you can see them (captures are muted by the model)
    fogUpdate();
    if (name === 'move' && a && a.side !== me() && !seenU(a)) return;
  }
  if (name === 'contest' || name === 'capture' || name === 'fortify') { playSfx(name); return; }
  if (g && g.rt) {                                                                    // real time: keep the bots' shopping quiet and do not stack a dozen rifle shots at once
    if ((name === 'recruit' || name === 'trade' || name === 'research') && a !== me()) return;
    if (name === 'attack' && !sGate('rtatk', 140)) return;
    const late = name === 'attack' ? 12 : name === 'kill' && a ? a.hold || a.hpHold || 0 : 0;      // the bang when the shot leaves, the wreck when it lands
    if (late) { setTimeout(() => { if (active) playSfx(name, a, b, c, d); }, late * 25); return; }
  }
  playSfx(name, a, b, c, d);
}

// ---- game control
function resetUi() { grp = []; boxMode = false; box = null; lastTap = null; rtPaused = true; rtSaveT = 0; sel = null; selReach = null; mode = 0; botStarted = false; botQ = null; pendA = pendD = null; dirty = true; terrainK = -1; logShown = 0; overT = 0; evCache = null; $('f2Log').textContent = ''; }
function newBotsFor(game) { bots = [null, null, null]; if (!game.duo) for (let s = 1; s < game.ns; s++) { bots[s] = makeBot(game, game.bd[s], s); bots[s].diff = game.bd[s]; } }
function startGame(game) {
  g = game; duo = g.duo; g.sfx = onSfx; sizeBuffers(); resetUi(); snapshot(); showPanel(null); refresh(true); resize(); defaultView();
}
function beginNew(st) {
  setup = JSON.parse(JSON.stringify(st)); store.set('fl2.setup', JSON.stringify(setup));
  const game = new Game((Math.random() * 4294967295) >>> 0, st.diff[0], modsOf(st).rt ? false : st.duo, null, { ns: st.ns, gm: st.gm | 0, fog: st.fog, rt: st.rt, convSide: st.role ? 1 : 0, world: st.world | 0, buff: st.buff.slice(0, st.ns), bd: [0, st.diff[0], st.diff[1]] });
  if (!game.duo) for (let s = 1; s < game.ns; s++) game.incMul[s] = (game.rt ? RT_INC : [0.8, 1.0, 1.15, 1.15])[game.bd[s]] * (game.gm === 2 && game.conv ? CONV_INC[game.conv.side === s ? 0 : 1][game.bd[s]] : 1);
  newBotsFor(game); startGame(game);
}
function continueGame() {
  const sv = loadSave(); if (!sv) return;
  const game = new Game(0, sv.g.diff, !!sv.g.duo, sv.g); game.rng.s = sv.g.rng >>> 0;
  newBotsFor(game); startGame(game); if (duo) showPass();
}
function requestNew(st) {                                                              // a new game erases the save, so ask first
  const sv = loadSave();
  if (!sv) { beginNew(st); return; }
  pendingNew = st; $('f2WarnMsg').textContent = 'You have a saved game (' + saveLabel(sv) + '). Starting a new game will permanently erase it.'; showPanel('warn');
}
function showPass() {
  $('f2PassTitle').textContent = SIDE_NAME[g.turn] + ' - your turn';
  $('f2PassMsg').textContent = 'Pass the device to ' + (g.ns === 3 ? 'Player ' + (g.turn + 1) + ' (' + SIDE_NAME[g.turn] + ')' : g.turn === P ? 'Player 1 (Blue)' : 'Player 2 (Red)') + '. Round ' + g.round + '.';
  $('f2PassTitle').className = ['blue', 'red', 'gold'][g.turn]; showPanel('pass');
}
function cancel() { mode = 0; sel = null; selReach = null; grp = []; }
function select(u) { grp = []; sel = u; selReach = u && !g.rt ? g.reach(u) : null; mode = 0; }
function click(x, y) {
  if (editing || !inb(x, y) || !humanTurn()) return;
  fogUpdate(); const s = me(), u0 = g.grid[x][y], u = u0 && seenU(u0) ? u0 : null;
  if (mode === 2) { if (u && g.airStrike(s, x, y, fogV)) mode = 0; else { g.say('Airstrike: choose a tile with an enemy unit.'); playSfx('deny'); } return; }
  if (mode === 1) { if (spawn && spawn[x][y] && g.build(s, buildType, x, y)) { mode = 0; sel = null; selReach = null; } else playSfx('deny'); return; }
  if (mode === 4) { if (g.paradrop(s, x, y)) mode = 0; else { g.say(g.paraReason(s) || 'Paradrop: choose a highlighted tile deep in enemy territory, away from enemy units' + ' (not within ' + PARA_HQ_SAFE + ' tiles of an enemy HQ).'); playSfx('deny'); } return; }
  if (mode === 5) {                                                                   // auto-spawn: choose the city
    const n = g.nodeAt(x, y); if (!g.autoCity(n, s)) { playSfx('deny'); return; }
    g.setAuto(s, n, UTYPES[+$('f2AutoUnit').value || 0], +$('f2AutoN').value, +$('f2AutoEvery').value); mode = 0; playSfx('click'); refresh(); return;
  }
  if (mode === 3) {                                                                   // fortify a city
    const n = g.nodeAt(x, y), r = g.fortify(s, n);
    if (r === true) { if (!g.nodes.some(c => !g.fortReason(s, c))) mode = 0; } else { g.say(r); playSfx('deny'); }
    return;
  }
  if (g.rt) { rtClick(u, x, y, s); return; }
  if (u && u.side === s) { select(u); playSfx('select'); return; }
  if (!sel) return;
  if (u && u.side !== s) {
    if (g.canAttack(sel, u)) { g.attack(sel, u); if (sel.dead) cancel(); else select(sel); return; }
    const t = g.strikeTile(sel, u, selReach);                                          // shortcut: move into range and attack in one click
    if (t) { g.move(sel, t.x, t.y, t.cost); if (!sel.dead && g.canAttack(sel, u)) g.attack(sel, u); if (sel.dead) cancel(); else select(sel); }
    return;
  }
  if (!u && selReach[x][y] < BIG && selReach[x][y] <= sel.mp + 1e-6) { g.move(sel, x, y, selReach[x][y]); select(sel); }
}
// Rapid: tap a unit to select it, then tap ground to march or an enemy to hunt. Several units: drag a box (Select button or Shift+drag), "All units", or double-tap a unit for all of its kind.
const myUnits = () => g.units.filter(u => u.side === me() && !u.dead);
const selected = () => grp.length ? grp : sel && !sel.dead && sel.side === me() ? [sel] : [];
function setGroup(list) {
  list = list.filter(u => !u.dead);
  if (list.length > 1) { cancel(); grp = list; } else if (list.length) select(list[0]); else cancel();
}
function toggleUnit(u) { const l = selected(); setGroup(l.includes(u) ? l.filter(v => v !== u) : l.concat(u)); playSfx('select'); }
function groupMove(list, tx, ty) {                                                  // a tile for everyone around the spot, roughly in formation
  const cx = list.reduce((a, u) => a + u.x, 0) / list.length, cy = list.reduce((a, u) => a + u.y, 0) / list.length, taken = new Set(), slots = [], who = [];
  for (const u of list.slice().sort((a, b) => cheb(a.x, a.y, tx, ty) - cheb(b.x, b.y, tx, ty))) {
    const wx = tx + clamp(Math.round((u.x - cx) * 0.8), -3, 3), wy = ty + clamp(Math.round((u.y - cy) * 0.8), -3, 3);
    let best = null, bd = 1e9;
    for (let x = wx - 6; x <= wx + 6; x++) for (let y = wy - 6; y <= wy + 6; y++) {
      if (!inb(x, y) || !g.ter[x][y].passable || taken.has(x + y * W)) continue;
      const o = g.grid[x][y]; if (o && !list.includes(o) && (o.side === u.side || seenU(o))) continue;
      const d = Math.hypot(x - wx, y - wy) + 0.01 * Math.hypot(x - tx, y - ty); if (d < bd) { bd = d; best = [x, y]; }
    }
    if (best) { taken.add(best[0] + best[1] * W); slots.push(best); who.push(u); }
  }
  // who goes where: the matching with the least total squared distance, so that nobody has to cross or back through another's way
  const pick = assign(who.map(u => slots.map(t => { const e = g.hopEnd(u); return (e[0] - t[0]) ** 2 + (e[1] - t[1]) ** 2; })));
  who.forEach(u => g.clearOrd(u));
  who.map((u, i) => [u, slots[pick[i]]]).sort((a, b) => cheb(a[0].x, a[0].y, a[1][0], a[1][1]) - cheb(b[0].x, b[0].y, b[1][0], b[1][1])).forEach(([u, t]) => g.orderMove(u, t[0], t[1]));
}
function assign(c) {                                                                 // the Hungarian method on a square cost table: returns the column given to each row
  const n = c.length, u = new Array(n + 1).fill(0), v = new Array(n + 1).fill(0), p = new Array(n + 1).fill(0), way = new Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i; let j0 = 0; const min = new Array(n + 1).fill(Infinity), used = new Array(n + 1).fill(false);
    do {
      used[j0] = true; const i0 = p[j0]; let d = Infinity, j1 = 0;
      for (let j = 1; j <= n; j++) if (!used[j]) { const cur = c[i0 - 1][j - 1] - u[i0] - v[j]; if (cur < min[j]) { min[j] = cur; way[j] = j0; } if (min[j] < d) { d = min[j]; j1 = j; } }
      for (let j = 0; j <= n; j++) if (used[j]) { u[p[j]] += d; v[j] -= d; } else min[j] -= d;
      j0 = j1;
    } while (p[j0]);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const out = new Array(n); for (let j = 1; j <= n; j++) out[p[j] - 1] = j - 1;
  return out;
}
function rtClick(u, x, y, s) {
  if (u && u.side === s) {
    const now = performance.now(), twice = lastTap && lastTap.u === u && now - lastTap.t < 400; lastTap = { u, t: now };
    if (addKey || boxMode) { toggleUnit(u); return; }
    if (twice) { setGroup(myUnits().filter(v => v.t === u.t)); playSfx('select'); return; }
    if (u === sel) g.orderStop(u); select(u); playSfx('select'); return;
  }
  lastTap = null;
  const list = selected(); if (!list.length) return;
  if (u) { for (const v of list) g.orderAttack(v, u); playSfx('click'); return; }
  if (!g.ter[x][y].passable) { playSfx('deny'); return; }
  if (list.length === 1) g.orderMove(list[0], x, y); else groupMove(list, x, y);
  playSfx('move', list[0]);
}
function selectAll() { if (!g || !g.rt || g.winner >= 0 || anyPanel()) return; boxMode = false; setGroup(myUnits()); playSfx('select'); refresh(); }
function toggleBox() { if (!g || !g.rt || g.winner >= 0 || anyPanel()) return; boxMode = !boxMode; mode = 0; playSfx('click'); refresh(); }
function haltSelected() { if (!g || !g.rt) return; for (const u of selected()) g.orderStop(u); playSfx('click'); refresh(); }
function boxSelect(b, add) {                                                       // pick up every unit of yours drawn inside the rectangle
  const x0 = Math.min(b.x0, b.x1), x1 = Math.max(b.x0, b.x1), y0 = Math.min(b.y0, b.y1), y1 = Math.max(b.y0, b.y1), pad = ts * 0.3;
  const hit = myUnits().filter(u => { const px = ox + u.rx * ts, py = oy + u.ry * ts; return px >= x0 - pad && px <= x1 + pad && py >= y0 - pad && py <= y1 + pad; });
  if (!hit.length) { playSfx('deny'); return; }
  setGroup(add ? [...new Set(selected().concat(hit))] : hit); boxMode = false; playSfx('select'); refresh();
}
function groupBar() {
  const bar = $('f2Group'), on = !!(g && g.rt && g.winner < 0 && !editing); bar.style.display = on ? '' : 'none'; if (!on) return;
  if (grp.some(u => u.dead)) setGroup(grp);
  const n = selected().length;
  $('f2GBox').classList.toggle('on', boxMode); $('f2GHalt').style.display = $('f2GNone').style.display = n ? '' : 'none';
  const tip = boxMode ? 'Drag a box around your units' : n ? n + ' selected: tap where to go' : 'Tap a unit, or select several';
  if ($('f2GTip').textContent !== tip) $('f2GTip').textContent = tip;
}
function toggleRt() { if (!g || !g.rt || g.winner >= 0) return; if (net) { ballotSend(!(net.ballot && net.ballot.yes.includes(net.side))); return; } rtPaused = !rtPaused; if (rtPaused) snapshot(); playSfx('endturn'); refresh(); }
const RT_SPEEDS = [0.5, 1, 2];
function cycleSpeed() { if (!g || !g.rt || net) return; const next = RT_SPEEDS[(RT_SPEEDS.indexOf(rtSpeed) + 1) % RT_SPEEDS.length]; rtSpeed = next; playSfx('click'); refresh(); }
function startBuild(t) {
  if (!humanTurn() || !t) return; const s = me();
  if (g.ind[s] < t.ind || g.man[s] < t.man) { playSfx('deny'); return; }
  sel = null; selReach = null; mode = mode === 1 && buildType === t ? 0 : 1; buildType = t; spawn = g.spawnTiles(s);
}
function startAir() {
  if (!humanTurn()) return; const s = me();
  if (g.airCd[s] > 0) { g.say('Airstrike on cooldown (' + g.cdTxt(g.airCd[s]) + ').'); return; }
  if (g.ind[s] < g.airCost(s)) { g.say('Airstrike needs ' + g.airCost(s) + ' Industry.'); return; }
  sel = null; selReach = null; mode = mode === 2 ? 0 : 2;
}
function startAuto() {
  if (!humanTurn() || !g.rt) return; if (mode === 5) { mode = 0; refresh(); return; }
  if (!g.nodes.some(n => g.autoCity(n, me()))) { g.say('You have no city to spawn units in.'); playSfx('deny'); return; }
  cancel(); boxMode = false; mode = 5; playSfx('click'); refresh();
}
const cityName = (n, s) => { if (n.t === NT.HQ) return 'HQ'; const own = g.nodes.filter(c => c.t === NT.CITY && c.owner === s); return 'City ' + (own.indexOf(n) + 1); };
function autoUi(s) {                                                                 // the panel: pickers once, then one row per city that is spawning
  const box = $('f2Auto'), on = !!g.rt && g.winner < 0 && !editing; box.style.display = on ? '' : 'none'; if (!on) return;
  const sel2 = $('f2AutoUnit'); if (!sel2.options.length) UTYPES.forEach((t, i) => { const o = document.createElement('option'); o.value = i; o.textContent = t.label; sel2.appendChild(o); });
  for (const o of sel2.options) { const t = UTYPES[+o.value], txt = t.label + ' (' + t.ind + ' / ' + t.man + ')'; if (o.textContent !== txt) o.textContent = txt; }
  const pick = $('f2AutoPick'), tip = mode === 5 ? 'Cancel: tap a gold-ringed city' : 'Choose a city [C]'; pick.classList.toggle('on', mode === 5); if (pick.textContent !== tip) pick.textContent = tip;
  const list = $('f2AutoList'), live = g.nodes.filter(n => n.auto && n.owner === s);
  for (const row of [...list.children]) if (!live.includes(row.node)) row.remove();
  for (const n of live) {
    let row = [...list.children].find(r => r.node === n);
    if (!row) { row = document.createElement('div'); row.className = 'f2AutoRow'; row.node = n; const txt = document.createElement('span'), x = document.createElement('button'); x.type = 'button'; x.innerHTML = '&times;'; x.title = x.ariaLabel = 'Stop auto-spawning here'; x.addEventListener('click', () => { g.stopAuto(n); playSfx('click'); refresh(); }); row.append(txt, x); list.appendChild(row); }
    const a = n.auto, why = n.aw > 0 ? '' : g.autoWhy(s, n), when = n.aw > 0 ? 'next in ' + Math.ceil(n.aw) + ' s' : why || 'next now';
    setHTMLEl(row.firstChild, '<b>' + cityName(n, s) + ' · ' + UT_ALL[a.t].label + '</b><br>' + (a.left > 0 ? a.left + ' left' : 'no limit') + ' · every ' + a.every + ' s · ' + when);
  }
}
function startFort() {
  if (!humanTurn()) return; const s = me();
  if (mode === 3) { mode = 0; return; }
  const ok = g.nodes.some(n => !g.fortReason(s, n));
  if (!ok) {
    const own = g.nodes.filter(n => n.t === NT.CITY && n.owner === s);
    g.say(!own.length ? 'You have no cities to fortify.' : g.ind[s] < Math.min(...own.filter(n => n.fort < g.fortMax(s)).map(n => g.fortCost(s, n.fort)), 99) ? 'Fortifying needs ' + g.fortCost(s, 0) + ' industry (level 2: ' + g.fortCost(s, 1) + ').' : 'No city can be fortified right now: it must be yours, on your side of the frontline, free of enemies and below level ' + g.fortMax(s) + '.'); playSfx('deny'); return;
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
function buildSel(key) {
  if (!humanTurn() || !sel || sel.dead || sel.side !== me()) return;
  const why = g.buildReason(sel, key); if (why) { g.say(why); playSfx('deny'); return; }
  if (g.buildStruct(sel, key)) select(sel);
}
function depot() { buildSel('DEPOT'); }
function repairSel() { if (!humanTurn() || !sel || sel.dead) return; const why = g.repairReason(sel); if (why) { g.say(why); playSfx('deny'); return; } if (g.repair(sel)) select(sel); }
function sabotageSel() { if (!humanTurn() || !sel || sel.dead) return; const why = g.sabotageReason(sel); if (why) { g.say(why); playSfx('deny'); return; } if (g.sabotage(sel)) select(sel); }
function research(k) { if (humanTurn()) g.research(me(), k); }
function afterTurnChange() {                                                           // a new side is up: who moves, what to play, whether to save
  botStarted = false; botQ = null; botWait = 20;
  if (g.winner >= 0) return;
  if (net) playSfx(g.turn === net.side ? 'yourturn' : 'enemyturn'); else if (duo) { snapshot(); playSfx('pass'); showPass(); } else if (g.isBot(g.turn)) playSfx('enemyturn'); else { snapshot(); playSfx('yourturn'); }
}
function endPlayerTurn() {
  if (editing || (net && net.gone)) return;
  if (!humanTurn()) return;
  if (g.rt) { toggleRt(); return; }
  cancel(); playSfx('endturn'); g.endTurn(); afterTurnChange();
}

// ---- per-tick update (animation + bot sequencing), 40 ticks per second
function animate(u, target) {
  const held = u.hold > 0; if (held) { u.hold--; if (!g.rt) return true; }              // a shot is still in flight at this defender: keep showing it as it was
  let ch = false; const wait = u.hpHold > 0; if (wait) { u.hpHold--; ch = true; }      // an attacker walks to its firing tile at once, but its own damage waits for the shot to land
  let tx = u.x + .5 + (u.gx || 0), ty = u.y + .5 + (u.gy || 0); if (u.anchor) { if (u.anchor.t-- > 0) { tx = u.anchor.x + .5; ty = u.anchor.y + .5; } else u.anchor = null; }
  const dx = tx - u.rx, dy = ty - u.ry, d = Math.hypot(dx, dy);
  if (d > 0.004) { const st = g.rt && d < 0.25 ? d : Math.min(d, d * 0.16 + 0.03); /* Rapid: a marching unit's target already glides, so follow it exactly */ u.rx += dx / d * st; u.ry += dy / d * st; ch = true; } else { u.rx = tx; u.ry = ty; }
  if (wait || held) return true;
  if (Math.abs(u.vhp - u.hp) > 0.3) { u.vhp += (u.hp - u.vhp) * 0.14; ch = true; } else u.vhp = u.hp;
  if (g.rt && u.trail > u.vhp) { u.trail = Math.max(u.vhp, u.trail - 0.7); ch = true; } else u.trail = u.vhp;      // the health just lost lingers for a moment
  if (Math.abs(u.vis - target) > 0.001) { u.vis += Math.sign(target - u.vis) * (g.rt && !target ? 0.035 : 0.06); if (Math.abs(u.vis - target) < 0.06) u.vis = target; ch = true; }
  return ch;
}
const movingAny = () => g.units.some(u => Math.abs(u.rx - u.x - .5) > 0.01 || Math.abs(u.ry - u.y - .5) > 0.01);
function tick() {
  if (!g) return;
  let ch = false;
  for (const u of g.units) { u.prx = u.rx; u.pry = u.ry; }
  for (const u of g.units) ch = animate(u, 1) || ch;
  for (let i = g.ghosts.length - 1; i >= 0; i--) { const u = g.ghosts[i]; animate(u, 0); ch = true; if (u.vis <= 0.01) g.ghosts.splice(i, 1); }
  for (const n of g.nodes) {
    const sp = n.contest > 0 ? 0.5 : 1;                                             // a contested city splits its influence, so the frontline runs through it
    for (let s = 0; s < 3; s++) { const tp = n.owner === s ? sp : (n.contest > 0 && n.cBy === s ? 0.5 : 0); if (Math.abs(n.v[s] - tp) > 0.002) { n.v[s] += (tp - n.v[s]) * 0.07 + Math.sign(tp - n.v[s]) * 0.004; ch = true; } else n.v[s] = tp; }
  }
  { const sig = g.nodes.length + ':' + g.nodes.map(n => n.owner + n.t.label[0] + n.fort).join(''); if (sig !== nodeSig) { nodeSig = sig; dirty = true; } }      // a structure built, captured or destroyed moves the frontline at once
  if (g.rt && net && g.online) { if (netClock()) ch = true; if (sel && sel.dead) cancel(); }      // online Rapid: the clock is shared and does not stop for menus
  else if (g.rt && g.winner < 0 && !rtPaused && !editing && !anyPanel()) {       // Rapid: the clock runs
    const dt = 0.025 * rtSpeed; g.rtTick(dt); for (let s = 1; s < g.ns; s++) if (bots[s]) rtThink(g, bots[s], bots[s].diff, dt);
    if (sel && sel.dead) cancel(); ch = true; if ((rtSaveT += 0.025) > 4) { rtSaveT = 0; snapshot(); }
  }
  if (ch || g.fx.length) stirAt = performance.now();
  if (ch) dirty = true;
  for (let i = g.fx.length - 1; i >= 0; i--) { const f = g.fx[i]; if (++f.age > f.life) g.fx.splice(i, 1); }
  if (!duo && !g.rt) botStep(!ch || !movingAny());
  if (g.winner >= 0 && overT >= 0) { if (overT === 0) { if (!g.online) clearSave(); playSfx(net ? (g.winner === net.side ? 'win' : 'lose') : duo || g.winner === P ? 'win' : 'lose'); } if (++overT > 55 && !panels.help.classList.contains('show')) { overT = -1; showOver(); } }
}
function botStep(idle) {
  if (g.winner >= 0 || !g.isBot(g.turn)) return;
  const bot = bots[g.turn];
  if (!bot) { g.endTurn(); afterTurnChange(); return; }
  if (botWait > 0) { botWait--; return; }
  if (!idle) return;
  if (!botStarted) { bot.economy(); botQ = bot.order(); botStarted = true; botWait = 12; return; }
  if (pendA) { if (!pendA.dead && !pendD.dead) g.attack(pendA, pendD); pendA = pendD = null; botWait = 16; return; }
  while (botQ.length) {
    const u = botQ.shift(); if (u.dead) continue;
    if (u.t.role === 'conv' && bot.tryHeal && bot.tryHeal(u)) { botWait = 10; return; }          // a hurt convoy truck is patched up before anything else
    const p = bot.plan(u); if (!p) continue;
    if (p.build) { g.buildStruct(u, p.build); botWait = 10; return; }
    if (p.heal) { g.heal(u); botWait = 10; return; }
    if (p.repair) { g.repair(u); botWait = 10; return; }
    const mv = p.x !== u.x || p.y !== u.y;
    if (mv) g.move(u, p.x, p.y, p.cost);
    if (p.sabo && !u.dead) { g.sabotage(u, p.sabo); botWait = 10; return; }
    if (p.target) { pendA = u; pendD = p.target; }
    botWait = mv ? 4 : 1; return;
  }
  g.endTurn(); afterTurnChange(); if (sel) select(sel);
}

// ---- influence field + the frontlines. Every side has its own field; where a side leads the strongest rival by more than NEUT it holds the ground (side colour),
// anywhere else nobody in particular does: neutral ground, drawn clear. Each side gets a coloured line along the edge of its territory and the true zero line
// (where the leader changes) is drawn clear, in the middle of the neutral band.
const SIDE_RGB = SIDE_COL.map(c => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]);
let domA = [], frontT = [[], [], []], frontZ = [], gy2 = new Float64Array(0), gye = gy2;
function addSource(a, cx, cy, w) {
  if (Math.abs(w) < 1e-4) return;
  if (gy2.length !== NY) { gy2 = new Float64Array(NY); gye = new Float64Array(NY); }
  for (let j = 0; j < NY; j++) { const dy = j / RES - cy; gy2[j] = dy * dy; gye[j] = Math.exp(-dy * dy / 9.5); }      // the bell is separable, so its exponentials are worked out once per row and column: the frontline can follow every frame
  for (let i = 0; i < NX; i++) {
    const dx = i / RES - cx, dx2 = dx * dx, base = i * NY, ex = w * Math.exp(-dx2 / 9.5), wide = w * 0.22 * 25, far = 25 + dx2;
    for (let j = 0; j < NY; j++) a[base + j] += wide / (far + gy2[j]) + (dx2 + gy2[j] < 150 ? ex * gye[j] : 0);
  }
}
function contour(a, lvl) {                                                          // marching squares: the line where field == lvl
  const segs = [], s = 1 / RES, F = (i, j) => a[i * NY + j];
  const seg = (e, p, q) => segs.push(e[p * 2] * s, e[p * 2 + 1] * s, e[q * 2] * s, e[q * 2 + 1] * s);
  for (let i = 0; i < NX - 1; i++) for (let j = 0; j < NY - 1; j++) {
    const A = F(i, j), Bv = F(i + 1, j), Cv = F(i + 1, j + 1), D = F(i, j + 1), pa = A > lvl, pb = Bv > lvl, pc = Cv > lvl, pd = D > lvl;
    if (pa === pb && pb === pc && pc === pd) continue;
    const e = [0, 0, 0, 0, 0, 0, 0, 0], has = [false, false, false, false];
    if (pa !== pb) { has[0] = true; e[0] = i + (A - lvl) / (A - Bv); e[1] = j; }
    if (pb !== pc) { has[1] = true; e[2] = i + 1; e[3] = j + (Bv - lvl) / (Bv - Cv); }
    if (pd !== pc) { has[2] = true; e[4] = i + (D - lvl) / (D - Cv); e[5] = j + 1; }
    if (pa !== pd) { has[3] = true; e[6] = i; e[7] = j + (A - lvl) / (A - D); }
    const idx = []; for (let k = 0; k < 4; k++) if (has[k]) idx.push(k);
    if (idx.length === 2) seg(e, idx[0], idx[1]);
    else if (idx.length === 4) { const center = (A + Bv + Cv + D) / 4 > lvl; if (center === pa) { seg(e, 0, 3); seg(e, 1, 2); } else { seg(e, 0, 1); seg(e, 2, 3); } }
  }
  return segs;
}
function computeField() {
  const ns = g.ns, N = NX * NY; if (!tintData || field[0].length !== N) sizeBuffers();
  if (domA.length !== 3 || domA[0].length !== N) domA = [0, 1, 2].map(() => new Float32Array(N));
  for (let s = 0; s < ns; s++) field[s].fill(0);
  const wt = u => u.t.infl * u.vis * (0.35 + 0.65 * u.vhp / 100);
  for (const u of g.units) addSource(field[u.side], u.rx, u.ry, wt(u));                 // the true field: in fog of war the fog hides it, see draw()
  for (const u of g.ghosts) addSource(field[u.side], u.rx, u.ry, wt(u));
  for (const n of g.nodes) for (let s = 0; s < ns; s++) if (n.v[s] > 0.001) addSource(field[s], n.x + .5, n.y + .5, n.t.infl * n.v[s]);
  for (let i = 0; i < N; i++) for (let s = 0; s < ns; s++) { let m = -1e9; for (let k = 0; k < ns; k++) if (k !== s && field[k][i] > m) m = field[k][i]; domA[s][i] = field[s][i] - m; }
  const d = tintData.data;                                                          // territory tint, one texel per field sample
  for (let i = 0; i < N; i++) {
    let top = 0; for (let s = 1; s < ns; s++) if (field[s][i] > field[top][i]) top = s;
    const D = domA[top][i], o = i * 4, ij = ((i % NY) * NX + ((i / NY) | 0)) * 4;      // the field is stored column by column, the image row by row
    if (D > NEUT) { const c = SIDE_RGB[top]; d[ij] = c[0]; d[ij + 1] = c[1]; d[ij + 2] = c[2]; d[ij + 3] = Math.round(32 + 46 * Math.tanh((D - NEUT) * 2)); }
    else { const k = 1 - Math.max(0, D) / NEUT; d[ij] = 238; d[ij + 1] = 244; d[ij + 2] = 255; d[ij + 3] = Math.round(58 * k * k + 6); }
  }
  tintCtx.putImageData(tintData, 0, 0);
  frontT = [0, 1, 2].map(s => s < ns ? contour(domA[s], NEUT) : []);
  const z = []; for (let s = 0; s < ns; s++) { const c = contour(domA[s], 0); for (let q = 0; q < c.length; q++) z.push(c[q]); } frontZ = z;
}

// ---- drawing
const rgbJ = (r, g_, b) => 'rgb(' + r + ',' + g_ + ',' + b + ')';
function rr(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
function shade(hex, f) { const n = parseInt(hex.slice(1), 16); return rgbJ(Math.min(255, Math.round((n >> 16) * f)), Math.min(255, Math.round(((n >> 8) & 255) * f)), Math.min(255, Math.round((n & 255) * f))); }
const terrK = () => Math.max(8, Math.min(48, Math.round(ts * dpr / 4) * 4));
function mulberry(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function buildTerrain() {                                                            // the cartoon grid: one flat-coloured cell per tile with its own little symbols
  const k = terrK(); terrainK = k;
  if (!terrainCv) terrainCv = document.createElement('canvas');                      // the same canvas every time: phones are slow to give back the memory of old ones
  terrainCv.width = W * k; terrainCv.height = H * k; const t = terrainCv.getContext('2d'), u = k / 24;
  if (!t) { terrainK = -1; terrainCv = null; return; }
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) {
    const h = ((Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) & 0xffff), v = h % 13 - 6, r = mulberry(h), tt = g.ter[x][y], px = x * k, py = y * k;
    let base;
    if (tt === TERR.FOREST) base = rgbJ(92 + v, 130 + v, 84 + v); else if (tt === TERR.HILL) base = rgbJ(176 + v, 158 + v, 112 + v);
    else if (tt === TERR.MOUNTAIN) base = rgbJ(128 + v, 128 + v, 134 + v); else if (tt === TERR.WATER) base = rgbJ(84 + v, 128 + v, 178 + v);
    else if (tt === TERR.DESERT) base = rgbJ(222 + v, 196 + v, 130 + v); else if (tt === TERR.SWAMP) base = rgbJ(96 + v, 112 + v, 84 + v);
    else if (tt === TERR.TUNDRA) base = rgbJ(206 + v, 222 + v, 234 + v); else if (tt === TERR.SHALLOWS) base = rgbJ(122 + v, 178 + v, 204 + v);
    else base = rgbJ(146 + v, 170 + v, 108 + v);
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
    } else if (tt === TERR.DESERT) {                                                 // sand: dune ripples and the odd cactus
      t.strokeStyle = 'rgba(160,120,50,.55)'; t.lineWidth = 1.5 * u;
      t.beginPath(); t.ellipse(px + k * .34, py + k * .5, k * .26, k * .13, 0, Math.PI, 2 * Math.PI); t.stroke();
      t.beginPath(); t.ellipse(px + k * .68, py + k * .78, k * .22, k * .1, 0, Math.PI, 2 * Math.PI); t.stroke();
      if (r() < 0.22) { const cx = px + k * (.3 + r() * .4), cy = py + k * (.25 + r() * .2); t.strokeStyle = rgbJ(70, 120, 60); t.lineWidth = 2.2 * u; t.beginPath(); t.moveTo(cx, cy + 5 * u); t.lineTo(cx, cy - 3 * u); t.moveTo(cx - 3 * u, cy); t.lineTo(cx - 3 * u, cy - 2 * u); t.moveTo(cx + 3 * u, cy + 1 * u); t.lineTo(cx + 3 * u, cy - 1.5 * u); t.moveTo(cx - 3 * u, cy); t.lineTo(cx + 3 * u, cy + 1 * u); t.stroke(); }
    } else if (tt === TERR.SWAMP) {                                                  // marsh: murky puddles and reeds
      t.fillStyle = 'rgba(52,86,92,.62)';
      for (let i = 0; i < 2; i++) { t.beginPath(); t.ellipse(px + k * (.3 + i * .4), py + k * (.35 + i * .3), k * .2, k * .1, 0, 0, 6.283); t.fill(); }
      t.strokeStyle = rgbJ(58, 74, 44); t.lineWidth = 1.4 * u;
      for (let i = 0; i < 4; i++) { const sx = px + k * (.12 + r() * .76), sy = py + k * (.45 + r() * .4); t.beginPath(); t.moveTo(sx, sy); t.lineTo(sx + (r() - .5) * 2 * u, sy - 5 * u); t.stroke(); }
    } else if (tt === TERR.TUNDRA) {                                                 // frozen ground: snow drifts, frosty rocks and a pine
      t.fillStyle = 'rgba(255,255,255,.75)';
      for (let i = 0; i < 4; i++) { t.beginPath(); t.arc(px + k * (.15 + r() * .7), py + k * (.15 + r() * .7), (1.4 + r() * 1.4) * u, 0, 6.283); t.fill(); }
      if (r() < 0.32) { const cx = px + k * (.3 + r() * .4), cy = py + k * .7; t.fillStyle = rgbJ(86, 120, 120); t.beginPath(); t.moveTo(cx, cy - 9 * u); t.lineTo(cx + 4 * u, cy); t.lineTo(cx - 4 * u, cy); t.closePath(); t.fill(); t.fillStyle = '#fff'; t.beginPath(); t.moveTo(cx, cy - 9 * u); t.lineTo(cx + 1.8 * u, cy - 5 * u); t.lineTo(cx - 1.8 * u, cy - 5 * u); t.closePath(); t.fill(); }
    } else if (tt === TERR.SHALLOWS) {                                               // ford: pale water with sandy bars
      t.fillStyle = 'rgba(232,214,160,.7)';
      for (let i = 0; i < 3; i++) { t.beginPath(); t.ellipse(px + k * (.2 + r() * .6), py + k * (.2 + r() * .6), 3.4 * u, 1.6 * u, 0, 0, 6.283); t.fill(); }
      t.strokeStyle = 'rgba(255,255,255,.4)'; t.lineWidth = 1.1 * u; t.beginPath(); t.ellipse(px + k * .5, py + k * .5, k * .24, 2.6 * u, 0, Math.PI, 2 * Math.PI); t.stroke();
    }
  }
}

// ---- particles and persistent battlefield marks
const parts = []; let lastDrawT = 0, scars = [], scarsFor = null;
function spawn2(x, y, vx, vy, life, r, c, kind, g0) { if (parts.length < 420) parts.push({ x, y, vx, vy, life, age: 0, r, c, kind: kind || 0, g0: g0 || 0 }); }
function updateParts(dt) { for (let i = parts.length - 1; i >= 0; i--) { const p = parts[i]; p.age += dt; if (p.age >= p.life) { parts.splice(i, 1); continue; } p.x += p.vx * dt; p.y += p.vy * dt; p.vy += p.g0 * dt; p.vx *= (1 - dt * .8); } }
function drawParts() {
  for (const p of parts) {
    const k = p.age / p.life, x = ox + p.x * ts, y = oy + p.y * ts;
    if (p.kind === 0) { ctx.globalAlpha = (1 - k) * .55; ctx.fillStyle = p.c; ctx.beginPath(); ctx.arc(x, y, ts * p.r * (.6 + k * 1.1), 0, 6.283); ctx.fill(); }                 // smoke / dust
    else if (p.kind === 1) { ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = (1 - k); ctx.fillStyle = p.c; ctx.beginPath(); ctx.arc(x, y, ts * p.r * (1 - k * .6), 0, 6.283); ctx.fill(); ctx.globalCompositeOperation = 'source-over'; }  // spark
  }
  ctx.globalAlpha = 1;
}
function addScar(x, y, r) { if (scarsFor !== g) { scars = []; scarsFor = g; } scars.push({ x, y, r, a: 1 }); if (scars.length > 70) scars.shift(); }



// ---- structures and units: the original flat badges and symbols, plus the new ones
function drawNode(n0) {
  const seen = nodeSeen(n0), n = seen ? n0 : Object.assign(Object.create(Object.getPrototypeOf(n0)), n0, { owner: -1, fort: 0, contest: 0 });          // in the fog a structure shows as neutral, whoever holds it
  const cx = ox + (n.x + .5) * ts, cy = oy + (n.y + .5) * ts, s = ts * 0.86, oc = n.owner < 0 ? '#bebebe' : SIDE_COL[n.owner], u = ts / 24, T = performance.now() / 1000;
  rr(ctx, cx - s / 2, cy - s / 2, s, s, 6 * u); ctx.fillStyle = 'rgba(8,14,36,.82)'; ctx.fill();
  if (n.contest > 0) {                                                              // contested: the border alternates between the two sides' colours
    ctx.lineWidth = 2.6; ctx.setLineDash([5, 5]); ctx.lineDashOffset = -T * 14; ctx.strokeStyle = oc; ctx.stroke();
    ctx.lineDashOffset = -T * 14 + 5; ctx.strokeStyle = SIDE_COL[n.cBy]; ctx.stroke(); ctx.setLineDash([]);
  } else { ctx.strokeStyle = oc; ctx.lineWidth = 2; ctx.stroke(); }
  if (n.fort > 0) { rr(ctx, cx - s / 2 + 3 * u, cy - s / 2 + 3 * u, s - 6 * u, s - 6 * u, 4 * u); ctx.strokeStyle = '#ffe27a'; ctx.lineWidth = 1.4; ctx.stroke(); }
  ctx.fillStyle = n.owner < 0 ? '#e6e6e6' : shade(oc, 1.35); ctx.strokeStyle = ctx.fillStyle;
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
  } else if (n.t === NT.FARM) {                                                     // barn with a door, and a silo
    ctx.fillRect(cx - 8 * u, cy - 2 * u, 11 * u, 9 * u);
    ctx.beginPath(); ctx.moveTo(cx - 9 * u, cy - 2 * u); ctx.lineTo(cx - 2.5 * u, cy - 8 * u); ctx.lineTo(cx + 4 * u, cy - 2 * u); ctx.closePath(); ctx.fill();
    ctx.fillRect(cx + 4.5 * u, cy - 3 * u, 4 * u, 10 * u); ctx.beginPath(); ctx.arc(cx + 6.5 * u, cy - 3 * u, 2 * u, Math.PI, 0); ctx.fill();
    ctx.fillStyle = 'rgb(8,14,36)'; ctx.fillRect(cx - 5 * u, cy + 1 * u, 5 * u, 6 * u); ctx.strokeStyle = ctx.fillStyle = 'rgb(8,14,36)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(cx - 5 * u, cy + 1 * u); ctx.lineTo(cx, cy + 7 * u); ctx.moveTo(cx, cy + 1 * u); ctx.lineTo(cx - 5 * u, cy + 7 * u); ctx.stroke();
  } else if (n.t === NT.MINE) {                                                     // ore gem on a pick
    ctx.beginPath(); ctx.moveTo(cx, cy - 7 * u); ctx.lineTo(cx + 6 * u, cy - 1 * u); ctx.lineTo(cx, cy + 6 * u); ctx.lineTo(cx - 6 * u, cy - 1 * u); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgb(8,14,36)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(cx - 6 * u, cy - 1 * u); ctx.lineTo(cx + 6 * u, cy - 1 * u); ctx.moveTo(cx, cy - 7 * u); ctx.lineTo(cx - 2 * u, cy - 1 * u); ctx.lineTo(cx, cy + 6 * u); ctx.stroke();
  } else if (n.t === NT.BUNKER) {                                                   // dome with a firing slit
    ctx.beginPath(); ctx.arc(cx, cy + 3 * u, 8 * u, Math.PI, 0); ctx.closePath(); ctx.fill(); ctx.fillRect(cx - 8 * u, cy + 3 * u, 16 * u, 3 * u);
    ctx.fillStyle = 'rgb(8,14,36)'; ctx.fillRect(cx - 4 * u, cy - 1.5 * u, 8 * u, 2 * u);
  } else if (n.t === NT.HOSPITAL) {                                                 // cross
    ctx.fillRect(cx - 2.6 * u, cy - 7 * u, 5.2 * u, 14 * u); ctx.fillRect(cx - 7 * u, cy - 2.6 * u, 14 * u, 5.2 * u);
  } else if (n.t === NT.RADAR) {                                                    // dish on a mast, with a signal arc
    ctx.lineWidth = 2.2 * u; ctx.lineCap = 'round'; ctx.beginPath(); ctx.arc(cx - 1 * u, cy + 1 * u, 6 * u, Math.PI * .95, Math.PI * 1.95); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - 1 * u, cy + 1 * u); ctx.lineTo(cx - 1 * u, cy + 6.5 * u); ctx.moveTo(cx - 4 * u, cy + 6.5 * u); ctx.lineTo(cx + 2 * u, cy + 6.5 * u); ctx.stroke();
    ctx.lineWidth = 1.2 * u; ctx.beginPath(); ctx.arc(cx + 1 * u, cy - 3 * u, 3.2 * u, -Math.PI * .45, Math.PI * .05); ctx.stroke(); ctx.beginPath(); ctx.arc(cx + 1 * u, cy - 3 * u, 5.6 * u, -Math.PI * .45, Math.PI * .05); ctx.stroke(); ctx.lineCap = 'butt';
  }
  if (n.fort > 0) {                                                                 // fortification level badge
    const lab = ['I', 'II', 'III'][n.fort - 1], bw = (n.fort === 1 ? 9 : n.fort === 2 ? 14 : 19) * u, bx = cx + s / 2 - bw + 2 * u, by = cy - s / 2 - 5 * u;
    rr(ctx, bx, by, bw, 10 * u, 3 * u); ctx.fillStyle = '#ffe27a'; ctx.fill();
    ctx.fillStyle = '#2a2000'; ctx.font = 'bold ' + Math.max(7, 8 * u) + 'px ' + SANS_; ctx.textAlign = 'center'; ctx.fillText(lab, bx + bw / 2, by + 8 * u);
  }
  if (n.contest > 0) {                                                              // rounds left until the city falls
    ctx.fillStyle = '#ff9d2e'; ctx.beginPath(); ctx.arc(cx + s / 2 - 1 * u, cy + s / 2 - 1 * u, 6 * u, 0, 6.283); ctx.fill();
    ctx.fillStyle = '#2a1400'; ctx.font = 'bold ' + Math.max(8, 9 * u) + 'px ' + SANS_; ctx.textAlign = 'center'; ctx.fillText(String(n.contest), cx + s / 2 - 1 * u, cy + s / 2 + 2.2 * u);
  }
}
function face(u, a) { u._a = a; }
let kicks = new Map();
function shotKicks() {                                                               // Rapid: how each unit leans, recoils and flinches for the shots in the air
  const m = new Map(), of = u => { let k = m.get(u); if (!k) m.set(u, k = { x: 0, y: 0, flash: 0 }); return k; };
  for (const f of g.fx) {
    if (!f.fly || f.age < -f.wind) continue;
    const dx = f.x2 - f.x, dy = f.y2 - f.y, L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L, a = of(f.au), t = f.age;
    let push = 0;
    if (t < 0) { const p = 1 + t / Math.max(1, f.wind); push = -0.13 * p * p; }                                    // drawing back
    else if (t < 11) push = f.au.t.range > 1 ? -0.22 * (1 - t / 11) : 0.34 * Math.sin(Math.PI * t / 11) - 0.13 * Math.max(0, 1 - t / 3);      // recoil, or a lunge at the enemy
    a.x += ux * push; a.y += uy * push;
    const hit = t - f.fly; if (hit >= 0 && hit < 14) { const d = of(f.du), q = 1 - hit / 14, jit = Math.sin(hit * 2.3) * 0.08 * q; d.x += ux * 0.13 * q - uy * jit; d.y += uy * 0.13 * q + ux * jit; d.flash = Math.max(d.flash, q); }
  }
  return m;
}
function drawUnit(u, ghost) {
  const k = kicks.get(u), cx = ox + (u.rx + (k ? k.x : 0)) * ts, cy = oy + (u.ry + (k ? k.y : 0)) * ts, w = ts * 0.8, h = ts * 0.58, spent = !ghost && humanTurn() && u.side === me() && (g.rt ? u.train > 0 : u.mp <= 0 && u.attacked);
  ctx.save(); ctx.globalAlpha = clamp(u.vis, 0, 1) * (spent ? 0.72 : 1) * (fogV && u.side !== me() ? 1 - .7 * fogAt(u.rx, u.ry) : 1);      // an enemy at the edge of your sight is seen through the mist
  rr(ctx, cx - w / 2 + 1.5, cy - h / 2 + 2, w, h, 5); ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fill();
  const c = SIDE_COL[u.side], gr = gradOf('u' + u.side + '|' + h, () => ctx.createLinearGradient(0, -h / 2, 0, h / 2), 0, shade(c, 1.43), 1, shade(c, 0.7));
  ctx.translate(0, cy); rr(ctx, cx - w / 2, -h / 2, w, h, 5); ctx.fillStyle = gr; ctx.fill(); ctx.translate(0, -cy);
  const picked = u === sel || (!ghost && grp.includes(u)); ctx.strokeStyle = picked ? '#ffe65a' : 'rgb(15,18,24)'; ctx.lineWidth = picked ? 2.6 : 1.5; ctx.stroke();
  ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff'; ctx.lineWidth = 1.7; ctx.lineJoin = 'round';
  const sw = w * 0.3, sh = h * 0.32, T = u.t; ctx.beginPath();
  if (T === UT.INF) { ctx.moveTo(cx - sw, cy - sh); ctx.lineTo(cx + sw, cy + sh); ctx.moveTo(cx - sw, cy + sh); ctx.lineTo(cx + sw, cy - sh); ctx.stroke(); }
  else if (T === UT.ARMOR) { ctx.ellipse(cx, cy, sw, sh, 0, 0, 6.283); ctx.stroke(); }
  else if (T === UT.ART) { ctx.arc(cx, cy, sh * 0.75, 0, 6.283); ctx.fill(); }
  else if (T === UT.RECON) { ctx.moveTo(cx - sw, cy + sh); ctx.lineTo(cx + sw, cy - sh); ctx.stroke(); }
  else if (T === UT.ENG) { ctx.arc(cx, cy, sh * 0.62, 0, 6.283); ctx.stroke(); ctx.beginPath(); for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2; ctx.moveTo(cx + Math.cos(a) * sh * .62, cy + Math.sin(a) * sh * .62); ctx.lineTo(cx + Math.cos(a) * sh * 1.1, cy + Math.sin(a) * sh * 1.1); } ctx.stroke(); }
  else if (T === UT.AA) { for (const dy of [-.15, .62]) { ctx.moveTo(cx - sw * .9, cy + sh * (dy + .55)); ctx.lineTo(cx, cy + sh * (dy - .35)); ctx.lineTo(cx + sw * .9, cy + sh * (dy + .55)); } ctx.stroke(); }
  else if (T === UT.ROCKET) { ctx.moveTo(cx, cy - sh * 1.05); ctx.lineTo(cx + sw * .5, cy + sh * .55); ctx.lineTo(cx + sw * .85, cy + sh * 1.05); ctx.lineTo(cx - sw * .85, cy + sh * 1.05); ctx.lineTo(cx - sw * .5, cy + sh * .55); ctx.closePath(); ctx.fill(); }
  else if (T === UT.COMMANDO) { ctx.moveTo(cx, cy - sh * 1.15); ctx.lineTo(cx + sw * .38, cy - sh * .3); ctx.lineTo(cx + sw * 1.05, cy); ctx.lineTo(cx + sw * .38, cy + sh * .3); ctx.lineTo(cx, cy + sh * 1.15); ctx.lineTo(cx - sw * .38, cy + sh * .3); ctx.lineTo(cx - sw * 1.05, cy); ctx.lineTo(cx - sw * .38, cy - sh * .3); ctx.closePath(); ctx.fill(); }
  else if (T === UT.CONVOY) { ctx.lineWidth = 2.2; ctx.strokeRect(cx - sw * 1.05, cy - sh * .8, sw * 1.2, sh * 1.5); ctx.beginPath(); ctx.moveTo(cx + sw * .15, cy - sh * .1); ctx.lineTo(cx + sw * .8, cy - sh * .1); ctx.lineTo(cx + sw * 1.05, cy + sh * .25); ctx.lineTo(cx + sw * 1.05, cy + sh * .7); ctx.lineTo(cx + sw * .15, cy + sh * .7); ctx.closePath(); ctx.stroke(); ctx.beginPath(); ctx.arc(cx - sw * .55, cy + sh * .8, sh * .22, 0, 6.283); ctx.arc(cx + sw * .6, cy + sh * .8, sh * .22, 0, 6.283); ctx.fill(); }
  else if (T === UT.SIEGE) { ctx.lineWidth = 2.8; ctx.ellipse(cx - sw * .15, cy, sw * .85, sh * .95, 0, 0, 6.283); ctx.stroke(); ctx.beginPath(); ctx.lineWidth = 2.4; ctx.moveTo(cx, cy); ctx.lineTo(cx + sw * 1.35, cy); ctx.stroke(); }
  if (k && k.flash) { rr(ctx, cx - w / 2, cy - h / 2, w, h, 5); ctx.fillStyle = 'rgba(255,255,255,' + (0.8 * k.flash * k.flash).toFixed(3) + ')'; ctx.fill(); }
  const f = clamp(u.vhp / 100, 0, 1);
  ctx.fillStyle = 'rgba(0,0,0,.67)'; ctx.fillRect(cx - w / 2, cy + h / 2 + 1, w, 3.5);
  if (g.rt && u.trail > u.vhp) { ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.fillRect(cx - w / 2 + w * f, cy + h / 2 + 1, w * (clamp(u.trail / 100, 0, 1) - f), 3.5); }
  ctx.fillStyle = f > 0.6 ? 'rgb(90,220,90)' : f > 0.3 ? 'rgb(240,200,60)' : 'rgb(240,70,60)'; ctx.fillRect(cx - w / 2, cy + h / 2 + 1, w * f, 3.5);
  ctx.fillStyle = 'rgb(255,240,150)'; for (let i = 0; i < u.entr; i++) ctx.fillRect(cx - w / 2 + 2 + i * 4, cy - h / 2 - 3, 3, 2.5);
  if (!ghost && u.cd > 0) {                                                         // cooldown badge: a rocket still reloading, a commando recovering
    const br = Math.max(5, ts * .2), bx = cx - w / 2 + br * .4, by = cy - h / 2 - br * .1;
    ctx.fillStyle = 'rgba(8,14,36,.92)'; ctx.beginPath(); ctx.arc(bx, by, br, 0, 6.283); ctx.fill(); ctx.strokeStyle = '#ff7ac8'; ctx.lineWidth = 1.6; ctx.beginPath(); ctx.arc(bx, by, br - .5, -Math.PI / 2, -Math.PI / 2 + 6.283 * (1 - u.cd / ((T.reload || T.sab || 3) * g.beat))); ctx.stroke();
    ctx.fillStyle = '#ffd3ec'; ctx.font = 'bold ' + Math.max(7, br * 1.15) + 'px ' + SANS_; ctx.textAlign = 'center'; ctx.fillText(String(Math.ceil(u.cd)), bx, by + br * .4);
  }
  if (!ghost && !g.sup[u.side][u.x][u.y]) {
    ctx.fillStyle = 'rgb(255,60,60)'; ctx.beginPath(); ctx.arc(cx + w / 2 - 0.5, cy - h / 2 - 0.5, 5.5, 0, 6.283); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = 'bold 10px ' + SANS_; ctx.textAlign = 'center'; ctx.fillText('!', cx + w / 2 - 0.5, cy - h / 2 + 3);
  }
  ctx.restore();
}
function outlined(s, x, y, c) { ctx.lineJoin = 'round'; ctx.lineWidth = 3; ctx.strokeStyle = '#000'; ctx.strokeText(s, x, y); ctx.fillStyle = c; ctx.fillText(s, x, y); }
const tile = (x, y, c) => { ctx.fillStyle = c; ctx.fillRect(ox + x * ts + 1, oy + y * ts + 1, ts - 1, ts - 1); };
const tileSoft = (x, y, c, a) => { const px = ox + x * ts, py = oy + y * ts; ctx.globalAlpha = a === undefined ? 1 : a; ctx.fillStyle = c; rr(ctx, px + 1.5, py + 1.5, ts - 3, ts - 3, Math.max(2, ts * .16)); ctx.fill(); ctx.globalAlpha = 1; };


// ---- combat effects
function drawShot(f) {                                                               // Rapid: aim line, then tracers / shell / rockets that travel to the target, then the hit
  const au = f.au, du = f.du, T = au.t, t = f.age, F = f.fly;
  if (t <= 0) { f.x = au.rx; f.y = au.ry; }                                          // it leaves from where the shooter is now...
  if (t < F) { f.x2 = du.rx; f.y2 = du.ry; }                                         // ...and follows its target until it lands
  const X = ox + f.x * ts, Y = oy + f.y * ts, X2 = ox + f.x2 * ts, Y2 = oy + f.y2 * ts, dx = X2 - X, dy = Y2 - Y, L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
  const arc = T === UT.ART, rocket = T === UT.ROCKET, heavy = T === UT.ARMOR || T === UT.SIEGE, mx = X + ux * ts * .42, my = Y + uy * ts * .42;
  ctx.save(); ctx.lineCap = 'round';
  if (t < 0) {                                                                       // taking aim
    const p = 1 + t / Math.max(1, f.wind);
    if (seenU(au)) { ctx.strokeStyle = 'rgba(' + SIDE_RGB[au.side].join(',') + ',' + (.75 * p).toFixed(3) + ')'; ctx.lineWidth = 2; ctx.setLineDash([3, 5]); ctx.lineDashOffset = -p * 24; ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(mx + (X2 - mx) * p, my + (Y2 - my) * p); ctx.stroke(); ctx.setLineDash([]);
      ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = 'rgba(255,220,120,' + (.8 * p).toFixed(3) + ')'; ctx.beginPath(); ctx.arc(mx, my, ts * .11 * p, 0, 6.283); ctx.fill(); }
    ctx.restore(); return;
  }
  if (!f._fired) { f._fired = true; for (let i = 0; i < (rocket || heavy || arc ? 7 : 4); i++) spawn2(f.x + ux * .45, f.y + uy * .45, ux * (.6 + Math.random()) + (Math.random() - .5) * .5, uy * (.6 + Math.random()) + (Math.random() - .5) * .5, .28, .05, '#ffd35a', 1, 0); spawn2(f.x + ux * .45, f.y + uy * .45, ux * .25, uy * .25 - .2, .7, rocket || arc ? .2 : .12, 'rgba(90,86,80,1)', 0, 0); }
  ctx.globalCompositeOperation = 'lighter';
  if (t < 7) { const fa = 1 - t / 7, r = ts * (heavy || arc || rocket ? .72 : .46), gr = ctx.createRadialGradient(mx, my, 0, mx, my, r); gr.addColorStop(0, 'rgba(255,240,170,' + fa + ')'); gr.addColorStop(1, 'rgba(255,150,40,0)'); ctx.fillStyle = gr; ctx.fillRect(mx - r, my - r, r * 2, r * 2); }
  const n = arc || heavy ? 1 : rocket ? 4 : 3;                                         // one shell, a salvo of rockets, or a short burst
  for (let i = 0; i < n; i++) {
    const t0 = i * (rocket ? 2.4 : 2), p = (t - t0) / Math.max(4, F - t0); if (p < 0 || p > 1) continue;
    const spread = n > 1 ? (i - (n - 1) / 2) * ts * (rocket ? .3 : .09) : 0, at = q => { const bow = Math.sin(Math.PI * q); return [X + dx * q - uy * spread * bow, Y + dy * q + ux * spread * bow - (arc ? bow * ts * 1.5 : rocket ? bow * ts * .7 : 0)]; };
    const [hx2, hy2] = at(p), [tx, ty] = at(Math.max(0, p - (arc || rocket ? .16 : .3)));
    ctx.strokeStyle = arc || rocket ? 'rgba(255,170,70,.75)' : 'rgba(255,240,190,.9)'; ctx.lineWidth = heavy ? 4 : arc || rocket ? 3 : 2; ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(hx2, hy2); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(hx2, hy2, heavy || arc ? 3.8 : rocket ? 3 : 1.9, 0, 6.283); ctx.fill();
    if ((arc || rocket) && Math.random() < .5) spawn2((tx - ox) / ts, (ty - oy) / ts, 0, -.1, .55, .09, 'rgba(120,116,108,1)', 0, 0);
    if (arc) { ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.beginPath(); ctx.ellipse(X + dx * p, Y + dy * p, 4, 2, 0, 0, 6.283); ctx.fill(); ctx.globalCompositeOperation = 'lighter'; }
  }
  if (t >= F) {                                                                      // the hit
    const ik = (t - F) / (f.life - F), big = arc || rocket || heavy;
    if (!f._hit) { f._hit = true; addScar(f.x2, f.y2, big ? .34 : .16); for (let i = 0; i < (big ? 12 : 7); i++) spawn2(f.x2, f.y2, (Math.random() - .5) * 2, (Math.random() - .8) * 1.5, .5, .05, '#ffb347', 1, 3); for (let i = 0; i < (big ? 6 : 3); i++) spawn2(f.x2 + (Math.random() - .5) * .25, f.y2, (Math.random() - .5) * .3, -.22 - Math.random() * .2, 1.1, big ? .22 : .13, 'rgba(60,56,52,1)', 0, 0); }
    if (ik < .75) { const e = ik / .75, r = ts * (big ? .95 : .55) * (.35 + e), gr = ctx.createRadialGradient(X2, Y2, 0, X2, Y2, r); gr.addColorStop(0, 'rgba(255,250,200,' + (1 - e) + ')'); gr.addColorStop(.5, 'rgba(255,140,40,' + (.7 * (1 - e)) + ')'); gr.addColorStop(1, 'rgba(200,40,20,0)'); ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(X2, Y2, r, 0, 6.283); ctx.fill();
      ctx.strokeStyle = 'rgba(255,235,190,' + (.65 * (1 - e)) + ')'; ctx.lineWidth = 2.5 * (1 - e) + .5; ctx.beginPath(); ctx.arc(X2, Y2, ts * (.3 + (big ? 1 : .6) * e), 0, 6.283); ctx.stroke(); }
  }
  ctx.restore();
}
function drawFx(dtp) {
  for (const f of g.fx) {
    if (f.age < 0 && !(f.wind && f.age >= -f.wind)) continue;
    if (f.fly) { drawShot(f); continue; }
    const k = f.age / f.life, X = ox + f.x * ts, Y = oy + f.y * ts;
    if (f.kind === 0) { ctx.font = 'bold ' + Math.max(11, ts / 2) + 'px ' + SANS_; ctx.textAlign = 'center'; ctx.globalAlpha = clamp(2.2 - 2.2 * k, 0, 1); outlined(f.text, X, oy + (f.y - k * .9) * ts, f.c); ctx.globalAlpha = 1; }
    else if (f.kind === 1) {
      const art = f.c === '#ffc800', X2 = ox + f.x2 * ts, Y2 = oy + f.y2 * ts, tt = clamp(k * 2.6, 0, 1), dx = X2 - X, dy = Y2 - Y, L = Math.hypot(dx, dy) || 1;
      if (!f._init) { f._init = true; const au = g.grid[Math.floor(f.x)] && g.grid[Math.floor(f.x)][Math.floor(f.y)]; if (au) face(au, Math.atan2(dy, dx)); for (let i = 0; i < 5; i++) spawn2(f.x + dx / ts / L * ts * .4, f.y + dy / ts / L * ts * .4, (Math.random() - .3) * .6, (Math.random() - .5) * .6, .3, .06, '#ffd35a', 1, 0); }
      if (k < .28) { const fa = 1 - k / .28, fx0 = X + dx / L * ts * .4, fy0 = Y + dy / L * ts * .4; ctx.save(); ctx.globalCompositeOperation = 'lighter'; const gr = ctx.createRadialGradient(fx0, fy0, 0, fx0, fy0, ts * (art ? .7 : .45)); gr.addColorStop(0, 'rgba(255,240,170,' + fa + ')'); gr.addColorStop(1, 'rgba(255,150,40,0)'); ctx.fillStyle = gr; ctx.fillRect(fx0 - ts, fy0 - ts, ts * 2, ts * 2); ctx.restore(); }
      if (tt < 1 || k < .5) {
        const bx = X + dx * tt, by = Y + dy * tt - (art ? Math.sin(Math.PI * tt) * ts * 1.1 : 0);
        ctx.save(); ctx.globalCompositeOperation = 'lighter'; const tl = Math.min(tt, .35); ctx.strokeStyle = art ? 'rgba(255,200,80,.8)' : 'rgba(255,255,255,.85)'; ctx.lineWidth = art ? 3 : 2; ctx.beginPath(); ctx.moveTo(X + dx * (tt - tl), Y + dy * (tt - tl) - (art ? Math.sin(Math.PI * (tt - tl)) * ts * 1.1 : 0)); ctx.lineTo(bx, by); ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(bx, by, art ? 3.4 : 2.2, 0, 6.283); ctx.fill(); ctx.restore();
        if (art) { ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.beginPath(); ctx.ellipse(X + dx * tt, Y + dy * tt, 3, 1.6, 0, 0, 6.283); ctx.fill(); }
      }
      if (k > .36 && !f._hit) { f._hit = true; addScar(f.x2, f.y2, art ? .34 : .16); for (let i = 0; i < (art ? 10 : 6); i++) spawn2(f.x2, f.y2, (Math.random() - .5) * 1.8, (Math.random() - .8) * 1.4, .45, .05, '#ffb347', 1, 3); for (let i = 0; i < (art ? 6 : 3); i++) spawn2(f.x2 + (Math.random() - .5) * .2, f.y2, (Math.random() - .5) * .3, -.25 - Math.random() * .2, .9, art ? .22 : .13, 'rgba(60,56,52,1)', 0, 0); }
      if (k > .36 && k < .75) { const ik = (k - .36) / .39; ctx.save(); ctx.globalCompositeOperation = 'lighter'; const r = ts * (art ? .8 : .45) * (.4 + ik); const gr = ctx.createRadialGradient(X2, Y2, 0, X2, Y2, r); gr.addColorStop(0, 'rgba(255,250,200,' + (1 - ik) + ')'); gr.addColorStop(.5, 'rgba(255,140,40,' + (.7 * (1 - ik)) + ')'); gr.addColorStop(1, 'rgba(200,40,20,0)'); ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(X2, Y2, r, 0, 6.283); ctx.fill(); ctx.restore(); }
    } else if (f.kind === 3) {
      const para = f.c === '#8fd0ff';
      if (para) {                                                                                       // paratroopers floating down onto the tile
        const fall = clamp(k / .75, 0, 1), py = Y - ts * 7 * (1 - fall) * (1 - fall) - ts * .3, sw = Math.sin(k * 14) * ts * .12 * (1 - fall); ctx.save(); ctx.globalAlpha = clamp(1.6 - k * 1.2, 0, 1);
        ctx.strokeStyle = 'rgba(240,240,255,.8)'; ctx.lineWidth = 1; ctx.beginPath(); for (const sx of [-.4, 0, .4]) { ctx.moveTo(X + sw + sx * ts * .6, py - ts * .55); ctx.lineTo(X + sw * .4, py + ts * .1); } ctx.stroke();
        const cg = ctx.createLinearGradient(0, py - ts * .9, 0, py - ts * .4); cg.addColorStop(0, '#e7f5ff'); cg.addColorStop(1, '#6fb6ff'); ctx.fillStyle = cg; ctx.beginPath(); ctx.ellipse(X + sw, py - ts * .55, ts * .62, ts * .38, 0, Math.PI, 2 * Math.PI); ctx.fill(); ctx.strokeStyle = 'rgba(30,70,140,.6)'; ctx.stroke();
        ctx.fillStyle = '#e8edf5'; ctx.beginPath(); ctx.arc(X + sw * .4, py + ts * .14, ts * .08, 0, 6.283); ctx.fill(); ctx.restore();
        if (k > .72 && !f._hit) { f._hit = true; for (let i = 0; i < 10; i++) spawn2(f.x, f.y + .15, (Math.random() - .5) * 1.2, -Math.random() * .3, .7, .1, 'rgba(190,178,140,1)', 0, 0); }
      } else {                                                                                          // airstrike: a jet screams across, then a big fireball
        const jt = clamp(k / .42, 0, 1), jx = ox + (f.x - 9 + jt * 18) * ts, jy = Y - ts * 1.2 - ts * (1 - jt) * .2;
        if (k < .5) { ctx.save(); ctx.translate(jx, jy); ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.beginPath(); ctx.ellipse(ts * .2, ts * 1.6, ts * .6, ts * .16, 0, 0, 6.283); ctx.fill(); ctx.fillStyle = '#d9deea'; ctx.beginPath(); ctx.moveTo(ts * .75, 0); ctx.lineTo(-ts * .5, -ts * .12); ctx.lineTo(-ts * .62, 0); ctx.lineTo(-ts * .5, ts * .12); ctx.closePath(); ctx.fill(); ctx.fillStyle = '#8f98ad'; ctx.beginPath(); ctx.moveTo(ts * .1, -ts * .03); ctx.lineTo(-ts * .32, -ts * .55); ctx.lineTo(-ts * .42, -ts * .5); ctx.lineTo(-ts * .2, -ts * .03); ctx.closePath(); ctx.fill(); ctx.beginPath(); ctx.moveTo(ts * .1, ts * .03); ctx.lineTo(-ts * .32, ts * .55); ctx.lineTo(-ts * .42, ts * .5); ctx.lineTo(-ts * .2, ts * .03); ctx.closePath(); ctx.fill(); ctx.restore(); spawn2(f.x - 9 + jt * 18 - .5, f.y - 1.2 / 1, 0, 0, .35, .05, 'rgba(255,255,255,1)', 0, 0); }
        if (k > .4) { const ik = clamp((k - .4) / .6, 0, 1); if (!f._hit) { f._hit = true; addScar(f.x, f.y, .5); for (let i = 0; i < 26; i++) spawn2(f.x, f.y, (Math.random() - .5) * 3.4, (Math.random() - .9) * 2.6, .75, .06, '#ffc04a', 1, 4); for (let i = 0; i < 14; i++) spawn2(f.x + (Math.random() - .5) * .8, f.y + (Math.random() - .5) * .5, (Math.random() - .5) * .5, -.3 - Math.random() * .5, 1.5, .3, 'rgba(58,54,52,1)', 0, 0); }
          ctx.save(); ctx.globalCompositeOperation = 'lighter'; const r = ts * (.9 + 1.9 * Math.sqrt(ik)), gr = ctx.createRadialGradient(X, Y, 0, X, Y, r); gr.addColorStop(0, 'rgba(255,255,230,' + (1 - ik) + ')'); gr.addColorStop(.35, 'rgba(255,190,70,' + (.9 * (1 - ik)) + ')'); gr.addColorStop(.7, 'rgba(230,70,30,' + (.6 * (1 - ik)) + ')'); gr.addColorStop(1, 'rgba(120,20,10,0)'); ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(X, Y, r, 0, 6.283); ctx.fill(); ctx.restore();
          ctx.strokeStyle = 'rgba(255,240,200,' + (.7 * (1 - ik)) + ')'; ctx.lineWidth = 3 * (1 - ik) + 1; ctx.beginPath(); ctx.arc(X, Y, ts * (.5 + 3.4 * ik), 0, 6.283); ctx.stroke(); }
      }
    } else {
      const r = ts * (.3 + 1.2 * k); ctx.globalAlpha = .8 * (1 - k); ctx.strokeStyle = f.c; ctx.lineWidth = 3.5 * (1 - k) + 1; ctx.beginPath(); ctx.arc(X, Y, r, 0, 6.283); ctx.stroke(); ctx.globalAlpha = .4 * (1 - k); ctx.fillStyle = f.c; ctx.beginPath(); ctx.arc(X, Y, r * .55, 0, 6.283); ctx.fill(); ctx.globalAlpha = 1;
      if (!f._init) { f._init = true; for (let i = 0; i < 8; i++) spawn2(f.x, f.y, (Math.random() - .5) * .8, -.3 - Math.random() * .6, .8, .045, '#ffffff', 1, 0); }
    }
  }
}



// ---- weather and atmosphere
const dropsX = Array.from({ length: 160 }, () => [Math.random(), Math.random(), .5 + Math.random()]);
function drawWeather(T) {
  const w = cssW, h = cssH;
  if (g.wx === WX.RAIN) {
    ctx.fillStyle = 'rgba(30,50,86,.2)'; ctx.fillRect(0, 0, w, h); ctx.strokeStyle = 'rgba(200,225,255,.38)'; ctx.lineWidth = 1; ctx.beginPath();
    for (const d of dropsX) { const x = ((d[0] * w + T * 160 * d[2]) % (w + 40)) - 20, y = ((d[1] + T * .9 * d[2]) % 1) * (h + 30) - 15; ctx.moveTo(x, y); ctx.lineTo(x - 5 * d[2], y + 14 * d[2]); } ctx.stroke();
    if (Math.sin(T * .7) > .985) { ctx.fillStyle = 'rgba(220,230,255,.18)'; ctx.fillRect(0, 0, w, h); }
  } else if (g.wx === WX.SNOW) {
    ctx.fillStyle = 'rgba(215,230,255,.1)'; ctx.fillRect(0, 0, w, h); ctx.fillStyle = 'rgba(255,255,255,.9)';
    for (const d of dropsX) { const x = ((d[0] * w + Math.sin(T * .8 + d[1] * 9) * 24) % w + w) % w, y = ((d[1] + T * .09 * d[2]) % 1) * h; ctx.beginPath(); ctx.arc(x, y, 1 + d[2] * 1.4, 0, 6.283); ctx.fill(); }
  } else {
    const sg = gradOf('sun' + w + 'x' + h, () => ctx.createRadialGradient(w * .08, -h * .05, 0, w * .08, -h * .05, Math.max(w, h) * .8), 0, 'rgba(255,240,200,.16)', 1, 'rgba(255,240,200,0)'); ctx.fillStyle = sg; ctx.fillRect(0, 0, w, h);
  }
  const vg = gradOf('edge' + w + 'x' + h, () => ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * .45, w / 2, h / 2, Math.max(w, h) * .78), 0, 'rgba(0,0,0,0)', 1, 'rgba(2,4,14,.55)'); ctx.fillStyle = vg; ctx.fillRect(0, 0, w, h);
}
function drawBackdrop() {
  const w = cssW, h = cssH, bg = gradOf('back' + w + 'x' + h, () => ctx.createRadialGradient(w / 2, h * .3, 0, w / 2, h * .3, Math.max(w, h)), 0, '#16243f', 1, '#05080f'); ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(120,160,255,.06)'; ctx.lineWidth = 1; ctx.beginPath(); for (let x = 0; x < w; x += 28) { ctx.moveTo(x + .5, 0); ctx.lineTo(x + .5, h); } for (let y = 0; y < h; y += 28) { ctx.moveTo(0, y + .5); ctx.lineTo(w, y + .5); } ctx.stroke();
}
function drawLine(T) {                                                               // Breakthrough: the Line is a barbed-wire band with marker posts
  const b = g.bt; if (!b) return; const x0 = ox + b.x0 * ts, x1 = ox + (b.x1 + 1) * ts, w = x1 - x0, hh = H * ts;
  ctx.save(); ctx.beginPath(); ctx.rect(ox, oy, W * ts, hh); ctx.clip();
  ctx.fillStyle = 'rgba(255,224,130,.10)'; for (const p of g.lineTiles()) ctx.fillRect(ox + p[0] * ts, oy + p[1] * ts, ts, ts);
  ctx.save(); ctx.beginPath(); ctx.rect(x0, oy, w, hh); ctx.clip(); ctx.strokeStyle = 'rgba(25,16,6,.2)'; ctx.lineWidth = Math.max(1, ts * .08); ctx.beginPath();
  for (let d = 0; d < hh + w; d += ts * .55) { ctx.moveTo(x0, oy + d); ctx.lineTo(x1, oy + d - w); } ctx.stroke(); ctx.restore();
  const wire = ex => { ctx.beginPath(); for (let y = 0; y <= H * 4; y++) { const yy = y / 4, xx = ex + Math.sin(yy * 5.3) * ts * .07; if (y) ctx.lineTo(xx, oy + yy * ts); else ctx.moveTo(xx, oy + yy * ts); } ctx.stroke(); };
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  for (const ex of [x0, x1]) {
    ctx.strokeStyle = 'rgba(18,14,10,.85)'; ctx.lineWidth = Math.max(2, ts * .15); wire(ex); ctx.strokeStyle = 'rgba(214,220,230,.95)'; ctx.lineWidth = Math.max(1, ts * .06); wire(ex);
    ctx.beginPath(); const bs = ts * .1; for (let y = 0.25; y < H; y += 0.5) { const xx = ex + Math.sin(y * 5.3) * ts * .07, yy = oy + y * ts, a = y * 3.1; ctx.moveTo(xx - Math.cos(a) * bs, yy - Math.sin(a) * bs); ctx.lineTo(xx + Math.cos(a) * bs, yy + Math.sin(a) * bs); ctx.moveTo(xx - Math.sin(a) * bs, yy + Math.cos(a) * bs); ctx.lineTo(xx + Math.sin(a) * bs, yy - Math.cos(a) * bs); }
    ctx.strokeStyle = 'rgba(214,220,230,.9)'; ctx.lineWidth = Math.max(1, ts * .045); ctx.stroke();
    for (let y = 1.5; y < H; y += 3) { const px = ex - ts * .09, py = oy + (y - .3) * ts; ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(px + 1.5, py + 1.5, ts * .18, ts * .6); ctx.fillStyle = '#5b4026'; ctx.fillRect(px, py, ts * .18, ts * .6); ctx.fillStyle = '#e8c27a'; ctx.fillRect(px, py, ts * .18, ts * .13); }
  }
  ctx.font = 'bold ' + Math.max(8, ts * .42) + 'px ' + SANS_; ctx.textAlign = 'center'; outlined('THE LINE', (x0 + x1) / 2, oy + ts * .75, '#ffe7a3');
  ctx.restore();
}
function drawFrame() {
  const mx = ox, my = oy, mw = W * ts, mh = H * ts; ctx.save(); ctx.strokeStyle = 'rgba(190,215,255,.55)'; ctx.lineWidth = 2; ctx.strokeRect(mx - 1, my - 1, mw + 2, mh + 2);
  ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 3; const L = Math.min(22, ts * 1.2); for (const [cx, cy, sx, sy] of [[mx, my, 1, 1], [mx + mw, my, -1, 1], [mx, my + mh, 1, -1], [mx + mw, my + mh, -1, -1]]) { ctx.beginPath(); ctx.moveTo(cx + sx * L, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + sy * L); ctx.stroke(); }
  if (ts >= 14) { ctx.font = '700 ' + Math.max(8, Math.min(11, ts * .42)) + 'px ' + SANS_; ctx.fillStyle = 'rgba(235,245,255,.55)'; ctx.textAlign = 'center'; for (let x = 4; x < W; x += 5) ctx.fillText(String(x + 1), mx + (x + .5) * ts, my + 11); ctx.textAlign = 'left'; for (let y = 4; y < H; y += 5) ctx.fillText(String.fromCharCode(65 + y / 5 | 0), mx + 4, my + (y + .5) * ts + 3); }
  ctx.restore();
}



// ---- neutral ground, contested ground: striped clear (white) zone around besieged cities and around units that are only "friendly" because they stand on ground the enemy holds
let stripePat = null; const stripeM = new DOMMatrix();
function stripes() {
  const S = 48, size = Math.max(8, ts * .9); if (!stripePat) {
    const c = document.createElement('canvas'); c.width = c.height = S; const x = c.getContext('2d');
    x.fillStyle = 'rgba(255,255,255,.9)'; x.fillRect(0, 0, S, S); x.fillStyle = 'rgba(255,255,255,.15)';
    for (const k of [0, S]) { x.beginPath(); x.moveTo(k, 0); x.lineTo(k + S / 2, 0); x.lineTo(0, k + S / 2); x.lineTo(0, k); x.closePath(); x.fill(); }
    stripePat = ctx.createPattern(c, 'repeat');
  }
  try { stripeM.a = stripeM.d = size / S; stripeM.e = (performance.now() / 90) % size; stripePat.setTransform(stripeM); } catch (e) { /* ignore */ }
  return stripePat;
}
const ZH = 0.5;
let zone = { g: null, dz: null };
function zoneUpdate() {                                                             // the field eases in and out so zones grow and fade instead of popping
  const now = performance.now(), nx = Math.ceil(W / ZH) + 2, ny = Math.ceil(H / ZH) + 2;
  if (zone.g !== g || !zone.dz) zone = { g, nx, ny, dz: new Float32Array(nx * ny).fill(-1), tg: new Float32Array(nx * ny).fill(-1), t: -1e9, last: now, polys: [], segs: [] };
  const dt = Math.min(0.1, (now - zone.last) / 1000); zone.last = now;
  if (now - zone.t > 120) {
    zone.t = now; const tg = zone.tg; tg.fill(-1); const src = [], cities = [];
    for (const u of g.units) { if (u.dead) continue; const s = u.side, own = u.t.infl * (0.35 + 0.65 * u.hp / 100) * 1.22, c = g.own(s, u.x, u.y) - own, w = Math.max(0, Math.min(1, (-c - 0.2) / 0.5)); if (w > 0) src.push({ u, s, w, x: u.x + .5, y: u.y + .5 }); }
    for (const n of g.nodes) if (n.contest > 0) cities.push([n.x + .5, n.y + .5]);
    const R = 5, oth = s => g.others(s);
    for (const q of src) for (let iy = Math.max(0, Math.floor((q.y - R) / ZH)); iy <= Math.min(ny - 1, Math.ceil((q.y + R) / ZH)); iy++) for (let ix = Math.max(0, Math.floor((q.x - R) / ZH)); ix <= Math.min(nx - 1, Math.ceil((q.x + R) / ZH)); ix++) {
      const px = ix * ZH, py = iy * ZH, mine = g.infAt(q.s, px, py); let mo = -1e9; for (const k of oth(q.s)) mo = Math.max(mo, g.infAt(k, px, py));
      const own = q.u.t.infl * (0.35 + 0.65 * q.u.hp / 100) * kern((px - q.x) ** 2 + (py - q.y) ** 2), D = mine - mo, z = Math.min(D, -(D - own));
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
function drawContested() {
  zoneUpdate(); if (!zone.polys.length) return;
  ctx.save(); ctx.globalAlpha = .34; ctx.fillStyle = stripes(); ctx.beginPath();
  for (const q of zone.polys) { ctx.moveTo(ox + q[0] * ts, oy + q[1] * ts); for (let k = 2; k < q.length; k += 2) ctx.lineTo(ox + q[k] * ts, oy + q[k + 1] * ts); ctx.closePath(); }
  ctx.fill(); ctx.globalAlpha = .9; ctx.lineWidth = Math.max(1.4, ts * .07); ctx.lineCap = 'butt'; const dl = Math.max(5, ts * .3);
  ctx.strokeStyle = 'rgba(255,255,255,.95)'; ctx.setLineDash([dl, dl]); ctx.lineDashOffset = -(performance.now() / 60) % (dl * 2); ctx.beginPath();
  for (let k = 0; k < zone.segs.length; k += 4) { ctx.moveTo(ox + zone.segs[k] * ts, oy + zone.segs[k + 1] * ts); ctx.lineTo(ox + zone.segs[k + 2] * ts, oy + zone.segs[k + 3] * ts); }
  ctx.stroke(); ctx.restore();
}
// ---- main draw
function draw() {
  const now = performance.now(), T = now / 1000, dtp = clamp((now - lastDrawT) / 1000, 0, .05); lastDrawT = now;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, cv.width, cv.height); drawBackdrop();
  if (!g) return;
  if (terrainK < 0 || !terrainCv) buildTerrain();
  else if (terrainK !== terrK()) {                                                  // zooming: stretch the picture we have, and redraw it once the zoom rests
    if (terrainTo !== terrK()) { terrainTo = terrK(); terrainAt = now; } else if (now - terrainAt > 180) buildTerrain();
  }
  fogUpdate(); if (fogV && (now - mistAt >= (g.rt ? 66 : 32) || mistFor !== g)) { drawFogCanvas(T); mistAt = now; mistFor = g; }      // Rapid repaints the slow-drifting mist 15 times a second, not every frame
  if (g.rt && !rtPaused && !editing && g.winner < 0 && !anyPanel()) dirty = true;      // Rapid never stops moving: follow the units on every drawn frame (a slow device skips a few)
  if (dirty && (!g.rt || now - fieldAt >= fieldGap)) { computeField(); dirty = false; fieldAt = now; const took = performance.now() - now; fieldGap = took > 9 ? Math.min(60, took * 2) : 0; }
  if (scarsFor !== g) { scars = []; scarsFor = g; parts.length = 0; }
  updateParts(dtp);
  ctx.strokeStyle = 'rgba(0,0,0,.11)'; for (let i = 1; i <= 6; i++) { ctx.lineWidth = i * 4 / dpr * 1.5; ctx.strokeRect(ox, oy, W * ts, H * ts); }      // soft edge round the map (a blur this size, every frame, is costly)
  ctx.fillStyle = '#000'; ctx.fillRect(ox, oy, W * ts, H * ts);
  ctx.imageSmoothingEnabled = true; if (terrainCv) ctx.drawImage(terrainCv, ox, oy, W * ts, H * ts);
  ctx.save(); ctx.beginPath(); ctx.rect(ox, oy, W * ts, H * ts); ctx.clip();         // territory tint (bilinear = soft blending), clipped to the map
  for (const s of scars) { const sx = ox + s.x * ts, sy = oy + s.y * ts, r = ts * s.r; ctx.fillStyle = 'rgba(20,16,12,.38)'; ctx.beginPath(); ctx.ellipse(sx, sy, r * 1.25, r, 0, 0, 6.283); ctx.fill(); ctx.fillStyle = 'rgba(8,6,4,.45)'; ctx.beginPath(); ctx.ellipse(sx, sy, r * .8, r * .62, 0, 0, 6.283); ctx.fill(); }
  ctx.restore();
  ctx.strokeStyle = 'rgba(0,0,0,.09)'; ctx.lineWidth = 1; ctx.beginPath();
  for (let x = 0; x <= W; x++) { ctx.moveTo(ox + x * ts, oy); ctx.lineTo(ox + x * ts, oy + H * ts); }
  for (let y = 0; y <= H; y++) { ctx.moveTo(ox, oy + y * ts); ctx.lineTo(ox + W * ts, oy + y * ts); }
  ctx.stroke();
  if (showSupply) for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (g.ter[x][y].passable && (!fogV || fogV[x][y])) for (let s = 0; s < g.ns; s++) {
    const c = SIDE_RGB[s]; if (g.sup[s][x][y]) tileSoft(x, y, 'rgb(' + c.join(',') + ')', .2); else if (g.own(s, x, y) > 0) tileSoft(x, y, 'rgb(255,70,60)', .26);
  }
  let realCtx = null;                                                                 // in fog of war the territory tint and the frontlines go on their own layer, which the fog then erases
  if (fogV) { if (layerCv.width !== cv.width || layerCv.height !== cv.height) { layerCv.width = cv.width; layerCv.height = cv.height; } layerCx.setTransform(1, 0, 0, 1, 0, 0); layerCx.clearRect(0, 0, layerCv.width, layerCv.height); layerCx.setTransform(dpr, 0, 0, dpr, 0, 0); realCtx = ctx; ctx = layerCx; }
  { const cs = ts / RES; ctx.save(); ctx.beginPath(); ctx.rect(ox, oy, W * ts, H * ts); ctx.clip(); ctx.drawImage(tintCv, ox - cs / 2, oy - cs / 2, NX * cs, NY * cs); ctx.restore(); }
  drawContested();
  ctx.save(); ctx.translate(ox, oy); ctx.scale(ts, ts); ctx.lineCap = 'round'; ctx.lineJoin = 'round';                       // the frontlines
  const stroke = (segs, w, col, dash, off) => { ctx.lineWidth = w; ctx.strokeStyle = col; ctx.setLineDash(dash || []); ctx.lineDashOffset = off || 0; ctx.beginPath(); for (let i = 0; i < segs.length; i += 4) { ctx.moveTo(segs[i], segs[i + 1]); ctx.lineTo(segs[i + 2], segs[i + 3]); } ctx.stroke(); };
  ctx.globalCompositeOperation = 'lighter';
  for (let s = 0; s < g.ns; s++) { const c3 = SIDE_RGB[s].join(','); stroke(frontT[s], 1.3, 'rgba(' + c3 + ',.08)'); stroke(frontT[s], .75, 'rgba(' + c3 + ',.14)'); stroke(frontT[s], .4, 'rgba(' + c3 + ',.24)'); }      // glow behind each side's line
  ctx.globalCompositeOperation = 'source-over';
  for (let s = 0; s < g.ns; s++) { const c = SIDE_COL[s]; stroke(frontT[s], .3, 'rgba(8,10,20,.5)'); stroke(frontT[s], .12, c); stroke(frontT[s], .04, 'rgba(255,255,255,.55)'); }      // each side's edge of the territory
  stroke(frontZ, .2, 'rgba(8,10,20,.45)'); stroke(frontZ, .085, 'rgba(255,255,255,.95)'); stroke(frontZ, .035, 'rgba(120,130,150,.9)', [.28, .46], fogV ? 0 : -T * .9);   // the clear line: nobody holds the ground in between
  { const pulse = .55 + .45 * Math.sin(T * 5.5); for (const n of g.nodes) if (n.contest > 0) { const cx = n.x + .5, cy = n.y + .5; ctx.setLineDash([]); ctx.lineWidth = .1; ctx.strokeStyle = 'rgba(255,255,255,.95)'; ctx.beginPath(); ctx.arc(cx, cy, 1.05 + .12 * pulse, 0, 6.283); ctx.stroke(); } }
  ctx.restore();
  if (realCtx) {                                                                      // erase the layer wherever the fog is, then lay it on the map
    layerCx.globalCompositeOperation = 'destination-out'; layerCx.imageSmoothingEnabled = true; for (let k = 0; k < 3; k++) layerCx.drawImage(fogCv, ox, oy, W * ts, H * ts); layerCx.globalCompositeOperation = 'source-over';
    ctx = realCtx; ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(layerCv, 0, 0); ctx.restore();
  }
  if (g.bt) drawLine(T);
  for (const n of g.nodes) if (nodeShown(n)) drawNode(n);
  if (fogV) drawFog();                                                                // fog of war: mist over everything the viewer cannot see (structures included)
  if (g.conv) { const fx = ox + (g.conv.dest[0] + .5) * ts, fy = oy + (g.conv.dest[1] + .5) * ts, pu = .5 + .5 * Math.sin(T * 4); ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,.95)'; ctx.lineWidth = Math.max(2, ts * .1); ctx.beginPath(); ctx.moveTo(fx - ts * .25, fy + ts * .4); ctx.lineTo(fx - ts * .25, fy - ts * .45); ctx.stroke(); ctx.fillStyle = SIDE_COL[g.conv.side]; ctx.beginPath(); ctx.moveTo(fx - ts * .25, fy - ts * .45); ctx.lineTo(fx + ts * .3, fy - ts * .28); ctx.lineTo(fx - ts * .25, fy - ts * .1); ctx.closePath(); ctx.fill(); ctx.strokeStyle = 'rgba(255,255,255,' + (.35 + .4 * pu) + ')'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(fx, fy, ts * (.6 + .12 * pu), 0, 6.283); ctx.stroke(); ctx.restore(); }
  for (const n of g.nodes) if (n.contest > 0 && nodeSeen(n)) { ctx.font = 'bold ' + Math.max(9, ts / 2.6) + 'px ' + SANS_; ctx.textAlign = 'center'; outlined('CONTESTED · ' + n.contest, ox + (n.x + .5) * ts, oy + (n.y + 1.9) * ts, '#ffb347'); }
  if (mode === 1 && spawn) for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (spawn[x][y]) tileSoft(x, y, 'rgb(90,255,150)', .28 + .1 * Math.sin(T * 4));
  if (mode === 4 && humanTurn()) { const pt4 = g.paraTiles(me()), a4 = .26 + .1 * Math.sin(T * 5); for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (pt4[x][y]) tileSoft(x, y, 'rgb(60,170,255)', a4); }
  if (mode === 3 && humanTurn()) for (const n of g.nodes) if (n.t === NT.CITY && n.owner === me()) {
    const okc = !g.fortReason(me(), n), px = ox + (n.x + .5) * ts, py = oy + (n.y + .5) * ts;
    ctx.strokeStyle = okc ? 'rgba(255,226,122,' + (.6 + .4 * Math.sin(T * 6)) + ')' : 'rgba(255,255,255,.25)'; ctx.lineWidth = okc ? 3 : 1.5; ctx.setLineDash(okc ? [] : [3, 3]); ctx.beginPath(); ctx.arc(px, py, ts * (okc ? .85 : .7), 0, 6.283); ctx.stroke(); ctx.setLineDash([]);
  }
  if (mode === 5 && humanTurn()) for (const n of g.nodes) if (g.autoCity(n, me())) { ctx.strokeStyle = 'rgba(255,226,122,' + (.6 + .4 * Math.sin(T * 6)) + ')'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(ox + (n.x + .5) * ts, oy + (n.y + .5) * ts, ts * .85, 0, 6.283); ctx.stroke(); }
  if (g.rt) for (const n of g.nodes) if (n.auto && n.owner === me()) {               // badge: this city is spawning units (how many are left)
    const px = ox + (n.x + .5) * ts + ts * .42, py = oy + (n.y + .5) * ts - ts * .42, r = Math.max(7, ts * .27), t = UT_ALL[n.auto.t], f = 1 - n.aw / n.auto.every;
    ctx.beginPath(); ctx.arc(px, py, r, 0, 6.283); ctx.fillStyle = '#141d3a'; ctx.fill(); ctx.lineWidth = 2.2; ctx.strokeStyle = '#ffe27a'; ctx.beginPath(); ctx.arc(px, py, r, -Math.PI / 2, -Math.PI / 2 + 6.283 * clamp(f, 0, 1)); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = 'bold ' + Math.round(r * 1.15) + 'px ' + SANS_; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(n.auto.left > 0 ? n.auto.left : '∞', px, py + 1); ctx.textBaseline = 'alphabetic';
  }
  if (g.rt) drawOrders(T);
  if (sel && selReach && !sel.dead) {
    for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (selReach[x][y] < BIG && selReach[x][y] <= sel.mp + 1e-6 && !g.grid[x][y]) tileSoft(x, y, 'rgb(255,255,255)', .26 + .06 * Math.sin(T * 4 + x + y));
    const ux = ox + (sel.x + .5) * ts, uy = oy + (sel.y + .5) * ts; ctx.save(); ctx.lineWidth = 1.6; ctx.setLineDash([6, 5]); ctx.lineDashOffset = -T * 10;
    ctx.restore();
    ctx.font = 'bold ' + Math.max(9, ts / 3) + 'px ' + SANS_; ctx.textAlign = 'left';
    for (const f of g.units) if (f.side !== sel.side && seenU(f)) {
      const fx0 = ox + f.x * ts, fy0 = oy + f.y * ts, rt = ts * (.5 + .04 * Math.sin(T * 7));
      if (g.canAttack(sel, f)) {                                                                  // red reticle: can attack right now
        ctx.strokeStyle = '#ff4332'; ctx.lineWidth = 2.4; ctx.beginPath(); ctx.arc(fx0 + ts / 2, fy0 + ts / 2, rt, 0, 6.283); ctx.stroke(); ctx.beginPath(); for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(fx0 + ts / 2 + dx * rt * .65, fy0 + ts / 2 + dy * rt * .65); ctx.lineTo(fx0 + ts / 2 + dx * rt * 1.25, fy0 + ts / 2 + dy * rt * 1.25); } ctx.stroke();
        const e = g.est(sel, sel.x, sel.y, f); outlined(String(Math.round(e[0])), fx0 + 3, fy0 + ts - 3, '#fff');
      } else {
        const st = g.strikeTile(sel, f, selReach);                                                // orange dashed reticle: one click moves in and attacks
        if (st) {
          ctx.strokeStyle = '#ffab2e'; ctx.lineWidth = 2.2; ctx.setLineDash([5, 3]); ctx.lineDashOffset = -T * 12; ctx.beginPath(); ctx.arc(fx0 + ts / 2, fy0 + ts / 2, rt, 0, 6.283); ctx.stroke(); ctx.setLineDash([]);
          outlined(String(Math.round(st.est[0])), fx0 + 3, fy0 + ts - 3, '#ffd27a');
          if (hx === f.x && hy === f.y) { ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 2; ctx.setLineDash([3, 3]); ctx.strokeRect(ox + st.x * ts + 2, oy + st.y * ts + 2, ts - 4, ts - 4); ctx.beginPath(); ctx.moveTo(ox + (sel.x + .5) * ts, oy + (sel.y + .5) * ts); ctx.lineTo(ox + (st.x + .5) * ts, oy + (st.y + .5) * ts); ctx.stroke(); ctx.setLineDash([]); }
        }
      }
    }
    if (sel.t.role === 'eng' && !g.repairReason(sel)) for (const o of g.repairTargets(sel)) { ctx.strokeStyle = 'rgba(125,255,154,.9)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(ox + (o.x + .5) * ts, oy + (o.y + .5) * ts, ts * .6, 0, 6.283); ctx.stroke(); }
    if (sel.t.role === 'cdo' && !g.sabotageReason(sel)) for (const n of g.sabotageTargets(sel)) { ctx.strokeStyle = 'rgba(255,157,46,.95)'; ctx.lineWidth = 2.4; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.arc(ox + (n.x + .5) * ts, oy + (n.y + .5) * ts, ts * .72, 0, 6.283); ctx.stroke(); ctx.setLineDash([]); }
  }
  if (mode === 2 && inb(hx, hy)) {
    const t = g.grid[hx][hy];
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) { const x = hx + dx, y = hy + dy; if (inb(x, y)) tileSoft(x, y, Math.max(Math.abs(dx), Math.abs(dy)) <= 1 ? 'rgb(255,140,40)' : 'rgb(255,210,80)', Math.max(Math.abs(dx), Math.abs(dy)) <= 1 ? .34 : .2); }
    if (t && t.side !== me() && seenU(t)) { ctx.strokeStyle = '#ffa500'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(ox + (hx + .5) * ts, oy + (hy + .5) * ts, ts * .8, 0, 6.283); ctx.stroke(); }
  }
  if (inb(hx, hy)) { ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1.5; rr(ctx, ox + hx * ts + 1, oy + hy * ts + 1, ts - 2, ts - 2, Math.max(2, ts * .14)); ctx.stroke(); }
  const all = g.units.filter(seenU).sort((a, b) => a.ry - b.ry);
  kicks = g.rt ? shotKicks() : new Map();
  for (const u of g.ghosts) if (seenU(u)) drawUnit(u, true);
  for (const u of all) drawUnit(u, false);
  { const cu = g.convoyUnit && g.convoyUnit(); if (cu && seenU(cu)) { ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 2.2; ctx.setLineDash([5, 4]); ctx.lineDashOffset = -T * 10; ctx.beginPath(); ctx.arc(ox + cu.rx * ts, oy + cu.ry * ts, ts * .72, 0, 6.283); ctx.stroke(); ctx.setLineDash([]); } }
  drawSug(T);
  drawParts(); drawFx(dtp);
  drawWeather(T); drawFrame();
  if (showEval && !editing && !net) {
    const e = evalNow(), v = e.v, bx = 10, by = 50, bw = 14, bh = Math.max(60, cssH - 66);
    ctx.save(); ctx.fillStyle = 'rgba(6,10,24,.7)'; rr(ctx, bx - 4, by - 4, bw + 8, bh + 8, 11); ctx.fill(); ctx.strokeStyle = 'rgba(190,215,255,.3)'; ctx.lineWidth = 1; ctx.stroke();
    rr(ctx, bx, by, bw, bh, 7); ctx.clip();
    if (g.ns === 3) {                                                                  // three sides: each side's share of a softmax over the position scores
      const ex = e.all.map(r => Math.exp(clamp(r, -9, 9))), sm = ex[0] + ex[1] + ex[2]; let y0 = by;
      [2, 1, 0].forEach(s => { const hh = bh * ex[s] / sm; ctx.fillStyle = SIDE_COL[s]; ctx.fillRect(bx, y0, bw, hh); y0 += hh; });
      ctx.restore();
      ctx.font = 'bold 11px ' + SANS_; ctx.textAlign = 'center'; outlined(Math.round(100 * ex[v] / sm) + '%', bx + bw / 2, by + bh + 14, '#fff'); ctx.textAlign = 'left';
    } else {
      evShown += (Math.max(-9, Math.min(9, e.raw)) - evShown) * .12; const pb = 1 / (1 + Math.exp(-evShown)), top = v === P ? SIDE_COL[B] : SIDE_COL[P], low = SIDE_COL[v];
      ctx.fillStyle = shade(top, 1); ctx.fillRect(bx, by, bw, bh); ctx.fillStyle = shade(low, 1); ctx.fillRect(bx, by + bh * (1 - pb), bw, bh * pb);
      ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.fillRect(bx, by + bh * (1 - pb) - 1, bw, 2); ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(bx - 3, by + bh / 2); ctx.lineTo(bx + 3, by + bh / 2); ctx.moveTo(bx + bw - 3, by + bh / 2); ctx.lineTo(bx + bw + 3, by + bh / 2); ctx.stroke();
      const lead = e.raw >= 0, txt = (lead ? '+' : '-') + Math.abs(e.raw >= 9 || e.raw <= -9 ? 99 : e.raw).toFixed(1);
      ctx.font = 'bold 11px ' + SANS_; ctx.textAlign = 'center'; outlined(txt, bx + bw / 2, lead ? by + bh - 6 : by + 15, '#fff'); ctx.textAlign = 'left';
    }
  }
  // (no top-left banner: the sidebar hint already says what to do, and the banner covered the map)
}

// Rapid: the routes of your units, their targets, and what the selected unit can reach with its weapon
function drawOrders(T) {
  const s = me(); ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const u of g.units) {
    if (u.side !== s || !u.ord) continue; const hi = u === sel || grp.includes(u), t = u.ord.tgt;
    ctx.strokeStyle = t ? 'rgba(255,100,80,' + (hi ? .95 : .5) + ')' : 'rgba(255,255,255,' + (hi ? .9 : .38) + ')'; ctx.lineWidth = hi ? 2.4 : 1.4; ctx.setLineDash([6, 5]); ctx.lineDashOffset = -T * 14;
    ctx.beginPath(); ctx.moveTo(ox + u.rx * ts, oy + u.ry * ts); for (const p of u.path) ctx.lineTo(ox + (p[0] + .5) * ts, oy + (p[1] + .5) * ts); if (t && seenU(t)) ctx.lineTo(ox + t.rx * ts, oy + t.ry * ts); ctx.stroke(); ctx.setLineDash([]);
    const end = u.path.length ? u.path[u.path.length - 1] : null; if (end && !t) { ctx.lineWidth = hi ? 2.2 : 1.4; ctx.beginPath(); ctx.arc(ox + (end[0] + .5) * ts, oy + (end[1] + .5) * ts, ts * .24, 0, 6.283); ctx.stroke(); }
    if (t && seenU(t)) { ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(ox + t.rx * ts, oy + t.ry * ts, ts * .58, 0, 6.283); ctx.stroke(); }
  }
  if (sel && !sel.dead && sel.side === s) {
    const ux = ox + sel.rx * ts, uy = oy + sel.ry * ts; ctx.strokeStyle = 'rgba(255,230,90,.8)'; ctx.lineWidth = 1.6; ctx.setLineDash([5, 5]); ctx.lineDashOffset = -T * 8;
    if (sel.t === UT.ART || sel.t === UT.ROCKET) { ctx.beginPath(); ctx.arc(ux, uy, (sel.t.range + .35) * ts, 0, 6.283); ctx.stroke(); } ctx.setLineDash([]);
    ctx.font = 'bold ' + Math.max(9, ts / 3) + 'px ' + SANS_; ctx.textAlign = 'left';
    for (const f of g.units) if (f.side !== s && seenU(f) && g.inRange(sel, sel.x, sel.y, f.x, f.y)) outlined(String(Math.round(g.est(sel, sel.x, sel.y, f)[0])), ox + f.x * ts + 3, oy + f.y * ts + ts - 3, '#fff');
  }
  for (const u of grp) if (!u.dead && (u.t === UT.ART || u.t === UT.ROCKET)) { ctx.strokeStyle = 'rgba(255,230,90,.55)'; ctx.lineWidth = 1.4; ctx.setLineDash([5, 5]); ctx.beginPath(); ctx.arc(ox + u.rx * ts, oy + u.ry * ts, (u.t.range + .35) * ts, 0, 6.283); ctx.stroke(); }
  if (box) { ctx.setLineDash([]); ctx.fillStyle = 'rgba(255,230,90,.16)'; ctx.strokeStyle = '#ffe65a'; ctx.lineWidth = 2; const x = Math.min(box.x0, box.x1), y = Math.min(box.y0, box.y1), w = Math.abs(box.x1 - box.x0), h = Math.abs(box.y1 - box.y0); ctx.fillRect(x, y, w, h); ctx.strokeRect(x, y, w, h); }
  ctx.restore();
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
  ox = cssW / 2 - camX * ts; oy = cssH / 2 - camY * ts; stirAt = performance.now();
}
function zoomAt(f, sx, sy) {                                                         // zoom by factor f keeping screen point (sx, sy) fixed
  if (sx === undefined) { sx = cssW / 2; sy = cssH / 2; }
  const wx = (sx - ox) / ts, wy = (sy - oy) / ts; zoom *= f; zoom = clamp(zoom, 1, maxZoom());
  const nts = fitTs * zoom; camX = wx + (cssW / 2 - sx) / nts; camY = wy + (cssH / 2 - sy) / nts; applyView();
}
function focusOn(x, y, z) { if (z) zoom = z; camX = x + .5; camY = y + .5; applyView(); }
function defaultView() {                                                            // on small screens start zoomed in on your own HQ
  zoom = fitTs < 22 ? 26 / fitTs : 1; const s = me(), hq = g && g.nodes.find(n => n.t === NT.HQ && n.owner === s);
  if (hq) focusOn(hq.x, hq.y); else applyView();
}
if (window.ResizeObserver) new ResizeObserver(() => { if (active) resize(); }).observe(mainEl);
window.addEventListener('resize', () => { if (active) resize(); });
// Coming back to the tab (especially on iPad / iPhone): the browser may have thrown away the contents of the big off-screen canvases, which leaves a black map with only the
// red / blue tint showing. Rebuild every cached canvas and the view when the page becomes visible again.
function freeGfx() { for (const c of [cv, terrainCv, layerCv, fogCv]) if (c) c.width = c.height = 1; terrainK = -1; stripePat = mistPat = null; grads.clear(); fogSeen.clear(); }      // leaving: hold no screen-sized pictures
function refreshGfx() {
  if (!active || !g) return;
  terrainK = -1; stripePat = null; zone = { g: null, dz: null }; dirty = true; grads.clear();
  try { resize(); } catch (e) { /* ignore */ }
  try { draw(); } catch (e) { /* ignore */ }
}
document.addEventListener('visibilitychange', () => { if (document.hidden && active && g && g.rt && !editing && !net) { rtPaused = true; snapshot(); } if (!document.hidden) { refreshGfx(); setTimeout(refreshGfx, 250); } });
window.addEventListener('pageshow', () => { refreshGfx(); setTimeout(refreshGfx, 250); });
window.addEventListener('focus', () => { if (active && g) { terrainK = -1; dirty = true; } });
window.addEventListener('orientationchange', () => setTimeout(refreshGfx, 300));

// ---- sidebar + HUD (DOM, in the same style as the other games)
const sideCache = {}, setHTML = (id, html) => { if (sideCache[id] !== html) { sideCache[id] = html; $(id).innerHTML = html; } };
const recBtns = [], techBtns = [];
const svgI = d => '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" stroke="none">' + d + '</svg>';
const ICON_IND = svgI('<path d="M3 21V10l6 3V9l6 3V5h3v7h3v9z"/>');
const ICON_MAN = svgI('<circle cx="12" cy="7" r="4"/><path d="M4 21c0-4.5 3.5-8 8-8s8 3.5 8 8z"/>');
const ICONS = {
  CLEAR: svgI('<circle cx="12" cy="12" r="4.4"/><path d="M12 2v3.2M12 18.8V22M2 12h3.2M18.8 12H22M4.9 4.9l2.2 2.2M16.9 16.9l2.2 2.2M4.9 19.1l2.2-2.2M16.9 7.1l2.2-2.2" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>'),
  RAIN: svgI('<path d="M7 15.5a4.3 4.3 0 0 1 .5-8.6A5.8 5.8 0 0 1 18.6 8.8a3.4 3.4 0 0 1-.8 6.7z"/><path d="M8 18.2l-1.2 3M12.4 18.2l-1.2 3M16.8 18.2l-1.2 3" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>'),
  SNOW: svgI('<path d="M12 2v20M3.3 7l17.4 10M3.3 17L20.7 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/><path d="M9.3 3.6L12 6.2l2.7-2.6M9.3 20.4L12 17.8l2.7 2.6M3 10.4l3.6 1 .9-3.6M21 13.6l-3.6-1-.9 3.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>'),
  air: svgI('<path d="M12 1.8l1.9 6.6 8.1 4.4v2.1l-8.1-2.3-.9 4.9 3 2.1v1.6L12 19.6 8 21.2v-1.6l3-2.1-.9-4.9L2 14.9v-2.1l8.1-4.4z"/>'),
  para: svgI('<path d="M2.6 11.5a9.4 9.4 0 0 1 18.8 0z"/><path d="M2.6 11.5L10 19.4M21.4 11.5L14 19.4M12 11.5v8" stroke="currentColor" stroke-width="1.3" fill="none" stroke-linecap="round"/><circle cx="12" cy="21" r="1.9"/>'),
  rocket: svgI('<path d="M12 1.8c3.1 2.6 4.2 6.2 4.2 9.8L14 14.4h-4L7.8 11.6C7.8 8 8.9 4.4 12 1.8z"/><path d="M7.6 12.8L4.4 17.6l3.6-.7zM16.4 12.8l3.2 4.8-3.6-.7z"/><path d="M10.4 16h3.2L12 22z" opacity=".75"/>'),
  sabo: svgI('<path d="M12 1.8l2.3 6.4 6.7-1.4-4.4 5.2 4.4 5.2-6.7-1.4L12 22.2l-2.3-6.4-6.7 1.4 4.4-5.2-4.4-5.2 6.7 1.4z"/>'),
  eng: svgI('<path d="M14.8 5.9a4.2 4.2 0 0 0-5.3 5.3L3.4 17.3a1.9 1.9 0 0 0 2.7 2.7l6.1-6.1a4.2 4.2 0 0 0 5.3-5.3l-2.7 2.7-2.5-.7-.7-2.5z"/>'),
  bunker: svgI('<path d="M3 17a9 9 0 0 1 18 0z"/><rect x="2" y="17" width="20" height="3.4" rx="1"/><rect x="8.5" y="11.5" width="7" height="2.2" fill="#12091a"/>'),
  hosp: svgI('<rect x="9" y="2.5" width="6" height="19" rx="1.2"/><rect x="2.5" y="9" width="19" height="6" rx="1.2"/>'),
  mine: svgI('<path d="M12 2l9 10-9 12L3 12z"/>'),
  farm: svgI('<path d="M3 11l8-8 8 8v11H3z"/><rect x="8" y="14" width="6" height="8" fill="#12091a"/>'),
  radar: svgI('<path d="M4 15a8 8 0 0 1 16 0" stroke="currentColor" stroke-width="2.4" fill="none" stroke-linecap="round"/><path d="M12 15v5.6M7.6 20.6h8.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="10.2" r="1.6"/><path d="M15.4 5.2a6.2 6.2 0 0 1 3.2 3.2M17.5 2.8a9.4 9.4 0 0 1 4.6 4.6" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round"/>'),
};
const BUFF_ICON = [svgI('<circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2.4"/>'), svgI('<path d="M13.5 2L5 13.5h5.5L9.5 22 19 9.5h-5.8z"/>'), svgI('<path d="M12 2.2L4 5.4v6c0 5 3.3 8.9 8 10.4 4.7-1.5 8-5.4 8-10.4v-6z"/>'), svgI('<path d="M3 21V10l6 3V9l6 3V5h3v7h3v9z"/>'), svgI('<path d="M3 12l9-8v5h9v6h-9v5z"/>'), ICONS.air, svgI('<path d="M14.8 5.9a4.2 4.2 0 0 0-5.3 5.3L3.4 17.3a1.9 1.9 0 0 0 2.7 2.7l6.1-6.1a4.2 4.2 0 0 0 5.3-5.3l-2.7 2.7-2.5-.7-.7-2.5z"/>')];
const WORLD_ICON = [
  svgI('<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 5l3 7-3 7-3-7z"/>'),
  svgI('<path d="M5 19C5 9 11 4 20 4c0 9-5 15-13 15z"/><path d="M5 19L14 10" stroke="#12091a" stroke-width="1.6" fill="none"/>'),
  svgI('<circle cx="12" cy="8" r="3.6"/><path d="M2 20q5-8 10-2t10-2v4z"/>'), ICONS.SNOW,
  svgI('<path d="M12 22V11" stroke="currentColor" stroke-width="2" fill="none"/><path d="M12 11C8 6 4 8 3 11c4-2 7-1 9 0zM12 11c4-5 8-3 9 0-4-2-7-1-9 0zM12 11C11 6 14 3 17 3c-1 3-3 5-5 8zM12 11C13 6 10 3 7 3c1 3 3 5 5 8z"/>'),
  svgI('<path d="M3 17q3-3 6 0t6 0 6 0v3H3z"/><path d="M8 14a4 4 0 0 1 8 0z"/>'),
  svgI('<path d="M2 20l7-13 4 7 3-4 6 10z"/>')];
const GM_ICON = [svgI('<path d="M6 3v18" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/><path d="M6 4h12l-3 4 3 4H6z"/>'),
  svgI('<path d="M7 18a4 4 0 0 1 .5-8A6 6 0 0 1 19 11a3.500 3.500 0 0 1-.5 7z"/>'),
  svgI('<rect x="2" y="7" width="12" height="9" rx="1"/><path d="M14 10h4l4 3.500V16h-8z"/><circle cx="7" cy="18" r="2.100" stroke="#12091a" stroke-width="1"/><circle cx="17" cy="18" r="2.100" stroke="#12091a" stroke-width="1"/>'),
  svgI('<path d="M15 3v18" stroke="currentColor" stroke-width="2" fill="none" stroke-dasharray="2.500 2" stroke-linecap="round"/><path d="M3 12h11M10 7l5 5-5 5" stroke="currentColor" stroke-width="2.200" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M19 8l3 8M22 8l-3 8" stroke="currentColor" stroke-width="1.200" fill="none"/>'),
  svgI('<path d="M13 2L4 14h6l-1 8 10-13h-6z"/>')];
const RAND_ICON = svgI('<rect x="4" y="4" width="16" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="9" cy="9" r="1.700"/><circle cx="15" cy="15" r="1.700"/><circle cx="12" cy="12" r="1.700"/>');
function buildSide() {
  const rec = $('f2Rec'), tech = $('f2Tech');
  UTYPES.forEach(t => { const b = document.createElement('button'); b.type = 'button'; b.className = 'flBtn two'; b.addEventListener('click', () => startBuild(t)); rec.appendChild(b); recBtns.push(b); });
  TECH.forEach((n, k) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'flBtn two'; b.addEventListener('click', () => research(k)); tech.appendChild(b); techBtns.push(b); });
}
const chip = (icon, n, cls) => '<span class="chip ' + (cls || '') + '">' + icon + ' ' + n + '</span>';
const cdChip = (icon, name, txt, frac, cls) => '<span class="f2cd ' + (cls || '') + '" style="--p:' + clamp(frac, 0, 1).toFixed(2) + '" title="' + name + ': ' + txt + '"><span class="f2cdR"><i>' + icon + '</i></span><span class="f2cdT"><b>' + name + '</b><em>' + txt + '</em></span></span>';
const speedText = (u, side) => g.pace(u).toFixed(2) + '/s';
const mpText = v => { const r = Math.round(v * 10) / 10; return Number.isInteger(r) ? String(r) : r.toFixed(1); };
function btHud(s) {                                                                  // Breakthrough: how much of the Line the attacker holds, the streak and the round counter
  const b = g.bt, L = g.lineHold(), pc = Math.round(100 * L.f), pair = duo && !net, mine = !pair && b.att === s, rd = Math.min(g.round, BT_ROUNDS), need = g.rt ? RT_BT_HOLD + ' seconds' : BT_TURNS + ' turns';
  const who = pair ? SIDE_NAME[b.att] + ' holds ' : mine ? 'You hold ' : 'The enemy holds ';      // (pair: one screen shared by both sides)
  return '<div class="mdI" title="' + (g.rt ? RT_BREAK_DESC : GAMEMODES[3].desc) + '">' + GM_ICON[3] + '<span><b>' + (pair ? 'Breakthrough' : mine ? 'Break the Line' : 'Hold the Line') + '</b> ' + who + '<em class="btN">' + pc + '%</em> of the Line (' + Math.round(100 * g.btNeed()) + '% for ' + need + ' wins)' + (g.rt ? (b.hold ? ' · <em class="btN">' + Math.ceil(RT_BT_HOLD - b.hold) + ' s to go</em>' : '') + ' · ' + g.clock(Math.ceil(RT_BT_ROUNDS * BEAT - g.time)) + ' left' : (b.streak ? ' · <em class="btN">' + b.streak + '/' + BT_TURNS + '</em>' : '') + ' · Round ' + rd + '/' + BT_ROUNDS) + '</span></div>';
}
const colW = s => '<b style="color:' + SIDE_COL[s] + '">' + SIDE_NAME[s].toLowerCase() + '</b>';
function nextWx() { return g.round + (3 - (g.round - 1) % 3); }
function hintText(s, pt) {
  if (g.winner >= 0) return 'The game is over.';
  if (g.rt && !mode) return (rtPaused ? '<b class="gold">Paused.</b> Orders given now start when you press Resume (Space). ' : '') + (grp.length ? '<b class="wht">' + grp.length + ' units selected.</b> Tap ground and they march there together, or tap an enemy and they all <b class="red">hunt</b> it.' : sel && !sel.dead ? 'Tap ground to <b class="wht">march</b> there, an enemy to <b class="red">hunt</b> it, or the unit again to halt. It fires on its own when something is in range.' : 'Tap one of your ' + colW(s) + ' units, then tap where it should go. To move <b class="wht">several at once</b>: drag a box with <b>Select</b> (or Shift+drag), press <b>All units</b>, or double-tap a unit for all of its kind.');
  if (!pt) return (g.ns === 3 ? SIDE_NAME[g.turn] + ' is' : 'The enemy is') + ' moving. Watch the frontline and the log below.';
  if (mode === 1) return 'Tap a <b class="grn">green tile</b> next to your HQ or a supplied city to place the ' + buildType.label + '. Esc cancels.';
  if (mode === 2) return 'Tap an <b class="gold">enemy unit</b> to bomb it. Enemies up to 2 tiles away are hit too.';
  if (mode === 4) return 'Tap a <b class="blue">light-blue tile</b> deep in enemy territory, away from enemy units. The squad lands with ' + PARA_HP + ' HP, is cut off from supply and can act next turn: aim for an undefended city or factory.';
  if (mode === 5) return 'Tap a <b class="gold">gold-ringed city</b> (or your HQ) to auto-spawn the chosen unit there. Esc cancels.';
  if (mode === 3) return 'Tap a <b class="gold">gold-ringed city</b> to fortify it. Each level makes an enemy take one more round to capture it. Esc cancels.';
  if (sel && !sel.dead) {
    if (sel.attacked) return 'This unit has already acted this turn. Select another one, or press End turn.';
    return '<b class="wht">Light tiles</b> = where it can move' + (g.unitMp(sel) >= 3 ? ' (a circle: diagonals cost 1.4)' : '') + '. <b class="red">Red frame</b> = attack now. <b class="gold">Orange dashed frame</b> = one tap moves in and attacks.';
  }
  const idle = g.units.filter(u => u.side === s && !u.attacked && !u.fresh && u.mp > 0).length;
  return 'Tap one of your ' + colW(s) + ' units to give orders (' + idle + ' can still act), or recruit new ones. Press <b>End turn</b> when you are done.';
}
function territory() {                                                              // share of the walkable ground held by each side (leading the strongest rival by more than the neutral margin) and the neutral rest
  const c = [0, 0, 0]; let neu = 0, tot = 0;
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (g.ter[x][y].passable) { tot++; let hit = false; for (let s = 0; s < g.ns; s++) if (g.own(s, x, y) > NEUT) { c[s]++; hit = true; break; } if (!hit) neu++; }
  return { c, neu, tot: Math.max(1, tot) };
}
function refresh() {
  if (!g) return;
  groupBar();
  autoUi(viewSide());
  sugUpdate();
  const rt = g.rt; if (rt && mode === 1 && humanTurn()) spawn = g.spawnTiles(me());
  $('f2Speed').style.display = rt && !net ? '' : 'none'; $('f2Speed').textContent = 'Speed: ' + rtSpeed + '× [V]'; $('f2Sug').style.display = rt || net ? 'none' : '';
  setHTML('f2End', rt ? (net ? ballotLabel() : rtPaused ? '&#9654; Resume &middot; Space' : '&#10074;&#10074; Pause &middot; Space') : 'End turn &middot; Space');
  const pt = humanTurn(), s = viewSide(), inc = g.income(s), ns = g.ns;
  $('f2Side').classList.toggle('waiting', g.winner < 0 && !pt);                       // while the bots move, only the status, the map notes and the log stay
  const turnTxt = g.winner >= 0 ? 'GAME OVER' : rt ? (rtPaused ? 'PAUSED' : 'LIVE') : net && pt ? 'YOUR TURN' : duo ? SIDE_NAME[g.turn].toUpperCase() + "'S TURN" : pt ? 'YOUR TURN' : (ns === 3 ? SIDE_NAME[g.turn].toUpperCase() : 'ENEMY') + ' TURN';
  const turnCls = g.winner >= 0 ? '' : ['blue', 'red', 'gold'][pt ? s : g.turn];
  setHTML('f2Turn', '<span class="pill ' + turnCls + '">' + turnTxt + '</span><span class="rd">' + (rt ? 'Time <b>' + g.clock() + '</b>' : 'Round <b>' + g.round + '</b>') + ' · ' + oppText() + '</span>');
  const wk = WX_KEYS.find(k => WX[k] === g.wx);
  setHTML('f2Wx', '<span class="wxI wx' + wk + '" title="' + g.wx.fx + '">' + ICONS[wk] + '</span><span class="wxT" title="' + g.wx.fx + '"><b>' + g.wx.label + '</b><small>' + g.wx.fx.split(',')[0].split('.')[0] + ' · may change ' + (rt ? 'in ' + Math.ceil((nextWx() - g.round) * BEAT - g.beatAcc) + ' s' : 'at round ' + nextWx()) + '</small></span>');
  const cardHtml = (icon, label, val, incv, cls) => '<div class="resCard ' + cls + '"><div class="ic">' + icon + '</div><div><div class="lbl">' + label + '</div><div class="val">' + Math.floor(val) + '</div><div class="inc">' + (incv >= 0 ? '+' : '') + (rt ? (incv * RT_ECO / BEAT).toFixed(1) + ' per second' : incv + ' per turn') + '</div></div></div>';
  setHTML('f2Res', cardHtml(ICON_IND, 'Industry', g.ind[s], inc[0], 'ind') + cardHtml(ICON_MAN, 'Manpower', g.man[s], inc[1], 'man'));
  const ac = g.airCost(s), pc = g.paraCost(s), roc = g.units.filter(u => u.side === s && u.t === UT.ROCKET), cdo = g.units.filter(u => u.side === s && u.t === UT.COMMANDO);
  const paraAt = rt ? 'at ' + g.clock((g.paraRound(s) - 1) * BEAT) : 'round ' + g.paraRound(s);
  const airTxt = g.airCd[s] > 0 ? g.cdTxt(g.airCd[s]) : g.ind[s] < ac ? 'need ' + ac + ' I' : 'ready', paraTxt = g.round < g.paraRound(s) ? paraAt : g.paraCd[s] > 0 ? g.cdTxt(g.paraCd[s]) : 'ready';
  let cds = cdChip(ICONS.air, 'Airstrike', airTxt, g.airCd[s] > 0 ? 1 - g.airCd[s] / (g.airBaseCd(s) * g.beat) : 1, g.airCd[s] > 0 ? 'wait' : g.ind[s] < ac ? 'low' : 'ok') + cdChip(ICONS.para, 'Paratroopers', paraTxt, g.round < g.paraRound(s) ? g.round / g.paraRound(s) : g.paraCd[s] > 0 ? 1 - g.paraCd[s] / (g.paraBaseCd(s) * g.beat) : 1, g.round < g.paraRound(s) || g.paraCd[s] > 0 ? 'wait' : 'ok');
  if (roc.length) { const re = roc.filter(u => u.cd > 0), mx = Math.max(0, ...re.map(u => u.cd)); cds += cdChip(ICONS.rocket, 'Rockets', re.length ? re.length + ' of ' + roc.length + ' reloading' : 'all ready', re.length ? 1 - mx / (UT.ROCKET.reload * g.beat) : 1, re.length ? 'wait' : 'ok'); }
  if (cdo.length) { const re = cdo.filter(u => u.cd > 0), mx = Math.max(0, ...re.map(u => u.cd)); cds += cdChip(ICONS.sabo, 'Sabotage', re.length ? re.length + ' of ' + cdo.length + ' recovering' : 'ready', re.length ? 1 - mx / (UT.COMMANDO.sab * g.beat) : 1, re.length ? 'wait' : 'ok'); }
  setHTML('f2CD', cds);
  setHTML('f2Mini', 'Units ' + g.units.filter(u => u.side === s).length + ' (' + ['Blue', 'Red', 'Gold'].slice(0, ns).map((n, k) => k === s ? '' : '<span style="color:' + SIDE_COL[k] + '">' + g.count(k) + '</span>').filter(Boolean).join(' · ') + ')');
  setHTML('f2Buffs', [...Array(ns).keys()].map(k => '<span class="bchip" style="--c:' + SIDE_COL[k] + '" title="' + BUFFS[g.buff[k]].name + ': ' + BUFFS[g.buff[k]].pro + '. Drawback: ' + BUFFS[g.buff[k]].con + '"><i>' + BUFF_ICON[g.buff[k]] + '</i>' + (net && k === s ? 'You (' + SIDE_NAME[k] + ')' : duo || ns === 3 && k > 0 ? SIDE_NAME[k] : k === s ? 'You' : 'Enemy') + ': <b>' + BUFFS[g.buff[k]].name + '</b></span>').join(''));
  const wxHud = '<span class="hp wx" title="' + g.wx.label + ': ' + g.wx.fx + '">' + ICONS[wk] + ' ' + g.wx.label + '</span>', cdHud = '<span class="hp f2cdh ' + (g.airCd[s] > 0 || g.ind[s] < ac ? '' : 'ok') + '" title="Airstrike: ' + airTxt + '">' + ICONS.air + ' ' + (g.airCd[s] > 0 ? Math.ceil(g.airCd[s]) : '&#10003;') + '</span><span class="hp f2cdh ' + (g.round < g.paraRound(s) || g.paraCd[s] > 0 ? '' : 'ok') + '" title="Paratroopers: ' + paraTxt + '">' + ICONS.para + ' ' + (g.round < g.paraRound(s) ? (rt ? g.clock((g.paraRound(s) - 1) * BEAT) : 'R' + g.paraRound(s)) : g.paraCd[s] > 0 ? Math.ceil(g.paraCd[s]) : '&#10003;') + '</span>';
  setHTML('f2Hud', '<span class="hp ' + turnCls + '">' + (g.winner >= 0 ? 'GAME OVER' : rt ? (rtPaused ? 'PAUSED' : 'LIVE') : net && pt ? 'YOUR TURN' : duo ? SIDE_NAME[g.turn] : pt ? 'YOUR TURN' : ns === 3 ? SIDE_NAME[g.turn].toUpperCase() : 'ENEMY TURN') + '</span><span class="hp">' + (rt ? g.clock() : 'Round ' + g.round) + '</span><span class="hp ind" title="Industry: buys units, research, structures and airstrikes">' + ICON_IND + ' ' + Math.floor(g.ind[s]) + ' <i>(' + (inc[0] >= 0 ? '+' : '') + (rt ? (inc[0] * RT_ECO / BEAT).toFixed(1) + '/s' : inc[0]) + ')</i></span><span class="hp man" title="Manpower: needed to recruit units">' + ICON_MAN + ' ' + Math.floor(g.man[s]) + ' <i>(+' + (rt ? (inc[1] * RT_ECO / BEAT).toFixed(1) + '/s' : inc[1]) + ')</i></span>' + wxHud + cdHud);
  { const cu = g.convoyUnit && g.convoyUnit(), box = (k, title, body) => '<div class="mdI" title="' + title + '">' + GM_ICON[k] + '<span>' + body + '</span></div>';      // one banner per active mode
    setHTML('f2Mode', (g.gm === 3 && g.bt ? btHud(s) : g.gm === 2 && g.conv ? box(2, GAMEMODES[2].desc, '<b>' + (g.conv.side === s ? 'Escort the convoy to the flag' : 'Destroy the ' + (duo && !net ? SIDE_NAME[g.conv.side] : 'enemy') + ' convoy') + '</b> ' + (cu ? 'Convoy HP ' + Math.round(cu.hp) + ' · ' + Math.round(100 * g.convProgress()) + '% of the way' : '')) : '')
      + (g.fog ? box(1, GAMEMODES[1].desc, '<b>Fog of War</b> Mist hides enemy units and who owns what outside the reach of your units.') : '')
      + (rt ? box(RAPID, GAMEMODES[RAPID].desc, '<b>Rapid</b> No rounds: income flows, units march and fire in real time. Recharge times are in seconds.') : '')); }
  setHTML('f2Hint', hintText(s, pt));
  const tr = territory(), seg = [], lab = [];
  if (g.fog && g.winner < 0) { const pc1 = 100 * tr.c[s] / tr.tot; seg.push('<i style="width:' + pc1 + '%;background:' + SIDE_COL[s] + '"></i>'); lab.push((duo && !net ? SIDE_NAME[s] : 'Your territory') + ' ' + Math.round(pc1) + '%'); } else
  for (let k = 0; k < ns; k++) { const pc2 = Math.round(100 * tr.c[k] / tr.tot); seg.push('<i style="width:' + (100 * tr.c[k] / tr.tot) + '%;background:' + SIDE_COL[k] + '"></i>'); lab.push(SIDE_NAME[k] + ' ' + pc2 + '%'); if (k === 0 && ns === 2 || k === 1 && ns === 3) { seg.push('<i class="neu" style="width:' + (100 * tr.neu / tr.tot) + '%"></i>'); lab.push('Neutral ' + Math.round(100 * tr.neu / tr.tot) + '%'); } }
  setHTML('f2BarSeg', seg.join('')); $('f2BarTxt').textContent = lab.join(' · ');
  UTYPES.forEach((t, i) => {
    const b = recBtns[i], need = [g.ind[s] < t.ind ? Math.ceil(t.ind - g.ind[s]) + ' more industry' : '', g.man[s] < t.man ? Math.ceil(t.man - g.man[s]) + ' more manpower' : ''].filter(Boolean).join(' and ');
    setHTMLEl(b, '<div class="r1"><span><small>' + (i + 1) + '</small> <b>' + t.label + '</b></span><span>' + chip(ICON_IND, t.ind, g.ind[s] < t.ind ? 'lack' : 'ind') + chip(ICON_MAN, t.man, g.man[s] < t.man ? 'lack' : 'man') + '</span></div><div class="r2">' + (need ? 'Need ' + need : 'ATK ' + t.atk + ' · DEF ' + t.def + (rt ? ' · SPEED ' + speedText({ t, side: s }) : ' · MOVE ' + g.unitMp({ t, side: s })) + (t.range > 1 ? ' · RANGE ' + t.range : '') + (t.desc && i >= BASIC ? ' · ' + t.desc.split('.')[0] : '')) + '</div>');
    b.title = t.label + ': attack ' + t.atk + ', defence ' + t.def + (rt ? ', speed ' + speedText({ t, side: s }) + ' tiles' : ', move ' + g.unitMp({ t, side: s })) + (t.range > 1 ? ', range ' + t.range + (t.minr > 1 ? ' (min ' + t.minr + ')' : '') + ' (must not move to fire)' : '') + '. ' + t.desc + ' Appears next to your HQ / supplied cities and ' + (rt ? 'is ready after ' + BEAT / 2 + ' seconds.' : 'can act next turn.');
    b.disabled = !(pt && !need); b.classList.toggle('on', mode === 1 && buildType === t);
  });
  const air = $('f2Air'); setHTMLEl(air, '<div class="r1"><span><small>A</small> <b class="ico">' + ICONS.air + ' Airstrike</b></span><span>' + chip(ICON_IND, ac, g.ind[s] < ac ? 'lack' : 'ind') + '</span></div><div class="r2">' + Math.round(g.airDmg(s)) + ' damage, ' + Math.round(AIR_SPLASH1 * (g.bf(s).airDmg || 1)) + ' / ' + Math.round(AIR_SPLASH2 * (g.bf(s).airDmg || 1)) + ' splash within 2 tiles · cooldown ' + (rt ? g.airBaseCd(s) * BEAT + ' s' : g.airBaseCd(s)) + '</div>');
  air.disabled = !(pt && g.ind[s] >= ac && g.airCd[s] === 0); air.classList.toggle('on', mode === 2);
  const fortOk = g.nodes.some(n => !g.fortReason(s, n)), fort = $('f2Fort'), myCities = g.nodes.filter(n => n.t === NT.CITY && n.owner === s && n.fort < g.fortMax(s)), fortMin = myCities.length ? Math.min(...myCities.map(n => g.fortCost(s, n.fort))) : g.fortCost(s, 0);
  setHTMLEl(fort, '<div class="r1"><span><small>F</small> <b>Fortify city</b></span><span>' + chip(ICON_IND, [0, 1, 2].slice(0, g.fortMax(s)).map(l => g.fortCost(s, l)).join(' / '), g.ind[s] < fortMin ? 'lack' : 'ind') + '</span></div><div class="r2">Level ' + ['I', 'II', 'III'].slice(0, g.fortMax(s)).join(' / ') + ': enemies need ' + (rt ? BEAT + ' seconds per level' : 'that many extra rounds') + ' to take it</div>');
  fort.disabled = !(pt && fortOk); fort.classList.toggle('on', mode === 3);
  { const tb = $('f2Trade'), tr2 = g.exchReason(s); setHTMLEl(tb, '<div class="r1"><span><small>T</small> <b>Trade manpower</b></span><span>' + chip(ICON_MAN, EXCH_MAN, g.man[s] < EXCH_MAN ? 'lack' : 'man') + ' &rarr; ' + chip(ICON_IND, '+' + EXCH_IND, 'ind') + '</span></div><div class="r2">' + (rt ? Math.max(0, Math.floor(EXCH_MAX - g.exch[s] + 1e-6)) + ' of ' + EXCH_MAX + ' trades ready, one returns every ' + BEAT / EXCH_MAX + ' s' : EXCH_MAX - g.exch[s] + ' of ' + EXCH_MAX + ' trades left this turn') + '</div>'); tb.disabled = !(pt && !tr2); }
  { const hb = $('f2Heal'), hs = sel && !sel.dead && sel.side === s ? sel : null, hr = hs ? g.healReason(hs) : 'Select a wounded unit', amt = hs && !hr ? Math.floor(Math.min(g.healAmount(hs), g.man[s] * 4)) : 0, hc = Math.ceil(amt / 4);
    setHTMLEl(hb, '<div class="r1"><span><small>H</small> <b>Heal unit</b></span><span>' + chip(ICON_MAN, hs && !hr ? hc : '1 per 4 HP', hs && !hr && g.man[s] < hc ? 'lack' : 'man') + '</span></div><div class="r2">' + (hs && !hr ? '+' + amt + ' HP, the unit rests ' + (rt ? 'for ' + BEAT + ' seconds' : 'this turn') : hr) + '</div>'); hb.disabled = !(pt && hs && !hr); }
  { const pr = g.paraReason(s), pb = $('f2Para'); setHTMLEl(pb, '<div class="r1"><span><small>P</small> <b class="ico">' + ICONS.para + ' Paratroopers</b></span><span>' + chip(ICON_IND, pc[0], g.ind[s] < pc[0] ? 'lack' : 'ind') + chip(ICON_MAN, pc[1], g.man[s] < pc[1] ? 'lack' : 'man') + '</span></div><div class="r2">' + (g.round < g.paraRound(s) ? 'Unlocks ' + (rt ? 'at ' + g.clock((g.paraRound(s) - 1) * BEAT) : 'in round ' + g.paraRound(s)) : g.paraCd[s] > 0 ? 'Rearming: ready in ' + g.cdTxt(g.paraCd[s]) : 'Drop a squad behind enemy lines') + '</div>'); pb.disabled = !(pt && !pr); pb.classList.toggle('on', mode === 4); }
  { const eb = $('f2EvalBox'); eb.style.display = showEval && !net ? '' : 'none'; $('f2Eval').textContent = 'Eval bar: ' + (showEval ? 'on' : 'off') + ' [E]';
    if (showEval && g && !net) {
      const e = evalNow(), pct = Math.round(e.p * 100), v = e.v, adv = e.raw >= 9 || e.raw <= -9 ? 'decisive' : Math.abs(e.raw) < 0.25 ? 'even' : Math.abs(e.raw) < 0.8 ? 'slight edge' : Math.abs(e.raw) < 1.8 ? 'clear edge' : 'winning';
      setHTML('f2EvalBox', '<div class="evh"><b>' + (adv === 'even' ? 'Position: even' : (e.raw >= 0 ? sideName(v) : g.ns === 3 ? 'The field' : sideName(1 - v)) + ': ' + adv) + ' (' + (e.raw >= 0 ? '+' : '-') + Math.min(99, Math.abs(e.raw)).toFixed(1) + ')</b><span>' + (g.ns === 3 ? sideName(v) + ' vs the other two (average)' : sideName(v) + ' ' + pct + '% / ' + sideName(1 - v) + ' ' + (100 - pct) + '%') + '</span></div><div class="evc">' + e.parts.map((x, i) => '<i class="' + (x > 0.05 ? 'pos' : x < -0.05 ? 'neg' : '') + '" title="' + EV_NAMES[i] + ': ' + (x >= 0 ? sideName(v) : 'the others') + ' ahead">' + EV_NAMES[i] + ' ' + (x >= 0 ? '+' : '') + x.toFixed(1) + '</i>').join('') + '</div>');
    } }
  $('f2Sound').textContent = soundOn ? 'Sound: on' : 'Sound: off';
  const su = sel && !sel.dead && sel.side === s ? sel : null, depBtn = $('f2Depot'), dc = su ? g.buildCostFor(su, 'DEPOT') : g.buildCost(s, 'DEPOT'), dr = su ? g.buildReason(su, 'DEPOT') : 'Select a unit first';
  setHTMLEl(depBtn, '<div class="r1"><span><small>D</small> <b>Forward depot</b></span><span>' + chip(ICON_IND, dc, g.ind[s] < dc ? 'lack' : 'ind') + '</span></div><div class="r2">' + (su && !dr ? 'Build a supply point under the selected unit' : su ? dr : 'Select a unit, then build a supply point under it') + (su && su.t === UT.ENG ? '' : ' · engineers pay half') + '</div>');
  depBtn.disabled = !(pt && su && !dr);
  const isEng = !!(su && su.t === UT.ENG), isCdo = !!(su && su.t === UT.COMMANDO);
  for (const [id, key, ic, k] of [['f2Bunk', 'BUNKER', ICONS.bunker, 'Bunker'], ['f2Hosp', 'HOSPITAL', ICONS.hosp, 'Field hospital'], ['f2Rad', 'RADAR', ICONS.radar, 'Radar'], ['f2Mine', 'MINE', ICONS.mine, 'Mine'], ['f2Farm', 'FARM', ICONS.farm, 'Farm']]) {
    const bt = $(id); bt.style.display = isEng ? '' : 'none'; if (!isEng) continue; const r = g.buildReason(su, key), c = g.buildCostFor(su, key);
    setHTMLEl(bt, '<div class="r1"><span><b class="ico">' + ic + ' ' + k + '</b></span><span>' + chip(ICON_IND, c, g.ind[s] < c ? 'lack' : 'ind') + '</span></div><div class="r2">' + (r || NT[key].desc) + '</div>'); bt.disabled = !(pt && !r);
  }
  { const rb = $('f2Rep'); rb.style.display = isEng ? '' : 'none'; if (isEng) { const r = g.repairReason(su); setHTMLEl(rb, '<div class="r1"><span><small>R</small> <b class="ico">' + ICONS.eng + ' Repair</b></span><span><span class="chip ok">free</span></span></div><div class="r2">' + (r || '+' + g.repairAmount(su) + ' HP to every damaged friendly unit next to the engineer') + '</div>'); rb.disabled = !(pt && !r); } }
  { const sb = $('f2Sab'); sb.style.display = isCdo ? '' : 'none'; if (isCdo) { const r = g.sabotageReason(su); setHTMLEl(sb, '<div class="r1"><span><small>X</small> <b class="ico">' + ICONS.sabo + ' Sabotage</b></span><span><span class="chip">' + (su.cd > 0 ? g.cdTxt(su.cd) : 'ready') + '</span></span></div><div class="r2">' + (r || 'Destroy an adjacent enemy depot, bunker, hospital or radar') + '</div>'); sb.disabled = !(pt && !r); } }
  TECH.forEach((n, k) => {
    const b = techBtns[k], lvl = g.tech[s][k], cost = g.techCost(s, k), cap = g.techCap(s, k);
    setHTMLEl(b, '<div class="r1"><span><b>' + n + '</b> <small>level ' + lvl + '/' + cap + '</small></span><span>' + (lvl < cap ? chip(ICON_IND, cost, g.ind[s] < cost ? 'lack' : 'ind') : '<span class="chip max">MAX</span>') + '</span></div><div class="r2">' + TECH_DESC[k] + '</div>');
    b.disabled = !(pt && lvl < cap && g.ind[s] >= cost);
  });
  $('f2End').disabled = !pt; $('f2Supply').classList.toggle('on', showSupply);
  const u = sel;
  if (u && !u.dead) { const t = g.ter[u.x][u.y], cv2 = g.coverAt(u); setHTML('f2Info', '<b>' + u.t.label + '</b> &nbsp; HP <b>' + Math.round(u.hp) + '</b>/100 &nbsp; ' + (rt ? 'Speed <b>' + speedText(u, u.side) + '</b>' : 'Move left <b>' + mpText(u.mp) + '</b>') + '<br>ATK ' + u.t.atk + ' · DEF ' + u.t.def + (u.t.range > 1 ? ' · RANGE ' + u.t.range + (u.t.minr > 1 ? ' (min ' + u.t.minr + ')' : '') : '') + '<br>Dug in: ' + u.entr + '/' + g.entrMax(u.side) + ' &nbsp; on ' + t.label + ' (defence x' + t.def + ')' + (cv2 ? ' + bunker' : '') + '<br>' + (g.sup[u.side][u.x][u.y] ? '<span class="ok">Supplied</span>' : '<span class="bad">CUT OFF - ' + (rt ? 'losing HP, slower' : 'losing HP every turn') + '</span>') + (rt ? ' &nbsp;(' + (u.train > 0 ? 'training ' + Math.ceil(u.train) + ' s' : u.act > 0 ? 'reloading ' + Math.ceil(u.act) + ' s' : u.path.length ? 'marching' : 'ready') + ')' : u.attacked ? ' &nbsp;(has acted)' : '') + (u.cd > 0 && !(rt && u.t.reload) ? '<br><span class="bad">' + (u.t.reload ? 'Reloading' : 'Recovering') + ': ' + g.cdTxt(u.cd) + '</span>' : '') + (u.t.desc && u.t.o >= BASIC ? '<br><i>' + u.t.desc + '</i>' : '')); }
  else setHTML('f2Info', '<i>No unit selected.</i>');
  if (inb(hx, hy)) {
    const t = g.ter[hx][hy], n0 = g.nodeAt(hx, hy), n = n0 && nodeShown(n0) ? n0 : null, nSeen = !n || nodeSeen(n), h0 = g.grid[hx][hy], h = h0 && seenU(h0) ? h0 : null, fogged = fogV && !fogV[hx][hy]; let who = fogged ? 'Hidden by fog' : 'Neutral ground'; if (!fogged) for (let k = 0; k < ns; k++) if (g.own(k, hx, hy) > NEUT) who = SIDE_NAME[k] + ' territory';
    setHTML('f2Terr', t.label + ' (defence x' + t.def + ', move cost ' + (t.passable ? t.cost : 'impassable') + ') - ' + who + (t.note ? ' · ' + t.note : '') + (n ? ' - ' + (n.owner < 0 || !nSeen ? 'neutral ' : SIDE_NAME[n.owner].toLowerCase() + ' ') + (n.fort && nSeen ? 'fortified (level ' + n.fort + ') ' : '') + n.t.label.toLowerCase() + (n.contest > 0 && nSeen ? ' - CONTESTED, falls in ' + g.rds(n.contest) : '') + (n.t.cap && n.owner !== viewSide() ? ' (capturing costs ' + n.t.cap + ' HP)' : '') + (n.t.desc ? '. ' + n.t.desc : '') : '') + (h ? ' - ' + SIDE_NAME[h.side].toLowerCase() + ' ' + h.t.label + ' ' + Math.round(h.hp) + ' HP' : ''));
  } else setHTML('f2Terr', 'Hover or tap a tile for details.');
  const logEl = $('f2Log'); if (logShown < g.logs.length) { while (logShown < g.logs.length) logEl.appendChild(document.createTextNode(g.logs[logShown++] + '\n')); while (logEl.childNodes.length > 250) logEl.removeChild(logEl.firstChild); logEl.scrollTop = logEl.scrollHeight; }
  if (g.logs.length > 600) { const cut = g.logs.length - 300; g.logs.splice(0, cut); logShown -= cut; }      // the page shows 250 lines; older ones are not kept
}
function setHTMLEl(el, html) { if (el._h !== html) { el._h = html; el.innerHTML = html; const r2 = el.querySelector('.r2'); if (r2 && el.classList.contains('flBtn')) el.title = r2.textContent; } }
function showOver() {
  const win = g.winner === (net ? net.side : P), t = $('f2OverTitle');
  t.textContent = g.aborted ? 'Match aborted' : g.winner >= g.ns ? 'Match ended' : duo && !net ? SIDE_NAME[g.winner] + ' wins' : win ? 'Victory' : 'Defeat'; t.className = g.winner >= g.ns ? '' : duo && !net ? ['blue', 'red', 'gold'][g.winner] : win ? 'win' : 'lose';
  $('f2OverNew').textContent = net ? 'Back to lobby' : 'New game';
  $('f2OverMsg').textContent = g.endReason + '  ' + (g.rt ? 'Time ' + g.clock() : 'Round ' + g.round) + ' (' + oppText() + ').';
  showPanel('over');
}


// ---- move suggestions ("engine lines"): the Impossible-level analysis plays out the player's whole turn on a private copy of the game
// (purchases, research, air power, every unit's move and attack, in order) and the steps are shown as a numbered checklist and on the map.
// It re-thinks whenever the position changes, so after each of your moves the list shows what is left to do.
let sugOn = store.get('fl2.sug', '0') === '1', sug = { key: '', items: [], busy: false, done: false, tok: 0, t0: 0 }, sugHover = -1;
const sugCoord = (x, y) => (x + 1) + ',' + (y + 1);
function sugKey() {
  if (!g || g.rt || !humanTurn() || editing || net) return '';
  const s = me(); let k = g.round + ':' + g.turn + ':' + g.ind[s] + ':' + g.man[s] + ':' + g.airCd[s] + ':' + g.paraCd[s] + ':' + g.nodes.length + ':' + g.tech[s].join('');
  for (const u of g.units) k += ';' + u.x + ',' + u.y + ',' + Math.round(u.hp) + (u.attacked ? 'a' : '') + (u.fresh ? 'f' : '') + u.side;
  for (const n of g.nodes) k += '|' + n.owner + n.fort;
  return k;
}
function sugCancel() { sug.tok++; sug.busy = false; }
function sugCompute() {
  const tok = ++sug.tok, s = me(); sug.busy = true; sug.done = false; sug.items = []; sug.t0 = performance.now();
  let c;
  try { c = new Game(0, g.diff, g.duo, g.serialize()); } catch (e) { sug.busy = false; return; }
  setDims(g.ns);                                                                     // the private copy shares the map size with the real game
  c.rng.s = g.rng.s; c.fxOn = false; c.sfx = null; c.turn = s;
  if (g.fog) { const vv = g.visible(s); for (const u of c.units.slice()) if (u.side !== s && !vv[u.x][u.y]) { c.units.splice(c.units.indexOf(u), 1); c.grid[u.x][u.y] = null; } c.recompute(); }          // the advisor sees only what you see
  const items = [], el = new Elite(c, s), lab = u => u.t.label;
  const rec = (name, f) => { const o = c[name].bind(c); c[name] = (...a) => f(o, ...a); };
  rec('exchange', (o, q) => { const r = o(q); if (r) items.push({ k: 'trade' }); return r; });
  rec('research', (o, q, k) => { const r = o(q, k); if (r) items.push({ k: 'research', a: k, lvl: c.tech[q][k] }); return r; });
  rec('build', (o, q, t, x, y) => { const r = o(q, t, x, y); if (r) items.push({ k: 'build', t, x, y }); return r; });
  rec('airStrike', (o, q, x, y) => { const d = c.grid[x][y], r = o(q, x, y); if (r) items.push({ k: 'air', x, y, tl: d ? lab(d) : '' }); return r; });
  rec('paradrop', (o, q, x, y) => { const r = o(q, x, y); if (r) items.push({ k: 'para', x, y }); return r; });
  rec('fortify', (o, q, n) => { const r = o(q, n); if (r === true) items.push({ k: 'fort', x: n.x, y: n.y, lvl: n.fort }); return r; });
  rec('buildStruct', (o, u, key) => { const x = u.x, y = u.y, r = o(u, key); if (r) items.push({ k: 'struct', key, x, y, ul: lab(u) }); return r; });
  rec('heal', (o, u) => { const x = u.x, y = u.y, r = o(u); if (r) items.push({ k: 'heal', x, y, ul: lab(u) }); return r; });
  rec('repair', (o, u) => { const x = u.x, y = u.y, r = o(u); if (r) items.push({ k: 'repair', x, y, ul: lab(u) }); return r; });
  rec('sabotage', (o, u, n) => { const x = u.x, y = u.y, nn = n || c.sabotageTargets(u)[0], r = o(u, n); if (r && nn) items.push({ k: 'sabo', x, y, nx: nn.x, ny: nn.y, ul: lab(u) }); return r; });
  rec('move', (o, u, x, y, cost) => { const fx = u.x, fy = u.y; o(u, x, y, cost); if (u.x !== fx || u.y !== fy) items.push({ k: 'move', u, ul: lab(u), x: fx, y: fy, tx: u.x, ty: u.y, att: null }); });
  rec('attack', (o, a, d) => {
    const e = c.est(a, a.x, a.y, d), info = { x: d.x, y: d.y, tl: lab(d), dmg: Math.round(e[0]), back: Math.round(e[1]) }; o(a, d);
    const last = items[items.length - 1]; if (last && last.k === 'move' && last.u === a && !last.att) last.att = info; else items.push({ k: 'move', u: a, ul: lab(a), x: a.x, y: a.y, tx: a.x, ty: a.y, att: info });
  });
  const stage = [];
  stage.push(() => { el.economy(); });
  stage.push(() => { el.q = el.order(); });
  const step = () => {
    if (tok !== sug.tok) return;
    try {
      if (stage.length) stage.shift()();
      else if (el.q && el.q.length && c.winner < 0) { const u = el.q.shift(); if (u && !u.dead) el.exec(u, el.plan(u)); }
      else { sug.items = items.map(i => { const o = Object.assign({}, i); delete o.u; return o; }); sug.busy = false; sug.done = true; sug.key = sugKey(); setDims(g.ns); return; }
    } catch (e) { sug.busy = false; sug.done = true; sug.items = []; sug.err = String(e && e.message || e); return; }
    sug.items = items.map(i => { const o = Object.assign({}, i); delete o.u; return o; }); sug.key = sugKey();
    setTimeout(step, 0);
  };
  setTimeout(step, 30);
}
function sugUpdate() {
  const box = $('f2SugBox'); $('f2Sug').textContent = 'Move suggestions: ' + (sugOn ? 'on' : 'off') + ' [G]';
  if (!sugOn || !g || g.rt || net || !humanTurn() || editing) { if (box.style.display !== 'none') box.style.display = 'none'; sugCancel(); sug.key = ''; sug.items = []; return; }
  box.style.display = '';
  const k = sugKey();
  if (k !== sug.cur) { sug.cur = k; sugCancel(); sug.items = []; sug.done = false; clearTimeout(sug.deb); sug.deb = setTimeout(() => { if (sugOn && humanTurn() && sugKey() === sug.cur) sugCompute(); }, 350); }
  const it = sug.items, rows = [], ic = { build: ICON_IND, trade: ICON_MAN };
  it.forEach((i, n) => {
    let t;
    if (i.k === 'build') t = 'Recruit <b>' + i.t.label + '</b> on tile ' + sugCoord(i.x, i.y);
    else if (i.k === 'research') t = 'Research <b>' + TECH[i.a] + '</b> (level ' + i.lvl + ')';
    else if (i.k === 'trade') t = 'Trade manpower for industry';
    else if (i.k === 'air') t = 'Airstrike' + (i.tl ? ' on enemy <b>' + i.tl + '</b>' : '') + ' at ' + sugCoord(i.x, i.y);
    else if (i.k === 'para') t = 'Paradrop at ' + sugCoord(i.x, i.y);
    else if (i.k === 'fort') t = 'Fortify the city at ' + sugCoord(i.x, i.y) + ' (level ' + ['I', 'II', 'III'][i.lvl - 1] + ')';
    else if (i.k === 'struct') t = '<b>' + i.ul + '</b> at ' + sugCoord(i.x, i.y) + ': build <b>' + NT[i.key].label.toLowerCase() + '</b>';
    else if (i.k === 'heal') t = 'Heal <b>' + i.ul + '</b> at ' + sugCoord(i.x, i.y);
    else if (i.k === 'repair') t = '<b>' + i.ul + '</b> at ' + sugCoord(i.x, i.y) + ': repair neighbours';
    else if (i.k === 'sabo') t = '<b>' + i.ul + '</b> at ' + sugCoord(i.x, i.y) + ': sabotage the structure at ' + sugCoord(i.nx, i.ny);
    else { const mv = i.x !== i.tx || i.y !== i.ty; t = '<b>' + i.ul + '</b> ' + sugCoord(i.x, i.y) + (mv ? ' &rarr; ' + sugCoord(i.tx, i.ty) : ' holds') + (i.att ? ', hit <b>' + i.att.tl + '</b> at ' + sugCoord(i.att.x, i.att.y) + ' (about ' + i.att.dmg + ' damage, ' + i.att.back + ' back)' : ''); }
    rows.push('<li data-i="' + n + '"><span class="sgN">' + (n + 1) + '</span><span>' + t + '</span></li>');
  });
  const head = sug.busy || !sug.done ? '<div class="sgH"><b>Thinking...</b><span>' + (it.length ? it.length + ' steps so far' : 'analysing the position') + '</span></div>' : '<div class="sgH"><b>' + (it.length ? 'Suggested turn' : 'Nothing worth doing') + '</b><span>Impossible-level analysis of your side</span></div>';
  setHTML('f2SugBox', head + '<ol>' + rows.join('') + '</ol>' + (sug.done ? '<div class="sgF">' + (it.length ? 'Then press <b>End turn</b>. ' : 'Press <b>End turn</b>. ') + 'The list updates after every move you make.</div>' : ''));
}
function drawSug(T) {
  if (!sugOn || g.rt || net || !humanTurn() || !sug.items.length) return;
  ctx.save(); ctx.lineCap = 'round'; ctx.font = 'bold ' + Math.max(9, ts * .36) + 'px ' + SANS_; ctx.textAlign = 'center';
  const P_ = (x, y) => [ox + (x + .5) * ts, oy + (y + .5) * ts], badge = (x, y, n, col) => { const r = Math.max(7, ts * .26); ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill(); ctx.strokeStyle = '#2a0518'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.fillStyle = '#2a0518'; ctx.fillText(String(n), x, y + r * .36); };
  const pulse = .6 + .4 * Math.sin(T * 5);
  sug.items.forEach((i, n) => {
    if (n > 24) return; const hov = n === sugHover, a = hov ? 1 : .8; ctx.globalAlpha = a;
    if (i.k === 'move') {
      const [x0, y0] = P_(i.x, i.y), [x1, y1] = P_(i.tx, i.ty), mv = i.x !== i.tx || i.y !== i.ty;
      if (mv) {
        ctx.strokeStyle = '#ff7ac8'; ctx.lineWidth = hov ? 4 : 2.6; ctx.setLineDash([7, 5]); ctx.lineDashOffset = -T * 16; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.setLineDash([]);
        const an = Math.atan2(y1 - y0, x1 - x0), h = Math.max(7, ts * .3); ctx.fillStyle = '#ff7ac8'; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x1 - Math.cos(an - .45) * h, y1 - Math.sin(an - .45) * h); ctx.lineTo(x1 - Math.cos(an + .45) * h, y1 - Math.sin(an + .45) * h); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(255,122,200,.9)'; ctx.lineWidth = 2; rr(ctx, ox + i.tx * ts + 2, oy + i.ty * ts + 2, ts - 4, ts - 4, 4); ctx.stroke();
      } else { ctx.strokeStyle = 'rgba(255,122,200,.9)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x0, y0, ts * .62, 0, 6.283); ctx.stroke(); }
      if (i.att) { const [x2, y2] = P_(i.att.x, i.att.y); ctx.strokeStyle = '#ff4332'; ctx.lineWidth = 2.4; ctx.beginPath(); ctx.arc(x2, y2, ts * (.52 + .05 * pulse), 0, 6.283); ctx.stroke(); ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.setLineDash([3, 4]); ctx.stroke(); ctx.setLineDash([]); }
      badge(x1 + (mv ? ts * .3 : 0), y1 - ts * .45, n + 1, '#ff9ad1');
    } else if (i.k === 'build' || i.k === 'para' || i.k === 'air') {
      const [x, y] = P_(i.x, i.y), col = i.k === 'air' ? '#ffb04a' : i.k === 'para' ? '#6fb8ff' : '#6cf59a';
      ctx.strokeStyle = col; ctx.lineWidth = 2.6; ctx.beginPath(); ctx.arc(x, y, ts * (.55 + .08 * pulse), 0, 6.283); ctx.stroke(); badge(x, y - ts * .5, n + 1, col);
    } else if (i.k === 'fort') { const [x, y] = P_(i.x, i.y); ctx.strokeStyle = '#ffe27a'; ctx.lineWidth = 2.6; ctx.beginPath(); ctx.arc(x, y, ts * .85, 0, 6.283); ctx.stroke(); badge(x, y - ts * .75, n + 1, '#ffe27a'); }
    else if (i.x !== undefined) { const [x, y] = P_(i.x, i.y); ctx.strokeStyle = '#ff9ad1'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, ts * .62, 0, 6.283); ctx.stroke(); badge(x, y - ts * .5, n + 1, '#ff9ad1'); }
  });
  ctx.restore();
}
$('f2SugBox').addEventListener('click', e => { const li = e.target.closest('li[data-i]'); if (!li) return; const i = sug.items[+li.dataset.i]; if (i && i.x !== undefined) { focusOn(i.tx !== undefined ? i.tx : i.x, i.ty !== undefined ? i.ty : i.y, Math.max(zoom, 1.8)); } });
$('f2SugBox').addEventListener('pointerover', e => { const li = e.target.closest('li[data-i]'); sugHover = li ? +li.dataset.i : -1; });
$('f2SugBox').addEventListener('pointerleave', () => { sugHover = -1; });
$('f2Sug').addEventListener('click', () => { if (net) return; sugOn = !sugOn; store.set('fl2.sug', sugOn ? '1' : '0'); sug.cur = ''; });

// collapsible sidebar sections (click a heading); Research starts collapsed
for (const h of document.querySelectorAll('#f2Side > .flH')) {
  const nx = h.nextElementSibling; if (!nx) continue; const key = 'fl2.col.' + h.textContent.trim().slice(0, 8);
  h.style.cursor = 'pointer'; h.title = 'Click to collapse or expand';
  const set = shut => { nx.style.display = shut ? 'none' : ''; h.classList.toggle('shut', shut); };
  set(store.get(key, h.textContent.startsWith('Research') ? '1' : '0') === '1');
  h.addEventListener('click', () => { const shut = nx.style.display !== 'none'; set(shut); store.set(key, shut ? '1' : '0'); });
}

// ---- custom start editor: every tool shows the picture of the cell / unit / structure it places (the name is the tooltip)
const SV = (vb, inner) => '<svg class="ceSvg" viewBox="' + vb + '" aria-hidden="true">' + inner + '</svg>';
function edUnitIcon(o, col) {
  const w = 'stroke="#fff" fill="none" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"', f = 'fill="#fff"', sym = [
    '<path ' + w + ' d="M13 9l14 12M13 21L27 9"/>', '<ellipse ' + w + ' cx="20" cy="15" rx="9" ry="6"/>', '<circle ' + f + ' cx="20" cy="15" r="5"/>', '<path ' + w + ' d="M12 22L28 8"/>',
    '<circle ' + w + ' cx="20" cy="15" r="4.5"/><path ' + w + ' d="M20 5v5M20 20v5M10 15h5M25 15h5"/>', '<path ' + w + ' d="M12 17l8-7 8 7M12 24l8-7 8 7"/>',
    '<path ' + f + ' d="M20 5l5 11 3 8H12l3-8z"/>', '<path ' + f + ' d="M20 4l3 8 8 3-8 3-3 8-3-8-8-3 8-3z"/>', '<ellipse ' + w + ' cx="17" cy="15" rx="8" ry="7"/><path ' + w + ' d="M20 15h15"/>'][o];
  return SV('0 0 40 30', '<rect x="2" y="3" width="36" height="24" rx="6" fill="' + col + '" stroke="#0f1218" stroke-width="2"/>' + sym);
}
function edNodeIcon(k, col) {
  const f = 'fill="' + col + '"', w = 'stroke="' + col + '" fill="none" stroke-width="2.4" stroke-linecap="round"', sym = {
    HQ: '<path ' + f + ' d="M15 4l3.2 7 7.6.7-5.8 5 1.8 7.5L15 20.2 8.2 24.2 10 16.7 4.2 11.7 11.8 11z"/>',
    CITY: '<rect ' + f + ' x="5" y="14" width="6" height="11"/><rect ' + f + ' x="12" y="6" width="7" height="19"/><rect ' + f + ' x="20" y="16" width="6" height="9"/>',
    FACTORY: '<rect ' + f + ' x="5" y="14" width="20" height="11"/><rect ' + f + ' x="6" y="6" width="4" height="9"/><rect ' + f + ' x="14" y="9" width="4" height="6"/>',
    DEPOT: '<rect ' + f + ' x="7" y="7" width="16" height="16"/><path stroke="#0b1024" stroke-width="1.6" d="M7 7l16 16M23 7L7 23"/>',
    FARM: '<rect ' + f + ' x="4" y="12" width="14" height="13"/><path ' + f + ' d="M3 12l8-8 8 8z"/><rect ' + f + ' x="20" y="10" width="6" height="15"/><path ' + f + ' d="M20 10a3 3 0 0 1 6 0z"/><rect x="8" y="16" width="6" height="9" fill="#0b1024"/><path stroke="' + col + '" stroke-width="1.2" d="M8 16l6 9M14 16l-6 9"/>',
    MINE: '<path ' + f + ' d="M15 4l9 10-9 12L6 14z"/><path stroke="#0b1024" stroke-width="1.4" fill="none" d="M6 14h18M15 4l-3 10 3 12"/>',
    BUNKER: '<path ' + f + ' d="M4 20a11 11 0 0 1 22 0z"/><rect ' + f + ' x="3" y="20" width="24" height="4"/><rect x="10" y="14" width="10" height="3" fill="#0b1024"/>',
    HOSPITAL: '<rect ' + f + ' x="12" y="4" width="6" height="22"/><rect ' + f + ' x="4" y="12" width="22" height="6"/>',
    RADAR: '<path ' + w + ' d="M6 20a9 9 0 0 1 18 0"/><path ' + w + ' d="M15 20v6M10 26h10"/><circle ' + f + ' cx="15" cy="14" r="2"/>',
  }[k];
  return SV('0 0 30 30', '<rect x="1.5" y="1.5" width="27" height="27" rx="6" fill="#0b1024" stroke="' + col + '" stroke-width="2"/>' + sym);
}
function edTerrIcon(k) {
  const base = { PLAIN: '#92aa6c', FOREST: '#5c8254', HILL: '#b09e70', MOUNTAIN: '#80808a', WATER: '#5480b2', DESERT: '#dec482', SWAMP: '#607054', TUNDRA: '#cedeea', SHALLOWS: '#7ab2cc' }[k];
  const s = 'stroke="rgba(0,0,0,.45)" fill="none" stroke-width="1.8" stroke-linecap="round"', sym = {
    PLAIN: '<path ' + s + ' d="M8 20l3-3M17 12l3-3M20 23l3-3"/>', FOREST: '<circle cx="10" cy="12" r="4.5" fill="#285632"/><circle cx="20" cy="19" r="5" fill="#285632"/><circle cx="19" cy="9" r="3" fill="#285632"/>',
    HILL: '<path ' + s + ' d="M5 16a5 5 0 0 1 10 0M13 24a6 6 0 0 1 12 0" stroke="#6e5a37"/>', MOUNTAIN: '<path fill="#585860" d="M3 25l8-16 8 16zM14 25l7-12 7 12z"/><path fill="#fff" d="M11 9l-3 6h6zM21 13l-2.5 5h5z"/>',
    WATER: '<path stroke="rgba(255,255,255,.6)" fill="none" stroke-width="1.8" stroke-linecap="round" d="M5 12q3-4 6 0M16 21q3-4 6 0"/>', DESERT: '<path ' + s + ' stroke="#a07832" d="M4 18q6-6 12 0M14 25q5-4 11 0"/><path stroke="#46783c" stroke-width="2.4" fill="none" stroke-linecap="round" d="M21 14V7M18 11v-3M24 12v-3M18 11h6"/>',
    SWAMP: '<ellipse cx="11" cy="12" rx="6" ry="3" fill="#34565c"/><ellipse cx="20" cy="21" rx="6" ry="3" fill="#34565c"/><path stroke="#3a4a2c" stroke-width="1.6" d="M22 12l1-5M25 13l1-4"/>',
    TUNDRA: '<circle cx="9" cy="10" r="2.2" fill="#fff"/><circle cx="20" cy="9" r="1.8" fill="#fff"/><circle cx="15" cy="20" r="2.6" fill="#fff"/><path fill="#567878" d="M24 25l-4-12-4 12z"/>',
    SHALLOWS: '<ellipse cx="10" cy="11" rx="5" ry="2.4" fill="#e8d6a0"/><ellipse cx="20" cy="20" rx="5" ry="2.4" fill="#e8d6a0"/><path stroke="rgba(255,255,255,.6)" fill="none" stroke-width="1.6" d="M5 24q4-3 8 0"/>' }[k];
  return SV('0 0 30 30', '<rect x="1.5" y="1.5" width="27" height="27" rx="5" fill="' + base + '" stroke="rgba(0,0,0,.5)" stroke-width="1.5"/>' + sym);
}
function edIcon(tool) {
  const [k, a, b] = tool.split(':');
  if (k === 'u') return edUnitIcon(+a, SIDE_COL[+b]); if (k === 'n') return edNodeIcon(a, '#e6e6e6'); if (k === 't') return edTerrIcon(a);
  if (k === 'hq') return edNodeIcon('HQ', SIDE_COL[+a]);
  if (k === 'erase') return SV('0 0 30 30', '<path stroke="#ff9ad1" stroke-width="3.4" stroke-linecap="round" d="M7 7l16 16M23 7L7 23"/>');
  return SV('0 0 30 30', '<path fill="#ff9ad1" d="M11 3a1.6 1.6 0 0 1 3.2 0v8h.6V4a1.6 1.6 0 0 1 3.2 0v7.4h.6V6.4a1.6 1.6 0 0 1 3.2 0V17c0 5-3 9-8 9-3.600 0-5.400-1.600-7.200-4.400L5 16.200c-.8-1.400.8-2.800 2-1.600L11 18z"/>');
}
function edDecorate() {
  for (const b of document.querySelectorAll('#f2EditUI .ceT[data-tool]')) {
    if (b.classList.contains('ceI')) continue; const t = b.dataset.tool; if (t === 'pan' || t.startsWith('u:')) { if (t !== 'pan') continue; }
    b.title = b.textContent.replace(/[^\w ]/g, '').trim() || t; b.setAttribute('aria-label', b.title); b.innerHTML = edIcon(t); b.classList.add('ceI');
  }
  for (const b of document.querySelectorAll('#c2Owner .ceO')) if (!b.dataset.dec) { b.dataset.dec = 1; const o = +b.dataset.o; b.title = b.textContent; b.innerHTML = '<i class="ceDot" style="background:' + (o < 0 ? '#bebebe' : SIDE_COL[o]) + '"></i>'; }
}
edDecorate();

// ---- startup animation: three frontlines grow out of one point and the three sides flood their ground, then the title lands
let introT = 0, introSkip = null;
function playIntro(done) {
  const el = $('f2Intro'), c = $('f2IntroCv'), x = c.getContext('2d'); cancelAnimationFrame(introT);
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) { done(); return; }
  const dpr = Math.min(2, window.devicePixelRatio || 1); let w = el.clientWidth || window.innerWidth, h = el.clientHeight || window.innerHeight;
  c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); el.classList.add('show'); el.style.opacity = '1';
  let cx = w / 2, cy = h * .45, R = Math.hypot(w, h); const rays = [-90, 30, 150].map(d => d * Math.PI / 180), mid = [-30, 90, 210].map(d => d * Math.PI / 180);   // rays: up, down-right, down-left; the three sides sit between them
  const cols = ['#ff4d43', '#ffc233', '#3d8bff'], ease = t => 1 - Math.pow(1 - clamp(t, 0, 1), 3), T0 = performance.now(); let ended = false;
  // The glow around the rings and rays used to be canvas shadowBlur on huge shapes, redrawn every frame: that blur was the whole cost of the intro (it alone
  // doubled the frame time). Here the same glow is built from a few stacked strokes whose widths follow a gaussian falloff, which costs almost nothing.
  const glow = (col, lw, B, ga, path) => {
    const sg = B / 2, N = 10; x.strokeStyle = col; x.lineWidth = lw; const a0 = ga * (lw / (sg * 2.5066)) / N;
    for (let j = 1; j < N; j++) { x.globalAlpha = a0; x.lineWidth = lw + 2 * sg * Math.sqrt(2 * Math.log(N / j)); path(); x.stroke(); }
    x.globalAlpha = ga; x.lineWidth = lw; path(); x.stroke();
  };
  let handed = false; const hand = () => { if (handed) return; handed = true; done(); };
  $('f2').classList.add('intro');
  const end = () => { if (ended) return; ended = true; hand(); $('f2').classList.remove('intro'); cancelAnimationFrame(introT); window.removeEventListener('keydown', end, true); el.removeEventListener('pointerdown', end); el.classList.remove('show'); el.style.opacity = ''; introSkip = null; c.width = c.height = 1; };
  introSkip = end; window.addEventListener('keydown', end, true); el.addEventListener('pointerdown', end);
  const frame = now => {
    const t = (now - T0) / 1000; if (t > 3.3) { end(); return; }
    { const nw = el.clientWidth || window.innerWidth, nh = el.clientHeight || window.innerHeight; if (nw !== w || nh !== h) { w = nw; h = nh; c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); cx = w / 2; cy = h * .45; R = Math.hypot(w, h); } }       // rotating a tablet mid-intro
    x.setTransform(dpr, 0, 0, dpr, 0, 0); x.fillStyle = '#07030c'; x.fillRect(0, 0, w, h);
    const bg = x.createRadialGradient(cx, cy, 0, cx, cy, R * .6); bg.addColorStop(0, '#2a0f28'); bg.addColorStop(1, '#07030c'); x.fillStyle = bg; x.fillRect(0, 0, w, h);
    x.strokeStyle = 'rgba(255,150,210,.07)'; x.lineWidth = 1; x.beginPath(); for (let gx = (t * 12) % 36; gx < w; gx += 36) { x.moveTo(gx, 0); x.lineTo(gx, h); } for (let gy = (t * 12) % 36; gy < h; gy += 36) { x.moveTo(0, gy); x.lineTo(w, gy); } x.stroke();
    const flood = ease((t - .35) / 1.7), grow = ease(t / 1.1);
    for (let i = 0; i < 3; i++) {                                                     // each side floods its wedge from its own corner
      const a0 = rays[i], a1 = rays[(i + 1) % 3], mx = cx + Math.cos(mid[i]) * R * .22, my = cy + Math.sin(mid[i]) * R * .22, rad = flood * R * .75;
      x.save(); x.beginPath(); x.moveTo(cx, cy); x.lineTo(cx + Math.cos(a0) * R, cy + Math.sin(a0) * R); x.lineTo(cx + Math.cos(mid[i]) * R * 1.4, cy + Math.sin(mid[i]) * R * 1.4); x.lineTo(cx + Math.cos(a1) * R, cy + Math.sin(a1) * R); x.closePath(); x.clip();
      const g2 = x.createRadialGradient(mx, my, 0, mx, my, Math.max(1, rad)); g2.addColorStop(0, cols[i] + 'cc'); g2.addColorStop(.7, cols[i] + '55'); g2.addColorStop(1, cols[i] + '00'); x.fillStyle = g2; x.fillRect(0, 0, w, h);
      glow(cols[i], 3, 18, .9 * (1 - clamp((t - 2.2) / 1.0, 0, .5)), () => { x.beginPath(); x.arc(mx, my, Math.max(1, rad * .9), 0, 6.283); }); x.restore();
    }
    x.save(); x.lineCap = 'round';                                                    // the clear frontlines
    for (const a of rays) glow('#fff', 4, 22, 1, () => { x.beginPath(); x.moveTo(cx, cy); x.lineTo(cx + Math.cos(a) * R * grow, cy + Math.sin(a) * R * grow); });
    x.restore();
    // title: laid out letter by letter (no reliance on canvas letterSpacing, which some tablets lack) so the glow box is always centred on the text
    const ta = ease((t - 1) / .7), word = 'FRONTLINE 2', wfs = 100, face = '-apple-system, system-ui, "Segoe UI", Roboto, sans-serif';
    // Text is placed on the alphabetic baseline from measured ink bounds, not textBaseline 'middle': 'middle' is the middle of the font's em box,
    // which sits at a different height relative to the capitals in each platform's system font (SF / Roboto vs Segoe UI), so the glow box drifted.
    const inkMid = (s, f) => { const m = x.measureText(s), a = m.actualBoundingBoxAscent || f * .72, d = m.actualBoundingBoxDescent || 0; return { a, d, off: (a - d) / 2 }; };
    x.save(); x.textBaseline = 'alphabetic'; x.textAlign = 'left'; x.font = '900 ' + wfs + 'px ' + face;
    const unit = [...word].map(ch => x.measureText(ch).width), sum = unit.reduce((p, q) => p + q, 0), n = word.length - 1;
    const fs = Math.max(26, Math.min(96, (w * .9) / ((sum + n * wfs * .5) / wfs))), k = fs / wfs, sp = fs * (.5 - .38 * ta), ty = cy + (1 - ta) * 26;       // largest size whose widest (opening) spacing still fits the screen
    x.font = '900 ' + fs + 'px ' + face; const gw = unit.map(u => u * k), total = gw.reduce((p, q) => p + q, 0) + sp * n, sx = cx - total / 2;
    if (ta > 0) {
      // the fade is baked into every colour (fill, gradient, shadow) instead of relying on globalAlpha: some mobile canvas backends draw a
      // solid-colour glyph's shadow without applying globalAlpha, which left the pink "2" visible before the title had faded in
      const mi = inkMid(word, fs), by = ty + mi.off;
      // glow drawn by hand as stacked translucent rects rather than with shadowBlur: mobile canvas backends render (and position) blurred
      // shadows differently once the canvas is scaled for devicePixelRatio, which pushed the glow below the box on phones and tablets
      const bx = sx - fs * .35, bw = total + fs * .7, bt = ty - fs * .72, bh = fs * 1.44, gl = fs * .3, L = 10;
      for (let j = L; j >= 1; j--) { const e = gl * j / L; x.fillStyle = 'rgba(255,95,180,' + (.06 * ta * (1 - (j - 1) / L)) + ')'; x.fillRect(bx - e, bt - e, bw + 2 * e, bh + 2 * e); }
      x.fillStyle = 'rgba(7,3,12,' + (.6 * ta) + ')'; x.fillRect(bx, bt, bw, bh);
      const tg = x.createLinearGradient(0, by - mi.a, 0, by + mi.d); tg.addColorStop(0, 'rgba(255,255,255,' + ta + ')'); tg.addColorStop(1, 'rgba(255,196,230,' + ta + ')'); let px = sx;
      x.lineJoin = 'round'; x.strokeStyle = 'rgba(255,95,180,' + (.22 * ta) + ')'; x.lineWidth = fs * .12;       // soft pink halo around the letters (was the shadow)
      [...word].forEach((ch, i) => { x.strokeText(ch, px, by); x.fillStyle = i === n ? 'rgba(255,122,200,' + ta + ')' : tg; x.fillText(ch, px, by); px += gw[i] + sp; });
    }
    x.restore();
    const sa = ease((t - 1.5) / .6);
    if (sa > 0) {
      x.save(); x.textBaseline = 'alphabetic'; x.textAlign = 'left'; const sub = 'THREE SIDES  ·  ONE FRONT', sfs = Math.max(11, Math.min(22, fs * .22)), sy = cy + fs * .95; x.font = '700 ' + sfs + 'px ' + face;
      const sw = [...sub].map(ch => x.measureText(ch).width), ssp = sfs * .3, stot = sw.reduce((p, q) => p + q, 0) + ssp * (sub.length - 1), sby = sy + inkMid(sub, sfs).off; let qx = cx - stot / 2;
      x.fillStyle = 'rgba(7,3,12,' + (.6 * sa) + ')'; x.fillRect(qx - sfs, sy - sfs * .9, stot + sfs * 2, sfs * 1.8);
      x.fillStyle = 'rgba(255,211,236,' + sa + ')'; [...sub].forEach((ch, i) => { x.fillText(ch, qx, sby); qx += sw[i] + ssp; });
      x.restore();
    }
    if (t > 2.85) hand();                                                             // the menu is already in place underneath while the intro fades out
    el.style.opacity = String(1 - clamp((t - 2.9) / .4, 0, 1));
    introT = requestAnimationFrame(frame);
  };
  introT = requestAnimationFrame(frame);
}
// ---- custom start editor: build a position (terrain, structures, units, resources), then play it
let editing = false, eg = null, edTool = 'pan', edOwner = 0, edPrev = null, edPainting = false, edLast = -1;
const ED_KEY = 'fl2.custom';
function edMsg(t) { $('c2Msg').textContent = t || ''; }
function edBuildUnitButtons() {
  const box = $('c2Units'); if (box.childElementCount) return;
  for (const side of [0, 1, 2]) for (const t of UTYPES) { const b = document.createElement('button'); b.type = 'button'; b.className = 'ceT ' + (side === 2 ? 'ceG' : side ? 'red' : 'blue'); b.dataset.tool = 'u:' + t.o + ':' + side; b.innerHTML = edIcon('u:' + t.o + ':' + side); b.title = SIDE_NAME[side] + ' ' + t.label; b.classList.add('ceI'); box.appendChild(b); }
}
let edNs = 2;
function edSetNs(n) { edNs = n; $('f2EditUI').classList.toggle('ed3', n === 3); for (const b of document.querySelectorAll('#c2Ns [data-ns]')) b.classList.toggle('on', +b.dataset.ns === n); edSyncMode(); if (edOwner > n - 1) { edOwner = 0; for (const c of document.querySelectorAll('#c2Owner .ceO')) c.classList.toggle('on', +c.dataset.o === 0); } }
// ---- the mode list (start screen and custom start): the five modes, then "Combine modes", which opens its own menu
let edMode = { gm: 0, fog: false, rt: false }, combo = null;
const modeVal = m => !!m.gm + m.fog + m.rt >= 2 ? 'c' : m.gm ? String(m.gm) : m.fog ? '1' : m.rt ? String(RAPID) : '0';
const modeFrom = v => ({ gm: v === '2' || v === '3' ? +v : 0, fog: v === '1', rt: v === String(RAPID) });
const modeOptions = (m, ns) => [0, 1, 2, 3, RAPID].map(i => '<option value="' + i + '"' + (modeVal(m) === String(i) ? ' selected' : '') + ((i === 2 || i === 3) && ns === 3 ? ' disabled' : '') + '>' + GAMEMODES[i].name + '</option>').join('') + '<option value="c"' + (modeVal(m) === 'c' ? ' selected' : '') + '>' + (modeVal(m) === 'c' ? 'Combined modes' : 'Combine modes\u2026') + '</option>';
function openCombo(m, ns, done) { combo = { m: { gm: m.gm, fog: !!m.fog, rt: !!m.rt }, ns, done }; renderCombo(); $('f2Combo').classList.add('show'); }
function renderCombo() {
  const { m, ns } = combo, btn = (on, attr, i, off) => '<button class="flMode stMod' + (on ? ' on' : '') + '" ' + attr + ' aria-pressed="' + !!on + '"' + (off ? ' disabled' : '') + ' type="button">' + GM_ICON[i] + GAMEMODES[i].name + '</button>';
  $('f2ComboGoal').innerHTML = '<span class="stLbl">Goal</span>' + [0, 2, 3].map(i => btn(m.gm === i, 'data-goal="' + i + '"', i, i && ns === 3)).join('');
  $('f2ComboAdd').innerHTML = '<span class="stLbl">Add</span>' + btn(m.fog, 'data-add="fog"', 1) + btn(m.rt, 'data-add="rt"', RAPID);
  $('f2ComboNote').textContent = (ns === 3 ? 'Carry the Convoy and Breakthrough need 2 players. ' : '') + 'Pick a goal, then what to add to it.';
}
function closeCombo(apply) { if (!combo) return; const c = combo; combo = null; $('f2Combo').classList.remove('show'); if (apply) c.done(c.m); }
$('f2Combo').addEventListener('click', e => { const b = e.target.closest('button'); if (!b || !combo) return; if (b.dataset.goal !== undefined) { combo.m.gm = +b.dataset.goal; renderCombo(); } else if (b.dataset.add) { combo.m[b.dataset.add] = !combo.m[b.dataset.add]; renderCombo(); } });
$('f2ComboOk').addEventListener('click', () => closeCombo(true));
$('f2ComboNo').addEventListener('click', () => closeCombo(false));
function edSetMode(m) { edMode = { gm: m.gm, fog: !!m.fog, rt: !!m.rt }; edSyncMode(); }

// the mode picker: Convoy and Breakthrough need two players and a role
function edSyncMode() {
  const sel_ = $('c2Gm'); if (edNs === 3) edMode.gm = 0;
  sel_.innerHTML = modeOptions(edMode, edNs);
  const gm = edMode.gm, role = $('c2Role'), v = role.value || 0;
  $('c2Combo').style.display = modeVal(edMode) === 'c' ? '' : 'none'; $('c2Combo').firstElementChild.textContent = modeName(edMode);
  role.innerHTML = (gm === 3 ? ['Blue attacks', 'Red attacks'] : ['Blue carries', 'Red carries']).map((t, i) => '<option value="' + i + '">' + t + '</option>').join(''); role.value = v;
  $('c2RoleL').style.display = gm === 2 || gm === 3 ? '' : 'none';
  const fog = edMode.fog, rtOn = edMode.rt;
  $('c2ModeNote').textContent = (gm === 3 && rtOn ? RT_BREAK_DESC : GAMEMODES[gm].desc) + (gm === 2 ? ' The truck starts beside its headquarters; the other headquarters becomes a city and the flag stands in front of it.' : gm === 3 ? ' The Line is laid between the two headquarters, with five bunkers on it.' : '') + (fog ? ' Fog of War: ' + GAMEMODES[1].desc : '') + (rtOn ? ' Rapid: ' + GAMEMODES[RAPID].desc : '');
}
function edFresh() { const b = new Game((Math.random() * 4294967295) >>> 0, 1, false, null, { ns: edNs, buff: new Array(edNs).fill(0) }); b.fxOn = false; b.sfx = null; return b; }
function edLoadDraft() {
  try {
    const d = JSON.parse(store.get(ED_KEY, 'null')); if (!d || !d.sv) return null;
    const b = new Game(0, 1, false, d.sv); b.fxOn = false; b.sfx = null; b.logs = [];
    edSetNs(b.ns); $('c2IndB').value = d.res[0]; $('c2ManB').value = d.res[1]; $('c2IndR').value = d.res[2]; $('c2ManR').value = d.res[3]; $('c2IndG').value = d.res[4] === undefined ? 60 : d.res[4]; $('c2ManG').value = d.res[5] === undefined ? 40 : d.res[5]; if (d.opp2 !== undefined) $('c2Opp2').value = d.opp2; edSetMode(modsOf(d)); $('c2Role').value = d.role || 0; $('c2Round').value = d.round; $('c2Wx').value = d.wx; if (d.opp !== undefined) $('c2Opp').value = d.opp;
    return b;
  } catch (e) { return null; }
}
function edDraft() {
  return { sv: eg.serialize(), res: [+$('c2IndB').value || 0, +$('c2ManB').value || 0, +$('c2IndR').value || 0, +$('c2ManR').value || 0, +$('c2IndG').value || 0, +$('c2ManG').value || 0], opp2: $('c2Opp2').value, gm: edMode.gm, fog: edMode.fog, rt: edMode.rt, role: +$('c2Role').value || 0, round: +$('c2Round').value || 1, wx: $('c2Wx').value, opp: $('c2Opp').value };
}
function edSaveDraft() { try { store.set(ED_KEY, JSON.stringify(edDraft())); } catch (e) { /* ignore */ } }
function edOpen() {
  edBuildUnitButtons(); edPrev = { g, bots }; editing = true; document.body.classList.add('f2e');
  $('c2Opp').value = setup.duo ? 'd' : String(setup.diff[0]);
  edMode = { gm: 0, fog: false, rt: false }; edSetNs(2); eg = edLoadDraft() || edFresh(); edSyncMode(); if (!store.get(ED_KEY, null)) { $('c2IndB').value = $('c2IndR').value = $('c2IndG').value = 60; $('c2ManB').value = $('c2ManR').value = $('c2ManG').value = 40; $('c2Round').value = 1; $('c2Wx').value = 'CLEAR'; }
  g = eg; bots = [null, null, null]; sizeBuffers(); sel = null; selReach = null; mode = 0; edSetTool('pan'); edMsg(''); showPanel(null); zoom = 1; terrainK = -1; dirty = true; resize(); applyView();
}
function edLeave() {                                                                   // back to whatever game (or none) was open before
  if (!editing) return; edSaveDraft(); editing = false; edPainting = false; document.body.classList.remove('f2e');
  g = edPrev ? edPrev.g : null; bots = edPrev ? edPrev.bots : [null, null, null]; if (g) { setDims(g.ns); sizeBuffers(); } edPrev = null; eg = null; sel = null; selReach = null; mode = 0; terrainK = -1; dirty = true;
}
function edBack() { edLeave(); openStart(!!(g && g.winner < 0)); }
function edSetTool(t) { edTool = t; for (const b of document.querySelectorAll('#f2EditUI .ceT')) b.classList.toggle('on', b.dataset.tool === t); }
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
    const hq = eg.nodes.find(q => q.t === NT.HQ && q.owner === +a); if (!hq) return;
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
  const ns = eg.ns, hqs = eg.nodes.filter(q => q.t === NT.HQ);
  if (hqs.length < ns) { edMsg('Every side needs a headquarters.'); return; }
  for (let s = 0; s < ns; s++) if (!eg.units.some(u => u.side === s)) { edMsg('Each side needs at least one unit.'); return; }
  const d = edDraft(), gm = d.gm, rtOn = d.rt, role = d.role ? 1 : 0, opp = $('c2Opp').value, isDuo = opp === 'd', lv = isDuo ? setup.diff[0] : +opp, lv2 = isDuo ? lv : +$('c2Opp2').value;
  if (gm === 2 || gm === 3) {
    const a = eg.hqOf(0), b = eg.hqOf(1), need = gm === 3 ? 12 : 10;
    if (!a || !b || Math.abs(a.x - b.x) < need) { edMsg(GAMEMODES[gm].name + ' needs the two headquarters at least ' + need + ' columns apart.'); return; }
  }
  edSaveDraft();
  const sv = eg.serialize();
  sv.ind = [0, 1, 2].slice(0, ns).map(s => Math.max(0, d.res[s * 2])); sv.man = [0, 1, 2].slice(0, ns).map(s => Math.max(0, d.res[s * 2 + 1])); sv.round = clamp(d.round, 1, gm === 3 && !rtOn ? BT_ROUNDS - 3 : 40); sv.wx = d.wx;
  sv.turn = P; sv.winner = -1; sv.endReason = ''; sv.airCd = new Array(ns).fill(0); sv.paraCd = new Array(ns).fill(0); sv.exch = new Array(ns).fill(0); sv.logs = [];
  for (const o of sv.nodes) { o.contest = 0; o.cBy = -1; delete o.auto; delete o.aw; }
  sv.v = 2; sv.ns = ns; sv.gm = gm; sv.fog = d.fog; sv.rt = rtOn; sv.conv = null; sv.bt = null; sv.time = 0; sv.beatAcc = 0; sv.buff = new Array(ns).fill(0); sv.bd = [0, lv, lv2]; sv.diff = lv; sv.duo = isDuo; sv.alive = new Array(ns).fill(true); sv.airUsed = new Array(ns).fill(0); sv.paraUsed = new Array(ns).fill(0); sv.incMul = new Array(ns).fill(1);
  const game = new Game((Math.random() * 4294967295) >>> 0, lv, isDuo, sv);
  for (const u of game.units) { u.mp = Math.max(1, game.unitMp(u) - game.wx.pen(u.t)); u.moved = u.attacked = u.fresh = false; u.entr = 0; u.vis = 1; }
  if (!isDuo) for (let s = 1; s < ns; s++) game.incMul[s] = (game.rt ? RT_INC : [0.8, 1.0, 1.15, 1.15])[game.bd[s]];
  if (gm === 2) {                                                                    // the truck and flag are placed by the mode's own rules; the stockpiles stay as typed
    const ind = game.ind.slice(), man = game.man.slice();
    try { game.setupConvoy(role); } catch (e) { setDims(eg.ns); edMsg('No free ground for the convoy truck or the flag near the headquarters.'); return; }
    game.ind = ind; game.man = man;
    if (!isDuo) game.incMul[1] *= CONV_INC[game.conv.side === 1 ? 0 : 1][game.bd[1]];
  }
  if (gm === 3) game.setupBreak(role, true);
  game.recompute(); if (game.rt) game.rtInit();
  if (isDuo) {                                                                       // online: take this position to the lobby
    const custom = game.serialize(); custom.rng = game.rng.s; custom.logs = ['--- Custom ' + modeName(d) + ' start ---'];
    setup.duo = true; setup.ns = ns; store.set('fl2.setup', JSON.stringify(setup)); edBack(); openLobby({ custom }); return;
  }
  editing = false; edPainting = false; document.body.classList.remove('f2e'); edPrev = null; eg = null;
  setup.duo = isDuo; setup.ns = ns; if (!isDuo) { setup.diff[0] = lv; setup.diff[1] = lv2; } store.set('fl2.setup', JSON.stringify(setup));
  game.logs = []; game.say('--- Custom ' + modeName(d) + ' start' + (game.rt ? '. Press Resume when your orders are ready.' : ': round ' + game.round + '. Good luck!') + ' ---');
  if (gm === 3 && !game.rt) game.btCheck(game.turn);
  newBotsFor(game); startGame(game);
}
$('f2Custom').addEventListener('click', edOpen);
for (const b of document.querySelectorAll('#f2EditUI .ceT')) b.addEventListener('click', () => edSetTool(b.dataset.tool));
$('c2Units').addEventListener('click', e => { const b = e.target.closest('.ceT'); if (b) edSetTool(b.dataset.tool); });
for (const b of document.querySelectorAll('#c2Owner .ceO')) b.addEventListener('click', () => { edOwner = +b.dataset.o; for (const c of document.querySelectorAll('#c2Owner .ceO')) c.classList.toggle('on', c === b); });
for (const b of document.querySelectorAll('#c2Ns [data-ns]')) b.addEventListener('click', () => { edSetNs(+b.dataset.ns); eg = edFresh(); g = eg; sizeBuffers(); terrainK = -1; dirty = true; zoom = 1; resize(); edMsg(edNs + '-player map. Use New random map for another.'); });
$('c2New').addEventListener('click', () => { eg = edFresh(); g = eg; sizeBuffers(); terrainK = -1; dirty = true; edMsg('New random map.'); });
$('c2Clear').addEventListener('click', edClearUnits);
$('c2Gm').addEventListener('change', () => { const v = $('c2Gm').value; if (v === 'c') { $('c2Gm').value = modeVal(edMode); openCombo(edMode, edNs, edSetMode); } else edSetMode(modeFrom(v)); });
$('c2Combo').querySelector('button').addEventListener('click', () => openCombo(edMode, edNs, edSetMode));
$('c2Save').addEventListener('click', () => { edSaveDraft(); edMsg('Layout saved. It will be here next time you open Custom start.'); });
$('c2Play').addEventListener('click', edPlay); $('c2Back').addEventListener('click', edBack);

// ---- input
function tileAt(e) { const r = cv.getBoundingClientRect(), x = Math.floor((e.clientX - r.left - ox) / ts), y = Math.floor((e.clientY - r.top - oy) / ts); return inb(x, y) ? [x, y] : [-1, -1]; }
cv.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') [hx, hy] = tileAt(e); });
cv.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') { hx = hy = -1; } });
const fp = new Map(); let pinch = null, dragMoved = false;
cv.addEventListener('pointerdown', e => {
  if (!active || !g || anyPanel()) return;
  e.preventDefault(); if (e.pointerType === 'mouse') [hx, hy] = tileAt(e);
  if (e.pointerType === 'mouse' && e.button === 2) { boxMode = false; cancel(); refresh(); return; }
  addKey = e.shiftKey;
  try { cv.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ }
  fp.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
  if (fp.size === 1) { dragMoved = false; box = null; if (g.rt && !editing && mode === 0 && g.winner < 0 && (boxMode || e.shiftKey)) { const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; box = { x0: x, y0: y, x1: x, y1: y }; } if (editing && edTool !== 'pan') { edPainting = true; edLast = -1; const t = tileAt(e); edApply(t[0], t[1]); } }
  if (fp.size === 2) { const [a, b] = [...fp.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; dragMoved = true; box = null; edPainting = false; }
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
  if (dragMoved && box) { const r = cv.getBoundingClientRect(); box.x1 = e.clientX - r.left; box.y1 = e.clientY - r.top; return; }
  if (dragMoved) { camX -= dx / ts; camY -= dy / ts; applyView(); }
});
function fpEnd(e) {
  const p = fp.get(e.pointerId); if (!p) return; fp.delete(e.pointerId);
  if (fp.size < 2) pinch = null;
  if (fp.size === 0) edPainting = false;
  const b = box; if (fp.size === 0) box = null;
  if (b && dragMoved && fp.size === 0) { if (e.type === 'pointerup' && active && g && !anyPanel()) boxSelect(b, e.shiftKey); return; }
  if (e.type === 'pointerup' && fp.size === 0 && !dragMoved && !editing && active && g && !anyPanel()) { [hx, hy] = tileAt(e); click(hx, hy); if (e.pointerType !== 'mouse') hx = hy = -1; }
}
cv.addEventListener('pointerup', fpEnd); cv.addEventListener('pointercancel', fpEnd);
cv.addEventListener('wheel', e => { if (!active || !g || anyPanel()) return; e.preventDefault(); const r = cv.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
$('f2Zin').addEventListener('click', () => zoomAt(1.35)); $('f2Zout').addEventListener('click', () => zoomAt(1 / 1.35)); $('f2Zfit').addEventListener('click', () => { zoom = 1; applyView(); });
cv.addEventListener('contextmenu', e => e.preventDefault());

const RT_DIFF_DESC = ['75% production and marching speed, slow to react and often hesitant.', 'Normal production, speed and reactions.', '115% production and marching speed, smarter and quicker to react.', '115% production and marching speed, with the fastest reactions.'];
const DIFF_DESC = ['Unfocused and rarely coordinates. Gets 80% of normal income. Never builds support units.', 'Weighs objectives, terrain, danger and supply. Reads buffs and answers them. Uses engineers, anti-air and rockets.', 'Simulates each move\'s effect on the frontline and on supply: hunts encirclements, builds depots, bunkers and radar, researches, uses air support and commandos, counter-picks buffs. +15% income.', '+15% income, and no fixed thresholds: every move, attack, recruit, research, airstrike, paradrop, fortification, repair, structure, sabotage, treatment and trade is scored with the same position model (which includes every side\'s buff), including what the enemy can do in reply.'];
function openStart(canCancel) { pick = JSON.parse(JSON.stringify(setup)); renderStart(); $('f2StartCancel').style.display = canCancel ? '' : 'none'; showPanel('start'); }
let pickInfo = 0;
function pickMode(m) { pick.gm = m.gm; pick.fog = m.fog; pick.rt = m.rt; renderStart(); }
function renderStart() {
  const p = pick, ns = p.ns;
  for (const b of document.querySelectorAll('#f2Start [data-n]')) b.classList.toggle('on', +b.dataset.n === ns);
  for (const b of document.querySelectorAll('#f2Start [data-m]')) b.classList.toggle('on', (b.dataset.m === 'duo') === p.duo);
  if (ns === 3 && (p.gm === 2 || p.gm === 3)) p.gm = 0;
  setHTML('f2WorldRow', '<span class="stLbl">World</span><span class="stIco">' + WORLD_ICON[p.world] + '</span><select class="stSel stSm" data-w="1" title="' + WORLDS[p.world].desc + '">' + WORLDS.map((w, i) => '<option value="' + i + '"' + (p.world === i ? ' selected' : '') + '>' + w.name + '</option>').join('') + '</select><span class="stGap"></span><span class="stLbl">Mode</span><span class="stIco">' + GM_ICON[modeVal(p) === 'c' ? 0 : +modeVal(p)] + '</span><select class="stSel stSm" data-g="1" title="' + modeName(p) + '">' + modeOptions(p, ns) + '</select>');
  setHTML('f2ModRow', modeVal(p) === 'c' ? '<span class="stCombo">' + modeName(p) + '</span><button class="flMode" data-combo="1" type="button">Change</button>' : '');
  setHTML('f2RoleRow', p.gm === 2 || p.gm === 3 ? '<span class="stLbl">Role</span>' + [0, 1].map(r => '<button class="flMode' + (p.role === r ? ' on' : '') + '" data-r="' + r + '" type="button">' + (p.gm === 3 ? (r === 0 ? 'Attacker' : 'Defender') : r === 0 ? 'Carry the convoy' : 'Ambush the convoy') + '</button>').join('') : '');
  let bots_ = '';
  if (!p.duo) for (let s = 1; s < ns; s++) bots_ += '<div class="stRow"><span class="stLbl" style="color:' + SIDE_COL[s] + '">' + SIDE_NAME[s] + ' bot</span>' + DIFF.map((n, d) => '<button class="flDiff' + (d === 2 ? ' ev' : d === 3 ? ' ev3' : '') + (p.diff[s - 1] === d ? ' on' : '') + '" data-s="' + s + '" data-d="' + d + '" title="' + (p.rt ? RT_DIFF_DESC : DIFF_DESC)[d] + '" type="button">' + n + '</button>').join('') + '</div>';
  setHTML('f2BotRows', bots_);
  let bu = '';
  for (let s = 0; s < (p.duo ? 1 : ns); s++) {                                       // online, everyone picks their own buff in the lobby
    const label = s === 0 ? (p.duo ? 'Your buff' : 'You') : SIDE_NAME[s] + ' bot', auto = s === 0 ? 'Random buff' : 'Bot picks';
    bu += '<div class="stRow"><span class="stLbl" style="color:' + SIDE_COL[s] + '">' + label + '</span><span class="stIco">' + (p.buff[s] < 0 ? RAND_ICON : BUFF_ICON[p.buff[s]]) + '</span><select class="stSel" data-b="' + s + '"><option value="-1"' + (p.buff[s] < 0 ? ' selected' : '') + '>' + auto + '</option>' + BUFFS.map((b, i) => '<option value="' + i + '"' + (p.buff[s] === i ? ' selected' : '') + '>' + b.name + '</option>').join('') + '</select></div>';
  }
  setHTML('f2BuffRows', bu);
  const bi = BUFFS[p.buff[Math.min(pickInfo, ns - 1)]];
  $('f2StartGo').textContent = p.duo ? 'Go to lobby' : 'New game'; $('f2StartGo').classList.toggle('lit', !!p.duo);
  $('f2StartInfo').innerHTML = '<div class="stDesc">' + (p.duo ? '<b>Multiplayer:</b> play other people online. The lobby lists public games that anyone can join' + (p.rt ? '; everyone gives orders at once.' : '; you take turns.') + '<br>' : '') + WORLDS[p.world].desc + (p.gm ? ' <b>' + GAMEMODES[p.gm].name + ':</b> ' + (p.gm === 3 && p.rt ? RT_BREAK_DESC : GAMEMODES[p.gm].desc) : '') + (p.fog ? '<br><b>' + GAMEMODES[1].name + ':</b> ' + GAMEMODES[1].desc : '') + (p.rt ? '<br><b>' + GAMEMODES[RAPID].name + ':</b> ' + GAMEMODES[RAPID].desc : '') + (p.rt ? '<br>' + [...new Set(p.diff.slice(0, ns - 1))].map(d => '<b>' + DIFF[d] + ' bot:</b> ' + RT_DIFF_DESC[d]).join('<br>') : '') + '</div>' + (bi ? '<div class="stBuffD"><b>' + bi.name + '</b> <span class="pro">+ ' + bi.pro + '</span><span class="con">- ' + bi.con + '</span></div>' : '<div class="stBuffD">Buffs: each one has a strength and a drawback. Bots pick after you; Hard and Impossible bots counter-pick.</div>');
  const sv = loadSave(); $('f2Continue').style.display = sv ? '' : 'none'; if (sv) $('f2Continue').textContent = 'Continue · ' + saveLabel(sv);
}
$('f2Start').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.n) { pick.ns = +b.dataset.n; renderStart(); } else if (b.dataset.m) { pick.duo = b.dataset.m === 'duo'; renderStart(); } else if (b.dataset.combo) { openCombo(pick, pick.ns, pickMode); } else if (b.dataset.r) { pick.role = +b.dataset.r; renderStart(); } else if (b.dataset.s) { pick.diff[+b.dataset.s - 1] = +b.dataset.d; renderStart(); }
});
$('f2Start').addEventListener('change', e => { const w = e.target.closest('select[data-w]'); if (w) { pick.world = +w.value; renderStart(); return; } const gmS = e.target.closest('select[data-g]'); if (gmS) { if (gmS.value === 'c') { gmS.value = modeVal(pick); openCombo(pick, pick.ns, pickMode); } else pickMode(modeFrom(gmS.value)); return; } const s = e.target.closest('select[data-b]'); if (s) { pick.buff[+s.dataset.b] = +s.value; pickInfo = +s.dataset.b; renderStart(); } });
$('f2StartGo').addEventListener('click', () => { if (!pick.duo) { requestNew(pick); return; } setup = JSON.parse(JSON.stringify(pick)); store.set('fl2.setup', JSON.stringify(setup)); openLobby({ st: setup }); });
$('f2Continue').addEventListener('click', continueGame);
$('f2WarnGo').addEventListener('click', () => { clearSave(); beginNew(pendingNew || pick); });
$('f2WarnNo').addEventListener('click', () => openStart(!!g));
$('f2PassGo').addEventListener('click', () => showPanel(null));
$('f2StartCancel').addEventListener('click', () => showPanel(g && g.winner >= 0 ? 'over' : null));
$('f2StartMenu').addEventListener('click', () => exit());
function toStart() { if (net) leaveOnline(); openStart(!!(g && g.winner < 0)); }
$('f2Menu').addEventListener('click', () => { edLeave(); exit(); });
$('f2HelpBtn').addEventListener('click', () => { resumeAfterHelp = anyPanel() ? null : 'game'; showPanel('help'); });
$('f2HelpClose').addEventListener('click', () => showPanel(g && g.winner >= 0 && overT < 0 ? 'over' : (duo && g && g.winner < 0 && resumeAfterHelp === 'pass' ? 'pass' : null)));
for (const b of document.querySelectorAll('#f2Help .flTab')) b.addEventListener('click', () => {
  for (const t of document.querySelectorAll('#f2Help .flTab')) t.classList.toggle('on', t === b);
  for (const p of document.querySelectorAll('#f2Help .flHelpPane')) p.style.display = p.id === 'f2Help_' + b.dataset.tab ? '' : 'none';
  $('f2HelpBody').scrollTop = 0;
});
$('f2New').addEventListener('click', () => {
  if (net && g && g.winner < 0 && performance.now() - net.armed > 3000) { net.armed = performance.now(); g.say('Press New game again to leave the match.'); refresh(); return; }
  if (net) toStart(); else openStart(true);
});
$('f2Supply').addEventListener('click', () => { showSupply = !showSupply; });
$('f2Air').addEventListener('click', startAir); $('f2Depot').addEventListener('click', depot); $('f2Rep').addEventListener('click', repairSel); $('f2Sab').addEventListener('click', sabotageSel); $('f2Bunk').addEventListener('click', () => buildSel('BUNKER')); $('f2Hosp').addEventListener('click', () => buildSel('HOSPITAL')); $('f2Rad').addEventListener('click', () => buildSel('RADAR')); $('f2Mine').addEventListener('click', () => buildSel('MINE')); $('f2Farm').addEventListener('click', () => buildSel('FARM')); $('f2Fort').addEventListener('click', startFort); $('f2Para').addEventListener('click', startPara); $('f2Heal').addEventListener('click', healSel); $('f2Trade').addEventListener('click', tradeMan);
$('f2Eval').addEventListener('click', () => { if (net) return; showEval = !showEval; store.set('fl2.eval', showEval ? '1' : '0'); });
$('f2Sound').addEventListener('click', () => { soundOn = !soundOn; if (soundOn) playSfx('click'); });
$('f2AutoPick').addEventListener('click', startAuto); $('f2GBox').addEventListener('click', toggleBox); $('f2GAll').addEventListener('click', selectAll); $('f2GHalt').addEventListener('click', haltSelected); $('f2GNone').addEventListener('click', () => { boxMode = false; cancel(); playSfx('click'); refresh(); });
$('f2Speed').addEventListener('click', cycleSpeed); $('f2End').addEventListener('click', endPlayerTurn); $('f2Cancel').addEventListener('click', cancel);
$('f2OverNew').addEventListener('click', () => { if (net) { toStart(); openLobby({ st: setup }); } else openStart(true); }); $('f2OverView').addEventListener('click', () => showPanel(null)); $('f2OverMenu').addEventListener('click', () => exit());
window.addEventListener('keydown', e => {
  if (!active) return;
  if (combo) { if (e.code === 'Escape') { e.preventDefault(); closeCombo(false); } return; }      // the combine menu is on top: only Esc (and its own buttons) act
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') || lobbyUi) return;
  if (editing) {
    if (e.code === 'Escape') edBack(); else if (e.code === 'Equal' || e.code === 'NumpadAdd') zoomAt(1.25); else if (e.code === 'Minus' || e.code === 'NumpadSubtract') zoomAt(1 / 1.25);
    else if (e.code.startsWith('Arrow')) { e.preventDefault(); if (e.code === 'ArrowLeft') camX -= 3; if (e.code === 'ArrowRight') camX += 3; if (e.code === 'ArrowUp') camY -= 3; if (e.code === 'ArrowDown') camY += 3; applyView(); }
    return;
  }
  if (e.code === 'Escape') {
    if (panels.help.classList.contains('show')) $('f2HelpClose').click();
    else if (panels.warn.classList.contains('show')) $('f2WarnNo').click();
    else if (panels.pass.classList.contains('show')) return;
    else if (anyPanel()) { if (panels.start.classList.contains('show') && g) $('f2StartCancel').click(); else exit(); }
    else { boxMode = false; cancel(); refresh(); }
    return;
  }
  if (anyPanel() || !g) return;
  if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); endPlayerTurn(); }
  else if (e.code === 'KeyS') showSupply = !showSupply; else if (e.code === 'KeyA') startAir(); else if (e.code === 'KeyD') depot(); else if (e.code === 'KeyF') startFort(); else if (e.code === 'KeyP') startPara(); else if (e.code === 'KeyH') healSel();
  else if (e.code === 'KeyM') { soundOn = !soundOn; if (soundOn) playSfx('click'); }
  else if (e.code === 'Equal' || e.code === 'NumpadAdd') zoomAt(1.25); else if (e.code === 'Minus' || e.code === 'NumpadSubtract') zoomAt(1 / 1.25); else if (e.code === 'Digit0') { zoom = 1; applyView(); }
  else if (e.code.startsWith('Arrow')) { e.preventDefault(); const st = 3; if (e.code === 'ArrowLeft') camX -= st; if (e.code === 'ArrowRight') camX += st; if (e.code === 'ArrowUp') camY -= st; if (e.code === 'ArrowDown') camY += st; applyView(); }
  else if (e.code === 'KeyC') startAuto(); else if (e.code === 'KeyT') tradeMan(); else if (e.code === 'KeyV') cycleSpeed(); else if (e.code === 'KeyQ') selectAll(); else if (e.code === 'KeyB') toggleBox();
  else if (e.code === 'KeyE') { if (net) return; showEval = !showEval; store.set('fl2.eval', showEval ? '1' : '0'); }
  else if (/^Digit[1-9]$/.test(e.code)) startBuild(UTYPES[+e.code.slice(5) - 1]);
  else if (e.code === 'KeyG') $('f2Sug').click(); else if (e.code === 'KeyR') repairSel(); else if (e.code === 'KeyX') sabotageSel();
});

// ---- online play (it replaces the old "same device" mode): every player runs the same game and tells the others only what they did.
// Turn-based: the player whose turn it is acts and sends each action on. Rapid: the player who opened the game runs the clock; the others send
// orders, which come back stamped with the clock tick at which everyone carries them out. A checksum catches any drift and re-sends the position.
const NET_ACTS = ['move', 'attack', 'build', 'airStrike', 'paradrop', 'research', 'fortify', 'heal', 'buildStruct', 'repair', 'sabotage', 'exchange', 'endTurn', 'orderMove', 'orderAttack', 'orderStop', 'setAuto', 'stopAuto', 'clearOrd'];
const NET_ASK = ['airStrike', 'build', 'paradrop', 'setAuto', 'fortify', 'heal', 'buildStruct', 'repair', 'sabotage', 'exchange'];     // the screen reacts to what these answer
const NET_BY_SIDE = ['build', 'airStrike', 'paradrop', 'research', 'fortify', 'exchange', 'setAuto'];                                  // first argument: the side ordering
function netEnc(name, args) {                                                        // an action as plain data: units by number, places by tile
  const a = args.slice(); if (name === 'airStrike') a[3] = a[3] ? { vis: 1 } : null;
  return [name, a.map(v => v instanceof Unit ? { u: v.uid } : v instanceof Node ? { n: [v.x, v.y] } : v && v.o !== undefined && UT_ALL[v.o] === v ? { t: v.o } : v && v.k && v.n instanceof Node ? { k: v.k, at: [v.n.x, v.n.y] } : v === undefined ? null : v)];
}
function netDec(game, c) {                                                           // ... and back again (null if something it names is gone)
  let gone = false;
  const need = v => { if (!v) gone = true; return v; };
  const a = c[1].map(v => (!v || typeof v !== 'object' ? v : v.u !== undefined ? need(game.units.find(u => u.uid === v.u && !u.dead)) : v.n ? need(game.nodeAt(v.n[0], v.n[1])) : v.t !== undefined ? need(UT_ALL[v.t]) : v.vis ? game.visible(c[1][0]) : v.at ? { k: v.k, n: need(game.nodeAt(v.at[0], v.at[1])) } : v));
  return gone ? null : a;
}
function netMay(game, c, from) {                                                     // a player may only order their own side
  if (!Array.isArray(c) || !NET_ACTS.includes(c[0]) || !Array.isArray(c[1])) return false;
  const [name, a] = c; if (!game.rt && game.turn !== from) return false;
  if (name === 'endTurn') return !game.rt;
  if (NET_BY_SIDE.includes(name)) return a[0] === from;
  if (name === 'stopAuto') { const n = a[0] && a[0].n && game.nodeAt(a[0].n[0], a[0].n[1]); return !!n && n.owner === from; }
  const u = a[0] && game.units.find(x => x.uid === a[0].u); return !!u && u.side === from;
}
function netHash() {
  let s = g.round + '|' + g.turn + '|' + g.winner + '|' + (g.rng.s >>> 0) + '|' + g.ind.map(Math.floor) + '|' + g.man.map(Math.floor);
  for (const u of g.units) s += ';' + u.uid + ',' + u.x + ',' + u.y + ',' + Math.round(u.hp) + ',' + u.side;
  for (const n of g.nodes) s += '/' + n.owner + (n.fort | 0);
  let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0;
}
function netGame(sv, rng) {
  const game = new Game(0, sv.diff, true, sv); game.rng.s = rng >>> 0; game.online = true; game.view = net.side; game.logs = (sv.logs || []).slice();
  return game;
}
function netWrap(game) {                                                             // from here on, what this player does is passed to the others
  for (const name of NET_ACTS) {
    const real = game[name];
    game[name] = function (...args) {
      if (!net || net.depth > 0) return real.apply(this, args);                      // a step inside another action, or one received
      const c = netEnc(name, args);
      if (game.rt && !net.host) {                                                    // Rapid, not the host: ask; nothing changes here until the order comes back
        let r = true;
        if (NET_ASK.includes(name)) { const dry = netGame(game.serialize(), game.rng.s), a = netDec(dry, c); r = a ? dry[name](...a) : false; }
        if (r !== false && typeof r !== 'string') net.s.send({ k: 'cmd', c });
        return r;
      }
      net.depth++; let r; try { r = real.apply(this, args); } finally { net.depth--; }
      if (r !== false && typeof r !== 'string') net.s.send(game.rt ? { k: 'c', n: net.tick, c } : { k: 'a', c, h: netHash() });
      return r;
    };
  }
  const run = game.rtTick; game.rtTick = function (dt) { if (!net) return run.call(this, dt); net.depth++; try { return run.call(this, dt); } finally { net.depth--; } };
}
function netInstall(sv, rng) {                                                       // (re)load the shared position
  const again = !!(g && g.online), view = { zoom, camX, camY, paused: rtPaused, k: terrainK };
  const game = netGame(sv, rng); netWrap(game); bots = [null, null, null]; startGame(game);
  if (again) { zoom = view.zoom; camX = view.camX; camY = view.camY; rtPaused = view.paused; terrainK = view.k; applyView(); refresh(); }      // same map: its picture stays good
  rtSpeed = NET_SPEED;
}
const NET_PRIVATE = ['move', 'build', 'research', 'exchange', 'fortify', 'heal', 'buildStruct', 'repair', 'paradrop', 'setAuto', 'stopAuto'];
function netApply(c, from) {
  const a = netDec(g, c); if (!a) return;
  const unseen = g.fog && from !== undefined && from !== net.side && NET_PRIVATE.includes(c[0]), lines = g.logs.length, marks = g.fx.length, sfx = g.sfx; let noticed = false;
  if (unseen) g.sfx = (name, ...args) => {                                            // in the fog only what happens in plain sight is heard
    if (name === 'capture' || name === 'contest') noticed = true;
    if (sfx && !['research', 'trade', 'recruit', 'heal', 'depot', 'para'].includes(name)) sfx(name, ...args);
  };
  net.depth++; try { g[c[0]](...a); } finally { net.depth--; g.sfx = sfx; }
  if (unseen && !noticed) {                                                          // nor does the battle log name it, or a label float up out of the mist
    g.logs.length = lines; const vis = g.visible(net.side);
    for (let i = g.fx.length - 1; i >= marks; i--) { const f = g.fx[i], x = Math.floor(f.x), y = Math.floor(f.y + .4); if (!(vis[x] && vis[x][y])) g.fx.splice(i, 1); }
  }
}
function netStir(from) {                                                             // Fog of War, taking turns: a sign that the other side is at work
  let el = $('f2Stir');
  if (!el) { el = document.createElement('div'); el.id = 'f2Stir'; el.setAttribute('role', 'status'); el.innerHTML = '<span></span><i></i><i></i><i></i>'; $('f2Main').appendChild(el); }
  el.firstChild.textContent = net.s.names[from] + ' is making a move';
  el.style.setProperty('--side', SIDE_COL[from]); el.classList.add('on');
  clearTimeout(netStir.t); netStir.t = setTimeout(netCalm, 2600);
}
function netCalm() { clearTimeout(netStir.t); const el = $('f2Stir'); if (el) el.classList.remove('on'); }
function netRun(c) {                                                                 // carry out a stamped order (Rapid)
  if (c[0] === 'pause') { rtPaused = !!c[1][0]; playSfx('endturn'); net.ballot = net.vote = null; ballotShow(); } else netApply(c);
  refresh();
}
function netOrder(c, from) {                                                         // the Rapid host: do it now and tell everyone at which tick
  if (!Array.isArray(c) || !Array.isArray(c[1])) return;
  if (c[0] !== 'pause' && !netMay(g, c, from)) return;
  netRun(c); net.s.send({ k: 'c', n: net.tick, c });
}
function netClock() {                                                                // 40 times a second in an online Rapid game
  if (net.host) {
    if (rtPaused || g.winner >= 0) return false;
    g.rtTick(0.025 * rtSpeed); net.tick++;
    if (net.tick % 4 === 0 || g.winner >= 0) net.s.send({ k: 't', n: net.tick, h: net.tick % 40 === 0 ? netHash() : undefined });
    return true;
  }
  const last = net.inbox.length ? net.inbox[net.inbox.length - 1].n : net.tick, lag = last - net.tick;
  let budget = lag > 80 ? 40 : lag > 10 ? 2 : 1, ran = false;                        // catch up if the messages have run ahead
  while (net.inbox.length) {
    const m = net.inbox[0];
    if (net.tick < m.n && g.winner < 0) { if (budget <= 0) break; g.rtTick(0.025 * rtSpeed); net.tick++; budget--; ran = true; continue; }
    net.inbox.shift();
    if (m.k === 'c') netRun(m.c); else if (m.h !== undefined && net.tick === m.n && m.h !== netHash()) netAsk(0);
  }
  return ran;
}
function netAsk(of) { const now = performance.now(); if (now - net.asked < 2000) return; net.asked = now; net.s.send({ k: 'need', of }); }
function netRecv(d, from) {
  if (!net || !d || (g && g.online && g.aborted)) return;
  if (d.k === 'init') { if (from === 0 && !net.host && !(g && g.online)) { netInstall(d.sv, d.rng); playSfx(net.side === 0 ? 'yourturn' : 'enemyturn'); } return; }
  if (!g || !g.online) return;
  if (d.k === 'a') {
    if (g.rt || !netMay(g, d.c, from)) return;
    netApply(d.c, from); if (d.c[0] === 'endTurn') { netCalm(); afterTurnChange(); } else if (g.fog) netStir(from);
    if (g.winner < 0 && d.h !== netHash()) netAsk(from);
    dirty = true; refresh();
  } else if (d.k === 'need') {                                                        // someone drifted: send the whole position
    if (g.rt ? net.host : d.of === net.side) { const sv = g.serialize(), rng = g.rng.s; net.s.send({ k: 'state', sv, rng, tick: net.tick }); if (g.rt) netInstall(sv, rng); }
  } else if (d.k === 'state') { if (!g.rt || (from === 0 && !net.host)) { netInstall(d.sv, d.rng); net.tick = d.tick; net.inbox = []; } }
  else if (d.k === 'cmd') { if (net.host && g.rt && d.c && d.c[0] !== 'pause') netOrder(d.c, from); }      // pausing goes by agreement only
  else if (d.k === 'vote') { if (net.host && g.rt) ballotCount(from, !!d.want, !!d.yes); }
  else if (d.k === 'ballot') { if (!net.host && from === 0) ballotSet(d.b, d.no, d.late); }
  else if ((d.k === 'c' || d.k === 't') && !net.host && from === 0) net.inbox.push(d);
}
const netNames = () => net.s.names.filter((_, i) => i !== net.side).join(' and ');
// ---- online Rapid: stopping and starting the clock is put to everyone. The player who opened the game counts the votes.
const NET_SPEED = 1, BALLOT_SECS = 25;
const voters = () => net.s.names.map((_, i) => i).filter(i => !g.alive || g.alive[i]);
function ballotSend(yes) {                                                           // yes: ask for, or agree to, the other state; no: refuse or take back
  if (!net || !g || !g.online || !g.rt || g.winner >= 0 || !voters().includes(net.side)) return;
  if (net.host) ballotCount(net.side, !rtPaused, yes); else net.s.send({ k: 'vote', want: !rtPaused, yes });
}
function ballotCount(from, want, yes) {
  if (!g || g.winner >= 0 || want === rtPaused || !voters().includes(from)) return;    // out of date: the clock is already that way
  if (!yes) { if (net.vote) ballotOut(null, net.vote.yes.includes(from) ? undefined : from); return; }      // taking your own request back needs no announcement
  if (!net.vote) { net.vote = { want, yes: [] }; const v = net.vote; setTimeout(() => { if (net && net.vote === v) ballotOut(null, undefined, true); }, BALLOT_SECS * 1000); }
  if (!net.vote.yes.includes(from)) net.vote.yes.push(from);
  if (voters().every(i => net.vote.yes.includes(i))) netOrder(['pause', [want]], 0); else ballotOut({ want, yes: net.vote.yes.slice() });
}
function ballotOut(b, no, late) { if (!b) net.vote = null; net.s.send({ k: 'ballot', b, no, late }); ballotSet(b, no, late); }
function ballotSet(b, no, late) {
  const fresh = b && !net.ballot && !b.yes.includes(net.side), mineWas = net.ballot && net.ballot.yes.includes(net.side);
  net.ballot = b || null; if (fresh) playSfx('yourturn');
  ballotShow(b ? '' : late && mineWas ? 'No answer: nothing changed' : no !== undefined && no !== net.side ? net.s.names[no] + (rtPaused ? ' is not ready yet' : ' wants to keep playing') : '');
  refresh();
}
function ballotLabel() {
  const b = net.ballot;
  if (b) return b.yes.includes(net.side) ? '&#8987; Waiting &middot; Space cancels' : '&#10003; Agree to ' + (b.want ? 'pause' : g.time ? 'resume' : 'start') + ' &middot; Space';
  return rtPaused ? (g.time ? '&#9654; Ask to resume &middot; Space' : '&#9654; Ready &middot; Space') : '&#10074;&#10074; Ask to pause &middot; Space';
}
function ballotShow(notice) {                                                        // the question (or a short answer) over the map
  let el = $('f2Vote');
  if (!el) {
    el = document.createElement('div'); el.id = 'f2Vote'; el.setAttribute('role', 'status');
    el.innerHTML = '<span></span><div><button type="button" data-v="1"></button><button type="button" data-v="0"></button></div>';
    el.addEventListener('click', e => { const b = e.target.closest('button'); if (b) ballotSend(b.dataset.v === '1'); });
    $('f2Main').appendChild(el);
  }
  clearTimeout(ballotShow.t);
  const b = net && net.ballot, [yes, no] = el.lastChild.children;
  el.classList.toggle('on', !!(b || notice)); el.lastChild.style.display = b ? '' : 'none';
  if (!b) { el.firstChild.textContent = notice || ''; if (notice) ballotShow.t = setTimeout(() => el.classList.remove('on'), 2600); return; }
  const mine = b.yes.includes(net.side), verb = b.want ? 'pause' : g.time ? 'resume' : 'start';
  const asked = b.yes.map(i => net.s.names[i]).join(' and '), others = voters().filter(i => !b.yes.includes(i)).map(i => net.s.names[i]).join(' and ');
  el.firstChild.textContent = mine ? 'Waiting for ' + others + ' to agree to ' + verb : asked + (b.want ? ' wants to pause' : g.time ? ' wants to resume' : ' is ready to start');
  yes.style.display = mine ? 'none' : ''; yes.textContent = b.want ? 'Pause' : g.time ? 'Resume' : 'Start';
  no.textContent = mine ? 'Cancel' : b.want ? 'Keep playing' : 'Not yet';
}
const NET_IDLE = { turn: 180, rt: 120, warn: 30 };                                    // seconds without a tap or key before an online match is called off
function netWaiting() {                                                              // who is expected to be doing something
  if (!net || !g || !g.online || g.winner >= 0) return null;
  const who = g.rt ? net.s.names.map((_, i) => i).filter(i => !g.alive || g.alive[i]) : [g.turn];
  return { key: g.rt ? 'rt' : g.turn + ':' + g.round, who, limit: g.rt ? NET_IDLE.rt : NET_IDLE.turn, warn: NET_IDLE.warn };
}
function netIdle(name, spell) {
  if (!net || !g || !g.online || g.winner >= 0) return;
  net.gone = true; g.winner = g.ns; g.aborted = true; rtPaused = true; overT = -1;
  g.endReason = 'Match aborted: ' + (name ? name + ' was' : 'you were') + ' inactive for ' + spell + '.';
  net.ballot = net.vote = null; ballotShow(); refresh(); showOver();
}
function netGone(name) {
  if (!net) return;
  net.gone = true;
  if (!g || !g.online) { leaveOnline(); openStart(false); return; }
  if (g.winner >= 0) return;
  const lost = name === null;
  g.winner = !lost && g.ns === 2 ? net.side : g.ns; rtPaused = true; overT = -1;    // a number past the last side: over, with no winner
  g.endReason = lost ? 'The connection to the server was lost.' : (name || 'Your opponent') + ' left the game.';
  net.ballot = net.vote = null; ballotShow(); refresh(); showOver();
}
function leaveOnline() {
  if (lobbyUi) { lobbyUi.close(); lobbyUi = null; GeoDuel.ambient.stop(); }
  if (!net) return;
  clearInterval(net.bg); net.s.leave(); net = null; netCalm(); ballotShow();
  if (g && g.online) { g = null; duo = false; resetUi(); dirty = true; }
  netChrome(false);
}
function netChrome(on) {                                                             // what an online match hides or renames
  $('f2Menu').textContent = on ? 'LEAVE MATCH' : 'SAVE & EXIT'; $('f2Group').style.marginBottom = on ? '16px' : '';      // clear of the server chip
  $('f2Sug').style.display = $('f2Eval').style.display = on ? 'none' : '';              // no move suggestions or eval bar against a person
}
function netStart(session, host) {                                                   // the lobby has paired the players
  lobbyUi = null; GeoDuel.ambient.stop();                                              // the music is for the wait, not the match
  if (g && !g.online) { if (g.rt) snapshot(); g = null; resetUi(); dirty = true; }      // the solo game stays saved; clear it from the screen
  net = { s: session, side: session.you, host: session.you === 0, depth: 0, tick: 0, inbox: [], asked: 0, bg: 0, armed: 0 };
  net.bg = setInterval(() => {                                                       // a hidden tab gets no frames: the Rapid host must keep the clock going
    if (!net || !net.host || !document.hidden || !active || !g || !g.online || !g.rt) return;
    const now = performance.now(); let k = Math.min(120, Math.floor((now - lastTs) / 25)); lastTs = now; while (k-- > 0 && net && g) tick();
  }, 250);
  netChrome(true); showPanel(null);
  session.onGone(netGone);
  if (net.host) {
    let sv = host.custom;
    if (!sv) {
      const st = host.st, buff = session.extras.map(x => (x && x.buff >= -1 && x.buff < BUFFS.length ? x.buff | 0 : -1)); while (buff.length < st.ns) buff.push(-1);
      const fresh = new Game((Math.random() * 4294967295) >>> 0, 1, true, null, { ns: st.ns, gm: st.gm | 0, fog: st.fog, rt: st.rt, convSide: st.role ? 1 : 0, world: st.world | 0, buff: buff.slice(0, st.ns), bd: [1, 1, 1] });
      sv = fresh.serialize(); sv.rng = fresh.rng.s;
    }
    session.on(netRecv);
    session.send({ k: 'init', sv, rng: sv.rng >>> 0 });
    netInstall(sv, sv.rng); playSfx('yourturn');
  } else session.on(netRecv);
}
function openLobby(host) {                                                           // host: { st } from the start panel, or { custom } from the editor
  if (lobbyUi || net) return;
  const st = host.st, m = modsOf(host.custom || st), ns = host.custom ? host.custom.ns : st.ns;
  const box = document.createElement('div'), lab = document.createElement('label'), sel = document.createElement('select'); lab.textContent = 'Your buff ';
  for (let i = -1; i < BUFFS.length; i++) { const o = document.createElement('option'); o.value = i; o.textContent = i < 0 ? 'Random buff' : BUFFS[i].name; sel.appendChild(o); }
  sel.value = host.custom ? -1 : st.buff[0]; lab.appendChild(sel); if (!host.custom) box.appendChild(lab);
  const row = document.createElement('div'); row.className = 'cbp-row'; row.appendChild(GeoDuel.ambient.button()); box.appendChild(row); box.style.cssText = 'display:flex;flex-direction:column;gap:8px';
  GeoDuel.ambient.start();                                                             // still inside the click, so the browser allows it
  const role = !host.custom && (m.gm === 2 || m.gm === 3) ? (m.gm === 3 ? ['you would defend', 'you would attack'][st.role] : ['you would ambush', 'you would carry the convoy'][st.role]) : '';
  const info = [host.custom ? 'Custom map' : '', modeName(host.custom || st), host.custom || !st.world ? '' : WORLDS[st.world].name + ' map', role, ns === 3 ? '3 players' : ''].filter(Boolean).join(' · ');
  lobbyUi = Play.open({
    mount: root, game: 'fl2', title: 'Duels', options: box,
    live: () => !g || !g.online || g.winner < 0,
    idle: netWaiting, onIdle: netIdle,
    create: () => ({ seats: ns, info, setup: {} }),
    extra: () => ({ buff: +sel.value }),
    onGesture: () => { if (typeof initAudio === 'function') initAudio(); GeoDuel.ambient.start(); },
    onStart: s => netStart(s, host),
    onBack: () => { lobbyUi = null; GeoDuel.ambient.stop(); openStart(!!(g && g.winner < 0)); },
  });
}

// ---- loop / lifecycle
// the game advances 40 times a second; each frame is drawn between the last two of those steps, so movement is smooth at any refresh rate
function drawSmooth() {
  if (!g) { draw(); return; }
  const a = clamp(acc / 25, 0, 1), us = [], fx = [];
  for (const u of g.units) if (u.prx !== undefined) { us.push([u, u.rx, u.ry]); u.rx = u.prx + (u.rx - u.prx) * a; u.ry = u.pry + (u.ry - u.pry) * a; }
  for (const f of g.fx) if ((f.age >= 0 || (f.wind && f.age >= -f.wind)) && f.age + a <= f.life) { fx.push([f, f.age]); f.age += a; }
  draw();
  for (const [u, x, y] of us) { u.rx = x; u.ry = y; }
  for (const [f, age] of fx) f.age = age;
}
function loop(now) {
  if (!active) return;
  const dt = Math.min(120, now - lastTs); lastTs = now; acc += dt; let n = 0;
  while (acc >= 25 && n++ < 6) { tick(); acc -= 25; } if (n >= 6) acc = 0;
  if (++frameN % 5 === 0) refresh();
  // phones and tablets: draw at half rate while nothing moves, or when a frame takes long to draw (constant full load also gets a page reloaded)
  if (!Play.lite || now - drawnAt >= 31 || (now - stirAt < 400 && drawCost < 9)) { const t0 = performance.now(); drawSmooth(); drawnAt = now; drawCost += (performance.now() - t0 - drawCost) * .1; }
  raf = requestAnimationFrame(loop);
}
function open() {
  active = true; document.body.classList.add('fl2'); resize(); if (typeof initAudio === 'function') initAudio(); lastTs = performance.now(); acc = 0; cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
  if (g && g.winner < 0) showPanel(null); else { showPanel(null); playIntro(() => { if (active) openStart(false); }); }
}
function exit() {
  if (net || lobbyUi) leaveOnline();
  if (g && g.rt && !editing) { rtPaused = true; snapshot(); }                      // Rapid saves where it is
  active = false;                                                                  // turn-based games are not saved here: the checkpoint is the start of the turn
 cancelAnimationFrame(raf); showPanel(null); freeGfx();
  document.body.classList.remove('fl2'); document.body.classList.add('home');
  try { $('cardMore').focus(); } catch (e) { /* ignore */ }
}
buildSide();
return { open, exit, api: { idle: NET_IDLE, WX, focusOn, setZoom: z => { zoom = z; applyView(); }, Game, Bot, Elite, makeBot, rtThink, TERR, UT, NT, BUFFS, UTYPES, FORT_COST, playSfx, startFort, startPara, PARA_COST, PARA_ROUND, PARA_CD, newGame: st => beginNew(st), rt: (p, sp) => { if (p !== undefined) rtPaused = p; if (sp) rtSpeed = sp; return rtPaused; }, edPlay, edOpen, state: () => g, bots: () => bots, click, endTurn: endPlayerTurn, select, startBuild, startAir, research, showSupply: v => { showSupply = v; }, ts: () => ts, loadSave, continueGame, snapshot, me, isDuo: () => duo, setHover: (x, y) => { hx = x; hy = y; }, fogDebug: T => { fogUpdate(); drawFogCanvas(T); return fogCx.getImageData(0, 0, fogCv.width, fogCv.height); }, fogW: () => W * FOGS, buildSel, repairSel, sabotageSel, redraw: () => { terrainK = -1; dirty = true; }, setup: () => setup, dims: () => [W, H], territory, contour, NEUT } };
})();

document.getElementById('cardFl2').addEventListener('click', () => {
  document.getElementById('moreList').classList.remove('open');
  document.body.classList.remove('home'); document.body.classList.add('fl2');
  FL2.open();
});
