import { $, api, ask, calm, clock, el, icon, native, onUnpaired, option, post, sheet, tap, tellPhone, toast, uid, wait } from './ui.js';
import * as voice from './voice.js';
import { assistants, loop, projects, styles } from './library.js';

const STAGE = { queued: 'Waiting for your Mac', uploading: 'Uploading', preparing: 'Preparing your videos', transcribing: 'Listening', watching: 'Watching your videos', studying: 'Studying your reference', planning: 'Planning the edit', looking: 'Looking closer', car: 'Following the movement', rendering: 'Rendering', reviewing: 'Checking the result' };
let project = null;      // what the Mac last told us
let sending = null;      // a message on its way: { key, text, items, mode, style, error }
let tray = [];           // attached, not sent: { key, name, kind, role, duration, file, url, thumb, mediaId, sent, error }
let mode = 'once';       // what references are for
let style;               // chosen for the next message: undefined unchanged, null none, or { id, name }
let provider = localStorage.getItem('clippy-provider') || 'chatgpt';
let timer = null; let offline = false;

// ── chat ────────────────────────────────────────────────────────────────────
const nodes = new Map(); // one element per message, updated in place, so the working card becomes the video
function row(key, cls, order) {
  let n = nodes.get(key);
  if (!n) { n = el('li', { className: cls }); n.dataset.sig = ''; nodes.set(key, n); }
  if ($('chat').children[order] !== n) $('chat').insertBefore(n, $('chat').children[order] || null);
  return n;
}
/** Rebuild a node only when what it shows has changed; a playing video is never disturbed. */
function paint(n, sig, build) { if (n.dataset.sig === sig) return false; n.dataset.sig = sig; n.replaceChildren(...build().filter(Boolean)); return true; }

const BADGE = { reference: 'Reference', voiceover: 'Voiceover', music: 'Music', brand: 'Brand' };
function shot(a) {
  const picture = a.kind === 'audio' ? el('div', { className: 'sound' }, icon(a.role === 'voiceover' ? 'mic' : 'music'), el('small', { textContent: a.name })) : a.url ? (a.kind === 'video' ? el('video', { src: `${a.url}#t=0.1`, muted: true, playsInline: true, preload: 'metadata' }) : el('img', { src: a.url, alt: a.name })) : el('img', { src: a.thumb, alt: a.name || '' });
  return el('div', { className: 'shot' }, picture, BADGE[a.role] && el('span', { className: 'role', textContent: BADGE[a.role] }), a.duration ? el('span', { className: 'time', textContent: clock(a.duration) }) : null);
}
function drawMe(key, text, media, order) {
  const n = row(key, 'me', order); const many = media.length > 6;
  paint(n, JSON.stringify([text, media.length]), () => [media.length ? el('div', { className: `shots ${many ? 'many' : ''}` }, media.map(shot)) : null, bubble(text)]);
}
function bubble(text) { const b = el('div', { className: 'bubble', textContent: text }); if (text.length < 420) return b; b.classList.add('long'); const more = el('button', { type: 'button', className: 'quiet', textContent: 'Show all', onclick: () => { b.classList.toggle('long'); more.textContent = b.classList.contains('long') ? 'Show all' : 'Show less'; } }); return el('div', { className: 'longer' }, b, more); }

