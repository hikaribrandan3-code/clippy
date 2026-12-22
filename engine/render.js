// A compiled timeline to a finished video. Each output frame is composed from decoded footage, so every effect is
// exact, repeatable and written in plain code. Proxies are for looking; this always reads the full working copy.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createCanvas, ImageData, loadImage } from '@napi-rs/canvas';
import { ClippyError, diskFull, ffmpeg, findBin, outOfSpace, stalled, stallGuard } from './util.js';
import * as store from './store.js';
import { probe, thumbnail, workAudio, workVideo } from './media.js';
import { analysisOf } from './analyze.js';
import { upgrade } from './plan.js';
import { mix, RATE } from './mix.js';
import { carState, commandPainter, commandSounds } from './commands.js';
import { CAR_ACTIONS, followCar } from './car.js';
import { prepareRoom } from './room.js';
import { levelsOf } from './transcribe.js';
import { commentsOffFaces, keepOffFaces, painter, useFont } from './draw.js';

/** Frames of one working copy, read forwards. Jumps back or far ahead restart the reader. */
export class Footage {
  constructor(file, m, grade) { Object.assign(this, { file, w: m.width, h: m.height, fps: m.fps, grade, last: Math.max(0, Math.floor(m.duration * m.fps) - 1), ring: [], next: -1 }); this.bytes = this.w * this.h * 4; }
  start(n) {
    this.stop(); this.next = n; this.left = null;
    const filter = `scale=in_color_matrix=bt709:in_range=tv:out_range=pc${this.grade ? `,${this.grade}` : ''},format=rgba`;
    this.child = spawn(findBin('ffmpeg', 'CLIPPY_FFMPEG'), ['-v', 'error', '-nostdin', '-ss', String(Math.max(0, (n - 0.25) / this.fps)), '-i', this.file, '-an', '-vf', filter, '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
    this.chunks = this.child.stdout[Symbol.asyncIterator](); const child = this.child; child.on('error', () => {});
    this.guard = stallGuard(() => { this.stuck = true; child.kill('SIGKILL'); }); this.guard.waiting = false; // it is only late when somebody is waiting for a picture
  }
  async read() {
    const out = Buffer.allocUnsafe(this.bytes); let have = 0;
    while (have < this.bytes) {
      let c = this.left; this.left = null; if (!c) { this.guard.waiting = true; const r = await this.chunks.next(); this.guard.waiting = false; this.guard.beat(); if (this.stuck) throw stalled(); if (r.done) return null; c = r.value; }
      const n = Math.min(c.length, this.bytes - have); c.copy(out, have, 0, n); have += n; if (n < c.length) this.left = c.subarray(n);
    }
    return out;
  }
  async at(n) {
    n = Math.min(this.last, Math.max(0, n)); const hit = this.ring.find((r) => r.n === n); if (hit) return hit.canvas;
    if (!this.child || n < this.next || n > this.next + 60) this.start(n);
    let data; while (this.next <= n) { data = await this.read(); if (!data) break; this.next++; }
    if (!data) { this.last = Math.min(this.last, Math.max(0, this.next - 1)); const best = this.ring.at(-1); if (best) return best.canvas; throw new ClippyError('bad_source', 'Part of a video could not be read.'); }
    const slot = this.ring.length < 3 ? { canvas: createCanvas(this.w, this.h) } : this.ring.shift(); slot.n = n;
    slot.canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.buffer, data.byteOffset, this.bytes), this.w, this.h), 0, 0); this.ring.push(slot); return slot.canvas;
  }
  stop() { this.guard?.stop(); this.child?.kill('SIGKILL'); this.child = null; }
}

const LOOKS = { vivid: 'eq=contrast=1.08:saturation=1.32', warm: 'colorbalance=rm=.06:bm=-.07:rh=.04:bh=-.05,eq=saturation=1.08', cool: 'colorbalance=rm=-.05:bm=.07:bh=.05', cinematic: 'colorbalance=rs=-.05:bs=.07:rh=.06:bh=-.06,eq=contrast=1.12:saturation=.92', vintage: "curves=preset=vintage,eq=saturation=.85", black_and_white: 'hue=s=0,eq=contrast=1.1' };
export const grading = (c) => [LOOKS[c.look], (c.brightness || c.contrast || c.saturation) && `eq=brightness=${(c.brightness * 0.3).toFixed(3)}:contrast=${(1 + c.contrast * 0.5).toFixed(3)}:saturation=${(1 + c.saturation).toFixed(3)}`].filter(Boolean).join(',');

