// The real server on a throwaway data folder: access, resumable upload, and recovery after a crash.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-test-')); const port = 4800 + Math.floor(Math.random() * 900); const base = `http://localhost:${port}`;
const env = { ...process.env, CLIPPY_HOME: home, CLIPPY_CODEX: '/nonexistent' };
let child; let cookie = '';
const start = () => new Promise((ok, no) => { child = spawn(process.execPath, ['bin/clippy.js', 'serve', '--port', String(port)], { env }); child.stdout.on('data', (d) => /running/.test(d) && ok()); child.on('exit', (c) => c && no(new Error(`exit ${c}`))); });
const stop = () => new Promise((ok) => { child.once('exit', ok); child.kill('SIGKILL'); });
const call = async (p, o = {}) => { const r = await fetch(base + p, { ...o, headers: { cookie, ...o.headers } }); return { status: r.status, body: await r.json().catch(() => ({})), r }; };
const post = (p, b = {}) => call(p, { method: 'POST', body: JSON.stringify(b) });
test.after(async () => { child?.exitCode === null && await stop(); fs.rmSync(home, { recursive: true, force: true }); });

test('phone flow survives a dropped upload and a crash', async () => {
  await start();
  assert.equal((await call('/api/projects')).status, 401);
  assert.equal((await post('/api/pair', { key: 'NOPE' })).status, 401);
  const paired = await post('/api/pair', { key: JSON.parse(fs.readFileSync(path.join(home, 'pairing.json'))).key.toLowerCase() });
  assert.equal(paired.status, 200); assert.match(paired.r.headers.get('set-cookie'), /HttpOnly/); cookie = paired.r.headers.get('set-cookie').split(';')[0];
  assert.equal((await call('/api/projects', { method: 'POST', headers: { origin: 'http://evil.test' } })).status, 403);

  const clip = path.join(home, 'clip.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x568:d=2:r=30', '-f', 'lavfi', '-i', 'sine=d=2', '-pix_fmt', 'yuv420p', '-shortest', clip]);
  const data = fs.readFileSync(clip); const { body: p } = await post('/api/projects');
  const { body: up } = await post(`/api/projects/${p.id}/uploads`, { name: '../../x.mp4', size: data.length }); const u = `/api/projects/${p.id}/uploads/${up.id}`;
  const half = data.length >> 1;
  assert.equal((await call(`${u}?offset=0`, { method: 'PUT', body: data.subarray(0, half) })).body.received, half);
  await stop(); await start(); // the Mac went away halfway
  assert.equal((await call(u)).body.received, half);
  assert.equal((await call(`${u}?offset=0`, { method: 'PUT', body: data })).status, 409);
  const done = await call(`${u}?offset=${half}`, { method: 'PUT', body: data.subarray(half) });
  assert.equal(done.body.media.kind, 'video'); const media = done.body.media.id;
  assert.equal((await call(u)).body.media.id, media); // asking again does not import twice

  assert.equal((await call(`/api/projects/${p.id}`)).body.media[0].draft, true); const extra = await post(`/api/projects/${p.id}/uploads`, { name: 'logo.png', size: 5, role: 'nonsense' }); assert.ok(extra.body.id);
  const say = { text: 'Trim it', media: [media], clientId: 'abc' };
  await post(`/api/projects/${p.id}/messages`, say); const again = await post(`/api/projects/${p.id}/messages`, say);
  assert.equal(again.body.chat.length, 2); // a repeated send is one message

  const jobFile = () => { const d = path.join(home, 'projects', p.id, 'jobs'); return path.join(d, fs.readdirSync(d)[0]); };
  const until = async (state) => { for (let i = 0; i < 600; i++) { const j = JSON.parse(fs.readFileSync(jobFile())); if (j.state === state) return j; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`never ${state}`); };
  assert.equal((await until('failed')).error.code, 'model_missing');
  assert.equal((await call(`/api/projects/${p.id}/media/${media}`, { method: 'DELETE' })).status, 400); // sent footage cannot be removed
  await stop(); fs.writeFileSync(jobFile(), JSON.stringify({ ...JSON.parse(fs.readFileSync(jobFile())), state: 'running', pid: 999999 })); await start();
  const j = await until('failed'); assert.equal(j.error.code, 'interrupted');

  // Give it an empty transcript, so retry gets past listening and stops at the assistant that is not there.
  fs.writeFileSync(path.join(home, 'projects', p.id, 'transcripts', `${media}.json`), JSON.stringify({ media, language: 'en', words: [] }));
  assert.equal((await post(`/api/projects/${p.id}/jobs/${j.id}/retry`)).status, 200);
  await new Promise((r) => setTimeout(r, 300)); assert.equal((await until('failed')).error.code, 'not_connected');
  assert.equal((await call('/api/state')).body.providers.some((x) => x.connected), false);
  assert.equal((await post(`/api/projects/${p.id}`, { title: 'Named', favorite: true })).body.favorite, true);
  assert.deepEqual((await call('/api/styles')).body.map((x) => x.name), ['Hey ChatGPT Cars', 'Hey ChatGPT Displays', 'Watch Hikari Live']); assert.equal((await call('/api/styles/watch-hikari-live/export')).body.clippyStyle, 1);
  assert.equal((await call('/api/voice', { method: 'POST', body: Buffer.from('not audio') })).status, 400); assert.ok((await call('/api/storage')).body.free > 0);
  assert.equal((await call(`/api/projects/${p.id}`, { method: 'DELETE' })).status, 200); assert.equal((await call(`/api/projects/${p.id}`)).status, 404); assert.ok(fs.existsSync(path.join(home, 'trash', `project-${p.id}`)));
});
