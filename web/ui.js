// Small shared pieces: elements, icons, bottom sheets, the connection to the Mac, and the iPhone app when there is one.
export const $ = (id) => document.getElementById(id);
export const el = (tag, props = {}, ...kids) => { const { aria, ...rest } = props; const n = Object.assign(document.createElement(tag), rest); for (const [k, v] of Object.entries(aria || {})) n.setAttribute(k === 'role' ? k : `aria-${k}`, v); n.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false)); return n; };
export const clock = (s) => { s = Math.round(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const size = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const PATHS = {
  media: 'M4 6h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2ZM18 11l4-3v8l-4-3', camera: 'M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1ZM12 16.500a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7Z',
  reference: 'M12 3l2.600 5.600 6 .7-4.500 4.100 1.300 6L12 16.300 6.600 19.400l1.300-6L3.400 9.300l6-.7Z', mic: 'M12 15a3.500 3.500 0 0 0 3.500-3.500v-5a3.500 3.500 0 0 0-7 0v5A3.500 3.500 0 0 0 12 15ZM5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3', music: 'M9 18V6l11-2v12M9 18a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0ZM20 16a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0Z',
  brand: 'M4 4h7l9 9-7 7-9-9ZM8.500 8.500h.01', style: 'M12 3a9 9 0 1 0 0 18c1.500 0 2-1 1.500-2.200-.6-1.500.4-2.800 2-2.800H18a3 3 0 0 0 3-3c0-5.500-4-10-9-10ZM7.500 12h.01M10 7.500h.01M15 8h.01', file: 'M6 3h8l5 5v13H6ZM14 3v5h5',
  library: 'M3 8h18v12H3ZM6 4h12M10.500 11.500v5l4.500-2.500Z', save: 'M12 4v11M7.500 11l4.500 4.500 4.500-4.500M5 20h14', idea: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.500 10.900c.6.5 1 1.200 1 2.100h5c0-.9.4-1.600 1-2.100A6 6 0 0 0 12 3Z', split: 'M3 6h18v12H3ZM9 6v12M15 6v12',
  x: 'm6 6 12 12M18 6 6 18', check: 'm5 12.500 4.500 4.500L19 7.500', pause: 'M9 6v12M15 6v12', play: 'M8 5.500v13l11-6.500Z', more: 'M5 12h.01M12 12h.01M19 12h.01', star: 'M12 3l2.600 5.600 6 .7-4.500 4.100 1.300 6L12 16.300 6.600 19.400l1.300-6L3.400 9.300l6-.7Z', next: 'm9 5 7 7-7 7', wave: 'M4 10v4M8 7v10M12 4v16M16 8v8M20 10v4',
};
export function icon(name) { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); const p = document.createElementNS(s.namespaceURI, 'path'); p.setAttribute('d', PATHS[name]); if (name === 'more') s.style.strokeWidth = 3.4; s.append(p); return s; }

let paired = () => {}; export const onUnpaired = (fn) => { paired = fn; };
const unreachable = () => Object.assign(new Error('Your Mac could not be reached. Check that it is awake and Clippy is running.'), { offline: true });
export async function api(path, { method = 'GET', body, raw, signal } = {}) {
  let res;
  try { res = await fetch(`/api/${path}`, { method, signal, body: raw ?? (body && JSON.stringify(body)), headers: body ? { 'content-type': 'application/json' } : {}, credentials: 'same-origin' }); }
  catch { throw unreachable(); }
  if ([502, 503, 504].includes(res.status)) throw unreachable(); // the secure address answered, but nothing on the Mac did
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.error === 'pair') { paired(); throw Object.assign(new Error(data.message), { pair: true }); }
  if (!res.ok) throw Object.assign(new Error(data.message || 'Something went wrong.'), { status: res.status, code: data.error, data });
  return data;
}
export const post = (path, body = {}) => api(path, { method: 'POST', body });

/** One bottom sheet at a time. Contents are plain elements. */
export function sheet(title, ...content) {
  document.querySelectorAll('dialog.sheet[open]').forEach((d) => d.close());
  const d = el('dialog', { className: 'sheet' }, el('div', { className: 'sheet-head' }, el('h2', { textContent: title, tabIndex: -1, autofocus: true }), el('button', { type: 'button', className: 'icon', aria: { label: 'Close' }, onclick: () => d.close() }, icon('x'))), el('div', { className: 'sheet-body' }, ...content.filter(Boolean)));
  d.setAttribute('aria-label', title); d.addEventListener('close', () => d.remove()); d.addEventListener('click', (e) => { if (e.target === d) d.close(); }); document.body.append(d); d.showModal(); return d;
}
export const option = (name, label, note, onclick, more = {}) => el('button', { type: 'button', className: `option ${more.danger ? 'danger' : ''}`, disabled: !!more.disabled, onclick }, name && el('i', {}, icon(name)), el('span', {}, el('b', { textContent: label }), note && el('small', { textContent: note })), more.on && el('em', {}, icon('check')));
export function ask(title, label, value, action, { long = false, max = 80 } = {}) {
  const input = el(long ? 'textarea' : 'input', { value, maxLength: max, className: 'field', aria: { label } }); const error = el('p', { className: 'error', aria: { role: 'alert' } });
  const form = el('form', { onsubmit: async (e) => { e.preventDefault(); try { await action(input.value.trim()); d.close(); } catch (x) { error.textContent = x.message; } } }, input, error, el('button', { className: 'wide', textContent: 'Save' })); const d = sheet(title, form); input.focus(); input.select?.(); return d;
}
export function confirm(title, text, label, action) { const d = sheet(title, el('p', { className: 'note', textContent: text }), el('button', { type: 'button', className: 'wide bad', textContent: label, onclick: async (e) => { e.target.disabled = true; try { await action(); d.close(); } catch (x) { e.target.disabled = false; toast(x.message); } } })); }
let gone; export function toast(text) { $('toast').textContent = text; $('toast').hidden = false; clearTimeout(gone); gone = setTimeout(() => { $('toast').hidden = true; }, 3800); }

// The iPhone app gives the page three things Safari keeps back: Photos, the share sheet without waiting, and haptics.
const bridge = window.webkit?.messageHandlers?.clippy; const waiting = new Map(); export const native = !!bridge;
window.clippyNative = (id, ok, message) => { const w = waiting.get(id); waiting.delete(id); ok ? w?.[0]() : w?.[1](new Error(message || 'That did not work.')); };
window.clippyProgress = (id, p) => waiting.get(id)?.[2]?.(p);
export const tellPhone = (action, data = {}, onProgress) => new Promise((ok, no) => { const id = uid(); waiting.set(id, [ok, no, onProgress]); bridge.postMessage({ id, action, ...data }); });
export function tap(kind = 'light') { if (native) tellPhone('haptic', { kind }).catch(() => {}); else navigator.vibrate?.(kind === 'done' ? [12, 60, 18] : 10); }
