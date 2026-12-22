// Is there room? Asked before work starts, so nothing runs the Mac out of space halfway.
import fs from 'node:fs';
import path from 'node:path';
import { ClippyError, HOME, readJson } from './util.js';
import * as store from './store.js';

const GB = 1024 ** 3; const SPARE = 1.2 * GB; const HOUR = 3600_000;
const WORK = 2.7e6, EXPORT = 2.2e6; // most bytes a second of video needs: its working copy with sound, and a finished video with its mix
export const free = () => { const d = fs.statfsSync(HOME); return d.bavail * d.bsize; };
const size = (f) => { try { return fs.statSync(f); } catch { return null; } };
const said = (n) => `${(n / 1e9).toFixed(1)} GB`;

/** Space already promised to uploads that are still arriving: what is left of each, and its working copy later. */
export function promised() {
  let n = 0;
  for (const p of store.list()) { const d = store.dir(p.id, 'work'); if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) { if (!/^up_[a-f0-9]+\.json$/.test(f)) continue; const meta = readJson(path.join(d, f), null); if (!meta || meta.media) continue;
      const part = size(path.join(d, f.slice(0, -5))); const touched = Math.max(part?.mtimeMs || 0, size(path.join(d, f))?.mtimeMs || 0); if (Date.now() - touched > HOUR) continue; // abandoned
      n += Math.max(0, meta.size - (part?.size || 0)) + meta.size; } }
  return n;
}
export function forUpload(bytes, have = free()) { if (have - promised() < bytes * 2 + GB) throw new ClippyError('disk_full', 'Your Mac is low on space. Free some up, then retry.'); }
/** `fresh` still needs a working copy; `shown` may all end up in the finished video. */
export function forEdit(fresh, shown, have = free()) {
  const secs = (l) => l.reduce((n, m) => n + (m.duration || 0), 0); const need = secs(fresh) * WORK + secs(shown) * EXPORT + SPARE;
  if (have < need) throw new ClippyError('disk_full', `This edit needs about ${said(need)} and your Mac has ${said(have)} free. Free some space, then try again.`);
}