function drawWork(n, { stage, detail, progress, steps = [], error, code, onRetry }) {
  let card = n.querySelector('.card');
  if (!card) { card = el('div', { className: 'card' }); n.replaceChildren(card); }
  if (error) {
    if (card.dataset.kind === `failed:${error}`) return;
    card.dataset.kind = `failed:${error}`;
    const again = (e) => { e.target.disabled = true; onRetry(); };
    card.replaceChildren(el('div', { className: 'work failed' }, el('h3', { textContent: 'That didn’t finish' }), el('p', { textContent: error }), el('button', { type: 'button', className: 'wide', textContent: 'Try again', onclick: again }),
      ['plan_limit', 'signed_out', 'not_connected', 'assistant_failed'].includes(code) && el('button', { type: 'button', className: 'quiet', textContent: 'Use another assistant', onclick: () => pickAssistant() })));
    return;
  }
  if (card.dataset.kind !== 'work') {
    card.dataset.kind = 'work';
    card.replaceChildren(el('div', { className: 'work' }, el('ul', { className: 'steps' }), el('div', { className: 'now' }, el('span', { className: 'dot' }), el('span', { className: 'what' }), el('span', { className: 'pct' })), el('div', { className: 'bar' }, el('i'))));
  }
  const list = card.querySelector('.steps'); steps.forEach((s, i) => { let li = list.children[i]; if (!li) { li = el('li', {}, icon('check'), el('span')); list.append(li); } if (li.lastChild.textContent !== s.text) li.lastChild.textContent = s.text; }); while (list.children.length > steps.length) list.lastChild.remove();
  const known = typeof progress === 'number'; const bar = card.querySelector('.bar'); const what = card.querySelector('.what');
  const label = stage === 'rendering' && / of /.test(detail || '') ? `Rendering video ${detail}` : stage === 'rendering' && detail ? 'Making corrections' : stage === 'looking' && detail ? `Looking closer at ${detail}` : STAGE[stage] || 'Working';
  bar.classList.toggle('unknown', !known); bar.style.setProperty('--p', known ? progress : 0);
  bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', label); known ? bar.setAttribute('aria-valuenow', Math.round(progress * 100)) : bar.removeAttribute('aria-valuenow');
  if (what.textContent !== label) what.textContent = label;
  card.querySelector('.pct').textContent = known ? `${Math.round(progress * 100)}%` : '';
}

