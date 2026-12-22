import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, upgrade, validate as strict, DEFAULT_CAPTIONS } from '../engine/plan.js';
import { gaps, levels, quietLine, tightenWords } from '../engine/audio.js';
import { groupWords } from '../engine/phrases.js';
import { wordsFromWhisper } from '../engine/transcribe.js';
import { marked } from '../engine/plan.js';
import { match, onsets } from '../engine/sync.js';
import { effect } from '../engine/mix.js';
import { commentsOffFaces } from '../engine/draw.js';
import { believable, camera, steadying } from '../engine/render.js';
import { pieces } from '../engine/voice.js';
import { stillToMark } from '../engine/car.js';
import { keepAsked } from '../engine/ops.js';
import { screenList, toHands } from '../engine/room.js';
import { gameState, paint as screens, SCREENS } from '../engine/screens.js';
import { createCanvas } from '@napi-rs/canvas';

const validate = (e, m, t) => strict(upgrade(e), m, t); // plans from the first Clippy must keep working
const media = [{ id: 'v', kind: 'video', duration: 10, fps: 30, width: 1080, height: 1920 }, { id: 'p', kind: 'photo', duration: 0, fps: 30, width: 1080, height: 1080 }];
const W = (text, start, end) => ({ text, start, end });
const words = [W('Hello', 1, 1.4), W('there.', 1.5, 1.9), W('Um,', 4, 4.3), W('start', 4.5, 4.8), W('now.', 4.9, 5.3), W('Bye.', 8, 8.5)];
const transcripts = { v: { language: 'en', words } };
const env = (room = -70, speech = -20) => Array.from({ length: 1000 }, (_, i) => (words.some((w) => i / 100 >= w.start && i / 100 < w.end) ? speech : room));
const edit = (over = {}) => ({ clips: [{ media: 'v', from: 0, to: 10 }], cut: [], protect: [], pauses: { remove: true, maxPause: 0.45, wordless: false }, removeFillers: false, captions: { ...DEFAULT_CAPTIONS, enabled: true }, broll: [], aspect: 'original', ...over });
const build = (over, e = env()) => compile(edit(over), media, transcripts, { v: e });
const plays = (t, s) => t.segments.some((x) => s * 30 >= x.from && s * 30 < x.to);

