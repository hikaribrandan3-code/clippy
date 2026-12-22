const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k !== null && k !== undefined && k !== false)); return n; };
const clock = (s) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
const STAGE = { queued: 'Waiting for your Mac', uploading: 'Uploading', preparing: 'Preparing your video', transcribing: 'Transcribing', planning: 'Planning the cut', rendering: 'Rendering' };

let project = null;      // what the Mac last told us
let sending = null;      // a message still uploading: { key, text, items, state, progress, error, projectId }
let attached = [];       // chosen but not sent: { key, file, url, kind, duration }
let provider = localStorage.getItem('clippy-provider') || 'chatgpt';
let timer = null; let offline = false;

async function api(path, { method = 'GET', body, raw } = {}) {
  let res;
  try { res = await fetch(`/api/${path}`, { method, body: raw ?? (body && JSON.stringify(body)), headers: body ? { 'content-type': 'application/json' } : {}, credentials: 'same-origin' }); }
  catch { throw Object.assign(new Error('Your Mac could not be reached. Check that Clippy is running and you are on the same Wi-Fi.'), { offline: true }); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.error === 'pair') { askToPair(); throw Object.assign(new Error(data.message), { pair: true }); }
  if (!res.ok) throw Object.assign(new Error(data.message || 'Something went wrong.'), { status: res.status, data });
  return data;
}

// ── chat ────────────────────────────────────────────────────────────────────
const nodes = new Map(); // one element per message, updated in place, so the working card becomes the video
function row(key, cls, order) {
  let n = nodes.get(key);
  if (!n) { n = el('li', { className: cls }); n.dataset.sig = ''; nodes.set(key, n); }
  if ($('chat').children[order] !== n) $('chat').insertBefore(n, $('chat').children[order] || null);
  return n;
}
/** Rebuild a node only when what it shows has changed; a playing video is never disturbed. */
function paint(n, sig, build) { if (n.dataset.sig === sig) return false; n.dataset.sig = sig; n.replaceChildren(...build()); return true; }

const shot = (m) => el('div', { className: 'shot' }, m.preview ? preview(m) : el('img', { src: m.thumb, alt: m.name || '' }), m.kind === 'video' && m.duration ? el('span', { className: 'time', textContent: clock(m.duration) }) : null);
function preview(a) { return a.kind === 'video' ? el('video', { src: `${a.url}#t=0.1`, muted: true, playsInline: true, preload: 'metadata' }) : el('img', { src: a.url, alt: a.file.name }); }

function drawMe(key, text, media, order) {
  const n = row(key, 'me', order);
  paint(n, JSON.stringify([text, media.length]), () => [media.length ? el('div', { className: 'shots' }, ...media.map(shot)) : '', el('div', { className: 'bubble', textContent: text })]);
}

function drawWork(n, { stage, progress, error, onRetry }) {
  let card = n.querySelector('.card');
  if (!card) { card = el('div', { className: 'card' }); n.replaceChildren(card); }
  if (error) {
    if (card.dataset.kind === `failed:${error}`) return;
    card.dataset.kind = `failed:${error}`;
    card.replaceChildren(el('div', { className: 'work failed' }, el('h3', { textContent: 'That didn’t finish' }), el('p', { textContent: error }), el('button', { type: 'button', className: 'wide', textContent: 'Try again', onclick: (e) => { e.target.disabled = true; onRetry(); } })));
    return;
  }
  if (card.dataset.kind !== 'work') {
    card.dataset.kind = 'work';
    card.replaceChildren(el('div', { className: 'work' }, el('h3', { textContent: 'Editing your clip' }), el('div', { className: 'bar' }, el('i')), el('div', { className: 'stage' }, el('span'), el('span'))));
  }
  const known = typeof progress === 'number'; const bar = card.querySelector('.bar'); const [name, pct] = card.querySelectorAll('.stage span');
  bar.classList.toggle('unknown', !known); bar.style.setProperty('--p', known ? progress : 0);
  bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', STAGE[stage] || 'Working'); known ? bar.setAttribute('aria-valuenow', Math.round(progress * 100)) : bar.removeAttribute('aria-valuenow');
  if (name.textContent !== STAGE[stage]) name.textContent = STAGE[stage] || 'Working';
  pct.textContent = known ? `${Math.round(progress * 100)}%` : '';
}

