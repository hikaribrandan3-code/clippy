// The edit plan: what an assistant may ask for, how it is checked, and how it becomes exact frames.
// Pure functions. A plan is data; nothing in it can name a file, a filter or a command.
import { ClippyError, round3 } from './util.js';
import { gaps } from './audio.js';
import { groupWords } from './phrases.js';

const num = (description) => ({ type: 'number', description });
const str = (description) => ({ type: 'string', description });
const yes = (description) => ({ type: 'boolean', description });
const obj = (properties, description) => ({ type: 'object', description, properties, required: Object.keys(properties), additionalProperties: false });
const arr = (items, description) => ({ type: 'array', items, description });
const oneOf = (values, description) => ({ type: 'string', enum: values, description });
const span = (extra = {}) => obj({ media: str('media id'), from: num('source seconds'), to: num('source seconds'), ...extra });
const colour = (what) => str(`${what}, as #rrggbb`);

export const SOUNDS = ['shutter', 'whoosh', 'pop', 'ding', 'boom', 'riser', 'click', 'record_scratch'];
export const EFFECTS = ['punch_in', 'zoom_in', 'follow', 'paparazzi', 'freeze', 'flash', 'shake', 'black_and_white', 'slow_motion'];
export const TRANSITIONS = ['none', 'dissolve', 'fade_black', 'flash', 'whip', 'slide', 'zoom'];

export const LOOK_SCHEMA = {
  size: oneOf(['small', 'medium', 'large']),
  position: oneOf(['auto', 'top', 'middle', 'lower_middle', 'bottom'], 'lower_middle sits two thirds down, clear of the buttons apps draw over a video. auto is lower_middle unless a face is there.'),
  style: oneOf(['box', 'outline', 'shadow'], 'box: text on a soft dark box. outline: bold text with a dark edge. shadow: text with a soft shadow.'),
  font: str('clean, impact, rounded, serif, mono, or the id of a font file in the saved style'),
  uppercase: yes(),
  animation: oneOf(['none', 'pop', 'rise', 'highlight', 'karaoke', 'word_by_word'], 'highlight: the word being said changes colour. karaoke: words fill with colour as they are said. word_by_word: words appear as they are said.'),
  color: colour('text'), emphasis: colour('punch words, and the active word in highlight and karaoke'),
  secondColor: colour('punch words of the second language'),
};
const GRAPHICS_SCHEMA = {
  badge: str('Two short words with a space, drawn top left as two slanted blocks, such as WATCH HIKARI. Empty for none.'),
  badgeColor: colour('first badge block'),
  recTimer: yes('Blinking red REC light with a running timer, top right.'),
  logo: str('Media id of a brand photo, or asset id from the saved style, shown small in a corner. Empty for none.'),
};
const AUDIO_SCHEMA = {
  denoise: yes('Reduce steady background noise. Leave false when engines, horns or street sound matter.'),
  voice: num('Loudness of the footage sound, 0 to 1.5. 1 is as recorded.'),
  music: str('Media id of an audio file added as music. Empty for none.'), musicFrom: num('Where in the music to start, seconds'), musicVolume: num('0 to 1. 0.25 sits under speech.'), duck: yes('Lower the music while someone speaks.'),
};
const COLOUR_SCHEMA = { look: oneOf(['none', 'vivid', 'warm', 'cool', 'cinematic', 'vintage', 'black_and_white']), brightness: num('-1 to 1, 0 unchanged'), contrast: num('-1 to 1'), saturation: num('-1 to 1') };