test('pauses go, words stay, frames add up', () => {
  const t = build();
  assert.ok(t.duration < 4.2 && t.duration > 2.8, String(t.duration));
  for (const w of words) assert.ok(plays(t, (w.start + w.end) / 2), w.text);
  assert.equal(t.segments.reduce((n, s) => n + s.to - s.from, 0), t.frames);
  t.segments.forEach((s, i) => assert.equal(s.at, i ? t.segments[i - 1].at + t.segments[i - 1].to - t.segments[i - 1].from : 0));
});
test('a protected range keeps its pauses', () => {
  const t = build({ protect: [{ media: 'v', from: 0, to: 3 }] });
  for (const s of [0.1, 2.5]) assert.ok(plays(t, s));
  assert.ok(!plays(t, 6.5));
});
test('loud wordless stretches stay unless asked for', () => {
  const e = env(); for (let i = 580; i < 760; i++) e[i] = -20;
  assert.ok(plays(build({}, e), 6.5));
  assert.ok(!plays(build({ pauses: { remove: true, maxPause: 0.45, wordless: true } }, e), 6.5));
});
test('pauses are found over street noise', () => assert.ok(!plays(build({}, env(-34, -20)), 6.5)));
test('fillers go and cuts grow to whole words', () => {
  const t = build({ removeFillers: true, cut: [{ media: 'v', from: 1.6, to: 1.7, reason: 'retake' }] });
  assert.ok(!plays(t, 4.15)); assert.ok(!plays(t, 1.85));
  assert.ok(!t.captions.some((c) => /um|there/i.test(c.text)));
});
test('captions fit the video, never overlap, and take fixes', () => {
  const t = build({ captions: { ...DEFAULT_CAPTIONS, enabled: true, fixes: [{ media: 'v', word: 0, text: 'Hola' }] } });
  assert.match(t.captions[0].text, /^Hola/);
  t.captions.forEach((c, i) => { assert.ok(c.to > c.from && c.to <= t.frames); if (i) assert.ok(c.from >= t.captions[i - 1].to); });
});
test('b-roll follows its words when the cut changes', () => {
  const b = { broll: [{ media: 'p', over: 'v', at: 8, duration: 5 }] };
  const [one, two] = [build(b), build({ ...b, pauses: { remove: false, maxPause: 0.45, wordless: false } })];
  assert.ok(one.layers[0].from < two.layers[0].from); assert.equal(one.layers[0].to, one.frames);
});
test('clips can be reordered', () => {
  const t = build({ clips: [{ media: 'v', from: 7.9, to: 8.6 }, { media: 'v', from: 1, to: 1.9 }] });
  assert.ok(t.segments[0].from > t.segments.at(-1).from);
});
test('bad plans are refused with reasons', () => {
  assert.deepEqual(validate(edit(), media, transcripts), []);
  assert.match(validate(edit({ clips: [{ media: 'x', from: 0, to: 2 }] }), media).join(), /no media called x/);
  assert.match(validate(edit({ clips: [{ media: 'v', from: 5, to: 99 }] }), media).join(), /outside the footage/);
  assert.match(validate({ ...edit(), run: 'rm' }, media).join(), /not a known setting/);
  assert.match(validate({ clips: [] }, media).join(), /missing/);
  assert.throws(() => build({ cut: [{ media: 'v', from: 0, to: 10, reason: '' }] }), /nothing to watch/);
});
test('levels, stretched words and gaps', () => {
  assert.equal(levels(new Int16Array(320)).length, 2);
  const [w] = tightenWords([W('Hi', 1, 3.9)], env()); assert.ok(w.end < 2);
  assert.ok(quietLine(env(-34)) > -34);
  assert.ok(gaps(words, env(), 10).some((g) => g.start === 5.3 && g.quiet.length === 1));
});
test('a sentence does not leave its last word alone', () => {
  const g = groupWords('days I am going to one.'.split(' ').map((t, i) => W(t, i * 0.2, i * 0.2 + 0.18)));
  assert.equal(g.length, 1);
});
test('whisper pieces join into words and sound notes go', () => {
  const tok = (text, a, b) => ({ text, offsets: { from: a, to: b }, t_dtw: -1 });
  const out = wordsFromWhisper({ transcription: [{ tokens: [tok('[_BEG_]', 0, 0), tok(' Pea', 0, 200), tok('nut', 200, 400), tok(' (laughs)', 500, 900), tok(' ok', 1000, 1200), tok('.', 1200, 1200)] }] });
  assert.deepEqual(out.map((w) => w.text), ['Peanut', 'ok.']);
});
test('effects stay with their moment, and lost ones are reported', () => {
  const fx = (at) => ({ type: 'punch_in', media: 'v', at, duration: 1, amount: 1.3, x: -1, y: -1 }); const t = build({ effects: [fx(8.1), fx(6.2)] });
  assert.equal(t.effects.length, 1 + (t.dropped.length ? 0 : 1)); assert.ok(t.effects.at(-1).from < 8.1 * 30);
  const z = camera({ ...t, effects: [{ type: 'punch_in', from: 0, to: 30, amount: 1.3, x: 0.9, y: 0.1 }] }, 15, { ...t.segments[0], focus: 'center' }, 0.5, () => [0.5, 0.5]); assert.ok(Math.abs(z.zoom - 1.3) < 0.01 && z.x > 0.85);
});
test('slow motion and speed change length exactly', () => {
  const off = { remove: false, maxPause: 0.45, wordless: false }; const clips = (speed) => [{ media: 'v', from: 1, to: 5, speed, focus: 'auto', fit: 'fill', steady: false, label: '', transition: 'none' }];
  assert.ok(Math.abs(build({ clips: clips(2), pauses: off }).duration - 2) < 0.2); const plainRun = build({ clips: clips(1), pauses: off }).duration; const t = build({ clips: clips(1), pauses: off, effects: [{ type: 'slow_motion', media: 'v', at: 2, duration: 1, amount: 0.5, x: -1, y: -1 }] });
  assert.ok(t.duration > plainRun + 0.6 && t.duration < plainRun + 1.05, `${plainRun} ${t.duration}`); assert.equal(t.segments.reduce((n, s) => n + s.len, 0), t.frames); t.segments.forEach((s, i) => assert.equal(s.at, i ? t.segments[i - 1].at + t.segments[i - 1].len : 0));
});
test('written captions carry two languages and punch words', () => {
  assert.deepEqual(marked("Let's *go now!* ok*ay*"), [{ text: "Let's", hot: false }, { text: 'go', hot: true }, { text: 'now!', hot: true }, { text: 'okay', hot: true }]);
  const t = build({ captions: { ...DEFAULT_CAPTIONS, enabled: true, lines: [{ media: 'v', from: 1, to: 2, text: 'Hello *there*', second: 'Olá *aí*', color: '' }] } });
  assert.equal(t.captions.length, 1); assert.equal(t.captions[0].second[1].hot, true); assert.ok(t.captions[0].words[1].from > t.captions[0].words[0].from);
});
test('two microphones line up, strangers do not', () => {
  let seed = 3; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }; const loud = Array.from({ length: 200 }, () => rnd() > 0.55); const sound = new Int16Array(8000 * 20).map((_, i) => (rnd() - 0.5) * (loud[Math.floor(i / 800)] ? 20000 : 900));
  const hiss = (a, gain) => a.map((v) => v * gain + (rnd() - 0.5) * 1500); const a = onsets(hiss(sound.slice(0, 8000 * 14), 1)), b = onsets(hiss(sound.slice(8000 * 5), 0.4)); const m = match(a, b, 6, 3); assert.ok(Math.abs(m.offset - 5) < 0.03 && m.stands > 6, JSON.stringify(m));
  const other = onsets(new Int16Array(8000 * 14).map(() => (rnd() - 0.5) * 9000)); assert.ok(match(a, other, 2, 3).stands < 5);
});
test('sound effects are audible and safe; steadying is gentle; long speech splits at pauses', () => {
  for (const n of ['shutter', 'whoosh', 'pop', 'ding', 'boom', 'riser', 'click', 'record_scratch']) { const d = effect(n); const peak = d.reduce((m, v) => Math.max(m, Math.abs(v)), 0); assert.ok(peak > 0.05 && peak <= 1.5 && d.every(Number.isFinite), `${n} ${peak}`); }
  assert.deepEqual(believable([[0, 0], [0.01, 0], [0.7, 0.7], [0.01, 0], [0, 0]])[2], [0.01, 0]); const s = steadying(Array.from({ length: 90 }, (_, i) => [i % 2 ? 0.01 : -0.01, 0]), 30); assert.ok(s.every(([x]) => Math.abs(x) <= 0.045) && Math.abs(s[45][0]) > 0.003);
  const e = Array.from({ length: 6000 }, (_, i) => (i % 1500 > 1400 ? -70 : -20)); const p = pieces(e); assert.ok(p.length >= 3 && p.every(([a, b]) => b - a <= 20.01)); assert.equal(p.at(-1)[1], 60); for (const [, cut] of p.slice(0, -1)) assert.ok((cut * 100) % 1500 > 1400);
});
test('a chat comment moves when a face is in its place', () => {
  const place = (faces) => { const t = { captions: [], texts: [{ kind: 'comment', from: 0, to: 60 }] }; commentsOffFaces(t, () => faces); return t.texts[0].y; };
  assert.equal(place([]), 0.7734); assert.equal(place([[0.1, 0.72, 0.3, 0.2]]), 0.14); assert.equal(place([[0.8, 0.72, 0.2, 0.2]]), 0.7734);
});

