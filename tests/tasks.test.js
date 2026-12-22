// Asking for ideas, and cutting one long clip into several short ones, with a stand-in assistant.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-tasks-')); const answers = path.join(home, 'answers'); fs.mkdirSync(answers);
fs.copyFileSync(new URL('stand-in.mjs', import.meta.url), path.join(home, 'codex.mjs')); fs.chmodSync(path.join(home, 'codex.mjs'), 0o755);
process.env.CLIPPY_HOME = home; process.env.CLIPPY_CODEX = path.join(home, 'codex.mjs');
const ops = await import('../engine/ops.js'); const { upgrade } = await import('../engine/plan.js');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const say = (n, value) => fs.writeFileSync(path.join(answers, `plan${n}.json`), JSON.stringify(value)); const seen = () => JSON.parse(fs.readFileSync(path.join(answers, 'seen.json'))); const again = () => { for (const f of fs.readdirSync(answers)) fs.rmSync(path.join(answers, f)); };
const plan = (over) => ({ action: 'videos', reply: 'Here you go.', edit: null, videos: [], look: [], ideas: [], styleUsed: '', newStyle: null, remember: '', ...over });
const footage = async () => { const f = path.join(home, 'long.mp4'); if (!fs.existsSync(f)) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=180x320:d=12:r=30', '-f', 'lavfi', '-i', 'sine=d=12', '-pix_fmt', 'yuv420p', '-shortest', f]); const p = ops.store.create(); const m = await ops.importFile(p.id, f); fs.writeFileSync(ops.store.dir(p.id, 'transcripts', `${m.id}.json`), JSON.stringify({ media: m.id, language: 'en', words: [] })); return { p, m }; };
const part = (m, title, from, to) => ({ id: '', title, edit: upgrade({ clips: [{ media: m.id, from, to }], cut: [], protect: [], pauses: { remove: false, maxPause: 0.45, wordless: false }, removeFillers: false, aspect: 'original' }) });
const go = (p, m, task, text = 'Go') => ops.runJob(p.id, ops.send(p.id, { text, media: [m.id], task, check: false }).id);

test('ideas are offered, nothing is made, and the next request knows them', async () => {
  again(); const { p, m } = await footage(); const ideas = [{ title: 'Open on the jump', why: 'It is the best moment.', request: 'Start with the jump at the end.' }, { title: 'Three shorts', why: 'It has three stories.', request: 'Make three short videos.' }];
  say(1, plan({ action: 'videos', videos: [part(m, 'No', 0, 2)] })); say(2, plan({ action: 'ideas', reply: 'Two ideas.', ideas }));
  const j = await go(p, m, { kind: 'ideas' }); assert.equal(j.state, 'done', JSON.stringify(j.error)); assert.equal(ops.store.versions(p.id).length, 0); assert.deepEqual(ops.store.chat(p.id).at(-1).ideas, ideas);
  assert.match(seen()[0].prompt, /only wants ideas/); assert.match(seen()[1].prompt, /was rejected/); assert.match(JSON.stringify((await ops.context(p.id)).chat), /Open on the jump/);
});
test('a long clip becomes the number of videos asked for, short enough and without repeats', async () => {
  again(); const { p, m } = await footage(); say(1, plan({ videos: [part(m, 'One', 0, 5), part(m, 'Two', 3, 6)] })); say(2, plan({ videos: [part(m, 'One', 0, 2), part(m, 'Two', 4, 6), part(m, 'Three', 8, 10)] }));
  const j = await go(p, m, { kind: 'shorts', count: 3, seconds: 3 }); assert.equal(j.state, 'done', JSON.stringify(j.error)); assert.equal(j.made.length, 3);
  const second = seen()[1].prompt; assert.match(second, /exactly 3 videos/); assert.match(second, /videos\[0\] lasts 5 s/); assert.match(second, /videos\[1\] repeats/);
  for (const one of j.made) assert.ok(fs.existsSync(ops.store.dir(one.project, 'exports', `v${one.version}.mp4`))); assert.ok(!/longer|fewer|asked/.test(ops.store.chat(p.id).at(-1).text));
});
test('when it cannot quite be done, the videos are kept and the reply says so', async () => {
  again(); const { p, m } = await footage(); const near = plan({ videos: [part(m, 'One', 0, 2), part(m, 'Two', 4, 8)] }); say(1, near); say(2, near);
  const j = await go(p, m, { kind: 'shorts', count: 2, seconds: 3 }); assert.equal(j.state, 'done', JSON.stringify(j.error)); assert.match(ops.store.chat(p.id).at(-1).text, /“Two” runs 0:04, longer than you asked/);
});
test('a task nobody knows is refused', async () => { const { p, m } = await footage(); for (const task of [{ kind: 'rm' }, { kind: 'shorts', count: 99, seconds: 30 }, { kind: 'shorts', count: 3, seconds: 'x' }]) assert.throws(() => ops.send(p.id, { text: 'x', media: [m.id], task }), { code: 'bad_request' }); });
