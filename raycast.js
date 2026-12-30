/* =====================================================================
 *  COMETBOUND GAMES  -  home menu + RAYCAST ARENA (FPS) + COMET INVADERS + COMETGUESSR + FRONTLINE, one HTML file.
 *
 *  Desktop : WASD move, mouse look (click to capture), click/Space fire,
 *            1/2/3/Q/wheel weapons, Shift run, [ ] sensitivity, I invert Y,
 *            F fps, M mute, Esc pause.
 *  iPad    : left thumb = floating joystick (push to the edge to run),
 *            right thumb drag = look, FIRE button, SWAP button, II = pause.
 * ===================================================================== */
'use strict';

// ------------------------------------------------------------------ config
let W = 640; const H = 400, TEX = 64;                               // render width follows the screen's aspect ratio (see setRes)
let PLANE = 0.75; const PITCH_MAX = 170;
// The arena: nine rooms around a central atrium, joined by corridors. Built from a room list so it stays readable.
// 1 brick, 2 stone, 3 metal, 4 tech, 5 hazard, 6 crates, 7 glowing reactor panels.  P player, H health, A ammo, S armor, B explosive barrel
function buildMap() {
  const N = 46, m = Array.from({ length: N }, () => new Array(N).fill('1'));
  const rooms = [[17, 17, 12, 12, '4'], [2, 2, 12, 10, '1'], [17, 2, 12, 9, '2'], [32, 2, 12, 12, '3'], [2, 15, 10, 15, '1'], [33, 17, 11, 12, '7'], [2, 33, 15, 11, '2'], [19, 33, 10, 11, '3'], [32, 32, 12, 12, '5']];
  for (const [x, y, w, h, t] of rooms) for (let j = y - 1; j <= y + h; j++) for (let i = x - 1; i <= x + w; i++) if (i >= 0 && j >= 0 && i < N && j < N) m[j][i] = t;
  const carve = (x, y, w, h) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (i > 0 && j > 0 && i < N - 1 && j < N - 1) m[j][i] = '.'; };
  for (const [x, y, w, h] of rooms) carve(x, y, w, h);
  for (const c of [[14, 5, 3, 3], [29, 4, 3, 3], [6, 12, 3, 3], [6, 30, 3, 3], [17, 37, 2, 3], [29, 37, 3, 3], [37, 29, 3, 3], [37, 14, 3, 3], [22, 11, 2, 6], [22, 29, 2, 4], [12, 22, 5, 2], [29, 22, 4, 2]]) carve(...c);
  const put = (t, list) => { for (const [x, y] of list) m[y][x] = t; };
  put('4', [[19, 19], [26, 19], [19, 26], [26, 26]]); put('7', [[22, 22], [23, 22], [22, 23], [23, 23]]);
  put('6', [[34, 4], [35, 4], [34, 5], [40, 7], [41, 7], [36, 10], [37, 10], [37, 11]]);
  put('2', [[19, 4], [23, 4], [27, 4], [19, 8], [27, 8], [6, 37], [7, 37], [11, 40], [13, 35]]);
  put('1', [[4, 18], [5, 18], [4, 25], [5, 25], [9, 21]]);
  put('7', [[38, 21], [39, 21], [38, 24], [39, 24]]);
  put('3', [[22, 38], [25, 38]]); put('5', [[35, 35], [40, 35], [35, 40], [40, 40]]);
  put('P', [[25, 22]]);
  put('H', [[4, 4], [42, 3], [4, 42], [42, 42], [25, 6], [40, 26]]);
  put('A', [[12, 8], [30, 12], [6, 27], [41, 19], [10, 42], [26, 42], [36, 30], [21, 27]]);
  put('S', [[24, 8], [8, 20], [38, 38], [15, 43]]);
  put('B', [[8, 8], [36, 6], [42, 12], [9, 36], [24, 36], [38, 26], [34, 42], [20, 20], [27, 27], [3, 28]]);
  return m.map(r => r.join(''));
}
const MAP = buildMap();
const MW = MAP[0].length, MH = MAP.length;
const grid = Array.from({ length: MH }, () => new Array(MW).fill(0));

// ------------------------------------------------------------------ canvases
const cvs = document.getElementById('game');
const ctx = cvs.getContext('2d');
const frameCv = document.createElement('canvas');
frameCv.width = W; frameCv.height = H;
const fctx = frameCv.getContext('2d');
let frameBuf = new ArrayBuffer(W * H * 4);
let px = new Uint32Array(frameBuf);
let img = new ImageData(new Uint8ClampedArray(frameBuf), W, H);
let zBuf = new Float64Array(W);
function setRes(asp) {                                                             // widen / narrow the internal frame so the 3D view fills the screen
  const nw = Math.max(440, Math.min(touchMode ? 760 : 960, Math.round(H * asp / 2) * 2));
  if (nw === W) return;
  const old = PLANE; W = nw; PLANE = 0.75 * (W / H) / 1.6; planeX *= PLANE / old; planeY *= PLANE / old;
  frameCv.width = W; frameBuf = new ArrayBuffer(W * H * 4); px = new Uint32Array(frameBuf); img = new ImageData(new Uint8ClampedArray(frameBuf), W, H); zBuf = new Float64Array(W);
}

// ------------------------------------------------------------------ textures
function mulberry(seed) {
  return function () {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
// pixels are stored as ABGR (little-endian RGBA) so they can go straight into ImageData
function rgb(r, g, b) {
  r = r < 0 ? 0 : r > 255 ? 255 : r | 0; g = g < 0 ? 0 : g > 255 ? 255 : g | 0; b = b < 0 ? 0 : b > 255 ? 255 : b | 0;
  return (255 << 24) | (b << 16) | (g << 8) | r;
}
function hash(a, b) {
  let h = Math.imul(a, 73856093) ^ Math.imul(b, 19349663);
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return h & 0x7fffffff;
}
function shade(c, l) {
  const r = (c & 255) * l >> 8, g = ((c >> 8) & 255) * l >> 8, b = ((c >> 16) & 255) * l >> 8;
  return (255 << 24) | (b << 16) | (g << 8) | r;
}
function light(d) { return Math.max((256 / (1 + d * d * 0.022)) | 0, 30); }
const FOG_R = 18, FOG_G = 24, FOG_B = 46;
const fogOf = d => d < 3 ? 0 : Math.min(190, ((d - 3) * 13) | 0);
function lit(c, lr, lg, lb, f) {                                                    // per-channel light (256 = neutral) + distance fog
  let r = (c & 255) * lr >> 8, g = ((c >> 8) & 255) * lg >> 8, b = ((c >> 16) & 255) * lb >> 8;
  if (f) { const k = 256 - f; r = (r * k + FOG_R * f) >> 8; g = (g * k + FOG_G * f) >> 8; b = (b * k + FOG_B * f) >> 8; }
  return (255 << 24) | ((b > 255 ? 255 : b) << 16) | ((g > 255 ? 255 : g) << 8) | (r > 255 ? 255 : r);
}

const rnd = Math.random;
function mk(fn) { const t = new Uint32Array(TEX * TEX); for (let y = 0; y < TEX; y++) for (let x = 0; x < TEX; x++) t[y * TEX + x] = fn(x, y); return t; }

function brick(r) {
  const ri = n => Math.floor(r() * n);
  return mk((x, y) => {
    const row = y >> 4, off = (row & 1) * 16, bx = (x + off) % 32, n = ri(20) - 10;
    if ((y % 16) < 2 || bx < 2) return rgb(95 + n, 92 + n, 86 + n);
    const v = hash(row, ((x + off) % 64) >> 5) % 36;
    return rgb(140 + v + n, 56 + (v >> 1) + n, 42 + n);
  });
}
function stone(r) {
  const ri = n => Math.floor(r() * n);
  return mk((x, y) => {
    const bx = x % 32, by = y % 21, blk = hash(x >> 5, (y / 21) | 0) % 24, n = ri(16) - 8;
    let base = 118 + blk + n;
    if (bx === 0 || by === 0) base -= 55; else if (bx === 1 || by === 1) base += 18;
    return rgb(base, base - 3, base - 8);
  });
}
function metal(r) {
  const ri = n => Math.floor(r() * n);
  const rowN = []; for (let i = 0; i < TEX; i++) rowN.push(ri(12) - 6);
  return mk((x, y) => {
    const n = rowN[y] + ri(6);
    let rr = 62 + n, gg = 78 + n, bb = 104 + n;
    const qx = x % 32, qy = y % 32;
    if (qx < 2 || qy < 2) { rr -= 30; gg -= 30; bb -= 30; }
    else if (qx === 2 || qy === 2) { rr += 20; gg += 20; bb += 20; }
    let dx = qx - 6, dy = qy - 6;
    if (dx * dx + dy * dy < 7) { rr += 55; gg += 55; bb += 55; }
    dx = qx - 26;
    if (dx * dx + dy * dy < 7) { rr += 55; gg += 55; bb += 55; }
    return rgb(rr, gg, bb);
  });
}
function tech(r) {
  const ri = n => Math.floor(r() * n);
  return mk((x, y) => {
    const n = ri(8);
    let rr = 20 + n, gg = 26 + n, bb = 32 + n;
    if (x % 16 === 0 || y % 16 === 0) { rr += 12; gg += 18; bb += 22; }
    const h = hash(x >> 3, y >> 3) % 9;
    if (h === 0 && (x % 8) > 1 && (y % 8) > 1) { gg += 120; bb += 80; }
    if (h === 1 && (y % 8) === 3) { rr += 150; gg += 40; }
    if (x >= 20 && x < 44 && y >= 20 && y < 44) {
      const d = Math.abs(x - 32) + Math.abs(y - 32);
      rr = 0; gg = 210 - d * 5; bb = 170 - d * 4;
      if (x === 20 || x === 43 || y === 20 || y === 43) { gg = 255; bb = 255; rr = 120; }
    }
    return rgb(rr, gg, bb);
  });
}
function hazard(r) {
  return mk((x, y) => {
    const n = Math.floor(r() * 10) - 5, band = y < 10 || y > 53;
    if (band) return ((x + y) >> 3) & 1 ? rgb(230 + n, 180 + n, 30) : rgb(30 + n, 30 + n, 30 + n);
    const plate = (x % 32 < 2 || y % 22 < 2) ? -30 : 0;
    return rgb(92 + n + plate, 96 + n + plate, 90 + n + plate);
  });
}
function crate(r) {
  return mk((x, y) => {
    const n = Math.floor(r() * 12) - 6, gx = x % 32, gy = y % 32;
    if (gx < 3 || gy < 3 || gx > 28 || gy > 28) return rgb(92 + n, 62 + n, 30 + n);
    if (Math.abs(gx - gy) < 2 || Math.abs(gx + gy - 31) < 2) return rgb(120 + n, 82 + n, 40 + n);
    const grain = ((y * 7 + (x >> 2) * 3) % 9) * 3;
    return rgb(160 + n + grain, 116 + n + grain, 64 + n);
  });
}
function glow(r) {
  return mk((x, y) => {
    const n = Math.floor(r() * 8), gx = x % 16, gy = y % 32;
    if (gx < 2 || gy < 2) return rgb(24 + n, 30 + n, 38 + n);
    const pulse = gy > 6 && gy < 26 && gx > 4 && gx < 12;
    return pulse ? rgb(80 + n, 230 + n, 255) : rgb(40 + n, 60 + n, 80 + n);
  });
}
function floorTile(r, base, edge) {
  return mk((x, y) => {
    const n = Math.floor(r() * 14) - 7;
    let v = base + n;
    if (x === 0 || y === 0) v = edge; else if (x === 1 || y === 1) v += 12;
    return rgb(v, v - 4, v - 10);
  });
}
function ceilTile(r) {
  return mk((x, y) => {
    const n = Math.floor(r() * 8) - 4;
    let v = 52 + n;
    if (x % 32 < 2 || y % 32 < 2) v = 28;
    const cx = x % 32 - 16, cy = y % 32 - 16;
    if (cx * cx + cy * cy < 18) return rgb(250, 240, 200);
    return rgb(v, v + 2, v + 8);
  });
}

// ------------------------------------------------------------------ sprites (drawn with canvas 2D)
function sprite(fn, shadeIt) {
  const c = document.createElement('canvas'); c.width = c.height = TEX;
  const g = c.getContext('2d', { willReadFrequently: true });
  fn(g);
  if (shadeIt) {                                                                    // simple volume shading: lit from the top left, darker underneath
    g.globalCompositeOperation = 'source-atop';
    const gr = g.createLinearGradient(8, 4, 52, 64); gr.addColorStop(0, 'rgba(255,255,255,.22)'); gr.addColorStop(.5, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,.38)');
    g.fillStyle = gr; g.fillRect(0, 0, TEX, TEX); g.globalCompositeOperation = 'source-over';
  }
  return new Uint32Array(g.getImageData(0, 0, TEX, TEX).data.buffer.slice(0));
}
function rr(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h + 0); g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y); g.closePath(); g.fill();
}
function oval(g, x, y, w, h) { g.beginPath(); g.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); g.fill(); }
function pg(g, pts) { g.beginPath(); g.moveTo(pts[0], pts[1]); for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]); g.closePath(); g.fill(); }

