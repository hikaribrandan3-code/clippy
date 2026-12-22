// Changes to a car that stay on the car: new paint, a windshield banner, a taxi. The light, reflections, glass, wheels
// and any hand in front stay as filmed. A car map (which parts are not paint) is made once per video, then followed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { ClippyError, ffmpeg, readJson, run, writeJson } from './util.js';
import * as store from './store.js';
import { ask } from './analyze.js';
import { workVideo } from './media.js';
import { isSkin, project } from './follow.js';

export const CAR_ACTIONS = ['paint', 'banner', 'taxi', 'original'];
const mapFile = (pid, id) => store.dir(pid, 'analysis', `${id}.car.json`); const maskFile = (pid, id) => store.dir(pid, 'work', `${id}.carmask.json`); const trackFile = (pid, id) => store.dir(pid, 'work', `${id}.cartrack.json`);
export const carMap = (pid, id) => readJson(mapFile(pid, id), null);
const FOLLOW = path.join(path.dirname(fileURLToPath(import.meta.url)), 'follow.js');
const cl = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v)); const sm = (a, b, v) => { const t = cl((v - a) / (b - a)); return t * t * (3 - 2 * t); }; const back = (v) => { v = cl(v); const c = 1.9; return 1 + (c + 1) * (v - 1) ** 3 + c * (v - 1) ** 2; };
const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

// ── the map ─────────────────────────────────────────────────────────────────────────────────────
const point = { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }; const poly = (d, n = 3) => ({ type: 'array', items: point, minItems: n, description: d });
/** All points are thousandths of the picture: [0, 0] top left, [1000, 1000] bottom right. */
export const MAP_SCHEMA = { type: 'object', additionalProperties: false, required: ['usable', 'why', 'windshield', 'notPaint', 'roof', 'hood', 'side'], properties: {
  usable: { type: 'boolean', description: 'false when no car is clearly visible, or its front cannot be seen well enough to mark' }, why: { type: 'string', description: 'Short reason when not usable, else empty' },
  windshield: { ...poly('The glass, exactly 5 points: top left corner, middle of the top edge, top right corner, bottom right corner, bottom left corner, as seen in the picture', 5), maxItems: 5 },
  notPaint: { type: 'array', description: 'One tight outline for every other part that is not painted: each side window, headlight, wheel with its tyre and arch trim, grille, number plate, mirror, vent, black trim, splitter, badge', items: { type: 'object', additionalProperties: false, required: ['part', 'outline'], properties: { part: { type: 'string' }, outline: poly('Points in order around the part') } } },
  roof: { ...point, description: 'Middle of the roof, a little behind the windshield, where a taxi sign would stand' },
  hood: { ...poly('Where the word TAXI would lie flat on the hood, 4 points: top left, top right, bottom right, bottom left of the word as read by someone looking at the picture', 4), maxItems: 4 },
  side: { ...poly('A band along the doors under the side windows, 4 points: front top, rear top, rear bottom, front bottom. Repeat one point four times when the side is not visible.', 4), maxItems: 4 },
} };
/** A saved map holds real pixels of the working copy. */
export function saveMap(pid, m, frame, given, by) {
  const px = given.pixels ? (p) => p : ([x, y]) => [x / 1000 * m.width, y / 1000 * m.height]; const all = (l) => l.map(px);
  if (given.windshield?.length !== 5 || given.hood?.length !== 4 || given.side?.length !== 4 || !given.roof || [given.windshield, given.hood, given.side, [given.roof], ...(given.notPaint || []).map((x) => x.outline)].some((l) => l.some((p) => p?.length !== 2 || !p.every(Number.isFinite)))) throw new ClippyError('bad_map', 'That car map is not complete.');
  const map = { version: 1, media: m.id, frame, by, windshield: all(given.windshield), notPaint: given.notPaint.map((x) => ({ part: String(x.part).slice(0, 40), outline: all(x.outline) })), roof: px(given.roof), hood: all(given.hood), side: all(given.side) };
  writeJson(mapFile(pid, m.id), map); fs.rmSync(trackFile(pid, m.id), { force: true }); return map;
}
const outline = (x, pts) => { x.beginPath(); pts.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b))); x.closePath(); };
/** The still an assistant marks: the picture with a grid to read positions from, and its last answer when checking it. */
export async function mapPicture(jpg, out, given = null, focus = null) {
  const im = await loadImage(jpg); const [w, h] = [1080, Math.round(1080 * im.height / im.width)]; const c = createCanvas(w, h); const x = c.getContext('2d'); x.drawImage(im, 0, 0, w, h); const at = ([a, b]) => [a / 1000 * w, b / 1000 * h];
  if (given) { x.lineWidth = 3; const draw = (pts, col) => { outline(x, pts.map(at)); x.strokeStyle = col; x.stroke(); x.globalAlpha = 0.3; x.fillStyle = col; x.fill(); x.globalAlpha = 1; }; draw(given.windshield, '#00e5ff'); for (const n of given.notPaint) draw(n.outline, '#ff2bd6'); draw(given.hood, '#ffe600'); draw(given.side, '#33ff57'); }
  x.font = 'bold 15px Helvetica'; for (let i = 0; i <= 1000; i += 50) { const big = i % 100 === 0; x.strokeStyle = big ? 'rgba(255,255,255,.55)' : 'rgba(255,255,255,.2)'; x.lineWidth = 1; x.beginPath(); x.moveTo(i / 1000 * w, 0); x.lineTo(i / 1000 * w, h); x.moveTo(0, i / 1000 * h); x.lineTo(w, i / 1000 * h); x.stroke(); }
  for (let i = 0; i <= 1000; i += 100) for (let j = 0; j <= 1000; j += 200) { for (const [s, a, b] of [[`x${i}`, i / 1000 * w + 2, j / 1000 * h + 14], [`y${i}`, j / 1000 * w + 2, i / 1000 * h - 3]]) { x.lineWidth = 3; x.strokeStyle = '#000'; x.strokeText(s, a, b); x.fillStyle = '#ff0'; x.fillText(s, a, b); } }
  void focus; fs.writeFileSync(out, c.toBuffer('image/jpeg', 90)); return out;
}