export const EDIT_SCHEMA = obj({
  clips: arr(span({
    speed: num('1 is normal, 0.5 half speed, 2 double. 0.25 to 4.'),
    focus: oneOf(['auto', 'center', 'left', 'right', 'top', 'bottom'], 'What stays in frame when the shape crops the picture. auto follows the main person or subject.'),
    fit: oneOf(['fill', 'blur'], 'fill crops to the output shape. blur shows the whole picture over a blurred copy of itself.'),
    steady: yes('Smooth out camera shake. Not for clips where the movement is the point.'),
    label: str('Small tag under the badge while this clip plays, such as FRONT CAMERA. Empty for none.'),
    transition: oneOf(TRANSITIONS, 'How this clip begins. none is a clean cut and is right most of the time.'),
  }), 'Footage in playing order. A clip can repeat an earlier range, for example at speed 0.5 as an instant replay.'),
  cut: arr(span({ reason: str('why, in a few words') }), 'Ranges to remove on top of automatic pause removal.'),
  protect: arr(span(), 'Ranges to leave exactly as recorded. Pauses, fillers and cuts inside them are kept.'),
  pauses: obj({
    remove: yes(), maxPause: num('A pause longer than this many seconds is shortened. 0.45 is natural, 0.3 punchy, 0.8 relaxed. 0.2 to 3.'),
    wordless: yes('Also cut stretches that have sound but no words. Only when asked for talking only.'),
  }),
  removeFillers: yes('Remove um, uh and similar.'),
  captions: obj({
    enabled: yes(), ...LOOK_SCHEMA,
    fixes: arr(obj({ media: str('media id'), word: num('word number'), text: str('corrected text; empty hides the word') }), 'Corrections to misheard words when captions follow the transcript.'),
    lines: arr(span({
      text: str('Caption text. Put *asterisks* around the punch words.'), second: str('The same line in the second language, also with *asterisks*. Empty when there is only one language.'),
      color: str('Colour for this speaker, as #rrggbb. Empty uses the normal colour.'),
    }), 'Written captions, for translation, two languages, punch words or wrong transcripts. When any are given for a video they replace its automatic captions, so cover every spoken line that is kept. Short lines of up to about 6 words, timed to the speech.'),
  }),
  effects: arr(obj({
    type: oneOf(EFFECTS, 'punch_in: sudden closer view. zoom_in: slow push. follow: closer and tracking the subject. paparazzi: brief black and white freeze with flash and shutter sound while the audio carries on. freeze: hold the picture while the audio carries on. slow_motion: ramps down and back up, stretching time.'),
    media: str('media id'), at: num('source seconds'), duration: num('seconds, 0.1 to 10. paparazzi is about 0.35.'),
    amount: num('Zoom for punch_in, zoom_in and follow (1.1 to 2.5). Speed for slow_motion (0.2 to 0.8). Strength 0 to 1 for the others.'),
    x: num('Where to aim, 0 left to 1 right in the source picture. -1 finds the main subject.'), y: num('0 top to 1 bottom, or -1'),
  })),
  layers: arr(obj({
    media: str('photo or video id'), over: str('media id of the footage it goes with'), at: num('source seconds in that footage'), duration: num('seconds, 0.5 to 60'),
    from: num('Where the layer starts in its own video. -1 lines it up with the footage when both cameras recorded the same moment, otherwise 0.'),
    layout: oneOf(['full', 'small_top_left', 'small_top_right', 'small_bottom_left', 'small_bottom_right', 'half_top', 'half_bottom'], 'full covers the picture. small is picture in picture. half splits the screen, with the footage in the other half.'),
    volume: num('0 keeps only the sound of the footage'),
  }), 'Pictures or video over the footage while it keeps playing: b-roll, picture in picture, split screen.'),
  texts: arr(obj({
    kind: oneOf(['title', 'label', 'comment'], 'title: big text. label: small tag. comment: an invented live chat remark.'),
    text: str('What it says'), media: str('media id'), at: num('source seconds'), duration: num('seconds, 0.5 to 15. Comments are about 2.25.'),
    position: oneOf(['top', 'middle', 'bottom'], 'Ignored for comments'),
  })),
  reactions: arr(obj({ kind: oneOf(['hearts_and_likes', 'hearts', 'laughs', 'fire']), media: str('media id'), at: num('source seconds'), count: num('1 to 20. 5 is a normal burst.') }), 'Floating reactions up the right side.'),
  sounds: arr(obj({ name: oneOf(SOUNDS), media: str('media id'), at: num('source seconds'), volume: num('0 to 1') }), 'Added sound effects. paparazzi already brings its own shutter.'),
  voiceovers: arr(obj({ media: str('id of a recorded voiceover'), over: str('media id of the footage it starts with'), at: num('source seconds in that footage'), volume: num('0 to 1.5') })),
  voiceCommands: arr(span({
    said: str('What they told the assistant, cleaned up and short, such as "Change the color to *yellow*". Asterisks around the word that matters. At most 60 letters.'),
    second: str('The same in the second caption language, or empty'),
    action: oneOf(['none', 'paint', 'banner', 'taxi', 'original', 'weather', 'week', 'inbox', 'replies', 'home', 'browser', 'game', 'editor', 'ending', 'swipe_away'], 'What happens in the picture. On a car: paint is a new body colour, banner is words across the top of the windshield, taxi is yellow with checkers and a roof sign, original is back to how it was filmed. Screens that float in the room, each replacing the one before: weather (today), week (the forecast for the week), inbox (example emails), replies (the inbox narrows to the ones to answer), home (a row of apps), browser (types a search), game (a runner game, with a see-through controller when hands are up), editor (Clippy editing an earlier video of this project, or this footage, which scrolls with the hand), ending (a last block joins the video in the editor), swipe_away (the screen flies off). none: only the bar reacts.'),
    color: str('For paint and banner, as #rrggbb. Empty otherwise. Deep, real car colours look best, such as #f6ba06 yellow or #c80c10 red.'), text: str('For banner: the words, at most 22 letters. For browser: what is typed, at most 24 letters. Empty otherwise.'),
    doneAt: num('Source second when it happens, usually on their "boom" or right after they finish. -1 when nothing happens, such as for "Hey ChatGPT" or "thank you".'),
    done: str('What the bar says then, two to four words such as "Painted yellow". Empty when doneAt is -1.'),
  }), 'Orders spoken to an assistant in the footage ("Hey ChatGPT, change the color to red"). A glass voice bar appears, hears them, and the change happens in the picture. from and to are where each order is spoken. Captions step aside while the bar shows the words.'),
  graphics: obj(GRAPHICS_SCHEMA), audio: obj(AUDIO_SCHEMA), colour: obj(COLOUR_SCHEMA),
  aspect: oneOf(['original', '9:16', '4:5', '1:1', '16:9'], 'Output shape. Anything but original is exported at 1080 pixels on its short side.'),
});

