// The edit plan: what an assistant may ask for, how it is checked, and how it becomes exact frames.
import { ClippyError, round3 } from './util.js';
import { gaps } from './audio.js';
import { groupWords } from './captions.js';

const num = (description) => ({ type: 'number', description });
const str = (description) => ({ type: 'string', description });
const obj = (properties, description) => ({ type: 'object', description, properties, required: Object.keys(properties), additionalProperties: false });
const arr = (items, description) => ({ type: 'array', items, description });
const oneOf = (values, description) => ({ type: 'string', enum: values, description });
const span = (extra = {}) => obj({ media: str('media id'), from: num('source seconds'), to: num('source seconds'), ...extra });

export const EDIT_SCHEMA = obj({
  clips: arr(span(), 'Footage to use, in playing order. Normally one clip per video covering its whole length; use narrower ranges to pick moments or reorder.'),
  cut: arr(span({ reason: str('why, in a few words') }), 'Ranges to remove on top of automatic pause removal: retakes, false starts, tangents, anything asked for.'),
  protect: arr(span(), 'Ranges to leave exactly as recorded. Pauses, fillers and cuts inside them are kept.'),
  pauses: obj({
    remove: { type: 'boolean' },
    maxPause: num('A pause longer than this many seconds is shortened. 0.45 is natural, 0.3 punchy, 0.8 relaxed. 0.2 to 3.'),
    wordless: { type: 'boolean', description: 'Also cut stretches that have sound but no words (street noise, music, laughter). Only when asked for a tight cut or for talking only.' },
  }),
  removeFillers: { type: 'boolean', description: 'Remove um, uh and similar.' },
  captions: obj({
    enabled: { type: 'boolean' },
    size: oneOf(['small', 'medium', 'large']),
    position: oneOf(['top', 'middle', 'bottom']),
    style: oneOf(['box', 'outline'], 'box: white text on a soft dark box. outline: bold white text with a black edge.'),
    fixes: arr(obj({ media: str('media id'), word: num('word number'), text: str('corrected text; empty hides the word') }), 'Corrections to misheard words. Never used to change what was said.'),
  }),
  broll: arr(obj({ media: str('photo or video id'), over: str('media id of the footage it covers'), at: num('source seconds in the covered footage'), duration: num('seconds, 0.5 to 15') }), 'Pictures shown over the footage while its sound continues.'),
  aspect: oneOf(['original', '9:16', '4:5', '1:1', '16:9'], 'Output shape. Anything but original crops from the center.'),
});

export const DEFAULT_CAPTIONS = { enabled: false, size: 'medium', position: 'bottom', style: 'box', fixes: [] };

