// Floating screens at the very edges of a cut, and what the floating editor is allowed to show.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createCanvas } from '@napi-rs/canvas';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-room-')); process.env.CLIPPY_HOME = home;
const ops = await import('../engine/ops.js'); const { prepare, workVideo } = await import('../engine/media.js'); const { prepareRoom, filmFor } = await import('../engine/room.js');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const clip = (name, src, secs) => { const f = path.join(home, name); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `${src}=s=360x640:d=${secs}:r=30`, '-pix_fmt', 'yuv420p', f]); return f; };
const project = async (name, src = 'testsrc2', secs = 2) => { const p = ops.store.create(name); const m = await ops.importFile(p.id, clip(`${name}.mp4`, src, secs)); return { p, m }; };
/** A finished video in a project, as the renderer leaves it. */
const finished = (pid, media, v = 1) => { fs.writeFileSync(ops.store.dir(pid, 'plans', `v${v}.json`), JSON.stringify({ version: v, timeline: { duration: 2, segments: [{ media }] } })); fs.copyFileSync(clip(`out-${pid}-${v}.mp4`, 'smptebars', 2), ops.store.dir(pid, 'exports', `v${v}.mp4`)); };

test('the floating editor never shows a video from another project', async () => {
  const [other, mine] = [await project('other'), await project('mine')]; finished(other.p.id, 'm_elsewhere');
  const film = filmFor(mine.p.id, 1, mine.m); assert.equal(film.file, workVideo(mine.p.id, mine.m)); assert.equal(film.secs, mine.m.duration);
  finished(mine.p.id, 'm_earlier', 1); assert.equal(filmFor(mine.p.id, 2, mine.m).file, ops.store.dir(mine.p.id, 'exports', 'v1.mp4')); // its own earlier video is fine
});

test('screens can open and close on any frame of the cut', async () => {
  const { p, m } = await project('edges'); await prepare(p.id, m); const frames = 60, fps = 30; const segments = [{ media: m.id, from: 0, to: frames, at: 0, len: frames, speed: 1 }];
  const segAt = (n) => segments.findLast((s) => s.at <= n); const sourceAt = (n) => { const s = segAt(n); return s.from + (n - s.at) * s.speed; };
  const order = (action, done) => ({ action, done, from: Math.max(0, done - 2), text: '', media: m.id });
  for (const list of [[order('weather', 0)], [order('weather', 3)], [order('weather', 0), order('swipe_away', 4)], [order('inbox', 1), order('replies', 2)], [order('editor', 2)], [order('browser', 0), order('game', 5)], [order('weather', frames - 1)], [order('week', frames - 4), order('swipe_away', frames - 1)]]) {
    const name = list.map((c) => `${c.action}@${c.done}`).join(' '); const room = await prepareRoom(p.id, 1, { commands: list, fps, width: 360, height: 640, frames, segments }, [m], sourceAt, segAt); const c = createCanvas(360, 640), img = createCanvas(360, 640);
    assert.ok(room.screens.every((s) => s.from >= 0 && s.from < frames), name);
    for (const n of [0, 1, 3, 5, 30, frames - 2, frames - 1]) room.draw(c.getContext('2d'), n, img, n, m.id, { k: 1, x: 0, y: 0, w: 360, h: 640 });
  }
});