function drawVideo(n, v, latest, text) {
  let card = n.querySelector('.card');
  if (card?.dataset.kind !== 'done') {
    // The same card that showed the work now holds the video.
    card ??= n.appendChild(el('div', { className: 'card' }));
    card.dataset.kind = 'done'; card.className = 'card done';
    const video = el('video', { src: v.video, poster: v.poster, controls: true, playsInline: true, preload: 'metadata' });
    video.setAttribute('aria-label', `Version ${v.version}`);
    video.style.setProperty('--ratio', `${v.width} / ${v.height}`);
    video.addEventListener('play', () => document.querySelectorAll('video').forEach((x) => x !== video && x.pause()));
    card.replaceChildren(video);
    if (text) n.prepend(el('div', { className: 'said', textContent: text }));
    n.append(el('div', { className: 'meta', textContent: `Version ${v.version} · ${clock(v.duration)}` }));
  }
  const has = n.querySelector('.save');
  if (latest && !has) n.append(saveButton(v)); else if (!latest && has) has.remove();
}

function draw(scroll = false) {
  const main = $('scroll'); const nearEnd = main.scrollHeight - main.scrollTop - main.clientHeight < 120;
  const order = { i: 0 }; const keep = new Set(); const use = (k) => { keep.add(k); return order.i++; };
  let grew = false;
  if (project) {
    const media = new Map(project.media.map((m) => [m.id, m]));
    const last = project.chat.filter((m) => m.version && project.versions[m.version]).at(-1)?.version;
    for (const m of project.chat) {
      const key = m.clientId || m.id; const isNew = !nodes.has(key); grew ||= isNew;
      if (m.role === 'user') { drawMe(key, m.text, (m.media || []).map((id) => media.get(id)).filter(Boolean), use(key)); continue; }
      const before = project.chat[project.chat.indexOf(m) - 1];
      const cardKey = before?.clientId ? `${before.clientId}:card` : m.id;
      const n = row(cardKey, 'it', use(cardKey)); const j = m.jobId && project.jobs[m.jobId]; const v = m.version && project.versions[m.version];
      if (v) { const had = n.querySelector('.done'); drawVideo(n, v, m.version === last, m.text); grew ||= !had; }
      else if (j && j.state !== 'done') drawWork(n, { stage: j.stage, progress: j.progress, error: j.state === 'failed' ? j.error?.message || 'Something went wrong.' : null, onRetry: () => retryJob(j.id) });
      else paint(n, `t${m.text}`, () => [el('div', { className: 'said', textContent: m.text || 'Done.' })]);
    }
  }
  if (sending && !project?.chat.some((m) => m.clientId === sending.key)) {
    grew ||= !nodes.has(sending.key);
    drawMe(sending.key, sending.text, sending.items.map((a) => ({ ...a, preview: true })), use(sending.key));
    drawWork(row(`${sending.key}:card`, 'it', use(`${sending.key}:card`)), { stage: sending.items.length ? 'uploading' : 'queued', progress: sending.items.length ? sending.progress : null, error: sending.error, onRetry: () => deliver() });
  }
  for (const [k, n] of nodes) if (!keep.has(k)) { n.remove(); nodes.delete(k); }
  $('empty').hidden = keep.size > 0;
  $('text').placeholder = keep.size ? 'Message Clippy...' : 'Describe your edit';
  if (scroll || (grew && nearEnd) || (grew && sending)) requestAnimationFrame(() => main.scrollTo({ top: main.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches || scroll === 'jump' ? 'auto' : 'smooth' }));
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
  try { const next = await api(`projects/${id}`); if (project?.id === id) { project = next; if (offline) { offline = false; hint(''); } draw(); } }
  catch (e) { if (e.offline) { offline = true; hint('Reconnecting to your Mac...'); } }
  follow();
}
document.addEventListener('visibilitychange', () => follow(true));

async function open(id) {
  clearTimeout(timer); project = await api(`projects/${id}`);
  sending = null; nodes.forEach((n) => n.remove()); nodes.clear(); localStorage.setItem('clippy-project', id); draw('jump'); follow();
}
function fresh() { clearTimeout(timer); project = null; sending = null; nodes.forEach((n) => n.remove()); nodes.clear(); localStorage.removeItem('clippy-project'); hint(''); draw(); }

// ── sending ─────────────────────────────────────────────────────────────────
function refreshSend() { $('send').disabled = !$('text').value.trim() || working() || (sending && !sending.error); }
function hint(t) { $('hint').textContent = t; $('hint').hidden = !t; }