export const DEFAULTS = {
  clip: { speed: 1, focus: 'auto', fit: 'fill', steady: false, label: '', transition: 'none' },
  captions: { enabled: false, size: 'medium', position: 'bottom', style: 'box', font: 'clean', uppercase: false, animation: 'none', color: '#ffffff', emphasis: '#ffe420', secondColor: '#5ae8ff', fixes: [], lines: [] },
  graphics: { badge: '', badgeColor: '#e42322', recTimer: false, logo: '' },
  audio: { denoise: false, voice: 1, music: '', musicFrom: 0, musicVolume: 0.25, duck: true },
  colour: { look: 'none', brightness: 0, contrast: 0, saturation: 0 },
};
export const DEFAULT_CAPTIONS = DEFAULTS.captions;

/** Plans saved by the first Clippy lack the newer settings. Filling them in changes nothing about the cut. */
export function upgrade(edit) {
  if (!edit || typeof edit !== 'object') return edit;
  const { broll, ...e } = edit;
  return { effects: [], texts: [], reactions: [], sounds: [], voiceovers: [], voiceCommands: [], ...e,
    clips: Array.isArray(e.clips) ? e.clips.map((c) => ({ ...DEFAULTS.clip, ...c })) : e.clips,
    captions: { ...DEFAULTS.captions, ...e.captions }, graphics: { ...DEFAULTS.graphics, ...e.graphics }, audio: { ...DEFAULTS.audio, ...e.audio }, colour: { ...DEFAULTS.colour, ...e.colour },
    layers: e.layers ?? (broll || []).map((b) => ({ ...b, from: 0, layout: 'full', volume: 0 })) };
}

