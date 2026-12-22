// Saved editing styles and remembered preferences. A style is rules and looks, never footage, dialogue or timings.
import fs from 'node:fs';
import path from 'node:path';
import { APP_ROOT, HOME, ClippyError, newId, now, readJson, writeJson } from './util.js';
import { DEFAULTS, EDIT_SCHEMA, FONTS, LOOK_SCHEMA, schemaProblems } from './plan.js';

const DIR = path.join(HOME, 'styles'); const SEEDS = path.join(APP_ROOT, 'styles'); const MEMORY = path.join(HOME, 'memory.json');
const str = (description) => ({ type: 'string', description }); const list = (description) => ({ type: 'array', items: { type: 'string' }, description });
const shape = {
  name: str('Two to four words'), description: str('One sentence a person would recognise it by'),
  instructions: str('How to edit in this style: rhythm, structure, humour, when to use each effect. Rules that work on any footage. No names of people, dialogue or times from the example.'),
  avoid: list('Things this style never does'), languages: list('Caption languages in order, such as en, pt-BR. Empty follows the speech.'),
  aspect: EDIT_SCHEMA.properties.aspect,
  captions: { type: 'object', additionalProperties: false, required: ['enabled', ...Object.keys(LOOK_SCHEMA)], properties: { enabled: { type: 'boolean' }, ...LOOK_SCHEMA } },
  graphics: EDIT_SCHEMA.properties.graphics, colour: EDIT_SCHEMA.properties.colour,
};
export const STYLE_SCHEMA = { type: 'object', additionalProperties: false, required: Object.keys(shape), properties: shape };
const only = (s) => Object.fromEntries(Object.keys(shape).filter((k) => k in s).map((k) => [k, s[k]]));

const ok = (id) => /^[a-z0-9][a-z0-9-]{1,50}$/.test(id); const dir = (id, ...r) => { if (!ok(id)) throw new ClippyError('not_found', 'That style does not exist.'); return path.join(DIR, id, ...r); };
function seed() {
  if (!fs.existsSync(SEEDS)) return; const done = readJson(path.join(DIR, '.seeded.json'), []);
  for (const f of fs.readdirSync(SEEDS).filter((x) => x.endsWith('.json'))) { const id = f.slice(0, -5); if (done.includes(id)) continue; if (!fs.existsSync(dir(id, 'style.json'))) write({ preferences: [], assets: [], ...readJson(path.join(SEEDS, f)), id }, 'Built in'); done.push(id); }
  writeJson(path.join(DIR, '.seeded.json'), done); // removed by the person stays removed
}
function write(s, why) { const next = { ...s, version: (s.version || 0) + 1, updatedAt: now(), why }; writeJson(dir(s.id, 'versions', `v${next.version}.json`), next); writeJson(dir(s.id, 'style.json'), next); return next; }