$('composer').addEventListener('submit', (e) => {
  e.preventDefault(); const text = $('text').value.trim();
  if ($('send').disabled || !text) return;
  if (!attached.some((a) => a.kind === 'video') && !project?.media.some((m) => m.kind === 'video')) return hint('Tap + to add a video first.');
  sending = { key: uid(), text, items: attached, progress: 0, error: null };
  attached = []; $('text').value = ''; $('text').blur(); grow(); hint(''); drawTray(); draw(true); deliver();
});
$('text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('composer').requestSubmit(); } });

/** Upload, then hand over. Safe to call again after any failure: finished pieces are not sent twice. */
async function deliver() {
  const s = sending; s.error = null; draw();
  try {
    if (!project) { project = await api('projects', { method: 'POST' }); localStorage.setItem('clippy-project', project.id); }
    const pid = project.id; const total = s.items.reduce((n, a) => n + a.file.size, 0) || 1; let done = 0;
    for (const a of s.items) { if (!a.mediaId) a.mediaId = await upload(pid, a, (sent) => { s.progress = (done + sent) / total; if (sending === s) draw(); }); done += a.file.size; }
    const next = await api(`projects/${pid}/messages`, { method: 'POST', body: { text: s.text, media: s.items.map((a) => a.mediaId), clientId: s.key, provider } });
    if (sending !== s) return;
    project = next; sending = null; draw(); follow();
  } catch (e) { if (sending === s) { s.error = e.message; draw(); } }
}
async function upload(pid, a, onProgress) {
  a.upload ??= await api(`projects/${pid}/uploads`, { method: 'POST', body: { name: a.file.name, size: a.file.size } });
  const path = `projects/${pid}/uploads/${a.upload.id}`; let state = await api(path); let tries = 0;
  while (!state.media) {
    onProgress(state.received);
    try { state = await api(`${path}?offset=${state.received}`, { method: 'PUT', raw: a.file.slice(state.received, state.received + a.upload.chunk) }); tries = 0; }
    catch (e) { if (e.status === 409) state = await api(path); else if (e.offline && ++tries < 4) { await wait(600 * tries); state = await api(path); } else throw e; }
  }
  onProgress(a.file.size); return state.media.id;
}
async function retryJob(id) { try { project = await api(`projects/${project.id}/jobs/${id}/retry`, { method: 'POST' }); draw(); follow(); } catch (e) { hint(e.message); document.querySelectorAll('.failed .wide').forEach((b) => { b.disabled = false; }); } }

// ── attachments ─────────────────────────────────────────────────────────────
let swapping = null;
$('add').onclick = () => $('files').click();
async function item(file) {
  const kind = file.type.startsWith('image/') || /\.(heic|heif|jpe?g|png|webp)$/i.test(file.name) ? 'photo' : 'video';
  const a = { key: uid(), file, kind, url: URL.createObjectURL(file), duration: 0 };
  if (kind === 'video') { const v = el('video', { preload: 'metadata', muted: true, src: a.url }); v.onloadedmetadata = () => { a.duration = Number.isFinite(v.duration) ? v.duration : 0; drawTray(); }; }
  return a;
}
$('files').onchange = async (e) => { const files = [...e.target.files]; e.target.value = ''; attached.push(...await Promise.all(files.map(item))); hint(''); drawTray(); };
$('swap').onchange = async (e) => { const [f] = e.target.files; e.target.value = ''; const i = attached.findIndex((a) => a.key === swapping); if (f && i >= 0) { URL.revokeObjectURL(attached[i].url); attached[i] = await item(f); drawTray(); } };
function drawTray() {
  $('tray').hidden = !attached.length;
  $('tray').replaceChildren(...attached.map((a) => {
    const s = shot({ ...a, preview: true });
    s.append(el('button', { type: 'button', className: 'swap', ariaLabel: `Replace ${a.file.name}`, onclick: () => { swapping = a.key; $('swap').click(); } }));
    const x = el('button', { type: 'button', className: 'x', ariaLabel: `Remove ${a.file.name}`, onclick: () => { attached = attached.filter((b) => b !== a); URL.revokeObjectURL(a.url); drawTray(); } }, el('span'));
    x.firstChild.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 5 14 14M19 5 5 19"/></svg>'; s.append(x); return s;
  })); refreshSend();
}
function grow() { const t = $('text'); t.style.height = '48px'; t.style.height = `${Math.min(132, t.scrollHeight + 2)}px`; t.style.overflowY = t.scrollHeight > 132 ? 'auto' : 'hidden'; }
$('text').addEventListener('input', () => { grow(); refreshSend(); });

// ── saving. The label says what this browser can really do. ─────────────────
const canShare = (() => { try { return !!navigator.canShare?.({ files: [new File(['x'], 'x.mp4', { type: 'video/mp4' })] }); } catch { return false; } })();
function saveButton(v) {
  const box = el('div', { className: 'save it' }); const name = `Clippy ${project.title.replace(/[^\p{L}\p{N} ]/gu, '').slice(0, 40).trim()} v${v.version}.mp4`;
  if (!canShare) { box.append(el('a', { className: 'wide', href: `${v.video}?download=1`, download: name, textContent: 'Download video' })); return box; }
  const b = el('button', { type: 'button', className: 'wide', textContent: 'Save or share' }); const how = el('p', { className: 'how', textContent: 'Choose Save Video to keep it in Photos.' }); let file = null;
  b.onclick = async () => {
    try {
      if (!file) { b.disabled = true; b.textContent = 'Getting your video...'; const r = await fetch(v.video); if (!r.ok) throw new Error(); file = new File([await r.blob()], name, { type: 'video/mp4' }); }
      b.disabled = false; b.textContent = 'Save or share'; await navigator.share({ files: [file] });
    } catch (e) {
      b.disabled = false;
      // iOS only opens the share sheet straight from a tap; a long download uses that tap up.
      b.textContent = e.name === 'NotAllowedError' && file ? 'Ready. Tap to save' : 'Save or share';
      if (!file) how.textContent = 'Your Mac could not be reached. Try again.';
    }
  };
  box.append(b, how); return box;
}

// ── assistant, recents, pairing ─────────────────────────────────────────────
async function showMenu() {
  const menu = $('menu'); if (!menu.hidden) return hideMenu();
  const { providers } = await api('state');
  menu.replaceChildren(...providers.map((p) => { const on = p.id === provider && p.selectable; const b = el('button', { type: 'button', disabled: !p.selectable, onclick: () => { provider = p.id; localStorage.setItem('clippy-provider', p.id); hideMenu(); } }, el('b', { textContent: p.label }), el('small', { textContent: p.note }), el('i', { textContent: on ? '✓' : '' })); b.setAttribute('role', 'menuitemradio'); b.setAttribute('aria-checked', on); return b; }));
  menu.hidden = false; $('assistant').setAttribute('aria-expanded', 'true');
}
function hideMenu() { $('menu').hidden = true; $('assistant').setAttribute('aria-expanded', 'false'); }
$('assistant').onclick = () => showMenu().catch((e) => hint(e.message));
document.addEventListener('click', (e) => { if (!$('menu').hidden && !e.target.closest('#menu, #assistant')) hideMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenu(); });

const ago = (t) => { const m = (Date.now() - new Date(t)) / 60000; return m < 1 ? 'Just now' : m < 60 ? `${Math.floor(m)} min ago` : m < 1440 ? `${Math.floor(m / 60)} hr ago` : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
$('recent').onclick = async () => {
  try {
    const all = await api('projects');
    $('list').replaceChildren(...(all.length ? all.map((p) => { const b = el('button', { type: 'button', onclick: () => { $('recents').close(); open(p.id).catch((e) => hint(e.message)); } }, p.thumb ? el('img', { src: p.thumb, alt: '' }) : el('i', { className: 'none' }), el('span', {}, el('b', { textContent: p.title }), el('small', { textContent: [ago(p.updatedAt), p.state === 'failed' ? 'Needs a retry' : p.state !== 'done' ? 'Editing' : p.versions > 1 ? `${p.versions} versions` : null, p.duration ? clock(p.duration) : null].filter(Boolean).join(' · ') }))); b.setAttribute('aria-current', p.id === project?.id); return el('li', {}, b); }) : [el('p', { textContent: 'Your edits will show up here.' })]));
    $('recents').showModal();
  } catch (e) { hint(e.message); }
};
$('close').onclick = () => $('recents').close();
$('recents').onclick = (e) => { if (e.target === $('recents')) $('recents').close(); };
$('new').onclick = () => { $('recents').close(); fresh(); };
$('home').onclick = () => { if (!sending || sending.error) fresh(); };

function askToPair() { if (!$('pair').open) $('pair').showModal(); }
$('pair').addEventListener('cancel', (e) => e.preventDefault());
$('pair-form').onsubmit = async (e) => { e.preventDefault(); $('pair-error').textContent = ''; try { await api('pair', { method: 'POST', body: { key: $('code').value } }); $('pair').close(); start(); } catch (x) { $('pair-error').textContent = x.message; } };

// ── start ───────────────────────────────────────────────────────────────────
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
  if (key) { history.replaceState(null, '', '/'); try { await api('pair', { method: 'POST', body: { key } }); } catch { /* the code screen will say why */ } }
  const id = localStorage.getItem('clippy-project');
  try { if (id) await open(id); else await api('state'); } catch (e) { if (e.status === 404) fresh(); else if (!e.pair) hint(e.message); }
}
draw(); start();
