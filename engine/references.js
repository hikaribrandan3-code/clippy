// Examples to learn from. They live apart from the project's media, so no plan can name one, and they expire.
import fs from 'node:fs';
import path from 'node:path';
import { ClippyError, ffmpeg, newId, now, run } from './util.js';
import * as store from './store.js';
import { probe, thumbnail } from './media.js';
import { makeProxy, rhythm, sheet, soundsOf } from './analyze.js';

const KEEP = 24 * 3600_000; const at = (pid, ...r) => store.dir(pid, 'references', ...r);
export const list = (pid) => store.get(pid).references || [];

export async function add(pid, source, { name = path.basename(source), move = false } = {}) {
  const id = newId('ref'); const ext = (path.extname(name).toLowerCase().match(/^\.[a-z0-9]{1,5}$/) || [''])[0]; fs.mkdirSync(at(pid), { recursive: true }); let file = at(pid, `${id}${ext}`);
  if (move) fs.renameSync(source, file); else fs.copyFileSync(source, file, fs.constants.COPYFILE_FICLONE);
  try {
    if (/^\.hei[cf]$/.test(ext)) { const jpg = at(pid, `${id}.jpg`); await run('/usr/bin/sips', ['-s', 'format', 'jpeg', file, '--out', jpg]); fs.rmSync(file); file = jpg; }
    const info = await probe(file); if (info.kind !== 'audio') await thumbnail(file, at(pid, `${id}.thumb.jpg`), info);
    const item = { id, name, file: path.basename(file), kind: info.kind, duration: info.duration, hasAudio: !!info.hasAudio, addedAt: now(), expiresAt: new Date(Date.now() + KEEP).toISOString() };
    store.update(pid, (p) => { p.references = [...(p.references || []), item]; }); return item;
  } catch (e) { wipe(pid, id); throw e; }
}
/** Measure once: cut rhythm, sounds, and pictures taken around the cuts. */
export async function study(pid, id) {
  const r = list(pid).find((x) => x.id === id); if (!r) throw new ClippyError('reference_gone', 'That reference has expired. Add it again.');
  if (r.studied || r.kind === 'photo') return r; const src = at(pid, r.file); let wav = null;
  if (r.hasAudio) { wav = at(pid, `${id}.wav`); await ffmpeg(['-i', src, '-t', '180', '-vn', '-ac', '1', '-ar', '48000', wav]); }
  let measured;
  if (r.kind === 'video') { const small = at(pid, `${id}.proxy.mp4`); await makeProxy(src, small, 30); measured = await rhythm(small, wav, r.duration); const cuts = measured.cutTimes.flatMap((t) => [Math.max(0, t - 0.15), t + 0.15]); const even = Array.from({ length: 10 }, (_, i) => (r.duration * (i + 0.5)) / 10); const times = [...even, ...cuts.slice(0, 10)].filter((t) => t < r.duration - 0.05).sort((a, b) => a - b); await sheet(small, times, at(pid, `${id}.sheet.jpg`), { columns: 5, width: 216 }); }
  else measured = { duration: r.duration, sounds: await soundsOf(wav) };
  if (wav) fs.rmSync(wav, { force: true });
  store.update(pid, (p) => { const x = p.references.find((y) => y.id === id); if (x) Object.assign(x, { studied: true, rhythm: measured }); }); return list(pid).find((x) => x.id === id);
}
export const pictureOf = (pid, r) => (r.kind === 'photo' ? at(pid, r.file) : r.kind === 'video' ? at(pid, `${r.id}.sheet.jpg`) : null);
function wipe(pid, id) { if (fs.existsSync(at(pid))) for (const f of fs.readdirSync(at(pid))) if (f.startsWith(id)) fs.rmSync(at(pid, f)); }
export function drop(pid, id) { if (!/^ref_[a-f0-9]+$/.test(id)) throw new ClippyError('not_found', 'That reference does not exist.'); wipe(pid, id); store.update(pid, (p) => { p.references = (p.references || []).filter((r) => r.id !== id); }); }
export function expire(when = Date.now()) { let n = 0; for (const p of store.list()) for (const r of p.references || []) if (new Date(r.expiresAt) < when) { drop(p.id, r.id); n++; } return n; }
