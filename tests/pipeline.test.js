// A request from start to finish with a stand-in assistant: looking closer, a rejected plan, several videos,
// a review that corrects one of them, references that cannot leak, and styles.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-pipe-')); const answers = path.join(home, 'answers'); fs.mkdirSync(answers);
fs.copyFileSync(new URL('stand-in.mjs', import.meta.url), path.join(home, 'codex.mjs')); fs.chmodSync(path.join(home, 'codex.mjs'), 0o755);
process.env.CLIPPY_HOME = home; process.env.CLIPPY_CODEX = path.join(home, 'codex.mjs');
const ops = await import('../engine/ops.js'); const { upgrade } = await import('../engine/plan.js'); const { probe } = await import('../engine/media.js');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const clip = (name, src, tone, secs = 4) => { const f = path.join(home, name); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `${src}=s=360x640:d=${secs}:r=30`, '-f', 'lavfi', '-i', `sine=f=${tone}:d=${secs}`, '-pix_fmt', 'yuv420p', '-shortest', f]); return f; };
const say = (kind, n, value) => fs.writeFileSync(path.join(answers, `${kind}${n}.json`), JSON.stringify(value));
const seen = () => JSON.parse(fs.readFileSync(path.join(answers, 'seen.json')));
const plan = (over = {}) => ({ action: 'edit', reply: 'Done.', edit: null, videos: [], look: [], styleUsed: '', newStyle: null, remember: '', ...over });
const quiet = (pid, id) => { fs.mkdirSync(ops.store.dir(pid, 'transcripts'), { recursive: true }); fs.writeFileSync(ops.store.dir(pid, 'transcripts', `${id}.json`), JSON.stringify({ media: id, language: 'en', words: [{ text: 'Hello', start: 0.5, end: 0.9 }, { text: 'there.', start: 1, end: 1.4 }] })); }; // the speech model is not part of this test
const E = (media, from, to, more = {}) => upgrade({ clips: [{ media, from, to }], cut: [], protect: [], pauses: { remove: false, maxPause: 0.45, wordless: false }, removeFillers: false, aspect: '9:16', ...more });

test('one request, two videos, one corrected', async () => {
  const p = ops.store.create(); const [a, b] = [await ops.importFile(p.id, clip('a.mp4', 'testsrc2', 440)), await ops.importFile(p.id, clip('b.mp4', 'smptebars', 880))]; quiet(p.id, a.id); quiet(p.id, b.id);
  const ref = await ops.references.add(p.id, clip('ref.mp4', 'rgbtestsrc', 220, 3));
  const lines = { captions: { enabled: true, lines: [{ media: a.id, from: 0.5, to: 1.5, text: 'Hello *there*', second: 'Olá, *você*', color: '' }] } };
  say('plan', 1, plan({ action: 'look', reply: '', look: [{ media: a.id, from: 1, to: 2 }] }));
  say('plan', 2, plan({ action: 'videos', reply: 'Two videos.', videos: [{ id: '', title: 'Bad', edit: E(ref.id, 0, 2) }] })); // tries to use the reference as footage
  say('plan', 3, plan({ action: 'videos', reply: 'Two videos.', remember: 'Keep it short', styleUsed: 'watch-hikari-live', videos: [{ id: '', title: 'First', edit: E(a.id, 0, 2, lines) }, { id: '', title: 'Second', edit: E(b.id, 1, 3) }] }));
  say('review', 1, { good: false, issues: ['Ends too soon.'], edit: E(a.id, 0, 3, lines) }); say('review', 2, { good: true, issues: [], edit: null });
  const j = await ops.runJob(p.id, ops.send(p.id, { text: 'Two videos please', media: [a.id, b.id], refs: [ref.id] }).id);
  assert.equal(j.state, 'done', JSON.stringify(j.error)); assert.equal(j.made.length, 2);
  const asked = seen(); assert.equal(asked[0].pictures, 3); assert.equal(asked[1].pictures, 4); assert.match(asked[0].prompt, /REFERENCE to learn the style from/);
  assert.match(asked[2].prompt, new RegExp(`there is no media called ${ref.id}`));
  const made = j.made.map((m) => ({ ...m, d: ops.store.plan(m.project, m.version).timeline.duration })); assert.deepEqual(made.map((m) => m.d).sort(), [2, 3]);
  const fixed = made.find((m) => m.d === 3); assert.equal(fixed.version, 2); assert.equal(ops.store.plan(fixed.project, 2).corrects, 1); assert.ok(!fs.existsSync(ops.store.dir(fixed.project, 'exports', 'v1.mp4')));
  for (const m of made) { const v = await probe(ops.store.dir(m.project, 'exports', `v${m.version}.mp4`)); assert.deepEqual([v.width, v.height, v.hasAudio], [1080, 1920, true]); assert.equal(ops.store.get(m.project).media.length, 1); }
  const last = ops.store.chat(p.id).at(-1); assert.equal(last.videos.length, 2); assert.equal(last.remember, 'Keep it short'); assert.ok(j.steps.some((s) => s.text === 'Reviewed and corrected 1 video'));
  assert.ok(fs.existsSync(ops.store.dir(p.id, 'media', a.file))); // shared files are links: removing a video leaves the original
  ops.remove(fixed.project); assert.ok(fs.statSync(ops.store.dir(p.id, 'media', a.file)).size > 1000);
});