function player(v) {
  const video = el('video', { src: v.video, poster: v.poster, controls: true, playsInline: true, preload: 'metadata', aria: { label: `${v.name || 'Video'}, version ${v.version}` } });
  video.style.setProperty('--ratio', `${v.width} / ${v.height}`); video.addEventListener('play', () => document.querySelectorAll('video[controls]').forEach((x) => x !== video && x.pause())); return video;
}
function drawVideo(n, v, latest, m) {
  let card = n.querySelector('.card');
  if (card?.dataset.kind !== 'done') {
    // The same card that showed the work now holds the video.
    const worked = !!card; card ??= n.appendChild(el('div', { className: 'card' }));
    card.dataset.kind = 'done'; card.className = 'card done'; card.replaceChildren(player(v)); if (worked) tap('done');
    if (m.text) n.prepend(el('div', { className: 'said', textContent: m.text }));
    n.append(el('div', { className: 'meta' }, el('span', { textContent: `Version ${v.version} · ${clock(v.duration)}` }), el('button', { type: 'button', className: 'icon', aria: { label: `More for version ${v.version}` }, onclick: () => versionMenu(v) }, icon('more'))));
    n.append(...extras(m));
  }
  const has = n.querySelector('.save');
  if (latest && !has) n.querySelector('.meta').after(saveButton([v])); else if (!latest && has) has.remove();
}
/** Quiet offers under a result: a saved style, or a preference worth keeping. */
function extras(m) {
  const out = []; if (m.savedStyle) out.push(el('p', { className: 'offer' }, el('span', { textContent: `Saved the style ${m.savedStyle.name}.` })));
  const seen = `clippy-offer-${m.id}`;
  if (m.remember && !localStorage.getItem(seen)) { const done = () => { localStorage.setItem(seen, '1'); box.remove(); }; const box = el('div', { className: 'offer' }, el('span', { textContent: m.remember }), el('button', { type: 'button', className: 'pill', textContent: 'Remember this', onclick: async () => { try { await post('memory', { text: m.remember, style: project.style?.id }); toast(project.style ? `Added to ${project.style.name}.` : 'Clippy will remember that.'); done(); } catch (e) { toast(e.message); } } }), el('button', { type: 'button', className: 'icon', aria: { label: 'No thanks' }, onclick: done }, icon('x'))); out.push(box); }
  return out;
}
function drawSet(n, m) {
  paint(n, `set${JSON.stringify(m.videos.map((v) => [v.project, v.info.version, v.title]))}`, () => [m.text && el('div', { className: 'said', textContent: m.text }),
    el('div', { className: 'card set' }, el('h3', { textContent: `${m.videos.length} ${m.videos.length === 1 ? 'video' : 'videos'} ready` }), ...m.videos.map((v) => el('button', { type: 'button', className: 'item', aria: { label: `Play ${v.title}, ${clock(v.info.duration)}` }, onclick: () => watch(v) }, v.info.loop ? loop(v.info.loop, v.info.poster) : el('img', { src: v.info.poster, alt: '' }), el('b', { textContent: v.title }), el('span', { textContent: clock(v.info.duration) }), icon('play')))),
    saveButton(m.videos.map((v) => ({ ...v.info, name: v.title }))), ...extras(m)]);
}
function watch(v) { const d = sheet(v.title, el('div', { className: 'card done' }, player(v.info)), el('div', { className: 'meta', textContent: `Version ${v.info.version} · ${clock(v.info.duration)}` }), saveButton([{ ...v.info, name: v.title }]), el('button', { type: 'button', className: 'wide line-only', textContent: 'Change this video', onclick: () => { d.close(); open(v.project).then(() => $('text').focus(), (e) => toast(e.message)); } })); d.addEventListener('close', () => d.querySelector('video')?.pause()); }
function versionMenu(v) {
  const others = Object.values(project.versions).filter((x) => x.version !== v.version); const latest = Math.max(...Object.keys(project.versions).map(Number)) === v.version;
  const full = [...document.querySelectorAll('.done video')].find((x) => x.src.endsWith(v.video));
  const d = sheet(`Version ${v.version}`, full && option('play', 'Full screen', null, () => { d.close(); (full.requestFullscreen?.() ?? full.webkitEnterFullscreen?.()); full.play(); }),
    others.length > 0 && option('media', 'Compare', 'See two versions side by side', () => compare(v, others.at(-1))),
    !latest && option('next', 'Go back to this version', 'The newer ones are kept', () => post(`projects/${project.id}/versions/${v.version}/restore`).then((p) => { project = p; d.close(); draw(true); }, (e) => toast(e.message))),
    option('style', 'Save as a style', 'Use this look on other videos', () => ask('Save as a style', 'Style name', '', async (name) => { if (!name) throw new Error('Give it a name.'); const s = await post(`projects/${project.id}/style`, { version: v.version, name }); project.style = { id: s.id, name: s.name }; toast('Style saved.'); drawTray(); })));
}
function compare(a, b) {
  if (a.version > b.version) [a, b] = [b, a]; const vids = [a, b].map((v) => { const x = player(v); x.controls = false; x.muted = v === a; return x; });
  const button = el('button', { type: 'button', className: 'wide', textContent: 'Play both', onclick: () => { const on = vids[0].paused; vids.forEach((x) => (on ? x.play() : x.pause())); button.textContent = on ? 'Pause' : 'Play both'; } }); vids[1].onended = () => { button.textContent = 'Play both'; };
  const d = sheet('Compare', el('div', { className: 'two' }, ...vids.map((x, i) => el('figure', {}, x, el('figcaption', { textContent: `Version ${[a, b][i].version} · ${clock([a, b][i].duration)}` })))), button); d.addEventListener('close', () => vids.forEach((x) => x.pause()));
}