test('the still to mark is near the changes, not where the car looks biggest', () => {
  const seen = Array.from({ length: 400 }, (_, i) => ({ n: 1300 + i, area: i < 40 ? 0.42 : 0.26, tip: i >= 240 && i < 260 ? [1, 1] : null }));
  const still = stillToMark(seen, [1447, 1552, 1601]).n; assert.ok(still >= 1432 && still <= 1616 && still !== 1552); assert.equal(seen.find((s) => s.n === still).tip, null);
});
test('spoken orders land on the word, and a review cannot remove them or the title', () => {
  const order = (over) => ({ media: 'v', from: 1, to: 1.9, said: 'Make it *red*', second: '', action: 'paint', color: '#c80c10', text: '', doneAt: 4.0, done: 'Red', ...over });
  const spoken = { v: { language: 'en', words: [...words.slice(0, 2), W('Boom.', 4.5, 4.8), ...words.slice(4)] } }; const whole = { pauses: { remove: false, maxPause: 0.45, wordless: false }, voiceCommands: [order()] };
  const t = compile(upgrade(edit(whole)), media, spoken, { v: env() }); assert.equal(t.commands.length, 1); assert.equal(t.commands[0].done, 135);
  assert.ok(validate(edit({ voiceCommands: [order({ color: 'red paint' })] }), media, spoken).length); assert.deepEqual(upgrade(edit()).voiceCommands, []);
  const title = { kind: 'title', text: 'My car' }; const kept = keepAsked({ texts: [title], voiceCommands: [order()], graphics: { badge: 'WATCH HIKARI' } }, { texts: [], voiceCommands: [], graphics: { badge: '' } }); assert.deepEqual([kept.texts, kept.voiceCommands.length, kept.graphics.badge], [[title], 1, 'WATCH HIKARI']);
});