test('a small change is measured, not reviewed again', async () => {
  fs.rmSync(path.join(answers, 'seen.json'), { force: true }); const p = ops.store.create(); const a = await ops.importFile(p.id, clip('q.mp4', 'testsrc2', 330, 3)); quiet(p.id, a.id); const reviews = () => seen().filter((x) => x.prompt.startsWith('You are the last pair of eyes')).length;
  say('plan', 1, plan({ edit: E(a.id, 0, 2) })); say('review', 1, { good: true, issues: [], edit: null }); const one = await ops.runJob(p.id, ops.send(p.id, { text: 'Cut it' }).id); assert.equal(one.state, 'done', JSON.stringify(one.error)); assert.equal(reviews(), 1);
  say('plan', 2, plan({ edit: E(a.id, 0, 2, { texts: [{ kind: 'title', text: 'My car', media: a.id, at: 0.2, duration: 1, position: 'top' }] }) })); const two = await ops.runJob(p.id, ops.send(p.id, { text: 'Add a title' }).id); assert.equal(two.state, 'done', JSON.stringify(two.error)); assert.equal(two.version, 2); assert.equal(reviews(), 1);
});

test('a reference can become a style, then expires', async () => {
  fs.rmSync(path.join(answers, 'seen.json')); const p = ops.store.create(); const a = await ops.importFile(p.id, clip('c.mp4', 'testsrc2', 300, 2)); quiet(p.id, a.id); const r = await ops.references.add(p.id, clip('ref2.mp4', 'smptebars', 200, 2));
  const { id: _, version: __, ...hikari } = ops.styles.get('watch-hikari-live'); const learned = Object.fromEntries(Object.entries(hikari).filter(([k]) => ['name', 'description', 'instructions', 'avoid', 'languages', 'aspect', 'captions', 'graphics', 'colour'].includes(k)));
  say('plan', 1, plan({ edit: E(a.id, 0, 1.5), newStyle: { ...learned, name: 'Learned look' } })); const j = await ops.runJob(p.id, ops.send(p.id, { text: 'Like this', media: [a.id], refs: [r.id], referenceMode: 'save', check: false }).id);
  assert.equal(j.state, 'done', JSON.stringify(j.error)); assert.equal(ops.styles.get(ops.store.get(p.id).style).name, 'Learned look');
  assert.equal(ops.references.expire(Date.now() + 25 * 3600_000) >= 1, true); assert.equal(ops.references.list(p.id).length, 0); assert.ok(!fs.readdirSync(ops.store.dir(p.id, 'references')).length);
  const back = ops.restore(p.id, 1); assert.equal(back.version, 2); assert.ok(fs.existsSync(ops.store.dir(p.id, 'exports', 'v2.mp4'))); const twin = ops.duplicate(p.id); assert.equal(ops.store.currentVersion(twin.id), 2);
});

test('styles keep their history and travel as a file', () => {
  const s = ops.styles.update('watch-hikari-live', { captions: { size: 'medium' } }); assert.equal(s.captions.size, 'medium'); assert.equal(s.captions.font, 'impact');
  assert.equal(ops.styles.restore('watch-hikari-live', 1).captions.size, 'large'); assert.equal(ops.styles.versions('watch-hikari-live').length, 3);
  const logo = path.join(home, 'logo.png'); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64', '-frames:v', '1', logo]); ops.styles.addAsset('watch-hikari-live', logo, 'logo.png');
  const copy = ops.styles.importStyle(JSON.parse(JSON.stringify(ops.styles.exportStyle('watch-hikari-live')))); assert.notEqual(copy.id, 'watch-hikari-live'); assert.ok(fs.existsSync(ops.styles.assetsOf(copy.id)[0].file));
  assert.throws(() => ops.styles.importStyle({ clippyStyle: 1, style: { name: 'x' }, assets: [{ id: 'a_1', file: '../../evil.sh', data: '' }] })); assert.throws(() => ops.styles.get('../projects'));
});