function demon(body, dark, skin, attack) {
  return sprite(g => {
    g.fillStyle = dark; rr(g, 20, 44, 11, 20, 5); rr(g, 34, 44, 11, 20, 5);
    g.fillStyle = body; rr(g, 14, 20, 36, 31, 14);
    if (attack) {
      rr(g, 3, 6, 10, 28, 7); rr(g, 51, 6, 10, 28, 7);
      g.fillStyle = '#ff8c1e'; oval(g, 1, 1, 12, 12); oval(g, 51, 1, 12, 12);
    } else { rr(g, 4, 22, 10, 28, 7); rr(g, 50, 22, 10, 28, 7); }
    g.strokeStyle = dark; g.lineWidth = 1;
    g.beginPath(); g.moveTo(32, 26); g.lineTo(32, 46); g.stroke();
    g.beginPath(); g.ellipse(32, 34, 12, 6, 0, Math.PI, Math.PI * 2); g.stroke();
    g.fillStyle = skin; oval(g, 19, 2, 26, 24);
    g.fillStyle = '#ebe1c3';
    pg(g, [20, 9, 14, -1, 27, 5]); pg(g, [44, 9, 50, -1, 37, 5]);
    g.fillStyle = '#fff028'; oval(g, 24, 10, 6, 5); oval(g, 34, 10, 6, 5);
    g.fillStyle = '#000'; g.fillRect(26, 11, 2, 3); g.fillRect(36, 11, 2, 3);
    if (attack) { g.fillStyle = '#ff640a'; oval(g, 26, 16, 12, 8); }
    else { g.fillStyle = '#000'; g.fillRect(26, 18, 12, 2); }
  }, true);
}
function corpse(body, skin) {
  return sprite(g => {
    g.fillStyle = 'rgba(120,10,10,.86)'; oval(g, 4, 50, 56, 13);
    g.fillStyle = body; rr(g, 10, 46, 38, 14, 6);
    g.fillStyle = skin; oval(g, 42, 44, 16, 15);
    g.fillStyle = '#ebe1c3'; pg(g, [48, 46, 52, 38, 55, 46]);
    g.fillStyle = body; rr(g, 2, 52, 14, 7, 3);
  });
}
function radial(stops, r) {
  return sprite(g => {
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, r);
    for (const [o, c] of stops) gr.addColorStop(o, c);
    g.fillStyle = gr; g.fillRect(0, 0, TEX, TEX);
  });
}

const WALL = [null, brick(mulberry(11)), stone(mulberry(12)), metal(mulberry(13)), tech(mulberry(14)), hazard(mulberry(18)), crate(mulberry(19)), glow(mulberry(20))];
const FLOOR_A = floorTile(mulberry(15), 78, 40), FLOOR_B = floorTile(mulberry(16), 62, 34), CEIL = ceilTile(mulberry(17));

const SPR_E = [
  [demon('#aa281e', '#641414', '#cd553c', false), demon('#aa281e', '#641414', '#cd553c', true), corpse('#aa281e', '#cd553c')],
  [demon('#6e2896', '#3c145a', '#965aaa', false), demon('#6e2896', '#3c145a', '#965aaa', true), corpse('#6e2896', '#965aaa')],
  [demon('#28784a', '#143c28', '#6eaa50', false), demon('#28784a', '#143c28', '#6eaa50', true), corpse('#28784a', '#6eaa50')],
  [demon('#d2781e', '#6e3208', '#f0a050', false), demon('#d2781e', '#6e3208', '#f0a050', true), corpse('#d2781e', '#f0a050')],    // charger
];
const SPR_BARREL = sprite(g => {
  g.fillStyle = 'rgba(0,0,0,.35)'; oval(g, 14, 56, 36, 7);
  g.fillStyle = '#a3241c'; rr(g, 16, 18, 32, 42, 6);
  g.fillStyle = '#c8352a'; g.fillRect(20, 18, 6, 42);
  g.fillStyle = '#5a120e'; g.fillRect(16, 28, 32, 3); g.fillRect(16, 47, 32, 3);
  g.fillStyle = '#ffd23c'; pg(g, [32, 33, 39, 44, 25, 44]); g.fillStyle = '#000'; g.fillRect(31, 37, 2, 4);
  g.fillStyle = '#7a1a14'; oval(g, 16, 14, 32, 8);
}, true);
const SPR_QUAD = sprite(g => {
  const gr = g.createRadialGradient(32, 30, 2, 32, 30, 26); gr.addColorStop(0, '#fff'); gr.addColorStop(.35, '#d9a6ff'); gr.addColorStop(.75, 'rgba(150,60,255,.85)'); gr.addColorStop(1, 'rgba(90,20,200,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64); g.fillStyle = '#fff'; g.font = 'bold 18px sans-serif'; g.textAlign = 'center'; g.fillText('4x', 32, 37);
});
const SPR_PART = [radial([[0, 'rgb(255,80,60)'], [.5, 'rgb(170,10,10)'], [1, 'rgba(90,0,0,0)']], 30), radial([[0, '#fff'], [.4, 'rgb(255,220,120)'], [1, 'rgba(255,140,0,0)']], 30)];
const SPR_HEALTH = sprite(g => {
  g.fillStyle = '#ebebeb'; rr(g, 6, 12, 52, 44, 8);
  g.strokeStyle = '#969696'; g.lineWidth = 1; g.strokeRect(6.5, 12.5, 51, 43);
  g.fillStyle = '#d21414'; g.fillRect(27, 18, 10, 32); g.fillRect(16, 29, 32, 10);
});
const SPR_AMMO = sprite(g => {
  g.fillStyle = '#5a6432'; rr(g, 6, 22, 52, 36, 6);
  for (let i = 0; i < 5; i++) {
    g.fillStyle = '#e6be3c'; rr(g, 12 + i * 9, 10, 6, 20, 3);
    g.fillStyle = '#be8228'; g.fillRect(12 + i * 9, 24, 6, 5);
  }
  g.fillStyle = 'rgba(255,255,255,.8)'; g.fillRect(14, 38, 36, 4);
});
const SPR_ARMOR = sprite(g => {
  g.fillStyle = '#285ac8'; pg(g, [32, 8, 56, 16, 52, 40, 32, 58, 12, 40, 8, 16]);
  g.fillStyle = '#96c8ff'; pg(g, [32, 14, 48, 20, 45, 38, 32, 50]);
  g.strokeStyle = '#14286e'; g.lineWidth = 1.5;
  g.beginPath(); g.moveTo(32, 8); g.lineTo(56, 16); g.lineTo(52, 40); g.lineTo(32, 58); g.lineTo(12, 40); g.lineTo(8, 16); g.closePath(); g.stroke();
});
const SPR_FIREBALL = radial([[0, 'rgb(255,255,220)'], [.35, 'rgb(255,200,40)'], [.7, 'rgb(255,80,0)'], [1, 'rgba(180,20,0,0)']], 30);
const SPR_ROCKET = radial([[0, '#fff'], [.3, 'rgb(255,240,150)'], [.6, 'rgb(255,150,40)'], [1, 'rgba(200,60,0,0)']], 30);
const SPR_EXPLOSION = radial([[0, 'rgb(255,255,230)'], [.25, 'rgb(255,210,80)'], [.55, 'rgb(255,100,20)'], [.85, 'rgba(160,30,0,.78)'], [1, 'rgba(80,10,0,0)']], 31);

// ------------------------------------------------------------------ sound (WebAudio, synthesised)
const S = { PISTOL: 0, SHOTGUN: 1, HURT: 2, DIE: 3, PICKUP: 4, FIRE: 5, EMPTY: 6, WAVE: 7, ROCKET: 8, BOOM: 9 };
let actx = null, sndBuffers = [], soundOn = true;
function initAudio() {
  if (actx) { if (actx.state === 'suspended') actx.resume(); return; }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    actx = new AC();
    const N = () => Math.random() * 2 - 1, sg = Math.sign, PI2 = Math.PI * 2, sin = Math.sin, exp = Math.exp;
    const defs = [
      [0.25, t => N() * exp(-t * 30) * .8 + sin(PI2 * 130 * t) * exp(-t * 22) * .6],
      [0.5, t => N() * exp(-t * 9) * .9 + sin(PI2 * 70 * t) * exp(-t * 10) * .6],
      [0.3, t => sg(sin(PI2 * (190 - 120 * t) * t)) * exp(-t * 8) * .45 + N() * exp(-t * 14) * .3],
      [0.55, t => sin(PI2 * (320 - 380 * t) * t) * exp(-t * 4) * .55 + N() * exp(-t * 6) * .3],
      [0.25, t => sin(PI2 * (600 + 1000 * t) * t) * exp(-t * 7) * .5],
      [0.35, t => sin(PI2 * (220 + 90 * sin(40 * t)) * t) * exp(-t * 5) * .4 + N() * exp(-t * 8) * .2],
      [0.08, t => N() * exp(-t * 150) * .5],
      [0.6, t => (sin(PI2 * (t < .25 ? 330 : 495) * t) * .35 + sin(PI2 * 110 * t) * .25) * exp(-t * 4)],
      [0.4, t => N() * exp(-t * 6) * .5 + sin(PI2 * (90 + 200 * t) * t) * exp(-t * 5) * .4],
      [0.9, t => N() * exp(-t * 4.5) * .9 + sin(PI2 * (60 - 30 * t) * t) * exp(-t * 4) * .7],
    ];
    const rate = actx.sampleRate;
    sndBuffers = defs.map(([dur, f]) => {
      const len = Math.floor(dur * rate), buf = actx.createBuffer(1, len, rate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.max(-1, Math.min(1, f(i / rate))) * 0.8;
      return buf;
    });
  } catch (e) { actx = null; }
}
function play(i) {
  if (!actx || !soundOn || !sndBuffers[i]) return;
  try {
    const src = actx.createBufferSource(); src.buffer = sndBuffers[i];
    src.connect(actx.destination); src.start();
  } catch (e) { /* ignore */ }
}

// ------------------------------------------------------------------ game state
const T_ENEMY = 0, T_HEALTH = 1, T_AMMO = 2, T_FIREBALL = 3, T_ROCKET = 4, T_EXPLOSION = 5, T_ARMOR = 6, T_BARREL = 7, T_QUAD = 8, T_PART = 9;
const ST_TITLE = 0, ST_PLAY = 1, ST_DEAD = 2;

let ents = [], pending = [];
let state = ST_TITLE, paused = false, captured = false, touchMode = false;
let posX = 0, posY = 0, dirX = 1, dirY = 0, planeX = 0, planeY = PLANE;
let hp = 100, armor = 0, ammo = 40, weapon = 0, score = 0, wave = 0, kills = 0, mult = 1, highScore = 0;
let hurtFlash = 0, pickFlash = 0, bobT = 0, moveAmt = 0, recoil = 0, flash = 0, cooldown = 0, hitMarker = 0;
let pitch = 0, shake = 0, comboT = 0, toastT = 0, bannerT = 0, waveTimer = 0, time = 0, flowT = 0, fps = 60;
let sens = 0.0034, invertY = false, showFps = false, rocketUnlocked = false, chainUnlocked = false, waveActive = false, quadT = 0, barrelSpots = [], lights = [];
let banner = '', toastMsg = '', mouseDown = false;
let spawnPoints = [];
let flow = Array.from({ length: MH }, () => new Array(MW).fill(-1));
const keys = {};
let joyX = 0, joyY = 0, touchFire = false;

try { highScore = parseInt(localStorage.getItem('raycastArenaHigh') || '0', 10) || 0; } catch (e) { highScore = 0; }

function newEnt(type, x, y) {
  return { type, x, y, vx: 0, vy: 0, hp: 0, cd: 0, windup: 0, pain: 0, strafeT: 0, deathT: 0, life: 0, kind: 0, strafeDir: 1, dead: false, remove: false };
}

function reset() {
  ents = []; pending = [];
  score = 0; kills = 0; hp = 100; ammo = 40; weapon = 0; wave = 0; armor = 0; mult = 1; comboT = 0;
  waveActive = false; waveTimer = 1.5; bannerT = 0; toastT = 0;
  hurtFlash = pickFlash = recoil = flash = cooldown = hitMarker = shake = 0;
  pitch = 0; rocketUnlocked = false; chainUnlocked = false; quadT = 0; barrelSpots = [];
  dirX = 1; dirY = 0; planeX = 0; planeY = PLANE;
  spawnPoints = [];
  for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
    const c = MAP[y][x];
    grid[y][x] = (c >= '1' && c <= '7') ? +c : 0;
    if (c === 'B') { barrelSpots.push([x + .5, y + .5]); const b = newEnt(T_BARREL, x + .5, y + .5); b.hp = 3; ents.push(b); }
    if (c === 'P') { posX = x + .5; posY = y + .5; }
    if (c === 'H') ents.push(newEnt(T_HEALTH, x + .5, y + .5));
    if (c === 'A') ents.push(newEnt(T_AMMO, x + .5, y + .5));
    if (c === 'S') ents.push(newEnt(T_ARMOR, x + .5, y + .5));
    if (c === '.' || c === 'P' || c === 'H' || c === 'A' || c === 'S' || c === 'B') spawnPoints.push(y * MW + x);
  }
  computeFlow();
}