/** Minimal JSON-schema check for the subset used above. Returns human-readable problems. */
export function schemaProblems(value, schema, at = 'edit') {
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${at} must be an object`];
    return [
      ...schema.required.filter((k) => !(k in value)).map((k) => `${at}.${k} is missing`),
      ...Object.keys(value).filter((k) => !Object.hasOwn(schema.properties, k)).map((k) => `${at}.${k} is not a known setting`),
      ...Object.entries(schema.properties).flatMap(([k, s]) => (k in value ? schemaProblems(value[k], s, `${at}.${k}`) : [])),
    ];
  }
  if (schema.type === 'array') return Array.isArray(value) ? value.length > 400 ? [`${at} has too many items`] : value.flatMap((v, i) => schemaProblems(v, schema.items, `${at}[${i}]`)) : [`${at} must be a list`];
  if (schema.type === 'number') return typeof value === 'number' && Number.isFinite(value) ? [] : [`${at} must be a number`];
  if (typeof value !== schema.type) return [`${at} must be a ${schema.type}`];
  if (schema.enum && !schema.enum.includes(value)) return [`${at} must be one of ${schema.enum.join(', ')}`];
  if (schema.type === 'string' && value.length > 2000) return [`${at} is too long`];
  return [];
}

export const FONTS = ['clean', 'impact', 'rounded', 'serif', 'mono'];
const HEX = /^#[0-9a-f]{6}$/i;

/** Everything wrong with a proposed edit, so an assistant can fix it in one go. Empty means safe to compile. */
export function validate(edit, media, transcripts = {}, assets = []) {
  const problems = schemaProblems(edit, EDIT_SCHEMA);
  if (problems.length) return problems;
  const byId = new Map(media.map((m) => [m.id, m]));
  const add = (at, why) => problems.push(`${at}: ${why}`);
  const range = (v, lo, hi, at) => { if (v < lo || v > hi) add(at, `must be from ${lo} to ${hi}`); };
  const known = (id, at, kinds, role) => {
    const m = byId.get(id);
    if (!m) { add(at, `there is no media called ${id}`); return null; }
    if (!kinds.includes(m.kind)) { add(at, `${id} is ${m.kind === 'audio' ? 'sound only' : `a ${m.kind}`}${m.kind === 'photo' ? '; use it in layers' : ''}`); return null; }
    if (role && m.role && m.role !== role && role !== 'any') add(at, `${id} was added as ${m.role}`);
    return m;
  };
  const within = (id, t, at) => { const m = known(id, at, ['video']); if (m && (t < 0 || t > m.duration)) add(at, `${t} is outside ${id} (0 to ${m.duration})`); };
  const checkSpan = (s, at) => {
    const m = known(s.media, at, ['video']); if (!m) return;
    if (s.from < 0 || s.to > m.duration + 0.25) add(at, `${s.from} to ${s.to} is outside the footage (0 to ${m.duration})`);
    if (s.to - s.from < 0.1) add(at, '"to" must be later than "from"');
  };
  if (!edit.clips.length) problems.push('clips is empty: there would be nothing to watch');
  edit.clips.forEach((s, i) => { checkSpan(s, `clips[${i}]`); range(s.speed, 0.25, 4, `clips[${i}].speed`); if (s.label.length > 24) add(`clips[${i}].label`, 'use at most 24 letters'); });
  edit.cut.forEach((s, i) => checkSpan(s, `cut[${i}]`));
  edit.protect.forEach((s, i) => checkSpan(s, `protect[${i}]`));
  range(edit.pauses.maxPause, 0.2, 3, 'pauses.maxPause');
  const c = edit.captions;
  c.fixes.forEach((f, i) => { if (!transcripts[f.media]?.words?.[f.word]) add(`captions.fixes[${i}]`, `${f.media} has no word ${f.word}`); if (f.text.length > 60) add(`captions.fixes[${i}]`, 'too long for one word'); });
  c.lines.forEach((l, i) => { checkSpan(l, `captions.lines[${i}]`); if (!l.text.trim()) add(`captions.lines[${i}]`, 'has no text'); if (l.text.length > 90 || l.second.length > 110) add(`captions.lines[${i}]`, 'is too long to read; split it'); if (l.color && !HEX.test(l.color)) add(`captions.lines[${i}].color`, 'must look like #ffcc00'); });
  for (const k of ['color', 'emphasis', 'secondColor']) if (!HEX.test(c[k])) add(`captions.${k}`, 'must look like #ffcc00');
  if (!FONTS.includes(c.font) && !assets.some((a) => a.id === c.font && a.kind === 'font')) add('captions.font', `must be one of ${FONTS.join(', ')} or a font in the saved style`);
  edit.effects.forEach((e, i) => {
    const at = `effects[${i}]`; within(e.media, e.at, at); range(e.duration, 0.1, 10, `${at}.duration`);
    if (['punch_in', 'zoom_in', 'follow'].includes(e.type)) range(e.amount, 1.02, 2.5, `${at}.amount`); else if (e.type === 'slow_motion') range(e.amount, 0.2, 0.8, `${at}.amount`); else range(e.amount, 0, 1, `${at}.amount`);
    for (const k of ['x', 'y']) if (e[k] !== -1) range(e[k], 0, 1, `${at}.${k}`);
  });
  edit.layers.forEach((l, i) => {
    const at = `layers[${i}]`; const m = known(l.media, at, ['photo', 'video']); within(l.over, l.at, `${at}.over`); range(l.duration, 0.5, 60, `${at}.duration`); range(l.volume, 0, 1.5, `${at}.volume`);
    if (l.from !== -1 && m?.kind === 'video') range(l.from, 0, m.duration, `${at}.from`);
  });
  edit.texts.forEach((t, i) => { within(t.media, t.at, `texts[${i}]`); range(t.duration, 0.5, 15, `texts[${i}].duration`); if (!t.text.trim() || t.text.length > (t.kind === 'comment' ? 44 : 70)) add(`texts[${i}].text`, `needs 1 to ${t.kind === 'comment' ? 44 : 70} letters`); });
  edit.reactions.forEach((x, i) => { within(x.media, x.at, `reactions[${i}]`); range(x.count, 1, 20, `reactions[${i}].count`); });
  edit.sounds.forEach((x, i) => { within(x.media, x.at, `sounds[${i}]`); range(x.volume, 0, 1, `sounds[${i}].volume`); });
  edit.voiceovers.forEach((x, i) => { known(x.media, `voiceovers[${i}]`, ['audio', 'video']); within(x.over, x.at, `voiceovers[${i}].over`); range(x.volume, 0, 1.5, `voiceovers[${i}].volume`); });
  edit.voiceCommands.forEach((v, i) => {
    const at = `voiceCommands[${i}]`; checkSpan(v, at); const said = plain(v.said); if (!said || said.length > 60) add(`${at}.said`, 'needs 1 to 60 letters'); if (v.second.length > 70) add(`${at}.second`, 'use at most 70 letters'); if (v.done.length > 28) add(`${at}.done`, 'use at most 28 letters');
    if (v.doneAt === -1) { if (v.action !== 'none') add(at, 'a change needs doneAt'); } else { within(v.media, v.doneAt, `${at}.doneAt`); if (v.doneAt < v.from) add(`${at}.doneAt`, 'cannot be before the order is spoken'); if (!v.done.trim()) add(`${at}.done`, 'say what was done'); }
    if (v.action === 'paint' && !HEX.test(v.color)) add(`${at}.color`, 'must look like #f6ba06'); if (v.color && !HEX.test(v.color)) add(`${at}.color`, 'must look like #f6ba06, or be empty'); if (v.action === 'banner' && (!v.text.trim() || v.text.length > 22)) add(`${at}.text`, 'needs 1 to 22 letters');
  });
  if (edit.audio.music) known(edit.audio.music, 'audio.music', ['audio', 'video']);
  range(edit.audio.voice, 0, 1.5, 'audio.voice'); range(edit.audio.musicVolume, 0, 1, 'audio.musicVolume'); range(edit.audio.musicFrom, 0, 3600, 'audio.musicFrom');
  for (const k of ['brightness', 'contrast', 'saturation']) range(edit.colour[k], -1, 1, `colour.${k}`);
  const g = edit.graphics; if (!HEX.test(g.badgeColor)) add('graphics.badgeColor', 'must look like #ffcc00'); if (g.badge.length > 20) add('graphics.badge', 'use at most 20 letters');
  if (g.logo && !assets.some((a) => a.id === g.logo && a.kind === 'image')) known(g.logo, 'graphics.logo', ['photo']);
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

const EVEN = (n) => Math.round(n / 2) * 2;
function size(aspect, m) {
  if (aspect === 'original') return [m.width, m.height].map(EVEN);
  const [x, y] = aspect.split(':').map(Number); const r = x / y;
  return (r <= 1 ? [1080, 1080 / r] : [1080 * r, 1080]).map(EVEN);
}

/** Turn a valid edit into frames. Pure: the same inputs always give the same timeline. */
export function compile(edit, media, transcripts, levels, { sync = [] } = {}) {
  edit = upgrade(edit);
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
  const segments = []; let frame = 0;
  const put = (s) => { segments.push({ ...s, at: frame }); frame += s.len; };
  edit.clips.forEach((clip, index) => {
    const m = byId.get(clip.media); const words = wordsOf(clip.media);
    const { pauses, fillers, cuts } = holesFor(clip.media);
    let pieces = [snap({ from: clip.from, to: Math.min(clip.to, m.duration) }, words, true)];
    for (const [key, holes] of Object.entries({ cuts, pauses, fillers })) {
      const before = total(pieces); pieces = subtract(pieces, holes); removed[key] += before - total(pieces);
    }
    const lastFrame = Math.floor(m.duration * fps); const slow = edit.effects.filter((e) => e.type === 'slow_motion' && e.media === clip.media);
    let fresh = true;
    for (const [s, e] of pieces) {
      const heard = words.some((w) => mid(w) >= s && mid(w) < e);
      if (e - s < (heard ? 0.08 : 0.25) && pieces.length > 1) continue; // a sliver would flash by
      const [a, b] = [Math.max(0, Math.round(s * fps)), Math.min(lastFrame, Math.round(e * fps))];
      if (b <= a) continue;
      for (const [from, to, speed] of paces(a, b, clip.speed, slow, fps)) {
        const prev = segments.at(-1);
        if (prev && prev.clip === index && prev.media === clip.media && prev.to === from && prev.speed === speed && speed === 1) { prev.to = to; prev.len += to - from; frame += to - from; continue; }
        put({ media: clip.media, from, to, len: Math.max(1, Math.round((to - from) / speed)), speed, clip: index, focus: clip.focus, fit: clip.fit, steady: clip.steady, label: clip.label, transition: fresh && segments.length ? clip.transition : 'none' });
        fresh = false;
      }
    }
  });
  if (!frame) throw new ClippyError('empty_edit', 'That edit would leave nothing to watch.');

  // Everything else is anchored to a moment in the footage, so it stays with that moment when the cut changes.
  const dropped = [];
  const place = (id, t, what) => {
    const f = t * fps; const hit = segments.find((s) => s.media === id && f >= s.from - 0.5 && f < s.to);
    if (hit) return Math.min(hit.at + hit.len - 1, hit.at + Math.max(0, Math.round((f - hit.from) / hit.speed)));
    const next = segments.find((s) => s.media === id && s.from >= f && s.from - f < fps * 1.5);
    if (next) return next.at;
    if (what) dropped.push(`${what} at ${t} s of ${id}: that moment is not in the cut`);
    return null;
  };
  const anchored = (list, name, make) => list.map((x, i) => { const at = place(x.media, x.at, `${name(x)} ${i + 1}`); return at === null ? null : make(x, at); }).filter(Boolean);
  const until = (at, secs) => Math.min(frame, at + Math.max(1, Math.round(secs * fps)));

  const commands = commandsFor(edit, wordsOf, fps, frame, place, dropped);
  const captions = (edit.captions.enabled ? captionsFor(edit, segments, wordsOf, fps, frame, place) : []).filter((c) => !commands.some((v) => Math.min(c.to, Math.max(v.to, v.done ?? 0) + fps * 0.4) - Math.max(c.from, v.from) > (c.to - c.from) * 0.35));
  const effects = anchored(edit.effects.filter((e) => e.type !== 'slow_motion'), (e) => e.type, (e, from) => ({ type: e.type, from, to: until(from, e.duration), amount: e.amount, x: e.x, y: e.y }));
  const sounds = anchored(edit.sounds, (s) => `sound ${s.name}`, (s, at) => ({ name: s.name, at, volume: s.volume }));
  for (const e of effects) if (e.type === 'paparazzi') sounds.push({ name: 'shutter', at: e.from, volume: 0.8 });
  const texts = anchored(edit.texts, (t) => t.kind, (t, from) => ({ kind: t.kind, text: t.text, position: t.position, from, to: until(from, t.duration) }));
  const reactions = anchored(edit.reactions, (r) => r.kind, (r, at) => ({ kind: r.kind, at, count: Math.round(r.count) }));
  const layers = edit.layers.map((l, i) => {
    const from = place(l.over, l.at, `layer ${i + 1}`); if (from === null) return null; const m = byId.get(l.media);
    let start = l.from;
    if (start === -1) { const p = sync.find((x) => (x.a === l.over && x.b === l.media) || (x.b === l.over && x.a === l.media)); start = m.kind === 'video' && p ? l.at - (p.a === l.over ? p.offset : -p.offset) : 0; if (start < 0) start = 0; }
    const source = Math.round(start * fps); const longest = m.kind === 'video' ? Math.floor(m.duration * fps) - source : Infinity;
    return { media: l.media, layout: l.layout, source, from, to: Math.min(until(from, l.duration), from + longest), volume: l.volume };
  }).filter((l, i) => { if (l && l.to <= l.from) dropped.push(`layer ${i + 1}: its video has nothing left to show at that point`); return l && l.to > l.from; });
  const voiceovers = edit.voiceovers.map((v) => { const at = place(v.over, v.at, 'voiceover'); return at === null ? null : { media: v.media, at, volume: v.volume }; }).filter(Boolean);

  for (const k of Object.keys(removed)) removed[k] = round3(removed[k]);
  return { schema: 2, fps, width, height, frames: frame, duration: round3(frame / fps), segments, captions, layers, effects, texts, reactions, sounds, voiceovers, commands, removed, dropped };
}

/** The word people say when it happens. The change lands exactly on it. */
const CUE = /^["'¡]?(boom|bam|bang|bum|pum|pow|tada|voil[aà]|pronto|listo)\b/i;
/** Orders to an assistant as frames, each word timed to the voice. */
function commandsFor(edit, wordsOf, fps, frames, place, dropped) {
  return edit.voiceCommands.map((v, i) => {
    const from = place(v.media, v.from, `voice command ${i + 1}`); if (from === null) return null; const cue = v.doneAt !== -1 && wordsOf(v.media).filter((w) => CUE.test(w.text) && w.start > v.from + 0.2 && Math.abs(w.start - v.doneAt) < 1.5).sort((x, y) => Math.abs(x.start - v.doneAt) - Math.abs(y.start - v.doneAt))[0]; const done = v.doneAt === -1 ? null : place(v.media, cue ? cue.start : v.doneAt, `the change of voice command ${i + 1}`);
    const line = { text: v.said, from: v.from, to: v.to }; const words = spread(line, v.from, v.to, wordsOf(v.media), { at: 0, from: 0, speed: 1 }, fps).map((w) => ({ text: w.text, from: place(v.media, w.start) ?? from, hot: !!w.hot })); const to = Math.min(frames, Math.max(from + 6, place(v.media, Math.max(v.from, v.to - 1 / fps)) ?? from + Math.round((v.to - v.from) * fps)));
    return { media: v.media, from, to, words, second: plain(v.second), action: done === null ? 'none' : v.action, color: v.color.toLowerCase(), text: v.text.trim(), done, doneText: v.done.trim() };
  }).filter(Boolean).sort((a, b) => a.from - b.from);
}

/** Split a stretch of frames where slow motion eases in and out. */
function paces(a, b, speed, slow, fps) {
  let out = [[a, b, speed]];
  for (const e of slow) {
    const from = Math.round(e.at * fps), to = Math.round((e.at + e.duration) * fps); if (to <= a || from >= b) continue;
    const ease = Math.min(4, Math.floor((to - from) / 14)); const steps = []; const target = speed * e.amount;
    for (let i = 0; i < 3; i++) steps.push([from + i * ease, from + (i + 1) * ease, speed + (target - speed) * ((i + 1) / 4)]);
    steps.push([from + 3 * ease, to - 3 * ease, target]);
    for (let i = 0; i < 3; i++) steps.push([to - (3 - i) * ease, to - (2 - i) * ease, target + (speed - target) * ((i + 1) / 4)]);
    out = out.flatMap(([s, t, v]) => [[s, Math.min(t, from), v], ...steps.map(([x, y, z]) => [Math.max(s, x), Math.min(t, y), z]), [Math.max(s, to), t, v]].filter(([x, y]) => y > x));
  }
  return out;
}

const plain = (s) => s.replace(/\*/g, '').trim();
/** Written lines win over the transcript for any video that has them. */
function captionsFor(edit, segments, wordsOf, fps, frames, place) {
  const c = edit.captions; const written = new Set(c.lines.map((l) => l.media));
  const fixes = new Map(c.fixes.map((f) => [`${f.media}:${f.word}`, f.text.trim()]));
  const spoken = []; const out = [];
  const timed = (seg, start, end) => { const [a, b] = [seg.from / fps, seg.to / fps]; const base = seg.at / fps; return [base + Math.max(0, start - a) / seg.speed, base + (Math.min(b, end) - a) / seg.speed]; };
  const seen = new Set();
  for (const seg of segments) {
    if (written.has(seg.media)) continue;
    wordsOf(seg.media).forEach((w, i) => {
      if (mid(w) < seg.from / fps || mid(w) >= seg.to / fps) return;
      const text = fixes.get(`${seg.media}:${i}`) ?? w.text;
      if (text) { const [start, end] = timed(seg, w.start, w.end); spoken.push({ text, start, end }); }
    });
  }
  for (const v of edit.voiceovers) { if (written.has(v.media)) continue; const at = place(v.over, v.at); if (at !== null) for (const w of wordsOf(v.media)) if (at / fps + w.end < frames / fps) spoken.push({ text: w.text, start: at / fps + w.start, end: at / fps + w.end }); }
  for (const g of groupWords(spoken.sort((a, b) => a.start - b.start), frames / fps)) out.push({ text: g.text, start: g.start, end: g.end, words: g.words, second: null });
  for (const line of c.lines) for (const seg of segments) {
    const [a, b] = [seg.from / fps, seg.to / fps]; const shown = Math.min(b, line.to) - Math.max(a, line.from);
    if (seg.media !== line.media || shown < Math.min(0.23, (line.to - line.from) * 0.5)) continue;
    const key = `${c.lines.indexOf(line)}:${seg.clip}`; const [start, end] = timed(seg, line.from, line.to);
    const last = seen.has(key) && out.findLast((o) => o.key === key); if (last && start - last.end < 0.5) { last.end = end; last.words = spread(line, last.start, end, wordsOf(line.media), seg, fps); continue; } // one line across a tightened pause
    seen.add(key);
    out.push({ key, text: plain(line.text), start, end, words: spread(line, start, end, wordsOf(line.media), seg, fps), second: line.second ? marked(line.second) : null, color: line.color || null });
  }
  out.sort((a, b) => a.start - b.start);
  return out.map((o, i) => ({ text: o.text, from: Math.round(o.start * fps), to: Math.min(frames, Math.round(Math.min(o.end, out[i + 1]?.start ?? Infinity) * fps)),
    words: o.words.map((w) => ({ text: w.text, from: Math.round(w.start * fps), hot: !!w.hot })), ...(o.second ? { second: o.second } : {}), ...(o.color ? { color: o.color } : {}) })).filter((x) => x.to > x.from);
}
/** "Let's *go!*" to words that know whether they are a punch word. */
export function marked(text) {
  let on = false;
  return text.split(/\s+/).map((w) => { let hot = on; let out = ''; for (const ch of w) { if (ch === '*') { on = !on; hot ||= on; } else out += ch; } return { text: out, hot }; }).filter((w) => w.text);
}
/** Give each written word a time: from the transcript when the words agree in number, else by its length. */
function spread(line, start, end, transcript, seg, fps) {
  const words = marked(line.text); const said = transcript.filter((w) => mid(w) >= line.from && mid(w) < line.to);
  if (said.length === words.length) return words.map((w, i) => ({ ...w, start: Math.max(start, seg.at / fps + (said[i].start - seg.from / fps) / seg.speed) }));
  const letters = words.reduce((n, w) => n + w.text.length + 1, 0); let at = start;
  return words.map((w) => { const s = at; at += ((end - start) * (w.text.length + 1)) / letters; return { ...w, start: s }; });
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