/** A smooth path through [time, x, y] samples. A wider blur gives a calmer camera. */
export function glide(points, sigma) {
  if (!points?.length) return () => [0.5, 0.5];
  return (t) => { let x = 0, y = 0, sum = 0; for (const [s, px, py] of points) { const d = (s - t) / sigma; if (d < -3 || d > 3) continue; const g = Math.exp(-0.5 * d * d); x += px * g; y += py * g; sum += g; } if (!sum) { const p = points.reduce((a, b) => (Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a)); return [p[1], p[2]]; } return [x / sum, y / sum]; };
}
/** The tracker sometimes matches the wrong thing for a frame. Anything far from its neighbours is replaced by what they say. */
export function believable(motion) {
  const middle = (i, k) => { const near = motion.slice(Math.max(0, i - 3), i + 4).map((m) => m[k]).sort((a, b) => a - b); return near[near.length >> 1]; };
  return motion.map((m, i) => { const c = [middle(i, 0), middle(i, 1)]; return Math.hypot(m[0] - c[0], m[1] - c[1]) > 0.06 ? c : m; });
}
/**
 * How far to nudge each frame so a shaky path becomes a smooth one, as a fraction of the picture. During a real pan the
 * nudge would hit the edge of the spare picture and make things worse, so it fades out around those moments.
 */
export function steadying(motion, fps) {
  if (!motion?.length) return null; const LIMIT = 0.04; let [x, y] = [0, 0]; const path = believable(motion).map(([dx, dy]) => [x += dx, y += dy]);
  const smooth = (list, secs) => { const s = secs * fps; const r = Math.ceil(s * 2.5); const k = Array.from({ length: r * 2 + 1 }, (_, i) => Math.exp(-0.5 * ((i - r) / s) ** 2)); return list.map((_, i) => { let v = 0, w = 0; for (let j = Math.max(-r, -i); j <= Math.min(r, list.length - 1 - i); j++) { v += list[i + j] * k[j + r]; w += k[j + r]; } return v / w; }); };
  const [sx, sy] = [smooth(path.map((p) => p[0]), 0.2), smooth(path.map((p) => p[1]), 0.2)]; const want = path.map((p, i) => [sx[i] - p[0], sy[i] - p[1]]); const reach = Math.round(fps * 0.4);
  const ease = smooth(want.map((_, i) => { let most = 0; for (let j = Math.max(0, i - reach); j <= Math.min(want.length - 1, i + reach); j++) most = Math.max(most, Math.abs(want[j][0]), Math.abs(want[j][1])); return Math.min(1, LIMIT / Math.max(most, 1e-9)); }), 0.16);
  return want.map((w, i) => w.map((v) => Math.min(LIMIT, Math.max(-LIMIT, v * ease[i]))));
}