// ------------------------------------------------------------------ world helpers
function isWall(x, y) {
  const cx = Math.floor(x), cy = Math.floor(y);
  return cx < 0 || cy < 0 || cx >= MW || cy >= MH || grid[cy][cx] !== 0;
}
function blocked(x, y, r) { return isWall(x - r, y - r) || isWall(x + r, y - r) || isWall(x - r, y + r) || isWall(x + r, y + r); }

let hitSide = 0, hitId = 1;
function cast(ox, oy, rdx, rdy) {
  let mx = Math.floor(ox), my = Math.floor(oy);
  const ddx = rdx === 0 ? 1e30 : Math.abs(1 / rdx), ddy = rdy === 0 ? 1e30 : Math.abs(1 / rdy);
  let sx, sy, sdx, sdy, side;
  if (rdx < 0) { sx = -1; sdx = (ox - mx) * ddx; } else { sx = 1; sdx = (mx + 1 - ox) * ddx; }
  if (rdy < 0) { sy = -1; sdy = (oy - my) * ddy; } else { sy = 1; sdy = (my + 1 - oy) * ddy; }
  for (;;) {
    if (sdx < sdy) { sdx += ddx; mx += sx; side = 0; } else { sdy += ddy; my += sy; side = 1; }
    if (mx < 0 || my < 0 || mx >= MW || my >= MH) { hitId = 1; break; }
    const id = grid[my][mx];
    if (id !== 0) { hitId = id; break; }
  }
  hitSide = side;
  return side === 0 ? sdx - ddx : sdy - ddy;
}
function lineOfSight(x0, y0, x1, y1) {
  const dx = x1 - x0, dy = y1 - y0, d = Math.hypot(dx, dy);
  if (d < 1e-6) return true;
  return cast(x0, y0, dx / d, dy / d) >= d;
}
function computeFlow() {
  for (const row of flow) row.fill(-1);
  const sx = Math.floor(posX), sy = Math.floor(posY);
  if (sx < 0 || sy < 0 || sx >= MW || sy >= MH) return;
  const q = [[sx, sy]]; flow[sy][sx] = 0;
  const DX = [1, -1, 0, 0], DY = [0, 0, 1, -1];
  for (let h = 0; h < q.length; h++) {
    const [cx, cy] = q[h];
    for (let i = 0; i < 4; i++) {
      const nx = cx + DX[i], ny = cy + DY[i];
      if (nx < 0 || ny < 0 || nx >= MW || ny >= MH || grid[ny][nx] !== 0 || flow[ny][nx] >= 0) continue;
      flow[ny][nx] = flow[cy][cx] + 1; q.push([nx, ny]);
    }
  }
}
function rotate(a) {
  const c = Math.cos(a), s = Math.sin(a);
  let o = dirX; dirX = dirX * c - dirY * s; dirY = o * s + dirY * c;
  o = planeX; planeX = planeX * c - planeY * s; planeY = o * s + planeY * c;
}
function addPitch(v) { pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, pitch + v)); }

// ------------------------------------------------------------------ game logic
function startGame() { reset(); rayRun = Date.now() * 1000 + Math.floor(Math.random() * 1000); raySnap = null; rcWarnOpen = false; state = ST_PLAY; paused = false; capture(true); syncBody(); }
function pause() {
  if (state !== ST_PLAY || paused) return;
  paused = true; saveRay(); pausedAt = performance.now(); mouseDown = false; touchFire = false; joyX = joyY = 0;
  if (document.pointerLockElement) document.exitPointerLock();
  syncBody();
}
function capture(on) {
  if (on && !touchMode && cvs.requestPointerLock) {
    try { const p = cvs.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* ignore */ }
  }
}
// ---- save / continue (same idea as Comet Invaders): the run is stored whenever you leave, pause or close the tab.
// Leaving in the middle of a wave returns you to the checkpoint taken just before that wave began, so nothing earned during
// the wave (ammo, health, score, kills) is kept and it cannot be farmed by leaving and re-entering.
let raySnap = null, rayRun = 0, rcWarnOpen = false;
function buildRaySave(w) {
  return { v: 2, run: rayRun, wave: w, score, kills, hp: Math.round(hp), armor: Math.round(armor), ammo, weapon, rocketUnlocked, pos: [posX, posY], dir: [dirX, dirY], plane: [planeX, planeY], pitch,
    pickups: ents.filter(e => !e.remove && (e.type === T_HEALTH || e.type === T_AMMO || e.type === T_ARMOR)).map(e => ({ t: e.type, x: e.x, y: e.y })), at: Date.now() };
}
function saveRay() {
  if (state !== ST_PLAY) return;
  try { localStorage.setItem('ra.save', JSON.stringify(waveActive && raySnap ? raySnap : buildRaySave(wave))); } catch (e) { /* storage unavailable */ }
}
function loadRaySave() {
  try { const sv = JSON.parse(localStorage.getItem('ra.save') || 'null'); if (sv && sv.v === 1) { clearRaySave(); return null; } return sv && sv.v === 2 && sv.wave >= 0 && Array.isArray(sv.pickups) ? sv : null; } catch (e) { return null; }
}
function clearRaySave() { try { localStorage.removeItem('ra.save'); } catch (e) { /* ignore */ } }
function requestNewRay() {
  const sv = loadRaySave();
  if (!sv) { startGame(); return; }
  document.getElementById('rcWarnMsg').textContent = 'You have a saved game (wave ' + (sv.wave + 1) + ', score ' + sv.score + '). Starting a new game will permanently erase it.';
  rcWarnOpen = true; syncBody();
}
function continueRay() {
  const sv = loadRaySave(); if (!sv) return;
  reset();
  wave = sv.wave; score = sv.score | 0; kills = sv.kills | 0; hp = Math.min(100, Math.max(1, sv.hp | 0)); armor = Math.min(100, Math.max(0, sv.armor | 0)); ammo = Math.min(99, Math.max(0, sv.ammo | 0));
  weapon = sv.weapon | 0; rocketUnlocked = !!sv.rocketUnlocked; posX = sv.pos[0]; posY = sv.pos[1]; dirX = sv.dir[0]; dirY = sv.dir[1]; planeX = sv.plane[0]; planeY = sv.plane[1]; pitch = sv.pitch || 0;
  rocketUnlocked = rocketUnlocked || wave >= 3; chainUnlocked = wave >= 5; if (weapon === 3 && !chainUnlocked) weapon = 0;
  { const m = Math.hypot(planeX, planeY) || 1; planeX *= PLANE / m; planeY *= PLANE / m; }
  ents = ents.filter(e => e.type === T_BARREL).concat(sv.pickups.map(p => newEnt(p.t, p.x, p.y))); computeFlow();
  waveActive = false; waveTimer = 2.5; banner = 'GAME RESTORED  ·  WAVE ' + (wave + 1) + ' NEXT'; bannerT = 2.5;
  rayRun = sv.run; raySnap = null; rcWarnOpen = false; state = ST_PLAY; paused = false; capture(true); syncBody();
}
const rcPanels = { start: document.getElementById('rcStart'), pause: document.getElementById('rcPause'), over: document.getElementById('rcOver'), warn: document.getElementById('rcWarn') };
function syncPanels() {
  const show = inHome ? null : rcWarnOpen ? 'warn' : state === ST_TITLE ? 'start' : state === ST_DEAD ? 'over' : paused ? 'pause' : null;
  for (const k in rcPanels) rcPanels[k].classList.toggle('show', k === show);
  if (show === 'start') {
    document.getElementById('rcStartBest').textContent = highScore ? 'Best score ' + highScore : '';
    const sv = loadRaySave(), cb = document.getElementById('rcContinue'); cb.style.display = sv ? '' : 'none';
    if (sv) cb.textContent = 'Continue · Wave ' + (sv.wave + 1);
    document.getElementById('rcSaveNote').textContent = sv ? 'Your run is saved automatically. Leaving mid-wave returns you to the start of that wave. A new game erases the save.' : '';
  }
  if (show === 'over') {
    document.getElementById('rcOverStats').textContent = 'Score ' + score + '   ·   Kills ' + kills + '   ·   Wave ' + wave;
    document.getElementById('rcOverBest').textContent = (score >= highScore && score > 0 ? 'New best! ' : 'Best ') + highScore;
  }
}
function syncBody() { document.body.classList.toggle('menu', state !== ST_PLAY || paused); syncPanels(); }

