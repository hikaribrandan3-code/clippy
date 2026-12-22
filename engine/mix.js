// The sound of a cut: footage joined to the exact sample, then voiceover, music that ducks, and sound effects.
import fs from 'node:fs';
import { ClippyError, findBin, run } from './util.js';

export const RATE = 48000; const FADE = Math.round(RATE * 0.012);

/** Read a stretch of a 16-bit stereo WAV as floats. Past the end is silence. */
function reader(file) {
  const fd = fs.openSync(file, 'r'); const head = Buffer.alloc(4096); fs.readSync(fd, head, 0, 4096, 0); let at = 12;
  while (at + 8 < 4096) {
    const size = head.readUInt32LE(at + 4);
    if (head.toString('latin1', at, at + 4) === 'data') {
      const start = at + 8; const frames = Math.floor(Math.min(size, fs.fstatSync(fd).size - start) / 4);
      return { frames, close: () => fs.closeSync(fd), read(from, count) {
        const out = new Float32Array(count * 2); const skip = Math.max(0, -from); const have = Math.min(count, frames - from) - skip; if (have <= 0) return out;
        const buf = Buffer.alloc(have * 4); fs.readSync(fd, buf, 0, buf.length, start + (from + skip) * 4);
        const pcm = new Int16Array(buf.buffer, buf.byteOffset, have * 2); for (let i = 0; i < pcm.length; i++) out[skip * 2 + i] = pcm[i] / 32768; return out;
      } };
    }
    at += 8 + size + (size % 2);
  }
  fs.closeSync(fd); throw new ClippyError('bad_audio', 'The working audio could not be read.');
}

/** Change speed. Steady speech keeps its pitch; short ramps bend like tape, which is how slow motion should sound. */
async function stretch(data, speed, want) {
  const have = data.length / 2; if (have > RATE * 0.4 && speed >= 0.5 && speed <= 2) {
    const { stdout } = await run(findBin('ffmpeg', 'CLIPPY_FFMPEG'), ['-v', 'error', '-nostdin', '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', '-', '-af', `atempo=${speed}`, '-f', 'f32le', '-'], { input: Buffer.from(data.buffer, data.byteOffset, data.byteLength), binary: true });
    const got = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length - (stdout.length % 8))); const out = new Float32Array(want * 2); out.set(got.subarray(0, out.length)); return out;
  }
  const out = new Float32Array(want * 2);
  for (let i = 0; i < want; i++) { const p = (i * have) / want; const a = Math.floor(p), f = p - a; const b = Math.min(have - 1, a + 1); for (const c of [0, 1]) out[i * 2 + c] = data[a * 2 + c] * (1 - f) + data[b * 2 + c] * f; }
  return out;
}
const edges = (d, head, tail, n = FADE) => { const len = d.length / 2; const f = Math.min(n, len >> 1); for (let i = 0; i < f; i++) { const g = i / f; if (head) { d[i * 2] *= g; d[i * 2 + 1] *= g; } if (tail) { d[(len - 1 - i) * 2] *= g; d[(len - 1 - i) * 2 + 1] *= g; } } return d; };
const add = (to, d, at, gain) => { const o = at * 2; const n = Math.min(d.length, to.length - o); for (let i = Math.max(0, -o); i < n; i++) to[o + i] += d[i] * gain; };