test('screens replace each other, and a swipe brings the apps back', () => {
  const at = (action, done, text = '') => ({ action, done, text, media: 'v' }); const list = screenList([at('weather', 30), at('week', 90), at('inbox', 200), at('replies', 260), at('swipe_away', 330), at('none', null), at('browser', 450, 'cars'), at('game', 550), at('swipe_away', 800)], 30);
  assert.deepEqual(list.map((s) => [s.show, s.from, s.end, s.how, s.leave]), [['weather', 30, 90, 'open', 'slide'], ['week', 90, 200, 'slide', 'fold'], ['inbox', 200, 330, 'open', 'swipe'], ['home', 347, 450, 'open', 'fold'], ['browser', 450, 550, 'open', 'grow'], ['game', 550, 800, 'grow', 'swipe']]);
  assert.equal(list[2].sort, 260); assert.equal(screenList([at('paint', 10)], 30).length, 0); assert.equal(gameState(5, [1, 2]).score, 350);
});
test('every screen draws', () => {
  for (const [name, { w, h }] of Object.entries(SCREENS)) { const c = createCanvas(w, h); screens[name](c.getContext('2d'), { t: 2, jumps: [1.8], typed: 1, page: 1, done: 4 }); const d = c.getContext('2d').getImageData(0, 0, w, h).data; assert.ok(d.some((v) => v > 200), name); }
});
test('a screen lands on the hand that goes with it', () => {
  const list = [{ action: 'week', from: 170, done: 219 }, { action: 'inbox', from: 291, done: 330 }, { action: 'ending', from: 1400, done: 1449 }]; toHands(list, [248, 600, 1430], 30); assert.deepEqual(list.map((c) => c.done), [248, 330, 1449]);
});