function draw(scroll = false) {
  const main = $('scroll'); const nearEnd = main.scrollHeight - main.scrollTop - main.clientHeight < 120;
  const order = { i: 0 }; const keep = new Set(); const use = (k) => { keep.add(k); return order.i++; };
  let grew = false;
  if (project) {
    const media = new Map(project.media.map((m) => [m.id, m]));
    if (project.parent) { const n = row('parent', 'from', use('parent')); paint(n, project.parent.id, () => [el('button', { type: 'button', className: 'quiet', textContent: `From ${project.parent.title}`, onclick: () => open(project.parent.id).catch((e) => toast(e.message)) })]); }
    const last = project.chat.filter((m) => m.version && project.versions[m.version]).at(-1)?.version;
    for (const m of project.chat) {
      const key = m.role === 'user' ? m.clientId || m.id : m.id; const isNew = !nodes.has(key); grew ||= isNew;
      if (m.role === 'user') { drawMe(key, m.text, [...(m.media || []), ...(m.references || [])].map((id) => media.get(id)).filter(Boolean), use(key)); continue; }
      const before = project.chat[project.chat.indexOf(m) - 1];
      const cardKey = before?.clientId && before.role === 'user' ? `${before.clientId}:card` : m.id;
      const n = row(cardKey, 'it', use(cardKey)); const j = m.jobId && project.jobs[m.jobId]; const v = m.version && project.versions[m.version];
      if (m.videos?.length) { const fresh = !!n.querySelector('[data-kind=work]'); drawSet(n, m); if (fresh) { tap('done'); grew = true; } }
      else if (v) { const had = n.querySelector('.done'); drawVideo(n, v, m.version === last, m); grew ||= !had; }
      else if (j && j.state !== 'done') drawWork(n, { ...j, error: j.state === 'failed' ? j.error?.message || 'Something went wrong.' : null, code: j.error?.code, onRetry: () => retryJob(j.id) });
      else paint(n, `t${m.text}`, () => [el('div', { className: 'said', textContent: m.text || 'Done.' }), ...extras(m)]);
    }
  }
  if (sending && !project?.chat.some((m) => m.clientId === sending.key)) {
    grew ||= !nodes.has(sending.key); drawMe(sending.key, sending.text, sending.items, use(sending.key)); const total = sending.items.reduce((n, a) => n + (a.file?.size || 0), 0); const waiting = sending.items.some((a) => !a.mediaId);
    drawWork(row(`${sending.key}:card`, 'it', use(`${sending.key}:card`)), { stage: waiting ? 'uploading' : 'queued', progress: waiting && total ? sending.items.reduce((n, a) => n + (a.file ? (a.mediaId ? a.file.size : a.sent || 0) : 0), 0) / total : null, error: sending.error, onRetry: () => deliver() });
  }
  for (const [k, n] of nodes) if (!keep.has(k)) { n.remove(); nodes.delete(k); }
  $('empty').hidden = keep.size > 0;
  $('text').placeholder = keep.size ? 'Message Clippy...' : 'Describe your edit';
  if (scroll || (grew && nearEnd) || (grew && sending)) requestAnimationFrame(() => main.scrollTo({ top: main.scrollHeight, behavior: calm() || scroll === 'jump' ? 'auto' : 'smooth' }));
  refreshSend();
}

// ── keeping up with the Mac ─────────────────────────────────────────────────
const working = () => project && Object.values(project.jobs).some((j) => j.state === 'queued' || j.state === 'running');
function follow(soon = false) {
  clearTimeout(timer);
  if (!project || document.hidden) return;
  timer = setTimeout(refresh, soon ? 0 : working() ? 700 : 6000);
}
async function refresh() {
  const id = project?.id; if (!id) return;
  try { const next = await api(`projects/${id}`); if (project?.id === id) { project = next; if (offline) { offline = false; hint(''); pump(); } draw(); } }
  catch (e) { if (e.offline) { offline = true; hint('Reconnecting to your Mac...'); } }
  follow();
}
document.addEventListener('visibilitychange', () => { follow(true); if (!document.hidden) pump(); });

const draft = () => `clippy-draft-${project?.id || 'new'}`;
function leave() { clearTimeout(timer); localStorage.setItem(draft(), $('text').value); sending = null; tray.forEach((a) => a.url && URL.revokeObjectURL(a.url)); tray = []; mode = 'once'; style = undefined; nodes.forEach((n) => n.remove()); nodes.clear(); hint(''); }
function enter() { $('text').value = localStorage.getItem(draft()) || ''; grow(); tray = (project?.media || []).filter((m) => m.draft).map((m) => ({ ...m, key: m.id, mediaId: m.id })); drawTray(); }
async function open(id) { const next = await api(`projects/${id}`); leave(); project = next; localStorage.setItem('clippy-project', id); enter(); draw('jump'); follow(); }
function fresh() { leave(); project = null; localStorage.removeItem('clippy-project'); enter(); draw(); }