const ease = (p) => { p = Math.min(1, Math.max(0, p)); return p * p * (3 - 2 * p); };
const FIXED = { center: [0.5, 0.5], left: [0.2, 0.5], right: [0.8, 0.5], top: [0.5, 0.2], bottom: [0.5, 0.8] };
/** Zoom and aim at an output frame. */
export function camera(t, n, seg, sourceTime, aim) {
  let zoom = 1; let [x, y] = seg.focus && seg.focus !== 'auto' ? FIXED[seg.focus] : aim(seg.media, sourceTime, 'calm'); let [dx, dy] = [0, 0];
  for (const e of t.effects) {
    if (n < e.from || n >= e.to) continue; const p = (n - e.from) / t.fps, left = (e.to - n) / t.fps; const target = e.x >= 0 && e.y >= 0 ? [e.x, e.y] : aim(seg.media, sourceTime, e.type === 'follow' ? 'close' : 'calm'); let z = 1;
    if (e.type === 'punch_in') z = 1 + (e.amount - 1) * Math.min(ease((p + 1 / t.fps) / 0.1), ease(left / 0.1));
    if (e.type === 'zoom_in') z = 1 + (e.amount - 1) * Math.min(ease((n - e.from) / Math.max(1, e.to - e.from - 0.2 * t.fps)), e.to >= seg.at + seg.len ? 1 : ease(left / 0.2));
    if (e.type === 'follow') z = 1 + (e.amount - 1) * Math.min(ease(p / 0.35), ease(left / 0.35));
    if (e.type === 'shake') { const k = 0.022 * e.amount * Math.min(1, left / 0.2); dx += Math.sin(n * 12.99) * k; dy += Math.sin(n * 78.23) * k; z = 1 + 0.05 * e.amount; }
    if (z > 1) { const pull = e.type === 'shake' ? 0 : Math.min(1, (z - 1) / Math.max(0.01, e.amount - 1)); x += (target[0] - x) * pull; y += (target[1] - y) * pull; zoom *= z; }
  }
  return { zoom, x, y, dx, dy };
}
/** Fill a box with a picture, aimed at a point, without ever showing past its edges. */
function cover(ctx, img, [bx, by, bw, bh], { zoom = 1, x = 0.5, y = 0.5, dx = 0, dy = 0 } = {}) {
  const k = Math.max(bw / img.width, bh / img.height) * zoom; const [w, h] = [bw / k, bh / k]; const fit = (v, size, view) => Math.min(size - view, Math.max(0, v));
  ctx.drawImage(img, fit((x + dx) * img.width - w / 2, img.width, w), fit((y + dy) * img.height - h / 2, img.height, h), w, h, bx, by, bw, bh);
}

/** Older timelines had plain cuts and b-roll only. */
function modern(t) { return { effects: [], texts: [], reactions: [], sounds: [], voiceovers: [], commands: [], ...t, segments: t.segments.map((s, i) => ({ len: s.to - s.from, speed: 1, clip: i, focus: 'center', fit: 'fill', label: '', transition: 'none', ...s })), layers: t.layers ?? (t.broll || []).map((b) => ({ ...b, source: 0, layout: 'full', volume: 0 })) }; }

/** Follow the car in every video a spoken order changes. What cannot be done is left out of the picture and reported. */
export async function prepareCars(pid, t, media, { mark, onProgress = () => {} } = {}) {
  const cars = new Map(); const notes = []; const ids = [...new Set((t.commands || []).filter((c) => CAR_ACTIONS.includes(c.action) && c.done !== null).map((c) => c.media))];
  for (const id of ids) {
    const m = media.find((x) => x.id === id); const mine = t.commands.filter((c) => c.media === id && CAR_ACTIONS.includes(c.action) && c.done !== null); const start = Math.min(...t.commands.filter((c) => c.media === id && mine[0].from - c.from < 20 * t.fps).map((c) => c.from)); const stop = Math.max(...mine.map((c) => c.done)) + 8 * t.fps; let lo = Infinity, hi = -1;
    for (const s of t.segments) if (s.media === id && s.at + s.len > start && s.at < stop) { lo = Math.min(lo, s.from + Math.max(0, start - s.at) * s.speed); hi = Math.max(hi, Math.min(s.to, s.from + (stop - s.at) * s.speed)); } if (hi < 0) continue;
    const shown = (c) => { const s = t.segments.findLast((x) => x.at <= c.done); return Math.floor(s.from + (c.done - s.at) * s.speed); };
    try { const car = await followCar(pid, m, Math.floor(lo), Math.ceil(hi), { mark, moments: mine.map(shown), onProgress }); const lost = mine.filter((c) => !car.has(shown(c))); if (lost.length === mine.length) throw new ClippyError('car_lost', 'The camera moved too much for Clippy to keep hold of the car.'); for (const c of lost) { notes.push({ done: c.doneText, why: 'The camera moved too much there for Clippy to keep hold of the car.' }); c.action = 'none'; c.done = null; } cars.set(id, car); }
    catch (e) { if (!(e instanceof ClippyError) || ['plan_limit', 'not_connected', 'assistant_failed', 'assistant_unclear', 'tool_failed'].includes(e.code)) throw e; for (const c of mine) { notes.push({ done: c.doneText, why: e.message }); c.action = 'none'; c.done = null; } }
  }
  return { cars, notes };
}

