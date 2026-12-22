// What happens in the footage: shots, faces, subject, camera movement, sounds, visible text, and which cameras
// filmed the same moment. Everything runs on this Mac on a small proxy, once per source, and is cached.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { APP_ROOT, HOME, ClippyError, ffmpeg, readJson, round3, run, watched, writeJson } from './util.js';
import * as store from './store.js';
import { workAudio, workVideo } from './media.js';
import { listenFor, match } from './sync.js';

const VERSION = 1; const RATE = 4;
const file = (pid, id) => store.dir(pid, 'analysis', `${id}.json`);
export const analysisOf = (pid, id) => readJson(file(pid, id), null);
export const proxy = (pid, m) => store.dir(pid, 'work', `${m.id}.proxy.mp4`);

let building;
/** The helper is compiled once from native/eyes.swift. Without Apple's compiler Clippy still edits, just half blind. */
export function eyes() {
  building ??= (async () => {
    const source = path.join(APP_ROOT, 'native', 'eyes.swift');
    const out = path.join(HOME, 'tools', `eyes-${createHash('sha256').update(fs.readFileSync(source)).digest('hex').slice(0, 10)}`);
    if (fs.existsSync(out)) return out;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    try { await run('/usr/bin/swiftc', ['-O', '-o', `${out}.part`, source], { timeout: 180_000 }); fs.renameSync(`${out}.part`, out); return out; }
    catch (e) { console.error('Clippy cannot use on-device vision:', e.detail || e.message); return null; }
  })();
  return building;
}

export const ask = async (args) => { const bin = await eyes(); if (!bin) return []; try { return JSON.parse((await run(bin, args, { timeout: 15 * 60_000 })).stdout); } catch { return []; } };

export async function makeProxy(input, out, fps) {
  if (fs.existsSync(out)) return;
  await ffmpeg(['-i', input, '-an', '-vf', `scale='if(gt(iw,ih),-2,480)':'if(gt(iw,ih),480,-2)',fps=${fps},format=yuv420p`, '-c:v', 'h264_videotoolbox', '-b:v', '2M', '-g', String(fps), '-bf', '0', `${out}.part.mp4`]);
  fs.renameSync(`${out}.part.mp4`, out);
}

/** Where the picture changes to a different shot, in seconds. */
export async function shotsOf(video) {
  const { stderr } = await watched(['-hide_banner', '-nostdin', '-i', video, '-vf', "select='gt(scene,0.32)',showinfo", '-f', 'null', '-'], { stall: 15 * 60_000, log: 4e6 }); // says nothing until it meets a cut, and a long clip has many
  return [...stderr.matchAll(/pts_time:([\d.]+)/g)].map((m) => round3(Number(m[1])));
}

// Names from Apple's sound classifier worth telling an editor about, grouped by what they mean for a cut.
const SOUNDS = { laughter: /laugh|giggl|chuckl/, horn: /car_horn|air_horn|truck_horn|vehicle_horn/, engine: /engine|revving|race_car|motorcycle|skidding/, music: /^music$|singing/, cheering: /cheer|applause|clapping|crowd/, shouting: /shout|scream|yell|battle_cry/, siren: /siren/, dog: /dog/, bang: /gunshot|explosion|firecracker|boom|thump/ };

/** Half-second classifications joined into events. */
export function soundEvents(heard) {
  const open = {}; const events = [];
  for (const w of heard) for (const [kind, pattern] of Object.entries(SOUNDS)) {
    const best = Math.max(0, ...w.heard.filter(([n]) => pattern.test(n)).map(([, c]) => c));
    if (best < 0.42) continue;
    const e = open[kind];
    if (e && w.t - e.to < 0.6) { e.to = w.t + w.d; e.sure = Math.max(e.sure, best); }
    else { open[kind] = { kind, from: w.t, to: w.t + w.d, sure: best }; events.push(open[kind]); }
  }
  return events.map((e) => ({ ...e, from: round3(e.from), to: round3(e.to) })).sort((a, b) => a.from - b.from);
}

