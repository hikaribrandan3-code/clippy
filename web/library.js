// Everything behind a sheet: projects, saved styles, assistants and storage.
import { $, api, ask, clock, confirm, el, icon, option, post, sheet, size, toast } from './ui.js';

const ago = (t) => { const m = (Date.now() - new Date(t)) / 60000; return m < 1 ? 'Just now' : m < 60 ? `${Math.floor(m)} min ago` : m < 1440 ? `${Math.floor(m / 60)} hr ago` : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
export const loop = (src, poster) => { const v = el('video', { src, poster, muted: true, loop: true, playsInline: true, preload: 'none' }); v.setAttribute('muted', ''); watcher.observe(v); return v; };
const watcher = new IntersectionObserver((all) => { for (const { target, isIntersecting } of all) if (isIntersecting && !matchMedia('(prefers-reduced-motion: reduce)').matches) target.play().catch(() => {}); else target.pause(); }, { threshold: 0.6 });

/** Everything made so far, from the left: finished videos to save, and the edits they came from. */
export function library(o, tab = 'videos') {
  const body = el('div', { className: 'shelf' }); const names = [['videos', 'Videos'], ['edits', 'Edits']];
  const tabs = names.map(([id, label]) => el('button', { type: 'button', textContent: label, onclick: () => show(id) })); let now = 0;
  const show = async (id) => { const mine = ++now; tabs.forEach((b, i) => b.setAttribute('aria-pressed', names[i][0] === id)); try { const got = await (id === 'videos' ? videos(o) : projects(o)); if (mine === now) body.replaceChildren(...got); } catch (e) { if (mine === now) body.replaceChildren(el('p', { className: 'note', textContent: e.message })); } };
  const d = sheet('Library', el('div', { className: 'tabs', aria: { role: 'group', label: 'Show' } }, ...tabs), body); d.classList.add('left'); show(tab); return d;
}
const close = () => document.querySelector('dialog.sheet')?.close();
const named = (e, v) => ({ ...v, name: e.title });

async function videos(o) {
  const all = await api('library'); const picked = new Map(); let choosing = false;
  const grid = el('ul', { className: 'grid' }); const bar = el('div', { className: 'chosen', hidden: true }); const search = el('input', { type: 'search', className: 'field', placeholder: 'Search', aria: { label: 'Search your videos' }, oninput: () => draw() });
  const pick = el('button', { type: 'button', className: 'pill', textContent: 'Select', onclick: () => { choosing = !choosing; picked.clear(); pick.textContent = choosing ? 'Done' : 'Select'; draw(); } });
  const total = () => { bar.hidden = !picked.size; bar.replaceChildren(...(picked.size ? [o.saveButton([...picked.values()])] : [])); };
  function draw() {
    const q = search.value.trim().toLowerCase(); const seen = all.filter((e) => !q || `${e.title} ${e.from || ''}`.toLowerCase().includes(q)); total();
    grid.replaceChildren(...seen.map((e) => {
      const v = named(e, e.videos[0]); const more = e.videos.length - 1; const b = el('button', { type: 'button', className: 'film', aria: { label: `${choosing ? 'Select' : 'Open'} ${e.title}, ${clock(v.duration)}` }, onclick: () => { if (!choosing) return film(e, o); if (picked.has(e.project)) picked.delete(e.project); else picked.set(e.project, v); b.setAttribute('aria-pressed', picked.has(e.project)); total(); } },
        el('span', { className: 'still' }, el('img', { src: v.poster, alt: '', loading: 'lazy' }), el('span', { className: 'time', textContent: clock(v.duration) }), el('i', { className: 'tick' }, icon('check'))), el('b', { textContent: e.title }), el('small', { textContent: [ago(e.madeAt), more ? `${more + 1} versions` : null].filter(Boolean).join(' · ') }));
      if (choosing) b.setAttribute('aria-pressed', picked.has(e.project)); return el('li', {}, b, !choosing && o.saveButton([v], { small: true }));
    }));
    if (!seen.length) grid.replaceChildren(el('li', { className: 'note', textContent: q ? 'Nothing matches.' : 'Finished videos show up here, ready to save.' }));
  }
  draw(); return [el('div', { className: 'tools' }, search, all.length > 1 && pick), grid, bar];
}
/** One finished video, with every earlier version still there to watch and save. */
function film(e, o, at = 0) {
  const v = named(e, e.videos[at]); const d = sheet(e.title, el('div', { className: 'card done' }, o.player(v)), el('div', { className: 'meta', textContent: [`Version ${v.version}`, clock(v.duration), size(v.size), e.from ? `from ${e.from}` : null].filter(Boolean).join(' · ') }), o.saveButton([v]),
    el('button', { type: 'button', className: 'wide line-only', textContent: 'Change this video', onclick: () => { d.close(); o.open(e.project); } }),
    e.videos.length > 1 && el('h3', { textContent: 'Versions' }), ...(e.videos.length > 1 ? e.videos.map((x, i) => el('div', { className: 'pair' }, option('play', `Version ${x.version}`, `${clock(x.duration)}, ${ago(x.madeAt)}`, () => film(e, o, i), { on: i === at }), o.saveButton([named(e, x)], { small: true }))) : []),
    el('button', { type: 'button', className: 'quiet', textContent: 'Back to the library', onclick: () => library(o) }));
  d.addEventListener('close', () => d.querySelector('video')?.pause());
}

async function projects(o) {
  const { current, open, fresh } = o;
  const all = await api('projects'); let only = false;
  const list = el('ul', { className: 'projects' }); const search = el('input', { type: 'search', className: 'field', placeholder: 'Search', aria: { label: 'Search your edits' }, oninput: () => draw() }); const stars = el('button', { type: 'button', className: 'icon star', aria: { label: 'Only favorites', pressed: false }, onclick: () => { only = !only; stars.setAttribute('aria-pressed', only); draw(); } }, icon('star'));
  const back = () => library(o, 'edits');
  const menu = (p) => sheet(p.title,
    option(null, 'Rename', null, () => ask('Rename', 'Name', p.title, (title) => post(`projects/${p.id}`, { title }).then(() => { setTimeout(back); }))),
    option(null, p.favorite ? 'Remove from favorites' : 'Add to favorites', null, () => post(`projects/${p.id}`, { favorite: !p.favorite }).then(back).catch((e) => toast(e.message))),
    option(null, 'Duplicate', 'Uses almost no extra space', () => post(`projects/${p.id}/duplicate`).then((n) => { close(); open(n.id); }).catch((e) => toast(e.message))),
    option(null, 'Delete', null, () => confirm('Delete this edit?', 'Its footage and versions move to the trash folder on your Mac. You can bring them back from there.', 'Delete', async () => { await api(`projects/${p.id}`, { method: 'DELETE' }); if (p.id === current) fresh(); toast('Moved to the trash folder on your Mac.'); }), { danger: true }));
  function draw() {
    const q = search.value.trim().toLowerCase(); const seen = all.filter((p) => (!only || p.favorite) && (!q || `${p.title} ${p.words}`.toLowerCase().includes(q)));
    list.replaceChildren(...(seen.length ? seen.map((p) => { const b = el('button', { type: 'button', className: 'project', onclick: () => { close(); open(p.id); } }, p.loop ? loop(p.loop, p.thumb) : p.thumb ? el('img', { src: p.thumb, alt: '', loading: 'lazy' }) : el('i', { className: 'none' }), el('span', {}, el('b', { textContent: `${p.favorite ? '★ ' : ''}${p.title}` }), el('small', { textContent: [ago(p.updatedAt), p.state === 'failed' ? 'Needs a retry' : p.state !== 'done' ? 'Editing' : p.versions > 1 ? `${p.versions} versions` : null, p.duration ? clock(p.duration) : null].filter(Boolean).join(' · ') }))); b.setAttribute('aria-current', p.id === current); return el('li', {}, b, el('button', { type: 'button', className: 'icon', aria: { label: `More for ${p.title}` }, onclick: () => menu(p) }, icon('more'))); }) : [el('p', { className: 'note', textContent: q || only ? 'Nothing matches.' : 'Your edits will show up here.' })]));
  }
  draw(); return [el('div', { className: 'tools' }, search, stars), el('button', { type: 'button', className: 'wide', textContent: 'New edit', onclick: () => { close(); fresh(); } }), list, el('button', { type: 'button', className: 'quiet', textContent: 'Storage', onclick: storage })];
}

async function storage() {
  try {
    const s = await api('storage'); const row = (a, b, c) => el('div', { className: 'line' }, el('span', {}, el('b', { textContent: a }), el('small', { textContent: b })), el('span', { textContent: size(c) }));
    sheet('Storage on your Mac', row('Free space', 'Left on the Mac', s.free), row('Your originals', 'Never changed or removed', s.originals), row('Finished videos', 'Every version', s.videos), row('Working copies', 'Made again when needed', s.working), s.inUse > 1e6 && row('In use now', 'Working copies of an edit that is running', s.inUse), s.uploads > 1e6 && row('Unfinished uploads', 'Kept so they can carry on. Removed after a week', s.uploads),
      el('button', { type: 'button', className: 'wide', textContent: s.working < 1e6 ? 'No working copies to clear' : `Clear working copies, ${size(s.working)}`, disabled: s.working < 1e6, onclick: async (e) => { e.target.disabled = true; try { const r = await post('storage'); toast(`Freed ${size(r.freed)}.`); storage(); } catch (x) { toast(x.message); } } }), el('p', { className: 'note', textContent: 'The next change to an older edit takes a little longer after clearing.' }));
  } catch (e) { toast(e.message); }
}

const tongue = (c) => { try { return new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' }).of(c).replace(/ \(.*/, ''); } catch { return c; } };
const say = (s) => [s.captions.enabled ? `${s.captions.font[0].toUpperCase()}${s.captions.font.slice(1)} captions` : 'No captions', s.languages.length ? s.languages.map(tongue).join(' and ') : null, s.aspect === 'original' ? null : s.aspect].filter(Boolean).join(' · ');
export async function styles({ current, choose }) {
  const all = await api('styles'); const file = el('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async () => { try { await post('styles', JSON.parse(await file.files[0].text())); toast('Style imported.'); styles({ current, choose }); } catch (e) { toast(e instanceof SyntaxError ? 'That is not a Clippy style file.' : e.message); } } });
  const d = sheet('Saved styles', ...all.map((s) => el('div', { className: 'pair' }, option('style', s.name, say(s), () => { d.close(); choose(s); }, { on: s.id === current }), el('button', { type: 'button', className: 'icon', aria: { label: `Edit ${s.name}` }, onclick: () => style(s.id, { current, choose }).catch((e) => toast(e.message)) }, icon('more')))),
    current && option('x', 'Use no style', null, () => { d.close(); choose(null); }), option('file', 'Import a style', null, () => file.click()), file, option('reference', 'What Clippy remembers', 'Your lasting preferences', () => memory().catch((e) => toast(e.message))));
}
async function memory() { const all = await api('memory'); const again = () => memory(); sheet('What Clippy remembers', ...(all.length ? all.map((m) => el('div', { className: 'pair' }, el('p', { className: 'grow', textContent: m.text }), el('button', { type: 'button', className: 'icon', aria: { label: `Forget: ${m.text}` }, onclick: () => post('memory', { forget: m.id }).then(again) }, icon('x')))) : [el('p', { className: 'note', textContent: 'Nothing yet. When you correct an edit, Clippy may offer to remember it.' })]), option('reference', 'Add one', null, () => ask('Remember', 'Preference', '', async (text) => { await post('memory', { text }); setTimeout(again); }, { long: true, max: 300 }))); }

async function style(id, back) {
  const s = await api(`styles/${id}`); const again = () => style(id, back); const save = (patch) => post(`styles/${id}`, patch); const pick = (label, value, values, set) => { const x = el('select', { className: 'field', aria: { label }, onchange: () => save(set(x.value)).then(() => toast('Saved.'), (e) => { toast(e.message); again(); }) }, ...values.map((v) => el('option', { value: v, textContent: v.replaceAll('_', ' '), selected: v === value }))); return el('label', { className: 'line' }, el('span', { textContent: label }), x); };
  const colour = (label, value, set) => el('label', { className: 'line' }, el('span', { textContent: label }), el('input', { type: 'color', value, onchange: (e) => save(set(e.target.value)).then(() => toast('Saved.'), (x) => toast(x.message)) }));
  const words = (label, value, set, long) => option(null, label, (Array.isArray(value) ? value.join('\n') : value) || 'Empty', () => ask(label, label, Array.isArray(value) ? value.join('\n') : value, async (v) => { await save(set(v)); setTimeout(again); }, { long, max: 6000 })); const list = (v) => v.split('\n').map((x) => x.trim()).filter(Boolean);
  const cap = (k) => (v) => ({ captions: { [k]: v } }); const asset = el('input', { type: 'file', hidden: true, accept: 'image/png,image/jpeg,.ttf,.otf', onchange: async () => { const f = asset.files[0]; const r = new FileReader(); r.onload = () => post(`styles/${id}/assets`, { name: f.name, data: r.result.split(',')[1] }).then(again, (e) => toast(e.message)); r.readAsDataURL(f); } });
  sheet(s.name, words('Name', s.name, (name) => ({ name })), words('How to edit', s.instructions, (instructions) => ({ instructions }), true), words('Remembered preferences', s.preferences, (v) => ({ preferences: list(v) }), true), words('Things to avoid', s.avoid, (v) => ({ avoid: list(v) }), true), words('Caption languages', s.languages, (v) => ({ languages: list(v) }), true),
    el('h3', { textContent: 'Captions' }), pick('Captions', s.captions.enabled ? 'on' : 'off', ['on', 'off'], (v) => ({ captions: { enabled: v === 'on' } })), pick('Font', s.captions.font, ['clean', 'impact', 'rounded', 'serif', 'mono', ...s.assets.filter((a) => a.kind === 'font').map((a) => a.id)], cap('font')), pick('Size', s.captions.size, ['small', 'medium', 'large'], cap('size')), pick('Place', s.captions.position, ['auto', 'top', 'middle', 'lower_middle', 'bottom'], cap('position')), pick('Look', s.captions.style, ['box', 'outline', 'shadow'], cap('style')), pick('Movement', s.captions.animation, ['none', 'pop', 'rise', 'highlight', 'karaoke', 'word_by_word'], cap('animation')), colour('Text', s.captions.color, cap('color')), colour('Punch words', s.captions.emphasis, cap('emphasis')), colour('Second language', s.captions.secondColor, cap('secondColor')),
    el('h3', { textContent: 'Brand' }), words('Badge', s.graphics.badge, (badge) => ({ graphics: { badge } })), colour('Badge colour', s.graphics.badgeColor, (badgeColor) => ({ graphics: { badgeColor } })), pick('REC timer', s.graphics.recTimer ? 'on' : 'off', ['on', 'off'], (v) => ({ graphics: { recTimer: v === 'on' } })), pick('Shape', s.aspect, ['original', '9:16', '4:5', '1:1', '16:9'], (aspect) => ({ aspect })), ...s.assets.map((a) => el('p', { className: 'note', textContent: `${a.kind === 'font' ? 'Font' : 'Logo'}: ${a.name}` })), option('brand', 'Add a logo or font', 'PNG, JPEG, TTF or OTF', () => asset.click()), asset,
    el('h3', { textContent: 'Style' }), option(null, 'Earlier versions', `Now version ${s.version}`, () => sheet('Earlier versions', ...s.history.map((h) => option(null, `Version ${h.version}`, `${h.why}, ${ago(h.updatedAt)}`, () => post(`styles/${id}/restore`, { version: h.version }).then(again, (e) => toast(e.message)), { on: h.version === s.version })))), option(null, 'Duplicate', null, () => post(`styles/${id}/duplicate`).then((n) => style(n.id, back), (e) => toast(e.message))), el('a', { className: 'option', href: `/api/styles/${id}/export`, download: `${id}.clippystyle.json` }, el('span', {}, el('b', { textContent: 'Export' }), el('small', { textContent: 'A file you can keep or share' }))),
    option(null, 'Delete style', null, () => confirm('Delete this style?', 'Finished videos keep their look. The style moves to the trash folder on your Mac.', 'Delete', async () => { await api(`styles/${id}`, { method: 'DELETE' }); setTimeout(() => styles(back)); }), { danger: true }));
}

export async function assistants(current, choose) {
  const { providers } = await api('state'); const ready = providers.filter((p) => p.selectable); const others = providers.filter((p) => !p.selectable); const kind = { plan: 'Uses a plan you already have', api: 'Billed per use by the service', local: 'Free, runs on your Mac' };
  const pick = (p) => { const go = () => { choose(p); d.close(); }; if (p.billing === 'api' && p.id !== current) confirm(`Use ${p.label}?`, 'The service bills you for every request, separately from any chat plan you have.', `Use ${p.label}`, async () => go()); else go(); };
  const d = sheet('Editing assistant', ...ready.map((p) => option(null, p.label, p.note, () => pick(p), { on: p.id === current })), !ready.length && el('p', { className: 'note', textContent: 'No assistant is connected yet.' }),
    others.length > 0 && option(null, 'Connect another', others.map((p) => p.label).join(', '), () => sheet('Connect another', ...others.map((p) => el('div', { className: 'line' }, el('span', {}, el('b', { textContent: p.label }), el('small', { textContent: `${kind[p.billing]}\n${p.note}` })))))),
    el('p', { className: 'note', textContent: 'Clippy never switches assistant by itself.' }));
}