function spawnEnemy(x, y, kind) {
  const e = newEnt(T_ENEMY, x, y);
  e.kind = kind;
  e.hp = kind === 0 ? 5 : kind === 1 ? 14 : kind === 3 ? 8 : 60 + wave * 6;
  e.cd = 1 + rnd() * 2; e.strafeT = rnd() * 2; e.strafeDir = rnd() < .5 ? 1 : -1;
  ents.push(e);
}
function spawnWave() {
  raySnap = buildRaySave(wave);                                    // checkpoint just before the wave starts
  wave++;
  const n = Math.min(4 + wave * 2, 26);
  const brutes = wave >= 3 ? Math.min((wave - 1) >> 1, Math.floor(n / 3)) : 0, chargers = wave >= 4 ? Math.min(6, wave - 2) : 0;
  computeFlow();
  const boss = wave % 5 === 0, total = n + (boss ? 1 : 0);
  for (let i = 0; i < total; i++) {
    let sx = 1.5, sy = 1.5;
    for (let tries = 0; tries < 200; tries++) {
      const c = spawnPoints[Math.floor(rnd() * spawnPoints.length)], cx = c % MW, cy = (c / MW) | 0;
      if (Math.hypot(cx + .5 - posX, cy + .5 - posY) > 9 && flow[cy][cx] >= 0) { sx = cx + .5; sy = cy + .5; break; }
    }
    spawnEnemy(sx + (rnd() - .5) * .3, sy + (rnd() - .5) * .3, (boss && i === n) ? 2 : (i < brutes ? 1 : i < brutes + chargers ? 3 : 0));
  }
  waveActive = true;
  banner = boss ? 'BOSS WAVE ' + wave : 'WAVE ' + wave; bannerT = 2.5;
  if (wave === 3 && !rocketUnlocked) { rocketUnlocked = true; toast('ROCKET LAUNCHER UNLOCKED - ' + (touchMode ? 'TAP SWAP' : 'PRESS 3')); }
  if (wave === 5 && !chainUnlocked) { chainUnlocked = true; toast('CHAINGUN UNLOCKED - ' + (touchMode ? 'TAP SWAP' : 'PRESS 4')); }
  if (wave >= 4 && wave % 4 === 0 && !ents.some(e => e.type === T_QUAD)) {                // quad damage power-up
    for (let tries = 0; tries < 200; tries++) { const c = spawnPoints[Math.floor(rnd() * spawnPoints.length)], cx = c % MW, cy = (c / MW) | 0; if (Math.hypot(cx + .5 - posX, cy + .5 - posY) > 6 && flow[cy][cx] >= 0) { ents.push(newEnt(T_QUAD, cx + .5, cy + .5)); toast('QUAD DAMAGE HAS APPEARED SOMEWHERE IN THE ARENA'); break; } }
  }
  play(S.WAVE);
}
function toast(s) { toastMsg = s; toastT = 2.2; }
function saveScore() {
  if (score > highScore) { highScore = score; try { localStorage.setItem('raycastArenaHigh', String(score)); } catch (e) { /* ignore */ } }
}
function hurtPlayer(d) {
  const absorb = Math.min(armor, d * .5);
  armor -= absorb; d -= absorb;
  shake = Math.max(shake, .35);
  hp -= d; hurtFlash = Math.min(.6, hurtFlash + .35);
  play(S.HURT);
  if (hp <= 0) {
    hp = 0; state = ST_DEAD; mouseDown = false; touchFire = false;
    { const sv0 = loadRaySave(); if (sv0 && sv0.run === rayRun) clearRaySave(); }
    if (document.pointerLockElement) document.exitPointerLock();
    saveScore(); syncBody();
  }
}
function selectWeapon(w) {
  if (w === 2 && !rocketUnlocked) { toast('ROCKET LAUNCHER UNLOCKS ON WAVE 3'); return; }
  if (w === 3 && !chainUnlocked) { toast('CHAINGUN UNLOCKS ON WAVE 5'); return; }
  weapon = w;
}
function cycleWeapon(d) { const av = [0, 1].concat(rocketUnlocked ? [2] : [], chainUnlocked ? [3] : []); const i = Math.max(0, av.indexOf(weapon)); weapon = av[((i + d) % av.length + av.length) % av.length]; }
const dmgMul = () => quadT > 0 ? 2 : 1;
function addParts(x, y, kind, n) { for (let i = 0; i < n; i++) { const p = newEnt(T_PART, x, y); p.kind = kind; p.life = .25 + rnd() * .3; p.vx = (rnd() - .5) * 3; p.vy = (rnd() - .5) * 3; pending.push(p); } }
function hitBarrel(b, d) { if (b.remove) return; b.hp -= d; if (b.hp <= 0 && !b.fuse) b.fuse = .12; }

function explode(x, y) {
  const R = 2.4;
  for (const e of ents) {
    if (e.type === T_BARREL) { if (Math.hypot(e.x - x, e.y - y) < R) hitBarrel(e, 99); continue; }
    if (e.type !== T_ENEMY || e.dead) continue;
    const d = Math.hypot(e.x - x, e.y - y);
    if (d < R) damageEnemy(e, (14 * (1 - d / R) + 3) * dmgMul());
  }
  const dp = Math.hypot(posX - x, posY - y);
  if (dp < R) hurtPlayer(26 * (1 - dp / R) + 2);
  const ex = newEnt(T_EXPLOSION, x, y); ex.life = .45; pending.push(ex);
  shake = Math.max(shake, .6);
  play(S.BOOM);
}
function shoot(angle, dmg) {
  const c = Math.cos(angle), s = Math.sin(angle);
  const rx = dirX * c - dirY * s, ry = dirX * s + dirY * c;
  const wall = cast(posX, posY, rx, ry);
  let best = null, bestAlong = wall;
  for (const e of ents) {
    if (!((e.type === T_ENEMY && !e.dead) || (e.type === T_BARREL && !e.remove))) continue;
    const ex = e.x - posX, ey = e.y - posY, along = ex * rx + ey * ry;
    if (along <= .1 || along >= bestAlong) continue;
    if (Math.abs(ex * ry - ey * rx) < (e.type === T_BARREL ? .3 : e.kind === 2 ? .55 : .33)) { best = e; bestAlong = along; }
  }
  if (best && best.type === T_BARREL) { hitBarrel(best, dmg); addParts(best.x - rx * .2, best.y - ry * .2, 1, 2); }
  else if (best) { damageEnemy(best, dmg * dmgMul()); addParts(best.x - rx * .25, best.y - ry * .25, 0, 3); }
  else if (rnd() < .5) addParts(posX + rx * (wall - .08), posY + ry * (wall - .08), 1, 2);
}
function damageEnemy(e, dmg) {
  e.hp -= dmg; e.pain = .15; hitMarker = .15;
  if (e.hp <= 0 && !e.dead) {
    e.dead = true; e.deathT = 0; kills++;
    if (comboT > 0) mult = Math.min(5, mult + 1); else mult = 1;
    comboT = 3.5;
    score += [100, 300, 1000, 200][e.kind] * mult;
    play(S.DIE);
    const r = rnd();
    if (e.kind === 2) {
      pending.push(newEnt(T_HEALTH, e.x - .4, e.y)); pending.push(newEnt(T_AMMO, e.x + .4, e.y)); pending.push(newEnt(T_ARMOR, e.x, e.y + .4));
    } else if (r < .15) pending.push(newEnt(T_HEALTH, e.x, e.y));
    else if (r < .45) pending.push(newEnt(T_AMMO, e.x, e.y));
    else if (r < .55) pending.push(newEnt(T_ARMOR, e.x, e.y));
  }
}
function fire() {
  if (ammo < (weapon === 2 ? 3 : 1)) { play(S.EMPTY); cooldown = .3; return; }
  if (weapon === 0) {
    ammo--; cooldown = .28; flash = .07; recoil = 1;
    shoot((rnd() - .5) * .01, 2.0); play(S.PISTOL);
  } else if (weapon === 1) {
    ammo -= Math.min(2, ammo); cooldown = .85; flash = .11; recoil = 1.6; shake = Math.max(shake, .15);
    for (let i = 0; i < 9; i++) shoot((rnd() - .5) * .2, 1.0);
    play(S.SHOTGUN);
  } else if (weapon === 3) {
    ammo--; cooldown = .085; flash = .05; recoil = .45; shake = Math.max(shake, .05);
    shoot((rnd() - .5) * .05, 1.3); play(S.PISTOL);
  } else {
    ammo -= 3; cooldown = 1.0; flash = .1; recoil = 2.2;
    const r = newEnt(T_ROCKET, posX + dirX * .35, posY + dirY * .35);
    r.vx = dirX * 10; r.vy = dirY * 10; r.life = 4; ents.push(r);
    play(S.ROCKET);
  }
}
function enemyShoot(e) {
  const a = Math.atan2(posY - e.y, posX - e.x), n = e.kind === 0 ? 1 : e.kind === 1 ? 3 : 5;
  for (let i = 0; i < n; i++) {
    const aa = a + (i - (n - 1) / 2) * .2 + (rnd() - .5) * .06;
    const f = newEnt(T_FIREBALL, e.x, e.y);
    const sp = e.kind === 0 ? 5 : e.kind === 1 ? 6 : 5.5;
    f.vx = Math.cos(aa) * sp; f.vy = Math.sin(aa) * sp; f.kind = e.kind; f.life = 6;
    pending.push(f);
  }
  play(S.FIRE);
}

