import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, validate, DEFAULT_CAPTIONS } from '../engine/plan.js';
import { gaps, levels, quietLine, tightenWords } from '../engine/audio.js';
import { groupWords } from '../engine/captions.js';
import { wordsFromWhisper } from '../engine/transcribe.js';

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
  assert.ok(one.broll[0].from < two.broll[0].from); assert.equal(one.broll[0].to, one.frames);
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