// ── following it ────────────────────────────────────────────────────────────────────────────────
/**
 * Everything needed to change the car between two source frames, reused when it is already there.
 * `mark` is asked for a car map when there is none. Throws a ClippyError the person can understand when it cannot work.
 */
/** The still to mark: near the middle of the changes, without a hand, with the car large. Following works outwards from it,
 *  so one from before the camera moved in loses the car before anything has happened. */
export function stillToMark(seen, moments) {
  const at = [...moments].sort((a, b) => a - b); const mid = at[Math.floor(at.length / 2)]; const near = seen.filter((s) => s.area > 0.04 && s.n >= at[0] - 15 && s.n <= at.at(-1) + 15); const pool = near.length ? near : seen.filter((s) => s.area > 0.04);
  const largest = Math.max(...pool.map((s) => s.area)); const big = pool.filter((s) => s.area >= largest * 0.7); const clear = big.filter((s) => !s.tip); return (clear.length ? clear : big).reduce((a, b) => (Math.abs(b.n - mid) < Math.abs(a.n - mid) ? b : a));
}
export async function followCar(pid, m, from, to, { mark = null, moments = [], onProgress = () => {} } = {}) {
  let map = carMap(pid, m.id); const last = Math.floor(m.duration * m.fps) - 1; from = Math.max(0, from); to = Math.min(last, to);
  const have = map && readJson(trackFile(pid, m.id), null); const packed = have && readJson(maskFile(pid, m.id), null);
  if (have && packed && have.asked[0] <= from && have.asked[1] >= to) return new Car(m, map, have, packed);
  if (have) { from = Math.min(from, have.asked[0]); to = Math.max(to, have.asked[1]); } if (map) { from = Math.min(from, map.frame); to = Math.max(to, map.frame); }
  if (to - from > 45 * m.fps) throw new ClippyError('car_long', 'That is too long a stretch to change a car in. Keep it under 45 seconds.');
  const dir = store.dir(pid, 'work', `car-${process.pid}`); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  try {
    await ffmpeg(['-ss', String(Math.max(0, (from - 0.25) / m.fps)), '-i', workVideo(pid, m), '-frames:v', String(to - from + 1), '-start_number', String(from), '-q:v', '2', path.join(dir, '%d.jpg')]); onProgress(0.1);
    const parts = 3; const size = Math.ceil((to - from + 1) / parts); let done = 0;
    const seen = (await Promise.all(Array.from({ length: parts }, (_, i) => [from + i * size, Math.min(to, from + (i + 1) * size - 1)]).filter(([a, b]) => b >= a).map(async ([a, b]) => { const r = await ask(['car', dir, String(a), String(b)]); onProgress(0.1 + 0.4 * (++done / parts)); return r; }))).flat();
    if (!seen.some((s) => s.area > 0.04)) throw new ClippyError('no_car', 'Clippy could not find a car standing out clearly enough in that part of the video.');
    if (!map) {
      if (!mark) throw new ClippyError('no_map', 'This car has not been marked yet. Ask for the edit in the chat, or save a map with the car command.');
      const best = stillToMark(seen, moments.length ? moments : [(from + to) / 2]);
      map = saveMap(pid, m, best.n, await mark(path.join(dir, `${best.n}.jpg`), dir), 'assistant');
    }
    onProgress(0.55); if (!fs.existsSync(path.join(dir, `${map.frame}.png`))) throw new ClippyError('no_car', 'Clippy could not cut the car out of that part of the video.');
    const pts = [...map.windshield, ...map.hood, map.roof]; const k = 0.37 * m.width; const job = { W: m.width, H: m.height, ref: map.frame, k, cx: pts.reduce((n, p) => n + p[0], 0) / pts.length, cy: pts.reduce((n, p) => n + p[1], 0) / pts.length }; const jobFile = path.join(dir, 'job.json'); fs.writeFileSync(jobFile, JSON.stringify(job));
    await Promise.all([[map.frame, to], [map.frame, from]].map(([a, b]) => run(process.execPath, [FOLLOW, dir, jobFile, String(a), String(b)], { timeout: 10 * 60_000 }))); onProgress(0.95);
    const frames = { ...readJson(path.join(dir, `h${from}.json`), {}), ...readJson(path.join(dir, `h${to}.json`), {}) }; steadyEnds(frames, map.frame, job, m.width);
    const tips = Object.fromEntries(seen.filter((s) => s.tip).map((s) => [s.n, s.tip])); const track = { asked: [from, to], ...job, frames, tips, paint: await paintOf(dir, map, m) };
    const masks = Object.fromEntries(seen.filter((s) => frames[s.n] && fs.existsSync(path.join(dir, `${s.n}.png`))).map((s) => [s.n, null])); for (const n of Object.keys(masks)) masks[n] = await shrink(path.join(dir, `${n}.png`), m);
    writeJson(maskFile(pid, m.id), masks); writeJson(trackFile(pid, m.id), track); return new Car(m, map, track, masks);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const shrink = async (f, m) => { const c = createCanvas(Math.round(m.width / 2), Math.round(m.height / 2)); const x = c.getContext('2d'); x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingQuality = 'high'; x.drawImage(await loadImage(f), 0, 0, c.width, c.height); return c.toBuffer('image/png').toString('base64'); };
/** Cut the track where it starts to jump: from there on it is following something else. */
export function steadyEnds(frames, ref, at, width) {
  const limit = width * 0.013; const corners = (n) => [[-1, -0.5], [0.6, -0.6], [-0.4, 0.5], [0.9, -0.4]].map(([a, b]) => project(frames[n].p, at, at.cx + a * at.k, at.cy + b * at.k));
  for (const step of [1, -1]) for (let n = ref + step; frames[n]; n += step) { if (!frames[n + step]) break; const [a, b, c] = [corners(n - step), corners(n), corners(n + step)]; if (b.every((q, i) => Math.hypot(a[i][0] + c[i][0] - 2 * q[0], a[i][1] + c[i][1] - 2 * q[1]) < limit)) continue; for (let j = n + step; frames[j]; j += step) delete frames[j]; break; }
}
const OXF = 0.19; // room for parts of the car just outside the reference picture
function notPaint(map, W, H, OX) { const c = createCanvas(W + OX, H); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, W + OX, H); x.filter = `blur(${1.2 * W / 1080}px)`; x.fillStyle = '#000'; for (const p of [map.windshield, ...map.notPaint.map((n) => n.outline)]) { outline(x, p.map(([a, b]) => [a + OX, b])); x.fill(); } const d = x.getImageData(0, 0, W + OX, H).data; const o = new Uint8Array((W + OX) * H); for (let i = 0; i < o.length; i++) o[i] = d[4 * i]; return o; }
/** The usual colour of the paint, so the light on it can be told apart from its shade. */
async function paintOf(dir, map, m) {
  const [W, H] = [m.width, m.height]; const c = createCanvas(W, H); const x = c.getContext('2d'); x.drawImage(await loadImage(path.join(dir, `${map.frame}.jpg`)), 0, 0, W, H); const d = x.getImageData(0, 0, W, H).data; const k = createCanvas(W, H); const y = k.getContext('2d'); y.drawImage(await loadImage(path.join(dir, `${map.frame}.png`)), 0, 0, W, H); const a = y.getImageData(0, 0, W, H).data; const free = notPaint(map, W, H, 0); const l = [[], [], []];
  for (let i = 0; i < W * H; i += 13) if (a[4 * i] > 240 && free[i] > 250) for (const j of [0, 1, 2]) l[j].push(d[4 * i + j]); if (l[0].length < 200) throw new ClippyError('no_paint', 'Clippy could not tell the paint from the rest of that car.'); return l.map((v) => v.sort((p, q) => p - q)[v.length >> 1]);
}

// ── changing it ─────────────────────────────────────────────────────────────────────────────────
/** From the unit square to four corners. */
const quad = ([a, b, c, d]) => { const [dx1, dy1, dx2, dy2, sx, sy] = [b[0] - c[0], b[1] - c[1], d[0] - c[0], d[1] - c[1], a[0] - b[0] + c[0] - d[0], a[1] - b[1] + c[1] - d[1]]; const det = dx1 * dy2 - dx2 * dy1 || 1e-9; const g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det; return (u, v) => { const w = g * u + h * v + 1; return [((b[0] - a[0] + g * b[0]) * u + (d[0] - a[0] + h * d[0]) * v + a[0]) / w, ((b[1] - a[1] + g * b[1]) * u + (d[1] - a[1] + h * d[1]) * v + a[1]) / w]; }; };
export class Car {
  constructor(m, map, track, masks) {
    Object.assign(this, { map, track, masks, W: m.width, H: m.height, u: m.width / 1080, OX: Math.round(m.width * OXF), out: createCanvas(m.width, m.height), low: createCanvas(68, Math.round(68 * m.height / m.width)), up: createCanvas(m.width, m.height), mk: createCanvas(m.width, m.height), glow: createCanvas(m.width >> 1, m.height >> 1), strips: new Map() });
    this.body = notPaint(map, this.W, this.H, this.OX); const L = 0.3 * track.paint[0] + 0.59 * track.paint[1] + 0.11 * track.paint[2]; this.bright = L > 110; this.scale = this.bright ? 45 / L : 1; this.warm = isSkin(...track.paint); const known = Object.keys(track.frames).map(Number); this.first = Math.min(...known); this.last = Math.max(...known);
    const g = this.glass = map.windshield; this.span = Math.hypot(g[2][0] - g[0][0], g[2][1] - g[0][1]);
  }
  has(n) { return !!this.track.frames[n]; }
  at(n, X, Y) { return project(this.track.frames[n].p, this.track, X, Y); }
  /** Back from a frame to the reference picture. */
  home(n) { const { cx, cy, k } = this.track; const p = this.track.frames[n].p; const [a, b, c, d, e, f, g, h] = [1 + p[0], p[1], p[2], p[3], 1 + p[4], p[5], p[6], p[7]]; const q = [e - f * h, c * h - b, b * f - c * e, f * g - d, a - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d]; return (x, y) => { x = (x - cx) / k; y = (y - cy) / k; const w = q[6] * x + q[7] * y + q[8]; return [(q[0] * x + q[1] * y + q[2]) / w * k + cx, (q[3] * x + q[4] * y + q[5]) / w * k + cy]; }; }
  async mask(n) { if (this.maskOf === n) return this.maskData; const x = this.mk.getContext('2d'); x.fillStyle = '#000'; x.fillRect(0, 0, this.W, this.H); if (this.masks[n]) { x.imageSmoothingQuality = 'high'; x.drawImage(await loadImage(Buffer.from(this.masks[n], 'base64')), 0, 0, this.W, this.H); } this.maskOf = n; this.maskData = x.getImageData(0, 0, this.W, this.H).data; return this.maskData; }
  /** Nothing outside the car's own outline can be painted, whatever a hand does to the cut-out. */
  async ready() {
    if (this.sil) return; const { W, H, OX } = this; const x = createCanvas(W, H).getContext('2d'); x.fillStyle = '#000'; x.fillRect(0, 0, W, H); x.filter = `blur(${3 * this.u}px)`; if (this.masks[this.map.frame]) x.drawImage(await loadImage(Buffer.from(this.masks[this.map.frame], 'base64')), 0, 0, W, H); const d = x.getImageData(0, 0, W, H).data; this.sil = new Uint8Array((W + OX) * H).fill(255); let [x0, x1, y0, y1] = [W, 0, H, 0];
    for (let y = 0; y < H; y++) for (let i = 0; i < W; i++) { const v = d[4 * (y * W + i)]; if (v > 128) { x0 = Math.min(x0, i); x1 = Math.max(x1, i); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } if (i < 6) continue; const j = y * (W + OX) + i + OX; this.sil[j] = v > 40 ? 255 : 0; this.body[j] = Math.min(this.body[j], Math.min(255, v * 2.2)); }
    if (x0 > 6) for (let y = 0; y < H; y++) for (let i = 0; i < OX + 6; i++) { this.sil[y * (W + OX) + i] = 0; this.body[y * (W + OX) + i] = 0; }
    this.box = [x0 > 6 ? x0 : -OX, y0, x1, y1];
  }
  taxi() {
    if (this.livery) return this.livery; const { W, H, OX, map } = this; const cv = createCanvas(W + OX, H); const x = cv.getContext('2d'); x.fillStyle = '#000'; const shift = (l) => l.map(([a, b]) => [a + OX, b]);
    const s = shift(map.side); if (Math.hypot(s[0][0] - s[1][0], s[0][1] - s[1][1]) > 40 * this.u) { const f = quad(s); for (let i = 0; i < 14; i++) for (let r = 0; r < 2; r++) if ((i + r) % 2 === 0) { outline(x, [f(i / 14, r / 2), f((i + 1) / 14, r / 2), f((i + 1) / 14, (r + 1) / 2), f(i / 14, (r + 1) / 2)]); x.fill(); } }
    const flat = createCanvas(400, 130); const c = flat.getContext('2d'); c.font = '150px "Clippy Impact"'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('TAXI', 200, 68, 390); const f = quad(shift(map.hood)); const N = 40, M = 13; for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) { const [p, q, r] = [f(i / N, j / M), f((i + 1) / N, j / M), f(i / N, (j + 1) / M)]; x.save(); x.transform((q[0] - p[0]) / 10, (q[1] - p[1]) / 10, (r[0] - p[0]) / 10, (r[1] - p[1]) / 10, p[0], p[1]); x.drawImage(flat, i * 10, j * 10, 10, 10, 0, 0, 10.4, 10.4); x.restore(); }
    return this.livery = x.getImageData(0, 0, W + OX, H).data;
  }
  repaint(frame, n, colour, M) {
    const { W, H, OX, scale } = this; const s = this.low.getContext('2d'); s.imageSmoothingQuality = 'high'; s.filter = 'blur(1px)'; s.drawImage(frame, 0, 0, this.low.width, this.low.height); const u = this.up.getContext('2d'); u.imageSmoothingQuality = 'high'; u.drawImage(this.low, 0, 0, W, H); const B = u.getImageData(0, 0, W, H).data; const x2 = this.out.getContext('2d'); const im = x2.getImageData(0, 0, W, H), d = im.data; const home = this.home(n);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const o = 4 * (y * W + x); const m = M[o]; if (m < 8) continue; const [X, Y] = home(x, y); const xi = Math.round(X) + OX, yi = Math.round(Y); if (xi < 0 || yi < 0 || xi >= W + OX || yi >= H) continue; const b = this.body[yi * (W + OX) + xi]; if (!b) continue;
      const r = d[o], g = d[o + 1], l = d[o + 2]; const skin = this.warm ? 0 : sm(26, 46, r - l) * sm(60, 95, r); const c = colour(X, Y); const a = m / 255 * b / 255 * (1 - skin) * c[3]; if (a <= 0.003) continue;
      const L0 = 0.3 * r + 0.59 * g + 0.11 * l, A0 = 0.3 * B[o] + 0.59 * B[o + 1] + 0.11 * B[o + 2]; const L = L0 * scale, A = A0 * scale; const lit = 0.27 + 0.66 * sm(16, 82, Math.min(A, L * 1.35 + 6)); const crease = Math.min(1, (L + 7) / (Math.min(A, 75) + 7)) ** 0.8; const shine = this.bright ? Math.max(0, L0 - A0 * 1.2) * 0.8 : Math.max(0, L - Math.min(A, 62)) * 1.05; const f = lit * crease;
      for (let j = 0; j < 3; j++) { const v = c[j] * f + shine * (0.72 + 0.28 * c[j] / 255); d[o + j] = d[o + j] * (1 - a) + Math.min(255, v) * a; }
    }
    x2.putImageData(im, 0, 0);
  }
  /** Colour across the car while a change sweeps over it. */
  colours(paints) {
    const { W, OX, box } = this; const [x0, y0, x1, y1] = box; const reach = (x1 - x0) + (y1 - y0) * 0.55; const u = this.u;
    return (X, Y) => {
      let c = [0, 0, 0], a = 0, e = 0;
      for (const p of paints) {
        const q = X - x0 + (y1 - Y) * 0.55; const front = -60 * u + p.secs / 0.55 * (reach + 120 * u); const on = cl((front - q) / (26 * u)); let k = p.rgb; if (p.taxi) { const l = p.taxi[4 * (Math.round(Y) * (W + OX) + Math.round(X) + OX) + 3] / 255; k = k.map((v) => v * (1 - l) + 14 * l); }
        const amount = p.off ? 0 : 1; if (on > 0) { if (a === 0) c = k; else c = c.map((v, j) => v * (1 - on) + (p.off ? v : k[j]) * on); } a = a * (1 - on) + amount * on; e = p.secs < 1.4 ? Math.exp(-(((front - q - 10 * u) / (34 * u)) ** 2)) : 0;
      }
      if (e > 0.02) { c = c.map((v) => v + (255 - v) * e * 0.9); a = Math.max(a, e * 0.9); } return [c[0], c[1], c[2], a * 0.97];
    };
  }
  /** Words on the glass, bent to its top edge. Two words get two blocks, like the badge. */
  strip(text, color) {
    const key = `${text}|${color}`; if (this.strips.has(key)) return this.strips.get(key); const g = this.glass; const drop = 0.3; const low = [[g[0], g[4]], [g[2], g[3]]].map(([a, b]) => [a[0] + (b[0] - a[0]) * drop, a[1] + (b[1] - a[1]) * drop]); const mid = [g[1][0] + (low[0][0] - g[0][0] + low[1][0] - g[2][0]) / 2, g[1][1] + (low[0][1] - g[0][1] + low[1][1] - g[2][1]) / 2]; const all = [...g.slice(0, 3), ...low, mid]; const [bx, by] = [Math.floor(Math.min(...all.map((p) => p[0])) - 8), Math.floor(Math.min(...all.map((p) => p[1])) - 8)]; const [bw, bh] = [Math.ceil(Math.max(...all.map((p) => p[0])) + 8) - bx, Math.ceil(Math.max(...all.map((p) => p[1])) + 8) - by]; const K = 4;
    const [fw, fh] = [1240, 190]; const flat = createCanvas(fw, fh), c = flat.getContext('2d'); const words = text.toLocaleUpperCase().split(/\s+/); const parts = words.length > 1 ? [words[0], words.slice(1).join(' ')] : words; c.font = '158px "Clippy Impact"'; const w = parts.map((p) => c.measureText(p).width); const cut = parts.length > 1 ? cl(fw * (w[0] + 90) / (w[0] + w[1] + 180), fw * 0.25, fw * 0.75) : fw; c.fillStyle = color; c.fillRect(0, 0, fw, fh); if (parts.length > 1) { c.fillStyle = '#0b0b0d'; outline(c, [[cut + 16, 0], [fw, 0], [fw, fh], [cut - 16, fh]]); c.fill(); } c.fillStyle = '#fff'; c.fillRect(0, fh - 7, fw, 7); c.textAlign = 'center'; c.textBaseline = 'middle';
    parts.forEach((p, i) => { const [a, b] = i ? [cut, fw] : [0, cut]; const mw = b - a - 80; c.save(); c.translate((a + b) / 2, fh / 2 + 1); c.transform(1, 0, -0.12, 1, 0, 0); c.fillText(p, 0, 0, mw); c.restore(); });
    // The curve passes through the middle point, and the text is squeezed toward the far side as perspective would.
    const bend = (a, m, b) => [0, 1].map((i) => 2 * m[i] - (a[i] + b[i]) / 2); const top = [g[0], bend(g[0], g[1], g[2]), g[2]], bot = [low[0], bend(low[0], mid, low[1]), low[1]]; const q2 = ([a, m, b], t) => [0, 1].map((i) => (1 - t) ** 2 * a[i] + 2 * t * (1 - t) * m[i] + t * t * b[i]); const cv = createCanvas(bw * K, bh * K), x = cv.getContext('2d'); x.imageSmoothingQuality = 'high'; const N = 310, sw = fw / N;
    for (let i = 0; i < N; i++) { const [p, p2, r] = [q2(top, i / N), q2(top, (i + 1) / N), q2(bot, i / N)]; x.setTransform((p2[0] - p[0]) * K / sw, (p2[1] - p[1]) * K / sw, (r[0] - p[0]) * K / fh, (r[1] - p[1]) * K / fh, (p[0] - bx) * K, (p[1] - by) * K); x.drawImage(flat, i * sw, 0, sw + 1, fh, 0, 0, sw + 1, fh); }
    const it = { data: x.getImageData(0, 0, bw * K, bh * K).data, bx, by, bw, bh, K }; this.strips.set(key, it); return it;
  }
  banner(n, { text, color, secs }) {
    const { W, H, u } = this; const S = this.strip(text, color); const home = this.home(n); const x = this.out.getContext('2d'); const cs = [[S.bx, S.by], [S.bx + S.bw, S.by], [S.bx, S.by + S.bh], [S.bx + S.bw, S.by + S.bh]].map(([a, b]) => this.at(n, a, b)); const x0 = Math.max(0, Math.floor(Math.min(...cs.map((p) => p[0])))), x1 = Math.min(W, Math.ceil(Math.max(...cs.map((p) => p[0])))), y0 = Math.max(0, Math.floor(Math.min(...cs.map((p) => p[1])))), y1 = Math.min(H, Math.ceil(Math.max(...cs.map((p) => p[1])))); const w = x1 - x0, h = y1 - y0; if (w < 2 || h < 2) return; const im = x.getImageData(x0, y0, w, h), d = im.data;
    const hand = new Uint8Array(w * h); if (!this.warm) for (let i = 0; i < w * h; i++) hand[i] = isSkin(d[4 * i], d[4 * i + 1], d[4 * i + 2]) && d[4 * i + 1] > 62 ? 1 : 0;
    const front = -40 * u + secs / 0.4 * (S.bw + 90 * u); const [bw, bh] = [S.bw * S.K, S.bh * S.K];
    for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) {
      const [X, Y] = home(i + x0, y + y0); let r = 0, g = 0, l = 0, a = 0; for (const [ex, ey] of [[-0.25, -0.25], [0.25, -0.25], [-0.25, 0.25], [0.25, 0.25]]) { const p = Math.floor((X + ex - S.bx) * S.K), v = Math.floor((Y + ey - S.by) * S.K); if (p < 0 || v < 0 || p >= bw || v >= bh) continue; const o = 4 * (v * bw + p), q = S.data[o + 3]; r += S.data[o] * q; g += S.data[o + 1] * q; l += S.data[o + 2] * q; a += q; } if (!a) continue;
      let hs = 0, hn = 0; for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) { const yy = y + j, xx = i + k; if (yy >= 0 && xx >= 0 && yy < h && xx < w) { hs += hand[yy * w + xx]; hn++; } } const cover = 1 - cl((hs / hn - 0.25) * 2.5);
      const q = X - S.bx + (Y - S.by) * 0.4; const on = cl((front - q) / (6 * u)); const edge = secs < 0.6 ? Math.exp(-(((front - q - 5 * u) / (14 * u)) ** 2)) : 0; const A = a / 1020 * on * cover * 0.97; const o = 4 * (y * w + i); const L = 0.3 * d[o] + 0.59 * d[o + 1] + 0.11 * d[o + 2]; const sh = 0.9 * (1 - 0.1 * (Y - S.by) / S.bh), re = Math.min(26, L * 0.13) + 5; const col = [r / a, g / a, l / a];
      for (let k = 0; k < 3; k++) { const v = Math.min(255, col[k] * sh + re) * (1 - edge * 0.85) + 255 * edge * 0.85; d[o + k] = d[o + k] * (1 - A) + v * A; }
    }
    x.putImageData(im, x0, y0);
  }
  sign(n, secs) {
    const v = back((secs - 0.13) / 0.4); if (v <= 0) return; const b = this.out.getContext('2d'); const [x, y] = this.at(n, ...this.map.roof); const near = Math.hypot(...[0, 1].map((i) => this.at(n, ...this.glass[2])[i] - this.at(n, ...this.glass[0])[i])) / this.span; const w = this.span * 0.555 * near * v, h = w * 0.367; const s = w / 158; const g2 = this.glass; b.save(); b.translate(x, y); b.transform(1, cl((g2[2][1] - g2[0][1]) / (g2[2][0] - g2[0][0]) * 0.32, -0.2, 0.2), 0, 1, 0, 0);
    b.fillStyle = 'rgba(0,0,0,.35)'; b.beginPath(); b.ellipse(4 * s, 2 * s, w * 0.52, 9 * s, 0, 0, 7); b.fill(); b.fillStyle = '#16161a'; b.fillRect(-w * 0.4, -8 * s, w * 0.8, 10 * s); const g = b.createLinearGradient(0, -h - 6 * s, 0, -6 * s); g.addColorStop(0, '#fff2ae'); g.addColorStop(0.5, '#ffd338'); g.addColorStop(1, '#e3a200'); b.fillStyle = g; b.shadowColor = 'rgba(255,214,60,.7)'; b.shadowBlur = 18 * s; outline(b, [[-w / 2, -6 * s], [-w / 2 + 10 * s, -h - 6 * s], [w / 2 - 10 * s, -h - 6 * s], [w / 2, -6 * s]]); b.fill(); b.shadowBlur = 0; b.fillStyle = '#c98f00'; outline(b, [[w / 2, -6 * s], [w / 2 - 10 * s, -h - 6 * s], [w / 2 + 6 * s, -h + 2 * s], [w / 2 + 15 * s, -8 * s]]); b.fill(); b.fillStyle = '#111'; b.font = `${46 * s}px "Clippy Impact"`; b.textAlign = 'center'; b.textBaseline = 'middle'; b.fillText('TAXI', 0, -h / 2 - 5 * s); b.restore();
  }
  /** A light outline and a passing line over the car, while Clippy is being told what to do with it. */
  async scan(n, secs, k) {
    const { W, H, OX, u } = this; const M = Uint8ClampedArray.from(await this.mask(n)); const home = this.home(n); const F = this.src; for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) { const i = 4 * (y * W + x); if (!M[i]) continue; const [X, Y] = home(x, y); const xi = Math.round(X) + OX, yi = Math.round(Y); if (xi < 0 || yi < 0 || xi >= W + OX || yi >= H || !this.sil[yi * (W + OX) + xi]) M[i] = 0; else if (!this.warm && F[i] - F[i + 2] > 40 && F[i] > 95 && F[i] - F[i + 1] > 12) M[i] = 255; }
    const gc = this.glow.getContext('2d'); const w = W >> 1, h = H >> 1, im = gc.createImageData(w, h), d = im.data; const line = this.box[1] - 20 * u + ((secs % 1.3) / 1.3) * (this.box[3] - this.box[1] + 160 * u);
    for (let y = 4; y < h - 4; y++) for (let x = 0; x < w; x++) { const i = (y * 2 * W + x * 2) * 4, m = M[i]; const e = (x < 6 || x > w - 6 ? 0 : Math.abs(M[i + 16] - M[i - 16])) + Math.abs(M[i + 16 * W] - M[i - 16 * W]); let a = e > 90 ? 0.95 : 0; if (m > 120) { const dl = line - y * 2; if (dl > 0 && dl < 150 * u) a = Math.max(a, 0.42 * (1 - dl / (150 * u)) * (x % 7 === 0 || y % 7 === 0 ? 1 : 0.35)); if (Math.abs(dl) < 3) a = 0.95; } if (a) { const q = 4 * (y * w + x); d[q] = d[q + 1] = d[q + 2] = 255; d[q + 3] = 255 * a * k; } }
    gc.putImageData(im, 0, 0); const b = this.out.getContext('2d'); b.save(); b.imageSmoothingQuality = 'high'; b.filter = `blur(${7 * u}px)`; b.globalAlpha = 0.8; b.drawImage(this.glow, 0, 0, W, H); b.filter = 'none'; b.globalAlpha = 1; b.drawImage(this.glow, 0, 0, W, H); b.restore();
  }
  /** One source picture with every change that has happened by now. `state` is { paints, banner, taxi, scan }. */
  async dress(frame, n, state) {
    await this.ready(); const b = this.out.getContext('2d'); b.drawImage(frame, 0, 0); if (state.scan) this.src = b.getImageData(0, 0, this.W, this.H).data;
    if (state.paints.some((p) => !p.off)) this.repaint(frame, n, this.colours(state.paints.map((p) => ({ ...p, rgb: hex(p.color), taxi: p.taxi ? this.taxi() : null }))), await this.mask(n));
    if (state.banner) this.banner(n, state.banner); if (state.taxi !== null) this.sign(n, state.taxi); if (state.scan) await this.scan(n, state.scan.secs, state.scan.k); return this.out;
  }
}