/** Effects are made from noise and tones here, so there is nothing to license. Mono, one lasting sound each. */
export function effect(name) {
  const make = (secs, f) => { let seed = 7; const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 1073741823.5 - 1; }; const out = new Float32Array(Math.round(secs * RATE)); for (let i = 0; i < out.length; i++) out[i] = f(i / RATE, noise, i / out.length); return out; };
  const sin = (f, t) => Math.sin(2 * Math.PI * f * t); let low = 0; const chime = (f, t, d) => (sin(f, t) + 0.35 * sin(2 * f, t)) * Math.exp(-t * 7 / d) * Math.min(1, t * 300);
  return {
    shutter: () => make(0.16, (t, n) => { const hit = (s, g) => (t >= s && t < s + 0.05 ? Math.exp(-(t - s) * 100) * (0.5 * n() + 0.45 * sin(1114, t - s)) * g : 0); return hit(0, 1) + hit(0.093, 0.8); }),
    whoosh: () => make(0.45, (t, n, p) => { const open = 0.02 + 0.35 * Math.sin(Math.PI * p) ** 2; low += open * (n() - low); return low * Math.sin(Math.PI * p) ** 1.5 * 1.3; }),
    pop: () => make(0.1, (t) => sin(420 + 900 * t * 8, t) * Math.exp(-t * 45) * 0.8),
    ding: () => make(0.9, (t) => (sin(1568, t) * 0.5 + sin(3136, t) * 0.2 + sin(4710, t) * 0.08) * Math.exp(-t * 6)),
    boom: () => make(1.1, (t, n) => (sin(48 + 60 * Math.exp(-t * 14), t) * Math.exp(-t * 4) + n() * 0.18 * Math.exp(-t * 40)) * 0.95),
    riser: () => make(1.4, (t, n, p) => { low += (0.02 + 0.3 * p * p) * (n() - low); return (low * 0.9 + sin(180 + 700 * p * p, t) * 0.14) * p * p; }),
    bar_open: () => make(0.62, (t) => 0.3 * (chime(659, t, 0.35) + (t > 0.12 ? chime(988, t - 0.12, 0.5) : 0))),
    bar_close: () => make(0.45, (t) => 0.22 * (chime(988, t, 0.25) + (t > 0.1 ? chime(659, t - 0.1, 0.35) : 0))),
    bar_done: () => make(0.52, (t) => 0.2 * (chime(1318, t, 0.3) + (t > 0.07 ? chime(1976, t - 0.07, 0.45) : 0)) + (t < 0.12 ? 0.5 * sin(150 - 600 * t, t) * Math.exp(-t * 30) : 0)),
    sweep: () => make(0.6, (t, n, p) => { low += (0.04 + 0.3 * p) * (n() - low); return low * Math.sin(Math.PI * p) ** 1.5 * 0.8; }),
    car_horn: () => make(0.47, (t) => { const on = t < 0.14 ? [t, 0.14 - t] : t > 0.21 ? [t - 0.21, 0.47 - t] : null; return on ? 0.13 * (Math.tanh(4 * sin(415, t)) + Math.tanh(4 * sin(523, t))) * Math.min(1, on[0] * 120) * Math.min(1, on[1] * 60) : 0; }),
    screen_open: () => make(0.6, (t, n, p) => { low += (0.03 + 0.25 * p) * (n() - low); return low * Math.sin(Math.PI * p) ** 2 * 0.5 + 0.2 * (chime(523, t, 0.3) + (t > 0.09 ? chime(784, t - 0.09, 0.45) : 0)); }),
    screen_away: () => make(0.42, (t, n, p) => { low += (0.4 - 0.32 * p) * (n() - low); return low * Math.sin(Math.PI * p) ** 1.2 * 1.0; }),
    tap: () => make(0.12, (t) => (sin(980 - 2600 * t, t) * 0.5) * Math.exp(-t * 48) * Math.min(1, t * 900)),
    key: () => make(0.05, (t, n) => (n() * 0.35 + sin(1500, t) * 0.18) * Math.exp(-t * 130)),
    game_jump: () => make(0.16, (t) => 0.1 * Math.sign(sin(260 + 1500 * t, t)) * (1 - t / 0.16)),
    game_heart: () => make(0.2, (t) => 0.09 * Math.sign(sin(t < 0.06 ? 1175 : 1760, t)) * Math.exp(-t * 11)),
    click: () => make(0.03, (t, n) => (n() * 0.5 + sin(2400, t) * 0.4) * Math.exp(-t * 220)),
    record_scratch: () => make(0.5, (t, n, p) => { const w = Math.sin(2 * Math.PI * (3 * t + 6 * t * t)); low += (0.08 + 0.3 * Math.abs(w)) * (n() - low); return low * Math.abs(w) * (1 - p) * 1.4; }),
  }[name]();
}