// ── sending ─────────────────────────────────────────────────────────────────
function refreshSend() { $('send').disabled = !$('text').value.trim() || working() || (sending && !sending.error); }
function hint(t) { $('hint').textContent = t; $('hint').hidden = !t; }

$('composer').addEventListener('submit', (e) => {
  e.preventDefault(); const text = $('text').value.trim();
  if ($('send').disabled || !text) return;
  if (!tray.some((a) => a.kind === 'video' && a.role === 'footage') && !project?.media.some((m) => m.kind === 'video' && m.role === 'footage' && !m.draft)) return hint('Tap + to add a video first.');
  sending = { key: uid(), text, items: tray, mode, style, error: null }; localStorage.removeItem(draft());
  tray = []; mode = 'once'; style = undefined; $('text').value = ''; $('text').blur(); grow(); hint(''); drawTray(); draw(true); tap(); deliver();
});
$('text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(hover: hover)').matches) { e.preventDefault(); $('composer').requestSubmit(); } });

/** Wait for the uploads, then hand over. Safe to call again after any failure: finished pieces are not sent twice. */
async function deliver() {
  const s = sending; s.error = null; s.items.forEach((a) => { a.error = null; }); draw();
  try {
    const pid = await home(); const of = (role) => s.items.filter((a) => (a.role === 'reference') === role);
    await pump(); const bad = s.items.find((a) => !a.mediaId); if (bad) throw bad.error || new Error('An upload did not finish.');
    const next = await post(`projects/${pid}/messages`, { text: s.text, media: of(false).map((a) => a.mediaId), references: of(true).map((a) => a.mediaId), referenceMode: s.mode, ...(s.style !== undefined ? { style: s.style?.id || null } : {}), clientId: s.key, provider });
    if (sending !== s) return;
    project = next; sending = null; draw(); follow();
  } catch (e) { if (sending === s) { s.error = e.message; draw(); } }
}
let making = null;
async function home() { if (project) return project.id; making ??= post('projects').then((p) => { if (!project) { localStorage.setItem(`clippy-draft-${p.id}`, $('text').value); localStorage.removeItem('clippy-draft-new'); project = p; localStorage.setItem('clippy-project', p.id); } return project.id; }).finally(() => { making = null; }); return making; }

/** Uploads start as soon as something is attached, one at a time, so they run while the person is still talking. */
let pumping = null;
function pump() { pumping ??= (async () => { for (;;) { const a = [...(sending?.items || []), ...tray].find((x) => x.file && !x.mediaId && !x.error); if (!a) break; try { const pid = await home(); a.mediaId = await upload(pid, a); a.removed && api(`projects/${pid}/${a.role === 'reference' ? 'references' : 'media'}/${a.mediaId}`, { method: 'DELETE' }).catch(() => {}); } catch (e) { a.error = e; } progress(a); } })().finally(() => { pumping = null; }); return pumping; }
function progress(a) { if (sending?.items.includes(a)) draw(); const n = $('tray').querySelector(`[data-key="${a.key}"]`); if (n) { n.style.setProperty('--up', a.mediaId ? 1 : (a.sent || 0) / a.file.size); n.classList.toggle('sent', !!a.mediaId); n.classList.toggle('stuck', !!a.error); } }
async function upload(pid, a) {
  a.upload ??= await post(`projects/${pid}/uploads`, { name: a.file.name, size: a.file.size, role: a.role });
  const path = `projects/${pid}/uploads/${a.upload.id}`; let state = await api(path); let tries = 0;
  while (!state.media) {
    if (a.removed) return null; a.sent = state.received; progress(a);
    try { state = await api(`${path}?offset=${state.received}`, { method: 'PUT', raw: a.file.slice(state.received, state.received + a.upload.chunk) }); tries = 0; }
    catch (e) { if (e.status === 409) state = await api(path); else if (e.offline && ++tries < 5) { await wait(700 * tries); state = await api(path).catch(() => state); } else throw e; }
  }
  return state.media.id;
}
async function retryJob(id) { try { project = await post(`projects/${project.id}/jobs/${id}/retry`, { provider }); draw(); follow(); } catch (e) { hint(e.message); document.querySelectorAll('.failed .wide').forEach((b) => { b.disabled = false; }); } }