const halves = { half_top: ['top', 'bottom'], half_bottom: ['bottom', 'top'] };
export async function render(pid, plan, media, { onProgress, onCar, markCar, assets = [] } = {}) {
  const t = modern(structuredClone(plan.timeline)); const edit = upgrade(plan.edit); const { fps, width: W, height: H, frames, duration } = t; const byId = new Map(media.map((m) => [m.id, m]));
  const tmp = store.dir(pid, 'work', `render-v${plan.version}-${process.pid}`); fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });
  const out = store.dir(pid, 'exports', `v${plan.version}.mp4`); const partial = path.join(tmp, 'out.mp4'); const readers = new Map(); const grade = grading(edit.colour);
  const footage = (id, use) => { const key = `${use}:${id}`; if (!readers.has(key)) readers.set(key, new Footage(workVideo(pid, byId.get(id)), byId.get(id), grade)); return readers.get(key); };
  let encoder, guard, stuck = false;
  try {
    const { cars, notes } = await prepareCars(pid, t, media, { mark: markCar, onProgress: onCar }); t.sounds.push(...commandSounds(t.commands, fps, frames));
    const seen = new Map(); const known = (id) => { if (!seen.has(id)) { const a = analysisOf(pid, id); seen.set(id, { calm: glide(a?.subject, 0.9), close: glide(a?.subject, 0.3), steady: t.segments.some((s) => s.media === id && s.steady) ? steadying(a?.motion, fps) : null, faces: a?.faces || [] }); } return seen.get(id); };
    const aim = (id, sec, how) => known(id)[how](sec);
    const picture = async (file, name) => { const png = path.join(tmp, `${name}.png`); await ffmpeg(['-i', file, '-frames:v', '1', '-vf', `scale='min(2160,iw)':-2`, '-update', '1', png]); return loadImage(png); };
    const photos = new Map(); for (const l of t.layers) { const m = byId.get(l.media); if (m?.kind === 'photo' && !photos.has(m.id)) photos.set(m.id, await picture(store.dir(pid, 'media', m.file), m.id)); }
    const font = assets.find((a) => a.kind === 'font' && a.id === edit.captions.font); if (font) useFont(font.id, font.file);
    const mark = assets.find((a) => a.id === edit.graphics.logo)?.file ?? (byId.get(edit.graphics.logo) && store.dir(pid, 'media', byId.get(edit.graphics.logo).file)); const logo = mark ? await picture(mark, 'logo') : null;

    const segAt = (n) => t.segments.findLast((s) => s.at <= n); const sourceAt = (n) => { const s = segAt(n); return s.from + (n - s.at) * s.speed; };
    const room = await prepareRoom(pid, plan.version, t, media, sourceAt, segAt, onCar); if (room) { t.sounds.push(...room.sounds); notes.push(...room.notes); await room.plan(async (id, n) => { const r = new Footage(workVideo(pid, byId.get(id)), byId.get(id), grade); try { return await r.at(n); } finally { r.stop(); } }); }
    const isTall = (seg) => room?.isTall(seg.media) && seg.fit === 'fill';
    const facesAt = (n) => { const s = segAt(n); const m = byId.get(s.media); const sec = sourceAt(n) / fps; const f = known(s.media).faces.reduce((a, b) => (Math.abs(b.t - sec) < Math.abs((a?.t ?? 1e9) - sec) ? b : a), null); if (!f || Math.abs(f.t - sec) > 0.4) return [];
      const c = camera(t, n, s, sec, aim); const k = Math.max(W / m.width, H / m.height) * c.zoom; const [vw, vh] = [W / k / m.width, H / k / m.height]; const x0 = Math.min(1 - vw, Math.max(0, c.x - vw / 2)), y0 = Math.min(1 - vh, Math.max(0, c.y - vh / 2)); return f.boxes.map(([x, y, w, h]) => [(x - x0) / vw, (y - y0) / vh, w / vw, h / vh]).filter(([x, , w]) => x + w > 0.05 && x < 0.95); };
    if (edit.captions.position === 'auto') keepOffFaces(t, (n) => facesAt(n).filter(([x, , w]) => x + w > 0.12 && x < 0.88)); commentsOffFaces(t, facesAt);
    const paint = painter(t, edit, { logo }); const levels = new Map(); const loud = (n) => { n = Math.max(0, Math.round(n)); if (n >= frames) return 0; const s = segAt(n); if (!levels.has(s.media)) { const l = levelsOf(pid, s.media); const top = [...l].sort((a, b) => a - b)[Math.floor(l.length * 0.97)] ?? -20; levels.set(s.media, { l, top }); } const { l, top } = levels.get(s.media); const v = l[Math.round(sourceAt(n) / fps * 100)] ?? -120; return Math.min(1, Math.max(0, (v - top + 24) / 26)) ** 1.6; };
    const orders = commandPainter(t, { loud }); const dressed = async (img, id, f, n) => { const car = cars.get(id); const state = car && carState(t.commands, id, n, fps); if (!state) return img; return car.has(f) ? car.dress(img, f, state) : img; };
    /** Where a point of the source picture ends up on screen. */
    const onScreen = (img, cam) => { const k = Math.max(W / img.width, H / img.height) * cam.zoom; const w = W / k, h = H / k; const x0 = Math.min(img.width - w, Math.max(0, (cam.x + cam.dx) * img.width - w / 2)), y0 = Math.min(img.height - h, Math.max(0, (cam.y + cam.dy) * img.height - h / 2)); return ([x, y]) => [(x - x0) * k, (y - y0) * k]; }; let rest = null;

    const sound = path.join(tmp, 'sound.f32'); await mix(t, edit.audio, (id) => workAudio(pid, byId.get(id)), sound);
    let err = ''; encoder = spawn(findBin('ffmpeg', 'CLIPPY_FFMPEG'), ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(fps), '-i', '-', '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', sound,
      '-map', '0:v', '-map', '1:a', '-vf', 'scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p', '-af', `loudnorm=I=-14:TP=-2:LRA=11,aresample=${RATE},alimiter=limit=0.74:attack=2:release=60:level=disabled:latency=1`, '-frames:v', String(frames), '-t', String(frames / fps),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-maxrate', '14M', '-bufsize', '28M', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', partial], { stdio: ['pipe', 'ignore', 'pipe'] });
    encoder.stderr.on('data', (d) => { err = (err + d).slice(-2000); }); encoder.stdin.on('error', () => {}); const ended = new Promise((ok) => encoder.on('close', ok)); guard = stallGuard(() => { stuck = true; encoder.kill('SIGKILL'); }); guard.waiting = false;

    const view = createCanvas(W, H); const ctx = view.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    const clean = createCanvas(W, H); const cc = clean.getContext('2d'); const before = createCanvas(W, H); const small = createCanvas(Math.ceil(W / 28), Math.ceil(H / 28)); const TURN = Math.round(fps * 0.3);
    for (let n = 0; n < frames; n++) {
      const seg = segAt(n); const held = t.effects.find((e) => (e.type === 'paparazzi' || e.type === 'freeze') && n >= e.from && n < e.to && e.from >= seg.at);
      const at = sourceAt(held ? held.from : n); const reader = footage(seg.media, 'main'); let base = Math.floor(at + 1e-6);
      // When the camera swings away from a changed car, hold the last good picture for a moment instead of showing it change back.
      const car = cars.get(seg.media); if (car && !car.has(base) && base > car.last && base - car.last < fps * 2.5 && carState(t.commands, seg.media, n, fps)) base = car.last;
      let img = await dressed(await reader.at(base), seg.media, base, n);
      const cam = camera(t, held ? held.from : n, seg, at / fps, aim); if (seg.steady) { const s = known(seg.media).steady?.[base]; if (s) { cam.zoom *= 1.09; cam.dx -= s[0]; cam.dy -= s[1]; } }
      const layers = t.layers.filter((l) => n >= l.from && n < l.to); const split = layers.find((l) => halves[l.layout]); const region = (side) => [0, side === 'top' ? 0 : H / 2, W, H / 2]; const main = split ? region(halves[split.layout][1]) : [0, 0, W, H];
      if (n === seg.at && seg.transition !== 'none') before.getContext('2d').drawImage(clean, 0, 0);
      const draw = (picture) => { if (seg.fit === 'blur') { const s = small.getContext('2d'); s.imageSmoothingEnabled = true; cover(s, picture, [0, 0, small.width, small.height]); cc.drawImage(small, ...main); cc.fillStyle = 'rgba(0,0,0,.25)'; cc.fillRect(...main); const k = Math.min(main[2] / picture.width, main[3] / picture.height) * cam.zoom; const [w, h] = [picture.width * k, picture.height * k]; cc.save(); cc.beginPath(); cc.rect(...main); cc.clip(); cc.drawImage(picture, main[0] + (main[2] - w) / 2, main[1] + (main[3] - h) / 2, w, h); cc.restore(); } else if (isTall(seg) && !split && cam.zoom === 1) room.tall(cc, picture, seg.media, base); else cover(cc, picture, main, cam); };
      draw(img); const blend = at - base; if (seg.speed < 1 && !held && blend > 0.08) { img = await dressed(await reader.at(base + 1), seg.media, base + 1, n); cc.globalAlpha = blend; draw(img); cc.globalAlpha = 1; }
      for (const l of layers) {
        const m = byId.get(l.media); const p = m.kind === 'photo' ? photos.get(m.id) : await footage(l.media, `layer${t.layers.indexOf(l)}`).at(l.source + n - l.from); const [ax, ay] = m.kind === 'photo' ? [0.5, 0.5] : aim(l.media, (l.source + n - l.from) / fps, 'calm');
        if (l.layout === 'full') cover(cc, p, [0, 0, W, H], { x: ax, y: ay }); else if (halves[l.layout]) { cover(cc, p, region(halves[l.layout][0]), { x: ax, y: ay }); cc.fillStyle = '#fff'; cc.fillRect(0, H / 2 - 2, W, 4); }
        else { const [w, k] = [W * 0.36, Math.min(1.45, Math.max(0.7, p.height / p.width))]; const h = w * k; const x = l.layout.endsWith('left') ? W * 0.05 : W * 0.95 - w; const y = l.layout.includes('top') ? H * 0.125 : H * 0.6 - h; const s = Math.min(1, ease((n - l.from + 1) / (fps * 0.2))); cc.save(); cc.globalAlpha = s; cc.beginPath(); cc.roundRect(x, y, w, h, 30 * (W / 1080)); cc.save(); cc.clip(); cover(cc, p, [x, y, w, h], { x: ax, y: ay }); cc.restore(); cc.strokeStyle = '#fff'; cc.lineWidth = 6 * (W / 1080); cc.stroke(); cc.restore(); }
      }
      const grey = held?.type === 'paparazzi' || t.effects.some((e) => e.type === 'black_and_white' && n >= e.from && n < e.to);
      if (grey) { cc.globalCompositeOperation = 'saturation'; cc.fillStyle = '#808080'; cc.fillRect(0, 0, W, H); cc.globalCompositeOperation = 'source-over'; }
      ctx.drawImage(clean, 0, 0);
      const p = (n - seg.at + 1) / TURN;
      if (seg.transition !== 'none' && p < 1) { const q = ease(p);
        if (seg.transition === 'dissolve') { ctx.globalAlpha = 1 - q; ctx.drawImage(before, 0, 0); }
        if (seg.transition === 'fade_black') { if (p < 0.5) ctx.drawImage(before, 0, 0); ctx.globalAlpha = 1 - Math.abs(p * 2 - 1); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
        if (seg.transition === 'flash') { ctx.globalAlpha = 1 - q; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); }
        if (seg.transition === 'slide') { ctx.drawImage(before, -W * q, 0); ctx.drawImage(clean, W * (1 - q), 0); }
        if (seg.transition === 'whip') for (let i = 0; i < 6; i++) { const off = -W * q - i * 0.05 * W * (1 - Math.abs(2 * q - 1)); ctx.globalAlpha = i ? 0.3 : 1; ctx.drawImage(before, off, 0); ctx.drawImage(clean, off + W, 0); }
        if (seg.transition === 'zoom') { const z = 1 + q * 0.5; ctx.globalAlpha = 1 - q; ctx.drawImage(before, (W - W * z) / 2, (H - H * z) / 2, W * z, H * z); }
        ctx.globalAlpha = 1; }
      for (const e of t.effects) if ((e.type === 'flash' || e.type === 'paparazzi') && n >= e.from) { const a = (e.type === 'flash' ? e.amount : 1) * (1 - (n - e.from) / (fps * 0.15)); if (a > 0) { ctx.globalAlpha = Math.min(1, a); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; } }
      let finger = null; if (room?.has(seg.media) && !split && !layers.some((l) => l.layout === 'full') && seg.fit === 'fill') { const whole = isTall(seg) && cam.zoom === 1; const k = whole ? W / img.width : Math.max(W / img.width, H / img.height) * cam.zoom; const [x, y] = whole ? [0, Math.round(H - img.height * k)] : onScreen(img, cam)([0, 0]); finger = room.draw(ctx, n, img, base, seg.media, { k, x, y, w: img.width, h: img.height }); }
      paint(ctx, n, seg);
      if (t.commands.length) {
        const scene = {}; if (car && !split && seg.fit === 'fill') { const place = onScreen(img, cam); if (car.has(base)) { scene.roof = place(car.at(base, ...car.map.roof)); const home = place(car.at(base, ...car.map.roof)); rest ??= home; scene.drift = [Math.max(-46, Math.min(46, (home[0] - rest[0]) * 0.28)), Math.max(-34, Math.min(34, (home[1] - rest[1]) * 0.22))].map((v) => v * W / 1080); } let x = 0, y = 0, w = 0; for (let i = -3; i <= 3; i++) { const p = car.track.tips[base + i]; if (p) { const g = Math.exp(-i * i / 5); x += p[0] * g; y += p[1] * g; w += g; } } if (w > 1.2) scene.tip = [...place([x / w * img.width, y / w * img.height]), Math.min(1, (w - 1.2) / 2)]; }
        if (finger) scene.tip = finger; orders(ctx, n, scene);
      }
      if (encoder.exitCode !== null) break;
      if (!encoder.stdin.write(Buffer.from(view.data()))) { guard.waiting = true; await Promise.race([new Promise((ok) => encoder.stdin.once('drain', ok)), ended]); guard.waiting = false; guard.beat(); }
      if (n % 5 === 0) onProgress?.(n / frames);
    }
    encoder.stdin.end(); guard.waiting = true; const code = await ended; if (stuck) throw stalled(); if (code !== 0 && outOfSpace(err)) throw diskFull(); if (code !== 0) throw new ClippyError('tool_failed', 'The video could not be written.', err);
    // Look at the result before calling it done.
    const made = await probe(partial);
    if (Math.abs(made.duration - duration) > 0.15 || made.width !== Math.round(W * Math.min(1, 1080 / Math.min(W, H)) / 2) * 2 || !made.hasAudio) throw new ClippyError('bad_render', 'The finished video did not match its plan, so it was not kept.', JSON.stringify({ made, duration }));
    await thumbnail(partial, store.dir(pid, 'exports', `v${plan.version}.jpg`), { duration });
    await ffmpeg(['-ss', String(Math.min(1, duration / 4)), '-t', '4', '-i', partial, '-an', '-vf', 'scale=200:-2,fps=15,format=yuv420p', '-c:v', 'libx264', '-crf', '30', '-preset', 'veryfast', '-movflags', '+faststart', store.dir(pid, 'exports', `v${plan.version}.loop.mp4`)]);
    fs.renameSync(partial, out);
    return { file: out, duration: made.duration, size: fs.statSync(out).size, width: W, height: H, ...(notes.length ? { notes } : {}) };
  } finally { guard?.stop(); encoder?.exitCode === null && encoder.kill('SIGKILL'); for (const r of readers.values()) r.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
}