function update(dt) {
  time += dt;
  if (bannerT > 0) bannerT -= dt;
  if (toastT > 0) toastT -= dt;
  shake = Math.max(0, shake - dt * 2);
  if (state !== ST_PLAY || paused) return;

  // ---- movement (keyboard + touch joystick)
  let fwd = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0) + joyY;
  let str = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0) + joyX;
  let mx = dirX * fwd - dirY * str, my = dirY * fwd + dirX * str;
  const len = Math.hypot(mx, my), moving = len > .01;
  if (moving) {
    const joyMag = Math.hypot(joyX, joyY);
    const run = keys.ShiftLeft || keys.ShiftRight || joyMag > .92;
    const sp = (run ? 5.2 : 3.4) * dt * Math.min(1, len) / len;
    const nx = posX + mx * sp, ny = posY + my * sp;
    if (!blocked(nx, posY, .25)) posX = nx;
    if (!blocked(posX, ny, .25)) posY = ny;
    bobT += dt * (run ? 13 : 9);
  }
  moveAmt += ((moving ? 1 : 0) - moveAmt) * Math.min(1, dt * 8);
  const turn = (keys.ArrowRight ? 1 : 0) - (keys.ArrowLeft ? 1 : 0);
  if (turn) rotate(turn * 2.4 * dt);
  const look = (keys.ArrowUp ? 1 : 0) - (keys.ArrowDown ? 1 : 0);
  if (look) addPitch(look * 220 * dt);
  if (comboT > 0) { comboT -= dt; if (comboT <= 0) mult = 1; }
  if (quadT > 0) quadT -= dt;

  // ---- weapon
  cooldown -= dt; flash -= dt; hitMarker -= dt;
  recoil = Math.max(0, recoil - dt * 6);
  hurtFlash = Math.max(0, hurtFlash - dt);
  pickFlash = Math.max(0, pickFlash - dt);
  if ((mouseDown || touchFire || keys.Space) && cooldown <= 0) fire();

  flowT -= dt;
  if (flowT <= 0) { computeFlow(); flowT = .2; }

  // ---- entities
  for (const e of ents) {
    switch (e.type) {
      case T_ENEMY: updateEnemy(e, dt); break;
      case T_FIREBALL:
        e.x += e.vx * dt; e.y += e.vy * dt; e.life -= dt;
        if (isWall(e.x, e.y) || e.life <= 0) e.remove = true;
        else if (Math.hypot(e.x - posX, e.y - posY) < .4) { hurtPlayer(e.kind === 0 ? 8 : e.kind === 1 ? 12 : 15); e.remove = true; }
        break;
      case T_ROCKET: {
        e.x += e.vx * dt; e.y += e.vy * dt; e.life -= dt;
        let hit = isWall(e.x, e.y) || e.life <= 0;
        if (!hit) for (const o of ents) if (((o.type === T_ENEMY && !o.dead) || o.type === T_BARREL) && Math.hypot(o.x - e.x, o.y - e.y) < (o.type === T_BARREL ? .35 : o.kind === 2 ? .6 : .4)) { hit = true; break; }
        if (hit) { e.remove = true; explode(e.x - e.vx * dt, e.y - e.vy * dt); }
        break;
      }
      case T_EXPLOSION: e.life -= dt; if (e.life <= 0) e.remove = true; break;
      case T_PART: e.x += e.vx * dt; e.y += e.vy * dt; e.vx *= .9; e.vy *= .9; e.life -= dt; if (e.life <= 0) e.remove = true; break;
      case T_BARREL: if (e.fuse > 0) { e.fuse -= dt; if (e.fuse <= 0) { e.remove = true; explode(e.x, e.y); } } break;
      case T_QUAD: if (Math.hypot(e.x - posX, e.y - posY) < .6) { quadT = 12; e.remove = true; pickFlash = .4; banner = 'QUAD DAMAGE!'; bannerT = 2; play(S.PICKUP); } break;
      case T_ARMOR:
        if (armor < 100 && Math.hypot(e.x - posX, e.y - posY) < .6) { armor = Math.min(100, armor + 50); e.remove = true; pickFlash = .3; play(S.PICKUP); }
        break;
      case T_HEALTH:
        if (hp < 100 && Math.hypot(e.x - posX, e.y - posY) < .6) { hp = Math.min(100, hp + 25); e.remove = true; pickFlash = .3; play(S.PICKUP); }
        break;
      case T_AMMO:
        if (ammo < 99 && Math.hypot(e.x - posX, e.y - posY) < .6) { ammo = Math.min(99, ammo + 16); e.remove = true; pickFlash = .3; play(S.PICKUP); }
        break;
    }
  }
  ents = ents.filter(e => !e.remove);
  if (pending.length) { ents.push(...pending); pending = []; }

  // ---- waves
  let alive = 0;
  for (const e of ents) if (e.type === T_ENEMY && !e.dead) alive++;
  if (waveActive && alive === 0) {
    waveActive = false; waveTimer = 3.5;
    hp = Math.min(100, hp + 15); ammo = Math.min(99, ammo + 12); score += wave * 150;
    for (const [bx, by] of barrelSpots) if (!ents.some(o => o.type === T_BARREL && Math.hypot(o.x - bx, o.y - by) < .2) && Math.hypot(posX - bx, posY - by) > 1) { const b = newEnt(T_BARREL, bx, by); b.hp = 3; pending.push(b); }
    banner = 'WAVE ' + wave + ' CLEARED'; bannerT = 2.5;
  }
  if (!waveActive) { waveTimer -= dt; if (waveTimer <= 0) spawnWave(); }
}

function updateEnemy(e, dt) {
  if (e.dead) { e.deathT += dt; if (e.deathT > 30) e.remove = true; return; }
  e.pain -= dt;
  const dx = posX - e.x, dy = posY - e.y, d = Math.hypot(dx, dy);
  const sees = d < 16 && lineOfSight(e.x, e.y, posX, posY);
  const speed = e.kind === 0 ? 1.7 : e.kind === 1 ? 1.2 : e.kind === 3 ? 3.1 : .9;

  if (e.windup > 0) {
    e.windup -= dt;
    if (e.windup <= 0) {
      if (sees) enemyShoot(e);
      e.cd = (e.kind === 0 ? 1.6 : e.kind === 1 ? 2.2 : 1.8) + rnd() * 1.4;
    }
    return;
  }
  e.cd -= dt;
  const ux = dx / (d + 1e-9), uy = dy / (d + 1e-9);
  let mvx = 0, mvy = 0;
  if (e.kind === 3 && sees) { mvx = ux; mvy = uy; }                               // chargers run straight at you
  else if (sees && d < 6) {
    e.strafeT -= dt;
    if (e.strafeT <= 0) { e.strafeT = .8 + rnd() * 1.8; e.strafeDir = -e.strafeDir; }
    mvx = -uy * e.strafeDir * .7; mvy = ux * e.strafeDir * .7;
    if (d < 2.5) { mvx -= ux * .8; mvy -= uy * .8; }
    else if (d > 4.5) { mvx += ux * .6; mvy += uy * .6; }
  } else if (sees && d > 1) { mvx = ux; mvy = uy; }
  else if (!sees) {
    const cx = Math.floor(e.x), cy = Math.floor(e.y);
    if (cx >= 0 && cy >= 0 && cx < MW && cy < MH && flow[cy][cx] > 0) {
      let best = flow[cy][cx], bx = cx, by = cy;
      const ox = [1, -1, 0, 0], oy = [0, 0, 1, -1];
      for (let i = 0; i < 4; i++) {
        const nx = cx + ox[i], ny = cy + oy[i];
        if (nx < 0 || ny < 0 || nx >= MW || ny >= MH) continue;
        if (flow[ny][nx] >= 0 && flow[ny][nx] < best) { best = flow[ny][nx]; bx = nx; by = ny; }
      }
      const tx = bx + .5 - e.x, ty = by + .5 - e.y, tl = Math.hypot(tx, ty) + 1e-9;
      mvx = tx / tl; mvy = ty / tl;
    }
  }
  for (const o of ents) {
    if (o === e || o.type !== T_ENEMY || o.dead) continue;
    const sx = e.x - o.x, sy = e.y - o.y, sd = Math.hypot(sx, sy);
    if (sd < .7 && sd > 1e-6) { mvx += sx / sd * .8; mvy += sy / sd * .8; }
  }
  const nx = e.x + mvx * speed * dt, ny = e.y + mvy * speed * dt, rad = e.kind === 2 ? .4 : .28;
  if (!blocked(nx, e.y, rad)) e.x = nx;
  if (!blocked(e.x, ny, rad)) e.y = ny;

  if (sees && e.cd <= 0 && d < 13 && e.kind !== 3) e.windup = .4;
  if (d < .95) { e.cd -= dt; if (e.cd <= 0) { hurtPlayer(e.kind === 3 ? 14 : 10); e.cd = e.kind === 3 ? .8 : 1; } }
}

// ------------------------------------------------------------------ 3D rendering
function horizon() { return (H / 2 + pitch) | 0; }

