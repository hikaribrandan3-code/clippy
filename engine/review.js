// Looking at a finished video before handing it over: first what can be measured, then what an assistant sees.
import fs from 'node:fs';
import { findBin, run } from './util.js';
import * as store from './store.js';
import { sheet } from './analyze.js';

export async function measure(pid, version) {
  const file = store.dir(pid, 'exports', `v${version}.mp4`); const { timeline: t, edit } = store.plan(pid, version); const found = [];
  const { stderr } = await run(findBin('ffmpeg', 'CLIPPY_FFMPEG'), ['-hide_banner', '-nostdin', '-i', file, '-vf', 'scale=270:-2,blackdetect=d=0.12:pix_th=0.06', '-af', 'silencedetect=n=-55dB:d=2,ebur128=peak=true', '-f', 'null', '-']);
  const black = [...stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  for (const [a, b] of black) if (!t.segments.some((s) => s.transition === 'fade_black' && Math.abs(s.at / t.fps - a) < 0.6)) found.push(`The picture is black from ${a.toFixed(1)} to ${b.toFixed(1)} s.`);
  for (const m of stderr.matchAll(/silence_start: ([\d.]+)/g)) found.push(`There is no sound for two seconds or more from ${Number(m[1]).toFixed(1)} s.`);
  const peak = Number(/True peak:\s+Peak:\s+(-?[\d.]+) dBFS/.exec(stderr)?.[1]); if (peak > 0) found.push('The sound is clipping.');
  for (const d of t.dropped || []) found.push(`Left out, ${d}.`);
  for (const c of t.captions) { const secs = (c.to - c.from) / t.fps; if (c.text.length / secs > 28) found.push(`The caption "${c.text}" at ${(c.from / t.fps).toFixed(1)} s is on screen for only ${secs.toFixed(1)} s.`); }
  if (edit.aspect === '9:16' && t.height <= t.width) found.push('The video is not vertical.');
  return found.slice(0, 20);
}
/** Frames where something was placed on purpose, so the check looks at the edit and not only the footage. */
export async function proofSheet(pid, version, out) {
  const { timeline: t } = store.plan(pid, version); const f = (n) => n / t.fps; const end = t.duration - 0.1;
  const key = [0.1, ...t.segments.filter((s, i) => s.clip !== t.segments[i - 1]?.clip).map((s) => f(s.at) + 0.2), ...(t.effects || []).map((e) => f((e.from + e.to) / 2)), ...(t.texts || []).map((x) => f(x.from) + 0.5), ...(t.layers || []).map((l) => f(l.from) + 0.4), end];
  const caps = t.captions.map((c) => f((c.from + c.to) / 2)); const times = []; const room = 20;
  for (const s of [...key.slice(0, 12), ...caps.filter((_, i) => i % Math.max(1, Math.ceil(caps.length / 10)) === 0), ...Array.from({ length: 12 }, (_, i) => (end * (i + 0.5)) / 12)]) if (times.length < room && s >= 0 && s <= end && times.every((x) => Math.abs(x - s) > 0.12)) times.push(s);
  return sheet(store.dir(pid, 'exports', `v${version}.mp4`), times.sort((a, b) => a - b), out, { columns: 5, width: 300 });
}
export const saveReview = (pid, version, r) => { fs.mkdirSync(store.dir(pid, 'reviews'), { recursive: true }); fs.writeFileSync(store.dir(pid, 'reviews', `v${version}.json`), JSON.stringify(r, null, 2) + '\n'); };
