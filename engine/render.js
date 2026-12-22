// A compiled timeline to a finished video. Sound is assembled to the exact sample, so cuts never drift.
import fs from 'node:fs';
import path from 'node:path';
import { ClippyError, ffmpeg } from './util.js';
import * as store from './store.js';
import { probe, thumbnail, workAudio, workVideo } from './media.js';
import { drawCaptions } from './captions.js';

const RATE = 48000, BYTES = 4, FADE = Math.round(RATE * 0.012);

/** Find the PCM data in a WAV file. */
function pcm(file) {
  const fd = fs.openSync(file, 'r'); const head = Buffer.alloc(4096); fs.readSync(fd, head, 0, 4096, 0);
  let at = 12;
  while (at + 8 < 4096) {
    const size = head.readUInt32LE(at + 4);
    if (head.toString('latin1', at, at + 4) === 'data') return { fd, start: at + 8, size: Math.min(size, fs.fstatSync(fd).size - at - 8) };
    at += 8 + size + (size % 2);
  }
  fs.closeSync(fd); throw new ClippyError('bad_audio', 'The working audio could not be read.');
}

/** Join the kept sound with a 12 ms fade at each cut, so no cut clicks. */
export function assembleAudio(segments, fps, fileFor, out) {
  const open = new Map(); const w = fs.openSync(out, 'w');
  const per = RATE / fps;
  try {
    segments.forEach((s, n) => {
      if (!open.has(s.media)) open.set(s.media, pcm(fileFor(s.media)));
      const src = open.get(s.media);
      const samples = (s.to - s.from) * per;
      const chunk = RATE * 5;
      for (let done = 0; done < samples; done += chunk) {
        const count = Math.min(chunk, samples - done);
        const buf = Buffer.alloc(count * BYTES);
        const offset = (s.from * per + done) * BYTES;
        const have = Math.max(0, Math.min(buf.length, src.size - offset));
        if (have) fs.readSync(src.fd, buf, 0, have, src.start + offset);
        for (let i = 0; i < count; i++) {
          const p = done + i; const fromEnd = samples - 1 - p;
          const g = Math.min(n > 0 ? p / FADE : 1, n < segments.length - 1 ? fromEnd / FADE : 1, 1);
          if (g < 1) for (const c of [0, 2]) buf.writeInt16LE(Math.round(buf.readInt16LE(i * BYTES + c) * g), i * BYTES + c);
          else if (p > FADE && fromEnd > FADE + 1) { i = Math.min(count, samples - FADE - 2 - done) - 1; }
        }
        fs.writeSync(w, buf);
      }
    });
  } finally { fs.closeSync(w); for (const { fd } of open.values()) fs.closeSync(fd); }
}

/** Neighbouring segments in source order share one read of the file. */
function runsOf(segments) {
  const runs = [];
  for (const s of segments) {
    const r = runs.at(-1); const last = r?.at(-1);
    if (last && last.media === s.media && s.from >= last.to && r.length < 80) r.push(s); else runs.push([s]);
  }
  return runs;
}

export async function render(pid, plan, media, { onProgress } = {}) {
  const t = plan.timeline; const { fps, width, height, frames, duration } = t;
  const byId = new Map(media.map((m) => [m.id, m]));
  const tmp = store.dir(pid, 'work', `render-v${plan.version}-${process.pid}`);
  fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp, { recursive: true });
  const out = store.dir(pid, 'exports', `v${plan.version}.mp4`);
  const partial = path.join(tmp, 'out.mp4');
  try {
    const args = []; const graph = []; let input = 0;
    const cover = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1`;
    const runs = runsOf(t.segments);
    runs.forEach((r, i) => {
      const first = r[0].from; const last = r.at(-1).to;
      args.push('-ss', String(Math.max(0, (first - 0.25) / fps)), '-t', String((last - first + 2) / fps), '-i', workVideo(pid, byId.get(r[0].media)));
      const pick = r.map((s) => `between(n,${s.from - first},${s.to - first - 1})`).join('+');
      graph.push(`[${input++}:v]select='${pick}',setpts=N/${fps}/TB,${cover}[r${i}]`);
    });
    graph.push(`${runs.map((_, i) => `[r${i}]`).join('')}concat=n=${runs.length}:v=1:a=0[v0]`);
    let top = 'v0';
    t.broll.forEach((b, i) => {
      const m = byId.get(b.media); const secs = (b.to - b.from) / fps; const start = b.from / fps;
      if (m.kind === 'photo') args.push('-loop', '1', '-framerate', String(fps), '-t', String(secs + 0.5), '-i', store.dir(pid, 'media', m.file));
      else args.push('-t', String(secs + 0.5), '-i', workVideo(pid, m));
      graph.push(`[${input++}:v]${cover},format=yuv420p,setpts=PTS-STARTPTS+${start}/TB[b${i}]`);
      graph.push(`[${top}][b${i}]overlay=eof_action=pass:enable='between(n,${b.from},${b.to - 1})'[o${i}]`); top = `o${i}`;
    });
    if (t.captions.length) {
      const c = drawCaptions(t, plan.edit.captions, path.join(tmp, 'captions'));
      args.push('-f', 'concat', '-safe', '0', '-i', c.file);
      graph.push(`[${input++}:v]format=rgba,fps=${fps}[cap]`, `[${top}][cap]overlay=0:${c.y}:eof_action=pass[vc]`); top = 'vc';
    }
    const sound = path.join(tmp, 'sound.pcm');
    assembleAudio(t.segments, fps, (id) => workAudio(pid, byId.get(id)), sound);
    args.push('-f', 's16le', '-ar', String(RATE), '-ac', '2', '-i', sound);
    graph.push(`[${input}:a]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=${RATE}[a]`);
    const script = path.join(tmp, 'graph.txt'); fs.writeFileSync(script, graph.join(';\n'));
    await ffmpeg([...args, '-/filter_complex', script, '-map', `[${top}]`, '-map', '[a]', '-frames:v', String(frames), '-t', String(frames / fps), '-r', String(fps),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-maxrate', '14M', '-bufsize', '28M', '-pix_fmt', 'yuv420p', '-profile:v', 'high',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', partial], { duration, onProgress });
    // Look at the result before calling it done.
    const made = await probe(partial);
    if (Math.abs(made.duration - duration) > 0.15 || made.width !== width || made.height !== height || !made.hasAudio) throw new ClippyError('bad_render', 'The finished video did not match its plan, so it was not kept.', JSON.stringify({ made, duration }));
    await thumbnail(partial, store.dir(pid, 'exports', `v${plan.version}.jpg`), { duration });
    fs.renameSync(partial, out);
    return { file: out, duration: made.duration, size: fs.statSync(out).size, width, height };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