/** Mix a timeline to one raw float file. `sound(id)` gives the working WAV for a source. */
export async function mix(t, audio, sound, out) {
  const per = RATE / t.fps; const total = Math.round(t.frames * per); const base = new Float32Array(total * 2); const files = new Map();
  const open = (id) => { if (!files.has(id)) files.set(id, reader(sound(id))); return files.get(id); };
  try {
    for (const [n, s] of t.segments.entries()) {
      const count = Math.round((s.to - s.from) * per); const want = Math.round(s.len * per); let d = open(s.media).read(Math.round(s.from * per), count);
      if (s.speed !== 1 || want !== count) d = await stretch(d, s.speed, want);
      const [p, q] = [t.segments[n - 1], t.segments[n + 1]]; const joined = (a, b) => a && b && a.media === b.media && a.to === b.from; // ramps run straight on
      add(base, edges(d, n > 0 && !joined(p, s), q && !joined(s, q)), Math.round(s.at * per), audio.voice);
    }
    if (audio.denoise) {
      const { stdout } = await run(findBin('ffmpeg', 'CLIPPY_FFMPEG'), ['-v', 'error', '-nostdin', '-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', '-', '-af', 'highpass=f=70,afftdn=nr=14:nf=-32:tn=1', '-f', 'f32le', '-'], { input: Buffer.from(base.buffer), binary: true });
      const clean = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length - (stdout.length % 8))); base.set(clean.subarray(0, base.length));
    }
    for (const l of t.layers) if (l.volume > 0) add(base, edges(open(l.media).read(Math.round(l.source * per), Math.round((l.to - l.from) * per)), true, true), Math.round(l.from * per), l.volume);
    for (const v of t.voiceovers) { const f = open(v.media); add(base, edges(f.read(0, Math.min(f.frames, total)), true, true), Math.round(v.at * per), v.volume); }
    if (audio.music) {
      const f = open(audio.music); const from = Math.round(audio.musicFrom * RATE); const song = f.read(from, total);
      const left = f.frames - from; if (left > RATE * 5 && left < total) for (let at = left - RATE; at < total; at += f.frames - RATE) { const loop = edges(f.read(0, Math.min(f.frames, total - at)), true, true, RATE); for (let i = 0; i < RATE && at + i < total; i++) { const g = 1 - i / RATE; song[(at + i) * 2] *= g; song[(at + i) * 2 + 1] *= g; } add(song, loop, at, 1); }
      edges(song, true, true, Math.min(RATE * 1.2, total >> 2));
      let level = 0; const block = 480; // 10 ms: quick to get out of the way of speech, slow to come back
      for (let i = 0; i < total; i += block) { let sum = 0; const end = Math.min(total, i + block); for (let k = i * 2; k < end * 2; k++) sum += base[k] * base[k]; const loud = Math.sqrt(sum / ((end - i) * 2)); const target = audio.duck && loud > 0.02 ? 1 : 0; level += (target - level) * (target > level ? 0.25 : 0.015); const g = audio.musicVolume * (1 - 0.72 * level); for (let k = i * 2; k < end * 2; k++) base[k] += song[k] * g; }
    }
    for (const s of t.sounds) { const mono = effect(s.name); const d = new Float32Array(mono.length * 2); mono.forEach((v, i) => { d[i * 2] = d[i * 2 + 1] = v; }); add(base, d, Math.round(s.at * per), s.volume * 0.6); }
  } finally { for (const f of files.values()) f.close(); }
  for (let i = 0; i < base.length; i++) { const v = base[i]; if (v > 0.9 || v < -0.9) base[i] = Math.sign(v) * (0.9 + 0.1 * Math.tanh((Math.abs(v) - 0.9) * 5)); }
  fs.writeFileSync(out, Buffer.from(base.buffer));
}