function gatherLights() {                                                          // dynamic lights: muzzle flash, explosions, rockets, fireballs, power-ups
  lights = [];
  if (flash > 0) lights.push({ x: posX + dirX * .7, y: posY + dirY * .7, r: 255, g: 200, b: 120, I: 2.4 * Math.min(1, flash / .05) });
  for (const e of ents) {
    if (e.type === T_EXPLOSION) lights.push({ x: e.x, y: e.y, r: 255, g: 150, b: 60, I: 5 * Math.max(0, e.life) / .45 });
    else if (e.type === T_ROCKET) lights.push({ x: e.x, y: e.y, r: 255, g: 170, b: 80, I: 1.3 });
    else if (e.type === T_FIREBALL) lights.push({ x: e.x, y: e.y, r: 255, g: 110, b: 40, I: 1 });
    else if (e.type === T_QUAD) lights.push({ x: e.x, y: e.y, r: 170, g: 90, b: 255, I: 1.4 });
  }
  if (lights.length > 6) { lights.sort((a, b) => ((a.x - posX) ** 2 + (a.y - posY) ** 2) - ((b.x - posX) ** 2 + (b.y - posY) ** 2)); lights.length = 6; }
}
const LA = [0, 0, 0];
function lightAt(x, y) {
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < lights.length; i++) { const L = lights[i], d2 = (x - L.x) * (x - L.x) + (y - L.y) * (y - L.y); if (d2 > 49) continue; const k = L.I / (1 + d2 * 1.4); r += L.r * k; g += L.g * k; b += L.b * k; }
  LA[0] = r; LA[1] = g; LA[2] = b; return LA;
}
function renderScene() {
  const hz = horizon(); gatherLights();
  const rx0 = dirX - planeX, ry0 = dirY - planeY, rx1 = dirX + planeX, ry1 = dirY + planeY, hasL = lights.length > 0;
  px.fill(0xFF000000);
  for (let y = 0; y < H; y++) {
    if (y === hz) continue;
    const isFloor = y > hz, rowDist = (H / 2) / Math.abs(y - hz);
    let fx = posX + rowDist * rx0, fy = posY + rowDist * ry0;
    const sx = rowDist * (rx1 - rx0) / W, sy = rowDist * (ry1 - ry0) / W, l = light(rowDist), f = fogOf(rowDist), row = y * W;
    let lr = l, lg = l, lb = l;
    for (let x = 0; x < W; x++) {
      const tx = (fx * TEX | 0) & 63, ty = (fy * TEX | 0) & 63;
      let c;
      if (isFloor) c = (((Math.floor(fx) + Math.floor(fy)) & 1) === 0 ? FLOOR_A : FLOOR_B)[ty * TEX + tx];
      else c = CEIL[ty * TEX + tx];
      if (hasL && (x & 3) === 0) { const a = lightAt(fx, fy); lr = l + a[0]; lg = l + a[1]; lb = l + a[2]; }
      px[row + x] = lit(c, lr, lg, lb, f);
      fx += sx; fy += sy;
    }
  }
  for (let x = 0; x < W; x++) {
    const camX = 2 * x / W - 1, rdx = dirX + planeX * camX, rdy = dirY + planeY * camX;
    const t = Math.max(.05, cast(posX, posY, rdx, rdy));
    zBuf[x] = t;
    const side = hitSide, id = hitId, tex = WALL[id] || WALL[1];
    const lineH = (H / t) | 0, start = (-lineH / 2 + hz) | 0, end = (lineH / 2 + hz) | 0;
    let wx = side === 0 ? posY + t * rdy : posX + t * rdx;
    wx -= Math.floor(wx);
    let tx = (wx * TEX) | 0;
    if ((side === 0 && rdx > 0) || (side === 1 && rdy < 0)) tx = TEX - 1 - tx;
    let l = light(t); if (side === 1) l = l * 3 >> 2;
    if (id === 7) l = Math.max(l, 220);                                              // glowing panels light themselves
    const f = id === 7 ? fogOf(t) >> 1 : fogOf(t);
    let ar = 0, ag = 0, ab = 0;
    if (hasL) { const a = lightAt(posX + t * rdx - rdx * .02, posY + t * rdy - rdy * .02); ar = a[0]; ag = a[1]; ab = a[2]; }
    const step = TEX / lineH, y0 = Math.max(0, start), y1 = Math.min(H - 1, end);
    let tp = (y0 - start) * step;
    for (let y = y0; y <= y1; y++) {
      let ty = tp | 0; if (ty > 63) ty = 63; tp += step;
      const ao = ty < 3 ? 150 : ty > 60 ? 170 : 256, k = l * ao >> 8;               // soft contact shadow where walls meet floor and ceiling
      px[y * W + x] = lit(tex[ty * TEX + tx], k + ar, k + ag, k + ab, f);
    }
  }
  renderSprites(hz);
}

function renderSprites(half) {
  const vis = ents.slice().sort((a, b) =>
    ((b.x - posX) ** 2 + (b.y - posY) ** 2) - ((a.x - posX) ** 2 + (a.y - posY) ** 2));
  const inv = 1 / (planeX * dirY - dirX * planeY);
  for (const e of vis) {
    const sx = e.x - posX, sy = e.y - posY;
    const tx = inv * (dirY * sx - dirX * sy), ty = inv * (-planeY * sx + planeX * sy);
    if (ty < .15) continue;
    let spr, scale = 1, floating = false, fullbright = false, additive = false;
    switch (e.type) {
      case T_ENEMY: spr = SPR_E[e.kind][e.dead ? 2 : (e.windup > 0 || (e.kind === 3 && Math.hypot(e.x - posX, e.y - posY) < 1.6)) ? 1 : 0]; scale = e.kind === 0 ? .95 : e.kind === 1 ? 1.05 : e.kind === 3 ? .85 : 1.5; break;
      case T_BARREL: spr = SPR_BARREL; scale = .55; break;
      case T_QUAD: spr = SPR_QUAD; scale = .4; floating = fullbright = true; break;
      case T_PART: spr = SPR_PART[e.kind]; scale = .07; floating = fullbright = true; break;
      case T_HEALTH: spr = SPR_HEALTH; scale = .35; break;
      case T_AMMO: spr = SPR_AMMO; scale = .35; break;
      case T_ARMOR: spr = SPR_ARMOR; scale = .4; break;
      case T_ROCKET: spr = SPR_ROCKET; scale = .28; floating = fullbright = true; break;
      case T_EXPLOSION: spr = SPR_EXPLOSION; floating = fullbright = additive = true; scale = .6 + 1.6 * (1 - e.life / .45); break;
      default: spr = SPR_FIREBALL; scale = .32; floating = fullbright = true;
    }
    const screenX = (W / 2 * (1 + tx / ty)) | 0;
    const sprH = Math.abs((H / ty * scale) | 0), sprW = sprH;
    if (sprH < 1) continue;
    const vMove = floating ? 0 : (((1 - scale) / 2 * (H / ty)) | 0);
    const top = (-sprH / 2 + half + vMove) | 0, left = (-sprW / 2 + screenX) | 0;
    const l = additive ? (256 * Math.max(0, e.life) / .45) | 0 : fullbright ? 256 : light(ty), fs = fullbright ? 0 : fogOf(ty);
    let sr = l, sg = l, sb = l; if (!fullbright && lights.length) { const a = lightAt(e.x, e.y); sr += a[0]; sg += a[1]; sb += a[2]; }
    const boost = (e.type === T_ENEMY && e.pain > 0 && !e.dead) ? 90 : 0;
    const xs = Math.max(0, left), xe = Math.min(W - 1, left + sprW - 1);
    const ys = Math.max(0, top), ye = Math.min(H - 1, top + sprH - 1);
    for (let x = xs; x <= xe; x++) {
      if (ty >= zBuf[x]) continue;
      let sxT = ((x - left) * TEX / sprW) | 0; if (sxT > 63) sxT = 63;
      for (let y = ys; y <= ye; y++) {
        let syT = ((y - top) * TEX / sprH) | 0; if (syT > 63) syT = 63;
        const c = spr[syT * TEX + sxT], al = c >>> 24;
        if (al < (additive ? 8 : 128)) continue;
        let col = additive ? shade(c, l * al >> 8) : lit(c, sr, sg, sb, fs);
        if (additive) {
          const o = px[y * W + x];
          px[y * W + x] = (255 << 24) | (Math.min(255, ((o >> 16) & 255) + ((col >> 16) & 255)) << 16) |
            (Math.min(255, ((o >> 8) & 255) + ((col >> 8) & 255)) << 8) | Math.min(255, (o & 255) + (col & 255));
          continue;
        }
        if (boost) {
          col = (255 << 24) | (Math.min(255, ((col >> 16) & 255) + boost) << 16) |
            (Math.min(255, ((col >> 8) & 255) + boost) << 8) | Math.min(255, (col & 255) + boost);
        }
        px[y * W + x] = col;
      }
    }
  }
}

// ------------------------------------------------------------------ weapon / HUD
function box(cx, by, u, color, x, y, w, h) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.floor(cx + x * u), Math.floor(by + y * u), Math.ceil(w * u), Math.ceil(h * u));
}
function poly(cx, by, u, color, ...p) {
  ctx.fillStyle = color; ctx.beginPath();
  for (let i = 0; i < p.length; i += 2) { const X = cx + p[i] * u, Y = by + p[i + 1] * u; i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); }
  ctx.closePath(); ctx.fill();
}
function drawGun(pw, ph) {
  const u = ph / 400;
  const cx = Math.floor(pw / 2 + Math.cos(bobT) * 14 * u * moveAmt);
  const by = Math.floor(ph + (Math.abs(Math.sin(bobT)) * 14 * moveAmt - recoil * 34 + 14) * u);
  const skin = '#d6a07a', skinD = '#aa7656', sleeve = '#374b37';
  if (weapon === 0) {
    poly(cx, by, u, sleeve, -70, 0, -52, -70, 64, -70, 82, 0);
    poly(cx, by, u, skin, -48, -60, -30, -130, 36, -130, 56, -60);
    box(cx, by, u, '#342418', -20, -170, 40, 80);
    box(cx, by, u, skinD, 12, -150, 22, 60);
    box(cx, by, u, '#585a62', -24, -270, 48, 120);
    box(cx, by, u, '#828690', -24, -270, 48, 8);
    box(cx, by, u, '#303238', -11, -286, 22, 20);
    box(cx, by, u, '#1e1e22', -3, -296, 6, 10);
  } else if (weapon === 1) {
    poly(cx, by, u, sleeve, -90, 0, -70, -60, 80, -60, 100, 0);
    box(cx, by, u, '#6e4828', -30, -120, 60, 130);
    box(cx, by, u, '#404248', -16, -340, 32, 250);
    box(cx, by, u, '#64686f', -16, -340, 6, 250);
    box(cx, by, u, '#282a2e', -26, -170, 52, 74);
    box(cx, by, u, '#78502c', -24, -260, 48, 80);
    box(cx, by, u, skin, -36, -236, 72, 34);
    box(cx, by, u, skinD, -36, -210, 72, 6);
    box(cx, by, u, '#141416', -8, -346, 16, 10);
  } else if (weapon === 3) {
    poly(cx, by, u, sleeve, -100, 0, -78, -60, 88, -60, 110, 0);
    box(cx, by, u, '#34363c', -46, -210, 92, 160); box(cx, by, u, '#50545c', -46, -210, 8, 160);
    const spin = time * (cooldown > -.2 ? 38 : 4);
    for (let i = 0; i < 3; i++) { const o = Math.sin(spin + i * 2.094) * 15, dk = Math.cos(spin + i * 2.094) > 0; box(cx, by, u, dk ? '#6a6e78' : '#45484f', o - 6, -350, 12, 150); }
    box(cx, by, u, '#1e2026', -32, -356, 64, 14); box(cx, by, u, '#1e2026', -32, -268, 64, 12);
    box(cx, by, u, skin, -52, -150, 104, 36); box(cx, by, u, skinD, -52, -126, 104, 6);
  } else {
    poly(cx, by, u, sleeve, -110, 0, -85, -60, 95, -60, 120, 0);
    box(cx, by, u, '#4a5c3c', -40, -350, 80, 300);
    box(cx, by, u, '#748a62', -40, -350, 10, 300);
    box(cx, by, u, '#34402a', -40, -350, 80, 14);
    box(cx, by, u, '#34402a', -40, -200, 80, 10);
    box(cx, by, u, '#1e1e20', -46, -366, 92, 20);
    box(cx, by, u, '#141416', -30, -362, 60, 8);
    box(cx, by, u, '#28282c', -12, -120, 24, 70);
    box(cx, by, u, skin, -46, -176, 92, 40);
    box(cx, by, u, skinD, -46, -150, 92, 6);
  }
  if (flash > 0) {
    const fy = weapon === 0 ? 296 : weapon === 1 ? 350 : weapon === 3 ? 356 : 366, r = (weapon === 0 ? 70 : weapon === 1 ? 120 : weapon === 3 ? 85 : 130) * u;
    const X = cx, Y = by - fy * u, g = ctx.createRadialGradient(X, Y, 0, X, Y, r);
    g.addColorStop(0, 'rgba(255,255,220,.94)'); g.addColorStop(.4, 'rgba(255,190,60,.7)'); g.addColorStop(1, 'rgba(255,120,0,0)');
    ctx.fillStyle = g; ctx.fillRect(X - r, Y - r, r * 2, r * 2);
  }
}