// ── attachments ─────────────────────────────────────────────────────────────
const picker = $('files'); let picking = 'footage'; let swapping = null;
function choose(role, accept, more = {}) { picking = role; picker.accept = accept; picker.multiple = !more.one; if (more.camera) picker.setAttribute('capture', 'environment'); else picker.removeAttribute('capture'); picker.click(); }
$('add').onclick = () => {
  const d = sheet('Add', ...[
    ['media', 'Photos and videos', null, () => choose('footage', 'video/*,image/*')], ['camera', 'Camera', null, () => choose('footage', 'video/*,image/*', { camera: true, one: true })],
    ['reference', 'Add reference', 'Something to copy the style of', () => choose('reference', 'video/*,image/*,audio/*')], ['mic', 'Record voiceover', null, () => voice.start({ purpose: 'voiceover', onFile: (f) => attach([f], 'voiceover') })],
    ['music', 'Audio and music', null, () => choose('music', 'audio/*,.mp3,.m4a,.wav')], ['brand', 'Brand assets', 'A logo or picture', () => choose('brand', 'image/*')],
    ['style', 'Saved editing styles', style?.name || (style === undefined && project?.style?.name) || null, () => styles({ current: style === undefined ? project?.style?.id : style?.id, choose: (s) => { style = s && { id: s.id, name: s.name }; drawTray(); } }).catch((e) => toast(e.message))], ['file', 'Files', null, () => choose('footage', '*/*')],
  ].map(([i, label, note, go]) => option(i, label, note, () => { d.close(); go(); })));
};
function item(file, role) {
  const kind = file.type.startsWith('image/') || /\.(heic|heif|jpe?g|png|webp)$/i.test(file.name) ? 'photo' : file.type.startsWith('audio/') || role === 'voiceover' || /\.(mp3|m4a|wav|aac)$/i.test(file.name) ? 'audio' : 'video';
  const a = { key: uid(), file, name: file.name, kind, role: kind === 'audio' && role === 'footage' ? 'music' : role, url: URL.createObjectURL(file), duration: 0, sent: 0 };
  if (kind !== 'photo') { const v = el(kind === 'video' ? 'video' : 'audio', { preload: 'metadata', muted: true, src: a.url }); v.onloadedmetadata = () => { a.duration = Number.isFinite(v.duration) ? v.duration : 0; drawTray(); }; }
  return a;
}
function attach(files, role) { if (!files.length) return; tray.push(...files.map((f) => item(f, role))); hint(''); drawTray(); $('tray').lastElementChild?.scrollIntoView({ inline: 'end', block: 'nearest' }); pump(); }
picker.onchange = () => { const files = [...picker.files]; picker.value = ''; if (swapping) { const i = tray.findIndex((a) => a.key === swapping); swapping = null; if (i >= 0 && files[0]) { const old = tray[i]; tray[i] = item(files[0], old.role); drop(old); drawTray(); pump(); } return; } attach(files, picking); };
picker.oncancel = () => { swapping = null; };
function drop(a) { a.removed = true; if (a.url) URL.revokeObjectURL(a.url); if (a.mediaId && project) api(`projects/${project.id}/${a.role === 'reference' ? 'references' : 'media'}/${a.mediaId}`, { method: 'DELETE' }).catch(() => {}); }
function manage(a) {
  const i = tray.indexOf(a); const move = (by) => { tray.splice(i, 1); tray.splice(i + by, 0, a); d.close(); drawTray(); };
  const d = sheet(a.name, i > 0 && option('next', 'Move earlier', null, () => move(-1)), i < tray.length - 1 && option('next', 'Move later', null, () => move(1)), a.error && option('wave', 'Try the upload again', a.error.message, () => { a.error = null; d.close(); drawTray(); pump(); }), option('media', 'Replace', null, () => { swapping = a.key; d.close(); choose(a.role, a.kind === 'audio' ? 'audio/*' : 'video/*,image/*', { one: true }); }), option('x', 'Remove', null, () => { tray.splice(i, 1); drop(a); d.close(); drawTray(); }, { danger: true }));
}
function drawTray() {
  $('tray').hidden = !tray.length; const old = new Set([...$('tray').children].map((n) => n.dataset.key));
  $('tray').replaceChildren(...tray.map((a) => {
    const s = shot(a); s.dataset.key = a.key; if (!old.has(a.key)) s.classList.add('new'); s.style.setProperty('--up', a.mediaId ? 1 : 0); if (a.mediaId) s.classList.add('sent'); if (a.error) s.classList.add('stuck');
    s.append(el('button', { type: 'button', className: 'swap', aria: { label: `Move, replace or remove ${a.name}` }, onclick: () => manage(a) }), el('button', { type: 'button', className: 'x', aria: { label: `Remove ${a.name}` }, onclick: () => { tray = tray.filter((b) => b !== a); drop(a); drawTray(); } }, el('span', {}, icon('x')))); return s;
  }));
  const refs = tray.some((a) => a.role === 'reference'); const base = style === undefined ? project?.style : style; if (!refs) mode = 'once';
  const chips = []; if (refs) chips.push(...[['once', 'Use once'], ['save', 'Save as style'], ...(base ? [['update', `Update ${base.name}`]] : [])].map(([k, label]) => el('button', { type: 'button', className: 'chip', textContent: label, aria: { pressed: mode === k }, onclick: () => { mode = k; drawTray(); } })));
  if (base) chips.push(el('button', { type: 'button', className: 'chip tag', aria: { label: `Style ${base.name}. Remove` }, onclick: () => { style = null; drawTray(); } }, icon('style'), base.name, icon('x')));
  $('chips').hidden = !chips.length; $('chips').replaceChildren(...chips); refreshSend();
}
function grow() { const t = $('text'); const most = Math.round((window.visualViewport?.height || innerHeight) * 0.34); t.style.height = 'auto'; t.style.height = `${Math.min(most, t.scrollHeight)}px`; t.style.overflowY = t.scrollHeight > most ? 'auto' : 'hidden'; }
$('text').addEventListener('input', () => { grow(); refreshSend(); localStorage.setItem(draft(), $('text').value); });

