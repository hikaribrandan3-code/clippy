// What happens when something around an edit goes wrong: a stuck program, a full disk, a stranger guessing codes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-safe-')); const fake = path.join(home, 'ffmpeg'); const real = execFileSync('which', ['ffmpeg']).toString().trim();
// Does what the real one does until the file `mode` says otherwise.
fs.writeFileSync(fake, `#!/bin/sh\ncase "$(cat ${home}/mode 2>/dev/null)" in stuck) exec sleep 60;; full) echo "av_interleaved_write_frame(): No space left on device" >&2; exit 1;; esac\nexec ${real} "$@"\n`); fs.chmodSync(fake, 0o755);
Object.assign(process.env, { CLIPPY_HOME: home, CLIPPY_FFMPEG: fake, CLIPPY_CODEX: '/nonexistent', CLIPPY_STALL_MS: '5000' }); const mode = (m) => fs.writeFileSync(path.join(home, 'mode'), m);
const ops = await import('../engine/ops.js'); const { ffmpeg } = await import('../engine/util.js'); const disk = await import('../engine/disk.js'); const { Footage } = await import('../engine/render.js');
let child; test.after(() => { child?.kill('SIGKILL'); fs.rmSync(home, { recursive: true, force: true }); });
const clip = (name, secs = 2) => { const f = path.join(home, name); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=360x640:d=${secs}:r=30`, '-pix_fmt', 'yuv420p', f]); return f; };

test('a stuck media program is stopped, and the next edit gets its turn', async () => {
  mode(''); const p = ops.store.create(); const m = await ops.importFile(p.id, clip('a.mp4')); const job = ops.send(p.id, { text: 'Trim it', media: [m.id] });
  mode('stuck'); const from = Date.now(); const j = await ops.runJob(p.id, job.id); assert.equal(j.state, 'failed'); assert.equal(j.error.code, 'stalled'); assert.ok(Date.now() - from < 15_000);
  mode(''); assert.equal(ops.retry(p.id, j.id).state, 'queued'); assert.notEqual((await ops.runJob(p.id, j.id)).error.code, 'stalled'); // it now gets past preparing
});
test('reading footage stops too, instead of repeating the last picture', async () => {
  mode('stuck'); const r = new Footage(clip('b.mp4'), { width: 360, height: 640, fps: 30, duration: 2 }); await assert.rejects(r.at(0), { code: 'stalled' }); r.stop(); mode('');
});
test('slow but moving work is left alone', async () => {
  mode(''); await ffmpeg(['-re', '-f', 'lavfi', '-i', 'testsrc2=s=64x64:d=6.5:r=30', '-f', 'null', '-']); // takes longer than the stall limit
});
test('a full disk is said plainly', async () => { mode('full'); await assert.rejects(ffmpeg(['-version']), { code: 'disk_full' }); mode(''); });
test('two uploads cannot be promised the same space', () => {
  const p = ops.store.create(); const G = 1024 ** 3; const write = (id, meta) => fs.writeFileSync(ops.store.dir(p.id, 'work', `${id}.json`), JSON.stringify(meta));
  assert.doesNotThrow(() => disk.forUpload(2 * G, 6 * G)); write('up_a1', { name: 'x.mov', size: 2 * G, role: 'footage' });
  assert.throws(() => disk.forUpload(2 * G, 6 * G), { code: 'disk_full' }); write('up_a1', { name: 'x.mov', size: 2 * G, role: 'footage', media: 'm_1' }); assert.doesNotThrow(() => disk.forUpload(2 * G, 6 * G));
  const long = { kind: 'video', duration: 300 }; assert.throws(() => disk.forEdit([long], [long], 1.5 * G), { code: 'disk_full' }); assert.doesNotThrow(() => disk.forEdit([long], [long], 4 * G));
});
test('storage only offers what it can clear', () => {
  const p = ops.store.create(); const at = (f, n) => fs.writeFileSync(ops.store.dir(p.id, 'work', f), Buffer.alloc(n)); const before = ops.storage(); at('up_b2', 5e6); at('m_1.wav', 3e6);
  const s = ops.storage(); assert.equal(s.working - before.working, 3e6); assert.ok(s.uploads - before.uploads >= 5e6); assert.ok(Math.abs(ops.clean().freed - s.working) < 1000); assert.equal(ops.storage().working, 0); assert.ok(fs.existsSync(ops.store.dir(p.id, 'work', 'up_b2')));
});
test('wrong codes from one phone do not lock out another', async () => {
  const port = 5800 + Math.floor(Math.random() * 900); child = spawn(process.execPath, ['bin/clippy.js', 'serve', '--port', String(port)], { env: process.env }); await new Promise((ok) => child.stdout.on('data', (d) => /running/.test(d) && ok()));
  const key = JSON.parse(fs.readFileSync(path.join(home, 'pairing.json'))).key; const pair = async (code, from) => (await fetch(`http://127.0.0.1:${port}/api/pair`, { method: 'POST', body: JSON.stringify({ key: code }), headers: { 'x-forwarded-for': from } })).status;
  for (let i = 0; i < 8; i++) assert.equal(await pair('NOPE', '100.64.0.9'), 401); assert.equal(await pair('NOPE', '100.64.0.9'), 429); assert.equal(await pair('NOPE', '1.2.3.4, 100.64.0.9'), 429); // a made-up first address changes nothing
  assert.equal(await pair(key, '100.64.0.7'), 200);
});