export const soundsOf = async (wav) => soundEvents(await ask(['listen', wav]));

/** The thing to keep in frame at each sample: the biggest face, else the biggest person, else what stands out. */
export function subjectPath(samples) {
  const big = (l) => l?.reduce((a, b) => (b[2] * b[3] > a[2] * a[3] ? b : a));
  let last = null;
  return samples.map((s) => {
    let b = big(s.faces);
    if (b && s.faces.length > 1 && last) b = s.faces.reduce((a, x) => (far(x, last) < far(a, last) && x[2] * x[3] > b[2] * b[3] * 0.4 ? x : a), b);
    b ??= big(s.people) ?? s.subject;
    if (b) last = [b[0] + b[2] / 2, b[1] + b[3] / 2];
    return [s.t, ...(last || [0.5, 0.5])].map(round3);
  });
}
const far = (b, [x, y]) => Math.hypot(b[0] + b[2] / 2 - x, b[1] + b[3] / 2 - y);

export async function analyze(pid, m) {
  if (m.kind !== 'video' || analysisOf(pid, m.id)?.version === VERSION) return;
  const small = proxy(pid, m); await makeProxy(workVideo(pid, m), small, m.fps);
  const [samples, moves, heard, shots] = await Promise.all([ask(['look', small, String(RATE)]), ask(['motion', small]), m.hasAudio ? ask(['listen', workAudio(pid, m)]) : [], shotsOf(small)]);
  const speed = moves.map(([x, y]) => Math.hypot(x, y));
  const steady = (a, b) => { const s = speed.slice(Math.floor(a * m.fps), Math.ceil(b * m.fps)); return s.length ? s.reduce((n, v) => n + v, 0) / s.length : 0; };
  const movement = []; // a word per two seconds, joined: enough to know where the camera whips about
  for (let t = 0; t < m.duration; t += 2) { const v = steady(t, t + 2); const kind = v < 0.002 ? 'still' : v < 0.009 ? 'moving' : 'fast'; const l = movement.at(-1); if (l?.kind === kind) l.to = Math.min(m.duration, t + 2); else movement.push({ kind, from: t, to: Math.min(m.duration, t + 2) }); }
  const smiles = samples.filter((s) => s.smiles).map((s) => s.t);
  const text = []; for (const s of samples) for (const line of s.text || []) if (!text.some((x) => x.text === line)) text.push({ at: s.t, text: line.slice(0, 80) });
  const labels = {}; for (const s of samples) for (const l of s.labels || []) labels[l] = (labels[l] || 0) + 1;
  writeJson(file(pid, m.id), { version: VERSION, media: m.id, shots, subject: subjectPath(samples), faces: samples.filter((s) => s.faces).map((s) => ({ t: s.t, boxes: s.faces })), smiles, text: text.slice(0, 40),
    labels: Object.entries(labels).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k]) => k), sounds: soundEvents(heard), movement, motion: moves });
}

/** Pairs of videos that recorded the same moment. The clocks must say they overlap: sound alone pairs strangers. */
export async function syncOf(pid) {
  const videos = store.get(pid).media.filter((m) => m.kind === 'video' && m.hasAudio && m.recordedAt); const key = videos.map((m) => m.id).join();
  const f = store.dir(pid, 'analysis', 'sync.json'); const saved = readJson(f, null); if (saved?.key === key) return saved.pairs;
  const pairs = []; const heard = new Map(); const listen = async (m) => { if (!heard.has(m.id)) heard.set(m.id, await listenFor(workAudio(pid, m))); return heard.get(m.id); };
  for (let i = 0; i < videos.length; i++) for (let j = i + 1; j < videos.length; j++) {
    const [a, b] = [videos[i], videos[j]]; const near = (new Date(b.recordedAt) - new Date(a.recordedAt)) / 1000;
    if (near > a.duration - 3 || near < 3 - b.duration) continue;
    const s = match(await listen(a), await listen(b), near); if (s?.stands > 6) pairs.push({ a: a.id, b: b.id, offset: s.offset, sure: s.stands });
  }
  writeJson(f, { key, pairs }); return pairs;
}