// ── voice ───────────────────────────────────────────────────────────────────
const heard = { onText(text) { const t = $('text'); t.value = [t.value.trim(), text].filter(Boolean).join(' '); localStorage.setItem(draft(), t.value); grow(); refreshSend(); t.focus(); t.setSelectionRange(t.value.length, t.value.length); t.scrollTop = t.scrollHeight; }, onFile: (f) => attach([f], 'voiceover') };
$('mic').onclick = () => { $('text').blur(); voice.start({ purpose: 'prompt', ...heard }); };

// ── saving. The label says what this phone can really do. ───────────────────
const canShare = (() => { try { return !!navigator.canShare?.({ files: [new File(['x'], 'x.mp4', { type: 'video/mp4' })] }); } catch { return false; } })();
const fileName = (v) => `${(v.name || 'Clippy').replace(/[^\p{L}\p{N} ]/gu, '').slice(0, 40).trim() || 'Clippy'} v${v.version}.mp4`;
function saveButton(list) {
  const all = list.length > 1; const box = el('div', { className: 'save it' });
  if (native) {
    const files = list.map((v) => ({ url: v.video, name: fileName(v) })); const label = all ? `Save all ${list.length} to Photos` : 'Save to Photos'; const how = el('p', { className: 'how', aria: { role: 'status' } });
    const b = el('button', { type: 'button', className: 'wide', textContent: label, onclick: async () => { b.disabled = true; b.textContent = 'Saving...'; how.textContent = ''; try { await tellPhone('save', { files }, (p) => { b.textContent = `Saving ${Math.round(p * 100)}%`; }); b.textContent = all ? 'All saved to Photos' : 'Saved to Photos'; tap('done'); } catch (e) { b.textContent = label; how.textContent = e.message; } b.disabled = false; } });
    box.append(b, el('button', { type: 'button', className: 'wide line-only', textContent: 'Share', onclick: () => tellPhone('share', { files }).catch((e) => { how.textContent = e.message; }) }), how); return box;
  }
  if (!canShare) { box.append(...(all ? list : list.slice(0, 1)).map((v) => el('a', { className: `wide ${all ? 'line-only' : ''}`, href: `${v.video}?download=1`, download: fileName(v), textContent: all ? `Download ${v.name}` : 'Download video' }))); return box; }
  const label = all ? 'Save all' : 'Save or share'; const how = el('p', { className: 'how', textContent: all ? `Choose Save ${list.length} Videos to keep them in Photos.` : 'Choose Save Video to keep it in Photos.' }); let files = null;
  const b = el('button', { type: 'button', className: 'wide', textContent: label, onclick: async () => {
    try {
      if (!files) { b.disabled = true; const got = []; for (const [i, v] of list.entries()) { b.textContent = all ? `Getting ${i + 1} of ${list.length}...` : 'Getting your video...'; const r = await fetch(v.video); if (!r.ok) throw new Error(); got.push(new File([await r.blob()], fileName(v), { type: 'video/mp4' })); } files = got; }
      b.disabled = false; b.textContent = label; await navigator.share({ files });
    } catch (e) {
      b.disabled = false;
      // iOS only opens the share sheet straight from a tap; a long download uses that tap up.
      b.textContent = e.name === 'NotAllowedError' && files ? 'Ready. Tap to save' : label;
      if (!files) how.textContent = 'Your Mac could not be reached. Try again.';
    }
  } });
  box.append(b, how); return box;
}