/** Minimal JSON-schema check for the subset used above. Returns human-readable problems. */
export function schemaProblems(value, schema, at = 'edit') {
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${at} must be an object`];
    return [
      ...schema.required.filter((k) => !(k in value)).map((k) => `${at}.${k} is missing`),
      ...Object.keys(value).filter((k) => !(k in schema.properties)).map((k) => `${at}.${k} is not a known setting`),
      ...Object.entries(schema.properties).flatMap(([k, s]) => (k in value ? schemaProblems(value[k], s, `${at}.${k}`) : [])),
    ];
  }
  if (schema.type === 'array') return Array.isArray(value) ? value.length > 400 ? [`${at} has too many items`] : value.flatMap((v, i) => schemaProblems(v, schema.items, `${at}[${i}]`)) : [`${at} must be a list`];
  if (schema.type === 'number') return typeof value === 'number' && Number.isFinite(value) ? [] : [`${at} must be a number`];
  if (typeof value !== schema.type) return [`${at} must be a ${schema.type}`];
  if (schema.enum && !schema.enum.includes(value)) return [`${at} must be one of ${schema.enum.join(', ')}`];
  return [];
}

/** Everything wrong with a proposed edit, so an assistant can fix it in one go. Empty means safe to compile. */
export function validate(edit, media, transcripts = {}) {
  const problems = schemaProblems(edit, EDIT_SCHEMA);
  if (problems.length) return problems;
  const byId = new Map(media.map((m) => [m.id, m]));
  const checkSpan = (s, at) => {
    const m = byId.get(s.media);
    if (!m) return problems.push(`${at}: there is no media called ${s.media}`);
    if (m.kind !== 'video') return problems.push(`${at}: ${s.media} is a photo; use it in broll`);
    if (s.from < 0 || s.to > m.duration + 0.25) problems.push(`${at}: ${s.from} to ${s.to} is outside the footage (0 to ${m.duration})`);
    if (s.to - s.from < 0.1) problems.push(`${at}: "to" must be later than "from"`);
  };
  if (!edit.clips.length) problems.push('clips is empty: there would be nothing to watch');
  edit.clips.forEach((s, i) => checkSpan(s, `clips[${i}]`));
  edit.cut.forEach((s, i) => checkSpan(s, `cut[${i}]`));
  edit.protect.forEach((s, i) => checkSpan(s, `protect[${i}]`));
  if (edit.pauses.maxPause < 0.2 || edit.pauses.maxPause > 3) problems.push('pauses.maxPause must be from 0.2 to 3');
  edit.captions.fixes.forEach((f, i) => {
    if (!transcripts[f.media]?.words?.[f.word]) problems.push(`captions.fixes[${i}]: ${f.media} has no word ${f.word}`);
    if (f.text.length > 60) problems.push(`captions.fixes[${i}]: too long for one word`);
  });
  edit.broll.forEach((b, i) => {
    if (!byId.has(b.media)) problems.push(`broll[${i}]: there is no media called ${b.media}`);
    const under = byId.get(b.over);
    if (under?.kind !== 'video') problems.push(`broll[${i}].over must be a video in this project`);
    else if (b.at < 0 || b.at > under.duration) problems.push(`broll[${i}].at is outside ${b.over}`);
    if (b.duration < 0.5 || b.duration > 15) problems.push(`broll[${i}].duration must be from 0.5 to 15`);
  });
  return problems;
}

// Hesitation sounds only, never real words. From Montaj's steps/speech/rm_fillers.py (MIT).
const FILLERS = {
  en: /^(um|uh|uhh|umm|hmm|hm|ah|ahh|er|erm|mhm|uh-huh)$/i, es: /^(eh|ehh|em|emm|mmm|mm|aam|am)$/i,
  pt: /^(eh|ehh|hum|hmm|aam|am)$/i, fr: /^(euh|heu|hum|hmm)$/i, de: /^(äh|ähm|öhm|hm|mhm)$/i,
};
export const isFiller = (text, language) => (FILLERS[language] || FILLERS.en).test(text.replace(/[^\p{L}\p{N}-]/gu, ''));

const subtract = (pieces, holes) => holes.reduce((all, [a, b]) => all.flatMap(([s, e]) => (b <= s || a >= e ? [[s, e]] : [[s, a], [b, e]].filter(([x, y]) => y - x > 1e-6))), pieces);
const BREATH = 0.08;

/** The pause cuts for one source: where a wordless stretch runs past maxPause, less a breath each side. */
export function pauseCuts(m, words, env, { maxPause, wordless }) {
  if (!env.length) return [];
  const cuts = [];
  for (const g of gaps(words, env, m.duration, Math.min(maxPause, 0.3))) {
    const runs = wordless && words.length ? [[g.start, g.end]] : g.quiet;
    for (const [s, e] of runs) {
      const [head, tail] = [s <= 0.02, e >= m.duration - 0.05];
      if (!head && !tail && e - s <= maxPause) continue;
      const pad = Math.min(BREATH, maxPause / 2);
      const [a, b] = [head ? 0 : s + pad, tail ? m.duration : e - pad];
      if (b - a > 0.05) cuts.push([a, b]);
    }
  }
  return cuts;
}

function size(aspect, m) {
  let [w, h] = [m.width, m.height];
  if (aspect !== 'original') {
    const [x, y] = aspect.split(':').map(Number);
    const short = Math.min(w, h); const r = x / y;
    [w, h] = r <= 1 ? [short, short / r] : [short * r, short];
  }
  return [w, h].map((n) => Math.round(n / 2) * 2);
}

/** Turn a valid edit into frames. Pure: the same inputs always give the same timeline. */
export function compile(edit, media, transcripts, levels) {
  const byId = new Map(media.map((m) => [m.id, m]));
  const wordsOf = (id) => transcripts[id]?.words || [];
  const first = byId.get(edit.clips[0].media);
  const { fps } = first; const [width, height] = size(edit.aspect, first);
  const removed = { pauses: 0, fillers: 0, cuts: 0 };
  const cache = new Map();
  const holesFor = (id) => {
    if (cache.has(id)) return cache.get(id);
    const m = byId.get(id); const words = wordsOf(id);
    const guard = edit.protect.filter((p) => p.media === id).map((p) => [p.from, p.to]);
    const outside = (list) => guard.length ? list.flatMap((c) => subtract([c], guard)) : list;
    const pauses = outside(edit.pauses.remove ? pauseCuts(m, words, levels[id] || [], edit.pauses) : []);
    const fillers = outside(edit.removeFillers ? words.filter((w) => isFiller(w.text, transcripts[id]?.language)).map((w) => [w.start - 0.02, w.end + 0.02]) : []);
    const cuts = outside(edit.cut.filter((c) => c.media === id).map((c) => snap(c, words)));
    cache.set(id, { pauses, fillers, cuts });
    return cache.get(id);
  };
  const segments = [];
  let frame = 0;
  for (const clip of edit.clips) {
    const m = byId.get(clip.media); const words = wordsOf(clip.media);
    const { pauses, fillers, cuts } = holesFor(clip.media);
    let pieces = [snap({ from: clip.from, to: Math.min(clip.to, m.duration) }, words, true)];
    for (const [key, holes] of Object.entries({ cuts, pauses, fillers })) {
      const before = total(pieces); pieces = subtract(pieces, holes); removed[key] += before - total(pieces);
    }
    const lastFrame = Math.floor(m.duration * fps);
    for (const [s, e] of pieces) {
      const heard = words.some((w) => mid(w) >= s && mid(w) < e);
      if (e - s < (heard ? 0.08 : 0.25) && pieces.length > 1) continue; // a sliver would flash by
      const [a, b] = [Math.max(0, Math.round(s * fps)), Math.min(lastFrame, Math.round(e * fps))];
      if (b <= a) continue;
      const prev = segments.at(-1);
      if (prev && prev.media === clip.media && prev.to === a) { prev.to = b; frame += b - a; continue; }
      segments.push({ media: clip.media, from: a, to: b, at: frame });
      frame += b - a;
    }
  }
  if (!frame) throw new ClippyError('empty_edit', 'That edit would leave nothing to watch.');

  const fixes = new Map(edit.captions.fixes.map((f) => [`${f.media}:${f.word}`, f.text.trim()]));
  const spoken = [];
  for (const seg of segments) wordsOf(seg.media).forEach((w, i) => {
    const [a, b] = [seg.from / fps, seg.to / fps];
    if (mid(w) < a || mid(w) >= b) return;
    const text = fixes.get(`${seg.media}:${i}`) ?? w.text;
    if (text) spoken.push({ text, start: seg.at / fps + Math.max(0, w.start - a), end: seg.at / fps + Math.min(b, w.end) - a });
  });
  const captions = edit.captions.enabled ? groupWords(spoken, frame / fps).map((c) => ({ text: c.text, from: Math.round(c.start * fps), to: Math.min(frame, Math.round(c.end * fps)) })).filter((c) => c.to > c.from) : [];

  const broll = edit.broll.map((b) => {
    const f = Math.round(b.at * fps);
    const seg = segments.find((s) => s.media === b.over && f < s.to);
    if (!seg) return null;
    const from = seg.at + Math.max(0, f - seg.from);
    const longest = byId.get(b.media).kind === 'video' ? Math.floor(byId.get(b.media).duration * fps) : Infinity;
    return { media: b.media, from, to: Math.min(frame, from + Math.round(b.duration * fps), from + longest) };
  }).filter((b) => b && b.to > b.from);

  for (const k of Object.keys(removed)) removed[k] = round3(removed[k]);
  return { fps, width, height, frames: frame, duration: round3(frame / fps), segments, captions, broll, removed };
}

const mid = (w) => (w.start + w.end) / 2;
const total = (pieces) => pieces.reduce((n, [s, e]) => n + e - s, 0);
/** Move an edge that lands inside a word to that word's edge. Removing grows to whole words; keeping does too. */
function snap({ from, to }, words, keep = false) {
  const a = words.find((w) => from > w.start && from < w.end);
  const b = words.find((w) => to > w.start && to < w.end);
  const pad = keep ? 0.04 : 0.02;
  return [Math.max(0, a ? a.start - pad : from), b ? b.end + pad : to];
}