function centered(text, pw, y, color, off) {
  ctx.fillStyle = color; ctx.textAlign = 'center';
  ctx.fillText(text, pw / 2 + off, y + off); ctx.textAlign = 'left';
}
const MONO = 'ui-monospace, Menlo, Consolas, "Courier New", monospace', SANS = '-apple-system, "Segoe UI", Helvetica, Arial, sans-serif';

function rrPath(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2); ctx.beginPath(); ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function drawHud(pw, ph) {
  const u = ph / 400;
  if (hurtFlash > 0) { ctx.fillStyle = `rgba(200,0,0,${Math.min(.59, hurtFlash * 1.0)})`; ctx.fillRect(0, 0, pw, ph); }
  if (pickFlash > 0) { ctx.fillStyle = `rgba(80,255,120,${Math.min(.31, pickFlash * .78)})`; ctx.fillRect(0, 0, pw, ph); }
  if (hp > 0 && hp < 30 && state === ST_PLAY) { ctx.fillStyle = `rgba(160,0,0,${Math.max(0, (40 + 30 * Math.sin(time * 6)) / 255)})`; ctx.fillRect(0, 0, pw, ph); }

  drawGun(pw, ph);

  // crosshair
  const cx = pw / 2, cy = ph / 2, cs = 7 * u, gap = 3 * u;
  ctx.lineWidth = Math.max(1, 0.8 * u);
  ctx.strokeStyle = hitMarker > 0 ? '#ff3c3c' : 'rgba(255,255,255,.8)';
  ctx.beginPath();
  ctx.moveTo(cx - cs - gap, cy); ctx.lineTo(cx - gap, cy); ctx.moveTo(cx + gap, cy); ctx.lineTo(cx + cs + gap, cy);
  ctx.moveTo(cx, cy - cs - gap); ctx.lineTo(cx, cy - gap); ctx.moveTo(cx, cy + gap); ctx.lineTo(cx, cy + cs + gap);
  ctx.stroke();

  // bottom bar (same navy-glass look and palette as the other games)
  const bh = 44 * u;
  ctx.fillStyle = 'rgba(8,14,36,.80)'; ctx.fillRect(0, ph - bh, pw, bh);
  ctx.fillStyle = 'rgba(143,208,255,.35)'; ctx.fillRect(0, ph - bh, pw, Math.max(1, u));
  ctx.font = `bold ${Math.round(13 * u)}px ${SANS}`; ctx.textBaseline = 'alphabetic';
  const r1 = ph - 28 * u, r2 = ph - 9 * u, bx = 84 * u, bw = 110 * u, bhh = 10 * u, by1 = 2 * u;
  const bar = (y, frac, col) => {
    rrPath(bx, y - bhh + by1, bw, bhh, bhh / 2); ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fill();
    if (frac > 0) { rrPath(bx, y - bhh + by1, Math.max(bhh, bw * Math.min(1, frac)), bhh, bhh / 2); ctx.fillStyle = col; ctx.fill(); }
  };
  ctx.fillStyle = '#9db4e8'; ctx.fillText('HEALTH', 10 * u, r1);
  bar(r1, hp / 100, hp > 30 ? '#4ade80' : '#ef4444');
  ctx.fillStyle = '#fff'; ctx.fillText(String(Math.ceil(hp)), bx + bw + 8 * u, r1);
  ctx.fillStyle = '#9db4e8'; ctx.fillText('ARMOR', 10 * u, r2);
  bar(r2, armor / 100, '#60a5fa');
  ctx.fillStyle = '#fff'; ctx.fillText(String(Math.ceil(armor)), bx + bw + 8 * u, r2);

  ctx.fillStyle = ammo <= 5 ? '#ff8a8a' : '#ffe27a'; ctx.fillText('AMMO ' + ammo, 250 * u, r1);
  ctx.fillStyle = '#fff'; ctx.fillText(['[1] PISTOL', '[2] SHOTGUN', '[3] ROCKETS', '[4] CHAINGUN'][weapon], 250 * u, r2);
  if (quadT > 0) { ctx.fillStyle = '#d9a6ff'; ctx.fillText('QUAD ' + Math.ceil(quadT) + 's', 385 * u, mult > 1 && comboT > 0 ? r2 + 0 : r1); }
  if (mult > 1 && comboT > 0) {
    ctx.fillStyle = '#ff9a3c'; ctx.fillText('COMBO x' + mult, 385 * u, r1);
    rrPath(385 * u, r2 - 8 * u, Math.max(4 * u, 80 * u * Math.min(1, comboT / 3.5)), 4 * u, 2 * u); ctx.fill();
  }
  ctx.fillStyle = '#fff'; ctx.textAlign = 'right';
  ctx.fillText('SCORE ' + score, pw - 10 * u, r1);
  ctx.fillStyle = '#9db4e8'; ctx.fillText('WAVE ' + Math.max(wave, 1) + '  ·  KILLS ' + kills, pw - 10 * u, r2);
  ctx.textAlign = 'left';
  if (showFps) { ctx.fillStyle = '#6ee7a8'; ctx.fillText('FPS ' + Math.round(fps), 8 * u + (touchMode ? 60 * u : 0), 16 * u); }

  // minimap: a window around the player
  const VIEW = 19, half = 9, cell = Math.max(3, Math.floor(5 * u)), msz = VIEW * cell, mx0 = pw - msz - 8 * u, my0 = 8 * u, gx0 = Math.floor(posX) - half, gy0 = Math.floor(posY) - half;
  rrPath(mx0 - 3 * u, my0 - 3 * u, msz + 6 * u, msz + 6 * u, 6 * u); ctx.fillStyle = 'rgba(8,14,36,.78)'; ctx.fill();
  ctx.strokeStyle = 'rgba(143,208,255,.4)'; ctx.lineWidth = Math.max(1, u); ctx.stroke();
  const wc = [null, '#aa503c', '#8c8c8c', '#506496', '#28b4aa', '#c8a028', '#966432', '#50e6ff'];
  for (let y = 0; y < VIEW; y++) for (let x = 0; x < VIEW; x++) {
    const gx = gx0 + x, gy = gy0 + y; if (gx < 0 || gy < 0 || gx >= MW || gy >= MH) continue;
    if (grid[gy][gx]) { ctx.fillStyle = wc[grid[gy][gx]]; ctx.fillRect(mx0 + x * cell, my0 + y * cell, cell, cell); }
  }
  ctx.save(); ctx.beginPath(); ctx.rect(mx0, my0, msz, msz); ctx.clip();
  for (const e of ents) {
    if ((e.type === T_ENEMY && e.dead) || e.type === T_EXPLOSION || e.type === T_PART) continue;
    ctx.fillStyle = e.type === T_ENEMY ? (e.kind === 3 ? '#ff8a1e' : '#f00') : e.type === T_HEALTH ? '#fff' : e.type === T_AMMO ? '#ff0' : e.type === T_ARMOR ? '#0ff' : e.type === T_BARREL ? '#b33' : e.type === T_QUAD ? '#c8f' : '#fa0';
    const s2 = (e.type === T_FIREBALL || e.type === T_ROCKET) ? Math.max(2, cell / 2) : Math.max(3, cell - 1);
    ctx.fillRect(mx0 + (e.x - gx0) * cell - s2 / 2, my0 + (e.y - gy0) * cell - s2 / 2, s2, s2);
  }
  ctx.restore();
  const pxm = mx0 + (posX - gx0) * cell, pym = my0 + (posY - gy0) * cell;
  ctx.fillStyle = ctx.strokeStyle = '#34d399'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(pxm, pym, 3, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.moveTo(pxm, pym); ctx.lineTo(pxm + dirX * cell * 2.5, pym + dirY * cell * 2.5); ctx.stroke();

  if (bannerT > 0 && state === ST_PLAY && !paused) {
    ctx.font = `bold ${Math.round(40 * u)}px ${SANS}`;
    const a = Math.min(1, bannerT);
    centered(banner, pw, 110 * u, `rgba(0,0,0,${a / 2})`, 3);
    centered(banner, pw, 110 * u, `rgba(255,210,70,${a})`, 0);
  }
  if (toastT > 0 && state === ST_PLAY && !paused) {
    ctx.font = `bold ${Math.round(16 * u)}px ${SANS}`;
    centered(toastMsg, pw, 320 * u, 'rgba(0,0,0,.8)', 2);
    centered(toastMsg, pw, 320 * u, `rgba(255,255,255,${Math.min(1, toastT)})`, 0);
  }
}

function paint() {
  renderScene();
  fctx.putImageData(img, 0, 0);
  const pw = cvs.width, ph = cvs.height;
  ctx.imageSmoothingEnabled = false;
  if (shake > 0) {
    const m = 10 * ph / 400, ox = (rnd() - .5) * shake * m * 2, oy = (rnd() - .5) * shake * m * 2;
    ctx.drawImage(frameCv, ox - m, oy - m, pw + 2 * m, ph + 2 * m);
  } else ctx.drawImage(frameCv, 0, 0, pw, ph);
  const vg = ctx.createRadialGradient(pw / 2, ph / 2, ph * .35, pw / 2, ph / 2, Math.hypot(pw, ph) * .62);   // vignette
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,10,.55)'); ctx.fillStyle = vg; ctx.fillRect(0, 0, pw, ph);
  if (quadT > 0) { ctx.fillStyle = 'rgba(150,60,255,' + (.10 + .05 * Math.sin(time * 8)) + ')'; ctx.fillRect(0, 0, pw, ph); }
  drawHud(pw, ph);

}

// ------------------------------------------------------------------ layout
function resize() {
  if (!document.body.classList.contains('ray')) { cvs.width = cvs.height = 1; return; }      // not being played: hold no screen-sized picture in memory
  const vw = window.innerWidth, vh = window.innerHeight, aw = vw, ah = vw / vh < 1.15 ? Math.min(vh, vw / 1.15) : vh;   // fill the screen (portrait phones get a rotate hint)
  setRes(aw / ah);
  cvs.style.width = aw + 'px'; cvs.style.height = ah + 'px';
  let dpr = Math.min(window.devicePixelRatio || 1, 2);
  while (aw * dpr * ah * dpr > 3.2e6 && dpr > 1) dpr -= .25;
  cvs.width = Math.round(aw * dpr); cvs.height = Math.round(ah * dpr);
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 150));
const upright = () => window.matchMedia && matchMedia('(orientation: portrait) and (max-width: 640px)').matches;
function checkUpright() {                                                         // phones held upright: pause the landscape games behind the rotate hint
  if (!upright()) return;
  if (document.body.classList.contains('ray') && state === ST_PLAY && !paused) pause();
  if (document.body.classList.contains('cc') && typeof CR !== 'undefined' && CR.state().state === 'play') CR.pause();
}
window.addEventListener('resize', () => setTimeout(checkUpright, 60));
setInterval(checkUpright, 1000);
resize();