export function list_() { seed(); if (!fs.existsSync(DIR)) return []; return fs.readdirSync(DIR).filter((id) => ok(id) && fs.existsSync(dir(id, 'style.json'))).map((id) => readJson(dir(id, 'style.json'))).sort((a, b) => a.name.localeCompare(b.name)); }
export { list_ as list };
export function get(id) { seed(); if (!ok(id) || !fs.existsSync(dir(id, 'style.json'))) throw new ClippyError('not_found', 'That style does not exist.'); return readJson(dir(id, 'style.json')); }
/** Fonts and pictures belonging to a style, as real paths for the renderer. */
export const assetsOf = (id) => { try { return id ? get(id).assets.map((a) => ({ ...a, file: dir(id, 'assets', a.file) })) : []; } catch { return []; } };
function checked(s) { const p = schemaProblems(only(s), STYLE_SCHEMA, 'style'); if (!p.length && !s.name.trim()) p.push('style.name is empty'); if (!p.length && !FONTS.includes(s.captions.font) && !(s.assets || []).some((a) => a.id === s.captions.font)) p.push(`style.captions.font must be one of ${FONTS.join(', ')}`); if (p.length) throw new ClippyError('bad_style', 'That style has problems.', p.join('\n')); return s; }
export function create(s, why = 'Created') {
  const base = (s.name || 'style').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'style'; let id = base; for (let i = 2; !ok(id) || fs.existsSync(dir(id)); i++) id = `${base}-${i}`;
  return write({ preferences: [], assets: [], ...checked({ ...s }), id, version: 0, createdAt: now() }, why);
}
export function update(id, patch, why = 'Changed') { const s = get(id); const p = { ...only(patch), ...(Array.isArray(patch.preferences) ? { preferences: patch.preferences.map((x) => String(x).slice(0, 300)).slice(0, 60) } : {}) }; return write(checked({ ...s, ...p, captions: { ...s.captions, ...p.captions }, graphics: { ...s.graphics, ...p.graphics }, colour: { ...s.colour, ...p.colour } }), why); }
export const versions = (id) => { get(id); return fs.readdirSync(dir(id, 'versions')).map((f) => readJson(dir(id, 'versions', f))).sort((a, b) => b.version - a.version).map(({ version, updatedAt, why, name }) => ({ version, updatedAt, why, name })); };
export function restore(id, version) { const f = dir(id, 'versions', `v${Number(version)}.json`); if (!fs.existsSync(f)) throw new ClippyError('not_found', 'That version does not exist.'); return write({ ...readJson(f), id, version: get(id).version, assets: get(id).assets }, `Went back to version ${version}`); }
export function duplicate(id) { const s = get(id); const copy = create({ ...s, name: `${s.name} copy`.slice(0, 60) }, `Copied from ${s.name}`); if (fs.existsSync(dir(id, 'assets'))) fs.cpSync(dir(id, 'assets'), dir(copy.id, 'assets'), { recursive: true }); return copy; }
/** Out of the library but still on disk, so a mistaken tap can be undone. */
export function remove(id) { get(id); const bin = path.join(HOME, 'trash'); fs.mkdirSync(bin, { recursive: true }); fs.renameSync(dir(id), path.join(bin, `style-${id}-${Date.now()}`)); }
const KIND = { '.ttf': 'font', '.otf': 'font', '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.webp': 'image' };
export function addAsset(id, source, name) { const s = get(id); const ext = path.extname(name).toLowerCase(); if (!KIND[ext]) throw new ClippyError('bad_asset', 'Use a PNG or JPEG logo, or a TTF or OTF font.'); if (fs.statSync(source).size > 12e6) throw new ClippyError('too_big', 'Keep brand files under 12 MB.'); const a = { id: newId('a'), name: path.basename(name).slice(0, 80), kind: KIND[ext] }; a.file = `${a.id}${ext}`; fs.mkdirSync(dir(id, 'assets'), { recursive: true }); fs.copyFileSync(source, dir(id, 'assets', a.file)); const next = { ...s, assets: [...s.assets, a] }; if (a.kind === 'image' && !s.graphics.logo) next.graphics = { ...s.graphics, logo: a.id }; if (a.kind === 'font') next.captions = { ...s.captions, font: a.id }; return write(next, `Added ${a.name}`); }
export function exportStyle(id) { const s = get(id); return { clippyStyle: 1, style: { ...only(s), preferences: s.preferences }, assets: s.assets.map((a) => ({ ...a, data: fs.readFileSync(dir(id, 'assets', a.file)).toString('base64') })) }; }
export function importStyle(data) {
  if (data?.clippyStyle !== 1 || !data.style) throw new ClippyError('bad_style', 'That is not a Clippy style file.');
  const assets = (Array.isArray(data.assets) ? data.assets : []).slice(0, 20).map((a) => { const ext = path.extname(String(a.file)).toLowerCase(); if (!KIND[ext] || !/^a_[a-f0-9]+$/.test(a.id)) throw new ClippyError('bad_style', 'That style file has something in it Clippy does not use.'); return { id: a.id, name: String(a.name).slice(0, 80), kind: KIND[ext], file: `${a.id}${ext}`, data: String(a.data) }; });
  const s = create({ ...only(data.style), preferences: (data.style.preferences || []).map(String).slice(0, 60), assets: assets.map(({ data: _, ...a }) => a) }, 'Imported');
  for (const a of assets) { fs.mkdirSync(dir(s.id, 'assets'), { recursive: true }); fs.writeFileSync(dir(s.id, 'assets', a.file), Buffer.from(a.data, 'base64')); } return s;
}
/** The look of a finished edit as a new style. Only looks and the person's own requests carry over. */
export function fromEdit(edit, { name, requests = [] }) {
  const look = Object.fromEntries(Object.keys(LOOK_SCHEMA).map((k) => [k, edit.captions[k]])); const used = (l) => [...new Set(l)].join(', ');
  const habits = [edit.effects.length && `Effects used: ${used(edit.effects.map((e) => e.type.replaceAll('_', ' ')))}.`, edit.texts.some((t) => t.kind === 'comment') && 'Adds invented live chat comments, always newly written.', edit.reactions.length && `Reactions used: ${used(edit.reactions.map((r) => r.kind.replaceAll('_', ' ')))}.`, edit.pauses.remove && `Shortens pauses over ${edit.pauses.maxPause} seconds.`, edit.audio.music && 'Has music under it.'].filter(Boolean);
  return create({ name: String(name || 'My style').slice(0, 60), description: 'Saved from a finished edit.', instructions: [...habits, requests.length && `What was asked for when it was made:\n${requests.map((r) => `- ${r}`).join('\n')}`].filter(Boolean).join('\n'), avoid: [], languages: [], aspect: edit.aspect, captions: { enabled: edit.captions.enabled, ...look, font: FONTS.includes(look.font) ? look.font : 'clean' }, graphics: { ...DEFAULTS.graphics, ...edit.graphics, logo: '' }, colour: edit.colour }, 'Saved from an edit');
}

export const memory = () => readJson(MEMORY, []);
export function remember(text, styleId) { text = String(text || '').trim().slice(0, 300); if (!text) throw new ClippyError('empty', 'There is nothing to remember.'); if (styleId) { const s = get(styleId); return s.preferences.includes(text) ? s : update(styleId, { preferences: [...s.preferences, text] }, 'Remembered a preference'); } const all = memory(); if (!all.some((m) => m.text === text)) writeJson(MEMORY, [...all, { id: newId('mem'), text, at: now() }]); return memory(); }
export function forget(id) { writeJson(MEMORY, memory().filter((m) => m.id !== id)); return memory(); }