// ── header, pairing, start ──────────────────────────────────────────────────
const pickAssistant = () => assistants(provider, (p) => { provider = p.id; localStorage.setItem('clippy-provider', p.id); }).catch((e) => hint(e.message));
$('assistant').onclick = pickAssistant;
$('recent').onclick = () => projects({ current: project?.id, open: (id) => open(id).catch((e) => hint(e.message)), fresh }).catch((e) => hint(e.message));
$('home').onclick = () => { if ((!sending || sending.error) && !voice.recording()) fresh(); };

function askToPair() { if (!$('pair').open) $('pair').showModal(); } onUnpaired(askToPair);
$('pair').addEventListener('cancel', (e) => e.preventDefault());
$('pair-form').onsubmit = async (e) => { e.preventDefault(); $('pair-error').textContent = ''; try { await post('pair', { key: $('code').value }); $('pair').close(); start(); } catch (x) { $('pair-error').textContent = x.message; } };

const fit = () => { const v = window.visualViewport; if (v) { document.documentElement.style.setProperty('--height', `${Math.round(v.height)}px`); window.scrollTo(0, 0); } };
window.visualViewport?.addEventListener('resize', fit); fit();
if (document.documentElement.classList.contains('opening')) {
  const r = $('mark').getBoundingClientRect(); $('intro').style.setProperty('--x', `${r.left}px`); $('intro').style.setProperty('--y', `${r.top}px`);
  const go = () => { if (document.documentElement.classList.contains('go')) return; document.documentElement.classList.add('go'); setTimeout(() => document.documentElement.classList.remove('opening', 'go'), 690); };
  // Safari reports a zero-size screen for its first frames after launch.
  const ready = () => (innerWidth ? requestAnimationFrame(go) : requestAnimationFrame(ready)); requestAnimationFrame(ready); setTimeout(go, 400);
}
async function start() {
  const key = /^#pair=([\w-]+)/.exec(location.hash)?.[1];
  if (key) { history.replaceState(null, '', '/'); try { await post('pair', { key }); } catch { /* the code screen will say why */ } }
  const id = localStorage.getItem('clippy-project');
  try { if (id) await open(id); else { await api('state'); enter(); } } catch (e) { if (e.status === 404) fresh(); else if (!e.pair) hint(e.message); }
  voice.recover(heard);
}
draw(); start();