const stamp = (t) => `${Math.floor(t / 60)}\\:${String(Math.floor(t % 60)).padStart(2, '0')}.${Math.floor((t % 1) * 10)}`;
/** Moments worth a look: spread evenly, plus just after each change of shot and at smiles and sounds. */
export function moments(duration, a, count) {
  const special = [...(a?.shots || []).map((t) => t + 0.2), ...(a?.smiles || []), ...(a?.sounds || []).filter((s) => s.kind !== 'music').map((s) => s.from + 0.3)];
  const even = Array.from({ length: count }, (_, i) => (duration * (i + 0.5)) / count); const picked = [];
  for (const t of [...even.filter((_, i) => i % 2 === 0), ...special, ...even]) if (picked.length < count && t < duration - 0.05 && picked.every((p) => Math.abs(p - t) > Math.min(0.5, duration / count / 2))) picked.push(round3(t));
  return picked.sort((x, y) => x - y);
}
const FONT = '/System/Library/Fonts/Supplemental/Arial Bold.ttf';
/** One picture of many moments, each stamped with its time, so an assistant can look without watching. */
export async function sheet(video, times, out, { columns = 4, width = 270 } = {}) {
  const dir = fs.mkdtempSync(`${out}.`);
  try {
    // Each frame is its own quick seek; a few at a time keeps the Mac responsive.
    const jobs = times.map((t, i) => () => watched(['-v', 'error', '-nostdin', '-y', '-ss', String(t), '-i', video, '-frames:v', '1', '-vf', `scale=${width}:-2`, path.join(dir, `${String(i).padStart(3, '0')}.png`)]));
    for (let i = 0; i < jobs.length; i += 6) await Promise.all(jobs.slice(i, i + 6).map((j) => j()));
    const { createCanvas, loadImage, GlobalFonts } = await import('@napi-rs/canvas'); if (fs.existsSync(FONT)) GlobalFonts.registerFromPath(FONT, 'Sheet');
    const got = []; for (const [i, t] of times.entries()) { const f = path.join(dir, `${String(i).padStart(3, '0')}.png`); if (fs.existsSync(f)) got.push([t, await loadImage(f)]); }
    if (!got.length) throw new ClippyError('no_frames', 'Clippy could not read pictures from that video.');
    const h = Math.max(...got.map(([, i]) => i.height)); const cols = Math.min(columns, got.length); const c = createCanvas(cols * width, Math.ceil(got.length / cols) * h); const x = c.getContext('2d');
    got.forEach(([t, img], i) => { const [px, py] = [(i % cols) * width, Math.floor(i / cols) * h]; x.drawImage(img, px, py); x.font = '22px Sheet, sans-serif'; const s = stamp(t).replace('\\', ''); x.fillStyle = '#000c'; x.fillRect(px, py, x.measureText(s).width + 14, 30); x.fillStyle = '#ff0'; x.fillText(s, px + 7, py + 23); });
    fs.writeFileSync(out, c.toBuffer('image/jpeg', 72)); return out;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** How a finished video is put together, measured: used for references, whose own content must never leak into an edit. */
export async function rhythm(video, wav, duration) {
  const [shots, heard] = await Promise.all([shotsOf(video), wav ? ask(['listen', wav]) : []]);
  const cuts = shots.length; const edges = [0, ...shots, duration]; const lengths = edges.slice(1).map((t, i) => round3(t - edges[i])).sort((a, b) => a - b);
  return { duration, cuts, cutsPerMinute: round3((cuts / Math.max(duration, 1)) * 60), typicalShotSeconds: lengths[lengths.length >> 1], shortestShotSeconds: lengths[0], cutTimes: shots.slice(0, 40), sounds: soundEvents(heard).slice(0, 20) };
}