// ------------------------------------------------------------------ input: keyboard / mouse
let inHome = true, pausedAt = 0;
function showGame() {
  initAudio();
  inHome = false; document.body.classList.remove('home'); document.body.classList.add('ray');
  state = ST_TITLE; paused = false; syncBody(); resize();
  lastT = performance.now();
}
function goHome() {
  saveRay(); rcWarnOpen = false;
  if (document.pointerLockElement) document.exitPointerLock();
  state = ST_TITLE; paused = false; mouseDown = false; touchFire = false; joyX = joyY = 0;
  ptrs.clear(); joyBase.style.display = joyKnob.style.display = 'none'; btnFire.classList.remove('down');
  for (const k in keys) keys[k] = false;
  inHome = true; document.body.classList.remove('ray'); document.body.classList.add('home'); syncBody(); resize();
  document.getElementById('cardMore').focus();
}

function activate() {
  initAudio();
  if (touchMode) {
    const el = document.documentElement, rf = el.requestFullscreen || el.webkitRequestFullscreen;
    if (rf && !document.fullscreenElement && !document.webkitFullscreenElement) { try { const p = rf.call(el); if (p && p.catch) p.catch(() => {}); } catch (e) { /* ignore */ } }
  }
  if (rcWarnOpen) return;
  if (state === ST_TITLE || state === ST_DEAD) requestNewRay();
  else if (paused) { paused = false; capture(true); syncBody(); }
}

window.addEventListener('keydown', e => {
  if (inHome) return;
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
  keys[e.code] = true;
  if (e.repeat) return;
  switch (e.code) {
    case 'Enter': activate(); break;
    case 'Escape':
      if (rcWarnOpen) { rcWarnOpen = false; syncBody(); }
      else if (state === ST_PLAY && !paused) pause();
      else if (performance.now() - pausedAt > 400) goHome();
      break;
    case 'KeyM': soundOn = !soundOn; toast('SOUND ' + (soundOn ? 'ON' : 'OFF')); break;
    case 'Digit1': selectWeapon(0); break;
    case 'Digit2': selectWeapon(1); break;
    case 'Digit3': selectWeapon(2); break;
    case 'Digit4': selectWeapon(3); break;
    case 'KeyQ': cycleWeapon(1); break;
    case 'KeyF': showFps = !showFps; break;
    case 'Home': pitch = 0; break;
    case 'KeyI': invertY = !invertY; toast('INVERT Y: ' + (invertY ? 'ON' : 'OFF')); break;
    case 'BracketLeft': sens = Math.max(.001, sens / 1.15); toast('SENSITIVITY ' + Math.round(sens / .0034 * 100) + '%'); break;
    case 'BracketRight': sens = Math.min(.012, sens * 1.15); toast('SENSITIVITY ' + Math.round(sens / .0034 * 100) + '%'); break;
  }
});
window.addEventListener('keyup', e => { keys[e.code] = false; });
window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; mouseDown = false; touchFire = false; if (state === ST_PLAY) pause(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && state === ST_PLAY) pause(); });
document.addEventListener('contextmenu', e => e.preventDefault());

document.addEventListener('pointerlockchange', () => {
  captured = document.pointerLockElement === cvs;
  if (!captured && state === ST_PLAY && !paused && !touchMode) pause();
});
document.addEventListener('mousemove', e => {
  if (!captured || state !== ST_PLAY || paused) return;
  rotate(e.movementX * sens);
  addPitch((invertY ? e.movementY : -e.movementY) * sens * 160);
});
document.addEventListener('wheel', e => { if (state === ST_PLAY && !paused) cycleWeapon(e.deltaY > 0 ? 1 : -1); }, { passive: true });

// ------------------------------------------------------------------ input: touch (iPad / phones)
const wrapEl = document.getElementById('wrap');
const joyBase = document.getElementById('joyBase'), joyKnob = document.getElementById('joyKnob');
const btnFire = document.getElementById('btnFire'), btnWeapon = document.getElementById('btnWeapon'), btnPause = document.getElementById('btnPause');
const ptrs = new Map();   // pointerId -> {kind, x, y, ox, oy}

function enableTouch() { if (!touchMode) { touchMode = true; document.body.classList.add('touch'); resize(); } }
if (window.matchMedia && matchMedia('(pointer: coarse)').matches) enableTouch();

function placeJoy(ox, oy, kx, ky) {
  const bs = joyBase.offsetWidth || 120, ks = joyKnob.offsetWidth || 60;
  joyBase.style.left = (ox - bs / 2) + 'px'; joyBase.style.top = (oy - bs / 2) + 'px';
  joyKnob.style.left = (kx - ks / 2) + 'px'; joyKnob.style.top = (ky - ks / 2) + 'px';
}
function lookDelta(dx, dy) {
  const k = sens * 1.5;
  rotate(dx * k); addPitch((invertY ? dy : -dy) * k * 160);
}

function pointerDown(e, kind) {
  if (e.pointerType === 'mouse') return;
  enableTouch(); initAudio();
  if (state !== ST_PLAY || paused) { activate(); e.preventDefault(); return; }
  const p = { kind, x: e.clientX, y: e.clientY, ox: e.clientX, oy: e.clientY };
  ptrs.set(e.pointerId, p);
  if (kind === 'joy') { joyBase.style.display = joyKnob.style.display = 'block'; placeJoy(p.ox, p.oy, p.ox, p.oy); }
  if (kind === 'fire') { touchFire = true; btnFire.classList.add('down'); }
  e.preventDefault();
}
wrapEl.addEventListener('pointerdown', e => {
  if (e.pointerType === 'mouse') {
    if (state !== ST_PLAY || paused) { activate(); return; }
    if (!captured) capture(true);
    if (e.button === 0) mouseDown = true;
    if (e.button === 2) cycleWeapon(1);
    return;
  }
  pointerDown(e, e.clientX < window.innerWidth * .42 ? 'joy' : 'look');
});
btnFire.addEventListener('pointerdown', e => { e.stopPropagation(); try { btnFire.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ } pointerDown(e, 'fire'); });
btnWeapon.addEventListener('pointerdown', e => { e.stopPropagation(); e.preventDefault(); enableTouch(); initAudio(); btnWeapon.classList.add('down'); cycleWeapon(1); if (!rocketUnlocked && weapon === 0) { /* 2 weapons until wave 3 */ } });
btnWeapon.addEventListener('pointerup', () => btnWeapon.classList.remove('down'));
btnWeapon.addEventListener('pointercancel', () => btnWeapon.classList.remove('down'));
btnPause.addEventListener('pointerdown', e => { e.stopPropagation(); e.preventDefault(); pause(); });

window.addEventListener('pointermove', e => {
  if (e.pointerType === 'mouse') return;
  const p = ptrs.get(e.pointerId); if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX; p.y = e.clientY;
  if (p.kind === 'joy') {
    const R = Math.max(40, Math.min(window.innerWidth, window.innerHeight) * .11);
    let vx = p.x - p.ox, vy = p.y - p.oy; const m = Math.hypot(vx, vy);
    if (m > R) { vx = vx / m * R; vy = vy / m * R; }
    placeJoy(p.ox, p.oy, p.ox + vx, p.oy + vy);
    let jx = vx / R, jy = -vy / R; const jm = Math.hypot(jx, jy);
    if (jm < .15) { jx = jy = 0; }
    joyX = jx; joyY = jy;
  } else if (state === ST_PLAY && !paused) lookDelta(dx, dy);
  e.preventDefault();
}, { passive: false });
function pointerEnd(e) {
  const p = ptrs.get(e.pointerId); if (!p) return;
  ptrs.delete(e.pointerId);
  if (p.kind === 'joy') { joyX = joyY = 0; joyBase.style.display = joyKnob.style.display = 'none'; }
  if (p.kind === 'fire') { touchFire = false; btnFire.classList.remove('down'); }
}
window.addEventListener('pointerup', e => { if (e.pointerType === 'mouse') { if (e.button === 0) mouseDown = false; return; } pointerEnd(e); });
window.addEventListener('pointercancel', e => { if (e.pointerType !== 'mouse') pointerEnd(e); });

// stop iOS from scrolling / zooming / selecting
const canScroll = el => { for (; el && el !== document.body && el.nodeType === 1; el = el.parentElement) { const cs = getComputedStyle(el); if (/(auto|scroll)/.test(cs.overflowY + ' ' + cs.overflowX) && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) return true; } return false; };   // any scrollable menu (Quasar Quiz, Frontline 2 sidebars) may scroll by touch
document.addEventListener('touchmove', e => { if (!e.target.closest || !(e.target.closest('#home, #flSide, .ccPanel, #crDock, .mlBox, #siDock, #qzMain, .pnBox') || canScroll(e.target))) e.preventDefault(); }, { passive: false });
document.addEventListener('touchstart', e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
['gesturestart', 'gesturechange', 'gestureend'].forEach(t => document.addEventListener(t, e => e.preventDefault()));
let lastTap = 0;
document.addEventListener('touchend', e => { const n = Date.now(); if (n - lastTap < 300) e.preventDefault(); lastTap = n; }, { passive: false });

// ------------------------------------------------------------------ main loop
let lastT = performance.now();
function frame(now) {
  const dt = Math.min(.05, (now - lastT) / 1000);
  lastT = now;
  if (!inHome) {
    if (dt > 0) fps += (1 / dt - fps) * .05;
    update(dt);
    paint();
  }
  requestAnimationFrame(frame);
}
const mlEl = document.getElementById('moreList');
const mlOpen = o => { mlEl.classList.toggle('open', o); try { (o ? document.getElementById('cardRay') : document.getElementById('cardMore')).focus(); } catch (e) { /* ignore */ } };
document.getElementById('cardMore').addEventListener('click', () => mlOpen(true));
document.getElementById('mlClose').addEventListener('click', () => mlOpen(false));
mlEl.addEventListener('click', e => { if (e.target === mlEl) mlOpen(false); });
window.addEventListener('keydown', e => { if (e.key === 'Escape' && mlEl.classList.contains('open')) { e.preventDefault(); e.stopImmediatePropagation(); mlOpen(false); } }, true);
document.getElementById('cardRay').addEventListener('click', () => { mlEl.classList.remove('open'); showGame(); setTimeout(checkUpright, 60); });
document.getElementById('rotBack').addEventListener('click', () => { if (document.body.classList.contains('cc') && typeof CR !== 'undefined') CR.exit(); else if (document.body.classList.contains('ray')) goHome(); });
for (const id of ['rcPlay', 'rcResume', 'rcAgain']) document.getElementById(id).addEventListener('click', e => { e.stopPropagation(); activate(); });
document.getElementById('rcContinue').addEventListener('click', e => { e.stopPropagation(); initAudio(); continueRay(); });
document.getElementById('rcWarnGo').addEventListener('click', e => { e.stopPropagation(); clearRaySave(); initAudio(); startGame(); });
document.getElementById('rcWarnNo').addEventListener('click', e => { e.stopPropagation(); rcWarnOpen = false; syncBody(); });
window.addEventListener('pagehide', () => { if (state === ST_PLAY) saveRay(); });
for (const id of ['rcStartMenu', 'rcPauseMenu', 'rcOverMenu']) document.getElementById(id).addEventListener('click', e => { e.stopPropagation(); goHome(); });
reset();
syncBody();
document.getElementById('cardGeo').focus();
requestAnimationFrame(frame);
